// Reusable aliases, CodeSystems, closed datatype profiles, ValueSets, and RuleSets
// for SHC2 Oncology mCODE Closed Profiles (`oncology-mcode`, derived from `hl7.fhir.us.mcode#4.0.0`).

Alias: $MCODE-Patient             = http://hl7.org/fhir/us/mcode/StructureDefinition/mcode-cancer-patient
Alias: $MCODE-PrimaryCancer       = http://hl7.org/fhir/us/mcode/StructureDefinition/mcode-primary-cancer-condition
Alias: $MCODE-SecondaryCancer     = http://hl7.org/fhir/us/mcode/StructureDefinition/mcode-secondary-cancer-condition
Alias: $MCODE-LateralityExt       = http://hl7.org/fhir/us/mcode/StructureDefinition/mcode-laterality-qualifier
Alias: $MCODE-HistologyMorphExt   = http://hl7.org/fhir/us/mcode/StructureDefinition/mcode-histology-morphology-behavior
Alias: $MCODE-CancerStage         = http://hl7.org/fhir/us/mcode/StructureDefinition/mcode-cancer-stage
Alias: $MCODE-TnmStageGroup       = http://hl7.org/fhir/us/mcode/StructureDefinition/mcode-tnm-stage-group
Alias: $MCODE-TnmPrimaryTumor     = http://hl7.org/fhir/us/mcode/StructureDefinition/mcode-tnm-primary-tumor-category
Alias: $MCODE-TnmRegionalNodes    = http://hl7.org/fhir/us/mcode/StructureDefinition/mcode-tnm-regional-nodes-category
Alias: $MCODE-TnmDistantMet       = http://hl7.org/fhir/us/mcode/StructureDefinition/mcode-tnm-distant-metastases-category
Alias: $MCODE-DiseaseStatus       = http://hl7.org/fhir/us/mcode/StructureDefinition/mcode-cancer-disease-status
Alias: $MCODE-DiseaseStatusEvExt  = http://hl7.org/fhir/us/mcode/StructureDefinition/mcode-cancer-disease-status-evidence-type
Alias: $MCODE-Ecog                = http://hl7.org/fhir/us/mcode/StructureDefinition/mcode-ecog-performance-status
Alias: $MCODE-Karnofsky           = http://hl7.org/fhir/us/mcode/StructureDefinition/mcode-karnofsky-performance-status
Alias: $MCODE-TumorMarker         = http://hl7.org/fhir/us/mcode/StructureDefinition/mcode-tumor-marker-test
Alias: $MCODE-GenomicVariant      = http://hl7.org/fhir/us/mcode/StructureDefinition/mcode-genomic-variant
Alias: $MCODE-ProcedureIntentExt  = http://hl7.org/fhir/us/mcode/StructureDefinition/mcode-procedure-intent
Alias: $MCODE-RtCourse            = http://hl7.org/fhir/us/mcode/StructureDefinition/mcode-radiotherapy-course-summary
Alias: $MCODE-RtSessionsExt       = http://hl7.org/fhir/us/mcode/StructureDefinition/mcode-radiotherapy-sessions
Alias: $MCODE-RtDoseExt           = http://hl7.org/fhir/us/mcode/StructureDefinition/mcode-radiotherapy-dose-delivered-to-volume
Alias: $MCODE-RtModTechExt        = http://hl7.org/fhir/us/mcode/StructureDefinition/mcode-radiotherapy-modality-and-technique
Alias: $MCODE-RtModalityExt       = http://hl7.org/fhir/us/mcode/StructureDefinition/mcode-radiotherapy-modality
Alias: $MCODE-RtTechniqueExt      = http://hl7.org/fhir/us/mcode/StructureDefinition/mcode-radiotherapy-technique
Alias: $MCODE-RtVolume            = http://hl7.org/fhir/us/mcode/StructureDefinition/mcode-radiotherapy-volume
Alias: $MCODE-Surgery             = http://hl7.org/fhir/us/mcode/StructureDefinition/mcode-cancer-related-surgical-procedure
Alias: $COND-RelatedExt           = http://hl7.org/fhir/StructureDefinition/condition-related

Alias: $SNOMED                    = http://snomed.info/sct
Alias: $LOINC                     = http://loinc.org
Alias: $UCUM                      = http://unitsofmeasure.org
Alias: $COND-CLIN                 = http://terminology.hl7.org/CodeSystem/condition-clinical
Alias: $COND-VER                  = http://terminology.hl7.org/CodeSystem/condition-ver-status
Alias: $COND-CAT                  = http://terminology.hl7.org/CodeSystem/condition-category
Alias: $OBS-CAT                   = http://terminology.hl7.org/CodeSystem/observation-category
Alias: $FLAG-CAT                  = http://terminology.hl7.org/CodeSystem/flag-category
Alias: $MED-STMT-STATUS           = http://hl7.org/fhir/CodeSystem/medication-statement-status
Alias: $EVENT-STATUS              = http://hl7.org/fhir/event-status
Alias: $CODEC-PROV-CS             = https://lab.smarthealth.cards/CodeSystem/codec-provenance

// ---------------------------------------------------------------------------
// Local CodeSystem for codec-derived safety Flag provenance
// ---------------------------------------------------------------------------
CodeSystem: Shc2OncologyCodecProvenanceCS
Id: codec-provenance
Title: "SHC2 Codec Provenance"
Description: "Provenance tags distinguishing deterministically codec-synthesized safety resources from primary clinical inputs."
* ^url = $CODEC-PROV-CS
* ^content = #complete
* ^caseSensitive = true
* ^experimental = false
* #codec-derived "Synthesized by deterministic WASM codec for immune checkpoint inhibitor safety"

// ---------------------------------------------------------------------------
// RuleSets: close standard Resource + DomainResource envelope fields
// ---------------------------------------------------------------------------
RuleSet: CloseOncDomainResource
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

RuleSet: CloseOncDomainResourceWithExt
* implicitRules 0..0
* language 0..0
* text 0..0
* contained 0..0
* modifierExtension 0..0
* meta 0..1
* meta.versionId 0..0
* meta.lastUpdated 0..0
* meta.source 0..0
* meta.security 0..0
* meta.tag 0..0

RuleSet: CloseOncDerivedDomainResource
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
* meta.tag 0..1
* meta.tag only Shc2OncologyMcodeCoding

// ---------------------------------------------------------------------------
// Closed Datatype Profiles
// ---------------------------------------------------------------------------
Invariant: shc2-onc-coding-nonempty
Description: "Coding must have at least one of system, code, or display"
Severity: #error
Expression: "system.exists() or code.exists() or display.exists()"

Profile: Shc2OncologyMcodeCoding
Parent: Coding
Id: shc2-oncology-mcode-coding
Title: "SHC2 Oncology mCODE Closed Coding"
Description: "Closed Coding carrying only system, code, and display."
* obeys shc2-onc-coding-nonempty
* extension 0..0
* system 0..1
* system ^maxLength = 128
* version 0..0
* code 0..1
* code ^maxLength = 64
* display 0..1
* display ^maxLength = 160
* userSelected 0..0

Invariant: shc2-onc-cc-nonempty
Description: "CodeableConcept must have at least one coding or text"
Severity: #error
Expression: "coding.exists() or text.exists()"

Profile: Shc2OncologyMcodeCodeableConcept
Parent: CodeableConcept
Id: shc2-oncology-mcode-codeable-concept
Title: "SHC2 Oncology mCODE Closed CodeableConcept"
Description: "Closed CodeableConcept carrying up to 4 Shc2OncologyMcodeCoding entries and/or text."
* obeys shc2-onc-cc-nonempty
* extension 0..0
* coding 0..4
* coding only Shc2OncologyMcodeCoding
* text 0..1
* text ^maxLength = 256

Profile: Shc2OncologyMcodeIdentifier
Parent: Identifier
Id: shc2-oncology-mcode-identifier
Title: "SHC2 Oncology mCODE Closed Identifier"
Description: "Closed Identifier carrying optional system and required value."
* extension 0..0
* use 0..0
* type 0..0
* system 0..1
* system ^maxLength = 128
* value 1..1
* value ^maxLength = 128
* period 0..0
* assigner 0..0

Profile: Shc2OncologyMcodePatientIdentifier
Parent: Identifier
Id: shc2-oncology-mcode-patient-identifier
Title: "SHC2 Oncology mCODE Closed Patient Identifier"
Description: "Closed Patient Identifier requiring both system and value (US Core / mCODE CancerPatient)."
* extension 0..0
* use 0..0
* type 0..0
* system 1..1
* system ^maxLength = 128
* value 1..1
* value ^maxLength = 128
* period 0..0
* assigner 0..0

Profile: Shc2OncologyMcodePeriod
Parent: Period
Id: shc2-oncology-mcode-period
Title: "SHC2 Oncology mCODE Closed Period"
Description: "Closed Period requiring start and optional end without extensions."
* id 0..0
* extension 0..0
* start 1..1
* end 0..1

Profile: Shc2OncologyMcodeAnnotation
Parent: Annotation
Id: shc2-oncology-mcode-annotation
Title: "SHC2 Oncology mCODE Closed Annotation"
Description: "Closed Annotation carrying only note text without author or time."
* extension 0..0
* author[x] 0..0
* time 0..0
* text 1..1
* text ^maxLength = 256

Profile: Shc2OncologyMcodePhoneContactPoint
Parent: ContactPoint
Id: shc2-oncology-mcode-phone
Title: "SHC2 Oncology mCODE Closed Phone ContactPoint"
Description: "Closed ContactPoint restricted to phone system and value."
* extension 0..0
* system 1..1
* system = #phone (exactly)
* value 1..1
* value ^maxLength = 40
* use 0..0
* rank 0..0
* period 0..0

Profile: Shc2OncologyMcodeQuantity
Parent: Quantity
Id: shc2-oncology-mcode-quantity
Title: "SHC2 Oncology mCODE Closed Quantity"
Description: "Closed exact-decimal Quantity with optional comparator, unit, system, and code for quantitative TumorMarkerTest results (e.g., Oncotype DX, TMB, PSA)."
* extension 0..0
* value 1..1
* comparator 0..1
* unit 0..1
* unit ^maxLength = 64
* system 0..1
* system ^maxLength = 128
* code 0..1
* code ^maxLength = 64

// ---------------------------------------------------------------------------
// Closed ValueSets
// ---------------------------------------------------------------------------
ValueSet: Shc2OncologyMcodeConditionClinicalStatusVS
Id: shc2-oncology-mcode-condition-clinical-status
Title: "SHC2 Oncology mCODE Condition Clinical Statuses"
Description: "Complete FHIR R4 Condition clinicalStatus ValueSet (active, recurrence, relapse, inactive, remission, resolved)."
* $COND-CLIN#active "Active"
* $COND-CLIN#recurrence "Recurrence"
* $COND-CLIN#relapse "Relapse"
* $COND-CLIN#inactive "Inactive"
* $COND-CLIN#remission "Remission"
* $COND-CLIN#resolved "Resolved"
ValueSet: Shc2OncologyMcodeMedicationStatusVS
Id: shc2-oncology-mcode-medication-status
Title: "SHC2 Oncology mCODE Active/Historical MedicationStatement Statuses"
Description: "FHIR R4 MedicationStatement statuses excluding entered-in-error."
* $MED-STMT-STATUS#active "Active"
* $MED-STMT-STATUS#completed "Completed"
* $MED-STMT-STATUS#intended "Intended"
* $MED-STMT-STATUS#stopped "Stopped"
* $MED-STMT-STATUS#on-hold "On Hold"
* $MED-STMT-STATUS#unknown "Unknown"
* $MED-STMT-STATUS#not-taken "Not Taken"

ValueSet: Shc2OncologyMcodeRtStatusVS
Id: shc2-oncology-mcode-rt-status
Title: "SHC2 Oncology mCODE Radiotherapy Course Statuses"
Description: "Radiotherapy course statuses emitted by oncology-mcode (completed or in-progress)."
* $EVENT-STATUS#completed "Completed"
* $EVENT-STATUS#in-progress "In Progress"
