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

## Baseline recommendations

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

## Integrated measurements

The [selected build](selected/report.md) uses the same inputs as the baseline. See
[what fits](loads.md), the [shared Pack experiments](packs/README.md), and the exact
[per-input losses](selected/losses.csv). To reproduce the saved sample attribution, run
`SAVE_COSTS=1 python3 tools/proposal-bench/next/run.py . .scratch/measured samples`.
Each decompressed line of [the trace](selected/samples.costs.jsonl.gz) contains the record
key and a list of path, coding operation and ideal bit cost. Their sum includes the explicit
framing and rounding adjustment and excludes the manifest header and outer framing. Use
the CSV for actual byte counts. The path estimates partition the stream and can guide
experiments. They cannot predict an intervention's savings without accounting for other
model decisions.

The final [modules](selected/assets.json) are pinned at `1d232eb`, encoder `4ea1d52d`
and decoder `8a2152e1`. The integrated comparison at `68a3c93` preceded the early failure
checks for truncated inputs. Repeating all 4,176 inputs on the final modules reproduced
every input hash, stream length and card size. The exhaustive Pack rankings and sample cost
traces also matched byte for byte. The separate 4,282-case historical audit used the earlier build.

On the originals, [warm p90 thread CPU time](selected/performance.json) went from 276.3 to
180.7 ms for encoding and from 38.7 to 55.5 ms for decoding versus the frozen baseline.
Full-catalog peak decoder linear memory rose from 150.9 to 155.2 MB. Check both decode time
and memory on target devices before release.

### Decisions against the frozen build

* **Originals.** All 69 were equal or smaller, 66 strictly smaller. The total fell from 62,626
  to 59,263 B. All 42 external controls shrank and total 96,740 B. Both byte milestones are
  met, including the external stretch target. Original V25 fits went from 48 to 49, two short
  of the milestone. The newly fitting card is the six-lead wearable.
* **Perturbations.** Of 3,702 tests, 3,585 shrank, 63 tied and 54 grew. V25 gained 104 and
  lost none for 2,449 fits, one below stretch. V40 gained 19 and lost none for 3,530 fits.
  All three earlier V40 losses against codec-v2 recovered, and the previous gain remains.
* **Transfer.** All 41 withheld guide records shrank, but only 17 fit V40 with the reserve.
  Seventeen of 18 waveform cases shrank, one five-second ECG-ID excerpt grew by two bytes
  and no trace lost fit. All 168 extra-coding cases shrank. The 11-family mutation totals
  each fell. No performance review threshold was reached. Full-catalog linear decoder
  memory on the sample run was still 155,189,248 B. It warrants device testing.
* **Pack choice.** Excluding the optional regional Pack, the 63 ordinary original specialty
  cases all use a best or tied default. The regional Pack would save 1–3 B per original IPS
  document. In the six withheld Austrian summaries Base wins twice by 3 and 6 B. Keep one
  IPS default and offer EU as an extra. Plain signal wrappers omit specialty metadata.
  Base wins on all 18, saving a combined 532 B. Dental consult and referral documents
  benefit from IPS knowledge. Keep the dental recommendation specific to chart grids.

### Five cases lost a fit

The [loss file](selected/losses.csv) lists every increase, including 50 that crossed none of
the reported limits. The losses below cover all five remaining inputs across all measured
envelopes. Preserve issuer-supplied values and ordering even when a different spelling would fit.

| Mutation | Before → after B | Lost fit | Cause and tradeoff |
|---|---:|---|---|
| Three-day compact CGM, exponent spelling | 1,612 → 1,676 | unsigned and listed V30 | Raw section +65 B, arithmetic −1 B |
| Twice-daily BP cycle, exponent spelling | 2,737 → 2,765 | ES384 issuer and ES256 bound V40 | Raw +35 B, arithmetic −2 B, literal text −5 B |
| Stage 3 dental, absent displays | 747 → 790 | listed V20 | Raw +42 B, arithmetic −11 B, literal text +12 B |
| Same chart, lowercase displays | 698 → 748 | Ed25519 hint and ES256 issuer V20 | Raw +45 B, arithmetic −8 B, literal text +13 B |
| Same chart, uppercase displays | 705 → 754 | Ed25519 hint and ES256 issuer V20 | Raw +44 B, arithmetic −6 B, literal text +11 B |

The decimal series parser excludes exponent spellings. Their tokens go through the raw CBOR
section with the pooled byte model. The largest regression is the 14-day CGM exponent case,
6,114→6,922 B, with 809 extra raw bytes. Accept these costs for exact spelling and the
broader gains. A future model could isolate numeric token bytes and price its own overhead.

The indexed dental representation now groups edits across matching rows. Some residuals use
the raw section. Reverting the entire structural view would raise the no-display case to
1,103 B. The new treatment also reduces synonym displays from 1,954 to 1,390 B and the
first-added-coding case from 2,124 to 1,375 B. Keep it and investigate cheaper handling of
repeated display edits. These are measured program choices, with no automatic content changes.
