// Closed derivative Patient and CGM Device profiles matching cgm-agp.

// ---------------------------------------------------------------------------
// 1. Patient
// ---------------------------------------------------------------------------
Invariant: shc2-cgm-name-nonempty
Description: "HumanName must have at least family or given"
Severity: #error
Expression: "family.exists() or given.exists()"

Profile: Shc2CgmAgpPatient
Parent: Patient
Id: shc2-cgm-agp-patient
Title: "SHC2 CGM/AGP Closed Patient"
Description: "Closed FHIR R4 Patient matching cgm-agp patient fields (optional identifier, name, gender, birthDate)."
* insert CloseDomainResource
* identifier 0..1
* identifier only Shc2CgmIdentifier
* active 0..0
* name 0..1
* name obeys shc2-cgm-name-nonempty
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
// 2. CGM Device (derived from HL7 CGM IG 1.0.0 cgm-device)
// ---------------------------------------------------------------------------
Invariant: shc2-cgm-udi-nonempty
Description: "UdiCarrier must have at least deviceIdentifier or carrierHRF"
Severity: #error
Expression: "deviceIdentifier.exists() or carrierHRF.exists()"

Profile: Shc2CgmAgpDevice
Parent: $CGM-Device
Id: shc2-cgm-agp-device
Title: "SHC2 CGM/AGP Closed Device"
Description: "Closed derivative of HL7 CGM IG 1.0.0 cgm-device carrying identifier, optional udiCarrier/manufacturer/serialNumber/modelNumber, and user-friendly deviceName."
* insert CloseDomainResource
* identifier 1..1
* identifier only Shc2CgmIdentifier
* definition 0..0
* udiCarrier 0..1
* udiCarrier obeys shc2-cgm-udi-nonempty
* udiCarrier.extension 0..0
* udiCarrier.modifierExtension 0..0
* udiCarrier.deviceIdentifier 0..1
* udiCarrier.deviceIdentifier ^maxLength = 128
* udiCarrier.issuer 0..0
* udiCarrier.jurisdiction 0..0
* udiCarrier.carrierAIDC 0..0
* udiCarrier.carrierHRF 0..1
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
* deviceName ^slicing.rules = #closed
* deviceName[cgmDeviceName] 1..1
* deviceName[cgmDeviceName].extension 0..0
* deviceName[cgmDeviceName].modifierExtension 0..0
* deviceName[cgmDeviceName].name 1..1
* deviceName[cgmDeviceName].name ^maxLength = 80
* deviceName[cgmDeviceName].type 1..1
* deviceName[cgmDeviceName].type = #user-friendly-name (exactly)
* modelNumber 0..1
* modelNumber ^maxLength = 64
* partNumber 0..0
* type 0..0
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
