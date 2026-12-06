// Closed resource profiles for `dental-chart`:
// Patient, Practitioner, PerioSummary (codec-derived), ToothStatus, Perio, Caries, Restoration.

// ---------------------------------------------------------------------------
// Patient
// ---------------------------------------------------------------------------
Invariant: shc2-dc-pat-name-nonempty
Description: "Patient HumanName must carry family and/or given (text not permitted)"
Severity: #error
Expression: "family.exists() or given.exists()"

Profile: Shc2DentalChartPatient
Parent: Patient
Id: shc2-dental-chart-patient
Title: "SHC2 Dental Chart Closed Patient"
Description: "Closed Patient profile carrying only optional active=true, optional name (family/given), and optional birthDate."
* insert CloseDomainResource
* identifier 0..0
* active 0..1
* active = true (exactly)
* name 0..1
* name obeys shc2-dc-pat-name-nonempty
* name.extension 0..0
* name.use 0..0
* name.text 0..0
* name.family 0..1
* name.family ^maxLength = 64
* name.given 0..4
* name.given ^maxLength = 48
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
// Practitioner
// ---------------------------------------------------------------------------
Profile: Shc2DentalChartPractitioner
Parent: Practitioner
Id: shc2-dental-chart-practitioner
Title: "SHC2 Dental Chart Closed Practitioner"
Description: "Closed Practitioner profile carrying only the examining clinician display name in name[0].text."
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
// Shared closed Observation boilerplate
// ---------------------------------------------------------------------------
RuleSet: CloseDentalObsBase
* identifier 0..0
* basedOn 0..0
* partOf 0..0
* status = #final (exactly)
* category 1..1
* category only Shc2DentalChartCodeableConcept
* category.coding 1..1
* category.text 0..0
* category = $OBS-CAT#exam
* subject 1..1
* subject only Reference(Shc2DentalChartPatient)
* insert CloseReference(subject)
* focus 0..0
* encounter 0..0
* effective[x] 1..1
* effective[x] only dateTime
* issued 0..0
* performer 0..1
* performer only Reference(Shc2DentalChartPractitioner)
* insert CloseReference(performer)
* dataAbsentReason 0..0
* interpretation 0..0
* method 0..0
* specimen 0..0
* device 0..0
* referenceRange 0..0
* hasMember 0..0
* derivedFrom 0..0

// ---------------------------------------------------------------------------
// 1. Derived Periodontal Examination Summary (`perio-summary`)
// ---------------------------------------------------------------------------
RuleSet: PerioSummaryQtySlice(slice, codeVal, unitVal)
* component[{slice}].code only Shc2DentalChartCodeableConcept
* component[{slice}].code.coding 1..1
* component[{slice}].code.text 0..0
* component[{slice}].code = $DENTAL-CS#{codeVal}
* component[{slice}].value[x] 1..1
* component[{slice}].value[x] only Shc2DentalChartQuantity
* component[{slice}].valueQuantity.code = #{unitVal} (exactly)
* component[{slice}].valueQuantity.unit = "{unitVal}" (exactly)

Profile: Shc2DentalChartPerioSummary
Parent: Observation
Id: shc2-dental-chart-perio-summary
Title: "SHC2 Dental Chart Derived Periodontal Summary"
Description: "Closed Observation carrying 9 deterministic codec-derived whole-chart periodontal/caries summary metrics and optional clinical summary note."
* insert CloseDerivedDomainResource
* insert CloseDentalObsBase
* code 1..1
* code only Shc2DentalChartCodeableConcept
* code.coding 1..1
* code = $DENTAL-CS#perio-summary
* value[x] 0..0
* note 0..1
* note only Shc2DentalChartAnnotation
* bodySite 0..0
* component 9..9
* component.extension 0..0
* component.dataAbsentReason 0..0
* component.interpretation 0..0
* component.referenceRange 0..0
* component ^slicing.discriminator.type = #pattern
* component ^slicing.discriminator.path = "code"
* component ^slicing.rules = #closed
* component ^slicing.ordered = false
* component contains
    teethPresent 1..1 and
    teethMissing 1..1 and
    teethImplants 1..1 and
    sitesProbed 1..1 and
    bopPercent 1..1 and
    sitesGe4mm 1..1 and
    sitesGe6mm 1..1 and
    maxProbingDepth 1..1 and
    activeCariesTeeth 1..1
* insert PerioSummaryQtySlice(teethPresent, teeth-present, {teeth})
* insert PerioSummaryQtySlice(teethMissing, teeth-missing, {teeth})
* insert PerioSummaryQtySlice(teethImplants, teeth-implants, {teeth})
* insert PerioSummaryQtySlice(sitesProbed, sites-probed, {sites})
* insert PerioSummaryQtySlice(bopPercent, bop-percent, %)
* insert PerioSummaryQtySlice(sitesGe4mm, sites-ge-4mm, {sites})
* insert PerioSummaryQtySlice(sitesGe6mm, sites-ge-6mm, {sites})
* insert PerioSummaryQtySlice(maxProbingDepth, max-probing-depth, mm)
* insert PerioSummaryQtySlice(activeCariesTeeth, active-caries-teeth, {teeth})

// ---------------------------------------------------------------------------
// 2. Tooth Status Observation (`tooth-<N>`)
// ---------------------------------------------------------------------------
Profile: Shc2DentalChartToothStatusObs
Parent: Observation
Id: shc2-dental-chart-tooth-status
Title: "SHC2 Dental Chart Tooth Status Observation"
Description: "Closed Observation recording the structural status of one permanent adult tooth (built-in dental-chart status or lossless custom CodeableConcept escape)."
* insert CloseDomainResource
* insert CloseDentalObsBase
* code 1..1
* code only Shc2DentalChartCodeableConcept
* code.coding 1..1
* code = $DENTAL-CS#tooth-status
* bodySite 1..1
* bodySite only Shc2DentalChartToothBodySite
* value[x] 1..1
* value[x] only Shc2DentalChartCodeableConcept
* note 0..0
* component 0..0

// ---------------------------------------------------------------------------
// 3. Periodontal Examination Observation (`perio-<N>`)
// ---------------------------------------------------------------------------
RuleSet: PerioSiteMmSlice(slice, codeVal)
* component[{slice}].code only Shc2DentalChartCodeableConcept
* component[{slice}].code.coding 1..1
* component[{slice}].code.text 0..0
* component[{slice}].code = $DENTAL-CS#{codeVal}
* component[{slice}].value[x] 1..1
* component[{slice}].value[x] only Shc2DentalChartQuantity
* component[{slice}].valueQuantity.code = #mm (exactly)
* component[{slice}].valueQuantity.unit = "mm" (exactly)

RuleSet: PerioSiteBopSlice(slice, codeVal)
* component[{slice}].code only Shc2DentalChartCodeableConcept
* component[{slice}].code.coding 1..1
* component[{slice}].code.text 0..0
* component[{slice}].code = $DENTAL-CS#{codeVal}
* component[{slice}].value[x] 1..1
* component[{slice}].value[x] only boolean

RuleSet: PerioGradeSlice(slice, codeVal)
* component[{slice}].code only Shc2DentalChartCodeableConcept
* component[{slice}].code.coding 1..1
* component[{slice}].code.text 0..0
* component[{slice}].code = $DENTAL-CS#{codeVal}
* component[{slice}].value[x] 1..1
* component[{slice}].value[x] only integer

Invariant: shc2-dc-perio-six-sites
Description: "Probing depths, gingival margins, and BOP must each supply either 0 or all 6 sites (MB, B, DB, ML, L, DL)"
Severity: #error
Expression: "(component.where(code.coding.code.startsWith('probing-')).count() = 0 or component.where(code.coding.code.startsWith('probing-')).count() = 6) and (component.where(code.coding.code.startsWith('margin-')).count() = 0 or component.where(code.coding.code.startsWith('margin-')).count() = 6) and (component.where(code.coding.code.startsWith('bop-')).count() = 0 or component.where(code.coding.code.startsWith('bop-')).count() = 6)"

Invariant: shc2-dc-perio-bounds
Description: "Probing depths must be 0..15 mm, gingival margins -10..10 mm, and mobility/furcation 0..3"
Severity: #error
Expression: "component.where(code.coding.code.startsWith('probing-')).value.ofType(Quantity).value.all($this >= 0 and $this <= 15) and component.where(code.coding.code.startsWith('margin-')).value.ofType(Quantity).value.all(($this + 10) >= 0 and $this <= 10) and component.where(code.coding.code = 'mobility' or code.coding.code = 'furcation').value.ofType(integer).all($this >= 0 and $this <= 3)"

Profile: Shc2DentalChartPerioObs
Parent: Observation
Id: shc2-dental-chart-perio
Title: "SHC2 Dental Chart Periodontal Examination Observation"
Description: "Closed Observation (SNOMED CT 286546002 Depth of periodontal pocket) carrying complete 6-site probing depths, gingival margins, bleeding on probing, mobility, and/or furcation grade for one tooth."
* obeys shc2-dc-perio-six-sites
* obeys shc2-dc-perio-bounds
* insert CloseDomainResource
* insert CloseDentalObsBase
* code 1..1
* code only Shc2DentalChartCodeableConcept
* code.coding 1..1
* code = $SNOMED#286546002
* bodySite 1..1
* bodySite only Shc2DentalChartToothBodySite
* value[x] 0..0
* note 0..0
* component 1..20
* component.extension 0..0
* component.dataAbsentReason 0..0
* component.interpretation 0..0
* component.referenceRange 0..0
* component ^slicing.discriminator.type = #pattern
* component ^slicing.discriminator.path = "code"
* component ^slicing.rules = #closed
* component ^slicing.ordered = false
* component contains
    probingMB 0..1 and
    probingB 0..1 and
    probingDB 0..1 and
    probingML 0..1 and
    probingL 0..1 and
    probingDL 0..1 and
    marginMB 0..1 and
    marginB 0..1 and
    marginDB 0..1 and
    marginML 0..1 and
    marginL 0..1 and
    marginDL 0..1 and
    bopMB 0..1 and
    bopB 0..1 and
    bopDB 0..1 and
    bopML 0..1 and
    bopL 0..1 and
    bopDL 0..1 and
    mobility 0..1 and
    furcation 0..1
* insert PerioSiteMmSlice(probingMB, probing-MB)
* insert PerioSiteMmSlice(probingB, probing-B)
* insert PerioSiteMmSlice(probingDB, probing-DB)
* insert PerioSiteMmSlice(probingML, probing-ML)
* insert PerioSiteMmSlice(probingL, probing-L)
* insert PerioSiteMmSlice(probingDL, probing-DL)
* insert PerioSiteMmSlice(marginMB, margin-MB)
* insert PerioSiteMmSlice(marginB, margin-B)
* insert PerioSiteMmSlice(marginDB, margin-DB)
* insert PerioSiteMmSlice(marginML, margin-ML)
* insert PerioSiteMmSlice(marginL, margin-L)
* insert PerioSiteMmSlice(marginDL, margin-DL)
* insert PerioSiteBopSlice(bopMB, bop-MB)
* insert PerioSiteBopSlice(bopB, bop-B)
* insert PerioSiteBopSlice(bopDB, bop-DB)
* insert PerioSiteBopSlice(bopML, bop-ML)
* insert PerioSiteBopSlice(bopL, bop-L)
* insert PerioSiteBopSlice(bopDL, bop-DL)
* insert PerioGradeSlice(mobility, mobility)
* insert PerioGradeSlice(furcation, furcation)

// ---------------------------------------------------------------------------
// 4. Active Dental Caries Observation (`caries-<N>`)
// ---------------------------------------------------------------------------
Invariant: shc2-dc-caries-no-full-tooth
Description: "Active caries valueCodeableConcept must not use full-tooth sentinel"
Severity: #error
Expression: "value.ofType(CodeableConcept).coding.where(system = 'https://lab.smarthealth.cards/CodeSystem/dental-chart' and code = 'full-tooth').empty()"

Profile: Shc2DentalChartCariesObs
Parent: Observation
Id: shc2-dental-chart-caries
Title: "SHC2 Dental Chart Active Dental Caries Observation"
Description: "Closed Observation (SNOMED CT 80967001 Dental caries) recording active carious surfaces on one tooth."
* obeys shc2-dc-caries-no-full-tooth
* insert CloseDomainResource
* insert CloseDentalObsBase
* code 1..1
* code only Shc2DentalChartCodeableConcept
* code.coding 1..1
* code = $SNOMED#80967001
* bodySite 1..1
* bodySite only Shc2DentalChartToothBodySite
* value[x] 1..1
* value[x] only Shc2DentalChartSurfaceCC
* note 0..0
* component 0..0

// ---------------------------------------------------------------------------
// 5. Restoration / Prosthesis / Endodontic Observation (`restoration-<N>-<idx>`)
// ---------------------------------------------------------------------------
Invariant: shc2-dc-restoration-code
Description: "Restoration Observation.code must be a dental-chart#restoration-* code or a custom restorative CodeableConcept (excluding perio-summary, tooth-status, SNOMED 286546002, and SNOMED 80967001)"
Severity: #error
Expression: "code.coding.where(system = 'https://lab.smarthealth.cards/CodeSystem/dental-chart' and code.startsWith('restoration-').not()).empty() and code.coding.where(system = 'http://snomed.info/sct' and (code = '286546002' or code = '80967001')).empty()"

Profile: Shc2DentalChartRestorationObs
Parent: Observation
Id: shc2-dental-chart-restoration
Title: "SHC2 Dental Chart Restoration Observation"
Description: "Closed Observation recording an existing dental restoration, crown, pontic, veneer, sealant, root canal therapy, or custom restorative CodeableConcept on one tooth."
* obeys shc2-dc-restoration-code
* insert CloseDomainResource
* insert CloseDentalObsBase
* code 1..1
* code only Shc2DentalChartCodeableConcept
* bodySite 1..1
* bodySite only Shc2DentalChartToothBodySite
* value[x] 1..1
* value[x] only Shc2DentalChartSurfaceCC
* note 0..0
* component 0..0
