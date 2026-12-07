# `insurance-card` FHIR R4 Mapping

> Standing: Normative · FHIR mapping

This document specifies the closed FHIR R4 card-contents contract accepted by `shc_encode` and emitted deterministically by `shc_decode` for `insurance-card` (source: `rust/core/src/bundle.rs`, `json.rs`, `model.rs`, and compiled FSH profiles in [`profiles/`](./profiles/)).

## 1. Envelope Contract

- `shc_decode` ALWAYS emits canonical minified UTF-8 JSON card contents `{"bundle":<Bundle>}` (or `{"bundle":<Bundle>,"shlink":<ShLink>}` when an embedded SMART Health Link is present) with fixed key order and zero floating-point formatting.
- `shc_encode` accepts ONLY closed `{ "bundle": Shc2InsuranceCardBundle, "shlink"?: ShlInput }` envelopes conforming to [`shc2-insurance-card-bundle`](./profiles/input/fsh/bundle.fsh), and satisfies `shc_encode(shc_decode(wire)) === wire` bit-for-bit.
- Every decoded Bundle entry uses sequential `fullUrl: "resource:N"` (`N = 0, 1, 2, ...`), and every internal reference uses `"resource:N"`. On `shc_encode`, any unique `fullUrl` (`resource:N`, `urn:uuid:...`, `https://...`) and `fullUrl` or `ResourceType/id` internal references are accepted in any entry order.
- **Zero custom extensions:** Only two official CARIN Digital Insurance Card STU1.1 (`hl7.fhir.us.insurance-card#1.1.0`) extensions are permitted anywhere in the Bundle: `C4DIC-AdditionalCardInformation-extension` and `C4DIC-BeneficiaryCostString-extension`.

## 2. Bundle Entries (`Shc2InsuranceCardBundle`)

`Bundle.type = "collection"`, `Bundle.meta.profile = ["https://lab.smarthealth.cards/StructureDefinition/shc2-insurance-card-bundle"]`, optional `Bundle.identifier`, optional `Bundle.timestamp` (FHIR `instant`):

| Canonical Order | Resource | Closed Profile | Parent | Presence |
|---|---|---|---|---|
| `resource:0` | `Patient` | `shc2-insurance-card-patient` | `C4DIC-Patient` | `1..1` |
| `resource:1` | `Organization` | `shc2-insurance-card-organization` | `C4DIC-Organization` | `1..1` |
| `resource:2` | `Coverage` | `shc2-insurance-card-coverage` | `C4DIC-Coverage` | `1..1` |
| Next `resource:N` | `RelatedPerson` | `shc2-insurance-card-subscriber` | `RelatedPerson` | `0..1` (non-self policy subscriber) |
| Next `resource:N` | `Practitioner` | `shc2-insurance-card-pcp` | `Practitioner` | `0..1` (assigned PCP) |
| Next `resource:N` | `InsurancePlan` | `shc2-insurance-card-plan` | `InsurancePlan` | `0..1` (iff `Coverage.costToBeneficiary` is present) |

### 2.1 `Patient` (`shc2-insurance-card-patient` / `C4DIC-Patient`)

- `meta.lastUpdated`: uniform card `instant` (defaults to `<effectiveStart>T00:00:00Z`)
- `meta.profile`: `["https://lab.smarthealth.cards/StructureDefinition/shc2-insurance-card-patient", "http://hl7.org/fhir/us/insurance-card/StructureDefinition/C4DIC-Patient"]`
- `identifier`: `[{"type":{"coding":[{"system":"http://terminology.hl7.org/CodeSystem/v2-0203","code":"MB","display":"Member Number"}]},"system":<memberIdSystem>,"value":<memberId>}]`
- `name`: `[{"family":..., "given":[1..4]}]`
- Optional `gender`: `"male"` | `"female"` | `"other"` | `"unknown"`
- `birthDate`: `"YYYY-MM-DD"` (`1900-01-01..=2155-12-31`)
- Optional `generalPractitioner`: `[{"reference": <Practitioner>}]` when an assigned PCP is present

### 2.2 `Organization` (`shc2-insurance-card-organization` / `C4DIC-Organization`)

- `meta.lastUpdated`: uniform card `instant`
- `meta.profile`: `["https://lab.smarthealth.cards/StructureDefinition/shc2-insurance-card-organization", "http://hl7.org/fhir/us/insurance-card/StructureDefinition/C4DIC-Organization"]`
- Optional `identifier` (`payerid` slice): `[{"type":{"coding":[{"system":"http://hl7.org/fhir/us/insurance-card/CodeSystem/C4DICIdentifierType","code":"payerid","display":"Payer ID"}]},"value":<payerId>}]`
- `active`: `true`
- `type`: `[{"coding":[{"system":"http://terminology.hl7.org/CodeSystem/organization-type","code":"pay","display":"Payer"}]}]`
- `name`: payer display name
- Optional `contact[]` (`1..=6` official C4DIC contact slots in canonical order):
  - `contactentity-type#PATINF` (*Patient*): Member Services `phone` and/or Member Portal `url` (`use: "work"`)
  - `C4DICExtendedContactTypeCS#provider` (*Provider Service*): Provider Services `phone`
  - `C4DICExtendedContactTypeCS#pharma` (*Pharmacists*): Pharmacy Help Desk `phone`
  - `shc2-insurance-contact-purpose#behavioral-health` (*Behavioral Health*): Behavioral Health `phone`
  - `C4DICExtendedContactTypeCS#virtual` (*Virtual Care Services*): 24/7 Nurse Line / Virtual Care `phone`
  - `contactentity-type#PAYOR` (*Payor*): Claims billing `address` (`{"use":"billing","type":"postal","text":...}`)

### 2.3 `Coverage` (`shc2-insurance-card-coverage` / `C4DIC-Coverage`)

- `meta.lastUpdated`: uniform card `instant`
- `meta.profile`: `["https://lab.smarthealth.cards/StructureDefinition/shc2-insurance-card-coverage", "http://hl7.org/fhir/us/insurance-card/StructureDefinition/C4DIC-Coverage"]`
- Optional `extension`: official C4DIC `C4DIC-AdditionalCardInformation-extension` (`valueAnnotation.text`) for card note
- `identifier` (`memberid` slice, required by `C4DIC-Coverage`): `v2-0203#MB`, `system` (`https://lab.smarthealth.cards/sid/member-id` default or custom URI), `value` (matches `Patient.identifier[0].value`), `assigner` (`Reference(Organization)`)
- `status`: `"active"`, `"cancelled"`, or `"draft"` (`"entered-in-error"` forbidden)
- `type`: for built-in plan types, dual coding (`v3-ActCode` + `shc2-insurance-plan-type`) with display `text`:
  - `ppo` → `PPO`, `hmo` → `HMO`, `epo` → `EHCPOL`, `pos` → `POS`, `hdhp` → `HIP`, `medicare-advantage` → `MCPOL`, `medicaid` → `SUBSIDIZ`, `tricare` → `MILITARY`, `dental` → `DENTAL`, `vision` → `VISPOL`
  - Custom `CodeableConcept` escapes are preserved verbatim with zero synthetic URIs.
- `subscriber`: references `RelatedPerson` when a non-self subscriber name is present, otherwise `Patient`
- `subscriberId`: policy subscriber ID
- `beneficiary`: references `Patient`
- `relationship`: FHIR R4 required `subscriber-relationship` coding (`self`, `spouse`, `child`, `parent`, `common`, `injured`, `other`)
- `period`: `{"start": YYYY-MM-DD[, "end": YYYY-MM-DD]}`
- `payor`: `[Reference(Organization)]`
- `class[]` (closed C4DIC slices in `http://terminology.hl7.org/CodeSystem/coverage-class`):
  - `group` (`1..1`): `value = groupNumber`, optional `name = groupName`
  - `plan` (`1..1`): `value = planName`
  - Optional pharmacy routing set: `rxbin` (`6`-digit string, optional `name = pbmName`), `rxpcn`, optional `rxgroup`, and optional `rxid`
- Optional `costToBeneficiary[]` (`1..=16`, paired 1-to-1 with `InsurancePlan`):
  - `type`: official `C4DICCopayTypeVS` coding (`coverage-copay-type` `gpvisit`/`spvisit`/`urgentcare`/`emergency`/`inpthosp`/`deductible`/`maxoutofpocket`, DaVinci `usdf-DrugTierCS-TEMPORARY-TRIAL-USE` `generic`/`preferred-brand`/`specialty`, `C4DICExtendedCopayTypeCS` `IndInDed`/`IndOutDed`/`FamInDed`/`FamOutDed`/`IndInMax`/`IndOutMax`/`FamInMax`/`FamOutMax`) paired with `shc2-insurance-benefit-type`, or custom `CodeableConcept` escape verbatim (including `C4DICExtendedCopayTypeCS` pharmacy deductible/OOP-max codes `FamRxInDed`/`FamRxOutDed`/`FamRxInMax`/`FamRxOutMax`/`IndRxInDed`/`IndRxOutDed`/`IndRxInMax`/`IndRxOutMax` and `rx`)
  - `valueMoney` (satisfies C4DIC `ValueMoney-details-or-extension`):
    - Exact decimal USD `{"value": <decimal>, "currency": "USD"}` for unannotated `copay` / `amount` entries
    - Official `C4DIC-BeneficiaryCostString-extension` (`valueString`) for `coinsurance`, `deductible-then-coinsurance`, `no-charge`, annotated entries (e.g., `"$250 copay; Waived if admitted"`, `"20% after deductible"`, `"$0 (No charge)"`), or free-text `text` entries (e.g., `"DED THEN $10/$40/$70/25%"`, `"N/A"`)

### 2.4 `RelatedPerson` (`shc2-insurance-card-subscriber`, optional)

Emitted when a distinct policy subscriber display name is present: `patient` → `Patient`, `name: [{"text": <subscriberName>}]`.

### 2.5 `Practitioner` (`shc2-insurance-card-pcp`, optional)

Emitted when an assigned Primary Care Provider name and/or phone is present: optional `name: [{"text": <pcpName>}]`, optional `telecom: [{"system":"phone","value":<pcpPhone>,"use":"work"}]`, referenced by `Patient.generalPractitioner[0]`.

### 2.6 `InsurancePlan` (`shc2-insurance-card-plan`, optional SBC summary)

Present if and only if `Coverage.costToBeneficiary` is present:

- `status`: `"active"` (`active`), `"draft"` (`draft`), or `"retired"` (`cancelled`)
- `type`: `[<Coverage.type>]`, `name`: `planName`, `period`: `<Coverage.period>`, `ownedBy`: `Reference(Organization)`
- `plan[0]`: `identifier: [{"value": groupNumber}]`, `type: <Coverage.type>`, optional `generalCost[]` (annual deductibles & OOP maximums with exact USD `Money` and network/note `comment`), and optional `specificCost[]` grouped into `medical`, `pharmacy`, and `other` categories (`shc2-insurance-benefit-category`) with `cost.type` (`shc2-insurance-cost-kind`: `copay | coinsurance | amount | no-charge | deductible-then-coinsurance | text`), `applicability` (`http://terminology.hl7.org/CodeSystem/applicability`), optional `qualifiers: [{"text": note}]` (required for `text`), and `value` (`Quantity` in `urn:iso:std:iso:4217#USD` or `http://unitsofmeasure.org#%`, omitted for `text`).

## 3. Terminology Bindings

| System | URI | Usage |
|---|---|---|
| CARIN C4DIC Profiles | `http://hl7.org/fhir/us/insurance-card/StructureDefinition/C4DIC-{Patient,Organization,Coverage}` | Base IG `meta.profile` |
| SHC2 Closed Profiles | `https://lab.smarthealth.cards/StructureDefinition/shc2-insurance-card-*` | Closed derivative `meta.profile` |
| C4DIC Extensions | `http://hl7.org/fhir/us/insurance-card/StructureDefinition/C4DIC-{AdditionalCardInformation,BeneficiaryCostString}-extension` | Card note & cost string |
| CARIN Identifier Type | `http://hl7.org/fhir/us/insurance-card/CodeSystem/C4DICIdentifierType` | `payerid` |
| CARIN Contact Type | `http://hl7.org/fhir/us/insurance-card/CodeSystem/C4DICExtendedContactTypeCS` | `provider`, `pharma`, `virtual` |
| CARIN Copay Type | `http://hl7.org/fhir/us/insurance-card/CodeSystem/C4DICExtendedCopayTypeCS` | `IndInDed`, `IndOutDed`, `FamInDed`, `FamOutDed`, `IndInMax`, `IndOutMax`, `FamInMax`, `FamOutMax`, plus pharmacy deductible/OOP-max (`FamRxInDed`, `FamRxOutDed`, `FamRxInMax`, `FamRxOutMax`, `IndRxInDed`, `IndRxOutDed`, `IndRxInMax`, `IndRxOutMax`) & `rx` via custom escape |
| DaVinci Drug Tier | `http://hl7.org/fhir/us/davinci-drug-formulary/CodeSystem/usdf-DrugTierCS-TEMPORARY-TRIAL-USE` | `generic`, `preferred-brand`, `specialty` |
| HL7 Contact Entity | `http://terminology.hl7.org/CodeSystem/contactentity-type` | `PATINF`, `PAYOR` |
| HL7 v2-0203 | `http://terminology.hl7.org/CodeSystem/v2-0203` | `MB` (*Member Number*) |
| Organization Type | `http://terminology.hl7.org/CodeSystem/organization-type` | `pay` (*Payer*) |
| HL7 v3-ActCode | `http://terminology.hl7.org/CodeSystem/v3-ActCode` | `PPO`, `HMO`, `EHCPOL`, `POS`, `HIP`, `MCPOL`, `SUBSIDIZ`, `MILITARY`, `DENTAL`, `VISPOL` |
| Subscriber Relationship | `http://terminology.hl7.org/CodeSystem/subscriber-relationship` | `self`, `spouse`, `child`, `parent`, `common`, `injured`, `other` |
| Coverage Class | `http://terminology.hl7.org/CodeSystem/coverage-class` | `group`, `plan`, `rxbin`, `rxpcn`, `rxgroup`, `rxid` |
| Coverage Copay Type | `http://terminology.hl7.org/CodeSystem/coverage-copay-type` | `gpvisit`, `spvisit`, `urgentcare`, `emergency`, `inpthosp`, `deductible`, `maxoutofpocket` |
| Applicability | `http://terminology.hl7.org/CodeSystem/applicability` | `in-network`, `out-of-network`, `other` |
| ISO 4217 / UCUM | `urn:iso:std:iso:4217` (`USD`), `http://unitsofmeasure.org` (`%`) | Cost-sharing units |
| SHC2 Local CodeSystems | `https://lab.smarthealth.cards/CodeSystem/shc2-insurance-{plan-type,benefit-type,benefit-category,cost-kind,contact-purpose}` | Compiled in `profiles/fsh-generated/resources/` |

## 4. Derived-Artifact Provenance

`insurance-card` emits only direct structured coverage, payer, member, subscriber, PCP, and benefit cost-sharing resources; it does not synthesize derived clinical judgments or `codec-derived` tags.
