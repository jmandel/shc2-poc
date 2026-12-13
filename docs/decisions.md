# Decisions before the first release

This is a proposal for review. Start with the [capacity review](review/capacity.md). The [design](proposal/design.md) describes the architecture and the [measurement report](../measurements/proposal-bench/report.md) records the tradeoffs.

## Settled for the pilot

- **One FHIR codec.** Reuse id 2 during development. Freeze the decoder, Base and the [wire contract](../spec/fhir-codec/SPEC.md) together for release. A specialty card carries the complete SHA-256 of one manifest. This costs 31 bytes over implicit Base and removes dependence on catalog ordering.
- **Paired local IDs.** An explicit `resource:7` fullUrl requires the string ID `"7"` on that entry’s resource. The [codec](../spec/fhir-codec/SPEC.md#4-card-format) checks the pair and transmits the number once. This lets a self-recorded log carry a Patient without demographics. Assign addresses after ordering and preserve pairs when filtering. The prelaunch change retains codec ID 2. Readers and issuers need the same build.
- **One default per type.** A release offers nine choices. Readers can separately add European IPS, which includes ordinary IPS. The two-byte advantage on one regional sample is too little evidence to require it. Readers can also pin a separate catalog. Unknown digests fail offline.
- **One encoding.** Select by intended use. Compare Packs during publication. The default won or tied on all 63 original specialty cases with the optional regional choice excluded. External dental referrals show why this result needs broader testing.
- **One core definition.** Authors review open and strict forms together. Both require the core. A generic record carries no specialty assertion. Readers assess clinical conformance separately from successful decompression and [authentication](../spec/auth.md). [Recognition signals](recognition.md) identify likely uses for local checks. A view can inspect partial evidence even when the core fails.
- **Explicit selection.** A large card remains valid. Only the issuer can authorize a change to its contents. Apply each named operation to the Bundle, show its effects and check again before encoding.

- **Optional authentication.** Unsigned content remains usable when policy allows. Prefer ML-DSA-65 on files or shared lists. Treat ES384 as transitional. The viewer checks available demo evidence locally and asks before contacting a new issuer. A deployment must specify trusted keys, list age, disclosure and migration dates. See the [privacy model](security.md).

## Before a public launch

1. Obtain a complete second decoder. The [independent Python implementation](../spec/vectors/README.md) exercises complete Base cards, both signature algorithms, primitive streams and selected malformed cases. Specialty views and many column paths still depend on the reference engine. Eliminate dependence on source routines for a standalone specification.
2. Validate with independent issuers and readers. The [held-out evaluation](../measurements/next/README.md) includes unfamiliar guides and device traces. Most long documents still overflow V40. Test the [ordering recipe](../cards/order/README.md) with other producers and review the clinical consequences of each optional thinning step separately.
3. Resolve extension and modifier policy. The [external validation runs](../cards/README.md) distinguish card-specific constraints from underlying FHIR and IG validation. Fix the two recorded insurance example issues before claiming C4DIC conformance. Keep the original cases frozen for comparison.
4. Resolve terminology redistribution rights. The offline build now regenerates both dictionaries and the insurance vocabulary from [documented inputs](../tools/repro/README.md) and compares them with the committed bytes.
5. Exercise memory, timing, eviction and recovery on low-end devices and scan physical prints. The measured full catalog occupies 8.34 MB. WASM linear memory reached 118.5 MB after opening all Packs on a tiny Bundle and 155.2 MB over the examples. These figures exclude the host. The browser lab uses a temporary installation. Production clients need authenticated updates, durable storage, rollback and a retention policy for older digests.
6. Review [reader trust decisions](../spec/reader.md), [sandbox limits](security.md) and [linked records](../spec/linked-records.md) independently. A disconnected reader can decompress an installed card without knowing its latest revocation status.
