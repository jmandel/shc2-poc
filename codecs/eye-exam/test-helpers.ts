/**
 * Test & fixture builders for Full FHIR Lockdown `eye-exam` (`{ bundle, shlink? }`).
 * Mirrors `rust/core/src/bundle.rs` canonical FHIR R4 emission so tests can construct
 * closed `Shc2EyeExamCardContents` ergonomically and verify exact parity with `eye-exam.wasm`.
 */

import type {
  AdministrativeGender,
  Shc2EyeExamBundle,
  Shc2EyeExamBundleEntry,
  Shc2EyeExamCardContents,
  Shc2EyeExamCodeableConcept,
  Shc2EyeExamDurationUnit,
  Shc2EyeExamEyeSide,
  Shc2EyeExamPrismBase,
  ShlInput,
} from "./model.d.ts";

export const EYE_EXAM_PROFILES = {
  bundle: "https://lab.smarthealth.cards/StructureDefinition/shc2-eye-exam-bundle",
  patient: "https://lab.smarthealth.cards/StructureDefinition/shc2-eye-exam-patient",
  practitioner: "https://lab.smarthealth.cards/StructureDefinition/shc2-eye-exam-practitioner",
  organization: "https://lab.smarthealth.cards/StructureDefinition/shc2-eye-exam-organization",
  bodyStructure: "https://lab.smarthealth.cards/StructureDefinition/shc2-eye-exam-body-structure",
  condition: "https://lab.smarthealth.cards/StructureDefinition/shc2-eye-exam-condition",
  medicationStatement:
    "https://lab.smarthealth.cards/StructureDefinition/shc2-eye-exam-medication-statement",
  targetIopGoal: "https://lab.smarthealth.cards/StructureDefinition/shc2-eye-exam-target-iop-goal",
  pachymetryObs: "https://lab.smarthealth.cards/StructureDefinition/shc2-eye-exam-pachymetry-obs",
  iopObs: "https://lab.smarthealth.cards/StructureDefinition/shc2-eye-exam-iop-obs",
  vaObs: "https://lab.smarthealth.cards/StructureDefinition/shc2-eye-exam-va-obs",
  cupDiscObs: "https://lab.smarthealth.cards/StructureDefinition/shc2-eye-exam-cup-disc-obs",
  vfObs: "https://lab.smarthealth.cards/StructureDefinition/shc2-eye-exam-vf-obs",
  rnflObs: "https://lab.smarthealth.cards/StructureDefinition/shc2-eye-exam-rnfl-obs",
  refractionObs: "https://lab.smarthealth.cards/StructureDefinition/shc2-eye-exam-refraction-obs",
  visionPrescription:
    "https://lab.smarthealth.cards/StructureDefinition/shc2-eye-exam-vision-prescription",
  pdObs: "https://lab.smarthealth.cards/StructureDefinition/shc2-eye-exam-pd-obs",
  rxExpirationExt: "https://lab.smarthealth.cards/StructureDefinition/shc2-eye-exam-rx-expiration",
} as const;

export const DAR_UNKNOWN_EXTENSION = {
  extension: [
    {
      url: "http://hl7.org/fhir/StructureDefinition/data-absent-reason",
      valueCode: "unknown",
    },
  ],
} as const;

const PRODUCT_SYSTEM = "http://terminology.hl7.org/CodeSystem/ex-visionprescriptionproduct";
const OTHER_TONOMETRY_TEXT = "Other tonometry method";

const POW10_X1000 = [
  1000, 1023, 1047, 1072, 1096, 1122, 1148, 1175, 1202, 1230, 1259, 1288, 1318, 1349, 1380,
  1413, 1445, 1479, 1514, 1549, 1585, 1622, 1660, 1698, 1738, 1778, 1820, 1862, 1905, 1950,
  1995, 2042, 2089, 2138, 2188, 2239, 2291, 2344, 2399, 2455, 2512, 2570, 2630, 2692, 2754,
  2818, 2884, 2951, 3020, 3090, 3162, 3236, 3311, 3388, 3467, 3548, 3631, 3715, 3802, 3890,
  3981, 4074, 4169, 4266, 4365, 4467, 4571, 4677, 4786, 4898, 5012, 5129, 5248, 5370, 5495,
  5623, 5754, 5888, 6026, 6166, 6310, 6457, 6607, 6761, 6918, 7079, 7244, 7413, 7586, 7762,
  7943, 8128, 8318, 8511, 8710, 8913, 9120, 9333, 9550, 9772,
];

const SNELLEN_LANDMARKS: Record<number, string> = {
  [-30]: "20/10",
  [-20]: "20/12.5",
  [-10]: "20/16",
  0: "20/20",
  10: "20/25",
  18: "20/30",
  20: "20/32",
  30: "20/40",
  40: "20/50",
  48: "20/60",
  50: "20/63",
  54: "20/70",
  60: "20/80",
  70: "20/100",
  80: "20/125",
  88: "20/150",
  90: "20/160",
  100: "20/200",
  110: "20/250",
  120: "20/320",
  130: "20/400",
  140: "20/500",
  150: "20/630",
  160: "20/800",
  170: "20/1000",
};

export function snellenFromLogMarHundredths(m: number): string {
  if (m in SNELLEN_LANDMARKS) return SNELLEN_LANDMARKS[m]!;
  if (m >= 180 && m <= 214) return "CF";
  if (m >= 215 && m <= 254) return "HM";
  if (m >= 255 && m <= 289) return "LP";
  if (m >= 290 && m <= 300) return "NLP";
  const shifted = m + 100;
  const rem = shifted % 100;
  const mant = POW10_X1000[rem]!;
  const denom =
    m < 0
      ? Math.floor((2 * mant + 500) / 1000)
      : m < 100
        ? Math.floor((20 * mant + 500) / 1000)
        : Math.floor((200 * mant + 500) / 1000);
  return `20/${denom}`;
}

export type BuiltInTonometryMethod =
  | "goldmann"
  | "icare-rebound"
  | "tonopen"
  | "non-contact-air"
  | "pneumatonometry"
  | "perkins"
  | "other";

export type BuiltInGlaucomaDx =
  | "none"
  | "suspect"
  | "poag"
  | "pacg"
  | "ntg"
  | "secondary"
  | "ocular-hypertension";

export interface TestPractitionerSpec {
  name?: string;
  npi?: string;
  phone?: string;
}

export interface TestOrganizationSpec {
  name: string;
  phone?: string;
}

export interface TestEyeSpec {
  iopMmHg?: number;
  tonometryMethod?: BuiltInTonometryMethod | Shc2EyeExamCodeableConcept;
  vaUncorrectedLogMar?: number;
  vaCorrectedLogMar?: number;
  vaHabitualLogMar?: number;
  cupToDisc?: number;
  vfMdDb?: number;
  vfPsdDb?: number;
  rnflAvgUm?: number;
  refraction?: {
    sphere?: number;
    cylinder?: number;
    axis?: number;
  };
}

export interface TestVisitSpec {
  /** `YYYY-MM-DD` or `YYYY-MM-DDTHH:MM:00±HH:MM` */
  effectiveDateTime: string;
  od?: TestEyeSpec;
  os?: TestEyeSpec;
  note?: string;
}

export interface TestLensSpec {
  product: "lens" | "contact" | Shc2EyeExamCodeableConcept;
  eye: Shc2EyeExamEyeSide;
  sphere?: number;
  cylinder?: number;
  axis?: number;
  add?: number;
  prism?: Array<{ amount: number; base: Shc2EyeExamPrismBase }>;
  power?: number;
  backCurve?: number;
  diameter?: number;
  duration?: { value: number; unit: Shc2EyeExamDurationUnit };
  color?: string;
  brand?: string;
  note?: string;
}

export interface TestPrescriptionSpec {
  dateWritten: string;
  expires?: string;
  /** Index into `practitioners[]`, or undefined for DAR unknown */
  prescriberIndex?: number;
  pdMm?: number;
  pdRightMm?: number;
  pdLeftMm?: number;
  lensSpecifications: TestLensSpec[];
}

export interface TestEyeExamSpec {
  patient: {
    family?: string;
    given?: string[];
    birthDate?: string;
    gender?: AdministrativeGender;
  };
  practitioners?: TestPractitionerSpec[];
  organization?: TestOrganizationSpec;
  /** `"practitioner:0"` | `"organization"` | undefined */
  examPerformer?: "practitioner:0" | "organization";
  targetIopOdMmHg?: number;
  targetIopOsMmHg?: number;
  pachymetryOdUm?: number;
  pachymetryOsUm?: number;
  glaucomaDiagnosis?: BuiltInGlaucomaDx | Shc2EyeExamCodeableConcept;
  dxUnconfirmed?: boolean;
  dropRegimen?: string;
  visits?: TestVisitSpec[];
  prescriptions?: TestPrescriptionSpec[];
  shlink?: ShlInput;
}

const OBS_EXAM_CAT = [
  {
    coding: [
      {
        system: "http://terminology.hl7.org/CodeSystem/observation-category",
        code: "exam",
        display: "Exam",
      },
    ],
  },
];

const BODY_SITE_OD = {
  coding: [
    {
      system: "http://snomed.info/sct",
      code: "1290032005",
      display: "Structure of right eye proper",
    },
  ],
};

const BODY_SITE_OS = {
  coding: [
    {
      system: "http://snomed.info/sct",
      code: "1290031003",
      display: "Structure of left eye proper",
    },
  ],
};

const TONO_TO_FHIR: Record<BuiltInTonometryMethod, Record<string, unknown>> = {
  goldmann: {
    coding: [
      {
        system: "http://snomed.info/sct",
        code: "389152008",
        display: "Goldmann applanation tonometry",
      },
    ],
  },
  "icare-rebound": {
    coding: [
      {
        system: "http://snomed.info/sct",
        code: "1286870002",
        display: "Rebound tonometry",
      },
    ],
    text: "iCare rebound tonometry",
  },
  tonopen: {
    coding: [
      {
        system: "http://snomed.info/sct",
        code: "252803002",
        display: "Applanation tonometry",
      },
    ],
    text: "Tono-Pen applanation tonometry",
  },
  "non-contact-air": {
    coding: [
      {
        system: "http://snomed.info/sct",
        code: "389150000",
        display: "Non-contact tonometry",
      },
    ],
  },
  pneumatonometry: {
    coding: [
      {
        system: "http://snomed.info/sct",
        code: "252804008",
        display: "Pneumatic tonometry",
      },
    ],
  },
  perkins: {
    coding: [
      {
        system: "http://snomed.info/sct",
        code: "389151001",
        display: "Perkins applanation tonometry",
      },
    ],
  },
  other: {
    coding: [
      {
        system: "https://lab.smarthealth.cards/CodeSystem/eye-exam",
        code: "other-tonometry",
        display: "Other tonometry method",
      },
    ],
    text: OTHER_TONOMETRY_TEXT,
  },
};

const DX_TO_FHIR: Record<
  BuiltInGlaucomaDx,
  { clinical: boolean; verCode: string; verDisplay: string; code: Record<string, unknown> }
> = {
  none: {
    clinical: false,
    verCode: "refuted",
    verDisplay: "Refuted",
    code: {
      coding: [{ system: "http://snomed.info/sct", code: "23986001", display: "Glaucoma" }],
      text: "No glaucoma",
    },
  },
  suspect: {
    clinical: true,
    verCode: "provisional",
    verDisplay: "Provisional",
    code: {
      coding: [{ system: "http://snomed.info/sct", code: "833278008", display: "Glaucoma suspect" }],
    },
  },
  poag: {
    clinical: true,
    verCode: "confirmed",
    verDisplay: "Confirmed",
    code: {
      coding: [
        {
          system: "http://snomed.info/sct",
          code: "77075001",
          display: "Primary open angle glaucoma",
        },
      ],
    },
  },
  pacg: {
    clinical: true,
    verCode: "confirmed",
    verDisplay: "Confirmed",
    code: {
      coding: [
        {
          system: "http://snomed.info/sct",
          code: "392288006",
          display: "Primary angle-closure glaucoma",
        },
      ],
    },
  },
  ntg: {
    clinical: true,
    verCode: "confirmed",
    verDisplay: "Confirmed",
    code: {
      coding: [
        { system: "http://snomed.info/sct", code: "50485007", display: "Low tension glaucoma" },
      ],
    },
  },
  secondary: {
    clinical: true,
    verCode: "confirmed",
    verDisplay: "Confirmed",
    code: {
      coding: [
        { system: "http://snomed.info/sct", code: "95717004", display: "Secondary glaucoma" },
      ],
    },
  },
  "ocular-hypertension": {
    clinical: true,
    verCode: "confirmed",
    verDisplay: "Confirmed",
    code: {
      coding: [
        { system: "http://snomed.info/sct", code: "4210003", display: "Ocular hypertension" },
      ],
    },
  },
};

function normDec(v: number, dp: number): number {
  const n = Number(v.toFixed(dp));
  return Object.is(n, -0) ? 0 : n;
}

export function buildEyeExamBundle(spec: TestEyeExamSpec): Shc2EyeExamBundle {
  const entry: Shc2EyeExamBundleEntry[] = [];
  const push = (resource: Record<string, any>) => {
    const idx = entry.length;
    entry.push({ fullUrl: `resource:${idx}`, resource: resource as any });
    return idx;
  };

  // 1. Patient (resource:0)
  const pat: Record<string, any> = {
    resourceType: "Patient",
    id: "0",
    meta: { profile: [EYE_EXAM_PROFILES.patient] },
  };
  if (spec.patient.family || (spec.patient.given && spec.patient.given.length > 0)) {
    const nm: Record<string, any> = {};
    if (spec.patient.family) nm.family = spec.patient.family;
    if (spec.patient.given && spec.patient.given.length > 0) nm.given = [...spec.patient.given];
    pat.name = [nm];
  }
  if (spec.patient.gender) pat.gender = spec.patient.gender;
  if (spec.patient.birthDate) pat.birthDate = spec.patient.birthDate;
  push(pat);

  // 2. Practitioners (resource:1 ..)
  const pracEntryIndices: number[] = [];
  for (const pr of spec.practitioners ?? []) {
    const id = String(entry.length);
    const res: Record<string, any> = {
      resourceType: "Practitioner",
      id,
      meta: { profile: [EYE_EXAM_PROFILES.practitioner] },
    };
    if (pr.npi) res.identifier = [{ system: "http://hl7.org/fhir/sid/us-npi", value: pr.npi }];
    if (pr.name) res.name = [{ text: pr.name }];
    if (pr.phone) res.telecom = [{ system: "phone", value: pr.phone }];
    pracEntryIndices.push(push(res));
  }

  // 3. Organization
  let orgEntryIdx: number | undefined;
  if (spec.organization) {
    const id = String(entry.length);
    const res: Record<string, any> = {
      resourceType: "Organization",
      id,
      meta: { profile: [EYE_EXAM_PROFILES.organization] },
      name: spec.organization.name,
    };
    if (spec.organization.phone) {
      res.telecom = [{ system: "phone", value: spec.organization.phone }];
    }
    orgEntryIdx = push(res);
  }

  const examPerfIdx =
    spec.examPerformer === "practitioner:0"
      ? pracEntryIndices[0]
      : spec.examPerformer === "organization"
        ? orgEntryIdx
        : undefined;

  // 3b. Deterministic BodyStructure stubs (OD, OS) matching Eyes on FHIR body-structure-eye
  const eyeHasAny = (eye?: TestEyeSpec): boolean =>
    Boolean(
      eye &&
        (eye.iopMmHg !== undefined ||
          eye.vaUncorrectedLogMar !== undefined ||
          eye.vaCorrectedLogMar !== undefined ||
          eye.vaHabitualLogMar !== undefined ||
          eye.cupToDisc !== undefined ||
          eye.vfMdDb !== undefined ||
          eye.vfPsdDb !== undefined ||
          eye.rnflAvgUm !== undefined ||
          eye.refraction !== undefined),
    );
  const needsOdBs =
    spec.pachymetryOdUm !== undefined || (spec.visits ?? []).some((v) => eyeHasAny(v.od));
  const needsOsBs =
    spec.pachymetryOsUm !== undefined || (spec.visits ?? []).some((v) => eyeHasAny(v.os));

  let bsOdIdx: number | undefined;
  let bsOsIdx: number | undefined;
  if (needsOdBs) {
    bsOdIdx = push({
      resourceType: "BodyStructure",
      id: String(entry.length),
      meta: { profile: [EYE_EXAM_PROFILES.bodyStructure] },
      location: {
        coding: [{ system: "http://snomed.info/sct", code: "244486005", display: "Entire eye" }],
      },
      locationQualifier: [
        { coding: [{ system: "http://snomed.info/sct", code: "24028007", display: "Right" }] },
      ],
      patient: { reference: "resource:0" },
    });
  }
  if (needsOsBs) {
    bsOsIdx = push({
      resourceType: "BodyStructure",
      id: String(entry.length),
      meta: { profile: [EYE_EXAM_PROFILES.bodyStructure] },
      location: {
        coding: [{ system: "http://snomed.info/sct", code: "244486005", display: "Entire eye" }],
      },
      locationQualifier: [
        { coding: [{ system: "http://snomed.info/sct", code: "7771000", display: "Left" }] },
      ],
      patient: { reference: "resource:0" },
    });
  }

  // 4. Condition
  if (spec.glaucomaDiagnosis) {
    const base =
      typeof spec.glaucomaDiagnosis !== "string"
        ? {
            clinical: true,
            verCode: "confirmed",
            verDisplay: "Confirmed",
            code: spec.glaucomaDiagnosis,
          }
        : DX_TO_FHIR[spec.glaucomaDiagnosis];
    const d =
      spec.dxUnconfirmed && base.clinical && base.verCode === "confirmed"
        ? { ...base, verCode: "unconfirmed", verDisplay: "Unconfirmed" }
        : base;
    const cond: Record<string, any> = {
      resourceType: "Condition",
      id: String(entry.length),
      meta: { profile: [EYE_EXAM_PROFILES.condition] },
    };
    if (d.clinical) {
      cond.clinicalStatus = {
        coding: [
          {
            system: "http://terminology.hl7.org/CodeSystem/condition-clinical",
            code: "active",
            display: "Active",
          },
        ],
      };
    }
    cond.verificationStatus = {
      coding: [
        {
          system: "http://terminology.hl7.org/CodeSystem/condition-ver-status",
          code: d.verCode,
          display: d.verDisplay,
        },
      ],
    };
    cond.category = [
      {
        coding: [
          {
            system: "http://terminology.hl7.org/CodeSystem/condition-category",
            code: "problem-list-item",
            display: "Problem List Item",
          },
        ],
      },
    ];
    cond.code = d.code;
    cond.subject = { reference: "resource:0" };
    push(cond);
  }

  // 5. MedicationStatement
  if (spec.dropRegimen) {
    push({
      resourceType: "MedicationStatement",
      id: String(entry.length),
      meta: { profile: [EYE_EXAM_PROFILES.medicationStatement] },
      status: "active",
      medicationCodeableConcept: { text: spec.dropRegimen },
      subject: { reference: "resource:0" },
      dosage: [
        {
          route: {
            coding: [
              { system: "http://snomed.info/sct", code: "54485002", display: "Ophthalmic route" },
            ],
          },
        },
      ],
    });
  }

  // 6. Target IOP Goals
  const addGoal = (isOd: boolean, target: number) => {
    push({
      resourceType: "Goal",
      id: String(entry.length),
      meta: { profile: [EYE_EXAM_PROFILES.targetIopGoal] },
      lifecycleStatus: "active",
      description: {
        text: isOd
          ? "Target intraocular pressure (OD - Right eye)"
          : "Target intraocular pressure (OS - Left eye)",
      },
      subject: { reference: "resource:0" },
      target: [
        {
          measure: {
            coding: [
              {
                system: "http://loinc.org",
                code: isOd ? "79892-6" : "79893-4",
                display: isOd
                  ? "Right eye Intraocular pressure"
                  : "Left eye Intraocular pressure",
              },
            ],
          },
          detailRange: {
            high: {
              value: target,
              unit: "mmHg",
              system: "http://unitsofmeasure.org",
              code: "mm[Hg]",
            },
          },
        },
      ],
    });
  };
  if (spec.targetIopOdMmHg !== undefined) addGoal(true, spec.targetIopOdMmHg);
  if (spec.targetIopOsMmHg !== undefined) addGoal(false, spec.targetIopOsMmHg);

  // 7. Pachymetry Observations
  const makeObs = (
    profile: string,
    code: Record<string, any>,
    isOd: boolean | null,
    eff?: string,
    perfIdx: number | undefined = examPerfIdx,
  ): Record<string, any> => {
    const o: Record<string, any> = {
      resourceType: "Observation",
      id: String(entry.length),
      meta: { profile: [profile] },
      status: "final",
      category: OBS_EXAM_CAT,
      code,
      subject: { reference: "resource:0" },
    };
    if (eff) o.effectiveDateTime = eff;
    if (perfIdx !== undefined) o.performer = [{ reference: `resource:${perfIdx}` }];
    if (isOd !== null) {
      const bsIdx = isOd ? bsOdIdx : bsOsIdx;
      const baseSite = isOd ? BODY_SITE_OD : BODY_SITE_OS;
      o.bodySite =
        bsIdx !== undefined
          ? {
              extension: [
                {
                  url: "http://hl7.org/fhir/StructureDefinition/bodySite",
                  valueReference: { reference: `resource:${bsIdx}` },
                },
              ],
              coding: baseSite.coding,
            }
          : baseSite;
    }
    return o;
  };

  if (spec.pachymetryOdUm !== undefined) {
    const o = makeObs(
      EYE_EXAM_PROFILES.pachymetryObs,
      {
        coding: [
          {
            system: "http://loinc.org",
            code: "79825-6",
            display: "Right cornea Central corneal thickness Pachymetry",
          },
        ],
      },
      true,
    );
    o.valueQuantity = {
      value: spec.pachymetryOdUm,
      unit: "um",
      system: "http://unitsofmeasure.org",
      code: "um",
    };
    push(o);
  }
  if (spec.pachymetryOsUm !== undefined) {
    const o = makeObs(
      EYE_EXAM_PROFILES.pachymetryObs,
      {
        coding: [
          {
            system: "http://loinc.org",
            code: "79826-4",
            display: "Left cornea Central corneal thickness Pachymetry",
          },
        ],
      },
      false,
    );
    o.valueQuantity = {
      value: spec.pachymetryOsUm,
      unit: "um",
      system: "http://unitsofmeasure.org",
      code: "um",
    };
    push(o);
  }

  // 8. Visit Observations
  for (const v of spec.visits ?? []) {
    let notePending: string | undefined = v.note;
    const attachNote = (o: Record<string, any>) => {
      if (notePending !== undefined) {
        o.note = [{ text: notePending }];
        notePending = undefined;
      }
    };
    const emitEye = (isOd: boolean, eye: TestEyeSpec) => {
      if (eye.iopMmHg !== undefined) {
        const o = makeObs(
          EYE_EXAM_PROFILES.iopObs,
          {
            coding: [
              {
                system: "http://loinc.org",
                code: isOd ? "79892-6" : "79893-4",
                display: isOd
                  ? "Right eye Intraocular pressure"
                  : "Left eye Intraocular pressure",
              },
              {
                system: "http://snomed.info/sct",
                code: "41633001",
                display: "Intraocular pressure",
              },
            ],
          },
          isOd,
          v.effectiveDateTime,
        );
        o.valueQuantity = {
          value: normDec(eye.iopMmHg, 1),
          unit: "mmHg",
          system: "http://unitsofmeasure.org",
          code: "mm[Hg]",
        };
        if (eye.tonometryMethod !== undefined) {
          o.method =
            typeof eye.tonometryMethod === "string"
              ? TONO_TO_FHIR[eye.tonometryMethod]
              : eye.tonometryMethod;
        }
        attachNote(o);
        push(o);
      }
      if (eye.vaUncorrectedLogMar !== undefined) {
        const h = Math.round(eye.vaUncorrectedLogMar * 100);
        const o = makeObs(
          EYE_EXAM_PROFILES.vaObs,
          {
            coding: [
              {
                system: "http://loinc.org",
                code: isOd ? "79882-7" : "79883-5",
                display: isOd
                  ? "Visual acuity uncorrected Right eye by Snellen eye chart"
                  : "Visual acuity uncorrected Left eye by Snellen eye chart",
              },
            ],
            text: "Visual acuity uncorrected (LogMAR)",
          },
          isOd,
          v.effectiveDateTime,
        );
        o.valueQuantity = {
          value: normDec(eye.vaUncorrectedLogMar, 2),
          unit: "LogMAR",
          system: "http://unitsofmeasure.org",
          code: "{LogMAR}",
        };
        attachNote(o);
        o.component = [
          {
            code: { text: "Snellen equivalent (derived)" },
            valueString: snellenFromLogMarHundredths(h),
          },
        ];
        push(o);
      }
      if (eye.vaCorrectedLogMar !== undefined) {
        const h = Math.round(eye.vaCorrectedLogMar * 100);
        const o = makeObs(
          EYE_EXAM_PROFILES.vaObs,
          {
            coding: [
              {
                system: "http://loinc.org",
                code: isOd ? "79880-1" : "79881-9",
                display: isOd
                  ? "Visual acuity best corrected Right eye by Snellen eye chart"
                  : "Visual acuity best corrected Left eye by Snellen eye chart",
              },
            ],
            text: "Visual acuity best corrected (LogMAR)",
          },
          isOd,
          v.effectiveDateTime,
        );
        o.valueQuantity = {
          value: normDec(eye.vaCorrectedLogMar, 2),
          unit: "LogMAR",
          system: "http://unitsofmeasure.org",
          code: "{LogMAR}",
        };
        attachNote(o);
        o.component = [
          {
            code: { text: "Snellen equivalent (derived)" },
            valueString: snellenFromLogMarHundredths(h),
          },
        ];
        push(o);
      }
      if (eye.vaHabitualLogMar !== undefined) {
        const h = Math.round(eye.vaHabitualLogMar * 100);
        const o = makeObs(
          EYE_EXAM_PROFILES.vaObs,
          {
            coding: [
              {
                system: "http://snomed.info/sct",
                code: "397536007",
                display: "Corrected visual acuity",
              },
            ],
            text: "Visual acuity habitual corrected (LogMAR)",
          },
          isOd,
          v.effectiveDateTime,
        );
        o.valueQuantity = {
          value: normDec(eye.vaHabitualLogMar, 2),
          unit: "LogMAR",
          system: "http://unitsofmeasure.org",
          code: "{LogMAR}",
        };
        attachNote(o);
        o.component = [
          {
            code: { text: "Snellen equivalent (derived)" },
            valueString: snellenFromLogMarHundredths(h),
          },
        ];
        push(o);
      }
      if (eye.cupToDisc !== undefined) {
        const o = makeObs(
          EYE_EXAM_PROFILES.cupDiscObs,
          {
            coding: [
              {
                system: "http://loinc.org",
                code: isOd ? "71485-7" : "71484-0",
                display: isOd
                  ? "Right optic nerve Cup-disc ratio by Ophthalmoscopy"
                  : "Left optic nerve Cup-disc ratio by Ophthalmoscopy",
              },
            ],
          },
          isOd,
          v.effectiveDateTime,
        );
        o.valueQuantity = {
          value: normDec(eye.cupToDisc, 1),
          unit: "{ratio}",
          system: "http://unitsofmeasure.org",
          code: "{ratio}",
        };
        attachNote(o);
        push(o);
      }
      if (eye.vfMdDb !== undefined) {
        const o = makeObs(
          EYE_EXAM_PROFILES.vfObs,
          {
            coding: [
              {
                system: "https://lab.smarthealth.cards/CodeSystem/eye-exam",
                code: "vf-mean-deviation",
                display: "Visual field mean deviation",
              },
            ],
          },
          isOd,
          v.effectiveDateTime,
        );
        o.valueQuantity = {
          value: normDec(eye.vfMdDb, 1),
          unit: "dB",
          system: "http://unitsofmeasure.org",
          code: "dB",
        };
        attachNote(o);
        push(o);
      }
      if (eye.vfPsdDb !== undefined) {
        const o = makeObs(
          EYE_EXAM_PROFILES.vfObs,
          {
            coding: [
              {
                system: "https://lab.smarthealth.cards/CodeSystem/eye-exam",
                code: "vf-pattern-std-dev",
                display: "Visual field pattern standard deviation",
              },
            ],
          },
          isOd,
          v.effectiveDateTime,
        );
        o.valueQuantity = {
          value: normDec(eye.vfPsdDb, 1),
          unit: "dB",
          system: "http://unitsofmeasure.org",
          code: "dB",
        };
        attachNote(o);
        push(o);
      }
      if (eye.rnflAvgUm !== undefined) {
        const o = makeObs(
          EYE_EXAM_PROFILES.rnflObs,
          {
            coding: [
              {
                system: "https://lab.smarthealth.cards/CodeSystem/eye-exam",
                code: "oct-rnfl-avg-thickness",
                display: "Peripapillary retinal nerve fiber layer average thickness by OCT",
              },
            ],
          },
          isOd,
          v.effectiveDateTime,
        );
        o.valueQuantity = {
          value: eye.rnflAvgUm,
          unit: "um",
          system: "http://unitsofmeasure.org",
          code: "um",
        };
        attachNote(o);
        push(o);
      }
      if (eye.refraction !== undefined) {
        const o = makeObs(
          EYE_EXAM_PROFILES.refractionObs,
          {
            coding: [
              {
                system: "http://snomed.info/sct",
                code: "251794006",
                display: "Clinical refraction",
              },
            ],
          },
          isOd,
          v.effectiveDateTime,
        );
        attachNote(o);
        const comps: Record<string, any>[] = [];
        if (eye.refraction.sphere !== undefined) {
          comps.push({
            code: {
              coding: [
                {
                  system: "http://snomed.info/sct",
                  code: "251795007",
                  display: "Spherical lens power",
                },
              ],
            },
            valueQuantity: {
              value: normDec(eye.refraction.sphere, 2),
              unit: "D",
              system: "http://unitsofmeasure.org",
              code: "[diop]",
            },
          });
        }
        if (eye.refraction.cylinder !== undefined) {
          comps.push({
            code: {
              coding: [
                {
                  system: "http://snomed.info/sct",
                  code: "251797004",
                  display: "Cylindrical lens power",
                },
              ],
            },
            valueQuantity: {
              value: normDec(eye.refraction.cylinder, 2),
              unit: "D",
              system: "http://unitsofmeasure.org",
              code: "[diop]",
            },
          });
        }
        if (eye.refraction.axis !== undefined) {
          comps.push({
            code: {
              coding: [
                {
                  system: "http://snomed.info/sct",
                  code: "251799001",
                  display: "Axis of cylinder",
                },
              ],
            },
            valueQuantity: {
              value: eye.refraction.axis,
              unit: "deg",
              system: "http://unitsofmeasure.org",
              code: "deg",
            },
          });
        }
        o.component = comps;
        push(o);
      }
    };
    if (v.od) emitEye(true, v.od);
    if (v.os) emitEye(false, v.os);
  }

  // 9. VisionPrescriptions + optional Pupillary Distance Observations
  for (const rx of spec.prescriptions ?? []) {
    const rxPracEntryIdx =
      rx.prescriberIndex !== undefined ? pracEntryIndices[rx.prescriberIndex] : undefined;

    const vp: Record<string, any> = {
      resourceType: "VisionPrescription",
      id: String(entry.length),
      meta: { profile: [EYE_EXAM_PROFILES.visionPrescription] },
    };
    if (rx.expires) {
      vp.extension = [{ url: EYE_EXAM_PROFILES.rxExpirationExt, valueDate: rx.expires }];
    }
    vp.status = "active";
    vp.created = rx.dateWritten;
    vp.patient = { reference: "resource:0" };
    vp.dateWritten = rx.dateWritten;
    vp.prescriber =
      rxPracEntryIdx !== undefined
        ? { reference: `resource:${rxPracEntryIdx}` }
        : structuredClone(DAR_UNKNOWN_EXTENSION);
    vp.lensSpecification = rx.lensSpecifications.map((s) => {
      const product =
        s.product === "lens"
          ? { coding: [{ system: PRODUCT_SYSTEM, code: "lens", display: "Lens" }] }
          : s.product === "contact"
            ? { coding: [{ system: PRODUCT_SYSTEM, code: "contact", display: "Contact Lens" }] }
            : s.product;
      const ls: Record<string, any> = { product, eye: s.eye };
      if (s.sphere !== undefined) ls.sphere = normDec(s.sphere, 2);
      if (s.cylinder !== undefined) ls.cylinder = normDec(s.cylinder, 2);
      if (s.axis !== undefined) ls.axis = s.axis;
      if (s.prism && s.prism.length > 0) {
        ls.prism = s.prism.map((pr) => ({ amount: normDec(pr.amount, 2), base: pr.base }));
      }
      if (s.add !== undefined) ls.add = normDec(s.add, 2);
      if (s.power !== undefined) ls.power = normDec(s.power, 2);
      if (s.backCurve !== undefined) ls.backCurve = normDec(s.backCurve, 2);
      if (s.diameter !== undefined) ls.diameter = normDec(s.diameter, 1);
      if (s.duration) {
        ls.duration = {
          value: s.duration.value,
          unit: s.duration.unit,
          system: "http://unitsofmeasure.org",
          code: s.duration.unit,
        };
      }
      if (s.color !== undefined) ls.color = s.color;
      if (s.brand !== undefined) ls.brand = s.brand;
      if (s.note !== undefined) ls.note = [{ text: s.note }];
      return ls;
    });
    push(vp);

    if (rx.pdMm !== undefined || rx.pdRightMm !== undefined || rx.pdLeftMm !== undefined) {
      const pdPerf = rxPracEntryIdx ?? examPerfIdx;
      const pdObs = makeObs(
        EYE_EXAM_PROFILES.pdObs,
        {
          coding: [
            {
              system: "http://loinc.org",
              code: "8639-7",
              display: "Eye Pupillary distance.binocular",
            },
          ],
        },
        null,
        rx.dateWritten,
        pdPerf,
      );
      if (rx.pdMm !== undefined) {
        pdObs.valueQuantity = {
          value: normDec(rx.pdMm, 1),
          unit: "mm",
          system: "http://unitsofmeasure.org",
          code: "mm",
        };
      }
      const comps: Record<string, any>[] = [];
      if (rx.pdRightMm !== undefined) {
        comps.push({
          code: { text: "Right monocular pupillary distance" },
          valueQuantity: {
            value: normDec(rx.pdRightMm, 1),
            unit: "mm",
            system: "http://unitsofmeasure.org",
            code: "mm",
          },
        });
      }
      if (rx.pdLeftMm !== undefined) {
        comps.push({
          code: { text: "Left monocular pupillary distance" },
          valueQuantity: {
            value: normDec(rx.pdLeftMm, 1),
            unit: "mm",
            system: "http://unitsofmeasure.org",
            code: "mm",
          },
        });
      }
      if (comps.length > 0) pdObs.component = comps;
      push(pdObs);
    }
  }

  return {
    resourceType: "Bundle",
    meta: { profile: [EYE_EXAM_PROFILES.bundle] },
    type: "collection",
    entry,
  };
}

export function buildEyeExamCard(spec: TestEyeExamSpec): Shc2EyeExamCardContents {
  const bundle = buildEyeExamBundle(spec);
  return spec.shlink ? { bundle, shlink: spec.shlink } : { bundle };
}
