# `fhir-generic`: Base Pack samples and helpers

This folder no longer holds a codec. Any FHIR Bundle (R4 to R6) that fits no clinical Pack is encoded by the shared FHIR Codec (`fhir`, registry ID 2, [spec](../../spec/fhir-codec/SPEC.md)) with the Base Pack, whose pieces are listed at <https://lab.smarthealth.cards/packs/inspector/#a0-baseline>. The old `/codecs/fhir-generic/` page redirects to the Packs page.

What is still here, and who uses it:

- [`examples/`](examples/): six Base Pack sample cards (`{ bundle?, shlink? }`): childhood immunizations, a 4-dose immunization record, a BMP + CBC lab panel, an R5 medication summary, an IPS with external URLs, and a link-only card. `tools/codec-catalog.ts` measures them for the Packs page, Viewer, Compose and Evidence page.
- [`prepare.ts`](prepare.ts): `prepareBundle()`, which rewrites internal references to `resource:N`, drops the then-redundant resource ids, and can strip generated narratives. Used by the site data generator, the demo issuer and tests; Compose uses the equivalent `src/prepare.ts`.
- [`budget.ts`](budget.ts): Compose trimming steps for Bundles with no clinical Pack: strip generated XHTML narratives, then strip server `meta` timestamps and versions. Both remove content the decoder does not restore, so neither is labelled lossless.
- [`types.ts`](types.ts): internal TypeScript types for these helpers.
- [`codec.json`](codec.json): FHIR version and Bundle type (`any` / `any`).
