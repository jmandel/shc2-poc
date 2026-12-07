// Closed collection Bundle profile for cgm-agp with closed entry slicing & FHIRPath invariants.

// ---------------------------------------------------------------------------
// Bundle Invariants
// ---------------------------------------------------------------------------
Invariant: shc2-cgm-bdl-unique-fullurl
Description: "Every Bundle.entry.fullUrl must be unique"
Severity: #error
Expression: "entry.fullUrl.isDistinct()"

Invariant: shc2-cgm-bdl-no-contained
Description: "Contained resources are forbidden; use top-level Bundle entries instead"
Severity: #error
Expression: "entry.resource.contained.empty()"

Invariant: shc2-cgm-bdl-no-ext
Description: "No extensions or modifierExtensions are permitted anywhere in the Bundle (including primitive extensions)"
Severity: #error
Expression: "descendants().modifierExtension.empty() and descendants().extension.empty()"

Invariant: shc2-cgm-bdl-refs-resolve
Description: "Every internal Reference.reference must resolve to an entry in this Bundle (fullUrl or Type/id)"
Severity: #error
Expression: "entry.resource.descendants().ofType(Reference).reference.all($this in %resource.entry.fullUrl or %resource.entry.where(resource.id.exists() and ($this = resource.type().name + '/' + resource.id)).exists())"

Invariant: shc2-cgm-bdl-readings-or-summary
Description: "Bundle must contain either at least 1 CGM sensor reading (LOINC 99504-3) or all 7 ATTD CGM summary Observations (LOINC 107931-8, 97507-8, 106793-3, 97506-0, 104638-2, 104636-6, 104637-4)"
Severity: #error
Expression: "entry.resource.ofType(Observation).where(code.coding.code = '99504-3').exists() or (entry.resource.ofType(Observation).where(code.coding.code = '107931-8').exists() and entry.resource.ofType(Observation).where(code.coding.code = '97507-8').exists() and entry.resource.ofType(Observation).where(code.coding.code = '106793-3').exists() and entry.resource.ofType(Observation).where(code.coding.code = '97506-0').exists() and entry.resource.ofType(Observation).where(code.coding.code = '104638-2').exists() and entry.resource.ofType(Observation).where(code.coding.code = '104636-6').exists() and entry.resource.ofType(Observation).where(code.coding.code = '104637-4').exists())"

// ---------------------------------------------------------------------------
// Closed Collection Bundle
// ---------------------------------------------------------------------------
Profile: Shc2CgmAgpBundle
Parent: Bundle
Id: shc2-cgm-agp-bundle
Title: "SHC2 CGM/AGP Closed Collection Bundle"
Description: "Strictly closed FHIR R4 collection Bundle profile derived from HL7 CGM IG 1.0.0 resource profiles guaranteeing zero clinicalUnmapped projection through cgm-agp (supports both readings + derived summaries and ATTD 7-metric summary-only cards)."
* obeys shc2-cgm-bdl-unique-fullurl
* obeys shc2-cgm-bdl-no-contained
* obeys shc2-cgm-bdl-no-ext
* obeys shc2-cgm-bdl-refs-resolve
* obeys shc2-cgm-bdl-readings-or-summary
* implicitRules 0..0
* language 0..0
* meta 0..1
* meta.versionId 0..0
* meta.lastUpdated 0..0
* meta.source 0..0
* meta.security 0..0
* meta.tag 0..0
* identifier 0..1
* identifier only Shc2CgmIdentifier
* type = #collection (exactly)
* timestamp 0..1
* total 0..0
* link 0..0
* signature 0..0

// Closed entry slicing discriminated structurally by resource type and Observation.code
* entry 2..*
* entry ^slicing.discriminator[0].type = #type
* entry ^slicing.discriminator[0].path = "resource"
* entry ^slicing.discriminator[1].type = #value
* entry ^slicing.discriminator[1].path = "resource.ofType(Observation).code"
* entry ^slicing.rules = #closed
* entry.extension 0..0
* entry.modifierExtension 0..0
* entry.link 0..0
* entry.fullUrl 1..1
* entry.resource 1..1
* entry.search 0..0
* entry.request 0..0
* entry.response 0..0

* entry contains
    patient 1..1 and
    device 0..1 and
    cgmSummary 0..1 and
    meanGlucose 0..1 and
    timesInRanges 0..1 and
    gmi 0..1 and
    cv 0..1 and
    daysOfWear 0..1 and
    sensorActivePercentage 0..1 and
    cgmReading 0..16384

* entry[patient].resource only Shc2CgmAgpPatient
* entry[device].resource only Shc2CgmAgpDevice
* entry[cgmSummary].resource only Shc2CgmAgpSummary
* entry[meanGlucose].resource only Shc2CgmAgpMeanGlucose
* entry[timesInRanges].resource only Shc2CgmAgpTimesInRanges
* entry[gmi].resource only Shc2CgmAgpGmi
* entry[cv].resource only Shc2CgmAgpCv
* entry[daysOfWear].resource only Shc2CgmAgpDaysOfWear
* entry[sensorActivePercentage].resource only Shc2CgmAgpSensorActivePercentage
* entry[cgmReading].resource only Shc2CgmAgpSensorReading
