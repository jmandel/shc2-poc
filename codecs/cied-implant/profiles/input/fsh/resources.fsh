// Closed resource profiles for `cied-implant`:
// Patient (US Core), Generator Device (US Core Implantable Device), Lead Device (US Core Implantable Device),
// Organization (US Core), Practitioner, MRI Safety Observation, Programmed Settings Observation,
// Pacemaker Dependence Observation, Battery & Interrogation Observation, and Lead Measurement Observation.

// ---------------------------------------------------------------------------
// Patient (derived from US Core 8.0.0 Patient — optional gender 0..1, no synthetic placeholders)
// ---------------------------------------------------------------------------
Profile: Shc2CiedImplantPatient
Parent: $USCORE-Patient
Id: shc2-cied-implant-patient
Title: "SHC2 CIED Implant Closed Patient"
Description: "Closed derivative of US Core 8.0.0 Patient carrying required identifier (system + value), name (family + 1..4 given), birthDate, and optional gender (0..1)."
* extension[race] 0..0
* extension[ethnicity] 0..0
* extension[tribalAffiliation] 0..0
* extension[sex] 0..0
* extension[interpreterRequired] 0..0
* insert CloseDomainResource
* identifier 1..1
* identifier only Shc2CiedImplantIdentifier
* identifier.system 1..1
* identifier.value 1..1
* active 0..0
* name 1..1
* name.extension 0..0
* name.use 0..0
* name.text 0..0
* name.family 1..1
* name.family ^maxLength = 64
* name.given 1..4
* name.given ^maxLength = 64
* name.prefix 0..0
* name.suffix 0..0
* name.period 0..0
* telecom 0..0
* gender 0..1
* birthDate 1..1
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
// Organization (Implanting Center, derived from US Core Organization)
// ---------------------------------------------------------------------------
Profile: Shc2CiedImplantOrganization
Parent: $USCORE-Org
Id: shc2-cied-implant-organization
Title: "SHC2 CIED Implant Closed Implanting Organization"
Description: "Closed derivative of US Core Organization carrying active=true and the implanting center name."
* insert CloseDomainResource
* identifier[NPI] 0..0
* identifier[CLIA] 0..0
* identifier[NAIC] 0..0
* identifier 0..0
* active 1..1
* active = true (exactly)
* type 0..0
* name 1..1
* name ^maxLength = 96
* alias 0..0
* telecom 0..0
* address 0..0
* partOf 0..0
* contact 0..0
* endpoint 0..0

// ---------------------------------------------------------------------------
// Practitioner (Electrophysiologist / Follow-Up Clinician)
// ---------------------------------------------------------------------------
Profile: Shc2CiedImplantPractitioner
Parent: Practitioner
Id: shc2-cied-implant-practitioner
Title: "SHC2 CIED Implant Closed Electrophysiologist Practitioner"
Description: "Closed Practitioner profile carrying the electrophysiologist display name and optional work phone."
* insert CloseDomainResource
* identifier 0..0
* active 0..0
* name 1..1
* name.extension 0..0
* name.use 0..0
* name.text 1..1
* name.text ^maxLength = 64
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
* telecom.use 1..1
* telecom.use = #work (exactly)
* telecom.rank 0..0
* telecom.period 0..0
* address 0..0
* gender 0..0
* birthDate 0..0
* photo 0..0
* qualification 0..0
* communication 0..0

// ---------------------------------------------------------------------------
// Pulse Generator Device (derived from US Core Implantable Device)
// ---------------------------------------------------------------------------
Profile: Shc2CiedImplantGenerator
Parent: $USCORE-Device
Id: shc2-cied-implant-generator
Title: "SHC2 CIED Implant Closed Pulse Generator Device"
Description: "Closed derivative of US Core Implantable Device for a cardiac pulse generator (pacemaker, ICD, CRT-D, CRT-P, leadless pacemaker, S-ICD, or ILR)."
* insert CloseDomainResource
* identifier 0..0
* definition 0..0
* udiCarrier 0..1
* udiCarrier.extension 0..0
* udiCarrier.deviceIdentifier 1..1
* udiCarrier.deviceIdentifier ^maxLength = 48
* udiCarrier.issuer 0..0
* udiCarrier.jurisdiction 0..0
* udiCarrier.carrierAIDC 0..0
* udiCarrier.carrierHRF 0..1
* udiCarrier.carrierHRF ^maxLength = 128
* udiCarrier.entryType 0..0
* status 1..1
* status = #active (exactly)
* statusReason 0..0
* distinctIdentifier 0..1
* distinctIdentifier ^maxLength = 64
* manufacturer 1..1
* manufacturer ^maxLength = 64
* manufactureDate 0..1
* expirationDate 0..1
* lotNumber 0..1
* lotNumber ^maxLength = 48
* serialNumber 1..1
* serialNumber ^maxLength = 48
* deviceName 0..0
* modelNumber 1..1
* modelNumber ^maxLength = 64
* partNumber 0..0
* type 1..1
* type only Shc2CiedImplantCodeableConcept
* specialization 0..0
* version 0..0
* patient 1..1
* patient only Reference(Shc2CiedImplantPatient)
* patient.reference 1..1
* patient.type 0..0
* patient.identifier 0..0
* patient.display 0..0
* owner 0..1
* owner only Reference(Shc2CiedImplantOrganization)
* owner.reference 1..1
* owner.type 0..0
* owner.identifier 0..0
* owner.display 0..0
* contact 0..0
* location 0..0
* url 0..0
* note 0..0
* safety 0..0
* parent 0..0

// Closed property slicing: optional implantDate, optional implantSite, required mriSafety
* property 1..3
* property.extension 0..0
* property.valueQuantity 0..0
* property.valueCode 1..1
* property.valueCode only Shc2CiedImplantCodeableConcept
* property ^slicing.discriminator.type = #pattern
* property ^slicing.discriminator.path = "type"
* property ^slicing.rules = #closed
* property ^slicing.ordered = false
* property contains
    implantDate 0..1 and
    implantSite 0..1 and
    mriSafety 1..1
* property[implantDate].type = $MDC#720901
* property[implantDate].type only Shc2CiedImplantCodeableConcept
* property[implantSite].type = $SNOMED#363698007
* property[implantSite].type only Shc2CiedImplantCodeableConcept
* property[mriSafety].type = $CIED-CS#mri-safety-status
* property[mriSafety].type only Shc2CiedImplantCodeableConcept

// ---------------------------------------------------------------------------
// Lead Device (derived from US Core Implantable Device)
// ---------------------------------------------------------------------------
Invariant: shc2-cied-lead-parent-active
Description: "Active leads must reference the generator via Device.parent; inactive or unknown leads must omit Device.parent"
Severity: #error
Expression: "(status = 'active' and parent.exists()) or (status != 'active' and parent.empty())"

Profile: Shc2CiedImplantLead
Parent: $USCORE-Device
Id: shc2-cied-implant-lead
Title: "SHC2 CIED Implant Closed Lead Device"
Description: "Closed derivative of US Core Implantable Device for an implanted or abandoned/capped/extracted cardiac lead."
* obeys shc2-cied-lead-parent-active
* insert CloseDomainResource
* identifier 0..0
* definition 0..0
* udiCarrier 0..1
* udiCarrier.extension 0..0
* udiCarrier.deviceIdentifier 1..1
* udiCarrier.deviceIdentifier ^maxLength = 48
* udiCarrier.issuer 0..0
* udiCarrier.jurisdiction 0..0
* udiCarrier.carrierAIDC 0..0
* udiCarrier.carrierHRF 0..1
* udiCarrier.carrierHRF ^maxLength = 128
* udiCarrier.entryType 0..0
* status 1..1
* status from Shc2CiedImplantLeadDeviceStatusVS (required)
* statusReason 0..0
* distinctIdentifier 0..1
* distinctIdentifier ^maxLength = 64
* manufacturer 1..1
* manufacturer ^maxLength = 64
* manufactureDate 0..1
* expirationDate 0..1
* lotNumber 0..1
* lotNumber ^maxLength = 48
* serialNumber 1..1
* serialNumber ^maxLength = 48
* deviceName 0..0
* modelNumber 1..1
* modelNumber ^maxLength = 64
* partNumber 0..0
* type 1..1
* type only Shc2CiedImplantCodeableConcept
* specialization 0..0
* version 0..0
* patient 1..1
* patient only Reference(Shc2CiedImplantPatient)
* patient.reference 1..1
* patient.type 0..0
* patient.identifier 0..0
* patient.display 0..0
* owner 0..0
* contact 0..0
* location 0..0
* url 0..0
* note 0..0
* safety 0..0
* parent 0..1
* parent only Reference(Shc2CiedImplantGenerator)
* parent.reference 1..1
* parent.type 0..0
* parent.identifier 0..0
* parent.display 0..0

// Closed property slicing: optional chamber, required leadStatus, optional implantDate, optional polarity
* property 1..4
* property.extension 0..0
* property.valueQuantity 0..0
* property.valueCode 1..1
* property.valueCode only Shc2CiedImplantCodeableConcept
* property ^slicing.discriminator.type = #pattern
* property ^slicing.discriminator.path = "type"
* property ^slicing.rules = #closed
* property ^slicing.ordered = false
* property contains
    chamber 0..1 and
    leadStatus 1..1 and
    implantDate 0..1 and
    polarity 0..1
* property[chamber].type = $MDC#720966
* property[chamber].type only Shc2CiedImplantCodeableConcept
* property[leadStatus].type = $MDC#720970
* property[leadStatus].type only Shc2CiedImplantCodeableConcept
* property[implantDate].type = $MDC#720964
* property[implantDate].type only Shc2CiedImplantCodeableConcept
* property[polarity].type = $MDC#720965
* property[polarity].type only Shc2CiedImplantCodeableConcept

// ---------------------------------------------------------------------------
// Shared RuleSet for Closed CIED Observations
// ---------------------------------------------------------------------------
RuleSet: CloseCiedObservation
* insert CloseDomainResource
* identifier 0..0
* basedOn 0..0
* partOf 0..0
* status = #final (exactly)
* category 1..1
* category only Shc2CiedImplantCodeableConcept
* code 1..1
* code only Shc2CiedImplantCodeableConcept
* subject 1..1
* subject only Reference(Shc2CiedImplantPatient)
* subject.reference 1..1
* subject.type 0..0
* subject.identifier 0..0
* subject.display 0..0
* focus 0..0
* encounter 0..0
* effective[x] 0..1
* effective[x] only dateTime
* issued 0..0
* performer 0..1
* performer only Reference(Shc2CiedImplantPractitioner)
* performer.reference 1..1
* performer.type 0..0
* performer.identifier 0..0
* performer.display 0..0
* dataAbsentReason 0..0
* interpretation 0..0
* method 0..0
* specimen 0..0
* referenceRange 0..0
* hasMember 0..0
* derivedFrom 0..0

// ---------------------------------------------------------------------------
// Observation 1: MRI Safety Status & Conditional Scan Parameters
// ---------------------------------------------------------------------------
Profile: Shc2CiedImplantMriSafety
Parent: Observation
Id: shc2-cied-implant-mri-safety
Title: "SHC2 CIED Implant Closed MRI Safety Observation"
Description: "Closed Observation capturing system-level CIED MRI safety classification, scan conditions, abandoned-lead hazard flag, and free-text note."
* insert CloseCiedObservation
* category = $OBS-CAT#procedure
* code = $CIED-CS#mri-safety-status
* value[x] 1..1
* value[x] only Shc2CiedImplantCodeableConcept
* note 0..1
* note only Shc2CiedImplantAnnotation
* bodySite 0..0
* device 1..1
* device only Reference(Shc2CiedImplantGenerator)
* device.reference 1..1
* device.type 0..0
* device.identifier 0..0
* device.display 0..0

* component 0..5
* component.extension 0..0
* component.dataAbsentReason 0..0
* component.interpretation 0..0
* component.referenceRange 0..0
* component ^slicing.discriminator.type = #pattern
* component ^slicing.discriminator.path = "code"
* component ^slicing.rules = #closed
* component ^slicing.ordered = false
* component contains
    maxStaticField 0..1 and
    wholeBodyAllowed 0..1 and
    maxWholeBodySar 0..1 and
    mriModeRequired 0..1 and
    abandonedLeadsPresent 0..1
* component[maxStaticField].code = $CIED-CS#mri-max-static-field
* component[maxStaticField].code only Shc2CiedImplantCodeableConcept
* component[maxStaticField].value[x] 1..1
* component[maxStaticField].value[x] only Shc2CiedImplantQuantity
* component[maxStaticField].valueQuantity.code = #T (exactly)
* component[wholeBodyAllowed].code = $CIED-CS#mri-whole-body-allowed
* component[wholeBodyAllowed].code only Shc2CiedImplantCodeableConcept
* component[wholeBodyAllowed].value[x] 1..1
* component[wholeBodyAllowed].value[x] only boolean
* component[maxWholeBodySar].code = $CIED-CS#mri-max-whole-body-sar
* component[maxWholeBodySar].code only Shc2CiedImplantCodeableConcept
* component[maxWholeBodySar].value[x] 1..1
* component[maxWholeBodySar].value[x] only Shc2CiedImplantQuantity
* component[maxWholeBodySar].valueQuantity.code = #W/kg (exactly)
* component[mriModeRequired].code = $CIED-CS#mri-mode-required
* component[mriModeRequired].code only Shc2CiedImplantCodeableConcept
* component[mriModeRequired].value[x] 1..1
* component[mriModeRequired].value[x] only boolean
* component[abandonedLeadsPresent].code = $CIED-CS#mri-abandoned-leads-present
* component[abandonedLeadsPresent].code only Shc2CiedImplantCodeableConcept
* component[abandonedLeadsPresent].value[x] 1..1
* component[abandonedLeadsPresent].value[x] only boolean

// ---------------------------------------------------------------------------
// Observation 2: Programmed Pacing Mode, Rates, Tachycardia Zones & Magnet Response
// ---------------------------------------------------------------------------
Profile: Shc2CiedImplantSettings
Parent: Observation
Id: shc2-cied-implant-settings
Title: "SHC2 CIED Implant Closed Programmed Settings Observation"
Description: "Closed Observation capturing programmed bradycardia pacing mode (MDC 730752), rate limits, VT/VF detection zone rates, and magnet response."
* insert CloseCiedObservation
* category = $OBS-CAT#procedure
* code = $MDC#730752
* value[x] 1..1
* value[x] only Shc2CiedImplantCodeableConcept
* note 0..0
* bodySite 0..0
* device 1..1
* device only Reference(Shc2CiedImplantGenerator)
* device.reference 1..1
* device.type 0..0
* device.identifier 0..0
* device.display 0..0

* component 1..6
* component.extension 0..0
* component.dataAbsentReason 0..0
* component.interpretation 0..0
* component.referenceRange 0..0
* component ^slicing.discriminator.type = #pattern
* component ^slicing.discriminator.path = "code"
* component ^slicing.rules = #closed
* component ^slicing.ordered = false
* component contains
    lowerRate 1..1 and
    upperTrackRate 0..1 and
    upperSensorRate 0..1 and
    vtZone 0..1 and
    vfZone 0..1 and
    magnetResponse 0..1
* component[lowerRate].code = $MDC#730880
* component[lowerRate].code only Shc2CiedImplantCodeableConcept
* component[lowerRate].value[x] 1..1
* component[lowerRate].value[x] only Shc2CiedImplantQuantity
* component[lowerRate].valueQuantity.code = #/min (exactly)
* component[upperTrackRate].code = $MDC#731136
* component[upperTrackRate].code only Shc2CiedImplantCodeableConcept
* component[upperTrackRate].value[x] 1..1
* component[upperTrackRate].value[x] only Shc2CiedImplantQuantity
* component[upperTrackRate].valueQuantity.code = #/min (exactly)
* component[upperSensorRate].code = $MDC#731200
* component[upperSensorRate].code only Shc2CiedImplantCodeableConcept
* component[upperSensorRate].value[x] 1..1
* component[upperSensorRate].value[x] only Shc2CiedImplantQuantity
* component[upperSensorRate].valueQuantity.code = #/min (exactly)
* component[vtZone].code = $CIED-CS#vt-detection-zone-rate
* component[vtZone].code only Shc2CiedImplantCodeableConcept
* component[vtZone].value[x] 1..1
* component[vtZone].value[x] only Shc2CiedImplantQuantity
* component[vtZone].valueQuantity.code = #/min (exactly)
* component[vfZone].code = $CIED-CS#vf-detection-zone-rate
* component[vfZone].code only Shc2CiedImplantCodeableConcept
* component[vfZone].value[x] 1..1
* component[vfZone].value[x] only Shc2CiedImplantQuantity
* component[vfZone].valueQuantity.code = #/min (exactly)
* component[magnetResponse].code = $MDC#729472
* component[magnetResponse].code only Shc2CiedImplantCodeableConcept
* component[magnetResponse].value[x] 1..1
* component[magnetResponse].value[x] only Shc2CiedImplantCodeableConcept

// ---------------------------------------------------------------------------
// Observation 3: Pacemaker Dependence
// ---------------------------------------------------------------------------
Profile: Shc2CiedImplantPacemakerDependence
Parent: Observation
Id: shc2-cied-implant-pacemaker-dependence
Title: "SHC2 CIED Implant Closed Pacemaker Dependence Observation"
Description: "Closed Observation capturing boolean pacemaker dependence status."
* insert CloseCiedObservation
* category = $OBS-CAT#exam
* code = $CIED-CS#pacemaker-dependent
* value[x] 1..1
* value[x] only boolean
* note 0..0
* bodySite 0..0
* device 1..1
* device only Reference(Shc2CiedImplantGenerator)
* device.reference 1..1
* device.type 0..0
* device.identifier 0..0
* device.display 0..0
* component 0..0

// ---------------------------------------------------------------------------
// Observation 4: Battery Status & Interrogation Summary
// ---------------------------------------------------------------------------
Profile: Shc2CiedImplantBattery
Parent: Observation
Id: shc2-cied-implant-battery
Title: "SHC2 CIED Implant Closed Battery and Interrogation Summary Observation"
Description: "Closed Observation capturing latest interrogation battery status (MDC 721280), remaining percentage, estimated longevity, AT/AF burden, and recent shock count."
* insert CloseCiedObservation
* effective[x] 1..1
* category = $OBS-CAT#procedure
* code = $MDC#721280
* value[x] 1..1
* value[x] only Shc2CiedImplantCodeableConcept
* note 0..0
* bodySite 0..0
* device 1..1
* device only Reference(Shc2CiedImplantGenerator)
* device.reference 1..1
* device.type 0..0
* device.identifier 0..0
* device.display 0..0

* component 0..4
* component.extension 0..0
* component.dataAbsentReason 0..0
* component.interpretation 0..0
* component.referenceRange 0..0
* component ^slicing.discriminator.type = #pattern
* component ^slicing.discriminator.path = "code"
* component ^slicing.rules = #closed
* component ^slicing.ordered = false
* component contains
    batteryPct 0..1 and
    batteryLongevity 0..1 and
    atrialBurden 0..1 and
    shocksDelivered 0..1
* component[batteryPct].code = $MDC#721536
* component[batteryPct].code only Shc2CiedImplantCodeableConcept
* component[batteryPct].value[x] 1..1
* component[batteryPct].value[x] only Shc2CiedImplantQuantity
* component[batteryPct].valueQuantity.code = #% (exactly)
* component[batteryLongevity].code = $MDC#721472
* component[batteryLongevity].code only Shc2CiedImplantCodeableConcept
* component[batteryLongevity].value[x] 1..1
* component[batteryLongevity].value[x] only Shc2CiedImplantQuantity
* component[batteryLongevity].valueQuantity.code = #a (exactly)
* component[atrialBurden].code = $MDC#737696
* component[atrialBurden].code only Shc2CiedImplantCodeableConcept
* component[atrialBurden].value[x] 1..1
* component[atrialBurden].value[x] only Shc2CiedImplantQuantity
* component[atrialBurden].valueQuantity.code = #% (exactly)
* component[shocksDelivered].code = $MDC#737824
* component[shocksDelivered].code only Shc2CiedImplantCodeableConcept
* component[shocksDelivered].value[x] 1..1
* component[shocksDelivered].value[x] only Shc2CiedImplantQuantity
* component[shocksDelivered].valueQuantity.code = #1 (exactly)

// ---------------------------------------------------------------------------
// Observation 5: Per-Chamber Lead Electrical Measurements
// ---------------------------------------------------------------------------
Profile: Shc2CiedImplantLeadMeasurement
Parent: Observation
Id: shc2-cied-implant-lead-measurement
Title: "SHC2 CIED Implant Closed Lead Channel Electrical Measurements"
Description: "Closed Observation capturing per-chamber lead pacing impedance, capture threshold, and intrinsic sensing amplitude."
* insert CloseCiedObservation
* effective[x] 1..1
* category = $OBS-CAT#procedure
* code = $CIED-CS#lead-channel-measurements
* value[x] 0..0
* note 0..0
* bodySite 1..1
* bodySite only Shc2CiedImplantCodeableConcept
* device 1..1
* device only Reference(Shc2CiedImplantLead or Shc2CiedImplantGenerator)
* device.reference 1..1
* device.type 0..0
* device.identifier 0..0
* device.display 0..0

* component 1..3
* component.extension 0..0
* component.dataAbsentReason 0..0
* component.interpretation 0..0
* component.referenceRange 0..0
* component ^slicing.discriminator.type = #pattern
* component ^slicing.discriminator.path = "code"
* component ^slicing.rules = #closed
* component ^slicing.ordered = false
* component contains
    impedance 0..1 and
    threshold 0..1 and
    sensing 0..1
* component[impedance].code = $CIED-CS#lead-impedance
* component[impedance].code only Shc2CiedImplantCodeableConcept
* component[impedance].value[x] 1..1
* component[impedance].value[x] only Shc2CiedImplantQuantity
* component[impedance].valueQuantity.code = #Ohm (exactly)
* component[threshold].code = $CIED-CS#lead-pacing-threshold
* component[threshold].code only Shc2CiedImplantCodeableConcept
* component[threshold].value[x] 1..1
* component[threshold].value[x] only Shc2CiedImplantQuantity
* component[threshold].valueQuantity.code = #V (exactly)
* component[sensing].code = $CIED-CS#lead-sensing-amplitude
* component[sensing].code only Shc2CiedImplantCodeableConcept
* component[sensing].value[x] 1..1
* component[sensing].value[x] only Shc2CiedImplantQuantity
* component[sensing].valueQuantity.code = #mV (exactly)
