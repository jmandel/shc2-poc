"""Offline framing/authentication probe. Decodes supported Base fixtures on request without WASM or network."""

import argparse
import base64
import json
import re
from hashlib import sha256
from pathlib import Path
from urllib.parse import urlsplit


def require(ok, why):
    if not ok:
        raise ValueError(why)


def exact_json(v):
    """Preserve the number tokens used by the independent CBOR and decimal readers."""
    if isinstance(v, tuple):
        kind, token = v
        require(
            kind == "number" and re.fullmatch(r"-?(?:0|[1-9][0-9]*)(?:\.[0-9]+)?(?:[eE][+-]?[0-9]+)?", token),
            "invalid numeric escape",
        )
        return token
    if isinstance(v, list):
        return "[" + ",".join(map(exact_json, v)) + "]"
    if isinstance(v, dict):
        return "{" + ",".join(json.dumps(k) + ":" + exact_json(x) for k, x in v.items()) + "}"
    return json.dumps(v, allow_nan=False)


def digest(b):
    return sha256(b).digest()


def encode64(b):
    return base64.urlsafe_b64encode(b).decode().rstrip("=")


def decode64(s):
    require(len(s) % 4 != 1, "impossible length")
    require(re.fullmatch("[a-zA-Z0-9_-]*", s), "bad alphabet")
    b = base64.urlsafe_b64decode(s + "=" * (-len(s) % 4))
    require(encode64(b) == s, "non-canonical")
    return b


def transport(text):
    _, prefix, s = text.partition("shc2:/")
    require(prefix, "missing scheme")
    s = s.strip(" \t\r\n\v\f")
    if s.startswith("b/"):
        return decode64(s[2:])
    widths = [0, 3, 5, 8, 10, 13, 15, 17]
    require(re.fullmatch("[0-9]+", s), "not a digit string")
    require(len(s) % 17 in widths, "impossible length")
    out = bytearray()
    for i in range(0, len(s), 17):
        block = s[i : i + 17]
        n = widths.index(len(block))
        value = int(block)
        require(value < 1 << (8 * n), "out of range")
        out.extend(value.to_bytes(n, "big"))
    return bytes(out)


class Cursor:
    def __init__(self, data):
        self.data, self.i = data, 0

    def take(self, n):
        end = self.i + n
        require(end <= len(self.data), "truncated")
        b = self.data[self.i : end]
        self.i = end
        return b

    def byte(self):
        return self.take(1)[0]

    def leb(self):
        value = 0
        for i in range(8):
            x = self.byte()
            value |= (x & 127) << (7 * i)
            if x < 128:
                require(not i or x, "shortest form")
                require(value < 2**53, "overflow")
                return value
        raise ValueError("overlong")

    def issuer(self):
        name = self.take(self.byte()).decode()
        require(
            name
            and not name.endswith("/")
            and "://" not in name
            and not re.search(r"[@?#\\\x00-\x20\x7f]", name)
            and not any(x in (".", "..") for x in name.split("/")),
            "issuer",
        )
        uri = urlsplit("https://" + name)
        require(uri.hostname and not uri.netloc.endswith(":"), "host")
        _ = uri.port
        return name


def parse(card):
    require(len(card) >= 3, "too short")
    raw = card[:-2]
    require(digest(raw)[:2] == card[-2:], "card check failed")
    c = Cursor(raw)
    result = dict(kind="none")
    if raw.startswith(b"\x80\0"):
        c.take(2)
        tag = c.byte()
        if tag == 1:
            result.update(kind="hash-bucket", issuer=c.issuer(), salt=c.take(16))
        elif tag == 2:
            alg, key_kind = c.byte(), c.byte()
            require(key_kind < 2, "unsupported reserved key_ref tag")
            issuer = None if key_kind else c.issuer()
            ref = c.take(8)
            bind = c.byte()
            require(bind < 2, "unsupported bind_kind")
            bound = c.take(32) if bind else None
            fields = raw[3 : c.i]
            n = c.leb()
            require(n, "empty signature")
            result.update(
                kind="inline-sig",
                alg=alg,
                issuer=issuer,
                ref=ref,
                bound=bound,
                signature=c.take(n),
                fields=fields,
            )
        else:
            raise ValueError("unsupported auth envelope tag")
    body = raw[c.i :]
    codec = c.leb()
    require(not 120 <= codec <= 127, "reserved codec")
    if not codec:
        result["module"] = c.take(32).hex()
    result.update(body=body, codec=codec, payload=raw[c.i :])
    if result["kind"] == "hash-bucket":
        result["hash"] = digest(b"shc2-hash-v1\0" + result["salt"] + body)
    return result


def candidates(card, keys):
    from cryptography.hazmat.primitives.asymmetric import ec
    from cryptography.hazmat.primitives.asymmetric.mldsa import MLDSA65PublicKey

    for j in keys:
        if not isinstance(j, dict):
            continue
        ops = j.get("key_ops", ["verify"])
        if not (j.get("use", "sig") == "sig" and isinstance(ops, list) and "verify" in ops):
            continue
        try:
            if card["alg"] == 4:
                require(
                    j["kty"] == "EC" and j["crv"] == "P-384" and j.get("alg", "ES384") == "ES384",
                    "expected ES384",
                )
                x, y = decode64(j["x"]), decode64(j["y"])
                require(len(x) == len(y) == 48, "coordinates")
                raw = b"\x04" + x + y
                fields = ("crv", "kty", "x", "y")
            else:
                require(j["kty"] == "AKP" and j["alg"] == "ML-DSA-65", "expected ML-DSA-65")
                raw = decode64(j["pub"])
                fields = ("alg", "kty", "pub")
            match = raw
            if card["issuer"]:
                thumb = json.dumps({k: j[k] for k in fields}, separators=(",", ":")).encode()
                match = j.get("kid", encode64(digest(thumb))).encode()
            if digest(match)[:8] == card["ref"]:
                if card["alg"] == 4:
                    yield ec.EllipticCurvePublicKey.from_encoded_point(ec.SECP384R1(), raw)
                else:
                    yield MLDSA65PublicKey.from_public_bytes(raw)
        except (ValueError, KeyError, TypeError, AttributeError):
            continue


def authenticate(card, keys=(), issuer=None, preview=None):
    if preview is not None and card["kind"] != "inline-sig":
        return "unbound"
    if card["kind"] == "none":
        return "unsigned"
    if card["kind"] == "hash-bucket":
        return "unreachable"
    if card["alg"] not in (1, 4) or (preview is not None and card["alg"] != 1):
        return "unsupported-alg"
    from cryptography.exceptions import InvalidSignature
    from cryptography.hazmat.primitives.asymmetric import ec, utils
    from cryptography.hazmat.primitives.hashes import SHA384

    sig = card["signature"]
    if len(sig) != {1: 3309, 4: 96}[card["alg"]]:
        return "bad-sig"
    if card["issuer"] and card["issuer"] != re.sub("^https://", "", issuer or "", flags=re.I).rstrip("/"):
        return "key-not-found"
    data = b"shc2-sig-v1\0" + card["fields"] + card["body"]
    tried = 0
    for key in candidates(card, keys):
        tried += 1
        try:
            if card["alg"] == 4:
                der = utils.encode_dss_signature(
                    int.from_bytes(sig[:48], "big"), int.from_bytes(sig[48:], "big")
                )
                key.verify(der, data, ec.ECDSA(SHA384()))
            else:
                key.verify(sig, data)
            if preview is not None:
                return "ok" if digest(preview) == card["bound"] else "unbound"
            return "signature-only-binding-unchecked" if card["bound"] else "ok"
        except InvalidSignature:
            if tried == 4:
                break
    return "bad-sig" if tried else "key-not-found"


def dispatch(card):
    cid, b = card["codec"], card["payload"]
    if cid == 1:
        return {"codec": "raw", "data": encode64(b)}
    require(cid == 2, "unsupported codec")
    if b.startswith(b"SH2\x04\0") and len(b) >= 9:
        return {"codec": "fhir", "pack": "Base"}
    require(b.startswith(b"SH2\xf7") and len(b) >= 40, "invalid SH2 frame")
    return {"codec": "fhir", "pack": b[4:36].hex()}


if __name__ == "__main__":
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("file", type=Path)
    p.add_argument("--text", action="store_true")
    p.add_argument("--jwks", type=Path)
    p.add_argument("--issuer")
    p.add_argument("--preview", type=Path, help="original card file for a bound record")
    p.add_argument("--objects", type=Path, help="decode a supported fixture with installed Base objects")
    p.add_argument("--base", help="trusted Base SHA-256")
    a = p.parse_args()
    try:
        c = parse(transport(a.file.read_text()) if a.text else a.file.read_bytes())
        keys = json.loads(a.jwks.read_text())["keys"] if a.jwks else []
        preview = parse(a.preview.read_bytes())["body"] if a.preview else None
        auth = authenticate(c, keys, a.issuer, preview)
        result = dict(authentication=auth, alg=c.get("alg"), **dispatch(c))
        if a.objects:
            from base_reader import BaseReader, load_base

            require(a.base and result.get("pack") == "Base", "need Base digest and a Base card")
            require(auth in ("ok", "unsigned"), "authentication incomplete")
            decoder = BaseReader(load_base(a.objects, a.base), c["payload"])
            result.update(document=decoder.decode(), trace=decoder.trace)
        print(exact_json(result))
    except (OSError, ValueError) as e:
        p.error(str(e))
