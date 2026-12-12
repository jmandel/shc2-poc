# What fits when every measurement survives?

In isolation, the order and series changes moved the ten-second six-lead
example from 1,318 to **1,052 bytes**. The exact seven-day CGM example moved
from 1,659 to **1,615**, with every jittered timestamp intact. Power tracker
moved from 1,693 to **1,565**. These are new V25, V30 and V30 fits respectively.
All three previous V40 regressions on shuffled cycles and UUID-addressed eye
exams also fit again. No issuer normalization contributed to those results.

The combined ECG, CGM and cycle result was **42,369 → 40,567 bytes, down 4.25%**.
That misses the [8–15% target](next.md). Another 1,588 bytes would be needed
for 8%. The tests below help distinguish predictable information still worth
recovering from hard-to-compress measurements.

## Measurement scope

[Per-case unsigned bytes](../../measurements/sequence-analysis.tsv) cover a
native experiment on the engine at the start of the research plan with Packs
held fixed. Each stage includes the previous one. Ordering removes a second
reconstruction map and gives priority to predictor inputs. Cursor improves
permutation coding. Clock adds the shared axis, precision and offset changes.
Sequence adds the final adaptive integer predictor and residual model. A blank
means that stage was not measured. Delta is sequence minus baseline. These
are isolated runs, so do not add the savings to other experiments.

Sizes include three SH2 envelope bytes and the selected Pack identifier when
applicable. Under the lab's unsigned numeric transport assumptions, V20/25/30/35/40-L
allow 769/1,179/1,633/2,197/2,839 card bytes respectively. Signatures and other
transports require a new calculation. No physical scans are implied.

| Set | Cases | Baseline | Ordering | Cursor | Clock | Sequence | Newly fit at V20/25/30/35/40 |
|---|---:|---:|---:|---:|---:|---:|---|
| Samples | 69 | 62,626 | 62,608 | 62,577 | 62,280 | 60,434 | 2/1/2/0/0 |
| Mixed | 10 | 25,484 | 25,488 | 25,339 | 24,988 | 24,489 | 0/0/0/1/1 |
| Independent packages | 42 | 116,310 | 116,311 | 116,305 | 116,300 | 116,304 | 0/0/0/0/0 |
| Seven targeted mutations | 413 | 1,570,876 | 1,562,780 | 1,562,331 | 1,554,914 | 1,543,452 | 7/11/11/4/6 |
| Order × addressing | 154 | 1,115,725 | 1,099,029 | 1,085,363 | — | 1,072,588 | 2/22/15/12/18 |

No final losses at these five thresholds. The largest byte regressions were
+3 for samples, +2 mixed, +3 independent and +5 mutations. The independent
set scarcely changed. It supplies little evidence about new waveform devices.
The synthetic sets reuse cases and include overlaps. Keep them separate.

To reconstruct the input, use the [corpus loader](../../tools/proposal-bench/corpora.ts)
for samples, mixed and independent. Run
`bun tools/proposal-bench/sequence-probes.ts orders` from the project root
for the tab-separated family, case name and exact input JSON. The other
arguments are `mutations` and `loads`. Parse the final column with
`parse_json_exact`, call native `encode_card` with the family Pack (implicit
Base for a0-baseline), add three to its length and compare `decode_card`
against the parsed input. Exact equality passed for the 688 main cases.
Mutations test the newly constructed JSON, including any address changes
made by the generator. The codec restores that input's order and values.
The [wire rules and independent primitive checks](../../spec/fhir-codec/SPEC.md)
cover the decoder separately.

## Order and the three lost fits

| Verbatim case | Previous v2 | Baseline | Ordering | Cursor | Clock | Sequence |
|---|---:|---:|---:|---:|---:|---:|
| Medication doses shuffled | 2,697 | 2,923 | 2,675 | 2,666 | 2,666 | 2,650 |
| Perimenopause shuffled | 2,676 | 2,900 | 2,670 | 2,661 | 2,661 | 2,555 |
| Three-year glaucoma UUID references | 2,839 | 2,867 | 2,867 | 2,862 | 2,687 | 2,678 |

The two shuffled losses came from extracting scattered companion entries and
signaling their positions separately from the remaining order. Keep exact
adjacent companions cheap, send scattered pairs together with ordinary
resources and reconstruct their order once. With more resources in the final
permutation, that stream **grew** from about 1,130 to 1,238 bytes on medication
doses and 1,370 to 1,550 on perimenopause in the first trial. Savings elsewhere
more than paid for this. Removing a separate structural sort cost little
opportunity. Date-column permutations still serve their own purpose and
positional references are still restored.

The eye case remained oversized until the clock stage. Its UUIDs remained
intact. The repeated visits shared a time axis, saving 175 bytes at that stage.
A separate problem in the six-lead example was a date sort moving a derived
channel before the inputs to its predictor. Restoring input precedence took
mixed-offset data from 1,776 to 1,324 bytes **before** clock changes, and
reversed entries from 3,277 to 1,322. Final sizes were 1,057 and 1,056.

For moved blocks, following the previous removal cursor in the remaining
indices makes a run cheap. A small rank displacement also describes
interleavings. The uniform-rank escape for 16 or more items avoids imposing
this structure on random input. Estimate both directions and the uniform
alternative from ranks, without re-encoding card contents. The cursor plus
escape saved 13,666 bytes beyond ordering alone on the 154 cases.

| Original addresses, baseline → final | Perimenopause | Medication doses | Timestamped |
|---|---:|---:|---:|
| Producer | 1,014 → 907 | 1,313 → 1,297 | 2,143 → 2,131 |
| Reverse | 1,297 → 1,190 | 1,411 → 1,396 | 2,281 → 2,267 |
| Type | 1,481 → 1,353 | 2,211 → 1,912 | 2,345 → 2,333 |
| Device, type, code | 1,793 → 938 | 1,969 → 1,321 | 3,095 → 2,240 |
| Chronological | 1,014 → 907 | 1,313 → 1,297 | 2,144 → 2,132 |
| Sparse swaps | 1,128 → 960 | 1,435 → 1,338 | 2,260 → 2,207 |
| Two blocks exchanged | 1,530 → 934 | 1,651 → 1,303 | 2,508 → 2,138 |
| Even then odd | 1,977 → 1,160 | 2,285 → 1,342 | 3,189 → 2,266 |
| Shuffle 1 | 2,900 → 2,555 | 2,923 → 2,650 | 3,864 → 3,648 |
| Shuffle 2 | 2,880 → 2,555 | 2,916 → 2,651 | 3,889 → 3,648 |
| Shuffle 3 | 2,876 → 2,556 | 2,928 → 2,652 | 3,813 → 3,606 |

A uniformly random permutation of n distinguishable entries carries
log₂(n!) bits on average. At 1,434 and 1,213 entries this is about 1,622
and 1,335 bytes respectively. Identical entries can lower that cost.
Shuffled timestamped data still misses V40 by 809 bytes on the first seed.
These costs explain why producer order remains valuable even with a better
verbatim coder. Random identifiers can be even larger. Medication doses with
UUID references in producer order still costs 19,872 bytes.

## Where the bytes went

| Family or sample | Baseline | Final | Value series | Dates | Permutations | Other |
|---|---:|---:|---:|---:|---:|---:|
| ECG (9) | 16,165 | 15,124 | 13,381 | 0 | 0 | 1,743 |
| CGM (5) | 6,361 | 6,113 | 4,705 | 633 | 0 | 775 |
| Cycle (20) | 19,843 | 19,330 | 6,416 | 6,281 | 5 | 6,628 |
| ↳ Power tracker | 1,693 | 1,565 | 426 | 441 | 0 | 698 |
| ↳ Perimenopause | 1,014 | 907 | 187 | 294 | 0 | 426 |
| ↳ Wellness diary | 2,077 | 1,969 | 1,314 | 260 | 0 | 395 |
| ↳ Timestamped | 2,143 | 2,131 | 247 | 1,431 | 2 | 451 |
| ↳ Medication doses | 1,313 | 1,297 | 297 | 689 | 3 | 308 |

These are byte differences in the native range writer around committed
integer series, calendar/timestamp bodies and permutation calls. Exclude
predictor dry runs and count nested clock series only under dates. Arithmetic
coding can shift a byte across a boundary. Other includes headers, choices,
scales, references, scalar dates, categorical data and text. The ECG clock
lives in metadata. The timestamped cycle has most to gain from further work
on time of day, while the diary spends most of its bytes in values.

## Signal cost and residual uncertainty

The adaptive predictor learns six integer first-difference weights in each
of two activity ranges within a series. It transmits no weights and resets
on every series. Flat residuals have a zero-width interval. Otherwise the
encoder can factor an exact common step or model magnitude and direction by
activity. No source samples are filtered, filled, resampled or quantized.

The table compares actual bit cost per sample with two empirical diagnostics.
Record the winning predictor's signed residuals and skip the initial value.
H0 uses one observed histogram. For Hctx, let d be prediction minus the last
actual value and p the last residual, initially zero. Flip the residual sign
if d is negative. Group by floor(log₂(1 + min(63, |d|) + min(63, |p|))).
For each histogram of total m, sum c log₂(m/c) over positive symbol counts c.
Divide the sum over all groups by the original sample count. Gap is the
stream size minus this idealized Hctx size, computed before rounding.
Actual bytes include the first value and signaling. The histograms assume
free knowledge of the record and can overfit. Neither statistic bounds what
a better predictor might recover or measures physical sensor noise.

| Stream | Count | Bytes | Bits/sample | H0 | Hctx | Gap B |
|---|---:|---:|---:|---:|---:|---:|
| afib | 3,600 | 1,467 | 3.26 | 3.33 | 3.14 | 55 |
| av-block | 3,600 | 1,494 | 3.32 | 3.40 | 3.18 | 65 |
| bigeminy | 3,600 | 1,664 | 3.70 | 3.75 | 3.56 | 60 |
| lbbb | 3,600 | 1,755 | 3.90 | 3.89 | 3.77 | 56 |
| nsr | 3,600 | 1,540 | 3.42 | 3.56 | 3.26 | 74 |
| paced | 3,600 | 1,791 | 3.98 | 4.02 | 3.78 | 91 |
| stemi | 2,500 | 1,138 | 3.64 | 3.66 | 3.43 | 67 |
| vtach | 3,600 | 1,695 | 3.77 | 3.72 | 3.66 | 47 |
| wearable I | 2,500 | 399 | 1.28 | 1.63 | 1.18 | 30 |
| wearable II | 2,500 | 432 | 1.38 | 1.80 | 1.24 | 43 |
| Four derived leads combined | 10,000 | 6 | <0.01 | 0 | 0 | 6 |
| Clinic 3d values, each variant | 864 | 411 | 3.81 | 3.70 | 3.48 | 35 |
| Clinic 3d clock, each | 864 | 6 | 0.06 | 0 | 0 | 6 |
| Libre 14d values | 4,019 | 1,749 | 3.48 | 3.50 | 3.38 | 53 |
| Libre 14d clock | 4,019 | 6 | 0.01 | 0 | 0 | 6 |
| Libre 7d exact values | 2,016 | 902 | 3.58 | 3.57 | 3.40 | 46 |
| Libre 7d exact clock | 2,016 | 573 | 2.27 | 2.21 | 2.21 | 17 |
| Variable 14d values | 3,792 | 1,232 | 2.60 | 2.56 | 2.47 | 60 |
| Variable 14d clock | 3,792 | 30 | 0.06 | 0.03 | 0.03 | 16 |

Every acquired amplitude series here used adaptive prediction except stemi,
which used first differences. The four derived leads used exact sibling
prediction at 2, 2, 1 and 1 bytes. This is why the six-lead result should
not be extrapolated to six independently acquired channels. The seven-day
clock had 802 intervals of 300 seconds, 482 of 299 and 469 of 301 among
2,015 intervals. Its whole date column costs 575 bytes, versus 9 for Libre
14d and 32 for variable 14d. Recovering V25 for that seven-day record needs
436 bytes. Simple residual recoding looks unlikely to supply that much.

## Measured load ceilings

These are research prefixes, **unsuitable for issuance**. They keep support
entries and metadata, which can still describe the original longer record.
Each ECG prefix keeps the same whole seconds from each lead at native cadence.
Each CGM prefix keeps readings before the stated multiple of 24 hours from
the first reading. The 131 trials stop at the available record. No clinical
decision about a sufficient duration is implied. All final prefixes reached
the full record's encoded byte count at the final step.

| ECG | Full bytes | Extra B over V20 / V25 / V30 | Largest seconds at V20 / V25 / V30 / V35 / V40 |
|---|---:|---|---|
| afib | 1,654 | 885 / 475 / 21 | 3 / 6 / 9 / 10 / 10 |
| av-block | 1,693 | 924 / 514 / 60 | 3 / 6 / 9 / 10 / 10 |
| bigeminy | 1,856 | 1,087 / 677 / 223 | 3 / 5 / 8 / 10 / 10 |
| lbbb | 1,958 | 1,189 / 779 / 325 | 3 / 5 / 8 / 10 / 10 |
| nsr | 1,722 | 953 / 543 / 89 | 3 / 6 / 9 / 10 / 10 |
| paced | 1,979 | 1,210 / 800 / 346 | 3 / 5 / 8 / 10 / 10 |
| stemi | 1,330 | 561 / 151 / 0 | 5 / 8 / 10 / 10 / 10 |
| vtach | 1,880 | 1,111 / 701 / 247 | 3 / 5 / 8 / 10 / 10 |
| wearable | 1,052 | 283 / 0 / 0 | 6 / 10 / 10 / 10 / 10 |

| CGM | Full bytes | Extra B over V20 / V25 / V30 | Largest days at V20 / V25 / V30 / V35 / V40 |
|---|---:|---|---|
| Clinic 3d compact | 558 | 0 / 0 / 0 | 3 / 3 / 3 / 3 / 3 |
| Clinic 3d hybrid | 644 | 0 / 0 / 0 | 3 / 3 / 3 / 3 / 3 |
| Libre 14d | 1,896 | 1,127 / 717 / 263 | 4 / 8 / 11 / 14 / 14 |
| Libre 7d exact | 1,615 | 846 / 436 / 0 | 2 / 4 / 7 / 7 / 7 |
| Variable 14d | 1,400 | 631 / 221 / 0 | 6 / 11 / 14 / 14 / 14 |

For planning, use V35 for ten seconds at 360 Hz on these single leads.
At V25, allow five seconds as a first estimate. Ten seconds with 190 bytes
of overhead would require 2.20 bits/sample, versus 3.26–3.98 measured.
At V30 a small metadata improvement could cover afib's 21-byte shortfall.
For CGM, separate irregular timing from value density. At V25 the exact
jittered trace fit four days while the regular one fit eight (2,304 readings,
1,156 bytes) and the variable trace eleven (3,004 readings, 1,140 bytes).
Use actual final card size to decide fit. Any shorter input is an explicit
issuer choice outside encoding.

## What to try next

A reversible common component across the two acquired wearable leads showed
small and unstable returns. Estimate a single gain by least squares on first
differences, round to units of 1/256 and subtract the rounded scaled first
channel from the second before ordinary coding. In an intermediate prototype,
even granting free gain signaling, the two-channel input saved 18 bytes.
Clipping the second lead at 60 cost 80 extra bytes. Changing calibration
partway saved 2, adding noise saved 171 and unrelated channels cost 1 extra.
A synthetic exact doubled channel plus constant saved 513, which favors
keeping declared sibling relationships. Flat data was unchanged.

Retain the bounded online predictor. Revisit learned coefficients or channel
transforms only with independent devices and explicit assignment costs.
The current opportunity at V30 is concentrated in shortfalls measured in
tens of bytes and repeated timestamps. Hitting V25 on high-rate ten-second
strips would require a substantially stronger signal model.
