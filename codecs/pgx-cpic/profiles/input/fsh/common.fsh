// Reusable aliases, CodeSystems, ValueSets, closed datatype profiles, and RuleSets
// for SHC2 PGx-CPIC Closed Profiles (`pgx-cpic`, derived from `hl7.fhir.uv.genomics-reporting#3.0.0`).

Alias: $GEN-Report                  = http://hl7.org/fhir/uv/genomics-reporting/StructureDefinition/genomic-report
Alias: $GEN-Base                    = http://hl7.org/fhir/uv/genomics-reporting/StructureDefinition/genomic-base
Alias: $GEN-Finding                 = http://hl7.org/fhir/uv/genomics-reporting/StructureDefinition/finding
Alias: $GEN-Genotype                = http://hl7.org/fhir/uv/genomics-reporting/StructureDefinition/genotype
Alias: $GEN-TherapeuticImplication  = http://hl7.org/fhir/uv/genomics-reporting/StructureDefinition/therapeutic-implication
Alias: $GEN-CodedAnnotation         = http://hl7.org/fhir/uv/genomics-reporting/StructureDefinition/coded-annotation
Alias: $GEN-TBD-CS                  = http://hl7.org/fhir/uv/genomics-reporting/CodeSystem/tbd-codes-cs
Alias: $GEN-TX-IMP-VS               = http://hl7.org/fhir/uv/genomics-reporting/ValueSet/genetic-therapeutic-implications-vs

Alias: $LOINC                       = http://loinc.org
Alias: $HGNC                        = http://www.genenames.org
Alias: $RXNORM                      = http://www.nlm.nih.gov/research/umls/rxnorm
Alias: $V2-0074                     = http://terminology.hl7.org/CodeSystem/v2-0074
Alias: $OBS-CAT                     = http://terminology.hl7.org/CodeSystem/observation-category
Alias: $OBS-INTERP                  = http://terminology.hl7.org/CodeSystem/v3-ObservationInterpretation
Alias: $CODEC-PROV-CS               = https://lab.smarthealth.cards/CodeSystem/codec-provenance

// ---------------------------------------------------------------------------
// Local CodeSystem for codec-derived CPIC phenotype & therapeutic-implication provenance
// ---------------------------------------------------------------------------
CodeSystem: Shc2PgxCpicCodecProvenanceCS
Id: codec-provenance
Title: "SHC2 Codec Provenance"
Description: "Provenance tags distinguishing deterministically codec-synthesized pharmacogenomics interpretations from primary clinical genotype inputs."
* ^url = $CODEC-PROV-CS
* ^content = #complete
* ^caseSensitive = true
* ^experimental = false
* #codec-derived "Synthesized by deterministic WASM codec from CPIC guideline snapshot"

// ---------------------------------------------------------------------------
// RuleSets: close standard Resource + DomainResource envelope fields
// ---------------------------------------------------------------------------
RuleSet: ClosePgxDomainResourceNoExtClose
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

RuleSet: ClosePgxDomainResource
* insert ClosePgxDomainResourceNoExtClose
* extension 0..0

RuleSet: ClosePgxDerivedDomainResourceNoExtClose
* implicitRules 0..0
* language 0..0
* text 0..0
* contained 0..0
* modifierExtension 0..0
* meta 1..1
* meta.extension 0..0
* meta.versionId 0..0
* meta.lastUpdated 0..0
* meta.source 0..0
* meta.security 0..0
* meta.tag 1..1
* meta.tag only Shc2PgxCpicCoding
* meta.tag.system = $CODEC-PROV-CS (exactly)
* meta.tag.code = #codec-derived (exactly)

RuleSet: ClosePgxObsCommon
* identifier 0..0
* basedOn 0..0
* partOf 0..0
* status = #final (exactly)
* category 2..2
* category ^slicing.rules = #closed
* category[labCategory] 1..1
* category[labCategory].extension 0..0
* category[labCategory].text 0..0
* category[labCategory].coding only Shc2PgxCpicCoding
* category[geCategory] 1..1
* category[geCategory].extension 0..0
* category[geCategory].text 0..0
* category[geCategory].coding only Shc2PgxCpicCoding
* subject 1..1
* subject only Reference(Shc2PgxCpicPatient)
* subject.extension 0..0
* subject.reference 1..1
* subject.type 0..0
* subject.identifier 0..0
* subject.display 0..0
* focus 0..0
* encounter 0..0
* effective[x] 1..1
* effective[x] only dateTime
* effectiveDateTime obeys shc2-pgx-date-ymd
* issued 0..0
* performer 0..1
* performer only Reference(Shc2PgxCpicOrganization)
* performer.extension 0..0
* performer.reference 1..1
* performer.type 0..0
* performer.identifier 0..0
* performer.display 0..0
* dataAbsentReason 0..0
* bodySite 0..0
* method 0..0
* specimen 0..0
* device 0..0
* referenceRange 0..0
* hasMember 0..0

// ---------------------------------------------------------------------------
// Shared Invariants
// ---------------------------------------------------------------------------
Invariant: shc2-pgx-date-ymd
Description: "Date must be a full YYYY-MM-DD calendar date (matching u16 wire day encoding)"
Severity: #error
Expression: "$this.toString().matches('^[0-9]{4}-[0-9]{2}-[0-9]{2}$')"

Invariant: shc2-pgx-coding-nonempty
Description: "Coding must have at least one of system, code, or display"
Severity: #error
Expression: "system.exists() or code.exists() or display.exists()"

Invariant: shc2-pgx-cc-nonempty
Description: "CodeableConcept must have at least one coding or text"
Severity: #error
Expression: "coding.exists() or text.exists()"

Invariant: shc2-pgx-human-name-nonempty
Description: "HumanName must have family and/or given"
Severity: #error
Expression: "family.exists() or given.exists()"

// ---------------------------------------------------------------------------
// Closed Datatype Profiles
// ---------------------------------------------------------------------------
Profile: Shc2PgxCpicCoding
Parent: Coding
Id: shc2-pgx-cpic-coding
Title: "SHC2 PGx-CPIC Closed Coding"
Description: "Closed Coding carrying only system, code, and display."
* obeys shc2-pgx-coding-nonempty
* extension 0..0
* system 0..1
* system ^maxLength = 128
* version 0..0
* code 0..1
* code ^maxLength = 64
* display 0..1
* display ^maxLength = 128
* userSelected 0..0

Profile: Shc2PgxCpicCodeableConcept
Parent: CodeableConcept
Id: shc2-pgx-cpic-codeable-concept
Title: "SHC2 PGx-CPIC Closed CodeableConcept"
Description: "Closed CodeableConcept carrying up to 4 Shc2PgxCpicCoding entries and/or text."
* obeys shc2-pgx-cc-nonempty
* extension 0..0
* coding 0..4
* coding only Shc2PgxCpicCoding
* text 0..1
* text ^maxLength = 512

Profile: Shc2PgxCpicHumanName
Parent: HumanName
Id: shc2-pgx-cpic-human-name
Title: "SHC2 PGx-CPIC Closed HumanName"
Description: "Closed Patient HumanName carrying optional family and 0..8 given names."
* obeys shc2-pgx-human-name-nonempty
* extension 0..0
* use 0..0
* text 0..0
* family 0..1
* family ^maxLength = 128
* given 0..8
* given ^maxLength = 64
* prefix 0..0
* suffix 0..0
* period 0..0

Profile: Shc2PgxCpicAnnotation
Parent: $GEN-CodedAnnotation
Id: shc2-pgx-cpic-annotation
Title: "SHC2 PGx-CPIC Closed Annotation"
Description: "Closed Annotation (derived from genomics-reporting coded-annotation) carrying text only."
* extension[code] 0..0
* extension 0..0
* author[x] 0..0
* time 0..0
* text 1..1

// ---------------------------------------------------------------------------
// ValueSets for CPIC Phenotypes and Therapeutic Implication Severities
// ---------------------------------------------------------------------------
ValueSet: Shc2PgxCpicPhenotypeVS
Id: shc2-pgx-cpic-phenotype-vs
Title: "SHC2 PGx-CPIC Predicted Phenotype LOINC Answer Codes"
Description: "Closed set of LOINC Answer codes emitted on codec-derived PGx-CPIC predicted phenotype Observations."
* ^experimental = false
* $LOINC#LA25391-6 "Normal metabolizer"
* $LOINC#LA10317-8 "Intermediate metabolizer"
* $LOINC#LA9657-3 "Poor metabolizer"
* $LOINC#LA25390-8 "Rapid metabolizer"
* $LOINC#LA10315-2 "Ultrarapid metabolizer"
* $LOINC#LA25393-2 "Normal function"
* $LOINC#LA25395-7 "Decreased function"
* $LOINC#LA25394-0 "Poor function"
* $LOINC#LA25392-4 "Increased function"
* $LOINC#LA19542-2 "Low risk"
* $LOINC#LA19541-4 "High risk"
* $LOINC#LA11884-6 "Indeterminate"

ValueSet: Shc2PgxCpicPhenotypeInterpVS
Id: shc2-pgx-cpic-phenotype-interp-vs
Title: "SHC2 PGx-CPIC Phenotype Interpretation Codes"
Description: "Closed set of HL7 ObservationInterpretation codes emitted on PGx-CPIC predicted phenotype Observations."
* ^experimental = false
* $OBS-INTERP#N "Normal"
* $OBS-INTERP#A "Abnormal"
* $OBS-INTERP#H "High"
* $OBS-INTERP#NEG "Negative"
* $OBS-INTERP#POS "Positive"
* $OBS-INTERP#IND "Indeterminate"

ValueSet: Shc2PgxCpicSeverityInterpVS
Id: shc2-pgx-cpic-severity-interp-vs
Title: "SHC2 PGx-CPIC Therapeutic Implication Severity Codes"
Description: "Closed set of HL7 ObservationInterpretation codes emitted on PGx-CPIC therapeutic implication Observations."
* ^experimental = false
* $OBS-INTERP#AA "Critical abnormal"
* $OBS-INTERP#A "Abnormal"
