# `raw`

> Standing: Explanation · Codec overview

`raw` (registered codec id `1`, `0x01`) is the **built-in zero-dependency raw-bytes identity codec** for SHC2. It requires **zero WebAssembly** and adds **zero framing bytes**: `codec_input` IS the exact verbatim payload byte sequence.

Because `raw` carries arbitrary binary bytes rather than restricting the envelope to JSON, the same SHC2 trust stack (`ES384`, `ML-DSA-65`, `hash-check`, and `binds_sha256`) can authenticate PDFs, DICOM objects, C-CDA XML, WASM binaries, or plain UTF-8 FHIR JSON (`{ "bundle"?: ..., "shlink"?: ... }` by clinical convention).

## Codec Identity

<!-- gen:codec-identity:raw -->
| Field | Value |
|---|---|
| Name | `raw` |
| Addressing | registered (id `1`, built-in) |
| Runtime | Built-in envelope identity (`0` B WASM, zero framing) |
| Payload | Arbitrary binary bytes (optional UTF-8 FHIR JSON convention) |
| Declared max memory | 0 B (built-in, no WASM) |
| Canonical | `false` |
| FHIR version / Bundle type | `any` / `any` |
| ABI | `0.2` (codec version `1.0.0`) |
| Preserve original IDs | `true` (baseline opt-out exception) |
| Samples | `1` |
<!-- /gen -->

## Scope & Design

- **Zero-WASM built-in identity:** Decoded and encoded directly in [`src/host.ts`](../../src/host.ts) (`decodeRawBytes` / `encodeRawBytes`) with `0 B` WASM and `0 B` linear memory.
- **Arbitrary binary bytes:** Sign and verify any binary artifact (PDF, PNG, DICOM, XML, WASM, or multi-hundred-MB `.shc2` / `.shc2.gz` / SMART Health Link payloads) without base64-wrapping binary inside FHIR.
- **Clinical FHIR convention:** If the raw bytes strictly decode as UTF-8 JSON matching `{ "bundle"?: Bundle, "shlink"?: EmbeddedLink }` (any FHIR version R4–R6), readers automatically surface the parsed `bundle` and/or `shlink` alongside `rawBytes`.

## Sample Sizes

<!-- gen:sizes:raw -->
| Sample | Entries | FHIR JSON (B) | Raw DEFLATE (B) | DEFLATE QR L | Payload (B) | Card (B) | Ratio | QR (viewer) L / M |
|---|---:|---:|---:|---|---:|---:|---:|---|
| `minimal` | 1 | 470 | 212 | Version 10-L | 470 | 473 | 1.0× | Version 15-L / Version 18-M |
<!-- /gen -->

## Documentation & Files

- **Normative wire format:** [`FORMAT.md`](FORMAT.md)
- **FHIR convention & mapping:** [`MAPPING.md`](MAPPING.md)
- **Optional FHIR JSON convention types & schema:** [`model.d.ts`](model.d.ts), [`model.schema.json`](model.schema.json)
- **Checked test vectors:** [`vectors/passthrough.json`](vectors/passthrough.json)
- **Sample FHIR JSON input:** [`examples/minimal.json`](examples/minimal.json)
- **Host implementation:** [`src/host.ts`](../../src/host.ts) (`decodeRawBytes`, `encodeRawBytes`)

## Test

```bash
bun test codecs/raw/raw.test.ts src/host.test.ts
```
