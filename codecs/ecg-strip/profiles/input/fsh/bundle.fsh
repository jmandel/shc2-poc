// Closed collection Bundle profile for ecg-strip with closed entry slicing & FHIRPath invariants.

// ---------------------------------------------------------------------------
// Bundle Invariants
// ---------------------------------------------------------------------------
Invariant: shc2-ecg-bdl-unique-fullurl
Description: "Every Bundle.entry.fullUrl must be unique"
Severity: #error
Expression: "entry.fullUrl.isDistinct()"

Invariant: shc2-ecg-bdl-no-contained
Description: "Contained resources are forbidden; use top-level Bundle entries instead"
Severity: #error
Expression: "entry.resource.contained.empty()"

Invariant: shc2-ecg-bdl-no-ext
Description: "No extensions or modifierExtensions are permitted anywhere in the Bundle (including primitive extensions)"
Severity: #error
Expression: "descendants().modifierExtension.empty() and descendants().extension.empty()"

Invariant: shc2-ecg-bdl-refs-resolve
Description: "Every internal Reference.reference must resolve to an entry in this Bundle (fullUrl or Type/id)"
Severity: #error
Expression: "entry.resource.descendants().ofType(Reference).reference.all($this in %resource.entry.fullUrl or %resource.entry.where(resource.id.exists() and ($this = resource.type().name + '/' + resource.id)).exists())"

Invariant: shc2-ecg-bdl-derived-set
Description: "Derived limb leads must appear either as all 4 (III, aVR, aVL, aVF) alongside exactly 2 direct leads (I, II), or not at all"
Severity: #error
Expression: "entry.resource.ofType(Observation).where(derivedFrom.exists()).empty() or (entry.resource.ofType(Observation).where(derivedFrom.exists()).count() = 4 and entry.resource.ofType(Observation).where(derivedFrom.empty()).count() = 2)"

Invariant: shc2-ecg-bdl-device-consistency
Description: "Observation.device must be present on every lead Observation if and only if a Device entry is present in the Bundle"
Severity: #error
Expression: "(entry.resource.ofType(Device).exists() and entry.resource.ofType(Observation).all(device.exists())) or (entry.resource.ofType(Device).empty() and entry.resource.ofType(Observation).all(device.empty()))"

// ---------------------------------------------------------------------------
// Closed Collection Bundle
// ---------------------------------------------------------------------------
Profile: Shc2EcgStripBundle
Parent: Bundle
Id: shc2-ecg-strip-bundle
Title: "SHC2 ECG Strip Closed Collection Bundle"
Description: "Strictly closed FHIR R4 collection Bundle profile for clinical ECG rhythm strips (1 Patient, 0..1 Device, 1..12 wire-encoded Lead Observations, and optional 4 codec-derived Einthoven/Goldberger limb-lead Observations)."
* obeys shc2-ecg-bdl-unique-fullurl
* obeys shc2-ecg-bdl-no-contained
* obeys shc2-ecg-bdl-no-ext
* obeys shc2-ecg-bdl-refs-resolve
* obeys shc2-ecg-bdl-derived-set
* obeys shc2-ecg-bdl-device-consistency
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

// Closed entry slicing discriminated structurally by resource type and derivedFrom presence
* entry 2..14
* entry ^slicing.discriminator[0].type = #type
* entry ^slicing.discriminator[0].path = "resource"
* entry ^slicing.discriminator[1].type = #exists
* entry ^slicing.discriminator[1].path = "resource.ofType(Observation).derivedFrom"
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
    leadObservation 1..12 and
    derivedLeadObservation 0..4

* entry[patient].resource only Shc2EcgStripPatient
* entry[device].resource only Shc2EcgStripDevice
* entry[leadObservation].resource only Shc2EcgStripLeadObservation
* entry[derivedLeadObservation].resource only Shc2EcgStripDerivedLeadObservation
