/**
 * shared.ts — Shared pure FHIR R4/R5 extraction, formatting, escaping, safety,
 * header/KPI rendering, and plugin CSS helpers used across all domain clinical
 * visualization plugins, `renderers.ts`, and `trust-ui.ts`.
 *
 * Pure module with zero side effects and zero internal imports (DAG root for plugins).
 */

export interface FhirCoding {
  system: string;
  code: string;
  display: string;
}

export interface PluginCssSource {
  id: string;
  css?: string;
}

export const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"] as const;

export const intFmt = new Intl.NumberFormat("en-US");

/** Format an integer with en-US thousands separators. */
export function fmtInt(n: number): string {
  return intFmt.format(n);
}

const ESC_MAP: Record<string, string> = {
  "&": "&amp;",
  "<": "&lt;",
  ">": "&gt;",
  '"': "&quot;",
  "'": "&#39;",
};

/** Escape HTML/XML special characters (`& < > " '`), matching `site/layout.ts` and `viewer/src/render.ts`. */
export function esc(s: unknown): string {
  return String(s).replace(/[&<>"']/g, (c) => ESC_MAP[c]!);
}

/** Type guard for finite numbers. */
export function isFiniteNum(v: unknown): v is number {
  return typeof v === "number" && Number.isFinite(v);
}

/** Capitalize the first character of a string. */
export function capFirst(s: string): string {
  return s ? s[0]!.toUpperCase() + s.slice(1) : "";
}

/** Slugify arbitrary text into a safe filename/HTML id fragment. */
export function slugifyId(s: string, fallback = "record"): string {
  const slug = s
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "");
  return slug || fallback;
}

/** Linear-interpolated percentile `p` (`0..1`) over an already-sorted numeric array. */
export function percentile(sorted: readonly number[], p: number): number {
  if (sorted.length === 0) return 0;
  if (sorted.length === 1) return sorted[0]!;
  const pos = (sorted.length - 1) * Math.max(0, Math.min(1, p));
  const lo = Math.floor(pos);
  const hi = Math.min(sorted.length - 1, lo + 1);
  return sorted[lo]! + (sorted[hi]! - sorted[lo]!) * (pos - lo);
}

/** Compact human-readable byte size (`842 B`, `14.2 KB`, `1.32 MB`). */
export function fmtBytesShort(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(2)} MB`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)} KB`;
  return `${fmtInt(n)} B`;
}

/* ---------- FHIR Bundle & Reference Helpers ---------- */

/** Extract all non-null resource objects from a FHIR Bundle, optionally filtered by `resourceType`. */
export function bundleResources(bundle: any, type?: string): any[] {
  if (!bundle || typeof bundle !== "object" || !Array.isArray(bundle.entry)) return [];
  const out: any[] = [];
  for (const e of bundle.entry) {
    const r = e?.resource;
    if (r && typeof r === "object" && (!type || r.resourceType === type)) {
      out.push(r);
    }
  }
  return out;
}

/**
 * Index every entry in a FHIR Bundle by `fullUrl`, `ResourceType/id`, and `resource:<id>`
 * so plugins and `renderGenericBundle` resolve internal references consistently.
 */
export function indexBundle(bundle: any): Map<string, any> {
  const idx = new Map<string, any>();
  if (!bundle || !Array.isArray(bundle.entry)) return idx;
  for (const e of bundle.entry) {
    const r = e?.resource;
    if (!r || typeof r !== "object") continue;
    if (typeof e.fullUrl === "string" && e.fullUrl) idx.set(e.fullUrl, r);
    if (r.resourceType && r.id != null) {
      idx.set(`${r.resourceType}/${r.id}`, r);
      idx.set(`resource:${r.id}`, r);
    }
  }
  return idx;
}

/**
 * Resolve a FHIR Reference (`string` or `{ reference?, display? }`) against a Bundle index
 * and optional parent resource `contained[]` (for `#id` references).
 */
export function resolveRef(
  index: Map<string, any>,
  ref?: string | { reference?: string } | null,
  container?: any,
): any | null {
  const refStr = typeof ref === "string" ? ref : typeof ref?.reference === "string" ? ref.reference : "";
  if (!refStr) return null;
  if (refStr.startsWith("#")) {
    const cid = refStr.slice(1);
    const contained = Array.isArray(container?.contained) ? container.contained : [];
    return contained.find((c: any) => c && String(c.id ?? "") === cid) ?? null;
  }
  const direct = index.get(refStr);
  if (direct) return direct;
  const tail = refStr.replace(/^https?:\/\/[^/]+\/(?:[^/]+\/)*?([A-Z][A-Za-z]+\/[^/?#]+)$/, "$1");
  return tail !== refStr ? index.get(tail) ?? null : null;
}

/** Extract normalized `{ system, code, display }` entries from a FHIR CodeableConcept. */
export function codingsOf(cc: any): FhirCoding[] {
  if (!cc || typeof cc !== "object" || !Array.isArray(cc.coding)) return [];
  const out: FhirCoding[] = [];
  for (const c of cc.coding) {
    if (c && typeof c === "object") {
      out.push({
        system: typeof c.system === "string" ? c.system : "",
        code: typeof c.code === "string" ? c.code : "",
        display: typeof c.display === "string" ? c.display : "",
      });
    }
  }
  return out;
}

/** Extract string profile canonicals from a FHIR resource or Bundle's `meta.profile`. */
export function profilesOf(res: any): string[] {
  return Array.isArray(res?.meta?.profile)
    ? res.meta.profile.filter((p: unknown): p is string => typeof p === "string")
    : [];
}

/** Return true if a FHIR CodeableConcept contains `code` (optionally matching `systemSubstr`). */
export function hasCode(cc: any, code: string, systemSubstr?: string): boolean {
  return codingsOf(cc).some(
    (c) => c.code === code && (!systemSubstr || c.system.includes(systemSubstr)),
  );
}

/** Human-readable display label for a FHIR CodeableConcept (prefers `text`, then `coding[].display`, then `coding[].code`). */
export function ccLabel(cc: any, fallback = ""): string {
  if (!cc) return fallback;
  if (typeof cc === "string") return cc || fallback;
  if (typeof cc.text === "string" && cc.text) return cc.text;
  for (const c of codingsOf(cc)) {
    if (c.display) return c.display;
    if (c.code) return c.code;
  }
  return fallback;
}

/** Returns true when a FHIR resource carries a `codec-derived` tag in `meta.tag`. */
export function isCodecDerived(res: any): boolean {
  const tags = res?.meta?.tag;
  if (!Array.isArray(tags)) return false;
  return tags.some(
    (t: any) =>
      t?.code === "codec-derived" &&
      (!t?.system ||
        String(t.system).includes("shc2-provenance") ||
        String(t.system).includes("smarthealth.cards")),
  );
}

/** Find a FHIR extension on `obj.extension` by exact URL or URL suffix match. */
export function findExtension(obj: any, urlOrSuffix: string): any | undefined {
  const exts = obj?.extension;
  if (!Array.isArray(exts)) return undefined;
  return exts.find((e: any) => typeof e?.url === "string" && (e.url === urlOrSuffix || e.url.endsWith(urlOrSuffix)));
}

/** Extract all non-empty free-text strings from a FHIR `Annotation[]` (`resource.note`). */
export function extractNotes(res: any): string[] {
  if (!Array.isArray(res?.note)) return [];
  const out: string[] = [];
  for (const n of res.note) {
    const t = typeof n?.text === "string" ? n.text.trim() : "";
    if (t) out.push(t);
  }
  return out;
}

/** Join all `Annotation[].text` entries on a FHIR resource into a single string. */
export function joinNotes(res: any, sep = " · "): string {
  return extractNotes(res).join(sep);
}

/* ---------- Person, Contact, URL & Media Helpers ---------- */

/** Format a FHIR `Patient`, `Practitioner`, `RelatedPerson`, or `HumanName` into a clean display name. */
export function formatPersonName(res: any, fallback = ""): string {
  if (!res) return fallback;
  if (typeof res === "string") return res.trim() || fallback;
  const rawName = res.name ?? res;
  if (typeof rawName === "string") return rawName.trim() || fallback;
  const n = Array.isArray(rawName) ? rawName[0] : rawName;
  if (!n || typeof n !== "object") return fallback;
  if (typeof n.text === "string" && n.text.trim()) return n.text.trim();
  const prefix = Array.isArray(n.prefix) ? n.prefix.filter(Boolean).join(" ") : "";
  const given = Array.isArray(n.given) ? n.given.filter(Boolean).join(" ") : "";
  const family = typeof n.family === "string" ? n.family : "";
  const suffix = Array.isArray(n.suffix) ? n.suffix.filter(Boolean).join(" ") : "";
  const full = [prefix, given, family].filter(Boolean).join(" ");
  return (suffix ? `${full}${full ? ", " : ""}${suffix}` : full).trim() || fallback;
}

/** Extract the first phone number from a FHIR resource's `telecom[]`. */
export function extractPhone(res: any): string {
  if (!Array.isArray(res?.telecom)) return "";
  const tel = res.telecom.find((t: any) => t?.system === "phone" && typeof t?.value === "string" && t.value.trim());
  return tel ? tel.value.trim() : "";
}

/** Extract an NPI identifier from a FHIR `Practitioner` / `Organization`. */
export function extractNpi(res: any): string {
  if (!Array.isArray(res?.identifier)) return "";
  const npi = res.identifier.find(
    (id: any) =>
      typeof id?.value === "string" &&
      id.value.trim() &&
      (String(id?.system ?? "").includes("us-npi") || String(id?.type?.text ?? "").toUpperCase() === "NPI"),
  );
  return npi ? npi.value.trim() : "";
}

/** Sanitize a phone string into a safe `tel:` href; returns `""` if fewer than 3 dialable digits exist. */
export function safeTelHref(phone?: string): string {
  if (!phone) return "";
  const cleaned = String(phone).replace(/[^0-9+(),;*#.-]/g, "");
  const digitCount = (cleaned.match(/\d/g) ?? []).length;
  return digitCount >= 3 ? `tel:${cleaned}` : "";
}

/** Allowlist an `http:` or `https:` URL via `new URL()`, rejecting embedded credentials and unsafe schemes. */
export function safeHttpUrl(raw?: string, opts: { httpsOnly?: boolean } = {}): string {
  if (!raw || typeof raw !== "string") return "";
  const trimmed = raw.trim();
  if (!trimmed) return "";
  try {
    const u = new URL(trimmed);
    if (opts.httpsOnly ? u.protocol !== "https:" : u.protocol !== "https:" && u.protocol !== "http:") {
      return "";
    }
    if (u.username || u.password) return "";
    return u.href;
  } catch {
    return "";
  }
}

/**
 * Extract a strictly allowlisted inline `data:image/(jpeg|png|webp);base64,...` URI from `Patient.photo[0]`.
 * Returns `""` for SVG, remote URLs, malformed base64, or oversized payloads (> 500 KB base64).
 */
export function extractPatientPhotoDataUri(pat: any): string {
  const p0 = Array.isArray(pat?.photo) ? pat.photo[0] : null;
  if (!p0 || typeof p0.data !== "string" || typeof p0.contentType !== "string") return "";
  const ct = p0.contentType.toLowerCase().trim();
  const b64 = p0.data.replace(/\s+/g, "");
  if (
    (ct === "image/jpeg" || ct === "image/png" || ct === "image/webp") &&
    b64.length > 0 &&
    b64.length <= 500_000 &&
    /^[A-Za-z0-9+/=]+$/.test(b64)
  ) {
    return `data:${ct};base64,${b64}`;
  }
  return "";
}

/* ---------- Date & Age Formatting ---------- */

/** Format an ISO `YYYY-MM-DD` (or ISO datetime prefix) as `Mon D, YYYY`; returns `fallback` if missing. */
export function fmtDate(iso?: string, fallback = ""): string {
  if (iso == null) return fallback;
  if (!iso || !/^\d{4}-\d{2}-\d{2}/.test(iso)) return iso;
  const m = MONTHS[Number(iso.slice(5, 7)) - 1] ?? iso.slice(5, 7);
  return `${m} ${Number(iso.slice(8, 10))}, ${iso.slice(0, 4)}`;
}

/** Compact `Mon D` date label for chart ticks and narrow tables. */
export function fmtShortDate(iso?: string, fallback = ""): string {
  if (!iso || !/^\d{4}-\d{2}-\d{2}/.test(iso)) return iso ?? fallback;
  const m = MONTHS[Number(iso.slice(5, 7)) - 1] ?? iso.slice(5, 7);
  return `${m} ${Number(iso.slice(8, 10))}`;
}

/** Format an ISO datetime (`YYYY-MM-DDTHH:MM`) as `Mon D, YYYY HH:MM`. */
export function fmtDateTime(iso?: string, fallback = ""): string {
  if (!iso) return fallback;
  const base = fmtDate(iso, fallback);
  const tm = /T(\d{2}:\d{2})/.exec(iso);
  return tm ? `${base} ${tm[1]}` : base;
}

/** Format a start–end date span cleanly (omitting repeated year when in the same calendar year). */
export function fmtDateRange(startIso?: string, endIso?: string): string {
  if (!startIso && !endIso) return "";
  if (startIso && !endIso) return fmtDate(startIso);
  if (!startIso && endIso) return fmtDate(endIso);
  const s = startIso!.slice(0, 10);
  const e = endIso!.slice(0, 10);
  if (s === e) return fmtDate(s);
  if (/^\d{4}-\d{2}-\d{2}$/.test(s) && /^\d{4}-\d{2}-\d{2}$/.test(e) && s.slice(0, 4) === e.slice(0, 4)) {
    return `${fmtShortDate(s)} – ${fmtDate(e)}`;
  }
  return `${fmtDate(s)} – ${fmtDate(e)}`;
}

/** Format a FHIR `Period` (`{ start?, end? }`). */
export function fmtPeriod(period?: { start?: string; end?: string } | null, fallback = ""): string {
  if (!period) return fallback;
  if (period.start && period.end) return fmtDateRange(period.start, period.end);
  if (period.start) return `since ${fmtDate(period.start)}`;
  if (period.end) return `until ${fmtDate(period.end)}`;
  return fallback;
}

/** Compute whole-year calendar age from ISO `birthDate` as of `refDate` (defaulting to today). */
export function computeAge(birthDate?: string, refDate?: string): number | null {
  if (!birthDate || !/^\d{4}-\d{2}-\d{2}/.test(birthDate)) return null;
  const by = Number(birthDate.slice(0, 4));
  const bm = Number(birthDate.slice(5, 7));
  const bd = Number(birthDate.slice(8, 10));
  let ry: number;
  let rm: number;
  let rd: number;
  if (refDate && /^\d{4}-\d{2}-\d{2}/.test(refDate)) {
    ry = Number(refDate.slice(0, 4));
    rm = Number(refDate.slice(5, 7));
    rd = Number(refDate.slice(8, 10));
  } else {
    const now = new Date();
    ry = now.getUTCFullYear();
    rm = now.getUTCMonth() + 1;
    rd = now.getUTCDate();
  }
  let age = ry - by;
  if (rm < bm || (rm === bm && rd < bd)) age -= 1;
  return age >= 0 && age <= 130 ? age : null;
}

/* ---------- FHIR Observation Value Helpers ---------- */

/** Format a FHIR `Quantity` (with optional `comparator` and `unit`/`code`). */
export function formatQuantity(q: any): string {
  if (!q || typeof q !== "object") return "";
  const comp = typeof q.comparator === "string" ? q.comparator : "";
  const val = q.value != null ? String(q.value) : "";
  const unit = typeof q.unit === "string" && q.unit ? q.unit : typeof q.code === "string" ? q.code : "";
  return `${comp}${val}${val && unit ? " " : ""}${unit}`.trim();
}

/** Format any FHIR `Observation` (or `Observation.component`) value into human-readable text. */
export function formatObsValue(obs: any): string {
  if (!obs || typeof obs !== "object") return "";
  if (obs.valueQuantity) return formatQuantity(obs.valueQuantity);
  if (obs.valueCodeableConcept) return ccLabel(obs.valueCodeableConcept);
  if (typeof obs.valueBoolean === "boolean") return obs.valueBoolean ? "Yes" : "No";
  if (typeof obs.valueString === "string" && obs.valueString) return obs.valueString;
  if (typeof obs.valueInteger === "number") return String(obs.valueInteger);
  if (typeof obs.valueDateTime === "string" && obs.valueDateTime) return fmtDateTime(obs.valueDateTime);
  if (obs.valueRange) {
    const lo = formatQuantity(obs.valueRange.low);
    const hi = formatQuantity(obs.valueRange.high);
    if (lo || hi) return `${lo || "—"} – ${hi || "—"}`;
  }
  if (obs.valueSampledData) {
    const sd = obs.valueSampledData;
    const pts = typeof sd.data === "string" ? sd.data.trim().split(/\s+/).filter(Boolean).length : 0;
    const period = isFiniteNum(sd.period) ? `${Math.round(1000 / sd.period)} Hz` : "";
    return ["Sampled waveform", pts ? `${fmtInt(pts)} samples` : "", period].filter(Boolean).join(" · ");
  }
  if (Array.isArray(obs.component) && obs.component.length) {
    return obs.component
      .map((c: any) => {
        const lbl = ccLabel(c?.code);
        const val = formatObsValue(c);
        return lbl && val ? `${lbl}: ${val}` : val || lbl;
      })
      .filter(Boolean)
      .join("; ");
  }
  if (obs.dataAbsentReason) return ccLabel(obs.dataAbsentReason);
  return "";
}

/** Find a numeric `valueQuantity` inside `obs.component[]` matching any code in `codes`. */
export function findComponentQuantity(
  obs: any,
  codes: string | readonly string[],
): { value: number; unit: string; code: string } | null {
  if (!Array.isArray(obs?.component)) return null;
  const set = typeof codes === "string" ? [codes] : codes;
  for (const c of obs.component) {
    if (set.some((code) => hasCode(c?.code, code)) && isFiniteNum(c?.valueQuantity?.value)) {
      return {
        value: c.valueQuantity.value,
        unit: String(c.valueQuantity.unit ?? c.valueQuantity.code ?? ""),
        code: String(c.valueQuantity.code ?? c.valueQuantity.unit ?? ""),
      };
    }
  }
  return null;
}

/** Find a `valueCodeableConcept` display label inside `obs.component[]` matching any code in `codes`. */
export function findComponentConcept(obs: any, codes: string | readonly string[]): string {
  if (!Array.isArray(obs?.component)) return "";
  const set = typeof codes === "string" ? [codes] : codes;
  for (const c of obs.component) {
    if (set.some((code) => hasCode(c?.code, code))) {
      return ccLabel(c?.valueCodeableConcept) || (typeof c?.valueString === "string" ? c.valueString : "");
    }
  }
  return "";
}

/* ---------- Shared Viewer Chrome Helpers ---------- */

/** Uniform `"QR card size"` KPI tile used across all clinical plugins and the universal FHIR view. */
export function qrCardKpiTile(ctx: {
  cardBytes?: number;
  bundleBytes: number;
  qrVersion: number | null;
}): string {
  if (ctx.cardBytes == null) return "";
  const ratio = ctx.cardBytes > 0 ? Math.round(ctx.bundleBytes / ctx.cardBytes) : null;
  const qrText = ctx.qrVersion != null ? `Version ${ctx.qrVersion}-L` : "Link form";
  const detail = [qrText, ratio && ratio > 1 ? `${fmtInt(ratio)}× smaller` : ""].filter(Boolean).join(" · ");
  return `<div class="kpi-tile kpi-accent"><span class="k">QR card size</span><span class="v">${fmtInt(ctx.cardBytes)} B</span><span class="d">${esc(detail)}</span></div>`;
}

/** Uniform `<header class="top">` builder for clinical views and the universal FHIR inspector. */
export function renderRecordHeader(opts: {
  tags: string[];
  title: string;
  subtitleHtml?: string;
  meta: string;
}): string {
  const tagsHtml = opts.tags.length
    ? `<p class="codec-head-tags">${opts.tags.map((t) => `<span class="tag">${esc(t)}</span>`).join("")}</p>\n`
    : "";
  const sub = opts.subtitleHtml ? `${opts.subtitleHtml}\n` : "";
  return `<header class="top">
${tagsHtml}<h1 tabindex="-1">${esc(opts.title)}</h1>
${sub}<p class="meta">${esc(opts.meta)}</p>
</header>`;
}

/* ---------- Plugin CSS Mounting ---------- */

/**
 * Mount a plugin's scoped CSS once into `document.head` via `<style data-plugin-id="...">`.
 * Returns `true` when CSS is mounted in `document.head` (freshly or already present),
 * or `false` when `plugin.css` is empty or `document.head` is unavailable (SSR / Bun tests).
 */
export function mountPluginCss(plugin: PluginCssSource): boolean {
  if (!plugin.css) return false;
  if (typeof document === "undefined" || !document?.head) return false;
  const existing = document.head.querySelector(`style[data-plugin-id="${plugin.id}"]`);
  if (existing) return true;
  const style = document.createElement("style");
  style.setAttribute("data-plugin-id", plugin.id);
  style.textContent = plugin.css;
  document.head.appendChild(style);
  return true;
}

/**
 * Resolve CSS output for a plugin render:
 * - In a browser DOM (`document.head` exists): mounts CSS once into `<head>` and returns `""`
 *   so `<style>` is never re-injected inside `<main>` on repeated renders.
 * - In SSR / Bun tests (`document` undefined): returns `<style data-plugin-id="...">...</style>\n`.
 */
export function pluginCssFor(plugin: PluginCssSource): string {
  if (!plugin.css) return "";
  if (mountPluginCss(plugin)) return "";
  return `<style data-plugin-id="${esc(plugin.id)}">\n${plugin.css}\n</style>\n`;
}
