# codec-v2 tracker

| Package | State | Branch / commits | Notes |
|---|---|---|---|
| Baseline measurements (harness) | done | merged (a59049c, b9d8b50) | `tools/rigidity/results/77781f1/`; findings H1–H8 in PLAN.md |
| A1 One code path | starting | — | parallel with B |
| A2 Coding/order/reference robustness | waiting on A1 | — | |
| B Profile rules and tables | starting | — | parallel with A1 |
| C Pack data | waiting on A2, B | — | |
| D Evidence + PROPOSAL.md | waiting | — | |
| Stale per-Pack files cleanup | done | main 944c887 (merged into codec-v2) | Compose keeps derived entries; lossless labels tested |

## Open questions / follow-ups
- Pack page ledes still quote the old codec's terminology-pack counts (e.g. ips-full "732,411 built-in clinical codes across 10 terminologies"); derive from the Pack's vocab pieces.
- Pack page "FHIR Bundle projection" line still calls the output `model`.
- from-bundle projectors still apply the retired codecs' size caps (ips-full 512-byte strings, 1,024-byte notes, 8 codings per concept, similar elsewhere); now reported as unmapped, but they serve no wire limit: remove or justify.
- ips-full budget steps remove a content-derived UUID v5 `Bundle.identifier` after trimming (retired-codec convention).
- Untagged derived entries (lab phenotypes, US Core BMI without the codec-derived tag) are reported unmapped and left out; owner decision whether Compose should tag them when inputs are present.
- `crates/shc2-merkle/src/bin/bench_merkle.rs` still reads the deleted measurements/codecs.json; `measurements/merkle-v1.json` keeps old bespoke / fhir-generic-v3 fields that feed spec/registry.md and a docs:check rule.
- `codec-derived` tag display text says "Computed deterministically by WASM codec…" in pieces, samples and CodeSystem (dental-chart, oncology-mcode, pgx-cpic, cgm-agp, bp-smbp): reword when package C rebuilds pieces.
- Normative specs (codec-abi, registry, card) still describe hash-addressed per-card WASM codecs and shc_encode/shc_decode: decide whether that mechanism stays in the design.
