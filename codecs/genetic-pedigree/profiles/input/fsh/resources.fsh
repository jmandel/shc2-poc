// Closed FHIR R4 resource profiles for `genetic-pedigree`.

// ---------------------------------------------------------------------------
// 1. Proband Patient
// ---------------------------------------------------------------------------
Invariant: shc2-ped-pat-idx-zero
Description: "Proband Patient must have pedigree-member-index = 0"
Severity: #error
Expression: "extension('https://lab.smarthealth.cards/StructureDefinition/pedigree-member-index').value = 0"

Profile: Shc2GeneticPedigreePatient
Parent: Patient
Id: shc2-genetic-pedigree-patient
Title: "SHC2 Genetic Pedigree Proband Patient"
Description: "Closed FHIR R4 Patient representing the proband (index 0) of a genetic pedigree."
* insert ClosePedDomainResourceWithExt
* obeys shc2-ped-pat-idx-zero
* extension ^slicing.discriminator.type = #value
* extension ^slicing.discriminator.path = "url"
* extension ^slicing.rules = #closed
* extension contains
    PedigreeMemberIndex named memberIndex 1..1 and
    PedigreeMotherIndex named motherIndex 0..1 and
    PedigreeFatherIndex named fatherIndex 0..1 and
    PedigreeAdopted named adopted 0..1 and
    PedigreeTwinGroup named twinGroup 0..1 and
    PedigreeMonozygotic named monozygotic 0..1 and
    PedigreeConsanguineousPartnerIndex named consanguineousPartnerIndex 0..1 and
    PedigreeMemberId named memberId 0..1 and
    PedigreeDisplayLabel named displayLabel 0..1 and
    PedigreeAgeYears named ageYears 0..1
* identifier 0..0
* active 0..0
* name 0..1
* name only Shc2GeneticPedigreeHumanName
* telecom 0..0
* gender 1..1
* birthDate 0..1
* deceased[x] 0..1
* deceased[x] only boolean or dateTime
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
// 2. Genetic Counselor Practitioner
// ---------------------------------------------------------------------------
Profile: Shc2GeneticPedigreePractitioner
Parent: Practitioner
Id: shc2-genetic-pedigree-practitioner
Title: "SHC2 Genetic Pedigree Counselor Practitioner"
Description: "Closed FHIR R4 Practitioner representing the genetic counselor or clinician."
* insert ClosePedDomainResource
* identifier 0..0
* active 0..0
* name 1..1
* name only Shc2GeneticPedigreePractitionerName
* telecom 0..0
* address 0..0
* gender 0..0
* birthDate 0..0
* photo 0..0
* qualification 0..0
* communication 0..0

// ---------------------------------------------------------------------------
// 3. Genetics Clinic Organization
// ---------------------------------------------------------------------------
Profile: Shc2GeneticPedigreeOrganization
Parent: Organization
Id: shc2-genetic-pedigree-organization
Title: "SHC2 Genetic Pedigree Clinic Organization"
Description: "Closed FHIR R4 Organization representing the genetics clinic or healthcare organization."
* insert ClosePedDomainResource
* identifier 0..0
* active 0..0
* type 0..0
* name 1..1
* name ^maxLength = 128
* alias 0..0
* telecom 0..0
* address 0..0
* partOf 0..0
* contact 0..0
* endpoint 0..0

// ---------------------------------------------------------------------------
// 4. Family Pedigree Group (references ONLY proband Patient in member[0]!)
// ---------------------------------------------------------------------------
Profile: Shc2GeneticPedigreeGroup
Parent: Group
Id: shc2-genetic-pedigree-group
Title: "SHC2 Genetic Pedigree Group"
Description: "Closed FHIR R4 Group carrying pedigree metadata (recordedDate, proband, optional counselor/indication/ancestry) and referencing ONLY the proband Patient in member[0]."
* insert ClosePedDomainResourceWithExt
* extension ^slicing.discriminator.type = #value
* extension ^slicing.discriminator.path = "url"
* extension ^slicing.rules = #closed
* extension contains
    PedigreeRecordedDate named recordedDate 0..1 and
    PedigreeProband named proband 1..1 and
    PedigreeCounselor named counselor 0..1 and
    PedigreeIndication named indication 0..1 and
    PedigreeAncestryNotes named ancestryNotes 0..1
* identifier 0..0
* active 0..0
* type 1..1
* type = #person (exactly)
* actual 1..1
* actual = true (exactly)
* code 0..0
* name 1..1
* name = "Family Pedigree" (exactly)
* quantity 1..1
* quantity ^minValueUnsignedInt = 1
* quantity ^maxValueUnsignedInt = 48
* managingEntity 0..1
* managingEntity only Reference(Shc2GeneticPedigreeOrganization or Shc2GeneticPedigreePractitioner)
* managingEntity.extension 0..0
* managingEntity.reference 1..1
* managingEntity.type 0..0
* managingEntity.identifier 0..0
* managingEntity.display 0..0
* characteristic 0..0
* member 1..1
* member.extension 0..0
* member.modifierExtension 0..0
* member.entity 1..1
* member.entity only Reference(Shc2GeneticPedigreePatient)
* member.entity.extension 0..0
* member.entity.reference 1..1
* member.entity.type 0..0
* member.entity.identifier 0..0
* member.entity.display 0..0
* member.period 0..0
* member.inactive 0..0

// ---------------------------------------------------------------------------
// 5. Proband Condition
// ---------------------------------------------------------------------------
Profile: Shc2GeneticPedigreeCondition
Parent: Condition
Id: shc2-genetic-pedigree-condition
Title: "SHC2 Genetic Pedigree Proband Condition"
Description: "Closed FHIR R4 Condition representing a recorded hereditary or medical condition on the proband."
* insert ClosePedDomainResourceWithExt
* extension ^slicing.discriminator.type = #value
* extension ^slicing.discriminator.path = "url"
* extension ^slicing.rules = #closed
* extension contains
    PedigreeContributedToDeath named contributedToDeath 0..1
* identifier 0..0
* clinicalStatus 1..1
* clinicalStatus only Shc2GeneticPedigreeCodeableConcept
* clinicalStatus from http://hl7.org/fhir/ValueSet/condition-clinical (required)
* verificationStatus 1..1
* verificationStatus only Shc2GeneticPedigreeCodeableConcept
* verificationStatus = $COND-VER#confirmed
* category 0..0
* severity 0..0
* code 1..1
* code only Shc2GeneticPedigreeCodeableConcept
* bodySite 0..0
* subject 1..1
* subject only Reference(Shc2GeneticPedigreePatient)
* subject.extension 0..0
* subject.reference 1..1
* subject.type 0..0
* subject.identifier 0..0
* subject.display 0..0
* encounter 0..0
* onset[x] 0..1
* onset[x] only Shc2GeneticPedigreeAge
* abatement[x] 0..0
* recordedDate 0..1
* recorder 0..0
* asserter 0..0
* stage 0..0
* evidence 0..0
* note 0..0

// ---------------------------------------------------------------------------
// 6. Proband Genetic Variant Observation (derived from Genomics Reporting 3.0.0 Variant)
// ---------------------------------------------------------------------------
Profile: Shc2GeneticPedigreeVariant
Parent: $GEN-Variant
Id: shc2-genetic-pedigree-variant
Title: "SHC2 Genetic Pedigree Proband Genetic Variant"
Description: "Closed FHIR R4 Observation (LOINC 69548-6) derived from HL7 Genomics Reporting 3.0.0 Variant representing a proband genetic variant finding."
* insert ClosePedDomainResourceWithExt
* extension[secondary-finding] 0..0
* extension[body-structure] 0..0
* extension 0..0
* identifier 0..0
* basedOn 0..0
* partOf 0..0
* status 1..1
* status = #final (exactly)
* category 2..2
* category only Shc2GeneticPedigreeCodeableConcept
* category ^slicing.rules = #closed
* category[labCategory] 1..1
* category[labCategory] only Shc2GeneticPedigreeCodeableConcept
* category[geCategory] 1..1
* category[geCategory] only Shc2GeneticPedigreeCodeableConcept
* code 1..1
* code only Shc2GeneticPedigreeCodeableConcept
* subject 1..1
* subject only Reference(Shc2GeneticPedigreePatient)
* subject.extension 0..0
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
* performer only Reference(Shc2GeneticPedigreePractitioner)
* performer.extension 0..0
* performer.reference 1..1
* performer.type 0..0
* performer.identifier 0..0
* performer.display 0..0
* value[x] 0..1
* value[x] only Shc2GeneticPedigreeCodeableConcept
* valueCodeableConcept only Shc2GeneticPedigreeCodeableConcept
* valueCodeableConcept from Shc2GeneticPedigreeVariantPresenceVS (required)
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
* component ^slicing.rules = #closed
* component[conclusion-string] 0..0
* component[cytogenetic-location] 0..0
* component[reference-sequence-assembly] 0..0
* component[chromosome-identifier] 0..0
* component[representative-coding-hgvs] 0..0
* component[genomic-hgvs] 0..0
* component[cytogenomic-nomenclature] 0..0
* component[genomic-ref-seq] 0..0
* component[representative-protein-ref-seq] 0..0
* component[representative-transcript-ref-seq] 0..0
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
* component[variant-inheritance-basis] 0..0
* component[representative-protein-hgvs] 0..0
* component[copy-number] 0..0
* component[variant-confidence-status] 0..0
* component[repeat-motif] 0..0
* component[repeat-number] 0..0
* component[gene-studied] 1..1
* component[gene-studied].extension 0..0
* component[gene-studied].modifierExtension 0..0
* component[gene-studied].code only Shc2GeneticPedigreeCodeableConcept
* component[gene-studied].value[x] 1..1
* component[gene-studied].value[x] only Shc2GeneticPedigreeCodeableConcept
* component[gene-studied].dataAbsentReason 0..0
* component[gene-studied].interpretation 0..0
* component[gene-studied].referenceRange 0..0
* component[variation-code] 0..1
* component[variation-code].extension 0..0
* component[variation-code].modifierExtension 0..0
* component[variation-code].code only Shc2GeneticPedigreeCodeableConcept
* component[variation-code].value[x] 1..1
* component[variation-code].value[x] only Shc2GeneticPedigreeCodeableConcept
* component[variation-code].dataAbsentReason 0..0
* component[variation-code].interpretation 0..0
* component[variation-code].referenceRange 0..0
* component contains clinicalSignificance 1..1
* component[clinicalSignificance].extension 0..0
* component[clinicalSignificance].modifierExtension 0..0
* component[clinicalSignificance].code only Shc2GeneticPedigreeCodeableConcept
* component[clinicalSignificance].code = $LOINC#53037-8
* component[clinicalSignificance].value[x] 1..1
* component[clinicalSignificance].value[x] only Shc2GeneticPedigreeCodeableConcept
* component[clinicalSignificance].dataAbsentReason 0..0
* component[clinicalSignificance].interpretation 0..0
* component[clinicalSignificance].referenceRange 0..0
* component 2..3

// ---------------------------------------------------------------------------
// 7. Non-proband Relative FamilyMemberHistory
// ---------------------------------------------------------------------------
Invariant: shc2-ped-fmh-idx-pos
Description: "Non-proband FamilyMemberHistory must have pedigree-member-index >= 1"
Severity: #error
Expression: "extension('https://lab.smarthealth.cards/StructureDefinition/pedigree-member-index').value >= 1"

Invariant: shc2-ped-fmh-age-ext-exclusive
Description: "pedigree-age-years on FamilyMemberHistory is only permitted alongside bornString (never alongside ageAge or deceasedAge/deceasedDate/deceasedBoolean=true)"
Severity: #error
Expression: "extension('https://lab.smarthealth.cards/StructureDefinition/pedigree-age-years').empty() or (born.exists() and age.empty() and (deceased.empty() or deceased = false))"

Invariant: shc2-ped-fmh-dec-year-requires-dec-age
Description: "pedigree-deceased-year extension is only permitted when deceasedAge is present"
Severity: #error
Expression: "extension('https://lab.smarthealth.cards/StructureDefinition/pedigree-deceased-year').empty() or deceased.ofType(Age).exists()"

Profile: Shc2GeneticPedigreeFamilyMemberHistory
Parent: FamilyMemberHistory
Id: shc2-genetic-pedigree-family-member-history
Title: "SHC2 Genetic Pedigree FamilyMemberHistory"
Description: "Closed FHIR R4 FamilyMemberHistory representing a non-proband relative in the pedigree graph (strictly obeying fhs-1 and excluding entered-in-error)."
* insert ClosePedDomainResourceWithExt
* obeys shc2-ped-fmh-idx-pos
* obeys shc2-ped-fmh-age-ext-exclusive
* obeys shc2-ped-fmh-dec-year-requires-dec-age
* extension ^slicing.discriminator.type = #value
* extension ^slicing.discriminator.path = "url"
* extension ^slicing.rules = #closed
* extension contains
    PedigreeMemberIndex named memberIndex 1..1 and
    PedigreeMotherIndex named motherIndex 0..1 and
    PedigreeFatherIndex named fatherIndex 0..1 and
    PedigreeAdopted named adopted 0..1 and
    PedigreeTwinGroup named twinGroup 0..1 and
    PedigreeMonozygotic named monozygotic 0..1 and
    PedigreeConsanguineousPartnerIndex named consanguineousPartnerIndex 0..1 and
    PedigreeMemberId named memberId 0..1 and
    PedigreeDisplayLabel named displayLabel 0..1 and
    PedigreePersonFamily named personFamily 0..1 and
    PedigreePersonGiven named personGiven 0..4 and
    PedigreeAgeYears named ageYears 0..1 and
    PedigreeDeceasedYear named deceasedYear 0..1 and
    PedigreeGeneticVariant named geneticVariant 0..4
* identifier 0..0
* instantiatesCanonical 0..0
* instantiatesUri 0..0
* status 1..1
* status from Shc2GeneticPedigreeFmhStatusVS (required)
* dataAbsentReason 0..0
* patient 1..1
* patient only Reference(Shc2GeneticPedigreePatient)
* patient.extension 0..0
* patient.reference 1..1
* patient.type 0..0
* patient.identifier 0..0
* patient.display 0..0
* date 0..1
* name 0..1
* name ^maxLength = 256
* relationship 1..1
* relationship only Shc2GeneticPedigreeCodeableConcept
* sex 1..1
* sex only Shc2GeneticPedigreeCodeableConcept
* sex from http://hl7.org/fhir/ValueSet/administrative-gender (required)
* born[x] 0..1
* born[x] only string
* age[x] 0..1
* age[x] only Shc2GeneticPedigreeAge
* estimatedAge 0..0
* deceased[x] 0..1
* deceased[x] only boolean or Shc2GeneticPedigreeAge or date
* reasonCode 0..0
* reasonReference 0..0
* note 0..4
* note only Shc2GeneticPedigreeAnnotation
* condition 0..8
* condition.extension 0..0
* condition.modifierExtension 0..0
* condition.code 1..1
* condition.code only Shc2GeneticPedigreeCodeableConcept
* condition.outcome 0..0
* condition.contributedToDeath 0..1
* condition.onset[x] 0..1
* condition.onset[x] only Shc2GeneticPedigreeAge
* condition.note 0..0
