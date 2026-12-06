// Pedigree graph, metadata, age, and familial variant Extension definitions
// for `genetic-pedigree` under https://lab.smarthealth.cards/StructureDefinition/pedigree-*.

// ---------------------------------------------------------------------------
// Group-level pedigree metadata extensions
// ---------------------------------------------------------------------------
Extension: PedigreeRecordedDate
Id: pedigree-recorded-date
Title: "Pedigree Recorded Date"
Description: "ISO calendar date (YYYY-MM-DD) when the family pedigree was recorded or updated."
* ^context[0].type = #element
* ^context[0].expression = "Group"
* value[x] 1..1
* value[x] only date

Extension: PedigreeProband
Id: pedigree-proband
Title: "Pedigree Proband Reference"
Description: "Reference to the index patient (proband) of the family pedigree."
* ^context[0].type = #element
* ^context[0].expression = "Group"
* value[x] 1..1
* value[x] only Reference(Shc2GeneticPedigreePatient)
* valueReference.extension 0..0
* valueReference.reference 1..1
* valueReference.type 0..0
* valueReference.identifier 0..0
* valueReference.display 0..0

Extension: PedigreeCounselor
Id: pedigree-counselor
Title: "Pedigree Genetic Counselor Reference"
Description: "Reference to the genetic counselor or clinician Practitioner who recorded the pedigree."
* ^context[0].type = #element
* ^context[0].expression = "Group"
* value[x] 1..1
* value[x] only Reference(Shc2GeneticPedigreePractitioner)
* valueReference.extension 0..0
* valueReference.reference 1..1
* valueReference.type 0..0
* valueReference.identifier 0..0
* valueReference.display 0..0

Extension: PedigreeIndication
Id: pedigree-indication
Title: "Pedigree Clinical Indication"
Description: "Clinical indication for the family health history and genetic pedigree assessment."
* ^context[0].type = #element
* ^context[0].expression = "Group"
* value[x] 1..1
* value[x] only string
* valueString ^maxLength = 240

Extension: PedigreeAncestryNotes
Id: pedigree-ancestry-notes
Title: "Pedigree Ancestry Notes"
Description: "Self-reported or clinically documented family ancestry background notes."
* ^context[0].type = #element
* ^context[0].expression = "Group"
* value[x] 1..1
* value[x] only string
* valueString ^maxLength = 240

// ---------------------------------------------------------------------------
// Member-level graph & identity extensions (Patient and FamilyMemberHistory)
// ---------------------------------------------------------------------------
Extension: PedigreeMemberIndex
Id: pedigree-member-index
Title: "Pedigree Member Index"
Description: "Zero-based integer index (0..47) of this individual in the pedigree adjacency graph; 0 is always the proband."
* ^context[0].type = #element
* ^context[0].expression = "Patient"
* ^context[1].type = #element
* ^context[1].expression = "FamilyMemberHistory"
* value[x] 1..1
* value[x] only integer
* valueInteger ^minValueInteger = 0
* valueInteger ^maxValueInteger = 47

Extension: PedigreeMotherIndex
Id: pedigree-mother-index
Title: "Pedigree Mother Index"
Description: "Zero-based pedigree member index (0..47) of this individual's biological or pedigree mother."
* ^context[0].type = #element
* ^context[0].expression = "Patient"
* ^context[1].type = #element
* ^context[1].expression = "FamilyMemberHistory"
* value[x] 1..1
* value[x] only integer
* valueInteger ^minValueInteger = 0
* valueInteger ^maxValueInteger = 47

Extension: PedigreeFatherIndex
Id: pedigree-father-index
Title: "Pedigree Father Index"
Description: "Zero-based pedigree member index (0..47) of this individual's biological or pedigree father."
* ^context[0].type = #element
* ^context[0].expression = "Patient"
* ^context[1].type = #element
* ^context[1].expression = "FamilyMemberHistory"
* value[x] 1..1
* value[x] only integer
* valueInteger ^minValueInteger = 0
* valueInteger ^maxValueInteger = 47

Extension: PedigreeAdopted
Id: pedigree-adopted
Title: "Pedigree Adopted Indicator"
Description: "True when the individual was adopted into the family."
* ^context[0].type = #element
* ^context[0].expression = "Patient"
* ^context[1].type = #element
* ^context[1].expression = "FamilyMemberHistory"
* value[x] 1..1
* value[x] only boolean

Extension: PedigreeTwinGroup
Id: pedigree-twin-group
Title: "Pedigree Twin Group Identifier"
Description: "Shared integer identifier (1..7) grouping twins or higher-order multiples."
* ^context[0].type = #element
* ^context[0].expression = "Patient"
* ^context[1].type = #element
* ^context[1].expression = "FamilyMemberHistory"
* value[x] 1..1
* value[x] only integer
* valueInteger ^minValueInteger = 1
* valueInteger ^maxValueInteger = 7

Extension: PedigreeMonozygotic
Id: pedigree-monozygotic
Title: "Pedigree Monozygotic Twin Indicator"
Description: "True when the individual belongs to a monozygotic (identical) twin group."
* ^context[0].type = #element
* ^context[0].expression = "Patient"
* ^context[1].type = #element
* ^context[1].expression = "FamilyMemberHistory"
* value[x] 1..1
* value[x] only boolean

Extension: PedigreeConsanguineousPartnerIndex
Id: pedigree-consanguineous-partner-index
Title: "Pedigree Consanguineous Partner Index"
Description: "Zero-based pedigree member index (0..47) of a consanguineous reproductive partner."
* ^context[0].type = #element
* ^context[0].expression = "Patient"
* ^context[1].type = #element
* ^context[1].expression = "FamilyMemberHistory"
* value[x] 1..1
* value[x] only integer
* valueInteger ^minValueInteger = 0
* valueInteger ^maxValueInteger = 47

Extension: PedigreeMemberId
Id: pedigree-member-id
Title: "Pedigree Chart Member Identifier"
Description: "Short unique pedigree chart symbol or identifier (e.g., P0, M1, IV-1)."
* ^context[0].type = #element
* ^context[0].expression = "Patient"
* ^context[1].type = #element
* ^context[1].expression = "FamilyMemberHistory"
* value[x] 1..1
* value[x] only string
* valueString ^maxLength = 16

Extension: PedigreeDisplayLabel
Id: pedigree-display-label
Title: "Pedigree Display Label"
Description: "Privacy-preserving display label for a pedigree node (e.g., Mother, Maternal Aunt 1)."
* ^context[0].type = #element
* ^context[0].expression = "Patient"
* ^context[1].type = #element
* ^context[1].expression = "FamilyMemberHistory"
* value[x] 1..1
* value[x] only string
* valueString ^maxLength = 64

Extension: PedigreeAgeYears
Id: pedigree-age-years
Title: "Pedigree Age in Years"
Description: "Recorded age in whole years (1..120 yr, UCUM 'a') carried on Patient or on FamilyMemberHistory alongside bornString without violating FHIR R4 fhs-1."
* ^context[0].type = #element
* ^context[0].expression = "Patient"
* ^context[1].type = #element
* ^context[1].expression = "FamilyMemberHistory"
* value[x] 1..1
* value[x] only Shc2GeneticPedigreeAgeQuantity

// ---------------------------------------------------------------------------
// FamilyMemberHistory-specific extensions
// ---------------------------------------------------------------------------
Extension: PedigreePersonFamily
Id: pedigree-person-family
Title: "Pedigree Relative Family Name"
Description: "Structured surname for a non-proband family member."
* ^context[0].type = #element
* ^context[0].expression = "FamilyMemberHistory"
* value[x] 1..1
* value[x] only string
* valueString ^maxLength = 64

Extension: PedigreePersonGiven
Id: pedigree-person-given
Title: "Pedigree Relative Given Name"
Description: "Structured given name for a non-proband family member (repeatable up to 4)."
* ^context[0].type = #element
* ^context[0].expression = "FamilyMemberHistory"
* value[x] 1..1
* value[x] only string
* valueString ^maxLength = 48

Extension: PedigreeDeceasedYear
Id: pedigree-deceased-year
Title: "Pedigree Deceased Calendar Year"
Description: "Exact 4-digit calendar year of death (1850..2100) paired with FamilyMemberHistory.deceasedAge."
* ^context[0].type = #element
* ^context[0].expression = "FamilyMemberHistory"
* value[x] 1..1
* value[x] only integer
* valueInteger ^minValueInteger = 1850
* valueInteger ^maxValueInteger = 2100

Extension: PedigreeGeneticVariant
Id: pedigree-genetic-variant
Title: "Pedigree Relative Genetic Variant Finding"
Description: "Structured familial genetic variant test result or carrier finding on FamilyMemberHistory."
* ^context[0].type = #element
* ^context[0].expression = "FamilyMemberHistory"
* extension ^slicing.discriminator.type = #value
* extension ^slicing.discriminator.path = "url"
* extension ^slicing.rules = #closed
* extension contains
    gene 1..1 and
    hgnc 0..1 and
    variant 0..1 and
    status 1..1
* extension[gene].value[x] 1..1
* extension[gene].value[x] only string
* extension[gene].valueString ^maxLength = 24
* extension[hgnc].value[x] 1..1
* extension[hgnc].value[x] only string
* extension[hgnc].valueString ^maxLength = 24
* extension[variant].value[x] 1..1
* extension[variant].value[x] only string
* extension[variant].valueString ^maxLength = 64
* extension[status].value[x] 1..1
* extension[status].value[x] only code or Shc2GeneticPedigreeCodeableConcept

// ---------------------------------------------------------------------------
// Condition-specific extension
// ---------------------------------------------------------------------------
Extension: PedigreeContributedToDeath
Id: pedigree-contributed-to-death
Title: "Pedigree Condition Contributed to Death"
Description: "True when a proband Condition contributed to the individual's death."
* ^context[0].type = #element
* ^context[0].expression = "Condition"
* value[x] 1..1
* value[x] only boolean
