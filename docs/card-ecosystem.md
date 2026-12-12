# Proposing a new card type

Working design notes for discussion. See the [runnable authoring example](../cards/README.md) and [QR results](card-qr-results.md) for the implemented subset.

## What an author should be able to do

A specialty society can independently define a minimal data model for a card and express it as highly constrained FHIR. Strictly conformant records are the primary compression target. Issuers can also send richer FHIR through the same codec, preserving extra codings, extensions, and additional resources.

Authors choose their starting point. They can maintain FHIR profiles directly, map a small domain model to FHIR, or infer a draft shape from examples and review it. All paths produce the same kinds of published artifacts. Issuers and readers should have no dependency on the author’s choice of tools or source format.

## From one core shape to two validation modes

The author maintains one open core shape. It states what makes the record an instance of this card type, including required facts and any relationships among them. Tooling generates the strict shape by closing the core. The author reviews both before publication.

Proposed review flow:

1. Show the author what the generator closed at each path, including optional elements, additional codings, extensions and Bundle entries.
2. Validate every strict example against both shapes. Every strict instance must also satisfy the core.
3. Include examples that pass only the open shape and examples missing a required fact that fail both. Show the relevant constraint for each failure.
4. Make changes in the source shape or generation settings, regenerate, and review the differences. Publish the reviewed pair together.

Closing the shape should preserve the meaning of required facts. For example, an author might require one specific coding anywhere in a CodeableConcept. The strict shape could allow only that coding. The open shape would still require it if an issuer put a local coding first.

## Issuer choice of mode

Issuers can choose strict or open-world processing for the same card definition. Both modes require the complete core. A record missing a required part cannot be issued as that card type. The issuer can explicitly choose generic FHIR encoding in a separate operation.

| Input | Strict mode | Open-world mode |
|---|---|---|
| Meets every constraint | Issue with a strict conformance result | Issue and preserve the complete input |
| Meets the core requirements but includes a local coding and an ordinary extension forbidden by the strict shape | Report the specific violations and stop issuance | Issue and preserve both additions and keep using applicable predictions |
| Missing a required part of the plan | Report the missing part and stop issuance | Report the missing part and stop issuance |

Both modes use the same lossless decoder. A strict failure should never cause the issuer tool to silently delete fields or switch modes. Choosing a Pack says which knowledge was used to compress the record. A conformance claim requires a separate check.

## Conformance and QR fit are separate results

A strictly conformant plan with a long instruction can exceed its target QR size. It remains valid. Report the measured size and available options to the issuer. A size target alone never authorizes content changes.

The issuer checks the input once and reports the strongest match as strict, core only, or neither. The issuer selects the minimum acceptable match. Strict issuance requires strict. Open-world issuance accepts either strict or core only. Generic FHIR encoding makes no card type claim.

Measure the whole card including the chosen authentication and QR transport. Distinguish exceeding the preferred size from exceeding the largest possible symbol. Try a more efficient lossless encoding first. If the target is still exceeded, show a larger symbol when possible or offer another delivery method. A revised summary requires issuer authorization and a fresh conformance check.

## Optional thinning before encoding

Thinning operates on ordinary FHIR Bundles. Card authors can publish named, reusable steps. Issuers choose which steps to apply and can add their own. Each issuer controls authorization, automation, and review. SHC2 leaves those workflows to the issuer. A reader needs neither the steps nor the source Bundle to decode the issued card.

Suggested issuer tooling:

1. Keep the source Bundle intact. Measure it as supplied whenever possible.
2. Apply each selected step to a copy of the current Bundle. Expose the resulting Bundle and record what changed and why. Each step can run independently of any compression Pack.
3. Check that retained references still resolve to the intended targets, flag dangling references, and check any statements about coverage or completeness. Validate the candidate against the chosen issuance policy.
4. Use lossless trial encodes to compare the actual QR sizes of eligible candidates. Keep content selection outside the codec. A smaller Bundle can produce the same QR version.
5. Encode the selected Bundle losslessly and authenticate the final card as requested. Test round-trip equality against the selected Bundle. Separately test the changes from the source against the authorized steps.

For example, a card author could offer “Keep the latest 30 readings.” The step should define which series it applies to, how to order readings, and what to do about ties or missing dates. If a retained summary describes 90 readings, the preview should make that difference visible. If the card definition requires all 90 readings, the shortened candidate cannot be issued as that card type.

## Proposed author experience

Take an asthma action plan. The society identifies the facts its recipients need, describes their FHIR representation, and builds a small set of examples. An issuer with an existing FHIR export can try those examples alongside its own records before deciding whether to change how it produces them.

A useful first experiment starts with one strictly conformant example. Insert a local coding ahead of a standard coding, add an extension, then combine the two changes. For each variant, the author should be able to see:

- Which constraints passed or failed?
- What did the decoder reconstruct, including coding order and extension values?
- How many bytes did the change cost, and did the QR version change?
- Which predictions still worked, and which stopped working?

The author should be able to investigate a large size jump without reading codec source. For example, adding a local coding ahead of a standard coding should leave the standard coding available for prediction. If a prediction depends on the first coding, the report should identify that dependency.

## Questions to settle

- Which artifacts should every author publish, and which does a reader need at scan time?
- Which measurements should authors publish to demonstrate compression efficiency?
- How does a new reader discover the required knowledge, and what works offline?
