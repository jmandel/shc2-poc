// Closed collection Bundle profile for `eye-exam` with closed entry slicing & FHIRPath invariants.

// ---------------------------------------------------------------------------
// Bundle Invariants
// ---------------------------------------------------------------------------
Invariant: shc2-eye-bdl-unique-fullurl
Description: "Every Bundle.entry.fullUrl must be unique"
Severity: #error
Expression: "entry.fullUrl.isDistinct()"

Invariant: shc2-eye-bdl-no-contained
Description: "Contained resources are forbidden; use top-level Bundle entries instead"
Severity: #error
Expression: "entry.resource.contained.empty()"

Invariant: shc2-eye-bdl-no-ext
Description: "No modifierExtensions anywhere; only shc2-eye-exam-rx-expiration on VisionPrescription, data-absent-reason on VisionPrescription.prescriber, and bodySite on Observation.bodySite are permitted"
Severity: #error
Expression: "descendants().modifierExtension.empty() and entry.resource.where(($this is VisionPrescription or $this is Observation).not()).descendants().extension.empty() and entry.resource.ofType(VisionPrescription).extension.where(url != 'https://lab.smarthealth.cards/StructureDefinition/shc2-eye-exam-rx-expiration').empty() and entry.resource.ofType(VisionPrescription).prescriber.extension.where(url != 'http://hl7.org/fhir/StructureDefinition/data-absent-reason').empty() and entry.resource.ofType(VisionPrescription).lensSpecification.descendants().extension.empty() and entry.resource.ofType(Observation).extension.empty() and entry.resource.ofType(Observation).bodySite.extension.where(url != 'http://hl7.org/fhir/StructureDefinition/bodySite').empty() and entry.resource.ofType(Observation).component.descendants().extension.empty()"

Invariant: shc2-eye-bdl-refs-resolve
Description: "Every internal Reference.reference must resolve to an entry in this Bundle (fullUrl or Type/id)"
Severity: #error
Expression: "entry.resource.descendants().ofType(Reference).reference.all($this in %resource.entry.fullUrl or %resource.entry.where(resource.id.exists() and ($this = resource.type().name + '/' + resource.id)).exists())"

Invariant: shc2-eye-bdl-has-clinical
Description: "Bundle must contain at least one lateralized visit Observation or one VisionPrescription"
Severity: #error
Expression: "entry.resource.ofType(VisionPrescription).exists() or entry.resource.ofType(Observation).where(effective.exists() and bodySite.exists()).exists()"

// ---------------------------------------------------------------------------
// Bundle
// ---------------------------------------------------------------------------
Profile: Shc2EyeExamBundle
Parent: Bundle
Id: shc2-eye-exam-bundle
Title: "SHC2 Eye Exam Closed Collection Bundle"
Description: "Strictly closed base FHIR R4 collection Bundle profile for longitudinal eye exams, glaucoma trajectories, and optical VisionPrescriptions."
* obeys shc2-eye-bdl-unique-fullurl
* obeys shc2-eye-bdl-no-contained
* obeys shc2-eye-bdl-no-ext
* obeys shc2-eye-bdl-refs-resolve
* obeys shc2-eye-bdl-has-clinical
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
    practitioner 0..5 and
    organization 0..1 and
    bodyStructure 0..2 and
    condition 0..1 and
    medicationStatement 0..1 and
    targetIopGoal 0..2 and
    pachymetryObs 0..2 and
    iopObs 0..128 and
    vaObs 0..384 and
    cupDiscObs 0..128 and
    vfObs 0..256 and
    rnflObs 0..128 and
    refractionObs 0..128 and
    visionPrescription 0..4 and
    pdObs 0..4
* entry[patient].resource only Shc2EyeExamPatient
* entry[practitioner].resource only Shc2EyeExamPractitioner
* entry[organization].resource only Shc2EyeExamOrganization
* entry[bodyStructure].resource only Shc2EyeExamBodyStructure
* entry[condition].resource only Shc2EyeExamCondition
* entry[medicationStatement].resource only Shc2EyeExamMedicationStatement
* entry[targetIopGoal].resource only Shc2EyeExamTargetIopGoal
* entry[pachymetryObs].resource only Shc2EyeExamPachymetryObs
* entry[iopObs].resource only Shc2EyeExamIopObs
* entry[vaObs].resource only Shc2EyeExamVaObs
* entry[cupDiscObs].resource only Shc2EyeExamCupDiscObs
* entry[vfObs].resource only Shc2EyeExamVfObs
* entry[rnflObs].resource only Shc2EyeExamRnflObs
* entry[refractionObs].resource only Shc2EyeExamRefractionObs
* entry[visionPrescription].resource only Shc2EyeExamVisionPrescription
* entry[pdObs].resource only Shc2EyeExamPdObs
