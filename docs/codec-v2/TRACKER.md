# codec-v2 tracker

| Package | State | Branch / commits | Notes |
|---|---|---|---|
| Baseline measurements (harness) | done | merged (a59049c, b9d8b50) | `tools/rigidity/results/77781f1/`; findings H1–H8 in PLAN.md |
| A1 One code path | done | merged c12947d (61d9b99, 320c38a, 3765b31) | A1/A2/A4/A6/H1/H3/H6 fixed; samples −0.5%…+0.07%; decoder .br 231→258 KB (+11%, unexplained) |
| A2 Coding/order/reference robustness | running | — | merging B; took B leftovers: reference identity map, nested residual patches, display case, encode time |
| B Profile rules and tables | done | merged 8a378ea (23 commits) | 0 failures in full harness (was 336); Pack>Base cases 116→8; compact < verbatim; samples −0.5…−12.8% (cycle-log +0.4%); encode search: median 4→24 ms, p95 →1.1 s |
| C Pack data | waiting on A2, B | — | |
| D Evidence + PROPOSAL.md | waiting | — | |
| Stale per-Pack files cleanup | done | main 944c887 (merged into codec-v2) | Compose keeps derived entries; lossless labels tested |

## Open questions / follow-ups
- Package C: open-world profile for every Pack; move whole-`meta` `defaults` (bp, cgm, pgx, growth) to `sliceDefaults`.
- profiles:check Stage 5 reported failing on B's branch (looked for per-codec WASMs); recheck on codec-v2.
- B's encoder falls back to profile 0 if a full reconstruction check fails — a backstop; the proposal should say whether it ever fires (count it in D).
- Decoder WASM +11% after Brotli in A1 (231→258 KB): find the cause (serde_json arbitrary_precision? date coder?) and recover what is not essential.
- A1's encoder-only "hints" (input read only to choose a symbol) are separated by discipline, not by type; property tests compare both sides' Pass-1 views. Make leakage impossible by type if practical.
- Pack page ledes still quote the old codec's terminology-pack counts (e.g. ips-full "732,411 built-in clinical codes across 10 terminologies"); derive from the Pack's vocab pieces.
- Pack page "FHIR Bundle projection" line still calls the output `model`.
- from-bundle projectors still apply the retired codecs' size caps (ips-full 512-byte strings, 1,024-byte notes, 8 codings per concept, similar elsewhere); now reported as unmapped, but they serve no wire limit: remove or justify.
- ips-full budget steps remove a content-derived UUID v5 `Bundle.identifier` after trimming (retired-codec convention).
- Untagged derived entries (lab phenotypes, US Core BMI without the codec-derived tag) are reported unmapped and left out; owner decision whether Compose should tag them when inputs are present.
- `crates/shc2-merkle/src/bin/bench_merkle.rs` still reads the deleted measurements/codecs.json; `measurements/merkle-v1.json` keeps old bespoke / fhir-generic-v3 fields that feed spec/registry.md and a docs:check rule.
- `codec-derived` tag display text says "Computed deterministically by WASM codec…" in pieces, samples and CodeSystem (dental-chart, oncology-mcode, pgx-cpic, cgm-agp, bp-smbp): reword when package C rebuilds pieces.
- Normative specs (codec-abi, registry, card) still describe hash-addressed per-card WASM codecs and shc_encode/shc_decode: decide whether that mechanism stays in the design.
