#!/usr/bin/env bun
// Rigidity harness CLI: how much the shared FHIR Codec pays for real-world variation in records.
//
//   bun tools/rigidity/run.ts [--label NAME] [--packs a,b] [--samples s1,s2] [--perturbations p|group|prefix*]
//                             [--modes verbatim,compact] [--base] [--seed N] [--max-json-bytes N]
//   bun tools/rigidity/run.ts compare <labelA> <labelB>
//   bun tools/rigidity/run.ts report <label>        (rewrite summary.md from rows.csv)
//   bun tools/rigidity/run.ts dominance <baseline> <candidate> [--limit 35]
//                                                   (exit 1 if any card at QR Version ≤ limit in the
//                                                    baseline needs a bigger QR code, or fails, in the candidate)
//
// A run writes tools/rigidity/results/<label>/{rows.csv,summary.md,run.json,failures/}. Runs are
// deterministic (seeded); rows.csv has fixed columns so two runs (before/after a codec or Pack
// change) can be compared with `compare`.
//
// Related: `bun tools/rigidity/repros.ts` replays the minimal failure repros in repros/ through the
// public API (FIXED / FAILS per repro); `bun tools/rigidity/reduce.ts <input.json> <pack> [mode]`
// shrinks a failures/*.input.json to a minimal repro.

import { execSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { CSV_COLUMNS, sweep, type Failure, type Mode, type Row } from "./harness.ts";
import { dominance, dominanceReport } from "./dominance.ts";
import { findPerturbations, PERTURBATIONS } from "./perturbations.ts";
import { targetLabel, TARGETS, type Target } from "./samples.ts";

const RESULTS = join(import.meta.dir, "results");

/* ---------------- CSV ---------------- */

const csvCell = (v: unknown) => {
  const s = v === null || v === undefined ? "" : String(v);
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};

export function rowToCsv(r: Row): string {
  return [r.pack, r.sample, r.perturbation, r.group, r.variant, r.mode, r.status, r.cardBytes, r.jsonBytes, r.error].map(csvCell).join(",");
}

export function readCsv(path: string): Row[] {
  const text = readFileSync(path, "utf8");
  const rows: Row[] = [];
  const lines: string[][] = [];
  let cur: string[] = [];
  let cell = "";
  let q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i]!;
    if (q) {
      if (c === '"' && text[i + 1] === '"') (cell += '"'), i++;
      else if (c === '"') q = false;
      else cell += c;
    } else if (c === '"') q = true;
    else if (c === ",") cur.push(cell), (cell = "");
    else if (c === "\n") cur.push(cell), lines.push(cur), (cur = []), (cell = "");
    else cell += c;
  }
  if (cell || cur.length) cur.push(cell), lines.push(cur);
  const header = lines.shift()!;
  const ix = (k: string) => header.indexOf(k);
  for (const l of lines) {
    const num = (k: string) => (l[ix(k)] === "" ? null : Number(l[ix(k)]));
    rows.push({
      pack: l[ix("pack")]!, sample: l[ix("sample")]!, perturbation: l[ix("perturbation")]!, group: l[ix("group")]!,
      variant: l[ix("variant")] as Row["variant"], mode: l[ix("mode")] as Mode, status: l[ix("status")] as Row["status"],
      cardBytes: num("card_bytes"), jsonBytes: num("json_bytes"), error: l[ix("error")] ?? "",
    });
  }
  return rows;
}

/* ---------------- aggregation ---------------- */

export interface Cell {
  pack: string;
  perturbation: string;
  mode: Mode;
  /** Samples where both the test and its reference encoded cleanly. */
  n: number;
  /** Reference is the control variant (true) or the unperturbed sample (false). */
  vsControl: boolean;
  refBytes: number;
  testBytes: number;
  delta: number;
  pct: number;
  worst: { sample: string; delta: number; pct: number } | null;
  failures: number;
}

const key = (...p: string[]) => p.join("\u0000");

export function aggregate(rows: Row[]): Cell[] {
  const byKey = new Map<string, Row>();
  for (const r of rows) byKey.set(key(r.pack, r.sample, r.perturbation, r.variant, r.mode), r);
  const cells = new Map<string, Cell>();
  const hasControl = new Set(PERTURBATIONS.filter((p) => p.control).map((p) => p.name));
  for (const r of rows) {
    if (r.variant !== "test") continue;
    const ck = key(r.pack, r.perturbation, r.mode);
    let c = cells.get(ck);
    if (!c) {
      c = { pack: r.pack, perturbation: r.perturbation, mode: r.mode, n: 0, vsControl: hasControl.has(r.perturbation), refBytes: 0, testBytes: 0, delta: 0, pct: 0, worst: null, failures: 0 };
      cells.set(ck, c);
    }
    const ctl = byKey.get(key(r.pack, r.sample, r.perturbation, "control", r.mode));
    const base = byKey.get(key(r.pack, r.sample, "(none)", "base", r.mode));
    const bad = (x?: Row) => !!x && x.status !== "ok" && x.status !== "n/a" && x.status !== "skipped";
    if (bad(r) || bad(ctl)) c.failures++;
    if (r.status !== "ok") continue;
    const ref = c.vsControl && ctl && ctl.status === "ok" ? ctl : base?.status === "ok" ? base : null;
    if (!ref || ref.cardBytes === null || r.cardBytes === null) continue;
    const d = r.cardBytes - ref.cardBytes;
    c.n++;
    c.refBytes += ref.cardBytes;
    c.testBytes += r.cardBytes;
    c.delta += d;
    const pct = (100 * d) / ref.cardBytes;
    if (!c.worst || d > c.worst.delta) c.worst = { sample: r.sample, delta: d, pct };
  }
  for (const c of cells.values()) c.pct = c.refBytes ? (100 * c.delta) / c.refBytes : 0;
  return [...cells.values()];
}

/* ---------------- report ---------------- */

const fmtPct = (p: number) => `${p >= 0 ? "+" : ""}${p.toFixed(1)}%`;
const fmtB = (b: number) => `${b >= 0 ? "+" : ""}${b.toLocaleString("en-US")}`;

export function summarize(label: string, rows: Row[], meta: Record<string, unknown>): string {
  const cells = aggregate(rows);
  const packs = [...new Set(rows.map((r) => r.pack))];
  const perts = PERTURBATIONS.map((p) => p.name).filter((n) => cells.some((c) => c.perturbation === n));
  const modes = [...new Set(rows.map((r) => r.mode))] as Mode[];
  const out: string[] = [];
  out.push(`# Codec rigidity: ${label}`, "");
  out.push(`Codec commit ${meta.commit ?? "?"}; seed ${meta.seed}; ${rows.filter((r) => r.status !== "n/a" && r.status !== "skipped").length} round trips.`, "");
  out.push("Δ is the card-size change of the perturbed record against its control (same added information in the expected form) where the perturbation has one, otherwise against the unperturbed sample. Card bytes are the packed SHC2 card. `n` counts samples where the perturbation applied and both sides encoded.", "");

  const failRows = rows.filter((r) => !["ok", "n/a", "skipped"].includes(r.status));
  out.push(`## Correctness failures (${failRows.length})`, "");
  if (!failRows.length) out.push("None: every variant encoded, decoded, and matched its input exactly (member order aside).", "");
  else {
    const groups = new Map<string, Row[]>();
    for (const r of failRows) {
      const k = `${r.status} | ${r.perturbation} (${r.variant}) | ${r.mode}`;
      (groups.get(k) ?? groups.set(k, []).get(k)!).push(r);
    }
    out.push("| status | perturbation (variant) | mode | count | packs | first error |", "|---|---|---|---|---|---|");
    for (const [k, rs] of [...groups].sort((a, b) => b[1].length - a[1].length)) {
      const [st, pv, m] = k.split(" | ");
      const ps = [...new Set(rs.map((r) => r.pack))];
      out.push(`| ${st} | ${pv} | ${m} | ${rs.length} | ${ps.slice(0, 6).join(", ")}${ps.length > 6 ? ", ..." : ""} | ${rs[0]!.sample}: ${rs[0]!.error.replace(/\|/g, "\\|").slice(0, 160)} |`);
    }
    out.push("", "Inputs and diffs for each failing (pack, perturbation, variant, mode) are in `failures/`.", "");
  }

  out.push("## Unperturbed samples", "", "| pack | samples | verbatim B | compact B | compact vs verbatim |", "|---|---:|---:|---:|---:|");
  for (const pk of packs) {
    const base = rows.filter((r) => r.pack === pk && r.variant === "base" && r.status === "ok");
    const sum = (m: string) => base.filter((r) => r.mode === m).reduce((s, r) => s + (r.cardBytes ?? 0), 0);
    const v = sum("verbatim"), c = sum("compact");
    out.push(`| ${pk} | ${new Set(base.map((r) => r.sample)).size} | ${v.toLocaleString("en-US")} | ${c.toLocaleString("en-US")} | ${v && c ? fmtPct((100 * (c - v)) / v) : ""} |`);
  }
  out.push("");

  for (const mode of modes) {
    const mc = cells.filter((c) => c.mode === mode);
    const kind = (c: Cell) => {
      const p = PERTURBATIONS.find((x) => x.name === c.perturbation);
      return c.vsControl ? "control" : p?.addsContent ? "content" : "free";
    };
    const sections: [string, string, string][] = [
      ["control", "against the control", "Same information, unexpected form or position: the whole Δ is rigidity."],
      ["free", "with no added information", "The perturbation adds no information (or removes some), so any growth is rigidity."],
      ["content", "that add information (no control)", "Δ includes the new content itself; read it as the price of that content, high only where it is far above the content's own size."],
    ];
    for (const [k, title, note] of sections) {
      out.push(`## Biggest costs ${title}, prepare ${mode}`, "", note, "");
      out.push("| perturbation | pack | Δ bytes | Δ % | n | worst sample |", "|---|---|---:|---:|---:|---|");
      const top = mc.filter((c) => c.n > 0 && kind(c) === k && c.delta > 0).sort((a, b) => b.pct - a.pct).slice(0, k === "content" ? 25 : 40);
      for (const c of top) out.push(`| ${c.perturbation} | ${c.pack} | ${fmtB(c.delta)} | ${fmtPct(c.pct)} | ${c.n} | ${c.worst ? `${c.worst.sample} ${fmtB(c.worst.delta)} (${fmtPct(c.worst.pct)})` : ""} |`);
      if (!top.length) out.push("| (none) | | | | | |");
      out.push("");
    }

    out.push(`## Pack × perturbation, prepare ${mode} (Δ %)`, "");
    out.push("Blank: did not apply to any sample. `!` marks failures in that cell.", "");
    out.push(`| perturbation | vs | ${packs.join(" | ")} |`, `|---|---|${packs.map(() => "---:").join("|")}|`);
    for (const p of perts) {
      const pert = PERTURBATIONS.find((x) => x.name === p)!;
      const vs = pert.control ? "control" : pert.addsContent ? "sample (+content)" : "sample";
      const cellsFor = packs.map((pk) => {
        const c = mc.find((x) => x.pack === pk && x.perturbation === p);
        if (!c) return "";
        const f = c.failures ? "!" : "";
        return c.n ? `${fmtPct(c.pct)}${f}` : f;
      });
      out.push(`| ${p} | ${vs} | ${cellsFor.join(" | ")} |`);
    }
    out.push("");
  }

  out.push("## Robust: no cost anywhere", "", "Perturbations that applied somewhere, never failed, and stayed within ±0.5% (and ±8 B per sample on average) in every pack and mode.", "");
  const robust = perts.filter((p) => {
    const cs = cells.filter((c) => c.perturbation === p && c.n > 0);
    return cs.length > 0 && cs.every((c) => !c.failures && Math.abs(c.pct) <= 0.5 && Math.abs(c.delta / c.n) <= 8) && !cells.some((c) => c.perturbation === p && c.failures);
  });
  out.push(robust.length ? robust.map((p) => `- ${p}`).join("\n") : "(none)", "");

  out.push("## Perturbations", "", "| name | group | vs | models |", "|---|---|---|---|");
  for (const p of PERTURBATIONS.filter((x) => perts.includes(x.name))) {
    out.push(`| ${p.name} | ${p.group} | ${p.control ? "control" : p.addsContent ? "sample (+content)" : "sample"}${p.text ? ", verbatim only" : ""} | ${p.description} |`);
  }
  out.push("");
  return out.join("\n");
}

/* ---------------- compare ---------------- */

export function compare(aLabel: string, a: Row[], bLabel: string, b: Row[]): string {
  const ca = new Map(aggregate(a).map((c) => [key(c.pack, c.perturbation, c.mode), c]));
  const cb = aggregate(b);
  const out: string[] = [`# Rigidity: ${bLabel} vs ${aLabel}`, ""];
  const failA = a.filter((r) => !["ok", "n/a", "skipped"].includes(r.status)).length;
  const failB = b.filter((r) => !["ok", "n/a", "skipped"].includes(r.status)).length;
  out.push(`Correctness failures: ${failA} -> ${failB}.`, "");
  const failKeys = (rows: Row[]) => {
    const m = new Map<string, number>();
    for (const r of rows) if (!["ok", "n/a", "skipped"].includes(r.status)) {
      const k = `${r.status} | ${r.perturbation} (${r.variant}) | ${r.pack} | ${r.mode}`;
      m.set(k, (m.get(k) ?? 0) + 1);
    }
    return m;
  };
  const fa = failKeys(a), fb = failKeys(b);
  const fixed = [...fa.keys()].filter((k) => !fb.has(k));
  const added = [...fb.keys()].filter((k) => !fa.has(k));
  if (fixed.length) out.push("Fixed (status | perturbation | pack | mode):", "", ...fixed.map((k) => `- ${k} (${fa.get(k)} samples)`), "");
  if (added.length) out.push("New failures:", "", ...added.map((k) => `- ${k} (${fb.get(k)} samples)`), "");
  const baseSize = (rows: Row[], mode: string) => rows.filter((r) => r.variant === "base" && r.mode === mode && r.status === "ok").reduce((s, r) => s + (r.cardBytes ?? 0), 0);
  for (const mode of ["verbatim", "compact"]) {
    const sa = baseSize(a, mode), sb = baseSize(b, mode);
    if (sa || sb) out.push(`Unperturbed samples, ${mode}: ${sa.toLocaleString("en-US")} B -> ${sb.toLocaleString("en-US")} B (${fmtPct(sa ? (100 * (sb - sa)) / sa : 0)}).`);
  }
  out.push("", "Rigidity cost (Δ % vs control/sample) per cell, largest changes first:", "");
  out.push("| perturbation | pack | mode | before | after | change (pp) |", "|---|---|---|---:|---:|---:|");
  const changes = cb
    .map((c) => ({ c, prev: ca.get(key(c.pack, c.perturbation, c.mode)) }))
    .filter((x) => x.prev && x.prev.n && x.c.n)
    .map((x) => ({ ...x, d: x.c.pct - x.prev!.pct }))
    .filter((x) => Math.abs(x.d) >= 0.05)
    .sort((x, y) => Math.abs(y.d) - Math.abs(x.d));
  for (const x of changes.slice(0, 80)) out.push(`| ${x.c.perturbation} | ${x.c.pack} | ${x.c.mode} | ${fmtPct(x.prev!.pct)} | ${fmtPct(x.c.pct)} | ${x.d >= 0 ? "+" : ""}${x.d.toFixed(1)} |`);
  if (!changes.length) out.push("| (no cell moved by 0.05 pp or more) | | | | | |");
  out.push("");
  return out.join("\n");
}

/* ---------------- CLI ---------------- */

function args(argv: string[]) {
  const o: Record<string, string | boolean> = {};
  const pos: string[] = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!;
    if (a.startsWith("--")) {
      const k = a.slice(2);
      if (k === "base") o[k] = true;
      else o[k] = argv[++i] ?? "";
    } else pos.push(a);
  }
  return { o, pos };
}
const list = (v: string | boolean | undefined) => (typeof v === "string" && v ? v.split(",").map((s) => s.trim()).filter(Boolean) : undefined);

function gitHead(): string {
  try {
    const head = execSync("git rev-parse --short HEAD", { cwd: import.meta.dir }).toString().trim();
    const dirty = execSync("git status --porcelain -- crates spec src web/generated", { cwd: import.meta.dir }).toString().trim();
    return dirty ? `${head}+dirty` : head;
  } catch {
    return "unknown";
  }
}

function safe(s: string) {
  return s.replace(/[^A-Za-z0-9._@-]+/g, "_");
}

async function main() {
  const { o, pos } = args(process.argv.slice(2));
  if (pos[0] === "compare") {
    const [a, b] = [pos[1], pos[2]];
    if (!a || !b) throw new Error("usage: run.ts compare <labelA> <labelB>");
    const text = compare(a, readCsv(join(RESULTS, a, "rows.csv")), b, readCsv(join(RESULTS, b, "rows.csv")));
    const outPath = join(RESULTS, `compare-${safe(a)}-vs-${safe(b)}.md`);
    writeFileSync(outPath, text);
    console.log(text);
    console.error(`wrote ${outPath}`);
    return;
  }
  if (pos[0] === "dominance") {
    const [a, b] = [pos[1], pos[2]];
    if (!a || !b) throw new Error("usage: run.ts dominance <baseline> <candidate> [--limit 35]");
    const limit = o.limit ? Number(o.limit) : 35;
    const res = dominance(readCsv(join(RESULTS, a, "rows.csv")), readCsv(join(RESULTS, b, "rows.csv")), limit);
    const text = dominanceReport(a, b, limit, res);
    const outPath = join(RESULTS, `dominance-${safe(a)}-vs-${safe(b)}.md`);
    writeFileSync(outPath, text);
    console.log(text);
    console.error(`wrote ${outPath}`);
    if (res.violations.length) process.exitCode = 1;
    return;
  }
  if (pos[0] === "report") {
    const dir = join(RESULTS, pos[1] ?? "");
    const meta = JSON.parse(readFileSync(join(dir, "run.json"), "utf8"));
    writeFileSync(join(dir, "summary.md"), summarize(pos[1]!, readCsv(join(dir, "rows.csv")), meta));
    console.error(`wrote ${join(dir, "summary.md")}`);
    return;
  }

  const commit = gitHead();
  const label = typeof o.label === "string" && o.label ? o.label : `run-${commit}`;
  const seed = Number(o.seed ?? 20261211);
  const modes = (list(o.modes) ?? ["verbatim", "compact"]) as Mode[];
  const perts = findPerturbations(list(o.perturbations));
  const packFilter = list(o.packs);
  const sampleFilter = list(o.samples);
  const maxJson = Number(o["max-json-bytes"] ?? Infinity);
  let targets: Target[] = TARGETS.filter((t) => !packFilter || packFilter.includes(t.pack));
  if (o.base) {
    // Also encode each Pack's samples with the Base Pack: what the Pack's pieces buy (or cost).
    targets = targets.flatMap((t) => (t.pack === "a0-baseline" || t.pack === "ips-eu" ? [t] : [t, { ...t, pack: "a0-baseline" }]));
  }
  if (!targets.length) throw new Error(`no target matches ${packFilter}`);

  const dir = join(RESULTS, label);
  const csvPath = join(dir, "rows.csv");
  const meta = { label, commit, seed, modes, perturbations: perts.map((p) => p.name), packs: targets.map((t) => targetLabel(t.pack, t.source)), samples: sampleFilter ?? "all", maxJsonBytes: Number.isFinite(maxJson) ? maxJson : null, argv: process.argv.slice(2) };
  const child = typeof o.child === "string" ? Number(o.child) : null;
  if (child === null) {
    // Parent: one child process per target, so each process holds at most one Pack's pieces and
    // its WASM memory high-water mark is released between Packs (the machine has no swap).
    if (existsSync(dir)) rmSync(dir, { recursive: true });
    mkdirSync(join(dir, "failures"), { recursive: true });
    writeFileSync(csvPath, CSV_COLUMNS.join(",") + "\n");
    writeFileSync(join(dir, "run.json"), JSON.stringify(meta, null, 2) + "\n");
    for (let i = 0; i < targets.length; i++) {
      const r = spawnSync(process.execPath, [import.meta.path, ...process.argv.slice(2), "--label", label, "--child", String(i)], { stdio: "inherit" });
      if (r.status !== 0) throw new Error(`target ${targetLabel(targets[i]!.pack, targets[i]!.source)} failed (exit ${r.status}, signal ${r.signal})`);
    }
    const all = readCsv(csvPath);
    writeFileSync(join(dir, "summary.md"), summarize(label, all, meta));
    console.error(`wrote ${dir}/summary.md and rows.csv (${all.length} rows)`);
    return;
  }
  targets = [targets[child]!];

  const all: Row[] = [];
  const t0 = performance.now();
  for (const t of targets) {
    const tl = targetLabel(t.pack, t.source);
    const samples = (await t.samples()).filter((s) => (!sampleFilter || sampleFilter.includes(s.name)) && JSON.stringify(s.bundle).length <= maxJson);
    for (const s of samples) {
      const ts = performance.now();
      const buf: string[] = [];
      const rows = await sweep({
        pack: t.pack, label: tl, samples: [s], perturbations: perts, modes, seed,
        onRow: (r) => buf.push(rowToCsv(r)),
        onFailure: (f: Failure) => {
          const fk = safe(`${tl}__${f.row.perturbation}__${f.row.variant}__${f.row.mode}__${f.row.status}`);
          if (existsSync(join(dir, "failures", `${fk}.txt`))) return;
          const repro = `bun tools/rigidity/run.ts --label repro --packs ${t.pack} --samples ${s.name} --perturbations ${f.row.perturbation === "(none)" ? "none" : f.row.perturbation} --modes ${f.row.mode}`;
          const diff = [`sample: ${s.name}`, `status: ${f.row.status}`, `error: ${f.row.error}`, `repro: ${repro}`, "", ...f.diffs.map((d) => `${d.path}: expected ${d.expected}, decoded ${d.actual}${d.numberForm ? " (same number, different spelling)" : ""}`)].join("\n");
          writeFileSync(join(dir, "failures", `${fk}.txt`), diff + "\n");
          if (f.expectedText.length <= 300_000) writeFileSync(join(dir, "failures", `${fk}.input.json`), f.expectedText);
        },
      });
      writeFileSync(csvPath, buf.join("\n") + "\n", { flag: "a" });
      all.push(...rows);
      const bad = rows.filter((r) => !["ok", "n/a", "skipped"].includes(r.status)).length;
      const rss = Math.round(process.memoryUsage().rss / 1e6);
      console.error(`[${((performance.now() - t0) / 1000).toFixed(0)}s] ${tl} ${s.name}: ${rows.length} rows, ${bad} failures, ${((performance.now() - ts) / 1000).toFixed(1)}s, rss ${rss} MB`);
    }
  }
}

if (import.meta.main) await main();
