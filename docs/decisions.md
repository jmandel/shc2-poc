# Decisions before the first release

This is a proposal for review. The [design](proposal/design.md) describes the architecture and the [measurement report](../measurements/proposal-bench/report.md) records the tradeoffs.

## Settled for the pilot

- **One FHIR codec.** Reuse id 2 during development. Freeze the decoder, Base and the [wire contract](../spec/fhir-codec/SPEC.md) together for release. A specialty card carries the complete SHA-256 of one manifest. This costs 31 bytes over implicit Base and removes dependence on catalog ordering.
- **One default per type.** A release offers nine choices. Readers can separately add European IPS, which includes ordinary IPS. The two-byte advantage on one regional sample is too little evidence to require it. Readers can also pin a separate catalog. Unknown digests fail offline.
- **One encoding.** Select by intended use. Compare Packs during publication. The default won or tied on all 63 original specialty cases with the optional regional choice excluded. External dental referrals show why this result needs broader testing.
- **One core definition.** Authors review open and strict forms together. Both require the core. A generic record carries no specialty assertion. Readers assess clinical conformance separately from successful decompression and [authentication](../spec/auth.md).
- **Explicit selection.** A large card remains valid. Only the issuer can authorize a change to its contents. Apply each named operation to the Bundle, show its effects and check again before encoding.

## Before a public launch

1. Obtain independent implementations of the range coder, Pack loader and decoder. The vector checker and WASM replay exercise different checks but still rely on the reference engine for full decoding.
2. Validate with independent issuers and readers. The 42 external inputs cost 0.54% more in aggregate than v2. [Perturbations](proposal/perturbations.md) saved almost nothing outside the UUID cases and lost two V40 fits on balance. Test irregular timestamps, longer documents, additional clinical systems and real equipment exports. Review thinning safety separately with each community.
3. Agree on FHIR validation policy, particularly unknown extensions and modifier semantics. The lab checks declared constraints and assumes valid underlying FHIR. Compression predictions never authorize a clinical claim.
4. Resolve terminology redistribution rights and document upstream sourcing. The build starts from [pinned assets](../tools/assets-manifest.json). The insurance vocabulary is a binary input. Regenerating the text dictionaries from different distributions of the R4 package can change the bytes.
5. Exercise device memory, worst-case timing and recovery on low-end hardware. The catalog occupies 8.34 MB on disk. The measured decoder reached about 118 MB of linear memory after opening every Pack. A tab installation is temporary. Production clients need durable storage, authenticated release updates, rollback and a retention policy for older digests.
6. Review [reader trust decisions](../spec/reader.md), [sandbox limits](security.md) and [linked records](../spec/linked-records.md) independently. A disconnected reader can decompress an installed card without knowing its latest revocation status.
