# `raw` Wire Format (v1)

> Standing: Normative · Wire format

The registered `raw` codec (ID `1`, `0x01`) takes zero or more arbitrary bytes as `codec_input` and returns them unchanged. The enclosing card provides framing and optional authentication.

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

Readers decode `codec_id == 1` (`0x01`) directly at the host/envelope layer without loading or instantiating a WebAssembly module. Hosts MUST still enforce configured `maxInputBytes` and `maxOutputBytes` runtime policy limits before returning `rawBytes`.

## 3. Clinical FHIR Convention

By convention in clinical SHC2 flows, a `raw` (`id: 1`) payload MAY contain UTF-8 RFC 8259 JSON conforming to the standard card-contents envelope `{ "bundle"?: Bundle, "shlink"?: EmbeddedLink }`:

1. A clinical reader inspects `rawBytes`: if the first non-ASCII-whitespace byte is `{` (`0x7b`), the bytes decode cleanly as strict UTF-8, and the parsed root object satisfies the `{ "bundle"?, "shlink"? }` contract (with `preserveOriginalIds: true`), the reader surfaces `bundle` and/or `shlink` alongside `rawBytes`.
2. Any other byte sequence (PDF, PNG, DICOM, XML, arbitrary binary, non-FHIR JSON, or empty bytes) MUST NOT be rejected as malformed by `raw`: it decodes cleanly as verified opaque `rawBytes`. Readers MUST NOT polyglot-sniff arbitrary bytes into executable or active web content types (e.g., HTML/SVG).

## 4. Test Vectors

Checked wire-format test vectors (covering FHIR JSON, embedded SHLink, PDF header bytes, arbitrary non-UTF-8 binary bytes, and empty payloads) live in [`vectors/passthrough.json`](vectors/passthrough.json).
