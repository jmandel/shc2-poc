# `raw-json` Wire Format (v1)

> Standing: Normative · Wire format

This document specifies the wire format encoded and decoded by `raw-json` v1 (registered codec id `0x01`, pure-Rust `#![no_std]` WASM source in [`rust/`](rust/)).

`raw-json` is the **eternal zero-dependency pass-through codec** for SHC2: its wire bytes are **verbatim UTF-8 JSON** representing the standard CODEC-ABI v0.2 card-contents envelope `{ "bundle"?: ..., "shlink"?: ... }`. It embeds zero dictionaries, zero schema tables, and zero compression layers, making it ideal for multi-hundred-megabyte `.shc2` / `.shc2.gz` / SMART Health Link payloads, debugging, and long-term archival interoperability.

Because whitespace and key ordering are preserved verbatim, `raw-json` is declared **non-canonical** (`canonical: false`) and opts out of `resource:N` rewriting (`preserveOriginalIds: true`).

## 1. Wire Framing

```text
+-------------------------------------------------------------------+
| verbatim UTF-8 RFC 8259 JSON: { "bundle"?: ..., "shlink"?: ... }  |
+-------------------------------------------------------------------+
```

There is **no header byte** and **no framing prefix**: `shc_encode(utf8_json) == utf8_json` and `shc_decode(utf8_json) == utf8_json` byte-for-byte.

## 2. Validation Rules (`shc_encode` & `shc_decode`)

Both `shc_encode` and `shc_decode` run the identical single-pass `O(1)`-RAM streaming validator before returning the validated slice verbatim:

1. Input MUST be non-empty and valid UTF-8 (`core::str::from_utf8`), else `MALFORMED`.
2. Input MUST obey strict RFC 8259 JSON syntax (no unescaped control characters `< 0x20`, valid escape sequences and UTF-16 surrogate pairs, valid JSON numbers, no trailing tokens after the root value), else `MALFORMED`.
3. JSON nesting depth MUST NOT exceed `MAX_JSON_DEPTH = 128`, else `LIMIT`.
4. The root value MUST be a JSON object containing ONLY `"bundle"` and/or `"shlink"` (at least one present, no duplicate keys, no unknown keys), else `MALFORMED`.
5. If `"bundle"` is present, it MUST be a JSON object containing `"resourceType": "Bundle"` and `"entry": [...]`, else `MALFORMED`.
6. If `"shlink"` is present, it MUST be a JSON object containing non-empty string `"url"` and `"key"` fields, else `MALFORMED`.

## 3. Memory Scaling

`raw-json.wasm` declares **no static `--max-memory` cap** and performs **zero heap allocations** and **zero payload copies** during validation. Memory ceilings are enforced exclusively by host runtime policy.

## 4. Test Vectors

Checked wire-format test vectors live in [`vectors/passthrough.json`](vectors/passthrough.json).
