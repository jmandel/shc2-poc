# Principles for codecs and lifting

How a codec, its model, and the path from an existing FHIR Bundle to a card should behave. Some of this is built; the last section says what is not yet.

## The card

1. **FHIR out, never FHIR in the QR.** A card holds a compact encoding of a narrow model. A sandboxed codec turns it into an ordinary FHIR Bundle on the receiving device. No server is involved.
2. **Developers target the model.** Each codec publishes a small, typed input model. An app fills it in and never constructs FHIR.
3. **One encoding per dataset.** The same facts always give the same bytes, and a decoder accepts only those bytes.
4. **Expected content is cheap; everything else is possible.** Built-in tables make common data small. Escapes (any code from any system, card-declared series, components) mean the tables never limit what can be said.
5. **No artificial limits.** A card is refused only when it is invalid or does not fit. Size and time get warnings at real outliers, with wide margins.

## The FHIR contract

6. **Closed profiles, derived from the model.** Each codec publishes FHIR profiles that allow exactly what its model can say and nothing else: every other element, and every extension, is constrained to zero. The profiles are generated from the model, so the two cannot drift.
7. **Conformant means it fits.** A Bundle that conforms to the codec's profiles lifts into the model exactly, and the codec's output always conforms. Differences that carry no meaning (order, ids, how a reference is spelled) are written down as a list, and only those are ignored.
8. **Modifier elements are fixed or forbidden.** Inside the profiles, every element that changes a resource's meaning has a fixed value or is not allowed, so none can be lost. Outside them, a resource with a modifier the model cannot hold is left out whole, never carried without it.
9. **Everything else is a reduction.** A Bundle that goes beyond the profiles can still be lifted, by leaving out what does not fit. That is a loss, it is reported item by item, and it marks the card.

## Reducing to fit

10. **Loss is the sender's explicit choice.** Nothing is dropped or approximated silently. Fitting a size is done by named steps, each stating what it gives up.
11. **Mildest first.** Steps are ordered by how much meaning they lose: times of day, then codings reduced to the bare concept where the library knows it, display text, precision, waterlines that thin everything evenly, scales, whole series, and last the window.
12. **A plan, not a black box.** The default is greedy along that order. The result is a replayable list of steps, a frontier of alternatives, and hints a caller can set: keep this exact, never do that, drop these first.
13. **Sizes are measured.** Every candidate is encoded to see what it saves. Nothing is estimated.

## What the receiver can rely on

14. **Reduced is reduced.** Any loss, at lifting or at fitting, marks the card.
15. **An absence must be interpretable.** "Not recorded" and "explicitly none" are different and stay different. On a reduced card, an absence may also mean "not carried"; the card says only that it was reduced, not how.
16. **A reader never says more than the card does.** Retracted, provisional or negated data is shown as such or not at all. Anything computed is labelled as computed.
17. **Damage is refused.** A card that was cut or altered fails its check before any codec runs.

## Not yet true

- Principles 6 and 7: the closed profiles do not exist yet. The model's FHIR mapping is written by hand, and nothing checks that conformant Bundles and valid models correspond one to one.
- Principle 8: fixed in the lifter; not yet expressed as profiles.
- Principle 11: times of day are not carried yet, so they cannot be a step; reducing codings to the bare concept and waterlines are not steps yet either.
