# Compact patient summary preparation

This optional issuer process produces a **new draft document** for the existing [IPS card shape](../cards/ips-full.json). It adds no decoder behavior, Pack, claim or wire flag. The issuer can instead author a compact document directly. A reader checks the actual content against installed rules. A successful lab shape check alone establishes neither conformity to an external IPS implementation guide nor clinical equivalence to a source document.

## Issuer contract

1. Start from an unsigned FHIR R4 document. Keep the source available for review. Both source and draft MUST satisfy the lab's open core, including a leading IPS Composition, one named Patient and an Organization. The assignment of the Composition subject to the Patient MUST be verified. A Health Link alone is outside this process. Preserve a companion link without dereferencing it.
2. The issuer MUST select the operations explicitly. Keep entry and section order, structured facts, qualifiers, codings, extensions, decimal precision and contained identities. Reject unsupported inputs rather than guessing. Record each edit with a path relative to the Bundle. Keep the report private.
3. **Generated narrative** may omit a resource narrative or a leading Composition section narrative consisting solely of a `div` and a `generated` or `empty` status. A section MUST retain text unless it has at least one entry or subsection. Keep additional or extended narratives, prose-only sections and concept text. Issuers MUST review the omitted content for unique information and safe display. A status label cannot establish that omission is safe.
4. **Local addressing** assigns `resource:N` to each entry's `fullUrl`, with N its zero-based decimal index. Set the entry resource’s `id` to that same decimal string. Choose this operation only if replacement of any prior logical IDs is authorized. Preserve business identifiers. Map each non-fragment literal Reference to its exact original target and substitute the new address. Resolve relative REST references against the referring entry's original service base. Leave contained fragments intact. Reject unresolved targets, ambiguous addresses and known unsafe embedded links. Verify opaque extensions, contained scopes and remaining prose separately.
5. Withdraw invalidated profile claims. The [reference tool](../tools/cards/compact-ips.ts) requires explicit permission to withdraw **all** source `meta.profile` declarations, including on contained resources. It preserves other metadata and refuses extended declarations, signatures, implicit rules, modifier extensions and nested Bundles. Review source-specific IDs, versions, timestamps, provenance, attestations and linked content. Supply the new document's own identity before issuing it. Validate the final FHIR and any new profile claims independently. Some IPS guides require section text.
6. Check the selected strict or open mode, measure the final bytes and authenticate the final content if desired. Size alone MUST NOT trigger preparation. If the document cannot safely be reduced, consider a link to the full record.

## Try the synthetic example

Run from the repository root. The first command only prints an edit report. The second writes a private draft to a new path. The final command checks the local shape.

```sh
input=codecs/ips-full/examples/us-polypharmacy-ips.json
bun run card compact-ips "$input" --preview both --clear-profiles
bun run card compact-ips "$input" draft.json both --clear-profiles
bun run card check cards/ips-full.json open draft.json
```

Use `generated` or `local` in place of `both` to isolate one operation. This example already uses local addresses and has no generated narrative. Its 39 entries keep their paired IDs while the draft withdraws profile declarations. The [tests](../tools/cards/compact-ips.test.ts) also cover narrative reduction, cross-server references and preservation of decimal precision.

The [external sizing probes](../docs/review/capacity.md#patient-summaries-need-an-explicit-mapping) explore a wider set of edits on published examples. They can omit text from sections with only an empty reason, retain invalidated declarations or accept references this process rejects. Measure each reviewed document separately.
