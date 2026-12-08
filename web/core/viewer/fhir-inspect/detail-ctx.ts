/**
 * web/core/viewer/fhir-inspect/detail-ctx.ts — DetailCtx implementation (consumption
 * tracking) and the residual walker that guarantees "nothing hidden".
 *
 * Templates read through the ctx; every read path is recorded. Whatever is NOT recorded is
 * rendered by `residualFacts` (generic lossless formatter), and every extension /
 * modifierExtension / `_primitive` extension is rendered by `extensionTrees`.
 *
 * ZERO React, ZERO DOM.
 */
import { extensionFacts, formatValue, humanizeKey, isEmpty, isObj } from "./datatypes.ts";
import type { BundleIndex } from "./bundle-index.ts";
import type { DetailCtx, Fact, FactValue, RefVM, Tone } from "./types.ts";

/** Top-level keys handled by the inspector shell itself (header, narrative, contained…). */
export const SHELL_KEYS: ReadonlySet<string> = new Set([
  "resourceType",
  "id",
  "text",
  "contained",
  "extension",
  "modifierExtension",
]);

/** Read a dotted path; arrays encountered along the way are flattened. */
export function readPath(root: any, path: string): any {
  let cur: any[] = [root];
  let sawArray = false;
  for (const seg of path.split(".")) {
    const next: any[] = [];
    for (const v of cur) {
      if (!isObj(v)) continue;
      const child = v[seg];
      if (child === undefined) continue;
      if (Array.isArray(child)) {
        sawArray = true;
        next.push(...child);
      } else next.push(child);
    }
    cur = next;
    if (cur.length === 0) return undefined;
  }
  return sawArray ? cur : cur[0];
}

export class TrackingCtx implements DetailCtx {
  readonly taken = new Set<string>();
  readonly takenExtUrls = new Set<string>();

  constructor(
    readonly resource: any,
    private readonly index: BundleIndex,
  ) {}

  resolve(ref: unknown, container?: any) {
    return this.index.resolve(ref, container ?? this.resource);
  }
  refVM(ref: unknown, container?: any): RefVM {
    return this.index.refVM(ref, container ?? this.resource);
  }
  titleOf(resource: any): string {
    return this.index.titleOf(resource);
  }

  take(...paths: string[]): void {
    for (const p of paths) {
      if (p.startsWith("extension:")) this.takenExtUrls.add(p.slice("extension:".length));
      else this.taken.add(p);
    }
  }
  peek(path: string): any {
    return readPath(this.resource, path);
  }
  get(path: string): any {
    this.take(path);
    return this.peek(path);
  }
  value(path: string): FactValue | null {
    const v = this.get(path);
    const key = path.split(".").pop() ?? path;
    return formatValue(v, { refVM: (r) => this.refVM(r), path }, key);
  }
  fact(label: string, path: string, tone?: Tone): Fact | null {
    const value = this.value(path);
    if (!value) return null;
    const f: Fact = { label, value, path };
    if (tone) f.tone = tone;
    return f;
  }
  facts(pairs: ReadonlyArray<readonly [string, string]>): Fact[] {
    const out: Fact[] = [];
    for (const [label, path] of pairs) {
      const f = this.fact(label, path);
      if (f) out.push(f);
    }
    return out;
  }
  private matchingExts(urlOrSuffix: string): any[] {
    const exts: any[] = Array.isArray(this.resource?.extension) ? this.resource.extension : [];
    return exts.filter(
      (e) => isObj(e) && typeof e.url === "string" && (e.url === urlOrSuffix || e.url.endsWith(urlOrSuffix)),
    );
  }
  ext(urlOrSuffix: string): any | undefined {
    const hit = this.matchingExts(urlOrSuffix)[0];
    if (hit) this.takenExtUrls.add(hit.url);
    return hit;
  }
  exts(urlOrSuffix: string): any[] {
    const hits = this.matchingExts(urlOrSuffix);
    for (const h of hits) this.takenExtUrls.add(h.url);
    return hits;
  }

  /* ---------------------------------------------------------------------------------------- */
  /* Residual                                                                                  */
  /* ---------------------------------------------------------------------------------------- */

  private isTaken(path: string): boolean {
    if (this.taken.has(path)) return true;
    // A taken ancestor covers this path.
    let i = path.lastIndexOf(".");
    while (i > 0) {
      if (this.taken.has(path.slice(0, i))) return true;
      i = path.lastIndexOf(".", i - 1);
    }
    return false;
  }
  private hasTakenDescendant(path: string): boolean {
    const prefix = `${path}.`;
    for (const t of this.taken) if (t.startsWith(prefix)) return true;
    return false;
  }

  /** Everything the template did not consume (excluding shell keys and extensions). */
  residualFacts(): Fact[] {
    const r = this.resource;
    if (!isObj(r)) return [];
    const out: Fact[] = [];
    for (const k of Object.keys(r)) {
      if (SHELL_KEYS.has(k) || k.startsWith("_")) continue;
      const f = this.residualOf(r[k], k, k);
      if (f) out.push(f);
    }
    return out;
  }

  private residualOf(v: any, key: string, path: string): Fact | null {
    if (isEmpty(v) || this.isTaken(path)) return null;
    const fmt = { refVM: (x: any) => this.refVM(x), path };
    if (!this.hasTakenDescendant(path)) {
      const value = formatValue(v, fmt, key);
      return value ? { label: humanizeKey(key), value, path } : null;
    }
    // Partially consumed: recurse into the remaining children.
    const partial = (o: any): FactValue | null => {
      if (!isObj(o)) return formatValue(o, fmt, key);
      const facts: Fact[] = [];
      for (const ck of Object.keys(o)) {
        const cp = `${path}.${ck}`;
        if (ck === "extension" || ck === "modifierExtension") {
          if (!this.isTaken(cp)) facts.push(...extensionFacts(o[ck], fmt, ck === "modifierExtension", cp));
          continue;
        }
        const f = this.residualOf(o[ck], ck, cp);
        if (f) facts.push(f);
      }
      return facts.length ? { kind: "struct", facts } : null;
    };
    if (Array.isArray(v)) {
      const items = v.map(partial).filter((x): x is FactValue => x != null);
      if (items.length === 0) return null;
      return { label: humanizeKey(key), value: items.length === 1 ? items[0]! : { kind: "list", items }, path };
    }
    const value = partial(v);
    return value ? { label: humanizeKey(key), value, path } : null;
  }

  /** Top-level extensions not consumed by the template, plus every `_primitive` extension. */
  extensionTrees(): { extensions: Fact[]; modifierExtensions: Fact[] } {
    const r = this.resource;
    const fmt = { refVM: (x: any) => this.refVM(x) };
    const exts: any[] = Array.isArray(r?.extension) ? r.extension : [];
    const remaining = exts.filter((e) => !(isObj(e) && this.takenExtUrls.has(e.url)));
    const extensions = this.isTaken("extension") ? [] : extensionFacts(remaining, fmt, false, "extension");
    for (const k of Object.keys(r ?? {})) {
      if (!k.startsWith("_") || this.isTaken(k) || isEmpty(r[k])) continue;
      const field = k.slice(1);
      const items: any[] = Array.isArray(r[k]) ? r[k] : [r[k]];
      for (const item of items) {
        if (!isObj(item)) continue;
        const facts = extensionFacts(item.extension, fmt, false, `${k}.extension`);
        for (const f of facts) extensions.push({ ...f, label: `${field} · ${f.label}` });
        const { extension: _e, ...rest } = item;
        if (!isEmpty(rest)) {
          const value = formatValue(rest, fmt, k);
          if (value) extensions.push({ label: humanizeKey(k), value, path: k });
        }
      }
    }
    const modifierExtensions = extensionFacts(r?.modifierExtension, fmt, true, "modifierExtension");
    return { extensions, modifierExtensions };
  }
}
