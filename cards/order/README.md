# Cycle log entry order, version 1

Use [the rank table](cycle-log-v1.json) and [reference sort](../../crates/shc2-prepare/src/cycle/order.rs) to generate a new cycle log from source rows. For an existing record, keep the source. Confirm that order is incidental, the record is unsigned and no external index or signature depends on this order. Approval to reorder gives no permission to omit data. The decoder has no dependency on this recipe.

## Generate first, address second

Sort ascending by the following tuple. Strings use Unicode scalar order. Compare a missing string as empty. Preserve exact ties in source order. Do not sort any nested array.

1. Use the group index from the table. Patient comes first, then devices, conditions, procedures and finally one combined observation and medication group. Reject unrecognized resource types and records with fixed positions.
2. Use the written calendar day of the first available effectiveDateTime, effectivePeriod.start, performedDateTime or onsetDateTime. Preserve local dates across offsets. Missing dates and dates less precise than a day sort in the empty day group. Keep the full original date string for tie breaking.
3. For medication statements use medicationRank. For observations with an effectivePeriod use intervalRank. Otherwise look up the concept key in codingRanks and use otherRank on a miss. The key is the first coding's system, a vertical bar and its code, using code or medicationCodeableConcept. When coding is absent use concept text. Extra codings remain in their original positions.
4. Within the medication, symptom and bleeding ranks, compare the full date string first, including the written time and offset. This is lexical order, without converting instants. Within medication ties use the medications array index of the key. Within symptom ties use the symptoms index of the first valueCodeableConcept coding's system and code. Unlisted values follow listed ones.
5. Break remaining ties by concept key, then the full date string, then original ordinal.

Assign local addresses, IDs and literal references after creating this sequence. For example, give the first entry `fullUrl: "resource:0"` and its resource `id: "0"`. Refer to it with `reference: "resource:0"`. Keep business identifiers separate.

For every top-level `resource:N` entry, the resource ID must equal the exact string N, a decimal integer of 1–64 digits with no leading zeros except `0`. This applies to generic, open and strict issuance. Only the ordering recipe below requires N to equal the entry position. A subsequent thinning step can leave gaps. For example, removing entry 2 leaves `resource:3` and its ID `"3"` intact at position 2.

## Review an existing collection

[The issuer transform](../../src/issuer-order.ts) accepts only an explicitly authorized collection. Choose one addressing convention for the entire Bundle. A stable-address collection uses distinct absolute HTTP(S) or URN full URLs, which never change. Choose `resource-index` only when each original `resource:N` entry is at index N and the paired IDs are local to the Bundle. This choice authorizes rewriting each moved entry’s `fullUrl`, top-level `resource.id` and literal references targeting it. The recipe refuses extended IDs. It leaves contained resource IDs and business identifiers alone.

The transform checks a bijection, pairs every reference with its original entry occurrence, verifies the target after the move, reruns the order rule and applies the inverse to prove restoration of all data including number tokens. Contained references stay in the same enclosing entry. External references remain literal. Relative REST references require a referring REST base. Unknown positional strings, unresolved local targets, extensions, modifiers, signatures, unsupported metadata and unknown resource types stop the operation. When in doubt, issue the unchanged input or refuse issuance. Reassess the selected card before signing.

[Fixture](cycle-log-v1.fixture.json) uses resource-index mode. The expected zero-based source indices in output order are [1,4,2,3,0]. Three entries move, five references are checked and ten paths change. The patient moves from entry 1 to entry 0. Its ID becomes `"0"`, its address becomes `resource:0` and four subject references follow. The last quantity still has the token 1.50. [Tests](../../src/issuer-order.test.ts) include moving the second of two observations differing only in local identity.

## Baseline experiment

The historical baseline predates the paired ID rule and excludes resource IDs from rewrite counts. The integrated run below includes them. To measure the current implementation, run `bun tools/cards/order-study.ts` with the matching WASM and cycle Pack installed. [Per-record results and build hashes](../../measurements/issuer-order/baseline.json) cover all 20 original examples. The harness decodes and compares all 100 encodings, and checks strict conformance before and after the issuer operation. Fits include the viewer prefix and 40 B reserve. Byte totals are unsigned.

| Order | Unsigned B | V25-L fits | V40-L fits |
|---|---:|---:|---:|
| Producer | 19,843 | 13 | 20 |
| Seeded shuffle | 49,060 | 4 | 12 |
| Pilot day first | 22,086 | 12 | 20 |
| Pilot type first | 31,013 | 10 | 15 |
| Shuffled then cycle-log/v1 | 19,860 | 13 | 20 |

The pilots reproduce [the exploratory study](../../docs/proposal/next.md). Only the final row uses authorization and inverse checks. Across 21,848 entries the recipe moved 21,831, verified 32,666 references and rewrote 53,460 address paths. An earlier rank-only attempt took 20,046 B. Sorting same-day doses and bleeding pairs by time and using the producer's medication and symptom tie rules brought the total within 17 B of the producer. Fifteen examples match producer size. Four grow by 2–9 B and one shrinks by 3 B. Medication doses fall from 2,923 to 1,313 B and perimenopause from 2,900 to 1,023 B. These gains require newly selected input. They earn no verbatim codec credit.

These are in-sample results on synthetic data with one shuffle seed. Keep an existing compact producer order unless there is a reason to change it. Do not trial multiple orders at issuance.

## Try the issuer workflow

From the repository root with local Packs and WASM installed, run the following commands on the fixture. Each command that creates a file refuses to overwrite it.

```sh
work=$(mktemp -d)
shape=cards/cycle-log.json
source=cards/order/cycle-log-v1.fixture.json
bun run card check "$shape" open "$source"
bun run card order "$shape" "$source" "$work/ordered.json" incidental resource-index
bun run card check "$shape" open "$work/ordered.json"
bun run card encode "$shape" open "$work/ordered.json" "$work/ordered.bin"
```

The order command checks in open mode and reports strict status as well. It writes a Bundle envelope and prints the receipt, including every zero-based source index and rewritten output path. For a stable-address collection substitute `stable` for `resource-index`. The demo thinning recipes require strict input and refuse any number spelling that a JavaScript object round trip would change. This fixture intentionally retains an open-only field and exact decimal precision. For a separate generic claim, use `fhir-generic` in place of the shape in check or encode.

## Current codec with paired IDs

The [current run](../../measurements/issuer-order/candidate.json) repeats the experiment with the updated encoder and Pack. Changes in supplied order and changes to the codec have separate effects.

| Order | Unsigned B | V25-L fits | V40-L fits |
|---|---:|---:|---:|
| Producer | 19,280 | 13 | 20 |
| Seeded shuffle | 44,591 | 5 | 14 |
| Pilot day first | 21,501 | 12 | 20 |
| Pilot type first | 20,099 | 13 | 20 |
| Shuffled then cycle-log/v1 | 19,296 | 13 | 20 |

The codec alone recovers two of eight shuffled losses, including medication doses (2,647 B) and perimenopause (2,553 B). Explicit ordering recovers the other six. Each ordered input beats its shuffled counterpart, but the original producer retains a 16 B aggregate advantage. For a new producer, generate stable day groups before assigning addresses. Issuers with similarly compact source records can keep their existing order.
