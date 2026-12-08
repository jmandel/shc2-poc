/**
 * web/core/viewer/view-models/vision-rx-shared.ts — Pure FHIR R4 VisionPrescription &
 * Pupillary Distance extraction and optical formatting shared by `vision-rx.ts` and `eye-exam.ts`.
 *
 * 100% pure TypeScript — zero React, zero DOM, zero HTML strings, zero Node APIs.
 */
import {
  bundleResources,
  ccLabel,
  codingsOf,
  extractNotes,
  extractNpi,
  formatPersonName,
  hasCode,
  indexBundle,
  isFiniteNum,
  resolveRef,
} from "../fhir-helpers.ts";

/* ---------- Shared Optical Types ---------- */

export interface PrismSpec {
  amount: number;
  base: "up" | "down" | "in" | "out" | string;
}

export interface ParsedLensSpec {
  product: "lens" | "contact";
  eye: "right" | "left";
  sphere?: number;
  cylinder?: number;
  axis?: number;
  add?: number;
  prism: PrismSpec[];
  power?: number;
  backCurve?: number;
  diameter?: number;
  durationValue?: number;
  durationUnit?: string;
  color?: string;
  brand?: string;
  notes: string[];
}

export interface ParsedVisionRx {
  status: string;
  dateWritten?: string;
  expires?: string;
  prescriberName?: string;
  prescriberQualification?: string;
  prescriberNpi?: string;
  glasses: ParsedLensSpec[];
  contacts: ParsedLensSpec[];
}

export interface PdInfo {
  binocularMm?: number;
  rightMm?: number;
  leftMm?: number;
}

export interface DispensingNoteItem {
  scope: string;
  text: string;
}

/* ---------- Optical Formatters ---------- */

/** Signed diopter formatting: `+2.25`, `-3.50`, `PLANO` for `0.00`. */
export function fmtDiopter(v?: number): string {
  if (!isFiniteNum(v)) return "—";
  if (Math.abs(v) < 0.001) return "PLANO";
  return `${v > 0 ? "+" : ""}${v.toFixed(2)}`;
}

/** Addition power formatting: always signed `+X.XX`. */
export function fmtAdd(v?: number): string {
  if (!isFiniteNum(v)) return "—";
  return `${v >= 0 ? "+" : ""}${v.toFixed(2)}`;
}

/** 3-digit clinical axis formatting: `010°`, `090°`, `175°`, `180°`. */
export function fmtAxis(v?: number): string {
  if (!isFiniteNum(v)) return "—";
  return `${String(Math.round(v)).padStart(3, "0")}°`;
}

export function fmtBaseAbbr(base: string): string {
  switch (base.toLowerCase()) {
    case "up":
      return "BU";
    case "down":
      return "BD";
    case "in":
      return "BI";
    case "out":
      return "BO";
    default:
      return base.toUpperCase();
  }
}

export function fmtBaseLong(base: string): string {
  switch (base.toLowerCase()) {
    case "up":
      return "BU (Base Up)";
    case "down":
      return "BD (Base Down)";
    case "in":
      return "BI (Base In)";
    case "out":
      return "BO (Base Out)";
    default:
      return `Base ${base}`;
  }
}

export function fmtPrismList(prisms: PrismSpec[], verbose = false): string {
  if (!prisms.length) return "—";
  return prisms
    .map((p) => `${p.amount.toFixed(2)}Δ ${verbose ? fmtBaseLong(p.base) : fmtBaseAbbr(p.base)}`)
    .join(" · ");
}

/** Facing-patient directional prism arrow for OD/OS protractor callouts. */
export function prismDirectionArrow(base: string, eye: "right" | "left"): string {
  const b = base.toLowerCase();
  if (b === "up") return "▲";
  if (b === "down") return "▼";
  if (b === "in") return eye === "right" ? "▶" : "◀";
  if (b === "out") return eye === "right" ? "◀" : "▶";
  return "◆";
}

export function fmtDuration(val?: number, unit?: string): string {
  if (!isFiniteNum(val)) return "";
  const u = (unit ?? "").toLowerCase();
  if (val === 1 && (u === "d" || u === "day")) return "Daily (1 d)";
  if ((val === 14 && u === "d") || (val === 2 && u === "wk")) return "Biweekly (2 wk)";
  if (val === 1 && (u === "mo" || u === "month")) return "Monthly (1 mo)";
  if (u === "d") return `${val} day${val === 1 ? "" : "s"}`;
  if (u === "wk") return `${val} wk`;
  if (u === "mo") return `${val} mo`;
  return `${val} ${unit ?? ""}`.trim();
}

export function fmtMm(v?: number, digits = 1): string {
  return isFiniteNum(v) ? v.toFixed(digits) : "—";
}

export function eyeLabel(eye: "right" | "left"): string {
  return eye === "right" ? "OD (Right)" : "OS (Left)";
}

export function sortByEye(a: ParsedLensSpec, b: ParsedLensSpec): number {
  return a.eye === b.eye ? 0 : a.eye === "right" ? -1 : 1;
}

/** Compact inline PD summary string for embedded prescription cards. */
export function fmtPdInline(pd: PdInfo | null): string {
  if (!pd) return "";
  if (pd.rightMm != null && pd.leftMm != null) {
    const sum = pd.binocularMm ?? pd.rightMm + pd.leftMm;
    return `OD ${pd.rightMm.toFixed(1)} / OS ${pd.leftMm.toFixed(1)} mm (total ${sum.toFixed(1)} mm)`;
  }
  if (pd.binocularMm != null) return `${pd.binocularMm.toFixed(1)} mm (binocular)`;
  if (pd.rightMm != null) return `OD ${pd.rightMm.toFixed(1)} mm`;
  if (pd.leftMm != null) return `OS ${pd.leftMm.toFixed(1)} mm`;
  return "";
}

/** KPI value + subtitle pair for standalone Pupillary Distance tile. */
export function fmtPdKpi(pd: PdInfo | null): { value: string; detail: string } {
  if (!pd) return { value: "Not recorded", detail: "LOINC 8639-7" };
  if (pd.rightMm != null && pd.leftMm != null) {
    const sum = pd.binocularMm ?? pd.rightMm + pd.leftMm;
    return {
      value: `${fmtMm(pd.rightMm)} / ${fmtMm(pd.leftMm)} mm`,
      detail: `Monocular OD / OS · Total ${fmtMm(sum)} mm`,
    };
  }
  if (pd.binocularMm != null) {
    return { value: `${fmtMm(pd.binocularMm)} mm`, detail: "Binocular PD (LOINC 8639-7)" };
  }
  return {
    value: pd.rightMm != null ? `OD ${fmtMm(pd.rightMm)} mm` : `OS ${fmtMm(pd.leftMm)} mm`,
    detail: "Monocular PD",
  };
}

/* ---------- FHIR Parsers ---------- */

function extractRxExpiration(vp: any): string | undefined {
  const exts = Array.isArray(vp?.extension) ? vp.extension : [];
  const expExt = exts.find(
    (e: any) =>
      typeof e?.url === "string" &&
      (e.url.toLowerCase().includes("expiration") || e.url.toLowerCase().includes("expires")),
  );
  if (typeof expExt?.valueDate === "string") return expExt.valueDate;
  if (typeof expExt?.valueDateTime === "string") return expExt.valueDateTime.slice(0, 10);
  return undefined;
}

function parseLensSpec(s: any): ParsedLensSpec {
  const code = String(codingsOf(s?.product)[0]?.code ?? s?.product?.text ?? "lens").toLowerCase();
  const product: "lens" | "contact" = code.includes("contact") ? "contact" : "lens";
  const eye: "right" | "left" = String(s?.eye ?? "right").toLowerCase() === "left" ? "left" : "right";
  const prism: PrismSpec[] = Array.isArray(s?.prism)
    ? s.prism
        .filter((p: any) => isFiniteNum(p?.amount) && typeof p?.base === "string")
        .map((p: any) => ({ amount: p.amount, base: p.base }))
    : [];

  return {
    product,
    eye,
    sphere: isFiniteNum(s?.sphere) ? s.sphere : undefined,
    cylinder: isFiniteNum(s?.cylinder) ? s.cylinder : undefined,
    axis: isFiniteNum(s?.axis) ? s.axis : undefined,
    add: isFiniteNum(s?.add) ? s.add : undefined,
    prism,
    power: isFiniteNum(s?.power) ? s.power : undefined,
    backCurve: isFiniteNum(s?.backCurve) ? s.backCurve : undefined,
    diameter: isFiniteNum(s?.diameter) ? s.diameter : undefined,
    durationValue: isFiniteNum(s?.duration?.value) ? s.duration.value : undefined,
    durationUnit:
      typeof s?.duration?.code === "string"
        ? s.duration.code
        : typeof s?.duration?.unit === "string"
          ? s.duration.unit
          : undefined,
    color: typeof s?.color === "string" ? s.color.trim() : undefined,
    brand: typeof s?.brand === "string" ? s.brand.trim() : undefined,
    notes: extractNotes(s),
  };
}

/** Parse all `VisionPrescription` resources in a FHIR Bundle with resolved prescribers and sorted lens specs. */
export function parseVisionPrescriptions(bundle: any, idx?: Map<string, any>): ParsedVisionRx[] {
  const map = idx ?? indexBundle(bundle);
  const out: ParsedVisionRx[] = [];

  for (const vp of bundleResources(bundle, "VisionPrescription")) {
    const prac = resolveRef(map, vp.prescriber, vp);
    const isPrac = prac?.resourceType === "Practitioner";
    const prescriberName =
      (isPrac ? formatPersonName(prac) : "") ||
      (typeof vp.prescriber?.display === "string" ? vp.prescriber.display.trim() : "") ||
      undefined;
    const prescriberQualification = isPrac ? ccLabel(prac.qualification?.[0]?.code) || undefined : undefined;
    const prescriberNpi = isPrac ? extractNpi(prac) || undefined : undefined;

    const glasses: ParsedLensSpec[] = [];
    const contacts: ParsedLensSpec[] = [];
    for (const raw of Array.isArray(vp.lensSpecification) ? vp.lensSpecification : []) {
      const spec = parseLensSpec(raw);
      if (spec.product === "contact") contacts.push(spec);
      else glasses.push(spec);
    }
    glasses.sort(sortByEye);
    contacts.sort(sortByEye);

    out.push({
      status: typeof vp.status === "string" ? vp.status : "active",
      dateWritten:
        typeof vp.dateWritten === "string" ? vp.dateWritten : typeof vp.created === "string" ? vp.created : undefined,
      expires: extractRxExpiration(vp),
      prescriberName,
      prescriberQualification,
      prescriberNpi,
      glasses,
      contacts,
    });
  }

  return out;
}

/** Parse Pupillary Distance `Observation` (LOINC `8639-7`; legacy fallback `79886-8`). */
export function parsePupillaryDistance(bundle: any): PdInfo | null {
  let info: PdInfo | null = null;
  for (const obs of bundleResources(bundle, "Observation")) {
    if (!hasCode(obs.code, "8639-7") && !hasCode(obs.code, "79886-8")) continue;
    const next: PdInfo = info ?? {};
    if (isFiniteNum(obs.valueQuantity?.value)) next.binocularMm = obs.valueQuantity.value;
    if (Array.isArray(obs.component)) {
      for (const c of obs.component) {
        const label = ccLabel(c?.code).toLowerCase();
        const val = c?.valueQuantity?.value;
        if (!isFiniteNum(val)) continue;
        if (label.includes("right") || /\bod\b/.test(label)) next.rightMm = val;
        else if (label.includes("left") || /\bos\b/.test(label)) next.leftMm = val;
      }
    }
    if (next.binocularMm != null || next.rightMm != null || next.leftMm != null) info = next;
  }
  return info;
}

/** Collect deduplicated dispensing notes across OD and OS for eyeglasses & contacts. */
export function collectDispensingNotes(
  glasses: ParsedLensSpec[],
  contacts: ParsedLensSpec[],
  contactLabel = "Contact lenses",
): DispensingNoteItem[] {
  const items: DispensingNoteItem[] = [];
  for (const [specs, label] of [
    [glasses, "Eyeglasses"],
    [contacts, contactLabel],
  ] as const) {
    if (!specs.length) continue;
    const odNote = specs.find((s) => s.eye === "right")?.notes.join("; ") ?? "";
    const osNote = specs.find((s) => s.eye === "left")?.notes.join("; ") ?? "";
    if (odNote && osNote && odNote === osNote) {
      items.push({ scope: `${label} (OD & OS)`, text: odNote });
    } else {
      if (odNote) items.push({ scope: `${label} — OD (Right)`, text: odNote });
      if (osNote) items.push({ scope: `${label} — OS (Left)`, text: osNote });
    }
  }
  return items;
}
