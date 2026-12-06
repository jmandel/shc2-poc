// Reusable aliases, closed datatype profiles, and RuleSets for SHC2 CGM/AGP Closed Profiles.
// Derived directly from HL7 FHIR CGM IG 1.0.0 (hl7.fhir.uv.cgm#1.0.0) and FHIR R4 (4.0.1).

Alias: $CGM-Device           = http://hl7.org/fhir/uv/cgm/StructureDefinition/cgm-device
Alias: $CGM-SensorReading    = http://hl7.org/fhir/uv/cgm/StructureDefinition/cgm-sensor-reading-mass-per-volume
Alias: $CGM-Summary          = http://hl7.org/fhir/uv/cgm/StructureDefinition/cgm-summary
Alias: $CGM-MeanGlucose      = http://hl7.org/fhir/uv/cgm/StructureDefinition/cgm-summary-mean-glucose-mass-per-volume
Alias: $CGM-TimesInRanges    = http://hl7.org/fhir/uv/cgm/StructureDefinition/cgm-summary-times-in-ranges
Alias: $CGM-Gmi              = http://hl7.org/fhir/uv/cgm/StructureDefinition/cgm-summary-gmi
Alias: $CGM-Cv               = http://hl7.org/fhir/uv/cgm/StructureDefinition/cgm-summary-coefficient-of-variation
Alias: $CGM-DaysOfWear       = http://hl7.org/fhir/uv/cgm/StructureDefinition/cgm-summary-days-of-wear
Alias: $CGM-SensorActivePct  = http://hl7.org/fhir/uv/cgm/StructureDefinition/cgm-summary-sensor-active-percentage

Alias: $LOINC                = http://loinc.org
Alias: $UCUM                 = http://unitsofmeasure.org
Alias: $OBS-CAT              = http://terminology.hl7.org/CodeSystem/observation-category
Alias: $CODEC-PROV           = https://lab.smarthealth.cards/CodeSystem/codec-provenance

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
* extension 0..0
* modifierExtension 0..0
* meta 0..1
* meta.versionId 0..0
* meta.lastUpdated 0..0
* meta.source 0..0
* meta.security 0..0
* meta.tag 0..1
* meta.tag only Shc2CgmProvenanceTag

// ---------------------------------------------------------------------------
// Closed Datatype Profiles
// ---------------------------------------------------------------------------
Profile: Shc2CgmIdentifier
Parent: Identifier
Id: shc2-cgm-agp-identifier
Title: "SHC2 CGM/AGP Closed Identifier"
Description: "Closed FHIR R4 Identifier carrying optional system and required value (max 256 chars each)."
* extension 0..0
* use 0..0
* type 0..0
* system 0..1
* system ^maxLength = 256
* value 1..1
* value ^maxLength = 256
* period 0..0
* assigner 0..0

Profile: Shc2CgmCoding
Parent: Coding
Id: shc2-cgm-agp-coding
Title: "SHC2 CGM/AGP Closed Coding"
Description: "Closed FHIR R4 Coding carrying system, code, and optional display."
* extension 0..0
* system 1..1
* version 0..0
* code 1..1
* display 0..1
* userSelected 0..0

Profile: Shc2CgmProvenanceTag
Parent: Coding
Id: shc2-cgm-agp-provenance-tag
Title: "SHC2 CGM/AGP Codec-Derived Provenance Tag"
Description: "Closed Coding restricting derived CGM summary meta.tag to codec-provenance#codec-derived."
* extension 0..0
* system 1..1
* system = $CODEC-PROV (exactly)
* version 0..0
* code 1..1
* code = #codec-derived (exactly)
* display 0..1
* userSelected 0..0

Profile: Shc2CgmCodeableConcept
Parent: CodeableConcept
Id: shc2-cgm-agp-codeable-concept
Title: "SHC2 CGM/AGP Closed CodeableConcept"
Description: "Closed CodeableConcept carrying a single Shc2CgmCoding without text or extensions."
* extension 0..0
* coding 1..1
* coding only Shc2CgmCoding
* text 0..0

Profile: Shc2CgmPeriod
Parent: Period
Id: shc2-cgm-agp-period
Title: "SHC2 CGM/AGP Closed Period"
Description: "Closed Period requiring both start and end timestamps without extensions."
* extension 0..0
* start 1..1
* end 1..1

Profile: Shc2CgmQuantity
Parent: Quantity
Id: shc2-cgm-agp-quantity
Title: "SHC2 CGM/AGP Closed UCUM Quantity"
Description: "Closed exact UCUM Quantity with no comparator or extensions."
* extension 0..0
* value 1..1
* comparator 0..0
* unit 1..1
* system 1..1
* system = $UCUM (exactly)
* code 1..1
