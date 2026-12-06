/**
 * verify-codes.ts — look up every standard code the mapping can emit on
 * tx.fhir.org and write the evidence to codes-verified.json.
 *
 *   bun verify-codes.ts            (needs network; tests read the saved JSON)
 *
 * Covered: every built-in code (series codes, levels, vocabularies, interval and
 * procedure concepts), every coding and UCUM unit in the sample Bundles
 * (escapes, RxNorm, custom-series codes), test-fixture escapes and the ATC
 * classes considered for pills. Proposed (cycle-log), guide and .invalid app codes are not
 * looked up (they are defined in this directory or by the guide).
 */
import { BUILTIN_CONDITIONS, BUILTIN_MEDICATIONS, BUILTIN_SYMPTOMS, INTERVAL_CODE, LEVELS, OBS, PROCEDURE_CODE, QUESTIONS, QUESTION_NAMES, SYS, answerKey, answerNames, parseConcept } from "./model-lib.ts";
import { SAMPLES } from "./sample.ts";
import { toBundle } from "./to-bundle.ts";

const LOOKED_UP = new Set<string>([SYS.sct, SYS.loinc, SYS.rxnorm, SYS.atc, SYS.ucum, SYS.conditionClinical]);
const uniq = new Map<string, Set<string>>();
const add = (system: string, code: string, use: string) => {
  if (!LOOKED_UP.has(system)) return;
  const k = `${system}|${code}`;
  if (!uniq.has(k)) uniq.set(k, new Set());
  uniq.get(k)!.add(use);
};
const addKey = (key: string, use: string) => { const { system, code } = parseConcept(key); add(system, code, use); };

for (const [n, c] of Object.entries(OBS)) add(c.system, c.code, `Observation.code (${n})`);
for (const [s, vals] of Object.entries(LEVELS)) vals.forEach((v) => addKey(v, `${s} value`));
BUILTIN_SYMPTOMS.forEach((e, i) => addKey(e.id, `symptom ${i}: ${e.label}`));
BUILTIN_MEDICATIONS.forEach((e, i) => addKey(e.id, `medication ${i}: ${e.label}`));
for (const [kind, v] of Object.entries(INTERVAL_CODE)) addKey(v.value, `interval value: ${kind}`);
for (const [kind, v] of Object.entries(PROCEDURE_CODE)) addKey(v, `procedure: ${kind}`);
BUILTIN_CONDITIONS.forEach((e, i) => addKey(e.id, `condition ${i}: ${e.label}`));
for (const q of QUESTION_NAMES) {
  addKey(QUESTIONS[q].code, `question: ${q}`);
  for (const a of answerNames(q)) addKey(answerKey(q, a)!, `answer to ${q}: ${a}`);
  if ("unit" in QUESTIONS[q]) add(SYS.ucum, (QUESTIONS[q] as any).unit, `unit of ${q}`);
}
for (const c of ["active", "resolved"]) add(SYS.conditionClinical, c, "Condition.clinicalStatus");
add(SYS.ucum, "mL", "volume unit");
for (const u of ["{score}", "Cel", "[degF]", "min"]) add(SYS.ucum, u, "built-in Quantity unit");
for (const s of SAMPLES) {
  const visit = (v: any): void => {
    if (Array.isArray(v)) return v.forEach(visit);
    if (!v || typeof v !== "object") return;
    if (typeof v.system === "string" && typeof v.code === "string") add(v.system, v.code, `sample ${s.name}`);
    Object.values(v).forEach(visit);
  };
  visit(toBundle(s.model));
}
for (const id of ["143661000119109", "703737005", "255604002", "6736007", "24484000"]) add(SYS.sct, id, "test fixture escape");
for (const c of ["G03AA", "G03AC", "G03AD"]) add(SYS.atc, c, "considered for pill coding (not used)");
add(SYS.sct, "315604002", "considered for missed pill (not used)");

async function lookup(system: string, code: string) {
  const url = `https://tx.fhir.org/r4/CodeSystem/$lookup?system=${encodeURIComponent(system)}&code=${encodeURIComponent(code)}`;
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const r = await fetch(url, { headers: { accept: "application/fhir+json" }, signal: AbortSignal.timeout(30000) });
      const j: any = await r.json();
      if (j.resourceType !== "Parameters") return { url, ok: false, error: j.issue?.[0]?.details?.text ?? JSON.stringify(j).slice(0, 200) };
      let display = "", version = "", inactive: boolean | null = null; const answerLists: string[] = []; const parents: string[] = [];
      for (const p of j.parameter) {
        if (p.name === "display") display = p.valueString;
        if (p.name === "version") version = p.valueString;
        if (p.name === "inactive") inactive = p.valueBoolean;
        if (p.name === "property") {
          const pc = p.part.find((x: any) => x.name === "code")?.valueCode;
          const v = p.part.find((x: any) => x.name === "value");
          const val = v?.valueCode ?? v?.valueBoolean ?? v?.valueString;
          if (pc === "inactive") inactive = val === true || val === "true";
          if (pc === "AnswerList") answerLists.push(val);
          if (pc === "parent") parents.push(`${val}${p.part.find((x: any) => x.name === "description")?.valueString ? " " + p.part.find((x: any) => x.name === "description").valueString : ""}`);
        }
      }
      return { url, ok: true, display, version, inactive, answerLists, parents };
    } catch (e) { if (attempt === 2) return { url, ok: false, error: String(e) }; }
  }
}

const rows: any[] = [];
for (const [k, uses] of uniq) {
  const i = k.indexOf("|");
  const system = k.slice(0, i), code = k.slice(i + 1);
  const res: any = await lookup(system, code);
  rows.push({ system, code, uses: [...uses], ...res });
  console.log(`${res.ok ? (res.inactive ? "INACTIVE" : "ok") : "FAIL"}\t${system}\t${code}\t${res.display ?? res.error}`);
}
await Bun.write(`${import.meta.dir}/codes-verified.json`, JSON.stringify({ checkedAt: new Date().toISOString().slice(0, 10), server: "https://tx.fhir.org/r4", rows }, null, 1) + "\n");
const bad = rows.filter((r) => !r.ok || r.inactive);
console.log(`${rows.length} codes, ${bad.length} failing or inactive`);
if (bad.length) process.exit(1);
