// Reusable aliases, CodeSystems, closed datatype profiles, ValueSets, and RuleSets
// for SHC2 Adult Dental & Periodontal Chart Closed Profiles (`dental-chart`).

Alias: $SNOMED        = http://snomed.info/sct
Alias: $EX-TOOTH      = http://terminology.hl7.org/CodeSystem/ex-tooth
Alias: $ADA-UNIV      = http://terminology.hl7.org/CodeSystem/ADAUniversalToothDesignationSystem
Alias: $UCUM          = http://unitsofmeasure.org
Alias: $OBS-CAT       = http://terminology.hl7.org/CodeSystem/observation-category
Alias: $DENTAL-CS     = https://lab.smarthealth.cards/CodeSystem/dental-chart
Alias: $CODEC-PROV-CS = https://lab.smarthealth.cards/CodeSystem/codec-provenance

// ---------------------------------------------------------------------------
// Local CodeSystems used by dental-chart
// ---------------------------------------------------------------------------
CodeSystem: Shc2DentalChartCS
Id: dental-chart
Title: "SHC2 Dental Chart Supplemental Codes"
Description: "Supplemental dental charting codes for periodontal summary metrics, tooth structural status, 6-site periodontal probing/margin/BOP components, mobility/furcation grades, 8-surface notation, and restorative kinds."
* ^url = $DENTAL-CS
* ^content = #complete
* ^caseSensitive = true
* ^experimental = false

// Periodontal summary observation & components
* #perio-summary "Periodontal examination summary"
* #teeth-present "Teeth present"
* #teeth-missing "Teeth missing"
* #teeth-implants "Dental implants"
* #sites-probed "Periodontal sites probed"
* #bop-percent "Bleeding on probing percentage"
* #sites-ge-4mm "Probing sites >= 4 mm"
* #sites-ge-6mm "Probing sites >= 6 mm"
* #max-probing-depth "Maximum probing depth"
* #active-caries-teeth "Teeth with active caries"

// Tooth status observation & built-in values
* #tooth-status "Tooth status"
* #present "Present"
* #missing "Missing"
* #implant "Dental implant"
* #unerupted "Unerupted"
* #root-tip "Retained root tip"

// 6-site periodontal probing depth components
* #probing-MB "Periodontal pocket depth - Mesio-buccal (MB)"
* #probing-B "Periodontal pocket depth - Mid-buccal (B)"
* #probing-DB "Periodontal pocket depth - Disto-buccal (DB)"
* #probing-ML "Periodontal pocket depth - Mesio-lingual (ML)"
* #probing-L "Periodontal pocket depth - Mid-lingual (L)"
* #probing-DL "Periodontal pocket depth - Disto-lingual (DL)"

// 6-site gingival margin components
* #margin-MB "Gingival margin - Mesio-buccal (MB)"
* #margin-B "Gingival margin - Mid-buccal (B)"
* #margin-DB "Gingival margin - Disto-buccal (DB)"
* #margin-ML "Gingival margin - Mesio-lingual (ML)"
* #margin-L "Gingival margin - Mid-lingual (L)"
* #margin-DL "Gingival margin - Disto-lingual (DL)"

// 6-site bleeding on probing components
* #bop-MB "Bleeding on probing - Mesio-buccal (MB)"
* #bop-B "Bleeding on probing - Mid-buccal (B)"
* #bop-DB "Bleeding on probing - Disto-buccal (DB)"
* #bop-ML "Bleeding on probing - Mesio-lingual (ML)"
* #bop-L "Bleeding on probing - Mid-lingual (L)"
* #bop-DL "Bleeding on probing - Disto-lingual (DL)"

// Mobility & furcation components
* #mobility "Tooth mobility (Miller grade)"
* #furcation "Furcation involvement grade"

// 8-surface notation + whole-tooth sentinel
* #surface-M "Mesial"
* #surface-O "Occlusal"
* #surface-D "Distal"
* #surface-B "Buccal"
* #surface-L "Lingual/Palatal"
* #surface-I "Incisal"
* #surface-F "Facial/Labial"
* #surface-R "Root/Cervical"
* #full-tooth "Whole tooth / unspecified surfaces"

// Built-in restorative, prosthetic, and endodontic kinds
* #restoration-amalgam "Amalgam restoration"
* #restoration-composite "Composite restoration"
* #restoration-crown "Dental crown"
* #restoration-veneer "Dental veneer"
* #restoration-pontic "Bridge pontic"
* #restoration-root-canal "Root canal therapy"
* #restoration-sealant "Dental sealant"

CodeSystem: Shc2CodecProvenanceCS
Id: codec-provenance
Title: "SHC2 Codec Provenance"
Description: "Provenance tags distinguishing deterministically codec-synthesized summary resources from primary clinical observations."
* ^url = $CODEC-PROV-CS
* ^content = #complete
* ^caseSensitive = true
* ^experimental = false
* #codec-derived "Computed deterministically by WASM codec from charted tooth findings"

// ---------------------------------------------------------------------------
// RuleSets: close standard Resource + DomainResource + Reference fields
// ---------------------------------------------------------------------------
RuleSet: CloseDomainResource
* implicitRules 0..0
* language 0..0
* text 0..0
* contained 0..0
* extension 0..0
* modifierExtension 0..0
* meta 0..1
* meta.extension 0..0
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
* meta.extension 0..0
* meta.versionId 0..0
* meta.lastUpdated 0..0
* meta.source 0..0
* meta.security 0..0
* meta.tag 0..1
* meta.tag only Shc2DentalChartCoding
* meta.tag = $CODEC-PROV-CS#codec-derived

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
Invariant: shc2-dc-coding-nonempty
Description: "Coding must have at least one of system, code, or display"
Severity: #error
Expression: "system.exists() or code.exists() or display.exists()"

Profile: Shc2DentalChartCoding
Parent: Coding
Id: shc2-dental-chart-coding
Title: "SHC2 Dental Chart Closed Coding"
Description: "Closed Coding carrying only system, code, and display."
* obeys shc2-dc-coding-nonempty
* extension 0..0
* system 0..1
* system ^maxLength = 128
* version 0..0
* code 0..1
* code ^maxLength = 64
* display 0..1
* display ^maxLength = 128
* userSelected 0..0

Invariant: shc2-dc-cc-nonempty
Description: "CodeableConcept must have at least one coding or text"
Severity: #error
Expression: "coding.exists() or text.exists()"

Profile: Shc2DentalChartCodeableConcept
Parent: CodeableConcept
Id: shc2-dental-chart-codeable-concept
Title: "SHC2 Dental Chart Closed CodeableConcept"
Description: "Closed CodeableConcept carrying up to 4 Shc2DentalChartCoding entries and/or text (max 240 chars)."
* obeys shc2-dc-cc-nonempty
* extension 0..0
* coding 0..4
* coding only Shc2DentalChartCoding
* text 0..1
* text ^maxLength = 240

Profile: Shc2DentalChartSurfaceCC
Parent: CodeableConcept
Id: shc2-dental-chart-surface-cc
Title: "SHC2 Dental Chart Closed Surface CodeableConcept"
Description: "Closed CodeableConcept carrying up to 8 built-in dental-chart surface codings plus up to 4 custom codings (or full-tooth sentinel) and/or text."
* obeys shc2-dc-cc-nonempty
* extension 0..0
* coding 0..12
* coding only Shc2DentalChartCoding
* text 0..1
* text ^maxLength = 240

Invariant: shc2-dc-tooth-bodysite-sys
Description: "Every bodySite coding must use SNOMED CT, HL7 THO ex-tooth (FDI), or HL7 THO ADAUniversalToothDesignationSystem"
Severity: #error
Expression: "coding.all((system = 'http://snomed.info/sct' or system = 'http://terminology.hl7.org/CodeSystem/ex-tooth' or system = 'http://terminology.hl7.org/CodeSystem/ADAUniversalToothDesignationSystem') and code.exists())"

Profile: Shc2DentalChartToothBodySite
Parent: CodeableConcept
Id: shc2-dental-chart-tooth-body-site
Title: "SHC2 Dental Chart Permanent Tooth BodySite"
Description: "Closed bodySite identifying one permanent adult tooth using SNOMED CT tooth structure, HL7 THO ex-tooth (FDI 11..48), and/or HL7 THO ADAUniversalToothDesignationSystem (1..32)."
* obeys shc2-dc-tooth-bodysite-sys
* extension 0..0
* coding 1..3
* coding only Shc2DentalChartCoding
* coding from Shc2DentalChartToothBodySiteVS (required)
* text 0..1
* text ^maxLength = 240

Profile: Shc2DentalChartQuantity
Parent: Quantity
Id: shc2-dental-chart-quantity
Title: "SHC2 Dental Chart Closed UCUM Quantity"
Description: "Closed UCUM Quantity carrying exact value, unit, system (UCUM), and code without comparator or extensions."
* extension 0..0
* value 1..1
* comparator 0..0
* unit 1..1
* unit ^maxLength = 32
* system 1..1
* system = $UCUM (exactly)
* code 1..1
* code ^maxLength = 32

Profile: Shc2DentalChartAnnotation
Parent: Annotation
Id: shc2-dental-chart-annotation
Title: "SHC2 Dental Chart Closed Annotation"
Description: "Closed Annotation carrying only note text (max 128 chars) without author or time."
* extension 0..0
* author[x] 0..0
* time 0..0
* text 1..1
* text ^maxLength = 128

// ---------------------------------------------------------------------------
// Closed Permanent Tooth BodySite ValueSet (32 SNOMED + 32 ex-tooth FDI + 32 ADA Universal)
// ---------------------------------------------------------------------------
ValueSet: Shc2DentalChartToothBodySiteVS
Id: shc2-dental-chart-tooth-body-site-vs
Title: "SHC2 Dental Chart Permanent Adult Tooth BodySite Codes"
Description: "All 32 permanent adult teeth across SNOMED CT body structure, HL7 THO ex-tooth (FDI 11..48), and HL7 THO ADAUniversalToothDesignationSystem (1..32)."

// SNOMED CT permanent adult teeth (Q1..Q4)
* $SNOMED#68085002 "Structure of permanent maxillary right third molar tooth"
* $SNOMED#863902006 "Structure of permanent maxillary right second molar tooth"
* $SNOMED#865995000 "Structure of permanent maxillary right first molar tooth"
* $SNOMED#36492000 "Structure of permanent maxillary right second premolar tooth"
* $SNOMED#57826002 "Structure of permanent maxillary right first premolar tooth"
* $SNOMED#860767006 "Structure of permanent maxillary right canine tooth"
* $SNOMED#424877001 "Structure of permanent maxillary right lateral incisor tooth"
* $SNOMED#422653006 "Structure of permanent maxillary right central incisor tooth"
* $SNOMED#424399000 "Structure of permanent maxillary left central incisor tooth"
* $SNOMED#423185002 "Structure of permanent maxillary left lateral incisor tooth"
* $SNOMED#860780009 "Structure of permanent maxillary left canine tooth"
* $SNOMED#61897005 "Structure of permanent maxillary left first premolar tooth"
* $SNOMED#23226009 "Structure of permanent maxillary left second premolar tooth"
* $SNOMED#865988009 "Structure of permanent maxillary left first molar tooth"
* $SNOMED#863901004 "Structure of permanent maxillary left second molar tooth"
* $SNOMED#87704003 "Structure of permanent maxillary left third molar tooth"
* $SNOMED#74344005 "Structure of permanent mandibular left third molar tooth"
* $SNOMED#863898000 "Structure of permanent mandibular left second molar tooth"
* $SNOMED#866006002 "Structure of permanent mandibular left first molar tooth"
* $SNOMED#24573005 "Structure of permanent mandibular left second premolar tooth"
* $SNOMED#2400006 "Structure of permanent mandibular left first premolar tooth"
* $SNOMED#860782001 "Structure of permanent mandibular left canine tooth"
* $SNOMED#423331005 "Structure of permanent mandibular left lateral incisor tooth"
* $SNOMED#425106001 "Structure of permanent mandibular left central incisor tooth"
* $SNOMED#424575004 "Structure of permanent mandibular right central incisor tooth"
* $SNOMED#423937004 "Structure of permanent mandibular right lateral incisor tooth"
* $SNOMED#860785004 "Structure of permanent mandibular right canine tooth"
* $SNOMED#80140008 "Structure of permanent mandibular right first premolar tooth"
* $SNOMED#8873007 "Structure of permanent mandibular right second premolar tooth"
* $SNOMED#866005003 "Structure of permanent mandibular right first molar tooth"
* $SNOMED#863899008 "Structure of permanent mandibular right second molar tooth"
* $SNOMED#38994002 "Structure of permanent mandibular right third molar tooth"

// HL7 THO ex-tooth permanent teeth (FDI 11..48)
* $EX-TOOTH#11 "11"
* $EX-TOOTH#12 "12"
* $EX-TOOTH#13 "13"
* $EX-TOOTH#14 "14"
* $EX-TOOTH#15 "15"
* $EX-TOOTH#16 "16"
* $EX-TOOTH#17 "17"
* $EX-TOOTH#18 "18"
* $EX-TOOTH#21 "21"
* $EX-TOOTH#22 "22"
* $EX-TOOTH#23 "23"
* $EX-TOOTH#24 "24"
* $EX-TOOTH#25 "25"
* $EX-TOOTH#26 "26"
* $EX-TOOTH#27 "27"
* $EX-TOOTH#28 "28"
* $EX-TOOTH#31 "31"
* $EX-TOOTH#32 "32"
* $EX-TOOTH#33 "33"
* $EX-TOOTH#34 "34"
* $EX-TOOTH#35 "35"
* $EX-TOOTH#36 "36"
* $EX-TOOTH#37 "37"
* $EX-TOOTH#38 "38"
* $EX-TOOTH#41 "41"
* $EX-TOOTH#42 "42"
* $EX-TOOTH#43 "43"
* $EX-TOOTH#44 "44"
* $EX-TOOTH#45 "45"
* $EX-TOOTH#46 "46"
* $EX-TOOTH#47 "47"
* $EX-TOOTH#48 "48"

// HL7 THO ADAUniversalToothDesignationSystem permanent teeth (1..32)
* $ADA-UNIV#1
* $ADA-UNIV#2
* $ADA-UNIV#3
* $ADA-UNIV#4
* $ADA-UNIV#5
* $ADA-UNIV#6
* $ADA-UNIV#7
* $ADA-UNIV#8
* $ADA-UNIV#9
* $ADA-UNIV#10
* $ADA-UNIV#11
* $ADA-UNIV#12
* $ADA-UNIV#13
* $ADA-UNIV#14
* $ADA-UNIV#15
* $ADA-UNIV#16
* $ADA-UNIV#17
* $ADA-UNIV#18
* $ADA-UNIV#19
* $ADA-UNIV#20
* $ADA-UNIV#21
* $ADA-UNIV#22
* $ADA-UNIV#23
* $ADA-UNIV#24
* $ADA-UNIV#25
* $ADA-UNIV#26
* $ADA-UNIV#27
* $ADA-UNIV#28
* $ADA-UNIV#29
* $ADA-UNIV#30
* $ADA-UNIV#31
* $ADA-UNIV#32
