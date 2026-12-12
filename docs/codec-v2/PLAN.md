# FHIR Codec v2: robust to real-world FHIR, correct by construction

Branch: `codec-v2`. Status and open threads: [TRACKER.md](TRACKER.md). Findings this plan answers:
[audit-static.md](audit-static.md) (static audit, class A–C findings with file:line) and the measurement
harness (`tools/rigidity/`, perturbation × Pack card sizes and round-trip checks). Repros:
[repros/](repros/) (`bun docs/codec-v2/repros/t4.ts` etc. — they test the build of the checkout they sit in).

## Ground rules

- **No backward compatibility.** This is a new project: no deployed cards or readers. Change the spec,
  the codec, the Pack pieces and the card format freely; no compatibility shims, no parallel old/new
  syntax. Old manifests/pieces are simply rebuilt.
- **Correct by construction, not by checking.** The class-A bugs all come from the encoder and decoder
  computing the same thing twice, in different code, from different state. Fix the structure so they
  cannot diverge; tests and fuzzing are the evidence, not the fix. (A decode-on-issue check may exist
  as a backstop; it is never the remedy for a finding.)
- **The decoder defines the format.** Every prediction, default and lookup is a function of state the
  decoder holds (what it has already decoded, the pieces, the card's explicit symbols). The encoder
  runs the same function and decides what to send by comparing its output with the input.
- **Nothing positional unless FHIR makes it so.** No `coding[0]`, no fixed entry indices, no reliance
  on array or entry order for *meaning*. Order may make cards cheaper (predictions, sorted columns),
  never correct.
- **Exact values.** Card contents round-trip exactly, as JSON values with the same lexical form for
  numbers (`5.50` stays `5.50`), all date/time precisions and offsets, any Unicode.
- **Lossless means lossless.** Every input Bundle round-trips to an identical value (deep-equal), with
  or without `prepare()`; `prepare()` itself is a documented, explicit transformation the sender opts
  into, and must never produce a dangling or changed reference.
- Keep the spec (`spec/fhir-codec/SPEC.md`) normative and complete: each work package updates the
  sections it changes, and `spec/fhir-codec/spec-fields.test.ts` must keep passing.

## Work packages

### A1 — One code path (engine.rs, dremel.rs, numeric.rs, range.rs; SPEC §4–6)
- Restructure the card coder so each coding step is written once, over a direction-generic coder
  (encode and decode implementations of one trait / one function per step), and every model context is
  derived only from state both sides share at that point. The encode and decode paths must not contain
  separate implementations of the same decision.
- Fixes by construction: A1 (calendar cohort key from deferred text), A2 (date columns before the code
  column choose different priors), A6 (non-ASCII byte in a date panics). The calendar cohort-prior choice
  is either derived from already-decoded data or coded explicitly.
- Exact values (A4, B9): numbers keep their lexical form (decimal text, big integers, exponent form);
  dates/times of any FHIR precision (year, year-month, date, minute, second, fractional seconds) and any
  offset, with precision and offset coded as symbols, not literal-text fallbacks.

### A2 — Coding, order and reference robustness (engine.rs, dremel.rs, vocab.rs, prepare.rs; SPEC §3.3–3.4, §4–6)
- Coding fast path with residual members (`userSelected`, `id`, `extension`, `version`, …) instead of
  falling back to text (B2); display that matches the vocabulary ignoring case/whitespace is a transform.
- Code-system aliases in vocab pieces (B3: `urn:oid:2.16.840.1.113883.6.1` for LOINC, trailing slash…),
  with the alias index on the card so the exact string round-trips.
- Built-ins that today read `coding[0]` (cohort and subgroup keys, CodeableConcept.text folding, entry
  sort rank) choose **the first coding whose system|code the consulting vocab/prior/table knows** (B1).
- Order (B6): sort date columns and code the permutation; key series predictors and `cond_on_cohort`
  by code, not by coding order.
- References (B4, B10): an entry with no fullUrl *is* `resource:{i}`; reference folding works for any
  fullUrl form (`urn:uuid:`, absolute, relative `Type/id`); `entry.search` / `entry.request` coded via
  the schema without disabling order elision. `prepare()` keeps positional identity and never leaves a
  dangling reference (A5).

### B — Profile rules and tables (view.rs, table code, prepare; SPEC §3.5–3.7)
- One reconstruction function defined on what the decoder holds (A3): defaults resolved on one snapshot
  both sides can see, bits assigned over the declared keys (not over "what resolved"), roles found by
  resource type (no positional `defaultRef`), `$copyFromRole` through the role's entry.
- Encoder = analysis by synthesis: it runs that function and sets a bit only when the result equals the
  input member.
- A selection path step for repeating elements (B1, B8), e.g. `code.coding[@system=http://loinc.org].code`,
  `class[@type=plan].value`, `component[@code=8480-6].valueQuantity` — the cleanest general form is yours
  to design; used by selectors, `$tableLookup`, companion/indexed-table paths.
- Table rules match by coding membership (system+code) with a residual for the rest (B2).
- Position-free mechanisms (B5): sections via the `composition` role, `timestampCopyFrom` by role,
  `$relRefIfType` replaced by reference- or type-based lookup, dense indexed layers fall back to sparse
  per key (B11), member-wise `meta` prediction (B7), `defaultIdPattern` renders a string (B12).
- Profile selection that works on real exports without the lab's `meta.profile` (B7): structural
  open-world matching.
- Latent mismatches listed in the audit (selector on stripped resource, companion `$roles` numbering,
  indexed-table numbering, `bit` ≥ 32) must be impossible by construction.

### C — Pack data (pack_builder.rs, packs_clinical.rs, packs_signal.rs) — after A2 and B
- Move every Pack to the new syntax; no positional paths; fix dead prior keys (B12) and have the Pack
  builder reject keys that can never match; open-world profiles for every Pack. Rebuild all pieces.

### D — Evidence and the proposal
- Rust property tests / fuzz target: random and perturbed Bundles (the harness catalogue as generators)
  round-trip exactly, per Pack, with and without `prepare()`. In CI.
- Harness before/after: card bytes per Pack × perturbation, unperturbed samples included.
- `docs/codec-v2/PROPOSAL.md`: the design, the spec diff summary, measured effects, open questions.

## Acceptance for every package
- **Never much worse than the old codec:** no card the old codec (main 77781f1) produced at QR Version ≤ 35 may need
  more than one extra QR version, or fail. `bun tools/rigidity/run.ts dominance 77781f1 <your-run>` lists every card
  that needs a bigger QR code; report it. Do not tune to individual harness cases (that overfits the catalogue):
  pursue only clear, general wins — a mechanism that costs bytes across many records — and leave one-version boundary
  crossings alone.
- `cargo test` (crates/shc2-merkle, `--features pack-builder`), `bun run typecheck`, the full `bun test`,
  `bun run docs:check` pass; the WASMs and pieces are rebuilt (`bun run wasm:build`, `bun run packs:build`).
- Zero round-trip failures over the harness catalogue and every repro in `repros/`.
- Unperturbed sample cards: report per-Pack size change against the baseline; a regression over 1% on
  any Pack needs a stated reason.

## Findings added by the measurement harness (tools/rigidity, run `results/77781f1/`)
Run `bun tools/rigidity/run.ts --label <name>`; compare with `bun tools/rigidity/run.ts compare 77781f1 <name>`;
replay minimal repros with `bun tools/rigidity/repros.ts` (`tools/rigidity/repros/`).
- **H1 (A1/A2): contained resources lose `resourceType`** in every Pack and the Base Pack once ≥3 containers
  hold differently shaped contained resources (`repros/contained-resourceType-dropped.json`).
- **H2 (A2): cycle-log drops `entry.search`** on some entries of a searchset export.
- **H3 (A1): a trap leaves the WASM instance unusable**; the host must make a failed decode recoverable
  (and with A1's design, valid cards must not trap at all; malformed cards must fail cleanly).
- **H4 (B + C): a Pack must never be worse than the Base Pack.** Today one deviation from a Pack template
  (display case, duplicate coding, `userSelected`, urn:oid system, reversed codings/components) sends
  dental-chart/pgx-cpic to paths up to 3.4× the Base Pack's card. Predict per field and code only what
  differs; a Pack's fallback builds on the Base Pack's priors.
- **H5 (B): an absent value the Pack predicts should cost about as little as a present one.** Compact mode
  is bigger than verbatim on ips-full (+25%), ips-eu (+27%), cycle-log (+13%) because prepare strips ids the
  Pack predicts.
- **H6 (A1): timestamp series fall back entirely** on `.000`, real milliseconds or mixed offsets (cgm
  +146–500%): carry fraction digits and offsets as side streams.
- **H7 (A2): entry order** costs far more than its information (shuffle ≈2× log2(n!)); code order as a
  permutation against the predicted order; never tie predictions to entry index.
- **H8 (A2): primitive extensions** (`_status`, `_birthDate`) cost 3–86% more than the same extension as a
  normal `extension`.
