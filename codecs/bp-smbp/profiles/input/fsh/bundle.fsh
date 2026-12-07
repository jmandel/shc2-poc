// Closed collection Bundle profile for `bp-smbp` with closed entry slicing & FHIRPath invariants.

// ---------------------------------------------------------------------------
// Bundle Invariants
// ---------------------------------------------------------------------------
Invariant: shc2-bp-bdl-unique-fullurl
Description: "Every Bundle.entry.fullUrl must be unique"
Severity: #error
Expression: "entry.fullUrl.isDistinct()"

Invariant: shc2-bp-bdl-no-contained
Description: "Contained resources are forbidden; use top-level Bundle entries instead"
Severity: #error
Expression: "entry.resource.contained.empty()"

Invariant: shc2-bp-bdl-no-ext
Description: "No modifierExtensions anywhere, and no extensions except CardX NumberOfMeasurementsExt on average-smbp Observations"
Severity: #error
Expression: "descendants().modifierExtension.empty() and descendants().extension.where(url != 'http://hl7.org/fhir/uv/cardx-htn-mng/StructureDefinition/NumberOfMeasurementsExt').empty()"

Invariant: shc2-bp-bdl-refs-resolve
Description: "Every internal Reference.reference must resolve to an entry in this Bundle (fullUrl or Type/id)"
Severity: #error
Expression: "entry.resource.descendants().ofType(Reference).reference.all($this in %resource.entry.fullUrl or %resource.entry.where(resource.id.exists() and ($this = resource.type().name + '/' + resource.id)).exists())"

Invariant: shc2-bp-bdl-readings-or-average
Description: "Bundle must contain either at least one raw BP reading (LOINC 85354-9) or a primary AverageSMBP summary (LOINC 96607-7)"
Severity: #error
Expression: "entry.resource.ofType(Observation).code.coding.where(system = 'http://loinc.org' and (code = '85354-9' or code = '96607-7')).exists()"

// ---------------------------------------------------------------------------
// Bundle
// ---------------------------------------------------------------------------
Profile: Shc2BpSmbpBundle
Parent: Bundle
Id: shc2-bp-smbp-bundle
Title: "SHC2 BP-SMBP Closed Collection Bundle"
Description: "Strictly closed FHIR R4 collection Bundle profile guaranteeing zero clinicalUnmapped projection through bp-smbp."
* obeys shc2-bp-bdl-unique-fullurl
* obeys shc2-bp-bdl-no-contained
* obeys shc2-bp-bdl-no-ext
* obeys shc2-bp-bdl-refs-resolve
* obeys shc2-bp-bdl-readings-or-average
* implicitRules 0..0
* language 0..0
* meta 0..1
* meta.versionId 0..0
* meta.lastUpdated 0..0
* meta.source 0..0
* meta.security 0..0
* meta.tag 0..0
* identifier 0..1
* identifier only Shc2BpSmbpIdentifier
* type = #collection (exactly)
* timestamp 0..1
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
    device 0..1 and
    goal 0..1 and
    averageBp 0..4 and
    categoryBp 0..1 and
    bpReading 0..512 and
    heartRate 0..512
* entry[patient].resource only Shc2BpSmbpPatient
* entry[device].resource only Shc2BpSmbpDevice
* entry[goal].resource only Shc2BpSmbpGoal
* entry[averageBp].resource only Shc2BpSmbpAverage
* entry[categoryBp].resource only Shc2BpSmbpCategory
* entry[bpReading].resource only Shc2BpSmbpReading
* entry[heartRate].resource only Shc2BpSmbpHeartRate
