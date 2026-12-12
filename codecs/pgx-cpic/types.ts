/**
 * Internal TypeScript types for the pgx-cpic Pack's Compose helpers and tests (from-bundle.ts, budget.ts,
 * test helpers). Not a published contract: cards made with this Pack carry plain FHIR R4 Bundles,
 * and the closed FHIR profiles in profiles/ define what those Bundles may hold.
 */

export interface Shc2PgxCpicCardContents {
  bundle: Shc2PgxCpicBundle;
  shlink?: ShlInput;
}

export interface Shc2PgxCpicBundle {
  resourceType: "Bundle";
  id?: FhirId;
  meta?: Shc2PgxCpicResourceMeta;
  type: "collection";
  entry: Shc2PgxCpicBundleEntry[];
}

export interface Shc2PgxCpicBundleEntry {
  fullUrl: string;
  resource: Shc2PgxCpicBundleResource;
}

export type Shc2PgxCpicBundleResource =
  | Shc2PgxCpicPatient
  | Shc2PgxCpicOrganization
  | Shc2PgxCpicGenomicReport
  | Shc2PgxCpicGenotype
  | Shc2PgxCpicPhenotype
  | Shc2PgxCpicTherapeuticImplication;

export interface Shc2PgxCpicPatient {
  resourceType: "Patient";
  id?: FhirId;
  meta?: Shc2PgxCpicResourceMeta;
  name?: [Shc2PgxCpicHumanName];
  birthDate?: PgxDate;
}

export interface Shc2PgxCpicOrganization {
  resourceType: "Organization";
  id?: FhirId;
  meta?: Shc2PgxCpicResourceMeta;
  name: string;
}

export interface Shc2PgxCpicGenomicReport {
  resourceType: "DiagnosticReport";
  id?: FhirId;
  meta?: Shc2PgxCpicResourceMeta;
  status: "final";
  category: [Shc2PgxCpicGeneticsCategory];
  code: Shc2PgxCpicGenomicReportCode;
  subject: Shc2PgxCpicReference;
  effectiveDateTime: PgxDate;
  performer?: [Shc2PgxCpicReference];
  result: Shc2PgxCpicReference[];
  conclusion?: string;
}

export interface Shc2PgxCpicGenotype {
  resourceType: "Observation";
  id?: FhirId;
  meta?: Shc2PgxCpicResourceMeta;
  status: "final";
  category: [Shc2PgxCpicObservationCategory, Shc2PgxCpicObservationCategory];
  code: Shc2PgxCpicGenotypeCode;
  subject: Shc2PgxCpicReference;
  effectiveDateTime: PgxDate;
  performer?: [Shc2PgxCpicReference];
  valueCodeableConcept: Shc2PgxCpicGenotypeValue;
  component: [Shc2PgxCpicGeneStudiedComponent];
}

export interface Shc2PgxCpicPhenotype {
  resourceType: "Observation";
  id?: FhirId;
  meta: Shc2PgxCpicDerivedMeta;
  status: "final";
  category: [Shc2PgxCpicObservationCategory, Shc2PgxCpicObservationCategory];
  code: Shc2PgxCpicPhenotypeCode;
  subject: Shc2PgxCpicReference;
  effectiveDateTime: PgxDate;
  performer?: [Shc2PgxCpicReference];
  valueCodeableConcept: Shc2PgxCpicPhenotypeValue;
  interpretation: [Shc2PgxCpicPhenotypeInterpretation];
  derivedFrom: [Shc2PgxCpicReference];
  component: [Shc2PgxCpicGeneStudiedComponent];
}

export interface Shc2PgxCpicTherapeuticImplication {
  resourceType: "Observation";
  id?: FhirId;
  meta: Shc2PgxCpicDerivedMeta;
  status: "final";
  category: [Shc2PgxCpicObservationCategory, Shc2PgxCpicObservationCategory];
  code: Shc2PgxCpicTherapeuticImplicationCode;
  subject: Shc2PgxCpicReference;
  effectiveDateTime: PgxDate;
  performer?: [Shc2PgxCpicReference];
  interpretation: [Shc2PgxCpicSeverityInterpretation];
  note: Shc2PgxCpicAnnotation[];
  derivedFrom: [Shc2PgxCpicReference];
  component: Shc2PgxCpicTherapeuticImplicationComponent[];
}

export interface Shc2PgxCpicResourceMeta {
  profile: string[];
}

export interface Shc2PgxCpicDerivedMeta {
  profile?: string[];
  tag: [Shc2PgxCpicProvenanceTag];
}

export interface Shc2PgxCpicProvenanceTag {
  system: "https://lab.smarthealth.cards/CodeSystem/codec-provenance";
  code: "codec-derived";
  display?: string;
}

export interface Shc2PgxCpicReference {
  reference: string;
}

export interface Shc2PgxCpicHumanName {
  family?: string;
  given?: string[];
}

export interface Shc2PgxCpicCoding {
  system?: string;
  code?: string;
  display?: string;
}

export interface Shc2PgxCpicCodeableConcept {
  coding?: Shc2PgxCpicCoding[];
  text?: string;
}

export interface Shc2PgxCpicAnnotation {
  text: string;
}

export interface Shc2PgxCpicGeneticsCategory {
  coding: [{ system: "http://terminology.hl7.org/CodeSystem/v2-0074"; code: "GE"; display?: "Genetics" }];
}

export type Shc2PgxCpicObservationCategory =
  | {
      coding: [{ system: "http://terminology.hl7.org/CodeSystem/observation-category"; code: "laboratory"; display?: "Laboratory" }];
    }
  | Shc2PgxCpicGeneticsCategory;

export interface Shc2PgxCpicGenomicReportCode {
  coding: [{ system: "http://loinc.org"; code: "51969-4"; display?: "Genetic analysis report" }];
  text?: "CPIC Pharmacogenomics Diplotype Panel";
}

export interface Shc2PgxCpicGenotypeCode {
  coding: [{ system: "http://loinc.org"; code: "84413-4"; display?: "Genotype display name" }];
}

export interface Shc2PgxCpicGenotypeValue {
  coding?: [{ system: "https://cpicpgx.org/diplotype"; code: string; display?: string }];
  text: string;
}

export interface Shc2PgxCpicGeneStudiedComponent {
  code: {
    coding: [{ system: "http://loinc.org"; code: "48018-6"; display?: "Gene studied [ID]" }];
  };
  valueCodeableConcept: Shc2PgxCpicCodeableConcept;
}

export interface Shc2PgxCpicPhenotypeCode {
  coding: [{ system: "http://loinc.org"; code: "53040-2"; display?: "Genetic variation's effect on drug metabolism" }];
}

export interface Shc2PgxCpicPhenotypeValue {
  coding: [{ system: "http://loinc.org"; code: PgxPhenotypeLoincCode; display?: string }];
  text: string;
}

export interface Shc2PgxCpicPhenotypeInterpretation {
  coding: [
    {
      system: "http://terminology.hl7.org/CodeSystem/v3-ObservationInterpretation";
      code: PgxPhenotypeInterpCode;
      display?: string;
    },
  ];
}

export interface Shc2PgxCpicTherapeuticImplicationCode {
  coding: [
    {
      system: "http://hl7.org/fhir/uv/genomics-reporting/CodeSystem/tbd-codes-cs";
      code: "therapeutic-implication";
      display?: "Therapeutic Implication";
    },
  ];
  text?: string;
}

export interface Shc2PgxCpicSeverityInterpretation {
  coding: [
    {
      system: "http://terminology.hl7.org/CodeSystem/v3-ObservationInterpretation";
      code: PgxSeverityInterpCode;
      display?: string;
    },
  ];
  text: PgxSeverity;
}

export type Shc2PgxCpicTherapeuticImplicationComponent =
  | Shc2PgxCpicPredictedImplicationComponent
  | Shc2PgxCpicMedicationAssessedComponent
  | Shc2PgxCpicConclusionStringComponent;

export interface Shc2PgxCpicPredictedImplicationComponent {
  code: {
    coding: [
      {
        system: "http://hl7.org/fhir/uv/genomics-reporting/CodeSystem/tbd-codes-cs";
        code: "therapeutic-implication";
        display?: "Therapeutic Implication";
      },
    ];
  };
  valueCodeableConcept: {
    coding: [{ system: "http://loinc.org"; code: PgxPhenotypeLoincCode; display?: string }];
    text: string;
  };
}

export interface Shc2PgxCpicMedicationAssessedComponent {
  code: {
    coding: [{ system: "http://loinc.org"; code: "51963-7"; display?: "Medication assessed [ID]" }];
  };
  valueCodeableConcept: {
    coding: [{ system: "http://www.nlm.nih.gov/research/umls/rxnorm"; code: string; display?: string }];
    text: string;
  };
}

export interface Shc2PgxCpicConclusionStringComponent {
  code: {
    coding: [
      {
        system: "http://hl7.org/fhir/uv/genomics-reporting/CodeSystem/tbd-codes-cs";
        code: "conclusion-string";
        display?: "Conclusion Text";
      },
    ];
  };
  valueString: string;
}

export interface ShlInput {
  url: string;
  key: string;
  exp?: number;
  flag?: string;
  label?: string;
  v?: 1;
}

export type FhirId = string;

export type PgxDate = string;

export type PgxPhenotypeLoincCode =
  | "LA25391-6"
  | "LA10317-8"
  | "LA9657-3"
  | "LA25390-8"
  | "LA10315-2"
  | "LA25393-2"
  | "LA25395-7"
  | "LA25394-0"
  | "LA25392-4"
  | "LA19542-2"
  | "LA19541-4"
  | "LA11884-6";

export type PgxPhenotypeInterpCode =
  | "N"
  | "A"
  | "H"
  | "NEG"
  | "POS"
  | "IND";

export type PgxSeverityInterpCode =
  | "AA"
  | "A";

export type PgxSeverity =
  | "high"
  | "moderate"
  | "low";

export type PgxGene =
  | "CYP2C19"
  | "CYP2D6"
  | "CYP2C9"
  | "VKORC1"
  | "SLCO1B1"
  | "DPYD"
  | "TPMT"
  | "NUDT15"
  | "UGT1A1"
  | "CYP3A5"
  | "HLA-B*57:01"
  | "HLA-B*58:01"
  | "HLA-B*15:02"
  | "G6PD";

export interface GeneSpec {
  index: number;
  gene: PgxGene;
  slug: string;
  hgncId: string;
  hgncSymbol: string;
  bits: number;
  escapeCode: number;
  diplotypes: readonly {
    diplotype: string;
    phenotype: string;
  }[];
}
