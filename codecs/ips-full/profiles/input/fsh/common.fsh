// Reusable aliases, closed datatype profiles, ValueSets, and RuleSets for SHC2 IPS Closed Profiles.

Alias: $IPS-Bundle       = http://hl7.org/fhir/uv/ips/StructureDefinition/Bundle-uv-ips
Alias: $IPS-Composition  = http://hl7.org/fhir/uv/ips/StructureDefinition/Composition-uv-ips
Alias: $IPS-Patient      = http://hl7.org/fhir/uv/ips/StructureDefinition/Patient-uv-ips
Alias: $IPS-Organization = http://hl7.org/fhir/uv/ips/StructureDefinition/Organization-uv-ips
Alias: $IPS-Allergy      = http://hl7.org/fhir/uv/ips/StructureDefinition/AllergyIntolerance-uv-ips
Alias: $IPS-Condition    = http://hl7.org/fhir/uv/ips/StructureDefinition/Condition-uv-ips
Alias: $IPS-MedStmt      = http://hl7.org/fhir/uv/ips/StructureDefinition/MedicationStatement-uv-ips
Alias: $IPS-MedReq       = http://hl7.org/fhir/uv/ips/StructureDefinition/MedicationRequest-uv-ips
Alias: $IPS-Medication   = http://hl7.org/fhir/uv/ips/StructureDefinition/Medication-uv-ips
Alias: $IPS-Immunization = http://hl7.org/fhir/uv/ips/StructureDefinition/Immunization-uv-ips
Alias: $IPS-Procedure    = http://hl7.org/fhir/uv/ips/StructureDefinition/Procedure-uv-ips
Alias: $IPS-ObsLab       = http://hl7.org/fhir/uv/ips/StructureDefinition/Observation-results-laboratory-pathology-uv-ips
Alias: $IPS-ObsRad       = http://hl7.org/fhir/uv/ips/StructureDefinition/Observation-results-radiology-uv-ips
Alias: $IPS-ObsTobacco   = http://hl7.org/fhir/uv/ips/StructureDefinition/Observation-tobaccouse-uv-ips
Alias: $IPS-ObsAlcohol   = http://hl7.org/fhir/uv/ips/StructureDefinition/Observation-alcoholuse-uv-ips
Alias: $IPS-ObsPregStat  = http://hl7.org/fhir/uv/ips/StructureDefinition/Observation-pregnancy-status-uv-ips
Alias: $IPS-ObsPregEdd   = http://hl7.org/fhir/uv/ips/StructureDefinition/Observation-pregnancy-edd-uv-ips
Alias: $IPS-ObsPregOut   = http://hl7.org/fhir/uv/ips/StructureDefinition/Observation-pregnancy-outcome-uv-ips
Alias: $IPS-Device       = http://hl7.org/fhir/uv/ips/StructureDefinition/Device-uv-ips
Alias: $IPS-DeviceUse    = http://hl7.org/fhir/uv/ips/StructureDefinition/DeviceUseStatement-uv-ips
Alias: $IPS-Flag         = http://hl7.org/fhir/uv/ips/StructureDefinition/Flag-alert-uv-ips
Alias: $IPS-CC           = http://hl7.org/fhir/uv/ips/StructureDefinition/CodeableConcept-uv-ips
Alias: $IPS-Coding       = http://hl7.org/fhir/uv/ips/StructureDefinition/Coding-uv-ips
Alias: $R4-VitalSigns    = http://hl7.org/fhir/StructureDefinition/vitalsigns

Alias: $LOINC            = http://loinc.org
Alias: $UCUM             = http://unitsofmeasure.org
Alias: $OBS-CAT          = http://terminology.hl7.org/CodeSystem/observation-category
Alias: $OBS-VAL          = http://terminology.hl7.org/CodeSystem/v3-ObservationValue
Alias: $COND-CAT         = http://terminology.hl7.org/CodeSystem/condition-category
Alias: $COND-CLIN        = http://terminology.hl7.org/CodeSystem/condition-clinical
Alias: $COND-VER         = http://terminology.hl7.org/CodeSystem/condition-ver-status
Alias: $ALLERGY-CLIN     = http://terminology.hl7.org/CodeSystem/allergyintolerance-clinical
Alias: $ALLERGY-VER      = http://terminology.hl7.org/CodeSystem/allergyintolerance-verification
Alias: $LIST-EMPTY       = http://terminology.hl7.org/CodeSystem/list-empty-reason
Alias: $CONSENT-SCOPE    = http://terminology.hl7.org/CodeSystem/consentscope
Alias: $MEDREQ-STATUS    = http://hl7.org/fhir/CodeSystem/medicationrequest-status
Alias: $MEDREQ-INTENT    = http://hl7.org/fhir/CodeSystem/medicationrequest-intent
Alias: $DAR-EXT          = http://hl7.org/fhir/StructureDefinition/data-absent-reason

// ---------------------------------------------------------------------------
// RuleSet: close standard Resource + DomainResource envelope fields
// ---------------------------------------------------------------------------
RuleSet: CloseDomainResource
* implicitRules 0..0
* language 0..0
* text 0..0
* contained 0..0
* extension 0..0
* modifierExtension 0..0
* meta 0..1
* meta.versionId 0..0
* meta.lastUpdated 0..0
* meta.source 0..0
* meta.security 0..0
* meta.tag 0..0

RuleSet: CloseNote
* note 0..1
* note.extension 0..0
* note.author[x] 0..0
* note.time 0..0
* note.text 1..1
* note.text ^maxLength = 1024

// ---------------------------------------------------------------------------
// Closed Datatype Profiles (derived from IPS 2.0.1 datatypes / FHIR R4)
// ---------------------------------------------------------------------------
Invariant: shc2-coding-nonempty
Description: "Coding must have at least one of system, code, or display"
Severity: #error
Expression: "system.exists() or code.exists() or display.exists()"

Profile: Shc2IpsCoding
Parent: $IPS-Coding
Id: shc2-ips-coding
Title: "SHC2 IPS Closed Coding"
Description: "Closed Coding carrying only system, code, and display (max 512 chars each), matching ips-full."
* obeys shc2-coding-nonempty
* extension 0..0
* system 0..1
* system ^maxLength = 512
* version 0..0
* code 0..1
* code ^maxLength = 512
* display 0..1
* display ^maxLength = 512
* display.extension[translation] 0..0
* display.extension 0..0
* userSelected 0..0

Invariant: shc2-cc-nonempty
Description: "CodeableConcept must have at least one coding or text"
Severity: #error
Expression: "coding.exists() or text.exists()"

Profile: Shc2IpsCodeableConcept
Parent: $IPS-CC
Id: shc2-ips-codeable-concept
Title: "SHC2 IPS Closed CodeableConcept"
Description: "Closed CodeableConcept carrying up to 8 Shc2IpsCoding entries and/or text (max 512 chars), matching ips-full."
* obeys shc2-cc-nonempty
* extension 0..0
* coding 0..8
* coding only Shc2IpsCoding
* text 0..1
* text ^maxLength = 512
* text.extension[translation] 0..0
* text.extension 0..0

Profile: Shc2IpsQuantity
Parent: Quantity
Id: shc2-ips-quantity
Title: "SHC2 IPS Closed UCUM Quantity"
Description: "Closed exact-decimal UCUM Quantity with optional comparator, matching ips-full."
* extension 0..0
* value 1..1
* comparator 0..1
* unit 1..1
* unit ^maxLength = 64
* system 1..1
* system = $UCUM (exactly)
* code 1..1
* code ^maxLength = 64

Profile: Shc2IpsSimpleQuantity
Parent: SimpleQuantity
Id: shc2-ips-simple-quantity
Title: "SHC2 IPS Closed UCUM SimpleQuantity"
Description: "Closed exact-decimal UCUM SimpleQuantity (no comparator) for doseQuantity and referenceRange bounds."
* extension 0..0
* value 1..1
* unit 1..1
* unit ^maxLength = 64
* system 1..1
* system = $UCUM (exactly)
* code 1..1
* code ^maxLength = 64

Invariant: shc2-period-nonempty
Description: "Period must have at least start or end"
Severity: #error
Expression: "start.exists() or end.exists()"

Profile: Shc2IpsPeriod
Parent: Period
Id: shc2-ips-period
Title: "SHC2 IPS Closed Period"
Description: "Closed Period carrying start and/or end without extensions."
* obeys shc2-period-nonempty
* id 0..0
* extension 0..0
* start 0..1
* end 0..1

Profile: Shc2IpsSubsettedTag
Parent: Coding
Id: shc2-ips-subsetted-tag
Title: "SHC2 IPS Closed SUBSETTED Tag"
Description: "Closed Coding for the FHIR v3-ObservationValue SUBSETTED Bundle tag."
* extension 0..0
* system 1..1
* system = $OBS-VAL (exactly)
* version 0..0
* code 1..1
* code = #SUBSETTED (exactly)
* display 0..1
* display = "subsetted" (exactly)
* userSelected 0..0

// ---------------------------------------------------------------------------
// Closed ValueSets for Modifier, Status, Intent, and Empty-Reason Elements
// ---------------------------------------------------------------------------
ValueSet: Shc2IpsConditionVerificationStatusVS
Id: shc2-ips-condition-ver-status
Title: "SHC2 IPS Condition Verification Status (excludes entered-in-error)"
Description: "Condition verification statuses representable in a valid clinical IPS summary."
* $COND-VER#unconfirmed "Unconfirmed"
* $COND-VER#provisional "Provisional"
* $COND-VER#differential "Differential"
* $COND-VER#confirmed "Confirmed"
* $COND-VER#refuted "Refuted"

ValueSet: Shc2IpsAllergyVerificationStatusVS
Id: shc2-ips-allergy-ver-status
Title: "SHC2 IPS Allergy Verification Status (excludes entered-in-error)"
Description: "AllergyIntolerance verification statuses representable in ips-full."
* $ALLERGY-VER#unconfirmed "Unconfirmed"
* $ALLERGY-VER#confirmed "Confirmed"
* $ALLERGY-VER#refuted "Refuted"

ValueSet: Shc2IpsMedicationStatusVS
Id: shc2-ips-medication-status
Title: "SHC2 IPS MedicationStatement Status (excludes entered-in-error)"
Description: "MedicationStatement statuses allowed in closed IPS summaries."
* http://hl7.org/fhir/CodeSystem/medication-statement-status#active "Active"
* http://hl7.org/fhir/CodeSystem/medication-statement-status#completed "Completed"
* http://hl7.org/fhir/CodeSystem/medication-statement-status#intended "Intended"
* http://hl7.org/fhir/CodeSystem/medication-statement-status#stopped "Stopped"
* http://hl7.org/fhir/CodeSystem/medication-statement-status#on-hold "On Hold"
* http://hl7.org/fhir/CodeSystem/medication-statement-status#unknown "Unknown"
* http://hl7.org/fhir/CodeSystem/medication-statement-status#not-taken "Not Taken"

ValueSet: Shc2IpsMedicationRequestStatusVS
Id: shc2-ips-medication-request-status
Title: "SHC2 IPS MedicationRequest Status (excludes entered-in-error, cancelled, draft)"
Description: "MedicationRequest statuses allowed in closed IPS summaries."
* $MEDREQ-STATUS#active "Active"
* $MEDREQ-STATUS#on-hold "On Hold"
* $MEDREQ-STATUS#stopped "Stopped"
* $MEDREQ-STATUS#completed "Completed"
* $MEDREQ-STATUS#unknown "Unknown"

ValueSet: Shc2IpsMedicationRequestIntentVS
Id: shc2-ips-medication-request-intent
Title: "SHC2 IPS MedicationRequest Intent"
Description: "MedicationRequest intents allowed in closed IPS summaries."
* $MEDREQ-INTENT#order "Order"
* $MEDREQ-INTENT#plan "Plan"
* $MEDREQ-INTENT#instance-order "Instance Order"

ValueSet: Shc2IpsImmunizationStatusVS
Id: shc2-ips-immunization-status
Title: "SHC2 IPS Immunization Status (excludes entered-in-error)"
Description: "Immunization statuses allowed in closed IPS summaries."
* http://hl7.org/fhir/event-status#completed "Completed"
* http://hl7.org/fhir/event-status#not-done "Not Done"

ValueSet: Shc2IpsProcedureStatusVS
Id: shc2-ips-procedure-status
Title: "SHC2 IPS Procedure Status (excludes entered-in-error)"
Description: "Procedure statuses allowed in closed IPS summaries."
* http://hl7.org/fhir/event-status#preparation "Preparation"
* http://hl7.org/fhir/event-status#in-progress "In Progress"
* http://hl7.org/fhir/event-status#not-done "Not Done"
* http://hl7.org/fhir/event-status#on-hold "On Hold"
* http://hl7.org/fhir/event-status#stopped "Stopped"
* http://hl7.org/fhir/event-status#completed "Completed"
* http://hl7.org/fhir/event-status#unknown "Unknown"

ValueSet: Shc2IpsResultObservationStatusVS
Id: shc2-ips-result-obs-status
Title: "SHC2 IPS Result Observation Status (excludes entered-in-error)"
Description: "Diagnostic result observation statuses allowed in closed IPS summaries (matching IPS 2.0.1 results-status-uv-ips)."
* http://hl7.org/fhir/observation-status#final "Final"
* http://hl7.org/fhir/observation-status#preliminary "Preliminary"
* http://hl7.org/fhir/observation-status#amended "Amended"
* http://hl7.org/fhir/observation-status#corrected "Corrected"

ValueSet: Shc2IpsDeviceStatusVS
Id: shc2-ips-device-status
Title: "SHC2 IPS DeviceUseStatement Status (excludes entered-in-error)"
Description: "DeviceUseStatement statuses allowed in closed IPS summaries."
* http://hl7.org/fhir/device-statement-status#active "Active"
* http://hl7.org/fhir/device-statement-status#completed "Completed"
* http://hl7.org/fhir/device-statement-status#intended "Intended"
* http://hl7.org/fhir/device-statement-status#stopped "Stopped"
* http://hl7.org/fhir/device-statement-status#on-hold "On Hold"

ValueSet: Shc2IpsConsentStatusVS
Id: shc2-ips-consent-status
Title: "SHC2 IPS Consent Status (excludes entered-in-error)"
Description: "Consent statuses allowed in closed IPS Advance Directives."
* http://hl7.org/fhir/consent-state-codes#draft "Draft"
* http://hl7.org/fhir/consent-state-codes#proposed "Proposed"
* http://hl7.org/fhir/consent-state-codes#active "Active"
* http://hl7.org/fhir/consent-state-codes#rejected "Rejected"
* http://hl7.org/fhir/consent-state-codes#inactive "Inactive"

ValueSet: Shc2IpsEmptyReasonVS
Id: shc2-ips-empty-reason
Title: "SHC2 IPS Section Empty Reason"
Description: "Empty reason codes allowed on mandatory IPS Composition sections (Allergies, Medications, Problems)."
* $LIST-EMPTY#nilknown "Nil Known"
* $LIST-EMPTY#unavailable "Unavailable"
* $LIST-EMPTY#notasked "Not Asked"
* $LIST-EMPTY#closed "Closed"
