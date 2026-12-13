# Member predictions

A prediction gives the ordinary schema walker a compact way to transmit a **present** FHIR member. Presence always comes from the record. A prediction never creates missing information or asserts clinical conformance.

The [local ID rule](../../spec/fhir-codec/SPEC.md#4-card-format) runs before Pack predictions. A `resource:7` entry has `id` equal to `"7"` even after filtering. The codec derives that field directly from the address, so Packs need no position predictor for it.

For example, a Pack can predict a final Observation status, the first Patient as its subject, and an issue time equal to the effective time. Each member succeeds or escapes independently. An extra identifier on the subject prevents that whole reference prediction from matching. The ordinary Reference coder preserves both fields.

```json
{
  "roles": {"patient": "Patient"},
  "predict": {
    "Observation.status": ["final"],
    "Observation.subject": [{"$ref": "patient"}],
    "Observation.issued": [
      {"$copySelf": "effectiveDateTime"},
      {"$copySelf": "effectivePeriod.end"}
    ]
  }
}
```

## Context and order

1. Resolve the manifest's view pieces in order. Later role names replace earlier definitions. Concatenate predictions and keep the first occurrence of each exact expression per resource type and member path. Paths use **JSON** names, including choice suffixes. A candidate for an array is a complete array, so the author writes a list of arrays.
2. A resource starts a fresh path at its resource type. An ordinary nested object inherits the enclosing path plus its member name. Array indices are omitted. A mixed-choice column has no single nested path, so it supplies none. A patch object with resource-type coding disabled has no resource prediction context. A singleton already represented by a whole-object table or Coding fast path bypasses the member walk.
3. Start with the ordinary element order for the column group, including any calendar ordering. For each element collect the first member names read by every nested `$copySelf` and `$tableLookup.keyPath` in its predictions. Repeatedly take the first remaining element whose dependencies match no remaining element's JSON names. If none qualifies, take the first remaining element. This stable ordering lets an ID be predicted from a later code. A cycle can leave an expression unresolved.
4. Code presence as usual. For a present element concatenate alternatives in schema choice-type order, then Pack order within each type. Keep at most the first 64 across the element. Each alternative retains its choice type. Charge the card's item budget once per alternative per present row before evaluating them.
5. Visit present rows in column order. Evaluate against that row's **current object** as already reconstructed in Pass 1. Both sides see slots for text and raw values until Pass 2. Drop unresolved alternatives, retaining order and any duplicate results. If none resolve, emit no prediction symbol, leave history unchanged and use the ordinary coder.
6. The encoder chooses the first resolved alternative with the input choice type and exactly equal final value. Object member order is immaterial. Array order, every extra member, string contents, and JSON number spelling all matter, including `5.50` versus `5.5`. Compare after filling slots with their actual values on the encoder. Retain the **unfilled** candidate in the Pass-1 view on both sides. Charge its ordinary copied-value weight.
7. Code all row decisions before coding the remaining column. Pass only unresolved and escaped rows to the ordinary element coder, in order, marking the column partially present if any row hit. Merge by original row position before the next element.

## Expression language

JSON constants evaluate to themselves. Arrays and objects recursively evaluate their children. Any unresolved child makes its expression unresolved. A single-member object with a dollar-prefixed key is an operator. Publication rejects unknown operators.

| Expression | Result |
| --- | --- |
| `{"$copySelf":"effectivePeriod.end"}` | The current object's value at the path. An absent path is unresolved. |
| `{"$tableLookup":{"table":"t","keyPath":"code.coding.code","field":"label"}}` | The first key in document order that occurs in table `t`, then the given field path in its row. Omitting `field` returns the entire row. Missing table, key or field is unresolved. |
| `{"$entryIndexStr":true}` | Decimal zero-based entry position, available only in an entry resource's own row. |
| `{"$ref":"patient"}` | A Reference containing only `reference`, naming the first entry of the role's resource type. |
| `{"$allEntriesOfType":"Observation"}` | An array of such References to every entry of the given type in entry order. |

The last two expressions are unresolved unless the type occurs among the Bundle entry types known before coding resources. Paths flatten arrays in document order at each step. A single-value read returns the first matching terminal member intact, including an array, or the first terminal item matching a selector. A table key read flattens the terminal array too. Strings supply their own key, null supplies an empty key, and other values use compact JSON text. Keys containing unresolved text slots cannot match literal Pack keys.

## Symbols and cost

Reset all models at card start. Within each element column initialize the previous symbol to zero. For a row with `k > 0` resolved alternatives, the model key consists of the first predicted member context in choice order, `k`, and the previous symbol if `k > 1` or zero otherwise. The previous symbol is local to this column. The adaptive counts for a model key persist across column groups.

* Code escape or hit using the range coder's frequency operation with initial counts `[1, 4]` in that order. Increment the observed count by 16.
* Only on a hit with `k > 1`, code the zero-based resolved index with a separate frequency model of `k` unit counts. Increment the observed count by 8.
* After each increment, if that model's total reaches 65,000, replace every count by half rounded up. Set the column's previous symbol to zero on escape or to one plus the resolved index on hit.

The escape cost is independent of the number of candidates **for a fixed count history**. With escape count `e` and hit count `h`, the ideal cost is `log2((e+h)/e)` bits, always below 16. A fresh model that only misses pays `log2(1 + 4/(1+16i))` for miss `i`, starting at zero until rescaling. Its first 4,096 misses together cost about 5.43 bits including rescaling. A change in candidate count or history can start another model.

Explain reports hit and miss counts, ideal prediction bits for both symbols combined, and the escape-only subset. These costs are included in the structural arithmetic stream. Range rounding, termination, changed column grouping, literal pools and other Pack knowledge affect final bytes. The bound concerns prediction decisions alone.

## Late binding and literal safety

The coded Bundle is the Bundle after any structural extraction. Its entry order is the order before grouping resources. Resolve ordinary text and raw slots, restore this order, then bind entry positions and references. An entry's identity is its string `fullUrl` or `resource:` followed by its decimal position. A deferred identity is still a slot until IDs are available. Resolve those URLs after prediction binding and before structural reconstruction. Reference expansion draws on the same substitution budget as pool copies.

The implementation carries entry positions in a parallel vector while grouping rows. It reserves U+001F followed by a nonzero tag for internal slots. In the inner document, after the exact JSON number boundary and before structural extraction, escape each literal U+001F by appending U+0000, including in object keys. Undo once after all substitutions, structural reconstruction, and entry extras. Envelope-only members stay outside this operation. Pack strings cannot contain U+001F. Thus an input string resembling a role, raw item, or deferred URL slot remains literal.

The encoder uses a single resource encoding. For known resource types it groups entries by first-seen type, stably orders a type by date when all its dates are available and out of order, and codes a permutation restoring the original positions. It estimates permutation cost from keys without trial resource encodes. Unknown entry types use the entry-order path.
