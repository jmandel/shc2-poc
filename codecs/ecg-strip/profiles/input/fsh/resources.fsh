// Closed FHIR R4 Patient, Device, Direct Lead Observation, and Derived Limb-Lead Observation
// profiles for `ecg-strip`.

// ---------------------------------------------------------------------------
// 1. Patient
// ---------------------------------------------------------------------------
Invariant: shc2-ecg-name-nonempty
Description: "HumanName must have at least family or given"
Severity: #error
Expression: "family.exists() or given.exists()"

Profile: Shc2EcgStripPatient
Parent: Patient
Id: shc2-ecg-strip-patient
Title: "SHC2 ECG Strip Closed Patient"
Description: "Closed FHIR R4 Patient anchor for ecg-strip carrying optional name (family/given) and optional birthDate."
* insert CloseDomainResource
* identifier 0..0
* active 0..0
* name 0..1
* name obeys shc2-ecg-name-nonempty
* name.extension 0..0
* name.use 0..0
* name.text 0..0
* name.family 0..1
* name.family ^maxLength = 80
* name.given 0..4
* name.given ^maxLength = 80
* name.prefix 0..0
* name.suffix 0..0
* name.period 0..0
* telecom 0..0
* gender 0..0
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
// 2. Device
// ---------------------------------------------------------------------------
Profile: Shc2EcgStripDevice
Parent: Device
Id: shc2-ecg-strip-device
Title: "SHC2 ECG Strip Closed Device"
Description: "Closed FHIR R4 Device representing the ECG recorder or source software (user-friendly deviceName and optional version)."
* insert CloseDomainResource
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
* deviceName.name ^maxLength = 160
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
* version.value ^maxLength = 80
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
// 3. Shared ECG Lead Observation Rules
// ---------------------------------------------------------------------------
RuleSet: CloseEcgObservationCommon
* identifier 0..0
* basedOn 0..0
* partOf 0..0
* status = #final (exactly)
* category 1..1
* category only Shc2EcgStripCategoryCodeableConcept
* code 1..1
* code only Shc2EcgStripCodeableConcept
* subject 1..1
* subject only Reference(Shc2EcgStripPatient)
* subject.extension 0..0
* subject.reference 1..1
* subject.type 0..0
* subject.identifier 0..0
* subject.display 0..0
* focus 0..0
* encounter 0..0
* effective[x] 1..1
* effective[x] only dateTime
* issued 0..0
* performer 0..0
* value[x] 1..1
* value[x] only Shc2EcgStripSampledData
* dataAbsentReason 0..0
* interpretation 0..1
* interpretation only Shc2EcgStripInterpretation
* note 0..1
* note only Shc2EcgStripAnnotation
* bodySite 0..0
* method 0..0
* specimen 0..0
* device 0..1
* device only Reference(Shc2EcgStripDevice)
* device.extension 0..0
* device.reference 1..1
* device.type 0..0
* device.identifier 0..0
* device.display 0..0
* referenceRange 0..0
* hasMember 0..0
* component 0..0

// ---------------------------------------------------------------------------
// 4. Direct Wire-Encoded ECG Lead Observation
// ---------------------------------------------------------------------------
Profile: Shc2EcgStripLeadObservation
Parent: Observation
Id: shc2-ecg-strip-lead-observation
Title: "SHC2 ECG Strip Closed Lead Observation"
Description: "Closed FHIR R4 Observation carrying one wire-encoded lossless ECG lead waveform in valueSampledData."
* insert CloseDomainResource
* insert CloseEcgObservationCommon
* derivedFrom 0..0

// ---------------------------------------------------------------------------
// 5. Codec-Derived Limb Lead Observation (III, aVR, aVL, aVF)
// ---------------------------------------------------------------------------
Invariant: shc2-ecg-derived-lead-code
Description: "Derived limb lead Observation.code must use ISO/IEEE 11073 MDC code for III (131389), aVR (131390), aVL (131391), or aVF (131392)"
Severity: #error
Expression: "coding.count() = 1 and coding[0].system = 'urn:iso:std:iso:11073:10101' and (coding[0].code = '131389' or coding[0].code = '131390' or coding[0].code = '131391' or coding[0].code = '131392')"

Profile: Shc2EcgStripDerivedLeadObservation
Parent: Observation
Id: shc2-ecg-strip-derived-lead-observation
Title: "SHC2 ECG Strip Closed Codec-Derived Limb Lead Observation"
Description: "Closed FHIR R4 Observation for a limb lead (III, aVR, aVL, or aVF) deterministically reconstructed from leads I and II via Einthoven/Goldberger integer equations and tagged codec-derived."
* insert CloseDerivedDomainResource
* insert CloseEcgObservationCommon
* code obeys shc2-ecg-derived-lead-code
* derivedFrom 2..2
* derivedFrom only Reference(Shc2EcgStripLeadObservation)
* derivedFrom.extension 0..0
* derivedFrom.reference 1..1
* derivedFrom.type 0..0
* derivedFrom.identifier 0..0
* derivedFrom.display 0..0
