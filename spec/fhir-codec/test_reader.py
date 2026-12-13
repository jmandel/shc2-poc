"""Replay published SHC2 cards independently. Pass --without-crypto for a stdlib + Brotli run."""

from pathlib import Path
import json
import sys
import unittest

from base_reader import BaseReader, load_base
from check_vectors import restore_local_ids, verify_mkv1_object
from reader import parse, transport, authenticate, dispatch, decode64, digest, exact_json

ROOT = Path(__file__).resolve().parents[2]
VECTORS = ROOT / "spec/vectors"
OBJECTS = ROOT / "web/generated/packs/objects"
BASE = json.loads((ROOT / "registry.json").read_bytes())["merkle"]["a0Baseline"]
ISSUER = "issuer.example.org"
CRYPTO = "--without-crypto" not in sys.argv
if not CRYPTO:
    sys.argv.remove("--without-crypto")


def card(b):
    return b + digest(b)[:2]


class Test(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.base = load_base(OBJECTS, BASE)
        cls.cases = {}
        for f in VECTORS.glob("*.json"):
            for v in json.loads(f.read_bytes())["vectors"]:
                if v["name"] in cls.cases:
                    raise ValueError("duplicate vector")
                cls.cases[v["name"]] = v

    def test_vectors(self):
        counts = [0, 0, 0]
        for name, v in self.cases.items():
            with self.subTest(name=name):
                text = v.get("qrText") or v.get("linkText")
                if "expectedError" in v:
                    with self.assertRaisesRegex(ValueError, v["expectedError"]):
                        if text:
                            transport(text)
                        else:
                            c = parse(bytes.fromhex(v["cardHex"]))
                            if v.get("decode"):
                                BaseReader(self.base, c["payload"]).decode()
                    counts[0] += 1
                    continue
                b = bytes.fromhex(v["cardHex"])
                if text:
                    self.assertEqual(transport(text), b)
                c = parse(b)
                self.assertEqual(c["kind"], v["expectedAuthKind"])
                self.assertEqual(c["body"].hex(), v["expectedInnerBodyHex"])
                if c["kind"] == "inline-sig":
                    data = b"shc2-sig-v1\0" + c["fields"] + c["body"]
                    self.assertEqual(c["alg"], v["expectedAlgId"])
                    self.assertEqual(data.hex(), v["expectedSigningInputHex"])
                    if CRYPTO:
                        preview = (
                            bytes.fromhex(v["previewInnerBodyHex"]) if "previewInnerBodyHex" in v else None
                        )
                        self.assertEqual(
                            authenticate(c, v["jwks"]["keys"], ISSUER, preview), v["expectedVerifyStatus"]
                        )
                elif c["kind"] == "hash-bucket":
                    self.assertEqual(authenticate(c), "unreachable")
                    self.assertEqual(c["hash"].hex(), v["expectedDigestHex"])
                else:
                    self.assertEqual(authenticate(c), "unsigned")

                if c["codec"] == 0:
                    with self.assertRaisesRegex(ValueError, "unsupported codec"):
                        dispatch(c)
                    counts[1] += 1
                    continue
                if c["codec"] == 1:
                    doc = json.loads(decode64(dispatch(c)["data"]))
                else:
                    self.assertEqual(dispatch(c), {"codec": "fhir", "pack": "Base"})
                    reader = BaseReader(self.base, c["payload"])
                    doc = reader.decode()
                    if "trace" in v:
                        self.assertEqual(v["baseSha256"], BASE)
                        self.assertEqual(reader.trace, v["trace"])
                if "expectedJson" in v:

                    def preserving(text):
                        return json.loads(text, parse_float=lambda n: ("number", n))

                    self.assertEqual(preserving(exact_json(doc)), preserving(v["expectedJson"]))
                elif "expectedEntries" in v:
                    self.assertEqual(len(doc["bundle"]["entry"]), v["expectedEntries"])
                else:
                    expected = {
                        k: v["expected" + k.title()]
                        for k in ("shlink", "bundle")
                        if "expected" + k.title() in v
                    }
                    self.assertEqual(doc, expected)
                counts[2] += 1
        self.assertEqual(counts, [16, 3, 11])

    def test_production_temperature(self):
        block = (ROOT / "spec/fhir-codec/VECTORS.md").read_text().split("```json")[-1].split("```")[0]
        data = json.loads(block)
        wire = bytes.fromhex(data["production_reference"]["prod_wire_a0_hex"])
        expected = json.loads(data["cards"][0]["input_json"], parse_float=lambda n: ("number", n))
        self.assertEqual(BaseReader(self.base, wire).decode(), expected)

    def test_restore_local_ids(self):
        suffix = "9" * 64
        entries = [
            {"fullUrl": "resource:" + suffix, "resource": {"contained": [{"id": "c"}]}},
            {"fullUrl": "urn:example:test", "resource": {"id": "k"}},
            {"resource": {"resourceType": "Bundle", "entry": [{"fullUrl": "resource:5", "resource": {}}]}},
        ]
        restore_local_ids({"resourceType": "Bundle", "entry": entries})
        self.assertEqual(entries[0]["resource"], {"id": suffix, "contained": [{"id": "c"}]})
        self.assertEqual(entries[1]["resource"]["id"], "k")
        self.assertNotIn("id", entries[2]["resource"]["entry"][0]["resource"])
        for url in ["RESOURCE:1", "resource:", "resource:04", "resource:-1", "resource:１", "resource:" + suffix + "1"]:
            with self.assertRaisesRegex(ValueError, "invalid local fullUrl"):
                restore_local_ids({"resourceType": "Bundle", "entry": [{"fullUrl": url, "resource": {}}]})
        for resource in [None, {"id": "0"}, {"id": "9"}]:
            with self.assertRaisesRegex(ValueError, "missing resource or redundant"):
                restore_local_ids({"resourceType": "Bundle", "entry": [{"fullUrl": "resource:0", "resource": resource}]})

    def test_corrupt(self):
        with self.assertRaisesRegex(ValueError, "SHA-256 mismatch"):
            verify_mkv1_object(BASE, (OBJECTS / (BASE + ".bin")).read_bytes() + b"!")
        with self.assertRaisesRegex(ValueError, "uninstalled specialty Pack"):
            BaseReader(self.base, b"SH2\xf7" + bytes(36))

    @unittest.skipUnless(CRYPTO, "cryptography disabled")
    def test_auth(self):
        for v in self.cases.values():
            if "jwks" not in v:
                continue
            b = bytes.fromhex(v["cardHex"])
            c = parse(b)
            keys = v["jwks"]["keys"]
            if c["issuer"]:
                self.assertEqual(authenticate(c, keys, "wrong.example"), "key-not-found")
            for bad in [dict(use="enc"), dict(key_ops=["sign"]), dict(kty="RSA"), dict(alg="ES256")]:
                self.assertEqual(authenticate(c, [keys[0] | bad], ISSUER), "key-not-found")
            changed = parse(card(b[:-3] + bytes([b[-3] ^ 1])))
            self.assertEqual(authenticate(changed, keys, ISSUER), "bad-sig")
            self.assertEqual(
                authenticate(parse(card(b[:3] + b"\x02" + b[4:-2])), keys, ISSUER), "unsupported-alg"
            )
            self.assertEqual(authenticate(c | {"signature": c["signature"][:-1]}, keys, ISSUER), "bad-sig")
            if c["bound"]:
                self.assertEqual(authenticate(c, keys, ISSUER), "signature-only-binding-unchecked")
                self.assertEqual(authenticate(c, keys, ISSUER, b"wrong"), "unbound")

    def test_invalid(self):
        for s in ["１２３", "AB", "b/AA==", "b/AB", "b/a+", "b/a/", "b/a b", "9" * 17, "000\u00a0"]:
            with self.assertRaises(ValueError):
                transport("shc2:/" + s)
        for raw in [
            b"\x80\0",
            b"\x81\0",
            b"\x80" * 8 + b"\1",
            b"\xff" * 7 + b"\x10",
            bytes(32),
            b"\x80\0\2\4\1" + bytes(10),
            *(bytes([n]) for n in range(120, 128)),
        ]:
            with self.assertRaises(ValueError):
                parse(card(raw))
        for bad in [
            b"",
            b"\xff",
            b"foo/..",
            b"/foo",
            b"foo/",
            b"foo bar",
            b"https://example.com",
            b"a@b",
            b"foo#bar",
        ]:
            with self.assertRaises(ValueError):
                parse(card(b"\x80\0\1" + bytes([len(bad)]) + bad + bytes(16) + b"\1"))
        for raw in [b"\2SH2\4\1" + bytes(4), b"\2SH2\xf7" + bytes(35), b"\x80\1", bytes(33)]:
            with self.assertRaises(ValueError):
                dispatch(parse(card(raw)))
        self.assertEqual(dispatch(parse(card(b"\2SH2\4" + bytes(5))))["pack"], "Base")
        self.assertEqual(parse(card(b"\xff" * 7 + b"\x0f"))["codec"], 2**53 - 1)


if __name__ == "__main__":
    unittest.main()
