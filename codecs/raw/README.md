# `raw`

Use `raw` for a payload that must travel byte for byte, such as a PDF or an XML document. The recipient needs a way to identify its format.

## FHIR JSON convention

A reader can recognize UTF-8 JSON containing a Bundle, an embedded SMART Health Link or both. The original bytes remain available, including narrative and extensions. A reader can also accept opaque bytes. Check authentication separately before relying on the source. See the [wire format](FORMAT.md) for details.

## Files

- [`FORMAT.md`](FORMAT.md): the wire format (normative).
- [`vectors/passthrough.json`](vectors/passthrough.json): test vectors, checked by [`raw.test.ts`](raw.test.ts).
- [`examples/minimal.json`](examples/minimal.json): a minimal FHIR JSON payload.
- Implementation: `decodeRawBytes` / `encodeRawBytes` in [`src/host.ts`](../../src/host.ts).

```bash
bun test codecs/raw/raw.test.ts src/host.test.ts
```
