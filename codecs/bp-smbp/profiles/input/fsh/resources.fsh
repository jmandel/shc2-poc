// Closed resource profiles for `bp-smbp`: Patient, Device, Goal, Reading, Average, Category, HeartRate.

// ---------------------------------------------------------------------------
// Patient
// ---------------------------------------------------------------------------
Invariant: shc2-bp-name-nonempty
Description: "HumanName must have family or given"
Severity: #error
Expression: "family.exists() or given.exists()"

Profile: Shc2BpSmbpPatient
Parent: Patient
Id: shc2-bp-smbp-patient
Title: "SHC2 BP-SMBP Closed Patient"
Description: "Closed Patient profile carrying only optional identifier, name (family/given), gender, and birthDate."
* insert CloseDomainResource
* identifier 0..1
* identifier only Shc2BpSmbpIdentifier
* active 0..0
* name 0..1
* name obeys shc2-bp-name-nonempty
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
* birthDate 0..1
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
// Device (Validated Home Blood Pressure Monitor)
// ---------------------------------------------------------------------------
Profile: Shc2BpSmbpDevice
Parent: Device
Id: shc2-bp-smbp-device
Title: "SHC2 BP-SMBP Closed Home Blood Pressure Monitor Device"
Description: "Closed Device profile for a home SMBP cuff carrying deviceName, optional manufacturer, modelNumber, serialNumber, udiCarrier.carrierHRF, and type."
* insert CloseDomainResource
* identifier 0..0
* definition 0..0
* udiCarrier 0..1
* udiCarrier.extension 0..0
* udiCarrier.deviceIdentifier 0..0
* udiCarrier.issuer 0..0
* udiCarrier.jurisdiction 0..0
* udiCarrier.carrierAIDC 0..0
* udiCarrier.carrierHRF 1..1
* udiCarrier.carrierHRF ^maxLength = 128
* udiCarrier.entryType 0..0
* status 0..0
* statusReason 0..0
* distinctIdentifier 0..0
* manufacturer 0..1
* manufacturer ^maxLength = 64
* manufactureDate 0..0
* expirationDate 0..0
* lotNumber 0..0
* serialNumber 0..1
* serialNumber ^maxLength = 64
* deviceName 1..1
* deviceName.extension 0..0
* deviceName.name 1..1
* deviceName.name ^maxLength = 80
* deviceName.type = #user-friendly-name (exactly)
* modelNumber 0..1
* modelNumber ^maxLength = 64
* partNumber 0..0
* type 0..1
* type only Shc2BpSmbpCodeableConcept
* specialization 0..0
* version 0..0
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
// Goal (Clinician Target Home Blood Pressure)
// ---------------------------------------------------------------------------
Profile: Shc2BpSmbpGoal
Parent: Goal
Id: shc2-bp-smbp-goal
Title: "SHC2 BP-SMBP Closed Blood Pressure Target Goal"
Description: "Closed active Goal carrying exclusive '<' systolic (LOINC 8480-6) and diastolic (LOINC 8462-4) mm[Hg] targets."
* insert CloseDomainResource
* identifier 0..0
* lifecycleStatus = #active (exactly)
* achievementStatus 0..0
* category 0..0
* priority 0..0
* description 1..1
* description only Shc2BpSmbpCodeableConcept
* subject 1..1
* subject only Reference(Shc2BpSmbpPatient)
* subject.reference 1..1
* subject.type 0..0
* subject.identifier 0..0
* subject.display 0..0
* start[x] 0..0
* target 2..2
* target.extension 0..0
* target.due[x] 0..0
* target ^slicing.discriminator.type = #pattern
* target ^slicing.discriminator.path = "measure"
* target ^slicing.rules = #closed
* target ^slicing.ordered = false
* target contains
    systolic 1..1 and
    diastolic 1..1
* target[systolic].measure 1..1
* target[systolic].measure = $LOINC#8480-6
* target[systolic].measure only Shc2BpSmbpCodeableConcept
* target[systolic].detail[x] 1..1
* target[systolic].detail[x] only Shc2BpSmbpQuantity
* target[systolic].detailQuantity.comparator 1..1
* target[systolic].detailQuantity.comparator = #< (exactly)
* target[systolic].detailQuantity.code = #mm[Hg] (exactly)
* target[diastolic].measure 1..1
* target[diastolic].measure = $LOINC#8462-4
* target[diastolic].measure only Shc2BpSmbpCodeableConcept
* target[diastolic].detail[x] 1..1
* target[diastolic].detail[x] only Shc2BpSmbpQuantity
* target[diastolic].detailQuantity.comparator 1..1
* target[diastolic].detailQuantity.comparator = #< (exactly)
* target[diastolic].detailQuantity.code = #mm[Hg] (exactly)
* statusDate 0..0
* statusReason 0..0
* expressedBy 0..0
* addresses 0..0
* note 0..0
* outcomeCode 0..0
* outcomeReference 0..0

// ---------------------------------------------------------------------------
// Individual Self-Measured BP Reading (derived from CardX self-measured-bp -> R4 bp)
// ---------------------------------------------------------------------------
Invariant: shc2-bp-reading-code
Description: "Individual SMBP reading Observation must carry LOINC 85354-9"
Severity: #error
Expression: "code.coding.where(system = 'http://loinc.org' and code = '85354-9').exists()"

Invariant: shc2-bp-reading-bounds
Description: "BP systolic must be 50..300 mmHg, diastolic 30..200 mmHg, and diastolic < systolic"
Severity: #error
Expression: "component.where(code.coding.where(system = 'http://loinc.org' and code = '8480-6').exists()).value.ofType(Quantity).value >= 50 and component.where(code.coding.where(system = 'http://loinc.org' and code = '8480-6').exists()).value.ofType(Quantity).value <= 300 and component.where(code.coding.where(system = 'http://loinc.org' and code = '8462-4').exists()).value.ofType(Quantity).value >= 30 and component.where(code.coding.where(system = 'http://loinc.org' and code = '8462-4').exists()).value.ofType(Quantity).value <= 200 and component.where(code.coding.where(system = 'http://loinc.org' and code = '8462-4').exists()).value.ofType(Quantity).value < component.where(code.coding.where(system = 'http://loinc.org' and code = '8480-6').exists()).value.ofType(Quantity).value"

Profile: Shc2BpSmbpReading
Parent: $CARDX-Smbp
Id: shc2-bp-smbp-reading
Title: "SHC2 BP-SMBP Closed Self-Measured Blood Pressure Reading"
Description: "Closed derivative of CardX HTN self-measured-bp (and FHIR R4 bp) for one home blood pressure reading."
* obeys shc2-bp-reading-code
* obeys shc2-bp-reading-bounds
* insert CloseDomainResource
* identifier 0..0
* basedOn 0..0
* partOf 0..0
* status = #final (exactly)
* category ^slicing.rules = #closed
* category 1..1
* category[VSCat] 1..1
* category[VSCat] only Shc2BpSmbpCodeableConcept
* code only Shc2BpSmbpCodeableConcept
* subject 1..1
* subject only Reference(Shc2BpSmbpPatient)
* subject.reference 1..1
* subject.type 0..0
* subject.identifier 0..0
* subject.display 0..0
* focus 0..0
* encounter 0..0
* effectiveDateTime 1..1
* issued 1..1
* performer 1..1
* performer only Reference(Shc2BpSmbpPatient)
* performer.reference 1..1
* performer.type 0..0
* performer.identifier 0..0
* performer.display 0..0
* value[x] 0..0
* dataAbsentReason 0..0
* interpretation 0..0
* note 0..1
* note only Shc2BpSmbpAnnotation
* bodySite 0..1
* bodySite only Shc2BpSmbpCodeableConcept
* method 0..0
* specimen 0..0
* device 0..1
* device only Reference(Shc2BpSmbpDevice)
* device.reference 1..1
* device.type 0..0
* device.identifier 0..0
* device.display 0..0
* referenceRange 0..0
* hasMember 0..0
* derivedFrom 0..0

// Closed component slicing on top of R4 bp's (code.coding.code, code.coding.system) discriminator
* component ^slicing.rules = #closed
* component.extension 0..0
* component.dataAbsentReason 0..0
* component.interpretation 0..0
* component.referenceRange 0..0
* component[SystolicBP].code only Shc2BpSmbpCodeableConcept
* component[SystolicBP].valueQuantity.comparator 0..0
* component[DiastolicBP].code only Shc2BpSmbpCodeableConcept
* component[DiastolicBP].valueQuantity.comparator 0..0
* component contains
    heartRate 0..1 and
    posture 0..1 and
    cuffSize 0..1 and
    irregularPulse 0..1
* component[heartRate].code only Shc2BpSmbpCodeableConcept
* component[heartRate].code.coding 1..1
* component[heartRate].code.coding.system 1..1
* component[heartRate].code.coding.system = $LOINC (exactly)
* component[heartRate].code.coding.code 1..1
* component[heartRate].code.coding.code = #8867-4 (exactly)
* component[heartRate].value[x] 1..1
* component[heartRate].value[x] only Shc2BpSmbpQuantity
* component[heartRate].valueQuantity.comparator 0..0
* component[heartRate].valueQuantity.code = #/min (exactly)
* component[posture].code only Shc2BpSmbpCodeableConcept
* component[posture].code.coding 1..1
* component[posture].code.coding.system 1..1
* component[posture].code.coding.system = $LOINC (exactly)
* component[posture].code.coding.code 1..1
* component[posture].code.coding.code = #8361-8 (exactly)
* component[posture].value[x] 1..1
* component[posture].value[x] only Shc2BpSmbpCodeableConcept
* component[cuffSize].code only Shc2BpSmbpCodeableConcept
* component[cuffSize].code.coding 1..1
* component[cuffSize].code.coding.system 1..1
* component[cuffSize].code.coding.system = $LOINC (exactly)
* component[cuffSize].code.coding.code 1..1
* component[cuffSize].code.coding.code = #8358-4 (exactly)
* component[cuffSize].value[x] 1..1
* component[cuffSize].value[x] only Shc2BpSmbpCodeableConcept
* component[irregularPulse].code only Shc2BpSmbpCodeableConcept
* component[irregularPulse].code.coding 1..1
* component[irregularPulse].code.coding.system 1..1
* component[irregularPulse].code.coding.system = $BP-SMBP-CS (exactly)
* component[irregularPulse].code.coding.code 1..1
* component[irregularPulse].code.coding.code = #irregular-pulse (exactly)
* component[irregularPulse].value[x] 1..1
* component[irregularPulse].value[x] only boolean
* component[irregularPulse].valueBoolean = true (exactly)

// ---------------------------------------------------------------------------
// Derived Average BP Summary (derived from CardX average-smbp)
// ---------------------------------------------------------------------------
Invariant: shc2-bp-average-code
Description: "Average SMBP Observation must carry LOINC 96607-7"
Severity: #error
Expression: "code.coding.where(system = 'http://loinc.org' and code = '96607-7').exists()"

Profile: Shc2BpSmbpAverage
Parent: $CARDX-AvgSmbp
Id: shc2-bp-smbp-average
Title: "SHC2 BP-SMBP Closed Average Blood Pressure Summary"
Description: "Closed derivative of CardX HTN average-smbp for deterministic codec-derived BP window averages."
* obeys shc2-bp-average-code
* insert CloseDerivedDomainResource
* extension ^slicing.rules = #closed
* extension[NumberOfMeasurements] 1..1
* identifier 0..0
* basedOn 0..0
* partOf 0..0
* status = #final (exactly)
* category 1..1
* category only Shc2BpSmbpCodeableConcept
* code only Shc2BpSmbpCodeableConcept
* subject 1..1
* subject only Reference(Shc2BpSmbpPatient)
* subject.reference 1..1
* subject.type 0..0
* subject.identifier 0..0
* subject.display 0..0
* focus 0..0
* encounter 0..0
* effectivePeriod 1..1
* effectivePeriod only Shc2BpSmbpPeriod
* issued 1..1
* performer 1..1
* performer only Reference(Shc2BpSmbpPatient)
* performer.reference 1..1
* performer.type 0..0
* performer.identifier 0..0
* performer.display 0..0
* value[x] 0..0
* dataAbsentReason 0..0
* interpretation 0..1
* interpretation only Shc2BpSmbpCodeableConcept
* interpretation from Shc2BpSmbpInterpretationVS (required)
* note 0..1
* note only Shc2BpSmbpAnnotation
* bodySite 0..0
* method 0..0
* specimen 0..0
* device 0..1
* device only Reference(Shc2BpSmbpDevice)
* device.reference 1..1
* device.type 0..0
* device.identifier 0..0
* device.display 0..0
* referenceRange 0..0
* hasMember 0..0
* derivedFrom 0..512
* derivedFrom only Reference(Shc2BpSmbpReading)

* component ^slicing.rules = #closed
* component.extension 0..0
* component.dataAbsentReason 0..0
* component.interpretation 0..0
* component.referenceRange 0..0
* component[SystolicBP].code only Shc2BpSmbpCodeableConcept
* component[SystolicBP].valueQuantity.comparator 0..0
* component[DiastolicBP].code only Shc2BpSmbpCodeableConcept
* component[DiastolicBP].valueQuantity.comparator 0..0
* component contains heartRate 0..1
* component[heartRate].code = $LOINC#8867-4
* component[heartRate].code only Shc2BpSmbpCodeableConcept
* component[heartRate].value[x] 1..1
* component[heartRate].value[x] only Shc2BpSmbpQuantity
* component[heartRate].valueQuantity.comparator 0..0
* component[heartRate].valueQuantity.code = #/min (exactly)

// ---------------------------------------------------------------------------
// Derived ACC/AHA 2017 BP Category Summary
// ---------------------------------------------------------------------------
Invariant: shc2-bp-category-code
Description: "ACC/AHA 2017 BP Category Observation must carry bp-smbp#acc-aha-2017-bp-category"
Severity: #error
Expression: "code.coding.where(system = 'https://lab.smarthealth.cards/CodeSystem/bp-smbp' and code = 'acc-aha-2017-bp-category').exists()"

Profile: Shc2BpSmbpCategory
Parent: Observation
Id: shc2-bp-smbp-category
Title: "SHC2 BP-SMBP Closed ACC/AHA 2017 Blood Pressure Category"
Description: "Closed Observation for the deterministic codec-derived ACC/AHA 2017 BP classification."
* obeys shc2-bp-category-code
* insert CloseDerivedDomainResource
* extension 0..0
* identifier 0..0
* basedOn 0..0
* partOf 0..0
* status = #final (exactly)
* category 1..1
* category only Shc2BpSmbpCodeableConcept
* category = $OBS-CAT#vital-signs
* code 1..1
* code only Shc2BpSmbpCodeableConcept
* code = $BP-SMBP-CS#acc-aha-2017-bp-category
* subject 1..1
* subject only Reference(Shc2BpSmbpPatient)
* subject.reference 1..1
* subject.type 0..0
* subject.identifier 0..0
* subject.display 0..0
* focus 0..0
* encounter 0..0
* effective[x] 1..1
* effective[x] only Shc2BpSmbpPeriod
* issued 0..0
* performer 1..1
* performer only Reference(Shc2BpSmbpPatient)
* performer.reference 1..1
* performer.type 0..0
* performer.identifier 0..0
* performer.display 0..0
* value[x] 1..1
* value[x] only Shc2BpSmbpCodeableConcept
* valueCodeableConcept from Shc2BpSmbpCategoryValueVS (required)
* dataAbsentReason 0..0
* interpretation 1..1
* interpretation only Shc2BpSmbpCodeableConcept
* interpretation from Shc2BpSmbpInterpretationVS (required)
* note 0..0
* bodySite 0..0
* method 0..0
* specimen 0..0
* device 0..0
* referenceRange 0..0
* hasMember 0..0
* derivedFrom 1..1
* derivedFrom only Reference(Shc2BpSmbpAverage)
* derivedFrom.reference 1..1
* derivedFrom.type 0..0
* derivedFrom.identifier 0..0
* derivedFrom.display 0..0
* component 0..0

// ---------------------------------------------------------------------------
// Standalone SMBP-Associated Heart Rate (derived from CardX smbp-associated-heart-rate)
// ---------------------------------------------------------------------------
Invariant: shc2-bp-hr-code
Description: "Standalone heart rate Observation must carry LOINC 8867-4"
Severity: #error
Expression: "code.coding.where(system = 'http://loinc.org' and code = '8867-4').exists()"

Invariant: shc2-bp-hr-bounds
Description: "Heart rate value must be within 30..250 /min"
Severity: #error
Expression: "value.ofType(Quantity).value >= 30 and value.ofType(Quantity).value <= 250"

Profile: Shc2BpSmbpHeartRate
Parent: $CARDX-Hr
Id: shc2-bp-smbp-heart-rate
Title: "SHC2 BP-SMBP Closed Associated Heart Rate"
Description: "Closed derivative of CardX HTN smbp-associated-heart-rate (and FHIR R4 heartrate) paired by timestamp on projection."
* obeys shc2-bp-hr-code
* obeys shc2-bp-hr-bounds
* insert CloseDomainResource
* identifier 0..0
* basedOn 0..0
* partOf 0..0
* status = #final (exactly)
* category ^slicing.rules = #closed
* category 1..1
* category[VSCat] 1..1
* category[VSCat] only Shc2BpSmbpCodeableConcept
* code only Shc2BpSmbpCodeableConcept
* subject 1..1
* subject only Reference(Shc2BpSmbpPatient)
* subject.reference 1..1
* subject.type 0..0
* subject.identifier 0..0
* subject.display 0..0
* focus 0..0
* encounter 0..0
* effective[x] 1..1
* effective[x] only dateTime
* issued 0..1
* performer 1..1
* performer only Reference(Shc2BpSmbpPatient)
* performer.reference 1..1
* performer.type 0..0
* performer.identifier 0..0
* performer.display 0..0
* value[x] 1..1
* valueQuantity.comparator 0..0
* dataAbsentReason 0..0
* interpretation 0..0
* note 0..0
* bodySite 0..0
* method 0..0
* specimen 0..0
* device 0..1
* device only Reference(Shc2BpSmbpDevice)
* device.reference 1..1
* device.type 0..0
* device.identifier 0..0
* device.display 0..0
* referenceRange 0..0
* hasMember 0..0
* derivedFrom 0..0
* component 0..0
