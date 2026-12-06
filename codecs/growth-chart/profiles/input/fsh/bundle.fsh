// Closed collection Bundle profile for `growth-chart` with closed entry slicing & FHIRPath invariants.

// ---------------------------------------------------------------------------
// Bundle Invariants
// ---------------------------------------------------------------------------
Invariant: shc2-gc-bdl-unique-fullurl
Description: "Every Bundle.entry.fullUrl must be unique"
Severity: #error
Expression: "entry.fullUrl.isDistinct()"

Invariant: shc2-gc-bdl-no-contained
Description: "Contained resources are forbidden; use top-level Bundle entries instead"
Severity: #error
Expression: "entry.resource.contained.empty()"

Invariant: shc2-gc-bdl-no-ext
Description: "No extensions or modifierExtensions are permitted anywhere in a growth-chart Bundle"
Severity: #error
Expression: "descendants().modifierExtension.empty() and descendants().extension.empty()"

Invariant: shc2-gc-bdl-refs-resolve
Description: "Every internal Reference.reference must resolve to an entry in this Bundle (fullUrl or Type/id)"
Severity: #error
Expression: "entry.resource.descendants().ofType(Reference).reference.all($this in %resource.entry.fullUrl or %resource.entry.where(resource.id.exists() and ($this = resource.type().name + '/' + resource.id)).exists())"

Invariant: shc2-gc-bdl-has-visit-obs
Description: "Bundle must contain at least one direct anthropometric visit Observation (height, weight, head circumference, or bone age)"
Severity: #error
Expression: "entry.resource.ofType(Observation).where(code.coding.where(system = 'http://loinc.org' and (code = '8302-2' or code = '29463-7' or code = '9843-4' or code = '85151-9')).exists()).exists()"

// ---------------------------------------------------------------------------
// Bundle
// ---------------------------------------------------------------------------
Profile: Shc2GrowthChartBundle
Parent: Bundle
Id: shc2-growth-chart-bundle
Title: "SHC2 Growth Chart Closed Collection Bundle"
Description: "Strictly closed FHIR R4 collection Bundle profile for longitudinal pediatric growth curves encoded by growth-chart.wasm."
* obeys shc2-gc-bdl-unique-fullurl
* obeys shc2-gc-bdl-no-contained
* obeys shc2-gc-bdl-no-ext
* obeys shc2-gc-bdl-refs-resolve
* obeys shc2-gc-bdl-has-visit-obs
* implicitRules 0..0
* language 0..0
* meta 0..1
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
    organization 0..1 and
    gestationalAge 0..1 and
    midParentalHeight 0..1 and
    height 0..128 and
    weight 0..128 and
    bmi 0..128 and
    headCircumference 0..128 and
    boneAge 0..128
* entry[patient].resource only Shc2GrowthChartPatient
* entry[practitioner].resource only Shc2GrowthChartPractitioner
* entry[organization].resource only Shc2GrowthChartOrganization
* entry[gestationalAge].resource only Shc2GrowthChartGestationalAge
* entry[midParentalHeight].resource only Shc2GrowthChartMidParentalHeight
* entry[height].resource only Shc2GrowthChartHeight
* entry[weight].resource only Shc2GrowthChartWeight
* entry[bmi].resource only Shc2GrowthChartBmi
* entry[headCircumference].resource only Shc2GrowthChartHeadCircumference
* entry[boneAge].resource only Shc2GrowthChartBoneAge
