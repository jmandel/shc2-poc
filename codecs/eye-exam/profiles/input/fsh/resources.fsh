// Closed base FHIR R4 resource profiles for `eye-exam`.

// ---------------------------------------------------------------------------
// 1. Patient
// ---------------------------------------------------------------------------
Invariant: shc2-eye-pat-name-nonempty
Description: "Patient HumanName must have family or at least one given name"
Severity: #error
Expression: "family.exists() or given.exists()"

Profile: Shc2EyeExamPatient
Parent: Patient
Id: shc2-eye-exam-patient
Title: "SHC2 Eye Exam Closed Patient"
Description: "Closed FHIR R4 Patient profile carrying optional family/given name, administrative gender, and birthDate."
* insert CloseDomainResource
* identifier 0..0
* active 0..0
* name 0..1
* name obeys shc2-eye-pat-name-nonempty
* name.extension 0..0
* name.use 0..0
* name.text 0..0
* name.family 0..1
* name.family ^maxLength = 64
* name.given 0..4
* name.given ^maxLength = 64
* name.prefix 0..0
* name.suffix 0..0
* name.period 0..0
* telecom 0..0
* gender 0..1
* gender.extension 0..0
* birthDate 0..1
* birthDate.extension 0..0
* deceased[x] 0..0
* address 0..0
* maritalStatus 0..0
* multipleBirth[x] 0..0
* photo 0..0
* contact 0..0
* communication 0..0
* generalPractitioner 0..0
* managingOrganization 0..0
* link 0..0

// ---------------------------------------------------------------------------
// 2. Practitioner
// ---------------------------------------------------------------------------
Invariant: shc2-eye-prac-nonempty
Description: "Practitioner must carry at least one of identifier (US NPI), name, or phone telecom"
Severity: #error
Expression: "identifier.exists() or name.exists() or telecom.exists()"

Invariant: shc2-eye-npi-10digits
Description: "US NPI value must be exactly 10 ASCII digits"
Severity: #error
Expression: "value.matches('^[0-9]{10}$')"

Profile: Shc2EyeExamPractitioner
Parent: Practitioner
Id: shc2-eye-exam-practitioner
Title: "SHC2 Eye Exam Closed Practitioner"
Description: "Closed FHIR R4 Practitioner profile carrying optional US NPI identifier, display name, and phone telecom."
* insert CloseDomainResource
* obeys shc2-eye-prac-nonempty
* identifier 0..1
* identifier obeys shc2-eye-npi-10digits
* identifier.extension 0..0
* identifier.use 0..0
* identifier.type 0..0
* identifier.system 1..1
* identifier.system = $US-NPI (exactly)
* identifier.value 1..1
* identifier.period 0..0
* identifier.assigner 0..0
* active 0..0
* name 0..1
* name.extension 0..0
* name.use 0..0
* name.text 1..1
* name.text ^maxLength = 80
* name.family 0..0
* name.given 0..0
* name.prefix 0..0
* name.suffix 0..0
* name.period 0..0
* telecom 0..1
* telecom.extension 0..0
* telecom.system 1..1
* telecom.system = #phone (exactly)
* telecom.value 1..1
* telecom.value ^maxLength = 32
* telecom.use 0..0
* telecom.rank 0..0
* telecom.period 0..0
* address 0..0
* gender 0..0
* birthDate 0..0
* photo 0..0
* qualification 0..0
* communication 0..0

// ---------------------------------------------------------------------------
// 3. Organization
// ---------------------------------------------------------------------------
Profile: Shc2EyeExamOrganization
Parent: Organization
Id: shc2-eye-exam-organization
Title: "SHC2 Eye Exam Closed Organization"
Description: "Closed FHIR R4 Organization profile representing the eye clinic or practice."
* insert CloseDomainResource
* identifier 0..0
* active 0..0
* type 0..0
* name 1..1
* name ^maxLength = 96
* alias 0..0
* telecom 0..1
* telecom.extension 0..0
* telecom.system 1..1
* telecom.system = #phone (exactly)
* telecom.value 1..1
* telecom.value ^maxLength = 32
* telecom.use 0..0
* telecom.rank 0..0
* telecom.period 0..0
* address 0..0
* partOf 0..0
* contact 0..0
* endpoint 0..0

// ---------------------------------------------------------------------------
// 4. Condition (Ophthalmic / Glaucoma Diagnosis)
// ---------------------------------------------------------------------------
Invariant: shc2-eye-cond-status
Description: "Refuted diagnosis omits clinicalStatus (con-3); confirmed or provisional diagnosis requires clinicalStatus = active"
Severity: #error
Expression: "(verificationStatus.coding.code = 'refuted' and clinicalStatus.empty()) or (verificationStatus.coding.code != 'refuted' and clinicalStatus.exists())"

Profile: Shc2EyeExamCondition
Parent: Condition
Id: shc2-eye-exam-condition
Title: "SHC2 Eye Exam Closed Ophthalmic Condition"
Description: "Closed FHIR R4 Condition profile for glaucoma or ophthalmic diagnosis (excludes entered-in-error)."
* insert CloseDomainResource
* obeys shc2-eye-cond-status
* identifier 0..0
* clinicalStatus 0..1
* clinicalStatus only Shc2EyeExamCodeableConcept
* clinicalStatus.coding 1..1
* clinicalStatus.coding.system 1..1
* clinicalStatus.coding.system = $COND-CLIN (exactly)
* clinicalStatus.coding.code 1..1
* clinicalStatus.coding.code = #active (exactly)
* clinicalStatus.text 0..0
* verificationStatus 1..1
* verificationStatus only Shc2EyeExamCodeableConcept
* verificationStatus.coding 1..1
* verificationStatus.coding.system 1..1
* verificationStatus.coding.system = $COND-VER (exactly)
* verificationStatus.coding.code 1..1
* verificationStatus.coding from Shc2EyeExamCondVerStatusVS (required)
* verificationStatus.text 0..0
* category 1..1
* category only Shc2EyeExamCodeableConcept
* category.coding 1..1
* category.coding.system 1..1
* category.coding.system = $COND-CAT (exactly)
* category.coding.code 1..1
* category.coding.code = #problem-list-item (exactly)
* category.text 0..0
* severity 0..0
* code 1..1
* code only Shc2EyeExamCodeableConcept
* bodySite 0..0
* subject 1..1
* subject only Reference(Shc2EyeExamPatient)
* insert CloseReference(subject)
* encounter 0..0
* onset[x] 0..0
* abatement[x] 0..0
* recordedDate 0..0
* recorder 0..0
* asserter 0..0
* stage 0..0
* evidence 0..0
* note 0..0

// ---------------------------------------------------------------------------
// 5. MedicationStatement (Ophthalmic Drop Regimen)
// ---------------------------------------------------------------------------
Profile: Shc2EyeExamMedicationStatement
Parent: MedicationStatement
Id: shc2-eye-exam-medication-statement
Title: "SHC2 Eye Exam Closed Ophthalmic Drop Regimen"
Description: "Closed FHIR R4 MedicationStatement profile for topical ocular hypotensive medication regimen."
* insert CloseDomainResource
* identifier 0..0
* basedOn 0..0
* partOf 0..0
* status = #active (exactly)
* statusReason 0..0
* category 0..0
* medication[x] 1..1
* medication[x] only CodeableConcept
* medicationCodeableConcept.extension 0..0
* medicationCodeableConcept.coding 0..0
* medicationCodeableConcept.text 1..1
* medicationCodeableConcept.text ^maxLength = 160
* subject 1..1
* subject only Reference(Shc2EyeExamPatient)
* insert CloseReference(subject)
* context 0..0
* effective[x] 0..0
* dateAsserted 0..0
* informationSource 0..0
* derivedFrom 0..0
* reasonCode 0..0
* reasonReference 0..0
* note 0..0
* dosage 1..1
* dosage.extension 0..0
* dosage.modifierExtension 0..0
* dosage.sequence 0..0
* dosage.text 0..0
* dosage.additionalInstruction 0..0
* dosage.patientInstruction 0..0
* dosage.timing 0..0
* dosage.asNeeded[x] 0..0
* dosage.site 0..0
* dosage.route 1..1
* dosage.route only Shc2EyeExamCodeableConcept
* dosage.route.coding 1..1
* dosage.route.coding.system 1..1
* dosage.route.coding.system = $SNOMED (exactly)
* dosage.route.coding.code 1..1
* dosage.route.coding.code = #54485002 (exactly)
* dosage.route.text 0..0
* dosage.method 0..0
* dosage.doseAndRate 0..0
* dosage.maxDosePerPeriod 0..0
* dosage.maxDosePerAdministration 0..0
* dosage.maxDosePerLifetime 0..0

// ---------------------------------------------------------------------------
// 6. Goal (Target Intraocular Pressure)
// ---------------------------------------------------------------------------
Invariant: shc2-eye-target-iop-range
Description: "Target IOP upper bound must be an integer in 5..40 mmHg"
Severity: #error
Expression: "value >= 5 and value <= 40"

Profile: Shc2EyeExamTargetIopGoal
Parent: Goal
Id: shc2-eye-exam-target-iop-goal
Title: "SHC2 Eye Exam Closed Target IOP Goal"
Description: "Closed FHIR R4 Goal profile representing a right-eye or left-eye target upper-bound intraocular pressure."
* insert CloseDomainResource
* identifier 0..0
* lifecycleStatus = #active (exactly)
* achievementStatus 0..0
* category 0..0
* priority 0..0
* description 1..1
* description.extension 0..0
* description.coding 0..0
* description.text 1..1
* description.text ^maxLength = 80
* subject 1..1
* subject only Reference(Shc2EyeExamPatient)
* insert CloseReference(subject)
* start[x] 0..0
* target 1..1
* target.extension 0..0
* target.modifierExtension 0..0
* target.measure 1..1
* target.measure only Shc2EyeExamCodeableConcept
* target.measure.coding 1..1
* target.measure.coding.system 1..1
* target.measure.coding.system = $LOINC (exactly)
* target.measure.coding.code 1..1
* target.measure.coding from Shc2EyeExamIopLoincVS (required)
* target.measure.text 0..0
* target.detail[x] 1..1
* target.detail[x] only Range
* target.detailRange.extension 0..0
* target.detailRange.low 0..0
* target.detailRange.high 1..1
* target.detailRange.high obeys shc2-eye-target-iop-range
* target.detailRange.high.extension 0..0
* target.detailRange.high.value 1..1
* target.detailRange.high.unit 1..1
* target.detailRange.high.unit = "mmHg" (exactly)
* target.detailRange.high.system 1..1
* target.detailRange.high.system = $UCUM (exactly)
* target.detailRange.high.code 1..1
* target.detailRange.high.code = #mm[Hg] (exactly)
* target.due[x] 0..0
* statusDate 0..0
* statusReason 0..0
* expressedBy 0..0
* addresses 0..0
* note 0..0
* outcomeCode 0..0
* outcomeReference 0..0

// ---------------------------------------------------------------------------
// 7. VisionPrescription (Eyeglasses & Contact Lenses)
// ---------------------------------------------------------------------------
Invariant: shc2-eye-prescriber-ref-or-dar
Description: "VisionPrescription.prescriber must carry either a Practitioner reference or data-absent-reason: unknown"
Severity: #error
Expression: "reference.exists() xor extension.exists()"

Invariant: shc2-eye-vp-created-eq-written
Description: "VisionPrescription.created must equal dateWritten"
Severity: #error
Expression: "created = dateWritten"

Profile: Shc2EyeExamVisionPrescription
Parent: VisionPrescription
Id: shc2-eye-exam-vision-prescription
Title: "SHC2 Eye Exam Closed VisionPrescription"
Description: "Closed FHIR R4 VisionPrescription profile with 1..1 prescriber (Practitioner reference or data-absent-reason: unknown) and optional shc2-eye-exam-rx-expiration extension."
* insert CloseDomainResourceAllowExt
* obeys shc2-eye-vp-created-eq-written
* extension ^slicing.discriminator.type = #value
* extension ^slicing.discriminator.path = "url"
* extension ^slicing.rules = #closed
* extension contains Shc2EyeExamRxExpiration named rxExpiration 0..1
* identifier 0..0
* status = #active (exactly)
* created 1..1
* patient 1..1
* patient only Reference(Shc2EyeExamPatient)
* insert CloseReference(patient)
* encounter 0..0
* dateWritten 1..1
* prescriber 1..1
* prescriber only Reference(Shc2EyeExamPractitioner)
* prescriber obeys shc2-eye-prescriber-ref-or-dar
* prescriber.id 0..0
* prescriber.type 0..0
* prescriber.identifier 0..0
* prescriber.display 0..0
* prescriber.extension ^slicing.discriminator.type = #value
* prescriber.extension ^slicing.discriminator.path = "url"
* prescriber.extension ^slicing.rules = #closed
* prescriber.extension contains $DAR-EXT named dataAbsentReason 0..1
* prescriber.extension[dataAbsentReason].value[x] only code
* prescriber.extension[dataAbsentReason].valueCode = #unknown (exactly)
* lensSpecification 1..4
* lensSpecification.extension 0..0
* lensSpecification.modifierExtension 0..0
* lensSpecification.product 1..1
* lensSpecification.product only Shc2EyeExamCodeableConcept
* lensSpecification.eye 1..1
* lensSpecification.sphere 0..1
* lensSpecification.cylinder 0..1
* lensSpecification.axis 0..1
* lensSpecification.prism 0..2
* lensSpecification.prism.extension 0..0
* lensSpecification.prism.modifierExtension 0..0
* lensSpecification.prism.amount 1..1
* lensSpecification.prism.base 1..1
* lensSpecification.add 0..1
* lensSpecification.power 0..1
* lensSpecification.backCurve 0..1
* lensSpecification.diameter 0..1
* lensSpecification.duration 0..1
* lensSpecification.duration.extension 0..0
* lensSpecification.duration.value 1..1
* lensSpecification.duration.unit 1..1
* lensSpecification.duration.system 1..1
* lensSpecification.duration.system = $UCUM (exactly)
* lensSpecification.duration.code 1..1
* lensSpecification.duration.code from Shc2EyeExamDurationUnitVS (required)
* lensSpecification.color 0..1
* lensSpecification.color ^maxLength = 32
* lensSpecification.brand 0..1
* lensSpecification.brand ^maxLength = 64
* lensSpecification.note 0..1
* lensSpecification.note only Shc2EyeExamAnnotation
* lensSpecification.note.text ^maxLength = 128

// ---------------------------------------------------------------------------
// Shared RuleSets for Closed Ophthalmic Observations
// ---------------------------------------------------------------------------
RuleSet: CloseEyeObsBase
* insert CloseDomainResource
* identifier 0..0
* basedOn 0..0
* partOf 0..0
* status = #final (exactly)
* category 1..1
* category only Shc2EyeExamCodeableConcept
* category.coding 1..1
* category.coding.system 1..1
* category.coding.system = $OBS-CAT (exactly)
* category.coding.code 1..1
* category.coding.code = #exam (exactly)
* category.text 0..0
* subject 1..1
* subject only Reference(Shc2EyeExamPatient)
* insert CloseReference(subject)
* focus 0..0
* encounter 0..0
* issued 0..0
* performer 0..1
* performer only Reference(Shc2EyeExamPractitioner or Shc2EyeExamOrganization)
* insert CloseReference(performer)
* dataAbsentReason 0..0
* interpretation 0..0
* specimen 0..0
* device 0..0
* referenceRange 0..0
* hasMember 0..0
* derivedFrom 0..0

RuleSet: CloseEyeBodySite
* bodySite 1..1
* bodySite only Shc2EyeExamCodeableConcept
* bodySite.coding 1..1
* bodySite.coding.system 1..1
* bodySite.coding.system = $SNOMED (exactly)
* bodySite.coding.code 1..1
* bodySite.coding from Shc2EyeExamEyeBodySiteVS (required)
* bodySite.text 0..0

// ---------------------------------------------------------------------------
// 8. Pachymetry (Central Corneal Thickness) Observation
// ---------------------------------------------------------------------------
Profile: Shc2EyeExamPachymetryObs
Parent: Observation
Id: shc2-eye-exam-pachymetry-obs
Title: "SHC2 Eye Exam Closed Pachymetry Observation"
Description: "Closed FHIR R4 Observation for baseline central corneal thickness (350..750 um)."
* insert CloseEyeObsBase
* insert CloseEyeBodySite
* code only Shc2EyeExamCodeableConcept
* code.coding 1..1
* code.coding.system 1..1
* code.coding.system = $LOINC (exactly)
* code.coding.code 1..1
* code.coding from Shc2EyeExamPachymetryCodeVS (required)
* code.text 0..0
* effective[x] 0..0
* value[x] 1..1
* value[x] only Shc2EyeExamQuantity
* valueQuantity.code = #um (exactly)
* note 0..0
* method 0..0
* component 0..0

// ---------------------------------------------------------------------------
// 9. Intraocular Pressure (IOP) Observation
// ---------------------------------------------------------------------------
Profile: Shc2EyeExamIopObs
Parent: Observation
Id: shc2-eye-exam-iop-obs
Title: "SHC2 Eye Exam Closed Intraocular Pressure Observation"
Description: "Closed FHIR R4 Observation for lateralized intraocular pressure (3.0..80.0 mmHg) with optional tonometry method."
* insert CloseEyeObsBase
* insert CloseEyeBodySite
* code only Shc2EyeExamCodeableConcept
* code.text 0..0
* code.coding 2..2
* code.coding ^slicing.discriminator.type = #value
* code.coding ^slicing.discriminator.path = "system"
* code.coding ^slicing.rules = #closed
* code.coding contains
    loinc 1..1 and
    snomed 1..1
* code.coding[loinc].system 1..1
* code.coding[loinc].system = $LOINC (exactly)
* code.coding[loinc].code 1..1
* code.coding[loinc] from Shc2EyeExamIopLoincVS (required)
* code.coding[snomed].system 1..1
* code.coding[snomed].system = $SNOMED (exactly)
* code.coding[snomed].code 1..1
* code.coding[snomed].code = #41633001 (exactly)
* effective[x] 1..1
* effective[x] only dateTime
* value[x] 1..1
* value[x] only Shc2EyeExamQuantity
* valueQuantity.code = #mm[Hg] (exactly)
* note 0..1
* note only Shc2EyeExamAnnotation
* method 0..1
* method only Shc2EyeExamCodeableConcept
* component 0..0

// ---------------------------------------------------------------------------
// 10. Visual Acuity (LogMAR + Derived Snellen) Observation
// ---------------------------------------------------------------------------
Profile: Shc2EyeExamVaObs
Parent: Observation
Id: shc2-eye-exam-va-obs
Title: "SHC2 Eye Exam Closed Visual Acuity Observation"
Description: "Closed FHIR R4 Observation for lateralized uncorrected or best-corrected visual acuity (-0.30..3.00 LogMAR) with optional derived Snellen equivalent component."
* insert CloseEyeObsBase
* insert CloseEyeBodySite
* code only Shc2EyeExamCodeableConcept
* code.coding 1..1
* code.coding.system 1..1
* code.coding.system = $LOINC (exactly)
* code.coding.code 1..1
* code.coding from Shc2EyeExamVaCodeVS (required)
* effective[x] 1..1
* effective[x] only dateTime
* value[x] 1..1
* value[x] only Shc2EyeExamQuantity
* valueQuantity.code = #{LogMAR} (exactly)
* note 0..1
* note only Shc2EyeExamAnnotation
* method 0..0
* component 0..1
* component.extension 0..0
* component.modifierExtension 0..0
* component.code only Shc2EyeExamCodeableConcept
* component.code.coding 0..0
* component.code.text 1..1
* component.code.text = "Snellen equivalent (derived)" (exactly)
* component.value[x] 1..1
* component.value[x] only string
* component.dataAbsentReason 0..0
* component.interpretation 0..0
* component.referenceRange 0..0

// ---------------------------------------------------------------------------
// 11. Vertical Cup-to-Disc Ratio Observation
// ---------------------------------------------------------------------------
Profile: Shc2EyeExamCupDiscObs
Parent: Observation
Id: shc2-eye-exam-cup-disc-obs
Title: "SHC2 Eye Exam Closed Cup-to-Disc Ratio Observation"
Description: "Closed FHIR R4 Observation for lateralized vertical optic disc cup-to-disc ratio (0.1..1.0)."
* insert CloseEyeObsBase
* insert CloseEyeBodySite
* code only Shc2EyeExamCodeableConcept
* code.coding 1..1
* code.coding.system 1..1
* code.coding.system = $LOINC (exactly)
* code.coding.code 1..1
* code.coding from Shc2EyeExamCdCodeVS (required)
* code.text 0..0
* effective[x] 1..1
* effective[x] only dateTime
* value[x] 1..1
* value[x] only Shc2EyeExamQuantity
* valueQuantity.code = #{ratio} (exactly)
* note 0..1
* note only Shc2EyeExamAnnotation
* method 0..0
* component 0..0

// ---------------------------------------------------------------------------
// 12. Visual Field (MD / PSD) Observation
// ---------------------------------------------------------------------------
Profile: Shc2EyeExamVfObs
Parent: Observation
Id: shc2-eye-exam-vf-obs
Title: "SHC2 Eye Exam Closed Visual Field Observation"
Description: "Closed FHIR R4 Observation for automated perimetry Visual Field Mean Deviation or Pattern Standard Deviation (dB)."
* insert CloseEyeObsBase
* insert CloseEyeBodySite
* code only Shc2EyeExamCodeableConcept
* code.coding 1..1
* code.coding.system 1..1
* code.coding.system = $EYE-CS (exactly)
* code.coding.code 1..1
* code.coding from Shc2EyeExamVfCodeVS (required)
* code.text 0..0
* effective[x] 1..1
* effective[x] only dateTime
* value[x] 1..1
* value[x] only Shc2EyeExamQuantity
* valueQuantity.code = #dB (exactly)
* note 0..1
* note only Shc2EyeExamAnnotation
* method 0..0
* component 0..0

// ---------------------------------------------------------------------------
// 13. OCT RNFL Average Thickness Observation
// ---------------------------------------------------------------------------
Profile: Shc2EyeExamRnflObs
Parent: Observation
Id: shc2-eye-exam-rnfl-obs
Title: "SHC2 Eye Exam Closed OCT RNFL Thickness Observation"
Description: "Closed FHIR R4 Observation for OCT average peripapillary RNFL thickness (30..150 um)."
* insert CloseEyeObsBase
* insert CloseEyeBodySite
* code only Shc2EyeExamCodeableConcept
* code.coding 1..1
* code.coding.system 1..1
* code.coding.system = $EYE-CS (exactly)
* code.coding.code 1..1
* code.coding.code = #oct-rnfl-avg-thickness (exactly)
* code.text 0..0
* effective[x] 1..1
* effective[x] only dateTime
* value[x] 1..1
* value[x] only Shc2EyeExamQuantity
* valueQuantity.code = #um (exactly)
* note 0..1
* note only Shc2EyeExamAnnotation
* method 0..0
* component 0..0

// ---------------------------------------------------------------------------
// 14. Pupillary Distance Observation (LOINC 8639-7)
// ---------------------------------------------------------------------------
Invariant: shc2-eye-pd-nonempty
Description: "Pupillary distance Observation must carry binocular valueQuantity and/or monocular component(s)"
Severity: #error
Expression: "value.exists() or component.exists()"

Profile: Shc2EyeExamPdObs
Parent: Observation
Id: shc2-eye-exam-pd-obs
Title: "SHC2 Eye Exam Closed Pupillary Distance Observation"
Description: "Closed FHIR R4 Observation for binocular and/or monocular pupillary distance (LOINC 8639-7, mm)."
* insert CloseEyeObsBase
* obeys shc2-eye-pd-nonempty
* code only Shc2EyeExamCodeableConcept
* code.coding 1..1
* code.coding.system 1..1
* code.coding.system = $LOINC (exactly)
* code.coding.code 1..1
* code.coding.code = #8639-7 (exactly)
* code.text 0..0
* effective[x] 1..1
* effective[x] only dateTime
* bodySite 0..0
* value[x] 0..1
* value[x] only Shc2EyeExamQuantity
* valueQuantity.code = #mm (exactly)
* note 0..0
* method 0..0
* component 0..2
* component.extension 0..0
* component.modifierExtension 0..0
* component.code only Shc2EyeExamCodeableConcept
* component.code.coding 0..0
* component.code.text 1..1
* component.value[x] 1..1
* component.value[x] only Shc2EyeExamQuantity
* component.valueQuantity.code = #mm (exactly)
* component.dataAbsentReason 0..0
* component.interpretation 0..0
* component.referenceRange 0..0
