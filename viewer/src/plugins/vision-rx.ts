/**
 * vision-rx.ts — Optical / Vision Prescription visualization plugin.
 *
 * Pure FHIR R4 Bundle consumer for `Patient`, `Practitioner`, `VisionPrescription`,
 * and LOINC `79886-8` Pupillary Distance `Observation`. Renders clinical KPIs,
 * grouped Eyeglasses / Contact Lenses optical tables with proper signed diopters
 * and 3-digit axes, side-by-side OD/OS 0°–180° astigmatism & prism protractors,
 * and lens coating/dispensing notes.
 */
import { bundleResources, esc, fmtDate, pluginCssFor } from "./shared.ts";
import type { CodecRenderer, RenderContext, RenderedView, ViewerPlugin } from "../renderers.ts";

export function scoreVisionRx(bundle: any): number {
  return bundleResources(bundle).some((r) => r.resourceType === "VisionPrescription") ? 85 : 0;
}

const numFmt = new Intl.NumberFormat("en-US");

interface PrismSpec {
  amount: number;
  base: "up" | "down" | "in" | "out" | string;
}

interface LensSpec {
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

interface PdInfo {
  binocularMm?: number;
  rightMm?: number;
  leftMm?: number;
}

interface PractitionerInfo {
  name: string;
  qualification?: string;
  npi?: string;
}

function computeAge(birthDate?: string, refDate?: string): number | null {
  if (!birthDate || !/^\d{4}-\d{2}-\d{2}/.test(birthDate)) return null;
  const ref = refDate && /^\d{4}-\d{2}-\d{2}/.test(refDate) ? refDate.slice(0, 10) : new Date().toISOString().slice(0, 10);
  const y = Number(ref.slice(0, 4)) - Number(birthDate.slice(0, 4));
  return ref.slice(5, 10) >= birthDate.slice(5, 10) ? y : y - 1;
}

function fmtBytesShort(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(2)} MB`;
  if (n >= 10_000) return `${(n / 1000).toFixed(1)} KB`;
  return `${numFmt.format(n)} B`;
}

/** Signed diopter formatting: +2.25, -3.50, PLANO for 0.00. */
function fmtDiopter(v?: number): string {
  if (v == null || !Number.isFinite(v)) return "—";
  if (Math.abs(v) < 0.001) return "PLANO";
  return `${v > 0 ? "+" : ""}${v.toFixed(2)}`;
}

/** Addition power formatting: always signed +X.XX. */
function fmtAdd(v?: number): string {
  if (v == null || !Number.isFinite(v)) return "—";
  return `${v >= 0 ? "+" : ""}${v.toFixed(2)}`;
}

/** 3-digit clinical axis formatting: 010°, 090°, 175°, 180°. */
function fmtAxis(v?: number): string {
  if (v == null || !Number.isFinite(v)) return "—";
  return `${String(Math.round(v)).padStart(3, "0")}°`;
}

function fmtBaseShort(base: string): string {
  switch (base.toLowerCase()) {
    case "up": return "BU (Base Up)";
    case "down": return "BD (Base Down)";
    case "in": return "BI (Base In)";
    case "out": return "BO (Base Out)";
    default: return `Base ${base}`;
  }
}

function fmtBaseAbbr(base: string): string {
  switch (base.toLowerCase()) {
    case "up": return "BU";
    case "down": return "BD";
    case "in": return "BI";
    case "out": return "BO";
    default: return base.toUpperCase();
  }
}

function fmtPrismList(prisms: PrismSpec[]): string {
  if (!prisms.length) return "—";
  return prisms.map((p) => `${p.amount.toFixed(2)}Δ ${fmtBaseShort(p.base)}`).join(" · ");
}

function fmtDuration(val?: number, unit?: string): string {
  if (val == null) return "";
  const u = (unit ?? "").toLowerCase();
  if (val === 1 && (u === "d" || u === "day")) return "Daily (1 d)";
  if ((val === 14 && u === "d") || (val === 2 && u === "wk")) return "Biweekly (2 wk)";
  if (val === 1 && (u === "mo" || u === "month")) return "Monthly (1 mo)";
  if (u === "d") return `${val} day${val === 1 ? "" : "s"}`;
  if (u === "wk") return `${val} wk`;
  if (u === "mo") return `${val} mo`;
  return `${val} ${unit ?? ""}`.trim();
}

function fmtMm(v?: number, digits = 1): string {
  if (v == null || !Number.isFinite(v)) return "—";
  return v.toFixed(digits);
}

function eyeLabel(eye: "right" | "left"): string {
  return eye === "right" ? "OD (Right)" : "OS (Left)";
}

function parseVisionBundle(entries: any[]): {
  patient: { name: string; birthDate?: string } | null;
  practitioner: PractitionerInfo | null;
  status: string;
  dateWritten?: string;
  expires?: string;
  glassesExpires?: string;
  contactsExpires?: string;
  glasses: LensSpec[];
  contacts: LensSpec[];
  pd: PdInfo | null;
} {
  const resources = entries.map((e) => e?.resource).filter(Boolean);
  const byFullUrl = new Map<string, any>();
  const byId = new Map<string, any>();
  for (const e of entries) {
    const r = e?.resource;
    if (!r) continue;
    if (typeof e?.fullUrl === "string") byFullUrl.set(e.fullUrl, r);
    if (typeof r.id === "string" && typeof r.resourceType === "string") {
      byId.set(`${r.resourceType}/${r.id}`, r);
      byId.set(`resource:${r.id}`, r);
    }
  }

  const patRes = resources.find((r) => r?.resourceType === "Patient");
  const patNameObj = Array.isArray(patRes?.name) ? patRes.name[0] : null;
  const patName = patNameObj
    ? String(patNameObj.text || [...(Array.isArray(patNameObj.given) ? patNameObj.given : []), patNameObj.family].filter(Boolean).join(" "))
    : "";
  const patient = patRes && (patName || patRes.birthDate)
    ? { name: patName, birthDate: typeof patRes.birthDate === "string" ? patRes.birthDate : undefined }
    : null;

  const vps = resources.filter((r) => r?.resourceType === "VisionPrescription");
  const primaryVp = vps[0];

  const resolvePractitioner = (ref?: string): any | null => {
    if (!ref) return null;
    return byFullUrl.get(ref) ?? byId.get(ref) ?? null;
  };
  let pracRes: any = null;
  for (const vp of vps) {
    const ref = typeof vp?.prescriber?.reference === "string" ? vp.prescriber.reference : undefined;
    const found = resolvePractitioner(ref);
    if (found?.resourceType === "Practitioner") {
      pracRes = found;
      break;
    }
  }
  if (!pracRes) pracRes = resources.find((r) => r?.resourceType === "Practitioner");

  let practitioner: PractitionerInfo | null = null;
  if (pracRes) {
    const pn = Array.isArray(pracRes.name) ? pracRes.name[0] : null;
    const name = pn
      ? String(pn.text || [...(Array.isArray(pn.given) ? pn.given : []), pn.family].filter(Boolean).join(" "))
      : "";
    const qual = pracRes.qualification?.[0]?.code?.text
      ?? pracRes.qualification?.[0]?.code?.coding?.[0]?.display
      ?? pracRes.qualification?.[0]?.code?.coding?.[0]?.code;
    const npiObj = Array.isArray(pracRes.identifier)
      ? pracRes.identifier.find((id: any) => typeof id?.system === "string" && id.system.includes("us-npi"))
      : null;
    if (name || qual || npiObj?.value) {
      practitioner = {
        name: name || "Prescribing clinician",
        qualification: typeof qual === "string" ? qual : undefined,
        npi: typeof npiObj?.value === "string" ? npiObj.value : undefined,
      };
    }
  } else if (typeof primaryVp?.prescriber?.display === "string" && primaryVp.prescriber.display.trim()) {
    practitioner = { name: primaryVp.prescriber.display.trim() };
  }

  const extractExpiration = (vp: any): string | undefined => {
    const expExt = Array.isArray(vp?.extension)
      ? vp.extension.find(
          (e: any) =>
            typeof e?.url === "string" &&
            (e.url.toLowerCase().includes("expiration") || e.url.toLowerCase().includes("expires")),
        )
      : null;
    if (typeof expExt?.valueDate === "string") return expExt.valueDate;
    if (typeof expExt?.valueDateTime === "string") return expExt.valueDateTime.slice(0, 10);
    return undefined;
  };

  const status = typeof primaryVp?.status === "string" ? primaryVp.status : "active";
  let dateWritten: string | undefined;
  let expires: string | undefined;
  let glassesExpires: string | undefined;
  let contactsExpires: string | undefined;

  const glasses: LensSpec[] = [];
  const contacts: LensSpec[] = [];
  for (const vp of vps) {
    const vpWritten = typeof vp?.dateWritten === "string" ? vp.dateWritten : (typeof vp?.created === "string" ? vp.created : undefined);
    if (!dateWritten && vpWritten) dateWritten = vpWritten;
    const vpExp = extractExpiration(vp);
    if (!expires && vpExp) expires = vpExp;

    const rawSpecs: any[] = Array.isArray(vp?.lensSpecification) ? vp.lensSpecification : [];
    for (const s of rawSpecs) {
      const code = String(s?.product?.coding?.[0]?.code ?? s?.product?.text ?? "lens").toLowerCase();
      const product: "lens" | "contact" = code.includes("contact") ? "contact" : "lens";
      const eye: "right" | "left" = String(s?.eye ?? "right").toLowerCase() === "left" ? "left" : "right";
      const prism: PrismSpec[] = Array.isArray(s?.prism)
        ? s.prism
            .filter((p: any) => typeof p?.amount === "number" && typeof p?.base === "string")
            .map((p: any) => ({ amount: p.amount, base: p.base }))
        : [];
      const notes: string[] = Array.isArray(s?.note)
        ? s.note.map((n: any) => (typeof n?.text === "string" ? n.text.trim() : "")).filter(Boolean)
        : [];
      const spec: LensSpec = {
        product,
        eye,
        sphere: typeof s?.sphere === "number" ? s.sphere : undefined,
        cylinder: typeof s?.cylinder === "number" ? s.cylinder : undefined,
        axis: typeof s?.axis === "number" ? s.axis : undefined,
        add: typeof s?.add === "number" ? s.add : undefined,
        prism,
        power: typeof s?.power === "number" ? s.power : undefined,
        backCurve: typeof s?.backCurve === "number" ? s.backCurve : undefined,
        diameter: typeof s?.diameter === "number" ? s.diameter : undefined,
        durationValue: typeof s?.duration?.value === "number" ? s.duration.value : undefined,
        durationUnit: typeof s?.duration?.code === "string" ? s.duration.code : typeof s?.duration?.unit === "string" ? s.duration.unit : undefined,
        color: typeof s?.color === "string" ? s.color.trim() : undefined,
        brand: typeof s?.brand === "string" ? s.brand.trim() : undefined,
        notes,
      };
      if (product === "contact") {
        contacts.push(spec);
        if (vpExp && !contactsExpires) contactsExpires = vpExp;
      } else {
        glasses.push(spec);
        if (vpExp && !glassesExpires) glassesExpires = vpExp;
      }
    }
  }
  const sortEye = (a: LensSpec, b: LensSpec) => (a.eye === b.eye ? 0 : a.eye === "right" ? -1 : 1);
  glasses.sort(sortEye);
  contacts.sort(sortEye);

  // Pupillary Distance Observation (LOINC 8639-7; fallback 79886-8)
  const pdObs = resources.find(
    (r) =>
      r?.resourceType === "Observation" &&
      (Array.isArray(r.code?.coding) && r.code.coding.some((c: any) => c?.code === "8639-7" || c?.code === "79886-8")),
  );
  let pd: PdInfo | null = null;
  if (pdObs) {
    const info: PdInfo = {};
    if (typeof pdObs.valueQuantity?.value === "number") info.binocularMm = pdObs.valueQuantity.value;
    if (Array.isArray(pdObs.component)) {
      for (const c of pdObs.component) {
        const label = String(c?.code?.text ?? c?.code?.coding?.[0]?.display ?? "").toLowerCase();
        const val = c?.valueQuantity?.value;
        if (typeof val !== "number") continue;
        if (label.includes("right") || label.includes("od")) info.rightMm = val;
        else if (label.includes("left") || label.includes("os")) info.leftMm = val;
      }
    }
    if (info.binocularMm != null || info.rightMm != null || info.leftMm != null) pd = info;
  }

  return { patient, practitioner, status, dateWritten, expires, glassesExpires, contactsExpires, glasses, contacts, pd };
}

/**
 * Render side-by-side semicircular 0°–180° clinical optometry protractors (TABO convention)
 * for Right Eye (OD) and Left Eye (OS), showing exact cylinder axis, perpendicular meridian,
 * optical power summary, and directional prism arrow when prism is prescribed.
 */
function renderProtractorPair(specs: LensSpec[], groupTitle: string): string {
  const od = specs.find((s) => s.eye === "right");
  const os = specs.find((s) => s.eye === "left");

  const drawEye = (spec: LensSpec | undefined, eye: "right" | "left", cx: number, cy: number, r: number): string => {
    const out: string[] = [];
    const code = eye === "right" ? "OD" : "OS";
    const full = eye === "right" ? "Right Eye (OD)" : "Left Eye (OS)";

    // Eye title above semicircle
    out.push(`<text x="${cx}" y="${cy - r - 22}" text-anchor="middle" font-family="var(--font-sans), sans-serif" font-size="13" font-weight="700" fill="#1f2933">${esc(full)}</text>`);

    // Outer semicircle arc (0° right -> 90° top -> 180° left)
    out.push(`<path d="M ${cx + r} ${cy} A ${r} ${r} 0 0 0 ${cx - r} ${cy} Z" fill="#f8fafc" stroke="#94a3b8" stroke-width="1.3"/>`);
    // Inner guide arcs
    out.push(`<path d="M ${cx + r * 0.62} ${cy} A ${r * 0.62} ${r * 0.62} 0 0 0 ${cx - r * 0.62} ${cy}" fill="none" stroke="#e2e8f0" stroke-width="0.9"/>`);
    out.push(`<path d="M ${cx + r * 0.3} ${cy} A ${r * 0.3} ${r * 0.3} 0 0 0 ${cx - r * 0.3} ${cy}" fill="none" stroke="#e2e8f0" stroke-width="0.8"/>`);

    // Degree ticks every 5°, medium every 15°, major + labels every 30°
    for (let deg = 0; deg <= 180; deg += 5) {
      const rad = (deg * Math.PI) / 180;
      const cos = Math.cos(rad);
      const sin = Math.sin(rad);
      const is30 = deg % 30 === 0;
      const is15 = deg % 15 === 0;
      const innerR = is30 ? r - 10 : is15 ? r - 6.5 : r - 3.5;
      const x1 = cx + innerR * cos;
      const y1 = cy - innerR * sin;
      const x2 = cx + r * cos;
      const y2 = cy - r * sin;
      out.push(`<line x1="${x1.toFixed(1)}" y1="${y1.toFixed(1)}" x2="${x2.toFixed(1)}" y2="${y2.toFixed(1)}" stroke="${is30 ? "#475569" : "#94a3b8"}" stroke-width="${is30 ? 1.2 : 0.7}"/>`);

      if (is30) {
        const lr = r + 11;
        const lx = cx + lr * cos;
        const ly = cy - lr * sin + (deg === 0 || deg === 180 ? 3.5 : 3);
        out.push(`<text x="${lx.toFixed(1)}" y="${ly.toFixed(1)}" text-anchor="middle" font-family="var(--font-mono), monospace" font-size="9.5" fill="#4b5563">${deg}°</text>`);
      }
    }

    // Center crosshair
    out.push(`<line x1="${cx}" y1="${cy}" x2="${cx}" y2="${cy - r}" stroke="#e2e8f0" stroke-width="0.9" stroke-dasharray="3 3"/>`);

    if (spec && spec.axis != null && spec.cylinder != null && Math.abs(spec.cylinder) > 0.001) {
      const deg = ((spec.axis % 180) + 180) % 180;
      const drawDeg = deg === 0 ? 180 : deg; // 180° is drawn on left horizontal meridian
      const rad = (drawDeg * Math.PI) / 180;
      const perpDeg = (drawDeg + 90) % 180;
      const perpRad = (perpDeg * Math.PI) / 180;

      // Subtle shaded wedge (±4°) around axis for visual salience
      const rWedge = r - 1;
      const radLo = ((Math.max(0, drawDeg - 4)) * Math.PI) / 180;
      const radHi = ((Math.min(180, drawDeg + 4)) * Math.PI) / 180;
      out.push(`<path d="M ${cx} ${cy} L ${(cx + rWedge * Math.cos(radLo)).toFixed(1)} ${(cy - rWedge * Math.sin(radLo)).toFixed(1)} A ${rWedge} ${rWedge} 0 0 0 ${(cx + rWedge * Math.cos(radHi)).toFixed(1)} ${(cy - rWedge * Math.sin(radHi)).toFixed(1)} Z" fill="rgba(14, 111, 184, 0.16)"/>`);

      // Perpendicular power meridian (dashed)
      const px = cx + (r - 12) * Math.cos(perpRad);
      const py = cy - (r - 12) * Math.sin(perpRad);
      out.push(`<line x1="${cx}" y1="${cy}" x2="${px.toFixed(1)}" y2="${py.toFixed(1)}" stroke="#64748b" stroke-width="1.1" stroke-dasharray="3 3"/>`);

      // Exact cylinder axis ray
      const ax = cx + (r - 1) * Math.cos(rad);
      const ay = cy - (r - 1) * Math.sin(rad);
      out.push(`<line x1="${cx}" y1="${cy}" x2="${ax.toFixed(1)}" y2="${ay.toFixed(1)}" stroke="#0E6FB8" stroke-width="2.8" stroke-linecap="round"/>`);
      out.push(`<circle cx="${ax.toFixed(1)}" cy="${ay.toFixed(1)}" r="4.2" fill="#0E6FB8" stroke="#ffffff" stroke-width="1.5"/>`);

      // Axis callout pill inside center-lower area
      out.push(`<rect x="${cx - 38}" y="${cy - 34}" width="76" height="19" rx="9.5" fill="#0E6FB8"/>`);
      out.push(`<text x="${cx}" y="${cy - 21}" text-anchor="middle" font-family="var(--font-mono), monospace" font-size="10.5" font-weight="700" fill="#ffffff">AXIS ${fmtAxis(spec.axis)}</text>`);
    } else if (spec) {
      // Spherical-only prescription cue
      const mainPwr = spec.power ?? spec.sphere;
      out.push(`<rect x="${cx - 48}" y="${cy - 44}" width="96" height="22" rx="11" fill="#eef1f4" stroke="#cbd2d9" stroke-width="1"/>`);
      out.push(`<text x="${cx}" y="${cy - 29.5}" text-anchor="middle" font-family="var(--font-mono), monospace" font-size="10.5" font-weight="700" fill="#1f2933">${esc(fmtDiopter(mainPwr))} SPH</text>`);
      out.push(`<text x="${cx}" y="${cy - 11}" text-anchor="middle" font-family="var(--font-sans), sans-serif" font-size="9.5" fill="#5b6675">No cylinder axis</text>`);
    } else {
      out.push(`<text x="${cx}" y="${cy - 24}" text-anchor="middle" font-family="var(--font-sans), sans-serif" font-size="10.5" fill="#5b6675">Not prescribed</text>`);
    }

    // Center hub dot
    out.push(`<circle cx="${cx}" cy="${cy}" r="3.2" fill="#1f2933"/>`);

    // Prism vector badge(s) if prism is prescribed on this eye
    let nextY = cy + 20;
    if (spec?.prism.length) {
      const prismItems = spec.prism.map((p) => {
        const b = p.base.toLowerCase();
        // Facing-patient convention: OD in = right (nasal), OD out = left (temporal); OS in = left, OS out = right
        const arrow =
          b === "up" ? "▲" :
          b === "down" ? "▼" :
          b === "in" ? (eye === "right" ? "▶" : "◀") :
          b === "out" ? (eye === "right" ? "◀" : "▶") : "◆";
        return `${arrow} ${p.amount.toFixed(2)}Δ ${fmtBaseAbbr(p.base)}`;
      }).join("  ");
      out.push(`<rect x="${cx - 72}" y="${cy + 9}" width="144" height="20" rx="4" fill="#fef3c7" stroke="#d97706" stroke-width="1"/>`);
      out.push(`<text x="${cx}" y="${cy + 22.5}" text-anchor="middle" font-family="var(--font-mono), monospace" font-size="10.5" font-weight="700" fill="#92400e">PRISM ${esc(prismItems)}</text>`);
      nextY = cy + 44;
    }

    // Concise optical formula summary underneath protractor
    if (spec) {
      const primary = spec.power ?? spec.sphere;
      const parts: string[] = [];
      parts.push(fmtDiopter(primary));
      if (spec.cylinder != null && Math.abs(spec.cylinder) > 0.001) {
        parts.push(`/ ${fmtDiopter(spec.cylinder)}${spec.axis != null ? ` × ${fmtAxis(spec.axis)}` : ""}`);
      }
      if (spec.add != null) parts.push(`· Add ${fmtAdd(spec.add)}`);
      out.push(`<text x="${cx}" y="${nextY}" text-anchor="middle" font-family="var(--font-mono), monospace" font-size="11.5" font-weight="600" fill="#1f2933">${esc(`${code}: ${parts.join(" ")}`)}</text>`);
    }

    return out.join("");
  };

  const hasPrism = specs.some((s) => s.prism.length > 0);
  const eyeW = 320;
  const H = hasPrism ? 210 : 186;
  const r = 96;
  const cy = 142;

  const odSvg = `<svg class="vrx-protractor-svg" viewBox="0 0 ${eyeW} ${H}" role="img" aria-label="${esc(`${groupTitle} optical astigmatism axis protractor for Right Eye (OD)`)}">
  <rect x="0" y="0" width="${eyeW}" height="${H}" fill="#ffffff" rx="6"/>
  ${drawEye(od, "right", 160, cy, r)}
</svg>`;

  const osSvg = `<svg class="vrx-protractor-svg" viewBox="0 0 ${eyeW} ${H}" role="img" aria-label="${esc(`${groupTitle} optical astigmatism axis protractor for Left Eye (OS)`)}">
  <rect x="0" y="0" width="${eyeW}" height="${H}" fill="#ffffff" rx="6"/>
  ${drawEye(os, "left", 160, cy, r)}
</svg>`;

  return `<div class="vrx-protractor-grid"><div class="vrx-protractor-eye">${odSvg}</div><div class="vrx-protractor-eye">${osSvg}</div></div>`;
}

function renderGlassesTable(specs: LensSpec[]): string {
  const hasAdd = specs.some((s) => s.add != null);
  const hasPrism = specs.some((s) => s.prism.length > 0);

  const rows = specs.map((s) => `<tr>
  <th scope="row">${esc(eyeLabel(s.eye))}</th>
  <td data-label="Sphere (SPH)" class="mono vrx-diopter">${esc(fmtDiopter(s.sphere))}</td>
  <td data-label="Cylinder (CYL)" class="mono">${esc(fmtDiopter(s.cylinder))}</td>
  <td data-label="Axis" class="mono">${esc(fmtAxis(s.axis))}</td>
  ${hasAdd ? `<td data-label="Add" class="mono">${esc(fmtAdd(s.add))}</td>` : ""}
  ${hasPrism ? `<td data-label="Prism" class="mono">${esc(fmtPrismList(s.prism))}</td>` : ""}
</tr>`).join("\n");

  return `<section id="eyeglasses">
<h2>Eyeglasses Prescription</h2>
<div class="tablewrap stacks"><table>
<thead><tr>
  <th>Eye</th>
  <th>Sphere (SPH)</th>
  <th>Cylinder (CYL)</th>
  <th>Axis</th>
  ${hasAdd ? "<th>Add</th>" : ""}
  ${hasPrism ? "<th>Prism</th>" : ""}
</tr></thead>
<tbody>${rows}</tbody>
</table></div>
</section>`;
}

function renderContactsTable(specs: LensSpec[]): string {
  const hasCyl = specs.some((s) => s.cylinder != null || s.axis != null);
  const hasAdd = specs.some((s) => s.add != null);
  const hasPrism = specs.some((s) => s.prism.length > 0);

  const rows = specs.map((s) => {
    const mainVal = s.power ?? s.sphere;
    const brandBits = [
      s.brand,
      fmtDuration(s.durationValue, s.durationUnit),
      s.color ? `Tint: ${s.color}` : "",
    ].filter(Boolean);
    return `<tr>
  <th scope="row">${esc(eyeLabel(s.eye))}</th>
  <td data-label="Power / SPH" class="mono vrx-diopter">${esc(fmtDiopter(mainVal))}</td>
  ${hasCyl ? `<td data-label="Cylinder (CYL)" class="mono">${esc(fmtDiopter(s.cylinder))}</td><td data-label="Axis" class="mono">${esc(fmtAxis(s.axis))}</td>` : ""}
  ${hasAdd ? `<td data-label="Add" class="mono">${esc(fmtAdd(s.add))}</td>` : ""}
  ${hasPrism ? `<td data-label="Prism" class="mono">${esc(fmtPrismList(s.prism))}</td>` : ""}
  <td data-label="Base Curve (BC)" class="mono">${s.backCurve != null ? `${fmtMm(s.backCurve, 2)} mm` : "—"}</td>
  <td data-label="Diameter (DIA)" class="mono">${s.diameter != null ? `${fmtMm(s.diameter, 1)} mm` : "—"}</td>
  <td data-label="Brand &amp; Schedule">${esc(brandBits.join(" · ") || "—")}</td>
</tr>`;
  }).join("\n");

  return `<section id="contacts">
<h2>Contact Lenses Prescription</h2>
<div class="tablewrap stacks"><table>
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
</table></div>
</section>`;
}

function renderNotesBlock(glasses: LensSpec[], contacts: LensSpec[]): string {
  const items: { scope: string; text: string }[] = [];

  const collectGroup = (specs: LensSpec[], label: string) => {
    const od = specs.find((s) => s.eye === "right");
    const os = specs.find((s) => s.eye === "left");
    const odNote = od?.notes.join("; ") ?? "";
    const osNote = os?.notes.join("; ") ?? "";
    if (odNote && osNote && odNote === osNote) {
      items.push({ scope: `${label} (OD & OS)`, text: odNote });
    } else {
      if (odNote) items.push({ scope: `${label} — OD (Right)`, text: odNote });
      if (osNote) items.push({ scope: `${label} — OS (Left)`, text: osNote });
    }
  };

  if (glasses.length) collectGroup(glasses, "Eyeglasses");
  if (contacts.length) collectGroup(contacts, "Contact lenses");
  if (!items.length) return "";

  return `<div class="vrx-notes" role="region" aria-label="Lens notes and coatings">
<div class="vrx-notes-h">Lens notes &amp; dispensing instructions</div>
<ul>${items.map((it) => `<li><b>${esc(it.scope)}:</b> ${esc(it.text)}</li>`).join("")}</ul>
</div>`;
}

const CSS = `
.vrx-who { margin: 0 0 var(--space-2); font-size: var(--fs-md); color: var(--fg-1); }
.vrx-who span { color: var(--fg-2); font-size: var(--fs-sm); }
.vrx-tag-product { background: var(--brand-wash); border-color: #93c5fd; color: var(--brand-ink); }
.vrx-kpi-accent { border-top: 3px solid var(--brand); }
.vrx-diopter { font-weight: 700; color: var(--fg-1); }
.vrx-protractor-card {
  margin: var(--space-3) 0 var(--space-4); padding: var(--space-3);
  border: 1px solid var(--border); border-radius: var(--radius-md); background: var(--surface);
}
.vrx-protractor-head {
  display: flex; flex-wrap: wrap; justify-content: space-between; align-items: baseline; gap: var(--space-2);
  margin-bottom: var(--space-2); font-size: var(--fs-sm); color: var(--fg-2);
}
.vrx-protractor-head b { color: var(--fg-1); }
.vrx-protractor-grid {
  display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 17.5rem), 1fr));
  gap: var(--space-3); align-items: start;
}
.vrx-protractor-eye { min-width: 0; }
@media (min-width: 44rem) {
  .vrx-protractor-eye + .vrx-protractor-eye { border-left: 1px dashed var(--border); padding-left: var(--space-3); }
}
.vrx-protractor-svg { display: block; width: 100%; max-width: 24rem; margin: 0 auto; height: auto; }
#eyeglasses table, #contacts table { width: 100%; }
.vrx-notes {
  margin: var(--space-4) 0; padding: var(--space-3) var(--space-4);
  border: 1px solid var(--border); border-left: 3px solid var(--brand);
  border-radius: 0 var(--radius-md) var(--radius-md) 0; background: var(--info-wash);
}
.vrx-notes-h {
  font-size: var(--fs-xs); font-weight: 700; text-transform: uppercase; letter-spacing: 0.05em;
  color: var(--brand-ink); margin-bottom: var(--space-1);
}
.vrx-notes ul { margin: 0; padding-left: 1.15rem; font-size: var(--fs-sm); }
.vrx-notes li { margin: 2px 0; }
`;

export const renderVisionRx: CodecRenderer = (ctx: RenderContext): RenderedView => {
  const entries: any[] = Array.isArray(ctx.bundle?.entry) ? ctx.bundle.entry : [];
  const { patient, practitioner, status, dateWritten, expires, glassesExpires, contactsExpires, glasses, contacts, pd } = parseVisionBundle(entries);

  const productLabel =
    glasses.length && contacts.length ? "Eyeglasses + Contacts" :
    contacts.length ? "Contact Lenses" :
    glasses.length ? "Eyeglasses" :
    "Vision Prescription";

  const age = patient?.birthDate ? computeAge(patient.birthDate, dateWritten) : null;
  const ratio = ctx.cardBytes && ctx.cardBytes > 0 ? (ctx.bundleBytes / ctx.cardBytes) : null;

  const heading = patient?.name ? `Vision Prescription — ${patient.name}` : "Vision Prescription";
  const whoBits: string[] = [];
  if (patient?.name) whoBits.push(`<b>${esc(patient.name)}</b>`);
  if (patient?.birthDate) whoBits.push(`<span>DOB ${esc(fmtDate(patient.birthDate))}${age != null ? ` (age ${age})` : ""}</span>`);
  if (dateWritten) whoBits.push(`<span>Written ${esc(fmtDate(dateWritten))}</span>`);
  const whoHtml = whoBits.length ? `<p class="vrx-who">${whoBits.join(" · ")}</p>` : "";

  const codecTag = ctx.codecName ? `Vision Prescription · ${ctx.codecName}` : "Vision Prescription";
  const headerHtml = `<header class="top">
<p class="codec-head-tags"><span class="tag">${esc(codecTag)}</span><span class="tag vrx-tag-product">${esc(productLabel)}</span><span class="tag">${esc(status.charAt(0).toUpperCase() + status.slice(1))}</span></p>
<h1 tabindex="-1">${esc(heading)}</h1>
${whoHtml}
<p class="meta">${esc(ctx.label)}</p>
</header>`;

  // Pupillary Distance KPI text
  let pdVal = "Not recorded";
  let pdSub = "LOINC 8639-7";
  if (pd) {
    if (pd.rightMm != null && pd.leftMm != null) {
      pdVal = `${fmtMm(pd.rightMm)} / ${fmtMm(pd.leftMm)} mm`;
      const sum = pd.binocularMm ?? (pd.rightMm + pd.leftMm);
      pdSub = `Monocular OD / OS · Total ${fmtMm(sum)} mm`;
    } else if (pd.binocularMm != null) {
      pdVal = `${fmtMm(pd.binocularMm)} mm`;
      pdSub = "Binocular PD (LOINC 8639-7)";
    } else if (pd.rightMm != null || pd.leftMm != null) {
      pdVal = pd.rightMm != null ? `OD ${fmtMm(pd.rightMm)} mm` : `OS ${fmtMm(pd.leftMm)} mm`;
      pdSub = "Monocular PD";
    }
  }

  // Expiration summary (handles separate glasses vs contact lens expiration dates cleanly)
  const expSummary =
    glassesExpires && contactsExpires && glassesExpires !== contactsExpires
      ? `Glasses ${fmtDate(glassesExpires)} · Contacts ${fmtDate(contactsExpires)}`
      : expires
        ? `Expires ${fmtDate(expires)}`
        : "No expiration date recorded";

  // Prescriber KPI text
  const pracVal = practitioner
    ? `${practitioner.name}${practitioner.qualification ? `, ${practitioner.qualification}` : ""}`
    : "Not recorded";
  const pracSub = practitioner?.npi ? `US NPI ${practitioner.npi}` : (practitioner ? "Prescribing clinician" : "No Practitioner resource");

  const kpiHtml = `<div class="kpi-strip" id="summary">
<div class="kpi-tile">
  <span class="k">Prescription type</span>
  <span class="v" style="font-size:var(--fs-lg)">${esc(productLabel)}</span>
  <span class="d">${glasses.length + contacts.length} lens ${glasses.length + contacts.length === 1 ? "spec" : "specs"} · ${esc(status)}</span>
</div>
<div class="kpi-tile">
  <span class="k">Date written</span>
  <span class="v" style="font-size:var(--fs-lg)">${esc(dateWritten ? fmtDate(dateWritten) : "—")}</span>
  <span class="d">${esc(expSummary)}</span>
</div>
<div class="kpi-tile">
  <span class="k">Pupillary distance</span>
  <span class="v" style="font-size:var(--fs-lg)">${esc(pdVal)}</span>
  <span class="d">${esc(pdSub)}</span>
</div>
<div class="kpi-tile">
  <span class="k">Prescriber</span>
  <span class="v" style="font-size:var(--fs-md)">${esc(pracVal)}</span>
  <span class="d">${esc(pracSub)}</span>
</div>
${ctx.cardBytes != null
  ? `<div class="kpi-tile vrx-kpi-accent">
  <span class="k">QR card size</span>
  <span class="v">${numFmt.format(ctx.cardBytes)} B</span>
  <span class="d">${ctx.qrVersion ? `V${ctx.qrVersion}-L · ` : ""}${ratio ? `${ratio.toFixed(1)}× smaller than ${fmtBytesShort(ctx.bundleBytes)} FHIR` : fmtBytesShort(ctx.bundleBytes)}</span>
</div>`
  : ""}
</div>`;

  // Optical prescription tables
  const tablesHtml = [
    glasses.length ? renderGlassesTable(glasses) : "",
    contacts.length ? renderContactsTable(contacts) : "",
    !glasses.length && !contacts.length
      ? `<section id="rx"><h2>Prescription</h2><p class="prose">No <code>VisionPrescription.lensSpecification</code> entries were found in this FHIR Bundle.</p></section>`
      : "",
  ].filter(Boolean).join("\n");

  // Astigmatism Axis & Prism Protractor(s)
  const protractorBlocks: string[] = [];
  if (glasses.length) {
    protractorBlocks.push(`<div class="vrx-protractor-card">
  <div class="vrx-protractor-head"><b>Eyeglasses — OD / OS Axis &amp; Prism Protractor</b><span class="mono">TABO 0°–180° (facing patient)</span></div>
  ${renderProtractorPair(glasses, "Eyeglasses")}
</div>`);
  }
  const contactsHaveAxisOrPrism = contacts.some((c) => c.axis != null || c.prism.length > 0);
  if (contacts.length && (!glasses.length || contactsHaveAxisOrPrism)) {
    protractorBlocks.push(`<div class="vrx-protractor-card">
  <div class="vrx-protractor-head"><b>Contact Lenses — OD / OS Axis &amp; Power Protractor</b><span class="mono">TABO 0°–180° (facing patient)</span></div>
  ${renderProtractorPair(contacts, "Contact Lenses")}
</div>`);
  }
  const protractorHtml = protractorBlocks.length
    ? `<section id="protractor">
<h2>OD / OS Astigmatism Axis Protractor</h2>
${protractorBlocks.join("\n")}
<p class="note">Standard TABO optometry protractor viewed facing the patient: 0° is to the viewer's right, 90° vertical, 180° to the viewer's left. Solid blue ray shows the prescribed cylinder axis; dashed line marks the perpendicular meridian.</p>
</section>`
    : "";

  // Lens notes / coatings callout
  const notesHtml = renderNotesBlock(glasses, contacts);

  // Verification & prescriber details
  const factRows: [string, string][] = [];
  if (patient?.name) factRows.push(["Patient", `${patient.name}${patient.birthDate ? ` (DOB ${fmtDate(patient.birthDate)})` : ""}`]);
  if (practitioner) factRows.push(["Prescriber", `${pracVal}${practitioner.npi ? ` · NPI ${practitioner.npi}` : ""}`]);
  if (dateWritten) factRows.push(["Date written", fmtDate(dateWritten)]);
  if (glassesExpires && contactsExpires && glassesExpires !== contactsExpires) {
    factRows.push(["Eyeglasses expiration", fmtDate(glassesExpires)]);
    factRows.push(["Contact lenses expiration", fmtDate(contactsExpires)]);
  } else if (expires) {
    factRows.push(["Expiration date", fmtDate(expires)]);
  }
  if (pd) factRows.push(["Pupillary distance", `${pdVal} (${pdSub})`]);

  const detailsHtml = `<section id="details">
<h2>Dispensing &amp; prescriber details</h2>
${notesHtml}
${factRows.length ? `<dl class="facts">${factRows.map(([k, v]) => `<div><dt>${esc(k)}</dt><dd>${esc(v)}</dd></div>`).join("")}</dl>` : ""}
</section>`;

  const html = `${pluginCssFor({ id: "vision-rx", css: CSS })}${headerHtml}\n${kpiHtml}\n${tablesHtml}\n${protractorHtml}\n${detailsHtml}`;
  const slug = dateWritten ?? "record";

  return {
    html,
    hasDayPanel: false,
    shareCaption: {
      caption: `Vision Prescription (${productLabel}${dateWritten ? `, ${fmtDate(dateWritten)}` : ""})`,
      filename: `vision-rx-${slug}-qr.png`,
    },
    downloadName: `vision-rx-${slug}.fhir.json`,
  };
};

export const visionRxPlugin: ViewerPlugin = {
  id: "vision-rx",
  label: "Vision Prescription",
  canRender: scoreVisionRx,
  render: renderVisionRx,
  css: CSS,
};
