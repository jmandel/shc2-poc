/**
 * Internal TypeScript types for the genetic-pedigree Pack's Compose helpers and tests (from-bundle.ts, budget.ts,
 * test helpers). Not a published contract: cards made with this Pack carry plain FHIR R4 Bundles,
 * and the closed FHIR profiles in profiles/ define what those Bundles may hold.
 */

export interface Shc2GeneticPedigreeCardContents {
  bundle: Shc2GeneticPedigreeBundle;
  shlink?: ShlInput;
}

export interface Shc2GeneticPedigreeBundle {
  resourceType: "Bundle";
  id?: FhirId;
  meta?: Shc2GeneticPedigreeResourceMeta;
  identifier?: Shc2GeneticPedigreeIdentifier;
  type: "collection";
  timestamp?: FhirInstant;
  entry: Shc2GeneticPedigreeBundleEntry[];
}

export interface Shc2GeneticPedigreeBundleEntry {
  fullUrl: string;
  resource: Shc2GeneticPedigreeBundleResource;
}

export type Shc2GeneticPedigreeBundleResource =
  | Shc2GeneticPedigreePatient
  | Shc2GeneticPedigreePractitioner
  | Shc2GeneticPedigreeOrganization
  | Shc2GeneticPedigreeGroup
  | Shc2GeneticPedigreeCondition
  | Shc2GeneticPedigreeVariant
  | Shc2GeneticPedigreeFamilyMemberHistory;

export interface Shc2GeneticPedigreePatient {
  resourceType: "Patient";
  id?: FhirId;
  meta?: Shc2GeneticPedigreeResourceMeta;
  extension: Shc2GeneticPedigreePatientExtension[];
  name?: [Shc2GeneticPedigreeHumanName];
  gender: AdministrativeGender;
  birthDate?: YearString;
  deceasedBoolean?: boolean;
  deceasedDateTime?: YearString;
}

export interface Shc2GeneticPedigreePractitioner {
  resourceType: "Practitioner";
  id?: FhirId;
  meta?: Shc2GeneticPedigreeResourceMeta;
  name: [Shc2GeneticPedigreePractitionerName];
}

export interface Shc2GeneticPedigreeOrganization {
  resourceType: "Organization";
  id?: FhirId;
  meta?: Shc2GeneticPedigreeResourceMeta;
  name: string;
}

export interface Shc2GeneticPedigreeGroup {
  resourceType: "Group";
  id?: FhirId;
  meta?: Shc2GeneticPedigreeResourceMeta;
  extension: Shc2GeneticPedigreeGroupExtension[];
  type: "person";
  actual: true;
  name: "Family Pedigree";
  quantity: number;
  managingEntity?: Shc2GeneticPedigreeReference;
  member: [Shc2GeneticPedigreeGroupMember];
}

export interface Shc2GeneticPedigreeGroupMember {
  entity: Shc2GeneticPedigreeReference;
}

export interface Shc2GeneticPedigreeCondition {
  resourceType: "Condition";
  id?: FhirId;
  meta?: Shc2GeneticPedigreeResourceMeta;
  extension?: [Shc2GeneticPedigreeContributedToDeathExtension];
  clinicalStatus: Shc2GeneticPedigreeCodeableConcept;
  verificationStatus: Shc2GeneticPedigreeCodeableConcept;
  code: Shc2GeneticPedigreeCodeableConcept;
  subject: Shc2GeneticPedigreeReference;
  onsetAge?: Shc2GeneticPedigreeAge;
  recordedDate?: IsoDate;
}

export interface Shc2GeneticPedigreeVariant {
  resourceType: "Observation";
  id?: FhirId;
  meta?: Shc2GeneticPedigreeResourceMeta;
  status: "final";
  category: [Shc2GeneticPedigreeCodeableConcept, Shc2GeneticPedigreeCodeableConcept];
  code: Shc2GeneticPedigreeCodeableConcept;
  subject: Shc2GeneticPedigreeReference;
  effectiveDateTime?: IsoDate;
  performer?: [Shc2GeneticPedigreeReference];
  valueCodeableConcept?: Shc2GeneticPedigreeCodeableConcept;
  component: Shc2GeneticPedigreeVariantComponent[];
}

export interface Shc2GeneticPedigreeVariantComponent {
  code: Shc2GeneticPedigreeCodeableConcept;
  valueCodeableConcept: Shc2GeneticPedigreeCodeableConcept;
}

export interface Shc2GeneticPedigreeFamilyMemberHistory {
  resourceType: "FamilyMemberHistory";
  id?: FhirId;
  meta?: Shc2GeneticPedigreeResourceMeta;
  extension: Shc2GeneticPedigreeFmhExtension[];
  status: FamilyHistoryStatus;
  patient: Shc2GeneticPedigreeReference;
  date?: IsoDate;
  name?: string;
  relationship: Shc2GeneticPedigreeCodeableConcept;
  sex: Shc2GeneticPedigreeCodeableConcept;
  bornString?: YearString;
  ageAge?: Shc2GeneticPedigreeAge;
  deceasedBoolean?: boolean;
  deceasedAge?: Shc2GeneticPedigreeAge;
  deceasedDate?: YearString;
  note?: Shc2GeneticPedigreeAnnotation[];
  condition?: Shc2GeneticPedigreeFmhCondition[];
}

export interface Shc2GeneticPedigreeFmhCondition {
  code: Shc2GeneticPedigreeCodeableConcept;
  contributedToDeath?: boolean;
  onsetAge?: Shc2GeneticPedigreeAge;
}

export type Shc2GeneticPedigreeGroupExtension =
  | {
      url: "https://lab.smarthealth.cards/StructureDefinition/pedigree-recorded-date";
      valueDate: IsoDate;
    }
  | {
      url: "https://lab.smarthealth.cards/StructureDefinition/pedigree-proband";
      valueReference: Shc2GeneticPedigreeReference;
    }
  | {
      url: "https://lab.smarthealth.cards/StructureDefinition/pedigree-counselor";
      valueReference: Shc2GeneticPedigreeReference;
    }
  | {
      url: "https://lab.smarthealth.cards/StructureDefinition/pedigree-indication";
      valueString: string;
    }
  | {
      url: "https://lab.smarthealth.cards/StructureDefinition/pedigree-ancestry-notes";
      valueString: string;
    };

export type Shc2GeneticPedigreePatientExtension =
  | {
      url: "https://lab.smarthealth.cards/StructureDefinition/pedigree-member-index";
      valueInteger: number;
    }
  | {
      url: "https://lab.smarthealth.cards/StructureDefinition/pedigree-mother-index";
      valueInteger: number;
    }
  | {
      url: "https://lab.smarthealth.cards/StructureDefinition/pedigree-father-index";
      valueInteger: number;
    }
  | {
      url: "https://lab.smarthealth.cards/StructureDefinition/pedigree-adopted";
      valueBoolean: boolean;
    }
  | {
      url: "https://lab.smarthealth.cards/StructureDefinition/pedigree-twin-group";
      valueInteger: number;
    }
  | {
      url: "https://lab.smarthealth.cards/StructureDefinition/pedigree-monozygotic";
      valueBoolean: boolean;
    }
  | {
      url: "https://lab.smarthealth.cards/StructureDefinition/pedigree-consanguineous-partner-index";
      valueInteger: number;
    }
  | {
      url: "https://lab.smarthealth.cards/StructureDefinition/pedigree-member-id";
      valueString: string;
    }
  | {
      url: "https://lab.smarthealth.cards/StructureDefinition/pedigree-display-label";
      valueString: string;
    }
  | {
      url: "https://lab.smarthealth.cards/StructureDefinition/pedigree-age-years";
      valueQuantity: Shc2GeneticPedigreeAge;
    };

export type Shc2GeneticPedigreeFmhExtension =
  | Shc2GeneticPedigreePatientExtension
  | {
      url: "https://lab.smarthealth.cards/StructureDefinition/pedigree-person-family";
      valueString: string;
    }
  | {
      url: "https://lab.smarthealth.cards/StructureDefinition/pedigree-person-given";
      valueString: string;
    }
  | {
      url: "https://lab.smarthealth.cards/StructureDefinition/pedigree-deceased-year";
      valueInteger: number;
    }
  | Shc2GeneticPedigreeGeneticVariantExtension;

export interface Shc2GeneticPedigreeGeneticVariantExtension {
  url: "https://lab.smarthealth.cards/StructureDefinition/pedigree-genetic-variant";
  extension: Shc2GeneticPedigreeVariantSubExtension[];
}

export type Shc2GeneticPedigreeVariantSubExtension =
  | {
      url: "gene";
      valueString: string;
    }
  | {
      url: "hgnc";
      valueString: string;
    }
  | {
      url: "variant";
      valueString: string;
    }
  | {
      url: "status";
      valueCode: VariantStatusCode;
    }
  | {
      url: "status";
      valueCodeableConcept: Shc2GeneticPedigreeCodeableConcept;
    };

export interface Shc2GeneticPedigreeContributedToDeathExtension {
  url: "https://lab.smarthealth.cards/StructureDefinition/pedigree-contributed-to-death";
  valueBoolean: boolean;
}

export interface Shc2GeneticPedigreeResourceMeta {
  profile: string[];
}

export interface Shc2GeneticPedigreeReference {
  reference: string;
}

export interface Shc2GeneticPedigreeIdentifier {
  system?: string;
  value: string;
}

export interface Shc2GeneticPedigreeHumanName {
  family?: string;
  given?: string[];
}

export interface Shc2GeneticPedigreePractitionerName {
  text: string;
}

export interface Shc2GeneticPedigreeAge {
  value: number;
  unit: "yr";
  system: "http://unitsofmeasure.org";
  code: "a";
}

export interface Shc2GeneticPedigreeAnnotation {
  text: string;
}

export interface Shc2GeneticPedigreeCoding {
  system?: string;
  code?: string;
  display?: string;
}

export interface Shc2GeneticPedigreeCodeableConcept {
  coding?: Shc2GeneticPedigreeCoding[];
  text?: string;
}

export type AdministrativeGender =
  | "female"
  | "male"
  | "other"
  | "unknown";

export type ConditionClinicalStatus =
  | "active"
  | "recurrence"
  | "relapse"
  | "inactive"
  | "remission"
  | "resolved";

export type FamilyHistoryStatus =
  | "completed"
  | "partial"
  | "health-unknown";

export type VariantStatusCode =
  | "pathogenic"
  | "likely-pathogenic"
  | "vus"
  | "obligate-carrier"
  | "negative-tested"
  | "benign"
  | "likely-benign"
  | "carrier";

export interface ShlInput {
  url: string;
  key: Base64UrlKey32;
  exp?: UnixEpochSeconds;
  flag?: string;
  label?: string;
  v?: number;
}

export type FhirId = string;

export type IsoDate = string;

export type YearString = string;

export type FhirInstant = string;

export type Base64UrlKey32 = string;

export type UnixEpochSeconds = number;
