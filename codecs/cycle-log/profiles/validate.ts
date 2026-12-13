/**
 * validate.ts — the HL7 FHIR validator on the generated profiles, and its verdicts
 * beside the checker's.
 *
 *   bun validate.ts [--tx https://tx.fhir.org | --tx n/a]
 *
 * Uses the ValidationEngine inside the IG Publisher jar, as ../hl7-validate/ does
 * (PUBLISHER_JAR), with a working directory SCRATCH. It loads the generated
 * StructureDefinitions (differential only: the validator builds the snapshots),
 * ValueSets and the cycle-log CodeSystem, then validates
 *   - the StructureDefinitions and ValueSets themselves,
 *   - three persona Bundles and a random model at the limits (should pass),
 *   - negative cases (should fail), against the Bundle profile,
 * and prints each file's errors beside the checker's issues.
 */
import { mkdir, rm } from "node:fs/promises";
import { SAMPLES } from "../sample.ts";
import { randomModel } from "../codec-fixtures.ts";
import { OBS, addDays } from "../model-lib.ts";
import { emit, profiles } from "./corpus.ts";
import { checkBundle } from "./check.ts";
import { generate } from "./make-profiles.ts";
import { SD_URL, PREFIX } from "./shapes.ts";

type Json = any;
function need(name: string): string {
  const v = Bun.env[name];
  if (!v) throw new Error(`set ${name}`);
  return v;
}
const JAR = import.meta.main ? need("PUBLISHER_JAR") : "", SCRATCH = import.meta.main ? need("SCRATCH") : "";
const args = Bun.argv.slice(2);
const tx = args.includes("--tx") ? args[args.indexOf("--tx") + 1] : "https://tx.fhir.org";

const isCode = (r: Json, c: { system: string; code: string }) => r?.code?.coding?.[0]?.system === c.system && r.code.coding[0].code === c.code;
const res = (b: Json, c: { system: string; code: string }) => b.entry.map((e: Json) => e.resource).find((r: Json) => isCode(r, c));
const NEGATIVE: [string, string, (b: Json) => void][] = [
  ["copper-iud", "note on a fact", (b) => { res(b, OBS.bleeding).note = [{ text: "x" }]; }],
  ["copper-iud", "id disagrees with fact fullUrl", (b) => { res(b, OBS.bleeding).id = "x1"; }],
  ["copper-iud", "status preliminary", (b) => { res(b, OBS.bleeding).status = "preliminary"; }],
  ["copper-iud", "coding version", (b) => { res(b, OBS.bleeding).code.coding[0].version = "1"; }],
  ["copper-iud", "primitive extension on status", (b) => { res(b, OBS.bleeding)._status = { extension: [{ url: "https://x.invalid/e", valueString: "x" }] }; }],
  ["copper-iud", "(now allowed) a urn:uuid fullUrl", (b) => { b.entry[3].fullUrl = "urn:uuid:00000000-0000-4000-8000-000000000003"; }],
  ["copper-iud", "pain 11", (b) => { res(b, OBS.pain).valueQuantity.value = 11; }],
  ["copper-iud", "pain 3.5", (b) => { res(b, OBS.pain).valueQuantity.value = 3.5; }],
  ["copper-iud", "BBT three decimals", (b) => { res(b, OBS.bbt).valueQuantity.value = 36.555; }],
  ["copper-iud", "BBT out of range", (b) => { res(b, OBS.bbt).valueQuantity.value = 45; }],
  ["copper-iud", "a time without seconds", (b) => { const r = res(b, OBS.bleeding); r.effectiveDateTime = r.effectiveDateTime.slice(0, 10) + "T08:30+02:00"; }],
  ["copper-iud", "bleeding and its flow fact at different times", (b) => { const f = res(b, OBS.flow); f.effectiveDateTime = f.effectiveDateTime.slice(0, 10) + "T08:30:00+02:00"; }],
  ["copper-iud", "display on a SNOMED CT symptom", (b) => { res(b, OBS.symptom).valueCodeableConcept.coding[0].display = "Looked up"; }],
  ["copper-iud", "(now allowed) a duplicate bleeding fact", (b) => { b.entry.push({ fullUrl: `resource:${b.entry.length}`, resource: { ...structuredClone(res(b, OBS.bleeding)), id: String(b.entry.length) } }); }],
  ["copper-iud", "fact after max date 2099-12-31", (b) => { const r = structuredClone(res(b, OBS.bleeding)); r.effectiveDateTime = "2100-01-01"; b.entry.push({ fullUrl: `resource:${b.entry.length}`, resource: { ...r, id: String(b.entry.length) } }); }],
  ["copper-iud", "flow without bleeding", (b) => { const f = res(b, OBS.flow); b.entry = b.entry.filter((e: Json) => !(isCode(e.resource, OBS.bleeding) && e.resource.effectiveDateTime === f.effectiveDateTime)); }],
  ["copper-iud", "a Practitioner entry", (b) => { b.entry.push({ fullUrl: `resource:${b.entry.length}`, resource: { resourceType: "Practitioner", id: String(b.entry.length), name: [{ family: "X" }] } }); }],
  ["copper-iud", "facts spanning over 10,000 days", (b) => { const r = structuredClone(res(b, OBS.bleeding)); r.effectiveDateTime = addDays(r.effectiveDateTime.slice(0, 10), 10001); b.entry.push({ fullUrl: `resource:${b.entry.length}`, resource: { ...r, id: String(b.entry.length) } }); }],
  ["vitals-follow-up", "vital category removed", (b) => { delete b.entry.map((e: Json) => e.resource).find((r: Json) => r.category && !isCode(r, OBS.bbt)).category; }],
  ["near-empty", "id disagrees with Patient fullUrl", (b) => { b.entry[0].resource.id = "1"; }],
  ["near-empty", "Bundle timestamp", (b) => { b.timestamp = "2026-01-01T00:00:00Z"; }],
];

/** Addressing the profiles allow although the decoder never writes it: each must conform. */
const urnAll = (b: Json, relative: boolean) => {
  const m = new Map<string, string>();
  b.entry.forEach((e: Json, i: number) => { const u = `urn:uuid:00000000-0000-4000-8000-${String(i).padStart(12, "0")}`; m.set(e.fullUrl, u); e.fullUrl = u; e.resource.id = `r${i}`; });
  const ref = (o: Json) => { const t = b.entry.find((e: Json) => e.fullUrl === m.get(o.reference)); o.reference = relative ? `${t.resource.resourceType}/${t.resource.id}` : m.get(o.reference); };
  for (const e of b.entry) for (const k of ["subject", "asserter", "device"]) if (e.resource[k]) ref(e.resource[k]);
};
const POSITIVE: [string, string, (b: Json) => void][] = [
  ["copper-iud", "urn:uuid fullUrls, ids, references by fullUrl", (b) => urnAll(b, false)],
    ["copper-iud", "RESTful fullUrls and relative references", (b) => { const m = new Map<string, string>(); b.entry.forEach((e: Json, i: number) => { e.resource.id = `x${i}`; m.set(e.fullUrl, `${e.resource.resourceType}/x${i}`); e.fullUrl = `https://fhir.app.invalid/r4/${e.resource.resourceType}/x${i}`; }); for (const e of b.entry) for (const k of ["subject", "asserter", "device"]) if (e.resource[k]) e.resource[k] = { reference: m.get(e.resource[k].reference) }; }],
  ["copper-iud", "meta.profile naming each resource's own profile", (b) => { b.meta = { ...(b.meta ?? {}), profile: [SD_URL(`${PREFIX}bundle`)] }; for (const e of b.entry) { const u = checkMatch(e.resource); if (u) e.resource.meta = { profile: [u] }; } }],
  ["copper-iud", "the SUBSETTED tag without its display", (b) => { b.meta = { tag: [{ system: "http://terminology.hl7.org/CodeSystem/v3-ObservationValue", code: "SUBSETTED" }] }; }],
];
/** Repeats and disagreements the model carries as recorded (wave 8): each must conform. */
const REPEATS: [string, string, (b: Json) => void][] = [
  ["vitals-follow-up", "same-time differing bleeding states, taken and not-taken, two untimed readings", (b) => {
    const rs = b.entry.map((e: Json) => e.resource);
    const add = (r: Json) => b.entry.push({ fullUrl: `resource:${b.entry.length}`, resource: { ...r, id: String(b.entry.length) } });
    const bl = rs.find((r: Json) => isCode(r, OBS.bleeding)); add({ ...structuredClone(bl), valueBoolean: !bl.valueBoolean });
    const med = rs.find((r: Json) => r.resourceType === "MedicationStatement"); if (med) add({ ...structuredClone(med), status: med.status === "completed" ? "not-taken" : "completed" });
    const rd = rs.find((r: Json) => r.component && !r.effectivePeriod); if (rd) { const x = structuredClone(rd); x.effectiveDateTime = x.effectiveDateTime.slice(0, 10); rd.effectiveDateTime = x.effectiveDateTime; x.component[0].valueQuantity.value += 1; add(x); }
    add(structuredClone(bl)); // an identical repeat
  }],
];
const NEGATIVE_ADDRESSING: [string, string, (b: Json) => void][] = [
  ["copper-iud", "urn:uuid fullUrls with relative Type/id references (R4: relative references resolve only against a RESTful base)", (b) => urnAll(b, true)],
  ["copper-iud", "meta.profile naming another profile", (b) => { res(b, OBS.bleeding).meta = { profile: [SD_URL(`${PREFIX}pill`)] }; }],
  ["copper-iud", "a subject that does not resolve", (b) => { res(b, OBS.bleeding).subject = { reference: "Patient/nobody" }; }],
  ["copper-iud", "a version-specific reference", (b) => { res(b, OBS.bleeding).subject = { reference: "Patient/0/_history/1" }; }],
  ["copper-iud", "RESTful fullUrls and version-specific relative references", (b) => { const m = new Map<string, string>(); b.entry.forEach((e: Json, i: number) => { e.resource.id = `x${i}`; m.set(e.fullUrl, `${e.resource.resourceType}/x${i}/_history/1`); e.fullUrl = `https://fhir.app.invalid/r4/${e.resource.resourceType}/x${i}`; }); for (const e of b.entry) for (const k of ["subject", "asserter", "device"]) if (e.resource[k]) e.resource[k] = { reference: m.get(e.resource[k].reference) }; }],
  ["copper-iud", "two entries with one fullUrl", (b) => { b.entry[3].fullUrl = b.entry[4].fullUrl; }],
];
export { POSITIVE, NEGATIVE_ADDRESSING };
let checkMatch: (r: Json) => string | undefined = () => undefined;

async function main() {
  const { p } = await profiles();
  const g = await generate();
  await rm(`${SCRATCH}/ig`, { recursive: true, force: true });
  await mkdir(`${SCRATCH}/ig`, { recursive: true });
  await mkdir(`${SCRATCH}/in`, { recursive: true });
  for (const sd of g.structureDefinitions) await Bun.write(`${SCRATCH}/ig/StructureDefinition-${sd.id}.json`, JSON.stringify(sd));
  for (const v of g.valueSets) await Bun.write(`${SCRATCH}/ig/ValueSet-${v.id}.json`, JSON.stringify(v));
  await Bun.write(`${SCRATCH}/ig/CodeSystem-cycle-log.json`, Bun.file(`${import.meta.dir}/../CodeSystem-cycle-log.json`));
  const files: { file: string; label: string; checker: string[] }[] = [];
  const add = async (label: string, b: Json) => {
    const file = `${SCRATCH}/in/${label.replace(/[^A-Za-z0-9]+/g, "-")}.json`;
    await Bun.write(file, JSON.stringify(b));
    files.push({ file, label, checker: (() => { const r = [...new Set(checkBundle(b, p).map((i) => i.rule))]; return r.length > 1 ? r.filter((x) => x !== "slicing") : r; })() });
  };
  for (const n of ["timestamped", "bp-twice-daily"]) await add(`persona ${n}`, emit(SAMPLES.find((s) => s.name === n)!.model));
  await add("random at the limits 1", emit((randomModel as any)(1, true)));
  for (const [base, label, f] of NEGATIVE) { const b = emit(SAMPLES.find((s) => s.name === base)!.model); f(b); await add(`negative ${label}`, b); }
  // the profile each decoder entry matches, for the meta.profile case
  { const b = emit(SAMPLES.find((s) => s.name === "copper-iud")!.model); p.trace = { hits: new Map(), matched: new Map() }; checkBundle(b, p); const tr = p.trace; p.trace = undefined;
    const byJson = new Map<string, string>([...tr.matched].map(([r, u]) => [JSON.stringify(r), u])); checkMatch = (r) => byJson.get(JSON.stringify(r)); }
  for (const [base, label, f] of POSITIVE) { const b = emit(SAMPLES.find((s) => s.name === base)!.model); f(b); await add(`positive ${label}`, b); }
  for (const [base, label, f] of REPEATS) { const b = emit(SAMPLES.find((s) => s.name === base)!.model); f(b); await add(`positive ${label}`, b); }
  for (const [base, label, f] of NEGATIVE_ADDRESSING) { const b = emit(SAMPLES.find((s) => s.name === base)!.model); f(b); await add(`negative ${label}`, b); }

  const run = async (profile: string, list: string[]) => {
    const cmd = ["java", `-Duser.home=${SCRATCH}/home`, "-Xmx3g", "-cp", JAR, `${import.meta.dir}/../hl7-validate/Validate.java`, tx, `${SCRATCH}/ig`, profile, ...list];
    const proc = Bun.spawn(cmd, { stdout: "pipe", stderr: "pipe" });
    const [out, err] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text()]);
    await proc.exited;
    await Bun.write(`${SCRATCH}/validator-${profile === "-" ? "definitions" : "bundles"}.log`, out + "\n---stderr---\n" + err);
    return out.replace(/\x1b\[[0-9;]*m/g, "");
  };
  const defs = await run("-", [...g.structureDefinitions.map((sd: Json) => `${SCRATCH}/ig/StructureDefinition-${sd.id}.json`), ...g.valueSets.map((v: Json) => `${SCRATCH}/ig/ValueSet-${v.id}.json`)]);
  const bundles = await run(SD_URL(`${PREFIX}bundle`), files.map((f) => f.file));
  const parse = (out: string) => {
    const m = new Map<string, { errors: string[]; warnings: number }>();
    for (const l of out.split("\n")) {
      const [kind, file, sev, loc, msg] = l.split("\t");
      if (kind !== "ISSUE" && kind !== "SUMMARY") continue;
      const x = m.get(file) ?? { errors: [], warnings: 0 };
      if (kind === "ISSUE" && (sev === "error" || sev === "fatal")) x.errors.push(`${loc}: ${msg}`);
      if (kind === "ISSUE" && sev === "warning") x.warnings++;
      m.set(file, x);
    }
    return m;
  };
  console.log("## the definitions themselves");
  for (const [file, x] of parse(defs)) if (x.errors.length) console.log(`${file.replace(SCRATCH + "/ig/", "")}: ${x.errors.length} errors\n    ${x.errors.slice(0, 4).join("\n    ")}`);
  console.log(`(${[...parse(defs).values()].filter((x) => !x.errors.length).length} of ${parse(defs).size} definitions without errors)`);
  console.log("\n## bundles: validator errors | checker rules");
  const vb = parse(bundles);
  for (const f of files) {
    const x = vb.get(f.file) ?? { errors: ["(no result)"], warnings: 0 };
    const agree = (x.errors.length > 0) === (f.checker.length > 0);
    console.log(`${agree ? "agree   " : "DISAGREE"} ${f.label}: validator ${x.errors.length} errors, ${x.warnings} warnings | checker ${f.checker.join(", ") || "conforms"}`);
    for (const e of x.errors.slice(0, 3)) console.log(`      ${e.slice(0, 260)}`);
  }
}
if (import.meta.main) await main();
