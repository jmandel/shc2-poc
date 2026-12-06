/**
 * shared.ts — Shared pure FHIR R4 extraction, formatting, escaping, and plugin CSS helpers
 * used across all domain clinical visualization plugins and the plugin registry.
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

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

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

/** Format an ISO `YYYY-MM-DD` (or ISO datetime prefix) as `Mon D, YYYY`; returns `fallback` if missing. */
export function fmtDate(iso?: string, fallback = ""): string {
  if (iso == null) return fallback;
  if (!iso || !/^\d{4}-\d{2}-\d{2}/.test(iso)) return iso;
  const m = MONTHS[Number(iso.slice(5, 7)) - 1] ?? iso.slice(5, 7);
  return `${m} ${Number(iso.slice(8, 10))}, ${iso.slice(0, 4)}`;
}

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
