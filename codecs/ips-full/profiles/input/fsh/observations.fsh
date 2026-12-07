// Closed derivative Observation profiles for Results (Lab/Pathology & Radiology),
// Vital Signs (including Blood Pressure with components and pulse oximetry),
// Social History (Tobacco & Alcohol), and Pregnancy (Status, EDD, Outcome).

RuleSet: CloseObservationCommon
* insert CloseDomainResource
* identifier 0..0
* basedOn 0..0
* partOf 0..0
* focus 0..0
* encounter 0..0
* issued 0..0
* dataAbsentReason 0..0
* insert CloseNote
* bodySite 0..0
* method 0..0
* specimen 0..0
* device 0..0
* derivedFrom 0..0
* subject 1..1
* subject only Reference(Shc2IpsPatient)
* subject.reference 1..1
* subject.type 0..0
* subject.identifier 0..0
* subject.display 0..0
* effective[x] 1..1
* effective[x] only dateTime
* interpretation 0..1
* interpretation only Shc2IpsCodeableConcept

// ---------------------------------------------------------------------------
// 1. Laboratory / Pathology Results Observation
// ---------------------------------------------------------------------------
Profile: Shc2IpsObservationLab
Parent: $IPS-ObsLab
Id: shc2-ips-observation-lab
Title: "SHC2 IPS Closed Laboratory/Pathology Result"
Description: "Closed derivative of Observation-results-laboratory-pathology-uv-ips supporting referenceRange and components."
* insert CloseObservationCommon
* status from Shc2IpsResultObservationStatusVS (required)
* hasMember 0..0
* category 1..1
* category ^slicing.rules = #closed
* category[laboratory] only Shc2IpsCodeableConcept
* code 1..1
* code only Shc2IpsCodeableConcept
* performer 1..1
* performer only Reference(Shc2IpsOrganization)
* performer.type 0..0
* performer.identifier 0..0
* performer.display 0..0
* value[x] 0..1
* value[x] only Shc2IpsQuantity or Shc2IpsCodeableConcept or string
* referenceRange 0..1
* referenceRange.low 0..1
* referenceRange.low only Shc2IpsSimpleQuantity
* referenceRange.high 0..1
* referenceRange.high only Shc2IpsSimpleQuantity
* referenceRange.type 0..0
* referenceRange.appliesTo 0..0
* referenceRange.age 0..0
* referenceRange.text 0..1
* referenceRange.text ^maxLength = 128
* component 0..8
* component.code 1..1
* component.code only Shc2IpsCodeableConcept
* component.value[x] 1..1
* component.value[x] only Shc2IpsQuantity or Shc2IpsCodeableConcept or string
* component.dataAbsentReason 0..0
* component.interpretation 0..1
* component.interpretation only Shc2IpsCodeableConcept
* component.referenceRange 0..0

// ---------------------------------------------------------------------------
// 2. Radiology Results Observation
// ---------------------------------------------------------------------------
Profile: Shc2IpsObservationRadiology
Parent: $IPS-ObsRad
Id: shc2-ips-observation-radiology
Title: "SHC2 IPS Closed Radiology Result"
Description: "Closed derivative of Observation-results-radiology-uv-ips supporting referenceRange and components."
* insert CloseObservationCommon
* status from Shc2IpsResultObservationStatusVS (required)
* hasMember 0..0
* category 1..1
* category ^slicing.rules = #closed
* category[radiology] only Shc2IpsCodeableConcept
* code 1..1
* code only Shc2IpsCodeableConcept
* performer 1..1
* performer only Reference(Shc2IpsOrganization)
* performer.type 0..0
* performer.identifier 0..0
* performer.display 0..0
* value[x] 0..1
* value[x] only Shc2IpsQuantity or Shc2IpsCodeableConcept or string
* referenceRange 0..1
* referenceRange.low 0..1
* referenceRange.low only Shc2IpsSimpleQuantity
* referenceRange.high 0..1
* referenceRange.high only Shc2IpsSimpleQuantity
* referenceRange.type 0..0
* referenceRange.appliesTo 0..0
* referenceRange.age 0..0
* referenceRange.text 0..1
* referenceRange.text ^maxLength = 128
* component 0..8
* component.code 1..1
* component.code only Shc2IpsCodeableConcept
* component.value[x] 1..1
* component.value[x] only Shc2IpsQuantity or Shc2IpsCodeableConcept or string
* component.dataAbsentReason 0..0
* component.interpretation 0..1
* component.interpretation only Shc2IpsCodeableConcept
* component.referenceRange 0..0

// ---------------------------------------------------------------------------
// 3. Vital Signs Observation (supports single-value vitals, oxygensat, & 2-component BP)
// ---------------------------------------------------------------------------
Profile: Shc2IpsObservationVitalSign
Parent: $R4-VitalSigns
Id: shc2-ips-observation-vital-sign
Title: "SHC2 IPS Closed Vital Sign"
Description: "Closed derivative of FHIR R4 vitalsigns supporting single Quantity vitals, multi-coding pulse oximetry, and multi-component Blood Pressure (85354-9)."
* insert CloseObservationCommon
* status = #final (exactly)
* hasMember 0..0
* category 1..1
* category ^slicing.rules = #closed
* category[VSCat] only Shc2IpsCodeableConcept
* code 1..1
* code only Shc2IpsCodeableConcept
* performer 0..0
* value[x] 0..1
* value[x] only Shc2IpsQuantity
* referenceRange 0..0
* component 0..8
* component.code 1..1
* component.code only Shc2IpsCodeableConcept
* component.value[x] 1..1
* component.value[x] only Shc2IpsQuantity
* component.dataAbsentReason 0..0
* component.interpretation 0..1
* component.interpretation only Shc2IpsCodeableConcept
* component.referenceRange 0..0

// ---------------------------------------------------------------------------
// 4. Social History: Tobacco Use
// ---------------------------------------------------------------------------
Profile: Shc2IpsObservationTobaccoUse
Parent: $IPS-ObsTobacco
Id: shc2-ips-observation-tobacco-use
Title: "SHC2 IPS Closed Tobacco Use Observation"
Description: "Closed derivative of Observation-tobaccouse-uv-ips."
* insert CloseObservationCommon
* status = #final (exactly)
* hasMember 0..0
* category 1..1
* category only Shc2IpsCodeableConcept
* category = $OBS-CAT#social-history
* code 1..1
* code only Shc2IpsCodeableConcept
* performer 0..0
* value[x] 1..1
* value[x] only Shc2IpsCodeableConcept
* referenceRange 0..0
* component 0..0

// ---------------------------------------------------------------------------
// 5. Social History: Alcohol Use
// ---------------------------------------------------------------------------
Profile: Shc2IpsObservationAlcoholUse
Parent: $IPS-ObsAlcohol
Id: shc2-ips-observation-alcohol-use
Title: "SHC2 IPS Closed Alcohol Use Observation"
Description: "Closed derivative of Observation-alcoholuse-uv-ips."
* insert CloseObservationCommon
* status = #final (exactly)
* hasMember 0..0
* category 1..1
* category only Shc2IpsCodeableConcept
* category = $OBS-CAT#social-history
* code 1..1
* code only Shc2IpsCodeableConcept
* performer 0..0
* value[x] 1..1
* value[x] only Shc2IpsQuantity
* referenceRange 0..0
* component 0..0

// ---------------------------------------------------------------------------
// 6. Pregnancy Status, EDD, and Outcome (offline-disjoint discriminators)
// ---------------------------------------------------------------------------
Profile: Shc2IpsObservationPregnancyStatus
Parent: $IPS-ObsPregStat
Id: shc2-ips-observation-pregnancy-status
Title: "SHC2 IPS Closed Pregnancy Status Observation"
Description: "Closed derivative of Observation-pregnancy-status-uv-ips allowing optional hasMember link to Pregnancy EDD."
* insert CloseObservationCommon
* status = #final (exactly)
* category 0..1
* category only Shc2IpsCodeableConcept
* category = $OBS-CAT#exam
* code 1..1
* code only Shc2IpsCodeableConcept
* performer 0..0
* value[x] 1..1
* value[x] only Shc2IpsCodeableConcept
* hasMember 0..1
* hasMember only Reference(Shc2IpsObservationPregnancyEdd)
* hasMember.reference 1..1
* hasMember.type 0..0
* hasMember.identifier 0..0
* hasMember.display 0..0

Invariant: shc2-edd-code
Description: "Pregnancy EDD Observation.code must carry a LOINC EDD method code (11778-8, 11779-6, or 11780-4) for offline slice discrimination"
Severity: #error
Expression: "code.coding.where(system = 'http://loinc.org' and (code = '11778-8' or code = '11779-6' or code = '11780-4')).exists()"

Profile: Shc2IpsObservationPregnancyEdd
Parent: $IPS-ObsPregEdd
Id: shc2-ips-observation-pregnancy-edd
Title: "SHC2 IPS Closed Pregnancy EDD Observation"
Description: "Closed derivative of Observation-pregnancy-edd-uv-ips with structural LOINC invariant for offline slice disjointness."
* obeys shc2-edd-code
* insert CloseObservationCommon
* status = #final (exactly)
* hasMember 0..0
* category 0..1
* category only Shc2IpsCodeableConcept
* category = $OBS-CAT#exam
* code 1..1
* code only Shc2IpsCodeableConcept
* performer 0..0
* value[x] 1..1
* value[x] only dateTime

Invariant: shc2-preg-outcome-code
Description: "Pregnancy Outcome Observation.code must carry a LOINC pregnancies-summary-uv-ips code for offline slice discrimination"
Severity: #error
Expression: "code.coding.where(system = 'http://loinc.org' and (code = '11636-8' or code = '11637-6' or code = '11638-4' or code = '11639-2' or code = '11640-0' or code = '11612-9' or code = '11613-7' or code = '11614-5' or code = '33065-4')).exists()"

Profile: Shc2IpsObservationPregnancyOutcome
Parent: $IPS-ObsPregOut
Id: shc2-ips-observation-pregnancy-outcome
Title: "SHC2 IPS Closed Pregnancy Outcome Observation"
Description: "Closed derivative of Observation-pregnancy-outcome-uv-ips with structural LOINC invariant for offline slice disjointness."
* obeys shc2-preg-outcome-code
* insert CloseObservationCommon
* status = #final (exactly)
* hasMember 0..0
* category 0..1
* category only Shc2IpsCodeableConcept
* category = $OBS-CAT#exam
* code 1..1
* code only Shc2IpsCodeableConcept
* performer 0..0
* value[x] 1..1
* value[x] only Shc2IpsQuantity
