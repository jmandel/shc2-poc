// Reusable aliases, CodeSystem, Extension, closed datatype profiles, ValueSets, and RuleSets
// for SHC2 Eye Care Exam & Vision Prescription Closed Profiles (`eye-exam`).

Alias: $LOINC           = http://loinc.org
Alias: $SNOMED          = http://snomed.info/sct
Alias: $UCUM            = http://unitsofmeasure.org
Alias: $OBS-CAT         = http://terminology.hl7.org/CodeSystem/observation-category
Alias: $COND-CLIN       = http://terminology.hl7.org/CodeSystem/condition-clinical
Alias: $COND-VER        = http://terminology.hl7.org/CodeSystem/condition-ver-status
Alias: $COND-CAT        = http://terminology.hl7.org/CodeSystem/condition-category
Alias: $VISION-PROD     = http://terminology.hl7.org/CodeSystem/ex-visionprescriptionproduct
Alias: $US-NPI          = http://hl7.org/fhir/sid/us-npi
Alias: $DAR-EXT         = http://hl7.org/fhir/StructureDefinition/data-absent-reason
Alias: $BODY-SITE-EXT   = http://hl7.org/fhir/StructureDefinition/bodySite
Alias: $EYE-CS          = https://lab.smarthealth.cards/CodeSystem/eye-exam

// Upstream HL7 Eyes on FHIR (hl7.fhir.uv.eyecare#0.1.0) profiles
Alias: $EYECARE-BodyStructure = http://hl7.org/fhir/uv/eyecare/StructureDefinition/body-structure-eye
Alias: $EYECARE-Condition     = http://hl7.org/fhir/uv/eyecare/StructureDefinition/condition-base
Alias: $EYECARE-ObsBase       = http://hl7.org/fhir/uv/eyecare/StructureDefinition/observation-base
Alias: $EYECARE-IopObs        = http://hl7.org/fhir/uv/eyecare/StructureDefinition/observation-iop

// ---------------------------------------------------------------------------
// Local CodeSystem for ophthalmic metrics lacking standard LOINC/SNOMED codes
// ---------------------------------------------------------------------------
CodeSystem: Shc2EyeExamCS
Id: eye-exam
Title: "SHC2 Eye Exam Supplemental Codes"
Description: "Supplemental ophthalmic codes emitted by eye-exam for automated perimetry visual field indices (Mean Deviation, Pattern Standard Deviation), OCT peripapillary RNFL average thickness, and generic tonometry method."
* ^url = $EYE-CS
* ^content = #complete
* ^caseSensitive = true
* ^experimental = false

* #vf-mean-deviation "Visual field mean deviation"
* #vf-pattern-std-dev "Visual field pattern standard deviation"
* #oct-rnfl-avg-thickness "Peripapillary retinal nerve fiber layer average thickness by OCT"
* #other-tonometry "Other tonometry method"

// ---------------------------------------------------------------------------
// Authorized Extension: Optical Prescription Expiration Date
// ---------------------------------------------------------------------------
Extension: Shc2EyeExamRxExpiration
Id: shc2-eye-exam-rx-expiration
Title: "SHC2 Eye Exam VisionPrescription Expiration Date"
Description: "Calendar expiration date (YYYY-MM-DD) for an eyeglasses or contact lens VisionPrescription."
Context: VisionPrescription
* extension 0..0
* value[x] 1..1
* value[x] only date

// ---------------------------------------------------------------------------
// RuleSets: close standard Resource + DomainResource + Reference fields
// ---------------------------------------------------------------------------
RuleSet: CloseDomainResourceAllowExt
* implicitRules 0..0
* language 0..0
* text 0..0
* contained 0..0
* modifierExtension 0..0
* meta 0..1
* meta.extension 0..0
* meta.versionId 0..0
* meta.lastUpdated 0..0
* meta.source 0..0
* meta.security 0..0
* meta.tag 0..0

RuleSet: CloseDomainResource
* insert CloseDomainResourceAllowExt
* extension 0..0

RuleSet: CloseReference(path)
* {path}.id 0..0
* {path}.extension 0..0
* {path}.reference 1..1
* {path}.type 0..0
* {path}.identifier 0..0
* {path}.display 0..0

// ---------------------------------------------------------------------------
// Closed Datatype Profiles
// ---------------------------------------------------------------------------
Invariant: shc2-eye-coding-nonempty
Description: "Coding must have at least one of system, code, or display"
Severity: #error
Expression: "system.exists() or code.exists() or display.exists()"

Profile: Shc2EyeExamCoding
Parent: Coding
Id: shc2-eye-exam-coding
Title: "SHC2 Eye Exam Closed Coding"
Description: "Closed Coding carrying only system, code, and display."
* obeys shc2-eye-coding-nonempty
* extension 0..0
* system 0..1
* system ^maxLength = 128
* version 0..0
* code 0..1
* code ^maxLength = 64
* display 0..1
* display ^maxLength = 128
* userSelected 0..0

Invariant: shc2-eye-cc-nonempty
Description: "CodeableConcept must have at least one coding or text"
Severity: #error
Expression: "coding.exists() or text.exists()"

Profile: Shc2EyeExamCodeableConcept
Parent: CodeableConcept
Id: shc2-eye-exam-codeable-concept
Title: "SHC2 Eye Exam Closed CodeableConcept"
Description: "Closed CodeableConcept carrying up to 4 Shc2EyeExamCoding entries and/or text (max 160 chars)."
* obeys shc2-eye-cc-nonempty
* extension 0..0
* coding 0..4
* coding only Shc2EyeExamCoding
* text 0..1
* text ^maxLength = 160

Profile: Shc2EyeExamQuantity
Parent: Quantity
Id: shc2-eye-exam-quantity
Title: "SHC2 Eye Exam Closed UCUM Quantity"
Description: "Closed UCUM Quantity carrying exact decimal value, unit, system (UCUM), and code without comparator or extensions."
* extension 0..0
* value 1..1
* comparator 0..0
* unit 1..1
* unit ^maxLength = 32
* system 1..1
* system = $UCUM (exactly)
* code 1..1
* code ^maxLength = 32

Profile: Shc2EyeExamAnnotation
Parent: Annotation
Id: shc2-eye-exam-annotation
Title: "SHC2 Eye Exam Closed Annotation"
Description: "Closed Annotation carrying only note text (max 160 chars) without author or time."
* extension 0..0
* author[x] 0..0
* time 0..0
* text 1..1
* text ^maxLength = 160

// ---------------------------------------------------------------------------
// Closed ValueSets (all excluding entered-in-error)
// ---------------------------------------------------------------------------
ValueSet: Shc2EyeExamCondVerStatusVS
Id: shc2-eye-exam-cond-ver-status
Title: "SHC2 Eye Exam Condition Verification Status"
Description: "Permitted Condition.verificationStatus codes (excludes entered-in-error; includes unconfirmed per Eyes on FHIR Rule B)."
* $COND-VER#confirmed "Confirmed"
* $COND-VER#provisional "Provisional"
* $COND-VER#unconfirmed "Unconfirmed"
* $COND-VER#refuted "Refuted"

ValueSet: Shc2EyeExamBodyStructQualVS
Id: shc2-eye-exam-body-struct-qual
Title: "SHC2 Eye Exam BodyStructure Laterality Qualifiers"
Description: "SNOMED CT right/left laterality qualifiers for Eyes on FHIR BodyStructure stubs."
* $SNOMED#24028007 "Right"
* $SNOMED#7771000 "Left"

ValueSet: Shc2EyeExamEyeBodySiteVS
Id: shc2-eye-exam-eye-body-site
Title: "SHC2 Eye Exam Lateralized Eye Body Site"
Description: "SNOMED CT anatomical body structures for right eye (OD) and left eye (OS)."
* $SNOMED#1290032005 "Structure of right eye proper"
* $SNOMED#1290031003 "Structure of left eye proper"

ValueSet: Shc2EyeExamIopLoincVS
Id: shc2-eye-exam-iop-loinc
Title: "SHC2 Eye Exam Lateralized IOP LOINC Codes"
Description: "Lateralized LOINC codes for right eye and left eye intraocular pressure."
* $LOINC#79892-6 "Right eye Intraocular pressure"
* $LOINC#79893-4 "Left eye Intraocular pressure"

ValueSet: Shc2EyeExamPachymetryCodeVS
Id: shc2-eye-exam-pachymetry-code
Title: "SHC2 Eye Exam Pachymetry LOINC Codes"
Description: "Lateralized LOINC codes for central corneal thickness by pachymetry."
* $LOINC#79825-6 "Right cornea Central corneal thickness Pachymetry"
* $LOINC#79826-4 "Left cornea Central corneal thickness Pachymetry"

ValueSet: Shc2EyeExamVaCodeVS
Id: shc2-eye-exam-va-code
Title: "SHC2 Eye Exam Visual Acuity Codes"
Description: "LOINC and SNOMED CT codes for uncorrected, habitual/corrected (Eyes on FHIR SNOMED 397536007), and best-corrected visual acuity."
* $LOINC#79882-7 "Visual acuity uncorrected Right eye by Snellen eye chart"
* $LOINC#79883-5 "Visual acuity uncorrected Left eye by Snellen eye chart"
* $LOINC#79880-1 "Visual acuity best corrected Right eye by Snellen eye chart"
* $LOINC#79881-9 "Visual acuity best corrected Left eye by Snellen eye chart"
* $SNOMED#397536007 "Corrected visual acuity"

ValueSet: Shc2EyeExamRefractionCompCodeVS
Id: shc2-eye-exam-refraction-comp-code
Title: "SHC2 Eye Exam Clinical Refraction Component Codes"
Description: "SNOMED CT component codes for Eyes on FHIR clinical refraction (sphere, cylinder, axis)."
* $SNOMED#251795007 "Spherical lens power"
* $SNOMED#251797004 "Cylindrical lens power"
* $SNOMED#251799001 "Axis of cylinder"

ValueSet: Shc2EyeExamCdCodeVS
Id: shc2-eye-exam-cd-code
Title: "SHC2 Eye Exam Cup-to-Disc Ratio LOINC Codes"
Description: "Lateralized LOINC codes for optic nerve cup-to-disc ratio."
* $LOINC#71485-7 "Right optic nerve Cup-disc ratio by Ophthalmoscopy"
* $LOINC#71484-0 "Left optic nerve Cup-disc ratio by Ophthalmoscopy"

ValueSet: Shc2EyeExamVfCodeVS
Id: shc2-eye-exam-vf-code
Title: "SHC2 Eye Exam Visual Field Metric Codes"
Description: "Automated perimetry visual field metric codes (Mean Deviation and Pattern Standard Deviation)."
* $EYE-CS#vf-mean-deviation "Visual field mean deviation"
* $EYE-CS#vf-pattern-std-dev "Visual field pattern standard deviation"

ValueSet: Shc2EyeExamDurationUnitVS
Id: shc2-eye-exam-duration-unit
Title: "SHC2 Eye Exam Contact Lens Duration UCUM Units"
Description: "Permitted UCUM duration units for contact lens wear schedules."
* $UCUM#d "day"
* $UCUM#wk "week"
* $UCUM#mo "month"
* $UCUM#a "year"
