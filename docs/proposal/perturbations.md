# How the shared Packs handle variations in FHIR

All **4,282 applicable inputs round-tripped exactly**. The candidate used 3.65% fewer bytes across the
3,702 mutated cases than codec-v2. Nearly all the savings come from replacing resource IDs with UUIDs.
Across the other 3,633 cases the aggregate difference was just 2,186 B in the candidate's favor (0.04%).

This is a stress test of the [original examples](bench-method.md). The inputs reuse those examples, and
the design was refined using these results. Treat counts as coverage of specific behaviors. For a separate
check on external inputs, see the [independent comparison](../../measurements/proposal-bench/report.md).

## What ran

Each of 69 sample and Pack combinations gets an unmodified baseline, 83 deterministic mutations and
13 controls. A control can, for instance, append the same local coding that the test inserts first.
Every variation starts from the original. The Pack stays fixed. The test exercises lossless transport.
A mutation can change clinical meaning or violate a profile.

| Variant | Exact | Inapplicable |
|---|---:|---:|
| Original | 69 | 0 |
| Test | 3,702 | 2,025 |
| Control | 511 | 386 |
| Total | 4,282 | 2,411 |

A mutation returning no result or an unchanged object is inapplicable, for example when the target
element is absent. All 6,693 slots matched codec-v2 on applicability. Neither run skipped a verbatim
case or reported an encode, decode or comparison error. Whitespace and object member order may change.
Array order, Unicode string values and number tokens must survive. The tests include 61 added trailing
zero cases, 61 extra digit cases and 52 exponent spelling cases. The loader first constructs the same
JavaScript baseline objects as the historical run. The spelling mutations operate on serialized text.
The comparator checks the text supplied to the encoder, including every digit in those mutations.

The old compact mode deliberately edited content, used a different implementation of reference
resolution and skipped text-level mutations. Its CSV records the length before preparation, so identical
lengths cannot establish what the two encoders received after preparation. This comparison uses only
verbatim mode. Issuer-selected thinning remains a separate operation.

## Size and QR fit

The following counts use test rows alone. The 511 test and control pairs also let us measure the extra
cost of placement and representation. Summing test bytes minus control bytes gives 777 B in codec-v2
and 883 B in the candidate, an increase of 0.21 B per pair on average.

| Pack | Tests | codec-v2 B | Candidate B | Change B |
|---|---:|---:|---:|---:|
| Base | 253 | 133,415 | 132,673 | −742 |
| bp-smbp | 238 | 204,603 | 203,593 | −1,010 |
| cgm-agp | 265 | 1,080,565 | 1,018,483 | −62,082 |
| cycle-log | 958 | 2,470,630 | 2,339,274 | −131,356 |
| dental-chart | 216 | 147,382 | 145,652 | −1,730 |
| ecg-strip | 499 | 906,570 | 907,855 | +1,285 |
| eye-exam | 345 | 225,884 | 227,361 | +1,477 |
| growth-chart | 208 | 94,993 | 94,566 | −427 |
| insurance-card | 279 | 167,166 | 168,856 | +1,690 |
| ips-eu | 63 | 108,983 | 104,101 | −4,882 |
| ips-full | 378 | 350,606 | 333,591 | −17,015 |
| **Total** | **3,702** | **5,890,797** | **5,676,005** | **−214,792** |

Unsigned sizes include card framing. Each QR threshold uses the numeric viewer link and error correction L.
The second set reserves 40 additional bytes for the example issuer in the [benchmark method](bench-method.md).
Gained and lost count transitions at that limit.

| Budget | codec-v2 fit | Candidate fit | Gained | Lost |
|---|---:|---:|---:|---:|
| Unsigned V25 | 2,373 | 2,371 | 8 | 10 |
| Unsigned V35 | 3,451 | 3,453 | 11 | 9 |
| Unsigned V40 | 3,517 | 3,513 | 0 | 4 |
| +40 B V25 | 2,348 | 2,345 | 9 | 12 |
| +40 B V35 | 3,421 | 3,438 | 23 | 6 |
| +40 B V40 | 3,513 | 3,511 | 1 | 3 |

With that reserve, 407 cases require a smaller version, 253 require a larger one and 188 exceed both
V40 budgets. Counting all 4,282 inputs under the historical unsigned dominance check, 296 of 4,027
codec-v2 cases at or below V35 grew to a larger QR version. The candidate fails that stronger test.

The 3,513 cases that already fit V40 with 40 B reserved shrink by 23,382 B collectively (0.67%).
Three now exceed the limit. Shuffled cycle logs grow from 2,697 to 2,923 B for `med-doses` and from
2,676 to 2,900 B for `perimenopause`. The eye exam `poag-glaucoma-3yr` with UUID reference URLs grows
from 2,839 to 2,867 B. The childhood growth chart with UUID resource IDs now fits at 1,987 B, down
from 2,842 B. UUID resource IDs and UUID references exercise different parts of the codec.
The largest increases within the previously fitting cohort are on the six-lead wearable ECG. Adding
milliseconds or mixing time zones costs about 460 B more than in codec-v2 and pushes V27 to V32.

## Where the indexed table helped and hurt

The first candidate accepted an indexed layer whenever the template and patches could reproduce the
input. On the stage 3 periodontal chart, changing display strings required repeated edits inside
nested component arrays. The candidate spent 3,505 B on this variant. Removing the structural step
from a scratch Pack brought it to 1,842 B, while the original chart grew from 458 to 1,052 B.
The arithmetic payload alone was 2,892 B on this variant. The member prediction gates consumed
less than one byte of that. The problem was representing repeated changes as per-row patches.

Codec-v2 at `08f6fa6` tried the matching view profile, alternatives and no profile, varied resource
rules, and retried the winning configuration with tables disabled. The historical sizes include this
search. Its 1,784 B result for the changed displays was reproducible with the entire view removed.

The revised encoder counts distinct residual patches after sharing common changes. It leaves a layer
to the ordinary column and identity coders when a majority of its rows require distinct nested array
edits or UUID `fullUrl` patches. Identical patches can be referenced cheaply. The decision uses no
trial encodes, new decoder logic or clinical identifiers. Across 216 dental mutations it saved 8,542 B
relative to the first candidate. Eleven shrank, the others held steady and all four original sizes
were unchanged. All four dental cases that had lost V40 fit with the 40 B reserve recovered it.

| Dental variant | codec-v2 B | Before B | Revised B |
|---|---:|---:|---:|
| Stage 3, original | 461 | 458 | 458 |
| Stage 3, alternate displays | 1,784 | 3,505 | 1,954 |
| Stage 3, extra coding first | 2,079 | 3,591 | 2,124 |
| Stage 3, extra coding last | 2,079 | 3,591 | 2,124 |
| Healthy adult, element IDs | 2,807 | 3,257 | 2,792 |
| Caries recall, UUID references | 1,749 | 2,501 | 1,733 |

A simpler policy that counted repeated nested edits separately recovered fit but made five cases
larger. The improvement above informed the choice of heuristic. Its value on independent indexed
tables remains unmeasured.

## Reproduction

After the [candidate build and sample benchmark](bench-method.md), run from the repository root
with the historical commit available locally.

```sh
python3 tools/rigidity/compare-catalog.py --workers 5
```

The script uses `git show` to read the c run at `08f6fa6`, recorded against `e77f801` with seed
20261211. It filters to the active Packs, checks the example sources and mutation programs against
Git, verifies original input hashes and original encoded lengths against both benchmarks, and checks
the current WASM and Pack identities. It requires identical keys, applicability and UTF-8 byte lengths
for every variant. The historical CSV contains no per-mutation digest. Reproducing identical inputs
therefore relies on the unchanged deterministic generators and seed.

The [compact results](../../measurements/proposal-bench/perturbations.json) include a digest of
all paired sizes, counts by family and mutation group, thresholds, and outliers. A QR value of 41
marks overflow. Temporary per-sample runs are removed on success and left for diagnosis on failure.
To repeat the layer comparison, run the command below in two scratch builds, disabling the single
`costly_layer` guard in `strip_tables` in one build and rebuilding its encoder.

```sh
bun tools/rigidity/run.ts --label dental --packs dental-chart --modes verbatim
```
