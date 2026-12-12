import { join } from "path";
import { readFileSync } from "fs";
import { mk, rt } from "./rt.ts";
const base = JSON.parse(readFileSync(join(import.meta.dir, "../../../codecs/ips-full/examples/epatient-dave.json"),"utf8"));
const enc = await mk();
const b0 = base.bundle ?? base;
const obs = b0.entry.filter((e:any)=>["Condition","Observation","MedicationStatement","AllergyIntolerance","Immunization"].includes(e.resource.resourceType));
console.log("entries", b0.entry.length, "obs", obs.length);
for (const n of [60, 63, 64, 65, 66, 70]) {
  const d = structuredClone(base); const b = d.bundle ?? d; delete b.meta;
  let i = 0; while (b.entry.length < n) { const o = structuredClone(obs[i++ % obs.length]); o.fullUrl = `resource:${b.entry.length}`; b.entry.push(o); }
  const r = rt(enc, d, "ips"); console.log(n, r.bytes, r.ok);
}
