// Reusable aliases, CodeSystem, closed ValueSets, closed datatype profiles, and RuleSets
// for SHC2 Menstrual Cycle & Health Log Closed Profiles (`cycle-log`, base FHIR R4 4.0.1).

Alias: $LOINC      = http://loinc.org
Alias: $SNOMED     = http://snomed.info/sct
Alias: $UCUM       = http://unitsofmeasure.org
Alias: $COND-CLIN  = http://terminology.hl7.org/CodeSystem/condition-clinical
Alias: $OBS-CAT    = http://terminology.hl7.org/CodeSystem/observation-category
Alias: $OBS-VAL    = http://terminology.hl7.org/CodeSystem/v3-ObservationValue
Alias: $MED-STATUS = http://hl7.org/fhir/CodeSystem/medication-statement-status
Alias: $CYCLE-CS   = https://lab.smarthealth.cards/CodeSystem/cycle-log

// ---------------------------------------------------------------------------
// Local CodeSystem for cycle-log concepts not covered by LOINC / SNOMED CT
// ---------------------------------------------------------------------------
CodeSystem: CycleLogCS
Id: cycle-log
Title: "Cycle-log dense-card codec concepts"
Description: "Concepts of the cycle-log dense-card codec supplementing LOINC and SNOMED CT."
* ^url = $CYCLE-CS
* ^content = #complete
* ^caseSensitive = true
* ^experimental = false
* #menstrual-bleeding "Menstrual bleeding"
* #menstrual-flow "Patient-reported menstrual flow category"
* #flow-none "No flow"
* #flow-spotting "Spotting"
* #flow-light "Light flow"
* #flow-moderate "Moderate flow"
* #flow-heavy "Heavy flow"
* #symptom "Symptom"
* #cervical-mucus "Cervical mucus quality (self-observed)"
* #mucus-dry "Dry"
* #mucus-sticky "Sticky"
* #mucus-creamy "Creamy"
* #mucus-watery "Watery"
* #mucus-egg-white "Egg white"
* #ovulation-test "Home urine ovulation test result"
* #estrogen-surge "Estrogen rise detected, no LH surge"
* #pdg-test "Home urine progesterone metabolite (PdG) test result"
* #no-sexual-intercourse "No sexual intercourse (explicitly recorded)"
* #contraceptive-pill-taken "Contraceptive pill taken (self-reported)"
* #mood-valence "Self-rated mood valence (7-point)"
* #valence-very-unpleasant "Very unpleasant"
* #valence-unpleasant "Unpleasant"
* #valence-slightly-unpleasant "Slightly unpleasant"
* #valence-neutral "Neutral"
* #valence-slightly-pleasant "Slightly pleasant"
* #valence-pleasant "Pleasant"
* #valence-very-pleasant "Very pleasant"
* #energy-level "Self-rated energy level (4-point)"
* #energy-exhausted "Exhausted"
* #energy-low "Low energy"
* #energy-high "High energy"
* #energy-energized "Energized"
* #menstrual-fluid-volume "Menstrual fluid volume collected (measured)"
* #skin-temperature-deviation "Nightly skin temperature deviation from personal baseline (wearable)"
* #nightly-skin-temperature "Nightly skin temperature (wearable, absolute)"
* #hot-flash "Hot flash"
* #basal-body-temperature "Basal body temperature"
* #reading-excluded "Reading excluded from baseline/shift"
* #reading-exclusion-reason "Reason reading was excluded"
* #exclude-fever "Fever or illness"
* #exclude-alcohol "Alcohol"
* #exclude-poor-sleep "Poor or disrupted sleep"
* #exclude-late-wake "Unusual wake time"
* #exclude-travel "Travel or time-zone shift"
* #exclude-stress "Stress"
* #exclude-medication "Medication effect"
* #exclude-other "Other disturbance"

// ---------------------------------------------------------------------------
// Closed ValueSets
// ---------------------------------------------------------------------------
ValueSet: Shc2CycleLogMedicationStatusVS
Id: shc2-cycle-log-medication-status
Title: "SHC2 Cycle-Log MedicationStatement Status"
Description: "Allowed MedicationStatement statuses (taken = completed, missed = not-taken)."
* ^experimental = false
* $MED-STATUS#completed "Completed"
* $MED-STATUS#not-taken "Not Taken"

ValueSet: Shc2CycleLogConditionStatusVS
Id: shc2-cycle-log-condition-status
Title: "SHC2 Cycle-Log Condition Clinical Status"
Description: "Allowed Condition clinicalStatus codes."
* ^experimental = false
* $COND-CLIN#active "Active"
* $COND-CLIN#recurrence "Recurrence"
* $COND-CLIN#relapse "Relapse"
* $COND-CLIN#inactive "Inactive"
* $COND-CLIN#remission "Remission"
* $COND-CLIN#resolved "Resolved"

// ---------------------------------------------------------------------------
// RuleSet: close standard Resource + DomainResource envelope fields
// ---------------------------------------------------------------------------
RuleSet: CloseCycleDomainResource
* implicitRules 0..0
* language 0..0
* text 0..0
* contained 0..0
* extension 0..0
* modifierExtension 0..0
* meta 0..1
* meta.extension 0..0
* meta.versionId 0..0
* meta.lastUpdated 0..0
* meta.source 0..0
* meta.profile 1..2
* meta.security 0..0
* meta.tag 0..0

// ---------------------------------------------------------------------------
// Closed Datatype Profiles
// ---------------------------------------------------------------------------
Profile: Shc2CycleLogCoding
Parent: Coding
Id: shc2-cycle-log-coding
Title: "SHC2 Cycle-Log Closed Coding"
Description: "Closed Coding carrying required system and code, plus optional display."
* extension 0..0
* system 1..1
* system ^maxLength = 255
* version 0..0
* code 1..1
* code ^maxLength = 128
* display 0..1
* display ^maxLength = 128
* userSelected 0..0

Invariant: shc2-cy-cc-nonempty
Description: "CodeableConcept must carry a coding and/or text"
Severity: #error
Expression: "coding.exists() or text.exists()"

Profile: Shc2CycleLogCodeableConcept
Parent: CodeableConcept
Id: shc2-cycle-log-codeable-concept
Title: "SHC2 Cycle-Log Closed CodeableConcept"
Description: "Closed CodeableConcept carrying 0..1 Shc2CycleLogCoding and/or text."
* obeys shc2-cy-cc-nonempty
* extension 0..0
* coding 0..1
* coding only Shc2CycleLogCoding
* text 0..1
* text ^maxLength = 128

Profile: Shc2CycleLogConditionStatusCC
Parent: CodeableConcept
Id: shc2-cycle-log-condition-status-cc
Title: "SHC2 Cycle-Log Closed Condition ClinicalStatus"
Description: "Closed CodeableConcept carrying exactly one condition-clinical Coding (optional official display, no text)."
* extension 0..0
* coding 1..1
* coding.extension 0..0
* coding.system 1..1
* coding.system = $COND-CLIN (exactly)
* coding.version 0..0
* coding.code 1..1
* coding.display 0..1
* coding.display ^maxLength = 128
* coding.userSelected 0..0
* text 0..0

Profile: Shc2CycleLogVitalCategoryCC
Parent: CodeableConcept
Id: shc2-cycle-log-vital-category-cc
Title: "SHC2 Cycle-Log Closed Vital-Signs Category"
Description: "Closed CodeableConcept carrying the FHIR R4 observation-category vital-signs Coding."
* extension 0..0
* coding 1..1
* coding.extension 0..0
* coding.system 1..1
* coding.system = $OBS-CAT (exactly)
* coding.version 0..0
* coding.code 1..1
* coding.code = #vital-signs (exactly)
* coding.display 0..1
* coding.display = "Vital Signs" (exactly)
* coding.userSelected 0..0
* text 0..0

Invariant: shc2-cy-qty-unit-eq-code
Description: "UCUM Quantity.unit must equal Quantity.code"
Severity: #error
Expression: "unit = code"

Profile: Shc2CycleLogQuantity
Parent: SimpleQuantity
Id: shc2-cycle-log-quantity
Title: "SHC2 Cycle-Log Closed UCUM Quantity"
Description: "Closed UCUM Quantity carrying value, unit, system (UCUM), and code (unit = code)."
* obeys shc2-cy-qty-unit-eq-code
* extension 0..0
* value 1..1
* unit 1..1
* unit ^maxLength = 64
* system 1..1
* system = $UCUM (exactly)
* code 1..1
* code ^maxLength = 64

Profile: Shc2CycleLogPeriod
Parent: Period
Id: shc2-cycle-log-period
Title: "SHC2 Cycle-Log Closed Period"
Description: "Closed Period carrying required start and end calendar dates."
* extension 0..0
* start 1..1
* end 1..1

Invariant: shc2-cy-name-nonempty
Description: "HumanName must provide family and/or given"
Severity: #error
Expression: "family.exists() or given.exists()"

Profile: Shc2CycleLogHumanName
Parent: HumanName
Id: shc2-cycle-log-human-name
Title: "SHC2 Cycle-Log Closed HumanName"
Description: "Closed HumanName carrying family and/or 1..3 given names."
* obeys shc2-cy-name-nonempty
* extension 0..0
* use 0..0
* text 0..0
* family 0..1
* family ^maxLength = 64
* family.id 0..0
* family.extension 0..0
* given 0..3
* given ^maxLength = 64
* given.id 0..0
* given.extension 0..0
* prefix 0..0
* suffix 0..0
* period 0..0

Profile: Shc2CycleLogSubsettedTag
Parent: Coding
Id: shc2-cycle-log-subsetted-tag
Title: "SHC2 Cycle-Log Closed SUBSETTED Tag"
Description: "Closed Coding for the FHIR v3-ObservationValue SUBSETTED Bundle tag."
* extension 0..0
* system 1..1
* system = $OBS-VAL (exactly)
* version 0..0
* code 1..1
* code = #SUBSETTED (exactly)
* display 0..1
* display = "subsetted" (exactly)
* userSelected 0..0
