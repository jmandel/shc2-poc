# Frozen comparison with 835ef8f

The [scoreboard](base/report.md) reproduces all six baseline targets. Each CSV records an input digest,
UTF-8 byte count, unsigned card size and exact stream boundaries. Header and streams plus three bytes
of outer framing must equal card size. The threshold file records both directions of change, including
total excess bytes. A paired run also produces a row in `losses.csv` for every increase, even when
both versions overflow. The columns give excess bytes for each listed-card budget and all lost fits
by envelope. Policy sizes come from the product packers with fixed-width signature fixtures. They measure
capacity only. They neither sign data nor simulate scanning.

## Split before tuning

The [original examples, independent public records and mixtures](../../docs/proposal/bench-method.md)
are development controls. The 42 external records had already influenced the design. The
[3,702 mutations](../../docs/proposal/perturbations.md) repeat those original lineages. The new
synthetic cases and real signals are kept separate. Scores apply to unmodified input. Neither issuer
ordering nor thinning contributes a byte here.

* **Combinations.** A synthetic blood-pressure collection generator crosses three fixed seeds,
  four reading counts (14, 60, 180, 730), two densities and four combinations of coding and
  interleaving choices. Sparse cases change units and omit some dates. Dense readings have time
  ties. Detailed variants add local codes first, extensions, milliseconds and offsets. Interleaving
  adds an unfamiliar resource with a narrative. These are codec stress inputs, including deliberately
  nonconformant ones. The boundary suite fixes ten extra lengths per seed chosen to straddle the
  five QR limits on the historical build. Its 30 cases are correlated with the combinations suite.
* **Extra codings.** Start from 14 fixed records including compact cases from all nine
  specialties, Base, regional IPS and three longer histories. Append 1, 2, 5 or 10 local
  Coding values to one concept, or prepend or append them to every concept. Each local system
  reuses a mapping for repeated system/code pairs. All original fields and their relative order
  survive. The [generator](../../tools/proposal-bench/next/inputs.ts) supplies only synthetic
  local system URLs and short codes. These 168 cases share their original patient lineages.
* **Withheld guides.** Reserve every example from the following six source packages for evaluation.
  Load each `package/example/Bundle-*.json` in lexical filename order and assign a one-based index.
  Trim outside whitespace, preserve all number tokens and add only the card envelope. Use IPS on
  Austrian summaries and Base for the other five formats. None of the 41 candidates were excluded.
  The loader checks exact patient identifier pairs and name plus date-of-birth matches against
  development cases. It also removes near copies within evaluation and across splits at 90% Jaccard
  overlap of path/value sets after omitting volatile IDs, full URLs, metadata, timestamps and
  references. Shared lineages within a guide stay on the same side. No patient values enter the
  published reports. This screen cannot prove different authors or rule out every common template.
* **Withheld waveform collections.** Keep both databases out of training. Use the first recording
  for subjects numbered 1, 31 and 77 in each. Read little-endian signed WFDB format 16, check all
  used channels against header lengths, first values and checksums, and preserve integer ADC counts.
  ECG-ID uses the unfiltered first channel for 2, 5 and 20 seconds. LUDB uses two leads for 1 and 3
  seconds and all twelve for 10 seconds. Repeated prefixes are correlated. Each test Bundle contains
  only the selected leads as Observations with the original channel label, gain field and sample
  period. The wrappers are synthetic. No patient metadata or traces ship in a Pack.

| Evaluation package | Examples |
|---|---:|
| hl7.at.fhir.elga.aps.r4#1.0.0 | 6 |
| hl7.fhir.be.pss#1.1.0 | 11 |
| hl7.fhir.cz.lab#1.0.0 | 8 |
| medcom.fhir.dk.homecareobservation#1.2.2 | 10 |
| tw.gov.mohw.twcore#1.0.0 | 5 |
| hl7.fhir.uv.phd#2.0.0 | 1 |

The signal sources are Kalyakulina et al., [Lobachevsky University Electrocardiography Database
1.0.1](https://doi.org/10.13026/eegm-h675), and T. S. Lugovaya, *Biometric human identification
based on electrocardiogram*, LETI, 2005, [ECG-ID 1.0.0](https://physionet.org/content/ecgiddb/1.0.0/).
Both are distributed by [PhysioNet](https://physionet.org/) under the
[Open Data Commons Attribution License 1.0](https://opendatacommons.org/licenses/by/1-0/).
The guide packages declare CC0-1.0. No private issuer exports were used. The experiment adds
multiple languages, public templates and recordings. It cannot establish behavior on unseen production
EHR vendors or other sensor families. Freeze another source before tuning on these evaluation results.

## What to recommend

The [complete research ranking](base/rank.json) checks every reachable shared Pack. Excluding regional
IPS, the designated Pack wins or ties on 63/63 ordinary original cases and 6/6 withheld Austrian
summaries. Dental referrals lack the chart grid targeted by the dental Pack. Likewise, a signal-only
export omits the clinical metadata of the intended ECG strip. Base wins or ties on all 18 signal-only controls,
saving 515 B in total including digest overhead. Use Base for that kind of generic export. A publisher
can measure this offline and recommend one Pack for the intended scope.

## Reproduction

Run from the project root using Python 3.10+, Bun 1.4.4, the build toolchain and the public package
cache in [the benchmark method](../../docs/proposal/bench-method.md) with the six extra releases
above. The fetcher downloads only the fixed, hash-pinned public WFDB files into `.scratch/traces`.
Subsequent runs can be offline.

```sh
t=tools/proposal-bench/next
python3 "$t/fetch.py"
python3 -B "$t/test_score.py"
python3 "$t/run.py" . .scratch/measured
bun "$t/regret.ts" . .scratch/measured
python3 "$t/score.py" .scratch/measured
```

For a quick comparison append suite names such as `samples independent` to the measurement command
and omit the exhaustive ranking. Use a fresh results directory per asset set. `SAVE_COSTS=1` writes
separate compressed traces when the encoder supplies path costs. The measurement checks their total
against payload bits, excluding the header. The sample timing uses the lowest of three warm thread
CPU measurements per record. A twofold rise in p90 time, peak linear decoder memory, catalog bytes
or compressed decoder bytes triggers review. Host load affects timing. Screen results for regressions
before interpreting savings.

To regenerate the baseline outside a checkout containing the new code, build pinned assets in isolation,
then use the same runner and compare the regenerated input and size files to the frozen ones.

```sh
base="$PWD/.scratch/pinned"
mkdir -p "$base"
git archive 835ef8f | tar -x -C "$base"
(
  cd "$base"
  bash tools/build-wasm.sh merkle --target-dir "$base/wasm-target"
  cargo run --locked --release --manifest-path crates/shc2-merkle/Cargo.toml \
    --features pack-builder --bin build_packs -- web/generated/packs .
)
python3 "$t/run.py" "$base" .scratch/frozen --baseline
bun "$t/regret.ts" "$base" .scratch/frozen
python3 "$t/score.py" .scratch/frozen
```
