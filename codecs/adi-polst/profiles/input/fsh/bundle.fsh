// Closed FHIR R4 document Bundle profile for `adi-polst` with closed entry slicing & FHIRPath invariants.

// ---------------------------------------------------------------------------
// Bundle Invariants
// ---------------------------------------------------------------------------
Invariant: shc2-adi-bdl-first-comp
Description: "First Bundle entry must be the Composition"
Severity: #error
Expression: "entry.first().resource is Composition"

Invariant: shc2-adi-bdl-unique-fullurl
Description: "Every Bundle.entry.fullUrl must be unique"
Severity: #error
Expression: "entry.fullUrl.isDistinct()"

Invariant: shc2-adi-bdl-no-contained
Description: "Contained resources are forbidden; use top-level Bundle entries instead"
Severity: #error
Expression: "entry.resource.contained.empty()"

Invariant: shc2-adi-bdl-no-ext
Description: "No modifierExtensions anywhere; only PACIO adi-document-revoke-status (on Composition) and adi-enclosedPrecondition-extension (on Observation or Goal.description) are permitted"
Severity: #error
Expression: "descendants().modifierExtension.empty() and entry.resource.where(($this is Composition or $this is Observation or $this is Goal).not()).descendants().extension.empty() and entry.resource.ofType(Composition).extension.where(url != 'http://hl7.org/fhir/us/pacio-adi/StructureDefinition/adi-document-revoke-status').empty() and entry.resource.ofType(Composition).section.descendants().extension.empty() and entry.resource.ofType(Observation).extension.where(url != 'http://hl7.org/fhir/us/pacio-adi/StructureDefinition/adi-enclosedPrecondition-extension').empty() and entry.resource.ofType(Goal).extension.empty() and entry.resource.ofType(Goal).description.extension.where(url != 'http://hl7.org/fhir/us/pacio-adi/StructureDefinition/adi-enclosedPrecondition-extension').empty()"

Invariant: shc2-adi-bdl-refs-resolve
Description: "Every internal Reference.reference must resolve to an entry in this Bundle (fullUrl or Type/id)"
Severity: #error
Expression: "entry.resource.descendants().ofType(Reference).where(reference.exists()).reference.all($this in %resource.entry.fullUrl or %resource.entry.where(resource.id.exists() and ($this = resource.type().name + '/' + resource.id)).exists())"

Invariant: shc2-adi-bdl-has-clinical
Description: "Bundle must carry at least one portable medical order, healthcare proxy, care preference, or personal goal"
Severity: #error
Expression: "entry.resource.ofType(ServiceRequest).exists() or entry.resource.ofType(RelatedPerson).exists() or entry.resource.ofType(Observation).exists() or entry.resource.ofType(Goal).exists()"

Invariant: shc2-adi-bdl-pract-prov
Description: "A signing clinician Practitioner entry must be accompanied by an attestation Provenance entry"
Severity: #error
Expression: "entry.resource.ofType(Practitioner).exists() implies entry.resource.ofType(Provenance).exists()"

// ---------------------------------------------------------------------------
// Bundle
// ---------------------------------------------------------------------------
Profile: Shc2AdiPolstBundle
Parent: Bundle
Id: shc2-adi-polst-bundle
Title: "SHC2 ADI/POLST Closed Document Bundle"
Description: "Strictly closed FHIR R4 document Bundle profile derived from HL7 PACIO ADI 2.0.0-ballot, US Core 8.0.0, and National POLST for adi-polst Full FHIR Lockdown."
* obeys shc2-adi-bdl-first-comp
* obeys shc2-adi-bdl-unique-fullurl
* obeys shc2-adi-bdl-no-contained
* obeys shc2-adi-bdl-no-ext
* obeys shc2-adi-bdl-refs-resolve
* obeys shc2-adi-bdl-has-clinical
* obeys shc2-adi-bdl-pract-prov
* implicitRules 0..0
* language 0..0
* meta 0..1
* meta.versionId 0..0
* meta.lastUpdated 0..0
* meta.source 0..0
* meta.security 0..0
* meta.tag 0..0
* identifier 1..1
* identifier only Shc2AdiPolstIdentifier
* type = #document (exactly)
* timestamp 1..1
* total 0..0
* link 0..0
* signature 0..0

// Closed entry slicing by resource profile
* entry 4..21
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
    composition 1..1 and
    patient 1..1 and
    proxy 0..4 and
    consent 1..1 and
    order 0..7 and
    preferenceObservation 0..4 and
    goal 0..1 and
    practitioner 0..1 and
    provenance 0..1
* entry[composition].resource only Shc2AdiPolstComposition
* entry[patient].resource only Shc2AdiPolstPatient
* entry[proxy].resource only Shc2AdiPolstProxy
* entry[consent].resource only Shc2AdiPolstConsent
* entry[order].resource only Shc2AdiPolstOrder
* entry[preferenceObservation].resource only Shc2AdiPolstPreferenceObservation
* entry[goal].resource only Shc2AdiPolstGoal
* entry[practitioner].resource only Shc2AdiPolstPractitioner
* entry[provenance].resource only Shc2AdiPolstProvenance
