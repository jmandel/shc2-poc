// Reusable aliases, CodeSystem, closed datatype profiles, ValueSets, and RuleSets
// for SHC2 Cardiac Implantable Electronic Device (CIED) Closed Profiles (`cied-implant`).

Alias: $USCORE-Device   = http://hl7.org/fhir/us/core/StructureDefinition/us-core-implantable-device
Alias: $USCORE-Patient  = http://hl7.org/fhir/us/core/StructureDefinition/us-core-patient
Alias: $USCORE-Org      = http://hl7.org/fhir/us/core/StructureDefinition/us-core-organization

Alias: $SNOMED          = http://snomed.info/sct
Alias: $MDC             = urn:iso:std:iso:11073:10101
Alias: $UCUM            = http://unitsofmeasure.org
Alias: $OBS-CAT         = http://terminology.hl7.org/CodeSystem/observation-category
Alias: $DEVICE-STATUS   = http://hl7.org/fhir/device-status
Alias: $CIED-CS         = https://lab.smarthealth.cards/CodeSystem/cied-implant

// ---------------------------------------------------------------------------
// Local CodeSystem for CIED concepts lacking ISO/IEEE 11073-10101 or SNOMED CT codes
// ---------------------------------------------------------------------------
CodeSystem: Shc2CiedImplantCS
Id: cied-implant
Title: "SHC2 CIED Implant Supplemental Codes"
Description: "Supplemental codes emitted by cied-implant for MRI safety status/conditions, pacemaker dependence, tachycardia rate zones, CRT pacing modes, magnet response, implant site qualifiers, lead channel measurements, and supplemental lead statuses/chambers."
* ^url = $CIED-CS
* ^content = #complete
* ^caseSensitive = true
* ^experimental = false

// MRI safety observation, property, status values, and conditional scan parameters
* #mri-safety-status "MRI safety status"
* #mr-conditional "MR Conditional"
* #mr-unsafe "MR Unsafe"
* #mr-safe "MR Safe"
* #mri-safety-unknown "MRI Safety Information Unknown"
* #mri-max-static-field "Maximum static magnetic field strength"
* #mri-whole-body-allowed "Whole-body MRI scan allowed"
* #mri-max-whole-body-sar "Maximum whole-body SAR"
* #mri-mode-required "MRI programming mode required"
* #mri-abandoned-leads-present "Abandoned leads present"

// Pacemaker dependence observation
* #pacemaker-dependent "Pacemaker dependent"

// Programmed tachycardia detection zone rate thresholds (bpm)
* #vt-detection-zone-rate "VT detection zone rate"
* #vf-detection-zone-rate "VF detection zone rate"

// CRT pacing modes not separately enumerated in MDC_IDC_ENUM_BRADY_MODE
* #pacing-mode-crt-ddd "CRT-DDD"
* #pacing-mode-crt-dddr "CRT-DDDR"

// Magnet response behaviors
* #magnet-async-pacing "Asynchronous pacing"
* #magnet-tachy-inhibit "Tachycardia therapy inhibited"
* #magnet-monitor-only "Monitor only"
* #magnet-off "Magnet response off"

// Generator anatomical pocket / implant site qualifiers
* #site-left-pectoral "Left pectoral"
* #site-right-pectoral "Right pectoral"
* #site-abdominal "Abdominal"
* #site-left-midaxillary "Left midaxillary"
* #site-intracardiac-rv "Intracardiac right ventricle"

// Supplemental lead chamber locations beyond MDC RA/RV/LV
* #chamber-his-bundle "His bundle"
* #chamber-lbbap "Left bundle branch area"
* #chamber-subcutaneous "Subcutaneous"

// Supplemental lead connection statuses beyond MDC Connected/Abandoned
* #lead-status-capped "Capped"
* #lead-status-extracted "Extracted"
* #lead-status-unknown "Unknown"

// Supplemental lead polarity beyond MDC UNI/BI/QUAD
* #polarity-integrated-bipolar "Integrated bipolar"

// Supplemental lead function qualifier
* #lead-function-sensing-only "Sensing-only lead"

// Lead channel electrical measurements panel & component discriminators
* #lead-channel-measurements "Lead channel electrical measurements"
* #lead-impedance "Lead impedance"
* #lead-pacing-threshold "Pacing capture threshold"
* #lead-sensing-amplitude "Intrinsic sensing amplitude"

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

// ---------------------------------------------------------------------------
// Closed Datatype Profiles
// ---------------------------------------------------------------------------
Invariant: shc2-cied-coding-nonempty
Description: "Coding must have at least one of system, code, or display"
Severity: #error
Expression: "system.exists() or code.exists() or display.exists()"

Profile: Shc2CiedImplantCoding
Parent: Coding
Id: shc2-cied-implant-coding
Title: "SHC2 CIED Implant Closed Coding"
Description: "Closed Coding carrying only system, code, and display."
* obeys shc2-cied-coding-nonempty
* extension 0..0
* system 0..1
* system ^maxLength = 128
* version 0..0
* code 0..1
* code ^maxLength = 64
* display 0..1
* display ^maxLength = 128
* userSelected 0..0

Invariant: shc2-cied-cc-nonempty
Description: "CodeableConcept must have at least one coding or text"
Severity: #error
Expression: "coding.exists() or text.exists()"

Profile: Shc2CiedImplantCodeableConcept
Parent: CodeableConcept
Id: shc2-cied-implant-codeable-concept
Title: "SHC2 CIED Implant Closed CodeableConcept"
Description: "Closed CodeableConcept carrying up to 4 Shc2CiedImplantCoding entries and/or text (max 240 chars)."
* obeys shc2-cied-cc-nonempty
* extension 0..0
* coding 0..4
* coding only Shc2CiedImplantCoding
* text 0..1
* text ^maxLength = 240

Profile: Shc2CiedImplantQuantity
Parent: Quantity
Id: shc2-cied-implant-quantity
Title: "SHC2 CIED Implant Closed UCUM Quantity"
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

Profile: Shc2CiedImplantIdentifier
Parent: Identifier
Id: shc2-cied-implant-identifier
Title: "SHC2 CIED Implant Closed Identifier"
Description: "Closed Identifier carrying optional system and required value (max 128 chars each)."
* extension 0..0
* use 0..0
* type 0..0
* system 0..1
* system ^maxLength = 128
* value 1..1
* value ^maxLength = 128
* period 0..0
* assigner 0..0

Profile: Shc2CiedImplantAnnotation
Parent: Annotation
Id: shc2-cied-implant-annotation
Title: "SHC2 CIED Implant Closed Annotation"
Description: "Closed Annotation carrying only note text (max 160 chars) without author or time."
* extension 0..0
* author[x] 0..0
* time 0..0
* text 1..1
* text ^maxLength = 160

// ---------------------------------------------------------------------------
// Closed ValueSets
// ---------------------------------------------------------------------------
ValueSet: Shc2CiedImplantLeadDeviceStatusVS
Id: shc2-cied-implant-lead-device-status
Title: "SHC2 CIED Implant Lead Device Status"
Description: "Permitted FHIR Device.status values for CIED leads (excludes entered-in-error)."
* $DEVICE-STATUS#active "Active"
* $DEVICE-STATUS#inactive "Inactive"
* $DEVICE-STATUS#unknown "Unknown"
