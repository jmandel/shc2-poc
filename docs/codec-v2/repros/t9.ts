import { join } from "path";
import { readFileSync } from "fs";
import { mk, rt } from "./rt.ts";
const load = (p: string) => JSON.parse(readFileSync(join(import.meta.dir, "../../../codecs/") + "" + p, "utf8"));
const B = (d: any) => d.bundle ?? d;
function reorderPositional(d: any, order: (es: any[]) => any[]) {
  const b = B(d); const old = b.entry; const ne = order([...old]);
  const map = new Map(old.map((e: any, i: number) => [e.fullUrl, `resource:${ne.indexOf(e)}`]));
  ne.forEach((e: any, i: number) => e.fullUrl = `resource:${i}`);
  const walk = (v: any) => { if (Array.isArray(v)) v.forEach(walk); else if (v && typeof v === "object") { if (typeof v.reference === "string" && map.has(v.reference)) v.reference = map.get(v.reference); Object.values(v).forEach(walk); } };
  ne.forEach((e: any) => walk(e.resource)); b.entry = ne;
}
const files = ["insurance-card/examples/family-ppo-full.json", "insurance-card/examples/hdhp-hsa-individual.json", "pgx-cpic/examples/cardio-warfarin.json", "growth-chart/examples/minimal-newborn-6m.json", "adi-polst/examples/dnr-comfort-polst.json"];
const codec = (f: string) => f.split("/")[0];
for (const f of files) {
  for (const [nm, ord] of [["positional-reverse-tail", (es: any[]) => [es[0], ...es.slice(1).reverse()]], ["positional-patient-last", (es: any[]) => { const i = es.findIndex(e => e.resource.resourceType === "Patient"); return [...es.slice(0, i), ...es.slice(i + 1), es[i]]; }]] as const) {
    for (const prep of [false, true]) {
      const enc = await mk(); let d = load(f); reorderPositional(d, ord as any);
      if (prep) d = enc.prepareBundle(d).doc;
      const r: any = rt(enc, d, codec(f));
      console.log(f.split("/").pop()!.padEnd(28), nm.padEnd(24), prep ? "prepared" : "raw     ", r.ok ? `ok ${r.bytes}` : `FAIL ${r.err ?? JSON.stringify(r.diff).slice(0, 300)}`);
    }
  }
}
