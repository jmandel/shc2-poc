# FHIR Codec v2: proposal

Branch `codec-v2`. Plan and ground rules: [PLAN.md](PLAN.md). Findings it answers: [audit-static.md](audit-static.md)
and the measurement harness (`tools/rigidity/`). Normative text: `spec/fhir-codec/SPEC.md` on this branch.

> Draft. Sections marked **[final run]** are filled from the last full harness run after package C.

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

### Pack data (C)
**[final run]** — open-world profiles, member-wise meta, builder rejects keys that cannot take effect, tables and
templates use the coding machinery, `fullUrl`s predicted from type and id.

## Measured effect  **[final run]**

Method: the harness encodes every Pack's sample records as written and under ~80 real-world variations (local code
first, `userSelected`, OID system URIs, reordered entries, urn:uuid references, milliseconds, …), in verbatim and
`prepare()` compact mode, with both the old codec and Packs (main 77781f1) and the new (`codec-v2`), and checks every
round trip for exact equality.

- Correctness: failures old → new.
- QR symbol size: distribution of the QR version change per card (both fit), cards that now fit that did not, cards
  that need one more version (bar: none needs more than one).
- Card bytes: unperturbed samples per Pack; the largest variation costs old → new.

## Costs and open questions
- **Decoder size:** `shc2-merkle-decode.wasm.br` 231 KB → **[final]** (≈266 KB after A2). About 12 KB is exact-number
  parsing (serde_json `arbitrary_precision`); carrying number text without it is a contained redesign.
- **Encode time:** the encoder tries every profile with and without rules: median ≈ 60 ms, slowest 5% ≈ 1 s, worst
  ≈ 2 s on cards with thousands of entries (native). Sharing work across candidates would cut it.
- **Encoder input is kept out of model state by discipline, guarded by property tests, not by types.** A type-level
  separation (`Hint<T>`) touches ~120 coding functions.
- **One-version crossings:** **[final]** cards cross one QR version boundary relative to main; none crosses more.
  Deliberately not tuned case by case.
