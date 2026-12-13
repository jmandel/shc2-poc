# Prepare and issue a card

Use the [composer](https://lab.smarthealth.cards/compose/) to see how an issuer chooses the record, checks it, compresses it and optionally signs it. Work with fictional data only. The lab’s demo signing keys are public, so anyone can create a matching signature.

## Measure the cost of a signature

1. Open [seven days of blood pressure readings](https://lab.smarthealth.cards/compose/?codec=bp-smbp&sample=minimal-7d). Choose **Strict** and inspect the source Bundle. Leave preparation off.
2. Read the unsigned card size and smallest QR version in the preview. Choose **Inline Classical** for ES384 and compare the new size and version. The clinical content stays the same.
3. Change the QR target. The fit indicator updates while the signed bytes stay fixed. A valid card can exceed the requested size. Keep the file, choose a larger symbol or select a different record explicitly.

The [signed scan exercise](journey.md) uses a separate reader with an expected issuer and public key.

## Compare ordering with omission

Open the [cycle log](https://lab.smarthealth.cards/compose/?codec=cycle-log&sample=copper-iud). For this synthetic collection, entry order is incidental and the IDs are local. Choose **Order a copy · resource:N by position**. Check the receipt. Each moved entry’s address and ID change together, and references follow their original targets. Leave ordering off for a document or when outside records rely on these IDs.

Now choose the 90 calendar day option. Expand **Inspect selected Bundle** to see what will be issued. The time window keeps the latest written day and the preceding 89 days, plus undated entries and other resource types. Surviving addresses can have gaps. Check the omission receipt and the new conformance result.

Choose **Compare before and after**. Compare the original, ordered and shortened records. The first change rearranges the same observations. The second reduces the history a reader receives. Compression preserves the selected record exactly. It cannot restore omitted data.

## Decide what to issue

The lab’s thinning recipes require strict input. They run on a copy before compression. Editing the source clears the recipe. Authors can publish reusable preparation steps, and issuers decide which to authorize. Review references, summary periods, subset labels and profile claims after any change.

Use **Open** when the record meets the core requirements and includes extra information. If it lacks a required fact, correct the source or explicitly issue generic FHIR. **Link-only card** carries access details without a Bundle. The reader needs permission to retrieve the linked content and must check that content separately.
