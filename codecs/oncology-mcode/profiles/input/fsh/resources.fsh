// Closed resource profiles for `oncology-mcode`, derived directly from `hl7.fhir.us.mcode#4.0.0`
// and base FHIR R4 resources.

// ---------------------------------------------------------------------------
// 1. Patient (derived from mcode-cancer-patient -> us-core-patient)
// ---------------------------------------------------------------------------
Profile: Shc2OncologyMcodePatient
Parent: $MCODE-Patient
Id: shc2-oncology-mcode-patient
Title: "SHC2 Oncology mCODE Closed Cancer Patient"
Description: "Closed derivative of mcode-cancer-patient carrying identifier, family/given name, gender, birthDate, and optional managingOrganization."
* extension[race] 0..0
* extension[ethnicity] 0..0
* extension[tribalAffiliation] 0..0
* extension[birthsex] 0..0
* extension[sex] 0..0
* extension[genderIdentity] 0..0
* insert CloseOncDomainResource
* identifier 1..1
* identifier only Shc2OncologyMcodePatientIdentifier
* active 0..0
* name 1..1
* name.extension 0..0
* name.use 0..0
* name.text 0..0
* name.family 1..1
* name.family ^maxLength = 128
* name.given 1..6
* name.given ^maxLength = 64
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
* managingOrganization 0..1
* managingOrganization only Reference(Shc2OncologyMcodeOrganization)
* managingOrganization.reference 1..1
* managingOrganization.type 0..0
* managingOrganization.identifier 0..0
* managingOrganization.display 0..0
* link 0..0

// ---------------------------------------------------------------------------
// 2. Practitioner (Primary Oncologist)
// ---------------------------------------------------------------------------
Profile: Shc2OncologyMcodePractitioner
Parent: Practitioner
Id: shc2-oncology-mcode-practitioner
Title: "SHC2 Oncology mCODE Closed Oncologist Practitioner"
Description: "Closed Practitioner profile carrying display name and optional phone number."
* insert CloseOncDomainResource
* identifier 0..0
* active 0..0
* name 1..1
* name.extension 0..0
* name.use 0..0
* name.text 1..1
* name.text ^maxLength = 128
* name.family 0..0
* name.given 0..0
* name.prefix 0..0
* name.suffix 0..0
* name.period 0..0
* telecom 0..1
* telecom only Shc2OncologyMcodePhoneContactPoint
* address 0..0
* gender 0..0
* birthDate 0..0
* photo 0..0
* qualification 0..0
* communication 0..0

// ---------------------------------------------------------------------------
// 3. Organization (Cancer Center)
// ---------------------------------------------------------------------------
Profile: Shc2OncologyMcodeOrganization
Parent: Organization
Id: shc2-oncology-mcode-organization
Title: "SHC2 Oncology mCODE Closed Cancer Center Organization"
Description: "Closed Organization profile carrying cancer center name and optional phone number."
* insert CloseOncDomainResource
* identifier 0..0
* active 0..0
* type 0..0
* name 1..1
* name ^maxLength = 160
* alias 0..0
* telecom 0..1
* telecom only Shc2OncologyMcodePhoneContactPoint
* address 0..0
* partOf 0..0
* contact 0..0
* endpoint 0..0

// ---------------------------------------------------------------------------
// 4. Primary Cancer Condition (derived from mcode-primary-cancer-condition)
// ---------------------------------------------------------------------------
Profile: Shc2OncologyMcodePrimaryCancerCondition
Parent: $MCODE-PrimaryCancer
Id: shc2-oncology-mcode-primary-cancer-condition
Title: "SHC2 Oncology mCODE Closed Primary Cancer Condition"
Description: "Closed derivative of mcode-primary-cancer-condition carrying primary malignancy code, clinicalStatus, optional histologyMorphologyBehavior extension, optional bodySite with laterality, onsetDateTime, optional recorder, and optional stage assessment."
* insert CloseOncDomainResourceWithExt
* extension ^slicing.rules = #closed
* extension[assertedDate] 0..0
* extension[histologyMorphologyBehavior] 0..1
* extension[histologyMorphologyBehavior].valueCodeableConcept only Shc2OncologyMcodeCodeableConcept
* identifier 0..0
* clinicalStatus 1..1
* clinicalStatus only Shc2OncologyMcodeCodeableConcept
* clinicalStatus from Shc2OncologyMcodeConditionClinicalStatusVS (required)
* verificationStatus 1..1
* verificationStatus only Shc2OncologyMcodeCodeableConcept
* verificationStatus = $COND-VER#confirmed
* category ^slicing.rules = #closed
* category[us-core] 1..1
* category[us-core] = $COND-CAT#problem-list-item
* category[us-core] only Shc2OncologyMcodeCodeableConcept
* category[screening-assessment] 0..0
* category 1..1
* severity 0..0
* code 1..1
* code only Shc2OncologyMcodeCodeableConcept
* bodySite 0..1
* bodySite.extension ^slicing.rules = #closed
* bodySite.extension[locationQualifier] 0..0
* bodySite.extension[lateralityQualifier] 0..1
* bodySite.coding 0..4
* bodySite.coding only Shc2OncologyMcodeCoding
* bodySite.text 0..1
* bodySite.text ^maxLength = 160
* subject 1..1
* subject only Reference(Shc2OncologyMcodePatient)
* subject.reference 1..1
* subject.type 0..0
* subject.identifier 0..0
* subject.display 0..0
* encounter 0..0
* onset[x] 1..1
* onset[x] only dateTime
* abatement[x] 0..0
* recordedDate 0..0
* recorder 0..1
* recorder only Reference(Shc2OncologyMcodePractitioner)
* recorder.reference 1..1
* recorder.type 0..0
* recorder.identifier 0..0
* recorder.display 0..0
* asserter 0..0
* stage 0..1
* stage.extension 0..0
* stage.summary 1..1
* stage.summary only Shc2OncologyMcodeCodeableConcept
* stage.assessment 1..1
* stage.assessment only Reference(Shc2OncologyMcodeTnmStageGroup or Shc2OncologyMcodeCancerStage)
* stage.assessment.reference 1..1
* stage.assessment.type 0..0
* stage.assessment.identifier 0..0
* stage.assessment.display 0..0
* stage.type 0..0
* evidence 0..0
* note 0..0

// ---------------------------------------------------------------------------
// 5. Secondary Cancer Condition (derived from mcode-secondary-cancer-condition)
// ---------------------------------------------------------------------------
Profile: Shc2OncologyMcodeSecondaryCancerCondition
Parent: $MCODE-SecondaryCancer
Id: shc2-oncology-mcode-secondary-cancer-condition
Title: "SHC2 Oncology mCODE Closed Secondary Cancer Condition"
Description: "Closed derivative of mcode-secondary-cancer-condition linked to the primary cancer via condition-related."
* insert CloseOncDomainResourceWithExt
* extension ^slicing.rules = #closed
* extension[assertedDate] 0..0
* extension[histologyMorphologyBehavior] 0..0
* extension[relatedPrimaryCancerCondition] 1..1
* extension[relatedPrimaryCancerCondition].valueReference only Reference(Shc2OncologyMcodePrimaryCancerCondition)
* extension[relatedPrimaryCancerCondition].valueReference.reference 1..1
* extension[relatedPrimaryCancerCondition].valueReference.type 0..0
* extension[relatedPrimaryCancerCondition].valueReference.identifier 0..0
* extension[relatedPrimaryCancerCondition].valueReference.display 0..0
* identifier 0..0
* clinicalStatus 1..1
* clinicalStatus only Shc2OncologyMcodeCodeableConcept
* clinicalStatus from Shc2OncologyMcodeConditionClinicalStatusVS (required)
* verificationStatus 1..1
* verificationStatus only Shc2OncologyMcodeCodeableConcept
* verificationStatus = $COND-VER#confirmed
* category ^slicing.rules = #closed
* category[us-core] 1..1
* category[us-core] = $COND-CAT#problem-list-item
* category[us-core] only Shc2OncologyMcodeCodeableConcept
* category[screening-assessment] 0..0
* category 1..1
* severity 0..0
* code 1..1
* code only Shc2OncologyMcodeCodeableConcept
* bodySite 1..1
* bodySite.extension[locationQualifier] 0..0
* bodySite.extension[lateralityQualifier] 0..0
* bodySite.extension 0..0
* bodySite.coding 0..4
* bodySite.coding only Shc2OncologyMcodeCoding
* bodySite.text 1..1
* bodySite.text ^maxLength = 64
* subject 1..1
* subject only Reference(Shc2OncologyMcodePatient)
* subject.reference 1..1
* subject.type 0..0
* subject.identifier 0..0
* subject.display 0..0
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
// 6. TNM Stage Group + T/N/M Category Observations (mcode-tnm-*)
// ---------------------------------------------------------------------------
Invariant: shc2-onc-tnm-group-code
Description: "TNM Stage Group Observation must use Clinical or Pathologic TNM stage grouping SNOMED/LOINC code"
Severity: #error
Expression: "code.coding.where((system = 'http://snomed.info/sct' and (code = '399537006' or code = '399588009')) or (system = 'http://loinc.org' and (code = '21908-9' or code = '21902-2'))).exists()"

Profile: Shc2OncologyMcodeTnmStageGroup
Parent: $MCODE-TnmStageGroup
Id: shc2-oncology-mcode-tnm-stage-group
Title: "SHC2 Oncology mCODE Closed TNM Stage Group"
Description: "Closed derivative of mcode-tnm-stage-group referencing individual T/N/M category Observations via hasMember[]."
* obeys shc2-onc-tnm-group-code
* insert CloseOncDomainResource
* identifier 0..0
* basedOn 0..0
* partOf 0..0
* status = #final (exactly)
* category ^slicing.rules = #closed
* category[us-core] 1..1
* category[us-core] only Shc2OncologyMcodeCodeableConcept
* category 1..1
* code only Shc2OncologyMcodeCodeableConcept
* subject 1..1
* subject only Reference(Shc2OncologyMcodePatient)
* subject.reference 1..1
* subject.type 0..0
* subject.identifier 0..0
* subject.display 0..0
* focus 1..1
* focus only Reference(Shc2OncologyMcodePrimaryCancerCondition)
* focus.reference 1..1
* focus.type 0..0
* focus.identifier 0..0
* focus.display 0..0
* encounter 0..0
* effective[x] 0..1
* effective[x] only dateTime
* issued 0..0
* performer 0..0
* value[x] 1..1
* value[x] only Shc2OncologyMcodeCodeableConcept
* dataAbsentReason 0..0
* interpretation 0..0
* note 0..0
* bodySite 0..0
* method 1..1
* method only Shc2OncologyMcodeCodeableConcept
* specimen 0..0
* device 0..0
* referenceRange 0..0
* hasMember ^slicing.rules = #closed
* hasMember[TNMCategory] 0..3
* hasMember[TNMCategory] only Reference(Shc2OncologyMcodeTnmPrimaryTumor or Shc2OncologyMcodeTnmRegionalNodes or Shc2OncologyMcodeTnmDistantMetastases)
* hasMember[TNMCategory].reference 1..1
* hasMember[TNMCategory].type 0..0
* hasMember[TNMCategory].identifier 0..0
* hasMember[TNMCategory].display 0..0
* hasMember 0..3
* derivedFrom 0..0
* component 0..0

RuleSet: CloseTnmCategoryCommon
* insert CloseOncDomainResource
* identifier 0..0
* basedOn 0..0
* partOf 0..0
* status = #final (exactly)
* category ^slicing.rules = #closed
* category[us-core] 1..1
* category[us-core] only Shc2OncologyMcodeCodeableConcept
* category 1..1
* code only Shc2OncologyMcodeCodeableConcept
* subject 1..1
* subject only Reference(Shc2OncologyMcodePatient)
* subject.reference 1..1
* subject.type 0..0
* subject.identifier 0..0
* subject.display 0..0
* focus 0..1
* focus only Reference(Shc2OncologyMcodePrimaryCancerCondition)
* focus.reference 1..1
* focus.type 0..0
* focus.identifier 0..0
* focus.display 0..0
* encounter 0..0
* effective[x] 0..1
* effective[x] only dateTime
* issued 0..0
* performer 0..0
* value[x] 1..1
* value[x] only Shc2OncologyMcodeCodeableConcept
* dataAbsentReason 0..0
* interpretation 0..0
* note 0..0
* bodySite 0..0
* method 1..1
* method only Shc2OncologyMcodeCodeableConcept
* specimen 0..0
* device 0..0
* referenceRange 0..0
* hasMember 0..0
* derivedFrom 0..0
* component 0..0

Invariant: shc2-onc-tnm-t-code
Description: "TNM Primary Tumor Category must use cT/pT SNOMED or LOINC code"
Severity: #error
Expression: "code.coding.where((system = 'http://snomed.info/sct' and (code = '399504009' or code = '384625004')) or (system = 'http://loinc.org' and (code = '21905-5' or code = '21899-0'))).exists()"

Profile: Shc2OncologyMcodeTnmPrimaryTumor
Parent: $MCODE-TnmPrimaryTumor
Id: shc2-oncology-mcode-tnm-primary-tumor
Title: "SHC2 Oncology mCODE Closed TNM Primary Tumor Category"
Description: "Closed derivative of mcode-tnm-primary-tumor-category."
* obeys shc2-onc-tnm-t-code
* insert CloseTnmCategoryCommon

Invariant: shc2-onc-tnm-n-code
Description: "TNM Regional Nodes Category must use cN/pN SNOMED or LOINC code"
Severity: #error
Expression: "code.coding.where((system = 'http://snomed.info/sct' and (code = '399534004' or code = '371494008')) or (system = 'http://loinc.org' and (code = '21906-3' or code = '21900-6'))).exists()"

Profile: Shc2OncologyMcodeTnmRegionalNodes
Parent: $MCODE-TnmRegionalNodes
Id: shc2-oncology-mcode-tnm-regional-nodes
Title: "SHC2 Oncology mCODE Closed TNM Regional Nodes Category"
Description: "Closed derivative of mcode-tnm-regional-nodes-category."
* obeys shc2-onc-tnm-n-code
* insert CloseTnmCategoryCommon

Invariant: shc2-onc-tnm-m-code
Description: "TNM Distant Metastases Category must use cM/pM SNOMED or LOINC code"
Severity: #error
Expression: "code.coding.where((system = 'http://snomed.info/sct' and (code = '399387003' or code = '371497001')) or (system = 'http://loinc.org' and (code = '21907-1' or code = '21901-4'))).exists()"

Profile: Shc2OncologyMcodeTnmDistantMetastases
Parent: $MCODE-TnmDistantMet
Id: shc2-oncology-mcode-tnm-distant-metastases
Title: "SHC2 Oncology mCODE Closed TNM Distant Metastases Category"
Description: "Closed derivative of mcode-tnm-distant-metastases-category."
* obeys shc2-onc-tnm-m-code
* insert CloseTnmCategoryCommon

// ---------------------------------------------------------------------------
// 6b. Non-TNM Cancer Stage Observation (derived from mcode-cancer-stage)
// ---------------------------------------------------------------------------
Invariant: shc2-onc-non-tnm-stage-code
Description: "Non-TNM CancerStage Observation must not use TNM group/category, ECOG, Karnofsky, disease status, or genomic variant codes"
Severity: #error
Expression: "code.coding.where((system = 'http://snomed.info/sct' and (code = '399537006' or code = '399588009' or code = '399504009' or code = '384625004' or code = '399534004' or code = '371494008' or code = '399387003' or code = '371497001')) or (system = 'http://loinc.org' and (code = '21908-9' or code = '21902-2' or code = '21905-5' or code = '21899-0' or code = '21906-3' or code = '21900-6' or code = '21907-1' or code = '21901-4' or code = '89247-1' or code = '89243-0' or code = '97509-4' or code = '69548-6'))).empty()"

Profile: Shc2OncologyMcodeCancerStage
Parent: $MCODE-CancerStage
Id: shc2-oncology-mcode-cancer-stage
Title: "SHC2 Oncology mCODE Closed Non-TNM Cancer Stage"
Description: "Closed derivative of mcode-cancer-stage for non-TNM staging systems (FIGO, Ann Arbor, Lugano, Rai, Binet, ISS, Gleason, etc.)."
* obeys shc2-onc-non-tnm-stage-code
* insert CloseOncDomainResource
* identifier 0..0
* basedOn 0..0
* partOf 0..0
* status = #final (exactly)
* category ^slicing.rules = #closed
* category[us-core] 1..1
* category[us-core] = $OBS-CAT#exam
* category[us-core] only Shc2OncologyMcodeCodeableConcept
* category 1..1
* code 1..1
* code only Shc2OncologyMcodeCodeableConcept
* subject 1..1
* subject only Reference(Shc2OncologyMcodePatient)
* subject.reference 1..1
* subject.type 0..0
* subject.identifier 0..0
* subject.display 0..0
* focus 1..1
* focus only Reference(Shc2OncologyMcodePrimaryCancerCondition)
* focus.reference 1..1
* focus.type 0..0
* focus.identifier 0..0
* focus.display 0..0
* encounter 0..0
* effective[x] 0..1
* effective[x] only dateTime
* issued 0..0
* performer 0..0
* value[x] 1..1
* value[x] only Shc2OncologyMcodeCodeableConcept
* dataAbsentReason 0..0
* interpretation 0..0
* note 0..0
* bodySite 0..0
* method 0..1
* method only Shc2OncologyMcodeCodeableConcept
* specimen 0..0
* device 0..0
* referenceRange 0..0
* hasMember 0..0
* derivedFrom 0..0
* component 0..0

// ---------------------------------------------------------------------------
// 6c. Cancer Disease Status Observation (derived from mcode-cancer-disease-status)
// ---------------------------------------------------------------------------
Profile: Shc2OncologyMcodeCancerDiseaseStatus
Parent: $MCODE-DiseaseStatus
Id: shc2-oncology-mcode-cancer-disease-status
Title: "SHC2 Oncology mCODE Closed Cancer Disease Status"
Description: "Closed derivative of mcode-cancer-disease-status (LOINC 97509-4) carrying disease status trend and optional evidenceType extensions."
* insert CloseOncDomainResourceWithExt
* extension ^slicing.rules = #closed
* extension[evidenceType] 0..4
* extension[evidenceType].valueCodeableConcept only Shc2OncologyMcodeCodeableConcept
* identifier 0..0
* basedOn 0..0
* partOf 0..0
* status = #final (exactly)
* category 0..0
* code 1..1
* code only Shc2OncologyMcodeCodeableConcept
* subject 1..1
* subject only Reference(Shc2OncologyMcodePatient)
* subject.reference 1..1
* subject.type 0..0
* subject.identifier 0..0
* subject.display 0..0
* focus 0..1
* focus only Reference(Shc2OncologyMcodePrimaryCancerCondition)
* focus.reference 1..1
* focus.type 0..0
* focus.identifier 0..0
* focus.display 0..0
* encounter 0..0
* effective[x] 0..1
* effective[x] only dateTime
* issued 0..0
* performer 0..0
* value[x] 1..1
* value[x] only Shc2OncologyMcodeCodeableConcept
* dataAbsentReason 0..0
* interpretation 0..0
* note 0..0
* bodySite 0..0
* method 0..0
* specimen 0..0
* device 0..0
* referenceRange 0..0
* hasMember 0..0
* derivedFrom 0..0
* component 0..0

// ---------------------------------------------------------------------------
// 7. Performance Status Observations (ECOG & Karnofsky)
// ---------------------------------------------------------------------------
Invariant: shc2-onc-ecog-bounds
Description: "ECOG Performance Status score must be an integer in 0..4"
Severity: #error
Expression: "value.ofType(integer) >= 0 and value.ofType(integer) <= 4"

Profile: Shc2OncologyMcodeEcogPerformanceStatus
Parent: $MCODE-Ecog
Id: shc2-oncology-mcode-ecog-performance-status
Title: "SHC2 Oncology mCODE Closed ECOG Performance Status"
Description: "Closed derivative of mcode-ecog-performance-status (LOINC 89247-1, valueInteger 0..4)."
* obeys shc2-onc-ecog-bounds
* insert CloseOncDomainResource
* identifier 0..0
* basedOn 0..0
* partOf 0..0
* status = #final (exactly)
* category ^slicing.rules = #closed
* category[us-core] 1..1
* category[us-core] = $OBS-CAT#exam
* category[us-core] only Shc2OncologyMcodeCodeableConcept
* category 1..1
* code only Shc2OncologyMcodeCodeableConcept
* subject 1..1
* subject only Reference(Shc2OncologyMcodePatient)
* subject.reference 1..1
* subject.type 0..0
* subject.identifier 0..0
* subject.display 0..0
* focus 0..0
* encounter 0..0
* effective[x] 0..1
* effective[x] only dateTime
* issued 0..0
* performer 0..0
* value[x] 1..1
* value[x] only integer
* dataAbsentReason 0..0
* interpretation 0..1
* interpretation only Shc2OncologyMcodeCodeableConcept
* note 0..0
* bodySite 0..0
* method 0..0
* specimen 0..0
* device 0..0
* referenceRange 0..0
* hasMember 0..0
* derivedFrom 0..0
* component 0..0

Invariant: shc2-onc-kps-bounds
Description: "Karnofsky Performance Status score must be 10..100 in steps of 10"
Severity: #error
Expression: "value.ofType(integer) >= 10 and value.ofType(integer) <= 100 and (value.ofType(integer) mod 10 = 0)"

Profile: Shc2OncologyMcodeKarnofskyPerformanceStatus
Parent: $MCODE-Karnofsky
Id: shc2-oncology-mcode-karnofsky-performance-status
Title: "SHC2 Oncology mCODE Closed Karnofsky Performance Status"
Description: "Closed derivative of mcode-karnofsky-performance-status (LOINC 89243-0, valueInteger 10..100 step 10)."
* obeys shc2-onc-kps-bounds
* insert CloseOncDomainResource
* identifier 0..0
* basedOn 0..0
* partOf 0..0
* status = #final (exactly)
* category ^slicing.rules = #closed
* category[us-core] 1..1
* category[us-core] = $OBS-CAT#exam
* category[us-core] only Shc2OncologyMcodeCodeableConcept
* category 1..1
* code only Shc2OncologyMcodeCodeableConcept
* subject 1..1
* subject only Reference(Shc2OncologyMcodePatient)
* subject.reference 1..1
* subject.type 0..0
* subject.identifier 0..0
* subject.display 0..0
* focus 0..0
* encounter 0..0
* effective[x] 0..1
* effective[x] only dateTime
* issued 0..0
* performer 0..0
* value[x] 1..1
* value[x] only integer
* dataAbsentReason 0..0
* interpretation 0..0
* note 0..0
* bodySite 0..0
* method 0..0
* specimen 0..0
* device 0..0
* referenceRange 0..0
* hasMember 0..0
* derivedFrom 0..0
* component 0..0

// ---------------------------------------------------------------------------
// 8. Tumor Marker Test (derived from mcode-tumor-marker-test)
// ---------------------------------------------------------------------------
Invariant: shc2-onc-tumor-marker-not-variant
Description: "TumorMarkerTest must not use LOINC 69548-6 (use Shc2OncologyMcodeGenomicVariant for genetic variant assessments)"
Severity: #error
Expression: "code.coding.where(system = 'http://loinc.org' and code = '69548-6').empty()"

Profile: Shc2OncologyMcodeTumorMarkerTest
Parent: $MCODE-TumorMarker
Id: shc2-oncology-mcode-tumor-marker-test
Title: "SHC2 Oncology mCODE Closed Tumor Marker Test"
Description: "Closed derivative of mcode-tumor-marker-test for ER, PR, HER2, PD-L1, MSI, TMB, and other molecular tumor markers."
* obeys shc2-onc-tumor-marker-not-variant
* extension[relatedCondition] 0..0
* insert CloseOncDomainResource
* identifier 0..0
* basedOn 0..0
* partOf 0..0
* status = #final (exactly)
* category ^slicing.rules = #closed
* category[us-core] 1..1
* category[us-core] only Shc2OncologyMcodeCodeableConcept
* category 1..1
* code only Shc2OncologyMcodeCodeableConcept
* subject 1..1
* subject only Reference(Shc2OncologyMcodePatient)
* subject.reference 1..1
* subject.type 0..0
* subject.identifier 0..0
* subject.display 0..0
* focus 0..1
* focus only Reference(Shc2OncologyMcodePrimaryCancerCondition)
* focus.reference 1..1
* focus.type 0..0
* focus.identifier 0..0
* focus.display 0..0
* encounter 0..0
* effective[x] 0..1
* effective[x] only dateTime
* issued 0..0
* performer 0..0
* value[x] 1..1
* value[x] only Shc2OncologyMcodeCodeableConcept or Shc2OncologyMcodeQuantity
* dataAbsentReason 0..0
* interpretation 0..1
* interpretation only Shc2OncologyMcodeCodeableConcept
* note 0..1
* note only Shc2OncologyMcodeAnnotation
* bodySite 0..0
* method 0..0
* specimen 0..0
* device 0..0
* referenceRange 0..0
* hasMember 0..0
* derivedFrom 0..0
* component 0..0

// ---------------------------------------------------------------------------
// 9. Genomic Variant (derived from mcode-genomic-variant)
// ---------------------------------------------------------------------------
Profile: Shc2OncologyMcodeGenomicVariant
Parent: $MCODE-GenomicVariant
Id: shc2-oncology-mcode-genomic-variant
Title: "SHC2 Oncology mCODE Closed Genomic Variant"
Description: "Closed derivative of mcode-genomic-variant (LOINC 69548-6) carrying LL1971-2 variant presence status, gene-studied component (LOINC 48018-6), and optional variant readout note."
* extension[secondary-finding] 0..0
* extension[body-structure] 0..0
* insert CloseOncDomainResource
* identifier 0..0
* basedOn 0..0
* partOf 0..0
* status = #final (exactly)
* category ^slicing.rules = #closed
* category[labCategory] 1..1
* category[labCategory] only Shc2OncologyMcodeCodeableConcept
* category 1..1
* code only Shc2OncologyMcodeCodeableConcept
* subject 1..1
* subject only Reference(Shc2OncologyMcodePatient)
* subject.reference 1..1
* subject.type 0..0
* subject.identifier 0..0
* subject.display 0..0
* focus 0..1
* focus only Reference(Shc2OncologyMcodePrimaryCancerCondition)
* focus.reference 1..1
* focus.type 0..0
* focus.identifier 0..0
* focus.display 0..0
* encounter 0..0
* effective[x] 0..1
* effective[x] only dateTime
* issued 0..0
* performer 0..0
* value[x] 1..1
* value[x] only Shc2OncologyMcodeCodeableConcept
* dataAbsentReason 0..0
* interpretation 0..0
* note 0..1
* note.extension[code] 0..0
* note.extension 0..0
* note.author[x] 0..0
* note.time 0..0
* note.text 1..1
* note.text ^maxLength = 256
* bodySite 0..0
* method 0..0
* specimen 0..0
* device 0..0
* referenceRange 0..0
* hasMember 0..0
* derivedFrom 0..0
* component ^slicing.rules = #closed
* component.extension 0..0
* component.dataAbsentReason 0..0
* component.interpretation 0..0
* component.referenceRange 0..0
* component[gene-studied] 1..1
* component[gene-studied].code only Shc2OncologyMcodeCodeableConcept
* component[gene-studied].value[x] only Shc2OncologyMcodeCodeableConcept
* component[conclusion-string] 0..0
* component[cytogenetic-location] 0..0
* component[reference-sequence-assembly] 0..0
* component[coding-hgvs] 0..0
* component[genomic-hgvs] 0..0
* component[cytogenomic-nomenclature] 0..0
* component[genomic-ref-seq] 0..0
* component[transcript-ref-seq] 0..0
* component[exact-start-end] 0..0
* component[inner-start-end] 0..0
* component[outer-start-end] 0..0
* component[coordinate-system] 0..0
* component[ref-allele] 0..0
* component[alt-allele] 0..0
* component[coding-change-type] 0..0
* component[genomic-source-class] 0..0
* component[sample-allelic-frequency] 0..0
* component[allelic-read-depth] 0..0
* component[allelic-state] 0..0
* component[variant-inheritance] 0..0
* component[variation-code] 0..0
* component[chromosome-identifier] 0..0
* component[protein-hgvs] 0..0
* component[amino-acid-change-type] 0..0
* component[molecular-consequence] 0..0
* component[copy-number] 0..0
* component[variant-confidence-status] 0..0
* component 1..1

// ---------------------------------------------------------------------------
// 10. Cancer-Related MedicationStatement (excludes entered-in-error)
// ---------------------------------------------------------------------------
Profile: Shc2OncologyMcodeMedicationStatement
Parent: MedicationStatement
Id: shc2-oncology-mcode-medication-statement
Title: "SHC2 Oncology mCODE Closed Cancer-Related MedicationStatement"
Description: "Closed MedicationStatement for systemic antineoplastic therapy regimens with mcode-procedure-intent extension, excluding entered-in-error."
* insert CloseOncDomainResourceWithExt
* extension ^slicing.discriminator.type = #value
* extension ^slicing.discriminator.path = "url"
* extension ^slicing.rules = #closed
* extension ^slicing.ordered = false
* extension contains $MCODE-ProcedureIntentExt named treatmentIntent 1..1
* identifier 0..0
* basedOn 0..0
* partOf 0..0
* status 1..1
* status from Shc2OncologyMcodeMedicationStatusVS (required)
* statusReason 0..1
* statusReason only Shc2OncologyMcodeCodeableConcept
* category 0..0
* medication[x] 1..1
* medication[x] only Shc2OncologyMcodeCodeableConcept
* subject 1..1
* subject only Reference(Shc2OncologyMcodePatient)
* subject.reference 1..1
* subject.type 0..0
* subject.identifier 0..0
* subject.display 0..0
* context 0..0
* effective[x] 1..1
* effective[x] only Shc2OncologyMcodePeriod
* dateAsserted 0..0
* informationSource 0..0
* derivedFrom 0..0
* reasonCode 0..0
* reasonReference 1..1
* reasonReference only Reference(Shc2OncologyMcodePrimaryCancerCondition)
* reasonReference.reference 1..1
* reasonReference.type 0..0
* reasonReference.identifier 0..0
* reasonReference.display 0..0
* note 0..2
* note only Shc2OncologyMcodeAnnotation
* dosage 0..0

// ---------------------------------------------------------------------------
// 11. Emergency Immunotherapy irAE Safety Flag (codec-derived)
// ---------------------------------------------------------------------------
Profile: Shc2OncologyMcodeImmunotherapyFlag
Parent: Flag
Id: shc2-oncology-mcode-immunotherapy-flag
Title: "SHC2 Oncology mCODE Closed Emergency Immunotherapy irAE Flag"
Description: "Closed active Flag warning clinicians to evaluate for immune-related adverse events (irAE) following immune checkpoint inhibitor therapy."
* insert CloseOncDerivedDomainResource
* identifier 0..0
* status = #active (exactly)
* category 1..1
* category only Shc2OncologyMcodeCodeableConcept
* category = $FLAG-CAT#drug
* code 1..1
* code only Shc2OncologyMcodeCodeableConcept
* code = $SNOMED#76334006
* subject 1..1
* subject only Reference(Shc2OncologyMcodePatient)
* subject.reference 1..1
* subject.type 0..0
* subject.identifier 0..0
* subject.display 0..0
* period 1..1
* period only Shc2OncologyMcodePeriod
* encounter 0..0
* author 0..1
* author only Reference(Shc2OncologyMcodePractitioner or Shc2OncologyMcodeOrganization)
* author.reference 1..1
* author.type 0..0
* author.identifier 0..0
* author.display 0..0

// ---------------------------------------------------------------------------
// 12. Radiotherapy Volume BodyStructure (derived from mcode-radiotherapy-volume)
// ---------------------------------------------------------------------------
Profile: Shc2OncologyMcodeRadiotherapyVolume
Parent: $MCODE-RtVolume
Id: shc2-oncology-mcode-radiotherapy-volume
Title: "SHC2 Oncology mCODE Closed Radiotherapy Volume"
Description: "Closed derivative of mcode-radiotherapy-volume carrying target volume description and patient reference."
* insert CloseOncDomainResource
* identifier[displayName] 0..0
* identifier 0..0
* active 0..0
* morphology 0..0
* location 0..0
* locationQualifier 0..0
* description 1..1
* description ^maxLength = 128
* image 0..0
* patient 1..1
* patient only Reference(Shc2OncologyMcodePatient)
* patient.reference 1..1
* patient.type 0..0
* patient.identifier 0..0
* patient.display 0..0

// ---------------------------------------------------------------------------
// 13. Radiotherapy Course Summary (derived from mcode-radiotherapy-course-summary)
// ---------------------------------------------------------------------------
Profile: Shc2OncologyMcodeRadiotherapyCourseSummary
Parent: $MCODE-RtCourse
Id: shc2-oncology-mcode-radiotherapy-course-summary
Title: "SHC2 Oncology mCODE Closed Radiotherapy Course Summary"
Description: "Closed derivative of mcode-radiotherapy-course-summary (SNOMED 1217123003) with canonical mCODE sessions, doseDeliveredToVolume (cGy per mCODE 4.0.0 patternQuantity + BodyStructure volume), and modalityAndTechnique extensions."
* insert CloseOncDomainResourceWithExt
* extension ^slicing.rules = #closed
* extension[treatmentIntent] 0..0
* extension[terminationReason] 0..0
* extension[actualNumberOfSessions] 1..1
* extension[doseDeliveredToVolume] 1..1
* extension[doseDeliveredToVolume].extension[volume].valueReference only Reference(Shc2OncologyMcodeRadiotherapyVolume)
* extension[doseDeliveredToVolume].extension[totalDoseDelivered] 1..1
* extension[doseDeliveredToVolume].extension[totalDoseDelivered].valueQuantity.value 1..1
* extension[doseDeliveredToVolume].extension[totalDoseDelivered].valueQuantity.unit 1..1
* extension[doseDeliveredToVolume].extension[totalDoseDelivered].valueQuantity.unit = "cGy" (exactly)
* extension[doseDeliveredToVolume].extension[totalDoseDelivered].valueQuantity.system 1..1
* extension[doseDeliveredToVolume].extension[totalDoseDelivered].valueQuantity.system = $UCUM (exactly)
* extension[doseDeliveredToVolume].extension[totalDoseDelivered].valueQuantity.code 1..1
* extension[doseDeliveredToVolume].extension[totalDoseDelivered].valueQuantity.code = #cGy (exactly)
* extension[doseDeliveredToVolume].extension[fractionsDelivered] 0..1
* extension[modalityAndTechnique] 1..1
* identifier 0..0
* instantiatesCanonical 0..0
* instantiatesUri 0..0
* basedOn 0..0
* partOf 0..0
* status 1..1
* status from Shc2OncologyMcodeRtStatusVS (required)
* statusReason 0..0
* category 0..1
* category only Shc2OncologyMcodeCodeableConcept
* code 1..1
* code only Shc2OncologyMcodeCodeableConcept
* subject 1..1
* subject only Reference(Shc2OncologyMcodePatient)
* subject.reference 1..1
* subject.type 0..0
* subject.identifier 0..0
* subject.display 0..0
* encounter 0..0
* performed[x] 1..1
* performed[x] only Shc2OncologyMcodePeriod
* recorder 0..0
* asserter 0..0
* performer 0..0
* location 0..0
* reasonCode 0..0
* reasonReference 1..1
* reasonReference only Reference(Shc2OncologyMcodePrimaryCancerCondition)
* reasonReference.reference 1..1
* reasonReference.type 0..0
* reasonReference.identifier 0..0
* reasonReference.display 0..0
* bodySite 0..1
* bodySite.extension[locationQualifier] 0..0
* bodySite.extension[lateralityQualifier] 0..0
* bodySite.extension 0..0
* bodySite.coding 0..4
* bodySite.coding only Shc2OncologyMcodeCoding
* bodySite.text 1..1
* bodySite.text ^maxLength = 128
* outcome 0..0
* report 0..0
* complication 0..0
* complicationDetail 0..0
* followUp 0..0
* note 0..1
* note only Shc2OncologyMcodeAnnotation
* focalDevice 0..0
* usedReference 0..0
* usedCode 0..0

// ---------------------------------------------------------------------------
// 14. Cancer-Related Surgical Procedure (derived from mcode-cancer-related-surgical-procedure)
// ---------------------------------------------------------------------------
Invariant: shc2-onc-surgery-not-rt
Description: "Surgical procedure must not use radiotherapy course code SNOMED 1217123003"
Severity: #error
Expression: "code.coding.where(system = 'http://snomed.info/sct' and code = '1217123003').empty()"

Profile: Shc2OncologyMcodeSurgicalProcedure
Parent: $MCODE-Surgery
Id: shc2-oncology-mcode-surgical-procedure
Title: "SHC2 Oncology mCODE Closed Cancer-Related Surgical Procedure"
Description: "Closed derivative of mcode-cancer-related-surgical-procedure carrying surgical procedure code, performedDateTime, primary cancer reasonReference, and optional pathologic margin outcome."
* obeys shc2-onc-surgery-not-rt
* extension[treatmentIntent] 0..0
* insert CloseOncDomainResource
* identifier 0..0
* instantiatesCanonical 0..0
* instantiatesUri 0..0
* basedOn 0..0
* partOf 0..0
* status = #completed (exactly)
* statusReason 0..0
* category 0..1
* category only Shc2OncologyMcodeCodeableConcept
* code 1..1
* code only Shc2OncologyMcodeCodeableConcept
* subject 1..1
* subject only Reference(Shc2OncologyMcodePatient)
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
* reasonReference 1..1
* reasonReference only Reference(Shc2OncologyMcodePrimaryCancerCondition)
* reasonReference.reference 1..1
* reasonReference.type 0..0
* reasonReference.identifier 0..0
* reasonReference.display 0..0
* bodySite 0..0
* outcome 0..1
* outcome only Shc2OncologyMcodeCodeableConcept
* report 0..0
* complication 0..0
* complicationDetail 0..0
* followUp 0..0
* note 0..0
* focalDevice 0..0
* usedReference 0..0
* usedCode 0..0
