// Closed resource profiles for `insurance-card`, deriving directly from
// CARIN Digital Insurance Card STU1.1 (`hl7.fhir.us.insurance-card#1.1.0`):
// C4DIC-Patient, C4DIC-Organization, C4DIC-Coverage, plus closed R4
// RelatedPerson (non-self subscriber), Practitioner (PCP), and InsurancePlan (SBC).

// ---------------------------------------------------------------------------
// 1. Patient (derived from C4DIC-Patient)
// ---------------------------------------------------------------------------
Profile: Shc2InsuranceCardPatient
Parent: $C4DIC-Patient
Id: shc2-insurance-card-patient
Title: "SHC2 Insurance Card Closed Patient"
Description: "Closed derivative of C4DIC-Patient carrying Member Number identifier, family/given name, birthDate, optional gender, and optional generalPractitioner reference."
* insert CloseC4dicDomainResource
* extension 0..0
* identifier 1..1
* identifier.extension 0..0
* identifier.use 0..0
* identifier.type 1..1
* identifier.type only Shc2InsuranceCardCodeableConcept
* identifier.type.coding 1..1
* identifier.type.coding.system = $V2-0203 (exactly)
* identifier.type.coding.code = #MB (exactly)
* identifier.type.text 0..0
* identifier.system 0..1
* identifier.system ^maxLength = 160
* identifier.value 1..1
* identifier.value ^maxLength = 48
* identifier.period 0..0
* identifier.assigner 0..0
* active 0..0
* name 1..1
* name.extension 0..0
* name.use 0..0
* name.text 0..0
* name.family 1..1
* name.family ^maxLength = 64
* name.given 1..4
* name.given ^maxLength = 64
* name.prefix 0..0
* name.suffix 0..0
* name.period 0..0
* telecom 0..0
* gender 0..1
* birthDate 1..1
* deceased[x] 0..0
* address 0..0
* maritalStatus 0..0
* multipleBirth[x] 0..0
* photo 0..0
* contact 0..0
* communication 0..0
* generalPractitioner 0..1
* generalPractitioner only Reference(Shc2InsuranceCardPcp)
* generalPractitioner.extension 0..0
* generalPractitioner.reference 1..1
* generalPractitioner.type 0..0
* generalPractitioner.identifier 0..0
* generalPractitioner.display 0..0
* managingOrganization 0..0
* link 0..0

// ---------------------------------------------------------------------------
// 2. Organization (derived from C4DIC-Organization)
// ---------------------------------------------------------------------------
Invariant: shc2-ins-contact-nonempty
Description: "Organization.contact must carry at least one telecom or an address"
Severity: #error
Expression: "telecom.exists() or address.exists()"

Profile: Shc2InsuranceCardOrganization
Parent: $C4DIC-Organization
Id: shc2-insurance-card-organization
Title: "SHC2 Insurance Card Closed Payer Organization"
Description: "Closed derivative of C4DIC-Organization carrying payer name, optional Payer ID, and C4DIC role-tagged contacts and claims billing address."
* insert CloseC4dicDomainResource
* extension 0..0
* identifier ^slicing.rules = #closed
* identifier[NPI] 0..0
* identifier[CLIA] 0..0
* identifier[payerid] 0..1
* identifier 0..1
* identifier[payerid].extension 0..0
* identifier[payerid].use 0..0
* identifier[payerid].type 1..1
* identifier[payerid].type only Shc2InsuranceCardCodeableConcept
* identifier[payerid].type.coding 1..1
* identifier[payerid].type.coding.system = $C4DIC-IdType (exactly)
* identifier[payerid].type.coding.code = #payerid (exactly)
* identifier[payerid].type.text 0..0
* identifier[payerid].system 0..0
* identifier[payerid].value 1..1
* identifier[payerid].value ^maxLength = 32
* identifier[payerid].period 0..0
* identifier[payerid].assigner 0..0
* active 1..1
* active = true (exactly)
* type 1..1
* type only Shc2InsuranceCardCodeableConcept
* type.coding 1..1
* type.coding.system = $ORG-TYPE (exactly)
* type.coding.code = #pay (exactly)
* type.text 0..0
* name 1..1
* name ^maxLength = 80
* alias 0..0
* telecom 0..0
* address 0..0
* partOf 0..0
* endpoint 0..0
* contact 0..6
* contact obeys shc2-ins-contact-nonempty
* contact.extension 0..0
* contact.modifierExtension 0..0
* contact.purpose 1..1
* contact.purpose only Shc2InsuranceCardCodeableConcept
* contact.purpose from Shc2InsuranceContactPurposeVS (required)
* contact.name 0..0
* contact.telecom 0..2
* contact.telecom.extension 0..0
* contact.telecom.system 1..1
* contact.telecom.value 1..1
* contact.telecom.value ^maxLength = 160
* contact.telecom.use 0..1
* contact.telecom.rank 0..0
* contact.telecom.period 0..0
* contact.address 0..1
* contact.address.extension 0..0
* contact.address.use 0..1
* contact.address.type 0..1
* contact.address.text 1..1
* contact.address.text ^maxLength = 160
* contact.address.line 0..0
* contact.address.city 0..0
* contact.address.district 0..0
* contact.address.state 0..0
* contact.address.postalCode 0..0
* contact.address.country 0..0
* contact.address.period 0..0

// ---------------------------------------------------------------------------
// 3. Coverage (derived from C4DIC-Coverage)
// ---------------------------------------------------------------------------
Invariant: shc2-ins-money-usd
Description: "When Coverage.costToBeneficiary.valueMoney carries a currency, it must be USD"
Severity: #error
Expression: "currency.empty() or currency = 'USD'"

Profile: Shc2InsuranceCardCoverage
Parent: $C4DIC-Coverage
Id: shc2-insurance-card-coverage
Title: "SHC2 Insurance Card Closed Coverage"
Description: "Closed derivative of C4DIC-Coverage carrying member ID, status (active|cancelled|draft), plan type, subscriber, relationship, period, payor, C4DIC class slices, optional C4DIC-AdditionalCardInformation-extension, and C4DIC costToBeneficiary."
* insert CloseC4dicDomainResource
* extension ^slicing.rules = #closed
* extension[C4DIC-PlanBeneficiaries-extension] 0..0
* extension[C4DIC-ColorPalette-extension] 0..0
* extension[C4DIC-Logo-extension] 0..0
* extension[C4DIC-QRCode-extension] 0..0
* extension[C4DIC-Barcode-extension] 0..0
* extension[C4DIC-SupportingImage-extension] 0..0
* extension[C4DIC-CardIssueDate-extension] 0..0
* extension[C4DIC-AdditionalCardInformation-extension] 0..1
* extension[C4DIC-AdditionalCardInformation-extension].valueAnnotation.extension 0..0
* extension[C4DIC-AdditionalCardInformation-extension].valueAnnotation.author[x] 0..0
* extension[C4DIC-AdditionalCardInformation-extension].valueAnnotation.time 0..0
* extension[C4DIC-AdditionalCardInformation-extension].valueAnnotation.text 1..1
* extension[C4DIC-AdditionalCardInformation-extension].valueAnnotation.text ^maxLength = 200
* identifier 1..1
* identifier ^slicing.rules = #closed
* identifier[memberid] 1..1
* identifier[memberid].extension 0..0
* identifier[memberid].use 0..0
* identifier[memberid].type 1..1
* identifier[memberid].type only Shc2InsuranceCardCodeableConcept
* identifier[memberid].type.coding 1..1
* identifier[memberid].type.text 0..0
* identifier[memberid].system 1..1
* identifier[memberid].system ^maxLength = 160
* identifier[memberid].value 1..1
* identifier[memberid].value ^maxLength = 48
* identifier[memberid].period 0..0
* identifier[memberid].assigner 1..1
* identifier[memberid].assigner only Reference(Shc2InsuranceCardOrganization)
* identifier[memberid].assigner.extension 0..0
* identifier[memberid].assigner.reference 1..1
* identifier[memberid].assigner.type 0..0
* identifier[memberid].assigner.identifier 0..0
* identifier[memberid].assigner.display 0..0
* status 1..1
* status from Shc2InsuranceCoverageStatusVS (required)
* type 1..1
* type only Shc2InsuranceCardCodeableConcept
* policyHolder 0..0
* subscriber 1..1
* subscriber only Reference(Shc2InsuranceCardPatient or Shc2InsuranceCardSubscriber)
* subscriber.extension 0..0
* subscriber.reference 1..1
* subscriber.type 0..0
* subscriber.identifier 0..0
* subscriber.display 0..0
* subscriberId 1..1
* subscriberId ^maxLength = 48
* beneficiary 1..1
* beneficiary only Reference(Shc2InsuranceCardPatient)
* beneficiary.extension 0..0
* beneficiary.reference 1..1
* beneficiary.type 0..0
* beneficiary.identifier 0..0
* beneficiary.display 0..0
* dependent 0..0
* relationship 1..1
* relationship only Shc2InsuranceCardCodeableConcept
* period 1..1
* period only Shc2InsuranceCardPeriod
* payor 1..1
* payor only Reference(Shc2InsuranceCardOrganization)
* payor.extension 0..0
* payor.reference 1..1
* payor.type 0..0
* payor.identifier 0..0
* payor.display 0..0
* class 2..6
* class ^slicing.rules = #closed
* class.extension 0..0
* class.modifierExtension 0..0
* class.type only Shc2InsuranceCardCodeableConcept
* class[group] 1..1
* class[group].value ^maxLength = 48
* class[group].name ^maxLength = 80
* class[plan] 1..1
* class[plan].value ^maxLength = 96
* class[plan].name 0..0
* class[division] 0..0
* class[network] 0..0
* class[rxbin] 0..1
* class[rxbin].value ^maxLength = 6
* class[rxbin].name ^maxLength = 64
* class[rxpcn] 0..1
* class[rxpcn].value ^maxLength = 32
* class[rxpcn].name 0..0
* class[rxgroup] 0..1
* class[rxgroup].value ^maxLength = 32
* class[rxgroup].name 0..0
* class[rxid] 0..1
* class[rxid].value ^maxLength = 48
* class[rxid].name 0..0
* class[rxiin] 0..0
* order 0..0
* network 0..0
* costToBeneficiary 0..16
* costToBeneficiary.extension 0..0
* costToBeneficiary.modifierExtension 0..0
* costToBeneficiary.type 1..1
* costToBeneficiary.type only Shc2InsuranceCardCodeableConcept
* costToBeneficiary.valueMoney 1..1
* costToBeneficiary.valueMoney obeys shc2-ins-money-usd
* costToBeneficiary.valueMoney.extension ^slicing.rules = #closed
* costToBeneficiary.exception 0..0
* subrogation 0..0
* contract 0..0

// ---------------------------------------------------------------------------
// 4. RelatedPerson (Optional non-self Policy Subscriber)
// ---------------------------------------------------------------------------
Profile: Shc2InsuranceCardSubscriber
Parent: RelatedPerson
Id: shc2-insurance-card-subscriber
Title: "SHC2 Insurance Card Closed Policy Subscriber"
Description: "Closed RelatedPerson profile carrying a non-self policy subscriber's display name."
* insert CloseBaseDomainResource
* identifier 0..0
* active 0..0
* patient 1..1
* patient only Reference(Shc2InsuranceCardPatient)
* patient.extension 0..0
* patient.reference 1..1
* patient.type 0..0
* patient.identifier 0..0
* patient.display 0..0
* relationship 0..0
* name 1..1
* name.extension 0..0
* name.use 0..0
* name.text 1..1
* name.text ^maxLength = 80
* name.family 0..0
* name.given 0..0
* name.prefix 0..0
* name.suffix 0..0
* name.period 0..0
* telecom 0..0
* gender 0..0
* birthDate 0..0
* address 0..0
* photo 0..0
* period 0..0
* communication 0..0

// ---------------------------------------------------------------------------
// 5. Practitioner (Optional Primary Care Provider / PCP)
// ---------------------------------------------------------------------------
Invariant: shc2-ins-pcp-nonempty
Description: "PCP Practitioner must carry name and/or phone telecom"
Severity: #error
Expression: "name.exists() or telecom.exists()"

Profile: Shc2InsuranceCardPcp
Parent: Practitioner
Id: shc2-insurance-card-pcp
Title: "SHC2 Insurance Card Closed Primary Care Provider"
Description: "Closed Practitioner profile carrying the member's assigned Primary Care Provider (PCP) name and/or phone number."
* insert CloseBaseDomainResource
* obeys shc2-ins-pcp-nonempty
* identifier 0..0
* active 0..0
* name 0..1
* name.extension 0..0
* name.use 0..0
* name.text 1..1
* name.text ^maxLength = 80
* name.family 0..0
* name.given 0..0
* name.prefix 0..0
* name.suffix 0..0
* name.period 0..0
* telecom 0..1
* telecom.extension 0..0
* telecom.system 1..1
* telecom.system = #phone (exactly)
* telecom.value 1..1
* telecom.value ^maxLength = 32
* telecom.use 0..1
* telecom.rank 0..0
* telecom.period 0..0
* address 0..0
* gender 0..0
* birthDate 0..0
* photo 0..0
* qualification 0..0
* communication 0..0

// ---------------------------------------------------------------------------
// 6. InsurancePlan (Optional SBC Cost-Sharing Summary)
// ---------------------------------------------------------------------------
Invariant: shc2-ins-plan-has-cost
Description: "InsurancePlan.plan must carry at least one generalCost or specificCost entry"
Severity: #error
Expression: "generalCost.exists() or specificCost.exists()"

Invariant: shc2-ins-cost-value-or-text
Description: "Text cost kind requires qualifiers and omits value; structured cost kinds require value"
Severity: #error
Expression: "(type.coding.where(code = 'text').exists() and qualifiers.exists() and value.empty()) or (type.coding.where(code != 'text').exists() and value.exists())"

Profile: Shc2InsuranceCardPlan
Parent: InsurancePlan
Id: shc2-insurance-card-plan
Title: "SHC2 Insurance Card Closed SBC InsurancePlan"
Description: "Closed InsurancePlan profile carrying structured SBC annual plan limits (generalCost) and medical/pharmacy/other cost-sharing schedules (specificCost)."
* insert CloseBaseDomainResource
* identifier 0..0
* status 1..1
* status from Shc2InsurancePlanStatusVS (required)
* type 1..1
* type only Shc2InsuranceCardCodeableConcept
* name 1..1
* name ^maxLength = 96
* alias 0..0
* period 1..1
* period only Shc2InsuranceCardPeriod
* ownedBy 1..1
* ownedBy only Reference(Shc2InsuranceCardOrganization)
* ownedBy.extension 0..0
* ownedBy.reference 1..1
* ownedBy.type 0..0
* ownedBy.identifier 0..0
* ownedBy.display 0..0
* administeredBy 0..0
* coverageArea 0..0
* contact 0..0
* endpoint 0..0
* network 0..0
* coverage 0..0
* plan 1..1
* plan obeys shc2-ins-plan-has-cost
* plan.extension 0..0
* plan.modifierExtension 0..0
* plan.identifier 1..1
* plan.identifier only Shc2InsuranceCardIdentifier
* plan.identifier.system 0..0
* plan.identifier.value ^maxLength = 48
* plan.type 1..1
* plan.type only Shc2InsuranceCardCodeableConcept
* plan.coverageArea 0..0
* plan.network 0..0
* plan.generalCost 0..16
* plan.generalCost.extension 0..0
* plan.generalCost.modifierExtension 0..0
* plan.generalCost.type 1..1
* plan.generalCost.type only Shc2InsuranceCardCodeableConcept
* plan.generalCost.groupSize 0..0
* plan.generalCost.cost 1..1
* plan.generalCost.cost only Shc2InsuranceCardMoney
* plan.generalCost.comment 1..1
* plan.generalCost.comment ^maxLength = 128
* plan.specificCost 0..3
* plan.specificCost.extension 0..0
* plan.specificCost.modifierExtension 0..0
* plan.specificCost.category 1..1
* plan.specificCost.category only Shc2InsuranceCardCodeableConcept
* plan.specificCost.category from Shc2InsuranceBenefitCategoryVS (required)
* plan.specificCost.benefit 1..16
* plan.specificCost.benefit.extension 0..0
* plan.specificCost.benefit.modifierExtension 0..0
* plan.specificCost.benefit.type 1..1
* plan.specificCost.benefit.type only Shc2InsuranceCardCodeableConcept
* plan.specificCost.benefit.cost 1..3
* plan.specificCost.benefit.cost obeys shc2-ins-cost-value-or-text
* plan.specificCost.benefit.cost.extension 0..0
* plan.specificCost.benefit.cost.modifierExtension 0..0
* plan.specificCost.benefit.cost.type 1..1
* plan.specificCost.benefit.cost.type only Shc2InsuranceCardCodeableConcept
* plan.specificCost.benefit.cost.type from Shc2InsuranceCostKindVS (required)
* plan.specificCost.benefit.cost.applicability 1..1
* plan.specificCost.benefit.cost.applicability only Shc2InsuranceCardCodeableConcept
* plan.specificCost.benefit.cost.qualifiers 0..1
* plan.specificCost.benefit.cost.qualifiers only Shc2InsuranceCardCodeableConcept
* plan.specificCost.benefit.cost.qualifiers.coding 0..0
* plan.specificCost.benefit.cost.qualifiers.text 1..1
* plan.specificCost.benefit.cost.qualifiers.text ^maxLength = 96
* plan.specificCost.benefit.cost.value 0..1
* plan.specificCost.benefit.cost.value.extension 0..0
* plan.specificCost.benefit.cost.value.value 1..1
* plan.specificCost.benefit.cost.value.comparator 0..0
* plan.specificCost.benefit.cost.value.unit 1..1
* plan.specificCost.benefit.cost.value.system 1..1
* plan.specificCost.benefit.cost.value.code 1..1
