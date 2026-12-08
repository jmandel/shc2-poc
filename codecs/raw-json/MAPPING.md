# `raw-json` FHIR Mapping

> Standing: Normative · FHIR mapping

This document specifies how `raw-json` (registered codec id `1`) maps its wire payload to CODEC-ABI v0.2 card contents JSON. See [`README.md`](README.md#codec-identity) for generated `shc_info()` identity metadata (`fhirVersion: "any"`, `bundleType: "any"`, `canonical: false`, `preserveOriginalIds: true`).

## 1. Identity Card-Contents Mapping (`shc_encode` & `shc_decode`)

`raw-json` is an **exact byte-for-byte identity mapping** over the CODEC-ABI v0.2 card-contents JSON envelope `{ "bundle"?: <Bundle>, "shlink"?: {...} }`:

- `shc_encode(utf8_json) == utf8_json`
- `shc_decode(utf8_json) == utf8_json`

At least one of `"bundle"` or `"shlink"` MUST be present at the root object, with no duplicate or unknown top-level keys. Bare top-level FHIR `Bundle` objects are rejected with `MALFORMED`.

## 2. Verbatim Pass-Through Semantics

`raw-json` performs **zero** transformation, compression, reference rewriting, terminology hydration, or whitespace normalization:

- Every JSON property, extension, narrative, contained resource, `Bundle.type`, `Bundle.meta`, `Bundle.identifier`, `Bundle.timestamp`, `Bundle.link`, and `Bundle.signature` across FHIR R4, R4B, R5, and R6 passes through verbatim.
- Because `raw-json` declares `"preserveOriginalIds": true` in `shc_info()`, hosts allow original server `fullUrl` values, resource `id` values, and relative internal references verbatim without requiring `resource:N` rewriting.
- Readers MAY decode `id: 1` cards either by running `raw-json.wasm` or via the equivalent zero-WASM `O(1)` streaming fast-path (`decodeRawJsonFastPath` in [`src/host.ts`](../../src/host.ts)).

## 3. Derived-Artifact Provenance

`raw-json` emits **zero** codec-derived observations, summaries, or computed resources. Every byte returned by `shc_decode` is identical to the byte sequence passed into `shc_encode`.
