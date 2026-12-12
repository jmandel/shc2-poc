import { join } from "path";
import { readFileSync, readdirSync, writeFileSync } from "fs";
import { mk, rt } from "./rt.ts";
const root = join(import.meta.dir, "../../../codecs/") + "";
const codecMap: Record<string, string> = { "ips-full": "ips" };
function walk(v: any, f: (o: any, k?: string) => void, k?: string) { if (Array.isArray(v)) v.forEach(x => walk(x, f, k)); else if (v && typeof v === "object") { f(v, k); for (const [kk, x] of Object.entries(v)) walk(x, f, kk); } }
const ccs = (b: any, f: (cc: any) => void) => walk(b, (o) => { if (Array.isArray(o.coding)) f(o); });
const bundleOf = (d: any) => d.resourceType === "Bundle" ? d : d.bundle;
function toUuid(b: any) {
  const map = new Map<string, string>();
  b.entry.forEach((e: any, i: number) => { if (e.fullUrl) { const u = `urn:uuid:${(i + 1).toString(16).padStart(8, "0")}-0000-4000-8000-${(1e11 + i).toString().padStart(12, "0")}`; map.set(e.fullUrl, u); e.fullUrl = u; } });
  walk(b, o => { if (typeof o.reference === "string" && map.has(o.reference)) o.reference = map.get(o.reference); });
}
function toRest(b: any) {
  const map = new Map<string, string>();
  b.entry.forEach((e: any, i: number) => { const r = e.resource; const id = r.id ?? `g${i}`; r.id = id; const u = `https://ehr.example.org/fhir/${r.resourceType}/${id}`; if (e.fullUrl) map.set(e.fullUrl, `${r.resourceType}/${id}`); e.fullUrl = u; });
  walk(b, o => { if (typeof o.reference === "string" && map.has(o.reference)) o.reference = map.get(o.reference); });
}
export const perturb: Record<string, (d: any) => void> = {
  base: () => {},
  "coding.userSelected": d => ccs(bundleOf(d), cc => cc.coding.forEach((c: any) => c.userSelected = false)),
  "coding.local-first": d => ccs(bundleOf(d), cc => cc.coding.unshift({ system: "urn:oid:1.2.840.114350.1.13.0.1.7.5.737384.1", code: "L" + (cc.coding[0]?.code ?? "x"), display: "Local " + (cc.coding[0]?.display ?? "") })),
  "coding.local-last": d => ccs(bundleOf(d), cc => cc.coding.push({ system: "urn:oid:1.2.840.114350.1.13.0.1.7.5.737384.1", code: "L" + (cc.coding[0]?.code ?? "x") })),
  "coding.reverse": d => ccs(bundleOf(d), cc => cc.coding.reverse()),
  "coding.display-upper": d => ccs(bundleOf(d), cc => cc.coding.forEach((c: any) => { if (c.display) c.display = c.display.toUpperCase() + " "; })),
  "coding.drop-display": d => ccs(bundleOf(d), cc => cc.coding.forEach((c: any) => delete c.display)),
  "coding.system-variant": d => ccs(bundleOf(d), cc => cc.coding.forEach((c: any) => { if (c.system === "http://loinc.org") c.system = "urn:oid:2.16.840.1.113883.6.1"; if (c.system === "http://snomed.info/sct") c.system = "http://snomed.info/sct/"; })),
  "entries.reverse-tail": d => { const b = bundleOf(d); const [h, ...t] = b.entry; b.entry = [h, ...t.reverse()]; },
  "entries.patient-last": d => { const b = bundleOf(d); const i = b.entry.findIndex((e: any) => e.resource.resourceType === "Patient"); if (i >= 0) b.entry.push(...b.entry.splice(i, 1)); },
  "fullUrl.urn-uuid": d => toUuid(bundleOf(d)),
  "fullUrl.rest-absolute": d => toRest(bundleOf(d)),
  "entry.search-mode": d => bundleOf(d).entry.forEach((e: any) => e.search = { mode: "match" }),
  "bundle.drop-meta": d => { delete bundleOf(d).meta; },
  "resource.meta-lastUpdated": d => bundleOf(d).entry.forEach((e: any) => { e.resource.meta = { ...(e.resource.meta ?? {}), lastUpdated: "2026-01-01T00:00:00.000Z" }; }),
  "resource.unknown-ext": d => bundleOf(d).entry.forEach((e: any) => { (e.resource.extension ??= []).push({ url: "http://acme.example/fhir/StructureDefinition/src", valueString: "epic" }); }),
  "date.tz-plus0000": d => walk(bundleOf(d), o => { for (const [k, v] of Object.entries(o)) if (typeof v === "string" && /^\d{4}-\d\d-\d\dT[\d:.]+Z$/.test(v)) o[k] = v.replace(/Z$/, "+00:00"); }),
  "date.add-millis": d => walk(bundleOf(d), o => { for (const [k, v] of Object.entries(o)) if (typeof v === "string" && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(Z|[+-]\d\d:\d\d)$/.test(v)) o[k] = v.replace(/(:\d\d)(Z|[+-])/, "$1.000$2"); }),
  "ids.strip": d => bundleOf(d).entry.forEach((e: any) => delete e.resource.id),
  "entries.duplicate-obs": d => { const b = bundleOf(d); const o = b.entry.find((e: any) => e.resource.resourceType === "Observation"); if (o) b.entry.push({ ...structuredClone(o), fullUrl: o.fullUrl ? o.fullUrl + "-dup" : undefined }); },
};
const only = process.argv[2];
const out: any[] = [];
let enc = await mk();
for (const dir of readdirSync(root)) {
  if (!["adi-polst","bp-smbp","cgm-agp","cied-implant","dental-chart","ecg-strip","eye-exam","genetic-pedigree","growth-chart","insurance-card","ips-full","oncology-mcode","pgx-cpic"].includes(dir)) continue;
  let files: string[] = []; try { files = readdirSync(root + dir + "/examples").filter(f => f.endsWith(".json")); } catch {}
  for (const f of files) {
    if (dir === "cgm-agp" && f !== "clinic-3d-compact.json") continue;
    const base = JSON.parse(readFileSync(root + dir + "/examples/" + f, "utf8")); if (!bundleOf(base)?.entry) continue;
    for (const [pn, pf] of Object.entries(perturb)) {
      if (only && pn !== "base" && pn !== only) continue;
      const d = structuredClone(base); pf(d);
      const r: any = rt(enc, d, codecMap[dir] ?? dir);
      if (!r.ok) enc = await mk();
      out.push({ codec: dir, file: f, p: pn, ...r });
      if (!r.ok) console.log("FAIL", dir, f, pn, r.err ?? JSON.stringify(r.diff).slice(0, 400));
    }
  }
}
writeFileSync("battery.json", JSON.stringify(out, null, 1));
