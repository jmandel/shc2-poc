# How the shared Packs handle variations in FHIR

All **4,282 applicable inputs round-tripped exactly** on the measured build at `68a3c93`.
The candidate used 8.49% fewer bytes than codec-v2 over the 3,702 mutations.
Excluding the 69 UUID resource-ID mutations, the saving was
284,124 B (5.62%).
The [paired scoreboard](../../measurements/next/selected/report.md) separately compares the same
tests with the later baseline `835ef8f`.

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

The following counts use test rows alone. The 511 control pairs separately measure the
cost of placement and representation. Summing test bytes minus control bytes gives 777 B in
codec-v2 and 813 B in the measured candidate.

| Pack | Tests | codec-v2 B | Candidate B | Change B |
|---|---:|---:|---:|---:|
| a0-baseline | 253 | 133,415 | 109,212 | -24,203 |
| bp-smbp | 238 | 204,603 | 192,844 | -11,759 |
| cgm-agp | 265 | 1,080,565 | 987,197 | -93,368 |
| cycle-log | 958 | 2,470,630 | 2,259,895 | -210,735 |
| dental-chart | 216 | 147,382 | 128,050 | -19,332 |
| ecg-strip | 499 | 906,570 | 842,574 | -63,996 |
| eye-exam | 345 | 225,884 | 200,581 | -25,303 |
| growth-chart | 208 | 94,993 | 91,516 | -3,477 |
| insurance-card | 279 | 167,166 | 159,856 | -7,310 |
| ips-eu | 63 | 108,983 | 98,994 | -9,989 |
| ips-full | 378 | 350,606 | 320,119 | -30,487 |
| **Total** | 3,702 | 5,890,797 | 5,390,838 | -499,959 |

Unsigned sizes include card framing. Each QR threshold uses the numeric viewer link and error correction L.
The second set reserves 40 additional bytes for the example issuer in the [benchmark method](bench-method.md).
Gained and lost count transitions at that limit.

| Budget | codec-v2 fit | Candidate fit | Gained | Lost |
|---|---:|---:|---:|---:|
| Unsigned V25 | 2,373 | 2,460 | 87 | 0 |
| Unsigned V35 | 3,451 | 3,475 | 28 | 4 |
| Unsigned V40 | 3,517 | 3,530 | 13 | 0 |
| +40 B V25 | 2,348 | 2,449 | 102 | 1 |
| +40 B V35 | 3,421 | 3,467 | 49 | 3 |
| +40 B V40 | 3,513 | 3,530 | 17 | 0 |

With that reserve, 1,909 tests require a smaller version, 44 a larger one and
172 exceed both V40 budgets. Counting all 4,282 inputs under the historical unsigned
dominance check, 53 of 4,027 codec-v2 cases at or below V35 grew to a larger QR
version. The candidate fails that stronger test.

All listed V25 and V35 losses relative to codec-v2 are cycle-order variants. Reversing
`perimenopause` changes 1,174→1,188 B. Reversing `own-vocabulary` and `text-tags` changes
2,108→2,212 B and 2,056→2,210 B. Moving the patient last in `timestamped` changes
2,167→2,262 B. These four cases still fit V40. Preserve the supplied order and accept
the higher costs for some sequences in exchange for the larger net gains.

The three V40 losses with the reserve from `835ef8f` all recover. Shuffled cycle logs measure 2,647 B
for `med-doses` and 2,553 B for `perimenopause`. UUID reference URLs in the eye case
`poag-glaucoma-3yr` now use 2,635 B. The childhood growth chart with UUID resource IDs still fits
at 1,975 B. UUID resource IDs and UUID references exercise different parts of the codec.

## What changed in the dental chart

At `835ef8f`, the encoder left an indexed layer to ordinary column coding when most rows
needed distinct nested edits. The measured revision can instead group those edits by column.
The [mutations](../../measurements/next/selected/mutations.csv) show why it is useful and where
it still costs bytes. The stage 3 chart with an extra local coding first fell from 2,124 to
1,375 B. The same chart with displays removed grew from 747 to 790 B. On that mutation,
42 additional bytes in the raw CBOR section and 12 in literal text outweighed an 11 B
saving in arithmetic coding. Dropping the structural view would use 1,103 B. The original
chart is 451 B with the view and 1,023 B without it. Keep the view, accept the V20 loss
and consider better representation for residual edits.

Codec-v2 at `08f6fa6` tried matching and alternative view profiles and no profile, varied resource
rules, and retried the winning configuration with tables disabled. The historical sizes include
this search. The measured candidate uses one Pack and one encode per supplied input.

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
To check the view intervention on an individual case, apply `display-absent` with the test seed
to the original stage 3 sample in `TARGETS`, then run the same encode and lexical comparison as
`tools/proposal-bench/research.ts` with the original and `structural` replacement manifests.
