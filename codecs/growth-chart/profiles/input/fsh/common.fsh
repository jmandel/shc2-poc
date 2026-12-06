// Reusable aliases, CodeSystems, closed datatype profiles, ValueSets, and RuleSets
// for SHC2 Pediatric Growth Chart Closed Profiles (`growth-chart`).

Alias: $R4-BODYHEIGHT = http://hl7.org/fhir/StructureDefinition/bodyheight
Alias: $R4-BODYWEIGHT = http://hl7.org/fhir/StructureDefinition/bodyweight
Alias: $R4-BMI        = http://hl7.org/fhir/StructureDefinition/bmi
Alias: $R4-HEADCIRCUM = http://hl7.org/fhir/StructureDefinition/headcircum

Alias: $LOINC         = http://loinc.org
Alias: $UCUM          = http://unitsofmeasure.org
Alias: $OBS-CAT       = http://terminology.hl7.org/CodeSystem/observation-category
Alias: $GROWTH-CS     = https://lab.smarthealth.cards/CodeSystem/growth-chart
Alias: $CODEC-PROV-CS = https://lab.smarthealth.cards/CodeSystem/codec-provenance

// ---------------------------------------------------------------------------
// Local CodeSystems used by growth-chart
// ---------------------------------------------------------------------------
CodeSystem: Shc2GrowthChartCS
Id: growth-chart
Title: "SHC2 Growth Chart Supplemental Codes"
Description: "Supplemental pediatric growth reference codes emitted by the growth-chart codec."
* ^url = $GROWTH-CS
* ^content = #complete
* ^caseSensitive = true
* ^experimental = false
* #mid-parental-height "Mid-parental target height"

CodeSystem: Shc2CodecProvenanceCS
Id: codec-provenance
Title: "SHC2 Codec Provenance"
Description: "Provenance tags distinguishing deterministically codec-synthesized summary resources from raw clinical inputs."
* ^url = $CODEC-PROV-CS
* ^content = #complete
* ^caseSensitive = true
* ^experimental = false
* #codec-derived "Computed deterministically by WASM codec from height and weight"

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
* meta 1..1
* meta.versionId 0..0
* meta.lastUpdated 0..0
* meta.source 0..0
* meta.security 0..0
* meta.tag 1..1
* meta.tag only Shc2GrowthChartCoding
* meta.tag = $CODEC-PROV-CS#codec-derived

// ---------------------------------------------------------------------------
// Closed Datatype Profiles
// ---------------------------------------------------------------------------
Profile: Shc2GrowthChartCoding
Parent: Coding
Id: shc2-growth-chart-coding
Title: "SHC2 Growth Chart Closed Coding"
Description: "Closed Coding carrying required system and code plus optional display."
* extension 0..0
* system 1..1
* system ^maxLength = 128
* version 0..0
* code 1..1
* code ^maxLength = 64
* display 0..1
* display ^maxLength = 128
* userSelected 0..0

Profile: Shc2GrowthChartCodeableConcept
Parent: CodeableConcept
Id: shc2-growth-chart-codeable-concept
Title: "SHC2 Growth Chart Closed CodeableConcept"
Description: "Closed CodeableConcept carrying 1 to 2 Shc2GrowthChartCoding entries and optional text."
* extension 0..0
* coding 1..2
* coding only Shc2GrowthChartCoding
* text 0..1
* text ^maxLength = 128

Profile: Shc2GrowthChartQuantity
Parent: Quantity
Id: shc2-growth-chart-quantity
Title: "SHC2 Growth Chart Closed UCUM Quantity"
Description: "Closed UCUM Quantity carrying value, unit, system (UCUM), and code without comparator or extensions."
* extension 0..0
* value 1..1
* comparator 0..0
* unit 1..1
* unit ^maxLength = 16
* system 1..1
* system = $UCUM (exactly)
* code 1..1
* code ^maxLength = 16

Profile: Shc2GrowthChartAnnotation
Parent: Annotation
Id: shc2-growth-chart-annotation
Title: "SHC2 Growth Chart Closed Annotation"
Description: "Closed Annotation carrying only note text (1..160 UTF-8 bytes) without author or time."
* extension 0..0
* author[x] 0..0
* time 0..0
* text 1..1
* text ^maxLength = 160

// ---------------------------------------------------------------------------
// Closed ValueSets
// ---------------------------------------------------------------------------
ValueSet: Shc2GrowthChartGaUnitVS
Id: shc2-growth-chart-ga-unit
Title: "SHC2 Growth Chart Gestational Age Units"
Description: "UCUM units permitted for gestational age at birth in growth-chart (completed weeks or total days)."
* $UCUM#wk "wk"
* $UCUM#d "d"
