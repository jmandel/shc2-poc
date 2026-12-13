#!/usr/bin/env python3
"""Independent primitive, object and frame verifier, with optional full WASM replay."""

from __future__ import annotations

import hashlib
import json
import math
import re
import struct
import subprocess
import sys
import argparse
from pathlib import Path
from typing import Any

try:
    import brotli as _py_brotli
except ImportError:
    _py_brotli = None

# ---------------------------------------------------------------------------
# Helpers: LEB128 and Brotli
# ---------------------------------------------------------------------------


def read_uvarint(buf: bytes, pos: int) -> tuple[int, int]:
    val = 0
    shift = 0
    while True:
        if pos >= len(buf):
            raise ValueError("truncated uvarint")
        b = buf[pos]
        pos += 1
        val |= (b & 0x7F) << shift
        if (b & 0x80) == 0:
            return val, pos
        shift += 7
        if shift > 63:
            raise ValueError("uvarint overflow")


def brotli_decompress(data: bytes) -> bytes:
    if _py_brotli is not None:
        return _py_brotli.decompress(data)
    return subprocess.run(["brotli", "-d", "-c"], input=data, capture_output=True, check=True).stdout


# ---------------------------------------------------------------------------
# §2.2 Canonical RFC 8949 §4.2 CBOR Decoder + Determinism Validator
# ---------------------------------------------------------------------------


def _read_cbor_arg(buf: bytes, pos: int, ai: int) -> tuple[int, int]:
    if ai < 24:
        return ai, pos
    if ai == 24:
        val = buf[pos]
        if val < 24:
            raise ValueError(f"non-canonical CBOR u8 arg {val} < 24")
        return val, pos + 1
    if ai == 25:
        val = struct.unpack_from(">H", buf, pos)[0]
        if val < 256:
            raise ValueError(f"non-canonical CBOR u16 arg {val} < 256")
        return val, pos + 2
    if ai == 26:
        val = struct.unpack_from(">I", buf, pos)[0]
        if val < 65536:
            raise ValueError(f"non-canonical CBOR u32 arg {val} < 65536")
        return val, pos + 4
    if ai == 27:
        val = struct.unpack_from(">Q", buf, pos)[0]
        if val < (1 << 32):
            raise ValueError(f"non-canonical CBOR u64 arg {val} < 2^32")
        return val, pos + 8
    raise ValueError(f"indefinite or reserved CBOR additional info {ai}")


def _decode_cbor_item(buf: bytes, pos: int) -> tuple[Any, int]:
    if pos >= len(buf):
        raise ValueError("unexpected EOF in CBOR")
    ib = buf[pos]
    pos += 1
    major = ib >> 5
    ai = ib & 0x1F
    if major == 0:
        val, pos = _read_cbor_arg(buf, pos, ai)
        return val, pos
    if major == 1:
        val, pos = _read_cbor_arg(buf, pos, ai)
        return -1 - val, pos
    if major == 2:
        n, pos = _read_cbor_arg(buf, pos, ai)
        if pos + n > len(buf):
            raise ValueError("truncated CBOR bstr")
        return buf[pos : pos + n], pos + n
    if major == 3:
        n, pos = _read_cbor_arg(buf, pos, ai)
        if pos + n > len(buf):
            raise ValueError("truncated CBOR tstr")
        return buf[pos : pos + n].decode("utf-8"), pos + n
    if major == 4:
        n, pos = _read_cbor_arg(buf, pos, ai)
        arr = []
        for _ in range(n):
            v, pos = _decode_cbor_item(buf, pos)
            arr.append(v)
        return arr, pos
    if major == 5:
        n, pos = _read_cbor_arg(buf, pos, ai)
        out: dict[Any, Any] = {}
        prev_key_raw: bytes | None = None
        for _ in range(n):
            k_start = pos
            k, pos = _decode_cbor_item(buf, pos)
            k_raw = buf[k_start:pos]
            if prev_key_raw is not None and k_raw <= prev_key_raw:
                raise ValueError(f"non-canonical CBOR map key order: {k_raw.hex()} <= {prev_key_raw.hex()}")
            prev_key_raw = k_raw
            v, pos = _decode_cbor_item(buf, pos)
            out[k] = v
        return out, pos
    if major == 6:
        tag, pos = _read_cbor_arg(buf, pos, ai)
        value, pos = _decode_cbor_item(buf, pos)
        if tag != 280 or not isinstance(value, str):
            raise ValueError("unknown CBOR tag")
        return ("number", value), pos
    if major == 7:
        if ai == 20:
            return False, pos
        if ai == 21:
            return True, pos
        if ai == 22:
            return None, pos
        if ai == 27:
            f = struct.unpack_from(">d", buf, pos)[0]
            if not math.isfinite(f):
                raise ValueError("non-finite CBOR f64")
            return f, pos + 8
    raise ValueError(f"unsupported CBOR major={major} ai={ai}")


def decode_canonical_cbor(buf: bytes) -> Any:
    val, pos = _decode_cbor_item(buf, 0)
    if pos != len(buf):
        raise ValueError(f"trailing bytes after CBOR root: {len(buf) - pos}")
    return val


# ---------------------------------------------------------------------------
# §2.1 MKV1 Envelope & §3.3 Front-Coded VocabSystem Validation
# ---------------------------------------------------------------------------

KIND_NAMES = {
    1: "manifest",
    2: "schema",
    3: "vocab",
    4: "prior",
    5: "table",
    6: "view",
    7: "dict",
    8: "text_model",
}


def concepts(sys_obj: dict[str, Any]):
    data: bytes = sys_obj["data"]
    expected_count: int = sys_obj["count"]
    pos = 0
    count, pos = read_uvarint(data, pos)
    if count != expected_count:
        raise ValueError(f"VocabSystem count mismatch: header={count} vs meta={expected_count}")
    prev_code = b""
    for i in range(count):
        plen, pos = read_uvarint(data, pos)
        slen, pos = read_uvarint(data, pos)
        if plen > len(prev_code) or pos + slen > len(data):
            raise ValueError("invalid front-coded concept length")
        suffix = data[pos : pos + slen]
        pos += slen
        code = prev_code[:plen] + suffix
        code.decode("utf-8")
        if i > 0 and code <= prev_code:
            raise ValueError(f"VocabSystem codes not strictly sorted: {code!r} <= {prev_code!r}")
        prev_code = code
        pt_len, pos = read_uvarint(data, pos)
        _pt = data[pos : pos + pt_len].decode("utf-8")
        pos += pt_len
        fsn_mode = data[pos]
        pos += 1
        if fsn_mode == 0:
            pass
        elif fsn_mode == 1:
            flen, pos = read_uvarint(data, pos)
            _fsn = data[pos : pos + flen].decode("utf-8")
            pos += flen
        elif fsn_mode == 2:
            tag_idx = data[pos]
            pos += 1
            if tag_idx >= 32:
                raise ValueError(f"invalid SNOMED tag_idx {tag_idx}")
        else:
            raise ValueError(f"invalid fsn_mode {fsn_mode}")
        yield code.decode("utf-8"), _pt
    if pos != len(data):
        raise ValueError(f"trailing bytes in VocabSystem.data: {len(data) - pos}")


def verify_vocab_system_data(sys_obj: dict[str, Any]) -> int:
    return sum(1 for _ in concepts(sys_obj))


def verify_mkv1_object(expected_sha256: str, raw: bytes) -> tuple[str, Any]:
    actual = hashlib.sha256(raw).hexdigest()
    if actual != expected_sha256:
        raise ValueError(f"SHA-256 mismatch: expected {expected_sha256}, got {actual}")
    if len(raw) < 7 or raw[:4] != b"MKV1" or raw[4] != 1:
        raise ValueError("invalid MKV1 magic/version")
    kind = raw[5]
    if kind not in KIND_NAMES:
        raise ValueError(f"invalid MKV1 kind {kind}")
    enc = raw[6]
    body = raw[7:]
    if enc == 0:
        payload = body
    elif enc == 1:
        payload = brotli_decompress(body)
    else:
        raise ValueError(f"invalid MKV1 encoding {enc}")

    kind_name = KIND_NAMES[kind]
    if kind == 7:
        return kind_name, payload
    if kind == 8:
        from text_model import parse_prior
        return kind_name, parse_prior(payload, read_uvarint)
    decoded = decode_canonical_cbor(payload)
    if kind == 1:
        if "inherits" in decoded:
            raise ValueError("flat runtime ManifestObj must not contain `inherits` (SPEC.md §3.1)")
    elif kind == 3:
        for sys_obj in decoded.get("systems", []):
            verify_vocab_system_data(sys_obj)
            for opt_k in ("release_version", "edition"):
                if opt_k in sys_obj and not isinstance(sys_obj[opt_k], str):
                    raise ValueError(f"VocabSystem.{opt_k} must be UTF-8 text")
    return kind_name, decoded


def resolve_manifest(store: dict[str, tuple[str, Any]], root_hash: str) -> dict[str, Any]:
    """Single-hop flat manifest resolution (SPEC.md §3.1 — zero DAG recursion)."""

    def require(h, expected):
        if h not in store or store[h][0] != expected:
            raise ValueError(f"missing object or incorrect {expected} kind for {h}")
        return store[h][1]

    manifest = require(root_hash, "manifest")
    for field in ("schema", "dict", "text_model"):
        if field in manifest:
            require(manifest[field], field)
    for field in ("vocab", "prior", "table", "view"):
        for h in manifest.get(field, []):
            require(h, field)
    return manifest


# ---------------------------------------------------------------------------
# §5 Independent 32-bit Carryless RangeDecoder
# ---------------------------------------------------------------------------

TOP = 1 << 24
BOT = 1 << 16
U32_MASK = 0xFFFF_FFFF


class RangeDecoder:
    def __init__(self, buf: bytes):
        self.buf = buf
        self.pos = 0
        self.low = 0
        self.range = U32_MASK
        self.code = 0
        for _ in range(4):
            self.code = ((self.code << 8) | self._next_byte()) & U32_MASK

    def _next_byte(self) -> int:
        if self.pos < len(self.buf):
            b = self.buf[self.pos]
            self.pos += 1
            return b
        raise ValueError("truncated range stream")

    def _renorm(self) -> None:
        while True:
            cond1 = ((self.low ^ ((self.low + self.range) & U32_MASK)) & U32_MASK) < TOP
            if not cond1:
                if self.range < BOT:
                    self.range = (-self.low) & (BOT - 1)
                else:
                    break
            self.code = ((self.code << 8) | self._next_byte()) & U32_MASK
            self.range = (self.range << 8) & U32_MASK
            self.low = (self.low << 8) & U32_MASK

    def dec_bit(self, p0: int) -> int:
        p0 = max(1, min(65535, p0))
        mid = (self.range * p0) >> 16
        if ((self.code - self.low) & U32_MASK) < mid:
            self.range = mid
            bit = 0
        else:
            self.low = (self.low + mid) & U32_MASK
            self.range = (self.range - mid) & U32_MASK
            bit = 1
        self._renorm()
        return bit

    def dec_freq(self, total: int) -> int:
        step = self.range // total
        target = ((self.code - self.low) & U32_MASK) // step
        return min(target, total - 1)

    def consume_freq(self, cum: int, freq: int, total: int) -> None:
        step = self.range // total
        self.low = (self.low + step * cum) & U32_MASK
        self.range = (step * freq) & U32_MASK
        self._renorm()

    def dec_uniform(self, limit: int) -> int:
        if limit <= 1:
            return 0
        if limit <= 65535:
            val = self.dec_freq(limit)
            self.consume_freq(val, 1, limit)
            return val
        hi_lim = ((limit - 1) >> 16) + 1
        hi = self.dec_uniform(hi_lim)
        if hi + 1 == hi_lim:
            rem = limit & 0xFFFF
            lo_lim = 65536 if rem == 0 else rem
        else:
            lo_lim = 65536
        if lo_lim == 65536:
            b1 = self.dec_uniform(256)
            b0 = self.dec_uniform(256)
            return (hi << 16) | (b1 << 8) | b0
        lo = self.dec_uniform(lo_lim)
        return (hi << 16) | lo


class BitModel:
    def __init__(self, c0: int = 1, c1: int = 1):
        self.c0 = c0
        self.c1 = c1

    def decode(self, dec: RangeDecoder) -> int:
        p0 = max(1, min(65535, (self.c0 * 65536) // (self.c0 + self.c1)))
        bit = dec.dec_bit(p0)
        if bit == 0:
            self.c0 += 2
        else:
            self.c1 += 2
        if self.c0 + self.c1 >= 4096:
            self.c0 = (self.c0 + 1) >> 1
            self.c1 = (self.c1 + 1) >> 1
        return bit


def check_flush(dec: RangeDecoder):
    if dec.code != dec.low or dec.pos != len(dec.buf):
        raise ValueError("noncanonical range stream termination")


def prediction_stream(vec):
    """The hit gate adapts after every decision. The conditional index adapts only on hits."""
    dec = RangeDecoder(bytes.fromhex(vec["stream_hex"]))
    gate = [1, 4]
    index = [1] * vec["candidates"]

    def symbol(freqs, step):
        total = sum(freqs)
        target = dec.dec_freq(total)
        start = 0
        for i, count in enumerate(freqs):
            if target < start + count:
                dec.consume_freq(start, count, total)
                freqs[i] += step
                if total + step >= 65000:
                    freqs[:] = [(f + 1) // 2 for f in freqs]
                return i
            start += count
        raise ValueError("invalid prediction symbol")

    for expected in vec["decisions"]:
        actual = 1 + symbol(index, 8) if symbol(gate, 16) else 0
        if actual != expected:
            raise ValueError(f"prediction decision mismatch {actual} vs {expected}")
    check_flush(dec)


def frame(wire, base):
    if len(wire) < 9 or wire[:3] != b"SH2":
        raise ValueError("invalid SH2 card magic or size")
    flags = wire[3]
    if flags == 0x04:
        if wire[4] != 0:
            raise ValueError("invalid Base marker")
        manifest, start = base, 5
    elif flags == 0xF7:
        if len(wire) < 36:
            raise ValueError("truncated manifest reference")
        manifest, start = wire[4:36].hex(), 36
    else:
        raise ValueError("unsupported SH2 frame")
    if len(wire) < start + 4:
        raise ValueError("short range stream")
    return manifest, RangeDecoder(wire[start:])


def tiny_bundle(dec, schema, predictions):
    """Decode both complete tiny fixtures through the four-byte arithmetic flush."""
    assert dec.dec_bit(16000) == 0  # no entry array, so ordinary resource route
    assert dec.dec_bit(16000) == 1  # resource type known
    types = [t for t in schema["types"] if t["kind"] == 1]
    resource = types[dec.dec_uniform(len(types) + 1)]
    assert resource["name"] == "Bundle"
    assert [e["name"] for e in resource["elements"]] == ["type", "entry"]
    assert dec.dec_bit(65536 // 16) == 1  # resourceType retained
    # First two fresh presence contexts use only the global KT counts.
    presence = BitModel(26, 6)
    assert presence.decode(dec) == 1
    candidates = predictions[("Bundle", "type")]
    assert len(candidates) == 1
    # Gate weights are [1, 4]. A hit on a single candidate needs no index.
    if dec.dec_freq(5) == 0:
        dec.consume_freq(0, 1, 5)
        assert dec.dec_bit(1024) == 1  # typed code
        vs = schema["valuesets"][resource["elements"][0]["vs_idx"]]["codes"]
        kind = vs[dec.dec_uniform(len(vs) + 1)]
    else:
        dec.consume_freq(1, 4, 5)
        kind = candidates[0]
    assert presence.decode(dec) == 0  # absent entry
    assert dec.dec_bit(63000) == 0  # no extra members
    check_flush(dec)
    return {"bundle": {"resourceType": "Bundle", "type": kind}}


def restore_local_ids(bundle):
    """After reconstruction only, restore IDs from explicit outer Bundle addresses."""
    if not isinstance(bundle, dict) or bundle.get("resourceType") != "Bundle":
        return
    entries = bundle.get("entry")
    if not isinstance(entries, list):
        return
    for entry in entries:
        if not isinstance(entry, dict):
            continue
        url = entry.get("fullUrl")
        if not isinstance(url, str) or not url.lower().startswith("resource:"):
            continue
        match = re.fullmatch(r"resource:(0|[1-9][0-9]{0,63})", url)
        if not match:
            raise ValueError("invalid local fullUrl")
        resource = entry.get("resource")
        if not isinstance(resource, dict) or "id" in resource:
            raise ValueError("missing resource or redundant local id")
        resource["id"] = match[1]


def patient_bundle(dec, schema, prior):
    """Singleton cohorts with typed enum fields and an open-world raw pool."""
    from sequence_models import IntModel
    from text_model import TextReader

    presence = BitModel(26, 6)
    types = [t for t in schema["types"] if t["kind"] == 1]

    def singleton(t, extras):
        assert dec.dec_bit(4096) == 1
        assert presence.decode(dec) == dec.dec_bit(1024) == 1
        elem = t["elements"][0]
        codes = schema["valuesets"][elem["vs_idx"]]["codes"]
        value = codes[dec.dec_uniform(len(codes)+1)]
        assert presence.decode(dec) == 0
        assert dec.dec_bit(63000) == extras
        return {"resourceType": t["name"], elem["name"]: value}

    bundle = singleton(next(t for t in types if t["name"] == "Bundle"), False)
    im = IntModel()
    assert im.decode(dec) == 1
    assert dec.dec_uniform(3) == 1
    assert dec.dec_bit(2000) == 1
    assert im.decode(dec) == 1
    resource = types[dec.dec_uniform(len(types)+1)]
    assert resource["name"] == "Patient"
    assert im.decode(dec) == 1
    patient = singleton(resource, True)
    dec.dec_uniform(6)  # all six orders coincide on a singleton
    assert BitModel(20, 12).decode(dec) == 1
    length = IntModel().decode(dec)
    assert 0 < length <= 4096
    reader = TextReader(prior, BitModel)
    for prefix in schema["url_prefixes"]:
        reader.warm(prefix)
    reader.reset()
    raw = bytes(reader.symbol(dec) for _ in range(length))
    assert reader.copied > 0
    check_flush(dec)
    fields, = decode_canonical_cbor(raw)
    patient.update(fields)
    bundle["entry"] = [{"fullUrl": "resource:0", "resource": patient}]
    restore_local_ids(bundle)
    return {"bundle": bundle}


def check_card(card, store, base):
    wire = bytes.fromhex(card["wire_hex"])
    h, dec = frame(wire, base)
    manifest = resolve_manifest(store, h)
    assert h == card["expected_manifest"]
    assert wire[3] == (0x04 if h == base else 0xF7)
    assert manifest["text_model"]
    # These miniature inputs are envelopes without a link, extra envelope
    # members or extra entry members. Only the specialty view strips fullUrls.
    doc = json.loads(card["input_json"], parse_float=lambda token: ("number", token))
    entries = doc["bundle"].get("entry", [])
    for entry in entries:
        assert entry["fullUrl"] == "resource:" + entry["resource"]["id"]
    resources = [e["resource"] for e in entries]
    if len(resources) > 1:
        assert resources[1]["valueQuantity"]["value"] == ("number", "36.800")
    assert [dec.dec_bit(p) for p in (16000, 56000, 63000, 60000)] == [1, 0, 0, 0]
    hits = misses = 0
    for view in manifest.get("view", []):
        if resources:
            assert dec.dec_bit(32768) == 1 and dec.dec_bit(32768) == 0
        else:
            assert dec.dec_bit(32768) == 0
        assert dec.dec_bit(48000) == 0
        assert dec.dec_bit(32768) == 0  # no stripped positions
        predictions = {}
        for rule in store[view][1]["predictions"]:
            predictions.setdefault((rule["resourceType"], rule["member"]), []).append(rule["value"])
        for resource in [doc["bundle"], *resources]:
            for (kind, member), candidates in predictions.items():
                if kind == resource["resourceType"] and member in resource:
                    if resource[member] in candidates:
                        hits += 1
                    else:
                        misses += 1
    assert (hits, misses) == (card["expected_hits"], card["expected_misses"])
    if not resources:
        assert tiny_bundle(dec, store[manifest["schema"]][1], predictions) == doc
        return
    assert dec.dec_bit(16000) == 1  # Bundle root
    assert dec.dec_bit(4096) == 1  # header uses schema
    if len(resources) == 1:
        assert patient_bundle(dec, store[manifest["schema"]][1], store[manifest["text_model"]][1]) == doc
        return
    if misses:
        assert resources[1]["extension"][0]["valueDecimal"] == ("number", "0.0100")
        assert resources[1]["code"]["coding"][0]["code"] == "TEMP"


def wasm_replay(data, root):
    # Optional integration test. Keep JSON numbers as source text across Python and JS.
    code = r"""
import {getLocalMerkleRuntime} from "./src/merkle-local.ts";
import {parseLex, diffLex} from "./tools/rigidity/json-lex.ts";
const {data, root} = JSON.parse(await Bun.stdin.text());
const rt = await getLocalMerkleRuntime(root);
function load(store, base) {
  for (const codec of [rt.encoder, rt.decoder]) {
    codec.loadObjects(store);
    codec.setA0Baseline(base);
  }
}
function check(text, manifestHash, hex, counts) {
  const expected = Buffer.from(hex, "hex");
  const decoded = rt.decoder.decodeCardRaw(expected).text;
  if (diffLex(parseLex(text), parseLex(decoded)).length) throw Error("decoded JSON differs");
  const {bytes, breakdown} = rt.encoder.encodeCard(text, {manifestHash});
  if (!expected.equals(bytes)) throw Error("re-encoded bytes differ");
  if (counts && (breakdown?.predictionHits !== counts.expected_hits ||
      breakdown?.predictionMisses !== counts.expected_misses)) throw Error("prediction counts differ");
}
load(Object.values(data.objects).map(hex => Buffer.from(hex, "hex")), data.a0_manifest);
for (const card of data.cards) {
  const hash = card.expected_manifest === data.a0_manifest ? null : card.expected_manifest;
  check(card.input_json, hash, card.wire_hex, card);
}
for (const card of data.invalid_cards) {
  try { rt.decoder.decodeCardRaw(Buffer.from(card.wire_hex, "hex")); }
  catch (e) { if (rt.decoder.restarts) throw e; continue; }
  throw Error("invalid card accepted: "+card.name);
}
const prod = data.production_reference;
if (prod.a0_manifest !== rt.a0BaselineHash || prod.ips_manifest !== rt.manifests.ips)
  throw Error("published Pack digest changed");
for (const hash of [prod.a0_manifest,prod.ips_manifest]) {
  const {objects} = await rt.fetcher.fetchManifestWithChildren(hash, {inspectManifest:b=>rt.decoder.inspectManifest(b)});
  load(objects, prod.a0_manifest);
}
check(data.cards[0].input_json, null, prod.prod_wire_a0_hex);
check(data.cards[0].input_json, prod.ips_manifest, prod.prod_wire_ips_32_hex);
"""
    subprocess.run(
        ["bun", "-e", code],
        input=json.dumps({"data": data, "root": str(root)}),
        cwd=Path(__file__).resolve().parents[2],
        text=True,
        check=True,
    )
    print("WASM replay matched miniature and published cards in both directions.")


def main():
    if not __debug__:
        raise SystemExit("Run without -O so all conformance assertions are enabled.")
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("file", nargs="?", type=Path, default=Path(__file__).with_name("VECTORS.md"))
    parser.add_argument("--wasm", action="store_true", help="also replay complete cards with local WASM")
    parser.add_argument("--root", type=Path, default=Path(__file__).resolve().parents[2])
    args = parser.parse_args()
    text = args.file.read_text(encoding="utf-8")
    if args.file.suffix == ".md":
        block = re.search(r"<!--\s*shc2-merkle-v1-vectors\s*-->\s*```json\s*(.*?)\n```", text, re.S)
        if not block:
            raise ValueError("missing vectors JSON block")
        text = block.group(1)
    data = json.loads(text)
    cbor = data["cbor_vector"]
    assert decode_canonical_cbor(bytes.fromhex(cbor["cbor_hex"])) == cbor["expected_json"]
    rc = data["range_coder_vector"]
    dec = RangeDecoder(bytes.fromhex(rc["stream_hex"]))
    for expected, p0 in rc["raw_bits"]:
        assert dec.dec_bit(p0) == expected
    model = BitModel()
    for expected in rc["kt_bits"]:
        assert model.decode(dec) == expected
    for expected, limit in rc["uniforms"]:
        assert dec.dec_uniform(limit) == expected
    check_flush(dec)
    prediction_stream(data["prediction_vector"])

    store = {h: verify_mkv1_object(h, bytes.fromhex(raw)) for h, raw in data["objects"].items()}
    base = data["a0_manifest"]
    assert len(data["cards"]) == 6 and len(data["invalid_cards"]) == 9
    assert [c["expected_manifest"] for c in data["cards"]] == [base, data["child_manifest"], data["child_manifest"], base] + [data["child_manifest"]] * 2
    for card in data["cards"]:
        check_card(card, store, base)
    for card in data["invalid_cards"]:
        try:
            h, _ = frame(bytes.fromhex(card["wire_hex"]), base)
            resolve_manifest(store, h)
        except ValueError:
            continue
        raise ValueError("accepted invalid frame " + card["name"])
    prod = data["production_reference"]
    for key, h in [("prod_wire_a0_hex", prod["a0_manifest"]), ("prod_wire_ips_32_hex", prod["ips_manifest"])]:
        actual, _ = frame(bytes.fromhex(prod[key]), prod["a0_manifest"])
        assert h == actual
    print(
        f"Verified CBOR, range and prediction streams, {len(store)} objects, "
        "3 complete Bundles including Patient, 3 miniature prefixes, 2 published headers and 9 rejected inputs."
    )
    import check_columns, check_sequences
    check_columns.main()
    check_sequences.main()
    if args.wasm:
        wasm_replay(data, args.root.resolve())


if __name__ == "__main__":
    main()
