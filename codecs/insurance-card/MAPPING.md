# `insurance-card` FHIR R4 Mapping

> Standing: Normative · FHIR mapping

This document specifies the deterministic FHIR R4 output emitted by `insurance-card`'s `shc_decode` (source: `rust/core/src/bundle.rs`, `model.rs`).

## 1. Output Contract

- When `shlink` is omitted, `shc_decode` emits a bare, minified UTF-8 JSON FHIR R4 `Bundle` (`resourceType: "Bundle"`, `type: "collection"`) with fixed key order and zero floating-point formatting.
- When `shlink` is present, `shc_decode` emits a card contents object `{"bundle": <Bundle>, "shlink": <ShLink>}` conforming to CODEC-ABI v0.2.
- Every Bundle entry uses sequential `fullUrl: "resource:N"` (`N = 0, 1, 2[, 3]`), and every internal reference uses `"resource:N"`.

## 2. Bundle Entries

| `fullUrl` | Resource | `id` | Presence |
|---|---|---|---|
| `resource:0` | `Patient` (`C4DIC-Patient`) | `"0"` | Always |
| `resource:1` | `Organization` (`C4DIC-Organization`) | `"1"` | Always |
| `resource:2` | `Coverage` (`C4DIC-Coverage`) | `"2"` | Always |
| `resource:3` | `InsurancePlan` (SBC summary) | `"3"` | Only when `costSharing` includes any deductible, out-of-pocket max, tiered Rx, inpatient, preventive, mental-health, custom `CodeableConcept` benefit, or non-in-network entry |

### 2.1 `Patient` (`resource:0`)

- `resourceType`: `"Patient"`, `id`: `"0"`
- `meta.profile`: `["http://hl7.org/fhir/us/insurance-card/StructureDefinition/C4DIC-Patient"]`
- `identifier`: `[{"type":{"coding":[{"system":"http://terminology.hl7.org/CodeSystem/v2-0203","code":"MB","display":"Member Number"}]},"value": member.memberId}]`
- `name`: `[{"family": member.family, "given": member.given}]`
- Optional `gender`: `"male"` | `"female"` | `"other"` | `"unknown"`
- `birthDate`: `member.birthDate` (`"YYYY-MM-DD"`)

### 2.2 `Organization` (`resource:1`)

- `resourceType`: `"Organization"`, `id`: `"1"`
- `meta.profile`: `["http://hl7.org/fhir/us/insurance-card/StructureDefinition/C4DIC-Organization"]`
- Optional `identifier` (when `payerId` is present):
  `[{"type":{"coding":[{"system":"http://hl7.org/fhir/us/insurance-card/CodeSystem/C4DICIdentifierType","code":"payerid","display":"Payer ID"}]},"value": payerId}]`
- `active`: `true`
- `type`: `[{"coding":[{"system":"http://terminology.hl7.org/CodeSystem/organization-type","code":"pay","display":"Payer"}]}]`
- `name`: `payerName`
- Optional `telecom[]` (when any phone or `payerWebsite` is present in `contacts`):
  Each item has `extension: [{"url":"https://lab.smarthealth.cards/StructureDefinition/insurance-contact-role","valueCode":"<role>"}]`, `system: "phone"` (or `"url"` for `payer-website`), `value`, and `use: "work"`. Roles emitted in fixed order: `member-services`, `provider-services`, `pharmacy-help`, `behavioral-health`, `nurse-line`, `payer-website`.
- Optional `address` (when `contacts.claimsAddress` is present):
  `[{"use":"billing","text": contacts.claimsAddress}]`

### 2.3 `Coverage` (`resource:2`)

- `resourceType`: `"Coverage"`, `id`: `"2"`
- `meta.profile`: `["http://hl7.org/fhir/us/insurance-card/StructureDefinition/C4DIC-Coverage"]`
- Optional `extension[]` (emitted in fixed order when present):
  - `member.subscriberName`: `https://lab.smarthealth.cards/StructureDefinition/insurance-subscriber-name` (`valueString`)
  - `pharmacy.pbmName`: `https://lab.smarthealth.cards/StructureDefinition/insurance-pbm-name` (`valueString`)
  - `pcpName` and/or `pcpPhone`: `https://lab.smarthealth.cards/StructureDefinition/insurance-pcp` (complex extension with sub-extensions `"name"` and/or `"phone"`)
  - `cardNote`: `https://lab.smarthealth.cards/StructureDefinition/insurance-card-note` (`valueString`)
- `status`: `"active"`, `"cancelled"`, `"draft"`, or `"entered-in-error"` (all 4 FHIR R4 `fm-status` codes)
- `type`: for built-in `PlanType` slugs, a `CodeableConcept` with two codings (`http://terminology.hl7.org/CodeSystem/v3-ActCode` + `https://lab.smarthealth.cards/CodeSystem/insurance-plan-type`) and display `text`:
  - `ppo` → `PPO`, `hmo` → `HMO`, `epo` → `EHCPOL`, `pos` → `POS`, `hdhp` → `HIP`, `medicare-advantage` → `MCPOL`, `medicaid` → `SUBSIDIZ`, `tricare` → `MILITARY`, `dental` → `DENTAL`, `vision` → `VISIONPOL`
  - For a custom `CodeableConcept` escape, emitted verbatim with zero synthetic URIs.
- `subscriberId`: `member.subscriberId`
- `beneficiary`: `{"reference":"resource:0"}`
- `relationship`: for built-in `SubscriberRelationship` slugs, `{"coding":[{"system":"http://terminology.hl7.org/CodeSystem/subscriber-relationship","code":"<self|spouse|child|parent|common|injured|other>","display":"<Self|Spouse|Child|Parent|Common Law Spouse|Injured Party|Other>"}]}`; for a custom `CodeableConcept` escape, emitted verbatim with zero synthetic URIs.
- `period`: `{"start": effectiveStart[, "end": effectiveEnd]}`
- `payor`: `[{"reference":"resource:1"}]`
- `class[]` (`http://terminology.hl7.org/CodeSystem/coverage-class`):
  - `group`: `value: groupNumber` (plus optional `name: groupName`)
  - `plan`: `value: planName`
  - When `pharmacy` is present: `rxbin` (`6`-digit string), `rxpcn`, `rxgroup`, and optional `rxid`
- Optional `costToBeneficiary[]` (when `costSharing` is non-empty, in canonical ascending `(benefit, network)` order):
  - `extension`: `insurance-cost-network` (`valueCode`: `"in-network"` | `"out-of-network"` | `"other"`), `insurance-cost-kind` (`valueCode`), and optional `insurance-cost-note` (`valueString`)
  - `type`: for built-in `BenefitType` slugs, a `CodeableConcept` with standard `http://terminology.hl7.org/CodeSystem/coverage-copay-type` coding (where defined: `gpvisit`, `spvisit`, `urgentcare`, `emergency`, `inpthosp`, `deductible`, `maxoutofpocket`) plus `https://lab.smarthealth.cards/CodeSystem/insurance-benefit-type` coding and `text`; for a custom `CodeableConcept` escape, emitted verbatim with zero synthetic URIs.
  - Value choice:
    - `copay-cents`: `valueMoney: {"value": <exact USD decimal, trailing fractional zeros stripped>, "currency": "USD"}`
    - `amount-dollars`: `valueMoney: {"value": <integer USD>, "currency": "USD"}`
    - `no-charge`: `valueMoney: {"value": 0, "currency": "USD"}`
    - `coinsurance-pct` / `deductible-then-coinsurance`: `valueQuantity: {"value": <0..100>, "unit": "%", "system": "http://unitsofmeasure.org", "code": "%"}`

### 2.4 `InsurancePlan` (`resource:3`, optional SBC summary)

Emitted only when at least one `costSharing` entry has `benefit` in `{inpatient, generic-rx, preferred-rx, specialty-rx, preventive, mental-health, deductible-ind, deductible-fam, oop-max-ind, oop-max-fam}`, uses a custom `CodeableConcept` benefit, or has `network != "in-network"` (`"out-of-network"` or `"other"`):

- `resourceType`: `"InsurancePlan"`, `id`: `"3"`
- `status`: `"active"` (when `status == "active"`), `"draft"` (when `status == "draft"`), or `"retired"` (when `status == "cancelled"` or `"entered-in-error"`), conforming to FHIR R4 `publication-status`
- `type`: `[<planType CodeableConcept>]`
- `name`: `planName`
- `period`: `{"start": effectiveStart[, "end": effectiveEnd]}`
- `ownedBy`: `{"reference":"resource:1"}`
- `plan`: single-element array with `identifier: [{"value": groupNumber}]`, `type: <planType CodeableConcept>`, optional `generalCost[]` (for `deductible-ind`, `deductible-fam`, `oop-max-ind`, `oop-max-fam`), and optional `specificCost[]` grouped into `"medical"`, `"pharmacy"`, and/or `"other"` (custom `CodeableConcept` benefits) categories (`https://lab.smarthealth.cards/CodeSystem/insurance-benefit-category`) with `applicability` (`http://terminology.hl7.org/CodeSystem/applicability`: `"in-network"`, `"out-of-network"`, `"other"`) and `value` (`Quantity` in `urn:iso:std:iso:4217#USD` or `http://unitsofmeasure.org#%`).

## 3. Terminology Bindings

| System | URI | Usage |
|---|---|---|
| CARIN C4DIC Profiles | `http://hl7.org/fhir/us/insurance-card/StructureDefinition/C4DIC-{Patient,Organization,Coverage}` | `meta.profile` |
| CARIN Identifier Type | `http://hl7.org/fhir/us/insurance-card/CodeSystem/C4DICIdentifierType` | `payerid` |
| HL7 v2-0203 | `http://terminology.hl7.org/CodeSystem/v2-0203` | `MB` (*Member Number*) |
| Organization Type | `http://terminology.hl7.org/CodeSystem/organization-type` | `pay` (*Payer*) |
| HL7 v3-ActCode | `http://terminology.hl7.org/CodeSystem/v3-ActCode` | `Coverage.type` / `InsurancePlan.type` |
| Subscriber Relationship | `http://terminology.hl7.org/CodeSystem/subscriber-relationship` | `self`, `spouse`, `child`, `parent`, `common`, `injured`, `other` |
| Coverage Class | `http://terminology.hl7.org/CodeSystem/coverage-class` | `group`, `plan`, `rxbin`, `rxpcn`, `rxgroup`, `rxid` |
| Coverage Copay Type | `http://terminology.hl7.org/CodeSystem/coverage-copay-type` | `gpvisit`, `spvisit`, `urgentcare`, `emergency`, `inpthosp`, `deductible`, `maxoutofpocket` |
| Applicability | `http://terminology.hl7.org/CodeSystem/applicability` | `in-network`, `out-of-network`, `other` |
| ISO 4217 | `urn:iso:std:iso:4217` | `USD` |
| UCUM | `http://unitsofmeasure.org` | `%` |
| SHC2 Insurance Plan Type | `https://lab.smarthealth.cards/CodeSystem/insurance-plan-type` | Exact `PlanType` slugs |
| SHC2 Insurance Benefit Type | `https://lab.smarthealth.cards/CodeSystem/insurance-benefit-type` | Exact `BenefitType` slugs |
| SHC2 Insurance Benefit Category | `https://lab.smarthealth.cards/CodeSystem/insurance-benefit-category` | `medical`, `pharmacy`, `other` |
| SHC2 Insurance Cost Kind | `https://lab.smarthealth.cards/CodeSystem/insurance-cost-kind` | Exact `CostSharingKind` slugs |

## 4. Derived-Artifact Provenance

`insurance-card` emits only direct structured coverage, payer, member, and benefit cost-sharing resources; it does not synthesize derived clinical judgments or `codec-derived` tags.
