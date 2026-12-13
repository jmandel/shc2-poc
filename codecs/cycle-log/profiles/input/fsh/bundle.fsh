// Closed collection Bundle profile for `cycle-log` with closed entry slicing & FHIRPath invariants.

// ---------------------------------------------------------------------------
// Bundle Invariants
// ---------------------------------------------------------------------------
Invariant: shc2-cy-bdl-unique-fullurl
Description: "Every Bundle.entry.fullUrl must be unique"
Severity: #error
Expression: "entry.fullUrl.isDistinct()"

Invariant: shc2-cy-bdl-local-id
Description: "A resource:N fullUrl requires the matching string id N, with 1 to 64 decimal digits and no leading zeros."
Severity: #error
Expression: "entry.where(fullUrl.lower().startsWith('resource:')).all(fullUrl.matches('^resource:(0|[1-9][0-9]{0,63})$') and resource.id.exists() and fullUrl = ('resource:' & resource.id))"

Invariant: shc2-cy-bdl-no-contained
Description: "Contained resources are forbidden; use top-level Bundle entries instead"
Severity: #error
Expression: "entry.resource.contained.empty()"

Invariant: shc2-cy-bdl-no-ext
Description: "Extensions and modifierExtensions are forbidden everywhere in Shc2CycleLogBundle"
Severity: #error
Expression: "descendants().extension.empty() and descendants().modifierExtension.empty()"

Invariant: shc2-cy-bdl-refs-resolve
Description: "Every internal Reference.reference must resolve to an entry in this Bundle (fullUrl or Type/id)"
Severity: #error
Expression: "entry.resource.descendants().ofType(Reference).reference.all($this in %resource.entry.fullUrl or %resource.entry.where(resource.id.exists() and ($this = resource.type().name + '/' + resource.id)).exists())"

// ---------------------------------------------------------------------------
// Bundle
// ---------------------------------------------------------------------------
Profile: Shc2CycleLogBundle
Parent: Bundle
Id: shc2-cycle-log-bundle
Title: "SHC2 Cycle-Log Closed Collection Bundle"
Description: "Strictly closed FHIR R4 collection Bundle profile for cycle-log Full FHIR Lockdown."
* obeys shc2-cy-bdl-unique-fullurl
* obeys shc2-cy-bdl-local-id
* obeys shc2-cy-bdl-no-contained
* obeys shc2-cy-bdl-no-ext
* obeys shc2-cy-bdl-refs-resolve
* implicitRules 0..0
* language 0..0
* meta 0..1
* meta.extension 0..0
* meta.versionId 0..0
* meta.lastUpdated 0..0
* meta.source 0..0
* meta.profile 0..2
* meta.security 0..0
* meta.tag 0..1
* meta.tag only Shc2CycleLogSubsettedTag
* identifier 0..0
* type = #collection (exactly)
* timestamp 0..1
* total 0..0
* link 0..0
* signature 0..0

// Closed entry slicing by resource profile
* entry 1..*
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
    condition 0..* and
    procedure 0..* and
    medication 0..* and
    observation 0..*
* entry[patient].resource only Shc2CycleLogPatient
* entry[device].resource only Shc2CycleLogDevice
* entry[condition].resource only Shc2CycleLogCondition
* entry[procedure].resource only Shc2CycleLogProcedure
* entry[medication].resource only Shc2CycleLogMedicationStatement
* entry[observation].resource only Shc2CycleLogObservation
