/**
 * web/core/viewer/fhir-inspect/test-utils.ts — Shared test helpers for the inspector:
 * corpus loading and the "nothing hidden" conservation check.
 *
 * Test-only (uses node:fs); never imported by runtime code.
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { BINARY_SUMMARY_CHARS } from "./datatypes.ts";
import { detailFor, inspectBundle, type InspectorModel } from "./index.ts";
import type { ResourceDetail } from "./types.ts";

export const REPO_ROOT = join(import.meta.dir, "../../../..");

function listJson(dir: string): string[] {
  let out: string[] = [];
  let names: string[];
  try {
    names = readdirSync(dir).sort();
  } catch {
    return out;
  }
  for (const n of names) {
    const p = join(dir, n);
    if (statSync(p).isDirectory()) out = out.concat(listJson(p));
    else if (n.endsWith(".json")) out.push(p);
  }
  return out;
}

export interface CorpusBundle {
  file: string;
  bundle: any;
}

/** Every example / fixture / demo Bundle in the repo (examples, positive+negative fixtures, web/site demos). */
export function loadCorpus(): CorpusBundle[] {
  const files: string[] = [];
  for (const codec of readdirSync(join(REPO_ROOT, "codecs")).sort()) {
    files.push(...listJson(join(REPO_ROOT, "codecs", codec, "examples")));
    files.push(...listJson(join(REPO_ROOT, "codecs", codec, "profiles", "fixtures")));
  }
  files.push(...listJson(join(REPO_ROOT, "web", "site")).filter((f) => /demo-.*bundle\.json$/.test(f)));
  const out: CorpusBundle[] = [];
  for (const f of files) {
    let j: any;
    try {
      j = JSON.parse(readFileSync(f, "utf8"));
    } catch {
      continue;
    }
    const bundle = j?.resourceType === "Bundle" ? j : j?.bundle ?? j?.input;
    if (bundle?.resourceType === "Bundle" && Array.isArray(bundle.entry)) {
      out.push({ file: relative(REPO_ROOT, f), bundle });
    }
  }
  return out;
}

// Additional inspector unit cases for fields that the published examples do
// not exercise. Kept outside loadCorpus() and the measured sample sets.
function syntheticResources(): CorpusBundle {
  const subject = { reference: "Patient/p" };
  const observations = [1, 2, 3, 4].map((n) => ({
    resourceType: "Observation", id: "s" + n, status: "final",
    subject, code: { text: "Reading " + n }, valueInteger: n,
  }));
  const resources = [
    { resourceType: "Patient", id: "p", name: [{ text: "Alex" }] },
    { resourceType: "Group", id: "g", type: "person", actual: true, name: "Clinic attendees", member: [{ entity: subject }] },
    { resourceType: "FamilyMemberHistory", id: "fh", status: "partial", patient: subject, relationship: { text: "Sibling" } },
    { resourceType: "ServiceRequest", id: "sr", status: "active", intent: "order", doNotPerform: true, subject, code: { text: "Duplicate test" } },
    { resourceType: "Device", id: "meter", type: { text: "Meter" },
      property: [{ type: { text: "Resolution" }, valueCode: [{ text: "Standard" }] }] },
    { resourceType: "DeviceUseStatement", id: "use", status: "active", subject, device: { reference: "Device/meter" } },
    ...observations,
    { resourceType: "DiagnosticReport", id: "report", status: "final", subject, code: { text: "Reading summary" },
      conclusion: "Four readings recorded.", result: observations.map((o) => ({ reference: "Observation/" + o.id })) },
  ];
  const entry = resources.map((resource) => ({
    resource, fullUrl: "https://example.org/" + resource.resourceType + "/" + resource.id,
  }));
  return { file: "synthetic-inspector", bundle: { resourceType: "Bundle", type: "collection", entry } };
}

/** All resources of the given types across the corpus, with their model + key. */
export function corpusResources(types: readonly string[]): { file: string; model: InspectorModel; key: string; resource: any }[] {
  const want = new Set(types);
  const out: { file: string; model: InspectorModel; key: string; resource: any }[] = [];
  for (const { file, bundle } of [...loadCorpus(), syntheticResources()]) {
    const model = inspectBundle(bundle);
    for (const e of model.index.entries) {
      if (want.has(String(e.resource?.resourceType))) out.push({ file, model, key: e.key, resource: e.resource });
    }
  }
  return out;
}

function vmTokens(detail: ResourceDetail): string[] {
  const tokens: string[] = [];
  const walk = (v: any) => {
    if (v == null) return;
    if (typeof v === "string") tokens.push(v);
    else if (typeof v === "number" || typeof v === "boolean") tokens.push(String(v));
    else if (Array.isArray(v)) v.forEach(walk);
    else if (typeof v === "object") for (const k of Object.keys(v)) walk(v[k]);
  };
  walk(detail);
  return tokens;
}

/**
 * Conservation check: every leaf primitive of `resource` must appear in the detail VM (exact
 * token or substring of a token). Binary payloads (`data` strings longer than
 * BINARY_SUMMARY_CHARS) are exempt: they are summarised as size + type and remain available
 * verbatim in the JSON viewer. Returns the list of missing leaves as "path = value".
 */
export function hiddenLeaves(resource: any, detail: ResourceDetail): string[] {
  const tokens = vmTokens(detail);
  const exact = new Set(tokens);
  const missing: string[] = [];
  const walk = (v: any, path: string, key: string) => {
    if (v == null) return;
    if (Array.isArray(v)) {
      v.forEach((x, i) => walk(x, `${path}[${i}]`, key));
      return;
    }
    if (typeof v === "object") {
      for (const k of Object.keys(v)) walk(v[k], path ? `${path}.${k}` : k, k);
      return;
    }
    if (path === "resourceType") return;
    if (key === "data" && typeof v === "string" && v.length > BINARY_SUMMARY_CHARS) return;
    const s = String(v);
    if (s === "" || exact.has(s)) return;
    if (typeof v === "string" && tokens.some((t) => t.includes(s))) return;
    missing.push(`${path} = ${s.length > 80 ? `${s.slice(0, 77)}…` : s}`);
  };
  walk(resource, "", "");
  return missing;
}

/** Convenience for template tests: build the detail of `key` and return hidden leaves. */
export function hiddenLeavesFor(model: InspectorModel, key: string): string[] {
  const entry = model.index.get(key);
  const detail = detailFor(model, key);
  if (!entry || !detail) return [`(no entry ${key})`];
  return hiddenLeaves(entry.resource, detail);
}
