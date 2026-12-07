// Closed derivative profiles for Patient, Organization, AllergyIntolerance, Condition,
// Medication, MedicationStatement, MedicationRequest, Immunization, Procedure,
// Device, DeviceUseStatement, Consent, and Flag.

// ---------------------------------------------------------------------------
// 1. Patient
// ---------------------------------------------------------------------------
Profile: Shc2IpsPatient
Parent: $IPS-Patient
Id: shc2-ips-patient
Title: "SHC2 IPS Closed Patient"
Description: "Closed derivative of Patient-uv-ips matching ips-full Patient fields."
* extension[genderIdentity] 0..0
* extension[personalPronouns] 0..0
* insert CloseDomainResource
* identifier 0..1
* identifier.use 0..0
* identifier.type 0..0
* identifier.system 0..1
* identifier.system ^maxLength = 512
* identifier.value 1..1
* identifier.value ^maxLength = 512
* identifier.period 0..0
* identifier.assigner 0..0
* active 0..0
* name 1..1
* name.use 0..0
* name.text 0..0
* name.family 1..1
* name.family ^maxLength = 512
* name.given 1..8
* name.given ^maxLength = 512
* name.prefix 0..0
* name.suffix 0..0
* name.period 0..0
* telecom 0..0
* gender 1..1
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
// 2. Organization
// ---------------------------------------------------------------------------
Profile: Shc2IpsOrganization
Parent: $IPS-Organization
Id: shc2-ips-organization
Title: "SHC2 IPS Closed Organization"
Description: "Closed derivative of Organization-uv-ips carrying name and optional country."
* insert CloseDomainResource
* identifier 0..0
* active 0..0
* type 0..0
* name 1..1
* name ^maxLength = 512
* alias 0..0
* telecom 0..0
* address 0..1
* address.use 0..0
* address.type 0..0
* address.text 0..0
* address.line 0..0
* address.city 0..0
* address.district 0..0
* address.state 0..0
* address.postalCode 0..0
* address.country 1..1
* address.country ^maxLength = 64
* address.period 0..0
* partOf 0..0
* contact 0..0
* endpoint 0..0

// ---------------------------------------------------------------------------
// 3. AllergyIntolerance
// ---------------------------------------------------------------------------
Profile: Shc2IpsAllergyIntolerance
Parent: $IPS-Allergy
Id: shc2-ips-allergy-intolerance
Title: "SHC2 IPS Closed AllergyIntolerance"
Description: "Closed derivative of AllergyIntolerance-uv-ips supporting clinicalStatus, verificationStatus, type, and reactions."
* extension[abatement] 0..0
* insert CloseDomainResource
* identifier 0..0
* clinicalStatus 0..1
* clinicalStatus only Shc2IpsCodeableConcept
* verificationStatus 0..1
* verificationStatus only Shc2IpsCodeableConcept
* verificationStatus from Shc2IpsAllergyVerificationStatusVS (required)
* type 0..1
* category 0..1
* criticality 0..1
* code 1..1
* code only Shc2IpsCodeableConcept
* patient 1..1
* patient only Reference(Shc2IpsPatient)
* patient.reference 1..1
* patient.type 0..0
* patient.identifier 0..0
* patient.display 0..0
* encounter 0..0
* onset[x] 0..1
* onset[x] only dateTime
* recordedDate 0..0
* recorder 0..0
* asserter 0..0
* lastOccurrence 0..0
* insert CloseNote
* reaction 0..1
* reaction.substance 0..0
* reaction.manifestation 1..*
* reaction.manifestation only Shc2IpsCodeableConcept
* reaction.description 0..0
* reaction.onset 0..0
* reaction.severity 0..1
* reaction.exposureRoute 0..0
* reaction.note 0..0

// ---------------------------------------------------------------------------
// 4. Condition
// ---------------------------------------------------------------------------
Profile: Shc2IpsCondition
Parent: $IPS-Condition
Id: shc2-ips-condition
Title: "SHC2 IPS Closed Condition"
Description: "Closed derivative of Condition-uv-ips with IPS 2.0.1 problem-list-item category and optional recordedDate/abatementDateTime."
* insert CloseDomainResource
* identifier 0..0
* clinicalStatus 0..1
* clinicalStatus only Shc2IpsCodeableConcept
* verificationStatus 0..1
* verificationStatus only Shc2IpsCodeableConcept
* verificationStatus from Shc2IpsConditionVerificationStatusVS (required)
* category 1..1
* category only Shc2IpsCodeableConcept
* category = $COND-CAT#problem-list-item
* severity 0..1
* severity only Shc2IpsCodeableConcept
* code 1..1
* code only Shc2IpsCodeableConcept
* bodySite 0..0
* subject 1..1
* subject only Reference(Shc2IpsPatient)
* subject.reference 1..1
* subject.type 0..0
* subject.identifier 0..0
* subject.display 0..0
* encounter 0..0
* onset[x] 0..1
* onset[x] only dateTime
* abatement[x] 0..1
* abatement[x] only dateTime
* recordedDate 0..1
* recorder 0..0
* asserter 0..0
* stage 0..0
* evidence 0..0
* insert CloseNote

// ---------------------------------------------------------------------------
// 5. Medication, MedicationStatement, and MedicationRequest
// ---------------------------------------------------------------------------
Profile: Shc2IpsMedication
Parent: $IPS-Medication
Id: shc2-ips-medication
Title: "SHC2 IPS Closed Medication"
Description: "Closed derivative of Medication-uv-ips as a top-level Bundle entry (no contained resources)."
* insert CloseDomainResource
* identifier 0..0
* code 1..1
* code only Shc2IpsCodeableConcept
* status 0..0
* manufacturer 0..0
* form 0..1
* form only Shc2IpsCodeableConcept
* amount 0..0
* ingredient 0..0
* batch 0..0

Profile: Shc2IpsMedicationStatement
Parent: $IPS-MedStmt
Id: shc2-ips-medication-statement
Title: "SHC2 IPS Closed MedicationStatement"
Description: "Closed derivative of MedicationStatement-uv-ips with mandatory effective[x] (dateTime with data-absent-reason or Period)."
* insert CloseDomainResource
* identifier 0..0
* basedOn 0..0
* partOf 0..0
* status 1..1
* status from Shc2IpsMedicationStatusVS (required)
* statusReason 0..0
* category 0..0
* medication[x] 1..1
* medication[x] only Shc2IpsCodeableConcept or Reference(Shc2IpsMedication)
* subject 1..1
* subject only Reference(Shc2IpsPatient)
* subject.reference 1..1
* subject.type 0..0
* subject.identifier 0..0
* subject.display 0..0
* context 0..0
* effective[x] 1..1
* effective[x] only dateTime or Shc2IpsPeriod
* dateAsserted 0..0
* informationSource 0..0
* derivedFrom 0..0
* reasonCode 0..0
* reasonReference 0..0
* insert CloseNote
* dosage 0..1
* dosage.sequence 0..0
* dosage.text 0..1
* dosage.text ^maxLength = 512
* dosage.additionalInstruction 0..0
* dosage.patientInstruction 0..0
* dosage.timing 0..0
* dosage.asNeeded[x] 0..1
* dosage.asNeeded[x] only boolean
* dosage.site 0..0
* dosage.route 0..1
* dosage.route only Shc2IpsCodeableConcept
* dosage.method 0..0
* dosage.doseAndRate 0..1
* dosage.doseAndRate.type 0..0
* dosage.doseAndRate.dose[x] 1..1
* dosage.doseAndRate.dose[x] only Shc2IpsSimpleQuantity
* dosage.doseAndRate.rate[x] 0..0
* dosage.maxDosePerPeriod 0..0
* dosage.maxDosePerAdministration 0..0
* dosage.maxDosePerLifetime 0..0

Profile: Shc2IpsMedicationRequest
Parent: $IPS-MedReq
Id: shc2-ips-medication-request
Title: "SHC2 IPS Closed MedicationRequest"
Description: "Closed derivative of MedicationRequest-uv-ips forbidding doNotPerform negation and non-clinical statuses."
* insert CloseDomainResource
* identifier 0..0
* status 1..1
* status from Shc2IpsMedicationRequestStatusVS (required)
* statusReason 0..0
* intent 1..1
* intent from Shc2IpsMedicationRequestIntentVS (required)
* category 0..0
* priority 0..0
* doNotPerform 0..0
* reported[x] 0..0
* medication[x] 1..1
* medication[x] only Shc2IpsCodeableConcept or Reference(Shc2IpsMedication)
* subject 1..1
* subject only Reference(Shc2IpsPatient)
* subject.reference 1..1
* subject.type 0..0
* subject.identifier 0..0
* subject.display 0..0
* encounter 0..0
* supportingInformation 0..0
* authoredOn 0..1
* requester 0..0
* performer 0..0
* performerType 0..0
* recorder 0..0
* reasonCode 0..0
* reasonReference 0..0
* instantiatesCanonical 0..0
* instantiatesUri 0..0
* basedOn 0..0
* groupIdentifier 0..0
* courseOfTherapyType 0..0
* insurance 0..0
* insert CloseNote
* dosageInstruction 0..1
* dosageInstruction.sequence 0..0
* dosageInstruction.text 0..1
* dosageInstruction.text ^maxLength = 512
* dosageInstruction.additionalInstruction 0..0
* dosageInstruction.patientInstruction 0..0
* dosageInstruction.timing 0..0
* dosageInstruction.asNeeded[x] 0..1
* dosageInstruction.asNeeded[x] only boolean
* dosageInstruction.site 0..0
* dosageInstruction.route 0..1
* dosageInstruction.route only Shc2IpsCodeableConcept
* dosageInstruction.method 0..0
* dosageInstruction.doseAndRate 0..1
* dosageInstruction.doseAndRate.type 0..0
* dosageInstruction.doseAndRate.dose[x] 1..1
* dosageInstruction.doseAndRate.dose[x] only Shc2IpsSimpleQuantity
* dosageInstruction.doseAndRate.rate[x] 0..0
* dosageInstruction.maxDosePerPeriod 0..0
* dosageInstruction.maxDosePerAdministration 0..0
* dosageInstruction.maxDosePerLifetime 0..0
* dispenseRequest 0..0
* substitution 0..0
* priorPrescription 0..0
* detectedIssue 0..0
* eventHistory 0..0

// ---------------------------------------------------------------------------
// 6. Immunization
// ---------------------------------------------------------------------------
Profile: Shc2IpsImmunization
Parent: $IPS-Immunization
Id: shc2-ips-immunization
Title: "SHC2 IPS Closed Immunization"
Description: "Closed derivative of Immunization-uv-ips (forbids isSubpotent and entered-in-error)."
* insert CloseDomainResource
* identifier 0..0
* status 1..1
* status from Shc2IpsImmunizationStatusVS (required)
* statusReason 0..0
* vaccineCode 1..1
* vaccineCode only Shc2IpsCodeableConcept
* patient 1..1
* patient only Reference(Shc2IpsPatient)
* patient.reference 1..1
* patient.type 0..0
* patient.identifier 0..0
* patient.display 0..0
* encounter 0..0
* occurrence[x] 1..1
* occurrence[x] only dateTime
* recorded 0..0
* primarySource 0..0
* reportOrigin 0..0
* location 0..0
* manufacturer 0..0
* lotNumber 0..1
* lotNumber ^maxLength = 64
* expirationDate 0..0
* site 0..0
* route 0..0
* doseQuantity 0..0
* performer 0..0
* insert CloseNote
* reasonCode 0..0
* reasonReference 0..0
* isSubpotent 0..0
* subpotentReason 0..0
* education 0..0
* programEligibility 0..0
* fundingSource 0..0
* reaction 0..0
* protocolApplied 0..0

// ---------------------------------------------------------------------------
// 7. Procedure
// ---------------------------------------------------------------------------
Profile: Shc2IpsProcedure
Parent: $IPS-Procedure
Id: shc2-ips-procedure
Title: "SHC2 IPS Closed Procedure"
Description: "Closed derivative of Procedure-uv-ips supporting performedDateTime or _performedDateTime (data-absent-reason: unknown)."
* insert CloseDomainResource
* identifier 0..0
* instantiatesCanonical 0..0
* instantiatesUri 0..0
* basedOn 0..0
* partOf 0..0
* status 1..1
* status from Shc2IpsProcedureStatusVS (required)
* statusReason 0..0
* category 0..0
* code 1..1
* code only Shc2IpsCodeableConcept
* subject 1..1
* subject only Reference(Shc2IpsPatient)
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
* insert CloseNote
* focalDevice 0..0
* usedReference 0..0
* usedCode 0..0

// ---------------------------------------------------------------------------
// 8. Device + DeviceUseStatement
// ---------------------------------------------------------------------------
Profile: Shc2IpsDevice
Parent: $IPS-Device
Id: shc2-ips-device
Title: "SHC2 IPS Closed Device"
Description: "Closed derivative of Device-uv-ips."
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
* deviceName 0..0
* modelNumber 0..0
* partNumber 0..0
* type 1..1
* type only Shc2IpsCodeableConcept
* specialization 0..0
* version 0..0
* property 0..0
* patient 1..1
* patient only Reference(Shc2IpsPatient)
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
* parent 0..0

Profile: Shc2IpsDeviceUseStatement
Parent: $IPS-DeviceUse
Id: shc2-ips-device-use-statement
Title: "SHC2 IPS Closed DeviceUseStatement"
Description: "Closed derivative of DeviceUseStatement-uv-ips with mandatory timing[x] (Period or dateTime with data-absent-reason)."
* insert CloseDomainResource
* identifier 0..0
* basedOn 0..0
* status 1..1
* status from Shc2IpsDeviceStatusVS (required)
* subject 1..1
* subject only Reference(Shc2IpsPatient)
* subject.reference 1..1
* subject.type 0..0
* subject.identifier 0..0
* subject.display 0..0
* derivedFrom 0..0
* timing[x] 1..1
* timing[x] only dateTime or Shc2IpsPeriod
* recordedOn 0..0
* source 0..0
* device 1..1
* device only Reference(Shc2IpsDevice)
* device.reference 1..1
* device.type 0..0
* device.identifier 0..0
* device.display 0..0
* reasonCode 0..0
* reasonReference 0..0
* bodySite 0..0
* insert CloseNote

// ---------------------------------------------------------------------------
// 9. Consent (Advance Directives)
// ---------------------------------------------------------------------------
Invariant: shc2-ips-consent-provision-nonempty
Description: "Consent.provision must carry at least one of type, action, purpose, or code"
Severity: #error
Expression: "type.exists() or action.exists() or purpose.exists() or code.exists()"

Profile: Shc2IpsConsent
Parent: Consent
Id: shc2-ips-consent
Title: "SHC2 IPS Closed Advance Directive Consent"
Description: "Closed Consent profile for IPS Advance Directives section supporting policy.uri and/or policyRule (satisfying R4 ppc-1) and optional provision (type, action, purpose, code)."
* insert CloseDomainResource
* identifier 0..0
* status 1..1
* status from Shc2IpsConsentStatusVS (required)
* scope 1..1
* scope only Shc2IpsCodeableConcept
* scope = $CONSENT-SCOPE#adr
* category 1..1
* category only Shc2IpsCodeableConcept
* patient 1..1
* patient only Reference(Shc2IpsPatient)
* patient.reference 1..1
* patient.type 0..0
* patient.identifier 0..0
* patient.display 0..0
* dateTime 0..1
* performer 0..0
* organization 0..0
* source[x] 0..0
* policy 0..1
* policy.extension 0..0
* policy.modifierExtension 0..0
* policy.authority 0..0
* policy.uri 1..1
* policy.uri ^maxLength = 512
* policyRule 0..1
* policyRule only Shc2IpsCodeableConcept
* verification 0..0
* provision 0..1
* provision obeys shc2-ips-consent-provision-nonempty
* provision.extension 0..0
* provision.modifierExtension 0..0
* provision.type 0..1
* provision.period 0..0
* provision.actor 0..0
* provision.securityLabel 0..0
* provision.action 0..8
* provision.action only Shc2IpsCodeableConcept
* provision.purpose 0..24
* provision.purpose only Shc2IpsCoding
* provision.class 0..0
* provision.code 0..8
* provision.code only Shc2IpsCodeableConcept
* provision.dataPeriod 0..0
* provision.data 0..0
* provision.provision 0..0

// ---------------------------------------------------------------------------
// 10. Flag (Alerts)
// ---------------------------------------------------------------------------
Profile: Shc2IpsFlag
Parent: $IPS-Flag
Id: shc2-ips-flag
Title: "SHC2 IPS Closed Alert Flag"
Description: "Closed derivative of Flag-alert-uv-ips (inherits fixed status = #active)."
* extension[flag-priority] 0..0
* insert CloseDomainResource
* identifier 0..0
* status = #active (exactly)
* category 0..0
* code 1..1
* code only Shc2IpsCodeableConcept
* subject 1..1
* subject only Reference(Shc2IpsPatient)
* subject.reference 1..1
* subject.type 0..0
* subject.identifier 0..0
* subject.display 0..0
* period 0..1
* period only Shc2IpsPeriod
* encounter 0..0
* author 0..0
