/**
 * web/core/viewer/alias-keys.ts — Catalog-agnostic root deep-link alias key utilities.
 *
 * Kept separate from `data.ts` (which statically imports generated `viewer-data.json`)
 * so build-time SSR pages like `HomePage.tsx` can share the exact same normalization,
 * collision guard, and redirect-script builder even on a clean checkout before
 * `generateSiteData()` writes `web/generated/viewer-data.json`.
 */

/** All element IDs present on the homepage (`/`) that must never be hijacked by root alias redirects. */
export const HOMEPAGE_SECTION_IDS = [
  "main",
  "doors",
  "four-ideas",
  "how-it-works",
  "idea-codecs",
  "idea-hybrid",
  "idea-trust",
  "pipe-arrow",
  "plot-cap",
  "results",
  "results-cap",
  "status",
] as const;

export const VISION_RX_ALIAS = "vision-rx";
export const DEMO_NAMESPACES = ["demo", "trust"] as const;

export interface RootRedirectAliasInput {
  cycleLogSamples: readonly string[];
  genericSamples: readonly string[];
  extensions: readonly { name: string; samples: readonly { name: string }[] }[];
  demoIds: readonly string[];
}

/** Normalize a raw URL fragment or alias string for deterministic lookup. */
export function normalizeAliasKey(raw: string): string {
  return raw
    .trim()
    .replace(/^#+/, "")
    .replace(/^\/+/, "")
    .replace(/\/+$/, "")
    .toLowerCase();
}

/**
 * Compute the sorted, deduplicated list of valid top-level (first path segment)
 * root redirect aliases: codec names, `demo`/`trust` namespaces, `vision-rx`,
 * and every unambiguous bare sample/record name across the catalog.
 */
export function collectRootRedirectAliases(input: RootRedirectAliasInput): string[] {
  const topLevel = new Set<string>(["cycle-log", "fhir-generic", ...DEMO_NAMESPACES]);
  const bareTargets = new Map<string, Set<string>>();

  const trackBare = (bareName: string, canonicalKey: string) => {
    const k = normalizeAliasKey(bareName);
    if (!k || k.includes("/")) return;
    let set = bareTargets.get(k);
    if (!set) {
      set = new Set();
      bareTargets.set(k, set);
    }
    set.add(canonicalKey.toLowerCase());
  };

  for (const name of input.cycleLogSamples) {
    trackBare(name, `cycle-log/${name}`);
  }
  for (const name of input.genericSamples) {
    trackBare(name, `fhir-generic/${name}`);
  }
  for (const ext of input.extensions) {
    const extKey = normalizeAliasKey(ext.name);
    if (extKey) topLevel.add(extKey);
    for (const s of ext.samples) {
      trackBare(s.name, `${ext.name}/${s.name}`);
      if (extKey === "eye-exam" && normalizeAliasKey(s.name) === "glasses-and-contacts-rx") {
        topLevel.add(VISION_RX_ALIAS);
      }
    }
  }
  for (const id of input.demoIds) {
    const norm = normalizeAliasKey(id);
    if (!norm) continue;
    const parts = norm.split("/");
    const slug = parts.length > 1 ? parts.slice(1).join("/") : norm;
    trackBare(slug, norm);
  }

  for (const [bare, targets] of bareTargets) {
    if (targets.size === 1) {
      topLevel.add(bare);
    }
  }

  return [...topLevel].sort();
}

/**
 * Build the inline pre-paint `<script>` placed in `/` `<head>` that redirects
 * `#shc2:/...`, legacy `#sample=...`, and known root codec/record aliases to `view/<hash>`
 * while leaving homepage section anchors (`#how-it-works`, `#doors`, etc.) untouched.
 */
export function buildRootRedirectScript(aliases: readonly string[]): string {
  const safeAliases = aliases.filter((a) => /^[a-z0-9_-]+$/.test(a));
  const packed = safeAliases.join(" ");
  return (
    `(function(){var h=location.hash;if(!h||h.length<2)return;` +
    `if(/^#(shc2(:|%3A)|sample=)/i.test(h)){location.replace("view/"+h);return;}` +
    `var s=h.slice(1).replace(/^\\/+/,"").split("/")[0];` +
    `try{s=decodeURIComponent(s);}catch(e){}` +
    `if(new Set("${packed}".split(" ")).has(s.toLowerCase()))location.replace("view/"+h);})();`
  );
}
