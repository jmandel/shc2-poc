// Reusable aliases, closed datatype profiles, ValueSets, and RuleSets for `adi-polst`.

Alias: $LOINC              = http://loinc.org
Alias: $SCT                = http://snomed.info/sct
Alias: $V3-ROLE            = http://terminology.hl7.org/CodeSystem/v3-RoleCode
Alias: $V3-NULL            = http://terminology.hl7.org/CodeSystem/v3-NullFlavor
Alias: $V3-DOC-COMP        = http://terminology.hl7.org/CodeSystem/v3-DocumentCompletion
Alias: $V3-DATA-OP         = http://terminology.hl7.org/CodeSystem/v3-DataOperation
Alias: $CONSENT-SCOPE      = http://terminology.hl7.org/CodeSystem/consentscope
Alias: $PROV-PART-TYPE     = http://terminology.hl7.org/CodeSystem/provenance-participant-type
Alias: $V2-0360            = http://terminology.hl7.org/CodeSystem/v2-0360
Alias: $ASTM-SIG           = urn:iso-astm:E1762-95:2013
Alias: $US-NPI             = http://hl7.org/fhir/sid/us-npi

// Upstream PACIO ADI 2.0.0-ballot & US Core 8.0.0 StructureDefinitions & CodeSystems
Alias: $USCORE-Patient                   = http://hl7.org/fhir/us/core/StructureDefinition/us-core-patient
Alias: $PACIO-HealthcareAgentParticipant = http://hl7.org/fhir/us/pacio-adi/StructureDefinition/ADI-HealthcareAgentParticipant
Alias: $PACIO-CareExperiencePreference   = http://hl7.org/fhir/us/pacio-adi/StructureDefinition/ADI-CareExperiencePreference
Alias: $PACIO-PersonalGoal               = http://hl7.org/fhir/us/pacio-adi/StructureDefinition/ADI-PersonalGoal
Alias: $PACIO-DocumentRevokeStatus       = http://hl7.org/fhir/us/pacio-adi/StructureDefinition/adi-document-revoke-status
Alias: $PACIO-EnclosedPrecondition       = http://hl7.org/fhir/us/pacio-adi/StructureDefinition/adi-enclosedPrecondition-extension
Alias: $PACIO-PREF-CAT                   = http://hl7.org/fhir/us/pacio-adi/CodeSystem/ADIPreferenceCategoryCS

// ---------------------------------------------------------------------------
// RuleSets: close standard Resource + DomainResource envelope fields
// ---------------------------------------------------------------------------
RuleSet: CloseMetaAndCore
* implicitRules 0..0
* language 0..0
* contained 0..0
* modifierExtension 0..0
* meta 0..1
* meta.versionId 0..0
* meta.lastUpdated 0..0
* meta.source 0..0
* meta.security 0..0
* meta.tag 0..0

RuleSet: CloseDomainResource
* insert CloseMetaAndCore
* text 0..0
* extension 0..0

RuleSet: CloseDomainResourceAllowExt
* insert CloseMetaAndCore
* text 0..0

RuleSet: CloseDomainResourceGeneratedText
* insert CloseMetaAndCore
* text 1..1
* text.status = #generated (exactly)
* extension 0..0

RuleSet: CloseDomainResourceGeneratedTextAllowExt
* insert CloseMetaAndCore
* text 1..1
* text.status = #generated (exactly)

RuleSet: CloseReferenceOnly(el)
* {el}.extension 0..0
* {el}.reference 1..1
* {el}.type 0..0
* {el}.identifier 0..0
* {el}.display 0..0

// ---------------------------------------------------------------------------
// Closed Datatype Profiles
// ---------------------------------------------------------------------------
Invariant: shc2-adi-coding-nonempty
Description: "Coding must have at least one of system, code, or display"
Severity: #error
Expression: "system.exists() or code.exists() or display.exists()"

Profile: Shc2AdiPolstCoding
Parent: Coding
Id: shc2-adi-polst-coding
Title: "SHC2 ADI/POLST Closed Coding"
Description: "Closed Coding carrying only system (<=128), code (<=64), and display (<=128), matching adi-polst."
* obeys shc2-adi-coding-nonempty
* extension 0..0
* system 0..1
* system ^maxLength = 128
* version 0..0
* code 0..1
* code ^maxLength = 64
* display 0..1
* display ^maxLength = 128
* userSelected 0..0

Invariant: shc2-adi-cc-nonempty
Description: "CodeableConcept must have at least one coding or text"
Severity: #error
Expression: "coding.exists() or text.exists()"

Profile: Shc2AdiPolstCodeableConcept
Parent: CodeableConcept
Id: shc2-adi-polst-codeable-concept
Title: "SHC2 ADI/POLST Closed CodeableConcept"
Description: "Closed CodeableConcept carrying up to 4 Shc2AdiPolstCoding entries and/or text (<=240), matching adi-polst."
* obeys shc2-adi-cc-nonempty
* extension 0..0
* coding 0..4
* coding only Shc2AdiPolstCoding
* text 0..1
* text ^maxLength = 240

Profile: Shc2AdiPolstIdentifier
Parent: Identifier
Id: shc2-adi-polst-identifier
Title: "SHC2 ADI/POLST Closed Identifier"
Description: "Closed Identifier carrying required system and value (for Bundle.identifier bdl-9, US Core Patient.identifier, and Practitioner US NPI)."
* extension 0..0
* use 0..0
* type 0..0
* system 1..1
* system ^maxLength = 128
* value 1..1
* value ^maxLength = 128
* period 0..0
* assigner 0..0

Profile: Shc2AdiPolstPeriod
Parent: Period
Id: shc2-adi-polst-period
Title: "SHC2 ADI/POLST Closed Period"
Description: "Closed Period carrying required start date and optional end review date."
* extension 0..0
* start 1..1
* end 0..1

Profile: Shc2AdiPolstAnnotation
Parent: Annotation
Id: shc2-adi-polst-annotation
Title: "SHC2 ADI/POLST Closed Annotation"
Description: "Closed Annotation carrying only additional clinical order guidance text (<=240)."
* extension 0..0
* author[x] 0..0
* time 0..0
* text 1..1
* text ^maxLength = 240

// ---------------------------------------------------------------------------
// Closed ValueSets
// ---------------------------------------------------------------------------
ValueSet: Shc2AdiPolstAttesterModeVS
Id: shc2-adi-polst-attester-mode
Title: "SHC2 ADI/POLST Composition Attester Mode"
Description: "Attester modes representable in adi-polst (personal patient signature and professional clinician signature)."
* http://hl7.org/fhir/composition-attestation-mode#personal "Personal"
* http://hl7.org/fhir/composition-attestation-mode#professional "Professional"

ValueSet: Shc2AdiPolstOrderIntentVS
Id: shc2-adi-polst-order-intent
Title: "SHC2 ADI/POLST Portable Medical Order Intent"
Description: "FHIR R4 request-intent codes supported for National POLST orders (order) and PACIO ADI 2.0 PMO orders (directive)."
* http://hl7.org/fhir/request-intent#order "Order"
* http://hl7.org/fhir/request-intent#directive "Directive"

ValueSet: Shc2AdiPolstGoalLifecycleStatusVS
Id: shc2-adi-polst-goal-lifecycle-status
Title: "SHC2 ADI/POLST Personal Goal Lifecycle Status"
Description: "FHIR R4 goal-status codes representable on PACIO ADI personal goals (excludes entered-in-error)."
* http://hl7.org/fhir/goal-status#proposed "Proposed"
* http://hl7.org/fhir/goal-status#planned "Planned"
* http://hl7.org/fhir/goal-status#accepted "Accepted"
* http://hl7.org/fhir/goal-status#active "Active"
* http://hl7.org/fhir/goal-status#on-hold "On Hold"
* http://hl7.org/fhir/goal-status#completed "Completed"
* http://hl7.org/fhir/goal-status#cancelled "Cancelled"
* http://hl7.org/fhir/goal-status#rejected "Rejected"

ValueSet: Shc2AdiPolstPrefObsCodeVS
Id: shc2-adi-polst-pref-obs-code
Title: "SHC2 ADI/POLST Care Preference Observation Codes"
Description: "LOINC codes for patient care experience preferences supported by adi-polst."
* $LOINC#75781-5 "Thoughts on organ and tissue donations Narrative - Reported"
* $LOINC#75782-3 "Thoughts regarding autopsy Narrative - Reported"
* $LOINC#75780-7 "Preferred location to spend final days if possible to choose Narrative - Reported"
* $LOINC#81364-2 "Religious or cultural beliefs Narrative - Reported"

ValueSet: Shc2AdiPolstProvenanceActivityVS
Id: shc2-adi-polst-provenance-activity
Title: "SHC2 ADI/POLST Provenance Activity"
Description: "Verified THO Provenance.activity codes for notarized (LA) and non-notarized (CREATE) advance directive attestation."
* $V3-DOC-COMP#LA "legally authenticated"
* $V3-DATA-OP#CREATE "create"

ValueSet: Shc2AdiPolstProvenanceAgentTypeVS
Id: shc2-adi-polst-provenance-agent-type
Title: "SHC2 ADI/POLST Provenance Agent Type"
Description: "Verified THO Provenance.agent.type codes for patient author, clinician verifier, and witness attester."
* $PROV-PART-TYPE#author "Author"
* $PROV-PART-TYPE#verifier "Verifier"
* $PROV-PART-TYPE#attester "Attester"

ValueSet: Shc2AdiPolstSignatureTypeVS
Id: shc2-adi-polst-signature-type
Title: "SHC2 ADI/POLST Signature Type"
Description: "ASTM E1762-95 signature purpose codes for patient author and clinician verification signatures."
* $ASTM-SIG#1.2.840.10065.1.12.1.1 "Author's Signature"
* $ASTM-SIG#1.2.840.10065.1.12.1.5 "Verification Signature"

ValueSet: Shc2AdiPolstTelecomSystemVS
Id: shc2-adi-polst-telecom-system
Title: "SHC2 ADI/POLST Proxy Telecom System"
Description: "ContactPoint systems permitted on healthcare proxy RelatedPerson entries."
* http://hl7.org/fhir/contact-point-system#phone "Phone"
* http://hl7.org/fhir/contact-point-system#email "Email"

ValueSet: Shc2AdiPolstTelecomUseVS
Id: shc2-adi-polst-telecom-use
Title: "SHC2 ADI/POLST Proxy Telecom Use"
Description: "ContactPoint use values permitted on healthcare proxy phone entries."
* http://hl7.org/fhir/contact-point-use#mobile "Mobile"
* http://hl7.org/fhir/contact-point-use#home "Home"
