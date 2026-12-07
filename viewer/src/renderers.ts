/**
 * renderers.ts — FHIR-native `canRender(bundle): priority` visualization plugin registry
 * + upgraded universal FHIR R4/R5 Bundle inspector.
 *
 * Plugins inspect standard FHIR Bundle structure (profiles, resourceTypes, LOINC/SNOMED/
 * CodeSystem codings, valueSampledData, etc.) with ZERO dependence on codec internals.
 * That means any WASM card, resolved SMART Health Link, pasted FHIR Bundle, or multi-domain
 * composite Bundle dispatches automatically to the matching clinical viewer(s).
 */
import {
  bundleResources,
  ccLabel,
  codingsOf,
  computeAge,
  esc,
  extractNotes,
  extractPatientPhotoDataUri,
  fmtDate,
  fmtDateTime,
  fmtInt,
  fmtPeriod,
  formatObsValue,
  formatPersonName,
  indexBundle,
  isCodecDerived,
  mountPluginCss,
  pluginCssFor,
  qrCardKpiTile,
  renderRecordHeader,
  resolveRef,
  slugifyId,
} from "./plugins/shared.ts";
import type { Source } from "./load.ts";

export { mountPluginCss, pluginCssFor };

export interface RenderContext {
  source: Source;
  bundle: any;
  text: string;
  codecId?: number;
  codecName?: string;
  codecSha256?: string;
  label: string;
  hasCard: boolean;
  cardBytes?: number;
  bundleBytes: number;
  qrVersion: number | null;
}

export interface RenderedView {
  html: string;
  hasDayPanel?: boolean;
  shareCaption?: { caption: string; filename: string };
  downloadName: string;
  onMount?: (app: HTMLElement) => void;
  /** True when the plugin already renders active FHIR `Flag` alerts prominently inline. */
  handlesFlags?: boolean;
  /** True when the plugin already renders active FHIR `Consent` `deny` restrictions prominently inline. */
  handlesDenyConsents?: boolean;
}

export type CodecRenderer = (ctx: RenderContext) => RenderedView;

export interface ViewerPlugin {
  id: string;
  label: string;
  /** Pure FHIR Bundle inspection score: 0 = cannot render, 1 = generic fallback, 75..100 = domain match. */
  canRender: (bundle: any, codecNameHint?: string) => number;
  render: CodecRenderer;
  /** Optional scoped CSS stylesheet for this plugin (mounted once into `<head>` when DOM is available). */
  css?: string;
}

export interface ResolvedPlugin {
  id: string;
  label: string;
  priority: number;
  renderer: CodecRenderer;
  isGeneric: boolean;
  css?: string;
}

const scoredPlugins = new Map<string, ViewerPlugin>();

/* ---------- Pure FHIR Bundle inspection helpers ---------- */

function allResourceCodings(r: any): { system: string; code: string }[] {
  const out: { system: string; code: string }[] = [];
  for (const field of ["code", "type", "valueCodeableConcept", "medicationCodeableConcept", "vaccineCode", "bodySite"]) {
    if (r?.[field]) out.push(...codingsOf(r[field]));
  }
  if (Array.isArray(r?.category)) {
    for (const cat of r.category) out.push(...codingsOf(cat));
  }
  if (Array.isArray(r?.component)) {
    for (const comp of r.component) {
      out.push(...codingsOf(comp?.code));
      out.push(...codingsOf(comp?.valueCodeableConcept));
    }
  }
  return out;
}

const CYCLE_MENSTRUAL_LOINC = new Set(["92656-8", "8665-2", "8659-5", "63895-7", "2106-3", "8332-9"]);
const CYCLE_MENSTRUAL_SNOMED = new Set(["276319003", "248978006", "21840007", "431416001", "364316005", "161713000"]);
export function scoreCycleLog(bundle: any, codecNameHint?: string): number {
  let score = 0;
  for (const r of bundleResources(bundle)) {
    for (const c of allResourceCodings(r)) {
      if (c.system.includes("CodeSystem/cycle-log")) return 100;
      if (c.system.includes("cycle.fhir.me/CodeSystem/cycle")) score = Math.max(score, 75);
      if (r.resourceType === "Observation") {
        if (c.system.includes("loinc.org") && CYCLE_MENSTRUAL_LOINC.has(c.code)) score = Math.max(score, 75);
        if (c.system.includes("snomed.info") && CYCLE_MENSTRUAL_SNOMED.has(c.code)) score = Math.max(score, 75);
      }
    }
  }
  if (score > 0) return score;
  if (codecNameHint === "cycle-log") return 60;
  return 0;
}

/* ---------- Plugin registration & resolution ---------- */

/** Register a scored FHIR-native clinical viewer plugin. */
export function registerPlugin(plugin: ViewerPlugin): void {
  scoredPlugins.set(plugin.id, plugin);
}

/**
 * Resolve all matching visualization plugins for a FHIR Bundle, sorted by priority descending.
 * Always includes `generic-fhir` (priority 1) as the universal fallback.
 * Automatically handles browser `<head>` CSS mounting and SSR `<style>` fallback.
 */
export function resolvePlugins(bundle: any, codecNameHint?: string): ResolvedPlugin[] {
  const matches: ResolvedPlugin[] = [];
  const seen = new Set<string>();

  for (const plugin of scoredPlugins.values()) {
    const priority = plugin.canRender(bundle, codecNameHint);
    if (priority > 0) {
      const renderer: CodecRenderer = plugin.css
        ? (ctx) => {
            const cssTag = pluginCssFor(plugin);
            const res = plugin.render(ctx);
            if (cssTag && !res.html.includes(`data-plugin-id="${plugin.id}"`)) {
              return { ...res, html: `${cssTag}${res.html}` };
            }
            return res;
          }
        : plugin.render;
      matches.push({
        id: plugin.id,
        label: plugin.label,
        priority,
        renderer,
        isGeneric: plugin.id === "generic-fhir",
        ...(plugin.css ? { css: plugin.css } : {}),
      });
      seen.add(plugin.id);
    }
  }

  if (!seen.has("generic-fhir")) {
    matches.push({
      id: "generic-fhir",
      label: "Universal FHIR Inspector",
      priority: 1,
      renderer: renderGenericBundle,
      isGeneric: true,
    });
  }

  matches.sort((a, b) => b.priority - a.priority);
  return matches;
}

export function registeredRenderers(): string[] {
  return [...scoredPlugins.keys()];
}

/* ---------- Universal FHIR R4/R5 Bundle inspector ---------- */

const BAR_COLORS = ["#0E6FB8", "#1FA88E", "#6E4FA2", "#F09623", "#6FB43F", "#E5443B", "#5B6675"];

function codingLabel(cc: any): string {
  if (!cc) return "";
  if (typeof cc === "string") return cc;
  if (cc.text) return String(cc.text);
  const c = Array.isArray(cc.coding) ? cc.coding[0] : cc;
  if (!c) return "";
  return String(c.display || (c.code ? `${c.system ? c.system.split("/").pop() + ":" : ""}${c.code}` : ""));
}

function resolveMedLabel(r: any, idx: Map<string, any>): string {
  const direct =
    codingLabel(r.medicationCodeableConcept) ||
    codingLabel(r.medication?.concept);
  if (direct) return direct;
  const medRef = r.medicationReference ?? r.medication?.reference;
  const med = resolveRef(idx, medRef, r);
  if (med) return codingLabel(med.code) || medRef?.display || "Medication";
  return typeof medRef?.display === "string" ? medRef.display : "";
}

function resourceTitle(r: any, idx: Map<string, any>): string {
  if (!r || typeof r !== "object") return "—";
  if (r.resourceType === "Patient") {
    const nameStr = formatPersonName(r);
    const parts = [nameStr, r.birthDate ? `DOB ${r.birthDate}` : "", r.gender].filter(Boolean);
    return parts.length ? parts.join(" · ") : "Patient";
  }
  if (r.resourceType === "Practitioner" || r.resourceType === "RelatedPerson") {
    return formatPersonName(r, r.resourceType);
  }
  if (r.resourceType === "Organization") {
    return typeof r.name === "string" && r.name ? r.name : "Organization";
  }
  if (r.resourceType === "Composition") {
    return String(r.title || codingLabel(r.type) || "Composition");
  }
  if (r.resourceType === "Consent") {
    const cat = Array.isArray(r.category) && r.category.length ? codingLabel(r.category[0]) : "";
    const scope = codingLabel(r.scope);
    return [cat, scope].filter(Boolean).join(" · ") || "Consent";
  }
  if (r.resourceType === "Provenance") {
    return codingLabel(r.activity) || "Provenance";
  }
  if (r.resourceType === "MedicationRequest" || r.resourceType === "MedicationStatement") {
    const med = resolveMedLabel(r, idx);
    if (med) return med;
  }
  if (r.resourceType === "DeviceUseStatement" && r.device) {
    const dev = resolveRef(idx, r.device, r);
    if (dev) return String(dev.deviceName?.[0]?.name || codingLabel(dev.type) || "Device");
  }
  if (r.resourceType === "Goal") {
    return codingLabel(r.description) || "Goal";
  }
  return (
    codingLabel(r.code) ||
    codingLabel(r.vaccineCode) ||
    resolveMedLabel(r, idx) ||
    codingLabel(r.type) ||
    (r.deviceName?.[0]?.name ? String(r.deviceName[0].name) : "") ||
    (r.title ? String(r.title) : "") ||
    "—"
  );
}

function resourceDate(r: any): string {
  if (!r || typeof r !== "object") return "";
  if (r.effectiveDateTime) return String(r.effectiveDateTime);
  if (r.effectivePeriod) return fmtPeriod(r.effectivePeriod);
  if (r.performedDateTime) return String(r.performedDateTime);
  if (r.performedPeriod) return fmtPeriod(r.performedPeriod);
  if (r.occurrenceDateTime) return String(r.occurrenceDateTime);
  if (r.onsetDateTime) return String(r.onsetDateTime);
  if (r.recordedDate) return String(r.recordedDate);
  if (r.recorded) return String(r.recorded);
  if (r.authoredOn) return String(r.authoredOn);
  if (r.dateTime) return String(r.dateTime);
  if (r.date) return String(r.date);
  if (r.period) return fmtPeriod(r.period);
  return "";
}

function resourceValue(r: any, idx: Map<string, any>): string {
  if (!r || typeof r !== "object") return "";
  const obsVal = formatObsValue(r);
  if (obsVal) return obsVal;
  if (r.resourceType === "Composition") {
    const author = Array.isArray(r.author) && r.author.length ? resolveRef(idx, r.author[0], r) : null;
    const cust = r.custodian ? resolveRef(idx, r.custodian, r) : null;
    const authorName = author ? formatPersonName(author) || String(author.name ?? "") : String(r.author?.[0]?.display ?? "");
    const custName = cust ? String(cust.name ?? "") : String(r.custodian?.display ?? "");
    const secs = Array.isArray(r.section) ? `${r.section.length} sections` : "";
    return [r.status, secs, authorName ? `Author: ${authorName}` : "", custName ? `Custodian: ${custName}` : ""]
      .filter(Boolean)
      .join(" · ");
  }
  if (r.resourceType === "Consent") {
    const provType = r.provision?.type ? String(r.provision.type).toUpperCase() : "";
    const purposes = Array.isArray(r.provision?.purpose)
      ? r.provision.purpose.map((p: any) => String(p?.display || p?.code || "")).filter(Boolean).join(", ")
      : "";
    const actions = Array.isArray(r.provision?.action)
      ? r.provision.action.map((a: any) => ccLabel(a)).filter(Boolean).join(", ")
      : "";
    return [r.status, provType, purposes || actions].filter(Boolean).join(" · ");
  }
  if (r.resourceType === "Provenance") {
    const agents = Array.isArray(r.agent)
      ? r.agent
          .map((a: any) => {
            const who = resolveRef(idx, a?.who, r);
            return who ? formatPersonName(who) || String(who.name ?? "") : String(a?.who?.display ?? "");
          })
          .filter(Boolean)
          .join(", ")
      : "";
    const sigCount = Array.isArray(r.signature) ? r.signature.length : 0;
    return [agents, sigCount ? `${sigCount} signature${sigCount === 1 ? "" : "s"}` : ""].filter(Boolean).join(" · ");
  }
  if (r.resourceType === "DiagnosticReport" && typeof r.conclusion === "string" && r.conclusion) {
    return [r.status, r.conclusion].filter(Boolean).join(" · ");
  }
  if (r.resourceType === "Immunization") {
    const parts = [
      r.status ? String(r.status) : "",
      r.lotNumber ? `Lot ${String(r.lotNumber)}` : "",
      r.performer?.[0]?.actor?.display ? String(r.performer[0].actor.display) : "",
    ].filter(Boolean);
    if (parts.length) return parts.join(" · ");
  }
  if (r.resourceType === "Flag") {
    const cat = Array.isArray(r.category) && r.category.length ? ccLabel(r.category[0]) : "";
    return [r.status, cat].filter(Boolean).join(" · ");
  }
  if (r.status) return String(r.status);
  if (r.clinicalStatus) return codingLabel(r.clinicalStatus);
  return "";
}

/** Universal FHIR R4/R5 Bundle inspector for any codec or pasted FHIR Bundle. */
export function renderGenericBundle(ctx: RenderContext): RenderedView {
  const entries: any[] = Array.isArray(ctx.bundle?.entry) ? ctx.bundle.entry : [];
  const resources = entries.map((e) => e?.resource).filter(Boolean);
  const idx = indexBundle(ctx.bundle);
  const byType = new Map<string, any[]>();
  for (const r of resources) {
    const rt = String(r.resourceType ?? "Resource");
    (byType.get(rt) ?? byType.set(rt, []).get(rt)!).push(r);
  }
  const typeCounts = [...byType.entries()].sort((a, b) => b[1].length - a[1].length || a[0].localeCompare(b[0]));
  const total = resources.length;
  const heading = ctx.codecName ? `FHIR record (${ctx.codecName})` : "FHIR R4 Bundle";
  const tags = ctx.codecName
    ? [`${ctx.codecName}${ctx.codecId != null ? ` (id ${ctx.codecId})` : ""}`, "Universal FHIR view"]
    : ["Universal FHIR view"];

  const pat = byType.get("Patient")?.[0];
  let patientBanner = "";
  if (pat) {
    const patName = formatPersonName(pat, "Patient");
    const photoUri = extractPatientPhotoDataUri(pat);
    const age = computeAge(pat.birthDate, typeof ctx.bundle?.timestamp === "string" ? ctx.bundle.timestamp : undefined);
    const dob = pat.birthDate ? `${fmtDate(pat.birthDate)}${age != null ? ` (${age}y)` : ""}` : "";
    const idVal = pat.identifier?.[0]?.value ? String(pat.identifier[0].value) : "";
    const metaBits = [
      dob ? `<span><b>DOB:</b> ${esc(dob)}</span>` : "",
      pat.gender ? `<span><b>Sex:</b> ${esc(pat.gender)}</span>` : "",
      idVal ? `<span><b>ID:</b> <code>${esc(idVal)}</code></span>` : "",
    ].filter(Boolean);
    patientBanner = `<div class="generic-pat-banner">
  ${photoUri ? `<img class="pat-photo" src="${esc(photoUri)}" alt="${esc(`Portrait of ${patName}`)}" />` : ""}
  <div class="generic-pat-info">
    <strong>${esc(patName)}</strong>
    ${metaBits.length ? `<div class="rec-ident">${metaBits.join("")}</div>` : ""}
  </div>
</div>`;
  }

  const mixSegments = total > 0
    ? typeCounts.map(([rt, list], i) => {
        const pct = ((list.length / total) * 100).toFixed(2);
        const color = BAR_COLORS[i % BAR_COLORS.length]!;
        return `<span style="width:${pct}%;background:${color}" title="${esc(rt)}: ${list.length}"></span>`;
      }).join("")
    : "";
  const mixLegend = typeCounts.map(([rt, list], i) => {
    const color = BAR_COLORS[i % BAR_COLORS.length]!;
    return `<span style="display:inline-flex;align-items:center;gap:6px;font-size:var(--fs-xs);color:var(--fg-2)"><i style="display:inline-block;width:10px;height:10px;border-radius:2px;background:${color}"></i><b>${esc(rt)}</b> ${fmtInt(list.length)}</span>`;
  }).join(" ");

  const kpis = `<div class="kpi-strip" id="summary">
<div class="kpi-tile"><span class="k">FHIR resources</span><span class="v">${fmtInt(total)}</span><span class="d">${typeCounts.length} resource ${typeCounts.length === 1 ? "type" : "types"}</span></div>
<div class="kpi-tile"><span class="k">Bundle size</span><span class="v">${fmtInt(ctx.bundleBytes)} B</span><span class="d">${esc(ctx.bundle?.type ?? "collection")} Bundle</span></div>
${qrCardKpiTile(ctx)}
${ctx.bundle?.timestamp ? `<div class="kpi-tile"><span class="k">Timestamp</span><span class="v" style="font-size:var(--fs-md)">${esc(fmtDate(String(ctx.bundle.timestamp)))}</span><span class="d">${esc(fmtDateTime(String(ctx.bundle.timestamp)))}</span></div>` : ""}
</div>`;

  const mixBlock = total > 0
    ? `<div style="margin:var(--space-3) 0 var(--space-4)">
<div style="display:flex;height:10px;border-radius:4px;overflow:hidden;background:var(--border-subtle)" role="img" aria-label="${esc(`Resource type breakdown: ${typeCounts.map(([rt, l]) => `${rt} ${l.length}`).join(", ")}`)}">${mixSegments}</div>
<div style="display:flex;flex-wrap:wrap;gap:var(--space-2) var(--space-4);margin-top:var(--space-2)">${mixLegend}</div>
</div>`
    : "";

  const groups = typeCounts.map(([rt, list]) => {
    const rows = list.map((r) => {
      const derived = isCodecDerived(r) ? ` <span class="pill pill-derived">derived</span>` : "";
      const notes = extractNotes(r);
      const notesHtml = notes.length
        ? `<div class="note" style="margin-top:2px">${esc(notes.join(" · "))}</div>`
        : "";
      return `<tr>
<th scope="row"><code>${esc(String(r.id ?? "—"))}</code></th>
<td data-label="Summary">${esc(resourceTitle(r, idx))}${derived}${notesHtml}</td>
<td data-label="Date" class="mono">${esc(resourceDate(r) || "—")}</td>
<td data-label="Value / status">${esc(resourceValue(r, idx) || "—")}</td>
</tr>`;
    }).join("\n");
    return `<section id="rt-${esc(rt.toLowerCase())}">
<h2>${esc(rt)} (${fmtInt(list.length)})</h2>
<div class="tablewrap stacks"><table>
<thead><tr><th>ID</th><th>Code / summary</th><th>Date</th><th>Value / status</th></tr></thead>
<tbody>${rows}</tbody>
</table></div>
</section>`;
  }).join("\n");

  const notice = ctx.codecName
    ? `<div class="notice"><p>Decoded by the <code>${esc(ctx.codecName)}</code> WebAssembly codec. Showing the record in the universal FHIR Bundle inspector.</p></div>`
    : "";

  const html = `${renderRecordHeader({ tags, title: heading, meta: ctx.label })}
${patientBanner}
${notice}
${kpis}
${mixBlock}
${groups || `<section><p class="prose">This Bundle contains no entries.</p></section>`}`;

  const safeName = slugifyId(ctx.codecName ?? "fhir-bundle", "fhir-bundle");
  return {
    html,
    hasDayPanel: false,
    shareCaption: { caption: `SMART Health Cards Lab record (${ctx.codecName ?? "FHIR"})`, filename: `${safeName}-qr.png` },
    downloadName: `${safeName}.fhir.json`,
  };
}
