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

## Measure the effect of order

Run `bun tools/cards/order-study.ts` to compare producer order, a seeded shuffle, two simple sorts and the reviewed recipe. The harness checks decoding and clinical constraints. Each reordering changes the encoder input. Compare results separately from lossless compression of the original Bundle.

These synthetic examples use one shuffle seed. Keep a compact producer order when possible. For new records, generate stable day groups before assigning addresses.
