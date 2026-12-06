# `insurance-card` Closed FHIR R4 Profiles

Closed derivative FHIR R4 profiles for `insurance-card`, authored in FHIR Shorthand (FSH) and derived directly from **CARIN Digital Insurance Card STU1.1 (`hl7.fhir.us.insurance-card#1.1.0`)**.

## Profile Inventory

| Profile ID | Parent | Role |
|---|---|---|
| `shc2-insurance-card-bundle` | `Bundle` | Closed `collection` Bundle (`3..6` entries) with closed profile slicing & invariants |
| `shc2-insurance-card-patient` | `C4DIC-Patient` | Member Number (`v2-0203#MB`), `family`/`given`, `birthDate`, optional `gender` & `generalPractitioner` |
| `shc2-insurance-card-organization` | `C4DIC-Organization` | Payer name, optional `C4DICIdentifierType#payerid`, C4DIC `contact[]` phones, portal URL & claims billing address |
| `shc2-insurance-card-coverage` | `C4DIC-Coverage` | Required `identifier:memberid`, `status` (`active\|cancelled\|draft`), `type`, `subscriber`, `relationship`, `period`, `payor`, closed `class[]` slices (`group`, `plan`, `rxbin`+PBM, `rxpcn`, `rxgroup`, `rxid`), optional `C4DIC-AdditionalCardInformation-extension`, and C4DIC `costToBeneficiary` |
| `shc2-insurance-card-subscriber` | `RelatedPerson` | Optional non-self policy subscriber display name referenced by `Coverage.subscriber` |
| `shc2-insurance-card-pcp` | `Practitioner` | Optional assigned Primary Care Provider (PCP) name and/or work phone referenced by `Patient.generalPractitioner` |
| `shc2-insurance-card-plan` | `InsurancePlan` | Optional SBC benefit cost-sharing schedule (`generalCost` plan limits + `specificCost` medical/pharmacy/other tiers), paired 1-to-1 with `Coverage.costToBeneficiary` |

Zero custom extensions are defined or permitted anywhere in the Bundle: only official C4DIC `C4DIC-AdditionalCardInformation-extension` and `C4DIC-BeneficiaryCostString-extension` are allowed.

## Validation Commands

- Fast CI conformance check (no Java/SUSHI required):
  ```bash
  bun test codecs/insurance-card/profiles/profiles.test.ts
  ```
- Full 5-stage SUSHI + HL7 FHIR Validator check (offline & online `tx.fhir.org`):
  ```bash
  FHIR_VALIDATOR_JAR=/path/to/validator_cli.jar bun tools/check-profiles.ts insurance-card --compile --tx online
  ```
- Regenerate fixtures and showcase examples:
  ```bash
  bun codecs/insurance-card/profiles/gen-fixtures.ts
  ```
