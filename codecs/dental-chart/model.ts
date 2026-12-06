import type {
  CodeableConcept,
  DentalChart,
  PeriodontalSummary,
  RestorativeKind,
  Surface,
  ToothFinding,
  ToothRestoration,
  ToothStatus,
} from "./model.d.ts";

export const CODE_SYSTEM = "https://lab.smarthealth.cards/CodeSystem/dental-chart";
export const SNOMED_SYSTEM = "http://snomed.info/sct";
export const FDI_SYSTEM = "urn:iso:std:iso:3950";
export const UNIVERSAL_SYSTEM = "http://terminology.hl7.org/CodeSystem/ada-universal-tooth-designation";
export const UCUM_SYSTEM = "http://unitsofmeasure.org";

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

export interface ToothInfo {
  universal: number;
  fdi: string;
  sctid: string;
  display: string;
}

/**
 * Complete 32-tooth permanent adult dentition mapping:
 * Universal Numbering (1..32) <-> ISO 3950 FDI (18..48) <-> SNOMED CT body structure SCTIDs.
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

const utf8Len = (s: string) => new TextEncoder().encode(s).length;

function isValidIsoDate(s: string, minYear: number, maxYear: number): boolean {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s);
  if (!m) return false;
  const y = Number(m[1]), mo = Number(m[2]), d = Number(m[3]);
  if (y < minYear || y > maxYear || mo < 1 || mo > 12) return false;
  const leap = (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0;
  const dim = [0, 31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][mo]!;
  return d >= 1 && d <= dim;
}

function isCodeableConcept(v: unknown): v is CodeableConcept {
  if (!v || typeof v !== "object" || Array.isArray(v)) return false;
  const cc = v as CodeableConcept;
  return (Array.isArray(cc.coding) && cc.coding.length > 0) || (typeof cc.text === "string" && cc.text.length > 0);
}

function canonicalSurfaces(arr: Array<Surface | CodeableConcept>, label: string): Array<Surface | CodeableConcept> {
  if (!Array.isArray(arr) || arr.length === 0) throw new Error(`${label} must be a non-empty surface array`);
  let mask = 0;
  const custom: CodeableConcept[] = [];
  for (const s of arr) {
    if (typeof s === "string") {
      const idx = SURFACES.indexOf(s);
      if (idx < 0) throw new Error(`${label} contains invalid surface: ${String(s)}`);
      if (mask & (1 << idx)) throw new Error(`${label} contains duplicate surface: ${s}`);
      mask |= 1 << idx;
    } else if (isCodeableConcept(s)) {
      custom.push(s);
    } else {
      throw new Error(`${label} contains invalid surface`);
    }
  }
  const builtIns: Array<Surface | CodeableConcept> = SURFACES.filter((_, i) => (mask & (1 << i)) !== 0);
  return [...builtIns, ...custom];
}

/** Validates and returns a canonically ordered copy of a DentalChart. */
export function canonicalizeChart(chart: DentalChart): DentalChart {
  if (!chart || typeof chart !== "object") throw new Error("chart must be an object");
  if (!chart.patient || typeof chart.patient !== "object") throw new Error("patient is required");
  if (!isValidIsoDate(chart.examDate, 2000, 2099)) throw new Error(`invalid examDate: ${chart.examDate}`);

  const patient: DentalChart["patient"] = {};
  if (chart.patient.family !== undefined) {
    if (typeof chart.patient.family !== "string" || chart.patient.family.length === 0 || utf8Len(chart.patient.family) > 64) {
      throw new Error("patient.family must be 1..64 UTF-8 bytes");
    }
    patient.family = chart.patient.family;
  }
  if (chart.patient.given !== undefined) {
    if (!Array.isArray(chart.patient.given) || chart.patient.given.length === 0 || chart.patient.given.length > 4) {
      throw new Error("patient.given must have 1..4 entries when present");
    }
    for (const g of chart.patient.given) {
      if (typeof g !== "string" || g.length === 0 || utf8Len(g) > 48) {
        throw new Error("each patient.given entry must be 1..48 UTF-8 bytes");
      }
    }
    patient.given = [...chart.patient.given];
  }
  if (chart.patient.birthDate !== undefined) {
    if (!isValidIsoDate(chart.patient.birthDate, 1900, 2099)) {
      throw new Error(`invalid patient.birthDate: ${chart.patient.birthDate}`);
    }
    patient.birthDate = chart.patient.birthDate;
  }

  let provider: DentalChart["provider"];
  if (chart.provider !== undefined) {
    if (typeof chart.provider.name !== "string" || chart.provider.name.length === 0 || utf8Len(chart.provider.name) > 80) {
      throw new Error("provider.name must be 1..80 UTF-8 bytes");
    }
    provider = { name: chart.provider.name };
  }

  let note: string | undefined;
  if (chart.note !== undefined) {
    if (typeof chart.note !== "string" || chart.note.length === 0 || utf8Len(chart.note) > 128) {
      throw new Error("note must be 1..128 UTF-8 bytes when present");
    }
    note = chart.note;
  }

  if (!Array.isArray(chart.teeth) || chart.teeth.length > 32) {
    throw new Error("teeth must be an array of at most 32 ToothFinding objects");
  }

  const seen = new Set<number>();
  const teeth: ToothFinding[] = [];
  for (const t of chart.teeth) {
    if (!Number.isInteger(t.tooth) || t.tooth < 1 || t.tooth > 32) {
      throw new Error(`tooth number out of range 1..32: ${t.tooth}`);
    }
    if (seen.has(t.tooth)) throw new Error(`duplicate tooth #${t.tooth}`);
    seen.add(t.tooth);
    const isCustomStatus = isCodeableConcept(t.status);
    if (!isCustomStatus && !TOOTH_STATUSES.includes(t.status as ToothStatus)) {
      throw new Error(`invalid status on tooth #${t.tooth}: ${String(t.status)}`);
    }

    const canProbe = t.status === "present" || t.status === "implant" || isCustomStatus;
    const out: ToothFinding = { tooth: t.tooth, status: t.status };

    if (t.probingMm !== undefined) {
      if (!canProbe) throw new Error(`probingMm not allowed on ${t.status} tooth #${t.tooth}`);
      if (!Array.isArray(t.probingMm) || t.probingMm.length !== 6 || t.probingMm.some((v) => !Number.isInteger(v) || v < 0 || v > 15)) {
        throw new Error(`probingMm on tooth #${t.tooth} must be 6 integers in 0..15`);
      }
      out.probingMm = [...t.probingMm] as [number, number, number, number, number, number];
    }
    if (t.marginMm !== undefined) {
      if (!canProbe) throw new Error(`marginMm not allowed on ${t.status} tooth #${t.tooth}`);
      if (!Array.isArray(t.marginMm) || t.marginMm.length !== 6 || t.marginMm.some((v) => !Number.isInteger(v) || v < -10 || v > 10)) {
        throw new Error(`marginMm on tooth #${t.tooth} must be 6 integers in -10..10`);
      }
      out.marginMm = [...t.marginMm] as [number, number, number, number, number, number];
    }
    if (t.bop !== undefined) {
      if (!canProbe) throw new Error(`bop not allowed on ${t.status} tooth #${t.tooth}`);
      if (!Array.isArray(t.bop) || t.bop.length !== 6 || t.bop.some((v) => typeof v !== "boolean")) {
        throw new Error(`bop on tooth #${t.tooth} must be 6 booleans`);
      }
      out.bop = [...t.bop] as [boolean, boolean, boolean, boolean, boolean, boolean];
    }
    if (t.mobility !== undefined) {
      if (!canProbe) throw new Error(`mobility not allowed on ${t.status} tooth #${t.tooth}`);
      if (!Number.isInteger(t.mobility) || t.mobility < 0 || t.mobility > 3) {
        throw new Error(`mobility on tooth #${t.tooth} must be 0..3`);
      }
      out.mobility = t.mobility;
    }
    if (t.furcation !== undefined) {
      if (!canProbe) throw new Error(`furcation not allowed on ${t.status} tooth #${t.tooth}`);
      if (!Number.isInteger(t.furcation) || t.furcation < 0 || t.furcation > 3) {
        throw new Error(`furcation on tooth #${t.tooth} must be 0..3`);
      }
      out.furcation = t.furcation;
    }
    if (t.caries !== undefined) {
      if (t.status !== "present" && t.status !== "root-tip" && !isCustomStatus) {
        throw new Error(`caries not allowed on ${String(t.status)} tooth #${t.tooth}`);
      }
      out.caries = canonicalSurfaces(t.caries, `tooth #${t.tooth} caries`);
    }
    if (t.restorations !== undefined) {
      if (!Array.isArray(t.restorations) || t.restorations.length === 0 || t.restorations.length > 6) {
        throw new Error(`restorations on tooth #${t.tooth} must have 1..6 entries when present`);
      }
      if (t.status === "unerupted") {
        throw new Error(`restorations not allowed on unerupted tooth #${t.tooth}`);
      }
      const rests: ToothRestoration[] = t.restorations.map((r, i) => {
        if (!isCodeableConcept(r.kind) && !RESTORATIVE_KINDS.includes(r.kind as RestorativeKind)) {
          throw new Error(`invalid restoration kind on tooth #${t.tooth}[${i}]: ${String(r.kind)}`);
        }
        const ro: ToothRestoration = { kind: r.kind };
        if (r.surfaces !== undefined) {
          ro.surfaces = canonicalSurfaces(r.surfaces, `tooth #${t.tooth} restoration[${i}].surfaces`);
        }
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
    teeth.push(out);
  }
  teeth.sort((a, b) => a.tooth - b.tooth);

  const result: DentalChart = { patient, examDate: chart.examDate, teeth };
  if (provider) result.provider = provider;
  if (note !== undefined) result.note = note;
  return result;
}

/** Deterministic Periodontal Summary computation matching Rust WASM integer arithmetic exactly. */
export function computePeriodontalSummary(chart: DentalChart): PeriodontalSummary {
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

  for (const t of chart.teeth) {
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

/**
 * Extracts a canonical DentalChart back out of a decoded FHIR R4 Bundle emitted by shc_decode.
 * Used to verify 100% lossless clinical round-trip through the FHIR R4 Bundle.
 */
export function bundleToModel(bundle: any): DentalChart {
  if (bundle?.resourceType !== "Bundle" || !Array.isArray(bundle.entry)) {
    throw new Error("not a FHIR Bundle");
  }
  const resources = bundle.entry.map((e: any) => e.resource);
  const pat = resources.find((r: any) => r.resourceType === "Patient");
  if (!pat) throw new Error("missing Patient");

  const patient: DentalChart["patient"] = {};
  if (pat.name?.[0]?.family) patient.family = pat.name[0].family;
  if (pat.name?.[0]?.given?.length) patient.given = [...pat.name[0].given];
  if (pat.birthDate) patient.birthDate = pat.birthDate;

  const prac = resources.find((r: any) => r.resourceType === "Practitioner");
  const provider = prac?.name?.[0]?.text ? { name: prac.name[0].text } : undefined;

  const summary = resources.find((r: any) => r.resourceType === "Observation" && r.id === "perio-summary");
  if (!summary) throw new Error("missing perio-summary Observation");
  const examDate: string = summary.effectiveDateTime;
  const note: string | undefined = summary.note?.[0]?.text;

  const toothMap = new Map<number, ToothFinding>();
  const getToothNum = (obs: any): number => {
    const u = obs.bodySite?.coding?.find((c: any) => c.system === UNIVERSAL_SYSTEM);
    if (!u) throw new Error(`Observation ${obs.id} missing Universal bodySite coding`);
    return Number(u.code);
  };

  for (const r of resources) {
    if (r.resourceType !== "Observation" || r.id === "perio-summary") continue;
    const id: string = r.id;
    if (id.startsWith("tooth-")) {
      const n = getToothNum(r);
      const builtin = r.valueCodeableConcept?.coding?.find(
        (c: any) => c.system === CODE_SYSTEM && TOOTH_STATUSES.includes(c.code),
      )?.code as ToothStatus | undefined;
      const status: ToothStatus | CodeableConcept = builtin ?? r.valueCodeableConcept;
      toothMap.set(n, { tooth: n, status });
    }
  }

  for (const r of resources) {
    if (r.resourceType !== "Observation" || r.id === "perio-summary") continue;
    const id: string = r.id;
    if (id.startsWith("perio-")) {
      const n = getToothNum(r);
      const tf = toothMap.get(n);
      if (!tf) throw new Error(`perio-${n} without tooth-${n}`);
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
    } else if (id.startsWith("caries-")) {
      const n = getToothNum(r);
      const tf = toothMap.get(n);
      if (!tf) throw new Error(`caries-${n} without tooth-${n}`);
      const surfCodings = (r.valueCodeableConcept?.coding ?? []).filter(
        (c: any) => c.system === CODE_SYSTEM && typeof c.code === "string" && c.code.startsWith("surface-"),
      );
      if (surfCodings.length > 0 && surfCodings.length === (r.valueCodeableConcept?.coding?.length ?? 0)) {
        tf.caries = surfCodings.map((c: any) => c.code.replace("surface-", "") as Surface);
      } else {
        tf.caries = [r.valueCodeableConcept];
      }
    } else if (id.startsWith("restoration-")) {
      const n = getToothNum(r);
      const tf = toothMap.get(n);
      if (!tf) throw new Error(`restoration-${n} without tooth-${n}`);
      const builtinKind = r.code?.coding?.find(
        (c: any) => c.system === CODE_SYSTEM && typeof c.code === "string" && c.code.startsWith("restoration-"),
      )?.code;
      const kind: RestorativeKind | CodeableConcept = builtinKind
        ? (builtinKind.replace("restoration-", "") as RestorativeKind)
        : r.code;
      const isFullTooth =
        r.valueCodeableConcept?.coding?.length === 1 &&
        r.valueCodeableConcept.coding[0].system === CODE_SYSTEM &&
        r.valueCodeableConcept.coding[0].code === "full-tooth";
      const rest: ToothRestoration = { kind };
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
  const out: DentalChart = { patient, examDate, teeth };
  if (provider) out.provider = provider;
  if (note !== undefined) out.note = note;
  return canonicalizeChart(out);
}
