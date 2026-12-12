# insurance-card: Health Insurance & Benefit Card

For a health plan member card: member and payer identity, group and plan, pharmacy routing (RxBIN, PCN, Rx group, Rx ID), payer contact numbers, and cost-sharing amounts. A card can carry the Bundle, a SMART Health Link to the full digital card, or both.

## Profiles

Cards made with this Pack use closed profiles derived from the CARIN Digital Insurance Card IG 1.1.0 (`hl7.fhir.us.insurance-card#1.1.0`). The Bundle profile is `https://lab.smarthealth.cards/StructureDefinition/shc2-insurance-card-bundle` (a `collection` Bundle). Patient, Organization and Coverage carry both their `shc2-insurance-card-*` profile and the matching `C4DIC-Patient`, `C4DIC-Organization` or `C4DIC-Coverage` profile. The optional resources use `shc2-insurance-card-subscriber` (RelatedPerson), `-pcp` (Practitioner) and `-plan` (InsurancePlan). The FSH sources, compiled StructureDefinitions and test fixtures are in [`profiles/`](profiles/).

## Pieces

The Pack uses the shared FHIR schema, text model, UCUM and HL7 terminology pieces. It has four pieces of its own:

- [`insurance-card-vocab-v1`](https://lab.smarthealth.cards/packs/inspector/#insurance-card/insurance-card-vocab-v1): the codes insurance cards use, each weighted as likely:
  - C4DIC identifier, contact and copay types; Da Vinci drug tiers;
  - coverage classes, copay types, applicability and subscriber relationships;
  - v3 ActCode plan types and ISO 4217 `USD`;
  - the lab's own plan-type, benefit-type, benefit-category, cost-kind and contact-purpose codes.

  It also lists the C4DIC extension and profile URLs and the `shc2-insurance-card-*` profiles.
- [`insurance-card-prior-v1`](https://lab.smarthealth.cards/packs/inspector/#insurance-card/insurance-card-prior-v1): usual values for this record type:
  - how likely each element is to be present;
  - usual statuses, contact-point systems and uses, and gender;
  - the Pack's codes as a short list that costs fewer bits;
  - a dictionary of recurring text ("In Network", "after deductible", "Out of Pocket Maximum", profile and extension URLs).
- [`insurance-card-tables-v1`](https://lab.smarthealth.cards/packs/inspector/#insurance-card/insurance-card-tables-v1): 51 whole CodeableConcepts a card can name by row number (network applicability, benefit categories, cost kinds, coverage classes, copay types, contact types). It also has 10 plan-type concepts, each pairing the v3 ActCode with the lab plan-type code.
- [`insurance-card-view-v1`](https://lab.smarthealth.cards/packs/inspector/#insurance-card/insurance-card-view-v1): profile rules in two sets:
  - Bundles that declare `shc2-insurance-card-bundle`: `type` is `collection`, and `meta.profile` is filled in. For Patient, Organization and Coverage, the view fills in both profiles and copies `meta.lastUpdated` from the Patient. It fills the member-ID identifier type and system, Coverage `assigner`, Organization payer type and `active`, and the group/plan/RxBIN/PCN class types. Coverage `status`, `payor`, `subscriber`, `beneficiary` and `self` relationship are filled in too. InsurancePlan name, type and period are copied from the Coverage.
  - Any other Bundle: Coverage status and beneficiary, Organization `active` and RelatedPerson patient, with no profile URLs.

The full list, including shared pieces, is under [What's in this Pack](https://lab.smarthealth.cards/codecs/insurance-card/#contents).

## FHIR mapping

The sample cards in [`examples/`](examples/) are closed `collection` Bundles that use `fullUrl` `resource:N`:

| Entries | Resource | Notes |
|---|---|---|
| `resource:0` | Patient | member ID (`v2-0203#MB`), name, birth date, optional PCP reference |
| `resource:1` | Organization | payer: `organization-type#pay`, optional `payerid`, contacts |
| `resource:2` | Coverage | member ID, plan type, subscriber, period, classes, cost to beneficiary |
| next, optional | RelatedPerson | subscriber, when it isn't the patient |
| next, optional | Practitioner | primary care provider |
| next, optional | InsurancePlan | the same cost rows as a benefit summary |

- **Coverage plan type**: coded twice, as v3 ActCode and the lab plan-type code (for example `PPO` + `ppo`, `HIP` + `hdhp`, `MCPOL` + `medicare-advantage`).
- **Coverage classes**: `group` and `plan`, plus `rxbin`, `rxpcn`, `rxgroup` and `rxid` when present.
- **Card note**: carried in `C4DIC-AdditionalCardInformation-extension`.
- **Cost rows**: pair a CARIN or HL7 copay type with a lab benefit type (for example `gpvisit` + `pcp`). The amount is a plain USD `valueMoney`, or a `C4DIC-BeneficiaryCostString-extension` string such as "20% after deductible".
- **Organization contacts**: member services `PATINF`, provider, pharmacy, behavioral health, nurse line (`virtual`) and claims address (`PAYOR`).
- **InsurancePlan**: puts deductibles and out-of-pocket maximums in `generalCost`, and the other rows in `specificCost`, grouped `medical` / `pharmacy` / `other`.

These are the only two extensions allowed. No resource is derived by the Pack.

## Compose: fitting and trimming

Compose offers this Pack when a pasted Bundle has a usable Coverage: status active, draft or cancelled, with a start date and a payer. The Coverage's beneficiary must be a named Patient with a birth date. CARIN profiles, Coverage classes, cost rows or an InsurancePlan raise the match.

[`from-bundle.ts`](from-bundle.ts) rebuilds the Bundle as a closed `shc2-insurance-card-bundle` collection:

- It orders the entries Patient, Organization, Coverage, then optional subscriber, PCP and InsurancePlan, renumbers them `resource:N`, and stamps both profile sets.
- It requires a member ID and the group and plan classes. RxBIN must be 6 digits, and Rx classes are kept only when both RxBIN and PCN are present.
- It keeps up to 16 cost rows and builds the InsurancePlan from them.
- It maps payer contacts by purpose.
- It caps text lengths; for example, the card note is capped at 200 bytes.
- If a second Patient is only the subscriber, it becomes a RelatedPerson.

Patient telecom, `Coverage.dependent`, unknown contact purposes or classes, other Coverage extensions (such as card issue date or logo), extra Coverages or Organizations, and truncated text are listed as unmapped. Resource ids, `meta` and the Bundle type are listed as ignored. A Bundle that declares `shc2-insurance-card-bundle` is checked strictly and fails if anything would be unmapped.

There is no `budget.ts`, so Compose has no trimming steps for this Pack.

## Files

- [`examples/`](examples/): sample card contents, including a CARIN sample with a link to the full digital card.
- [`profiles/`](profiles/): FSH profiles, compiled StructureDefinitions and validation fixtures.
- [`from-bundle.ts`](from-bundle.ts), [`from-bundle.test.ts`](from-bundle.test.ts): projection of pasted insurance Bundles for Compose, and its tests.
