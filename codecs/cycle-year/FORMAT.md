# cycle-year: wire format

This document specifies the bytes of a cycle-year card (the codec input that follows the codec reference). Together with `model.ts` (what a card can say) and `MAPPING.md` (the Bundle it stands for), it is meant to be enough to write an independent encoder and decoder that agree bit for bit with `cycle-year.wasm`. The reference implementation is `rust/core/src/` (`walk.rs` is the format as code, shared by encoder and decoder). Section numbers below are cited from the code.

Everything is integer arithmetic. Unless stated otherwise:
- integers are unsigned;
- `>>` on signed values is an arithmetic shift (floor);
- `/` truncates;
- `min`, `max`, `clamp` are the usual operations.

## 1. What is coded

### 1.1 The card

The card is the output of one binary range coder (section 2). There is no header byte, version or length. The first coded decision is the **mode** (section 5.2). Then follows the **walk** of section 4, a fixed sequence of binary decisions that describes the normalized model.

### 1.2 The model that is coded

The coded model is always `normalize(m)` of `model.ts`, re-implemented in `check.rs`:
- sets in canonical concept order;
- escape values that equal a built-in level written as the level;
- built-in interval and procedure pairs written as kinds;
- intervals sorted by (start, kind, code, value, end) and procedures by (day, kind, code);
- empty custom series dropped, custom series sorted by code, each quantity series at its smallest exact scale;
- an empty patient is null, and `bbt` is null when it has no readings.

Concepts are interned (`concepts.rs`). The built-in concepts are interned first, always in the order given by `vocab::all_builtins()`, so their ids are the same on both sides:
- the 18 `OBS` codes;
- 5 flow values;
- the level values of the seven coded series;
- 35 symptoms, then 7 medications;
- 15 interval values;
- 5 procedure codes.

Duplicates keep their first id. Call their number `NB`. (The observation-category concept `vital-signs` is also a built-in for the model's purposes, so it may not carry a label, but it is not interned in advance: a card that uses it spells it out.)

**Canonical concept order** (`compareAnyConcept`):
1. built-in table position, where a table applies (symptoms, medications);
2. then SNOMED CT ids numerically (by length, then digits);
3. then the key `system|code` in UTF-8 byte order.

The decoder computes it once per card as a rank (`Concepts::ranks`): one merge sort, with the systems ranked first by `uri|`. Every later comparison is then an integer comparison.

## 2. The range coder (`rc.rs`)

This is the LZMA range coder with 16-bit probabilities, without LZMA's constant leading zero byte.

### 2.1 Encoder

State:
- `low`: 64 bits, starts at 0;
- `range`: 32 bits, starts at 0xFFFFFFFF;
- `cache`: one byte, starts at 0;
- `cache_size`: starts at 1;
- a flag `first`.

A decision is a bit `b` with probability `p0` = P(b = 0) in units of 1/65536, `1 <= p0 <= 65535`:

```
bound = (range >> 16) * p0
if b == 0: range = bound
else:      low += bound; range -= bound
while range < 2^24: range <<= 8; shift_low()

shift_low():
  if (low mod 2^32) < 0xFF000000 or low >= 2^32:
     carry = low >> 32
     emit(cache + carry); then (cache_size - 1) times emit(0xFF + carry)   (bytes mod 256)
     cache_size = 0; cache = (low >> 24) & 0xFF
  cache_size += 1
  low = (low & 0x00FFFFFF) << 8
```

The very first byte `emit` produces is the LZMA leading zero. It is always 0, because the coded value lies in [0, 1), so it is dropped.

### 2.2 Termination (canonical)

After the last decision, let `hi = low + range`. For j = 4, 3, 2, 1, in that order:
- let `m = 2^(8j) − 1` and `x = (low + m) & ~m`;
- at the first j with `x < hi`, set `low = x` and stop.

A suitable j ≥ 3 always exists, because `range ≥ 2^24`. Then call `shift_low()` five times, and remove all trailing 0x00 bytes from the output. The card is what remains; it may be empty.

### 2.3 Decoder

- Start with `range = 0xFFFFFFFF` and `code` = the first four card bytes, big-endian. Bytes past the end of the card read as 0.
- A card whose first four bytes are FF FF FF FF is refused.
- A decision:

```
bound = (range >> 16) * p0
if code < bound: range = bound; b = 0
else:            code -= bound; range -= bound; b = 1
while range < 2^24: range <<= 8; code = (code << 8) | next_byte()
```

### 2.4 Uniform values

`uni(n, v)` codes `0 <= v < n` with no model:
- Let `w` = bit length of `n − 1`. Code the bits of v from bit `w − 1` down to bit 0.
- Before each bit b, let `base` be the value of the bits decided so far, and:
  - `c0 = min(n, base + 2^b) − base`;
  - `c1 = max(0, min(n, base + 2^(b+1)) − (base + 2^b))`.
- If `c1 == 0`, the bit is 0 and nothing is coded.
- Otherwise code the bit with `p0 = c0·65536 / (c0 + c1)`, clamped to [1, 65535].
- `uni(1)` codes nothing.

A **flag** is a decision at `p0 = 32768`.

### 2.5 Canonical form, and how the decoder checks it

A card is accepted only if encoding the decoded model gives exactly the card. The decoder checks this in three steps.

1. **Record.** While decoding, it records each decision's probability `p0` (16 bits), in chunks that grow with the card.
2. **Re-encode.** After validating and normalizing the decoded model, it walks that model again in encode mode, in the card's mode.
   - The walk derives every coded quantity from the model exactly as the encoder does: onsets from bleeding, the grid from the values, concept-reference choices, prefix lengths, and so on.
   - It codes each decision with the recorded probability.
   - It requires the walk to use exactly the recorded number of decisions, and the output bytes to equal the card.
   - For a modelled card, a second range encoder codes the same decisions in plain mode alongside: every decision not from `uni` at 32768, and the mode flag as 1. The plain card's length must not be smaller than the card's.
3. **Plain cards.** If the card is plain, the decoder runs the full modelled encoder, abandoned as soon as it is certain to be longer. That length must be greater than the card's.

**Why step 2 is the encoder.**
- **Same decisions, same state.** All model state (counts, mixture weights, predictor state, vocabularies, seen lists) is a deterministic function of the decisions made so far and of the values the walk has read. If every decision of the encode-mode walk equals the decoded one, both walks are in the same state before each decision, so their probabilities are equal. The output is then exactly the encoder's.
- **A different decision cannot go unnoticed.** Suppose the k-th decision differs. Up to k both walks used the same probabilities, so the two codings split the same interval into its two disjoint parts at step k. Every later step stays inside its part, so the final values differ, and so do the bytes.

So the decisions themselves need not be recorded. Only their probabilities are, which replaces a second full model pass. As an independent check, the test suite re-encodes every card the fuzzer gets accepted with the full encoder, through the TypeScript `fromBundle`.

## 3. Probability models (`cm.rs`)

### 3.1 Counts and the KT chain

A context counter is a pair (n0, n1) of 16-bit counts, initially (0, 0).

A **chain** is a list of levels, root first. Each level selects one counter by its context index. The probability is computed down the chain:

```
root:   p = (4·n0·65536 + 4·32768) / (4·(n0+n1) + 4)          (Krichevsky–Trofimov)
level:  p = (4·n0·65536 + alpha·q) / (4·(n0+n1) + alpha)      (q = the parent's p)
```

- In the mixture (section 3.3) the same formulas are computed as `((n0 << 18) + a·q) / (4·(n0+n1) + a)` in 32 bits. This is exact because n0 ≤ 8191.
- The final probability is clamped to [pmin, 65536 − pmin].
- After the decision, every level's counter is updated: the observed count increases by 1, and if n0 + n1 > limit, both are replaced by (n + 1) >> 1.
- Context indices outside a table select nothing: the counter reads as (0, 0) and is not updated.

Defaults: alpha = 8 (two counts of prior from the parent), limit = 255, pmin = 16.

### 3.2 Symbols

A symbol `0 <= s < k` is coded as a path in a balanced binary tree:
- Start with lo = 0, hi = k, node = 1.
- While hi − lo > 1:
  - let mid = lo + (hi − lo)/2;
  - code the bit [s ≥ mid] with tree node `node`;
  - set lo or hi accordingly;
  - set node = 2·node + bit.

Each tree node has its own counters in every context (tables have `2·nextpow2(k)` node slots per context).

### 3.3 Mixtures

A mixture has up to 8 levels forming a tree. Each level has a parent level, or the root prior. Each level has its own counters, and up to 4 of the levels are **candidates**.

- Every level's p is computed as in section 3.1, from its counter and its parent's p.
- Each candidate i keeps a code length Li in 1/256 bits, initially 0.
- The mixed probability is `p = Σ wi·pi / Σ wi`, where `wi = POW2[di mod 256] >> (di / 256)` and `di = Li − min L`.
  - `wi = 0` when `di ≥ 24·256`.
  - `POW2[k] = round(65536 · 2^(−k/256))` (table in `cm.rs`).
  - Each pi is first clamped to [pmin, 65536 − pmin], and the mixture is clamped again.
- After the decision:
  - each `Li += COST[(pi_of_actual_bit) >> 4]`, where `COST[i] = 256·(16 − log2(16i + 8))`, computed by the integer squaring algorithm in `build_cost`;
  - min L is subtracted from all Li;
  - every level's counter is updated.

The sequence then costs at most the best candidate's own code length plus log2(candidates) bits (up to table rounding).

The mixtures used (level: contexts, parent; candidates marked *):

| name | levels |
|---|---|
| adherence `REC` (1 node) | 0 root*; 1 prev (2) ←0; 2 (prev, activity) (6) ←1 *; 3 (prev, phase) (2·P) ←1 *; 4 (prev, prev2) (4) ←0; 5 (prev, prev2, activity) (12) ←4; 6 (…, phase) (12·P) ←5 * |
| categorical value `VAL` | 0 root*; 1 previous value (K+1) ←0 *; 2 phase (P) ←0 *; 3 (previous value, phase) ←1 * |
| set item `ITEM` (1 node) | 0 root; 1 (prev state, count so far) (9) ←0 *; 2 (slot, prev state, count) (9·S) ←1 *; 3 (slot, prev state) (3·S) ←0; 4 (slot, prev state, phase) (3·S·P) ←3 * |
| bleeding in an episode `EP` (7 symbols) | 0 root; 1 yesterday (8) ←0 *; 2 (yesterday, period day) (56) ←1 *; 3 previous period, same day (9) ←0; 4 (+ period day) (63) ←3 *; 5 all three (504) ←2 * |

Here P is the number of phase buckets (11, section 4.6), S the scan width (24), and K the number of symbols.

Single chains (section 3.1) are used elsewhere, with their levels given at each use below.

### 3.4 Integers

The integer coders use one shared `IntCm` with a context per use (constants `IC_*` in `walk.rs`).

`uint(v, maxbits)` codes v ≥ 0. Let `n = v + 1` and `nb` = bit length of n (1..64), with `nb ≤ maxbits`.
1. **Length, in unary.** For len = 1, 2, …: while len < maxbits, code the bit [nb > len] with node len − 1, and stop after a 0.
2. **Mantissa.** Code the bits of n below its leading 1, from high to low:
   - the first two use node `64 + (len − 1)·4 + prefix`, where prefix starts at 1 and appends each coded bit;
   - the rest are flags.
3. The table has two levels: the root, and the use's context.

`sint(v)` codes v as follows:
- a nonzero bit (node 0 of a 2-node chain with the same two levels);
- if nonzero, a sign bit (node 1);
- then `uint(|v| − 1)`.

## 4. The walk (`walk.rs`)

The sections come in this order:
1. header
2. patient
3. intervals
4. procedures
5. bleeding and cycles
6. pain
7. symptoms
8. BBT
9. mucus, ovulation test, PdG test, pregnancy test, sex, mood, energy
10. sleep
11. pill log
12. medications
13. custom series

Each per-day built-in section starts with a **used** flag: one chain with only a root, shared by all series. If it is 0, the series is entirely unrecorded and nothing else of it is coded. BBT's flag precedes its header. Custom series have no used flag, because they are never empty.

### 4.1 Header

- `uni(36525, start − 2000-01-01)` (days)
- `uni(400, days − 1)`

### 4.1b Patient

1. A flag: patient present. If 0, the section ends.
2. A flag: family name present; if 1, the name follows as text.
3. `uni(4, number of given names)`, then each given name as text.
4. `uni(4, birth date form)`: 0 none, 1 YYYY, 2 YYYY-MM, 3 YYYY-MM-DD. Then:
   - form ≥ 1: `uni(startYear − 1900 + 1, year − 1900)`;
   - form ≥ 2: `uni(12, month − 1)`;
   - form 3: `uni(31, day − 1)`.

Names are text (section 4.3) in the label family, each front-coded against the previous name, with at most 256 bytes. Validation (section 5) rejects impossible dates and dates after the window start.

### 4.2 Concept references

A concept slot is coded with a choice symbol, using a chain (root, kind of slot: 7 kinds). It has 4 symbols when the slot has a built-in table (symptoms, medications) and 3 symbols otherwise:
- **table** (choice 0): `uni(table size, position)`.
- **seen**: `uni(number of concepts seen so far on this card, position in first-appearance order)`.
- **built-in**: `uni(NB, id)`.
- **new**: spelled out (below).

The encoder takes the first choice that applies, in this order: table, seen, built-in, new. The decoder rejects:
- a "seen" reference to a table entry;
- a "built-in" reference to a seen or table concept;
- a spelling of a known concept.

After any reference the concept counts as seen.

**Spelling.** First the system choice: 4 symbols, chain (root, slot kind):

| choice | meaning | what follows |
|---|---|---|
| 0 | SNOMED CT | nothing |
| 1 | another well-known system | its index among the 8 others, as an 8-symbol tree |
| 2 | a system declared earlier on this card | `uni(count, index)` |
| 3 | a new system | its URI as text: URI family, front-coded against the previous URI, ≤ 255 bytes |

Then the code:
- **SNOMED CT.** A partition flag (modelled, root only: 0 = "00", 1 = "10"), then `uint(item − 100, IC_SNOMED, 50 bits)`. The id is item ‖ partition ‖ Verhoeff check digit.
- **Other systems.** First the code form: 3 symbols, chain (root, system class: LOINC, RxNorm, other well-known, declared).
  - **number** if the code matches `0|[1-9][0-9]{0,17}`: `uint(value, IC_NUM, 60)`.
  - **digits-check** if it matches `[1-9][0-9]{0,14}-[0-9]`:
    - `uint(digits − 1, IC_DASH, 50)`;
    - a modelled flag: the check digit equals the Luhn/LOINC mod-10 digit of the digits;
    - if not, `uni(9, (check − luhn − 1) mod 10)`.
  - **text** otherwise: front-coded against the previous text code of the same system, ≤ 512 bytes.

For a concept outside the well-known systems, a has-label flag follows (chain: root, slot kind). When set, the label follows as text, front-coded against the previous label, ≤ 800 bytes.

### 4.3 Text

There are three text families: codes (also used for units), URIs, and labels (also used for patient names). Each family has two chains, allocated on first use:
- end: 1 node; levels root, previous-byte class (9), class·8 + length bucket (72);
- byte: a 256-symbol tree; levels root, previous-byte class (9), previous byte (256).

The byte classes are: start, a–z, A–Z, 0–9, `-`, `_./:`, space, other ASCII, ≥ 0x80. The length buckets are 0, 1, 2, 3–4, 5–8, 9–16, 17–32, 33+.

If there is a previous string, `uint(lcp, IC_LCP, 11)` comes first. Here lcp is the longest common prefix, in bytes, with the previous string. The prefix is copied, and the lcp is counted as work (section 5.3). Then, for each further byte:
- an end flag;
- if not at the end, the byte.

At the maximum length the end is implicit. The decoder checks the result later: it must be valid UTF-8 and pass the model's code and label rules.

### 4.4 Intervals and procedures

**Intervals.** `uint(count, IC_IV_COUNT, 9)` (≤ 256). Then, for each interval in canonical order:
- `uint(start − previous start, IC_IV_START, 10)`;
- the kind: 16 symbols (15 kinds, 15 = custom), chain (root, previous kind);
- for a custom interval, two concept references (slot kind: interval);
- a modelled flag "ends on the last day of the window"; if not, `uint(end − start, IC_IV_LEN, 10)`.

**Procedures.** `uint(count, IC_PR_COUNT, 10)` (≤ 512). Then, for each:
- `uint(day − previous day, IC_PR_DAY, 10)`;
- the kind: 6 symbols, 5 = custom, followed by a concept reference.

### 4.5 Bleeding and cycles

**Onsets.**
- A bleed day has a value in {bleeding, light, moderate, heavy}.
- An onset is a bleed day with no bleed day in the `gap` = 7 days before it.
- The onsets are coded first:
  1. A flag "any onset" (chain: root, context 0). If set, `uint(first onset, IC_ONSET0, 10)` follows.
  2. Then, repeatedly: a flag "another onset", with context 1 if there is no prediction yet, 2 if the predicted next onset falls inside the window, 3 if outside.
  3. If set, the cycle length L:
     - for the first length, `uint(L − gap − 1, IC_LEN0, 10)`;
     - after that, `sint(L − P, IC_RESID0 + min(lengths so far, 3), 12)`.

The prediction P is the median of the last three lengths. With one length it is that length; with two, (a + b + 1)/2.

**Days.** Then, for every day:
- **Onset day.** The value is one of 4 bleed values. The chain is (root, previous onset's value: 5 states).
- **Other days.**
  - First a recorded flag: chain (root, prev·2 + prev2, (prev·2 + prev2)·2 + in-episode). In-episode means a bleed day falls within the `gap` days before.
  - If in-episode: one of the 7 values, mixture `EP`. Its contexts are:
    - yesterday's value (0 = unrecorded);
    - the day of the period, min(day − onset, 7) − 1;
    - the value on the same day of the previous period, or 8 if there is none.
  - Otherwise: one of {no-bleeding, flow-none, spotting}. The chain is (root, previous such value: 4 states).

The encoder derives the onsets from the values, so the onset list and the values always agree. A decoded card where they disagree fails the canonical check.

### 4.6 Cycle features

After bleeding, every day gets a phase bucket:

| bucket | condition |
|---|---|
| 0–3 | inside a period: from its onset to its last bleed day, by day of period 1, 2, 3, 4+ |
| 4 | next onset in 1–3 days |
| 5 | next onset in 4–7 days |
| 6 | next onset in 8–12 days |
| 7 | next onset in 13–16 days |
| 8 | next onset in 17+ days |
| 9 | overdue (the predicted onset has passed) |
| 10 | unknown |

- "Next onset" is the actual next onset, or after the last one, last onset + P.
- The BBT class is luteal for buckets 4–6, overdue for 9, unknown for 10, and follicular otherwise.
- The day's **activity** is the number of series already coded as recorded on that day.

### 4.7 Per-day categorical series

This covers pain (11 values), the seven coded series (their levels plus 1 for escape), the pill log (2) and custom boolean series (2). For each day:
- A recorded flag, mixture `REC`, contexts:
  - prev / prev2: recorded on the previous one / two days;
  - activity: min(activity, 2);
  - phase.
- If recorded, the symbol, mixture `VAL`. Its contexts are the last recorded symbol (0 = none yet) and the phase.

An escape symbol is followed by:
- if this series has had escapes before: a modelled flag "new escape", and if not new, `uni(count, index)`;
- if new, a concept reference (slot kind: escape value).

### 4.8 Numeric series

This covers BBT, sleep and custom quantities.

- **BBT header:** a unit flag (0 = Cel), a time flag, and if a time is present, `uni(1440, minutes)` then `uni(120, offset index)`.
  - offset index = sign·60 + hours·4 + quarter;
  - index 60 (−00:00) is invalid.
- **Every day:** the recorded flag, mixture `REC` (as in section 4.7).
- **First recorded value:**
  - `uint(g, IC_GRID, 34)`, where g is the gcd of |v − v0| over all values, and 0 when all values are equal;
  - then v0: `uni(hi − lo + 1, v0 − lo)` for BBT (Cel 3400..4200, °F 9300..10760) and sleep (0..1440); `sint(v0, IC_V0, 34)` for custom quantities.
- **Later values when g = 0:** nothing; the value is v0.
- **Later values otherwise:** the value is q = (v − v0)/g, coded as the residual `q − pred` with `sint` in a per-series chain (root, activity bucket = min(bitlen(A), 15)).

**The prediction** is chosen among four candidates, all in fixed point × 256:
1. the last q;
2. a running level;
3. the level of the day's BBT class;
4. the level of the day's weekday, (start + day) mod 7.

The candidate with the smallest error memory E wins; ties go to the lowest index. Then `pred = (candidate + 128) >> 8`.

**Updates after each value**, with qf = q·256:
- `E_i += |qf − cand_i| − (E_i >> decay)`;
- each level moves by `(qf − level) >> ema`; a level's first sample sets it;
- `A += (|res|·16 − A) >> 3`.

Defaults: ema = 3, decay = 4. The first value initialises all levels to 0, because q0 = 0.

### 4.9 Set series

This covers symptoms (table: 35 built-ins), medications (table: 7, each item with a taken/missed status) and custom coded series.

Each set series keeps a vocabulary: its concepts in first-appearance order. For each day:
- A nonempty flag, mixture `REC`.
- If nonempty:
  1. **Scanned slots.** For each of the first S = 24 vocabulary slots, a present flag, mixture `ITEM`. Its contexts are:
     - the slot;
     - its state yesterday (absent, present/taken, missed);
     - count so far today: min(·, 2);
     - phase.
  2. **Status.** For medications, a present item has a missed flag, chain (root, previous state, slot·3 + previous state). Items beyond the scan, and new items, use the contexts (0, S·3).
  3. **Other known concepts.** If the vocabulary is longer than S: `uint(count)`, then each one's vocabulary index in increasing order, as `uni(remaining range, gap)`.
  4. **New concepts:**
     - `uint(count − 1)` if nothing else is present today, otherwise `uint(count)`;
     - then each new concept's reference in canonical order;
     - each is appended to the vocabulary.

A day holds at most 64 items. The decoder stores items in coding order and sorts each day canonically after the walk.

### 4.10 Custom series

`uint(count, IC_CUSTOM_COUNT, 6)` (≤ 32). Then, for each series in canonical order:
1. the code (concept reference, slot kind: custom code);
2. the shape: 3 symbols;
3. for quantity: the unit as text (code family, front-coded against the previous unit, ≤ 64 bytes), then `uni(7, scale)`;
4. the values: section 4.7 (boolean), 4.9 (coded) or 4.8 (quantity), without a used flag.

## 5. Limits, modes and bounds

### 5.1 What the encoder refuses

| condition | status |
|---|---|
| `validateJson` (and so `validate`) rejects the model | MALFORMED, with validate's field path |
| the card would exceed 4,096 bytes (no QR code holds more) | LIMIT |

Nothing else is refused. In particular, the encoder never refuses a model because its Bundle is large or because it would be slow to decode: those are warnings for tools (section 5.4).

The encoder abandons a coding pass as soon as its output is certain to exceed 4,096 bytes. So the cost of encoding a very large model is bounded by the model, not by the card.

### 5.2 Modes, and the worst-case bound on card size

The first decision is the mode flag: 0 for modelled, 1 for plain.
- A **plain** card codes every modelled decision at p0 = 32768.
- `uni` decisions keep their exact probabilities in both modes.

The encoder produces both cards and emits the shorter, choosing the modelled one on a tie.

So **a card is never longer than the plain coding of the same walk**. The plain coding is a fixed-cost representation:
- one bit per adherence flag, per tree level of a symbol, and per scanned set slot;
- log2(n) per uniform value;
- 2·bitlen + 1 bits per integer;
- 9 bits per text byte.

The `cy_sizes` export reports both sizes. Measured with `sizes.ts`: on the random-model generator the card is a median 0.67 of the plain size (maximum 1.00, where plain mode was chosen). It is 0.72 on uniform noise in every series and 0.12 on alternating extremes. For data with no exploitable structure, the card falls back to the plain coding.

### 5.3 Termination and the true worst cases

**Every decode terminates**, by the model's own limits:
- Every loop runs over something the model bounds: days (≤ 400), series (13 built-in + ≤ 32 custom), items per set per day (≤ 64), set items in total (≤ 20,000 facts), intervals (≤ 256), procedures (≤ 512), distinct concepts (≤ 21,504) and code systems (≤ the concepts), string lengths (code 512, URI 255, label 800 and name 256 bytes), and integer widths (≤ 64 bits).
- A decoded count beyond its limit is refused as soon as it is read. There is no recursion; JSON skipping uses an explicit stack ≤ 128 deep. All indexing is checked.
- The module contains no panic path: the panic handler calls an undefined symbol, so a build in which any panic survives optimisation fails to link.

**The 4,096-byte card bounds the number of decisions.** Counts are halved at 255, so no adaptive decision can be more certain than about 255.5/256, and each costs at least about 0.0028 bits. A 32,768-bit card therefore holds at most about 12 million decisions. Text copied by common prefixes adds at most the model's string bytes, about 17 M. A decision costs at most about 1,400 WebAssembly instructions and a copied byte a few, so no card can cost more than about 17 billion instructions, about 1.5 s on a desktop.

**Worst cards constructed.** These were built under the model's limits and sized to just fit 4,096 bytes; all measured on this build, at opt-level 3:

| card | card B | work | instructions | Bun | Node | memory | Bundle |
|---|---:|---:|---:|---:|---:|---:|---:|
| 1,080 new concepts, 128-code-point codes spelled byte by byte | 4,093 | 4.85 M | 4.9 G | 0.44 s | 0.44 s | 23 MiB | 0.9 MB |
| 683 concepts, each in its own 255-character system | 4,093 | 4.63 M | 4.7 G | 0.47 s | 0.50 s | 24 MiB | 0.7 MB |
| 20,000 facts (the model's limit), every coding long and labelled | 809 | 1.0 M | 1.06 G | 0.16 s | 0.21 s | 73 MiB | 67.5 MB |
| 34 set series scanning a 24-item vocabulary on all 400 days | 872 | 0.35 M | 0.48 G | 0.06 s | 0.06 s | 10 MiB | 3.8 MB |
| the heaviest sample (wellness-diary) | 1,870 | 25 k | 30 M | 5 ms | | 6.5 MiB | 0.76 MB |

**The worst rejected input** is a worst card with one byte appended. It decodes fully, then fails the canonical check: 3.5 G instructions and 0.5 s.

**The largest Bundle** the model allows is 20,000 facts, each with two codings of a 255-character system, a 128-code-point code and a 200-code-point label. That is about 68 MB.

**Memory.** The module declares a maximum of 1 GiB (16,384 pages). Structures grow with the card. Memory is dominated by the Bundle: 73 MiB for the largest one, under 25 MiB for every other worst card, and 2.3–6.6 MiB for the samples.

### 5.4 Warnings for tools

`cy_cost(card or model)` in the tools module reports:
- the work and decisions of the decode;
- facts, Bundle bytes and memory (for a model, memory includes encoding it);
- `estInstructions = 1,400·work + 4·bundleBytes + 5 M`, an upper envelope of every measurement above.

Recommended thresholds for an "unusually costly to decode" warning, each about 30–100 times the heaviest realistic sample:

| figure | heaviest sample | warn at |
|---|---:|---:|
| `estInstructions` | 43 M (wellness-diary; 30 M counted) | 4,000,000,000 (≈ 90×, about 0.4 s on a desktop) |
| `bundleBytes` | 1.06 MB (power-tracker) | 32 MiB (≈ 30×) |
| `memoryBytes` | 6.6 MiB (own-vocabulary) | 256 MiB (≈ 40×) |

### 5.5 Decoder totality

All of section 5.3 holds for every input, including random bytes and hostile cards. The test suite fuzzes 35,000 inputs with a generous per-call time limit that would still catch a hang.

## 6. Model constants and why

The constants are structural; none were fitted to particular samples. Their sensitivity is in `sizes.ts`; the README lists the results.

| constant | value | reason |
|---|---|---|
| KT root prior | ½ count each | minimax-optimal for an unknown binary source |
| parent prior `alpha` | 2 counts | an unseen context starts at its parent; two observations of its own outweigh it |
| halving `limit` | 255 | keeps about the last 128–255 observations per context: years of daily data stay adaptive to habit changes |
| `pmin` | 16/65536 | caps a surprise at about 12 bits |
| episode `gap` | 7 days | bleeding separated by less than a week is one episode; cycles shorter than about two weeks are not physiological |
| cycle predictor | median of 3 | robust to one unlogged or skipped period |
| phase buckets | 1–3, 4–7, 8–12, 13–16, 17+ days before onset | the luteal phase is 12–14 days, so ovulation is ~14 days before onset; premenstrual symptoms cluster in the last week |
| level tracker | 1/8 | about one week of memory |
| predictor memory | 1/16 | about two weeks |
| scan width | 24 | covers the built-in-sized vocabularies; larger vocabularies are coded by index |

## 7. Worked example

A five-day window from 2026-03-01: bleeding moderate, heavy, light, (not recorded), no-bleeding; pain 4 and a menstrual cramp on day 0. Model JSON, card bytes and the trace (`cy_trace`), as produced by the build in this directory:

```
611 byte model JSON → 9 byte card: a17bd0565df5001780
decodes to 3629 bytes; equal: true
  1.00 bits  coding mode: plain (every decision at probability 1/2)
 23.80 bits  window: 2026-03-01, 5 days
  1.00 bits  no patient identity
  1.00 bits  number of intervals: 0
  1.00 bits  number of procedures: 0
  2.00 bits  first period starts on day 0
  1.00 bits  no further period onset in the window
  2.00 bits  day 0 bleeding (period starts): moderate
  4.00 bits  day 1 bleeding: heavy (period day 2, yesterday moderate)
  4.00 bits  day 2 bleeding: light (period day 3, yesterday heavy)
  1.00 bits  day 3 bleeding: not recorded
  3.00 bits  day 4 bleeding: no-bleeding (period day 5)
  1.00 bits  pain: series used
  5.00 bits  day 0 pain: 4 (period day 1)
  4.00 bits  days 1–4 pain: not recorded
  1.00 bits  symptoms: series used
  9.13 bits  day 0 symptoms: SNOMED CT 431416001 (period day 1)
  4.00 bits  days 1–4 symptoms: not recorded
  1.00 bits  bbt: series not used (nothing recorded all year)
  1.00 bits  mucus: series not used (nothing recorded all year)
  1.00 bits  ovulationTest: series not used (nothing recorded all year)
  1.00 bits  progesteroneTest: series not used (nothing recorded all year)
  1.00 bits  pregnancyTest: series not used (nothing recorded all year)
  1.00 bits  sex: series not used (nothing recorded all year)
  1.00 bits  mood: series not used (nothing recorded all year)
  1.00 bits  energy: series not used (nothing recorded all year)
  1.00 bits  sleep: series not used (nothing recorded all year)
  1.00 bits  pill: series not used (nothing recorded all year)
  1.00 bits  medications: series not used (nothing recorded all year)
  1.00 bits  number of custom series: 0
sum 80.9 bits; card 72 bits
```

Reading it:
- The coder chose **plain** mode: with five days, the adaptive models cannot repay what they cost to learn, so every modelled decision is a flat bit.
- The window start is `uni(36525)` and the length `uni(400)`: 15.2 + 8.6 = 23.8 bits.
- The onset list is: "any onset" = 1 and the first onset `uint(0)`, a single stop bit (2 bits together), then "another onset?" = 0 (1 bit).
- Day 0 is an onset, so no recorded flag is coded. Its value is one of 4 symbols, i.e. two tree decisions, giving "moderate".
- Days 1–2 are in-episode, with one of 7 values; day 3 is not recorded; day 4 is in-episode, "no-bleeding".
- Each unused series costs its used flag only.
- The cramp is a symptom given by table position: choice symbol, then `uni(35, 0)`.
- The ideal costs add up to 80.9 bits. The terminated card is 72 bits: termination (section 2.2) chose a final value with many trailing zero bytes, and they are not transmitted.

## 8. The trace (tools module)

`cy_trace(card)` decodes the card and returns JSON:

```
{"bytes": n,
 "symbols": [{"cat", "day", "days"?, "what", "cost"}...],
 "categories": {...},
 "modelledBits256", "cardBits256", "terminationBits256",
 "mode"}
```

- Costs are in 1/256 bits, computed as `256·(16 − log2 p)` of each decision.
- Runs of "not recorded" days are merged into one symbol with `days`.
- Declarations of new concepts are their own symbols, in the category `declarations`.
- The patient has its own category.
