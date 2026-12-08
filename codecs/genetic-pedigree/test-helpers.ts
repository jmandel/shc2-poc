/**
 * test-helpers.ts — Closed FHIR R4 builder helpers for `genetic-pedigree` tests,
 * showcase examples, and profile fixture generation.
 */
import type {
  AdministrativeGender,
  ConditionClinicalStatus,
  FamilyHistoryStatus,
  Shc2GeneticPedigreeAge,
  Shc2GeneticPedigreeBundle,
  Shc2GeneticPedigreeBundleEntry,
  Shc2GeneticPedigreeCardContents,
  Shc2GeneticPedigreeCodeableConcept,
  Shc2GeneticPedigreeCondition,
  Shc2GeneticPedigreeFamilyMemberHistory,
  Shc2GeneticPedigreeFmhCondition,
  Shc2GeneticPedigreeFmhExtension,
  Shc2GeneticPedigreeGroup,
  Shc2GeneticPedigreeGroupExtension,
  Shc2GeneticPedigreeOrganization,
  Shc2GeneticPedigreePatient,
  Shc2GeneticPedigreePatientExtension,
  Shc2GeneticPedigreePractitioner,
  Shc2GeneticPedigreeVariant,
  Shc2GeneticPedigreeVariantComponent,
  Shc2GeneticPedigreeVariantSubExtension,
  ShlInput,
  VariantStatusCode,
} from "./model.d.ts";

export const EXT_BASE = "https://lab.smarthealth.cards/StructureDefinition/";
export const P_BUNDLE = `${EXT_BASE}shc2-genetic-pedigree-bundle`;
export const P_PATIENT = `${EXT_BASE}shc2-genetic-pedigree-patient`;
export const P_PRACTITIONER = `${EXT_BASE}shc2-genetic-pedigree-practitioner`;
export const P_ORGANIZATION = `${EXT_BASE}shc2-genetic-pedigree-organization`;
export const P_GROUP = `${EXT_BASE}shc2-genetic-pedigree-group`;
export const P_CONDITION = `${EXT_BASE}shc2-genetic-pedigree-condition`;
export const P_VARIANT = `${EXT_BASE}shc2-genetic-pedigree-variant`;
export const P_FMH = `${EXT_BASE}shc2-genetic-pedigree-family-member-history`;

export const ROLE_SYS = "http://terminology.hl7.org/CodeSystem/v3-RoleCode";
export const SNOMED_SYS = "http://snomed.info/sct";
export const LOINC_SYS = "http://loinc.org";
export const HGNC_SYS = "http://www.genenames.org/geneId";
export const GENDER_SYS = "http://hl7.org/fhir/administrative-gender";
export const UCUM_SYS = "http://unitsofmeasure.org";
export const PED_VAR_STATUS_SYS = "https://lab.smarthealth.cards/CodeSystem/pedigree-variant-status";

export const RELATION_SPECS: Record<string, { code: string; display: string }> = {
  self: { code: "ONESELF", display: "self" },
  mother: { code: "MTH", display: "mother" },
  father: { code: "FTH", display: "father" },
  sister: { code: "SIS", display: "sister" },
  brother: { code: "BRO", display: "brother" },
  daughter: { code: "DAUC", display: "daughter" },
  son: { code: "SONC", display: "son" },
  "maternal-grandmother": { code: "MGRMTH", display: "maternal grandmother" },
  "maternal-grandfather": { code: "MGRFTH", display: "maternal grandfather" },
  "paternal-grandmother": { code: "PGRMTH", display: "paternal grandmother" },
  "paternal-grandfather": { code: "PGRFTH", display: "paternal grandfather" },
  "maternal-aunt": { code: "MAUNT", display: "maternal aunt" },
  "maternal-uncle": { code: "MUNCLE", display: "maternal uncle" },
  "paternal-aunt": { code: "PAUNT", display: "paternal aunt" },
  "paternal-uncle": { code: "PUNCLE", display: "paternal uncle" },
  "maternal-cousin": { code: "MCOUSN", display: "maternal cousin" },
  "paternal-cousin": { code: "PCOUSN", display: "paternal cousin" },
  niece: { code: "NIECE", display: "niece" },
  nephew: { code: "NEPHEW", display: "nephew" },
  "half-sister": { code: "HSIS", display: "half-sister" },
  "half-brother": { code: "HBRO", display: "half-brother" },
  partner: { code: "SIGOTHR", display: "significant other" },
  other: { code: "FAMMEMB", display: "family member" },
};

export const CONDITION_SPECS: Record<string, { code: string; display: string }> = {
  "breast-cancer": { code: "254837009", display: "Malignant neoplasm of breast" },
  "ovarian-cancer": { code: "363443007", display: "Malignant tumor of ovary" },
  "colorectal-cancer": { code: "363406005", display: "Malignant tumor of colon" },
  "prostate-cancer": { code: "399068003", display: "Malignant tumor of prostate" },
  "pancreatic-cancer": { code: "363418001", display: "Malignant tumor of pancreas" },
  melanoma: { code: "372244006", display: "Malignant melanoma" },
  "endometrial-cancer": { code: "254878006", display: "Endometrial carcinoma" },
  "lynch-syndrome": { code: "315058005", display: "Hereditary nonpolyposis colon cancer" },
  "hypertrophic-cardiomyopathy": { code: "233873004", display: "Hypertrophic cardiomyopathy" },
  "dilated-cardiomyopathy": { code: "195021004", display: "Primary dilated cardiomyopathy" },
  "long-qt-syndrome": { code: "9651007", display: "Long QT syndrome" },
  "marfan-syndrome": { code: "19346006", display: "Marfan syndrome" },
  "familial-hypercholesterolemia": { code: "398036000", display: "Familial hypercholesterolemia" },
  "coronary-artery-disease": { code: "53741008", display: "Coronary arteriosclerosis" },
  stroke: { code: "230690007", display: "Cerebrovascular accident" },
  "type2-diabetes": { code: "44054006", display: "Diabetes mellitus type 2" },
  "type1-diabetes": { code: "46635009", display: "Diabetes mellitus type 1" },
  hypertension: { code: "38341003", display: "Hypertensive disorder" },
  alzheimers: { code: "26929004", display: "Alzheimer's disease" },
  parkinsons: { code: "49049000", display: "Parkinson's disease" },
  huntingtons: { code: "58756001", display: "Huntington's chorea" },
  epilepsy: { code: "84757009", display: "Epilepsy" },
  autism: { code: "408856003", display: "Autistic disorder" },
  "intellectual-disability": { code: "110359009", display: "Intellectual disability" },
  "cystic-fibrosis": { code: "190905008", display: "Cystic fibrosis" },
  "sickle-cell-disease": { code: "417357006", display: "Sickling disorder due to hemoglobin S" },
  "brca-carrier": { code: "718220008", display: "Hereditary breast and ovarian cancer syndrome" },
};

export const GENE_HGNC: Record<string, string> = {
  BRCA1: "HGNC:1100",
  BRCA2: "HGNC:1101",
  PALB2: "HGNC:26144",
  CHEK2: "HGNC:16627",
  ATM: "HGNC:795",
  TP53: "HGNC:11998",
  PTEN: "HGNC:9588",
  CDH1: "HGNC:1748",
  MLH1: "HGNC:7127",
  MSH2: "HGNC:7325",
  MSH6: "HGNC:7329",
  PMS2: "HGNC:9122",
  EPCAM: "HGNC:11529",
  APC: "HGNC:583",
  MUTYH: "HGNC:7527",
  MYBPC3: "HGNC:7551",
  MYH7: "HGNC:7577",
  TNNT2: "HGNC:11949",
  LMNA: "HGNC:6636",
  SCN5A: "HGNC:10593",
  KCNQ1: "HGNC:6294",
  KCNH2: "HGNC:6251",
  FBN1: "HGNC:3603",
  LDLR: "HGNC:6547",
  APOB: "HGNC:603",
  PCSK9: "HGNC:20001",
  HTT: "HGNC:4851",
  CFTR: "HGNC:1884",
  HBB: "HGNC:4827",
  APOE: "HGNC:613",
  STK11: "HGNC:11389",
};

export const VARIANT_STATUS_SPECS: Record<
  VariantStatusCode,
  { system: string; code: string; display: string; presentCode: string; presentDisplay: string }
> = {
  pathogenic: {
    system: LOINC_SYS,
    code: "LA6668-3",
    display: "Pathogenic",
    presentCode: "LA9633-4",
    presentDisplay: "Present",
  },
  "likely-pathogenic": {
    system: LOINC_SYS,
    code: "LA26332-9",
    display: "Likely pathogenic",
    presentCode: "LA9633-4",
    presentDisplay: "Present",
  },
  vus: {
    system: LOINC_SYS,
    code: "LA26333-7",
    display: "Uncertain significance",
    presentCode: "LA9633-4",
    presentDisplay: "Present",
  },
  "obligate-carrier": {
    system: PED_VAR_STATUS_SYS,
    code: "obligate-carrier",
    display: "Obligate carrier",
    presentCode: "LA9633-4",
    presentDisplay: "Present",
  },
  "negative-tested": {
    system: PED_VAR_STATUS_SYS,
    code: "negative-tested",
    display: "Tested negative for familial variant",
    presentCode: "LA9634-2",
    presentDisplay: "Absent",
  },
  benign: {
    system: LOINC_SYS,
    code: "LA6675-8",
    display: "Benign",
    presentCode: "LA9633-4",
    presentDisplay: "Present",
  },
  "likely-benign": {
    system: LOINC_SYS,
    code: "LA26334-5",
    display: "Likely benign",
    presentCode: "LA9633-4",
    presentDisplay: "Present",
  },
  carrier: {
    system: PED_VAR_STATUS_SYS,
    code: "carrier",
    display: "Carrier",
    presentCode: "LA9633-4",
    presentDisplay: "Present",
  },
};

const GENDER_DISPLAY: Record<AdministrativeGender, string> = {
  female: "Female",
  male: "Male",
  other: "Other",
  unknown: "Unknown",
};

export interface PedigreeConditionDraft {
  condition: string | Shc2GeneticPedigreeCodeableConcept;
  clinicalStatus?: ConditionClinicalStatus;
  customLabel?: string;
  onsetAgeYears?: number;
  contributedToDeath?: boolean;
}

export interface PedigreeVariantDraft {
  gene: string;
  hgnc?: string;
  variant?: string;
  status: VariantStatusCode | Shc2GeneticPedigreeCodeableConcept;
}

export interface PedigreeMemberDraft {
  id?: string;
  displayLabel?: string;
  name?: { family?: string; given?: string[] };
  sex: AdministrativeGender;
  birthYear?: number;
  vitalStatus: "living" | "deceased" | "unknown";
  status?: FamilyHistoryStatus;
  ageYears?: number;
  deceasedYear?: number;
  relationToProband: string | Shc2GeneticPedigreeCodeableConcept;
  motherIndex?: number;
  fatherIndex?: number;
  adopted?: boolean;
  twinGroup?: number;
  monozygotic?: boolean;
  consanguineousPartnerIndex?: number;
  conditions?: PedigreeConditionDraft[];
  variants?: PedigreeVariantDraft[];
}

export interface PedigreeDraft {
  recordedDate?: string;
  counselorName?: string;
  clinicName?: string;
  indication?: string;
  ancestryNotes?: string;
  members: PedigreeMemberDraft[];
  shlink?: ShlInput;
}

export function ageQty(years: number): Shc2GeneticPedigreeAge {
  return { value: years, unit: "yr", system: UCUM_SYS, code: "a" };
}

function buildConditionCode(c: PedigreeConditionDraft): Shc2GeneticPedigreeCodeableConcept {
  if (typeof c.condition !== "string") {
    return structuredClone(c.condition);
  }
  if (c.condition === "other") {
    return { text: c.customLabel ?? "Other condition" };
  }
  const spec = CONDITION_SPECS[c.condition];
  if (!spec) {
    throw new Error(`Unknown built-in condition: ${c.condition}`);
  }
  const cc: Shc2GeneticPedigreeCodeableConcept = {
    coding: [{ system: SNOMED_SYS, code: spec.code, display: spec.display }],
  };
  if (c.customLabel) cc.text = c.customLabel;
  return cc;
}

function ccSummary(cc: Shc2GeneticPedigreeCodeableConcept): string {
  if (cc.text) return cc.text;
  const c0 = cc.coding?.[0];
  return c0?.display ?? c0?.code ?? c0?.system ?? "Custom";
}

function formatVariantNote(v: PedigreeVariantDraft): string {
  const hgnc = GENE_HGNC[v.gene] ?? v.hgnc;
  const genePart = hgnc ? `${v.gene} (${hgnc})` : v.gene;
  const varPart = v.variant ? ` ${v.variant}` : "";
  const statusPart = typeof v.status === "string" ? v.status : ccSummary(v.status);
  return `Genetic finding: ${genePart}${varPart} - ${statusPart}`;
}

function graphExts(idx: number, m: PedigreeMemberDraft): Shc2GeneticPedigreePatientExtension[] {
  const exts: Shc2GeneticPedigreePatientExtension[] = [
    { url: `${EXT_BASE}pedigree-member-index`, valueInteger: idx },
  ];
  if (m.motherIndex !== undefined) {
    exts.push({ url: `${EXT_BASE}pedigree-mother-index`, valueInteger: m.motherIndex });
  }
  if (m.fatherIndex !== undefined) {
    exts.push({ url: `${EXT_BASE}pedigree-father-index`, valueInteger: m.fatherIndex });
  }
  if (m.adopted === true) {
    exts.push({ url: `${EXT_BASE}pedigree-adopted`, valueBoolean: true });
  }
  if (m.twinGroup !== undefined) {
    exts.push({ url: `${EXT_BASE}pedigree-twin-group`, valueInteger: m.twinGroup });
    if (m.monozygotic === true) {
      exts.push({ url: `${EXT_BASE}pedigree-monozygotic`, valueBoolean: true });
    }
  }
  if (m.consanguineousPartnerIndex !== undefined) {
    exts.push({
      url: `${EXT_BASE}pedigree-consanguineous-partner-index`,
      valueInteger: m.consanguineousPartnerIndex,
    });
  }
  return exts;
}

/**
 * Builds a canonical closed FHIR R4 `Shc2GeneticPedigreeCardContents` from a declarative draft.
 * Supports either sequential `resource:N` or `urn:uuid:...` fullUrls/references.
 */
export function buildPedigreeCard(
  draft: PedigreeDraft,
  opts?: { fullUrlMode?: "resource" | "uuid" },
): Shc2GeneticPedigreeCardContents {
  const proband = draft.members[0]!;
  const hasPrac = draft.counselorName !== undefined;
  const hasOrg = draft.clinicName !== undefined;
  const useUuid = opts?.fullUrlMode === "uuid";

  const makeUrl = (slot: number): string =>
    useUuid ? `urn:uuid:00000000-0000-4000-8000-${String(slot + 1).padStart(12, "0")}` : `resource:${slot}`;

  let slot = 0;
  const patSlot = slot++;
  const pracSlot = hasPrac ? slot++ : null;
  const orgSlot = hasOrg ? slot++ : null;
  const groupSlot = slot++;
  const patUrl = makeUrl(patSlot);
  const pracUrl = pracSlot !== null ? makeUrl(pracSlot) : null;
  const orgUrl = orgSlot !== null ? makeUrl(orgSlot) : null;

  const entries: Shc2GeneticPedigreeBundleEntry[] = [];

  // 1. Proband Patient
  const patExts: Shc2GeneticPedigreePatientExtension[] = graphExts(0, proband);
  if (proband.id !== undefined) {
    patExts.push({ url: `${EXT_BASE}pedigree-member-id`, valueString: proband.id });
  }
  if (proband.displayLabel !== undefined) {
    patExts.push({ url: `${EXT_BASE}pedigree-display-label`, valueString: proband.displayLabel });
  }
  if (proband.ageYears !== undefined) {
    patExts.push({ url: `${EXT_BASE}pedigree-age-years`, valueQuantity: ageQty(proband.ageYears) });
  }

  const patRes: Shc2GeneticPedigreePatient = {
    resourceType: "Patient",
    id: "0",
    meta: { profile: [P_PATIENT] },
    extension: patExts,
    gender: proband.sex,
  };
  if (proband.name && (proband.name.family || (proband.name.given && proband.name.given.length > 0))) {
    const nm: { family?: string; given?: string[] } = {};
    if (proband.name.family) nm.family = proband.name.family;
    if (proband.name.given && proband.name.given.length > 0) nm.given = [...proband.name.given];
    patRes.name = [nm];
  }
  if (proband.birthYear !== undefined) patRes.birthDate = String(proband.birthYear);
  if (proband.vitalStatus === "living") {
    patRes.deceasedBoolean = false;
  } else if (proband.vitalStatus === "deceased") {
    if (proband.deceasedYear !== undefined) {
      patRes.deceasedDateTime = String(proband.deceasedYear);
    } else {
      patRes.deceasedBoolean = true;
    }
  }
  entries.push({ fullUrl: patUrl, resource: patRes });

  // 2. Optional Practitioner
  if (hasPrac && pracUrl) {
    const prac: Shc2GeneticPedigreePractitioner = {
      resourceType: "Practitioner",
      id: "counselor",
      meta: { profile: [P_PRACTITIONER] },
      name: [{ text: draft.counselorName! }],
    };
    entries.push({ fullUrl: pracUrl, resource: prac });
  }

  // 3. Optional Organization
  if (hasOrg && orgUrl) {
    const org: Shc2GeneticPedigreeOrganization = {
      resourceType: "Organization",
      id: "clinic",
      meta: { profile: [P_ORGANIZATION] },
      name: draft.clinicName!,
    };
    entries.push({ fullUrl: orgUrl, resource: org });
  }

  // 4. Family Pedigree Group (references ONLY proband Patient in member[0])
  const gExts: Shc2GeneticPedigreeGroupExtension[] = [];
  if (draft.recordedDate !== undefined) {
    gExts.push({ url: `${EXT_BASE}pedigree-recorded-date`, valueDate: draft.recordedDate });
  }
  gExts.push({ url: `${EXT_BASE}pedigree-proband`, valueReference: { reference: patUrl } });
  if (pracUrl) {
    gExts.push({ url: `${EXT_BASE}pedigree-counselor`, valueReference: { reference: pracUrl } });
  }
  if (draft.indication !== undefined) {
    gExts.push({ url: `${EXT_BASE}pedigree-indication`, valueString: draft.indication });
  }
  if (draft.ancestryNotes !== undefined) {
    gExts.push({ url: `${EXT_BASE}pedigree-ancestry-notes`, valueString: draft.ancestryNotes });
  }
  const group: Shc2GeneticPedigreeGroup = {
    resourceType: "Group",
    id: "pedigree",
    meta: { profile: [P_GROUP] },
    extension: gExts,
    type: "person",
    actual: true,
    name: "Family Pedigree",
    quantity: draft.members.length,
    member: [{ entity: { reference: patUrl } }],
  };
  if (orgUrl ?? pracUrl) {
    group.managingEntity = { reference: (orgUrl ?? pracUrl)! };
  }
  entries.push({ fullUrl: makeUrl(groupSlot), resource: group });

  const COND_CLIN_DISPLAY: Record<ConditionClinicalStatus, string> = {
    active: "Active",
    recurrence: "Recurrence",
    relapse: "Relapse",
    inactive: "Inactive",
    remission: "Remission",
    resolved: "Resolved",
  };

  // 5. Proband Conditions
  (proband.conditions ?? []).forEach((c, ci) => {
    const clinCode = c.clinicalStatus ?? "active";
    const cond: Shc2GeneticPedigreeCondition = {
      resourceType: "Condition",
      id: `proband-cond-${ci + 1}`,
      meta: { profile: [P_CONDITION] },
      clinicalStatus: {
        coding: [
          {
            system: "http://terminology.hl7.org/CodeSystem/condition-clinical",
            code: clinCode,
            display: COND_CLIN_DISPLAY[clinCode],
          },
        ],
      },
      verificationStatus: {
        coding: [
          {
            system: "http://terminology.hl7.org/CodeSystem/condition-ver-status",
            code: "confirmed",
            display: "Confirmed",
          },
        ],
      },
      code: buildConditionCode(c),
      subject: { reference: patUrl },
      ...(draft.recordedDate !== undefined ? { recordedDate: draft.recordedDate } : {}),
    };
    if (c.contributedToDeath === true) {
      cond.extension = [{ url: `${EXT_BASE}pedigree-contributed-to-death`, valueBoolean: true }];
    }
    if (c.onsetAgeYears !== undefined) {
      cond.onsetAge = ageQty(c.onsetAgeYears);
    }
    entries.push({ fullUrl: makeUrl(slot++), resource: cond });
  });

  // 6. Proband Variants
  (proband.variants ?? []).forEach((v, vi) => {
    const hgnc = GENE_HGNC[v.gene] ?? v.hgnc;
    const geneVal: Shc2GeneticPedigreeCodeableConcept = hgnc
      ? { coding: [{ system: HGNC_SYS, code: hgnc, display: v.gene }], text: v.gene }
      : { text: v.gene };

    const isBuiltinStatus = typeof v.status === "string";
    const statusSpec = isBuiltinStatus ? VARIANT_STATUS_SPECS[v.status as VariantStatusCode] : null;
    const sigVal: Shc2GeneticPedigreeCodeableConcept = statusSpec
      ? {
          coding: [{ system: statusSpec.system, code: statusSpec.code, display: statusSpec.display }],
          text: v.status as string,
        }
      : structuredClone(v.status as Shc2GeneticPedigreeCodeableConcept);

    const comps: Shc2GeneticPedigreeVariantComponent[] = [
      {
        code: { coding: [{ system: LOINC_SYS, code: "48018-6", display: "Gene studied [ID]" }] },
        valueCodeableConcept: geneVal,
      },
      {
        code: {
          coding: [
            { system: LOINC_SYS, code: "53037-8", display: "Genetic variation clinical significance [Imp]" },
          ],
        },
        valueCodeableConcept: sigVal,
      },
    ];
    if (v.variant !== undefined) {
      comps.push({
        code: { coding: [{ system: LOINC_SYS, code: "81252-9", display: "Discrete genetic variant" }] },
        valueCodeableConcept: { text: v.variant },
      });
    }

    const obs: Shc2GeneticPedigreeVariant = {
      resourceType: "Observation",
      id: `proband-var-${vi + 1}`,
      meta: { profile: [P_VARIANT] },
      status: "final",
      category: [
        {
          coding: [
            {
              system: "http://terminology.hl7.org/CodeSystem/observation-category",
              code: "laboratory",
              display: "Laboratory",
            },
          ],
        },
        {
          coding: [
            { system: "http://terminology.hl7.org/CodeSystem/v2-0074", code: "GE", display: "Genetics" },
          ],
        },
      ],
      code: { coding: [{ system: LOINC_SYS, code: "69548-6", display: "Genetic variant assessment" }] },
      subject: { reference: patUrl },
      ...(draft.recordedDate !== undefined ? { effectiveDateTime: draft.recordedDate } : {}),
      component: comps,
    };
    if (pracUrl) obs.performer = [{ reference: pracUrl }];
    if (statusSpec) {
      obs.valueCodeableConcept = {
        coding: [{ system: LOINC_SYS, code: statusSpec.presentCode, display: statusSpec.presentDisplay }],
      };
    }
    entries.push({ fullUrl: makeUrl(slot++), resource: obs });
  });

  // 7. Non-proband FamilyMemberHistory entries
  for (let i = 1; i < draft.members.length; i++) {
    const m = draft.members[i]!;
    const fExts: Shc2GeneticPedigreeFmhExtension[] = [...graphExts(i, m)];
    if (m.id !== undefined) {
      fExts.push({ url: `${EXT_BASE}pedigree-member-id`, valueString: m.id });
    }
    if (m.displayLabel !== undefined) {
      fExts.push({ url: `${EXT_BASE}pedigree-display-label`, valueString: m.displayLabel });
    }
    if (m.name?.family) {
      fExts.push({ url: `${EXT_BASE}pedigree-person-family`, valueString: m.name.family });
    }
    for (const g of m.name?.given ?? []) {
      fExts.push({ url: `${EXT_BASE}pedigree-person-given`, valueString: g });
    }
    if (m.vitalStatus !== "deceased" && m.birthYear !== undefined && m.ageYears !== undefined) {
      fExts.push({ url: `${EXT_BASE}pedigree-age-years`, valueQuantity: ageQty(m.ageYears) });
    }
    if (m.vitalStatus === "deceased" && m.ageYears !== undefined && m.deceasedYear !== undefined) {
      fExts.push({ url: `${EXT_BASE}pedigree-deceased-year`, valueInteger: m.deceasedYear });
    }
    for (const v of m.variants ?? []) {
      const sub: Shc2GeneticPedigreeVariantSubExtension[] = [{ url: "gene", valueString: v.gene }];
      const hgnc = GENE_HGNC[v.gene] ?? v.hgnc;
      if (hgnc) sub.push({ url: "hgnc", valueString: hgnc });
      if (v.variant !== undefined) sub.push({ url: "variant", valueString: v.variant });
      if (typeof v.status === "string") {
        sub.push({ url: "status", valueCode: v.status });
      } else {
        sub.push({ url: "status", valueCodeableConcept: structuredClone(v.status) });
      }
      fExts.push({ url: `${EXT_BASE}pedigree-genetic-variant`, extension: sub });
    }

    const relCc: Shc2GeneticPedigreeCodeableConcept =
      typeof m.relationToProband === "string"
        ? {
            coding: [
              {
                system: ROLE_SYS,
                code: RELATION_SPECS[m.relationToProband]!.code,
                display: RELATION_SPECS[m.relationToProband]!.display,
              },
            ],
          }
        : structuredClone(m.relationToProband);

    const fmh: Shc2GeneticPedigreeFamilyMemberHistory = {
      resourceType: "FamilyMemberHistory",
      id: `member-${i}`,
      meta: { profile: [P_FMH] },
      extension: fExts,
      status: m.status ?? "completed",
      patient: { reference: patUrl },
      ...(draft.recordedDate !== undefined ? { date: draft.recordedDate } : {}),
      relationship: relCc,
      sex: {
        coding: [{ system: GENDER_SYS, code: m.sex, display: GENDER_DISPLAY[m.sex] }],
      },
    };
    if (m.displayLabel !== undefined) {
      fmh.name = m.displayLabel;
    } else if (m.name?.family || (m.name?.given && m.name.given.length > 0)) {
      fmh.name = [...(m.name.given ?? []), ...(m.name.family ? [m.name.family] : [])].join(" ");
    }
    if (m.birthYear !== undefined) fmh.bornString = String(m.birthYear);
    if (m.vitalStatus === "living") {
      if (m.ageYears !== undefined && m.birthYear === undefined) fmh.ageAge = ageQty(m.ageYears);
      fmh.deceasedBoolean = false;
    } else if (m.vitalStatus === "deceased") {
      if (m.ageYears !== undefined) {
        fmh.deceasedAge = ageQty(m.ageYears);
      } else if (m.deceasedYear !== undefined) {
        fmh.deceasedDate = String(m.deceasedYear);
      } else {
        fmh.deceasedBoolean = true;
      }
    } else if (m.ageYears !== undefined && m.birthYear === undefined) {
      fmh.ageAge = ageQty(m.ageYears);
    }

    if (m.variants && m.variants.length > 0) {
      fmh.note = m.variants.map((v) => ({ text: formatVariantNote(v) }));
    }
    if (m.conditions && m.conditions.length > 0) {
      fmh.condition = m.conditions.map((c) => {
        const fc: Shc2GeneticPedigreeFmhCondition = { code: buildConditionCode(c) };
        if (c.contributedToDeath === true) fc.contributedToDeath = true;
        if (c.onsetAgeYears !== undefined) fc.onsetAge = ageQty(c.onsetAgeYears);
        return fc;
      });
    }

    entries.push({ fullUrl: makeUrl(slot++), resource: fmh });
  }

  const bundle: Shc2GeneticPedigreeBundle = {
    resourceType: "Bundle",
    meta: { profile: [P_BUNDLE] },
    type: "collection",
    entry: entries,
  };
  return draft.shlink ? { bundle, shlink: { ...draft.shlink } } : { bundle };
}
