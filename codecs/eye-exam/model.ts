/**
 * Reference TypeScript FHIR R4 Bundle builder (`toBundle` / `toDecodedOutput`) and lossless lifter
 * (`fromDecodedOutput`) for `eye-exam`. Mirrors `rust/core/src/bundle.rs` byte-for-byte.
 */

import type {
  AdministrativeGender,
  CodeableConcept,
  Coding,
  DurationUnit,
  EyeExamClinician,
  EyeExamPatient,
  EyeExamRecord,
  EyeExamShlink,
  EyeExamVisit,
  EyeMeasurement,
  EyePrescription,
  EyePrescriptionPrescriber,
  EyeSide,
  GlaucomaDiagnosis,
  LensDuration,
  LensProduct,
  LensSpec,
  Prism,
  PrismBase,
  TonometryCoding,
  TonometryMethod,
  TonometryMethodEscape,
} from "./model.d.ts";

export type {
  AdministrativeGender,
  CodeableConcept,
  Coding,
  DurationUnit,
  EyeExamClinician,
  EyeExamPatient,
  EyeExamRecord,
  EyeExamShlink,
  EyeExamVisit,
  EyeMeasurement,
  EyePrescription,
  EyePrescriptionPrescriber,
  EyeSide,
  GlaucomaDiagnosis,
  LensDuration,
  LensProduct,
  LensSpec,
  Prism,
  PrismBase,
  TonometryCoding,
  TonometryMethod,
  TonometryMethodEscape,
};

const PRODUCT_SYSTEM = "http://terminology.hl7.org/CodeSystem/ex-visionprescriptionproduct";
const EXPIRES_EXT_URL = "http://hl7.org/fhir/StructureDefinition/visionprescription-expirationDate";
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
  coding: [{ system: "http://snomed.info/sct", code: "24028007", display: "Right eye" }],
};

const BODY_SITE_OS = {
  coding: [{ system: "http://snomed.info/sct", code: "7771000", display: "Left eye" }],
};

type BuiltInTonometryMethod = Exclude<TonometryMethod, TonometryMethodEscape>;

const TONO_TO_FHIR: Record<BuiltInTonometryMethod, Record<string, unknown>> = {
  goldmann: {
    coding: [{ system: "http://snomed.info/sct", code: "389152008", display: "Goldmann applanation tonometry" }],
  },
  "icare-rebound": {
    coding: [{ system: "http://snomed.info/sct", code: "1286870002", display: "Rebound tonometry" }],
    text: "iCare rebound tonometry",
  },
  tonopen: {
    coding: [{ system: "http://snomed.info/sct", code: "252803002", display: "Applanation tonometry" }],
    text: "Tono-Pen applanation tonometry",
  },
  "non-contact-air": {
    coding: [{ system: "http://snomed.info/sct", code: "389150000", display: "Non-contact tonometry" }],
  },
  pneumatonometry: {
    coding: [{ system: "http://snomed.info/sct", code: "252804008", display: "Pneumatic tonometry" }],
  },
  perkins: {
    coding: [{ system: "http://snomed.info/sct", code: "389151001", display: "Perkins applanation tonometry" }],
  },
  other: {
    text: OTHER_TONOMETRY_TEXT,
  },
};

const SNOMED_TO_TONO: Record<string, BuiltInTonometryMethod> = {
  "389152008": "goldmann",
  "1286870002": "icare-rebound",
  "252803002": "tonopen",
  "389150000": "non-contact-air",
  "252804008": "pneumatonometry",
  "389151001": "perkins",
};

function tonometryMethodToFhir(m: TonometryMethod): Record<string, unknown> {
  if (typeof m === "string") return TONO_TO_FHIR[m];
  const out: Record<string, unknown> = {};
  if (m.coding && m.coding.length > 0) {
    const c = m.coding[0];
    const cObj: Record<string, unknown> = { system: c.system, code: c.code };
    if (c.display !== undefined) cObj.display = c.display;
    out.coding = [cObj];
  }
  if (m.text !== undefined) out.text = m.text;
  return out;
}

function tonometryMethodFromFhir(method: any): TonometryMethod | undefined {
  if (!method) return undefined;
  const c0 = method.coding?.[0];
  if (c0?.system === "http://snomed.info/sct" && c0.code in SNOMED_TO_TONO) {
    return SNOMED_TO_TONO[c0.code];
  }
  if (!c0 && method.text === OTHER_TONOMETRY_TEXT) {
    return "other";
  }
  const esc: TonometryMethodEscape = {};
  if (c0) {
    const tc: TonometryCoding = { system: c0.system, code: c0.code };
    if (c0.display !== undefined) tc.display = c0.display;
    esc.coding = [tc];
  }
  if (method.text !== undefined) esc.text = method.text;
  return esc;
}

const DX_TO_FHIR: Record<
  GlaucomaDiagnosis,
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
    code: { coding: [{ system: "http://snomed.info/sct", code: "373413006", display: "Glaucoma suspect" }] },
  },
  poag: {
    clinical: true,
    verCode: "confirmed",
    verDisplay: "Confirmed",
    code: {
      coding: [{ system: "http://snomed.info/sct", code: "77075001", display: "Primary open angle glaucoma" }],
    },
  },
  pacg: {
    clinical: true,
    verCode: "confirmed",
    verDisplay: "Confirmed",
    code: {
      coding: [{ system: "http://snomed.info/sct", code: "392289008", display: "Primary angle-closure glaucoma" }],
    },
  },
  ntg: {
    clinical: true,
    verCode: "confirmed",
    verDisplay: "Confirmed",
    code: { coding: [{ system: "http://snomed.info/sct", code: "50485007", display: "Low tension glaucoma" }] },
  },
  secondary: {
    clinical: true,
    verCode: "confirmed",
    verDisplay: "Confirmed",
    code: { coding: [{ system: "http://snomed.info/sct", code: "95717004", display: "Secondary glaucoma" }] },
  },
  "ocular-hypertension": {
    clinical: true,
    verCode: "confirmed",
    verDisplay: "Confirmed",
    code: { coding: [{ system: "http://snomed.info/sct", code: "4210003", display: "Ocular hypertension" }] },
  },
};

function ccToFhir(cc: CodeableConcept): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  if (cc.coding && cc.coding.length > 0) {
    out.coding = cc.coding.map((c) => {
      const cObj: Record<string, unknown> = {};
      if (c.system !== undefined) cObj.system = c.system;
      if (c.code !== undefined) cObj.code = c.code;
      if (c.display !== undefined) cObj.display = c.display;
      return cObj;
    });
  }
  if (cc.text !== undefined) out.text = cc.text;
  return out;
}

function ccFromFhir(raw: any): CodeableConcept {
  const out: CodeableConcept = {};
  if (Array.isArray(raw?.coding) && raw.coding.length > 0) {
    out.coding = raw.coding.map((c: any) => {
      const co: Coding = {};
      if (c.system !== undefined) co.system = c.system;
      if (c.code !== undefined) co.code = c.code;
      if (c.display !== undefined) co.display = c.display;
      return co;
    });
  }
  if (raw?.text !== undefined) out.text = raw.text;
  return out;
}

function dxFromFhir(cond: any): GlaucomaDiagnosis | CodeableConcept | undefined {
  const codeObj = cond?.code;
  if (!codeObj) return undefined;
  const verCode = cond?.verificationStatus?.coding?.[0]?.code;
  const codings = codeObj.coding;
  if (Array.isArray(codings) && codings.length === 1) {
    const c0 = codings[0];
    if (c0?.system === "http://snomed.info/sct" && c0.code in SNOMED_TO_DX) {
      const candidate = SNOMED_TO_DX[c0.code]!;
      const expected = DX_TO_FHIR[candidate];
      if (
        verCode === expected.verCode &&
        JSON.stringify(codeObj) === JSON.stringify(expected.code)
      ) {
        return candidate;
      }
    }
  }
  return ccFromFhir(codeObj);
}

function productToFhir(p: LensProduct | CodeableConcept): Record<string, unknown> {
  if (p === "lens") {
    return { coding: [{ system: PRODUCT_SYSTEM, code: "lens", display: "Lens" }] };
  }
  if (p === "contact") {
    return { coding: [{ system: PRODUCT_SYSTEM, code: "contact", display: "Contact Lens" }] };
  }
  return ccToFhir(p);
}

function productFromFhir(raw: any): LensProduct | CodeableConcept {
  const codings = raw?.coding;
  if (Array.isArray(codings) && codings.length === 1 && raw?.text === undefined) {
    const c0 = codings[0];
    if (c0?.system === PRODUCT_SYSTEM) {
      if (c0.code === "lens" && c0.display === "Lens") return "lens";
      if (c0.code === "contact" && c0.display === "Contact Lens") return "contact";
    }
  }
  return ccFromFhir(raw);
}

const SNOMED_TO_DX: Record<string, GlaucomaDiagnosis> = {
  "23986001": "none",
  "373413006": "suspect",
  "77075001": "poag",
  "392289008": "pacg",
  "50485007": "ntg",
  "95717004": "secondary",
  "4210003": "ocular-hypertension",
};

/** Exact decimal value from scaled integer (avoiding floating-point noise like 16.500000000000004). */
function fromTenths(v: number): number {
  return Number((v / 10).toFixed(1));
}
function fromHundredths(v: number): number {
  return Number((v / 100).toFixed(2));
}
function normDec(v: number, dp: number): number {
  const n = Number(v.toFixed(dp));
  return Object.is(n, -0) ? 0 : n;
}

export function toBundle(rec: EyeExamRecord): Record<string, any> {
  const entry: Record<string, any>[] = [];
  const push = (resource: Record<string, any>) => {
    const idx = entry.length;
    entry.push({ fullUrl: `resource:${idx}`, resource });
    return idx;
  };

  // 1. Patient
  const pat: Record<string, any> = { resourceType: "Patient", id: "0" };
  if (rec.patient.family || (rec.patient.given && rec.patient.given.length > 0)) {
    const nameObj: Record<string, any> = {};
    if (rec.patient.family) nameObj.family = rec.patient.family;
    if (rec.patient.given && rec.patient.given.length > 0) nameObj.given = [...rec.patient.given];
    pat.name = [nameObj];
  }
  if (rec.patient.gender) pat.gender = rec.patient.gender;
  if (rec.patient.birthDate) pat.birthDate = rec.patient.birthDate;
  push(pat);

  // 2. Clinician / Clinic
  let clinicianPracIdx: number | undefined;
  let perfIdx: number | undefined;
  if (rec.clinician) {
    const c = rec.clinician;
    const emitPrac = Boolean(c.name || c.npi || (!c.clinicName && c.phone));
    if (emitPrac) {
      const id = String(entry.length);
      const prac: Record<string, any> = { resourceType: "Practitioner", id };
      if (c.npi) prac.identifier = [{ system: "http://hl7.org/fhir/sid/us-npi", value: c.npi }];
      if (c.name) prac.name = [{ text: c.name }];
      if (!c.clinicName && c.phone) prac.telecom = [{ system: "phone", value: c.phone }];
      clinicianPracIdx = push(prac);
      perfIdx = clinicianPracIdx;
    }
    if (c.clinicName) {
      const id = String(entry.length);
      const org: Record<string, any> = { resourceType: "Organization", id, name: c.clinicName };
      if (c.phone) org.telecom = [{ system: "phone", value: c.phone }];
      const orgIdx = push(org);
      if (perfIdx === undefined) perfIdx = orgIdx;
    }
  }

  // 3. Condition (glaucomaDiagnosis)
  if (rec.glaucomaDiagnosis) {
    const isCustom = typeof rec.glaucomaDiagnosis !== "string";
    const d = isCustom
      ? {
          clinical: true,
          verCode: "confirmed",
          verDisplay: "Confirmed",
          code: ccToFhir(rec.glaucomaDiagnosis as CodeableConcept),
        }
      : DX_TO_FHIR[rec.glaucomaDiagnosis as GlaucomaDiagnosis];
    const cond: Record<string, any> = { resourceType: "Condition", id: String(entry.length) };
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

  // 4. MedicationStatement (dropRegimen)
  if (rec.dropRegimen) {
    push({
      resourceType: "MedicationStatement",
      id: String(entry.length),
      status: "active",
      medicationCodeableConcept: { text: rec.dropRegimen },
      subject: { reference: "resource:0" },
      dosage: [
        {
          route: {
            coding: [{ system: "http://snomed.info/sct", code: "54485002", display: "Ophthalmic route" }],
          },
        },
      ],
    });
  }

  // 5. Target IOP Goals
  const addGoal = (isOd: boolean, target: number) => {
    push({
      resourceType: "Goal",
      id: String(entry.length),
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
                display: isOd ? "Right eye Intraocular pressure" : "Left eye Intraocular pressure",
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
  if (rec.targetIopOdMmHg !== undefined) addGoal(true, rec.targetIopOdMmHg);
  if (rec.targetIopOsMmHg !== undefined) addGoal(false, rec.targetIopOsMmHg);

  // 6. Pachymetry Observations
  const makeObs = (
    code: Record<string, any>,
    isOd: boolean | null,
    eff?: string,
    obsPerfIdx: number | undefined = perfIdx,
  ): Record<string, any> => {
    const obs: Record<string, any> = {
      resourceType: "Observation",
      id: String(entry.length),
      status: "final",
      category: OBS_EXAM_CAT,
      code,
      subject: { reference: "resource:0" },
    };
    if (eff) obs.effectiveDateTime = eff;
    if (obsPerfIdx !== undefined) obs.performer = [{ reference: `resource:${obsPerfIdx}` }];
    if (isOd !== null) obs.bodySite = isOd ? BODY_SITE_OD : BODY_SITE_OS;
    return obs;
  };

  if (rec.pachymetryOdUm !== undefined) {
    const o = makeObs(
      {
        coding: [
          {
            system: "http://loinc.org",
            code: "79825-6",
            display: "Corneal thickness Right cornea by Pachymetry",
          },
        ],
      },
      true,
    );
    o.valueQuantity = { value: rec.pachymetryOdUm, unit: "um", system: "http://unitsofmeasure.org", code: "um" };
    push(o);
  }
  if (rec.pachymetryOsUm !== undefined) {
    const o = makeObs(
      {
        coding: [
          {
            system: "http://loinc.org",
            code: "79826-4",
            display: "Corneal thickness Left cornea by Pachymetry",
          },
        ],
      },
      false,
    );
    o.valueQuantity = { value: rec.pachymetryOsUm, unit: "um", system: "http://unitsofmeasure.org", code: "um" };
    push(o);
  }

  // 7. Per-visit, per-eye Observations
  for (const v of rec.visits) {
    const eff = v.timeHhMm ? `${v.date}T${v.timeHhMm}:00Z` : v.date;
    let notePending: string | undefined = v.note;
    const attachNote = (o: Record<string, any>) => {
      if (notePending !== undefined) {
        o.note = [{ text: notePending }];
        notePending = undefined;
      }
    };
    const emitEye = (isOd: boolean, eye: EyeMeasurement) => {
      if (eye.iopMmHgTenths !== undefined) {
        const o = makeObs(
          {
            coding: [
              {
                system: "http://loinc.org",
                code: isOd ? "79892-6" : "79893-4",
                display: isOd ? "Right eye Intraocular pressure" : "Left eye Intraocular pressure",
              },
              { system: "http://snomed.info/sct", code: "41633001", display: "Intraocular pressure" },
            ],
          },
          isOd,
          eff,
        );
        o.valueQuantity = {
          value: fromTenths(eye.iopMmHgTenths),
          unit: "mmHg",
          system: "http://unitsofmeasure.org",
          code: "mm[Hg]",
        };
        if (eye.tonometryMethod !== undefined) o.method = tonometryMethodToFhir(eye.tonometryMethod);
        attachNote(o);
        push(o);
      }
      if (eye.vaUncorrectedLogMarHundredths !== undefined) {
        const o = makeObs(
          {
            coding: [
              {
                system: "http://loinc.org",
                code: isOd ? "79882-7" : "79883-5",
                display: isOd
                  ? "Visual acuity uncorrected Right eye"
                  : "Visual acuity uncorrected Left eye",
              },
            ],
            text: "Visual acuity uncorrected (LogMAR)",
          },
          isOd,
          eff,
        );
        o.valueQuantity = {
          value: fromHundredths(eye.vaUncorrectedLogMarHundredths),
          unit: "LogMAR",
          system: "http://unitsofmeasure.org",
          code: "{LogMAR}",
        };
        attachNote(o);
        o.component = [
          {
            code: { text: "Snellen equivalent (derived)" },
            valueString: snellenFromLogMarHundredths(eye.vaUncorrectedLogMarHundredths),
          },
        ];
        push(o);
      }
      if (eye.vaCorrectedLogMarHundredths !== undefined) {
        const o = makeObs(
          {
            coding: [
              {
                system: "http://loinc.org",
                code: isOd ? "79880-1" : "79881-9",
                display: isOd
                  ? "Visual acuity best corrected Right eye"
                  : "Visual acuity best corrected Left eye",
              },
            ],
            text: "Visual acuity best corrected (LogMAR)",
          },
          isOd,
          eff,
        );
        o.valueQuantity = {
          value: fromHundredths(eye.vaCorrectedLogMarHundredths),
          unit: "LogMAR",
          system: "http://unitsofmeasure.org",
          code: "{LogMAR}",
        };
        attachNote(o);
        o.component = [
          {
            code: { text: "Snellen equivalent (derived)" },
            valueString: snellenFromLogMarHundredths(eye.vaCorrectedLogMarHundredths),
          },
        ];
        push(o);
      }
      if (eye.cupToDiscTenths !== undefined) {
        const o = makeObs(
          {
            coding: [
              {
                system: "http://loinc.org",
                code: isOd ? "71485-7" : "71484-0",
                display: isOd ? "Right optic nerve Cup-disc ratio" : "Left optic nerve Cup-disc ratio",
              },
            ],
          },
          isOd,
          eff,
        );
        o.valueQuantity = {
          value: fromTenths(eye.cupToDiscTenths),
          unit: "{ratio}",
          system: "http://unitsofmeasure.org",
          code: "{ratio}",
        };
        attachNote(o);
        push(o);
      }
      if (eye.vfMdTenthsDb !== undefined) {
        const o = makeObs(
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
          eff,
        );
        o.valueQuantity = {
          value: fromTenths(eye.vfMdTenthsDb),
          unit: "dB",
          system: "http://unitsofmeasure.org",
          code: "dB",
        };
        attachNote(o);
        push(o);
      }
      if (eye.vfPsdTenthsDb !== undefined) {
        const o = makeObs(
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
          eff,
        );
        o.valueQuantity = {
          value: fromTenths(eye.vfPsdTenthsDb),
          unit: "dB",
          system: "http://unitsofmeasure.org",
          code: "dB",
        };
        attachNote(o);
        push(o);
      }
      if (eye.rnflAvgUm !== undefined) {
        const o = makeObs(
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
          eff,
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
    };
    if (v.od) emitEye(true, v.od);
    if (v.os) emitEye(false, v.os);
  }

  // 8. Per-prescription VisionPrescription (+ optional prescriber Practitioner & PD Observation)
  for (const rx of rec.prescriptions ?? []) {
    let rxPrescriberIdx: number | undefined = clinicianPracIdx;
    if (rx.prescriber) {
      const pid = String(entry.length);
      const prac: Record<string, any> = { resourceType: "Practitioner", id: pid };
      if (rx.prescriber.npi) {
        prac.identifier = [{ system: "http://hl7.org/fhir/sid/us-npi", value: rx.prescriber.npi }];
      }
      if (rx.prescriber.name) {
        prac.name = [{ text: rx.prescriber.name }];
      }
      rxPrescriberIdx = push(prac);
    }

    const vp: Record<string, any> = {
      resourceType: "VisionPrescription",
      id: String(entry.length),
    };
    if (rx.expires) {
      vp.extension = [{ url: EXPIRES_EXT_URL, valueDate: rx.expires }];
    }
    vp.status = "active";
    vp.created = rx.dateWritten;
    vp.patient = { reference: "resource:0" };
    vp.dateWritten = rx.dateWritten;
    if (rxPrescriberIdx !== undefined) {
      vp.prescriber = { reference: `resource:${rxPrescriberIdx}` };
    }
    vp.lensSpecification = rx.lensSpecifications.map((s) => {
      const ls: Record<string, any> = {
        product: productToFhir(s.product),
        eye: s.eye,
      };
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
      const pdObs = makeObs(
        { coding: [{ system: "http://loinc.org", code: "79886-8", display: "Pupillary distance" }] },
        null,
        rx.dateWritten,
        rxPrescriberIdx ?? perfIdx,
      );
      if (rx.pdMm !== undefined) {
        pdObs.valueQuantity = {
          value: normDec(rx.pdMm, 1),
          unit: "mm",
          system: "http://unitsofmeasure.org",
          code: "mm",
        };
      }
      if (rx.pdRightMm !== undefined || rx.pdLeftMm !== undefined) {
        const comp: Record<string, any>[] = [];
        if (rx.pdRightMm !== undefined) {
          comp.push({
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
          comp.push({
            code: { text: "Left monocular pupillary distance" },
            valueQuantity: {
              value: normDec(rx.pdLeftMm, 1),
              unit: "mm",
              system: "http://unitsofmeasure.org",
              code: "mm",
            },
          });
        }
        pdObs.component = comp;
      }
      push(pdObs);
    }
  }

  return { resourceType: "Bundle", type: "collection", entry };
}

export function toDecodedOutput(rec: EyeExamRecord): Record<string, any> {
  const bundle = toBundle(rec);
  if (!rec.shlink) return bundle;
  const shlink: Record<string, any> = { url: rec.shlink.url, key: rec.shlink.key };
  if (rec.shlink.exp !== undefined) shlink.exp = rec.shlink.exp;
  if (rec.shlink.flag !== undefined) shlink.flag = rec.shlink.flag;
  if (rec.shlink.label !== undefined) shlink.label = rec.shlink.label;
  return { bundle, shlink };
}

/** Losslessly lifts a decoded FHIR R4 Bundle (and optional `shlink`) back to an `EyeExamRecord`. */
export function fromDecodedOutput(bundle: Record<string, any>, shlink?: EyeExamShlink): EyeExamRecord {
  const entries: any[] = bundle.entry ?? [];
  const patient: EyeExamPatient = {};
  const clinician: EyeExamClinician = {};
  let hasClinician = false;
  let targetIopOdMmHg: number | undefined;
  let targetIopOsMmHg: number | undefined;
  let pachymetryOdUm: number | undefined;
  let pachymetryOsUm: number | undefined;
  let glaucomaDiagnosis: GlaucomaDiagnosis | CodeableConcept | undefined;
  let dropRegimen: string | undefined;

  // Map every Practitioner by fullUrl and classify whether resource:1 is the top-level clinician.
  const pracByUrl = new Map<string, any>();
  let hasOrg = false;
  let nonPdObsRefsRes1 = false;
  let vpRefRes1Count = 0;
  for (const e of entries) {
    const r = e.resource;
    if (!r) continue;
    if (r.resourceType === "Practitioner") {
      pracByUrl.set(e.fullUrl, r);
    } else if (r.resourceType === "Organization") {
      hasOrg = true;
    } else if (r.resourceType === "Observation") {
      const code = r.code?.coding?.[0]?.code;
      if (code !== "79886-8" && r.performer?.[0]?.reference === "resource:1") {
        nonPdObsRefsRes1 = true;
      }
    } else if (r.resourceType === "VisionPrescription") {
      if (r.prescriber?.reference === "resource:1") vpRefRes1Count++;
    }
  }

  const res1Prac = entries[1]?.resource?.resourceType === "Practitioner" ? entries[1].resource : null;
  const hasTopClinicianPrac = Boolean(
    res1Prac &&
      (res1Prac.telecom?.length > 0 ||
        hasOrg ||
        nonPdObsRefsRes1 ||
        vpRefRes1Count > 1 ||
        entries[2]?.resource?.resourceType !== "VisionPrescription"),
  );

  const visits: EyeExamVisit[] = [];
  const prescriptions: EyePrescription[] = [];
  let curVisitKey: string | undefined;
  let curVisit: EyeExamVisit | undefined;
  let lastRx: EyePrescription | undefined;

  for (const e of entries) {
    const r = e.resource;
    if (!r) continue;
    if (r.resourceType === "Patient") {
      const n0 = r.name?.[0];
      if (n0?.family) patient.family = n0.family;
      if (n0?.given?.length) patient.given = [...n0.given];
      if (r.birthDate) patient.birthDate = r.birthDate;
      if (r.gender) patient.gender = r.gender as AdministrativeGender;
    } else if (r.resourceType === "Practitioner") {
      if (e.fullUrl === "resource:1" && hasTopClinicianPrac) {
        hasClinician = true;
        if (r.name?.[0]?.text) clinician.name = r.name[0].text;
        if (r.identifier?.[0]?.value) clinician.npi = r.identifier[0].value;
        if (r.telecom?.[0]?.value) clinician.phone = r.telecom[0].value;
      }
    } else if (r.resourceType === "Organization") {
      hasClinician = true;
      if (r.name) clinician.clinicName = r.name;
      if (r.telecom?.[0]?.value) clinician.phone = r.telecom[0].value;
    } else if (r.resourceType === "Condition") {
      glaucomaDiagnosis = dxFromFhir(r);
    } else if (r.resourceType === "MedicationStatement") {
      if (r.medicationCodeableConcept?.text) dropRegimen = r.medicationCodeableConcept.text;
    } else if (r.resourceType === "Goal") {
      const c = r.target?.[0]?.measure?.coding?.[0]?.code;
      const val = r.target?.[0]?.detailRange?.high?.value;
      if (c === "79892-6") targetIopOdMmHg = val;
      else if (c === "79893-4") targetIopOsMmHg = val;
    } else if (r.resourceType === "VisionPrescription") {
      const lensSpecifications: LensSpec[] = (r.lensSpecification ?? []).map((ls: any) => {
        const spec: LensSpec = {
          product: productFromFhir(ls.product),
          eye: ls.eye as EyeSide,
        };
        if (ls.sphere !== undefined) spec.sphere = ls.sphere;
        if (ls.cylinder !== undefined) spec.cylinder = ls.cylinder;
        if (ls.axis !== undefined) spec.axis = ls.axis;
        if (ls.add !== undefined) spec.add = ls.add;
        if (ls.prism?.length) {
          spec.prism = ls.prism.map((p: any) => ({ amount: p.amount, base: p.base as PrismBase }));
        }
        if (ls.power !== undefined) spec.power = ls.power;
        if (ls.backCurve !== undefined) spec.backCurve = ls.backCurve;
        if (ls.diameter !== undefined) spec.diameter = ls.diameter;
        if (ls.duration) {
          spec.duration = { value: ls.duration.value, unit: ls.duration.code as DurationUnit };
        }
        if (ls.color !== undefined) spec.color = ls.color;
        if (ls.brand !== undefined) spec.brand = ls.brand;
        if (ls.note?.[0]?.text !== undefined) spec.note = ls.note[0].text;
        return spec;
      });
      const rx: EyePrescription = {
        dateWritten: r.dateWritten,
        lensSpecifications,
      };
      const expExt = r.extension?.find((ext: any) => ext.url === EXPIRES_EXT_URL);
      if (expExt?.valueDate) rx.expires = expExt.valueDate;
      const pref = r.prescriber?.reference;
      if (pref && (!hasTopClinicianPrac || pref !== "resource:1")) {
        const pr = pracByUrl.get(pref);
        if (pr) {
          const prescriber: EyePrescriptionPrescriber = {};
          if (pr.name?.[0]?.text) prescriber.name = pr.name[0].text;
          if (pr.identifier?.[0]?.value) prescriber.npi = pr.identifier[0].value;
          rx.prescriber = prescriber;
        }
      }
      prescriptions.push(rx);
      lastRx = rx;
    } else if (r.resourceType === "Observation") {
      const code = r.code?.coding?.[0]?.code;
      if (code === "79825-6") {
        pachymetryOdUm = r.valueQuantity.value;
        continue;
      }
      if (code === "79826-4") {
        pachymetryOsUm = r.valueQuantity.value;
        continue;
      }
      if (code === "79886-8") {
        if (lastRx) {
          if (r.valueQuantity?.value !== undefined) lastRx.pdMm = r.valueQuantity.value;
          for (const c of r.component ?? []) {
            const label = String(c?.code?.text ?? "").toLowerCase();
            if (label.includes("right")) lastRx.pdRightMm = c.valueQuantity.value;
            else if (label.includes("left")) lastRx.pdLeftMm = c.valueQuantity.value;
          }
        }
        continue;
      }
      const eff: string = r.effectiveDateTime;
      const side = r.bodySite?.coding?.[0]?.code === "24028007" ? "od" : "os";
      const val: number = r.valueQuantity.value;
      const isNewVisit =
        curVisitKey !== eff ||
        (curVisit && side === "od" && curVisit.os !== undefined) ||
        (curVisit &&
          curVisit[side] !== undefined &&
          (code === "79892-6" || code === "79893-4") &&
          curVisit[side]!.iopMmHgTenths !== undefined);
      if (!curVisit || isNewVisit) {
        const date = eff.slice(0, 10);
        const timeHhMm = eff.length >= 16 ? eff.slice(11, 16) : undefined;
        curVisit = { date };
        if (timeHhMm) curVisit.timeHhMm = timeHhMm;
        visits.push(curVisit);
        curVisitKey = eff;
      }
      if (!curVisit[side]) curVisit[side] = {};
      const eye = curVisit[side]!;
      if (code === "79892-6" || code === "79893-4") {
        eye.iopMmHgTenths = Math.round(val * 10);
        const tm = tonometryMethodFromFhir(r.method);
        if (tm !== undefined) eye.tonometryMethod = tm;
      } else if (code === "79882-7" || code === "79883-5") {
        eye.vaUncorrectedLogMarHundredths = Math.round(val * 100);
      } else if (code === "79880-1" || code === "79881-9") {
        eye.vaCorrectedLogMarHundredths = Math.round(val * 100);
      } else if (code === "71485-7" || code === "71484-0") {
        eye.cupToDiscTenths = Math.round(val * 10);
      } else if (code === "vf-mean-deviation") {
        eye.vfMdTenthsDb = Math.round(val * 10);
      } else if (code === "vf-pattern-std-dev") {
        eye.vfPsdTenthsDb = Math.round(val * 10);
      } else if (code === "oct-rnfl-avg-thickness") {
        eye.rnflAvgUm = val;
      }
      if (r.note?.[0]?.text && !curVisit.note) {
        curVisit.note = r.note[0].text;
      }
    }
  }

  const out: EyeExamRecord = { patient, visits };
  if (hasClinician) out.clinician = clinician;
  if (targetIopOdMmHg !== undefined) out.targetIopOdMmHg = targetIopOdMmHg;
  if (targetIopOsMmHg !== undefined) out.targetIopOsMmHg = targetIopOsMmHg;
  if (pachymetryOdUm !== undefined) out.pachymetryOdUm = pachymetryOdUm;
  if (pachymetryOsUm !== undefined) out.pachymetryOsUm = pachymetryOsUm;
  if (glaucomaDiagnosis !== undefined) out.glaucomaDiagnosis = glaucomaDiagnosis;
  if (dropRegimen !== undefined) out.dropRegimen = dropRegimen;
  if (prescriptions.length > 0) out.prescriptions = prescriptions;
  if (shlink !== undefined) out.shlink = { ...shlink };
  return out;
}
