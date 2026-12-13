# Who publishes what?

A card can carry a FHIR Bundle, a SMART Health Link or both. The reader can recover the inline content while disconnected if it already has the required decoding support. A link provides access details. Retrieving and checking a linked record is a separate operation.

## Five decisions behind a card

| Question | Where the answer comes from | Why the distinction matters |
|---|---|---|
| What clinical facts are present? | Local checks against the decoded Bundle | A perfectly good vaccination history can use Base. A BP Pack can compress unrelated records. |
| Which facts should travel? | The issuer’s choice of Bundle, including any reviewed preparation | Keeping the latest readings changes what a recipient can learn. Compression must preserve every selected reading. |
| Can I recover the record offline? | The pinned decoder, Base and any specialty Pack named by digest | A reader with BP support can still lack the optional European IPS Pack. |
| Who vouched for this content? | Authentication evidence and reader trust policy | A successful signature check can accompany a failed clinical requirement. |
| Will the card scan here? | The final envelope, carrier, print and camera | A strict record can contain enough free text to exceed the largest QR. |

The issuer chooses a use case and sees one recommended Pack. The reader chooses the use cases it supports in advance. Neither participant needs to search combinations.

## From an idea to a working card

| Participant | Handoff | What to do when it fails |
|---|---|---|
| Clinical author | Give implementers versioned open and strict profiles, recognition signals, Pack recommendations, examples, a negative control and the meaning of optional preparation steps. | If examples disagree with a validator, resolve the constraint, underlying FHIR or terminology issue before promising conformance. |
| Pack author | Measure Base. Propose reusable public predictions and publish source, rights, provenance, compiled objects and comparative results. | If the digest and misses outweigh the savings, keep using Base. |
| Catalog publisher | Bind names to exact digests and identify decoder and Base. Publish a release document and immutable files. | Leave unsupported experimental data outside shared defaults. Retain previous objects while readers need them. |
| Issuer | Select clinical content, run checks and authorize each edit. Encode once, apply authentication and measure the final carrier. | On a missing core, decline that type. Generic issuance is an explicit separate choice. On overflow, offer a larger carrier, link or reviewed smaller input. |
| Reader implementer | Provision trusted decoder data, clinical definitions and issuer keys. Test offline success and missing dependencies. | Report the specific unavailable result. Never substitute Base for an unknown Pack. |
| Reader | Parse and assess authentication, recover available content, then evaluate the applicable local clinical rules. | Distinguish unsupported, unverifiable and invalid. Show a link as a link until a record has actually been retrieved. |
| Reviewer | Reproduce the [worked scan](journey.md), [author exercise](../tools/cards/example/README.md) and [measurements](card-qr-results.md). | Report the exact revision, input, release and first differing field or byte count. Keep patient data out of public reports. |

## A clinical change

The society can maintain a minimal model, write profiles directly or use a generator. Agree on published FHIR artifacts and test records. The lab uses a [shape file](../cards/README.md) to generate the pair. Both modes require the same core. Strict adds the reviewed limits. A generator can propose those limits from examples. Only the author can decide, for example, whether two vaccine codings are legitimate and ten are excessive.

If the required facts change, publish a new clinical version and examples. Install it as a separate local policy. A clinical update need not change the compression data. In the opposite direction, adding a better prediction need not change the clinical version.

An issuer may include one or more canonical URLs in top-level `Bundle.meta.profile` before encoding. The lab accepts a matching version suffix such as `|0.1.0` or an unversioned canonical. No declaration is required. The [reader](../src/clinical.ts) automatically checks candidates identified by content plus every exact known declaration, even if the Bundle lacks the expected signals. A definition with no recognition signals gets a direct check. An unversioned hint uses the displayed installed version. An unsupported version stays unchecked. The reader never downloads rules from a card’s URLs.

[Recognition and selection](recognition.md) guide presentation. For example, a Bundle can carry an eye examination and a prescription. Both views can share a clinical definition. A prescription alone provides no evidence of an examination. The reader can show useful information from a partial record while identifying missing requirements. Under **Protocol**, **Run all profile checks** includes definitions outside the automatic candidate set.

For a Health Link alone there is no inline clinical match. For a hybrid, assess the preview and any retrieved Bundle separately. Trust in one does not transfer to the other automatically. Check the [binding rules](../spec/linked-records.md).

## A compression change

1. Publish under a full digest. The reader obtains its expected release digest through a trusted distribution path. A file mirror can supply bytes, while the reader checks their hashes. The card cannot nominate a new release.
2. Resolve the requested names. Include implicit Base and the selected shared Packs. European IPS adds ordinary IPS. Verify the pinned decoder and all reachable objects before switching. Deduplicate by digest.
3. Stage a candidate release separately. Test known fixtures offline. On a failed verification, keep the working installation. Promote only after the candidate is usable. Keep previous installations addressable by release while supported cards circulate.
4. On a scan, use an installed release supporting the exact digest and codec. A changed default name mapping cannot reinterpret existing cards. Report missing support for digest-only historical cards whose data has been retired. For rollback, select the retained verified release and repeat the fixture check.
5. Treat the decoder and implicit Base as part of the codec contract. A release must not introduce incompatible meanings under an already deployed ID. The lab reuses ID 2 before publication, so experimental installations must be paired with their builds.

Try the [installation transition tests](../src/pack-catalog.test.ts). The browser retains a selection only for a tab. The CLI can keep multiple directories. Production update authorization, persistent lifecycle management and retention periods are still deployment decisions. No registry approval is required to test a private catalog. For a shared recommendation reviewers need a concrete use case, stable terms, independent records, savings after all headers, exact round trips, installation cost and a named maintainer.
