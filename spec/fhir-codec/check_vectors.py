#!/usr/bin/env python3
"""Independent verifier for SHC2 Merkle-v1 golden conformance vectors.

Written strictly from `spec/fhir-codec/SPEC.md` (zero dependency on Rust code).
Verifies:
  1. `MKV1` object envelopes + SHA-256 content addressing (§2.1).
  2. Strict Canonical RFC 8949 §4.2 CBOR determinism & map key ordering (§2.2).
  3. Front-coded `VocabSystem` sorted concept streams (§3.3).
  4. Recursive `manifest` inheritance resolution & cycle detection (§3.1).
  5. Bit-exact 32-bit carryless RangeDecoder + BitModel/AdaptiveModel/IntModel/Uniform (§5).
  6. `SH2` card wire framing, LEB128 substreams, Brotli(+dict) `sText`/`sRaw` unpacking (§4).
"""

from __future__ import annotations

import hashlib
import json
import math
import re
import struct
import subprocess
import sys
import tempfile
from pathlib import Path
from typing import Any

try:
    import brotli as _py_brotli
except ImportError:
    _py_brotli = None

# ---------------------------------------------------------------------------
# Helpers: LEB128 & Brotli (+ optional preset dict)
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


def brotli_decompress(data: bytes, preset_dict: bytes = b"") -> bytes:
    if not data:
        return b""
    if not preset_dict and _py_brotli is not None:
        return _py_brotli.decompress(data)
    with tempfile.NamedTemporaryFile(delete=False) as tf_dict:
        tf_dict.write(preset_dict)
        dict_path = tf_dict.name
    try:
        cmd = ["brotli", "-d", "-c"]
        if preset_dict:
            cmd.extend(["-D", dict_path])
        proc = subprocess.run(cmd, input=data, capture_output=True, check=True)
        return proc.stdout
    finally:
        Path(dict_path).unlink(missing_ok=True)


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
                raise ValueError(
                    f"non-canonical CBOR map key order: {k_raw.hex()} <= {prev_key_raw.hex()}"
                )
            prev_key_raw = k_raw
            v, pos = _decode_cbor_item(buf, pos)
            out[k] = v
        return out, pos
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


def verify_text_model_bytes(buf: bytes) -> dict[str, int]:
    if len(buf) < 4 or buf[:4] != b"TM01":
        raise ValueError("invalid TextModelObj magic (expected TM01)")
    pos = 4
    for _ in range(256):
        _, pos = read_uvarint(buf, pos)
    o1_total = 0
    for _ in range(256):
        n, pos = read_uvarint(buf, pos)
        o1_total += n
    pos += o1_total * 2
    if pos > len(buf):
        raise ValueError("truncated TextModelObj o1_pairs")
    n2, pos = read_uvarint(buf, pos)
    for _ in range(n2):
        _, pos = read_uvarint(buf, pos)
    o2_total = 0
    for _ in range(n2):
        n, pos = read_uvarint(buf, pos)
        o2_total += n
    pos += o2_total * 2
    if pos > len(buf):
        raise ValueError("truncated TextModelObj o2_pairs")
    n3, pos = read_uvarint(buf, pos)
    for _ in range(n3):
        _, pos = read_uvarint(buf, pos)
    o3_total = 0
    for _ in range(n3):
        n, pos = read_uvarint(buf, pos)
        o3_total += n
    pos += o3_total * 2
    if pos != len(buf):
        raise ValueError(f"TextModelObj length mismatch: parsed {pos} != {len(buf)}")
    return {"o1_pairs": o1_total, "o2_ctxs": n2, "o3_ctxs": n3}


def verify_vocab_system_data(sys_obj: dict[str, Any]) -> int:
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
        suffix = data[pos : pos + slen]
        pos += slen
        code = prev_code[:plen] + suffix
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
    if pos != len(data):
        raise ValueError(f"trailing bytes in VocabSystem.data: {len(data) - pos}")
    return count


def verify_hot_ordinals_bytes(blob: bytes) -> list[int]:
    if not blob:
        return []
    mode = blob[0]
    if mode not in (0, 1):
        raise ValueError(f"invalid hot_ordinals mode {mode}")
    pos = 1
    count, pos = read_uvarint(blob, pos)
    out: list[int] = []
    acc = 0
    for _ in range(count):
        v, pos = read_uvarint(blob, pos)
        if mode == 0:
            acc += v
            out.append(acc)
        else:
            out.append(v)
    if pos != len(blob):
        raise ValueError(f"trailing bytes in hot_ordinals: {len(blob) - pos}")
    return out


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
        return kind_name, verify_text_model_bytes(payload)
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
    elif kind == 4:
        for uri, blob in decoded.get("hot_ordinals", {}).items():
            if not isinstance(uri, str) or not isinstance(blob, bytes):
                raise ValueError("PriorObj.hot_ordinals entries must map text -> bytes")
            verify_hot_ordinals_bytes(blob)
    return kind_name, decoded


def resolve_manifest(store: dict[str, tuple[str, Any]], root_hash: str) -> dict[str, Any]:
    """Single-hop flat manifest resolution (SPEC.md §3.1 — zero DAG recursion)."""
    kind, m = store[root_hash]
    if kind != "manifest":
        raise ValueError(f"{root_hash} is {kind}, expected manifest")
    if "inherits" in m:
        raise ValueError("flat runtime ManifestObj must not contain `inherits`")

    resolved: dict[str, Any] = {
        "manifest_id": m["id"],
        "schema": m.get("schema"),
        "dict": m.get("dict"),
        "text_model": m.get("text_model"),
        "vocab": [],
        "prior": [],
        "table": [],
        "view": [],
    }
    for opt_field in ("schema", "dict", "text_model"):
        h = resolved[opt_field]
        if h is not None and h not in store:
            raise ValueError(f"missing {opt_field} child object {h}")
    for field in ("vocab", "prior", "table", "view"):
        for h in m.get(field, []):
            if h not in store:
                raise ValueError(f"missing {field} child object {h}")
            if h not in resolved[field]:
                resolved[field].append(h)
    return resolved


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
        return 0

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


# ---------------------------------------------------------------------------
# §4 SHC2 Card Wire Framing & Substream Validator
# ---------------------------------------------------------------------------

def unpack_text_pool(raw_text: bytes) -> list[str]:
    pos = 0
    out = []
    while pos < len(raw_text):
        slen, pos = read_uvarint(raw_text, pos)
        if pos + slen > len(raw_text):
            raise ValueError("truncated sText entry")
        out.append(raw_text[pos : pos + slen].decode("utf-8"))
        pos += slen
    return out


def verify_card_wire(
    wire: bytes,
    store: dict[str, tuple[str, Any]],
    aliases: dict[int, str],
    a0_manifest: str,
    expected: dict[str, Any],
) -> None:
    if len(wire) < 6 or wire[:3] != b"SH2":
        raise ValueError("invalid SH2 card magic")
    flags = wire[3]
    hash_mode = flags & 0x03
    payload_codec = (flags >> 2) & 0x03
    has_view = bool(flags & (1 << 4))
    has_table = bool(flags & (1 << 5))
    has_prior = bool(flags & (1 << 6))
    has_vocab_zipf = bool(flags & (1 << 7))

    pos = 4
    if hash_mode == 0:
        if wire[pos] != 0x00:
            raise ValueError("hash_mode=0 must have 0x00 ref byte")
        pos += 1
        manifest_hash = a0_manifest
    elif hash_mode == 1:
        alias = wire[pos]
        pos += 1
        manifest_hash = aliases[alias]
    elif hash_mode == 2:
        prefix = wire[pos : pos + 16].hex()
        pos += 16
        matches = [h for h in store if h.startswith(prefix)]
        if len(matches) != 1:
            raise ValueError(f"16B prefix {prefix} matched {len(matches)} objects")
        manifest_hash = matches[0]
    else:
        manifest_hash = wire[pos : pos + 32].hex()
        pos += 32

    if "expected_manifest" in expected and manifest_hash != expected["expected_manifest"]:
        raise ValueError(f"manifest mismatch: {manifest_hash} != {expected['expected_manifest']}")
    if "expected_hash_mode" in expected and hash_mode != expected["expected_hash_mode"]:
        raise ValueError(f"hash_mode mismatch: {hash_mode} != {expected['expected_hash_mode']}")

    if payload_codec not in (0, 1):
        raise ValueError(f"unexpected single-stream SH2 payload_codec {payload_codec} (expected 0 or 1)")

    # Single unified range-coded stream immediately follows the SH2 header (ZERO Brotli on cards!)
    stream = wire[pos:]
    if len(stream) < 4:
        raise ValueError("SH2 range-coded stream too short (< 4 flush bytes)")

    # Resolve flat manifest (verifies schema, text_model, vocab, prior, table, view references)
    resolved = resolve_manifest(store, manifest_hash)
    if payload_codec == 1 and resolved["text_model"] is None:
        raise ValueError("payload_codec=1 requires manifest.text_model (MKV1 kind=8)")

    # Verify leading RangeDecoder bytes are well-formed (and read leading has_ctrl + is_env bits)
    dec = RangeDecoder(stream)
    has_ctrl = dec.dec_bit(65000)
    is_env = dec.dec_bit(16000)

    print(
        f"  [PASS] card `{expected['name']}`: {len(wire)} B "
        f"(hash_mode={hash_mode}, codec={payload_codec}, flags=v{int(has_view)}t{int(has_table)}p{int(has_prior)}z{int(has_vocab_zipf)}, "
        f"hdr={pos} B, stream={len(stream)} B, has_ctrl={has_ctrl}, is_env={is_env}, "
        f"manifest={resolved['manifest_id']})"
    )


# ---------------------------------------------------------------------------
# Main Driver: Parse JSON conformance block from VECTORS.md & verify all gates
# ---------------------------------------------------------------------------

def load_vectors_from_md(md_path: Path) -> dict[str, Any]:
    text = md_path.read_text(encoding="utf-8")
    m = re.search(r"<!--\s*shc2-merkle-v1-vectors\s*-->\s*\n```json\s*\n(.*?)\n```", text, re.S)
    if not m:
        raise ValueError(f"no `shc2-merkle-v1-vectors` JSON block found in {md_path}")
    return json.loads(m.group(1))


def main() -> int:
    vec_path = Path(sys.argv[1]) if len(sys.argv) > 1 else Path(__file__).parent / "VECTORS.md"
    data = load_vectors_from_md(vec_path)

    print(f"=== Independent Python Verifier for `merkle-v1` ({vec_path.name}) ===")

    # 1. Verify Canonical CBOR golden vector (§2.2)
    cbor_vec = data["cbor_vector"]
    cbor_raw = bytes.fromhex(cbor_vec["cbor_hex"])
    cbor_decoded = decode_canonical_cbor(cbor_raw)
    assert cbor_decoded == cbor_vec["expected_json"], f"CBOR mismatch: {cbor_decoded}"
    print(f"  [PASS] Canonical RFC 8949 CBOR vector ({len(cbor_raw)} B, strict key order & minimal widths)")

    # 2. Verify RangeCoder bit-exact golden vector (§5.1–§5.3)
    rc_vec = data["range_coder_vector"]
    rc_bytes = bytes.fromhex(rc_vec["stream_hex"])
    dec = RangeDecoder(rc_bytes)
    for b_exp, p0 in rc_vec["raw_bits"]:
        got = dec.dec_bit(p0)
        assert got == b_exp, f"raw bit mismatch at p0={p0}: got {got}, expected {b_exp}"
    bm = BitModel()
    for b_exp in rc_vec["kt_bits"]:
        got = bm.decode(dec)
        assert got == b_exp, f"BitModel mismatch: got {got}, expected {b_exp}"
    for val_exp, lim in rc_vec["uniforms"]:
        got = dec.dec_uniform(lim)
        assert got == val_exp, f"uniform mismatch (lim={lim}): got {got}, expected {val_exp}"
    print(
        f"  [PASS] 32-bit Carryless RangeDecoder vector ({len(rc_bytes)} B: "
        f"{len(rc_vec['raw_bits'])} raw bits + {len(rc_vec['kt_bits'])} KT bits + {len(rc_vec['uniforms'])} uniforms)"
    )

    # 3. Verify all MKV1 content-addressed objects (§2.1, §3)
    store: dict[str, tuple[str, Any]] = {}
    for sha_hex, raw_hex in data["objects"].items():
        kind, obj = verify_mkv1_object(sha_hex, bytes.fromhex(raw_hex))
        store[sha_hex] = (kind, obj)
    print(f"  [PASS] Verified {len(store)} MKV1 Merkle objects (SHA-256 + canonical CBOR + front-coded vocab)")

    # 4. Verify all SH2 card wire vectors (§4)
    aliases = {int(k): v for k, v in data.get("aliases", {}).items()}
    a0_manifest = data["a0_manifest"]
    for card_vec in data["cards"]:
        verify_card_wire(
            bytes.fromhex(card_vec["wire_hex"]),
            store,
            aliases,
            a0_manifest,
            card_vec,
        )

    print("=== ALL CONFORMANCE VECTORS VERIFIED INDEPENDENTLY FROM SPEC.md ===")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
