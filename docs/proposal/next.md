# More clinical information per QR

This is the original research plan after `835ef8f`. Read the [implementation review](results.md) for measured results and decisions, and the [design](design.md) for the current proposal. The first question for every change is how much smaller the **same record** becomes in an actual card. The second is how often that lets an issuer retain more information at a given QR size.

I would spend roughly 70% of the effort on compression experiments, 20% on authoring, issuance and verification, and 10% on deleting superseded machinery. I would accept a larger shared model or decoder for consistent card savings. I would retire the previous line-count and installation-size targets as optimization objectives.

## What counts as a win

Keep three separate results for every record.

1. **Verbatim.** All information including entry order, reference spellings, number tokens, extensions and unknown fields survives. This is the primary codec comparison.
2. **Issuer-ordered.** The issuer creates a new record in a recommended order or authorizes a documented normalization of an existing one. Report every change and compare against the selected input on decode. Show this separately even when it recovers QR fit.
3. **Issuer-thinned.** Compare retained readings, days, channels, sections and other clinically meaningful units under the same approved policy and QR budget. More aggressive omission earns no compression credit. A larger card, link or refusal remains available.

Keep one universal decoder, one default Pack per type, optional European IPS, implicit Base and complete SHA-256 digests. Keep the nine selected types and generic controls. Publish data only in Packs. No issuer-side competition between Packs, permutations or complete encodings. The offline research harness may search exhaustively to measure the opportunity. A user-requested before/after comparison may encode two different Bundles.

### Scoreboard

Freeze the [sample and independent results](../../measurements/proposal-bench/report.md), [variation study](perturbations.md) and [QR policy](../card-qr-results.md). Use `835ef8f` for every paired comparison and retain main and v2 as historical controls. These are proposed research targets, not forecasts.

| Measure | Baseline | First milestone | Stretch |
|---|---:|---:|---:|
| 69 original cases, unsigned bytes | 62,626 | ≤59,500 | ≤56,400 |
| 42 external records, unsigned bytes | 116,310 | ≤110,000 | ≤104,700 |
| Original V25-L fits, 40 B reserve, untouched | 48 | ≥51 | ≥55 |
| 3,702 mutations, same framing, V40-L fits | 3,511 | Recover all three losses against v2 and retain the gain | ≥3,550 |
| Same mutations, V25-L fits | 2,345 | ≥2,373 | ≥2,450 |
| Original ordinary specialty defaults best or tied, EU excluded | 63/63 | Retain 63/63 | Validate on unseen issuers |

Count both directions at each threshold. Publish a record-by-record list of losses, including cases that still overflow V40. Require an explanation and explicit tradeoff for any lost fit or family growing over 2%. Report bytes over budget even when neither version fits. Show V20/25/30/35/40, the actual viewer prefix and authentication options, per-family medians and tails, equal-weighted family results and totals. Count the regional duplicate separately. Never pool thousands of correlated mutations with independent records. Report the mutation aggregate with and without resource UUID changes.

**Guardrails.** Start with review triggers of 2× today's compressed decoder, complete catalog, peak decoder memory or warm p90 CPU time. These are investigation thresholds, not protocol limits. Test a low-memory phone, cold install, first scan, repeated scans, worker reset and storage eviction. Real device failures, unsupported offline dependencies, silent data changes, unbounded decoding and nondeterministic artifacts block adoption. A 10 MB vocabulary that reliably saves card bytes can beat a 2 MB vocabulary that loses them.

## 1. Build the measuring instruments first

- Add reproducible per-path and per-stage attribution to Explain and the benchmark. Count actual bytes at stream boundaries and ideal bits within a stream. Distinguish first occurrence, repeated value, dictionary choice, escape, reference, timestamp, waveform, residual, patch, permutation and literal text. Reconcile to actual bytes with an explicit rounding/model overhead remainder. Do not double count.
- Measure opportunity before adding syntax. In research builds substitute perfect predictions for one class at a time, account for the cost of signaling a real choice, then compare real prototypes. Test removals and interactions. Put extra instrumentation and training tools outside the shipped decoder.
- Split development and evaluation by source institution, generator and patient lineage before tuning. The current 42 external records have already informed design. Obtain a fresh evaluation set from public packages and permitted exports, with real device traces, different languages, template vendors and long histories. Hold out entire sources. Deduplicate near copies, report gaps and keep private contents out of published Packs, logs and training. Repeat across seeds and lengths.
- Expand tests near QR thresholds. Include sparse and dense logs, interleaved resources, missing dates, repeated ties, alternate units, extra codings first, custom extensions, narratives, unknown resources, fractional seconds, offsets, identifiers and mixtures of these. Keep a cross-product sample to expose interactions missed by single mutations.

**Exit** when the harness reproduces the baseline sizes and fits from fixed inputs, and each proposed change can be tested alone without rebuilding unrelated experiments.

## 2. Make order cheap and predictable

The [entry-order finding](bundle-order.md) changes the plan. The [engine](../../crates/shc2-merkle/src/engine.rs) already groups and sorts internally, predicts order, codes ranks among remaining items and can reverse the prediction. Merely adding a permutation stream would duplicate existing work.

### Pilot on the current branch

I ran all 20 cycle examples through the existing WASM, then applied the [seeded shuffle](../../tools/rigidity/perturbations.ts) and two fixed sorts. Results are unsigned card bytes. The fit column uses the 2,839 B limit with 40 B reserved for framing.

| Entry order | Medication doses | Perimenopause | Total | V40-L fits |
|---|---:|---:|---:|---:|
| Original producer | 1,313 | 1,014 | 19,843 | 20/20 |
| Shuffled | 2,923 | 2,900 | 49,060 | 12/20 |
| Shuffled then support group, day, type, code, time | 1,442 | 1,328 | 22,086 | 20/20 |
| Shuffled then support group, type, code, time | 1,938 | 1,603 | 31,013 | 15/20 |

Reproduce with `TARGETS` cycle-log samples, `ctxFor(name, "entries-shuffled", "test", 20261211)` and `reorderEntries` from the test harness. For both sorts rank Patient, Device, Condition, Procedure, then Observation and MedicationStatement together, then others. Compare the first ten characters of the first available effectiveDateTime, effectivePeriod.start or performedDateTime for day. Compare type, first code from code or medicationCodeableConcept, and full date string lexically. Missing keys are empty and ties stable. The second sort omits day. Encode the ordinary sample envelope with cycle-log and count `cardRaw.length`.

Day-first recovered all eight shuffled losses, yet came out larger than the producer on 16 of 20 cases. This is a size pilot with a synthetic mutation helper. It establishes neither authorization nor reference safety. Do not deploy that helper as an issuer transform.

### A. Give producers a recipe

Publish one optional, versioned recipe alongside the clinical definition. Test the actual producer's grouping and tie rules against the pilot. Prefer generating the desired order directly from source data before assigning positional addresses. Document stable ties, missing dates, local-day versus instant semantics, competing codings, unknown resources, fixed positions and fallback. Supply fixtures for another language. The decoder must never require this recipe.

For existing records, start with explicitly eligible collection Bundles only. Keep the original immutable. Refuse normalization for signed or order-sensitive input, ambiguous targets, unsafe extensions or unknown positional semantics. Preserve nested array order. Never infer a positional identifier just because it looks numeric. Update only explicitly designated positional addressing. Resolve references before and after by stable entry identity, including references to identical-looking rows. Preserve external targets and contained scopes. Require a bijection, inverse check, unchanged non-address values, idempotence and renewed conformance. Fall back to the original on uncertainty.

Compose should show original → optional ordering → optional thinning → final authenticated card. Explain moves, rewritten paths and bytes separately from omissions. Reassess after every step. A strict record can be large. A user never needs to try a list of orders.

### B. Improve exact recovery of arbitrary input

Run original, reverse, type-grouped, chronological, device-batched, nearly sorted, interleaved and multiple shuffled orders. Vary addressing independently. Separate the permutation for structural extraction from final resource ordering, cohort date sorts, paired records and reference rewrites. Run controlled builds disabling each. Investigate the 226 B and 224 B shuffled regressions against v2 and the eye-exam UUID reference loss.

Prototype a single reconstruction map across stages, run and block moves for nearly sorted data, and interleavings of already ordered cohorts. Compare residual cost against the existing rank coder and a uniform permutation baseline. Count only distinctions that change decoded JSON, including reference targets. Random distinguishable orders inherently cost about log₂(n!) bits on average. Seek savings from redundant descriptions and predictable order. Drop any new mode whose gains require selecting the best complete encoding.

**Exit** with exact recovery on every supplied order, separate results for the issuer recipe, and an attribution of each lost fit. Recovering a fit by normalization leaves the verbatim regression open.

## 3. Run three competing compression experiments

Start text and sequences as soon as attribution works. Start the structural rewrite once the order traces show which state can be shared. Keep each prototype isolated. Choose winners on the same frozen cases and rerun them together.

### A. Reuse text across the entire record

**Why now.** Text accounts for 32,161 of 37,361 card bytes in the seven external IPS cases. The all-sections example alone grew 541 B versus v2. Its 58 XHTML strings are distinct and contain 59,849 uncompressed bytes. A 20% reduction in those seven text streams would save about 6,430 B, enough to reach the first external target if everything else held steady. Attribution must establish where the regression actually occurs.

1. Compare a bounded within-card substring matcher feeding the existing [text model](../../crates/shc2-merkle/src/text_ppm.rs) with a simpler dictionary-backed general compressor. Measure cold starts, minimum match length, markup, URLs, display strings and long literals separately. Include short administrative records as negative controls.
2. Seed the matcher with already reconstructed structured values in deterministic order. Try exact dates, numbers, names, codes and display text. Make availability explicit so decoding has no forward dependencies. Clear all patient-derived state between cards.
3. Test a larger shared dictionary of reusable public fragments and a lossless lexical XHTML scanner. Preserve punctuation, whitespace, entities and malformed input exactly. Never parse and reserialize a narrative. Keep a literal escape. Use independent languages and template families to detect memorization.
4. High-risk alternative — replace the current text model entirely if a standard deterministic compressor with a shared dictionary wins on card bytes. Count dictionary selection, stream headers and framing. Reject unbounded windows and circular reconstruction. Keep the new engine only for broad gains.

**Decision.** Aim for 15–25% fewer external IPS text bytes. Keep a specialized markup mechanism only if it adds material savings beyond the general matcher on unseen documents. Otherwise ship the general solution alone.

### B. Model a sequence once across related channels

**Why now.** ECG, cycle logs and CGM together consume 42,369 of the original 62,626 B. An 8% reduction across those families would save roughly 3,390 B. All nine ECG examples currently exceed V25-L unchanged.

1. Break down sample amplitudes, decimal scale, repeated metadata, event presence, timestamps, references and ordering. Measure how much each unchanged ECG needs to save to cross each threshold. A six-lead timestamp perturbation currently costs roughly 460 extra bytes against v2. Check for a fallback affecting the entire resource before optimizing timestamp bits.
2. Prototype a shared time axis plus sparse event or missing-value streams. Test regular interval with exceptions, local calendar grids, irregular deltas, repeated fractional parts and offset runs. Preserve precision, local spelling, gaps, simultaneous events and original order. Compare with [existing calendar and series coding](../../crates/shc2-merkle/src/numeric.rs).
3. Test integer predictive residuals with adaptive entropy coding, run coding for flat regions, cross-channel prediction and reversible common components. Existing code already tests six numeric predictors and linear siblings. Measure a shared adaptive predictor against this baseline. Account for coefficients, channel assignment and reset costs. Test noise, lead swaps, clipped signals, calibration changes and unrelated channels.
4. High-risk alternative — learn a small deterministic integer prediction model from permitted public series. Compare against simple predictors on unseen devices. Ship only bounded data tables interpreted by the universal codec. Abandon if training leakage, complexity, or unpredictable losses outweigh gains. No sample deletion, quantization or interpolation in the codec.

**Decision.** Target 8–15% fewer bytes on these three families combined, with a per-family report. Prioritize untouched QR crossings. Mixed-device evidence is required before adopting signal-specific assumptions.

### C. Replace several structural mechanisms with one repeated-record representation

**Hypothesis.** Tables, paired observations, document sections and repeated FHIR objects might share a representation for common fields, membership, variable columns and sparse edits. Existing [structural views](../../crates/shc2-merkle/src/view.rs) and column coding already solve parts of this. Their interaction is the experiment.

- Build a prototype over ordinary typed paths. Compare sibling groups, aligned arrays and repeated subtrees. Represent the common structure once, then presence, varying values and exceptions. Include escapes for extra codings, local extensions, unusual fields and unmatched records.
- Intern repeated patches at field or column level. Test nested array edits that previously made a dental chart cost 3,505 B versus 1,954 B after the current heuristic. Preserve precise array positions, repeated keys across distinct objects, multiplicity and references.
- Try a shared identity table for full URLs, IDs, relative and absolute references, UUIDs and contained scopes. Encode surface form separately from target only when reconstruction is exact. Compare random UUIDs, stable IDs, aliases, external URLs and unresolvable references separately.
- Pilot on dental grids, cycle pairs and IPS sections. Validate on growth, eye care, BP and unfamiliar structures. Use a bounded deterministic cost rule based on the observed structure. No general graph search during issuance.

**Decision.** Replace older paths if the prototype wins across at least two unrelated structures and preserves the third, or matches compression while removing substantial wire machinery. Otherwise keep the useful local improvements and delete the broad prototype. Never require a new specialty opcode.

## 4. Invest more knowledge in shared Packs when it buys smaller cards

- Measure **marginal card bytes saved per installed MB** at several vocabulary and model sizes. Test larger terminology display variants, aliases, common units, localized public phrases and public narrative fragments. Measure benefits after adaptive text coding to avoid double counting. Larger catalogs are acceptable when gains generalize.
- Build an offline authoring optimizer. Produce candidate predictions from reviewed StructureDefinitions, fixed values, patterns, complete bindings, role relationships and permitted training data. Price hits, misses, escape penalties and interactions. Keep a human-reviewable diff, provenance, license and validation results for each addition. Ban patient-specific literals and example identifiers. Run negative controls, shuffled labels and source-held-out evaluation.
- Try stronger context conditioning for field presence, code pairs, units and quantities. The current presence and enum priors save only 217 B in aggregate. Test strengthening and removing them. A small overall saving can still matter if it repeatedly crosses a QR threshold.
- Keep one default per intended use. Dental referrals and chart grids illustrate different structures. Document which input the default targets and measure regret against Base and every shared Pack offline. A 31 B specialty header premium is already included. Permit a Base recommendation when it wins for a proposed use, as in the [independent example](../../tools/cards/example/README.md). Resist adding variants to rescue isolated records.
- Publish the selected model with immutable dependencies, release pins and an installation matrix. Test Base alone, each supported choice, EU as an extra, a private independent release and the full catalog. Verify zero network access after installation.

## 5. Simplify around the winning representation

Do this in parallel only where it cannot invalidate baseline comparisons.

| Area | Change | Proof before deletion |
|---|---|---|
| Issuer operations | Consolidate preparation, ordering, budget steps and named thinning behind one Bundle preview and receipt API. Keep the unmodified JSON token stream available. | Exact decimals, reference graph, changes and mode reassessed at each step. Compare existing recipes and explicit generic issuance. |
| Clinical application | Pilot a shared FHIR projection layer on BP and IPS. Separate validation, extraction for display and compression knowledge. Retire duplicate specialty models incrementally. | Differential field coverage, strict/open negatives, unknown modifiers, rendering, accessibility and provenance. Keep hand-authored views where they help. |
| Codec | Remove losing predictors, duplicate state and redundant trial costing once benchmarks support it. Keep bounded local decisions when they save meaningful bytes. | Paired byte and CPU results, decoder state traces, independent vectors and rollback commit. |
| Browser and CLI | Use the same issuer pipeline and release loader. Explain where bytes went, what moves or content changes occurred and the next QR boundary. | Chromium offline, worker timeout and restart, mobile interaction, corrupted objects, missing Pack and stale release tests. |
| Publication | Consolidate generated artifacts and eliminate stale pins. Resolve the dictionary regeneration discrepancy and document or replace the pinned insurance vocabulary. | Two clean offline builds from documented inputs, identical manifests and modules, verified mirrors and an independently authored release. |

The nine specialty extraction files alone occupy about 27,100 lines. This is a maintenance opportunity. A smaller source tree cannot compensate for poorer card results or reduced clinical coverage.

## 6. Integration and release review

1. Branch from the pinned baseline. Keep measurement changes, each experiment and integration in separately reviewable commits. Archive failing measurements and the reason for each rejection. Delete unused experimental code from the proposed branch. No requirement to preserve experimental wire compatibility.
2. Combine winners one at a time. Re-run removal tests in both directions, especially text versus vocabulary, sequences versus ordering, and structure versus reference coding. Publish interactions and any new failures. Avoid adding savings from independent experiments as if they were cumulative.
3. Freeze the wire rules, model update order, deterministic integer behavior, resource limits and malformed-input behavior. Write independent decoding fixtures with intermediate states. Have a second implementation decode the new primitives and full representative cards without invoking the reference WASM. Treat a second complete decoder as a public-release gate.
4. Re-run all original, external, mixed, mutation, withheld-source and malformed-input cases. Check raw numeric tokens, arrays, extensions, unknown members, references and exact text. Require zero unexplained mismatches. Validate both clinical profiles separately, including the external validator's extension policy. Repeat with signed cards and actual QR generation and scanning.
5. Deliver the compact branch, release catalog, independent author demo, specification, vectors, evidence, rejected experiments and updated lab. Publish a go/no-go recommendation for each mechanism and a separate assessment of readiness for public use.

### Order of work and stop rules

| Checkpoint | Deliverable | Decision |
|---|---|---|
| 1. Baseline and order | Byte accounting, QR deficits, frozen evaluation sets, safe cycle recipe prototype and lossless order diagnosis | Advance only when size changes can be attributed. |
| 2. Highest expected return | Text and sequence prototypes with independent evaluation | Select the better general approaches. Redirect effort if measured headroom is small. |
| 3. Higher-risk redesign | Repeated-record and identity prototype, larger shared models and Pack optimizer | Retain broad wins. Remove paths made redundant. |
| 4. Integrated candidate | Rebuilt nine defaults plus optional EU, issuer workflow, offline browser and clean authoring path | Compare combined results to the frozen baseline, including every lost fit. |
| 5. Review | Independent decoding evidence, reproducible release and decision record | Recommend adoption, another targeted experiment or keeping the baseline. |

For each risky experiment, first seek a credible path to at least 1% of an entire benchmark, 5% of a supported family, repeated QR crossings, or elimination of a major mechanism at equal size. These are triage rules. A correction that restores fidelity or fixes a severe outlier stands on its own. If the estimated upper bound is already too small, stop early. If the simpler design wins on unseen data, remove its competitor. If the integrated candidate misses a stretch goal, report the miss and the measured remaining headroom.
