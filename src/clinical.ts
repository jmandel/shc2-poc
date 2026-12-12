// The caller supplies trusted local definitions. The record can hint at a
// definition already here. No URL or expression from the record is executed.
import { accepts, compileShape, profiles, type Bundle, type Mode, type Shape } from "./card-shape.ts";

export function clinicalReader(shapes: readonly Shape[]) {
  const supported = shapes.map((shape) => ({ shape, pair: profiles(shape), assess: compileShape(shape) }));
  return (doc: { bundle?: Bundle; shlink?: unknown }) => {
    if (!doc.bundle) {
      if (!doc.shlink) throw Error("Expected a Bundle or Health Link");
      return { kind: "link" as const };
    }
    const bundle = doc.bundle;
    const hints = bundle.meta?.profile;
    const declared = new Set<string>(Array.isArray(hints) ? hints.filter((v) => typeof v === "string") : []);
    const unchecked = new Set(declared);
    const checks = supported.map(({ shape, pair, assess }) => {
      const modes = (["strict", "open"] as Mode[]).filter((mode) => {
        const url = pair[mode].url;
        const pinned = url + "|" + shape.version;
        unchecked.delete(url);
        unchecked.delete(pinned);
        return declared.has(url) || declared.has(pinned);
      });
      const base = { id: shape.id, version: shape.version, declared: modes };
      try {
        const assessment = assess(bundle);
        return { ...base, assessment, failed: modes.filter((mode) => !accepts(assessment, mode)) };
      } catch {
        return { ...base, assessment: null, failed: [] };
      }
    });
    checks.sort((a, b) => Number(!!b.declared.length) - Number(!!a.declared.length));
    return {
      kind: doc.shlink ? ("hybrid" as const) : ("bundle" as const),
      checks,
      unchecked: [...unchecked],
    };
  };
}
export type ClinicalReport = ReturnType<ReturnType<typeof clinicalReader>>;
