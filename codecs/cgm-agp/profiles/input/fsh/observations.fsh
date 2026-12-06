// Closed derivative Observation profiles derived directly from HL7 CGM IG 1.0.0 (hl7.fhir.uv.cgm#1.0.0):
//   1. Shc2CgmAgpSensorReading            (LOINC 99504-3)
//   2. Shc2CgmAgpSummary                  (LOINC 107931-8)
//   3. Shc2CgmAgpMeanGlucose              (LOINC 97507-8)
//   4. Shc2CgmAgpTimesInRanges            (LOINC 106793-3)
//   5. Shc2CgmAgpGmi                      (LOINC 97506-0)
//   6. Shc2CgmAgpCv                       (LOINC 104638-2)
//   7. Shc2CgmAgpDaysOfWear               (LOINC 104636-6)
//   8. Shc2CgmAgpSensorActivePercentage   (LOINC 104637-4)

RuleSet: CloseObservationEnvelope
* identifier 0..0
* basedOn 0..0
* partOf 0..0
* status = #final (exactly)
* category 1..1
* category only Shc2CgmCodeableConcept
* category = $OBS-CAT#laboratory
* code 1..1
* code only Shc2CgmCodeableConcept
* subject 1..1
* subject only Reference(Shc2CgmAgpPatient)
* subject.extension 0..0
* subject.reference 1..1
* subject.type 0..0
* subject.identifier 0..0
* subject.display 0..0
* focus 0..0
* encounter 0..0
* issued 0..0
* performer 0..0
* dataAbsentReason 0..0
* interpretation 0..0
* note 0..0
* bodySite 0..0
* method 0..0
* specimen 0..0
* referenceRange 0..0
* derivedFrom 0..0

RuleSet: CloseSummaryObservationCommon
* insert CloseDerivedDomainResource
* insert CloseObservationEnvelope
* device 0..0
* effective[x] 1..1
* effective[x] ^slicing.rules = #closed
* effective[x][effectivePeriod] 1..1
* effective[x][effectivePeriod] only Shc2CgmPeriod

// ---------------------------------------------------------------------------
// 1. Raw Interstitial Glucose Sensor Reading (LOINC 99504-3)
// ---------------------------------------------------------------------------
Invariant: shc2-cgm-reading-bounds
Description: "CGM sensor reading must be an integer between 20 and 600 mg/dL"
Severity: #error
Expression: "value >= 20 and value <= 600 and value.toString().matches('^[0-9]+$')"

Invariant: shc2-cgm-reading-dt-offset
Description: "CGM sensor reading effectiveDateTime must include explicit seconds and UTC offset"
Severity: #error
Expression: "toString().matches('^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}(Z|[+-][0-9]{2}:[0-9]{2})$')"

Profile: Shc2CgmAgpSensorReading
Parent: $CGM-SensorReading
Id: shc2-cgm-agp-sensor-reading
Title: "SHC2 CGM/AGP Closed Sensor Reading (mg/dL)"
Description: "Closed derivative of cgm-sensor-reading-mass-per-volume carrying exact integer mg/dL (20..600) and explicit-offset effectiveDateTime."
* insert CloseDomainResource
* insert CloseObservationEnvelope
* device 0..1
* device only Reference(Shc2CgmAgpDevice)
* device.extension 0..0
* device.reference 1..1
* device.type 0..0
* device.identifier 0..0
* device.display 0..0
* effective[x] 1..1
* effective[x] ^slicing.rules = #closed
* effective[x][effectiveDateTime] 1..1
* effective[x][effectiveDateTime] obeys shc2-cgm-reading-dt-offset
* value[x] 1..1
* value[x] only Shc2CgmQuantity
* value[x] obeys shc2-cgm-reading-bounds
* hasMember 0..0
* component 0..0

// ---------------------------------------------------------------------------
// 2. CGM Summary Panel Observation (LOINC 107931-8)
// ---------------------------------------------------------------------------
RuleSet: CloseMemberRef(sliceName, targetProfile)
* hasMember[{sliceName}] 1..1
* hasMember[{sliceName}] only Reference({targetProfile})
* hasMember[{sliceName}].extension 0..0
* hasMember[{sliceName}].reference 1..1
* hasMember[{sliceName}].type 0..0
* hasMember[{sliceName}].identifier 0..0
* hasMember[{sliceName}].display 0..0

Profile: Shc2CgmAgpSummary
Parent: $CGM-Summary
Id: shc2-cgm-agp-summary
Title: "SHC2 CGM/AGP Closed Summary Panel"
Description: "Closed derivative of HL7 CGM IG 1.0.0 cgm-summary referencing the 6 mass-per-volume AGP summary Observations."
* insert CloseSummaryObservationCommon
* value[x] 0..0
* component 0..0
* hasMember 6..6
* hasMember ^slicing.rules = #closed
* insert CloseMemberRef(meanGlucoseMassPerVolume, Shc2CgmAgpMeanGlucose)
* hasMember[meanGlucoseMolesPerVolume] 0..0
* insert CloseMemberRef(timesInRanges, Shc2CgmAgpTimesInRanges)
* insert CloseMemberRef(gmi, Shc2CgmAgpGmi)
* insert CloseMemberRef(cv, Shc2CgmAgpCv)
* insert CloseMemberRef(daysOfWear, Shc2CgmAgpDaysOfWear)
* insert CloseMemberRef(sensorActivePercentage, Shc2CgmAgpSensorActivePercentage)

// ---------------------------------------------------------------------------
// 3. Mean Glucose (Mass per Volume, LOINC 97507-8)
// ---------------------------------------------------------------------------
Profile: Shc2CgmAgpMeanGlucose
Parent: $CGM-MeanGlucose
Id: shc2-cgm-agp-mean-glucose
Title: "SHC2 CGM/AGP Closed Mean Glucose (mg/dL)"
Description: "Closed derivative of cgm-summary-mean-glucose-mass-per-volume."
* insert CloseSummaryObservationCommon
* value[x] 1..1
* value[x] only Shc2CgmQuantity
* hasMember 0..0
* component 0..0

// ---------------------------------------------------------------------------
// 4. Times in Ranges (LOINC 106793-3)
// ---------------------------------------------------------------------------
RuleSet: CloseTirComponent(sliceName)
* component[{sliceName}] 1..1
* component[{sliceName}].extension 0..0
* component[{sliceName}].modifierExtension 0..0
* component[{sliceName}].code 1..1
* component[{sliceName}].code only Shc2CgmCodeableConcept
* component[{sliceName}].value[x] 1..1
* component[{sliceName}].value[x] only Shc2CgmQuantity
* component[{sliceName}].dataAbsentReason 0..0
* component[{sliceName}].interpretation 0..0
* component[{sliceName}].referenceRange 0..0

Profile: Shc2CgmAgpTimesInRanges
Parent: $CGM-TimesInRanges
Id: shc2-cgm-agp-times-in-ranges
Title: "SHC2 CGM/AGP Closed Times in Ranges"
Description: "Closed derivative of cgm-summary-times-in-ranges with the 5 standard ADA/ATTD TIR components."
* insert CloseSummaryObservationCommon
* value[x] 0..0
* hasMember 0..0
* component 5..5
* component ^slicing.rules = #closed
* insert CloseTirComponent(timeInVeryLow)
* insert CloseTirComponent(timeInLow)
* insert CloseTirComponent(timeInTarget)
* insert CloseTirComponent(timeInHigh)
* insert CloseTirComponent(timeInVeryHigh)

// ---------------------------------------------------------------------------
// 5. Glucose Management Indicator (GMI, LOINC 97506-0)
// ---------------------------------------------------------------------------
Profile: Shc2CgmAgpGmi
Parent: $CGM-Gmi
Id: shc2-cgm-agp-gmi
Title: "SHC2 CGM/AGP Closed GMI"
Description: "Closed derivative of cgm-summary-gmi."
* insert CloseSummaryObservationCommon
* value[x] 1..1
* value[x] only Shc2CgmQuantity
* hasMember 0..0
* component 0..0

// ---------------------------------------------------------------------------
// 6. Coefficient of Variation (CV, LOINC 104638-2)
// ---------------------------------------------------------------------------
Profile: Shc2CgmAgpCv
Parent: $CGM-Cv
Id: shc2-cgm-agp-cv
Title: "SHC2 CGM/AGP Closed Coefficient of Variation"
Description: "Closed derivative of cgm-summary-coefficient-of-variation."
* insert CloseSummaryObservationCommon
* value[x] 1..1
* value[x] only Shc2CgmQuantity
* hasMember 0..0
* component 0..0

// ---------------------------------------------------------------------------
// 7. Days of Wear (LOINC 104636-6)
// ---------------------------------------------------------------------------
Profile: Shc2CgmAgpDaysOfWear
Parent: $CGM-DaysOfWear
Id: shc2-cgm-agp-days-of-wear
Title: "SHC2 CGM/AGP Closed Days of Wear"
Description: "Closed derivative of cgm-summary-days-of-wear."
* insert CloseSummaryObservationCommon
* value[x] 1..1
* value[x] ^slicing.rules = #closed
* value[x][valueQuantity] 1..1
* value[x][valueQuantity] only Shc2CgmQuantity
* hasMember 0..0
* component 0..0

// ---------------------------------------------------------------------------
// 8. Sensor Active Percentage (LOINC 104637-4)
// ---------------------------------------------------------------------------
Profile: Shc2CgmAgpSensorActivePercentage
Parent: $CGM-SensorActivePct
Id: shc2-cgm-agp-sensor-active-percentage
Title: "SHC2 CGM/AGP Closed Sensor Active Percentage"
Description: "Closed derivative of cgm-summary-sensor-active-percentage."
* insert CloseSummaryObservationCommon
* value[x] 1..1
* value[x] only Shc2CgmQuantity
* hasMember 0..0
* component 0..0
