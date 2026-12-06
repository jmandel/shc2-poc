// Closed collection Bundle profile for `genetic-pedigree` with closed entry slicing & FHIRPath invariants.

// ---------------------------------------------------------------------------
// Bundle Invariants
// ---------------------------------------------------------------------------
Invariant: shc2-ped-bdl-unique-fullurl
Description: "Every Bundle.entry.fullUrl must be unique"
Severity: #error
Expression: "entry.fullUrl.isDistinct()"

Invariant: shc2-ped-bdl-no-contained
Description: "Contained resources are forbidden; use top-level Bundle entries instead"
Severity: #error
Expression: "entry.resource.contained.empty()"

Invariant: shc2-ped-bdl-no-ext
Description: "No modifierExtensions anywhere, and no extensions except the exact pedigree extensions defined in this IG"
Severity: #error
Expression: "descendants().modifierExtension.empty() and descendants().extension.where(url != 'https://lab.smarthealth.cards/StructureDefinition/pedigree-recorded-date' and url != 'https://lab.smarthealth.cards/StructureDefinition/pedigree-proband' and url != 'https://lab.smarthealth.cards/StructureDefinition/pedigree-counselor' and url != 'https://lab.smarthealth.cards/StructureDefinition/pedigree-indication' and url != 'https://lab.smarthealth.cards/StructureDefinition/pedigree-ancestry-notes' and url != 'https://lab.smarthealth.cards/StructureDefinition/pedigree-member-index' and url != 'https://lab.smarthealth.cards/StructureDefinition/pedigree-mother-index' and url != 'https://lab.smarthealth.cards/StructureDefinition/pedigree-father-index' and url != 'https://lab.smarthealth.cards/StructureDefinition/pedigree-adopted' and url != 'https://lab.smarthealth.cards/StructureDefinition/pedigree-twin-group' and url != 'https://lab.smarthealth.cards/StructureDefinition/pedigree-monozygotic' and url != 'https://lab.smarthealth.cards/StructureDefinition/pedigree-consanguineous-partner-index' and url != 'https://lab.smarthealth.cards/StructureDefinition/pedigree-member-id' and url != 'https://lab.smarthealth.cards/StructureDefinition/pedigree-display-label' and url != 'https://lab.smarthealth.cards/StructureDefinition/pedigree-age-years' and url != 'https://lab.smarthealth.cards/StructureDefinition/pedigree-person-family' and url != 'https://lab.smarthealth.cards/StructureDefinition/pedigree-person-given' and url != 'https://lab.smarthealth.cards/StructureDefinition/pedigree-deceased-year' and url != 'https://lab.smarthealth.cards/StructureDefinition/pedigree-genetic-variant' and url != 'https://lab.smarthealth.cards/StructureDefinition/pedigree-contributed-to-death' and url != 'gene' and url != 'hgnc' and url != 'variant' and url != 'status').empty()"

Invariant: shc2-ped-bdl-refs-resolve
Description: "Every internal Reference.reference must resolve to an entry in this Bundle (fullUrl or Type/id)"
Severity: #error
Expression: "entry.resource.descendants().ofType(Reference).reference.all($this in %resource.entry.fullUrl or %resource.entry.where(resource.id.exists() and ($this = resource.type().name + '/' + resource.id)).exists())"

// ---------------------------------------------------------------------------
// Bundle
// ---------------------------------------------------------------------------
Profile: Shc2GeneticPedigreeBundle
Parent: Bundle
Id: shc2-genetic-pedigree-bundle
Title: "SHC2 Genetic Pedigree Closed Collection Bundle"
Description: "Strictly closed FHIR R4 collection Bundle profile for genetic-pedigree Full FHIR Lockdown."
* obeys shc2-ped-bdl-unique-fullurl
* obeys shc2-ped-bdl-no-contained
* obeys shc2-ped-bdl-no-ext
* obeys shc2-ped-bdl-refs-resolve
* implicitRules 0..0
* language 0..0
* meta 0..1
* meta.versionId 0..0
* meta.lastUpdated 0..0
* meta.source 0..0
* meta.security 0..0
* meta.tag 0..0
* identifier 0..1
* identifier only Shc2GeneticPedigreeIdentifier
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
    practitioner 0..1 and
    organization 0..1 and
    group 1..1 and
    probandCondition 0..8 and
    probandVariant 0..4 and
    familyMemberHistory 0..47
* entry[patient].resource only Shc2GeneticPedigreePatient
* entry[practitioner].resource only Shc2GeneticPedigreePractitioner
* entry[organization].resource only Shc2GeneticPedigreeOrganization
* entry[group].resource only Shc2GeneticPedigreeGroup
* entry[probandCondition].resource only Shc2GeneticPedigreeCondition
* entry[probandVariant].resource only Shc2GeneticPedigreeVariant
* entry[familyMemberHistory].resource only Shc2GeneticPedigreeFamilyMemberHistory
