# codec-v2 tracker

| Package | State | Branch / commits | Notes |
|---|---|---|---|
| Baseline measurements (harness) | done | merged (a59049c, b9d8b50) | `tools/rigidity/results/77781f1/`; findings H1–H8 in PLAN.md |
| A1 One code path | done | merged c12947d (61d9b99, 320c38a, 3765b31) | A1/A2/A4/A6/H1/H3/H6 fixed; samples −0.5%…+0.07%; decoder .br 231→258 KB (+11%, unexplained) |
| A2 Coding/order/reference robustness | done | merged 086fb08 | residual codings, aliases, display fold, consulting coding, Canonical Order + permutations, sorted date columns, keyed series, entry identity + folding forms, entry extras via `Bundle.entry` (H2), typed primitive extensions (H8), typed sentinel patches, identity map, search with/without rules per profile; harness run `a2`: 0 failures, samples vs b-final −2.1…+0.4% per Pack, dominance vs 77781f1: 71 one-version crossings, none larger; decoder .br ~265 KB |
| B Profile rules and tables | done | merged 8a378ea (23 commits) | 0 failures in full harness (was 336); Pack>Base cases 116→8; compact < verbatim; samples −0.5…−12.8% (cycle-log +0.4%); encode search: median 4→24 ms, p95 →1.1 s |
| C Pack data | done | merged 9f181aa | 0 failures; 47 one-version crossings vs main, none larger; samples −3.7% vs main |
| D Evidence + PROPOSAL.md | review | PROPOSAL.md, figures/ | awaiting owner review |
| Stale per-Pack files cleanup | done | main 944c887 (merged into codec-v2) | Compose keeps derived entries; lossless labels tested |

## Open questions / follow-ups
- From A2 (C resolved): absolute/relative fullUrls are predicted from type+id (deferred identity slot, SPEC §4.5 kind 4); rule-slot per-field patches are in view.rs (SPEC §3.6.8). Still open: fullUrls of resources without an `id` (the harness's refs-absolute invents `/{entry index}` for them; cycle-log readings) stay text; serde_json arbitrary_precision = 12 KB of the decoder (decoder .br now ~273 KB); encode search p95 ≈ 1 s; `Hint<T>` type-level separation not done — property tests + fuzz are the guard.
- cycle-log's remaining cost vs main (traced in C): total 20,186 B vs main 20,592 (−2%), 8 of 20 samples 2–18 B above main. The view mechanism that costs is the per-entry rule-state index stream: it cannot see entry resource types (it is coded before the Bundle), so interleaved Observation/MedicationStatement entries cost ~0.8 bit each (vitals-follow-up: rules on 995 B vs off 887 B; the search keeps off). A general fix is to code rule states after the Bundle with the entry's resource type as context (needs entry types in the Pass-1 view under Canonical Order); not done.
- Package C (done): open-world profile for every Pack; whole-`meta` `defaults` moved to `defaultMetaProfile` + `sliceDefaults.meta`.
- profiles:check Stage 5 reported failing on B's branch (looked for per-codec WASMs); recheck on codec-v2.
- B's encoder falls back to profile 0 if a full reconstruction check fails — a backstop; the proposal should say whether it ever fires (count it in D).
- Decoder WASM (Brotli): 231.6 KB pre-A1 → 257.5 KB A1 → ~265 KB after A2+B. Measured split: serde_json `arbitrary_precision` ≈ 12 KB (number-from-text parsing, i128/u128 visitors, float tables); rest of A1 ≈ 13 KB; A2 ≈ 8 KB. Recovering the 12 KB needs number lexemes carried without `arbitrary_precision` (e.g. marked strings through the engine) — a design change, not done.
- A1's encoder-only "hints": still by discipline (A2 judged a `Hint<T>` type split impractical while slots are in/out values and B/C edit the same files; see A2 report). Guards: Pass-1 view equality and finalize-equals-input over every Pack in the property tests (extended in A2), fuzz test.
- Encode time: each profile is tried with and without rules, the best again without slot patches (C), and table matching now diffs every row sharing a Coding.
- Pack page ledes and the "FHIR Bundle projection" line (C): fixed.
- from-bundle projectors still apply the retired codecs' size caps (ips-full 512-byte strings, 1,024-byte notes, 8 codings per concept, similar elsewhere); now reported as unmapped, but they serve no wire limit: remove or justify.
- ips-full budget steps remove a content-derived UUID v5 `Bundle.identifier` after trimming (retired-codec convention).
- Untagged derived entries (lab phenotypes, US Core BMI without the codec-derived tag) are reported unmapped and left out; owner decision whether Compose should tag them when inputs are present.
- `crates/shc2-merkle/src/bin/bench_merkle.rs` still reads the deleted measurements/codecs.json; `measurements/merkle-v1.json` keeps old bespoke / fhir-generic-v3 fields that feed spec/registry.md and a docs:check rule.
- `codec-derived` tag display text (C): reworded ("Computed by the sender's software from …"); the code name `codec-derived` and some StructureDefinition descriptions ("deterministic codec-derived …") still say codec.
- Normative specs (codec-abi, registry, card) still describe hash-addressed per-card WASM codecs and shc_encode/shc_decode: decide whether that mechanism stays in the design.

## E: predictions instead of profiles (prototype, 2026-12-12)
Owner review of PROPOSAL.md: encode is ~9× main because the encoder searches ~7 full candidates; profiles +
open/closed copies + profile number are inelegant. Measured on 87 Pack samples: the match-selected profile wins
86/87 (other: 3 B), no-tables ≤ 9 B, rules-off wins 5–15% only on cycle-log. Approved: prototype one prediction set
per Pack, coded as adaptive candidates inside the normal coder (no profiles/match/profile number/rule-state stream/
search; "never much bigger" as a provable bound). Prototype on bp-smbp, dental-chart, cycle-log on branch
`codec-v2-predictions`; write-up in PREDICTIONS.md; decide on full conversion from its numbers.
