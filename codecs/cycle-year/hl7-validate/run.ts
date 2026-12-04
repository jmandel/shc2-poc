/**
 * hl7-validate/run.ts — run the HL7 FHIR validator (the ValidationEngine class
 * inside the locally installed IG Publisher jar; no download) on every sample.
 *
 *   bun hl7-validate/run.ts [--tx https://tx.fhir.org | --tx n/a] [--only name]
 *
 * Passes per sample:
 *   base    — the canonical Bundle as emitted, against FHIR R4 core (+ the R4
 *             vital-signs profiles the validator applies by LOINC code), with
 *             this codec's CodeSystem (CodeSystem-cycle-year.json) loaded.
 *   project — only when PROJECT_PROFILES is set: the hook for the project's own
 *             profiles (generated from the model). PROJECT_PROFILES is a directory
 *             of conformance resources (StructureDefinitions, ValueSets, ...),
 *             loaded as an IG, holding a `profile-map.json`:
 *               { "bundle": "<Bundle profile URL>" | null,
 *                 "byCode": { "<system>|<code>": "<profile URL>", ... } }
 *             Each Bundle copy gets meta.profile (the Bundle profile, and per entry
 *             the profile of its code), then is validated with those resources.
 * Inputs and outputs go to the scratch dir (env SCRATCH).
 */
import { mkdir } from "node:fs/promises";
import { existsSync } from "node:fs";
import { SAMPLES } from "../sample.ts";
import { stringify, toBundle } from "../to-bundle.ts";

// SCRATCH: a working directory. PUBLISHER_JAR: the HL7 IG Publisher jar, which contains the
// validator engine. PROJECT_PROFILES (optional): see above.
function need(name: string): string {
  const value = Bun.env[name];
  if (!value) throw new Error(`set ${name} (see the comment at the top of this file)`);
  return value;
}
const SCRATCH = Bun.env.SCRATCH ?? `${import.meta.dir}/.scratch`;
const JAR = need("PUBLISHER_JAR");
const PROJECT = Bun.env.PROJECT_PROFILES ?? null;
const args = Bun.argv.slice(2);
const tx = args.includes("--tx") ? args[args.indexOf("--tx") + 1] : "https://tx.fhir.org";
const only = args.includes("--only") ? args[args.indexOf("--only") + 1] : null;

/** The project-profile hook: how a Bundle and its entries name their profiles. */
interface ProfileMap { bundle: string | null; byCode: Record<string, string> }
let map: ProfileMap | null = null;
if (PROJECT) {
  const f = `${PROJECT}/profile-map.json`;
  if (!existsSync(f)) throw new Error(`PROJECT_PROFILES is set but ${f} is missing`);
  map = await Bun.file(f).json();
}
const profileFor = (r: any): string | null => {
  const c = r.code?.coding?.[0];
  return c && map ? map.byCode[`${c.system}|${c.code}`] ?? null : null;
};

await mkdir(`${SCRATCH}/bundles`, { recursive: true });
await mkdir(`${SCRATCH}/ig-proposed`, { recursive: true });
await Bun.write(`${SCRATCH}/ig-proposed/CodeSystem-cycle-year.json`, Bun.file(`${import.meta.dir}/../CodeSystem-cycle-year.json`));
const base: string[] = [], project: string[] = [];
for (const s of SAMPLES) {
  if (only && s.name !== only) continue;
  const b = toBundle(s.model);
  await Bun.write(`${SCRATCH}/bundles/${s.name}.json`, stringify(b));
  base.push(`${SCRATCH}/bundles/${s.name}.json`);
  if (map) {
    const g = structuredClone(b);
    if (map.bundle) g.meta = { ...(g.meta ?? {}), profile: [map.bundle] };
    for (const e of g.entry) { const p = profileFor(e.resource); if (p) e.resource.meta = { ...(e.resource.meta ?? {}), profile: [p] }; }
    await Bun.write(`${SCRATCH}/bundles/${s.name}.project.json`, JSON.stringify(g));
    project.push(`${SCRATCH}/bundles/${s.name}.project.json`);
  }
}

async function run(label: string, igs: string, files: string[]) {
  const cmd = ["java", `-Duser.home=${SCRATCH}/home`, "-Xmx3g", "-cp", JAR, `${import.meta.dir}/Validate.java`, tx, igs, "-", ...files];
  const p = Bun.spawn(cmd, { stdout: "pipe", stderr: "pipe" });
  const out = await new Response(p.stdout).text();
  await p.exited;
  await Bun.write(`${SCRATCH}/${label}.log`, out);
  return out;
}

const passes: [string, string][] = [["base", await run("base", `${SCRATCH}/ig-proposed`, base)]];
if (map) passes.push(["project", await run("project", `${PROJECT},${SCRATCH}/ig-proposed`, project)]);
for (const [label, out] of passes) {
  console.log(`\n## ${label}`);
  const lines = out.replace(/\x1b\[[0-9;]*m/g, "").split("\n");
  for (const l of lines.filter((l) => l.startsWith("SUMMARY"))) console.log(l.replace(SCRATCH + "/bundles/", ""));
  const groups = new Map<string, number>();
  for (const l of lines.filter((l) => l.startsWith("ISSUE"))) {
    const [, , sev, , msg] = l.split("\t");
    const key = `${sev}\t${msg.replace(/\d{4}-\d{2}-\d{2}/g, "<date>").replace(/resource:\d+/g, "resource:N").replace(/\[\d+\]/g, "[n]").slice(0, 260)}`;
    groups.set(key, (groups.get(key) ?? 0) + 1);
  }
  for (const [k, n] of [...groups].sort((a, b) => b[1] - a[1])) console.log(`${String(n).padStart(6)}\t${k}`);
}
