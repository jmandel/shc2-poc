#!/usr/bin/env bun
/**
 * `bun build.ts` writes the fit page to dist/: index.html, main.js, worker.js, style.css.
 * The worker runs codecs/cycle-log/lift (lift.ts, plan.ts) with the codec module the page
 * compiles and hands it (plan's run.codec), so codec-host.ts is never loaded in the browser.
 */
import { mkdir, rm } from "node:fs/promises";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { writeData } from "../site/shared/build-page.ts";
import { fillChrome } from "../site/nav.ts";

const root = import.meta.dir;
const dist = join(root, "dist");
await writeData();
await rm(dist, { recursive: true, force: true });
await mkdir(dist, { recursive: true });
// the worker is a module worker: plan.ts keeps a dynamic import of codec-host.ts for callers that
// pass no codec, and the bundle keeps that code (never run here), which only a module may contain
for (const entry of ["main", "worker"]) {
  const result = await Bun.build({ entrypoints: [join(root, `src/${entry}.ts`)], outdir: dist, naming: `${entry}.js`, target: "browser", format: entry === "worker" ? "esm" : "iife", minify: true });
  if (!result.success) {
    for (const l of result.logs) console.error(l);
    process.exit(1);
  }
}
await Bun.write(join(dist, "index.html"), fillChrome(readFileSync(join(root, "static/index.html"), "utf8"), "codecs", "../../../"));
await Bun.write(join(dist, "style.css"), Bun.file(join(root, "static/page.css")));
const kib = async (f: string) => ((await Bun.file(join(dist, f)).arrayBuffer()).byteLength / 1024).toFixed(0);
console.log(`fit dist/: index.html, style.css, main.js (${await kib("main.js")} KiB), worker.js (${await kib("worker.js")} KiB)`);
