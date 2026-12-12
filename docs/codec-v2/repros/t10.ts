import { join } from "path";
import { readFileSync, readdirSync } from "fs";
import { mk, rt } from "./rt.ts";
import { perturb } from "./battery-lib.ts";
const root = join(import.meta.dir, "../../../codecs/") + "";
const codecMap: Record<string, string> = { "ips-full": "ips" };
let enc = await mk();
const rows: string[] = [];
for (const dir of ["ips-full","insurance-card","dental-chart","oncology-mcode","eye-exam","bp-smbp"]) {
  for (const f of readdirSync(root + dir + "/examples").filter(f => f.endsWith(".json")).slice(0, 2)) {
    const base = JSON.parse(readFileSync(root + dir + "/examples/" + f, "utf8")); if (!(base.resourceType==="Bundle"?base:base.bundle)?.entry) continue;
    const res: string[] = [];
    for (const p of ["base", "fullUrl.urn-uuid", "fullUrl.rest-absolute", "entries.patient-last"]) {
      for (const prep of [false, true]) {
        let d = structuredClone(base); (perturb as any)[p](d);
        if (prep) { try { d = enc.prepareBundle(d).doc; } catch (e) { res.push(`${p}${prep?"+prep":""}=prepERR`); continue; } }
        const r: any = rt(enc, d, codecMap[dir] ?? dir); if (!r.ok) enc = await mk();
        res.push(`${p}${prep ? "+prep" : ""}=${r.bytes}${r.ok ? "" : "!FAIL"}`);
      }
    }
    console.log(dir + "/" + f, res.join(" "));
  }
}
