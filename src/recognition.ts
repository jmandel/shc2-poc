// Recognition only reads top-level entries. No renderer, FHIRPath engine or Pack required.
export interface Signal {
  resource: string;
  field?: string;
  system?: string;
  codes?: string[];
  prefix?: string;
  minimum?: number;
}
export interface Recognition {
  id: string;
  title?: string;
  packs?: string[];
  recognize?: Signal[];
  requires: Record<string, string>;
}
export const codedFields = ["code", "type", "bodySite", "vaccineCode", "valueCodeableConcept"] as const;
const strings = (values: unknown): string[] =>
  Array.isArray(values) ? values.filter((s) => typeof s === "string") : [];
const key = (...parts: string[]) => JSON.stringify(parts);

// Store entry positions, not counts of codings. One observation may carry several matching codes.
// Maps and Sets also survive the structured clone to the local validation worker.
export class BundleIndex {
  readonly type: string;
  readonly profiles: Set<string>;
  readonly resourceProfiles = new Set<string>();
  readonly resources = new Map<string, number>();
  readonly coded = new Map<string, Map<string, Set<number>>>();
  readonly sampled = new Set<number>();
  readonly first: string | undefined;

  constructor(bundle: any) {
    this.type = bundle?.type;
    this.profiles = new Set(strings(bundle?.meta?.profile));
    const entries = Array.isArray(bundle?.entry) ? bundle.entry : [];
    this.first = entries[0]?.resource?.resourceType;
    for (const [i, entry] of entries.entries()) {
      const r = entry?.resource;
      const type = r?.resourceType;
      if (typeof type !== "string") continue;
      this.resources.set(type, this.count(type) + 1);
      for (const p of strings(r.meta?.profile)) this.resourceProfiles.add(p);
      if (r.valueSampledData?.data) this.sampled.add(i);
      for (const field of codedFields) {
        const codings = r[field]?.coding;
        if (!Array.isArray(codings)) continue;
        for (const c of codings) {
          if (typeof c?.system !== "string" || typeof c.code !== "string" || !c.code) continue;
          const k = key(type, field, c.system);
          let codes = this.coded.get(k);
          if (!codes) this.coded.set(k, (codes = new Map()));
          let positions = codes.get(c.code);
          if (!positions) codes.set(c.code, (positions = new Set()));
          positions.add(i);
        }
      }
    }
  }
  count(resource: string) {
    return this.resources.get(resource) ?? 0;
  }
}

export function positions(index: BundleIndex, signal: Signal) {
  const hits = new Set<number>();
  const map = index.coded.get(key(signal.resource, signal.field!, signal.system!));
  if (!map) return hits;
  for (const code of signal.codes ?? map.keys()) {
    if (signal.prefix && !code.startsWith(signal.prefix)) continue;
    for (const i of map.get(code) ?? []) hits.add(i);
  }
  return hits;
}

export function occurrences(index: BundleIndex, signal: Signal) {
  return signal.field ? positions(index, signal).size : (index.resources.get(signal.resource) ?? 0);
}

// Only infer an unconditional resource requirement. Never guess from a disjunction,
// closure, example frequency, profile declaration or Pack.
export function deriveSignals(shape: Pick<Recognition, "requires">): Signal[] {
  for (const expression of Object.values(shape.requires)) {
    const match = /^entry\.resource\.ofType\(([A-Z][a-zA-Z0-9]*)\)\.exists\(\)$/.exec(expression.trim());
    if (match && match[1] !== "Patient") return [{ resource: match[1]! }];
  }
  return [];
}

export function signalsOf(shape: Recognition) {
  if (
    shape.packs !== undefined &&
    (!Array.isArray(shape.packs) ||
      shape.packs.some((pack) => typeof pack !== "string" || !pack) ||
      new Set(shape.packs).size !== shape.packs.length)
  )
    throw Error("Invalid Pack associations for " + shape.id);
  const signals = shape.recognize ?? deriveSignals(shape);
  if (!Array.isArray(signals)) throw Error("Expected recognition signals for " + shape.id);
  for (const rule of signals) {
    if (
      !rule ||
      typeof rule.resource !== "string" ||
      !/^[A-Z][A-Za-z0-9]*$/.test(rule.resource) ||
      Object.keys(rule).some(
        (k) => !["resource", "field", "system", "codes", "prefix", "minimum"].includes(k),
      ) ||
      (rule.minimum !== undefined && (!Number.isSafeInteger(rule.minimum) || rule.minimum < 1)) ||
      (rule.codes !== undefined &&
        (!Array.isArray(rule.codes) ||
          !rule.codes.length ||
          rule.codes.some((c) => typeof c !== "string" || !c))) ||
      (rule.prefix !== undefined && (!rule.prefix || typeof rule.prefix !== "string" || rule.codes)) ||
      (rule.field !== undefined
        ? !codedFields.some((f) => f === rule.field) || !rule.system || typeof rule.system !== "string"
        : rule.system !== undefined || rule.codes !== undefined || rule.prefix !== undefined)
    )
      throw Error("Invalid recognition signal for " + shape.id);
  }
  return signals;
}

export function evidenceFor(index: BundleIndex, rules: Signal[]) {
  return rules.flatMap((rule) => {
    const count = occurrences(index, rule);
    if (count < (rule.minimum ?? 1)) return [];
    if (!rule.field) return [count + " × " + rule.resource];
    const found = index.coded.get(key(rule.resource, rule.field, rule.system!));
    const matches = rule.codes?.filter((c) => found?.has(c)).join(", ");
    const detail = matches || (rule.prefix ? rule.prefix + "…" : "");
    const system =
      rule.system === "http://loinc.org"
        ? "LOINC"
        : rule.system === "http://snomed.info/sct"
          ? "SNOMED CT"
          : rule.system;
    return [count + " × " + rule.resource + "." + rule.field + " · " + system + (detail ? " " + detail : "")];
  });
}
