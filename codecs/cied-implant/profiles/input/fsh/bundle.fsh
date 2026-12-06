// Closed collection Bundle profile for `cied-implant` with closed entry slicing & FHIRPath invariants.

// ---------------------------------------------------------------------------
// Bundle Invariants
// ---------------------------------------------------------------------------
Invariant: shc2-cied-bdl-unique-fullurl
Description: "Every Bundle.entry.fullUrl must be unique"
Severity: #error
Expression: "entry.fullUrl.isDistinct()"

Invariant: shc2-cied-bdl-no-contained
Description: "Contained resources are forbidden; use top-level Bundle entries instead"
Severity: #error
Expression: "entry.resource.contained.empty()"

Invariant: shc2-cied-bdl-no-ext
Description: "Extensions and modifierExtensions are forbidden anywhere in the closed CIED Bundle"
Severity: #error
Expression: "descendants().modifierExtension.empty() and descendants().extension.empty()"

Invariant: shc2-cied-bdl-refs-resolve
Description: "Every internal Reference.reference must resolve to an entry in this Bundle (fullUrl or Type/id)"
Severity: #error
Expression: "entry.resource.descendants().ofType(Reference).reference.all($this in %resource.entry.fullUrl or %resource.entry.where(resource.id.exists() and ($this = resource.type().name + '/' + resource.id)).exists())"

// ---------------------------------------------------------------------------
// Bundle
// ---------------------------------------------------------------------------
Profile: Shc2CiedImplantBundle
Parent: Bundle
Id: shc2-cied-implant-bundle
Title: "SHC2 CIED Implant Closed Collection Bundle"
Description: "Strictly closed FHIR R4 collection Bundle profile derived from US Core Implantable Device & US Core Patient for cied-implant."
* obeys shc2-cied-bdl-unique-fullurl
* obeys shc2-cied-bdl-no-contained
* obeys shc2-cied-bdl-no-ext
* obeys shc2-cied-bdl-refs-resolve
* implicitRules 0..0
* language 0..0
* meta 0..1
* meta.versionId 0..0
* meta.lastUpdated 0..0
* meta.source 0..0
* meta.security 0..0
* meta.tag 0..0
* identifier 0..1
* identifier only Shc2CiedImplantIdentifier
* type = #collection (exactly)
* timestamp 0..1
* total 0..0
* link 0..0
* signature 0..0

// Closed entry slicing by resource profile
* entry 3..18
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
    generator 1..1 and
    lead 0..6 and
    organization 0..1 and
    practitioner 0..1 and
    mriSafety 1..1 and
    settings 0..1 and
    pacemakerDependence 0..1 and
    battery 0..1 and
    leadMeasurement 0..6
* entry[patient].resource only Shc2CiedImplantPatient
* entry[generator].resource only Shc2CiedImplantGenerator
* entry[lead].resource only Shc2CiedImplantLead
* entry[organization].resource only Shc2CiedImplantOrganization
* entry[practitioner].resource only Shc2CiedImplantPractitioner
* entry[mriSafety].resource only Shc2CiedImplantMriSafety
* entry[settings].resource only Shc2CiedImplantSettings
* entry[pacemakerDependence].resource only Shc2CiedImplantPacemakerDependence
* entry[battery].resource only Shc2CiedImplantBattery
* entry[leadMeasurement].resource only Shc2CiedImplantLeadMeasurement
