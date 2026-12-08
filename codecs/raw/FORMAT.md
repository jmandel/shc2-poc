# `raw` Wire Format (v1)

> Standing: Normative · Wire format

This document specifies registered codec `id: 1` (`0x01`, `raw`), the **built-in zero-dependency raw-bytes identity codec** for SHC2.

`raw` requires **zero WebAssembly** and defines **zero framing bytes**: `codec_input` IS the exact verbatim payload byte sequence (`0` or more arbitrary bytes). Because `raw` imposes no JSON-only restriction, the SHC2 authentication envelope (`ES384`, `ML-DSA-65`, `hash-check`, and `binds_sha256` preview binding) can authenticate **any binary artifact** — PDFs, DICOM studies, C-CDA XML, HL7 v2 messages, signed WASM modules, or plain UTF-8 FHIR JSON — with the exact same trust and revocation stack.

## 1. Wire Framing

```text
+-------------------------------------------------------------------+
| verbatim arbitrary payload bytes (0 or more bytes, zero framing)  |
+-------------------------------------------------------------------+
```

There is **no header byte**, **no length prefix**, and **no media-type prefix**:

- `encodeRawBytes(bytes) == bytes`
- `decodeRawBytes(bytes).rawBytes == bytes`

## 2. Built-in Execution & Host Policy

Readers decode `codec_id == 1` (`0x01`) directly at the host/envelope layer without loading or instantiating a WebAssembly module (`0 B` WASM, `0 B` linear memory). Hosts MUST still enforce configured `maxInputBytes` and `maxOutputBytes` runtime policy limits before returning `rawBytes`.

## 3. Clinical FHIR Convention

By convention in clinical SHC2 flows, a `raw` (`id: 1`) payload MAY contain UTF-8 RFC 8259 JSON conforming to the standard card-contents envelope `{ "bundle"?: Bundle, "shlink"?: EmbeddedLink }`:

1. A clinical reader inspects `rawBytes`: if the first non-ASCII-whitespace byte is `{` (`0x7b`), the bytes decode cleanly as strict UTF-8, and the parsed root object satisfies the `{ "bundle"?, "shlink"? }` contract (with `preserveOriginalIds: true`), the reader surfaces `bundle` and/or `shlink` alongside `rawBytes`.
2. Any other byte sequence (PDF, PNG, DICOM, XML, arbitrary binary, non-FHIR JSON, or empty bytes) MUST NOT be rejected as malformed by `raw`: it decodes cleanly as verified opaque `rawBytes`. Readers MUST NOT polyglot-sniff arbitrary bytes into executable or active web content types (e.g., HTML/SVG).

## 4. Test Vectors

Checked wire-format test vectors (covering FHIR JSON, embedded SHLink, PDF header bytes, arbitrary non-UTF-8 binary bytes, and empty payloads) live in [`vectors/passthrough.json`](vectors/passthrough.json).
