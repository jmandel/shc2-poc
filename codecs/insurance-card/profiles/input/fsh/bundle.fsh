// Closed collection Bundle profile for `insurance-card` with closed entry slicing & FHIRPath invariants.

// ---------------------------------------------------------------------------
// Bundle Invariants
// ---------------------------------------------------------------------------
Invariant: shc2-ins-bdl-unique-fullurl
Description: "Every Bundle.entry.fullUrl must be unique"
Severity: #error
Expression: "entry.fullUrl.isDistinct()"

Invariant: shc2-ins-bdl-no-contained
Description: "Contained resources are forbidden; use top-level Bundle entries instead"
Severity: #error
Expression: "entry.resource.contained.empty()"

Invariant: shc2-ins-bdl-no-ext
Description: "No modifierExtensions anywhere, and no extensions except official C4DIC-AdditionalCardInformation-extension and C4DIC-BeneficiaryCostString-extension"
Severity: #error
Expression: "descendants().modifierExtension.empty() and descendants().extension.where(url != 'http://hl7.org/fhir/us/insurance-card/StructureDefinition/C4DIC-AdditionalCardInformation-extension' and url != 'http://hl7.org/fhir/us/insurance-card/StructureDefinition/C4DIC-BeneficiaryCostString-extension').empty()"

Invariant: shc2-ins-bdl-refs-resolve
Description: "Every internal Reference.reference must resolve to an entry in this Bundle (fullUrl or Type/id)"
Severity: #error
Expression: "entry.resource.descendants().ofType(Reference).reference.all($this in %resource.entry.fullUrl or %resource.entry.where(resource.id.exists() and ($this = resource.type().name + '/' + resource.id)).exists())"

Invariant: shc2-ins-bdl-cost-pair
Description: "Coverage.costToBeneficiary and InsurancePlan must be present or absent together"
Severity: #error
Expression: "entry.resource.ofType(Coverage).costToBeneficiary.exists() = entry.resource.ofType(InsurancePlan).exists()"

// ---------------------------------------------------------------------------
// Bundle
// ---------------------------------------------------------------------------
Profile: Shc2InsuranceCardBundle
Parent: Bundle
Id: shc2-insurance-card-bundle
Title: "SHC2 Insurance Card Closed Collection Bundle"
Description: "Strictly closed FHIR R4 collection Bundle profile derived from CARIN Digital Insurance Card STU1.1 (hl7.fhir.us.insurance-card#1.1.0)."
* obeys shc2-ins-bdl-unique-fullurl
* obeys shc2-ins-bdl-no-contained
* obeys shc2-ins-bdl-no-ext
* obeys shc2-ins-bdl-refs-resolve
* obeys shc2-ins-bdl-cost-pair
* implicitRules 0..0
* language 0..0
* meta 0..1
* meta.extension 0..0
* meta.versionId 0..0
* meta.lastUpdated 0..0
* meta.source 0..0
* meta.profile 1..1
* meta.security 0..0
* meta.tag 0..0
* identifier 0..1
* identifier only Shc2InsuranceCardIdentifier
* type = #collection (exactly)
* timestamp 0..1
* total 0..0
* link 0..0
* signature 0..0

// Closed entry slicing by resource profile
* entry 3..6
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
    organization 1..1 and
    coverage 1..1 and
    subscriber 0..1 and
    pcp 0..1 and
    plan 0..1
* entry[patient].resource only Shc2InsuranceCardPatient
* entry[organization].resource only Shc2InsuranceCardOrganization
* entry[coverage].resource only Shc2InsuranceCardCoverage
* entry[subscriber].resource only Shc2InsuranceCardSubscriber
* entry[pcp].resource only Shc2InsuranceCardPcp
* entry[plan].resource only Shc2InsuranceCardPlan
