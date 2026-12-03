import { toQr, toViewerQr, toQrText, VIEWER } from "../../src/transport.ts";
import { writeFileSync } from "fs";
let seed = 987654321;
const rb = (n: number) => { const b = new Uint8Array(n); for (let i = 0; i < n; i++) { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; b[i] = seed >>> 24; } return b; };
function maxBytes(V: number, ec: any, viewer: boolean) {
  let lo = 1, hi = 4000;
  const ok = (n: number) => { try { const q = (viewer ? toViewerQr : toQr)(rb0.subarray(0, n), { ecLevel: ec, maxVersion: V }); return q.version <= V; } catch { return false; } };
  while (lo < hi) { const m = Math.ceil((lo + hi) / 2); if (ok(m)) lo = m; else hi = m - 1; }
  return lo;
}
const rb0 = rb(4000);
const out: any[] = [];
const add = (V: number, ec: "L" | "M", viewer: boolean) => {
  const n = maxBytes(V, ec, viewer);
  const bytes = rb0.subarray(0, n);
  const q = (viewer ? toViewerQr : toQr)(bytes, { ecLevel: ec, maxVersion: V });
  const text = (viewer ? VIEWER : "") + toQrText(bytes);
  out.push({ name: `${viewer ? "view" : "shc2"}_v${q.version}${ec}`, version: q.version, ec, bytes: n, textLen: text.length, text, rows: q.modules.map((r: boolean[]) => r.map((d) => (d ? "1" : "0")).join("")) });
};
for (const V of [10, 15, 20, 22, 25, 27, 30, 32, 35, 40]) for (const ec of ["L", "M"] as const) add(V, ec, false);
for (const V of [15, 22, 30]) add(V, "L", true);
writeFileSync("symbols.json", JSON.stringify(out));
for (const s of out) console.log(s.name, s.version, s.ec, "bytes", s.bytes, "textLen", s.textLen);
// equal payload: smallest version per EC
const eq: any = {};
for (const n of [300, 700, 1100, 1700]) for (const ec of ["L", "M", "Q"] as const) {
  try { eq[`${n}_${ec}`] = toQr(rb0.subarray(0, n), { ecLevel: ec, maxVersion: 40 }).version; } catch { eq[`${n}_${ec}`] = ">40"; }
  try { eq[`${n}_${ec}_viewer`] = toViewerQr(rb0.subarray(0, n), { ecLevel: ec, maxVersion: 40 }).version; } catch { eq[`${n}_${ec}_viewer`] = ">40"; }
}
writeFileSync("equal-payload.json", JSON.stringify(eq, null, 1)); console.log(eq);
