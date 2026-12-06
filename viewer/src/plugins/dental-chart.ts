/**
 * dental-chart.ts — Clinical visualization plugin for the `dental-chart` SHA-256 extension codec.
 *
 * Pure FHIR R4 Bundle consumer: parses Patient, Practitioner, `perio-summary` Observation, and
 * per-tooth status, 6-site periodontal probing/margin/BOP/mobility/furcation, active caries, and
 * restoration Observations into an anatomical 32-tooth odontogram SVG, 6-site probing depth
 * ribbons, KPI summary strip, and stacked clinical findings table.
 */
import { bundleResources, codingsOf, esc, pluginCssFor } from "./shared.ts";
import type { CodecRenderer, RenderContext, RenderedView, ViewerPlugin } from "../renderers.ts";

export function scoreDentalChart(bundle: any): number {
  if (
    Array.isArray(bundle?.meta?.profile) &&
    bundle.meta.profile.some((p: unknown) => typeof p === "string" && p.includes("shc2-dental-chart-"))
  ) {
    return 100;
  }
  let score = 0;
  for (const r of bundleResources(bundle)) {
    if (
      Array.isArray(r?.meta?.profile) &&
      r.meta.profile.some((p: unknown) => typeof p === "string" && p.includes("shc2-dental-chart-"))
    ) {
      return 100;
    }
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

type ToothStatus = "present" | "missing" | "implant" | "unerupted" | "root-tip" | "uncharted";
type Surface = "M" | "O" | "D" | "B" | "L";
type RestorativeKind = "amalgam" | "composite" | "crown" | "veneer" | "pontic" | "root-canal" | "sealant" | "other";

interface RestorationRec {
  kind: RestorativeKind;
  label: string;
  surfaces: Surface[];
}

interface ToothData {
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

interface PerioSummaryData {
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

const UNIVERSAL_TO_FDI: Record<number, string> = {
  1: "18", 2: "17", 3: "16", 4: "15", 5: "14", 6: "13", 7: "12", 8: "11",
  9: "21", 10: "22", 11: "23", 12: "24", 13: "25", 14: "26", 15: "27", 16: "28",
  17: "38", 18: "37", 19: "36", 20: "35", 21: "34", 22: "33", 23: "32", 24: "31",
  25: "41", 26: "42", 27: "43", 28: "44", 29: "45", 30: "46", 31: "47", 32: "48",
};
const FDI_TO_UNIVERSAL: Record<string, number> = Object.fromEntries(
  Object.entries(UNIVERSAL_TO_FDI).map(([u, fdi]) => [fdi, Number(u)]),
);

const UPPER_ARCH = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16] as const;
const LOWER_ARCH = [32, 31, 30, 29, 28, 27, 26, 25, 24, 23, 22, 21, 20, 19, 18, 17] as const;
const SITE_INDEX: Record<string, number> = { MB: 0, B: 1, DB: 2, ML: 3, L: 4, DL: 5 };
const VALID_SURFACES = new Set<Surface>(["M", "O", "D", "B", "L"]);

const countFmt = new Intl.NumberFormat("en-US");

function fmtBytesShort(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(2)} MB`;
  if (n >= 10_000) return `${Math.round(n / 1000)} KB`;
  return `${countFmt.format(n)} B`;
}

function formatPersonName(resource: any): string {
  const n = Array.isArray(resource?.name) ? resource.name[0] : null;
  if (!n) return "";
  if (n.text) return String(n.text);
  const given = Array.isArray(n.given) ? n.given.filter(Boolean).join(" ") : "";
  const family = n.family ? String(n.family) : "";
  return [given, family].filter(Boolean).join(" ");
}

function getToothNumber(obs: any): { tooth: number | null; fdi: string | null } {
  let tooth: number | null = null;
  let fdi: string | null = null;
  const codings = Array.isArray(obs?.bodySite?.coding) ? obs.bodySite.coding : [];
  for (const c of codings) {
    const sys = String(c?.system ?? "");
    const code = String(c?.code ?? "");
    if (
      (sys.includes("CodeSystem/ADAUniversalToothDesignationSystem") ||
        sys.includes("ada-universal-tooth-designation")) &&
      /^\d+$/.test(code)
    ) {
      const n = Number(code);
      if (n >= 1 && n <= 32) tooth = n;
    } else if ((sys.includes("CodeSystem/ex-tooth") || sys.includes("iso:3950")) && code) {
      if (code in FDI_TO_UNIVERSAL) {
        fdi = code;
        if (tooth == null) tooth = FDI_TO_UNIVERSAL[code]!;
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
  const codings = Array.isArray(vcc?.coding) ? vcc.coding : [];
  for (const c of codings) {
    const code = String(c?.code ?? "");
    const m = code.match(/^surface-([MODBL])$/);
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

function parseBundle(bundle: any): {
  patientName: string;
  patientBirthDate: string;
  providerName: string;
  summary: PerioSummaryData;
  teeth: Map<number, ToothData>;
} {
  const entries: any[] = Array.isArray(bundle?.entry) ? bundle.entry : [];
  const resources = entries.map((e) => e?.resource).filter(Boolean);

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
      const code0 = r.code?.coding?.[0]?.code ? String(r.code.coding[0].code) : "";
      const id = String(r.id ?? "");
      if (!examDate && r.effectiveDateTime) examDate = String(r.effectiveDateTime);

      if (id === "perio-summary" || code0 === "perio-summary") {
        summaryObs = r;
        if (r.effectiveDateTime) examDate = String(r.effectiveDateTime);
        if (Array.isArray(r.note) && r.note[0]?.text) note = String(r.note[0].text);
        continue;
      }

      const { tooth, fdi } = getToothNumber(r);
      if (tooth == null) continue;
      const td = teeth.get(tooth)!;
      if (fdi) td.fdi = fdi;

      if (id.startsWith("tooth-") || code0 === "tooth-status") {
        const stCode = String(r.valueCodeableConcept?.coding?.[0]?.code ?? r.valueCodeableConcept?.text ?? "present").toLowerCase();
        if (stCode === "present" || stCode === "missing" || stCode === "implant" || stCode === "unerupted" || stCode === "root-tip") {
          td.status = stCode;
        } else {
          td.status = "present";
        }
      } else if (id.startsWith("perio-") || code0 === "286546002") {
        const comps = Array.isArray(r.component) ? r.component : [];
        for (const c of comps) {
          const cc = String(c?.code?.coding?.[0]?.code ?? "");
          if (cc.startsWith("probing-")) {
            const idx = SITE_INDEX[cc.slice(8)];
            if (idx != null && typeof c.valueQuantity?.value === "number") td.probing[idx] = c.valueQuantity.value;
          } else if (cc.startsWith("margin-")) {
            const idx = SITE_INDEX[cc.slice(7)];
            if (idx != null && typeof c.valueQuantity?.value === "number") td.margin[idx] = c.valueQuantity.value;
          } else if (cc.startsWith("bop-")) {
            const idx = SITE_INDEX[cc.slice(4)];
            if (idx != null && typeof c.valueBoolean === "boolean") td.bop[idx] = c.valueBoolean;
          } else if (cc === "mobility" && typeof c.valueInteger === "number") {
            td.mobility = c.valueInteger;
          } else if (cc === "furcation" && typeof c.valueInteger === "number") {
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
        (Array.isArray(r?.meta?.profile) &&
          r.meta.profile.some((p: unknown) => typeof p === "string" && p.includes("shc2-dental-chart-restoration"))) ||
        r.valueCodeableConcept != null
      ) {
        const label = String((r.code?.text ?? r.code?.coding?.[0]?.display ?? code0) || "Restoration");
        td.restorations.push({
          kind: parseRestorationKind(code0, label),
          label,
          surfaces: parseSurfaces(r.valueCodeableConcept),
        });
      }
    }
  }

  // Compute live counts from per-tooth observations (and blend with perio-summary when present)
  let calcPresent = 0, calcMissing = 0, calcImplants = 0;
  let calcSites = 0, calcBop = 0, calcBopEval = 0, calcGe4 = 0, calcGe6 = 0, calcMax = 0, calcCaries = 0;
  for (const td of teeth.values()) {
    if (td.status === "present") calcPresent++;
    else if (td.status === "missing") calcMissing++;
    else if (td.status === "implant") calcImplants++;
    if (td.caries.length > 0) calcCaries++;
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

  const compVal = (code: string): number | null => {
    if (!summaryObs || !Array.isArray(summaryObs.component)) return null;
    const found = summaryObs.component.find((c: any) => c?.code?.coding?.[0]?.code === code);
    return typeof found?.valueQuantity?.value === "number" ? found.valueQuantity.value : null;
  };

  const summary: PerioSummaryData = {
    examDate,
    note,
    teethPresent: compVal("teeth-present") ?? calcPresent,
    teethMissing: compVal("teeth-missing") ?? calcMissing,
    teethImplants: compVal("teeth-implants") ?? calcImplants,
    sitesProbed: compVal("sites-probed") ?? calcSites,
    bopPercent: compVal("bop-percent") ?? (calcBopEval > 0 ? Math.round((calcBop * 1000) / calcBopEval) / 10 : 0),
    bopSites: calcBop,
    sitesGe4mm: compVal("sites-ge-4mm") ?? calcGe4,
    sitesGe6mm: compVal("sites-ge-6mm") ?? calcGe6,
    maxProbingDepthMm: compVal("max-probing-depth") ?? calcMax,
    activeCariesTeeth: compVal("active-caries-teeth") ?? calcCaries,
  };

  return { patientName, patientBirthDate, providerName, summary, teeth };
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

/**
 * Render an anatomical 32-tooth odontogram SVG with Upper (#1-#16) and Lower (#32-#17) arches,
 * 5-surface crown diagrams, root/implant/endodontic markers, mobility/furcation badges, and
 * buccal + lingual 6-site probing depth ribbons with dashed 3 mm healthy threshold lines.
 */
function renderOdontogramSvg(teeth: Map<number, ToothData>): string {
  const W = 960;
  const H = 568;
  const leftPad = 48;
  const toothW = 54;
  const midGap = 16; // visual midline gap between #8|#9 and #25|#24

  const toothX = (colIdx: number) => leftPad + colIdx * toothW + (colIdx >= 8 ? midGap : 0);
  const midlineX = leftPad + 8 * toothW + midGap / 2;

  const defs = `<defs>
  <pattern id="dc-caries-hatch" width="5" height="5" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
    <rect width="5" height="5" fill="#fecaca"/>
    <line x1="0" y1="0" x2="0" y2="5" stroke="#dc2626" stroke-width="2.4"/>
  </pattern>
  <pattern id="dc-missing-hatch" width="6" height="6" patternUnits="userSpaceOnUse" patternTransform="rotate(-45)">
    <rect width="6" height="6" fill="#f8fafc"/>
    <line x1="0" y1="0" x2="0" y2="6" stroke="#cbd5e1" stroke-width="1.5"/>
  </pattern>
</defs>`;

  const parts: string[] = [];

  // Subtle backdrop
  parts.push(`<rect x="0" y="0" width="${W}" height="${H}" rx="8" fill="#ffffff"/>`);

  // Vertical midline guide
  parts.push(`<line x1="${midlineX}" y1="14" x2="${midlineX}" y2="${H - 14}" stroke="#cbd5e1" stroke-width="1.2" stroke-dasharray="4 3"/>`);

  // Helper to draw a 5-surface crown diagram at (cx, cy) of size s x s
  const drawCrown = (td: ToothData, cx: number, cy: number, s: number, isUpper: boolean, isRightSide: boolean) => {
    const x0 = cx - s / 2;
    const y0 = cy - s / 2;
    const x1 = cx + s / 2;
    const y1 = cy + s / 2;
    const ins = s * 0.27;
    const ix0 = x0 + ins;
    const iy0 = y0 + ins;
    const ix1 = x1 - ins;
    const iy1 = y1 - ins;

    const hasCrown = td.restorations.some((r) => r.kind === "crown");
    const hasVeneer = td.restorations.some((r) => r.kind === "veneer");
    const hasPontic = td.restorations.some((r) => r.kind === "pontic");

    if (td.status === "missing") {
      if (hasPontic) {
        parts.push(`<rect x="${x0}" y="${y0 + 3}" width="${s}" height="${s - 6}" rx="4" fill="#e0f2fe" stroke="#0369a1" stroke-width="1.6"/>`);
        parts.push(`<line x1="${x0 - 4}" y1="${cy}" x2="${x0}" y2="${cy}" stroke="#0369a1" stroke-width="2.5"/>`);
        parts.push(`<line x1="${x1}" y1="${cy}" x2="${x1 + 4}" y2="${cy}" stroke="#0369a1" stroke-width="2.5"/>`);
        parts.push(`<text x="${cx}" y="${cy + 3.5}" text-anchor="middle" font-size="8.5" font-weight="700" fill="#075985">PONTIC</text>`);
      } else {
        parts.push(`<rect x="${x0 + 2}" y="${y0 + 2}" width="${s - 4}" height="${s - 4}" rx="5" fill="url(#dc-missing-hatch)" stroke="#94a3b8" stroke-width="1.2" stroke-dasharray="3 2.5"/>`);
        parts.push(`<line x1="${x0 + 8}" y1="${y0 + 8}" x2="${x1 - 8}" y2="${y1 - 8}" stroke="#94a3b8" stroke-width="1.8" stroke-linecap="round"/>`);
        parts.push(`<line x1="${x1 - 8}" y1="${y0 + 8}" x2="${x0 + 8}" y2="${y1 - 8}" stroke="#94a3b8" stroke-width="1.8" stroke-linecap="round"/>`);
      }
      return;
    }

    if (td.status === "unerupted") {
      parts.push(`<rect x="${x0 + 2}" y="${y0 + 2}" width="${s - 4}" height="${s - 4}" rx="8" fill="#f1f5f9" stroke="#64748b" stroke-width="1.3" stroke-dasharray="3 2"/>`);
      parts.push(`<text x="${cx}" y="${cy + 3.5}" text-anchor="middle" font-size="8.5" font-weight="600" fill="#475569">UNER</text>`);
      return;
    }

    if (td.status === "root-tip") {
      parts.push(`<rect x="${x0 + 3}" y="${y0 + 3}" width="${s - 6}" height="${s - 6}" rx="6" fill="#fef2f2" stroke="#b91c1c" stroke-width="1.5" stroke-dasharray="3 2"/>`);
      parts.push(`<text x="${cx}" y="${cy + 3.5}" text-anchor="middle" font-size="8.5" font-weight="700" fill="#b91c1c">ROOT</text>`);
      return;
    }

    // Determine surface fills: caries overrides restoration visually (highest clinical urgency)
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

    const strokeCol = td.status === "implant" ? "#0369a1" : "#334155";
    // 5 anatomical polygons
    parts.push(`<polygon points="${x0},${y0} ${x1},${y0} ${ix1},${iy0} ${ix0},${iy0}" fill="${surfFill(topSurf)}" stroke="${strokeCol}" stroke-width="1"/>`);
    parts.push(`<polygon points="${ix0},${iy1} ${ix1},${iy1} ${x1},${y1} ${x0},${y1}" fill="${surfFill(botSurf)}" stroke="${strokeCol}" stroke-width="1"/>`);
    parts.push(`<polygon points="${x0},${y0} ${ix0},${iy0} ${ix0},${iy1} ${x0},${y1}" fill="${surfFill(leftSurf)}" stroke="${strokeCol}" stroke-width="1"/>`);
    parts.push(`<polygon points="${ix1},${iy0} ${x1},${y0} ${x1},${y1} ${ix1},${iy1}" fill="${surfFill(rightSurf)}" stroke="${strokeCol}" stroke-width="1"/>`);
    parts.push(`<rect x="${ix0}" y="${iy0}" width="${ix1 - ix0}" height="${iy1 - iy0}" fill="${surfFill("O")}" stroke="${strokeCol}" stroke-width="1"/>`);

    // Full-coverage crown ring
    if (hasCrown) {
      parts.push(`<rect x="${x0 - 2.5}" y="${y0 - 2.5}" width="${s + 5}" height="${s + 5}" rx="5" fill="none" stroke="#b45309" stroke-width="2.4"/>`);
      parts.push(`<rect x="${x0 - 0.5}" y="${y0 - 0.5}" width="${s + 1}" height="${s + 1}" rx="3" fill="none" stroke="#f59e0b" stroke-width="1.2"/>`);
    }

    // Active caries high-contrast corner alert dot
    if (td.caries.length > 0) {
      parts.push(`<circle cx="${x1 - 2}" cy="${y0 + 2}" r="4.2" fill="#dc2626" stroke="#ffffff" stroke-width="1.2"/>`);
    }
  };

  // Helper to draw root / implant / endodontic indicator
  const drawRoot = (td: ToothData, cx: number, baseY: number, dir: -1 | 1) => {
    // dir = -1 for maxillary (root points up), +1 for mandibular (root points down)
    const tipY = baseY + dir * 24;
    const midY = baseY + dir * 12;
    const hasRct = td.restorations.some((r) => r.kind === "root-canal");

    if (td.status === "missing" || td.status === "unerupted") return;

    if (td.status === "implant") {
      // Metallic screw fixture
      const top = Math.min(baseY, tipY);
      const h = Math.abs(tipY - baseY) - 2;
      parts.push(`<rect x="${cx - 6}" y="${top + 1}" width="12" height="${h}" rx="2" fill="#e2e8f0" stroke="#0369a1" stroke-width="1.4"/>`);
      for (let t = 4; t < h - 2; t += 4.5) {
        parts.push(`<line x1="${cx - 6}" y1="${top + 1 + t}" x2="${cx + 6}" y2="${top + 3 + t}" stroke="#0284c7" stroke-width="1.3"/>`);
      }
      const badgeY = dir === -1 ? tipY - 3 : tipY + 9;
      parts.push(`<text x="${cx}" y="${badgeY}" text-anchor="middle" font-size="7.5" font-weight="700" fill="#0369a1">IMP</text>`);
      return;
    }

    // Molar / premolar vs anterior root silhouette
    const isMolar = [1, 2, 3, 14, 15, 16, 17, 18, 19, 30, 31, 32].includes(td.tooth);
    if (isMolar) {
      parts.push(`<path d="M${cx - 10},${baseY} Q${cx - 11},${midY} ${cx - 6},${tipY} Q${cx - 2},${midY + dir * 2} ${cx},${baseY + dir * 7} Q${cx + 2},${midY + dir * 2} ${cx + 6},${tipY} Q${cx + 11},${midY} ${cx + 10},${baseY} Z" fill="#f8fafc" stroke="#94a3b8" stroke-width="1"/>`);
    } else {
      parts.push(`<path d="M${cx - 7},${baseY} Q${cx - 5},${midY} ${cx},${tipY} Q${cx + 5},${midY} ${cx + 7},${baseY} Z" fill="#f8fafc" stroke="#94a3b8" stroke-width="1"/>`);
    }

    // Endodontic (root canal) crimson vertical fill line
    if (hasRct) {
      if (isMolar) {
        parts.push(`<line x1="${cx - 5}" y1="${baseY + dir * 2}" x2="${cx - 5.5}" y2="${tipY - dir * 3}" stroke="#be123c" stroke-width="2.2" stroke-linecap="round"/>`);
        parts.push(`<line x1="${cx + 5}" y1="${baseY + dir * 2}" x2="${cx + 5.5}" y2="${tipY - dir * 3}" stroke="#be123c" stroke-width="2.2" stroke-linecap="round"/>`);
      } else {
        parts.push(`<line x1="${cx}" y1="${baseY + dir * 2}" x2="${cx}" y2="${tipY - dir * 2}" stroke="#be123c" stroke-width="2.4" stroke-linecap="round"/>`);
      }
    }
  };

  // Helper to draw 3-site probing bar ribbon + numbers + BOP dots
  const drawProbingRibbon = (
    arch: readonly number[],
    surface: "B" | "L",
    baselineY: number,
    growDir: -1 | 1, // -1 grows upward, +1 grows downward
    ribbonH: number,
    labelText: string,
  ) => {
    const scale = ribbonH / 10; // up to 10 mm fits inside ribbon (clamped at 12 mm visually)
    const threshY = baselineY + growDir * (3 * scale);

    // Side label
    const lblY = baselineY + growDir * (ribbonH * 0.55) + 3;
    parts.push(`<text x="6" y="${lblY}" font-size="9" font-weight="700" fill="#475569">${esc(labelText)}</text>`);
    parts.push(`<text x="6" y="${lblY + 10}" font-size="7.5" fill="#64748b">mm / BOP</text>`);

    // Baseline & 3 mm healthy threshold line
    const xStart = leftPad;
    const xEnd = leftPad + 16 * toothW + midGap;
    parts.push(`<line x1="${xStart}" y1="${baselineY}" x2="${xEnd}" y2="${baselineY}" stroke="#cbd5e1" stroke-width="1"/>`);
    parts.push(`<line x1="${xStart}" y1="${threshY}" x2="${xEnd}" y2="${threshY}" stroke="#0e6fb8" stroke-width="1" stroke-dasharray="3 3" opacity="0.65"/>`);
    parts.push(`<text x="${xEnd + 4}" y="${threshY + 3}" font-size="7.5" font-weight="600" fill="#0e6fb8">3mm</text>`);

    arch.forEach((toothNum, colIdx) => {
      const td = teeth.get(toothNum)!;
      const x = toothX(colIdx);
      const isRightSide = colIdx < 8;
      // Left-to-right anatomical site order across the arch:
      // Right quadrants: Distal -> Mid -> Mesial; Left quadrants: Mesial -> Mid -> Distal
      const idxs = surface === "B"
        ? (isRightSide ? [2, 1, 0] : [0, 1, 2])
        : (isRightSide ? [5, 4, 3] : [3, 4, 5]);

      const siteOffsets = [11, 27, 43];
      idxs.forEach((siteIdx, k) => {
        const d = td.probing[siteIdx];
        const bop = td.bop[siteIdx];
        const sx = x + siteOffsets[k]!;
        if (d != null) {
          const barLen = Math.min(d, 11) * scale;
          const by = growDir === -1 ? baselineY - barLen : baselineY;
          parts.push(`<rect x="${sx - 4.5}" y="${by.toFixed(1)}" width="9" height="${barLen.toFixed(1)}" rx="1.5" fill="${depthColor(d)}" opacity="${d >= 4 ? "0.9" : "0.55"}"/>`);
          // Crisp depth number right near baseline or bar tip
          const numY = growDir === -1 ? baselineY + 10 : baselineY - 3;
          parts.push(`<text x="${sx}" y="${numY}" text-anchor="middle" font-size="8.5" font-family="var(--font-mono), monospace" font-weight="${d >= 4 ? "700" : "500"}" fill="${depthTextColor(d)}">${d}</text>`);
        }
        if (bop) {
          const dotY = growDir === -1 ? baselineY + 15.5 : baselineY - 11.5;
          parts.push(`<circle cx="${sx}" cy="${dotY}" r="2.6" fill="#dc2626"/>`);
        }
      });
    });
  };

  // --- MAXILLARY ARCH (TOP HALF) ---
  // 1. Maxillary Buccal probing ribbon (grows upward from y=54)
  drawProbingRibbon(UPPER_ARCH, "B", 54, -1, 40, "MAX B");

  // 2. Maxillary tooth numbers (Universal + FDI) + mobility/furcation badges
  UPPER_ARCH.forEach((toothNum, colIdx) => {
    const td = teeth.get(toothNum)!;
    const x = toothX(colIdx);
    const cx = x + toothW / 2;
    const isRightSide = colIdx < 8;

    // Labels row (y=84..96)
    parts.push(`<text x="${cx}" y="84" text-anchor="middle" font-size="10" font-weight="700" fill="${td.status === "missing" ? "#94a3b8" : "#1f2933"}">#${toothNum}</text>`);
    parts.push(`<text x="${cx}" y="94" text-anchor="middle" font-size="8" font-family="var(--font-mono), monospace" fill="#64748b">${esc(td.fdi)}</text>`);

    // Mobility / Furcation badges
    const badges: string[] = [];
    if (td.mobility > 0) badges.push(`M${td.mobility}`);
    if (td.furcation > 0) badges.push(`F${td.furcation}`);
    if (badges.length) {
      const txt = badges.join(" ");
      parts.push(`<rect x="${cx - 17}" y="97" width="34" height="12" rx="3" fill="#fef3c7" stroke="#d97706" stroke-width="0.9"/>`);
      parts.push(`<text x="${cx}" y="106" text-anchor="middle" font-size="8" font-weight="700" fill="#92400e">${esc(txt)}</text>`);
    }

    // Root (pointing up from crown top y=144 to y=120)
    drawRoot(td, cx, 142, -1);
    // Crown (center y=162, size 38)
    drawCrown(td, cx, 162, 38, true, isRightSide);
  });

  // 3. Maxillary Lingual probing ribbon (grows downward from y=200)
  drawProbingRibbon(UPPER_ARCH, "L", 202, 1, 34, "MAX L");

  // --- ARCH MIDLINE DIVIDER BAND (y=260..286) ---
  parts.push(`<rect x="${leftPad}" y="256" width="${16 * toothW + midGap}" height="24" rx="4" fill="#f6f8fa" stroke="#e4e7eb" stroke-width="1"/>`);
  parts.push(`<text x="${leftPad + 12}" y="271.5" font-size="9.5" font-weight="700" letter-spacing="0.04em" fill="#4b5563">RIGHT · Q1 UPPER / Q4 LOWER</text>`);
  parts.push(`<text x="${midlineX}" y="271.5" text-anchor="middle" font-size="9" font-weight="700" letter-spacing="0.08em" fill="#094d80">MIDLINE</text>`);
  parts.push(`<text x="${leftPad + 16 * toothW + midGap - 12}" y="271.5" text-anchor="end" font-size="9.5" font-weight="700" letter-spacing="0.04em" fill="#4b5563">LEFT · Q2 UPPER / Q3 LOWER</text>`);

  // --- MANDIBULAR ARCH (BOTTOM HALF) ---
  // 4. Mandibular Lingual probing ribbon (grows upward from y=334)
  drawProbingRibbon(LOWER_ARCH, "L", 336, -1, 34, "MAN L");

  // 5. Mandibular crowns, roots, numbers, mobility/furcation
  LOWER_ARCH.forEach((toothNum, colIdx) => {
    const td = teeth.get(toothNum)!;
    const x = toothX(colIdx);
    const cx = x + toothW / 2;
    const isRightSide = colIdx < 8;

    // Crown (center y=384, size 38)
    drawCrown(td, cx, 384, 38, false, isRightSide);
    // Root (pointing down from y=404 to y=428)
    drawRoot(td, cx, 404, 1);

    // Mobility / Furcation badges
    const badges: string[] = [];
    if (td.mobility > 0) badges.push(`M${td.mobility}`);
    if (td.furcation > 0) badges.push(`F${td.furcation}`);
    if (badges.length) {
      const txt = badges.join(" ");
      parts.push(`<rect x="${cx - 17}" y="432" width="34" height="12" rx="3" fill="#fef3c7" stroke="#d97706" stroke-width="0.9"/>`);
      parts.push(`<text x="${cx}" y="441" text-anchor="middle" font-size="8" font-weight="700" fill="#92400e">${esc(txt)}</text>`);
    }

    // Labels row (y=457..467)
    parts.push(`<text x="${cx}" y="458" text-anchor="middle" font-size="10" font-weight="700" fill="${td.status === "missing" ? "#94a3b8" : "#1f2933"}">#${toothNum}</text>`);
    parts.push(`<text x="${cx}" y="468" text-anchor="middle" font-size="8" font-family="var(--font-mono), monospace" fill="#64748b">${esc(td.fdi)}</text>`);
  });

  // 6. Mandibular Buccal probing ribbon (grows downward from y=496)
  drawProbingRibbon(LOWER_ARCH, "B", 498, 1, 40, "MAN B");

  // Tooth aria summary
  const presentCount = [...teeth.values()].filter((t) => t.status === "present").length;
  const aria = `32-tooth adult anatomical odontogram and 6-site periodontal probing chart: ${presentCount} teeth present across maxillary arch #1–#16 and mandibular arch #32–#17.`;
  return `<svg class="dc-svg" viewBox="0 0 ${W} ${H}" role="img" aria-label="${esc(aria)}">${defs}${parts.join("")}</svg>`;
}

function isNotableTooth(td: ToothData): boolean {
  if (td.status !== "present" && td.status !== "uncharted") return true;
  if (td.probing.some((d) => d != null && d >= 4)) return true;
  if (td.bop.some((b) => b === true)) return true;
  if (td.mobility > 0 || td.furcation > 0) return true;
  if (td.caries.length > 0 || td.restorations.length > 0) return true;
  return false;
}

function fmtTriplet(vals: (number | null)[]): string {
  if (vals.every((v) => v == null)) return "—";
  return vals.map((v) => {
    if (v == null) return "–";
    const cls = v >= 6 ? "dc-d6" : v >= 4 ? "dc-d4" : "dc-d0";
    return `<span class="${cls}">${v}</span>`;
  }).join("·");
}

function renderFindingsTable(teeth: Map<number, ToothData>): string {
  const notable = [...teeth.values()].filter(isNotableTooth).sort((a, b) => a.tooth - b.tooth);
  if (!notable.length) {
    return `<section id="dc-findings">
<h2>Clinical findings by tooth</h2>
<div class="notice"><p><b>Healthy dentition and periodontium.</b> All charted teeth are present with probing depths ≤ 3 mm, no bleeding on probing, no mobility or furcation involvement, and no active caries or restorations recorded.</p></div>
</section>`;
  }

  const rows = notable.map((td) => {
    const statusLabel: Record<ToothStatus, string> = {
      present: "Present",
      missing: "Missing",
      implant: "Implant",
      unerupted: "Unerupted",
      "root-tip": "Root tip",
      uncharted: "Uncharted",
    };
    const stCls = td.status === "implant" ? "dc-st-imp" : td.status === "missing" ? "dc-st-miss" : td.status === "root-tip" ? "dc-st-warn" : "dc-st-ok";

    const buccalHtml = fmtTriplet(td.probing.slice(0, 3));
    const lingualHtml = fmtTriplet(td.probing.slice(3, 6));
    const hasProbing = td.probing.some((v) => v != null);
    const probingCell = hasProbing
      ? `<span class="mono dc-nowrap">B ${buccalHtml}</span><br><span class="mono dc-nowrap">L ${lingualHtml}</span>`
      : "—";

    const bopCount = td.bop.filter((b) => b === true).length;
    const minMargin = td.margin.reduce<number | null>((acc, v) => (v != null && (acc == null || v < acc) ? v : acc), null);
    const bopParts: string[] = [];
    if (bopCount > 0) bopParts.push(`<span class="dc-bop-pill">${bopCount}/6 BOP</span>`);
    if (minMargin != null && minMargin < 0) bopParts.push(`<span class="mono dc-nowrap">Rec ${minMargin} mm</span>`);
    const bopCell = bopParts.length ? bopParts.join(" ") : "—";

    const mfParts: string[] = [];
    if (td.mobility > 0) mfParts.push(`<span class="dc-mf-pill">Mobility M${td.mobility}</span>`);
    if (td.furcation > 0) mfParts.push(`<span class="dc-mf-pill">Furcation F${td.furcation}</span>`);
    const mfCell = mfParts.length ? mfParts.join(" ") : "—";

    const crParts: string[] = [];
    if (td.caries.length > 0) {
      crParts.push(`<span class="dc-caries-pill">Caries: ${esc(td.caries.join(","))}</span>`);
    }
    for (const r of td.restorations) {
      const surf = r.surfaces.length ? ` (${r.surfaces.join(",")})` : "";
      crParts.push(`<span class="dc-rest-pill">${esc(r.label)}${esc(surf)}</span>`);
    }
    const crCell = crParts.length ? crParts.join(" ") : "—";

    return `<tr>
<th scope="row" class="dc-nowrap"><span class="dc-tnum">#${td.tooth}</span> <span class="mono dc-fdi">FDI ${esc(td.fdi)}</span></th>
<td data-label="Status"><span class="dc-st ${stCls}">${esc(statusLabel[td.status])}</span></td>
<td data-label="Probing (MB·B·DB / ML·L·DL)">${probingCell}</td>
<td data-label="BOP &amp; recession">${bopCell}</td>
<td data-label="Mobility / furcation">${mfCell}</td>
<td data-label="Caries &amp; restorations">${crCell}</td>
</tr>`;
  }).join("\n");

  return `<section id="dc-findings">
<h2>Notable clinical findings (${notable.length} ${notable.length === 1 ? "tooth" : "teeth"})</h2>
<p class="note">Teeth with probing depths ≥ 4 mm, bleeding on probing, mobility or furcation involvement, active caries, existing restorations, implants, or missing status. Probing triplets are ordered <code>MB·B·DB</code> (buccal) and <code>ML·L·DL</code> (lingual) in mm.</p>
<div class="tablewrap stacks"><table>
<thead><tr><th>Tooth</th><th>Status</th><th>Probing (mm)</th><th>BOP &amp; rec.</th><th>Mob / Furc</th><th>Caries &amp; restorations</th></tr></thead>
<tbody>${rows}</tbody>
</table></div>
</section>`;
}

const CSS = `
.dc-meta-row { display: flex; flex-wrap: wrap; gap: var(--space-2) var(--space-4); margin: 0 0 var(--space-3); font-size: var(--fs-sm); color: var(--fg-2); }
.dc-meta-row strong { color: var(--fg-1); }
.dc-kpi-alert { border-color: #dc2626; background: #fef2f2; }
.dc-kpi-alert .v { color: #991b1b; }
.dc-kpi-warn { border-color: #d97706; background: #fffbeb; }
.dc-kpi-warn .v { color: #92400e; }
.dc-kpi-accent { border-color: var(--brand); background: var(--info-wash); }
.dc-kpi-accent .v { color: var(--brand-ink); }
.dc-chart-card { border: 1px solid var(--border); border-radius: var(--radius-md); background: var(--surface); padding: var(--space-3); margin: var(--space-3) 0; }
.dc-chart-scroll { overflow-x: auto; -webkit-overflow-scrolling: touch; max-width: 100%; }
.dc-svg { display: block; width: 100%; min-width: 680px; height: auto; }
.dc-scroll-hint { display: none; margin: var(--space-1) 0 0; font-size: var(--fs-xs); color: var(--fg-3); }
@media (max-width: 44rem) { .dc-scroll-hint { display: block; } }
.dc-nowrap { white-space: nowrap; }
#dc-findings table { width: 100%; }
.dc-legend { display: flex; flex-wrap: wrap; gap: var(--space-2) var(--space-4); margin: var(--space-3) 0 0; padding-top: var(--space-3); border-top: 1px solid var(--border-subtle); font-size: var(--fs-xs); color: var(--fg-2); list-style: none; }
.dc-legend li { display: inline-flex; align-items: center; gap: 6px; margin: 0; }
.dc-sw { display: inline-block; width: 13px; height: 13px; border-radius: 3px; flex: none; vertical-align: middle; }
.dc-sw-present { background: #fffdf7; border: 1.5px solid #334155; }
.dc-sw-missing { background: repeating-linear-gradient(-45deg, #f8fafc 0 3px, #cbd5e1 3px 4.5px); border: 1px dashed #94a3b8; }
.dc-sw-implant { background: #e0f2fe; border: 1.5px solid #0369a1; }
.dc-sw-crown { background: #fffdf7; border: 2.5px solid #b45309; }
.dc-sw-comp { background: #3b82f6; border: 1px solid #1d4ed8; }
.dc-sw-amalg { background: #64748b; border: 1px solid #334155; }
.dc-sw-rct { background: #fff; border: 1px solid #94a3b8; position: relative; }
.dc-sw-rct::after { content: ""; position: absolute; left: 5px; top: 1px; bottom: 1px; width: 2.5px; background: #be123c; border-radius: 1px; }
.dc-sw-caries { background: repeating-linear-gradient(45deg, #fecaca 0 3px, #dc2626 3px 5px); border: 1px solid #b91c1c; }
.dc-sw-bop { width: 9px; height: 9px; border-radius: 50%; background: #dc2626; }
.dc-sw-p4 { background: #d97706; }
.dc-sw-p6 { background: #dc2626; }
.dc-tnum { font-weight: 700; color: var(--fg-1); }
.dc-fdi { color: var(--fg-3); font-size: var(--fs-xs); margin-left: 4px; }
.dc-st { display: inline-block; padding: 1px 8px; border-radius: var(--radius-pill); font-size: var(--fs-xs); font-weight: 650; border: 1px solid var(--border-strong); background: var(--bg-alt); color: var(--fg-1); }
.dc-st-imp { background: #e0f2fe; border-color: #0284c7; color: #075985; }
.dc-st-miss { background: #f1f5f9; border-color: #94a3b8; color: #475569; border-style: dashed; }
.dc-st-warn { background: #fef2f2; border-color: #dc2626; color: #991b1b; }
.dc-d0 { color: var(--fg-2); }
.dc-d4 { color: #b45309; font-weight: 700; }
.dc-d6 { color: #b91c1c; font-weight: 800; text-decoration: underline; }
.dc-bop-pill { display: inline-block; padding: 1px 7px; border-radius: var(--radius-pill); background: #fef2f2; border: 1px solid #ef4444; color: #991b1b; font-size: var(--fs-xs); font-weight: 700; }
.dc-mf-pill { display: inline-block; padding: 1px 7px; border-radius: var(--radius-sm); background: #fffbeb; border: 1px solid #d97706; color: #92400e; font-size: var(--fs-xs); font-weight: 700; }
.dc-caries-pill { display: inline-block; padding: 1px 7px; border-radius: var(--radius-sm); background: #fef2f2; border: 1.5px solid #dc2626; color: #991b1b; font-size: var(--fs-xs); font-weight: 700; margin: 1px 2px 1px 0; }
.dc-rest-pill { display: inline-block; padding: 1px 7px; border-radius: var(--radius-sm); background: var(--bg-alt); border: 1px solid var(--border-strong); color: var(--fg-1); font-size: var(--fs-xs); font-weight: 500; margin: 1px 2px 1px 0; }
`;

export const renderDentalChart: CodecRenderer = (ctx: RenderContext): RenderedView => {
  const { patientName, patientBirthDate, providerName, summary, teeth } = parseBundle(ctx.bundle);

  const heading = patientName ? `${patientName} — Dental & Periodontal Chart` : "Adult Dental & Periodontal Chart";
  const badge = `<p class="codec-head-tags"><span class="tag">Codec · ${esc(ctx.codecName ?? "dental-chart")}</span><span class="tag">32-Tooth Odontogram &amp; Perio</span></p>`;

  const metaParts: string[] = [];
  if (patientBirthDate) metaParts.push(`<span>DOB <strong>${esc(patientBirthDate)}</strong></span>`);
  if (summary.examDate) metaParts.push(`<span>Exam date <strong>${esc(summary.examDate)}</strong></span>`);
  if (providerName) metaParts.push(`<span>Clinician <strong>${esc(providerName)}</strong></span>`);
  const metaRow = metaParts.length ? `<div class="dc-meta-row">${metaParts.join("")}</div>` : "";

  const ratio = ctx.cardBytes && ctx.cardBytes > 0 ? Math.max(1, Math.round(ctx.bundleBytes / ctx.cardBytes)) : null;
  const bopCls = summary.bopPercent >= 25 ? " dc-kpi-alert" : summary.bopPercent >= 10 ? " dc-kpi-warn" : "";
  const pocketCls = summary.sitesGe6mm > 0 ? " dc-kpi-alert" : summary.sitesGe4mm > 0 ? " dc-kpi-warn" : "";
  const cariesCls = summary.activeCariesTeeth > 0 ? " dc-kpi-alert" : "";

  const totalCariesSurfaces = [...teeth.values()].reduce((acc, t) => acc + t.caries.length, 0);

  const kpis = `<div class="kpi-strip" id="summary">
<div class="kpi-tile">
  <span class="k">Teeth charted</span>
  <span class="v">${summary.teethPresent} present</span>
  <span class="d">${summary.teethMissing} missing · ${summary.teethImplants} ${summary.teethImplants === 1 ? "implant" : "implants"}</span>
</div>
<div class="kpi-tile${bopCls}">
  <span class="k">Bleeding on probing</span>
  <span class="v">${summary.bopPercent.toFixed(1)}%</span>
  <span class="d">${countFmt.format(summary.bopSites)} of ${countFmt.format(summary.sitesProbed)} probed sites</span>
</div>
<div class="kpi-tile${pocketCls}">
  <span class="k">Pockets ≥4 mm / ≥6 mm</span>
  <span class="v">${countFmt.format(summary.sitesGe4mm)} / ${countFmt.format(summary.sitesGe6mm)}</span>
  <span class="d">Max depth ${summary.maxProbingDepthMm} mm</span>
</div>
<div class="kpi-tile${cariesCls}">
  <span class="k">Active caries</span>
  <span class="v">${summary.activeCariesTeeth} ${summary.activeCariesTeeth === 1 ? "tooth" : "teeth"}</span>
  <span class="d">${totalCariesSurfaces > 0 ? `${totalCariesSurfaces} affected ${totalCariesSurfaces === 1 ? "surface" : "surfaces"}` : "No active lesions"}</span>
</div>
${ctx.cardBytes != null ? `<div class="kpi-tile dc-kpi-accent">
  <span class="k">QR card size</span>
  <span class="v">${countFmt.format(ctx.cardBytes)} B</span>
  <span class="d">${ctx.qrVersion ? `Version ${ctx.qrVersion}-L · ` : ""}${ratio ? `~${countFmt.format(ratio)}× smaller than ${fmtBytesShort(ctx.bundleBytes)} FHIR` : fmtBytesShort(ctx.bundleBytes)}</span>
</div>` : `<div class="kpi-tile">
  <span class="k">FHIR bundle</span>
  <span class="v">${fmtBytesShort(ctx.bundleBytes)}</span>
  <span class="d">${countFmt.format((ctx.bundle?.entry ?? []).length)} resources</span>
</div>`}
</div>`;

  const clinicalNote = summary.note
    ? `<div class="notice"><p><b>Exam summary note:</b> ${esc(summary.note)}</p></div>`
    : "";

  const legend = `<ul class="dc-legend" aria-label="Odontogram symbol key">
<li><i class="dc-sw dc-sw-present" aria-hidden="true"></i>Present (5 surfaces)</li>
<li><i class="dc-sw dc-sw-missing" aria-hidden="true"></i>Missing (×)</li>
<li><i class="dc-sw dc-sw-implant" aria-hidden="true"></i>Implant (IMP)</li>
<li><i class="dc-sw dc-sw-crown" aria-hidden="true"></i>Full crown</li>
<li><i class="dc-sw dc-sw-comp" aria-hidden="true"></i>Composite</li>
<li><i class="dc-sw dc-sw-amalg" aria-hidden="true"></i>Amalgam</li>
<li><i class="dc-sw dc-sw-rct" aria-hidden="true"></i>Root canal</li>
<li><i class="dc-sw dc-sw-caries" aria-hidden="true"></i>Active caries</li>
<li><i class="dc-sw dc-sw-bop" aria-hidden="true"></i>BOP site</li>
<li><i class="dc-sw dc-sw-p4" aria-hidden="true"></i>4–5 mm pocket</li>
<li><i class="dc-sw dc-sw-p6" aria-hidden="true"></i>≥6 mm pocket</li>
<li><b>M# / F#</b> Mobility / Furcation</li>
</ul>`;

  const chartSection = `<section id="dc-odontogram">
<h2>Anatomical 32-Tooth Odontogram &amp; 6-Site Probing</h2>
<p class="note">Upper maxillary arch (Universal <code>#1–#16</code> · FDI <code>18–28</code>) above lower mandibular arch (Universal <code>#32–#17</code> · FDI <code>48–38</code>). Dashed blue line marks the 3 mm healthy probing threshold; scroll horizontally on narrow screens.</p>
<div class="dc-chart-card">
  <div class="dc-chart-scroll">${renderOdontogramSvg(teeth)}</div>
  <p class="dc-scroll-hint">Swipe horizontally to inspect all 32 teeth and 6-site probing bars.</p>
  ${legend}
</div>
</section>`;

  const html = `<header class="top">
${badge}
<h1 tabindex="-1">${esc(heading)}</h1>
${metaRow}
<p class="meta">${esc(ctx.label)}</p>
</header>
${pluginCssFor({ id: "dental-chart", css: CSS })}
${kpis}
${clinicalNote}
${chartSection}
${renderFindingsTable(teeth)}`;

  const slug = patientName ? patientName.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") : "record";
  return {
    html,
    hasDayPanel: false,
    shareCaption: {
      caption: `Dental & Periodontal Chart${summary.examDate ? ` (${summary.examDate})` : ""}`,
      filename: `dental-chart-${slug || "record"}-qr.png`,
    },
    downloadName: `dental-chart-${slug || "record"}.fhir.json`,
  };
};

export const dentalChartPlugin: ViewerPlugin = {
  id: "dental-chart",
  label: "Dental & Periodontal Chart",
  canRender: scoreDentalChart,
  render: renderDentalChart,
  css: CSS,
};
