# SHC2 technical review

**Recommend merging the proposal for technical review. Defer the public format freeze and production use.** This assessment covers `codex/shc2-public-review` through `a6ea0c5` on December 12, 2026. Later changes record the review. The [tracker](../../PLAN.md) links individual acceptance checks.

## What changed?

Relative to [main and the previous proposal](baseline.md), the main compression gains come from the earlier work on one FHIR codec, shared data, prediction and representation. Compared with main, 69 original cards fell from 65,924 to 59,263 bytes, a 10.1% saving. At V25-L with a viewer prefix and 40-byte reserve, 49 fit instead of 47. Four external cases fail exactness on main. Their sizes cannot be treated as equivalent results.

The new branch held the prior proposal's card sizes on the full 121-row replay. It adds a public gallery and labs, a worked independent publication, explicit preparation and profile checks, evidence disclosure controls, a second reader for selected complete cards, new technical evidence and tighter decoding. Readers reject surplus or noncanonical range termination. Decoder changes require a new release pin even though these valid example bytes stayed the same.

## Which decisions held up?

- Keep one required clinical core, generate open and strict forms and review both. Check the contents locally. A profile hint can be absent or wrong. The vaccination exercise added its own clinical requirements and used Base successfully. A SMART Health Link alone gives the reader no Bundle to check.
- Use an implicit Base and one full digest for a specialty Pack. A reader pins a catalog and installs the relevant set before seeing a card. Retain European IPS as an extra. Avoid per-issuance Pack searches. The designated Pack never lost to Base on the built-in catalog audit. The [external counterexamples](capacity.md) make that a default, without a universal optimality claim.
- Keep authentication optional. Unsigned data can carry a useful patient report. An inline ES384 signature adds 130 bytes in [the offline walkthrough](journey.md). It is transitional under the [NIST timeline](../security.md#7-post-quantum-readiness-and-es384-transitional-status). ML-DSA-65 supports larger files and signed lists. The viewer checks installed demo evidence first and asks before a new issuer lookup. Downloading a small list can identify the card. The issuer key, list, linked record and clinical evidence answer different questions.
- Keep QR fit independent of conformance. The [browser tests](compose.md) recovered the same oversized signed content after retargeting. Only an explicit issuer operation may omit readings, consolidate codings or substitute a compact representation.

## What remains provisional?

**Compression.** Seven of nine [target loads](capacity.md) met the selected budgets. The annual cycle example needs 115 fewer bytes for V25-L and the 14-day glucose trace needs 716 fewer. Concentrate on repeated dose patterns, sensor residuals and stable clocks. Preserve irregular timing when it matters. Evaluate the next model against new devices and independent issuers. A proposed UUID dictionary helped some examples but made other cards cross a QR limit in the wrong direction.

**Summary design.** All six catalog summaries fit V27-L. Of 13 external summary documents, one fit V33-L and three fit V40-L. In the compact mapping experiment ten fit V33-L and twelve fit V40-L after omitting selected narratives and changing identifiers and references. Those operations can break clinical meaning, profiles and signatures. The subsequent [issuer draft process](../../spec/compact-ips.md) applies stricter safeguards and needs independent clinical review before production use. Keep a route to full records.

**Trust.** For small issuers, prefer shared full-list updates independent of scans. Choose partitioning only after measuring real populations, stale evidence risk and download budgets. The browser simulates a four-digit issuer lookup. An actual deployment needs authenticated key and catalog distribution, acceptable evidence ages, rollover and rollback rules, disclosure policy and an ES384 retirement date. An ML-DSA signature alone cannot establish the security of key provisioning.

## Simplification and its cost

One code path handles the nine use cases, with the public card definition independent of the Pack. The separate publication CLI option avoids adding an experimental Pack to every installation. Retiring compatibility exports, old website measurements and scripts targeting removed pages reduced maintenance. The replacement site checks cover current routes and user journeys. They do not recreate every old calendar-import and pixel alignment assertion. Archived research remains reproducible under its original pins. The [inventory](baseline.md) shows where additional tools, Python coverage and tests cost code.

## Verification record

The original review used release `61208534306d8b5e24df0d79f2a43de8f7cb6c0bc229bb6d6e4bb70d2b229282`. Use [the build and test commands](../../CONTRIBUTING.md) and the [specification test map](../../spec/conformance.md). Runs used Linux x86-64, Bun 1.4.4, Rust 1.99.1, Binaryen 133, Python 3.14.10, Chromium 157, ZBar and HL7 Validator 7.0.6.

| Check | Result |
| --- | --- |
| Clean build | Frozen installation and both generated module and Pack builds from an archive. A second archive at `b8a4ce1` reused those clean outputs, installed dependencies afresh and passed the site build, typecheck and docs checks. Both published Pack locations verified all 65 objects. |
| Reproduction | `bun run determinism:check` reproduced both FHIR modules in separate directories. Rebuilding each ML-DSA module twice also gave identical bytes. The strict shipped-binary scan passed with zero embedded build paths. Rebuilt schema matched. This review used the native pinned toolchain. It did not certify the isolated Docker release process. |
| Reference tests | 900 Bun tests across 81 files with R4 definitions installed, 43 Rust unit tests and 10 integration tests. The later guide and label changes at `a6ea0c5` passed the site build, typecheck, docs checks, both Pack audits and 51 website tests. |
| Interoperability | [30 wire cases](../../spec/vectors/README.md), Python replay with cryptography, WASM comparisons, 18 sequence fixtures, nested residuals and malformed termination checks. Both signatures verified. Five grouped Python tests ran with network denied and without WASM. |
| Clinical examples | `bun run cards:audit-catalog` and `bun run cards:bench` reproduced current outputs. The validator agreed with all 66 named profile outcomes and all eight vaccination outcomes. Eleven extra tests reproduced the effect of rejecting unknown extensions. Full underlying guide issues persist for [two insurance examples](../../cards/README.md). |
| Public workflows | [Participant trials](trials.md), [browser checks](compose.md), [issuer permission test](../../tools/site-qa/evidence.ts) and [gallery exercises](explore.md). ZBar scanned 69 original and 16 preset ES384 symbols generated digitally. The BP and IPS projection comparison matched 9,935 values. Static checks covered 90 pages and 7,635 local links and resources. |
| Measurements | [Three-build replay](baseline.md) and [147 paired comparisons](capacity.md) with exact recovery on this branch. The clean replay initially lacked the external ECG traces. With the documented hash-pinned inputs in place it reproduced the 147 CSV rows byte for byte in 57 seconds. The two suites overlap and must not be summed as independent populations. |

## What would justify public use?

A complete independent decoder for specialty data and a standalone specification, independent clinical and terminology review, redistribution clearance, durable release management and an audited trust model are outstanding. Test memory ceilings, slow devices, actual prints, cameras and human accessibility. Current lab timing and headless browser results cannot settle those questions. Public demo keys are deliberately reproducible. Use synthetic examples only.
