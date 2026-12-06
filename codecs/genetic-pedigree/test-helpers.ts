/**
 * test-helpers.ts — Helper utilities for canonicalizing `GeneticPedigree` inputs and
 * losslessly extracting a `GeneticPedigree` back out of a decoded FHIR R4 Bundle.
 */
import type {
  AdministrativeSex,
  CodeableConcept,
  EmbeddedLink,
  FamilyHistoryStatus,
  FhirBundle,
  GeneticPedigree,
  GeneticVariant,
  HereditaryCondition,
  PedigreeCondition,
  PedigreeMember,
  RelationToProband,
  VariantStatus,
  VitalStatus,
} from "./model.d.ts";

const EXT_BASE = "https://lab.smarthealth.cards/StructureDefinition/";
const ROLE_SYSTEM = "http://terminology.hl7.org/CodeSystem/v3-RoleCode";
const SNOMED_SYSTEM = "http://snomed.info/sct";

const BUILTIN_VARIANT_STATUSES = new Set<string>([
  "pathogenic",
  "likely-pathogenic",
  "vus",
  "obligate-carrier",
  "negative-tested",
  "benign",
  "likely-benign",
  "carrier",
]);

const ROLE_TO_RELATION: Record<string, RelationToProband> = {
  ONESELF: "self",
  MTH: "mother",
  FTH: "father",
  SIS: "sister",
  BRO: "brother",
  DAUC: "daughter",
  SONC: "son",
  MGRMTH: "maternal-grandmother",
  MGRFTH: "maternal-grandfather",
  PGRMTH: "paternal-grandmother",
  PGRFTH: "paternal-grandfather",
  MAUNT: "maternal-aunt",
  MUNCLE: "maternal-uncle",
  PAUNT: "paternal-aunt",
  PUNCLE: "paternal-uncle",
  MCOUSN: "maternal-cousin",
  PCOUSN: "paternal-cousin",
  NIECE: "niece",
  NEPHEW: "nephew",
  HSIS: "half-sister",
  HBRO: "half-brother",
  SIGOTHR: "partner",
  FAMMEMB: "other",
};

const SNOMED_TO_CONDITION: Record<string, HereditaryCondition> = {
  "254837009": "breast-cancer",
  "363443007": "ovarian-cancer",
  "363406005": "colorectal-cancer",
  "399068003": "prostate-cancer",
  "363418001": "pancreatic-cancer",
  "372244006": "melanoma",
  "254878006": "endometrial-cancer",
  "315058005": "lynch-syndrome",
  "233873004": "hypertrophic-cardiomyopathy",
  "195021004": "dilated-cardiomyopathy",
  "9651007": "long-qt-syndrome",
  "19346006": "marfan-syndrome",
  "398036000": "familial-hypercholesterolemia",
  "53741008": "coronary-artery-disease",
  "230690007": "stroke",
  "44054006": "type2-diabetes",
  "46635009": "type1-diabetes",
  "38341003": "hypertension",
  "26929004": "alzheimers",
  "49049000": "parkinsons",
  "58756001": "huntingtons",
  "84757009": "epilepsy",
  "408856003": "autism",
  "110359009": "intellectual-disability",
  "190905008": "cystic-fibrosis",
  "417357006": "sickle-cell-disease",
  "718220008": "brca-carrier",
};

function findExt(exts: any[] | undefined, suffix: string): any | undefined {
  return exts?.find((e) => e.url === EXT_BASE + suffix);
}

function findExts(exts: any[] | undefined, suffix: string): any[] {
  return (exts ?? []).filter((e) => e.url === EXT_BASE + suffix);
}

function extractCondition(codeObj: any, onsetAge: any, contributedToDeath?: boolean): PedigreeCondition {
  const codings = Array.isArray(codeObj?.coding) ? codeObj.coding : [];
  let condition: HereditaryCondition | CodeableConcept;
  let customLabel: string | undefined;
  if (
    codings.length === 1 &&
    codings[0]?.system === SNOMED_SYSTEM &&
    typeof codings[0]?.code === "string" &&
    SNOMED_TO_CONDITION[codings[0].code]
  ) {
    condition = SNOMED_TO_CONDITION[codings[0].code]!;
    if (typeof codeObj?.text === "string" && codeObj.text.length > 0) {
      customLabel = codeObj.text;
    }
  } else if (codings.length === 0 && typeof codeObj?.text === "string" && codeObj.text.length > 0) {
    condition = "other";
    customLabel = codeObj.text;
  } else {
    condition = codeObj as CodeableConcept;
  }
  const out: PedigreeCondition = { condition };
  if (customLabel !== undefined) {
    out.customLabel = customLabel;
  }
  if (typeof onsetAge?.value === "number") {
    out.onsetAgeYears = onsetAge.value;
  }
  if (contributedToDeath === true) {
    out.contributedToDeath = true;
  }
  return out;
}

/** Normalizes optional false booleans / empty arrays to match the canonical wire representation. */
export function canonicalizePedigree(ped: GeneticPedigree): GeneticPedigree {
  const out: GeneticPedigree = {
    recordedDate: ped.recordedDate,
    members: ped.members.map((m) => {
      const mm: PedigreeMember = {
        sex: m.sex,
        vitalStatus: m.vitalStatus,
        relationToProband: m.relationToProband,
      };
      if (m.id !== undefined) mm.id = m.id;
      if (m.displayLabel !== undefined) mm.displayLabel = m.displayLabel;
      if (m.name !== undefined) {
        const nm: { family?: string; given?: string[] } = {};
        if (m.name.family !== undefined) nm.family = m.name.family;
        if (m.name.given !== undefined) nm.given = [...m.name.given];
        mm.name = nm;
      }
      if (m.birthYear !== undefined) mm.birthYear = m.birthYear;
      if (m.status !== undefined && m.status !== "completed") mm.status = m.status;
      if (m.ageYears !== undefined) mm.ageYears = m.ageYears;
      if (m.deceasedYear !== undefined) mm.deceasedYear = m.deceasedYear;
      if (m.motherIndex !== undefined) mm.motherIndex = m.motherIndex;
      if (m.fatherIndex !== undefined) mm.fatherIndex = m.fatherIndex;
      if (m.adopted === true) mm.adopted = true;
      if (m.twinGroup !== undefined) {
        mm.twinGroup = m.twinGroup;
        if (m.monozygotic === true) mm.monozygotic = true;
      }
      if (m.consanguineousPartnerIndex !== undefined) {
        mm.consanguineousPartnerIndex = m.consanguineousPartnerIndex;
      }
      if (m.conditions && m.conditions.length > 0) {
        mm.conditions = m.conditions.map((c) => {
          const cc: PedigreeCondition = { condition: c.condition };
          if (c.customLabel !== undefined) cc.customLabel = c.customLabel;
          if (c.onsetAgeYears !== undefined) cc.onsetAgeYears = c.onsetAgeYears;
          if (c.contributedToDeath === true) cc.contributedToDeath = true;
          return cc;
        });
      }
      if (m.variants && m.variants.length > 0) {
        mm.variants = m.variants.map((v) => {
          const vv: GeneticVariant = { gene: v.gene, status: v.status };
          if (v.variant !== undefined) vv.variant = v.variant;
          return vv;
        });
      }
      return mm;
    }),
  };
  if (ped.counselorName !== undefined) out.counselorName = ped.counselorName;
  if (ped.clinicName !== undefined) out.clinicName = ped.clinicName;
  if (ped.indication !== undefined) out.indication = ped.indication;
  if (ped.ancestryNotes !== undefined) out.ancestryNotes = ped.ancestryNotes;
  if (ped.shlink !== undefined) out.shlink = { ...ped.shlink };
  return out;
}

/** Losslessly reconstructs a canonical `GeneticPedigree` from a decoded FHIR R4 Bundle (+ optional shlink). */
export function extractPedigreeFromDecoded(
  bundle: FhirBundle,
  shlink?: EmbeddedLink,
): GeneticPedigree {
  const resources = bundle.entry.map((e) => e.resource as Record<string, any>);
  const patient = resources.find((r) => r.resourceType === "Patient");
  const group = resources.find((r) => r.resourceType === "Group");
  const practitioner = resources.find((r) => r.resourceType === "Practitioner");
  const org = resources.find((r) => r.resourceType === "Organization");
  const probandConds = resources.filter((r) => r.resourceType === "Condition");
  const probandVars = resources.filter(
    (r) => r.resourceType === "Observation" && r.code?.coding?.[0]?.code === "69548-6",
  );
  const fmhs = resources.filter((r) => r.resourceType === "FamilyMemberHistory");

  if (!patient || !group) {
    throw new Error("Bundle missing required Patient or Group resource");
  }

  const recordedDate = findExt(group.extension, "pedigree-recorded-date")?.valueDate as string;
  const out: GeneticPedigree = { recordedDate, members: [] };

  if (practitioner?.name?.[0]?.text) out.counselorName = practitioner.name[0].text;
  if (org?.name) out.clinicName = org.name;
  const ind = findExt(group.extension, "pedigree-indication")?.valueString;
  if (ind) out.indication = ind;
  const anc = findExt(group.extension, "pedigree-ancestry-notes")?.valueString;
  if (anc) out.ancestryNotes = anc;

  // Reconstruct proband (members[0])
  let probandVital: VitalStatus = "unknown";
  let probandDeceasedYear: number | undefined;
  if (patient.deceasedBoolean === false) {
    probandVital = "living";
  } else if (patient.deceasedBoolean === true) {
    probandVital = "deceased";
  } else if (typeof patient.deceasedDateTime === "string") {
    probandVital = "deceased";
    probandDeceasedYear = Number(patient.deceasedDateTime);
  }

  const proband: PedigreeMember = {
    sex: patient.gender as AdministrativeSex,
    vitalStatus: probandVital,
    relationToProband: "self",
  };
  const pid = findExt(patient.extension, "pedigree-member-id")?.valueString;
  if (pid) proband.id = pid;
  const plabel = findExt(patient.extension, "pedigree-display-label")?.valueString;
  if (plabel) proband.displayLabel = plabel;
  if (patient.name?.[0]) {
    const nm: { family?: string; given?: string[] } = {};
    if (patient.name[0].family) nm.family = patient.name[0].family;
    if (patient.name[0].given) nm.given = [...patient.name[0].given];
    proband.name = nm;
  }
  if (typeof patient.birthDate === "string") proband.birthYear = Number(patient.birthDate);
  const page = findExt(patient.extension, "pedigree-age-years")?.valueQuantity?.value;
  if (typeof page === "number") proband.ageYears = page;
  if (probandDeceasedYear !== undefined) proband.deceasedYear = probandDeceasedYear;

  const pm = findExt(patient.extension, "pedigree-mother-index")?.valueInteger;
  if (typeof pm === "number") proband.motherIndex = pm;
  const pf = findExt(patient.extension, "pedigree-father-index")?.valueInteger;
  if (typeof pf === "number") proband.fatherIndex = pf;
  if (findExt(patient.extension, "pedigree-adopted")?.valueBoolean === true) proband.adopted = true;
  const ptg = findExt(patient.extension, "pedigree-twin-group")?.valueInteger;
  if (typeof ptg === "number") {
    proband.twinGroup = ptg;
    if (findExt(patient.extension, "pedigree-monozygotic")?.valueBoolean === true) {
      proband.monozygotic = true;
    }
  }
  const pc = findExt(patient.extension, "pedigree-consanguineous-partner-index")?.valueInteger;
  if (typeof pc === "number") proband.consanguineousPartnerIndex = pc;

  if (probandConds.length > 0) {
    proband.conditions = probandConds.map((c) =>
      extractCondition(
        c.code,
        c.onsetAge,
        findExt(c.extension, "pedigree-contributed-to-death")?.valueBoolean === true,
      ),
    );
  }
  if (probandVars.length > 0) {
    proband.variants = probandVars.map((obs) => {
      const comps = (obs.component ?? []) as any[];
      const geneComp = comps.find((c) => c.code?.coding?.[0]?.code === "48018-6");
      const sigComp = comps.find((c) => c.code?.coding?.[0]?.code === "53037-8");
      const varComp = comps.find((c) => c.code?.coding?.[0]?.code === "81252-9");
      const sigVcc = sigComp?.valueCodeableConcept;
      const isBuiltinStatus =
        obs.valueCodeableConcept !== undefined &&
        typeof sigVcc?.text === "string" &&
        BUILTIN_VARIANT_STATUSES.has(sigVcc.text);
      const status: VariantStatus | CodeableConcept = isBuiltinStatus
        ? (sigVcc.text as VariantStatus)
        : (sigVcc as CodeableConcept);
      const v: GeneticVariant = {
        gene: geneComp?.valueCodeableConcept?.text as string,
        status,
      };
      if (varComp?.valueCodeableConcept?.text) {
        v.variant = varComp.valueCodeableConcept.text;
      }
      return v;
    });
  }
  out.members.push(proband);

  // Reconstruct relatives (members[1..])
  for (const fmh of fmhs) {
    const relCodings = Array.isArray(fmh.relationship?.coding) ? fmh.relationship.coding : [];
    let relationToProband: RelationToProband | CodeableConcept;
    if (
      relCodings.length === 1 &&
      relCodings[0]?.system === ROLE_SYSTEM &&
      !fmh.relationship?.text &&
      typeof relCodings[0]?.code === "string" &&
      ROLE_TO_RELATION[relCodings[0].code]
    ) {
      relationToProband = ROLE_TO_RELATION[relCodings[0].code]!;
    } else {
      relationToProband = fmh.relationship as CodeableConcept;
    }

    let vitalStatus: VitalStatus = "unknown";
    let ageYears: number | undefined;
    let deceasedYear: number | undefined;

    if (fmh.deceasedBoolean === false) {
      vitalStatus = "living";
      if (typeof fmh.ageAge?.value === "number") ageYears = fmh.ageAge.value;
    } else if (fmh.deceasedBoolean === true) {
      vitalStatus = "deceased";
    } else if (typeof fmh.deceasedAge?.value === "number") {
      vitalStatus = "deceased";
      ageYears = fmh.deceasedAge.value;
      const dy = findExt(fmh.extension, "pedigree-deceased-year")?.valueInteger;
      if (typeof dy === "number") deceasedYear = dy;
    } else if (typeof fmh.deceasedDate === "string") {
      vitalStatus = "deceased";
      deceasedYear = Number(fmh.deceasedDate);
    } else {
      vitalStatus = "unknown";
      if (typeof fmh.ageAge?.value === "number") ageYears = fmh.ageAge.value;
    }

    const mem: PedigreeMember = {
      sex: fmh.sex?.coding?.[0]?.code as AdministrativeSex,
      vitalStatus,
      relationToProband,
    };
    if (typeof fmh.status === "string" && fmh.status !== "completed") {
      mem.status = fmh.status as FamilyHistoryStatus;
    }
    const mid = findExt(fmh.extension, "pedigree-member-id")?.valueString;
    if (mid) mem.id = mid;
    const dlabel = findExt(fmh.extension, "pedigree-display-label")?.valueString;
    if (dlabel) mem.displayLabel = dlabel;

    const fam = findExt(fmh.extension, "pedigree-person-family")?.valueString;
    const givens = findExts(fmh.extension, "pedigree-person-given").map((e) => e.valueString as string);
    if (fam || givens.length > 0) {
      mem.name = {};
      if (fam) mem.name.family = fam;
      if (givens.length > 0) mem.name.given = givens;
    }
    if (typeof fmh.bornString === "string") mem.birthYear = Number(fmh.bornString);
    if (ageYears !== undefined) mem.ageYears = ageYears;
    if (deceasedYear !== undefined) mem.deceasedYear = deceasedYear;

    const mi = findExt(fmh.extension, "pedigree-mother-index")?.valueInteger;
    if (typeof mi === "number") mem.motherIndex = mi;
    const fi = findExt(fmh.extension, "pedigree-father-index")?.valueInteger;
    if (typeof fi === "number") mem.fatherIndex = fi;
    if (findExt(fmh.extension, "pedigree-adopted")?.valueBoolean === true) mem.adopted = true;
    const tg = findExt(fmh.extension, "pedigree-twin-group")?.valueInteger;
    if (typeof tg === "number") {
      mem.twinGroup = tg;
      if (findExt(fmh.extension, "pedigree-monozygotic")?.valueBoolean === true) {
        mem.monozygotic = true;
      }
    }
    const ci = findExt(fmh.extension, "pedigree-consanguineous-partner-index")?.valueInteger;
    if (typeof ci === "number") mem.consanguineousPartnerIndex = ci;

    if (Array.isArray(fmh.condition) && fmh.condition.length > 0) {
      mem.conditions = fmh.condition.map((c: any) =>
        extractCondition(c.code, c.onsetAge, c.contributedToDeath === true),
      );
    }

    const varExts = findExts(fmh.extension, "pedigree-genetic-variant");
    if (varExts.length > 0) {
      mem.variants = varExts.map((ve) => {
        const sub = (ve.extension ?? []) as any[];
        const gene = sub.find((s) => s.url === "gene")?.valueString as string;
        const variant = sub.find((s) => s.url === "variant")?.valueString as string | undefined;
        const statusExt = sub.find((s) => s.url === "status");
        const status: VariantStatus | CodeableConcept = statusExt?.valueCodeableConcept
          ? (statusExt.valueCodeableConcept as CodeableConcept)
          : (statusExt?.valueCode as VariantStatus);
        const v: GeneticVariant = { gene, status };
        if (variant !== undefined) v.variant = variant;
        return v;
      });
    }

    out.members.push(mem);
  }

  if (shlink) out.shlink = { ...shlink };
  return out;
}
