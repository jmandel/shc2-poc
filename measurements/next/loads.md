# What fits in one QR?

Start with the card type's recommended Pack, generate the complete Bundle and check the exact
production envelope. The [paired measurements](selected/report.md) use a viewer prefix,
numeric transport, level L and a 40 B issuer reserve. The following budgets apply to **unsigned**
cards under that policy. Signing or a different URL can change the answer.

| Size | Budget | Example loads and measured unsigned bytes |
|---|---:|---|
| V20 | 769 B | Three-day glucose summary with 864 Observations (556 B), growth chart with 95 Observations (425 B), stage 3 periodontal chart with 70 Observations (451 B), childhood immunizations (711 B) |
| V25 | 1,179 B | 90-day blood pressure case with 185 Observations (976 B), six-lead wearable example with 15,000 correlated samples (1,048 B) |
| V30 | 1,633 B | Exact seven-day glucose case with 2,016 Observations (1,614 B), medication-dose cycle log (1,294 B), regional IPS document using default IPS (1,328 B) |
| V35 | 2,197 B | Fourteen-day glucose case with 4,019 Observations (1,895 B), timestamped cycle log (2,129 B) |
| V40 | 2,839 B | CardX protocol plus 28 readings and associated resources (2,346 B), independent IPS minimal example (2,621 B) |

These examples are the original records, including their actual precision, references, ordering
and extensions. Compare [the 69 cases](selected/samples.csv) with the
[42 public examples](selected/independent.csv). Examples at the same duration can have very
different sizes. A detailed protocol for 28 BP readings can require a larger symbol than a
compact log of hundreds.

## Pressure from open-world additions

The [synthetic BP series](selected/combinations.csv) holds measured values fixed within each
seed. The bare case includes LOINC, quantity system, code and unit, subject, timestamp and status.
Detail adds a local coding first, custom extension, millisecond precision and alternating offsets.
Interleaving adds a separate unfamiliar resource after every fifth entry. Ranges cover all three
dense-series seeds. None of these are thinned.

| Readings | Bare B | Detailed B | Interleaved B | Both additions B |
|---|---:|---:|---:|---:|
| 14 | 127–130 | 183–186 | 235–239 | 291–297 |
| 60 | 195–198 | 311–314 | 401–403 | 516–519 |
| 180 | 359–361 | 633–636 | 790–792 | 1,059–1,062 |
| 730 | 1,066–1,092 | 2,041–2,067 | 2,396–2,422 | 3,355–3,381 |

In [boundary probes](selected/boundary.csv) with both additions, 100, 184, 286, 413 and 559
readings fit V20, V25, V30, V35 and V40 respectively on all three seeds. Each of these lengths
exceeded the corresponding listed threshold in the frozen build. These are tested points.
Real-world variability rules out a universal maximum based on reading count alone.

## Extra codings

The [coding tests](selected/coding.csv) add local systems and short, repeatable code mappings.
They retain every original coding. In these 14 records, inserting the extras first or last has
little effect on the median. Exact order and mapping still matter for individual cards.

| Additional local systems | Median B for one concept | Median B for every concept, last | 90th percentile B for every concept, last |
|---|---:|---:|---:|
| 1 | 23 | 71.5 | 347 |
| 2 | 31 | 99.5 | 469 |
| 5 | 53 | 170.5 | 1,173 |
| 10 | 86.5 | 296 | 1,769 |

A healthy-adult dental chart with two extra codings first on every concept changed from
1,215 B on the frozen build to 764 B. Both orders of ten local codings per concept push the
regional IPS document past V40 at 3,931 B. The other 166 tested variations fit V40. These
numbers describe repeating mappings. New identifiers or long, one-off displays cost differently.

## How much signal fits?

The synthetic six-lead case compresses especially well. For a more demanding check, use
[the withheld PhysioNet records](selected/traces.csv). They use integer ADC values at 500 Hz
and a small FHIR wrapper. All three five-second single-channel excerpts fit V35 (1,147–1,776 B).
All three three-second two-channel excerpts fit V35 (1,184–1,674 B). Just one of those six fits
V25. None of the 20-second single-channel or ten-second twelve-channel records fits V40.
The ECG Pack is fixed for the paired comparisons. Measure the actual waveform, metadata
and authentication together before choosing a carrier. When a card is too large, preserve the
issuer's choice of content and show the excess. A linked document or an explicitly selected
shorter interval creates a different record.
