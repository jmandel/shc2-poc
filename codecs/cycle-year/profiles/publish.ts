/**
 * publish.ts — what the site publishes for the cycle-year profiles, for a site build to call.
 * It reads only the committed files in generated/ (no R4 definitions, no generation):
 *
 *   const { files, index, summaries, residual } = publication();
 *   for (const f of files) write(f.path, f.text);     // paths relative to the site root
 *
 * Files, at their canonical addresses (each also with a .json suffix, as the site does for
 * CodeSystem/cycle-year):
 *   StructureDefinition/cycle-year-<name>    the profiles, differential only (validators build the
 *                                            snapshots themselves; snapshots would be 5.7 MB)
 *   ValueSet/cycle-year-<name>
 *   codecs/cycle-year/profiles/index.json      profiles, value sets, the residual rules
 *   codecs/cycle-year/profiles/summaries.json  a human-readable summary of each profile
 * The CodeSystem (CodeSystem/cycle-year) is published by the site from ../make-codesystem.ts.
 * `summaryMarkdown` (summaries.ts) renders one summary as Markdown.
 *
 * generated/ is written by `bun make-profiles.ts --write` (which needs R4_DEFINITIONS); a test
 * fails when it is not current.
 */
import { readdirSync, readFileSync } from "node:fs";
import type { Summary } from "./summaries.ts";
export { summaryMarkdown, type Summary } from "./summaries.ts";

type Json = any;
export const GENERATED = `${import.meta.dir}/generated`;

export function publication(dir = GENERATED): { files: { path: string; text: string }[]; index: Json; summaries: Summary[]; residual: Json[] } {
  const files: { path: string; text: string }[] = [];
  for (const f of readdirSync(dir).sort()) {
    const m = /^(StructureDefinition|ValueSet)-(.+)\.json$/.exec(f);
    if (!m) continue;
    const text = readFileSync(`${dir}/${f}`, "utf8");
    files.push({ path: `${m[1]}/${m[2]}`, text }, { path: `${m[1]}/${m[2]}.json`, text });
  }
  const indexText = readFileSync(`${dir}/index.json`, "utf8"), summariesText = readFileSync(`${dir}/summaries.json`, "utf8");
  files.push({ path: "codecs/cycle-year/profiles/index.json", text: indexText }, { path: "codecs/cycle-year/profiles/summaries.json", text: summariesText });
  const index = JSON.parse(indexText);
  return { files, index, summaries: JSON.parse(summariesText), residual: index.residualRules };
}

if (import.meta.main) {
  const p = publication();
  const bytes = p.files.reduce((n, f) => n + f.text.length, 0);
  console.log(`${p.files.length} files, ${(bytes / 1024).toFixed(0)} KB (each profile and value set twice: canonical path and .json)`);
}
