import { join } from "path";
import { readFileSync } from "fs";
import { mk, rt } from "./rt.ts";
const enc = await mk();
for (const v of ["minimal","copper-iud","offline-displays"]) {
  const b = JSON.parse(readFileSync(join(import.meta.dir, `fixtures/cycle-log-${v}.bundle.json`), "utf8"));
  console.log(v, "base", JSON.stringify(rt(enc, b, "cycle-log")));
  const p = structuredClone(b);
  for (const e of p.entry) { const c = e.resource?.code?.coding; if (c && e.resource.resourceType==="Observation") c.forEach((x:any)=> x.userSelected = true); }
  console.log(v, "userSelected", JSON.stringify(rt(enc, p, "cycle-log")));
}
