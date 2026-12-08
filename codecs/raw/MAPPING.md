# `raw` FHIR Convention & Mapping

> Standing: Normative · FHIR mapping

This document specifies how built-in codec `id: 1` (`raw`) relates to clinical FHIR Bundles and arbitrary binary payloads.

## 1. Verbatim Identity Semantics

`raw` is an **exact byte-for-byte identity** over arbitrary byte sequences:

- **No WASM module:** `id: 1` (`0x01`) is built into the SHC2 envelope/host layer (`decodeRawBytes` / `encodeRawBytes` in [`src/host.ts`](../../src/host.ts)).
- **Arbitrary binary bytes:** PDFs, DICOM objects, C-CDA XML, HL7 v2, WebAssembly binaries, or opaque blobs pass through byte-for-byte unchanged under the SHC2 signing and revocation envelope (`ES384`, `ML-DSA-65`, `hash-check`, `binds_sha256`).
- **Zero transformation:** No compression, reference rewriting, terminology hydration, or whitespace normalization is applied.

## 2. Optional FHIR JSON Convention

When an issuer uses `raw` (`id: 1`) to carry plain FHIR JSON (for example, inside multi-hundred-megabyte `.shc2` / `.shc2.gz` files or SMART Health Links where zero-dependency archival readability is desired), the conventional payload shape is UTF-8 JSON matching `{ "bundle"?: <Bundle>, "shlink"?: {...} }`:

- Every JSON property, extension, narrative, contained resource, `Bundle.type`, `Bundle.meta`, `Bundle.identifier`, `Bundle.timestamp`, and original `fullUrl` / relative reference across FHIR R4, R4B, R5, and R6 passes through verbatim (`preserveOriginalIds: true`).
- When a `raw` payload does not match that JSON shape, clinical readers treat it cleanly as verified opaque `rawBytes` rather than failing.

## 3. Derived-Artifact Provenance

`raw` emits **zero** codec-derived observations, summaries, or computed resources.
