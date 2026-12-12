# Which Pack knowledge earns its place?

Run these interventions after the adaptive text change at `63e5ec9`. They isolate Pack choices and
their interactions. The [frozen baseline](../base/report.md) remains the comparison for the
combined release. Each input gets one prescribed Pack. These searches run offline during design.

## Shared knowledge

[Full results](grid.csv) give signed **change in card bytes** against the unmodified text build.
Lower is better. Compare all originals, then the external records and synthetic boundary cases
that fit the frozen unsigned viewer limit of 2,879 B. This keeps the record set fixed even if a
variant overflows. QR gains and losses count crossings of the five listed-envelope budgets
V20/25/30/35/40-L with 40 B reserved. A single record can cross multiple thresholds.

| Intervention | 69 originals | 29 external | Base installation change | Full catalog change |
|---|---:|---:|---:|---:|
| Reference bytes | 61,846 | 25,802 | 1,088,716 total | 8,337,851 total |
| Remove shared clinical systems | +5,253 | +32 | 0 | −7,188,669 |
| Keep just LOINC and UCUM where already selected | +3,145 | +26 | 0 | −6,069,906 |
| Add CVX to Base | −198 | −3 | +3,811 | +39 |
| Add LOINC, UCUM and CVX to Base | −304 | −182 | +1,122,041 | +106 |
| Also add SNOMED CT International to Base | −315 | −326 | +5,404,649 | +146 |
| Make every IPS atomic terminology available in every Pack | −341 | −324 | +7,187,523 | +2,075 |
| Remove static text model | +1,655 | +2,430 | −352,475 | −352,959 |
| Smaller static text model | +183 | +266 | −256,085 | −256,070 |
| Broader static text model | +59 | +191 | +186,839 | +186,837 |
| Common phrases and three Base systems selected together | −368 | −704 | +1,122,249 | +660 |

The CSV prices each suite's savings per **decimal MB** of additional installed assets over the
smaller configuration. Both installation columns count unique reachable objects, excluding WASM.
The Base column prices the cost paid by a Base-only reader against whole-suite card savings.
The full column includes all supported Packs. A blank ratio means no meaningful change to that
denominator. These ratios are sensitive to tiny manifest changes. For example, the three
Base systems by themselves save 271 original bytes per extra Base MB. Their full-catalog cost is
only 106 B because other manifests already reference the objects. The provisional CBOR/Brotli
writer differs slightly from production. The Rust compiler produced 2,210,962 B Base and
8,338,506 B full after the shared change, within five bytes of these estimates.

Preserve specialty system order. Adding every IPS system to every Pack grew BP boundaries by
5 B, cost more in small installations and added no new threshold wins over the narrower selection.
Reserve bigger systems for the published use cases that need them. Removing the static model lost
two original and seven external fits. The small and broad controls changed second/third-order
context caps to 2k/8k and 65,536/256k, respectively, alongside per-context widths and count
cutoffs documented in [the builder](../../../tools/proposal-bench/packs/model_grid.py).

Use the eleven common unit spellings and eight XHTML fragments in [Base](../../../packs/base.json)
as a shared prefix. In the CSV, `terms-1` adds just units and `terms-2` just markup.
`terms0` appends both after local phrases. `common0` puts them first. `terms128` and `terms2048`
append extra language-tagged R4 CodeSystem designations in stable hash order. The 128-term version
helps the originals but more than halves the external savings from markup and units. The largest
version grows both sets and loses three external fits. Removing the presence and enum priors
(`flat`) costs 215 B and loses two original V20 fits. Squaring presence odds and quadrupling enum
weights (`strong`) saves just 8 B and wins no new fits. Keep the existing strengths.

**Crossing check.** The selected shared change gives two new V20 fits, childhood immunizations
856→712 B and external lipids 811→764 B. Three BP boundaries gain fits. On the compact checks,
14 withheld guide records save 426 B, including a Danish homecare example at 2,222→2,185 B
that now fits V35. Twelve signal wrappers save 1 B, 90 BP combinations save 689 B and 162
coding variants save 594 B. One synthetic dental variant with two extra codings prepended
to each concept grows from 1,179 to 1,180 B, narrowly losing V25 relative to the text build.
Its frozen size was 1,215 B. Omitting units avoids the loss but gives back 112 B on the coding
suite. Keep the shared list and report the threshold risk. No clinical changes occur.

## Offline prediction review

[Review file](review.json) records candidate Pack changes and measured effects, including rejected
changes. The [optimizer](../../../tools/proposal-bench/packs/optimize.py) is a bounded pilot for
BP and growth. Its approved sources are the R4 blood pressure and Observation definitions, US Core
blood pressure, height and weight patterns, and existing Patient role declarations. An exact
fixed value or minimal pattern becomes a prediction only. No profile is inferred on the wire.
The required status binding must expand to a complete CodeSystem, including descendants.
Unsupported forms stop the experiment.

Training uses one synthetic minimal record per family, pinned by hash. It exports counts for
standard optional field presence and bound status codes. Patient values, identifiers and
example strings never become candidates. Source-level evaluation uses CardX independently of
training but already known to the project. Growth lacks an independent source here. Other examples
and synthetic variants share lineages, so their rows stay separate. Every measured encoding must
decode exactly, including decimal spelling. The report records changes in hits, misses, ideal
prediction bits, escape bits and total bytes. Escape bits are a subset of prediction cost.
A removal measures the effect of withdrawing an existing rule. Other rows measure additions or
replacement priors. `joint` prices all suggested additions together. `rotated` shifts presence
weights by one field as a shuffled-label control. `negative` adds an unrelated unit.

Select the compact BP component code pairs and fixed UCUM fields. On top of common phrases
they save 22 B across all four original BP cards, 10 B on CardX, 174 B on 24 BP coding variants
and 217 B on 30 boundary cards. This recovers three V40 and two V35 fits in the boundary suite.
The compact component pair alone misses often on more detailed readings. Its 1,379 extra misses
cost 2 B on three related originals while 18,276 hits on compact boundary cases save 74 B.
After adding fixed units, extra display aliases attract more hits but increase prediction cost.
Compared to the compact patch, including displays and a unit alias gives back 41 B overall
across the BP pilot's 35 controls. Keep existing role predictions. Do not publish learned
presence or enum settings from one example. Growth offers no demonstrated threshold gain.

## Reproduce

Use the [benchmark prerequisites](../README.md) plus `hl7.fhir.us.core#8.0.1`, Python
`brotli==1.2.1` and `cbor2==6.3.0`. Build an isolated asset tree using the pinned baseline
commands with revision `63e5ec9` in place of `835ef8f` and set `base` to that absolute path.
The encoder hash begins `7246e47b` and decoder `8e742a76`. The probes never write to the
installed tree. They replace object references in temporary manifests for research only.

```sh
p=tools/proposal-bench/packs
s=.scratch/packs
python3 "$p/model_grid.py" "$s/models"
python3 "$p/controls.py" "$base" "$s/models" "$s/grid"
python3 "$p/controls.py" "$base" "$s/models" "$s/check" \
  reference common-2,base-loinc+ucum+cvx common0,base-loinc+ucum+cvx \
  --suites withheld,traces,coding,combinations
python3 "$p/results.py" "$s" "$s/grid.csv"
python3 "$p/optimize.py" "$base" "$s/pilot" "$s/review.json"
diff measurements/next/packs/grid.csv "$s/grid.csv"
diff measurements/next/packs/review.json "$s/review.json"
```
