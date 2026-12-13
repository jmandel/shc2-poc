// Trusted definitions only. Card-supplied canonicals never initiate a lookup.
import {
  accepts,
  compileShape,
  profileUrl,
  type Assessment,
  type Bundle,
  type Mode,
  type Shape,
} from "./card-shape.ts";
import { BundleIndex, evidenceFor, signalsOf } from "./recognition.ts";

export interface ClinicalCheck {
  id: string;
  title: string;
  version: string;
  declared: Mode[];
  evidence: string[];
  assessment: Assessment | null;
  failed: Mode[];
}

export function clinicalReader(shapes: readonly Shape[]) {
  const supported = shapes.map((shape) => {
    const rules = signalsOf(shape);
    let compiled: ReturnType<typeof compileShape> | undefined;
    return { shape, rules, assess: (bundle: Bundle) => (compiled ??= compileShape(shape))(bundle) };
  });
  return (doc: { bundle?: Bundle; shlink?: unknown; all?: boolean; index?: BundleIndex }) => {
    if (!doc.bundle) {
      if (!doc.shlink) throw Error("Expected a Bundle or Health Link");
      return { kind: "link" as const };
    }
    const bundle = doc.bundle;
    const index = doc.index ?? new BundleIndex(bundle);
    const unchecked = new Set(index.profiles);
    const checks = supported.flatMap<ClinicalCheck>(({ shape, rules, assess }) => {
      const modes = (["strict", "open"] as Mode[]).filter((mode) => {
        const url = profileUrl(shape, mode);
        const pinned = url + "|" + shape.version;
        unchecked.delete(url);
        unchecked.delete(pinned);
        return index.profiles.has(url) || index.profiles.has(pinned);
      });
      const evidence = evidenceFor(index, rules);
      // Unknown recognition logic gets a full check, never a guessed negative.
      if (!doc.all && rules.length && !evidence.length && !modes.length) return [];
      const base = {
        id: shape.id,
        title: shape.title ?? shape.id,
        version: shape.version,
        declared: modes,
        evidence,
      };
      try {
        const assessment = assess(bundle);
        return [{ ...base, assessment, failed: modes.filter((mode) => !accepts(assessment, mode)) }];
      } catch {
        return [{ ...base, assessment: null, failed: [] as Mode[] }];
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
