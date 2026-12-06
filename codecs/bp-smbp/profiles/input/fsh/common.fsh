// Reusable aliases, CodeSystems, closed datatype profiles, ValueSets, and RuleSets
// for SHC2 Home Blood Pressure / SMBP Closed Profiles (`bp-smbp`).

Alias: $CARDX-AvgSmbp    = http://hl7.org/fhir/uv/cardx-htn-mng/StructureDefinition/average-smbp
Alias: $CARDX-Smbp       = http://hl7.org/fhir/uv/cardx-htn-mng/StructureDefinition/self-measured-bp
Alias: $CARDX-Hr         = http://hl7.org/fhir/uv/cardx-htn-mng/StructureDefinition/smbp-associated-heart-rate
Alias: $CARDX-NumMeasExt = http://hl7.org/fhir/uv/cardx-htn-mng/StructureDefinition/NumberOfMeasurementsExt

Alias: $LOINC            = http://loinc.org
Alias: $UCUM             = http://unitsofmeasure.org
Alias: $SNOMED           = http://snomed.info/sct
Alias: $MDC              = urn:iso:std:iso:11073:10101
Alias: $OBS-CAT          = http://terminology.hl7.org/CodeSystem/observation-category
Alias: $OBS-INTERP       = http://terminology.hl7.org/CodeSystem/v3-ObservationInterpretation
Alias: $BP-SMBP-CS       = https://lab.smarthealth.cards/CodeSystem/bp-smbp
Alias: $CODEC-PROV-CS    = https://lab.smarthealth.cards/CodeSystem/codec-provenance

// ---------------------------------------------------------------------------
// Local CodeSystems used by bp-smbp
// ---------------------------------------------------------------------------
CodeSystem: Shc2BpSmbpCS
Id: bp-smbp
Title: "SHC2 BP-SMBP Supplemental Codes"
Description: "Supplemental codes emitted by the bp-smbp codec for ACC/AHA 2017 BP categories, cuff sizes, and irregular pulse detection."
* ^url = $BP-SMBP-CS
* ^content = #complete
* ^caseSensitive = true
* ^experimental = false
* #acc-aha-2017-bp-category "ACC/AHA 2017 Blood Pressure Category"
* #normal "Normal"
* #elevated "Elevated"
* #stage-1-hypertension "Stage 1 Hypertension"
* #stage-2-hypertension "Stage 2 Hypertension"
* #hypertensive-crisis "Hypertensive Crisis"
* #cuff-pediatric "Pediatric"
* #cuff-small "Small adult"
* #cuff-standard "Standard adult"
* #cuff-large "Large adult"
* #cuff-xl "Extra-large adult"
* #irregular-pulse "Irregular pulse detected"

CodeSystem: Shc2CodecProvenanceCS
Id: codec-provenance
Title: "SHC2 Codec Provenance"
Description: "Provenance tags distinguishing deterministically codec-synthesized summary resources from raw clinical inputs."
* ^url = $CODEC-PROV-CS
* ^content = #complete
* ^caseSensitive = true
* ^experimental = false
* #codec-derived "Computed deterministically by WASM codec from raw home BP readings"

// ---------------------------------------------------------------------------
// RuleSets: close standard Resource + DomainResource envelope fields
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

RuleSet: CloseDerivedDomainResource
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
* meta.tag 0..1
* meta.tag only Shc2BpSmbpCoding

// ---------------------------------------------------------------------------
// Closed Datatype Profiles
// ---------------------------------------------------------------------------
Invariant: shc2-bp-coding-nonempty
Description: "Coding must have at least one of system, code, or display"
Severity: #error
Expression: "system.exists() or code.exists() or display.exists()"

Profile: Shc2BpSmbpCoding
Parent: Coding
Id: shc2-bp-smbp-coding
Title: "SHC2 BP-SMBP Closed Coding"
Description: "Closed Coding carrying only system, code, and display, matching bp-smbp."
* obeys shc2-bp-coding-nonempty
* extension 0..0
* system 0..1
* system ^maxLength = 128
* version 0..0
* code 0..1
* code ^maxLength = 64
* display 0..1
* display ^maxLength = 128
* userSelected 0..0

Invariant: shc2-bp-cc-nonempty
Description: "CodeableConcept must have at least one coding or text"
Severity: #error
Expression: "coding.exists() or text.exists()"

Profile: Shc2BpSmbpCodeableConcept
Parent: CodeableConcept
Id: shc2-bp-smbp-codeable-concept
Title: "SHC2 BP-SMBP Closed CodeableConcept"
Description: "Closed CodeableConcept carrying up to 4 Shc2BpSmbpCoding entries and/or text (max 240 chars), matching bp-smbp."
* obeys shc2-bp-cc-nonempty
* extension 0..0
* coding 0..4
* coding only Shc2BpSmbpCoding
* text 0..1
* text ^maxLength = 240

Profile: Shc2BpSmbpQuantity
Parent: Quantity
Id: shc2-bp-smbp-quantity
Title: "SHC2 BP-SMBP Closed UCUM Quantity"
Description: "Closed UCUM Quantity carrying value, optional comparator, unit, system (UCUM), and code."
* extension 0..0
* value 1..1
* comparator 0..1
* unit 1..1
* unit ^maxLength = 32
* system 1..1
* system = $UCUM (exactly)
* code 1..1
* code ^maxLength = 32

Profile: Shc2BpSmbpPeriod
Parent: Period
Id: shc2-bp-smbp-period
Title: "SHC2 BP-SMBP Closed Period"
Description: "Closed Period requiring both start and end without extensions."
* id 0..0
* extension 0..0
* start 1..1
* end 1..1

Profile: Shc2BpSmbpIdentifier
Parent: Identifier
Id: shc2-bp-smbp-identifier
Title: "SHC2 BP-SMBP Closed Identifier"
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

Profile: Shc2BpSmbpAnnotation
Parent: Annotation
Id: shc2-bp-smbp-annotation
Title: "SHC2 BP-SMBP Closed Annotation"
Description: "Closed Annotation carrying only note text without author or time."
* extension 0..0
* author[x] 0..0
* time 0..0
* text 1..1

// ---------------------------------------------------------------------------
// Closed ValueSets
// ---------------------------------------------------------------------------
ValueSet: Shc2BpSmbpCategoryValueVS
Id: shc2-bp-smbp-category-value
Title: "SHC2 BP-SMBP ACC/AHA 2017 Category Values"
Description: "ACC/AHA 2017 blood pressure categories emitted by bp-smbp."
* $BP-SMBP-CS#normal "Normal"
* $BP-SMBP-CS#elevated "Elevated"
* $BP-SMBP-CS#stage-1-hypertension "Stage 1 Hypertension"
* $BP-SMBP-CS#stage-2-hypertension "Stage 2 Hypertension"
* $BP-SMBP-CS#hypertensive-crisis "Hypertensive Crisis"

ValueSet: Shc2BpSmbpInterpretationVS
Id: shc2-bp-smbp-interpretation
Title: "SHC2 BP-SMBP Observation Interpretation"
Description: "HL7 v3 ObservationInterpretation codes emitted on bp-smbp summary Observations."
* $OBS-INTERP#N "Normal"
* $OBS-INTERP#A "Abnormal"
* $OBS-INTERP#H "High"
* $OBS-INTERP#HH "Critical high"
