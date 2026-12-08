/**
 * web/core/viewer/view-models/dental-chart.ts — Pure-TS ViewModel & 32-tooth anatomical
 * odontogram + 6-site periodontal probing layout engine.
 *
 * 100% pure TypeScript — zero React, zero DOM, zero HTML strings, zero Node APIs.
 */
import {
  bundleResources,
  ccLabel,
  codingsOf,
  extractNotes,
  findComponentQuantity,
  formatPersonName,
  isFiniteNum,
  profilesOf,
  slugifyId,
} from "../fhir-helpers.ts";

/* ---------- Pure FHIR Bundle scorer ---------- */

export function scoreDentalChart(bundle: any): number {
  if (profilesOf(bundle).some((p) => p.includes("shc2-dental-chart-"))) return 100;
  let score = 0;
  for (const r of bundleResources(bundle)) {
    if (profilesOf(r).some((p) => p.includes("shc2-dental-chart-"))) return 100;
    if (r.resourceType !== "Observation") continue;
    if (codingsOf(r.code).some((c) => c.system.includes("CodeSystem/dental-chart"))) return 100;
    if (
      codingsOf(r.bodySite).some(
        (c) =>
          c.system.includes("CodeSystem/ex-tooth") ||
          c.system.includes("CodeSystem/ADAUniversalToothDesignationSystem") ||
          c.system.includes("ada-universal-tooth-designation") ||
          c.system.includes("urn:iso:std:iso:3950"),
      )
    ) {
      score = Math.max(score, 85);
    }
  }
  return score;
}

/* ---------- Types & Constants ---------- */

export type ToothStatus = "present" | "missing" | "implant" | "unerupted" | "root-tip" | "uncharted";
export type Surface = "M" | "O" | "D" | "B" | "L";
export type RestorativeKind =
  | "amalgam"
  | "composite"
  | "crown"
  | "veneer"
  | "pontic"
  | "root-canal"
  | "sealant"
  | "other";

export interface RestorationRec {
  kind: RestorativeKind;
  label: string;
  surfaces: Surface[];
}

export interface ToothData {
  tooth: number;
  fdi: string;
  status: ToothStatus;
  /** [MB, B, DB, ML, L, DL] */
  probing: (number | null)[];
  /** [MB, B, DB, ML, L, DL] */
  margin: (number | null)[];
  /** [MB, B, DB, ML, L, DL] */
  bop: (boolean | null)[];
  mobility: number;
  furcation: number;
  caries: Surface[];
  restorations: RestorationRec[];
}

export interface PerioSummaryData {
  examDate: string;
  note: string;
  teethPresent: number;
  teethMissing: number;
  teethImplants: number;
  sitesProbed: number;
  bopPercent: number;
  bopSites: number;
  sitesGe4mm: number;
  sitesGe6mm: number;
  maxProbingDepthMm: number;
  activeCariesTeeth: number;
}

export interface ProbingSiteLayout {
  key: string;
  sx: number;
  depth: number | null;
  barY: number;
  barHeight: number;
  barColor: string;
  barOpacity: number;
  numY: number;
  textColor: string;
  bold: boolean;
  bop: boolean;
  bopDotY: number;
}

export interface ProbingRibbonLayout {
  id: string;
  labelText: string;
  labelY: number;
  baselineY: number;
  threshY: number;
  xStart: number;
  xEnd: number;
  sites: ProbingSiteLayout[];
}

export interface ToothCrownLayout {
  kind: "pontic" | "missing" | "unerupted" | "root-tip" | "surfaces";
  x0: number;
  y0: number;
  x1: number;
  y1: number;
  cx: number;
  cy: number;
  size: number;
  ix0: number;
  iy0: number;
  ix1: number;
  iy1: number;
  strokeCol: string;
  topFill: string;
  botFill: string;
  leftFill: string;
  rightFill: string;
  centerFill: string;
  hasCrown: boolean;
  hasCariesAlert: boolean;
}

export interface ToothRootLayout {
  kind: "none" | "implant" | "molar" | "single";
  cx: number;
  baseY: number;
  tipY: number;
  dir: -1 | 1;
  implantTop: number;
  implantH: number;
  implantThreads: number[];
  implantBadgeY: number;
  rootPath: string;
  hasRct: boolean;
}

export interface OdontogramToothSlot {
  tooth: number;
  fdi: string;
  isUpper: boolean;
  isMissing: boolean;
  cx: number;
  numY: number;
  fdiY: number;
  badgeText: string;
  badgeY: number;
  crown: ToothCrownLayout;
  root: ToothRootLayout;
}

export interface OdontogramLayout {
  width: number;
  height: number;
  leftPad: number;
  toothW: number;
  midGap: number;
  midlineX: number;
  archSpanW: number;
  ribbons: ProbingRibbonLayout[];
  teethSlots: OdontogramToothSlot[];
  ariaLabel: string;
}

export interface DentalFindingRow {
  tooth: number;
  fdi: string;
  statusLabel: string;
  statusPillClass: string;
  hasProbing: boolean;
  buccalProbing: { value: number | null; cls: string }[];
  lingualProbing: { value: number | null; cls: string }[];
  bopCount: number;
  minMargin: number | null;
  mobility: number;
  furcation: number;
  caries: Surface[];
  restorations: { label: string; surfacesText: string }[];
}

export interface DentalChartViewModel {
  title: string;
  patientName: string;
  patientBirthDate: string;
  providerName: string;
  slug: string;
  resourceCount: number;
  summary: PerioSummaryData;
  teeth: Map<number, ToothData>;
  totalCariesSurfaces: number;
  bopKpiClass: string;
  pocketKpiClass: string;
  cariesKpiClass: string;
  odontogram: OdontogramLayout;
  notableFindings: DentalFindingRow[];
}

export const UNIVERSAL_TO_FDI: Record<number, string> = {
  1: "18", 2: "17", 3: "16", 4: "15", 5: "14", 6: "13", 7: "12", 8: "11",
  9: "21", 10: "22", 11: "23", 12: "24", 13: "25", 14: "26", 15: "27", 16: "28",
  17: "38", 18: "37", 19: "36", 20: "35", 21: "34", 22: "33", 23: "32", 24: "31",
  25: "41", 26: "42", 27: "43", 28: "44", 29: "45", 30: "46", 31: "47", 32: "48",
};

const FDI_TO_UNIVERSAL: Record<string, number> = Object.fromEntries(
  Object.entries(UNIVERSAL_TO_FDI).map(([u, fdi]) => [fdi, Number(u)]),
);

export const UPPER_ARCH = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16] as const;
export const LOWER_ARCH = [32, 31, 30, 29, 28, 27, 26, 25, 24, 23, 22, 21, 20, 19, 18, 17] as const;
const SITE_INDEX: Record<string, number> = { MB: 0, B: 1, DB: 2, ML: 3, L: 4, DL: 5 };
const VALID_SURFACES = new Set<Surface>(["M", "O", "D", "B", "L"]);
const MOLAR_TEETH = new Set([1, 2, 3, 14, 15, 16, 17, 18, 19, 30, 31, 32]);

const STATUS_LABEL: Record<ToothStatus, string> = {
  present: "Present",
  missing: "Missing",
  implant: "Implant",
  unerupted: "Unerupted",
  "root-tip": "Root tip",
  uncharted: "Uncharted",
};

/* ---------- Parsing Helpers ---------- */

function getToothNumber(obs: any): { tooth: number | null; fdi: string | null } {
  let tooth: number | null = null;
  let fdi: string | null = null;
  for (const c of codingsOf(obs?.bodySite)) {
    if (
      (c.system.includes("CodeSystem/ADAUniversalToothDesignationSystem") ||
        c.system.includes("ada-universal-tooth-designation")) &&
      /^\d+$/.test(c.code)
    ) {
      const n = Number(c.code);
      if (n >= 1 && n <= 32) tooth = n;
    } else if (
      (c.system.includes("CodeSystem/ex-tooth") || c.system.includes("iso:3950")) &&
      c.code
    ) {
      if (c.code in FDI_TO_UNIVERSAL) {
        fdi = c.code;
        if (tooth == null) tooth = FDI_TO_UNIVERSAL[c.code]!;
      }
    }
  }
  if (tooth == null && typeof obs?.id === "string") {
    const m = obs.id.match(/^(?:tooth|perio|caries|restoration)-(\d+)/);
    if (m) {
      const n = Number(m[1]);
      if (n >= 1 && n <= 32) tooth = n;
    }
  }
  if (tooth != null && !fdi) fdi = UNIVERSAL_TO_FDI[tooth] ?? null;
  return { tooth, fdi };
}

function parseSurfaces(vcc: any): Surface[] {
  const out: Surface[] = [];
  for (const c of codingsOf(vcc)) {
    const m = c.code.match(/^surface-([MODBL])$/);
    if (m && VALID_SURFACES.has(m[1] as Surface) && !out.includes(m[1] as Surface)) {
      out.push(m[1] as Surface);
    }
  }
  if (!out.length && typeof vcc?.text === "string" && !/whole/i.test(vcc.text)) {
    for (const part of vcc.text.split(/[,\s]+/)) {
      const s = part.trim().toUpperCase() as Surface;
      if (VALID_SURFACES.has(s) && !out.includes(s)) out.push(s);
    }
  }
  return out;
}

function parseRestorationKind(code: string, label: string): RestorativeKind {
  const c = code.toLowerCase();
  if (c.includes("amalgam")) return "amalgam";
  if (c.includes("composite")) return "composite";
  if (c.includes("crown")) return "crown";
  if (c.includes("veneer")) return "veneer";
  if (c.includes("pontic")) return "pontic";
  if (c.includes("root-canal")) return "root-canal";
  if (c.includes("sealant")) return "sealant";
  const l = label.toLowerCase();
  if (l.includes("amalgam")) return "amalgam";
  if (l.includes("composite")) return "composite";
  if (l.includes("crown")) return "crown";
  if (l.includes("veneer")) return "veneer";
  if (l.includes("pontic")) return "pontic";
  if (l.includes("root canal")) return "root-canal";
  if (l.includes("sealant")) return "sealant";
  return "other";
}

function depthColor(mm: number): string {
  if (mm >= 6) return "#dc2626";
  if (mm >= 4) return "#d97706";
  return "#64748b";
}

function depthTextColor(mm: number): string {
  if (mm >= 6) return "#b91c1c";
  if (mm >= 4) return "#b45309";
  return "#475569";
}

function isNotableTooth(td: ToothData): boolean {
  if (td.status !== "present" && td.status !== "uncharted") return true;
  if (td.probing.some((d) => d != null && d >= 4)) return true;
  if (td.bop.some((b) => b === true)) return true;
  if (td.mobility > 0 || td.furcation > 0) return true;
  if (td.caries.length > 0 || td.restorations.length > 0) return true;
  return false;
}

/* ---------- Odontogram Geometry Computation ---------- */

function buildCrownLayout(
  td: ToothData,
  cx: number,
  cy: number,
  size: number,
  isUpper: boolean,
  isRightSide: boolean,
): ToothCrownLayout {
  const x0 = cx - size / 2;
  const y0 = cy - size / 2;
  const x1 = cx + size / 2;
  const y1 = cy + size / 2;
  const ins = size * 0.27;
  const ix0 = x0 + ins;
  const iy0 = y0 + ins;
  const ix1 = x1 - ins;
  const iy1 = y1 - ins;

  const hasCrown = td.restorations.some((r) => r.kind === "crown");
  const hasVeneer = td.restorations.some((r) => r.kind === "veneer");
  const hasPontic = td.restorations.some((r) => r.kind === "pontic");

  const base = {
    x0,
    y0,
    x1,
    y1,
    cx,
    cy,
    size,
    ix0,
    iy0,
    ix1,
    iy1,
    strokeCol: td.status === "implant" ? "#0369a1" : "#334155",
    topFill: "#fffdf7",
    botFill: "#fffdf7",
    leftFill: "#fffdf7",
    rightFill: "#fffdf7",
    centerFill: "#fffdf7",
    hasCrown,
    hasCariesAlert: td.caries.length > 0,
  };

  if (td.status === "missing") {
    return { ...base, kind: hasPontic ? "pontic" : "missing" };
  }
  if (td.status === "unerupted") {
    return { ...base, kind: "unerupted" };
  }
  if (td.status === "root-tip") {
    return { ...base, kind: "root-tip" };
  }

  const surfFill = (surf: Surface): string => {
    if (td.caries.includes(surf)) return "url(#dc-caries-hatch)";
    for (const r of td.restorations) {
      if (r.surfaces.includes(surf)) {
        if (r.kind === "amalgam") return "#64748b";
        if (r.kind === "composite") return "#3b82f6";
        if (r.kind === "sealant") return "#22d3ee";
        if (r.kind === "veneer") return "#818cf8";
        return "#60a5fa";
      }
    }
    if (hasVeneer && surf === "B") return "#a5b4fc";
    return td.status === "implant" ? "#f0f9ff" : "#fffdf7";
  };

  const topSurf: Surface = isUpper ? "B" : "L";
  const botSurf: Surface = isUpper ? "L" : "B";
  const leftSurf: Surface = isRightSide ? "D" : "M";
  const rightSurf: Surface = isRightSide ? "M" : "D";

  return {
    ...base,
    kind: "surfaces",
    topFill: surfFill(topSurf),
    botFill: surfFill(botSurf),
    leftFill: surfFill(leftSurf),
    rightFill: surfFill(rightSurf),
    centerFill: surfFill("O"),
  };
}

function buildRootLayout(td: ToothData, cx: number, baseY: number, dir: -1 | 1): ToothRootLayout {
  const tipY = baseY + dir * 24;
  const midY = baseY + dir * 12;
  const hasRct = td.restorations.some((r) => r.kind === "root-canal");

  if (td.status === "missing" || td.status === "unerupted") {
    return {
      kind: "none",
      cx,
      baseY,
      tipY,
      dir,
      implantTop: 0,
      implantH: 0,
      implantThreads: [],
      implantBadgeY: 0,
      rootPath: "",
      hasRct: false,
    };
  }

  if (td.status === "implant") {
    const implantTop = Math.min(baseY, tipY);
    const implantH = Math.abs(tipY - baseY) - 2;
    const implantThreads: number[] = [];
    for (let t = 4; t < implantH - 2; t += 4.5) implantThreads.push(t);
    const implantBadgeY = dir === -1 ? tipY - 3 : tipY + 9;
    return {
      kind: "implant",
      cx,
      baseY,
      tipY,
      dir,
      implantTop,
      implantH,
      implantThreads,
      implantBadgeY,
      rootPath: "",
      hasRct: false,
    };
  }

  const isMolar = MOLAR_TEETH.has(td.tooth);
  const rootPath = isMolar
    ? `M${cx - 10},${baseY} Q${cx - 11},${midY} ${cx - 6},${tipY} Q${cx - 2},${midY + dir * 2} ${cx},${baseY + dir * 7} Q${cx + 2},${midY + dir * 2} ${cx + 6},${tipY} Q${cx + 11},${midY} ${cx + 10},${baseY} Z`
    : `M${cx - 7},${baseY} Q${cx - 5},${midY} ${cx},${tipY} Q${cx + 5},${midY} ${cx + 7},${baseY} Z`;

  return {
    kind: isMolar ? "molar" : "single",
    cx,
    baseY,
    tipY,
    dir,
    implantTop: 0,
    implantH: 0,
    implantThreads: [],
    implantBadgeY: 0,
    rootPath,
    hasRct,
  };
}

function buildOdontogramLayout(teeth: Map<number, ToothData>): OdontogramLayout {
  const width = 960;
  const height = 568;
  const leftPad = 48;
  const toothW = 54;
  const midGap = 16;
  const archSpanW = 16 * toothW + midGap;
  const midlineX = leftPad + 8 * toothW + midGap / 2;
  const toothX = (colIdx: number) => leftPad + colIdx * toothW + (colIdx >= 8 ? midGap : 0);

  const buildRibbon = (
    id: string,
    arch: readonly number[],
    surface: "B" | "L",
    baselineY: number,
    growDir: -1 | 1,
    ribbonH: number,
    labelText: string,
  ): ProbingRibbonLayout => {
    const scale = ribbonH / 10;
    const threshY = baselineY + growDir * (3 * scale);
    const labelY = baselineY + growDir * (ribbonH * 0.55) + 3;
    const xStart = leftPad;
    const xEnd = leftPad + archSpanW;
    const sites: ProbingSiteLayout[] = [];
    const siteOffsets = [11, 27, 43];

    arch.forEach((toothNum, colIdx) => {
      const td = teeth.get(toothNum)!;
      const x = toothX(colIdx);
      const isRightSide = colIdx < 8;
      const idxs =
        surface === "B"
          ? isRightSide
            ? [2, 1, 0]
            : [0, 1, 2]
          : isRightSide
            ? [5, 4, 3]
            : [3, 4, 5];

      idxs.forEach((siteIdx, k) => {
        const d = td.probing[siteIdx] ?? null;
        const bop = td.bop[siteIdx] === true;
        const sx = x + siteOffsets[k]!;
        const barHeight = d != null ? Math.min(d, 11) * scale : 0;
        const barY = growDir === -1 ? baselineY - barHeight : baselineY;
        const numY = growDir === -1 ? baselineY + 10 : baselineY - 3;
        const bopDotY = growDir === -1 ? baselineY + 15.5 : baselineY - 11.5;

        if (d != null || bop) {
          sites.push({
            key: `${id}-${toothNum}-${siteIdx}`,
            sx,
            depth: d,
            barY,
            barHeight,
            barColor: d != null ? depthColor(d) : "#64748b",
            barOpacity: d != null && d >= 4 ? 0.9 : 0.55,
            numY,
            textColor: d != null ? depthTextColor(d) : "#475569",
            bold: d != null && d >= 4,
            bop,
            bopDotY,
          });
        }
      });
    });

    return {
      id,
      labelText,
      labelY,
      baselineY,
      threshY,
      xStart,
      xEnd,
      sites,
    };
  };

  const ribbons: ProbingRibbonLayout[] = [
    buildRibbon("max-b", UPPER_ARCH, "B", 54, -1, 40, "MAX B"),
    buildRibbon("max-l", UPPER_ARCH, "L", 202, 1, 34, "MAX L"),
    buildRibbon("man-l", LOWER_ARCH, "L", 336, -1, 34, "MAN L"),
    buildRibbon("man-b", LOWER_ARCH, "B", 498, 1, 40, "MAN B"),
  ];

  const teethSlots: OdontogramToothSlot[] = [];

  UPPER_ARCH.forEach((toothNum, colIdx) => {
    const td = teeth.get(toothNum)!;
    const cx = toothX(colIdx) + toothW / 2;
    const isRightSide = colIdx < 8;
    const badges: string[] = [];
    if (td.mobility > 0) badges.push(`M${td.mobility}`);
    if (td.furcation > 0) badges.push(`F${td.furcation}`);

    teethSlots.push({
      tooth: toothNum,
      fdi: td.fdi,
      isUpper: true,
      isMissing: td.status === "missing",
      cx,
      numY: 84,
      fdiY: 94,
      badgeText: badges.join(" "),
      badgeY: 97,
      crown: buildCrownLayout(td, cx, 162, 38, true, isRightSide),
      root: buildRootLayout(td, cx, 142, -1),
    });
  });

  LOWER_ARCH.forEach((toothNum, colIdx) => {
    const td = teeth.get(toothNum)!;
    const cx = toothX(colIdx) + toothW / 2;
    const isRightSide = colIdx < 8;
    const badges: string[] = [];
    if (td.mobility > 0) badges.push(`M${td.mobility}`);
    if (td.furcation > 0) badges.push(`F${td.furcation}`);

    teethSlots.push({
      tooth: toothNum,
      fdi: td.fdi,
      isUpper: false,
      isMissing: td.status === "missing",
      cx,
      numY: 458,
      fdiY: 468,
      badgeText: badges.join(" "),
      badgeY: 432,
      crown: buildCrownLayout(td, cx, 384, 38, false, isRightSide),
      root: buildRootLayout(td, cx, 404, 1),
    });
  });

  const presentCount = [...teeth.values()].filter((t) => t.status === "present").length;
  const ariaLabel = `32-tooth adult anatomical odontogram and 6-site periodontal probing chart: ${presentCount} teeth present across maxillary arch #1–#16 and mandibular arch #32–#17.`;

  return {
    width,
    height,
    leftPad,
    toothW,
    midGap,
    midlineX,
    archSpanW,
    ribbons,
    teethSlots,
    ariaLabel,
  };
}

/* ---------- Main ViewModel Extractor ---------- */

export function extractDentalChartViewModel(bundle: any): DentalChartViewModel {
  const resources = bundleResources(bundle);

  let patientName = "";
  let patientBirthDate = "";
  let providerName = "";
  let examDate = "";
  let note = "";

  const teeth = new Map<number, ToothData>();
  for (let n = 1; n <= 32; n++) {
    teeth.set(n, {
      tooth: n,
      fdi: UNIVERSAL_TO_FDI[n]!,
      status: "uncharted",
      probing: [null, null, null, null, null, null],
      margin: [null, null, null, null, null, null],
      bop: [null, null, null, null, null, null],
      mobility: 0,
      furcation: 0,
      caries: [],
      restorations: [],
    });
  }

  let summaryObs: any = null;

  for (const r of resources) {
    if (r.resourceType === "Patient") {
      patientName = formatPersonName(r);
      if (r.birthDate) patientBirthDate = String(r.birthDate);
    } else if (r.resourceType === "Practitioner") {
      providerName = formatPersonName(r);
    } else if (r.resourceType === "Observation") {
      const code0 = codingsOf(r.code)[0]?.code ?? "";
      const id = String(r.id ?? "");
      if (!examDate && r.effectiveDateTime) examDate = String(r.effectiveDateTime);

      if (id === "perio-summary" || code0 === "perio-summary") {
        summaryObs = r;
        if (r.effectiveDateTime) examDate = String(r.effectiveDateTime);
        const firstNote = extractNotes(r)[0];
        if (firstNote) note = firstNote;
        continue;
      }

      const { tooth, fdi } = getToothNumber(r);
      if (tooth == null) continue;
      const td = teeth.get(tooth)!;
      if (fdi) td.fdi = fdi;

      if (id.startsWith("tooth-") || code0 === "tooth-status") {
        const stCode = String(
          r.valueCodeableConcept?.coding?.[0]?.code ?? r.valueCodeableConcept?.text ?? "present",
        ).toLowerCase();
        if (
          stCode === "present" ||
          stCode === "missing" ||
          stCode === "implant" ||
          stCode === "unerupted" ||
          stCode === "root-tip"
        ) {
          td.status = stCode;
        } else {
          td.status = "present";
        }
      } else if (id.startsWith("perio-") || code0 === "286546002") {
        const comps = Array.isArray(r.component) ? r.component : [];
        for (const c of comps) {
          const cc = codingsOf(c?.code)[0]?.code ?? "";
          if (cc.startsWith("probing-")) {
            const idx = SITE_INDEX[cc.slice(8)];
            if (idx != null && isFiniteNum(c.valueQuantity?.value)) td.probing[idx] = c.valueQuantity.value;
          } else if (cc.startsWith("margin-")) {
            const idx = SITE_INDEX[cc.slice(7)];
            if (idx != null && isFiniteNum(c.valueQuantity?.value)) td.margin[idx] = c.valueQuantity.value;
          } else if (cc.startsWith("bop-")) {
            const idx = SITE_INDEX[cc.slice(4)];
            if (idx != null && typeof c.valueBoolean === "boolean") td.bop[idx] = c.valueBoolean;
          } else if (cc === "mobility" && isFiniteNum(c.valueInteger)) {
            td.mobility = c.valueInteger;
          } else if (cc === "furcation" && isFiniteNum(c.valueInteger)) {
            td.furcation = c.valueInteger;
          }
        }
      } else if (id.startsWith("caries-") || code0 === "80967001") {
        for (const s of parseSurfaces(r.valueCodeableConcept)) {
          if (!td.caries.includes(s)) td.caries.push(s);
        }
      } else if (
        id.startsWith("restoration-") ||
        code0.startsWith("restoration-") ||
        profilesOf(r).some((p) => p.includes("shc2-dental-chart-restoration")) ||
        r.valueCodeableConcept != null
      ) {
        const label = ccLabel(r.code, "Restoration");
        td.restorations.push({
          kind: parseRestorationKind(code0, label),
          label,
          surfaces: parseSurfaces(r.valueCodeableConcept),
        });
      }
    }
  }

  let calcPresent = 0;
  let calcMissing = 0;
  let calcImplants = 0;
  let calcSites = 0;
  let calcBop = 0;
  let calcBopEval = 0;
  let calcGe4 = 0;
  let calcGe6 = 0;
  let calcMax = 0;
  let calcCaries = 0;
  let totalCariesSurfaces = 0;

  for (const td of teeth.values()) {
    if (td.status === "present") calcPresent++;
    else if (td.status === "missing") calcMissing++;
    else if (td.status === "implant") calcImplants++;
    if (td.caries.length > 0) {
      calcCaries++;
      totalCariesSurfaces += td.caries.length;
    }
    for (const d of td.probing) {
      if (d != null) {
        calcSites++;
        if (d >= 4) calcGe4++;
        if (d >= 6) calcGe6++;
        if (d > calcMax) calcMax = d;
      }
    }
    for (const b of td.bop) {
      if (b != null) {
        calcBopEval++;
        if (b) calcBop++;
      }
    }
  }

  const compVal = (code: string): number | null => findComponentQuantity(summaryObs, code)?.value ?? null;

  const summary: PerioSummaryData = {
    examDate,
    note,
    teethPresent: compVal("teeth-present") ?? calcPresent,
    teethMissing: compVal("teeth-missing") ?? calcMissing,
    teethImplants: compVal("teeth-implants") ?? calcImplants,
    sitesProbed: compVal("sites-probed") ?? calcSites,
    bopPercent:
      compVal("bop-percent") ?? (calcBopEval > 0 ? Math.round((calcBop * 1000) / calcBopEval) / 10 : 0),
    bopSites: calcBop,
    sitesGe4mm: compVal("sites-ge-4mm") ?? calcGe4,
    sitesGe6mm: compVal("sites-ge-6mm") ?? calcGe6,
    maxProbingDepthMm: compVal("max-probing-depth") ?? calcMax,
    activeCariesTeeth: compVal("active-caries-teeth") ?? calcCaries,
  };

  const title = patientName
    ? `${patientName} — Dental & Periodontal Chart`
    : "Adult Dental & Periodontal Chart";

  const mapTriplet = (vals: (number | null)[]) =>
    vals.map((v) => ({
      value: v,
      cls: v == null ? "" : v >= 6 ? "dc-d6" : v >= 4 ? "dc-d4" : "dc-d0",
    }));

  const notableFindings: DentalFindingRow[] = [...teeth.values()]
    .filter(isNotableTooth)
    .sort((a, b) => a.tooth - b.tooth)
    .map((td) => {
      const statusPillClass =
        td.status === "implant"
          ? "pill pill-brand"
          : td.status === "missing"
            ? "pill pill-muted"
            : td.status === "root-tip"
              ? "pill pill-alert"
              : "pill";

      const bopCount = td.bop.filter((b) => b === true).length;
      const minMargin = td.margin.reduce<number | null>(
        (acc, v) => (v != null && (acc == null || v < acc) ? v : acc),
        null,
      );

      return {
        tooth: td.tooth,
        fdi: td.fdi,
        statusLabel: STATUS_LABEL[td.status],
        statusPillClass,
        hasProbing: td.probing.some((v) => v != null),
        buccalProbing: mapTriplet(td.probing.slice(0, 3)),
        lingualProbing: mapTriplet(td.probing.slice(3, 6)),
        bopCount,
        minMargin,
        mobility: td.mobility,
        furcation: td.furcation,
        caries: td.caries,
        restorations: td.restorations.map((r) => ({
          label: r.label,
          surfacesText: r.surfaces.length ? ` (${r.surfaces.join(",")})` : "",
        })),
      };
    });

  return {
    title,
    patientName,
    patientBirthDate,
    providerName,
    slug: slugifyId(patientName),
    resourceCount: resources.length,
    summary,
    teeth,
    totalCariesSurfaces,
    bopKpiClass:
      summary.bopPercent >= 25
        ? "kpi-tile kpi-alert"
        : summary.bopPercent >= 10
          ? "kpi-tile kpi-warn"
          : "kpi-tile",
    pocketKpiClass:
      summary.sitesGe6mm > 0
        ? "kpi-tile kpi-alert"
        : summary.sitesGe4mm > 0
          ? "kpi-tile kpi-warn"
          : "kpi-tile",
    cariesKpiClass: summary.activeCariesTeeth > 0 ? "kpi-tile kpi-alert" : "kpi-tile",
    odontogram: buildOdontogramLayout(teeth),
    notableFindings,
  };
}
