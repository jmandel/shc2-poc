import { join } from "path";
import { readFileSync } from "fs";
import { mk, rt } from "./rt.ts";
const b = JSON.parse(readFileSync(join(import.meta.dir, `fixtures/cycle-log-minimal.bundle.json`), "utf8"));
const obsCodings = (p:any, f:(c:any)=>void) => { for (const e of p.entry) if (e.resource.resourceType==="Observation") e.resource.code.coding.forEach(f); };
const cases: Record<string,(p:any)=>void> = {
  userSelected: p => obsCodings(p, c => c.userSelected = true),
  codingId: p => obsCodings(p, c => c.id = "x"),
  foreignSystem: p => obsCodings(p, c => c.system = "https://example.org/cs"),
  localCodeFirst: p => { for (const e of p.entry) if (e.resource.resourceType==="Observation") e.resource.code.coding.unshift({system:"urn:oid:1.2.3", code:"BLEED"}); },
  localCodeSecond: p => { for (const e of p.entry) if (e.resource.resourceType==="Observation") e.resource.code.coding.push({system:"urn:oid:1.2.3", code:"BLEED"}); },
  unknownCodeSameSystem: p => obsCodings(p, c => c.code = "menstrual-bleeding-x"),
};
for (const [n, f] of Object.entries(cases)) { const enc = await mk(); const p = structuredClone(b); f(p); console.log(n, JSON.stringify(rt(enc, p, "cycle-log"))); }
