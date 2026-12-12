// Card bytes of the unperturbed samples, per Pack: `bun docs/codec-v2/repros/sizes.ts [out.json]`.
// cycle-log has no FHIR examples under codecs/, so its three repro fixtures stand in.
import { join } from "path";
import { readFileSync, readdirSync, writeFileSync } from "fs";
import { mk, rt, manifests } from "./rt.ts";
const root = join(import.meta.dir, "../../../codecs/");
const codecMap: Record<string, string> = { "ips-full": "ips" };
const files: [string, string, string][] = [];
for (const dir of readdirSync(root)) {
  let fs: string[] = [];
  try { fs = readdirSync(root + dir + "/examples").filter(f => f.endsWith(".json") && !f.endsWith(".model.json")); } catch {}
  for (const f of fs) files.push([codecMap[dir] ?? dir, f, root + dir + "/examples/" + f]);
}
const fx = join(import.meta.dir, "fixtures/");
for (const f of readdirSync(fx)) files.push(["cycle-log", f, fx + f]);
const out: Record<string, number | string> = {};
let enc = await mk();
for (const [codec, f, p] of files) {
  if (!(codec in manifests)) continue;
  const d = JSON.parse(readFileSync(p, "utf8"));
  const r: any = rt(enc, d, codec);
  out[`${codec}/${f}`] = r.ok ? r.bytes : `FAIL ${r.err ?? JSON.stringify(r.diff).slice(0, 200)}`;
  if (!r.ok) enc = await mk();
}
const perPack: Record<string, number> = {};
for (const [k, v] of Object.entries(out)) if (typeof v === "number") perPack[k.split("/")[0]] = (perPack[k.split("/")[0]] ?? 0) + v;
const res = JSON.stringify({ perFile: out, perPack }, null, 1);
console.log(res);
if (process.argv[2]) writeFileSync(process.argv[2], res);
