# Finding: Bundle entry order can determine QR fit

The measurements below describe the earlier proposal. See the [implemented cycle recipe and current measurements](../../cards/order/README.md).

**Proposal for issuer tooling.** Publish an optional, reproducible entry order with a card type when order is incidental. Let issuers normalize a Bundle before considering any thinning. Keep the codec lossless for whatever Bundle the issuer actually supplies.

## What we observed

Two cycle logs fit one QR in their original order and exceeded V40-L after a seeded shuffle. The [mutation](../../tools/rigidity/fhir-walk.ts) moves entries and updates positional references, positional full URLs and matching positional IDs. It keeps the same observations and their relationships.

| Cycle log | Entries | Original | Reversed | Shuffled | Shuffled in v2 |
|---|---:|---:|---:|---:|---:|
| Medication doses | 1,213 | 1,313 B | 1,411 B | 2,923 B | 2,697 B |
| Perimenopause | 1,434 | 1,014 B | 1,297 B | 2,900 B | 2,676 B |

These are unsigned card bytes. With the viewer prefix and 40 B reserved for issuer framing, V40-L leaves 2,839 B for the unsigned card. Both shuffled examples fit under v2. The proposal misses by 84 B and 61 B. See the [perturbation study](perturbations.md) and [test definitions](../../tools/rigidity/perturbations.ts).

Two effects matter here.

1. **Preserving arbitrary order costs information.** For a uniformly random permutation of n distinguishable entries, the expected information needed to identify the order is log₂(n!) bits. That works out to roughly 1,335 B and 1,622 B for these logs. This is a scale estimate. It does not measure the permutation stream or account for duplicates and correlations with other fields.
2. **Some of the regression is specific to our implementation.** The same shuffled inputs cost 226 B and 224 B more than v2. Reverse order is predictable, yet it also costs more than the original. We should investigate how ordering interacts with grouping and paired observations. The measurements do not isolate a single cause.

## Is there a right order?

There is no single required order for compression. There **are** preferred orders that affect size. The [encoder](../../crates/shc2-merkle/src/engine.rs) groups similar resources, can sort dated rows internally, and estimates the cost of describing the supplied order relative to several predicted orders. It transmits the information needed to undo that rearrangement. The [cycle Pack](../../packs/cycle-log.json) supplies resource priorities, date paths and code ranks. It also relates flow and bleeding observations on the same day.

Those hints are visible in the Pack, but they do not give an issuer a single stable ordering recipe. A developer producing a Bundle from database results can get very different sizes without changing a single reading. The fact that a record passes strict validation says little about this cost.

## Recommended issuer flow

| Step | What may change | What the issuer should see |
|---|---|---|
| Check the original | Nothing | Conformance, size and QR fit |
| Normalize, when authorized | Entry order and any necessary positional addressing | Exact changes, preserved reference targets and new size |
| Thin, if still useful and explicitly chosen | Content, such as the observation window or sampling rate | What was omitted or changed, why, and new size |
| Issue | Freeze the selected Bundle, encode and authenticate | Final conformance, framed size and exact round trip against the selected Bundle |

Normalization can be used on its own. When constructing a new Bundle, an issuer can emit the recommended order directly and encode once. For an existing Bundle, keep the source intact and preview changes on a copy. A recipe should specify a deterministic order, tie handling, missing dates, unknown resources and any positions that must stay fixed. For a cycle log, test grouping supporting resources first and ordering observations by day and code. Measure that ordering before recommending it.

Only reorder when the card definition and issuer permit it. Preserve meaningful order, document structure, identifiers and reference targets. Leave nested arrays such as codings untouched. If references are ambiguous or the original order or signature must be preserved, keep the original. Dropping an identifier, narrative or extension is a separate content decision. Recheck the result after each operation.

## What to test next

Compare the same records in producer order, chronological order, reverse order, grouped by type, and shuffled. Report unsigned bytes, framed QR version, bytes attributable to order and any reference changes. Check that applying normalization twice produces the same Bundle and that all retained references resolve to the same resources. Confirm that the lossless path still recovers every supplied order exactly.

Prefer simple issuer guidance for incidental order. Improve the codec where common meaningful orders still incur avoidable overhead. No developer should have to reverse-engineer a Pack or run a search over permutations to issue a compact card.
