// Closed collection Bundle profile for `dental-chart` with closed entry slicing & FHIRPath invariants.

// ---------------------------------------------------------------------------
// Bundle Invariants
// ---------------------------------------------------------------------------
Invariant: shc2-dc-bdl-unique-fullurl
Description: "Every Bundle.entry.fullUrl must be unique"
Severity: #error
Expression: "entry.fullUrl.isDistinct()"

Invariant: shc2-dc-bdl-no-contained
Description: "Contained resources are forbidden; use top-level Bundle entries instead"
Severity: #error
Expression: "entry.resource.contained.empty()"

Invariant: shc2-dc-bdl-no-ext
Description: "Extensions and modifierExtensions are forbidden everywhere in a closed dental-chart Bundle"
Severity: #error
Expression: "descendants().modifierExtension.empty() and descendants().extension.empty()"

Invariant: shc2-dc-bdl-refs-resolve
Description: "Every internal Reference.reference must resolve to an entry in this Bundle (fullUrl or Type/id)"
Severity: #error
Expression: "entry.resource.descendants().ofType(Reference).reference.all($this in %resource.entry.fullUrl or %resource.entry.where(resource.id.exists() and ($this = resource.type().name + '/' + resource.id)).exists())"

Invariant: shc2-dc-bdl-has-obs
Description: "Bundle must contain at least one Observation (tooth-status or perio-summary)"
Severity: #error
Expression: "entry.resource.ofType(Observation).exists()"

// ---------------------------------------------------------------------------
// Bundle
// ---------------------------------------------------------------------------
Profile: Shc2DentalChartBundle
Parent: Bundle
Id: shc2-dental-chart-bundle
Title: "SHC2 Dental Chart Closed Collection Bundle"
Description: "Strictly closed base FHIR R4 collection Bundle profile for adult 32-tooth periodontal and restorative dental examination charts."
* obeys shc2-dc-bdl-unique-fullurl
* obeys shc2-dc-bdl-no-contained
* obeys shc2-dc-bdl-no-ext
* obeys shc2-dc-bdl-refs-resolve
* obeys shc2-dc-bdl-has-obs
* implicitRules 0..0
* language 0..0
* meta 0..1
* meta.extension 0..0
* meta.versionId 0..0
* meta.lastUpdated 0..0
* meta.source 0..0
* meta.security 0..0
* meta.tag 0..0
* identifier 0..0
* type = #collection (exactly)
* timestamp 0..0
* total 0..0
* link 0..0
* signature 0..0

// Closed entry slicing by resource profile
* entry 2..*
* entry.extension 0..0
* entry.modifierExtension 0..0
* entry.link 0..0
* entry.fullUrl 1..1
* entry.resource 1..1
* entry.search 0..0
* entry.request 0..0
* entry.response 0..0
* entry ^slicing.discriminator.type = #profile
* entry ^slicing.discriminator.path = "resource"
* entry ^slicing.rules = #closed
* entry ^slicing.ordered = false
* entry contains
    patient 1..1 and
    practitioner 0..1 and
    perioSummary 0..1 and
    toothStatus 0..32 and
    perioExam 0..32 and
    activeCaries 0..32 and
    restoration 0..192
* entry[patient].resource only Shc2DentalChartPatient
* entry[practitioner].resource only Shc2DentalChartPractitioner
* entry[perioSummary].resource only Shc2DentalChartPerioSummary
* entry[toothStatus].resource only Shc2DentalChartToothStatusObs
* entry[perioExam].resource only Shc2DentalChartPerioObs
* entry[activeCaries].resource only Shc2DentalChartCariesObs
* entry[restoration].resource only Shc2DentalChartRestorationObs
