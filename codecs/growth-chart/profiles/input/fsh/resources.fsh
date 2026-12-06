// Closed resource profiles for `growth-chart`:
// Patient, Practitioner, Organization, GestationalAge, MidParentalHeight,
// Height, Weight, Bmi (codec-derived), HeadCircumference, and BoneAge.

// ---------------------------------------------------------------------------
// Shared Invariants
// ---------------------------------------------------------------------------
Invariant: shc2-gc-name-nonempty
Description: "Patient HumanName must have family or given"
Severity: #error
Expression: "family.exists() or given.exists()"

Invariant: shc2-gc-date-only
Description: "Date must be a full YYYY-MM-DD calendar date"
Severity: #error
Expression: "$this.toString().matches('^[0-9]{4}-[0-9]{2}-[0-9]{2}$')"

// ---------------------------------------------------------------------------
// Patient
// ---------------------------------------------------------------------------
Profile: Shc2GrowthChartPatient
Parent: Patient
Id: shc2-growth-chart-patient
Title: "SHC2 Growth Chart Closed Patient"
Description: "Closed Patient profile carrying optional name (family/given) plus required gender and YYYY-MM-DD birthDate."
* insert CloseDomainResource
* identifier 0..0
* active 0..0
* name 0..1
* name obeys shc2-gc-name-nonempty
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
* gender 1..1
* birthDate 1..1
* birthDate obeys shc2-gc-date-only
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
// Practitioner
// ---------------------------------------------------------------------------
Profile: Shc2GrowthChartPractitioner
Parent: Practitioner
Id: shc2-growth-chart-practitioner
Title: "SHC2 Growth Chart Closed Practitioner"
Description: "Closed Practitioner profile carrying only a single clinician display name (name[0].text)."
* insert CloseDomainResource
* identifier 0..0
* active 0..0
* name 1..1
* name.extension 0..0
* name.use 0..0
* name.text 1..1
* name.text ^maxLength = 80
* name.family 0..0
* name.given 0..0
* name.prefix 0..0
* name.suffix 0..0
* name.period 0..0
* telecom 0..0
* address 0..0
* gender 0..0
* birthDate 0..0
* photo 0..0
* qualification 0..0
* communication 0..0

// ---------------------------------------------------------------------------
// Organization
// ---------------------------------------------------------------------------
Profile: Shc2GrowthChartOrganization
Parent: Organization
Id: shc2-growth-chart-organization
Title: "SHC2 Growth Chart Closed Organization"
Description: "Closed Organization profile carrying only clinic or practice name."
* insert CloseDomainResource
* identifier 0..0
* active 0..0
* type 0..0
* name 1..1
* name ^maxLength = 80
* alias 0..0
* telecom 0..0
* address 0..0
* partOf 0..0
* contact 0..0
* endpoint 0..0

// ---------------------------------------------------------------------------
// Gestational Age at Birth Observation
// ---------------------------------------------------------------------------
Invariant: shc2-gc-ga-code
Description: "Gestational age Observation must carry LOINC 76516-4 (and optionally LOINC 18185-9)"
Severity: #error
Expression: "code.coding.where(system = 'http://loinc.org' and code = '76516-4').exists() and code.coding.all(system = 'http://loinc.org' and (code = '76516-4' or code = '18185-9')) and code.coding.code.isDistinct()"

Invariant: shc2-gc-ga-bounds
Description: "Gestational age must be 22..44 wk or 154..314 d"
Severity: #error
Expression: "(value.ofType(Quantity).code = 'wk' and value.ofType(Quantity).unit = 'wk' and value.ofType(Quantity).value >= 22 and value.ofType(Quantity).value <= 44) or (value.ofType(Quantity).code = 'd' and value.ofType(Quantity).unit = 'd' and value.ofType(Quantity).value >= 154 and value.ofType(Quantity).value <= 314)"

Profile: Shc2GrowthChartGestationalAge
Parent: Observation
Id: shc2-growth-chart-gestational-age
Title: "SHC2 Growth Chart Closed Gestational Age at Birth"
Description: "Closed Observation for completed gestational age at birth (LOINC 76516-4 / 18185-9) in wk (22..44) or d (154..314)."
* obeys shc2-gc-ga-code
* obeys shc2-gc-ga-bounds
* insert CloseDomainResource
* identifier 0..0
* basedOn 0..0
* partOf 0..0
* status = #final (exactly)
* category 1..1
* category only Shc2GrowthChartCodeableConcept
* category = $OBS-CAT#exam
* code 1..1
* code only Shc2GrowthChartCodeableConcept
* subject 1..1
* subject only Reference(Shc2GrowthChartPatient)
* subject.extension 0..0
* subject.reference 1..1
* subject.type 0..0
* subject.identifier 0..0
* subject.display 0..0
* focus 0..0
* encounter 0..0
* effective[x] 1..1
* effective[x] only dateTime
* effectiveDateTime obeys shc2-gc-date-only
* issued 0..0
* performer 0..0
* value[x] 1..1
* value[x] only Shc2GrowthChartQuantity
* valueQuantity.code from Shc2GrowthChartGaUnitVS (required)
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
// Mid-Parental Target Height Observation
// ---------------------------------------------------------------------------
Invariant: shc2-gc-mph-code
Description: "Mid-parental target height Observation must carry growth-chart#mid-parental-height"
Severity: #error
Expression: "code.coding.where(system = 'https://lab.smarthealth.cards/CodeSystem/growth-chart' and code = 'mid-parental-height').exists() and code.coding.count() = 1"

Invariant: shc2-gc-mph-bounds
Description: "Mid-parental target height must be 120.0..210.0 cm"
Severity: #error
Expression: "value.ofType(Quantity).value >= 120 and value.ofType(Quantity).value <= 210"

Profile: Shc2GrowthChartMidParentalHeight
Parent: Observation
Id: shc2-growth-chart-mid-parental-height
Title: "SHC2 Growth Chart Closed Mid-Parental Target Height"
Description: "Closed Observation for genetic mid-parental target adult height (120.0..210.0 cm)."
* obeys shc2-gc-mph-code
* obeys shc2-gc-mph-bounds
* insert CloseDomainResource
* identifier 0..0
* basedOn 0..0
* partOf 0..0
* status = #final (exactly)
* category 1..1
* category only Shc2GrowthChartCodeableConcept
* category = $OBS-CAT#exam
* code 1..1
* code only Shc2GrowthChartCodeableConcept
* code = $GROWTH-CS#mid-parental-height
* subject 1..1
* subject only Reference(Shc2GrowthChartPatient)
* subject.extension 0..0
* subject.reference 1..1
* subject.type 0..0
* subject.identifier 0..0
* subject.display 0..0
* focus 0..0
* encounter 0..0
* effective[x] 0..0
* issued 0..0
* performer 0..0
* value[x] 1..1
* value[x] only Shc2GrowthChartQuantity
* valueQuantity.unit = "cm" (exactly)
* valueQuantity.code = #cm (exactly)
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
// Body Height / Recumbent Length Observation (derived from FHIR R4 bodyheight)
// ---------------------------------------------------------------------------
Invariant: shc2-gc-height-code
Description: "Height Observation must carry LOINC 8302-2 and optionally LOINC 8306-3 (recumbent length)"
Severity: #error
Expression: "code.coding.where(system = 'http://loinc.org' and code = '8302-2').exists() and code.coding.all(system = 'http://loinc.org' and (code = '8302-2' or code = '8306-3')) and code.coding.code.isDistinct()"

Invariant: shc2-gc-height-bounds
Description: "Height/length value must be 20.0..230.0 cm"
Severity: #error
Expression: "value.ofType(Quantity).value >= 20 and value.ofType(Quantity).value <= 230"

Profile: Shc2GrowthChartHeight
Parent: $R4-BODYHEIGHT
Id: shc2-growth-chart-height
Title: "SHC2 Growth Chart Closed Body Height / Recumbent Length"
Description: "Closed derivative of FHIR R4 bodyheight carrying LOINC 8302-2 (plus LOINC 8306-3 when measured recumbent) in cm (20.0..230.0 cm)."
* obeys shc2-gc-height-code
* obeys shc2-gc-height-bounds
* insert CloseDomainResource
* identifier 0..0
* basedOn 0..0
* partOf 0..0
* status = #final (exactly)
* category ^slicing.rules = #closed
* category 1..1
* category[VSCat] 1..1
* category[VSCat] only Shc2GrowthChartCodeableConcept
* code only Shc2GrowthChartCodeableConcept
* subject 1..1
* subject only Reference(Shc2GrowthChartPatient)
* subject.extension 0..0
* subject.reference 1..1
* subject.type 0..0
* subject.identifier 0..0
* subject.display 0..0
* focus 0..0
* encounter 0..0
* effective[x] 1..1
* effective[x] only dateTime
* effectiveDateTime obeys shc2-gc-date-only
* issued 0..0
* performer 0..2
* performer only Reference(Shc2GrowthChartPractitioner or Shc2GrowthChartOrganization)
* performer.extension 0..0
* performer.reference 1..1
* performer.type 0..0
* performer.identifier 0..0
* performer.display 0..0
* value[x] 1..1
* value[x] only Shc2GrowthChartQuantity
* valueQuantity.unit = "cm" (exactly)
* valueQuantity.code = #cm (exactly)
* dataAbsentReason 0..0
* interpretation 0..0
* note 0..1
* note only Shc2GrowthChartAnnotation
* bodySite 0..0
* method 0..0
* specimen 0..0
* device 0..0
* referenceRange 0..0
* hasMember 0..0
* derivedFrom 0..0
* component 0..0

// ---------------------------------------------------------------------------
// Body Weight Observation (derived from FHIR R4 bodyweight)
// ---------------------------------------------------------------------------
Invariant: shc2-gc-weight-code
Description: "Weight Observation must carry only LOINC 29463-7"
Severity: #error
Expression: "code.coding.where(system = 'http://loinc.org' and code = '29463-7').exists() and code.coding.count() = 1"

Invariant: shc2-gc-weight-bounds
Description: "Weight value must be 0.30..250.00 kg"
Severity: #error
Expression: "value.ofType(Quantity).value >= 0.3 and value.ofType(Quantity).value <= 250"

Profile: Shc2GrowthChartWeight
Parent: $R4-BODYWEIGHT
Id: shc2-growth-chart-weight
Title: "SHC2 Growth Chart Closed Body Weight"
Description: "Closed derivative of FHIR R4 bodyweight carrying LOINC 29463-7 in kg (0.30..250.00 kg)."
* obeys shc2-gc-weight-code
* obeys shc2-gc-weight-bounds
* insert CloseDomainResource
* identifier 0..0
* basedOn 0..0
* partOf 0..0
* status = #final (exactly)
* category ^slicing.rules = #closed
* category 1..1
* category[VSCat] 1..1
* category[VSCat] only Shc2GrowthChartCodeableConcept
* code only Shc2GrowthChartCodeableConcept
* subject 1..1
* subject only Reference(Shc2GrowthChartPatient)
* subject.extension 0..0
* subject.reference 1..1
* subject.type 0..0
* subject.identifier 0..0
* subject.display 0..0
* focus 0..0
* encounter 0..0
* effective[x] 1..1
* effective[x] only dateTime
* effectiveDateTime obeys shc2-gc-date-only
* issued 0..0
* performer 0..2
* performer only Reference(Shc2GrowthChartPractitioner or Shc2GrowthChartOrganization)
* performer.extension 0..0
* performer.reference 1..1
* performer.type 0..0
* performer.identifier 0..0
* performer.display 0..0
* value[x] 1..1
* value[x] only Shc2GrowthChartQuantity
* valueQuantity.unit = "kg" (exactly)
* valueQuantity.code = #kg (exactly)
* dataAbsentReason 0..0
* interpretation 0..0
* note 0..1
* note only Shc2GrowthChartAnnotation
* bodySite 0..0
* method 0..0
* specimen 0..0
* device 0..0
* referenceRange 0..0
* hasMember 0..0
* derivedFrom 0..0
* component 0..0

// ---------------------------------------------------------------------------
// Derived Body Mass Index Observation (derived from FHIR R4 bmi)
// ---------------------------------------------------------------------------
Invariant: shc2-gc-bmi-code
Description: "Derived BMI Observation must carry only LOINC 39156-5"
Severity: #error
Expression: "code.coding.where(system = 'http://loinc.org' and code = '39156-5').exists() and code.coding.count() = 1"

Profile: Shc2GrowthChartBmi
Parent: $R4-BMI
Id: shc2-growth-chart-bmi
Title: "SHC2 Growth Chart Closed Derived BMI"
Description: "Closed derivative of FHIR R4 bmi for deterministic codec-derived BMI (LOINC 39156-5, kg/m2, age >= 730 days) linked via derivedFrom to height and weight."
* obeys shc2-gc-bmi-code
* insert CloseDerivedDomainResource
* identifier 0..0
* basedOn 0..0
* partOf 0..0
* status = #final (exactly)
* category ^slicing.rules = #closed
* category 1..1
* category[VSCat] 1..1
* category[VSCat] only Shc2GrowthChartCodeableConcept
* code only Shc2GrowthChartCodeableConcept
* subject 1..1
* subject only Reference(Shc2GrowthChartPatient)
* subject.extension 0..0
* subject.reference 1..1
* subject.type 0..0
* subject.identifier 0..0
* subject.display 0..0
* focus 0..0
* encounter 0..0
* effective[x] 1..1
* effective[x] only dateTime
* effectiveDateTime obeys shc2-gc-date-only
* issued 0..0
* performer 0..0
* value[x] 1..1
* value[x] only Shc2GrowthChartQuantity
* valueQuantity.unit = "kg/m2" (exactly)
* valueQuantity.code = #kg/m2 (exactly)
* dataAbsentReason 0..0
* interpretation 0..0
* note 0..0
* bodySite 0..0
* method 0..0
* specimen 0..0
* device 0..0
* referenceRange 0..0
* hasMember 0..0
* derivedFrom 2..2
* derivedFrom only Reference(Shc2GrowthChartHeight or Shc2GrowthChartWeight)
* derivedFrom.extension 0..0
* derivedFrom.reference 1..1
* derivedFrom.type 0..0
* derivedFrom.identifier 0..0
* derivedFrom.display 0..0
* component 0..0

// ---------------------------------------------------------------------------
// Head Occipital-Frontal Circumference Observation (derived from FHIR R4 headcircum)
// ---------------------------------------------------------------------------
Invariant: shc2-gc-hc-code
Description: "Head circumference Observation must carry only LOINC 9843-4"
Severity: #error
Expression: "code.coding.where(system = 'http://loinc.org' and code = '9843-4').exists() and code.coding.count() = 1"

Invariant: shc2-gc-hc-bounds
Description: "Head circumference value must be 20.0..70.0 cm"
Severity: #error
Expression: "value.ofType(Quantity).value >= 20 and value.ofType(Quantity).value <= 70"

Profile: Shc2GrowthChartHeadCircumference
Parent: $R4-HEADCIRCUM
Id: shc2-growth-chart-head-circumference
Title: "SHC2 Growth Chart Closed Head Circumference"
Description: "Closed derivative of FHIR R4 headcircum carrying LOINC 9843-4 in cm (20.0..70.0 cm)."
* obeys shc2-gc-hc-code
* obeys shc2-gc-hc-bounds
* insert CloseDomainResource
* identifier 0..0
* basedOn 0..0
* partOf 0..0
* status = #final (exactly)
* category ^slicing.rules = #closed
* category 1..1
* category[VSCat] 1..1
* category[VSCat] only Shc2GrowthChartCodeableConcept
* code only Shc2GrowthChartCodeableConcept
* subject 1..1
* subject only Reference(Shc2GrowthChartPatient)
* subject.extension 0..0
* subject.reference 1..1
* subject.type 0..0
* subject.identifier 0..0
* subject.display 0..0
* focus 0..0
* encounter 0..0
* effective[x] 1..1
* effective[x] only dateTime
* effectiveDateTime obeys shc2-gc-date-only
* issued 0..0
* performer 0..2
* performer only Reference(Shc2GrowthChartPractitioner or Shc2GrowthChartOrganization)
* performer.extension 0..0
* performer.reference 1..1
* performer.type 0..0
* performer.identifier 0..0
* performer.display 0..0
* value[x] 1..1
* value[x] only Shc2GrowthChartQuantity
* valueQuantity.unit = "cm" (exactly)
* valueQuantity.code = #cm (exactly)
* dataAbsentReason 0..0
* interpretation 0..0
* note 0..1
* note only Shc2GrowthChartAnnotation
* bodySite 0..0
* method 0..0
* specimen 0..0
* device 0..0
* referenceRange 0..0
* hasMember 0..0
* derivedFrom 0..0
* component 0..0

// ---------------------------------------------------------------------------
// Radiographic Bone Age Observation
// ---------------------------------------------------------------------------
Invariant: shc2-gc-bone-age-code
Description: "Bone age Observation must carry only LOINC 85151-9"
Severity: #error
Expression: "code.coding.where(system = 'http://loinc.org' and code = '85151-9').exists() and code.coding.count() = 1"

Invariant: shc2-gc-bone-age-bounds
Description: "Bone age must be 0..240 mo"
Severity: #error
Expression: "value.ofType(Quantity).value >= 0 and value.ofType(Quantity).value <= 240"

Profile: Shc2GrowthChartBoneAge
Parent: Observation
Id: shc2-growth-chart-bone-age
Title: "SHC2 Growth Chart Closed Radiographic Bone Age"
Description: "Closed Observation for Greulich-Pyle radiographic skeletal bone age (LOINC 85151-9) in whole months (0..240 mo)."
* obeys shc2-gc-bone-age-code
* obeys shc2-gc-bone-age-bounds
* insert CloseDomainResource
* identifier 0..0
* basedOn 0..0
* partOf 0..0
* status = #final (exactly)
* category 1..1
* category only Shc2GrowthChartCodeableConcept
* category = $OBS-CAT#imaging
* code 1..1
* code only Shc2GrowthChartCodeableConcept
* code = $LOINC#85151-9
* subject 1..1
* subject only Reference(Shc2GrowthChartPatient)
* subject.extension 0..0
* subject.reference 1..1
* subject.type 0..0
* subject.identifier 0..0
* subject.display 0..0
* focus 0..0
* encounter 0..0
* effective[x] 1..1
* effective[x] only dateTime
* effectiveDateTime obeys shc2-gc-date-only
* issued 0..0
* performer 0..2
* performer only Reference(Shc2GrowthChartPractitioner or Shc2GrowthChartOrganization)
* performer.extension 0..0
* performer.reference 1..1
* performer.type 0..0
* performer.identifier 0..0
* performer.display 0..0
* value[x] 1..1
* value[x] only Shc2GrowthChartQuantity
* valueQuantity.unit = "mo" (exactly)
* valueQuantity.code = #mo (exactly)
* dataAbsentReason 0..0
* interpretation 0..0
* note 0..1
* note only Shc2GrowthChartAnnotation
* bodySite 0..0
* method 0..0
* specimen 0..0
* device 0..0
* referenceRange 0..0
* hasMember 0..0
* derivedFrom 0..0
* component 0..0
