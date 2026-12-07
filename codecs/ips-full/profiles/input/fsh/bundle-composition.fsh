// Closed derivative Composition and Bundle profiles with closed slicing & FHIRPath invariants.

// ---------------------------------------------------------------------------
// Composition
// ---------------------------------------------------------------------------
RuleSet: CloseSectionCommon(secSlice)
* section[{secSlice}].extension[section-note] 0..0
* section[{secSlice}].extension 0..0
* section[{secSlice}].modifierExtension 0..0
* section[{secSlice}].title 1..1
* section[{secSlice}].code only Shc2IpsCodeableConcept
* section[{secSlice}].author 0..0
* section[{secSlice}].focus 0..0
* section[{secSlice}].text 1..1
* section[{secSlice}].text.status = #generated (exactly)
* section[{secSlice}].mode 0..0
* section[{secSlice}].orderedBy 0..0
* section[{secSlice}].section 0..0

Profile: Shc2IpsComposition
Parent: $IPS-Composition
Id: shc2-ips-composition
Title: "SHC2 IPS Closed Composition"
Description: "Closed derivative of Composition-uv-ips allowing only the 12 ips-full sections and generated narratives."
* insert CloseDomainResource
* identifier 0..0
* status = #final (exactly)
* type 1..1
* type only Shc2IpsCodeableConcept
* category 0..0
* subject 1..1
* subject only Reference(Shc2IpsPatient)
* subject.reference 1..1
* subject.type 0..0
* subject.identifier 0..0
* subject.display 0..0
* encounter 0..0
* date 1..1
* author 1..1
* author only Reference(Shc2IpsOrganization)
* author.reference 1..1
* author.type 0..0
* author.identifier 0..0
* author.display 0..0
* title 1..1
* confidentiality 0..0
* attester 0..0
* custodian 1..1
* custodian only Reference(Shc2IpsOrganization)
* custodian.reference 1..1
* custodian.type 0..0
* custodian.identifier 0..0
* custodian.display 0..0
* relatesTo 0..0
* event[careProvisioningEvent] 0..0
* event 0..0

// Closed section slicing: keep the 12 ips-full sections, forbid the 4 unsupported IPS sections
* section ^slicing.rules = #closed
* section[sectionFunctionalStatus] 0..0
* section[sectionPastProblems] 0..0
* section[sectionPatientStory] 0..0
* section[sectionPlanOfCare] 0..0

// On sliced section[*].entry elements, close slicing and constrain each kept slice
// (setting excluded inherited slices to 0..0) rather than narrowing the parent `entry` type
// across incompatible inherited slice types (required by HL7 SnapshotGenerator).

// 1. Allergies (mandatory)
* insert CloseSectionCommon(sectionAllergies)
* section[sectionAllergies].entry ^slicing.rules = #closed
* section[sectionAllergies].entry[allergyOrIntolerance] 0..64
* section[sectionAllergies].entry[allergyOrIntolerance] only Reference(Shc2IpsAllergyIntolerance)
* section[sectionAllergies].emptyReason 0..1
* section[sectionAllergies].emptyReason only Shc2IpsCodeableConcept
* section[sectionAllergies].emptyReason from Shc2IpsEmptyReasonVS (required)

// 2. Medications (mandatory)
* insert CloseSectionCommon(sectionMedications)
* section[sectionMedications].entry ^slicing.rules = #closed
* section[sectionMedications].entry[medicationStatementOrRequest] 0..64
* section[sectionMedications].entry[medicationStatementOrRequest] only Reference(Shc2IpsMedicationStatement or Shc2IpsMedicationRequest)
* section[sectionMedications].emptyReason 0..1
* section[sectionMedications].emptyReason only Shc2IpsCodeableConcept
* section[sectionMedications].emptyReason from Shc2IpsEmptyReasonVS (required)

// 3. Problems (mandatory)
* insert CloseSectionCommon(sectionProblems)
* section[sectionProblems].entry ^slicing.rules = #closed
* section[sectionProblems].entry[problem] 0..64
* section[sectionProblems].entry[problem] only Reference(Shc2IpsCondition)
* section[sectionProblems].emptyReason 0..1
* section[sectionProblems].emptyReason only Shc2IpsCodeableConcept
* section[sectionProblems].emptyReason from Shc2IpsEmptyReasonVS (required)

// 4. Immunizations (optional)
* insert CloseSectionCommon(sectionImmunizations)
* section[sectionImmunizations].emptyReason 0..0
* section[sectionImmunizations].entry ^slicing.rules = #closed
* section[sectionImmunizations].entry[immunization] 1..64
* section[sectionImmunizations].entry[immunization] only Reference(Shc2IpsImmunization)

// 5. Procedures (optional)
* insert CloseSectionCommon(sectionProceduresHx)
* section[sectionProceduresHx].emptyReason 0..0
* section[sectionProceduresHx].entry ^slicing.rules = #closed
* section[sectionProceduresHx].entry[procedure] 1..64
* section[sectionProceduresHx].entry[procedure] only Reference(Shc2IpsProcedure)

// 6. Diagnostic Results (optional)
* insert CloseSectionCommon(sectionResults)
* section[sectionResults].emptyReason 0..0
* section[sectionResults].entry ^slicing.rules = #closed
* section[sectionResults].entry[results-observation-laboratory-pathology] 0..128
* section[sectionResults].entry[results-observation-laboratory-pathology] only Reference(Shc2IpsObservationLab)
* section[sectionResults].entry[results-observation-radiology] 0..128
* section[sectionResults].entry[results-observation-radiology] only Reference(Shc2IpsObservationRadiology)
* section[sectionResults].entry[results-diagnosticReport] 0..0
* section[sectionResults].entry 1..128

// 7. Vital Signs (optional)
* insert CloseSectionCommon(sectionVitalSigns)
* section[sectionVitalSigns].emptyReason 0..0
* section[sectionVitalSigns].entry ^slicing.rules = #closed
* section[sectionVitalSigns].entry[vitalSign] 1..64
* section[sectionVitalSigns].entry[vitalSign] only Reference(Shc2IpsObservationVitalSign)

// 8. Medical Devices (optional)
* insert CloseSectionCommon(sectionMedicalDevices)
* section[sectionMedicalDevices].emptyReason 0..0
* section[sectionMedicalDevices].entry ^slicing.rules = #closed
* section[sectionMedicalDevices].entry[deviceStatement] 1..32
* section[sectionMedicalDevices].entry[deviceStatement] only Reference(Shc2IpsDeviceUseStatement)

// 9. Social History (optional)
* insert CloseSectionCommon(sectionSocialHistory)
* section[sectionSocialHistory].emptyReason 0..0
* section[sectionSocialHistory].entry ^slicing.rules = #closed
* section[sectionSocialHistory].entry[smokingTobaccoUse] 0..1
* section[sectionSocialHistory].entry[smokingTobaccoUse] only Reference(Shc2IpsObservationTobaccoUse)
* section[sectionSocialHistory].entry[alcoholUse] 0..1
* section[sectionSocialHistory].entry[alcoholUse] only Reference(Shc2IpsObservationAlcoholUse)
* section[sectionSocialHistory].entry 1..2

// 10. Pregnancy History (optional)
* insert CloseSectionCommon(sectionPregnancyHx)
* section[sectionPregnancyHx].emptyReason 0..0
* section[sectionPregnancyHx].entry ^slicing.rules = #closed
* section[sectionPregnancyHx].entry[pregnancyStatus] 0..32
* section[sectionPregnancyHx].entry[pregnancyStatus] only Reference(Shc2IpsObservationPregnancyStatus)
* section[sectionPregnancyHx].entry[pregnancyOutcome] 0..32
* section[sectionPregnancyHx].entry[pregnancyOutcome] only Reference(Shc2IpsObservationPregnancyOutcome)
* section[sectionPregnancyHx].entry 1..32

// 11. Advance Directives (optional)
* insert CloseSectionCommon(sectionAdvanceDirectives)
* section[sectionAdvanceDirectives].emptyReason 0..0
* section[sectionAdvanceDirectives].entry ^slicing.rules = #closed
* section[sectionAdvanceDirectives].entry[advanceDirectivesConsent] 1..16
* section[sectionAdvanceDirectives].entry[advanceDirectivesConsent] only Reference(Shc2IpsConsent)

// 12. Alerts (optional)
* insert CloseSectionCommon(sectionAlerts)
* section[sectionAlerts].emptyReason 0..0
* section[sectionAlerts].entry ^slicing.rules = #closed
* section[sectionAlerts].entry[alertsFlag] 1..32
* section[sectionAlerts].entry[alertsFlag] only Reference(Shc2IpsFlag)

// ---------------------------------------------------------------------------
// Bundle Invariants
// ---------------------------------------------------------------------------
Invariant: shc2-bdl-first-comp
Description: "First Bundle entry must be the Composition"
Severity: #error
Expression: "entry.first().resource is Composition"

Invariant: shc2-bdl-unique-fullurl
Description: "Every Bundle.entry.fullUrl must be unique"
Severity: #error
Expression: "entry.fullUrl.isDistinct()"

Invariant: shc2-bdl-no-contained
Description: "Contained resources are forbidden; use top-level Bundle entries instead"
Severity: #error
Expression: "entry.resource.contained.empty()"

Invariant: shc2-bdl-no-ext
Description: "No modifierExtensions anywhere, and no extensions except data-absent-reason on IPS mandatory-date/performer elements"
Severity: #error
Expression: "descendants().modifierExtension.empty() and descendants().extension.where(url != 'http://hl7.org/fhir/StructureDefinition/data-absent-reason').empty()"

Invariant: shc2-bdl-refs-resolve
Description: "Every internal Reference.reference must resolve to an entry in this Bundle (fullUrl or Type/id)"
Severity: #error
Expression: "entry.resource.descendants().ofType(Reference).reference.all($this in %resource.entry.fullUrl or %resource.entry.where(resource.id.exists() and ($this = resource.type().name + '/' + resource.id)).exists())"

Invariant: shc2-bdl-org-cap
Description: "At least 1 Organization (author and optional custodian/performer)"
Severity: #error
Expression: "entry.resource.ofType(Organization).count() >= 1"

// ---------------------------------------------------------------------------
// Bundle
// ---------------------------------------------------------------------------
Profile: Shc2IpsBundle
Parent: $IPS-Bundle
Id: shc2-ips-bundle
Title: "SHC2 IPS Closed Document Bundle"
Description: "Strictly closed derivative of Bundle-uv-ips guaranteeing zero clinicalUnmapped projection through ips-full."
* obeys shc2-bdl-first-comp
* obeys shc2-bdl-unique-fullurl
* obeys shc2-bdl-no-contained
* obeys shc2-bdl-no-ext
* obeys shc2-bdl-refs-resolve
* obeys shc2-bdl-org-cap
* implicitRules 0..0
* language 0..0
* meta 0..1
* meta.versionId 0..0
* meta.lastUpdated 0..0
* meta.source 0..0
* meta.security 0..0
* meta.tag 0..1
* meta.tag only Shc2IpsSubsettedTag
* identifier 1..1
* identifier.use 0..0
* identifier.type 0..0
* identifier.system 1..1
* identifier.value 1..1
* identifier.period 0..0
* identifier.assigner 0..0
* type = #document (exactly)
* timestamp 1..1
* total 0..0
* link 0..0
* signature 0..0

// Closed entry slicing
* entry ^slicing.rules = #closed
* entry.link 0..0
* entry.fullUrl 1..1
* entry.resource 1..1
* entry.search 0..0
* entry.request 0..0
* entry.response 0..0

// Supported slices narrowed to closed derivative profiles & caps
* entry[composition] 1..1
* entry[composition].resource only Shc2IpsComposition
* entry[patient] 1..1
* entry[patient].resource only Shc2IpsPatient
* entry[organization] 1..*
* entry[organization].resource only Shc2IpsOrganization
* entry[allergyintolerance] 0..64
* entry[allergyintolerance].resource only Shc2IpsAllergyIntolerance
* entry[condition] 0..64
* entry[condition].resource only Shc2IpsCondition
* entry[medicationstatement] 0..64
* entry[medicationstatement].resource only Shc2IpsMedicationStatement
* entry[medicationrequest] 0..64
* entry[medicationrequest].resource only Shc2IpsMedicationRequest
* entry[medication] 0..64
* entry[medication].resource only Shc2IpsMedication
* entry[immunization] 0..64
* entry[immunization].resource only Shc2IpsImmunization
* entry[procedure] 0..64
* entry[procedure].resource only Shc2IpsProcedure
* entry[observation-results-laboratory-pathology] 0..128
* entry[observation-results-laboratory-pathology].resource only Shc2IpsObservationLab
* entry[observation-results-radiology] 0..128
* entry[observation-results-radiology].resource only Shc2IpsObservationRadiology
* entry[observation-vital-signs] 0..64
* entry[observation-vital-signs].resource only Shc2IpsObservationVitalSign
* entry[observation-tobacco-use] 0..1
* entry[observation-tobacco-use].resource only Shc2IpsObservationTobaccoUse
* entry[observation-alcohol-use] 0..1
* entry[observation-alcohol-use].resource only Shc2IpsObservationAlcoholUse
* entry[observation-pregnancy-status] 0..32
* entry[observation-pregnancy-status].resource only Shc2IpsObservationPregnancyStatus
* entry[observation-pregnancy-edd] 0..32
* entry[observation-pregnancy-edd].resource only Shc2IpsObservationPregnancyEdd
* entry[observation-pregnancy-outcome] 0..32
* entry[observation-pregnancy-outcome].resource only Shc2IpsObservationPregnancyOutcome
* entry[device] 0..32
* entry[device].resource only Shc2IpsDevice
* entry[deviceusestatement] 0..32
* entry[deviceusestatement].resource only Shc2IpsDeviceUseStatement
* entry[consent] 0..16
* entry[consent].resource only Shc2IpsConsent
* entry[flag] 0..32
* entry[flag].resource only Shc2IpsFlag

// Explicitly forbid unsupported inherited Bundle-uv-ips slices
* entry[careplan] 0..0
* entry[clinicalimpression] 0..0
* entry[diagnosticreport] 0..0
* entry[documentreference] 0..0
* entry[imagingstudy] 0..0
* entry[immunizationrecommendation] 0..0
* entry[practitioner] 0..0
* entry[practitionerrole] 0..0
* entry[specimen] 0..0
