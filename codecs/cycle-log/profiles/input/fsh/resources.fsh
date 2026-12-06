// Closed FHIR R4 resource profiles for `cycle-log` Full FHIR Lockdown.

// ---------------------------------------------------------------------------
// 1. Patient
// ---------------------------------------------------------------------------
Invariant: shc2-cy-pat-nonempty
Description: "Patient must carry id, name, or birthDate (FHIR bdl-5 / ele-1)"
Severity: #error
Expression: "id.exists() or name.exists() or birthDate.exists()"

Profile: Shc2CycleLogPatient
Parent: Patient
Id: shc2-cycle-log-patient
Title: "SHC2 Cycle-Log Closed Patient"
Description: "Closed FHIR R4 Patient carrying optional HumanName and/or birthDate (or id-only for anonymous cards)."
* insert CloseCycleDomainResource
* obeys shc2-cy-pat-nonempty
* identifier 0..0
* active 0..0
* name 0..1
* name only Shc2CycleLogHumanName
* telecom 0..0
* gender 0..0
* birthDate 0..1
* birthDate.id 0..0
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
// 2. Device (optional source application)
// ---------------------------------------------------------------------------
Profile: Shc2CycleLogDevice
Parent: Device
Id: shc2-cycle-log-device
Title: "SHC2 Cycle-Log Closed Source Device"
Description: "Closed FHIR R4 Device naming the cycle-tracking source application and optional version."
* insert CloseCycleDomainResource
* identifier 0..0
* definition 0..0
* udiCarrier 0..0
* status 0..0
* statusReason 0..0
* distinctIdentifier 0..0
* manufacturer 0..0
* manufactureDate 0..0
* expirationDate 0..0
* lotNumber 0..0
* serialNumber 0..0
* deviceName 1..1
* deviceName.extension 0..0
* deviceName.modifierExtension 0..0
* deviceName.name 1..1
* deviceName.name ^maxLength = 64
* deviceName.type 1..1
* deviceName.type = #user-friendly-name (exactly)
* modelNumber 0..0
* partNumber 0..0
* type 0..0
* specialization 0..0
* version 0..1
* version.extension 0..0
* version.modifierExtension 0..0
* version.type 0..0
* version.component 0..0
* version.value 1..1
* version.value ^maxLength = 32
* property 0..0
* patient 0..0
* owner 0..0
* contact 0..0
* location 0..0
* url 0..0
* note 0..0
* safety 0..0
* parent 0..0

// ---------------------------------------------------------------------------
// 3. Condition (self-reported relevant medical conditions)
// ---------------------------------------------------------------------------
Profile: Shc2CycleLogCondition
Parent: Condition
Id: shc2-cycle-log-condition
Title: "SHC2 Cycle-Log Closed Condition"
Description: "Closed FHIR R4 Condition representing a self-reported condition with optional clinicalStatus and onsetDateTime."
* insert CloseCycleDomainResource
* identifier 0..0
* clinicalStatus 0..1
* clinicalStatus only Shc2CycleLogConditionStatusCC
* clinicalStatus from Shc2CycleLogConditionStatusVS (required)
* verificationStatus 0..0
* category 0..0
* severity 0..0
* code 1..1
* code only Shc2CycleLogCodeableConcept
* bodySite 0..0
* subject 1..1
* subject only Reference(Shc2CycleLogPatient)
* subject.extension 0..0
* subject.reference 1..1
* subject.type 0..0
* subject.identifier 0..0
* subject.display 0..0
* encounter 0..0
* onset[x] 0..1
* onset[x] only dateTime
* abatement[x] 0..0
* recordedDate 0..0
* recorder 0..0
* asserter 1..1
* asserter only Reference(Shc2CycleLogPatient)
* asserter.extension 0..0
* asserter.reference 1..1
* asserter.type 0..0
* asserter.identifier 0..0
* asserter.display 0..0
* stage 0..0
* evidence 0..0
* note 0..0

// ---------------------------------------------------------------------------
// 4. Procedure (reproductive / surgical procedures)
// ---------------------------------------------------------------------------
Profile: Shc2CycleLogProcedure
Parent: Procedure
Id: shc2-cycle-log-procedure
Title: "SHC2 Cycle-Log Closed Procedure"
Description: "Closed FHIR R4 Procedure representing a completed procedure with performedDateTime."
* insert CloseCycleDomainResource
* identifier 0..0
* instantiatesCanonical 0..0
* instantiatesUri 0..0
* basedOn 0..0
* partOf 0..0
* status 1..1
* status = #completed (exactly)
* statusReason 0..0
* category 0..0
* code 1..1
* code only Shc2CycleLogCodeableConcept
* subject 1..1
* subject only Reference(Shc2CycleLogPatient)
* subject.extension 0..0
* subject.reference 1..1
* subject.type 0..0
* subject.identifier 0..0
* subject.display 0..0
* encounter 0..0
* performed[x] 1..1
* performed[x] only dateTime
* recorder 0..0
* asserter 0..0
* performer 0..0
* location 0..0
* reasonCode 0..0
* reasonReference 0..0
* bodySite 0..0
* outcome 0..0
* report 0..0
* complication 0..0
* complicationDetail 0..0
* followUp 0..0
* note 0..0
* focalDevice 0..0
* usedReference 0..0
* usedCode 0..0

// ---------------------------------------------------------------------------
// 5. MedicationStatement (taken / not-taken medications with optional dose)
// ---------------------------------------------------------------------------
Profile: Shc2CycleLogMedicationStatement
Parent: MedicationStatement
Id: shc2-cycle-log-medication-statement
Title: "SHC2 Cycle-Log Closed MedicationStatement"
Description: "Closed FHIR R4 MedicationStatement recording a taken or missed medication and optional UCUM doseQuantity."
* insert CloseCycleDomainResource
* identifier 0..0
* basedOn 0..0
* partOf 0..0
* status 1..1
* status from Shc2CycleLogMedicationStatusVS (required)
* statusReason 0..0
* category 0..0
* medication[x] 1..1
* medication[x] only CodeableConcept
* medicationCodeableConcept only Shc2CycleLogCodeableConcept
* subject 1..1
* subject only Reference(Shc2CycleLogPatient)
* subject.extension 0..0
* subject.reference 1..1
* subject.type 0..0
* subject.identifier 0..0
* subject.display 0..0
* context 0..0
* effective[x] 1..1
* effective[x] only dateTime
* dateAsserted 0..0
* informationSource 0..0
* derivedFrom 0..0
* reasonCode 0..0
* reasonReference 0..0
* note 0..0
* dosage 0..1
* dosage.extension 0..0
* dosage.modifierExtension 0..0
* dosage.sequence 0..0
* dosage.text 0..0
* dosage.additionalInstruction 0..0
* dosage.patientInstruction 0..0
* dosage.timing 0..0
* dosage.asNeeded[x] 0..0
* dosage.site 0..0
* dosage.route 0..0
* dosage.method 0..0
* dosage.doseAndRate 1..1
* dosage.doseAndRate.extension 0..0
* dosage.doseAndRate.type 0..0
* dosage.doseAndRate.dose[x] 1..1
* dosage.doseAndRate.dose[x] only SimpleQuantity
* dosage.doseAndRate.doseQuantity only Shc2CycleLogQuantity
* dosage.doseAndRate.rate[x] 0..0
* dosage.maxDosePerPeriod 0..0
* dosage.maxDosePerAdministration 0..0
* dosage.maxDosePerLifetime 0..0

// ---------------------------------------------------------------------------
// 6. Observation (daily facts, intervals, screening answers, custom readings)
// ---------------------------------------------------------------------------
Invariant: shc2-cy-obs-val-or-comp
Description: "Observation must carry a value[x] and/or component"
Severity: #error
Expression: "value.exists() or component.exists()"

Profile: Shc2CycleLogObservation
Parent: Observation
Id: shc2-cycle-log-observation
Title: "SHC2 Cycle-Log Closed Observation"
Description: "Closed FHIR R4 Observation for cycle-log daily facts, intervals, screening answers, and custom series."
* insert CloseCycleDomainResource
* obeys shc2-cy-obs-val-or-comp
* identifier 0..0
* basedOn 0..0
* partOf 0..0
* status 1..1
* status = #final (exactly)
* category 0..1
* category only Shc2CycleLogVitalCategoryCC
* code 1..1
* code only Shc2CycleLogCodeableConcept
* subject 1..1
* subject only Reference(Shc2CycleLogPatient)
* subject.extension 0..0
* subject.reference 1..1
* subject.type 0..0
* subject.identifier 0..0
* subject.display 0..0
* focus 0..0
* encounter 0..0
* effective[x] 1..1
* effective[x] only dateTime or Period
* effectivePeriod only Shc2CycleLogPeriod
* issued 0..0
* performer 0..0
* value[x] 0..1
* value[x] only boolean or CodeableConcept or Quantity
* valueCodeableConcept only Shc2CycleLogCodeableConcept
* valueQuantity only Shc2CycleLogQuantity
* dataAbsentReason 0..0
* interpretation 0..0
* note 0..0
* bodySite 0..0
* method 0..0
* specimen 0..0
* device 0..1
* device only Reference(Shc2CycleLogDevice)
* device.extension 0..0
* device.reference 1..1
* device.type 0..0
* device.identifier 0..0
* device.display 0..0
* referenceRange 0..0
* hasMember 0..0
* derivedFrom 0..0
* component 0..16
* component.extension 0..0
* component.modifierExtension 0..0
* component.code 1..1
* component.code only Shc2CycleLogCodeableConcept
* component.value[x] 1..1
* component.value[x] only boolean or CodeableConcept or Quantity
* component.valueCodeableConcept only Shc2CycleLogCodeableConcept
* component.valueQuantity only Shc2CycleLogQuantity
* component.dataAbsentReason 0..0
* component.interpretation 0..0
* component.referenceRange 0..0
