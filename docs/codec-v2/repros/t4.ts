import { join } from "path";
import { readFileSync } from "fs";
import { mk, rt } from "./rt.ts";
const b = JSON.parse(readFileSync(join(import.meta.dir, `fixtures/cycle-log-minimal.bundle.json`), "utf8"));
function withMeds(sys: string, code: string, n = 40) {
  const p = structuredClone(b);
  for (let i = 0; i < n; i++) p.entry.push({ fullUrl: `resource:${p.entry.length}`, resource: { resourceType: "MedicationStatement", status: "completed", medicationCodeableConcept: { coding: [{ system: sys, code }] }, subject: { reference: "resource:0" }, effectiveDateTime: new Date(Date.UTC(2026,0,1+i+(i%5==0?1:0)*0)).toISOString().slice(0,10) } });
  return p;
}
const cases: [string, any][] = [
  ["MS rxnorm (control)", withMeds("http://www.nlm.nih.gov/research/umls/rxnorm", "1049630")],
  ["MS code key = cycle-log|symptom", withMeds("https://lab.smarthealth.cards/CodeSystem/cycle-log", "symptom")],
  ["MS code key = cycle-log|menstrual-flow", withMeds("https://lab.smarthealth.cards/CodeSystem/cycle-log", "menstrual-flow")],
  ["MS code key = loinc|2106-3", withMeds("http://loinc.org", "2106-3")],
];
for (const [n, p] of cases) { const enc = await mk(); console.log(n, JSON.stringify(rt(enc, p, "cycle-log"))); }
