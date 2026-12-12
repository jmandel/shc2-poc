// Which Pack encodes which sample records.

import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { REPO_ROOT } from "../../src/merkle-local.ts";

export interface Sample {
  name: string;
  bundle: any;
  shlink?: any;
}

export interface Target {
  /** Pack name as `roundTripLocalMerkle` takes it (`a0-baseline` = Base Pack). */
  pack: string;
  /** Where the samples come from (codec directory). */
  source: string;
  samples: () => Promise<Sample[]>;
}

function exampleFiles(dir: string, only?: string[]): Sample[] {
  const abs = join(REPO_ROOT, "codecs", dir, "examples");
  const out: Sample[] = [];
  for (const f of readdirSync(abs).sort()) {
    if (!f.endsWith(".json") || f.includes(".card.") || f.includes(".model.")) continue;
    const name = f.replace(/\.json$/, "");
    if (only && !only.includes(name)) continue;
    const d = JSON.parse(readFileSync(join(abs, f), "utf8"));
    if (!d?.bundle) continue; // link-only cards carry no record to perturb
    out.push({ name, bundle: d.bundle, ...(d.shlink ? { shlink: d.shlink } : {}) });
  }
  return out;
}

async function cycleLogSamples(): Promise<Sample[]> {
  const { SAMPLES } = await import("../../codecs/cycle-log/sample.ts");
  const { stringifyCardContents } = await import("../../codecs/cycle-log/to-bundle.ts");
  return SAMPLES.map((s: any) => {
    const doc = JSON.parse(stringifyCardContents(s.model));
    return doc.bundle ? { name: s.name, bundle: doc.bundle, ...(doc.shlink ? { shlink: doc.shlink } : {}) } : null;
  }).filter(Boolean) as Sample[];
}

const SAME_NAME = [
  "adi-polst", "bp-smbp", "cgm-agp", "cied-implant", "dental-chart", "ecg-strip", "eye-exam",
  "genetic-pedigree", "growth-chart", "insurance-card", "oncology-mcode", "pgx-cpic",
];

export const TARGETS: Target[] = [
  { pack: "a0-baseline", source: "fhir-generic", samples: async () => exampleFiles("fhir-generic") },
  { pack: "ips-full", source: "ips-full", samples: async () => exampleFiles("ips-full") },
  { pack: "ips-eu", source: "ips-full", samples: async () => exampleFiles("ips-full", ["mikko-virtanen-eu-ips"]) },
  ...SAME_NAME.map((p): Target => ({ pack: p, source: p, samples: async () => exampleFiles(p) })),
  { pack: "cycle-log", source: "cycle-log", samples: cycleLogSamples },
];

/** Label used in results: the Pack, plus `@source` when a Pack encodes another codec's samples. */
export function targetLabel(pack: string, source: string): string {
  const native = TARGETS.find((t) => t.pack === pack);
  return native && native.source === source ? pack : `${pack}@${source}`;
}
