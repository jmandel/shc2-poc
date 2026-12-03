/**
 * hl7-validate/run.ts — run the HL7 FHIR validator (the ValidationEngine class
 * inside the locally installed IG Publisher jar; no download) on every sample.
 *
 *   bun hl7-validate/run.ts [--tx https://tx.fhir.org | --tx n/a] [--only name]
 *
 * Two passes per sample:
 *   base  — the canonical Bundle as emitted, against FHIR R4 core (+ the R4
 *           vital-signs profiles the validator applies to LOINC 8310-5);
 *   guide — a copy with meta.profile added (Bundle → period-tracking-bundle,
 *           each Layer 0/1 fact → its guide profile), validated with the
 *           guide's StructureDefinitions, CodeSystem and ValueSets loaded.
 * Inputs and outputs go to the scratch dir (env SCRATCH).
 */
import { mkdir } from "node:fs/promises";
import { SAMPLES } from "../sample.ts";
import { stringify, toBundle } from "../to-bundle.ts";
import { OBS } from "../model.ts";

// SCRATCH: a working directory. PUBLISHER_JAR: the HL7 IG Publisher jar, which contains the
// validator engine. GUIDE_RESOURCES: the cycle guide's SUSHI output (fsh-generated/resources).
function need(name: string): string {
  const value = Bun.env[name];
  if (!value) throw new Error(`set ${name} (see the comment at the top of this file)`);
  return value;
}
const SCRATCH = Bun.env.SCRATCH ?? `${import.meta.dir}/.scratch`;
const JAR = need("PUBLISHER_JAR");
const GUIDE = need("GUIDE_RESOURCES");
const args = Bun.argv.slice(2);
const tx = args.includes("--tx") ? args[args.indexOf("--tx") + 1] : "https://tx.fhir.org";
const only = args.includes("--only") ? args[args.indexOf("--only") + 1] : null;

const P = "https://cycle.fhir.me/StructureDefinition/";
const profileFor = (r: any): string | null => {
  const c = r.code?.coding?.[0];
  if (!c) return null;
  for (const [k, p] of [["bleeding", "menstrual-bleeding"], ["flow", "menstrual-flow"], ["symptom", "symptom"], ["pain", "numeric-pain-severity"], ["bbt", "basal-body-temperature"]] as const) {
    const o = (OBS as any)[k];
    if (c.system === o.system && c.code === o.code) return P + p;
  }
  return null;
};

await mkdir(`${SCRATCH}/bundles`, { recursive: true });
await mkdir(`${SCRATCH}/ig-proposed`, { recursive: true });
await Bun.write(`${SCRATCH}/ig-proposed/CodeSystem-cycle-year.json`, Bun.file(`${import.meta.dir}/../CodeSystem-cycle-year.json`));
const base: string[] = [], guide: string[] = [];
for (const s of SAMPLES) {
  if (only && s.name !== only) continue;
  const b = toBundle(s.model);
  await Bun.write(`${SCRATCH}/bundles/${s.name}.json`, stringify(b));
  const g = structuredClone(b);
  g.meta = { profile: [P + "period-tracking-bundle"] };
  for (const e of g.entry) { const p = profileFor(e.resource); if (p) e.resource.meta = { profile: [p] }; }
  await Bun.write(`${SCRATCH}/bundles/${s.name}.guide.json`, JSON.stringify(g));
  base.push(`${SCRATCH}/bundles/${s.name}.json`);
  guide.push(`${SCRATCH}/bundles/${s.name}.guide.json`);
}

async function run(label: string, igs: string, files: string[]) {
  const cmd = ["java", `-Duser.home=${SCRATCH}/home`, "-Xmx3g", "-cp", JAR, `${import.meta.dir}/Validate.java`, tx, igs, "-", ...files];
  const p = Bun.spawn(cmd, { stdout: "pipe", stderr: "pipe" });
  const out = await new Response(p.stdout).text();
  await p.exited;
  await Bun.write(`${SCRATCH}/${label}.log`, out);
  return out;
}

const outBase = await run("base", `${SCRATCH}/ig-proposed`, base);
const outGuide = await run("guide", `${GUIDE},${SCRATCH}/ig-proposed`, guide);
for (const [label, out] of [["base", outBase], ["guide", outGuide]] as const) {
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
