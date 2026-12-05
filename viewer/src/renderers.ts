/**
 * renderers.ts — FHIR-native `canRender(bundle): priority` visualization plugin registry
 * + generic FHIR R4 Bundle fallback renderer.
 *
 * Plugins inspect standard FHIR R4 Bundle structure (profiles, resourceTypes, LOINC/SNOMED/
 * CodeSystem codings, valueSampledData, etc.) with ZERO dependence on codec internals.
 * That means any WASM card, resolved SMART Health Link, pasted FHIR Bundle, or multi-domain
 * composite Bundle dispatches automatically to the matching clinical viewer(s).
 */
import { esc } from "./render.ts";
import type { Source } from "./load.ts";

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
}

export type CodecRenderer = (ctx: RenderContext) => RenderedView;

export interface ViewerPlugin {
  id: string;
  label: string;
  /** Pure FHIR Bundle inspection score: 0 = cannot render, 1 = generic fallback, 75..100 = domain match. */
  canRender: (bundle: any, codecNameHint?: string) => number;
  render: CodecRenderer;
}

export interface ResolvedPlugin {
  id: string;
  label: string;
  priority: number;
  renderer: CodecRenderer;
  isGeneric: boolean;
}

const legacyPlugins = new Map<string, CodecRenderer>();
const scoredPlugins = new Map<string, ViewerPlugin>();

/* ---------- Pure FHIR Bundle inspection helpers ---------- */

function bundleResources(bundle: any): any[] {
  if (!bundle || typeof bundle !== "object" || !Array.isArray(bundle.entry)) return [];
  const out: any[] = [];
  for (const e of bundle.entry) {
    if (e?.resource && typeof e.resource === "object") out.push(e.resource);
  }
  return out;
}

function profilesOf(obj: any): string[] {
  return Array.isArray(obj?.meta?.profile) ? obj.meta.profile.filter((p: unknown) => typeof p === "string") : [];
}

function codingsOf(cc: any): { system: string; code: string }[] {
  if (!cc || typeof cc !== "object") return [];
  const list = Array.isArray(cc.coding) ? cc.coding : [];
  const out: { system: string; code: string }[] = [];
  for (const c of list) {
    if (c && typeof c === "object") {
      out.push({ system: typeof c.system === "string" ? c.system : "", code: typeof c.code === "string" ? c.code : "" });
    }
  }
  return out;
}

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

/** Built-in pure FHIR Bundle scoring rules (zero codec internals). */
export function scoreIps(bundle: any): number {
  if (profilesOf(bundle).some((p) => p.includes("hl7.org/fhir/uv/ips"))) return 100;
  const resources = bundleResources(bundle);
  let hasIpsComposition = false;
  for (const r of resources) {
    if (r.resourceType === "Composition") {
      if (profilesOf(r).some((p) => p.includes("hl7.org/fhir/uv/ips"))) return 100;
      if (codingsOf(r.type).some((c) => c.code === "60591-5")) hasIpsComposition = true;
    }
  }
  if (bundle?.type === "document" && hasIpsComposition) return 85;
  return 0;
}

export function scoreVisionRx(bundle: any): number {
  return bundleResources(bundle).some((r) => r.resourceType === "VisionPrescription") ? 85 : 0;
}

export function scoreEcgStrip(bundle: any): number {
  return bundleResources(bundle).some((r) => r.resourceType === "Observation" && r.valueSampledData != null) ? 85 : 0;
}

const CGM_LOINC_CODES = new Set(["99504-3", "97507-8", "97506-0"]);
export function scoreCgmAgp(bundle: any): number {
  let score = 0;
  for (const r of bundleResources(bundle)) {
    if (r.resourceType !== "Observation") continue;
    if (profilesOf(r).some((p) => p.includes("hl7.org/uv/cgm"))) return 100;
    for (const c of codingsOf(r.code)) {
      if (CGM_LOINC_CODES.has(c.code) || c.system.includes("cgm-summary-codes-temporary")) {
        score = Math.max(score, 85);
      }
    }
  }
  return score;
}

const PGX_OBS_LOINC = new Set(["84413-4", "53040-2"]);
export function scorePgxCpic(bundle: any): number {
  let score = 0;
  for (const r of bundleResources(bundle)) {
    if (r.resourceType === "DiagnosticReport") {
      if (profilesOf(r).some((p) => p.includes("genomics-reporting"))) return 100;
      if (codingsOf(r.code).some((c) => c.code === "51969-4")) score = Math.max(score, 85);
    } else if (r.resourceType === "Observation") {
      if (codingsOf(r.code).some((c) => PGX_OBS_LOINC.has(c.code))) score = Math.max(score, 85);
    }
  }
  return score;
}

export function scoreDentalChart(bundle: any): number {
  let score = 0;
  for (const r of bundleResources(bundle)) {
    if (r.resourceType !== "Observation") continue;
    if (codingsOf(r.code).some((c) => c.system.includes("CodeSystem/dental-chart"))) return 100;
    if (codingsOf(r.bodySite).some((c) => c.system.includes("ada-universal-tooth-designation") || c.system.includes("urn:iso:std:iso:3950"))) {
      score = Math.max(score, 85);
    }
  }
  return score;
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

const DEFAULT_SCORERS: Record<string, { label: string; canRender: (bundle: any, hint?: string) => number }> = {
  "ips-summary": { label: "Patient Summary (IPS)", canRender: scoreIps },
  "vision-rx": { label: "Vision Prescription", canRender: scoreVisionRx },
  "ecg-strip": { label: "ECG Rhythm Strip", canRender: scoreEcgStrip },
  "cgm-agp": { label: "CGM / AGP", canRender: scoreCgmAgp },
  "pgx-cpic": { label: "Pharmacogenomics (CPIC)", canRender: scorePgxCpic },
  "dental-chart": { label: "Dental & Periodontal Chart", canRender: scoreDentalChart },
  "cycle-log": { label: "Cycle & Symptom Log", canRender: scoreCycleLog },
};

/* ---------- Plugin registration & resolution ---------- */

/** Register a scored FHIR-native clinical viewer plugin. */
export function registerPlugin(plugin: ViewerPlugin): void {
  scoredPlugins.set(plugin.id, plugin);
  legacyPlugins.set(plugin.id, plugin.render);
}

/**
 * Backward-compatible registration by codec name (e.g. "cycle-log", "ecg-strip").
 * If `codecName` matches a built-in FHIR domain scorer, it is automatically wired into
 * `resolvePlugins(bundle)` as well!
 */
export function registerRenderer(codecName: string, renderer: CodecRenderer): void {
  legacyPlugins.set(codecName, renderer);
  const existing = scoredPlugins.get(codecName);
  if (existing) {
    scoredPlugins.set(codecName, { ...existing, render: renderer });
    return;
  }
  const builtIn = DEFAULT_SCORERS[codecName];
  if (builtIn) {
    scoredPlugins.set(codecName, {
      id: codecName,
      label: builtIn.label,
      canRender: builtIn.canRender,
      render: renderer,
    });
  }
}

/**
 * Resolve all matching visualization plugins for a FHIR R4 Bundle, sorted by priority descending.
 * Always includes `generic-fhir` (priority 1) as the universal fallback.
 */
export function resolvePlugins(bundle: any, codecNameHint?: string): ResolvedPlugin[] {
  const matches: ResolvedPlugin[] = [];
  const seen = new Set<string>();

  for (const plugin of scoredPlugins.values()) {
    const priority = plugin.canRender(bundle, codecNameHint);
    if (priority > 0) {
      matches.push({
        id: plugin.id,
        label: plugin.label,
        priority,
        renderer: plugin.render,
        isGeneric: plugin.id === "generic-fhir",
      });
      seen.add(plugin.id);
    }
  }

  // Backward-compatible hint match for custom codecs registered only via registerRenderer(name, fn)
  if (codecNameHint && !seen.has(codecNameHint) && legacyPlugins.has(codecNameHint)) {
    matches.push({
      id: codecNameHint,
      label: codecNameHint,
      priority: 60,
      renderer: legacyPlugins.get(codecNameHint)!,
      isGeneric: false,
    });
    seen.add(codecNameHint);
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

/** Return the registered plugin for `codecName` (legacy name lookup), or fall back to universal FHIR view. */
export function resolveRenderer(codecName?: string): { renderer: CodecRenderer; isGeneric: boolean } {
  if (codecName && legacyPlugins.has(codecName)) {
    return { renderer: legacyPlugins.get(codecName)!, isGeneric: false };
  }
  // Map ips-full transparently to ips-summary if registered
  if (codecName === "ips-full" && legacyPlugins.has("ips-summary")) {
    return { renderer: legacyPlugins.get("ips-summary")!, isGeneric: false };
  }
  return { renderer: renderGenericBundle, isGeneric: true };
}

export function registeredRenderers(): string[] {
  return [...new Set([...legacyPlugins.keys(), ...scoredPlugins.keys()])];
}

/* ---------- Generic FHIR R4 Bundle fallback renderer ---------- */

const count = new Intl.NumberFormat("en-US");
const BAR_COLORS = ["#0E6FB8", "#1FA88E", "#6E4FA2", "#F09623", "#6FB43F", "#E5443B", "#5B6675"];

function codingLabel(cc: any): string {
  if (!cc) return "";
  if (typeof cc === "string") return cc;
  if (cc.text) return String(cc.text);
  const c = Array.isArray(cc.coding) ? cc.coding[0] : cc;
  if (!c) return "";
  return String(c.display || (c.code ? `${c.system ? c.system.split("/").pop() + ":" : ""}${c.code}` : ""));
}

function resourceTitle(r: any): string {
  if (!r || typeof r !== "object") return "—";
  if (r.resourceType === "Patient") {
    const n = Array.isArray(r.name) ? r.name[0] : null;
    const nameStr = n ? [n.text, [...(n.given ?? []), n.family].filter(Boolean).join(" ")].find(Boolean) : "";
    const parts = [nameStr, r.birthDate ? `DOB ${r.birthDate}` : "", r.gender].filter(Boolean);
    return parts.length ? parts.join(" · ") : "Patient";
  }
  return (
    codingLabel(r.code) ||
    codingLabel(r.vaccineCode) ||
    codingLabel(r.medicationCodeableConcept) ||
    codingLabel(r.type) ||
    (r.deviceName?.[0]?.name ? String(r.deviceName[0].name) : "") ||
    (r.title ? String(r.title) : "") ||
    "—"
  );
}

function resourceDate(r: any): string {
  if (!r || typeof r !== "object") return "";
  if (r.effectiveDateTime) return String(r.effectiveDateTime);
  if (r.effectivePeriod) return [r.effectivePeriod.start, r.effectivePeriod.end].filter(Boolean).join(" – ");
  if (r.performedDateTime) return String(r.performedDateTime);
  if (r.performedPeriod) return [r.performedPeriod.start, r.performedPeriod.end].filter(Boolean).join(" – ");
  if (r.occurrenceDateTime) return String(r.occurrenceDateTime);
  if (r.onsetDateTime) return String(r.onsetDateTime);
  if (r.recordedDate) return String(r.recordedDate);
  if (r.authoredOn) return String(r.authoredOn);
  if (r.date) return String(r.date);
  return "";
}

function resourceValue(r: any): string {
  if (!r || typeof r !== "object") return "";
  if (r.valueQuantity) return `${r.valueQuantity.value ?? ""} ${r.valueQuantity.unit ?? r.valueQuantity.code ?? ""}`.trim();
  if (r.valueCodeableConcept) return codingLabel(r.valueCodeableConcept);
  if (typeof r.valueBoolean === "boolean") return r.valueBoolean ? "Yes" : "No";
  if (r.valueString) return String(r.valueString);
  if (typeof r.valueInteger === "number") return String(r.valueInteger);
  if (Array.isArray(r.component) && r.component.length) {
    return r.component
      .map((c: any) => `${codingLabel(c.code)}: ${resourceValue(c)}`.replace(/^:\s*/, ""))
      .filter(Boolean)
      .join("; ");
  }
  if (r.resourceType === "Immunization") {
    const parts = [
      r.status ? String(r.status) : "",
      r.lotNumber ? `Lot ${String(r.lotNumber)}` : "",
      r.performer?.[0]?.actor?.display ? String(r.performer[0].actor.display) : "",
    ].filter(Boolean);
    if (parts.length) return parts.join(" · ");
  }
  if (r.status) return String(r.status);
  if (r.clinicalStatus) return codingLabel(r.clinicalStatus);
  return "";
}

/** Universal FHIR R4 Bundle inspector for any codec without a domain-specific visualizer. */
export function renderGenericBundle(ctx: RenderContext): RenderedView {
  const entries: any[] = Array.isArray(ctx.bundle?.entry) ? ctx.bundle.entry : [];
  const resources = entries.map((e) => e?.resource).filter(Boolean);
  const byType = new Map<string, any[]>();
  for (const r of resources) {
    const rt = String(r.resourceType ?? "Resource");
    (byType.get(rt) ?? byType.set(rt, []).get(rt)!).push(r);
  }
  const typeCounts = [...byType.entries()].sort((a, b) => b[1].length - a[1].length || a[0].localeCompare(b[0]));
  const total = resources.length;
  const ratio = ctx.cardBytes && ctx.cardBytes > 0 ? Math.round(ctx.bundleBytes / ctx.cardBytes) : null;
  const heading = ctx.codecName ? `FHIR record (${ctx.codecName})` : "FHIR R4 Bundle";
  const badge = ctx.codecName
    ? `<p class="codec-head-tags"><span class="tag">${esc(ctx.codecName)}${ctx.codecId != null ? ` (id ${ctx.codecId})` : ""}</span><span class="tag">Universal FHIR view</span></p>`
    : `<p class="codec-head-tags"><span class="tag">Universal FHIR view</span></p>`;

  const mixSegments = total > 0
    ? typeCounts.map(([rt, list], i) => {
        const pct = ((list.length / total) * 100).toFixed(2);
        const color = BAR_COLORS[i % BAR_COLORS.length]!;
        return `<span style="width:${pct}%;background:${color}" title="${esc(rt)}: ${list.length}"></span>`;
      }).join("")
    : "";
  const mixLegend = typeCounts.map(([rt, list], i) => {
    const color = BAR_COLORS[i % BAR_COLORS.length]!;
    return `<span style="display:inline-flex;align-items:center;gap:6px;font-size:var(--fs-xs);color:var(--fg-2)"><i style="display:inline-block;width:10px;height:10px;border-radius:2px;background:${color}"></i><b>${esc(rt)}</b> ${count.format(list.length)}</span>`;
  }).join(" ");

  const kpis = `<div class="kpi-strip" id="summary">
<div class="kpi-tile"><span class="k">FHIR resources</span><span class="v">${count.format(total)}</span><span class="d">${typeCounts.length} resource ${typeCounts.length === 1 ? "type" : "types"}</span></div>
<div class="kpi-tile"><span class="k">Bundle size</span><span class="v">${count.format(ctx.bundleBytes)} B</span><span class="d">${esc(ctx.bundle?.type ?? "collection")} Bundle</span></div>
${ctx.cardBytes != null ? `<div class="kpi-tile"><span class="k">QR card size</span><span class="v">${count.format(ctx.cardBytes)} B</span><span class="d">${ctx.qrVersion ? `Version ${ctx.qrVersion}-L · ` : ""}${ratio ? `${count.format(ratio)}× smaller` : ""}</span></div>` : ""}
${ctx.bundle?.timestamp ? `<div class="kpi-tile"><span class="k">Timestamp</span><span class="v" style="font-size:var(--fs-md)">${esc(String(ctx.bundle.timestamp).slice(0, 10))}</span><span class="d">${esc(String(ctx.bundle.timestamp))}</span></div>` : ""}
</div>`;

  const mixBlock = total > 0
    ? `<div style="margin:var(--space-3) 0 var(--space-4)">
<div style="display:flex;height:10px;border-radius:4px;overflow:hidden;background:var(--border-subtle)" role="img" aria-label="Resource type breakdown: ${typeCounts.map(([rt, l]) => `${rt} ${l.length}`).join(", ")}">${mixSegments}</div>
<div style="display:flex;flex-wrap:wrap;gap:var(--space-2) var(--space-4);margin-top:var(--space-2)">${mixLegend}</div>
</div>`
    : "";

  const groups = typeCounts.map(([rt, list]) => {
    const rows = list.map((r) => `<tr>
<th scope="row"><code>${esc(String(r.id ?? "—"))}</code></th>
<td data-label="Summary">${esc(resourceTitle(r))}</td>
<td data-label="Date" class="mono">${esc(resourceDate(r) || "—")}</td>
<td data-label="Value / status">${esc(resourceValue(r) || "—")}</td>
</tr>`).join("\n");
    return `<section id="rt-${esc(rt.toLowerCase())}">
<h2>${esc(rt)} (${count.format(list.length)})</h2>
<div class="tablewrap stacks"><table>
<thead><tr><th>ID</th><th>Code / summary</th><th>Date</th><th>Value / status</th></tr></thead>
<tbody>${rows}</tbody>
</table></div>
</section>`;
  }).join("\n");

  const notice = ctx.codecName
    ? `<div class="notice"><p>Decoded by the <code>${esc(ctx.codecName)}</code> WebAssembly codec. Showing the record in the universal FHIR R4 Bundle inspector.</p></div>`
    : "";

  const html = `<header class="top">
${badge}
<h1 tabindex="-1">${esc(heading)}</h1>
<p class="meta">${esc(ctx.label)}</p>
</header>
${notice}
${kpis}
${mixBlock}
${groups || `<section><p class="prose">This Bundle contains no entries.</p></section>`}`;

  const safeName = (ctx.codecName ?? "fhir-bundle").replace(/[^a-z0-9_-]/gi, "-");
  return {
    html,
    hasDayPanel: false,
    shareCaption: { caption: `SMART Health Cards Lab record (${ctx.codecName ?? "FHIR"})`, filename: `${safeName}-qr.png` },
    downloadName: `${safeName}.fhir.json`,
  };
}
