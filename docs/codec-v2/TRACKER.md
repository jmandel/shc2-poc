# codec-v2 tracker

| Package | State | Branch / commits | Notes |
|---|---|---|---|
| Baseline measurements (harness) | done | merged (a59049c, b9d8b50) | `tools/rigidity/results/77781f1/`; findings H1–H8 in PLAN.md |
| A1 One code path | done | merged c12947d (61d9b99, 320c38a, 3765b31) | A1/A2/A4/A6/H1/H3/H6 fixed; samples −0.5%…+0.07%; decoder .br 231→258 KB (+11%, unexplained) |
| A2 Coding/order/reference robustness | done | merged 086fb08 | residual codings, aliases, display fold, consulting coding, Canonical Order + permutations, sorted date columns, keyed series, entry identity + folding forms, entry extras via `Bundle.entry` (H2), typed primitive extensions (H8), typed sentinel patches, identity map, search with/without rules per profile; harness run `a2`: 0 failures, samples vs b-final −2.1…+0.4% per Pack, dominance vs 77781f1: 71 one-version crossings, none larger; decoder .br ~265 KB |
| B Profile rules and tables | done | merged 8a378ea (23 commits) | 0 failures in full harness (was 336); Pack>Base cases 116→8; compact < verbatim; samples −0.5…−12.8% (cycle-log +0.4%); encode search: median 4→24 ms, p95 →1.1 s |
| C Pack data | running | — | from codec-v2 086fb08 |
| D Evidence + PROPOSAL.md | waiting | — | |
| Stale per-Pack files cleanup | done | main 944c887 (merged into codec-v2) | Compose keeps derived entries; lossless labels tested |

## Open questions / follow-ups
- From A2: absolute fullUrls not predicted from type+id (refs-absolute ≈ +96% on Base Pack samples; needs a deferred identity slot); rule-slot per-field residual patches need view.rs (engine side ready, code_typed_patch mode 3); cycle-log's remaining few-percent cost from B's view coding untraced; serde_json arbitrary_precision = 12 KB of the decoder (decoder .br 231 → ~266 KB overall); encode search p95 ≈ 1 s (max 2 s on thousands-of-entries cards); `Hint<T>` type-level separation not done (≈120 functions) — property tests + fuzz are the guard.
- Package C: open-world profile for every Pack; move whole-`meta` `defaults` (bp, cgm, pgx, growth) to `sliceDefaults`.
- profiles:check Stage 5 reported failing on B's branch (looked for per-codec WASMs); recheck on codec-v2.
- B's encoder falls back to profile 0 if a full reconstruction check fails — a backstop; the proposal should say whether it ever fires (count it in D).
- Decoder WASM (Brotli): 231.6 KB pre-A1 → 257.5 KB A1 → ~265 KB after A2+B. Measured split: serde_json `arbitrary_precision` ≈ 12 KB (number-from-text parsing, i128/u128 visitors, float tables); rest of A1 ≈ 13 KB; A2 ≈ 8 KB. Recovering the 12 KB needs number lexemes carried without `arbitrary_precision` (e.g. marked strings through the engine) — a design change, not done.
- A1's encoder-only "hints": still by discipline (A2 judged a `Hint<T>` type split impractical while slots are in/out values and B/C edit the same files; see A2 report). Guards: Pass-1 view equality and finalize-equals-input over every Pack in the property tests (extended in A2), fuzz test.
- A2 follow-ups: predict absolute fullUrls from resource type/id (refs-absolute/relative still ~+96%: the URL leaf is coded as text before the resource that implies it); rule-slot per-field residuals in view.rs (engine side, `code_typed_patch` mode 3, is ready); encode time (each profile now tried with and without rules).
- Pack page ledes still quote the old codec's terminology-pack counts (e.g. ips-full "732,411 built-in clinical codes across 10 terminologies"); derive from the Pack's vocab pieces.
- Pack page "FHIR Bundle projection" line still calls the output `model`.
- from-bundle projectors still apply the retired codecs' size caps (ips-full 512-byte strings, 1,024-byte notes, 8 codings per concept, similar elsewhere); now reported as unmapped, but they serve no wire limit: remove or justify.
- ips-full budget steps remove a content-derived UUID v5 `Bundle.identifier` after trimming (retired-codec convention).
- Untagged derived entries (lab phenotypes, US Core BMI without the codec-derived tag) are reported unmapped and left out; owner decision whether Compose should tag them when inputs are present.
- `crates/shc2-merkle/src/bin/bench_merkle.rs` still reads the deleted measurements/codecs.json; `measurements/merkle-v1.json` keeps old bespoke / fhir-generic-v3 fields that feed spec/registry.md and a docs:check rule.
- `codec-derived` tag display text says "Computed deterministically by WASM codec…" in pieces, samples and CodeSystem (dental-chart, oncology-mcode, pgx-cpic, cgm-agp, bp-smbp): reword when package C rebuilds pieces.
- Normative specs (codec-abi, registry, card) still describe hash-addressed per-card WASM codecs and shc_encode/shc_decode: decide whether that mechanism stays in the design.
