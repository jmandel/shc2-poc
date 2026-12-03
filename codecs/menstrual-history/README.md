# Menstrual-history codec (prototype)

This is a profile-specific compact codec for one year of menstrual history.
A 40–140 byte binary encoding decodes, inside a 6.1 KB sandboxed WebAssembly
module with no imports, into a FHIR R4 collection Bundle. For the same
years, the minified Bundle JSON is 20–100 KB.

| file | what |
|---|---|
| `FORMAT.md` | bit-level specification and the FHIR mapping, with a worked example byte by byte |
| `decoder.c`, `build.sh`, `menstrual-history.wasm` | freestanding C decoder (no libc), its build, and the built module |
| `encoder.ts` | domain model, encoder, an independent TS Bundle builder, and a Bundle → model parser |
| `sample.ts` | seeded synthetic years (no real data), plus the FORMAT.md example |
| `wasm.ts` | minimal host for the ABI (fresh instance per call, empty import object, rejects modules with imports) |
| `wasm-audit.ts` | static scanner of the `.wasm` binary for the ABI v0.1 determinism and limit rules (used by the tests) |
| `codec.test.ts` | sample, edge-case and fuzz tests (`bun test`) |
| `report.ts` | the size table (`bun report.ts`) |

## Sizes

These numbers come from `bun report.ts`. The decode time includes
instantiating the module and is the median of 200 runs under bun 1.4 on
this machine.

| sample | logged days | compact B | Bundle JSON B | deflate-raw B | entries | JSON / compact | deflate / compact |
|---|---|---|---|---|---|---|---|
| regular (27–29 d cycles, cramps, headaches) | 70 | 44 | 34,373 | 1,358 | 103 | 781× | 30.9× |
| irregular (23–47 d cycles, spotting) | 79 | 56 | 35,342 | 1,381 | 105 | 631× | 24.7× |
| long gap (76 + 10 untracked days) | 42 | 44 | 22,787 | 1,081 | 69 | 518× | 24.6× |
| heavy tracking (heavy flow, all 8 symptoms, random severities) | 146 | 134 | 95,942 | 2,975 | 292 | 716× | 22.2× |
| empty (tracked, nothing logged) | 0 | 6 | 366 | 210 | 2 | 61× | 35.0× |
| worst case (512 days, all heavy, all 8 symptoms severe) | 4,608 | 608 | 1,493,278 | – | 4,611 | – | – |

Notes on these numbers:

- **Deflate is the fair baseline, not the raw JSON.** The Bundle is
  extremely repetitive, so raw DEFLATE already cuts it 25–30×. A simple
  year then deflates to about 1.1–1.4 KB, which a large QR at level L
  could hold (roughly version 25–30; I have not computed the exact
  version). The codec's real advantage over deflate is 22–35×. That is
  the difference between a small QR code (the 44–134 byte payload alone
  fits in byte-mode version 3–6 at level L, before container and
  signature overhead) and a near-maximum one. The heavy-tracking year
  deflates to 2,975 bytes, which would not fit in a version 40-L QR
  (2,953 bytes in byte mode) even before any signature or encoding
  overhead.
- **The heavy-tracking size is mostly symptom severity.** The generator
  draws severities independently each day, so the payload bits cannot be
  predicted. Real severities are probably more correlated, which would
  make real data smaller, but I have not measured real data.
- **Peak memory is small.** It is 128 KiB (the 2 initial pages, with no
  growth) for every sample. The worst case grows to 1.5 MiB and decodes in
  about 5 ms. Memory growth is capped at 8 MiB in code and declared with a
  16 MiB maximum.
- **The module is small and builds reproducibly.** `menstrual-history.wasm`
  is 6,069 bytes. It is built with `-Oz -mcpu=mvp -mmutable-globals
  -msign-ext -mbulk-memory -mmultivalue`, the feature set codec ABI v0.1
  allows. It has no imports, no start function and exactly three exports:
  `memory`, `shc_alloc` and `shc_decode`. Its memory is declared with a
  maximum of 256 pages. Rebuilding gives byte-identical output: SHA-256
  (base64url) `IZYvlUFg_XOCay7BB-vX4zSupwaEnfrB2RXEdZXSmfk` with clang
  23.1.5.

## The dataset and what it leaves out

**What clinical and app sources record.**

- **Clinical menstrual history.** The FIGO 2018 AUB System 1 parameters
  (Munro et al., Int J Gynaecol Obstet 2018, doi:10.1002/ijgo.12666) are:
  frequency (24–38 d normal), duration (≤ 8 d), regularity (shortest to
  longest cycle variation), volume (patient-described light, normal,
  heavy) and intermenstrual bleeding.
- **Apple HealthKit.** Per-day `menstrualFlow` takes the values
  unspecified/none/light/medium/heavy, with an
  `HKMetadataKeyMenstrualCycleStart` flag; `intermenstrualBleeding`
  records spotting outside a period; symptoms carry severity
  notPresent/mild/moderate/severe. Checked at
  https://developer.apple.com/tutorials/data/documentation/healthkit/hkcategoryvaluemenstrualflow.json
  and the corresponding `hkcategoryvalueseverity`,
  `hkmetadatakeymenstrualcyclestart` and
  `hkcategorytypeidentifier/intermenstrualbleeding` pages.
- **Consumer apps** (Clue, Flo and others) log the same core: bleeding
  intensity per day, spotting, and a symptom list with pain first.

**What the format carries.** These items together let a clinician derive
every FIGO parameter.

- The date range.
- Which days were tracked. This is essential: a 2-month logging gap must
  not read as 2 months of amenorrhea.
- Per-day bleeding: none, spotting, light, medium or heavy.
- Per-day severity (absent, mild, moderate or severe) for 8 symptoms:
  cramps, headache, bloating, breast pain, fatigue, mood swings, low back
  pain and acne. These are the HealthKit and common-app symptoms most
  relevant to a gynecology visit.

The decoder also derives, deterministically, period durations and the LMP.

**Deliberately left out, for this first version:**

- Bleeding-volume detail: pad or tampon counts, clots, flooding,
  night-time changes. These are the best HMB indicators, but few people
  log them.
- Ovulation tests, basal body temperature, cervical mucus and fertility
  windows.
- Sexual activity, contraception and medications (for example NSAIDs or
  hormonal contraception start and stop dates).
- Pregnancy, postpartum and lactation status, and menopause status.
- Free-text notes.
- Symptoms beyond the fixed 8 (nausea, diarrhea, sleep and others).
- "Bleeding, amount unspecified" (HealthKit `unspecified`).
- Time of day.
- Patient identity (see below).
- Age at menarche. This is a one-off history item and fits better in a
  general history card.

## FHIR modelling

**Granularity.** I chose one Observation per logged bleeding day and one
per (day, symptom). Reasons:

- It matches how the data are collected (HealthKit samples are per day)
  and what a FHIR consumer can query and chart.
- Observation components cannot carry their own dates, so a per-cycle
  resource with per-day components would lose the dates.

This is the main reason the JSON is huge: each per-day Observation costs
about 300 bytes of JSON for 1–3 bits of information.

**Entries added for meaning:**

- A range Observation.
- Untracked-interval Observations.
- Derived summaries: Duration of menstrual flow for each fully observed
  period, and LMP when it is unambiguous.

The derived entries are a pure function of the day data, so they cost no
bytes. They are what a clinician reads first.

**No category, no `text`, no `display`, no `id`,** following the SMART
Health Cards conventions.

**Patient.** The format carries no identity. `resource:0` is
`{"resourceType":"Patient"}`, so that all Observations share one subject
and a host or container can merge identity into it.

My view on privacy: menstrual data are sensitive, and in some
jurisdictions legally risky. The QR should not name the person by
default. A clinician scanning it in a visit already knows who is in front
of them. If binding is needed, it belongs in the container layer (for
example, a signature by the issuing app over the bytes, with identity in
a separate, optional card), not in this codec.

### Codes used (all verified 2026-12-03)

I verified each code with `$lookup` against tx.fhir.org, which serves
LOINC 2.83 and the SNOMED CT International edition 20260701. All codes are
active. Verification URL pattern:
`https://tx.fhir.org/r4/CodeSystem/$lookup?system=<system>&code=<code>`.
The candidate codes were found with
`https://tx.fhir.org/r4/ValueSet/$expand?url=http://loinc.org/vs&filter=menstrual`
and the SNOMED `isa/…` expansions of 276319003, 364304004, 364313002 and
248970003.

| use | system | code | display (as returned) | verified at |
|---|---|---|---|---|
| range Observation | LOINC | 49033-4 | Menstrual History - Reported | https://tx.fhir.org/r4/CodeSystem/$lookup?system=http://loinc.org&code=49033-4 |
| LMP | LOINC | 8665-2 | Last menstrual period start date | https://tx.fhir.org/r4/CodeSystem/$lookup?system=http://loinc.org&code=8665-2 |
| period duration | SNOMED CT | 161720007 | Duration of menstrual flow (observable; parent 364313002 Measure of menstruation) | https://tx.fhir.org/r4/CodeSystem/$lookup?system=http://snomed.info/sct&code=161720007 |
| per-day bleeding | SNOMED CT | 364308001 | Quantity of menstrual blood loss (observable) | https://tx.fhir.org/r4/CodeSystem/$lookup?system=http://snomed.info/sct&code=364308001 |
| cramps | SNOMED CT | 431416001 | Menstrual cramp | https://tx.fhir.org/r4/CodeSystem/$lookup?system=http://snomed.info/sct&code=431416001 |
| headache | SNOMED CT | 25064002 | Headache | https://tx.fhir.org/r4/CodeSystem/$lookup?system=http://snomed.info/sct&code=25064002 |
| bloating | SNOMED CT | 116289008 | Abdominal bloating | https://tx.fhir.org/r4/CodeSystem/$lookup?system=http://snomed.info/sct&code=116289008 |
| breast pain | SNOMED CT | 53430007 | Pain of breast | https://tx.fhir.org/r4/CodeSystem/$lookup?system=http://snomed.info/sct&code=53430007 |
| fatigue | SNOMED CT | 84229001 | Fatigue | https://tx.fhir.org/r4/CodeSystem/$lookup?system=http://snomed.info/sct&code=84229001 |
| mood swings | SNOMED CT | 18963009 | Mood swings | https://tx.fhir.org/r4/CodeSystem/$lookup?system=http://snomed.info/sct&code=18963009 |
| low back pain | SNOMED CT | 279039007 | Low back pain | https://tx.fhir.org/r4/CodeSystem/$lookup?system=http://snomed.info/sct&code=279039007 |
| acne | SNOMED CT | 11381005 | Acne | https://tx.fhir.org/r4/CodeSystem/$lookup?system=http://snomed.info/sct&code=11381005 |
| severity 1 | SNOMED CT | 255604002 | Mild | https://tx.fhir.org/r4/CodeSystem/$lookup?system=http://snomed.info/sct&code=255604002 |
| severity 2 | SNOMED CT | 6736007 | Moderate severity | https://tx.fhir.org/r4/CodeSystem/$lookup?system=http://snomed.info/sct&code=6736007 |
| severity 3 | SNOMED CT | 24484000 | Severe | https://tx.fhir.org/r4/CodeSystem/$lookup?system=http://snomed.info/sct&code=24484000 |
| UCUM day | UCUM | d | day | (standard UCUM unit) |

The three severity codes are all children of 272141005 *Severities*.

**Placeholders.** These are not standard codes and are labelled as such:

- `https://example.org/fhir/CodeSystem/menstrual-flow`, with the codes
  `spotting | light | medium | heavy`, used as the value of 364308001.
  SNOMED CT has no light/medium/heavy flow value set. The closest
  concepts are diagnoses spanning cycles (64206003 Hypomenorrhea,
  308550003 Normal menstrual blood loss, 386692008 Menorrhagia) or
  scattered qualifiers (278848008 *Light - amount* exists, but its
  "heavy" counterpart sits under weight). 9126005 *Menstrual spotting*
  exists and could replace the `spotting` placeholder; I kept one scale
  for uniformity.
- `https://example.org/fhir/CodeSystem/menstrual-tracking#untracked-interval`.
  I found no standard concept for "the person was not logging".

**What exists in published IGs.**

- IHE PCC mAPS / APS define a MenstrualStatus profile (LOINC 8678-5) with
  hasMember slots for LMP, duration of flow, frequency, menarche and
  others. Their Duration-of-Menstrual-Flow profile fixes SNOMED 364306002,
  which is *Frequency of menstruation* and looks like an error in that IG.
  Pages:
  https://build.fhir.org/ig/IHE/PCC.mAPS/StructureDefinition-IHE.DurationOfMenstrualFlow.html
  and
  https://build.fhir.org/ig/IHE/PCC.mAPS/StructureDefinition-IHE.MenstrualStatus.html
- HL7 BFDR, Vital Records and AU Core profile only the LMP, with LOINC
  8665-2.
- I found no IG for day-by-day cycle tracking, and no Open mHealth schema
  or published HealthKit-to-FHIR mapping for menstrual flow.

Every model above therefore covers summary history, not a daily log,
which is why per-day flow needs a placeholder value set.

## Canonicality

The encoding is canonical by construction; FORMAT.md §4 gives the
argument. There are no exceptions: every accepted byte string is the
unique encoding of its day data. The tests check this on every accepted
input, including about 400 accepted mutants from the fuzzer: they
decode, parse the Bundle back into the model, re-encode, and require the
same bytes.

## Codec ABI v0.1

The module implements codec ABI v0.1 (`../../CODEC-ABI.md`):

- **`shc_alloc`.** It returns 0 for negative requests, for requests over
  4,096 bytes, and when memory cannot grow.
- **`shc_decode`.** It returns the ABI status codes:
  - 0 OK;
  - 1 MALFORMED;
  - 2 UNSUPPORTED, for any version byte other than `0x01`;
  - 3 LIMIT, for input over 4,096 bytes or output over 4 MiB.

  FORMAT.md §7 lists exactly which rejection gets which code. On a
  non-zero status the output is a short ASCII message.
- **Output.** It is minified JSON with a fixed key order. `resource:0` is
  always the (empty) Patient that every Observation references. The codec
  needs no context from outside the bytes.
- **Determinism and features.** The source uses no floating point, and the
  build pins the features to WebAssembly 1.0 plus mutable-globals,
  sign-extension, bulk-memory and multi-value. A test proves this on the
  built binary with `wasm-audit.ts`.

### What `wasm-audit.ts` checks and what it does not

It parses every section of the binary and decodes every instruction of
every function body, including immediates, plus the global initialiser
expressions. It checks the following:

- the import section has no entries, and there is no start section;
- there is exactly one memory, not shared, with a declared maximum of at
  most 256 pages;
- the file is at most 256 KiB, and only the three ABI exports are present;
- types, locals and globals use i32/i64 only;
- no instruction falls outside the allowed set. Each of these is reported:
  - every f32/f64 opcode: load, store, const, compare, arithmetic,
    conversion, reinterpret, and the saturating truncations `0xFC 0–7`;
  - the `0xFD` (SIMD) and `0xFE` (threads/atomics) prefixes;
  - reference-type and table instructions;
  - any opcode it does not recognise.

A second test feeds it hand-built modules containing an `f64.const`, an
import, a start section, a SIMD prefix, a memory without a maximum and a
memory maximum of 300 pages, and checks that each is reported.

It does not check:

- the contents of element and data segments, or custom sections;
- semantic validity (stack typing, indices). `WebAssembly.Module` checks
  that on load.
- runtime limits. Those are covered by the dynamic tests.

### ABI points still open

- **Valid encodings near the input limit.** It is not proven that every
  valid dataset fits in 4,096 bytes. My densest constructed input is about
  3.7 KB (FORMAT.md §7). The encoder refuses anything larger, so such
  data is unrepresentable rather than LIMIT. Other codecs will face the
  same question. The ABI could say "an encoder must not emit more than
  4,096 bytes" explicitly.
- **`shc_encode`.** There is none for now. It would let a verifier check
  canonical form itself.

## Tests

`bun test` runs 22 tests with about 1.13 M expect() calls in about 20 s:

- **Static audit** of the built `.wasm` (described above), plus a test
  that the auditor catches violations in hand-built modules.
- **5 samples**: each is encoded, decoded through the WASM ABI, compared
  byte-for-byte with the independent TS Bundle, re-encoded, and checked
  for a model round-trip.
- **The FORMAT.md example**: the bytes are pinned to the documented hex.
- **Edge cases**: a 1-day range, an all-untracked range, the maximum
  start day with 512 days, a leap day, a period touching both ends of the
  range, and the worst-case output. The encoder rejects invalid models.
- **The adversarial 3.7 KB input** decodes within all limits.
- **Status codes**:
  - versions 0, 2 and 255, and a lone version byte, give UNSUPPORTED;
  - empty input, truncation, a trailing byte and non-zero padding give
    MALFORMED;
  - `shc_alloc(4097)` and `shc_alloc(-1)` return 0;
  - decoding 4,097 bytes gives LIMIT.
- **Fuzz, 32,000 decodes:**
  - 2,000 random valid models, structured and noise. All are accepted,
    and each passes the byte-for-byte and canonical checks.
  - 10,000 random byte strings.
  - 20,000 mutations of 55 valid encodings.
  - Result: 2,405 accepted, every one valid JSON of the right shape,
    equal to the TS builder's output and canonically re-encodable.
  - 29,595 were rejected (27,423 MALFORMED, 2,172 UNSUPPORTED). Each was
    checked to have status UNSUPPORTED exactly when byte 0 ≠ `0x01`.
  - No input trapped. The slowest call took about 20 ms against a 50 ms
    budget, including instantiation, and memory never exceeded 128 KiB.

## Not verified

- **FHIR validity.** I did not run the HL7 FHIR validator: the local
  `~/.fhir/tools` jars are the IG publisher, and downloading
  `validator_cli.jar` was not permitted in this session. The resources
  use only base R4 elements and should validate, but that is not shown.
  Observations without a value (the range and untracked intervals) are
  legal in R4 but unusual.
- **Hang detection.** The fuzz time budget is checked after each call in
  the same thread. A real infinite loop would be caught only by bun's
  per-test timeout, not by a watchdog. All loops in the decoder are
  bounded by N (≤ 512) or by the 16-zero limit on Exp-Golomb codes.
- **Clinical review.** No clinician has reviewed the dataset or the
  derived-summary rules: maximal flow runs count as periods, spotting is
  never part of a period, and the conditions for emitting LMP are my own.
- **Real data.** I tested only on synthetic data, never on real app
  exports.
- **Other engines.** I tested the module only under bun's
  JavaScriptCore, not in browsers or other runtimes.
