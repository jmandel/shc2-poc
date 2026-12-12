// Compare the entire pre-pilot view model on the same machine and date,
// including derived values. Only synthetic checked-in examples are used.
import { execFileSync } from "node:child_process";
import { mkdtempSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { deepStrictEqual } from "node:assert";
import { extractIpsSummaryViewModel } from "../../web/core/viewer/view-models/ips-summary.ts";
import { extractBpSmbpViewModel } from "../../web/core/viewer/view-models/bp-smbp.ts";

const root = join(import.meta.dir, "../..");
const tmp = mkdtempSync(join(tmpdir(), "shc2-display-"));
function leaves(value: unknown): number {
  if (!value || typeof value !== "object") return 1;
  return Object.values(value).reduce<number>((n, v) => n + leaves(v), 0);
}
try {
  mkdirSync(join(tmp, "view-models"));
  for (const path of ["fhir-helpers.ts", "view-models/ips-summary.ts", "view-models/bp-smbp.ts"]) {
    writeFileSync(
      join(tmp, path),
      execFileSync("git", ["show", "835ef8f:web/core/viewer/" + path], { cwd: root }),
    );
  }
  const baselineBp = await import(join(tmp, "view-models/bp-smbp.ts"));
  const baselineIps = await import(join(tmp, "view-models/ips-summary.ts"));
  let count = 0,
    fields = 0;
  for (const [name, before, after] of [
    ["bp-smbp", baselineBp.extractBpSmbpViewModel, extractBpSmbpViewModel],
    ["ips-full", baselineIps.extractIpsSummaryViewModel, extractIpsSummaryViewModel],
  ] as const) {
    const dir = join(root, "codecs", name, "examples");
    for (const file of readdirSync(dir)
      .filter((f) => f.endsWith(".json"))
      .sort()) {
      const { bundle } = JSON.parse(readFileSync(join(dir, file), "utf8"));
      if (!bundle) continue; // Link-only example.
      const prior = before(structuredClone(bundle));
      const { sourceGroups, ...current } = after(structuredClone(bundle));
      deepStrictEqual(current, prior, file);
      deepStrictEqual(
        sourceGroups.flatMap((g) => g.indices).sort((a, b) => a - b),
        Object.keys(bundle.entry).map(Number),
      );
      count++;
      fields += leaves(prior);
    }
  }
  console.log(count, "Bundle displays matched 835ef8f across", fields, "values. All source entries indexed.");
} finally {
  rmSync(tmp, { recursive: true, force: true });
}
