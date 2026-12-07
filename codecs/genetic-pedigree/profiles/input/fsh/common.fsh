// Reusable aliases, CodeSystems, ValueSets, closed datatype profiles, and RuleSets
// for SHC2 Genetic Pedigree Closed Profiles (`genetic-pedigree`, base FHIR R4 4.0.1).

Alias: $LOINC           = http://loinc.org
Alias: $SNOMED          = http://snomed.info/sct
Alias: $UCUM            = http://unitsofmeasure.org
Alias: $HGNC            = http://www.genenames.org/geneId
Alias: $ROLE            = http://terminology.hl7.org/CodeSystem/v3-RoleCode
Alias: $GENDER          = http://hl7.org/fhir/administrative-gender
Alias: $HIST-STATUS     = http://hl7.org/fhir/history-status
Alias: $COND-CLIN       = http://terminology.hl7.org/CodeSystem/condition-clinical
Alias: $COND-VER        = http://terminology.hl7.org/CodeSystem/condition-ver-status
Alias: $OBS-CAT         = http://terminology.hl7.org/CodeSystem/observation-category
Alias: $V2-0074         = http://terminology.hl7.org/CodeSystem/v2-0074
Alias: $PED-VAR-STATUS  = https://lab.smarthealth.cards/CodeSystem/pedigree-variant-status
Alias: $GEN-Variant     = http://hl7.org/fhir/uv/genomics-reporting/StructureDefinition/variant

// ---------------------------------------------------------------------------
// Local CodeSystem for pedigree-specific variant segregation statuses
// ---------------------------------------------------------------------------
CodeSystem: PedigreeVariantStatusCS
Id: pedigree-variant-status
Title: "SHC2 Pedigree Variant Segregation Status"
Description: "Pedigree-specific familial variant segregation statuses supplementing LOINC clinical significance answer codes."
* ^url = $PED-VAR-STATUS
* ^content = #complete
* ^caseSensitive = true
* ^experimental = false
* #obligate-carrier "Obligate carrier" "Obligate carrier inferred from pedigree segregation."
* #negative-tested "Tested negative for familial variant" "Tested negative for the known familial variant (absent)."
* #carrier "Carrier" "Confirmed heterozygous or hemizygous variant carrier."

// ---------------------------------------------------------------------------
// Closed ValueSets
// ---------------------------------------------------------------------------
ValueSet: Shc2GeneticPedigreeFmhStatusVS
Id: shc2-genetic-pedigree-fmh-status
Title: "SHC2 Genetic Pedigree FamilyMemberHistory Status"
Description: "Allowed FHIR R4 FamilyMemberHistory statuses excluding entered-in-error."
* ^experimental = false
* $HIST-STATUS#completed "Completed"
* $HIST-STATUS#partial "Partial"
* $HIST-STATUS#health-unknown "Health Unknown"

ValueSet: Shc2GeneticPedigreeVariantPresenceVS
Id: shc2-genetic-pedigree-variant-presence
Title: "SHC2 Genetic Pedigree Variant Presence"
Description: "LOINC presence/absence answer codes emitted on proband genetic variant Observations."
* ^experimental = false
* $LOINC#LA9633-4 "Present"
* $LOINC#LA9634-2 "Absent"

// ---------------------------------------------------------------------------
// RuleSets: close standard Resource + DomainResource envelope fields
// ---------------------------------------------------------------------------
RuleSet: ClosePedDomainResource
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

RuleSet: ClosePedDomainResourceWithExt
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

// ---------------------------------------------------------------------------
// Closed Datatype Profiles
// ---------------------------------------------------------------------------
Invariant: shc2-ped-coding-nonempty
Description: "Coding must have at least one of system, code, or display"
Severity: #error
Expression: "system.exists() or code.exists() or display.exists()"

Profile: Shc2GeneticPedigreeCoding
Parent: Coding
Id: shc2-genetic-pedigree-coding
Title: "SHC2 Genetic Pedigree Closed Coding"
Description: "Closed Coding carrying only system, code, and display."
* obeys shc2-ped-coding-nonempty
* extension 0..0
* system 0..1
* system ^maxLength = 128
* version 0..0
* code 0..1
* code ^maxLength = 64
* display 0..1
* display ^maxLength = 128
* userSelected 0..0

Invariant: shc2-ped-cc-nonempty
Description: "CodeableConcept must have at least one coding or text"
Severity: #error
Expression: "coding.exists() or text.exists()"

Profile: Shc2GeneticPedigreeCodeableConcept
Parent: CodeableConcept
Id: shc2-genetic-pedigree-codeable-concept
Title: "SHC2 Genetic Pedigree Closed CodeableConcept"
Description: "Closed CodeableConcept carrying up to 4 Shc2GeneticPedigreeCoding entries and/or text."
* obeys shc2-ped-cc-nonempty
* extension 0..0
* coding 0..4
* coding only Shc2GeneticPedigreeCoding
* text 0..1
* text ^maxLength = 240

Profile: Shc2GeneticPedigreeIdentifier
Parent: Identifier
Id: shc2-genetic-pedigree-identifier
Title: "SHC2 Genetic Pedigree Closed Identifier"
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

Invariant: shc2-ped-name-nonempty
Description: "HumanName must provide family and/or given"
Severity: #error
Expression: "family.exists() or given.exists()"

Profile: Shc2GeneticPedigreeHumanName
Parent: HumanName
Id: shc2-genetic-pedigree-human-name
Title: "SHC2 Genetic Pedigree Closed Proband HumanName"
Description: "Closed HumanName carrying family and/or 1..4 given names."
* obeys shc2-ped-name-nonempty
* extension 0..0
* use 0..0
* text 0..0
* family 0..1
* family ^maxLength = 64
* given 0..4
* given ^maxLength = 48
* prefix 0..0
* suffix 0..0
* period 0..0

Profile: Shc2GeneticPedigreePractitionerName
Parent: HumanName
Id: shc2-genetic-pedigree-practitioner-name
Title: "SHC2 Genetic Pedigree Closed Practitioner HumanName"
Description: "Closed HumanName carrying only counselor display text."
* extension 0..0
* use 0..0
* text 1..1
* text ^maxLength = 128
* family 0..0
* given 0..0
* prefix 0..0
* suffix 0..0
* period 0..0

Invariant: shc2-ped-age-range
Description: "Age in whole years must be an integer between 1 and 120 inclusive"
Severity: #error
Expression: "value >= 1 and value <= 120"

Profile: Shc2GeneticPedigreeAge
Parent: Age
Id: shc2-genetic-pedigree-age
Title: "SHC2 Genetic Pedigree Closed Age"
Description: "Closed UCUM Age in whole years (1..120 yr, code 'a')."
* obeys shc2-ped-age-range
* extension 0..0
* value 1..1
* comparator 0..0
* unit 1..1
* unit = "yr" (exactly)
* system 1..1
* system = $UCUM (exactly)
* code 1..1
* code = #a (exactly)

Profile: Shc2GeneticPedigreeAgeQuantity
Parent: Quantity
Id: shc2-genetic-pedigree-age-quantity
Title: "SHC2 Genetic Pedigree Closed Age Quantity"
Description: "Closed UCUM Quantity in whole years (1..120 yr, code 'a') used by pedigree-age-years."
* obeys shc2-ped-age-range
* extension 0..0
* value 1..1
* comparator 0..0
* unit 1..1
* unit = "yr" (exactly)
* system 1..1
* system = $UCUM (exactly)
* code 1..1
* code = #a (exactly)

Profile: Shc2GeneticPedigreeAnnotation
Parent: Annotation
Id: shc2-genetic-pedigree-annotation
Title: "SHC2 Genetic Pedigree Closed Annotation"
Description: "Closed Annotation carrying only note text without author or time."
* extension 0..0
* author[x] 0..0
* time 0..0
* text 1..1
* text ^maxLength = 512
