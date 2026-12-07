// Closed collection Bundle profile for `oncology-mcode` with closed entry slicing & FHIRPath invariants.

// ---------------------------------------------------------------------------
// Bundle Invariants
// ---------------------------------------------------------------------------
Invariant: shc2-onc-bdl-unique-fullurl
Description: "Every Bundle.entry.fullUrl must be unique"
Severity: #error
Expression: "entry.fullUrl.isDistinct()"

Invariant: shc2-onc-bdl-no-contained
Description: "Contained resources are forbidden; use top-level Bundle entries instead"
Severity: #error
Expression: "entry.resource.contained.empty()"

Invariant: shc2-onc-bdl-no-ext
Description: "No modifierExtensions anywhere, and no extensions except the exact mCODE 4.0.0 extensions emitted by oncology-mcode"
Severity: #error
Expression: "descendants().modifierExtension.empty() and descendants().extension.where(url != 'http://hl7.org/fhir/us/mcode/StructureDefinition/mcode-laterality-qualifier' and url != 'http://hl7.org/fhir/us/mcode/StructureDefinition/mcode-histology-morphology-behavior' and url != 'http://hl7.org/fhir/us/mcode/StructureDefinition/mcode-cancer-disease-status-evidence-type' and url != 'http://hl7.org/fhir/StructureDefinition/condition-related' and url != 'http://hl7.org/fhir/us/mcode/StructureDefinition/mcode-procedure-intent' and url != 'http://hl7.org/fhir/us/mcode/StructureDefinition/mcode-radiotherapy-sessions' and url != 'http://hl7.org/fhir/us/mcode/StructureDefinition/mcode-radiotherapy-dose-delivered-to-volume' and url != 'volume' and url != 'totalDoseDelivered' and url != 'fractionsDelivered' and url != 'http://hl7.org/fhir/us/mcode/StructureDefinition/mcode-radiotherapy-modality-and-technique' and url != 'http://hl7.org/fhir/us/mcode/StructureDefinition/mcode-radiotherapy-modality' and url != 'http://hl7.org/fhir/us/mcode/StructureDefinition/mcode-radiotherapy-technique').empty()"

Invariant: shc2-onc-bdl-refs-resolve
Description: "Every internal Reference.reference must resolve to an entry in this Bundle (fullUrl or Type/id)"
Severity: #error
Expression: "entry.resource.descendants().ofType(Reference).reference.all($this in %resource.entry.fullUrl or %resource.entry.where(resource.id.exists() and ($this = resource.type().name + '/' + resource.id)).exists())"

// ---------------------------------------------------------------------------
// Bundle
// ---------------------------------------------------------------------------
Profile: Shc2OncologyMcodeBundle
Parent: Bundle
Id: shc2-oncology-mcode-bundle
Title: "SHC2 Oncology mCODE Closed Collection Bundle"
Description: "Strictly closed FHIR R4 collection Bundle profile derived from hl7.fhir.us.mcode#4.0.0 for oncology-mcode Full FHIR Lockdown."
* obeys shc2-onc-bdl-unique-fullurl
* obeys shc2-onc-bdl-no-contained
* obeys shc2-onc-bdl-no-ext
* obeys shc2-onc-bdl-refs-resolve
* implicitRules 0..0
* language 0..0
* meta 0..1
* meta.versionId 0..0
* meta.lastUpdated 0..0
* meta.source 0..0
* meta.security 0..0
* meta.tag 0..0
* identifier 0..1
* identifier only Shc2OncologyMcodeIdentifier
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
    primaryCancer 1..1 and
    secondaryCancer 0..8 and
    tnmStageGroup 0..1 and
    tnmPrimaryTumor 0..1 and
    tnmRegionalNodes 0..1 and
    tnmDistantMetastases 0..1 and
    cancerStage 0..1 and
    cancerDiseaseStatus 0..1 and
    ecog 0..1 and
    karnofsky 0..1 and
    tumorMarker 0..24 and
    genomicVariant 0..24 and
    medicationStatement 0..12 and
    immunotherapyFlag 0..12 and
    radiotherapyVolume 0..6 and
    radiotherapyCourse 0..6 and
    surgicalProcedure 0..6
* entry[patient].resource only Shc2OncologyMcodePatient
* entry[practitioner].resource only Shc2OncologyMcodePractitioner
* entry[organization].resource only Shc2OncologyMcodeOrganization
* entry[primaryCancer].resource only Shc2OncologyMcodePrimaryCancerCondition
* entry[secondaryCancer].resource only Shc2OncologyMcodeSecondaryCancerCondition
* entry[tnmStageGroup].resource only Shc2OncologyMcodeTnmStageGroup
* entry[tnmPrimaryTumor].resource only Shc2OncologyMcodeTnmPrimaryTumor
* entry[tnmRegionalNodes].resource only Shc2OncologyMcodeTnmRegionalNodes
* entry[tnmDistantMetastases].resource only Shc2OncologyMcodeTnmDistantMetastases
* entry[cancerStage].resource only Shc2OncologyMcodeCancerStage
* entry[cancerDiseaseStatus].resource only Shc2OncologyMcodeCancerDiseaseStatus
* entry[ecog].resource only Shc2OncologyMcodeEcogPerformanceStatus
* entry[karnofsky].resource only Shc2OncologyMcodeKarnofskyPerformanceStatus
* entry[tumorMarker].resource only Shc2OncologyMcodeTumorMarkerTest
* entry[genomicVariant].resource only Shc2OncologyMcodeGenomicVariant
* entry[medicationStatement].resource only Shc2OncologyMcodeMedicationStatement
* entry[immunotherapyFlag].resource only Shc2OncologyMcodeImmunotherapyFlag
* entry[radiotherapyVolume].resource only Shc2OncologyMcodeRadiotherapyVolume
* entry[radiotherapyCourse].resource only Shc2OncologyMcodeRadiotherapyCourseSummary
* entry[surgicalProcedure].resource only Shc2OncologyMcodeSurgicalProcedure
