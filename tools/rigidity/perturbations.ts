// Catalogue of real-world FHIR variations ("perturbations").
//
// Each perturbation is a pure function Bundle -> Bundle (or Bundle -> JSON text, for variations
// that live below the JSON data model, such as number spelling). It returns null when it does not
// apply to a Bundle (nothing to change). Where the variation adds information, `control` adds the
// same information in the form or position the codec expects, so `test - control` isolates the
// cost of the codec's structural assumption rather than the cost of the extra content. Without a
// control, the comparison is against the unperturbed sample; `addsContent` then says whether that
// difference includes new information.

import {
  clone, codeableConcepts, DATE_RE, DATETIME_RE, hashSeed, isObj, makeResolver, mapStrings,
  referenceObjects, reorderEntries, resources, rewriteAddressing, rng, shiftToOffset, uuid, walk,
  type Json,
} from "./fhir-walk.ts";

export interface Ctx {
  /** Seeded per (sample, perturbation, variant): deterministic across runs. */
  r: () => number;
}

export type Apply = (b: Json, ctx: Ctx) => Json | string | null;

export interface Perturbation {
  name: string;
  group: string;
  /** The real-world practice this models. */
  description: string;
  apply: Apply;
  /** Same added information in the expected form/position. */
  control?: Apply;
  /** True when the test variant carries information the sample did not (relevant without a control). */
  addsContent: boolean;
  /** `apply` returns JSON text whose spelling matters; only measured with prepare verbatim. */
  text?: boolean;
}

export function ctxFor(sample: string, pert: string, variant: string, seed: number): Ctx {
  return { r: rng(hashSeed(seed, sample, pert, variant)) };
}

/* ------------------------------------------------------------------ */
/* helpers                                                             */
/* ------------------------------------------------------------------ */

/** Runs `fn` on a clone; returns null when it reports no change. */
function edit(b: Json, fn: (b: Json) => boolean | void): Json | null {
  const out = clone(b);
  const changed = fn(out);
  if (changed === false) return null;
  return JSON.stringify(out) === JSON.stringify(b) ? null : out;
}

const LOCAL_SYSTEM = "urn:oid:2.16.840.1.113883.3.9999";
const localCoding = (c: Json) => ({ system: LOCAL_SYSTEM, code: `L-${c?.code ?? "x"}` });

function eachCC(b: Json, fn: (cc: Json) => void): boolean {
  const ccs = codeableConcepts(b);
  ccs.forEach(fn);
  return ccs.length > 0;
}

/** Arrays named `key` with at least `min` elements, anywhere in the resources. */
function arraysNamed(b: Json, key: string, min: number): Json[][] {
  const out: Json[][] = [];
  for (const e of b.entry ?? []) {
    walk(e.resource, (o) => {
      if (Array.isArray(o[key]) && o[key].length >= min) out.push(o[key]);
    });
  }
  return out;
}

function reverseArrays(key: string): Apply {
  return (b) => edit(b, (x) => {
    const arrs = arraysNamed(x, key, 2);
    arrs.forEach((a) => a.reverse());
    return arrs.length > 0;
  });
}

/** Adds one extra element to every existing non-empty `key` array, first or last. */
function extraElement(key: string, make: (r: () => number, sibling: Json) => Json, first: boolean): Apply {
  return (b, { r }) => edit(b, (x) => {
    const arrs = arraysNamed(x, key, 1);
    for (const a of arrs) {
      const el = make(r, a[0]);
      if (first) a.unshift(el);
      else a.push(el);
    }
    return arrs.length > 0;
  });
}

const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const digits = (r: () => number, n: number) => Array.from({ length: n }, () => Math.floor(r() * 10)).join("");

const EXTRA: Record<string, (r: () => number, sibling: Json) => Json> = {
  identifier: (r) => ({ system: "urn:oid:1.2.840.114350.1.13.0.1.7.5.737384.14", value: `E${digits(r, 7)}` }),
  telecom: () => ({ system: "email", value: "patient@example.org", use: "home" }),
  name: () => ({ use: "nickname", given: ["Sam"] }),
  address: () => ({ use: "old", line: ["12 Old Mill Rd"], city: "Springfield", state: "IL", postalCode: "62701" }),
  category: () => ({ coding: [{ system: LOCAL_SYSTEM, code: "L-CAT" }], text: "Local category" }),
  performer: () => ({ display: "Clinic front desk" }),
  note: () => ({ text: "Reviewed with patient." }),
  extension: () => ({ url: "https://ehr.example/fhir/StructureDefinition/source-system", valueString: "EHR-A" }),
};

const UNKNOWN_EXT = { url: "https://ehr.example/fhir/StructureDefinition/source-system", valueString: "EHR-A" };

function addExtension(first: boolean, member = "extension"): Apply {
  return (b) => edit(b, (x) => {
    for (const res of resources(x, false)) {
      const arr: Json[] = Array.isArray(res[member]) ? res[member] : (res[member] = []);
      if (first) arr.unshift(clone(UNKNOWN_EXT));
      else arr.push(clone(UNKNOWN_EXT));
    }
  });
}

const SYSTEM_OID: Record<string, string> = {
  "http://snomed.info/sct": "urn:oid:2.16.840.1.113883.6.96",
  "http://loinc.org": "urn:oid:2.16.840.1.113883.6.1",
  "http://www.nlm.nih.gov/research/umls/rxnorm": "urn:oid:2.16.840.1.113883.6.88",
  "http://hl7.org/fhir/sid/cvx": "urn:oid:2.16.840.1.113883.12.292",
  "http://hl7.org/fhir/sid/icd-10-cm": "urn:oid:2.16.840.1.113883.6.90",
  "http://unitsofmeasure.org": "urn:oid:2.16.840.1.113883.6.8",
};

const CODING_VERSION: Record<string, string> = {
  "http://snomed.info/sct": "http://snomed.info/sct/731000124108/version/20240301",
  "http://loinc.org": "2.77",
  "http://www.nlm.nih.gov/research/umls/rxnorm": "03042024",
  "http://hl7.org/fhir/sid/icd-10-cm": "2024",
};

/** dateTime-typed members that commonly carry a date only. (Not Patient.birthDate: that is `date`.) */
const DATETIME_KEYS = new Set([
  "effectiveDateTime", "onsetDateTime", "abatementDateTime", "occurrenceDateTime", "recordedDate",
  "authoredOn", "start", "end", "dateAsserted", "performedDateTime", "date", "issued", "timestamp",
]);

const NUM = "@@rigidity-num@@";
/** JSON text with selected numbers spelled differently (lexemes not representable in JS numbers). */
function respellNumbers(b: Json, pick: (key: string, parent: Json) => boolean, spell: (n: number) => string | undefined): string | null {
  const x = clone(b);
  let changed = false;
  walk(x, (o) => {
    for (const [k, v] of Object.entries(o)) {
      if (typeof v === "number" && pick(k, o)) {
        const s = spell(v);
        if (s !== undefined && s !== JSON.stringify(v)) {
          o[k] = NUM + s;
          changed = true;
        }
      }
    }
  });
  if (!changed) return null;
  return JSON.stringify(x).replace(/"@@rigidity-num@@([^"]*)"/g, "$1");
}
const isQuantityValue = (k: string, o: Json) => k === "value" && ("unit" in o || "code" in o || "system" in o || "comparator" in o);

function narrativeFor(res: Json): string {
  const cc = res.code ?? res.vaccineCode ?? res.medicationCodeableConcept ?? res.type;
  const what = cc?.text ?? cc?.coding?.[0]?.display ?? (Array.isArray(res.name) ? res.name[0]?.family ?? res.name[0]?.text : res.name) ?? res.status ?? "";
  const esc = String(what).replace(/&/g, "&amp;").replace(/</g, "&lt;");
  return `<div xmlns="http://www.w3.org/1999/xhtml"><p><b>${res.resourceType}</b>: ${esc}</p></div>`;
}

function addNarrative(status: string): Apply {
  return (b) => edit(b, (x) => {
    for (const res of resources(x, false)) if (!res.text) res.text = { status, div: narrativeFor(res) };
  });
}

/** Contained types: resources an EHR export often inlines into their single referrer. */
const CONTAINABLE = new Set(["Practitioner", "PractitionerRole", "Organization", "Medication", "Location", "Device", "Specimen", "Substance"]);

function containSingleUse(b: Json): Json | null {
  const resolve = makeResolver(b);
  const entries: Json[] = b.entry ?? [];
  const referrers = new Map<number, Set<number>>();
  entries.forEach((e, i) => {
    for (const ref of referenceObjects(e.resource)) {
      const t = resolve(ref.reference);
      if (t !== undefined && t !== i) {
        if (!referrers.has(t)) referrers.set(t, new Set());
        referrers.get(t)!.add(i);
      }
    }
  });
  // Composition.section.entry references must stay resolvable to entries: never contain those.
  const moves = new Map<number, number>();
  entries.forEach((e, i) => {
    const rs = referrers.get(i);
    if (!CONTAINABLE.has(e.resource?.resourceType) || !rs || rs.size !== 1) return;
    const host = [...rs][0]!;
    if (entries[host]?.resource?.resourceType === "Composition") return;
    if (moves.has(host)) return; // keep one level: a moved resource is never a host
    moves.set(i, host);
  });
  for (const t of [...moves.keys()]) if ([...moves.values()].includes(t)) moves.delete(t);
  if (moves.size === 0) return null;
  const x = clone(b);
  let k = 0;
  for (const [t, host] of moves) {
    const cid = `c${k++}`;
    const res = clone(x.entry[t].resource);
    res.id = cid;
    const h = x.entry[host].resource;
    (h.contained ??= []).push(res);
    for (const ref of referenceObjects(h)) if (resolve(ref.reference) === t) ref.reference = `#${cid}`;
  }
  const keep = entries.map((_, i) => i).filter((i) => !moves.has(i));
  return reorderEntries(x, keep);
}

function moveToEnd(b: Json, pred: (res: Json) => boolean): Json | null {
  const n = (b.entry ?? []).length;
  const idx = (b.entry ?? []).findIndex((e: Json) => pred(e.resource));
  if (idx < 0 || idx === n - 1) return null;
  const order = [...Array(n).keys()].filter((i) => i !== idx);
  order.push(idx);
  return reorderEntries(b, order);
}

/** Document Bundles keep the Composition first (FHIR rule); other entries move. */
function headLocked(b: Json): number {
  return b.type === "document" && b.entry?.[0]?.resource?.resourceType === "Composition" ? 1 : 0;
}

function shuffle<T>(a: T[], r: () => number): T[] {
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(r() * (i + 1));
    [a[i], a[j]] = [a[j]!, a[i]!];
  }
  return a;
}

/** Gives every entry resource a fresh id, carrying Type/id-style fullUrls and references along. */
function replaceIds(b: Json, make: () => string): Json | null {
  // This intervention changes IDs independently of addresses.
  if (b.entry?.some((e: Json) => e.fullUrl?.startsWith("resource:"))) return null;
  return edit(b, (x) => {
    const old: (string | undefined)[] = (b.entry ?? []).map((e: Json) => e.resource?.id);
    const fresh = old.map(() => make());
    const resolve = makeResolver(b);
    const swap = (s: string, i: number) => (old[i] && !/^(resource:|urn:uuid:|#)/.test(s) ? s.replace(new RegExp(`${esc(old[i]!)}$`), fresh[i]!) : s);
    for (const ref of referenceObjects(x)) {
      const i = resolve(ref.reference);
      if (i !== undefined) ref.reference = swap(ref.reference, i);
    }
    x.entry.forEach((e: Json, i: number) => {
      if (typeof e.fullUrl === "string") e.fullUrl = swap(e.fullUrl, i);
      if (isObj(e.resource)) e.resource.id = fresh[i];
    });
  });
}

const SAMPLE_SIGNATURE_DATA = "MEUCIQ" + "Dk".repeat(60) + "AiEA" + "x9".repeat(20) + "==";

/* ------------------------------------------------------------------ */
/* catalogue                                                           */
/* ------------------------------------------------------------------ */

export const PERTURBATIONS: Perturbation[] = [
  /* ---- codings ---- */
  {
    name: "coding-local-first", group: "coding", addsContent: true,
    description: "EHR puts its local code before the standard code in every CodeableConcept (Epic/Cerner exports)",
    apply: (b) => edit(b, (x) => eachCC(x, (cc) => cc.coding.unshift(localCoding(cc.coding[0])))),
    control: (b) => edit(b, (x) => eachCC(x, (cc) => cc.coding.push(localCoding(cc.coding[0])))),
  },
  {
    name: "coding-local-last", group: "coding", addsContent: true,
    description: "Local code appended after the standard code (content cost of a local code)",
    apply: (b) => edit(b, (x) => eachCC(x, (cc) => cc.coding.push(localCoding(cc.coding[0])))),
  },
  {
    name: "coding-duplicate", group: "coding", addsContent: false,
    description: "The same Coding repeated twice (seen in CCDA-converted and merged records); redundant, so no new information",
    apply: (b) => edit(b, (x) => eachCC(x, (cc) => cc.coding.push(clone(cc.coding[0])))),
  },
  {
    name: "coding-reversed", group: "coding", addsContent: false,
    description: "Multi-coding concepts listed in the opposite order",
    apply: reverseArrays("coding"),
  },
  {
    name: "display-uppercase", group: "coding", addsContent: false,
    description: "Coding.display in upper case instead of the vocabulary's preferred-term casing (legacy systems)",
    apply: (b) => edit(b, (x) => eachCC(x, (cc) => cc.coding.forEach((c: Json) => { if (typeof c.display === "string") c.display = c.display.toUpperCase(); }))),
  },
  {
    name: "display-lowercase", group: "coding", addsContent: false,
    description: "Coding.display in lower case",
    apply: (b) => edit(b, (x) => eachCC(x, (cc) => cc.coding.forEach((c: Json) => { if (typeof c.display === "string") c.display = c.display.toLowerCase(); }))),
  },
  {
    name: "display-synonym", group: "coding", addsContent: true,
    description: "Coding.display is a synonym/FSN-style term rather than the preferred term (\"X (finding)\")",
    apply: (b) => edit(b, (x) => eachCC(x, (cc) => cc.coding.forEach((c: Json) => { if (typeof c.display === "string") c.display = `${c.display} (finding)`; }))),
  },
  {
    name: "display-absent", group: "coding", addsContent: false,
    description: "Coding.display omitted (common in lab interfaces); removes content",
    apply: (b) => edit(b, (x) => eachCC(x, (cc) => cc.coding.forEach((c: Json) => { delete c.display; }))),
  },
  {
    name: "display-added", group: "coding", addsContent: true,
    description: "Coding.display filled with the code where the sample had none (systems that always send display)",
    apply: (b) => edit(b, (x) => eachCC(x, (cc) => cc.coding.forEach((c: Json) => { if (c.display === undefined && typeof c.code === "string") c.display = `Code ${c.code}`; }))),
  },
  {
    name: "cc-text-from-display", group: "coding", addsContent: false,
    description: "CodeableConcept.text set equal to the first coding's display (Epic and Cerner usually send text); derivable, so no new information",
    apply: (b) => edit(b, (x) => eachCC(x, (cc) => { const d = cc.coding.find((c: Json) => typeof c.display === "string")?.display; if (d && cc.text === undefined) cc.text = d; })),
  },
  {
    name: "cc-text-absent", group: "coding", addsContent: false,
    description: "CodeableConcept.text dropped; removes content",
    apply: (b) => edit(b, (x) => eachCC(x, (cc) => { delete cc.text; })),
  },
  {
    name: "coding-version", group: "coding", addsContent: true,
    description: "Coding.version on SNOMED/LOINC/RxNorm/ICD codings (terminology-server-backed exports)",
    apply: (b) => edit(b, (x) => eachCC(x, (cc) => cc.coding.forEach((c: Json) => { const v = CODING_VERSION[c.system]; if (v) c.version = v; }))),
  },
  {
    name: "coding-userSelected", group: "coding", addsContent: true,
    description: "Coding.userSelected=true on the first coding (clinician-picked term)",
    apply: (b) => edit(b, (x) => eachCC(x, (cc) => { cc.coding[0].userSelected = true; })),
  },
  {
    name: "coding-system-oid", group: "coding", addsContent: false,
    description: "Standard code systems written as urn:oid (CCDA-to-FHIR converters)",
    apply: (b) => edit(b, (x) => walk(x, (o) => { if (typeof o.system === "string" && SYSTEM_OID[o.system]) o.system = SYSTEM_OID[o.system]; })),
  },

  /* ---- array order ---- */
  ...["identifier", "name", "telecom", "address", "component", "extension", "category", "performer", "note", "section", "entry"].map(
    (key): Perturbation => ({
      name: `reverse-${key}`, group: "array-order", addsContent: false,
      description: key === "entry"
        ? "Composition.section.entry references listed in the opposite order"
        : `Every ${key} array with 2+ elements in the opposite order`,
      apply: key === "entry"
        ? (b) => edit(b, (x) => { let n = 0; for (const res of resources(x, false)) if (res.resourceType === "Composition") walk(res, (o) => { if (Array.isArray(o.entry) && o.entry.length > 1) { o.entry.reverse(); n++; } }); return n > 0; })
        : reverseArrays(key),
    }),
  ),
  ...Object.keys(EXTRA).map(
    (key): Perturbation => ({
      name: `extra-${key}-first`, group: "array-order", addsContent: true,
      description: `A second ${key} element (as real exports carry) placed first rather than last`,
      apply: extraElement(key, EXTRA[key]!, true),
      control: extraElement(key, EXTRA[key]!, false),
    }),
  ),

  /* ---- entry order ---- */
  {
    name: "entries-reversed", group: "entry-order", addsContent: false,
    description: "Bundle entries in the opposite order (Composition kept first in documents)",
    apply: (b) => { const n = b.entry?.length ?? 0; const h = headLocked(b); if (n - h < 2) return null; return reorderEntries(b, [...[...Array(h).keys()], ...[...Array(n).keys()].slice(h).reverse()]); },
  },
  {
    name: "entries-shuffled", group: "entry-order", addsContent: true,
    description: "Bundle entries in a seeded random order (server search results; Composition kept first in documents); a lossless codec must carry the order: log2(n!) bits",
    apply: (b, { r }) => { const n = b.entry?.length ?? 0; const h = headLocked(b); if (n - h < 2) return null; return reorderEntries(b, [...[...Array(h).keys()], ...shuffle([...Array(n).keys()].slice(h), r)]); },
  },
  {
    name: "patient-last", group: "entry-order", addsContent: false,
    description: "Patient entry moved to the end of the Bundle",
    apply: (b) => moveToEnd(b, (res) => res?.resourceType === "Patient"),
  },
  {
    name: "patient-first", group: "entry-order", addsContent: false,
    description: "Patient entry moved to the very front, ahead of a document's Composition (common non-conformant export)",
    apply: (b) => { const idx = (b.entry ?? []).findIndex((e: Json) => e.resource?.resourceType === "Patient"); if (idx <= 0) return null; const n = b.entry.length; return reorderEntries(b, [idx, ...[...Array(n).keys()].filter((i) => i !== idx)]); },
  },

  /* ---- references / fullUrls ---- */
  {
    name: "refs-urn-uuid", group: "references", addsContent: true,
    description: "urn:uuid fullUrls with matching references (IPS / document Bundles); verbatim must carry ~122 random bits per UUID, compact rewrites them",
    apply: (b, { r }) => { const ids = (b.entry ?? []).map(() => `urn:uuid:${uuid(r)}`); return rewriteAddressing(b, (i) => ids[i], (i) => ids[i]!); },
  },
  {
    name: "refs-absolute", group: "references", addsContent: false,
    description: "Absolute https://ehr.example/fhir/Type/id fullUrls and references (FHIR server exports)",
    apply: (b) => rewriteAddressing(b, (i, res) => `https://ehr.example/fhir/${res.resourceType}/${res.id ?? i}`, (i, res) => `https://ehr.example/fhir/${res.resourceType}/${res.id ?? i}`),
  },
  {
    name: "refs-relative", group: "references", addsContent: false,
    description: "Absolute fullUrls with relative Type/id references (the most common server form)",
    apply: (b) => rewriteAddressing(b, (i, res) => `https://ehr.example/fhir/${res.resourceType}/${res.id ?? i}`, (i, res) => `${res.resourceType}/${res.id ?? i}`),
  },
  {
    name: "refs-display", group: "references", addsContent: true,
    description: "Reference.display added on every resolvable reference (Epic adds display to almost every reference)",
    apply: (b) => edit(b, (x) => { const resolve = makeResolver(b); let n = 0; for (const ref of referenceObjects(x)) { const i = resolve(ref.reference); if (i !== undefined && ref.display === undefined) { const res = b.entry[i].resource; const nm = Array.isArray(res.name) ? [res.name[0]?.given?.join(" "), res.name[0]?.family].filter(Boolean).join(" ") : res.name; ref.display = (typeof nm === "string" && nm) || res.code?.text || res.code?.coding?.[0]?.display || res.resourceType; n++; } } return n > 0; }),
  },
  {
    name: "refs-contained", group: "references", addsContent: false,
    description: "Practitioner/Organization/Medication/etc. referenced once are contained in the referrer instead of separate entries",
    apply: (b) => containSingleUse(b),
  },

  /* ---- ids and meta ---- */
  {
    name: "ids-uuid", group: "ids-meta", addsContent: true,
    description: "Every resource id is a UUID (server-assigned ids)",
    apply: (b, { r }) => replaceIds(b, () => uuid(r)),
  },
  {
    name: "ids-numeric", group: "ids-meta", addsContent: true,
    description: "Every resource id is a large integer (Cerner-style ids)",
    apply: (b, { r }) => replaceIds(b, () => `1${digits(r, 7)}`),
  },
  {
    name: "ids-absent", group: "ids-meta", addsContent: false,
    description: "No resource ids (only where nothing references by Type/id); removes content",
    apply: (b) => edit(b, (x) => { const relUsed = referenceObjects(b).some((r) => !/^(resource:|urn:uuid:|#)/.test(r.reference)); if (relUsed || b.entry?.some((e: Json) => e.fullUrl?.startsWith("resource:"))) return false; for (const e of x.entry ?? []) if (isObj(e.resource)) delete e.resource.id; }),
  },
  {
    name: "meta-lastUpdated", group: "ids-meta", addsContent: true,
    description: "meta.lastUpdated instant (with milliseconds) on every resource (all server exports)",
    apply: (b, { r }) => edit(b, (x) => { for (const res of resources(x, false)) { const t = Date.UTC(2024, 0, 1) + Math.floor(r() * 365 * 86400000); (res.meta ??= {}).lastUpdated = new Date(t).toISOString(); } }),
  },
  {
    name: "meta-versionId", group: "ids-meta", addsContent: true,
    description: "meta.versionId on every resource",
    apply: (b, { r }) => edit(b, (x) => { for (const res of resources(x, false)) (res.meta ??= {}).versionId = String(1 + Math.floor(r() * 9)); }),
  },
  {
    name: "meta-source", group: "ids-meta", addsContent: true,
    description: "meta.source (\"#<16 hex>\", Epic/HAPI request id) on every resource",
    apply: (b, { r }) => edit(b, (x) => { for (const res of resources(x, false)) (res.meta ??= {}).source = `#${Array.from({ length: 16 }, () => Math.floor(r() * 16).toString(16)).join("")}`; }),
  },
  {
    name: "meta-profile-versioned", group: "ids-meta", addsContent: true,
    description: "meta.profile canonicals carry a |version suffix",
    apply: (b) => edit(b, (x) => { let n = 0; walk(x, (o, key) => { if (key === "meta" && Array.isArray(o.profile)) { o.profile = o.profile.map((p: string) => (p.includes("|") ? p : `${p}|1.0.0`)); n++; } }); return n > 0; }),
  },
  {
    name: "meta-profile-absent", group: "ids-meta", addsContent: false,
    description: "No meta.profile anywhere (most EHR exports do not claim profiles); removes content",
    apply: (b) => edit(b, (x) => walk(x, (o, key) => { if (key === "meta" && o.profile) { delete o.profile; } })),
  },
  {
    name: "meta-profile-us-core", group: "ids-meta", addsContent: true,
    description: "US Core profile claimed on resources that had no meta.profile",
    apply: (b) => edit(b, (x) => { for (const res of resources(x, false)) if (!res.meta?.profile) (res.meta ??= {}).profile = [`http://hl7.org/fhir/us/core/StructureDefinition/us-core-${String(res.resourceType).toLowerCase()}`]; }),
  },
  {
    name: "meta-empty", group: "ids-meta", addsContent: false,
    description: "An empty meta {} on every resource without one (serializer artefact)",
    apply: (b) => edit(b, (x) => { for (const res of resources(x, false)) res.meta ??= {}; }),
  },

  /* ---- dates ---- */
  {
    name: "date-to-datetime", group: "dates", addsContent: true,
    description: "Date-only dateTime values sent as local midnight with offset (T00:00:00-05:00)",
    apply: (b) => edit(b, (x) => mapStrings(x, (s, k) => (DATETIME_KEYS.has(k) && DATE_RE.test(s) ? `${s}T00:00:00-05:00` : undefined))),
  },
  {
    name: "datetime-to-date", group: "dates", addsContent: false,
    description: "Full dateTimes truncated to the date (removes content)",
    apply: (b) => edit(b, (x) => mapStrings(x, (s, k) => (DATETIME_KEYS.has(k) && k !== "issued" && k !== "timestamp" && DATETIME_RE.test(s) ? s.slice(0, 10) : undefined))),
  },
  {
    name: "tz-z-to-plus00", group: "dates", addsContent: false,
    description: "UTC written +00:00 instead of Z",
    apply: (b) => edit(b, (x) => mapStrings(x, (s) => (DATETIME_RE.test(s) && s.endsWith("Z") ? `${s.slice(0, -1)}+00:00` : undefined))),
  },
  {
    name: "tz-to-utc", group: "dates", addsContent: false,
    description: "Every dateTime re-expressed in UTC (Z), same instant",
    apply: (b) => edit(b, (x) => mapStrings(x, (s) => shiftToOffset(s, 0))),
  },
  {
    name: "tz-to-local-0500", group: "dates", addsContent: false,
    description: "Every dateTime re-expressed at -05:00, same instant (local-time exports)",
    apply: (b) => edit(b, (x) => mapStrings(x, (s) => shiftToOffset(s, -300))),
  },
  {
    name: "tz-mixed", group: "dates", addsContent: false,
    description: "dateTimes alternate between Z and -05:00 for the same instants (merged sources)",
    apply: (b, { r }) => edit(b, (x) => mapStrings(x, (s) => shiftToOffset(s, r() < 0.5 ? 0 : -300))),
  },
  {
    name: "seconds-added", group: "dates", addsContent: false,
    description: "dateTimes without seconds get :00 (strict FHIR serializers)",
    apply: (b) => edit(b, (x) => mapStrings(x, (s) => { const m = DATETIME_RE.exec(s); return m && m[4] === undefined ? `${m[1]}T${m[2]}:${m[3]}:00${m[6]}` : undefined; })),
  },
  {
    name: "fraction-zero", group: "dates", addsContent: false,
    description: "dateTimes with seconds get .000 milliseconds (Java/.NET serializers)",
    apply: (b) => edit(b, (x) => mapStrings(x, (s) => { const m = DATETIME_RE.exec(s); return m && m[4] !== undefined && m[5] === undefined ? `${m[1]}T${m[2]}:${m[3]}:${m[4]}.000${m[6]}` : undefined; })),
  },
  {
    name: "fraction-ms", group: "dates", addsContent: true,
    description: "dateTimes with seconds carry real milliseconds (device/instant data)",
    apply: (b, { r }) => edit(b, (x) => mapStrings(x, (s) => { const m = DATETIME_RE.exec(s); return m && m[4] !== undefined && m[5] === undefined ? `${m[1]}T${m[2]}:${m[3]}:${m[4]}.${digits(r, 3)}${m[6]}` : undefined; })),
  },

  /* ---- numbers ---- */
  {
    name: "decimal-trailing-zero", group: "numbers", addsContent: true, text: true,
    description: "Quantity.value spelled with significant trailing zeros (5.40, 120.0) - FHIR keeps decimal precision",
    apply: (b) => respellNumbers(b, isQuantityValue, (n) => (Number.isInteger(n) ? `${n}.0` : `${n}0`)),
  },
  {
    name: "decimal-extra-digit", group: "numbers", addsContent: true,
    description: "Quantity.value with one more significant digit (instrument precision)",
    apply: (b, { r }) => edit(b, (x) => { let n = 0; walk(x, (o) => { for (const [k, v] of Object.entries(o)) if (typeof v === "number" && isQuantityValue(k, o)) { const s = String(v); o[k] = Number(`${s}${s.includes(".") || s.includes("e") ? "" : "."}${1 + Math.floor(r() * 9)}`); n++; } }); return n > 0; }),
  },
  {
    name: "decimal-exponent", group: "numbers", addsContent: false, text: true,
    description: "Quantity.value in exponent notation (1.2e2) - valid JSON some serializers emit",
    apply: (b) => respellNumbers(b, isQuantityValue, (n) => (n !== 0 && Number.isFinite(n) ? n.toExponential() : undefined)),
  },
  {
    name: "keys-reversed", group: "numbers", addsContent: false, text: true,
    description: "JSON object members in reverse order (key order is not significant in FHIR JSON)",
    apply: (b) => { const rev = (v: Json): Json => (Array.isArray(v) ? v.map(rev) : isObj(v) ? Object.fromEntries(Object.entries(v).reverse().map(([k, w]) => [k, rev(w)])) : v); return JSON.stringify(rev(b)); },
  },
  {
    name: "pretty-printed", group: "numbers", addsContent: false, text: true,
    description: "Input JSON pretty-printed with whitespace",
    apply: (b) => JSON.stringify(b, null, 2),
  },

  /* ---- narrative ---- */
  {
    name: "narrative-generated", group: "narrative", addsContent: true,
    description: "Resource.text status=generated on every resource (server-generated narrative)",
    apply: addNarrative("generated"),
  },
  {
    name: "narrative-additional", group: "narrative", addsContent: true,
    description: "Resource.text status=additional on every resource (author narrative)",
    apply: addNarrative("additional"),
  },

  /* ---- extensions ---- */
  {
    name: "ext-unknown", group: "extensions", addsContent: true,
    description: "A vendor extension the Pack does not know, appended to every resource",
    apply: addExtension(false),
  },
  {
    name: "ext-unknown-first", group: "extensions", addsContent: true,
    description: "The same vendor extension placed before the resource's existing extensions",
    apply: addExtension(true),
    control: addExtension(false),
  },
  {
    name: "modifier-extension", group: "extensions", addsContent: true,
    description: "The vendor extension sent as modifierExtension instead of extension",
    apply: addExtension(false, "modifierExtension"),
    control: addExtension(false),
  },
  {
    name: "primitive-extension", group: "extensions", addsContent: true,
    description: "Extension on a primitive (_birthDate birthTime; _status data-absent-reason style) as US Core allows",
    apply: (b) => edit(b, (x) => { let n = 0; for (const res of resources(x, false)) { if (typeof res.birthDate === "string") { res._birthDate = { extension: [{ url: "http://hl7.org/fhir/StructureDefinition/patient-birthTime", valueDateTime: `${res.birthDate}T08:30:00-05:00` }] }; n++; } else if (typeof res.status === "string") { res._status = { extension: [{ url: UNKNOWN_EXT.url, valueString: "EHR-A" }] }; n++; } } return n > 0; }),
    control: (b) => edit(b, (x) => { let n = 0; for (const res of resources(x, false)) { if (typeof res.birthDate === "string") { (res.extension ??= []).push({ url: "http://hl7.org/fhir/StructureDefinition/patient-birthTime", valueDateTime: `${res.birthDate}T08:30:00-05:00` }); n++; } else if (typeof res.status === "string") { (res.extension ??= []).push({ url: UNKNOWN_EXT.url, valueString: "EHR-A" }); n++; } } return n > 0; }),
  },
  {
    name: "element-ids", group: "extensions", addsContent: true,
    description: "Element ids on identifiers, codings and names (CCDA converters keep source ids)",
    apply: (b) => edit(b, (x) => { let k = 0; for (const res of resources(x, false)) walk(res, (o, key) => { if ((key === "identifier" || key === "coding" || key === "name") && o.id === undefined && key !== null) o.id = `e${k++}`; }); return k > 0; }),
  },

  /* ---- text content ---- */
  {
    name: "unicode-names", group: "text", addsContent: true,
    description: "Patient/Practitioner names with diacritics (Müller, José)",
    apply: (b) => edit(b, (x) => { let n = 0; const acc: Record<string, string> = { a: "á", e: "é", o: "ö", u: "ü", n: "ñ", i: "í" }; for (const res of resources(x)) if ((res.resourceType === "Patient" || res.resourceType === "Practitioner") && Array.isArray(res.name)) for (const nm of res.name) { if (typeof nm.family === "string") { nm.family = nm.family.replace(/[aeoun]/, (c: string) => acc[c] ?? c); n++; } } return n > 0; }),
  },
  {
    name: "note-escapes", group: "text", addsContent: true,
    description: "Free text containing newlines, quotes, tabs and markup characters (pasted clinical notes)",
    apply: (b) => edit(b, (x) => { let n = 0; walk(x, (o, key) => { if (key === "note" && typeof o.text === "string") { o.text += '\n\t"Pt states: <none>" & ok'; n++; } }); return n > 0; }),
    control: (b) => edit(b, (x) => { let n = 0; walk(x, (o, key) => { if (key === "note" && typeof o.text === "string") { o.text += "  'Pt states: (none)' and ok"; n++; } }); return n > 0; }),
  },

  /* ---- Bundle level ---- */
  {
    name: "bundle-type-swap", group: "bundle", addsContent: false,
    description: "Bundle.type collection<->document swapped (the same content sent as the other type)",
    apply: (b) => (b.type === "document" ? { ...clone(b), type: "collection" } : b.type === "collection" ? { ...clone(b), type: "document" } : null),
  },
  {
    name: "bundle-searchset", group: "bundle", addsContent: true,
    description: "Patient $everything / search result: type searchset, total, self link, entry.search.mode=match",
    apply: (b) => { const x = clone(b); x.type = "searchset"; x.total = x.entry?.length ?? 0; x.link = [{ relation: "self", url: "https://ehr.example/fhir/Patient/123/$everything" }]; for (const e of x.entry ?? []) e.search = { mode: "match" }; return x; },
  },
  {
    name: "bundle-identifier-added", group: "bundle", addsContent: true,
    description: "Bundle.identifier (urn:uuid) where the sample had none",
    apply: (b, { r }) => (b.identifier ? null : { ...clone(b), identifier: { system: "urn:ietf:rfc:3986", value: `urn:uuid:${uuid(r)}` } }),
  },
  {
    name: "bundle-identifier-removed", group: "bundle", addsContent: false,
    description: "No Bundle.identifier; removes content",
    apply: (b) => { if (!b.identifier) return null; const x = clone(b); delete x.identifier; return x; },
  },
  {
    name: "bundle-timestamp-added", group: "bundle", addsContent: true,
    description: "Bundle.timestamp instant with milliseconds where the sample had none",
    apply: (b) => (b.timestamp ? null : { ...clone(b), timestamp: "2024-06-01T14:22:31.123-05:00" }),
  },
  {
    name: "bundle-timestamp-ms", group: "bundle", addsContent: true,
    description: "Bundle.timestamp with milliseconds and a local offset instead of the sample's form",
    apply: (b) => (b.timestamp ? { ...clone(b), timestamp: shiftToOffset(String(b.timestamp).replace(/(:\d\d)(Z|[+-])/, "$1.123$2"), -300) ?? b.timestamp } : null),
  },
  {
    name: "bundle-signature", group: "bundle", addsContent: true,
    description: "Bundle.signature present (document signing, ~200 B of base64)",
    apply: (b) => ({ ...clone(b), signature: { type: [{ system: "urn:iso-astm:E1762-95:2013", code: "1.2.840.10065.1.12.1.1", display: "Author's Signature" }], when: "2024-06-01T14:22:31-05:00", who: { display: "Dr. Example" }, sigFormat: "application/jose", data: SAMPLE_SIGNATURE_DATA } }),
  },
  {
    name: "bundle-meta-lastUpdated", group: "bundle", addsContent: true,
    description: "Bundle.meta.lastUpdated (server-stamped export)",
    apply: (b) => { const x = clone(b); (x.meta ??= {}).lastUpdated = "2024-06-01T19:22:31.123Z"; return x; },
  },
];

export function findPerturbations(filter?: string[]): Perturbation[] {
  if (!filter?.length) return PERTURBATIONS;
  if (filter.length === 1 && filter[0] === "none") return [];
  const out = PERTURBATIONS.filter((p) => filter.some((f) => p.name === f || p.group === f || (f.endsWith("*") && p.name.startsWith(f.slice(0, -1)))));
  if (!out.length) throw new Error(`no perturbation matches ${filter.join(",")}`);
  return out;
}
