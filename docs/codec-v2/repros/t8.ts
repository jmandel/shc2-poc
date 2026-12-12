import { join } from "path";
import { readFileSync } from "fs";
import { mk, rt } from "./rt.ts";
const load = (p: string) => JSON.parse(readFileSync(join(import.meta.dir, "../../../codecs/") + "" + p, "utf8"));
const B = (d: any) => d.bundle ?? d;
const cases: [string, string, string, (d: any) => void][] = [
  ["ips bundle $set member", "ips-full/examples/ed-trauma-transfer.json", "ips", d => { B(d)["$set"] = { a: 1 }; }],
  ["ips bundle meta has $d", "ips-full/examples/ed-trauma-transfer.json", "ips", d => { B(d).meta = { profile: B(d).meta?.profile, "$d": ["x"] }; }],
  ["ips bundle type changed", "ips-full/examples/ed-trauma-transfer.json", "ips", d => { B(d).type = "collection"; }],
  ["ips Composition not first", "ips-full/examples/ed-trauma-transfer.json", "ips", d => { const b = B(d); b.entry.push(b.entry.shift()); }],
  ["ips timestamp w/o composition date", "ips-full/examples/ed-trauma-transfer.json", "ips", d => { delete B(d).entry[0].resource.date; }],
  ["dental obs member with $set", "dental-chart/examples/healthy-adult.json", "dental-chart", d => { const o = B(d).entry.find((e: any) => e.resource.resourceType === "Observation"); o.resource.note = [{ text: "x", "$set": 2 }]; }],
  ["dental obs top-level $arr", "dental-chart/examples/healthy-adult.json", "dental-chart", d => { const o = B(d).entry.find((e: any) => e.resource.resourceType === "Observation"); o.resource["$arr"] = [[0, 1]]; }],
  ["dental duplicate tooth", "dental-chart/examples/healthy-adult.json", "dental-chart", d => { const b = B(d); const o = b.entry.find((e: any) => e.resource.resourceType === "Observation"); b.entry.push({ ...structuredClone(o), fullUrl: "resource:" + b.entry.length }); }],
  ["dental entry.request", "dental-chart/examples/healthy-adult.json", "dental-chart", d => { B(d).entry.forEach((e: any) => e.request = { method: "POST", url: e.resource.resourceType }); }],
  ["cycle companion uuid", "ips-full/examples/ed-trauma-transfer.json", "cycle-log", d => {}],
  ["pgx two DiagnosticReports", "pgx-cpic/examples/cardio-warfarin.json", "pgx-cpic", d => { const b = B(d); const dr = b.entry.find((e: any) => e.resource.resourceType === "DiagnosticReport"); const c = structuredClone(dr); c.resource.effectiveDateTime = "2020-01-01"; c.fullUrl = "resource:" + b.entry.length; b.entry.push(c); }],
  ["pgx report first is other DR", "pgx-cpic/examples/cardio-warfarin.json", "pgx-cpic", d => { const b = B(d); b.entry.splice(1, 0, { fullUrl: "resource:999", resource: { resourceType: "DiagnosticReport", status: "final", code: { text: "x" }, effectiveDateTime: "2020-01-01" } }); }],
  ["insurance two coverages", "insurance-card/examples/family-ppo-full.json", "insurance-card", d => { const b = B(d); const c = b.entry.find((e: any) => e.resource.resourceType === "Coverage"); const c2 = structuredClone(c); c2.fullUrl = "resource:" + b.entry.length; c2.resource.period = { start: "2020-01-01" }; b.entry.push(c2); }],
  ["growth patient birthDate stripped? two patients", "growth-chart/examples/minimal-newborn-6m.json", "growth-chart", d => { const b = B(d); const p = structuredClone(b.entry[0]); p.resource.birthDate = "1980-01-01"; p.fullUrl = "resource:" + b.entry.length; b.entry.push(p); }],
];
for (const [n, f, c, pf] of cases) { const enc = await mk(); const d = load(f); pf(d); const r: any = rt(enc, d, c); console.log(n.padEnd(36), r.ok ? `ok ${r.bytes}` : `FAIL ${r.err ?? JSON.stringify(r.diff).slice(0, 400)}`); }
