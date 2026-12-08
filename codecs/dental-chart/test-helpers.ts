/**
 * Test & fixture builders for Full FHIR Lockdown `dental-chart` (`{ bundle?, shlink? }`).
 * Mirrors `rust/core/src/bundle.rs` canonical FHIR R4 emission so tests and fixture generators
 * can construct closed `Shc2DentalChartBundle` and `Shc2DentalChartCardContents` objects
 * ergonomically and verify exact parity with `dental-chart.wasm`.
 */

import type {
  Shc2DentalChartBundle,
  Shc2DentalChartBundleEntry,
  Shc2DentalChartCardContents,
  Shc2DentalChartCodeableConcept,
  Shc2DentalChartObservation,
  Shc2DentalChartObsComponent,
  Shc2DentalChartSurfaceCC,
  ShlInput,
} from "./model.d.ts";

export const CODE_SYSTEM = "https://lab.smarthealth.cards/CodeSystem/dental-chart";
export const CODEC_PROVENANCE_SYSTEM = "https://lab.smarthealth.cards/CodeSystem/codec-provenance";
export const CODEC_DERIVED_CODE = "codec-derived";
export const CODEC_DERIVED_DISPLAY =
  "Computed deterministically by WASM codec from charted tooth findings";
export const SNOMED_SYSTEM = "http://snomed.info/sct";
export const EX_TOOTH_SYSTEM = "http://terminology.hl7.org/CodeSystem/ex-tooth";
export const ADA_UNIVERSAL_SYSTEM =
  "http://terminology.hl7.org/CodeSystem/ADAUniversalToothDesignationSystem";
export const UCUM_SYSTEM = "http://unitsofmeasure.org";
export const OBS_CATEGORY_SYSTEM = "http://terminology.hl7.org/CodeSystem/observation-category";

export const SNOMED_PERIO_POCKET_DEPTH = "286546002";
export const SNOMED_DENTAL_CARIES = "80967001";

export const DENTAL_PROFILES = {
  bundle: "https://lab.smarthealth.cards/StructureDefinition/shc2-dental-chart-bundle",
  patient: "https://lab.smarthealth.cards/StructureDefinition/shc2-dental-chart-patient",
  practitioner: "https://lab.smarthealth.cards/StructureDefinition/shc2-dental-chart-practitioner",
  perioSummary: "https://lab.smarthealth.cards/StructureDefinition/shc2-dental-chart-perio-summary",
  toothStatus: "https://lab.smarthealth.cards/StructureDefinition/shc2-dental-chart-tooth-status",
  perio: "https://lab.smarthealth.cards/StructureDefinition/shc2-dental-chart-perio",
  caries: "https://lab.smarthealth.cards/StructureDefinition/shc2-dental-chart-caries",
  restoration: "https://lab.smarthealth.cards/StructureDefinition/shc2-dental-chart-restoration",
} as const;

export type ToothStatus = "present" | "missing" | "implant" | "unerupted" | "root-tip";
export type Surface = "M" | "O" | "D" | "B" | "L" | "I" | "F" | "R";
export type RestorativeKind =
  | "amalgam"
  | "composite"
  | "crown"
  | "veneer"
  | "pontic"
  | "root-canal"
  | "sealant";

export const TOOTH_STATUSES: readonly ToothStatus[] = [
  "present",
  "missing",
  "implant",
  "unerupted",
  "root-tip",
] as const;

export const SURFACES: readonly Surface[] = ["M", "O", "D", "B", "L", "I", "F", "R"] as const;

export const RESTORATIVE_KINDS: readonly RestorativeKind[] = [
  "amalgam",
  "composite",
  "crown",
  "veneer",
  "pontic",
  "root-canal",
  "sealant",
] as const;

export const PROBE_SITES = ["MB", "B", "DB", "ML", "L", "DL"] as const;
export type ProbeSite = (typeof PROBE_SITES)[number];

const SITE_DISPLAYS: Record<ProbeSite, string> = {
  MB: "Mesio-buccal (MB)",
  B: "Mid-buccal (B)",
  DB: "Disto-buccal (DB)",
  ML: "Mesio-lingual (ML)",
  L: "Mid-lingual (L)",
  DL: "Disto-lingual (DL)",
};

const SURFACE_DISPLAYS: Record<Surface, string> = {
  M: "Mesial",
  O: "Occlusal",
  D: "Distal",
  B: "Buccal",
  L: "Lingual/Palatal",
  I: "Incisal",
  F: "Facial/Labial",
  R: "Root/Cervical",
};

const STATUS_DISPLAYS: Record<ToothStatus, string> = {
  present: "Present",
  missing: "Missing",
  implant: "Dental implant",
  unerupted: "Unerupted",
  "root-tip": "Retained root tip",
};

const RESTORATION_DISPLAYS: Record<RestorativeKind, string> = {
  amalgam: "Amalgam restoration",
  composite: "Composite restoration",
  crown: "Dental crown",
  veneer: "Dental veneer",
  pontic: "Bridge pontic",
  "root-canal": "Root canal therapy",
  sealant: "Dental sealant",
};

export interface ToothInfo {
  universal: number;
  fdi: string;
  sctid: string;
  display: string;
}

/**
 * Complete 32-tooth permanent adult dentition mapping:
 * Universal Numbering (1..32) <-> HL7 THO ex-tooth FDI (11..48) <-> SNOMED CT body structure SCTIDs.
 */
export const TEETH_INFO: readonly ToothInfo[] = [
  // Q1: Maxillary Right (Universal 1..8, FDI 18..11)
  { universal: 1, fdi: "18", sctid: "68085002", display: "Structure of permanent maxillary right third molar tooth" },
  { universal: 2, fdi: "17", sctid: "863902006", display: "Structure of permanent maxillary right second molar tooth" },
  { universal: 3, fdi: "16", sctid: "865995000", display: "Structure of permanent maxillary right first molar tooth" },
  { universal: 4, fdi: "15", sctid: "36492000", display: "Structure of permanent maxillary right second premolar tooth" },
  { universal: 5, fdi: "14", sctid: "57826002", display: "Structure of permanent maxillary right first premolar tooth" },
  { universal: 6, fdi: "13", sctid: "860767006", display: "Structure of permanent maxillary right canine tooth" },
  { universal: 7, fdi: "12", sctid: "424877001", display: "Structure of permanent maxillary right lateral incisor tooth" },
  { universal: 8, fdi: "11", sctid: "422653006", display: "Structure of permanent maxillary right central incisor tooth" },
  // Q2: Maxillary Left (Universal 9..16, FDI 21..28)
  { universal: 9, fdi: "21", sctid: "424399000", display: "Structure of permanent maxillary left central incisor tooth" },
  { universal: 10, fdi: "22", sctid: "423185002", display: "Structure of permanent maxillary left lateral incisor tooth" },
  { universal: 11, fdi: "23", sctid: "860780009", display: "Structure of permanent maxillary left canine tooth" },
  { universal: 12, fdi: "24", sctid: "61897005", display: "Structure of permanent maxillary left first premolar tooth" },
  { universal: 13, fdi: "25", sctid: "23226009", display: "Structure of permanent maxillary left second premolar tooth" },
  { universal: 14, fdi: "26", sctid: "865988009", display: "Structure of permanent maxillary left first molar tooth" },
  { universal: 15, fdi: "27", sctid: "863901004", display: "Structure of permanent maxillary left second molar tooth" },
  { universal: 16, fdi: "28", sctid: "87704003", display: "Structure of permanent maxillary left third molar tooth" },
  // Q3: Mandibular Left (Universal 17..24, FDI 38..31)
  { universal: 17, fdi: "38", sctid: "74344005", display: "Structure of permanent mandibular left third molar tooth" },
  { universal: 18, fdi: "37", sctid: "863898000", display: "Structure of permanent mandibular left second molar tooth" },
  { universal: 19, fdi: "36", sctid: "866006002", display: "Structure of permanent mandibular left first molar tooth" },
  { universal: 20, fdi: "35", sctid: "24573005", display: "Structure of permanent mandibular left second premolar tooth" },
  { universal: 21, fdi: "34", sctid: "2400006", display: "Structure of permanent mandibular left first premolar tooth" },
  { universal: 22, fdi: "33", sctid: "860782001", display: "Structure of permanent mandibular left canine tooth" },
  { universal: 23, fdi: "32", sctid: "423331005", display: "Structure of permanent mandibular left lateral incisor tooth" },
  { universal: 24, fdi: "31", sctid: "425106001", display: "Structure of permanent mandibular left central incisor tooth" },
  // Q4: Mandibular Right (Universal 25..32, FDI 41..48)
  { universal: 25, fdi: "41", sctid: "424575004", display: "Structure of permanent mandibular right central incisor tooth" },
  { universal: 26, fdi: "42", sctid: "423937004", display: "Structure of permanent mandibular right lateral incisor tooth" },
  { universal: 27, fdi: "43", sctid: "860785004", display: "Structure of permanent mandibular right canine tooth" },
  { universal: 28, fdi: "44", sctid: "80140008", display: "Structure of permanent mandibular right first premolar tooth" },
  { universal: 29, fdi: "45", sctid: "8873007", display: "Structure of permanent mandibular right second premolar tooth" },
  { universal: 30, fdi: "46", sctid: "866005003", display: "Structure of permanent mandibular right first molar tooth" },
  { universal: 31, fdi: "47", sctid: "863899008", display: "Structure of permanent mandibular right second molar tooth" },
  { universal: 32, fdi: "48", sctid: "38994002", display: "Structure of permanent mandibular right third molar tooth" },
] as const;

export interface ToothRestorationSpec {
  kind: RestorativeKind | Shc2DentalChartCodeableConcept;
  surfaces?: Array<Surface | Shc2DentalChartCodeableConcept>;
}

export interface ToothFindingSpec {
  tooth: number;
  status: ToothStatus | Shc2DentalChartCodeableConcept;
  probingMm?: [number, number, number, number, number, number];
  marginMm?: [number, number, number, number, number, number];
  bop?: [boolean, boolean, boolean, boolean, boolean, boolean];
  mobility?: 0 | 1 | 2 | 3;
  furcation?: 0 | 1 | 2 | 3;
  caries?: Array<Surface | Shc2DentalChartCodeableConcept>;
  restorations?: ToothRestorationSpec[];
}

export interface DentalChartSpec {
  patient: {
    family?: string;
    given?: string[];
    birthDate?: string;
  };
  provider?: {
    name: string;
  };
  examDate: string;
  teeth: ToothFindingSpec[];
  note?: string;
  shlink?: ShlInput;
}

export interface PeriodontalSummary {
  teethPresent: number;
  teethMissing: number;
  teethImplants: number;
  sitesProbed: number;
  bopSites: number;
  bopEvaluatedSites: number;
  bopPercent: number;
  sitesGe4mm: number;
  sitesGe6mm: number;
  maxProbingDepthMm: number;
  activeCariesTeeth: number;
}

function isCodeableConcept(v: unknown): v is Shc2DentalChartCodeableConcept {
  if (!v || typeof v !== "object" || Array.isArray(v)) return false;
  const cc = v as Shc2DentalChartCodeableConcept;
  return (Array.isArray(cc.coding) && cc.coding.length > 0) || (typeof cc.text === "string" && cc.text.length > 0);
}

function canonicalSurfaces(
  arr: Array<Surface | Shc2DentalChartCodeableConcept>,
): Array<Surface | Shc2DentalChartCodeableConcept> {
  let mask = 0;
  const custom: Shc2DentalChartCodeableConcept[] = [];
  for (const s of arr) {
    if (typeof s === "string") {
      const idx = SURFACES.indexOf(s);
      if (idx < 0) throw new Error(`invalid surface: ${s}`);
      if (mask & (1 << idx)) throw new Error(`duplicate surface: ${s}`);
      mask |= 1 << idx;
    } else if (isCodeableConcept(s)) {
      custom.push(s);
    } else {
      throw new Error("invalid surface entry");
    }
  }
  const builtIns: Array<Surface | Shc2DentalChartCodeableConcept> = SURFACES.filter(
    (_, i) => (mask & (1 << i)) !== 0,
  );
  return [...builtIns, ...custom];
}

export function canonicalizeSpec(spec: DentalChartSpec): DentalChartSpec {
  const patient: DentalChartSpec["patient"] = {};
  if (spec.patient.family !== undefined) patient.family = spec.patient.family;
  if (spec.patient.given !== undefined) patient.given = [...spec.patient.given];
  if (spec.patient.birthDate !== undefined) patient.birthDate = spec.patient.birthDate;

  const teeth: ToothFindingSpec[] = spec.teeth.map((t) => {
    const out: ToothFindingSpec = { tooth: t.tooth, status: t.status };
    if (t.probingMm) out.probingMm = [...t.probingMm] as [number, number, number, number, number, number];
    if (t.marginMm) out.marginMm = [...t.marginMm] as [number, number, number, number, number, number];
    if (t.bop) out.bop = [...t.bop] as [boolean, boolean, boolean, boolean, boolean, boolean];
    if (t.mobility !== undefined) out.mobility = t.mobility;
    if (t.furcation !== undefined) out.furcation = t.furcation;
    if (t.caries) out.caries = canonicalSurfaces(t.caries);
    if (t.restorations) {
      const rests = t.restorations.map((r) => {
        const ro: ToothRestorationSpec = { kind: r.kind };
        if (r.surfaces) ro.surfaces = canonicalSurfaces(r.surfaces);
        return ro;
      });
      rests.sort((a, b) => {
        const ka = typeof a.kind === "string" ? RESTORATIVE_KINDS.indexOf(a.kind) : 7;
        const kb = typeof b.kind === "string" ? RESTORATIVE_KINDS.indexOf(b.kind) : 7;
        if (ka !== kb) return ka - kb;
        const ma = (a.surfaces ?? []).reduce(
          (acc, s) => (typeof s === "string" ? acc | (1 << SURFACES.indexOf(s)) : acc),
          0,
        );
        const mb = (b.surfaces ?? []).reduce(
          (acc, s) => (typeof s === "string" ? acc | (1 << SURFACES.indexOf(s)) : acc),
          0,
        );
        return ma - mb;
      });
      out.restorations = rests;
    }
    return out;
  });
  teeth.sort((a, b) => a.tooth - b.tooth);

  const out: DentalChartSpec = { patient, examDate: spec.examDate, teeth };
  if (spec.provider) out.provider = { name: spec.provider.name };
  if (spec.note !== undefined) out.note = spec.note;
  if (spec.shlink) out.shlink = spec.shlink;
  return out;
}

/** Deterministic Periodontal Summary computation matching Rust WASM integer arithmetic exactly. */
export function computePeriodontalSummary(spec: DentalChartSpec): PeriodontalSummary {
  let teethPresent = 0;
  let teethMissing = 0;
  let teethImplants = 0;
  let sitesProbed = 0;
  let bopSites = 0;
  let bopEvaluatedSites = 0;
  let sitesGe4mm = 0;
  let sitesGe6mm = 0;
  let maxProbingDepthMm = 0;
  let activeCariesTeeth = 0;

  for (const t of spec.teeth) {
    if (t.status === "present") teethPresent++;
    else if (t.status === "missing") teethMissing++;
    else if (t.status === "implant") teethImplants++;

    if (t.probingMm) {
      for (const mm of t.probingMm) {
        sitesProbed++;
        if (mm >= 4) sitesGe4mm++;
        if (mm >= 6) sitesGe6mm++;
        if (mm > maxProbingDepthMm) maxProbingDepthMm = mm;
      }
    }
    if (t.bop) {
      for (const b of t.bop) {
        bopEvaluatedSites++;
        if (b) bopSites++;
      }
    }
    if (t.caries && t.caries.length > 0) activeCariesTeeth++;
  }

  const bopTenths =
    bopEvaluatedSites > 0
      ? Math.floor((bopSites * 1000 + Math.floor(bopEvaluatedSites / 2)) / bopEvaluatedSites)
      : 0;

  return {
    teethPresent,
    teethMissing,
    teethImplants,
    sitesProbed,
    bopSites,
    bopEvaluatedSites,
    bopPercent: bopTenths / 10,
    sitesGe4mm,
    sitesGe6mm,
    maxProbingDepthMm,
    activeCariesTeeth,
  };
}

/** Official HL7 THO 7.5.0 CodeSystem/ADAUniversalToothDesignationSystem display for permanent teeth 1..32. */
export function adaUniversalDisplay(info: ToothInfo): string {
  if (info.universal === 19) return "Permanent mandibular left second molar tooth";
  if (info.universal === 21) return "Permanent mandibular lower left first premolar tooth";
  return `Permanent ${info.display.slice("Structure of permanent ".length)}`;
}

function buildToothBodySite(toothNum: number) {
  const info = TEETH_INFO[toothNum - 1];
  if (!info) throw new Error(`tooth out of range 1..32: ${toothNum}`);
  return {
    coding: [
      { system: SNOMED_SYSTEM, code: info.sctid, display: info.display },
      { system: EX_TOOTH_SYSTEM, code: info.fdi, display: info.fdi },
      { system: ADA_UNIVERSAL_SYSTEM, code: String(info.universal), display: adaUniversalDisplay(info) },
    ],
    text: `Tooth #${info.universal} (FDI ${info.fdi})`,
  };
}

function buildSurfaceVcc(arr: Array<Surface | Shc2DentalChartCodeableConcept>): Shc2DentalChartSurfaceCC {
  const builtIns = arr.filter((x): x is Surface => typeof x === "string");
  const customs = arr.filter((x): x is Shc2DentalChartCodeableConcept => typeof x !== "string");
  if (builtIns.length === 0 && customs.length === 1) {
    return customs[0]!;
  }
  const coding: Array<{ system?: string; code?: string; display?: string }> = [];
  for (const s of SURFACES) {
    if (builtIns.includes(s)) {
      coding.push({ system: CODE_SYSTEM, code: `surface-${s}`, display: SURFACE_DISPLAYS[s] });
    }
  }
  for (const cc of customs) {
    for (const c of cc.coding ?? []) coding.push(c);
  }
  const textParts: string[] = [];
  for (const s of SURFACES) {
    if (builtIns.includes(s)) textParts.push(s);
  }
  for (const cc of customs) {
    textParts.push(cc.text ?? cc.coding?.[0]?.display ?? cc.coding?.[0]?.code ?? cc.coding?.[0]?.system ?? "Custom");
  }
  const out: Shc2DentalChartSurfaceCC = {};
  if (coding.length > 0) out.coding = coding;
  out.text = textParts.join(",");
  return out;
}

export interface BuildBundleOpts {
  includePerioSummary?: boolean;
  useUrnUuid?: boolean;
  omitIds?: boolean;
  includeProfiles?: boolean;
}

function fakeUuid(n: number): string {
  const hex = n.toString(16).padStart(12, "0");
  return `urn:uuid:00000000-0000-4000-8000-${hex}`;
}

/** Build a closed FHIR R4 `Shc2DentalChartBundle` from an ergonomic `DentalChartSpec`. */
export function chartToBundle(rawSpec: DentalChartSpec, opts: BuildBundleOpts = {}): Shc2DentalChartBundle {
  const spec = canonicalizeSpec(rawSpec);
  const includeSummary = opts.includePerioSummary ?? true;
  const includeProfiles = opts.includeProfiles ?? true;
  const useUuid = opts.useUrnUuid ?? false;
  const omitIds = opts.omitIds ?? useUuid;

  let resIdx = 0;
  const nextUrl = () => (useUuid ? fakeUuid(resIdx++) : `resource:${resIdx++}`);

  const entry: Shc2DentalChartBundleEntry[] = [];

  // Patient
  const patUrl = nextUrl();
  const patRes: any = { resourceType: "Patient" };
  if (!omitIds) patRes.id = "0";
  if (includeProfiles) patRes.meta = { profile: [DENTAL_PROFILES.patient] };
  const hasName = Boolean(spec.patient.family || spec.patient.given?.length);
  if (!hasName && !spec.patient.birthDate) {
    patRes.active = true;
  } else {
    if (hasName) {
      const nm: any = {};
      if (spec.patient.family) nm.family = spec.patient.family;
      if (spec.patient.given?.length) nm.given = [...spec.patient.given];
      patRes.name = [nm];
    }
    if (spec.patient.birthDate) patRes.birthDate = spec.patient.birthDate;
  }
  entry.push({ fullUrl: patUrl, resource: patRes });

  // Optional Practitioner
  let pracUrl: string | undefined;
  if (spec.provider) {
    pracUrl = nextUrl();
    const pracRes: any = { resourceType: "Practitioner" };
    if (!omitIds) pracRes.id = "1";
    if (includeProfiles) pracRes.meta = { profile: [DENTAL_PROFILES.practitioner] };
    pracRes.name = [{ text: spec.provider.name }];
    entry.push({ fullUrl: pracUrl, resource: pracRes });
  }

  const makeObsBase = (id: string, profile: string, isDerived = false): any => {
    const obs: any = { resourceType: "Observation" };
    if (!omitIds) obs.id = id;
    if (includeProfiles || isDerived) {
      obs.meta = {};
      if (includeProfiles) obs.meta.profile = [profile];
      if (isDerived) {
        obs.meta.tag = [
          {
            system: CODEC_PROVENANCE_SYSTEM,
            code: CODEC_DERIVED_CODE,
            display: CODEC_DERIVED_DISPLAY,
          },
        ];
      }
    }
    obs.status = "final";
    obs.category = [
      { coding: [{ system: OBS_CATEGORY_SYSTEM, code: "exam", display: "Exam" }] },
    ];
    obs.subject = { reference: patUrl };
    if (pracUrl) obs.performer = [{ reference: pracUrl }];
    obs.effectiveDateTime = spec.examDate;
    return obs;
  };

  // Optional codec-derived perio-summary
  if (includeSummary) {
    const sum = computePeriodontalSummary(spec);
    const sumObs = makeObsBase("perio-summary", DENTAL_PROFILES.perioSummary, true);
    sumObs.code = {
      coding: [{ system: CODE_SYSTEM, code: "perio-summary", display: "Periodontal examination summary" }],
      text: "Periodontal examination summary",
    };
    if (spec.note) sumObs.note = [{ text: spec.note }];
    const mkQtyComp = (code: string, display: string, value: number, unit: string) => ({
      code: { coding: [{ system: CODE_SYSTEM, code, display }] },
      valueQuantity: { value, unit, system: UCUM_SYSTEM, code: unit },
    });
    sumObs.component = [
      mkQtyComp("teeth-present", "Teeth present", sum.teethPresent, "{teeth}"),
      mkQtyComp("teeth-missing", "Teeth missing", sum.teethMissing, "{teeth}"),
      mkQtyComp("teeth-implants", "Dental implants", sum.teethImplants, "{teeth}"),
      mkQtyComp("sites-probed", "Periodontal sites probed", sum.sitesProbed, "{sites}"),
      mkQtyComp("bop-percent", "Bleeding on probing percentage", sum.bopPercent, "%"),
      mkQtyComp("sites-ge-4mm", "Probing sites >= 4 mm", sum.sitesGe4mm, "{sites}"),
      mkQtyComp("sites-ge-6mm", "Probing sites >= 6 mm", sum.sitesGe6mm, "{sites}"),
      mkQtyComp("max-probing-depth", "Maximum probing depth", sum.maxProbingDepthMm, "mm"),
      mkQtyComp("active-caries-teeth", "Teeth with active caries", sum.activeCariesTeeth, "{teeth}"),
    ];
    entry.push({ fullUrl: nextUrl(), resource: sumObs });
  }

  // Per-tooth Observations
  for (const t of spec.teeth) {
    const bodySite = buildToothBodySite(t.tooth);

    // 1. Tooth status
    const stObs = makeObsBase(`tooth-${t.tooth}`, DENTAL_PROFILES.toothStatus);
    stObs.code = {
      coding: [{ system: CODE_SYSTEM, code: "tooth-status", display: "Tooth status" }],
      text: "Tooth status",
    };
    stObs.bodySite = bodySite;
    if (typeof t.status === "string") {
      stObs.valueCodeableConcept = {
        coding: [{ system: CODE_SYSTEM, code: t.status, display: STATUS_DISPLAYS[t.status] }],
        text: STATUS_DISPLAYS[t.status],
      };
    } else {
      stObs.valueCodeableConcept = t.status;
    }
    entry.push({ fullUrl: nextUrl(), resource: stObs });

    // 2. Periodontal exam
    if (t.probingMm || t.marginMm || t.bop || t.mobility !== undefined || t.furcation !== undefined) {
      const pObs = makeObsBase(`perio-${t.tooth}`, DENTAL_PROFILES.perio);
      pObs.code = {
        coding: [
          {
            system: SNOMED_SYSTEM,
            code: SNOMED_PERIO_POCKET_DEPTH,
            display: "Depth of periodontal pocket",
          },
        ],
        text: "Periodontal examination",
      };
      pObs.bodySite = bodySite;
      const comps: Shc2DentalChartObsComponent[] = [];
      if (t.probingMm) {
        PROBE_SITES.forEach((site, idx) => {
          comps.push({
            code: {
              coding: [
                {
                  system: CODE_SYSTEM,
                  code: `probing-${site}`,
                  display: `Periodontal pocket depth - ${SITE_DISPLAYS[site]}`,
                },
              ],
            },
            valueQuantity: { value: t.probingMm![idx]!, unit: "mm", system: UCUM_SYSTEM, code: "mm" },
          });
        });
      }
      if (t.marginMm) {
        PROBE_SITES.forEach((site, idx) => {
          comps.push({
            code: {
              coding: [
                {
                  system: CODE_SYSTEM,
                  code: `margin-${site}`,
                  display: `Gingival margin - ${SITE_DISPLAYS[site]}`,
                },
              ],
            },
            valueQuantity: { value: t.marginMm![idx]!, unit: "mm", system: UCUM_SYSTEM, code: "mm" },
          });
        });
      }
      if (t.bop) {
        PROBE_SITES.forEach((site, idx) => {
          comps.push({
            code: {
              coding: [
                {
                  system: CODE_SYSTEM,
                  code: `bop-${site}`,
                  display: `Bleeding on probing - ${SITE_DISPLAYS[site]}`,
                },
              ],
            },
            valueBoolean: t.bop![idx]!,
          });
        });
      }
      if (t.mobility !== undefined) {
        comps.push({
          code: {
            coding: [{ system: CODE_SYSTEM, code: "mobility", display: "Tooth mobility (Miller grade)" }],
          },
          valueInteger: t.mobility,
        });
      }
      if (t.furcation !== undefined) {
        comps.push({
          code: {
            coding: [{ system: CODE_SYSTEM, code: "furcation", display: "Furcation involvement grade" }],
          },
          valueInteger: t.furcation,
        });
      }
      pObs.component = comps;
      entry.push({ fullUrl: nextUrl(), resource: pObs });
    }

    // 3. Caries
    if (t.caries?.length) {
      const cObs = makeObsBase(`caries-${t.tooth}`, DENTAL_PROFILES.caries);
      cObs.code = {
        coding: [{ system: SNOMED_SYSTEM, code: SNOMED_DENTAL_CARIES, display: "Dental caries" }],
        text: "Active dental caries",
      };
      cObs.bodySite = bodySite;
      cObs.valueCodeableConcept = buildSurfaceVcc(t.caries);
      entry.push({ fullUrl: nextUrl(), resource: cObs });
    }

    // 4. Restorations
    if (t.restorations?.length) {
      t.restorations.forEach((r, rIdx) => {
        const rObs = makeObsBase(`restoration-${t.tooth}-${rIdx}`, DENTAL_PROFILES.restoration);
        if (typeof r.kind === "string") {
          rObs.code = {
            coding: [
              {
                system: CODE_SYSTEM,
                code: `restoration-${r.kind}`,
                display: RESTORATION_DISPLAYS[r.kind],
              },
            ],
            text: RESTORATION_DISPLAYS[r.kind],
          };
        } else {
          rObs.code = r.kind;
        }
        rObs.bodySite = bodySite;
        if (r.surfaces?.length) {
          rObs.valueCodeableConcept = buildSurfaceVcc(r.surfaces);
        } else {
          rObs.valueCodeableConcept = {
            coding: [
              {
                system: CODE_SYSTEM,
                code: "full-tooth",
                display: "Whole tooth / unspecified surfaces",
              },
            ],
            text: "Whole tooth",
          };
        }
        entry.push({ fullUrl: nextUrl(), resource: rObs });
      });
    }
  }

  const bundle: Shc2DentalChartBundle = {
    resourceType: "Bundle",
    ...(includeProfiles ? { meta: { profile: [DENTAL_PROFILES.bundle] } } : {}),
    type: "collection",
    entry,
  };
  return bundle;
}

export function chartToCard(spec: DentalChartSpec, opts: BuildBundleOpts = {}): Shc2DentalChartCardContents {
  const bundle = chartToBundle(spec, opts);
  return spec.shlink ? { bundle, shlink: spec.shlink } : { bundle };
}

/** Resolve Universal tooth number `1..=32` from an Observation's `bodySite`. */
export function resolveToothNum(obs: Shc2DentalChartObservation | any): number {
  const codings: Array<{ system?: string; code?: string }> = obs?.bodySite?.coding ?? [];
  for (const c of codings) {
    if (c.system === ADA_UNIVERSAL_SYSTEM && c.code && /^\d+$/.test(c.code)) {
      return Number(c.code);
    }
    if (c.system === EX_TOOTH_SYSTEM && c.code) {
      const info = TEETH_INFO.find((t) => t.fdi === c.code);
      if (info) return info.universal;
    }
    if (c.system === SNOMED_SYSTEM && c.code) {
      const info = TEETH_INFO.find((t) => t.sctid === c.code);
      if (info) return info.universal;
    }
  }
  throw new Error(`Observation ${obs?.id ?? "(no id)"} missing valid permanent tooth bodySite coding`);
}

/**
 * Extracts a canonical `DentalChartSpec` back out of a decoded FHIR R4 Bundle emitted by `shc_decode`.
 * Used to verify 100% lossless clinical round-trip through the FHIR R4 Bundle.
 */
export function bundleToChartSpec(bundle: any): DentalChartSpec {
  if (bundle?.resourceType !== "Bundle" || !Array.isArray(bundle.entry)) {
    throw new Error("not a FHIR Bundle");
  }
  const resources = bundle.entry.map((e: any) => e.resource);
  const pat = resources.find((r: any) => r.resourceType === "Patient");
  if (!pat) throw new Error("missing Patient");

  const patient: DentalChartSpec["patient"] = {};
  if (pat.name?.[0]?.family) patient.family = pat.name[0].family;
  if (pat.name?.[0]?.given?.length) patient.given = [...pat.name[0].given];
  if (pat.birthDate) patient.birthDate = pat.birthDate;

  const prac = resources.find((r: any) => r.resourceType === "Practitioner");
  const provider = prac?.name?.[0]?.text ? { name: prac.name[0].text } : undefined;

  const summary = resources.find(
    (r: any) =>
      r.resourceType === "Observation" &&
      r.code?.coding?.some((c: any) => c.system === CODE_SYSTEM && c.code === "perio-summary"),
  );
  if (!summary) throw new Error("missing perio-summary Observation");
  const examDate: string = summary.effectiveDateTime;
  const note: string | undefined = summary.note?.[0]?.text;

  const toothMap = new Map<number, ToothFindingSpec>();

  for (const r of resources) {
    if (r.resourceType !== "Observation") continue;
    const isToothStatus = r.code?.coding?.some(
      (c: any) => c.system === CODE_SYSTEM && c.code === "tooth-status",
    );
    if (!isToothStatus) continue;
    const n = resolveToothNum(r);
    const builtin = r.valueCodeableConcept?.coding?.find(
      (c: any) => c.system === CODE_SYSTEM && TOOTH_STATUSES.includes(c.code),
    )?.code as ToothStatus | undefined;
    const status: ToothStatus | Shc2DentalChartCodeableConcept = builtin ?? r.valueCodeableConcept;
    toothMap.set(n, { tooth: n, status });
  }

  for (const r of resources) {
    if (r.resourceType !== "Observation") continue;
    const codings: Array<{ system?: string; code?: string }> = r.code?.coding ?? [];
    if (
      codings.some((c) => c.system === CODE_SYSTEM && (c.code === "perio-summary" || c.code === "tooth-status"))
    ) {
      continue;
    }

    const n = resolveToothNum(r);
    const tf = toothMap.get(n);
    if (!tf) throw new Error(`Observation on tooth #${n} without tooth-status`);

    if (codings.some((c) => c.system === SNOMED_SYSTEM && c.code === SNOMED_PERIO_POCKET_DEPTH)) {
      const probing: number[] = [];
      const margin: number[] = [];
      const bop: boolean[] = [];
      for (const c of r.component ?? []) {
        const code: string = c.code?.coding?.[0]?.code ?? "";
        if (code.startsWith("probing-")) {
          const idx = PROBE_SITES.indexOf(code.slice(8) as ProbeSite);
          probing[idx] = c.valueQuantity.value;
        } else if (code.startsWith("margin-")) {
          const idx = PROBE_SITES.indexOf(code.slice(7) as ProbeSite);
          margin[idx] = c.valueQuantity.value;
        } else if (code.startsWith("bop-")) {
          const idx = PROBE_SITES.indexOf(code.slice(4) as ProbeSite);
          bop[idx] = c.valueBoolean;
        } else if (code === "mobility") {
          tf.mobility = c.valueInteger;
        } else if (code === "furcation") {
          tf.furcation = c.valueInteger;
        }
      }
      if (probing.length === 6) tf.probingMm = probing as [number, number, number, number, number, number];
      if (margin.length === 6) tf.marginMm = margin as [number, number, number, number, number, number];
      if (bop.length === 6) tf.bop = bop as [boolean, boolean, boolean, boolean, boolean, boolean];
    } else if (codings.some((c) => c.system === SNOMED_SYSTEM && c.code === SNOMED_DENTAL_CARIES)) {
      const surfCodings = (r.valueCodeableConcept?.coding ?? []).filter(
        (c: any) => c.system === CODE_SYSTEM && typeof c.code === "string" && c.code.startsWith("surface-"),
      );
      if (surfCodings.length > 0 && surfCodings.length === (r.valueCodeableConcept?.coding?.length ?? 0)) {
        tf.caries = surfCodings.map((c: any) => c.code.replace("surface-", "") as Surface);
      } else {
        tf.caries = [r.valueCodeableConcept];
      }
    } else {
      const builtinKind = codings.find(
        (c) => c.system === CODE_SYSTEM && typeof c.code === "string" && c.code.startsWith("restoration-"),
      )?.code;
      const kind: RestorativeKind | Shc2DentalChartCodeableConcept = builtinKind
        ? (builtinKind.replace("restoration-", "") as RestorativeKind)
        : r.code;
      const isFullTooth =
        r.valueCodeableConcept?.coding?.length === 1 &&
        r.valueCodeableConcept.coding[0].system === CODE_SYSTEM &&
        r.valueCodeableConcept.coding[0].code === "full-tooth";
      const rest: ToothRestorationSpec = { kind };
      if (!isFullTooth) {
        const surfCodings = (r.valueCodeableConcept?.coding ?? []).filter(
          (c: any) => c.system === CODE_SYSTEM && typeof c.code === "string" && c.code.startsWith("surface-"),
        );
        if (surfCodings.length > 0 && surfCodings.length === (r.valueCodeableConcept?.coding?.length ?? 0)) {
          rest.surfaces = surfCodings.map((c: any) => c.code.replace("surface-", "") as Surface);
        } else {
          rest.surfaces = [r.valueCodeableConcept];
        }
      }
      tf.restorations ??= [];
      tf.restorations.push(rest);
    }
  }

  const teeth = [...toothMap.values()].sort((a, b) => a.tooth - b.tooth);
  const out: DentalChartSpec = { patient, examDate, teeth };
  if (provider) out.provider = provider;
  if (note !== undefined) out.note = note;
  return canonicalizeSpec(out);
}
