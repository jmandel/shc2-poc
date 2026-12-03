# Menstrual-history compact format, version 1

This format carries one person's day-by-day menstrual log over a date range
of 1 to 512 days. A typical year takes 40 to 60 bytes; a year logged with
many symptoms takes about 130. A decoder turns the bytes into a FHIR R4
Bundle (section 5). `decoder.c` is the reference decoder and `encoder.ts`
the reference encoder.

## 1. Data model

The range is `N` consecutive days, numbered `0..N-1` from a start date. Each
day has:

- **tracked**: true or false. A day is untracked when the person was not
  logging, so the absence of data that day says nothing. On a tracked day,
  absence of data means "nothing to report".
- **bleeding**: `none`, `spotting`, `light`, `medium` or `heavy`. Must be
  `none` on untracked days.
- **8 symptoms**, each with a severity of `0` (absent), `1` (mild),
  `2` (moderate) or `3` (severe). Must be 0 on untracked days. The fixed
  symptom order is: `cramps, headache, bloating, breastPain, fatigue,
  moodSwings, lowBackPain, acne`.

A **period** is a maximal run of consecutive days whose bleeding is light,
medium or heavy. Spotting days are never part of a period.

## 2. Primitives

Byte 0 is the format version and must be `0x01`. Every later byte is read
as a bit string, most significant bit first.

- `u(n)`: an n-bit unsigned integer, MSB first.
- `ue`: an order-0 Exp-Golomb code. It is `z` zero bits, then a `1` bit,
  then `z` more bits `b`, and its value is `2^z − 1 + b`. At most 16
  leading zeros are allowed, so the maximum value is 131070; more than 16
  zeros is an error. Examples: `1`=0, `010`=1, `011`=2, `00100`=3,
  `00101`=4.
- `se`: a signed value carried in a `ue` code. If the `ue` value `k` is odd,
  the result is `+(k+1)/2`; if `k` is even, it is `−k/2`. So the codes run
  0, +1, −1, +2, −2, and so on.

## 3. Layout

```
byte 0        version = 0x01
u(16)         start day S = days since 2000-01-01 (0 = 2000-01-01, max 2179-06-06)
u(9)          N − 1   (N = 1..512)
RunList       untracked     (no payload, not anchored)
RunList       period        (payload = flow level, not anchored)
RunList       spotting      (no payload, anchored)
RunList × 8   symptoms in the fixed order above (payload = severity, anchored)
zero bits     padding to the next byte boundary
```

The input must end exactly at the byte that holds the last bit. Padding
bits must be zero, and no bytes may follow.

### 3.1 RunList

A run list stores a set of days as maximal runs (`start`, `length`), in
ascending order. In a list with a payload, each day in a run also carries a
value from 1 to 3. For the period list the values mean 1 = light,
2 = medium, 3 = heavy. For a symptom list they are the severity.

```
ue  count                         (count ≤ ⌊(N+1)/2⌋)
for k in 0..count−1:
  if k = 0:   start = ue ;  length = ue + 1
  else:       start = predicted_start(k) + delta   (see below)
              length = prev_length + se
  if payload: one Value code per day j = 0..length−1
```

Run `k ≥ 1` is coded against a prediction as follows:

1. **Anchored lists only** (spotting and symptoms). Let `P[0..m−1]` be the
   start days of the periods in ascending order; they are known once the
   period list is decoded. Take `p`, the start of the previous run (run
   `k−1`). Find the index `i` of the period start nearest to `p`, choosing
   the smaller `i` on a tie. If `i+1 < m`, then
   `start = P[i+1] + (p − P[i]) + se`. That is, the run is predicted at
   the same offset from the next period as the previous run had from its
   own period.
2. If rule 1 does not apply, either because the list is not anchored or
   because there is no `P[i+1]`:
   - for `k = 1`: `start = prev_end + 2 + ue`
   - for `k ≥ 2`: `start = 2·prev_start − prev_prev_start + se` (the
     previous gap repeated).

Here `prev_start`, `prev_end` and `prev_length` are the start, last day and
length of run `k−1`, and `prev_prev_start` is the start of run `k−2`.

**Value code.** For day `j` of run `k`, the predicted value `q` is:

- `k = 0`: `q = 2` for `j = 0`, and otherwise the value of day `j−1` of
  this run.
- `k ≥ 1`: `q` is the value of day `min(j, prev_length−1)` of run `k−1`. The
  run's flow or severity curve is predicted from the previous run.

Then the bit `0` means the value is `q`. The bits `1 b` choose one of the
two values in {1,2,3} other than `q`, taken in ascending order: `b = 0`
picks the lower one and `b = 1` the higher one.

**Validity.** The decoder rejects the input unless every run satisfies
all of these:

- `start ≥ 0`.
- `length ≥ 1`.
- `start + length ≤ N`.
- For `k ≥ 1`, `start ≥ prev_end + 2`, so runs are separated by at least
  one day. This is what makes them maximal.

### 3.2 Cross-list constraints

The decoder rejects the input if any of these fails:

- Every day in a period run or a spotting run is tracked.
- No spotting day is also a period day.
- Every day with a symptom severity above 0 is tracked.

## 4. Canonical encoding

Every field has exactly one bit pattern: `u(n)` is fixed width; `ue` has
no overlong forms; `se` is a bijection; and the value code is a prefix
code over the two or three choices. The run lists are forced by the day
data, because runs are maximal, sorted and must be separated by at least
one day. The padding and length rules leave no freedom at the end.
Together these mean every accepted byte string is the unique encoding of
its day data. The test suite checks this: for every accepted input,
including fuzzed ones, it re-encodes the decoded Bundle and compares the
bytes.

The model has no other freedom either. "Untracked" and "tracked with
nothing logged" are different states with different encodings, and there
is no optional or reorderable field.

## 5. FHIR output

The output is minified JSON with keys in exactly the order shown. Dates are
`YYYY-MM-DD`. `D(d)` means the date of day `d`.

```
{"resourceType":"Bundle","type":"collection","entry":[E0, E1, ...]}
Ei = {"fullUrl":"resource:i","resource":R}
```

Every Observation has the form
`{"resourceType":"Observation","status":"final","code":{"coding":[{"system":SYS,"code":CODE}]},"subject":{"reference":"resource:0"}, …rest}`.
The entries appear in this order:

1. `resource:0` is `{"resourceType":"Patient"}`. It is a placeholder that
   carries no identity; see the README.
2. One Observation for the whole range: LOINC `49033-4` *Menstrual History
   – Reported*, with `"effectivePeriod":{"start":D(0),"end":D(N−1)}`.
3. One Observation per maximal untracked span, in date order: the
   placeholder code
   `https://example.org/fhir/CodeSystem/menstrual-tracking#untracked-interval`,
   with `effectivePeriod`.
4. One Observation per period whose start and end are both observed, in
   date order. A period `[s,e]` is observed when `s > 0`, day `s−1` is
   tracked, `e < N−1` and day `e+1` is tracked. The code is SNOMED
   `161720007` *Duration of menstrual flow*, with
   `"effectivePeriod":{"start":D(s),"end":D(e)},"valueQuantity":{"value":e−s+1,"system":"http://unitsofmeasure.org","code":"d"}`.
5. At most one LMP Observation, for the last period `[s,e]`. It is emitted
   only if `s > 0`, day `s−1` is tracked, and every day from `s` to `N−1` is
   tracked. The code is LOINC `8665-2` *Last menstrual period start date*,
   with `"effectiveDateTime":D(N−1),"valueDateTime":D(s)`.
6. For each day `d` in ascending order:
   - If the bleeding is not `none`: SNOMED `364308001` *Quantity of
     menstrual blood loss*, with `"effectiveDateTime":D(d)` and
     `"valueCodeableConcept":{"coding":[{"system":"https://example.org/fhir/CodeSystem/menstrual-flow","code":F}]}`.
     F is one of `spotting|light|medium|heavy` (a placeholder CodeSystem).
   - Then, for each symptom in the fixed order with severity above 0:
     `code` is the symptom's SNOMED code and the value is a SNOMED
     severity, in the form
     `"effectiveDateTime":D(d),"valueCodeableConcept":{"coding":[{"system":"http://snomed.info/sct","code":SEV}]}`.

| symptom | SNOMED CT | | severity | SNOMED CT |
|---|---|---|---|---|
| cramps | 431416001 Menstrual cramp | | 1 | 255604002 Mild |
| headache | 25064002 Headache | | 2 | 6736007 Moderate severity |
| bloating | 116289008 Abdominal bloating | | 3 | 24484000 Severe |
| breastPain | 53430007 Pain of breast | | | |
| fatigue | 84229001 Fatigue | | | |
| moodSwings | 18963009 Mood swings | | | |
| lowBackPain | 279039007 Low back pain | | | |
| acne | 11381005 Acne | | | |

**Meaning for a consumer.** Within the range of the `49033-4` Observation,
a day not covered by an `untracked-interval` was tracked. On a tracked day,
a missing bleeding Observation means no bleeding, and a missing symptom
Observation means the symptom was absent.

## 6. Worked example

The example covers 2025-01-01 to 2025-02-28 (59 days). Logging stopped
from Feb 20 to Feb 28. The data:

- A period on Jan 3–7 with flow medium, heavy, heavy, medium, light.
- Spotting on Jan 17.
- A period on Jan 31 to Feb 3 with flow medium, heavy, medium, light.
- Cramps on Jan 3 (moderate), Jan 4 (mild) and Jan 31 (moderate).

The start day is 2025-01-01, which is day 9132. The test suite checks this
example.

Encoded: `01 23 ac 1d 20 66 25 b2 b7 05 d9 c8 23 6d 2b 7f` (16 bytes)

```
byte 0        00000001                      version 1
bits  8–23    0010001110101100              start day 9132 (2025-01-01)
bits 24–32    000111010                     N−1 = 58
untracked
bits 33–35    010                           count 1
bits 36–46    00000110011                   run 0 start = 50 (Feb 20)
bits 47–53    0001001                       run 0 length−1 = 8 (length 9)
period
bits 54–56    011                           count 2
bits 57–59    011                           run 0 start = 2 (Jan 3)
bits 60–64    00101                         run 0 length−1 = 4
bits 65       0                             day 2: medium (predicted 2 = medium)
bits 66–67    11                            day 3: heavy (pred medium; others {1,3}, pick higher)
bits 68       0                             day 4: heavy (pred = previous day, heavy)
bits 69–70    11                            day 5: medium (pred heavy; others {1,2}, higher)
bits 71–72    10                            day 6: light (pred medium; others {1,3}, lower)
bits 73–81    000010111                     run 1 start = prev_end 6 + 2 + 22 = 30 (Jan 31)
bits 82–84    011                           run 1 length = 5 + se(−1) = 4
bits 85       0                             day 30: medium (pred = run 0 day 0 = medium)
bits 86       0                             day 31: heavy  (pred = run 0 day 1 = heavy)
bits 87–88    11                            day 32: medium (pred heavy; higher of {1,2})
bits 89–90    10                            day 33: light  (pred medium; lower of {1,3})
spotting
bits 91–93    010                           count 1
bits 94–102   000010001                     run 0 start = 16 (Jan 17)
bits 103      1                             run 0 length−1 = 0
cramps
bits 104–106  011                           count 2
bits 107–109  011                           run 0 start = 2 (Jan 3)
bits 110–112  010                           run 0 length−1 = 1 (length 2)
bits 113      0                             day 2: moderate (predicted 2)
bits 114–115  10                            day 3: mild (pred 2; lower of {1,3})
bits 116      1                             run 1 start: anchored. prev start 2 is nearest
                                            period start P[0]=2, offset 0, so the prediction
                                            is P[1]+0 = 30; se 0 gives 30 (Jan 31)
bits 117–119  011                           run 1 length = 2 + se(−1) = 1
bits 120      0                             day 30: moderate (pred = run 0 day 0 = 2)
headache … acne
bits 121–127  1111111                       seven empty lists (count 0)
(128 bits: no padding needed)
```

The decoded Bundle has 18 entries in 5,738 bytes of JSON:

- the Patient placeholder;
- the range Observation;
- one untracked interval (Feb 20–28);
- two period-duration Observations (5 d and 4 d), since both periods have
  tracked days on each side;
- no LMP, because tracking stops after the last period, so a later period
  cannot be ruled out;
- ten bleeding-day Observations;
- three cramp Observations.

## 7. Versioning, limits and status codes (codec ABI v0.1)

The module implements codec ABI v0.1, which is specified in
`../../CODEC-ABI.md`. Every rejection returns one of the ABI status codes
below.

| status | when |
|---|---|
| 0 OK | the input is a valid version-1 encoding; the output is the Bundle |
| 2 UNSUPPORTED | byte 0 is anything other than `0x01` (including an input that is only a version byte) |
| 1 MALFORMED | byte 0 is `0x01` but the bit string breaks any rule in §2–§3: empty input, truncation, an Exp-Golomb code with more than 16 leading zeros, a run count above ⌊(N+1)/2⌋, overlapping or adjacent runs, a run past day N−1, data on an untracked day, spotting on a period day, non-zero padding or trailing bytes |
| 3 LIMIT | the input is longer than 4,096 bytes, or the output would exceed 4 MiB, or linear memory cannot grow |

**Limits.**

- **Day count.** The 512-day cap is part of the format, since `N−1` is a
  9-bit field. A larger range cannot be expressed, so it can never be
  LIMIT.
- **Input size.** Encodings longer than 4,096 bytes (the ABI input limit)
  are not valid version-1 encodings. The reference encoder refuses to
  produce them, and the decoder answers LIMIT without parsing.
  Realistic years take 6–200 bytes. The densest input I could construct
  takes about 3.7 KB. It has periods only on days 0 and 511, so every
  anchored prediction is about 500 days off, and every other day carries
  spotting plus all 8 symptoms. I have not proved that no valid day data
  needs more than 4,096 bytes; any such data is simply not representable.
- **Output size.** Every valid encoding decodes to at most about 1.6 MB of
  JSON (512 days × 9 Observations, plus at most 513 summary
  Observations), which is below the 4 MiB ABI limit. A LIMIT caused by
  output size or memory therefore cannot occur for valid input. The check
  is still enforced.

**Versions.** A future version that changes the symptom set, adds fields or
changes the FHIR mapping must use a new version byte. A version-1 decoder
answers UNSUPPORTED (2) for it.
