// Reusable aliases, CodeSystem, closed datatype profiles, and RuleSets
// for SHC2 Clinical ECG Rhythm Strip Closed Profiles (`ecg-strip`).
// Derived directly from base FHIR R4 (4.0.1) with ISO/IEEE 11073-10101 MDC lead codes.

Alias: $MDC          = urn:iso:std:iso:11073:10101
Alias: $UCUM         = http://unitsofmeasure.org
Alias: $OBS-CAT      = http://terminology.hl7.org/CodeSystem/observation-category
Alias: $CODEC-PROV   = https://lab.smarthealth.cards/CodeSystem/codec-provenance

// ---------------------------------------------------------------------------
// Local CodeSystem for codec-derived limb lead provenance
// ---------------------------------------------------------------------------
CodeSystem: Shc2CodecProvenanceCS
Id: codec-provenance
Title: "SHC2 Codec Provenance"
Description: "Provenance tags marking limb lead Observations (III, aVR, aVL, aVF) that the sender's software derived from wire-encoded ECG leads."
* ^url = $CODEC-PROV
* ^content = #complete
* ^caseSensitive = true
* ^experimental = false
* #codec-derived "Derived by the sender's software from leads I and II via Einthoven/Goldberger equations"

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
* meta.tag only Shc2EcgStripProvenanceTag

// ---------------------------------------------------------------------------
// Closed Datatype Profiles
// ---------------------------------------------------------------------------
Invariant: shc2-ecg-coding-nonempty
Description: "Coding must have at least one of system, code, or display"
Severity: #error
Expression: "system.exists() or code.exists() or display.exists()"

Profile: Shc2EcgStripCoding
Parent: Coding
Id: shc2-ecg-strip-coding
Title: "SHC2 ECG Strip Closed Coding"
Description: "Closed FHIR R4 Coding carrying only system, code, and display without version, userSelected, or extensions."
* obeys shc2-ecg-coding-nonempty
* extension 0..0
* system 0..1
* system ^maxLength = 160
* version 0..0
* code 0..1
* code ^maxLength = 80
* display 0..1
* display ^maxLength = 160
* userSelected 0..0

Profile: Shc2EcgStripProvenanceTag
Parent: Coding
Id: shc2-ecg-strip-provenance-tag
Title: "SHC2 ECG Strip Codec-Derived Provenance Tag"
Description: "Closed Coding restricting derived limb-lead Observation meta.tag to codec-provenance#codec-derived."
* extension 0..0
* system 1..1
* system = $CODEC-PROV (exactly)
* version 0..0
* code 1..1
* code = #codec-derived (exactly)
* display 0..1
* userSelected 0..0

Invariant: shc2-ecg-cc-nonempty
Description: "CodeableConcept must have at least one coding or text"
Severity: #error
Expression: "coding.exists() or text.exists()"

Profile: Shc2EcgStripCodeableConcept
Parent: CodeableConcept
Id: shc2-ecg-strip-codeable-concept
Title: "SHC2 ECG Strip Closed CodeableConcept"
Description: "Closed CodeableConcept carrying up to 4 Shc2EcgStripCoding entries and/or text (max 240 chars)."
* obeys shc2-ecg-cc-nonempty
* extension 0..0
* coding 0..4
* coding only Shc2EcgStripCoding
* text 0..1
* text ^maxLength = 240

Profile: Shc2EcgStripCategoryCoding
Parent: Coding
Id: shc2-ecg-strip-category-coding
Title: "SHC2 ECG Strip Observation Category Coding"
Description: "Closed Coding fixing Observation.category to observation-category#procedure."
* extension 0..0
* system 1..1
* system = $OBS-CAT (exactly)
* version 0..0
* code 1..1
* code = #procedure (exactly)
* display 0..1
* userSelected 0..0

Profile: Shc2EcgStripCategoryCodeableConcept
Parent: CodeableConcept
Id: shc2-ecg-strip-category-codeable-concept
Title: "SHC2 ECG Strip Observation Category CodeableConcept"
Description: "Closed CodeableConcept carrying the single procedure observation-category coding without text or extensions."
* extension 0..0
* coding 1..1
* coding only Shc2EcgStripCategoryCoding
* text 0..0

Invariant: shc2-ecg-interp-nonempty
Description: "Interpretation must contain at least coding.code or text"
Severity: #error
Expression: "coding.code.exists() or text.exists()"

Profile: Shc2EcgStripInterpretation
Parent: CodeableConcept
Id: shc2-ecg-strip-interpretation
Title: "SHC2 ECG Strip Closed Rhythm Interpretation"
Description: "Closed CodeableConcept carrying an optional single Coding and/or free-text rhythm interpretation (max 240 chars)."
* obeys shc2-ecg-interp-nonempty
* extension 0..0
* coding 0..1
* coding only Shc2EcgStripCoding
* text 0..1
* text ^maxLength = 240

Profile: Shc2EcgStripOriginQuantity
Parent: SimpleQuantity
Id: shc2-ecg-strip-origin-quantity
Title: "SHC2 ECG Strip SampledData Origin Quantity (0 mV)"
Description: "Closed SimpleQuantity fixing SampledData.origin to exact 0 mV (UCUM)."
* extension 0..0
* value 1..1
* value = 0 (exactly)
* unit 1..1
* unit = "mV" (exactly)
* system 1..1
* system = $UCUM (exactly)
* code 1..1
* code = #mV (exactly)

Invariant: shc2-ecg-sd-bounds
Description: "SampledData period must correspond to 50..1000 Hz (1..20 ms), factor to 1..1000 uV/LSB (0.001..1 mV), and data to space-separated signed integers"
Severity: #error
Expression: "period >= 1 and period <= 20 and factor >= 0.001 and factor <= 1 and data.matches('^[0-9 -]+$') and data.startsWith(' ').not() and data.endsWith(' ').not() and data.contains('  ').not()"

Profile: Shc2EcgStripSampledData
Parent: SampledData
Id: shc2-ecg-strip-sampled-data
Title: "SHC2 ECG Strip Closed SampledData"
Description: "Closed 1-dimensional ECG SampledData with 0 mV origin, exact period/factor, and space-separated signed integer ADC samples."
* obeys shc2-ecg-sd-bounds
* extension 0..0
* origin 1..1
* origin only Shc2EcgStripOriginQuantity
* period 1..1
* factor 1..1
* lowerLimit 0..0
* upperLimit 0..0
* dimensions 1..1
* dimensions = 1 (exactly)
* data 1..1

Profile: Shc2EcgStripAnnotation
Parent: Annotation
Id: shc2-ecg-strip-annotation
Title: "SHC2 ECG Strip Closed Annotation"
Description: "Closed Annotation carrying only note text (max 240 chars) without author or time."
* extension 0..0
* author[x] 0..0
* time 0..0
* text 1..1
* text ^maxLength = 240
