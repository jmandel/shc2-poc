# `raw`

`raw` (registry ID `1`, written in a card as the byte `0x01`) is the built-in raw-bytes codec. It has no WebAssembly module and adds no framing: the card's codec input is the payload, byte for byte. Any bytes are valid, so the card's signature and revocation checks (`ES384`, `ML-DSA-65`, hash lists, `binds_sha256`) can cover a PDF, DICOM object, C-CDA XML or plain UTF-8 FHIR JSON.

## FHIR JSON convention

When the bytes are UTF-8 JSON of the shape `{ "bundle"?: Bundle, "shlink"?: EmbeddedLink }` (any FHIR version, R4 to R6), readers show the parsed `bundle` and/or `shlink` next to the raw bytes. Every property, extension, narrative, contained resource, `fullUrl` and reference passes through unchanged: nothing is compressed, rewritten or added. Any other bytes are shown as verified opaque bytes, not rejected. [`FORMAT.md`](FORMAT.md) §3 states the rule.

## Files

- [`FORMAT.md`](FORMAT.md): the wire format (normative).
- [`vectors/passthrough.json`](vectors/passthrough.json): test vectors, checked by [`raw.test.ts`](raw.test.ts).
- [`examples/minimal.json`](examples/minimal.json): a minimal FHIR JSON payload.
- Implementation: `decodeRawBytes` / `encodeRawBytes` in [`src/host.ts`](../../src/host.ts).

```bash
bun test codecs/raw/raw.test.ts src/host.test.ts
```
