// Closed resource profiles for `pgx-cpic` Full FHIR Lockdown,
// derived directly from `hl7.fhir.uv.genomics-reporting#3.0.0` and FHIR R4 core.

// ---------------------------------------------------------------------------
// 1. Patient (`resource:0`, 1..1)
// ---------------------------------------------------------------------------
Profile: Shc2PgxCpicPatient
Parent: Patient
Id: shc2-pgx-cpic-patient
Title: "SHC2 PGx-CPIC Closed Patient"
Description: "Strictly closed FHIR R4 Patient for pgx-cpic carrying optional single HumanName (family/given) and optional YYYY-MM-DD birthDate."
* insert ClosePgxDomainResource
* identifier 0..0
* active 0..0
* name 0..1
* name only Shc2PgxCpicHumanName
* telecom 0..0
* gender 0..0
* birthDate 0..1
* birthDate obeys shc2-pgx-date-ymd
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
// 2. Performing Laboratory Organization (`resource:1`, 0..1)
// ---------------------------------------------------------------------------
Profile: Shc2PgxCpicOrganization
Parent: Organization
Id: shc2-pgx-cpic-organization
Title: "SHC2 PGx-CPIC Closed Laboratory Organization"
Description: "Strictly closed FHIR R4 Organization representing the performing clinical genomics laboratory."
* insert ClosePgxDomainResource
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
// 3. Genomic Report DiagnosticReport (1..1, derived from genomics-reporting#3.0.0 genomic-report)
// ---------------------------------------------------------------------------
Profile: Shc2PgxCpicGenomicReport
Parent: $GEN-Report
Id: shc2-pgx-cpic-genomic-report
Title: "SHC2 PGx-CPIC Closed Genomic Report"
Description: "Strictly closed FHIR R4 DiagnosticReport derived from hl7.fhir.uv.genomics-reporting#3.0.0 genomic-report (LOINC#51969-4)."
* insert ClosePgxDomainResourceNoExtClose
* extension[recommended-action] 0..0
* extension[genomic-risk-assessment] 0..0
* extension[coded-note] 0..0
* extension[supporting-info] 0..0
* extension[genomic-study] 0..0
* extension[hla-genotyping-results-allele-database] 0..0
* extension[hla-genotyping-results-glstring] 0..0
* extension[workflow-relatedArtifact] 0..0
* extension 0..0
* identifier 0..0
* basedOn 0..0
* status = #final (exactly)
* category 1..1
* category ^slicing.rules = #closed
* category[Genetics] 1..1
* category[Genetics].extension 0..0
* category[Genetics].text 0..0
* category[Genetics].coding only Shc2PgxCpicCoding
* code only Shc2PgxCpicCodeableConcept
* code.coding 1..1
* code.text 0..1
* code.text = "CPIC Pharmacogenomics Diplotype Panel" (exactly)
* subject 1..1
* subject only Reference(Shc2PgxCpicPatient)
* subject.extension 0..0
* subject.reference 1..1
* subject.type 0..0
* subject.identifier 0..0
* subject.display 0..0
* encounter 0..0
* effective[x] 1..1
* effective[x] only dateTime
* effectiveDateTime obeys shc2-pgx-date-ymd
* issued 0..0
* performer 0..1
* performer only Reference(Shc2PgxCpicOrganization)
* performer.extension 0..0
* performer.reference 1..1
* performer.type 0..0
* performer.identifier 0..0
* performer.display 0..0
* resultsInterpreter 0..0
* specimen 0..0
* result 1..*
* result ^slicing.rules = #closed
* result[diagnostic-implication] 0..0
* result[molecular-consequence] 0..0
* result[variant] 0..0
* result[sequence-phase-relation] 0..0
* result[haplotype] 0..0
* result[biomarker] 0..0
* result[genotype] 1..30
* result[genotype] only Reference(Shc2PgxCpicGenotype)
* result[genotype].extension 0..0
* result[genotype].reference 1..1
* result[genotype].type 0..0
* result[genotype].identifier 0..0
* result[genotype].display 0..0
* result[therapeutic-implication] 0..*
* result[therapeutic-implication] only Reference(Shc2PgxCpicTherapeuticImplication)
* result[therapeutic-implication].extension 0..0
* result[therapeutic-implication].reference 1..1
* result[therapeutic-implication].type 0..0
* result[therapeutic-implication].identifier 0..0
* result[therapeutic-implication].display 0..0
* result contains phenotype 0..30
* result[phenotype] only Reference(Shc2PgxCpicPhenotype)
* result[phenotype].extension 0..0
* result[phenotype].reference 1..1
* result[phenotype].type 0..0
* result[phenotype].identifier 0..0
* result[phenotype].display 0..0
* imagingStudy 0..0
* media 0..0
* conclusion 0..1
* conclusionCode 0..0
* presentedForm 0..0

// ---------------------------------------------------------------------------
// 4. Primary Genotype Observation (1..30, derived from genomics-reporting#3.0.0 genotype)
// ---------------------------------------------------------------------------
Profile: Shc2PgxCpicGenotype
Parent: $GEN-Genotype
Id: shc2-pgx-cpic-genotype
Title: "SHC2 PGx-CPIC Closed Genotype Observation"
Description: "Primary pharmacogene diplotype/genotype Observation derived from hl7.fhir.uv.genomics-reporting#3.0.0 genotype (LOINC#84413-4) with gene-studied component (LOINC#48018-6)."
* insert ClosePgxDomainResourceNoExtClose
* extension[secondary-finding] 0..0
* extension[body-structure] 0..0
* extension 0..0
* insert ClosePgxObsCommon
* code only Shc2PgxCpicCodeableConcept
* code.coding 1..1
* code.text 0..0
* value[x] 1..1
* value[x] only Shc2PgxCpicCodeableConcept
* valueCodeableConcept.coding 0..1
* valueCodeableConcept.text 1..1
* valueCodeableConcept.text ^maxLength = 64
* interpretation 0..0
* note 0..0
* derivedFrom[haplotype] 0..0
* derivedFrom[variant] 0..0
* derivedFrom[molecular-sequence] 0..0
* derivedFrom 0..0
* component[conclusion-string] 0..0
* component[cytogenetic-location] 0..0
* component[reference-sequence-assembly] 0..0
* component[chromosome-identifier] 0..0
* component[gene-studied] 1..1
* component 1..1
* component ^slicing.rules = #closed
* component[gene-studied].extension 0..0
* component[gene-studied].modifierExtension 0..0
* component[gene-studied].code only Shc2PgxCpicCodeableConcept
* component[gene-studied].code.coding 1..1
* component[gene-studied].code.text 0..0
* component[gene-studied].value[x] 1..1
* component[gene-studied].value[x] only Shc2PgxCpicCodeableConcept
* component[gene-studied].dataAbsentReason 0..0
* component[gene-studied].interpretation 0..0
* component[gene-studied].referenceRange 0..0

// ---------------------------------------------------------------------------
// 5. Codec-Derived Predicted Phenotype Observation (0..30, derived from genomics-reporting#3.0.0 finding)
// ---------------------------------------------------------------------------
Profile: Shc2PgxCpicPhenotype
Parent: $GEN-Finding
Id: shc2-pgx-cpic-phenotype
Title: "SHC2 PGx-CPIC Codec-Derived Predicted Phenotype Observation"
Description: "Deterministically synthesized CPIC predicted metabolizer/function phenotype Observation (LOINC#53040-2, tagged codec-derived) derived from a primary Shc2PgxCpicGenotype."
* insert ClosePgxDerivedDomainResourceNoExtClose
* extension[secondary-finding] 0..0
* extension[body-structure] 0..0
* extension 0..0
* insert ClosePgxObsCommon
* code only Shc2PgxCpicCodeableConcept
* code = $LOINC#53040-2
* code.coding 1..1
* code.text 0..0
* value[x] 1..1
* value[x] only Shc2PgxCpicCodeableConcept
* valueCodeableConcept from Shc2PgxCpicPhenotypeVS (required)
* valueCodeableConcept.coding 1..1
* valueCodeableConcept.text 1..1
* interpretation 1..1
* interpretation only Shc2PgxCpicCodeableConcept
* interpretation from Shc2PgxCpicPhenotypeInterpVS (required)
* interpretation.coding 1..1
* interpretation.text 0..0
* note 0..0
* derivedFrom 1..1
* derivedFrom only Reference(Shc2PgxCpicGenotype)
* derivedFrom.extension 0..0
* derivedFrom.reference 1..1
* derivedFrom.type 0..0
* derivedFrom.identifier 0..0
* derivedFrom.display 0..0
* component[conclusion-string] 0..0
* component[cytogenetic-location] 0..0
* component[reference-sequence-assembly] 0..0
* component[chromosome-identifier] 0..0
* component[gene-studied] 1..1
* component 1..1
* component ^slicing.rules = #closed
* component[gene-studied].extension 0..0
* component[gene-studied].modifierExtension 0..0
* component[gene-studied].code only Shc2PgxCpicCodeableConcept
* component[gene-studied].code.coding 1..1
* component[gene-studied].code.text 0..0
* component[gene-studied].value[x] 1..1
* component[gene-studied].value[x] only Shc2PgxCpicCodeableConcept
* component[gene-studied].dataAbsentReason 0..0
* component[gene-studied].interpretation 0..0
* component[gene-studied].referenceRange 0..0

// ---------------------------------------------------------------------------
// 6. Codec-Derived Therapeutic Implication Observation (0..*, derived from genomics-reporting#3.0.0 therapeutic-implication)
// ---------------------------------------------------------------------------
Profile: Shc2PgxCpicTherapeuticImplication
Parent: $GEN-TherapeuticImplication
Id: shc2-pgx-cpic-therapeutic-implication
Title: "SHC2 PGx-CPIC Codec-Derived Therapeutic Implication Observation"
Description: "Deterministically synthesized CPIC drug-gene therapeutic implication Observation derived from hl7.fhir.uv.genomics-reporting#3.0.0 therapeutic-implication (tagged codec-derived)."
* insert ClosePgxDerivedDomainResourceNoExtClose
* extension[secondary-finding] 0..0
* extension[body-structure] 0..0
* extension[workflow-relatedArtifact] 0..0
* extension 0..0
* insert ClosePgxObsCommon
* code only Shc2PgxCpicCodeableConcept
* code.coding 1..1
* code.text 0..1
* interpretation 1..1
* interpretation only Shc2PgxCpicCodeableConcept
* interpretation from Shc2PgxCpicSeverityInterpVS (required)
* interpretation.coding 1..1
* interpretation.text 1..1
* note 1..2
* note only Shc2PgxCpicAnnotation
* derivedFrom[variant] 0..0
* derivedFrom[haplotype] 0..0
* derivedFrom[biomarker] 0..0
* derivedFrom[genotype] 1..1
* derivedFrom 1..1
* derivedFrom ^slicing.rules = #closed
* derivedFrom[genotype] only Reference(Shc2PgxCpicGenotype)
* derivedFrom[genotype].extension 0..0
* derivedFrom[genotype].reference 1..1
* derivedFrom[genotype].type 0..0
* derivedFrom[genotype].identifier 0..0
* derivedFrom[genotype].display 0..0
* component[evidence-level] 0..0
* component[clinical-significance] 0..0
* component[phenotypic-treatment-context] 0..0
* component[therapy-assessed] 0..0
* component[therapeutic-implication] 1..1
* component[medication-assessed] 1..1
* component[conclusion-string] 1..1
* component 3..3
* component ^slicing.rules = #closed
* component[therapeutic-implication].extension[workflow-relatedArtifactComponent] 0..0
* component[therapeutic-implication].extension 0..0
* component[therapeutic-implication].modifierExtension 0..0
* component[therapeutic-implication].code only Shc2PgxCpicCodeableConcept
* component[therapeutic-implication].code.coding 1..1
* component[therapeutic-implication].code.text 0..0
* component[therapeutic-implication].value[x] 1..1
* component[therapeutic-implication].value[x] only Shc2PgxCpicCodeableConcept
* component[therapeutic-implication].valueCodeableConcept.coding 1..1
* component[therapeutic-implication].valueCodeableConcept.text 1..1
* component[therapeutic-implication].dataAbsentReason 0..0
* component[therapeutic-implication].interpretation 0..0
* component[therapeutic-implication].referenceRange 0..0
* component[medication-assessed].extension[workflow-relatedArtifactComponent] 0..0
* component[medication-assessed].extension[medication-assessed-reference] 0..0
* component[medication-assessed].extension 0..0
* component[medication-assessed].modifierExtension 0..0
* component[medication-assessed].code only Shc2PgxCpicCodeableConcept
* component[medication-assessed].code.coding 1..1
* component[medication-assessed].code.text 0..0
* component[medication-assessed].value[x] 1..1
* component[medication-assessed].value[x] only Shc2PgxCpicCodeableConcept
* component[medication-assessed].valueCodeableConcept.coding 1..1
* component[medication-assessed].valueCodeableConcept.coding.system = $RXNORM (exactly)
* component[medication-assessed].valueCodeableConcept.text 1..1
* component[medication-assessed].dataAbsentReason 0..0
* component[medication-assessed].interpretation 0..0
* component[medication-assessed].referenceRange 0..0
* component[conclusion-string].extension 0..0
* component[conclusion-string].modifierExtension 0..0
* component[conclusion-string].code only Shc2PgxCpicCodeableConcept
* component[conclusion-string].code.coding 1..1
* component[conclusion-string].code.text 0..0
* component[conclusion-string].value[x] 1..1
* component[conclusion-string].value[x] only string
* component[conclusion-string].dataAbsentReason 0..0
* component[conclusion-string].interpretation 0..0
* component[conclusion-string].referenceRange 0..0
