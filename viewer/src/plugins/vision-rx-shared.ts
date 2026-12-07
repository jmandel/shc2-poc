/**
 * vision-rx-shared.ts — Shared VisionPrescription & Pupillary Distance parsing,
 * optical formatting, and HTML table/notes rendering used by `vision-rx.ts` and `eye-exam.ts`.
 */
import {
  bundleResources,
  ccLabel,
  codingsOf,
  esc,
  extractNotes,
  extractNpi,
  formatPersonName,
  hasCode,
  indexBundle,
  isFiniteNum,
  resolveRef,
} from "./shared.ts";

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
    case "up": return "BU";
    case "down": return "BD";
    case "in": return "BI";
    case "out": return "BO";
    default: return base.toUpperCase();
  }
}

export function fmtBaseLong(base: string): string {
  switch (base.toLowerCase()) {
    case "up": return "BU (Base Up)";
    case "down": return "BD (Base Down)";
    case "in": return "BI (Base In)";
    case "out": return "BO (Base Out)";
    default: return `Base ${base}`;
  }
}

export function fmtPrismList(prisms: PrismSpec[], verbose = false): string {
  if (!prisms.length) return "—";
  return prisms
    .map((p) => `${p.amount.toFixed(2)}Δ ${verbose ? fmtBaseLong(p.base) : fmtBaseAbbr(p.base)}`)
    .join(" · ");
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

/* ---------- Shared HTML Table & Notes Renderers ---------- */

/** Render responsive Eyeglasses prescription table. */
export function renderGlassesTable(specs: ParsedLensSpec[], opts?: { verbosePrism?: boolean }): string {
  const verbosePrism = opts?.verbosePrism ?? false;
  const hasAdd = specs.some((s) => s.add != null);
  const hasPrism = specs.some((s) => s.prism.length > 0);

  const rows = specs
    .map(
      (s) => `<tr>
  <th scope="row">${esc(eyeLabel(s.eye))}</th>
  <td data-label="Sphere (SPH)" class="mono"><strong>${esc(fmtDiopter(s.sphere))}</strong></td>
  <td data-label="Cylinder (CYL)" class="mono">${esc(fmtDiopter(s.cylinder))}</td>
  <td data-label="Axis" class="mono">${esc(fmtAxis(s.axis))}</td>
  ${hasAdd ? `<td data-label="Add" class="mono">${esc(fmtAdd(s.add))}</td>` : ""}
  ${hasPrism ? `<td data-label="Prism" class="mono">${esc(fmtPrismList(s.prism, verbosePrism))}</td>` : ""}
</tr>`,
    )
    .join("\n");

  return `<div class="tablewrap stacks"><table>
<thead><tr>
  <th>Eye</th>
  <th>Sphere (SPH)</th>
  <th>Cylinder (CYL)</th>
  <th>Axis</th>
  ${hasAdd ? "<th>Add</th>" : ""}
  ${hasPrism ? "<th>Prism</th>" : ""}
</tr></thead>
<tbody>${rows}</tbody>
</table></div>`;
}

/** Render responsive Contact Lenses prescription table. */
export function renderContactsTable(specs: ParsedLensSpec[], opts?: { verbosePrism?: boolean }): string {
  const verbosePrism = opts?.verbosePrism ?? false;
  const hasCyl = specs.some((s) => s.cylinder != null || s.axis != null);
  const hasAdd = specs.some((s) => s.add != null);
  const hasPrism = specs.some((s) => s.prism.length > 0);

  const rows = specs
    .map((s) => {
      const mainVal = s.power ?? s.sphere;
      const brandBits = [
        s.brand,
        fmtDuration(s.durationValue, s.durationUnit),
        s.color ? `Tint: ${s.color}` : "",
      ].filter(Boolean);
      return `<tr>
  <th scope="row">${esc(eyeLabel(s.eye))}</th>
  <td data-label="Power / SPH" class="mono"><strong>${esc(fmtDiopter(mainVal))}</strong></td>
  ${hasCyl ? `<td data-label="Cylinder (CYL)" class="mono">${esc(fmtDiopter(s.cylinder))}</td><td data-label="Axis" class="mono">${esc(fmtAxis(s.axis))}</td>` : ""}
  ${hasAdd ? `<td data-label="Add" class="mono">${esc(fmtAdd(s.add))}</td>` : ""}
  ${hasPrism ? `<td data-label="Prism" class="mono">${esc(fmtPrismList(s.prism, verbosePrism))}</td>` : ""}
  <td data-label="Base Curve (BC)" class="mono">${s.backCurve != null ? `${esc(fmtMm(s.backCurve, 2))} mm` : "—"}</td>
  <td data-label="Diameter (DIA)" class="mono">${s.diameter != null ? `${esc(fmtMm(s.diameter, 1))} mm` : "—"}</td>
  <td data-label="Brand &amp; Schedule">${esc(brandBits.join(" · ") || "—")}</td>
</tr>`;
    })
    .join("\n");

  return `<div class="tablewrap stacks"><table>
<thead><tr>
  <th>Eye</th>
  <th>Power / SPH</th>
  ${hasCyl ? "<th>Cylinder (CYL)</th><th>Axis</th>" : ""}
  ${hasAdd ? "<th>Add</th>" : ""}
  ${hasPrism ? "<th>Prism</th>" : ""}
  <th>Base Curve (BC)</th>
  <th>Diameter (DIA)</th>
  <th>Brand &amp; Schedule</th>
</tr></thead>
<tbody>${rows}</tbody>
</table></div>`;
}

/** Collect deduplicated dispensing notes across OD and OS for eyeglasses & contacts. */
export function collectDispensingNotes(
  glasses: ParsedLensSpec[],
  contacts: ParsedLensSpec[],
  contactLabel = "Contact lenses",
): { scope: string; text: string }[] {
  const items: { scope: string; text: string }[] = [];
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

/** Render lens dispensing notes using shared `.info-callout` primitive (`callout` list or compact `inline`). */
export function renderDispensingNotes(
  glasses: ParsedLensSpec[],
  contacts: ParsedLensSpec[],
  variant: "callout" | "inline" = "callout",
): string {
  const items = collectDispensingNotes(glasses, contacts, variant === "inline" ? "Contacts" : "Contact lenses");
  if (!items.length) return "";
  if (variant === "inline") {
    return `<div class="info-callout" style="margin:var(--space-2) 0 0">${items
      .map((it) => `<span><strong>${esc(it.scope)}:</strong> ${esc(it.text)}</span>`)
      .join(" · ")}</div>`;
  }
  return `<div class="info-callout" role="region" aria-label="Lens notes and coatings">
<div style="font-size:var(--fs-xs);font-weight:700;text-transform:uppercase;letter-spacing:0.05em;color:var(--brand-ink);margin-bottom:var(--space-1)">Lens notes &amp; dispensing instructions</div>
<ul style="margin:0;padding-left:1.15rem;font-size:var(--fs-sm);color:var(--fg-1)">${items
    .map((it) => `<li style="margin:2px 0"><b>${esc(it.scope)}:</b> ${esc(it.text)}</li>`)
    .join("")}</ul>
</div>`;
}
