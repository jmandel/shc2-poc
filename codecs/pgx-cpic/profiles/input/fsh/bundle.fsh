// Closed collection Bundle profile for `pgx-cpic` with closed entry slicing & FHIRPath invariants.

// ---------------------------------------------------------------------------
// Bundle Invariants
// ---------------------------------------------------------------------------
Invariant: shc2-pgx-bdl-unique-fullurl
Description: "Every Bundle.entry.fullUrl must be unique"
Severity: #error
Expression: "entry.fullUrl.isDistinct()"

Invariant: shc2-pgx-bdl-no-contained
Description: "Contained resources are forbidden; use top-level Bundle entries instead"
Severity: #error
Expression: "entry.resource.contained.empty()"

Invariant: shc2-pgx-bdl-no-ext
Description: "Extensions and modifierExtensions are forbidden across the closed pgx-cpic Bundle"
Severity: #error
Expression: "descendants().extension.empty() and descendants().modifierExtension.empty()"

Invariant: shc2-pgx-bdl-refs-resolve
Description: "Every internal Reference.reference must resolve to an entry in this Bundle (fullUrl or Type/id)"
Severity: #error
Expression: "entry.resource.descendants().ofType(Reference).reference.all($this in %resource.entry.fullUrl or %resource.entry.where(resource.id.exists() and ($this = resource.type().name + '/' + resource.id)).exists())"

// ---------------------------------------------------------------------------
// Bundle
// ---------------------------------------------------------------------------
Profile: Shc2PgxCpicBundle
Parent: Bundle
Id: shc2-pgx-cpic-bundle
Title: "SHC2 PGx-CPIC Closed Collection Bundle"
Description: "Strictly closed FHIR R4 collection Bundle profile derived from hl7.fhir.uv.genomics-reporting#3.0.0 for pgx-cpic Full FHIR Lockdown."
* obeys shc2-pgx-bdl-unique-fullurl
* obeys shc2-pgx-bdl-no-contained
* obeys shc2-pgx-bdl-no-ext
* obeys shc2-pgx-bdl-refs-resolve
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
* entry 3..*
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
    organization 0..1 and
    genomicReport 1..1 and
    genotype 1..30 and
    phenotype 0..30 and
    therapeuticImplication 0..*
* entry[patient].resource only Shc2PgxCpicPatient
* entry[organization].resource only Shc2PgxCpicOrganization
* entry[genomicReport].resource only Shc2PgxCpicGenomicReport
* entry[genotype].resource only Shc2PgxCpicGenotype
* entry[phenotype].resource only Shc2PgxCpicPhenotype
* entry[therapeuticImplication].resource only Shc2PgxCpicTherapeuticImplication
