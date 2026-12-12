# FHIR Codec v2: proposal

Branch `codec-v2`. Plan and ground rules: [PLAN.md](PLAN.md). Findings it answers: [audit-static.md](audit-static.md)
and the measurement harness (`tools/rigidity/`). Normative text: `spec/fhir-codec/SPEC.md` on this branch.

Measurements: harness runs `77781f1` (main) and `c` (this branch, all packages), in `tools/rigidity/results/`;
chart `figures/qr-shift-final.png` (`bun docs/codec-v2/figures/qr-shift.ts c && python3 docs/codec-v2/figures/qr-shift-plot.py`).

## What was wrong

On real-world FHIR the shared codec and its Packs had two classes of problem.

**Wrong output.** The harness found 336 card variants that decoded to something other than their input, and the
static audit traced each to a cause:
- the decoder crashed on cycle-log records with `userSelected` or a coding `id`, and on day-by-day
  MedicationStatement series (the encoder and decoder chose different statistics);
- insurance-card and pgx-cpic cards silently lost or swapped values when entries were not in the expected order
  (profile-rule defaults resolved against different snapshots on each side);
- contained resources lost `resourceType` in every Pack; cycle-log dropped `entry.search`;
- decimals lost their written precision (`5.40` → `5.4`); a non-ASCII byte in a date crashed the encoder;
  `prepare()` could leave a dangling reference; one bad card left the decoder unusable until reload.

All share one root: the encoder and the decoder computed the same thing twice, in separate code, from different state.

**Cliffs.** Pack rules assumed shapes FHIR does not guarantee — the first coding, fixed entry positions, exact
Coding objects, `resource:N` references, entry order. A one-bit difference such as `userSelected:false` could make a
card several times bigger (pgx-cpic +709%); a dental card with one changed display no longer fit any QR code.

## Design

### One code path (A1)
Every coding step is written once against a direction-generic coder and rewrites a shared slot; both sides then hold
the same "Pass-1 view" of the document, and every model context, prior choice and cache reads only that view. The
encoder reads its input only to choose which symbol to send. The crash classes cannot recur: there is no second
implementation to disagree. Evidence: property tests assert the two sides' Pass-1 views are equal and that the
encoder's own reconstruction equals the input, over generated records for every Pack (SPEC §4.2).

### Exact values (A1)
Numbers keep their JSON text (`5.50`, `1e2`, 23-digit integers); dates and times of every FHIR precision and offset
are coded as precision/offset symbols plus numeric deltas, with fractions as a side stream (SPEC §4.3, §6).

### Profile rules defined by the decoder (B)
Reconstruction is one function of what the decoder holds; the encoder runs that function and sends a bit only where
the result equals its input (analysis by synthesis), iterating to a fixed point. Rule bits are assigned over each
rule's declared slots; roles are found by resource type (no fixed positions); a selection path step
(`code.coding[@system=…].code`, `component[@code=…]`) replaces positional paths; table rows match by coding
membership with only the differences sent; the encoder tries every profile with and without rules and keeps the
smallest card, so a Pack is not worse than coding without its rules (SPEC §3.5–3.7).

### Codings, order and references (A2)
A Coding's extra members (`userSelected`, `id`, extensions) cost only themselves; a display that differs from the
vocabulary's preferred term only in case or whitespace is a transform; vocabularies list system aliases (OIDs,
http/https, trailing slash). Built-ins that read `coding[0]` take the first coding the consulting piece knows. Entry
order and date columns are coded as a permutation against the predicted order, so order costs about its information
(log2 n!) and a reversed list about one bit. Every reference and `fullUrl` form folds against entry identity
(SPEC §3.3, §3.4, §4.5, §6).

### Pack data and deviations (C)
Every Pack has an open-world profile, so exports without the lab's `meta.profile` still use its rules; `meta` is
predicted member by member. The Pack builder refuses any prior key, path, role or table that can never take effect
(the audit found dozens of dead keys), so Pack data cannot silently rot. Tables, templates and rule slots use the same
coding machinery as the engine (aliases, display folding, extra members), and a deviation inside a predicted
structure is coded as a typed patch (`$fold` for case, `$seq` for array changes) that costs only the deviation. A
`fullUrl` equal to `{base}{type}/{id}` of its own resource costs only its base (SPEC §3.5–3.7, §4.5).

## Measured effect

The harness encodes every Pack's sample records as written and under ~80 real-world variations (local code first,
`userSelected`, OID system URIs, upper-cased displays, reordered entries, `urn:uuid` and absolute references,
milliseconds, mixed offsets, primitive extensions, searchset exports, …), in verbatim and `prepare()` compact mode,
with the old codec and Packs (main 77781f1) and the new (`codec-v2`), and checks every round trip for exact equality.

**Correctness.** 336 → 0 failures (231 → 0 in Packs' own cards, the rest in Base Pack comparison rows). All five
minimal repros and every repro in `repros/` now round-trip exactly.

**QR symbol size** (11,285 card pairs from the same inputs; error correction L, viewer link, unsigned):

| | smaller | same | bigger (by exactly one version) |
|---|---|---|---|
| Sample records as written (184) | 40% | 59% | 1.1% |
| With real-world variations (10,437) | 45% | 54% | 0.4% |

180 cards that fit no QR code before fit now; none went the other way. No card needs more than one extra QR version;
47 of the 10,409 cards that were ≤ V35 cross one version boundary (cycle-log 28, insurance-card 11, ecg-strip 6,
Base Pack 2; listed in `tools/rigidity/results/dominance-77781f1-vs-c.md`), deliberately not tuned case by case.
Per Pack, the share of cards whose QR got smaller ranges from 97% (dental-chart) and 69–75% (IPS, eye-exam) to 6%
(ecg-strip, whose waveforms dominate). Large drops (−9 to −24 versions) are cards the old codec had ballooned.

**Bytes, sample records as written** (verbatim): 78,900 → 75,974 B in total (−3.7%); every Pack is smaller —
dental-chart −39%, eye-exam −14%, growth-chart −6%, oncology-mcode −5%, adi-polst and cied-implant −4%, the rest −0.4…−2%.

**What a variation costs** (median over Packs / worst Pack; against a control that adds the same information in the
expected form, else against the unvaried sample):

| Variation | old median | old worst | new median | new worst |
|---|---|---|---|---|
| `userSelected` on codings | +54% | +591% | +6% | +43% |
| display upper-cased | +48% | +525% | +15% | +92% |
| system as OID (CCDA style) | +29% | +279% | +3% | +35% |
| duplicate coding | +12% | +435% | +9% | +42% |
| local code first (vs last) | 0% | +27% | 0% | 0% |
| entries reversed | +1% | +56% | +1% | +6% |
| entries shuffled | +4% | +476% | +4% | +160% (≈ the order's own information) |
| absolute `fullUrl`s | +25% | +350% | +10% | +220% (records without `id`) |
| `.000` on every timestamp | +1% | +159% | 0% | +21% |
| mixed time zones | +2% | +122% | 0% | +30% |
| primitive extensions (`_status`) | +8% | +77% | +1% | +3% |
| searchset export (`entry.search`) | +12% | +80% | +5% | +14% |
| `urn:uuid` references | +84% | +2439% | +85% | +2338% (random UUID bits: real information) |

## Costs and open questions
- **Decoder size:** `shc2-merkle-decode.wasm.br` 231 → 280 KB (+21%); encoder 282 → 347 KB. About 12 KB is exact-number
  parsing (serde_json `arbitrary_precision`); the rest is the shared coder, the date/permutation/patch coders and
  display folding. Carrying number text without `arbitrary_precision` would recover the 12 KB.
- **Encode time is about 9× main's.** On the 92 sample records (Bun, WASM, fastest of 3): median 4 → 43 ms,
  slowest 10% above 85 → 800 ms, worst 202 → 1,650 ms (cgm-agp 14-day, 2.7 MB of JSON); 2.2 → 20.7 s for all 92.
  The encoder encodes the whole card once per candidate (every profile, with and without rules, then the best again
  without slot patches) and keeps the smallest. Sharing Pass-1 work across candidates, or picking the profile before
  encoding, would cut this.
- **Type-level separation of encoder input** (`Hint<T>`) is not done (~120 coding functions); the guard is property
  tests that compare the two sides' Pass-1 views and reconstruction, plus a malformed-card fuzz test. The alias scope
  is a thread-local set per encode/decode; an explicit context parameter would be cleaner.
- **Known remaining costs:** cycle-log's per-entry rule states are coded before the Bundle and can't use resource type
  as context (8 of 20 cycle-log samples are 2–18 B above main); `fullUrl`s of resources without an `id` are not
  predicted; `prepare()` strips ids that dental templates predict (dental compact +1.9% vs the previous step, still
  far below main).
- **Housekeeping before merge to main:** `bench_merkle` still reads a deleted measurements file (registry medians are
  stale); the `codec-derived` code name and some StructureDefinition descriptions still say "codec"; normative specs
  outside `fhir-codec` (codec-abi, registry, card) still describe hash-addressed per-card WASM codecs — decide whether
  that mechanism stays.

## Decision
Merge `codec-v2` to main as the codec, spec and Packs of record, with the open questions above as follow-ups.
