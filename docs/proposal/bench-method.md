# How to reproduce the compression comparison

For the current site and registry tables, run `bun tools/proposal-bench/run.ts current` and `bun run cards:bench` after building the codec and Packs. The tables check the 69 unsigned results against each other and use the Base controls from the second run.

The comparison below uses the earlier inputs at commit `8545e8f`. Reproduce it from that checkout. The current examples use [paired local IDs](../../cards/README.md#give-entries-local-addresses). Across 64 specialty runs including European IPS, updating inputs, codec and Packs together changed unsigned bytes from 57,232 to 56,960. Of those runs, 34 shrank, 29 held steady and one grew by one byte. These are different inputs, so this comparison measures the overall convention.

The [report](../../measurements/proposal-bench/report.md) compares one designated Pack per case. The separate
ranking and removal experiments inform Pack authors. An issuer can use the published choice in one call. The
benchmark never edits content to meet a QR target.

The candidate rows use encoder `811a8e0c` and decoder `d723f32a`. This decoder checks exact stream termination.
The original, independent and mixed results match the earlier `4ea1d52d` and `8a2152e1` build on every row.
Module sizes and timings changed. Pack selection and removal studies retain their original measurements.
The [expanded comparison](../../measurements/next/README.md), ranking and removal experiments
started at `68a3c93` with the same Pack store. The later decoder stops on truncated input at
column boundaries and rejects EOS inside raw bytes. It uses the same representation for valid inputs.
The expanded timing run uses the lowest of three warm repeats, so CPU quantiles can differ.

## Inputs

- **Original.** The 69 cases in [TARGETS](../../tools/rigidity/samples.ts) use the codec-v2 examples. This
  includes five generic cases, 63 ordinary specialty cases and one additional encoding of the same IPS document
  with its regional Pack. The shared envelope includes any link. The card-shape benchmark separately checks the
  generated envelopes against source number spellings. Historical results that compare main against its own
  inputs are different. Several provenance displays changed between main and codec-v2. Running main on the
  shared corpus gives 65,924 B.
- **Independent.** Read the raw JSON of every `Bundle-*.json` up to 131,072 file bytes from the pinned packages
  below, strip outer whitespace and enclose it as `{"bundle":…}`. That yields 40 Bundles. Two more collections
  use unmodified resources published separately. The CardX case combines patient, device, protocol summary and
  28 readings in the summary’s reference order. The insurance case combines the two patients, payer and
  Coverage1 example. Each entry gets an absolute URL matching the relative references. These 42 public examples
  come from outside the repository. The size limit excludes large specification and terminology exports. No
  private records are used. Package subject determines the stress-test Pack. Nothing here confers clinical
  conformance. The terminology, standards and some example patterns may be familiar to Pack authors. The test
  does not establish performance on routine patient data.
- **Mixed.** Combine the first sorted example of each source in
  [three groups](../../tools/proposal-bench/corpora.ts) into a new collection. Keep distinct patients, renumber
  local URLs and references by entry offset and omit source envelopes. These synthetic collections test mixed
  structures. Measure Base and each contributing Pack on the whole collection. Each input appears in several
  rows.
- **Variations and thinning.** See the separate [perturbation harness](../../tools/rigidity/) and
  [issuer selection results](../card-qr-results.md). An unthinned result over V25-L can remain fully valid.

| FHIR package                           | Directory under package | Designated Pack |
| -------------------------------------- | ----------------------- | --------------- |
| hl7.fhir.r4.examples#4.0.1             | .                       | Base            |
| hl7.fhir.uv.ips#2.0.1                  | example                 | ips-full        |
| ch.fhir.ig.ch-ips#2.0.0                | example                 | ips-full        |
| hl7.fhir.us.dental-data-exchange#1.0.0 | example                 | dental-chart    |
| hl7.fhir.uv.cgm#1.0.0                  | example                 | cgm-agp         |
| hl7.fhir.uv.cardx-htn-mng#1.0.0        | example                 | bp-smbp         |
| hl7.fhir.us.insurance-card#1.1.0       | example                 | insurance-card  |

## What the numbers include

Each build supplies its own matching encoder, decoder and Packs. The harness loads verified objects once through
the local resolver. It counts reachable stored objects by unique SHA-256, including manifests. The metadata
index, catalog, software and publication sources are separate. Per-Pack footprints count the entire dependency
set for each Pack, including shared objects.

The raw control is the UTF-8 length of the same JSON input plus three bytes for the one-byte raw codec ID and
two-byte checksum. The FHIR sizes include a one-byte codec ID, the lossless payload and a two-byte checksum. A
specialty payload includes a full 32-byte manifest reference. Base is implicit. The QR calculation uses the
viewer URL, decimal transport and error correction L. The `qr40` column adds the fixed 40 B framing cost of the
[issuer demonstration](../../tools/cards/measure.ts). It provides a size budget only. No signer or issuer is
contacted.

For each case we encode, decode and compare JSON, including the exact spelling of numbers and array order.
Object member order and insignificant whitespace are ignored. Three warm repeats must give identical encoded
bytes. For each of the 69 original examples the report uses the lowest thread CPU time in each direction
from those three calls, then takes the median and nearest-rank 90th percentile across examples.
Bun's `process.threadCpuUsage()` measures the calling thread's user and system CPU time. The intervals enclose
the synchronous encoder and decoder wrapper calls, including data conversion and copying. They exclude
object loading, initial compilation, QR generation, outer framing, assertions and time waiting to be scheduled.

The timing JSON files identify the CPU and Bun version. The original sample files include `encCpu` and
`decCpu` in milliseconds. Every timing file also retains the wrapper's minimum elapsed times (`enc`, `dec`)
for its internal WASM operation. The runs shared a busy host. CPU times reduce scheduling noise, though cache
contention and processor frequency still affect them. On this host the thread counter sometimes advanced
only once per millisecond. Three main examples had at least one sub-millisecond call recorded as zero.
Those zeros mean the interval fell below counter resolution. They are retained in the sample distribution.
Use the quantiles to compare costs on this host. A reader's
end-to-end latency needs a separate device measurement.

The memory probe preloads the catalog and then visits each Pack in TARGETS order on an empty collection. It
reads WASM linear memory size after each first use. This exposes accumulated compiled data independently of
large records. It excludes host allocations and gives neither live heap usage nor a maximum on arbitrary inputs.

## Reproduction

Use the project's WASM build prerequisites, Bun with `process.threadCpuUsage()` (tested on 1.4.4), Python 3.10 or newer, and a FHIR package cache containing the
seven releases above. Each package is unpacked under `$FHIR_PACKAGES/<id>#<version>/package`. The default cache
is `~/.fhir/packages`. Run from the repository root. The candidate commands use an already built Pack store and
WASMs. The short run updates the original examples and Base controls used by the lab.

```sh
bun tools/proposal-bench/run.ts candidate
bun tools/proposal-bench/research.ts candidate . base
```

For the full study, install the CBOR and Brotli readers into a temporary environment. Only the research
interventions use these dependencies. The archived baseline script needs all three historical commits locally.
Omit that script to use the checked-in historical measurements.

```sh
python3 -m venv .scratch/shc2-bench-env
source .scratch/shc2-bench-env/bin/activate
python -m pip install cbor2==6.3.0 brotli==1.2.1
bash tools/proposal-bench/baselines.sh
bash tools/proposal-bench/candidate.sh
```

[The baseline script](../../tools/proposal-bench/baselines.sh) builds clean archives of main `944c887`, codec-v2
`08f6fa6` and the prediction prototype `ca72eba`. The reported main and v2 runs used prebuilt artifacts. Fresh
archive builds reproduced both WASMs, the compressed decoder and all published manifest hashes for each release.
The raw WASM and manifest hashes also match the pinned registries. The prototype was built from its commit. The
proposal's wrapper and case set are shared. Rebuild the report from existing results with
`python tools/proposal-bench/report.py`. The report generator verifies common input hashes and case identities,
and rejects stale rankings or inconsistent assets across the three corpora.

## Reading the experiments

Ranking tries all 11 options offline and checks every round trip, including unusual cross-domain selections. The
default-size penalty is measured against the minimum for that case. A result within a few bytes can reflect a
regional variant of the same Pack. An outside-domain win signals an opportunity to improve shared information.
Readers only need the dependencies advertised for their chosen use cases.

The [intervention tool](../../tools/proposal-bench/ablate.py) builds private in-memory replacement objects with
new hashes. It changes one group at a time and leaves the wire framing constant. Literal predictions contain no
operator. Computed predictions contain at least one operator. Structural steps cover entry sorting, indexed
tables, companion views and section templates. Removing all tables affects both matching and prediction lookup.
Numeric interventions remove the Pack's numeric, calendar, neighbor and series hints present in that build. Text
interventions remove the shared model or all Pack training phrases, including the shared fragments,
while the adaptive coder remains active. A zero
delta on these cases does not establish that a mechanism is useless elsewhere.

An attempted prototype run without the schema hit the declared item budget on the 14-day Libre case. The
comparison excludes that incomplete experiment. The structural intervention leaves the schema in place.

## Findings that informed refinement

On the pinned prototype, removing the second vocabulary preference tier cost 29 B across all 69 cases. Removing
both tiers cost 414 B. Removing the Markov prior saved 1 B. Removing Pack phrases cost 656 B and removing the
structural steps cost 6,285 B. These results informed the choice to retain a single vocabulary preference tier.

### Generalization risk

Local examples tend to use the same resource order, labels, codings and extension choices as the authors’
definitions. Compare the original and external Pack rankings separately. The independent blood pressure input
uses a published protocol with 28 readings, while the external dental examples are narrative referrals and
consult notes. Their sizes reveal how much of the benefit depends on the type of record. The external panel has
limited coverage and cannot show the distribution of results a reader should expect in practice.

The original corpus and the external package selection cover the active catalog only. For every historical build
we retained the matching cases from the same measurements, restricted cross-Pack comparisons to the active
choices, recounted the reachable objects, and reran the memory probe on those choices. Older publications can
include retired families. Their totals use a different denominator.
