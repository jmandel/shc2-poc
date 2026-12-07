// Reusable aliases, CodeSystems, closed datatype profiles, ValueSets, and RuleSets
// for SHC2 Digital Health Insurance Card Closed Profiles (`insurance-card`).

Alias: $C4DIC-Patient         = http://hl7.org/fhir/us/insurance-card/StructureDefinition/C4DIC-Patient
Alias: $C4DIC-Organization    = http://hl7.org/fhir/us/insurance-card/StructureDefinition/C4DIC-Organization
Alias: $C4DIC-Coverage        = http://hl7.org/fhir/us/insurance-card/StructureDefinition/C4DIC-Coverage
Alias: $C4DIC-AddlCardInfo    = http://hl7.org/fhir/us/insurance-card/StructureDefinition/C4DIC-AdditionalCardInformation-extension
Alias: $C4DIC-CostString      = http://hl7.org/fhir/us/insurance-card/StructureDefinition/C4DIC-BeneficiaryCostString-extension
Alias: $C4DIC-IdType          = http://hl7.org/fhir/us/insurance-card/CodeSystem/C4DICIdentifierType
Alias: $C4DIC-ContactType     = http://hl7.org/fhir/us/insurance-card/CodeSystem/C4DICExtendedContactTypeCS
Alias: $C4DIC-CopayType       = http://hl7.org/fhir/us/insurance-card/CodeSystem/C4DICExtendedCopayTypeCS
Alias: $C4DIC-ClassCS         = http://hl7.org/fhir/us/insurance-card/CodeSystem/C4DICExtendedCoverageClassCS

Alias: $V2-0203               = http://terminology.hl7.org/CodeSystem/v2-0203
Alias: $ORG-TYPE              = http://terminology.hl7.org/CodeSystem/organization-type
Alias: $V3-ACT                = http://terminology.hl7.org/CodeSystem/v3-ActCode
Alias: $SUB-REL               = http://terminology.hl7.org/CodeSystem/subscriber-relationship
Alias: $COV-CLASS             = http://terminology.hl7.org/CodeSystem/coverage-class
Alias: $COPAY-TYPE            = http://terminology.hl7.org/CodeSystem/coverage-copay-type
Alias: $APPLICABILITY         = http://terminology.hl7.org/CodeSystem/applicability
Alias: $CONTACT-ENTITY        = http://terminology.hl7.org/CodeSystem/contactentity-type
Alias: $FM-STATUS             = http://hl7.org/fhir/fm-status
Alias: $PUB-STATUS            = http://hl7.org/fhir/publication-status
Alias: $UCUM                  = http://unitsofmeasure.org
Alias: $ISO-4217              = urn:iso:std:iso:4217

// ---------------------------------------------------------------------------
// Local SHC2 Insurance Card CodeSystems
// ---------------------------------------------------------------------------
CodeSystem: Shc2InsurancePlanTypeCS
Id: shc2-insurance-plan-type
Title: "SHC2 Insurance Plan Type CodeSystem"
Description: "Built-in insurance plan type codes emitted alongside HL7 v3-ActCode on Coverage.type and InsurancePlan.type."
* ^experimental = false
* ^caseSensitive = true
* ^content = #complete
* #ppo "PPO" "Preferred Provider Organization"
* #hmo "HMO" "Health Maintenance Organization"
* #epo "EPO" "Exclusive Provider Organization"
* #pos "POS" "Point of Service"
* #hdhp "HDHP" "High-Deductible Health Plan"
* #medicare-advantage "Medicare Advantage" "Medicare Advantage (Part C)"
* #medicaid "Medicaid" "Medicaid managed care or fee-for-service"
* #tricare "TRICARE" "TRICARE military health program"
* #dental "Dental" "Dental coverage plan"
* #vision "Vision" "Vision coverage plan"

CodeSystem: Shc2InsuranceBenefitTypeCS
Id: shc2-insurance-benefit-type
Title: "SHC2 Insurance Benefit Type CodeSystem"
Description: "Built-in health insurance benefit and plan-limit codes for compact digital insurance card cost-sharing schedules."
* ^experimental = false
* ^caseSensitive = true
* ^content = #complete
* #pcp "Primary Care Visit" "Primary care office visit"
* #specialist "Specialist Visit" "Specialist office visit"
* #urgent-care "Urgent Care" "Urgent care center visit"
* #er "Emergency Room" "Emergency department visit"
* #inpatient "Inpatient Hospital" "Inpatient hospital admission"
* #generic-rx "Generic Rx" "Generic prescription drug tier"
* #preferred-rx "Preferred Brand Rx" "Preferred brand prescription drug tier"
* #specialty-rx "Specialty Rx" "Specialty prescription drug tier"
* #preventive "Preventive Care" "Preventive care services"
* #mental-health "Mental Health" "Mental health / behavioral health visit"
* #deductible-ind "Individual Deductible" "Annual individual deductible"
* #deductible-fam "Family Deductible" "Annual family deductible"
* #oop-max-ind "Individual Out-of-Pocket Maximum" "Annual individual out-of-pocket maximum"
* #oop-max-fam "Family Out-of-Pocket Maximum" "Annual family out-of-pocket maximum"

CodeSystem: Shc2InsuranceBenefitCategoryCS
Id: shc2-insurance-benefit-category
Title: "SHC2 Insurance Benefit Category CodeSystem"
Description: "Benefit grouping categories used in InsurancePlan.plan.specificCost.category."
* ^experimental = false
* ^caseSensitive = true
* ^content = #complete
* #medical "Medical" "Medical benefits"
* #pharmacy "Pharmacy" "Pharmacy benefits"
* #other "Other" "Other or custom coded benefits"

CodeSystem: Shc2InsuranceCostKindCS
Id: shc2-insurance-cost-kind
Title: "SHC2 Insurance Cost-Sharing Kind CodeSystem"
Description: "Cost-sharing valuation kinds used in InsurancePlan.plan.specificCost.benefit.cost.type."
* ^experimental = false
* ^caseSensitive = true
* ^content = #complete
* #copay "Copay" "Fixed USD copayment"
* #coinsurance "Coinsurance" "Percentage coinsurance"
* #amount "Amount" "Fixed USD amount or annual limit"
* #no-charge "No Charge" "Covered at $0 member cost"
* #deductible-then-coinsurance "Deductible then Coinsurance" "Percentage coinsurance after annual deductible"
* #text "Text" "Free-text beneficiary cost string (C4DIC-BeneficiaryCostString-extension)"

CodeSystem: Shc2InsuranceContactPurposeCS
Id: shc2-insurance-contact-purpose
Title: "SHC2 Insurance Contact Purpose CodeSystem"
Description: "Additional payer contact purpose codes not covered by C4DICContactTypeVS."
* ^experimental = false
* ^caseSensitive = true
* ^content = #complete
* #behavioral-health "Behavioral Health" "Behavioral health member services phone line"

// ---------------------------------------------------------------------------
// Closed ValueSets
// ---------------------------------------------------------------------------
ValueSet: Shc2InsuranceCoverageStatusVS
Id: shc2-insurance-coverage-status
Title: "SHC2 Insurance Card Coverage Status ValueSet"
Description: "Allowed Coverage.status codes (excludes entered-in-error)."
* ^experimental = false
* $FM-STATUS#active
* $FM-STATUS#cancelled
* $FM-STATUS#draft

ValueSet: Shc2InsurancePlanStatusVS
Id: shc2-insurance-plan-status
Title: "SHC2 Insurance Card Plan Status ValueSet"
Description: "Allowed InsurancePlan.status codes (active, draft, retired)."
* ^experimental = false
* $PUB-STATUS#active
* $PUB-STATUS#draft
* $PUB-STATUS#retired

ValueSet: Shc2InsuranceBenefitCategoryVS
Id: shc2-insurance-benefit-category-vs
Title: "SHC2 Insurance Benefit Category ValueSet"
Description: "Closed set of InsurancePlan.plan.specificCost.category codes."
* ^experimental = false
* include codes from system Shc2InsuranceBenefitCategoryCS

ValueSet: Shc2InsuranceCostKindVS
Id: shc2-insurance-cost-kind-vs
Title: "SHC2 Insurance Cost Kind ValueSet"
Description: "Closed set of InsurancePlan.plan.specificCost.benefit.cost.type codes."
* ^experimental = false
* include codes from system Shc2InsuranceCostKindCS

ValueSet: Shc2InsuranceContactPurposeVS
Id: shc2-insurance-contact-purpose-vs
Title: "SHC2 Insurance Organization Contact Purpose ValueSet"
Description: "Allowed Organization.contact.purpose codes combining C4DICContactTypeVS with behavioral-health."
* ^experimental = false
* $CONTACT-ENTITY#PATINF
* $CONTACT-ENTITY#PAYOR
* $C4DIC-ContactType#provider
* $C4DIC-ContactType#pharma
* $C4DIC-ContactType#virtual
* Shc2InsuranceContactPurposeCS#behavioral-health

// ---------------------------------------------------------------------------
// Closed Datatype Profiles
// ---------------------------------------------------------------------------
Invariant: shc2-ins-coding-nonempty
Description: "Coding must have at least one of system, code, or display"
Severity: #error
Expression: "system.exists() or code.exists() or display.exists()"

Profile: Shc2InsuranceCardCoding
Parent: Coding
Id: shc2-insurance-card-coding
Title: "SHC2 Insurance Card Closed Coding"
Description: "Closed Coding carrying only system, code, and display."
* obeys shc2-ins-coding-nonempty
* extension 0..0
* system 0..1
* system ^maxLength = 160
* version 0..0
* code 0..1
* code ^maxLength = 64
* display 0..1
* display ^maxLength = 128
* userSelected 0..0

Invariant: shc2-ins-cc-nonempty
Description: "CodeableConcept must have at least one coding or text"
Severity: #error
Expression: "coding.exists() or text.exists()"

Profile: Shc2InsuranceCardCodeableConcept
Parent: CodeableConcept
Id: shc2-insurance-card-codeable-concept
Title: "SHC2 Insurance Card Closed CodeableConcept"
Description: "Closed CodeableConcept carrying up to 4 Shc2InsuranceCardCoding entries and/or text."
* obeys shc2-ins-cc-nonempty
* extension 0..0
* coding 0..4
* coding only Shc2InsuranceCardCoding
* text 0..1
* text ^maxLength = 128

Profile: Shc2InsuranceCardIdentifier
Parent: Identifier
Id: shc2-insurance-card-identifier
Title: "SHC2 Insurance Card Closed Identifier"
Description: "Closed Identifier carrying optional system and required value."
* extension 0..0
* use 0..0
* type 0..0
* system 0..1
* system ^maxLength = 160
* value 1..1
* value ^maxLength = 128
* period 0..0
* assigner 0..0

Profile: Shc2InsuranceCardPeriod
Parent: Period
Id: shc2-insurance-card-period
Title: "SHC2 Insurance Card Closed Period"
Description: "Closed Period carrying required start date and optional end date."
* extension 0..0
* start 1..1
* end 0..1

Profile: Shc2InsuranceCardMoney
Parent: Money
Id: shc2-insurance-card-money
Title: "SHC2 Insurance Card Closed USD Money"
Description: "Closed Money carrying exact decimal USD value and fixed currency USD."
* extension 0..0
* value 1..1
* currency 1..1
* currency = #USD (exactly)

// ---------------------------------------------------------------------------
// RuleSets for Closing Resources
// ---------------------------------------------------------------------------
RuleSet: CloseC4dicDomainResource
* implicitRules 0..0
* language 0..0
* text 0..0
* contained 0..0
* modifierExtension 0..0
* meta 1..1
* meta.extension 0..0
* meta.versionId 0..0
* meta.lastUpdated 1..1
* meta.source 0..0
* meta.profile 1..2
* meta.security 0..0
* meta.tag 0..0

RuleSet: CloseBaseDomainResource
* implicitRules 0..0
* language 0..0
* text 0..0
* contained 0..0
* extension 0..0
* modifierExtension 0..0
* meta 0..1
* meta.extension 0..0
* meta.versionId 0..0
* meta.lastUpdated 0..0
* meta.source 0..0
* meta.profile 1..1
* meta.security 0..0
* meta.tag 0..0
