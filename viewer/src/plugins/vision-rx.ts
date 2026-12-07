/**
 * vision-rx.ts — Optical / Vision Prescription visualization plugin.
 *
 * Pure FHIR R4 Bundle consumer for `Patient`, `Practitioner`, `VisionPrescription`,
 * and LOINC `8639-7` / `79886-8` Pupillary Distance `Observation`. Renders clinical KPIs,
 * grouped Eyeglasses / Contact Lenses optical tables with proper signed diopters
 * and 3-digit axes, side-by-side OD/OS 0°–180° astigmatism & prism protractors,
 * and lens coating/dispensing notes.
 */
import {
  bundleResources,
  capFirst,
  ccLabel,
  computeAge,
  esc,
  extractNpi,
  fmtDate,
  formatPersonName,
  indexBundle,
  qrCardKpiTile,
  renderRecordHeader,
} from "./shared.ts";
import {
  fmtAdd,
  fmtAxis,
  fmtBaseAbbr,
  fmtDiopter,
  fmtPdKpi,
  parsePupillaryDistance,
  parseVisionPrescriptions,
  renderContactsTable,
  renderDispensingNotes,
  renderGlassesTable,
  sortByEye,
  type ParsedLensSpec,
} from "./vision-rx-shared.ts";
import type { CodecRenderer, RenderContext, RenderedView, ViewerPlugin } from "../renderers.ts";

export function scoreVisionRx(bundle: any): number {
  return bundleResources(bundle, "VisionPrescription").length > 0 ? 85 : 0;
}

/**
 * Render side-by-side semicircular 0°–180° clinical optometry protractors (TABO convention)
 * for Right Eye (OD) and Left Eye (OS), showing exact cylinder axis, perpendicular meridian,
 * optical power summary, and directional prism arrow when prism is prescribed.
 */
function renderProtractorPair(specs: ParsedLensSpec[], groupTitle: string): string {
  const od = specs.find((s) => s.eye === "right");
  const os = specs.find((s) => s.eye === "left");

  const drawEye = (spec: ParsedLensSpec | undefined, eye: "right" | "left", cx: number, cy: number, r: number): string => {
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
      const radLo = (Math.max(0, drawDeg - 4) * Math.PI) / 180;
      const radHi = (Math.min(180, drawDeg + 4) * Math.PI) / 180;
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
      const prismItems = spec.prism
        .map((p) => {
          const b = p.base.toLowerCase();
          // Facing-patient convention: OD in = right (nasal), OD out = left (temporal); OS in = left, OS out = right
          const arrow =
            b === "up" ? "▲" :
            b === "down" ? "▼" :
            b === "in" ? (eye === "right" ? "▶" : "◀") :
            b === "out" ? (eye === "right" ? "◀" : "▶") : "◆";
          return `${arrow} ${p.amount.toFixed(2)}Δ ${fmtBaseAbbr(p.base)}`;
        })
        .join("  ");
      out.push(`<rect x="${cx - 72}" y="${cy + 9}" width="144" height="20" rx="4" fill="#fef3c7" stroke="#d97706" stroke-width="1"/>`);
      out.push(`<text x="${cx}" y="${cy + 22.5}" text-anchor="middle" font-family="var(--font-mono), monospace" font-size="10.5" font-weight="700" fill="#92400e">PRISM ${esc(prismItems)}</text>`);
      nextY = cy + 44;
    }

    // Concise optical formula summary underneath protractor
    if (spec) {
      const primary = spec.power ?? spec.sphere;
      const parts: string[] = [fmtDiopter(primary)];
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

const CSS = `
.vrx-protractor-grid {
  display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 17.5rem), 1fr));
  gap: var(--space-3); align-items: start;
}
.vrx-protractor-eye { min-width: 0; }
@media (min-width: 44rem) {
  .vrx-protractor-eye + .vrx-protractor-eye { border-left: 1px dashed var(--border); padding-left: var(--space-3); }
}
.vrx-protractor-svg { display: block; width: 100%; max-width: 24rem; margin: 0 auto; height: auto; }
`;

export const renderVisionRx: CodecRenderer = (ctx: RenderContext): RenderedView => {
  const idx = indexBundle(ctx.bundle);
  const rxs = parseVisionPrescriptions(ctx.bundle, idx);
  const pd = parsePupillaryDistance(ctx.bundle);

  const patRes = bundleResources(ctx.bundle, "Patient")[0];
  const patName = formatPersonName(patRes);
  const patBirthDate = typeof patRes?.birthDate === "string" ? patRes.birthDate : undefined;

  const status = rxs[0]?.status ?? "active";
  const dateWritten = rxs.find((r) => r.dateWritten)?.dateWritten;
  const expires = rxs.find((r) => r.expires)?.expires;
  const glassesExpires = rxs.find((r) => r.glasses.length > 0 && r.expires)?.expires;
  const contactsExpires = rxs.find((r) => r.contacts.length > 0 && r.expires)?.expires;
  const glasses = rxs.flatMap((r) => r.glasses).sort(sortByEye);
  const contacts = rxs.flatMap((r) => r.contacts).sort(sortByEye);

  const rxWithPrac = rxs.find((r) => r.prescriberName || r.prescriberQualification || r.prescriberNpi);
  let pracName = rxWithPrac?.prescriberName;
  let pracQual = rxWithPrac?.prescriberQualification;
  let pracNpi = rxWithPrac?.prescriberNpi;
  if (!pracName && !pracQual && !pracNpi) {
    const fallbackPrac = bundleResources(ctx.bundle, "Practitioner")[0];
    if (fallbackPrac) {
      pracName = formatPersonName(fallbackPrac) || undefined;
      pracQual = ccLabel(fallbackPrac.qualification?.[0]?.code) || undefined;
      pracNpi = extractNpi(fallbackPrac) || undefined;
    }
  }
  const hasPractitioner = Boolean(pracName || pracQual || pracNpi);

  const productLabel =
    glasses.length && contacts.length ? "Eyeglasses + Contacts" :
    contacts.length ? "Contact Lenses" :
    glasses.length ? "Eyeglasses" :
    "Vision Prescription";

  const age = patBirthDate ? computeAge(patBirthDate, dateWritten) : null;
  const heading = patName ? `Vision Prescription — ${patName}` : "Vision Prescription";
  const whoBits: string[] = [];
  if (patName) whoBits.push(`<span><b>${esc(patName)}</b></span>`);
  if (patBirthDate) whoBits.push(`<span>DOB ${esc(fmtDate(patBirthDate))}${age != null ? ` (age ${age})` : ""}</span>`);
  if (dateWritten) whoBits.push(`<span>Written ${esc(fmtDate(dateWritten))}</span>`);

  const codecTag = ctx.codecName ? `Vision Prescription · ${ctx.codecName}` : "Vision Prescription";
  const headerHtml = renderRecordHeader({
    tags: [codecTag, productLabel, capFirst(status)],
    title: heading,
    subtitleHtml: whoBits.length ? `<div class="rec-ident">${whoBits.join("")}</div>` : undefined,
    meta: ctx.label,
  });

  const { value: pdVal, detail: pdSub } = fmtPdKpi(pd);

  const expSummary =
    glassesExpires && contactsExpires && glassesExpires !== contactsExpires
      ? `Glasses ${fmtDate(glassesExpires)} · Contacts ${fmtDate(contactsExpires)}`
      : expires
        ? `Expires ${fmtDate(expires)}`
        : "No expiration date recorded";

  const pracVal = hasPractitioner
    ? `${pracName || "Prescribing clinician"}${pracQual ? `, ${pracQual}` : ""}`
    : "Not recorded";
  const pracSub = pracNpi ? `US NPI ${pracNpi}` : hasPractitioner ? "Prescribing clinician" : "No Practitioner resource";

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
${qrCardKpiTile(ctx)}
</div>`;

  // Optical prescription tables
  const tablesHtml = [
    glasses.length ? `<section id="eyeglasses">\n<h2>Eyeglasses Prescription</h2>\n${renderGlassesTable(glasses, { verbosePrism: true })}\n</section>` : "",
    contacts.length ? `<section id="contacts">\n<h2>Contact Lenses Prescription</h2>\n${renderContactsTable(contacts, { verbosePrism: true })}\n</section>` : "",
    !glasses.length && !contacts.length
      ? `<section id="rx"><h2>Prescription</h2><p class="prose">No <code>VisionPrescription.lensSpecification</code> entries were found in this FHIR Bundle.</p></section>`
      : "",
  ].filter(Boolean).join("\n");

  // Astigmatism Axis & Prism Protractor(s)
  const protractorBlocks: string[] = [];
  if (glasses.length) {
    protractorBlocks.push(`<div class="viz-card">
  <div class="viz-head"><b>Eyeglasses — OD / OS Axis &amp; Prism Protractor</b><span class="mono">TABO 0°–180° (facing patient)</span></div>
  ${renderProtractorPair(glasses, "Eyeglasses")}
</div>`);
  }
  const contactsHaveAxisOrPrism = contacts.some((c) => c.axis != null || c.prism.length > 0);
  if (contacts.length && (!glasses.length || contactsHaveAxisOrPrism)) {
    protractorBlocks.push(`<div class="viz-card">
  <div class="viz-head"><b>Contact Lenses — OD / OS Axis &amp; Power Protractor</b><span class="mono">TABO 0°–180° (facing patient)</span></div>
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
  const notesHtml = renderDispensingNotes(glasses, contacts, "callout");

  // Verification & prescriber details
  const factRows: [string, string][] = [];
  if (patName) factRows.push(["Patient", `${patName}${patBirthDate ? ` (DOB ${fmtDate(patBirthDate)})` : ""}`]);
  if (hasPractitioner) factRows.push(["Prescriber", `${pracVal}${pracNpi ? ` · NPI ${pracNpi}` : ""}`]);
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

  const html = `${headerHtml}\n${kpiHtml}\n${tablesHtml}\n${protractorHtml}\n${detailsHtml}`;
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
