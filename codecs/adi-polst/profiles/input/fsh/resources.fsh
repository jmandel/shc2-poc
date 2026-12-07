// Closed FHIR R4 resource profiles for `adi-polst` derived directly from
// HL7 PACIO ADI 2.0.0-ballot (`hl7.fhir.us.pacio-adi#2.0.0-ballot`) & US Core 8.0.0.

// ---------------------------------------------------------------------------
// Composition (with native PACIO 2.0 adi-document-revoke-status extension)
// ---------------------------------------------------------------------------
RuleSet: CloseAdiSection(secSlice)
* section[{secSlice}].extension 0..0
* section[{secSlice}].modifierExtension 0..0
* section[{secSlice}].title 1..1
* section[{secSlice}].code 1..1
* section[{secSlice}].code only Shc2AdiPolstCodeableConcept
* section[{secSlice}].author 0..0
* section[{secSlice}].focus 0..0
* section[{secSlice}].text 1..1
* section[{secSlice}].text.status = #generated (exactly)
* section[{secSlice}].mode 0..0
* section[{secSlice}].orderedBy 0..0
* section[{secSlice}].emptyReason 0..0
* section[{secSlice}].section 0..0

Profile: Shc2AdiPolstComposition
Parent: Composition
Id: shc2-adi-polst-composition
Title: "SHC2 ADI/POLST Closed Composition"
Description: "Closed FHIR R4 Composition profile for PACIO ADI 2.0 PACP & Portable Medical Orders (POLST/PMO), including native adi-document-revoke-status safety extension."
* insert CloseDomainResourceAllowExt
* extension ^slicing.discriminator.type = #value
* extension ^slicing.discriminator.path = "url"
* extension ^slicing.rules = #closed
* extension contains $PACIO-DocumentRevokeStatus named documentRevokeStatus 0..1
* identifier 0..0
* status = #final (exactly)
* type 1..1
* type only Shc2AdiPolstCodeableConcept
* category 1..1
* category only Shc2AdiPolstCodeableConcept
* category = $LOINC#42348-3
* subject 1..1
* subject only Reference(Shc2AdiPolstPatient)
* insert CloseReferenceOnly(subject)
* encounter 0..0
* date 1..1
* author 1..1
* author only Reference(Shc2AdiPolstPatient or Shc2AdiPolstPractitioner)
* insert CloseReferenceOnly(author)
* title 1..1
* confidentiality 0..0
* attester 0..2
* attester.extension 0..0
* attester.modifierExtension 0..0
* attester.mode 1..1
* attester.mode from Shc2AdiPolstAttesterModeVS (required)
* attester.time 1..1
* attester.party 1..1
* attester.party only Reference(Shc2AdiPolstPatient or Shc2AdiPolstPractitioner)
* insert CloseReferenceOnly(attester.party)
* custodian 0..0
* relatesTo 0..0
* event 0..0

// Closed section slicing by LOINC code
* section 1..4
* section ^slicing.discriminator.type = #pattern
* section ^slicing.discriminator.path = "code"
* section ^slicing.rules = #closed
* section ^slicing.ordered = false
* section contains
    orders 0..1 and
    proxies 0..1 and
    preferences 0..1 and
    authority 1..1

* insert CloseAdiSection(orders)
* section[orders].code = $LOINC#93037-0
* section[orders].entry 1..7
* section[orders].entry only Reference(Shc2AdiPolstOrder)
* insert CloseReferenceOnly(section[orders].entry)

* insert CloseAdiSection(proxies)
* section[proxies].code = $LOINC#81335-2
* section[proxies].entry 1..4
* section[proxies].entry only Reference(Shc2AdiPolstProxy)
* insert CloseReferenceOnly(section[proxies].entry)

* insert CloseAdiSection(preferences)
* section[preferences].code = $LOINC#81337-8
* section[preferences].entry 1..5
* section[preferences].entry only Reference(Shc2AdiPolstPreferenceObservation or Shc2AdiPolstGoal)
* insert CloseReferenceOnly(section[preferences].entry)

* insert CloseAdiSection(authority)
* section[authority].code = $LOINC#42348-3
* section[authority].entry 1..2
* section[authority].entry only Reference(Shc2AdiPolstConsent or Shc2AdiPolstProvenance)
* insert CloseReferenceOnly(section[authority].entry)

// ---------------------------------------------------------------------------
// Patient (derived from US Core 8.0.0 Patient)
// ---------------------------------------------------------------------------
Profile: Shc2AdiPolstPatient
Parent: $USCORE-Patient
Id: shc2-adi-polst-patient
Title: "SHC2 ADI/POLST Closed Patient"
Description: "Closed derivative of US Core 8.0.0 Patient carrying required identifier, family/given name, birthDate, optional gender, and optional city/state address text."
* extension[race] 0..0
* extension[ethnicity] 0..0
* extension[tribalAffiliation] 0..0
* extension[sex] 0..0
* extension[interpreterRequired] 0..0
* insert CloseDomainResource
* identifier 1..1
* identifier only Shc2AdiPolstIdentifier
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
* address 0..1
* address.extension 0..0
* address.use 0..0
* address.type 0..0
* address.text 1..1
* address.text ^maxLength = 80
* address.line 0..0
* address.city 0..0
* address.district 0..0
* address.state 0..0
* address.postalCode 0..0
* address.country 0..0
* address.period 0..0
* maritalStatus 0..0
* multipleBirth[x] 0..0
* photo 0..0
* contact 0..0
* communication 0..0
* generalPractitioner 0..0
* managingOrganization 0..0
* link 0..0

// ---------------------------------------------------------------------------
// RelatedPerson (Healthcare Proxy / Agent — derived from PACIO ADI-HealthcareAgentParticipant)
// ---------------------------------------------------------------------------
Invariant: shc2-adi-proxy-hpowatt
Description: "Healthcare proxy RelatedPerson.relationship[0] must include v3-RoleCode#HPOWATT and priority/scope text"
Severity: #error
Expression: "relationship.first().coding.where(system = 'http://terminology.hl7.org/CodeSystem/v3-RoleCode' and code = 'HPOWATT').exists() and relationship.first().text.exists()"

Invariant: shc2-adi-proxy-contact
Description: "Healthcare proxy must include at least one phone or email telecom entry"
Severity: #error
Expression: "telecom.where(system = 'phone' or system = 'email').exists()"

Profile: Shc2AdiPolstProxy
Parent: $PACIO-HealthcareAgentParticipant
Id: shc2-adi-polst-proxy
Title: "SHC2 ADI/POLST Closed Healthcare Proxy"
Description: "Closed derivative of PACIO ADI-HealthcareAgentParticipant supporting prioritized healthcare agents (v3-RoleCode#HPOWATT) with phone and/or email contact (Rule A)."
* insert CloseDomainResourceGeneratedText
* obeys shc2-adi-proxy-hpowatt
* obeys shc2-adi-proxy-contact
* identifier 0..0
* active 1..1
* active = true (exactly)
* patient 1..1
* patient only Reference(Shc2AdiPolstPatient)
* insert CloseReferenceOnly(patient)
* relationship 2..2
* relationship only Shc2AdiPolstCodeableConcept
* name 1..1
* name.extension 0..0
* name.use 0..0
* name.text 1..1
* name.text ^maxLength = 96
* name.family 0..0
* name.given 0..0
* name.prefix 0..0
* name.suffix 0..0
* name.period 0..0
* telecom 1..3
* telecom.extension 0..0
* telecom.system 1..1
* telecom.system from Shc2AdiPolstTelecomSystemVS (required)
* telecom.value 1..1
* telecom.value ^maxLength = 96
* telecom.use 0..1
* telecom.use from Shc2AdiPolstTelecomUseVS (required)
* telecom.rank 0..1
* telecom.period 0..0
* gender 0..0
* birthDate 0..0
* address 0..0
* photo 0..0
* period 0..0
* communication 0..0

// ---------------------------------------------------------------------------
// Consent (Advance Directive & Proxy Authority — always satisfies ppc-1)
// ---------------------------------------------------------------------------
Invariant: shc2-adi-consent-cat-loinc
Description: "Consent.category[0] must include LOINC#42348-3"
Severity: #error
Expression: "category.first().coding.where(system = 'http://loinc.org' and code = '42348-3').exists()"

Profile: Shc2AdiPolstConsent
Parent: Consent
Id: shc2-adi-polst-consent
Title: "SHC2 ADI/POLST Closed Consent"
Description: "Closed FHIR R4 Consent profile for Advance Directives & POLST legal authority; always emits policyRule to satisfy R4 ppc-1."
* insert CloseDomainResource
* obeys shc2-adi-consent-cat-loinc
* identifier 0..0
* status = #active (exactly)
* scope 1..1
* scope only Shc2AdiPolstCodeableConcept
* scope = $CONSENT-SCOPE#adr
* category 1..2
* category only Shc2AdiPolstCodeableConcept
* patient 1..1
* patient only Reference(Shc2AdiPolstPatient)
* insert CloseReferenceOnly(patient)
* dateTime 1..1
* performer 0..1
* performer only Reference(Shc2AdiPolstPatient)
* insert CloseReferenceOnly(performer)
* organization 0..0
* source[x] 0..0
* policy 0..0
* policyRule 1..1
* policyRule only Shc2AdiPolstCodeableConcept
* policyRule.coding 0..0
* policyRule.text 1..1
* verification 0..0
* provision 1..1
* provision.extension 0..0
* provision.modifierExtension 0..0
* provision.type 1..1
* provision.type = #permit (exactly)
* provision.period 1..1
* provision.period only Shc2AdiPolstPeriod
* provision.actor 0..4
* provision.actor.extension 0..0
* provision.actor.modifierExtension 0..0
* provision.actor.role 1..1
* provision.actor.role only Shc2AdiPolstCodeableConcept
* provision.actor.reference 1..1
* provision.actor.reference only Reference(Shc2AdiPolstProxy)
* insert CloseReferenceOnly(provision.actor.reference)
* provision.action 0..0
* provision.securityLabel 0..0
* provision.purpose 0..0
* provision.class 0..0
* provision.code 0..0
* provision.dataPeriod 0..0
* provision.data 0..0
* provision.provision 0..0

// ---------------------------------------------------------------------------
// ServiceRequest (Portable Medical Orders / POLST — derived from US Core 8.0.0 ServiceRequest)
// ---------------------------------------------------------------------------
Invariant: shc2-adi-order-polst-cat
Description: "POLST ServiceRequest.category[0] must include LOINC#93037-0"
Severity: #error
Expression: "category.first().coding.where(system = 'http://loinc.org' and code = '93037-0').exists()"

Profile: Shc2AdiPolstOrder
Parent: ServiceRequest
Id: shc2-adi-polst-order
Title: "SHC2 ADI/POLST Closed Portable Medical Order"
Description: "Closed FHIR R4 ServiceRequest profile aligned with PACIO ADI 2.0 PMO & National POLST orders (CPR, initial treatment, intubation, nutrition, IV fluids, antibiotics, hospital transfer)."
* insert CloseDomainResource
* obeys shc2-adi-order-polst-cat
* identifier 0..0
* instantiatesCanonical 0..0
* instantiatesUri 0..0
* basedOn 0..0
* replaces 0..0
* requisition 0..0
* status = #active (exactly)
* intent from Shc2AdiPolstOrderIntentVS (required)
* category 1..1
* category only Shc2AdiPolstCodeableConcept
* priority 0..0
* doNotPerform 0..1
* code 1..1
* code only Shc2AdiPolstCodeableConcept
* orderDetail 0..1
* orderDetail only Shc2AdiPolstCodeableConcept
* quantity[x] 0..0
* subject 1..1
* subject only Reference(Shc2AdiPolstPatient)
* insert CloseReferenceOnly(subject)
* encounter 0..0
* occurrence[x] 0..0
* asNeeded[x] 0..0
* authoredOn 1..1
* requester 0..1
* requester only Reference(Shc2AdiPolstPractitioner)
* insert CloseReferenceOnly(requester)
* performerType 0..0
* performer 0..0
* locationCode 0..0
* locationReference 0..0
* reasonCode 0..0
* reasonReference 0..0
* insurance 0..0
* supportingInfo 0..0
* specimen 0..0
* bodySite 0..0
* note 0..1
* note only Shc2AdiPolstAnnotation
* patientInstruction 0..0
* relevantHistory 0..0

// ---------------------------------------------------------------------------
// Observation (Care Experience Preferences — derived from PACIO ADI-CareExperiencePreference)
// ---------------------------------------------------------------------------
Invariant: shc2-adi-pref-cat-loinc
Description: "Care preference Observation.category must include LOINC#81337-8"
Severity: #error
Expression: "category.coding.where(system = 'http://loinc.org' and code = '81337-8').exists()"

Profile: Shc2AdiPolstPreferenceObservation
Parent: $PACIO-CareExperiencePreference
Id: shc2-adi-polst-preference-observation
Title: "SHC2 ADI/POLST Closed Care Preference Observation"
Description: "Closed derivative of PACIO ADI-CareExperiencePreference for organ donation (75781-5), autopsy (75782-3), preferred location (75780-7), and religious/cultural beliefs (81364-2), with native adi-enclosedPrecondition-extension."
* insert CloseDomainResourceGeneratedTextAllowExt
* obeys shc2-adi-pref-cat-loinc
* extension ^slicing.rules = #closed
* extension[EnclosedPreconditionExtension] 0..1
* extension[EnclosedPreconditionExtension].value[x] only Shc2AdiPolstCodeableConcept
* identifier 0..0
* basedOn 0..0
* partOf 0..0
* status = #final (exactly)
* category 1..1
* category[type] 1..1
* category[type] only Shc2AdiPolstCodeableConcept
* code 1..1
* code only Shc2AdiPolstCodeableConcept
* code from Shc2AdiPolstPrefObsCodeVS (required)
* subject 1..1
* subject only Reference(Shc2AdiPolstPatient)
* insert CloseReferenceOnly(subject)
* focus 0..0
* encounter 0..0
* effective[x] 1..1
* effective[x] only dateTime
* issued 0..0
* performer 0..0
* value[x] 1..1
* value[x] only CodeableConcept or string
* valueCodeableConcept only Shc2AdiPolstCodeableConcept
* valueString ^maxLength = 240
* dataAbsentReason 0..0
* interpretation 0..0
* note 0..0
* bodySite 0..0
* method 0..0
* specimen 0..0
* device 0..0
* referenceRange 0..0
* hasMember 0..0
* derivedFrom 0..0
* component 0..0

// ---------------------------------------------------------------------------
// Goal (Patient-Expressed "What Matters Most" — derived from PACIO ADI-PersonalGoal)
// ---------------------------------------------------------------------------
Profile: Shc2AdiPolstGoal
Parent: $PACIO-PersonalGoal
Id: shc2-adi-polst-goal
Title: "SHC2 ADI/POLST Closed Personal Goal"
Description: "Closed derivative of PACIO ADI-PersonalGoal for patient-expressed values and 'What Matters Most' statements (LOINC#87528-6), supporting full non-error Goal.lifecycleStatus enum (Rule B) and optional adi-enclosedPrecondition-extension."
* insert CloseDomainResourceGeneratedText
* identifier 0..0
* lifecycleStatus from Shc2AdiPolstGoalLifecycleStatusVS (required)
* achievementStatus 0..0
* category 1..1
* category[type] 1..1
* category[type] only Shc2AdiPolstCodeableConcept
* category[type] = $LOINC#87528-6
* priority 0..0
* description 1..1
* description.extension ^slicing.rules = #closed
* description.extension[EnclosedPreconditionExtension] 0..1
* description.extension[EnclosedPreconditionExtension].value[x] only Shc2AdiPolstCodeableConcept
* description.coding 0..0
* description.text 1..1
* description.text ^maxLength = 280
* subject 1..1
* subject only Reference(Shc2AdiPolstPatient)
* insert CloseReferenceOnly(subject)
* start[x] 0..0
* target 0..0
* statusDate 0..0
* statusReason 0..0
* expressedBy 1..1
* expressedBy only Reference(Shc2AdiPolstPatient)
* insert CloseReferenceOnly(expressedBy)
* addresses 0..0
* note 0..0
* outcomeCode 0..0
* outcomeReference 0..0

// ---------------------------------------------------------------------------
// Practitioner (Signing Clinician)
// ---------------------------------------------------------------------------
Invariant: shc2-adi-pract-nonempty
Description: "Practitioner must carry at least one of identifier (US NPI), name, telecom, or qualification"
Severity: #error
Expression: "identifier.exists() or name.exists() or telecom.exists() or qualification.exists()"

Invariant: shc2-adi-npi-format
Description: "US NPI identifier value must be exactly 10 ASCII digits"
Severity: #error
Expression: "value.matches('^[0-9]{10}$')"

Profile: Shc2AdiPolstPractitioner
Parent: Practitioner
Id: shc2-adi-polst-practitioner
Title: "SHC2 ADI/POLST Closed Signing Clinician Practitioner"
Description: "Closed FHIR R4 Practitioner profile for POLST / Advance Directive signing clinician identity."
* insert CloseDomainResource
* obeys shc2-adi-pract-nonempty
* identifier 0..1
* identifier only Shc2AdiPolstIdentifier
* identifier.system = $US-NPI (exactly)
* identifier obeys shc2-adi-npi-format
* active 0..0
* name 0..1
* name.extension 0..0
* name.use 0..0
* name.text 1..1
* name.text ^maxLength = 96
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
* telecom.use 0..0
* telecom.rank 0..0
* telecom.period 0..0
* address 0..0
* gender 0..0
* birthDate 0..0
* photo 0..0
* qualification 0..1
* qualification.extension 0..0
* qualification.modifierExtension 0..0
* qualification.identifier 0..0
* qualification.code 1..1
* qualification.code only Shc2AdiPolstCodeableConcept
* qualification.period 0..0
* qualification.issuer 0..0
* communication 0..0

// ---------------------------------------------------------------------------
// Provenance (Attestation, Signatures, Witnesses, Notarization)
// ---------------------------------------------------------------------------
Invariant: shc2-adi-ref-or-display
Description: "Reference must carry either reference or display (not both empty)"
Severity: #error
Expression: "reference.exists() or display.exists()"

Profile: Shc2AdiPolstProvenance
Parent: Provenance
Id: shc2-adi-polst-provenance
Title: "SHC2 ADI/POLST Closed Attestation Provenance"
Description: "Closed FHIR R4 Provenance profile for Advance Directive / POLST attestation, verified THO activity (v3-DocumentCompletion#LA or v3-DataOperation#CREATE), witnesses, and ASTM signatures."
* insert CloseDomainResource
* target 1..1
* target only Reference(Shc2AdiPolstComposition)
* insert CloseReferenceOnly(target)
* occurred[x] 0..0
* recorded 1..1
* policy 0..0
* location 0..0
* reason 0..0
* activity 1..1
* activity only Shc2AdiPolstCodeableConcept
* activity from Shc2AdiPolstProvenanceActivityVS (required)
* agent 1..4
* agent.extension 0..0
* agent.modifierExtension 0..0
* agent.type 1..1
* agent.type only Shc2AdiPolstCodeableConcept
* agent.type from Shc2AdiPolstProvenanceAgentTypeVS (required)
* agent.role 0..0
* agent.who 1..1
* agent.who only Reference(Shc2AdiPolstPatient or Shc2AdiPolstPractitioner or RelatedPerson)
* agent.who obeys shc2-adi-ref-or-display
* agent.who.extension 0..0
* agent.who.type 0..0
* agent.who.identifier 0..0
* agent.who.display ^maxLength = 96
* agent.onBehalfOf 0..0
* entity 0..0
* signature 0..2
* signature.extension 0..0
* signature.type 1..1
* signature.type only Shc2AdiPolstCoding
* signature.type from Shc2AdiPolstSignatureTypeVS (required)
* signature.when 1..1
* signature.who 1..1
* signature.who only Reference(Shc2AdiPolstPatient or Shc2AdiPolstPractitioner)
* signature.who obeys shc2-adi-ref-or-display
* signature.who.extension 0..0
* signature.who.type 0..0
* signature.who.identifier 0..0
* signature.onBehalfOf 0..0
* signature.targetFormat 0..0
* signature.sigFormat 0..0
* signature.data 0..0
