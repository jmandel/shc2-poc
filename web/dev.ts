#!/usr/bin/env bun
/**
 * web/dev.ts — Idiomatic Bun multi-route dev server with HMR for all 5 interactive React apps
 * (`/compose/`, `/view/`, `/codecs/cycle-log/{explain,lab,import}/`) and static serving of
 * `web/dist/` (WASM codecs, demo-shl/*.jwe, `.well-known/*`, and rendered doc pages) under a
 * single origin.
 *
 * Single-page dev also works directly via:
 *   bun web/pages/compose/index.html
 *   bun web/pages/view/index.html
 *   bun web/pages/explain/index.html
 *   bun web/pages/lab/index.html
 *   bun web/pages/import/index.html
 */
import { existsSync, statSync } from "node:fs";
import { join } from "node:path";
import composeHtml from "./pages/compose/index.html";
import explainHtml from "./pages/explain/index.html";
import importHtml from "./pages/import/index.html";
import labHtml from "./pages/lab/index.html";
import packsHtml from "./pages/packs/index.html";
import viewHtml from "./pages/view/index.html";

const REPO_ROOT = join(import.meta.dir, "..");
const DIST_DIR = join(REPO_ROOT, "web/dist");
const GENERATED_DIR = join(REPO_ROOT, "web/generated");
const PORT = Number(process.env.PORT || 4173);

const server = Bun.serve({
  port: PORT,
  development: { hmr: true, console: true },
  routes: {
    "/compose": composeHtml,
    "/compose/": composeHtml,
    "/view": viewHtml,
    "/view/": viewHtml,
    "/packs": packsHtml,
    "/packs/": packsHtml,
    "/codecs/cycle-log/explain": explainHtml,
    "/codecs/cycle-log/explain/": explainHtml,
    "/codecs/cycle-log/lab": labHtml,
    "/codecs/cycle-log/lab/": labHtml,
    "/codecs/cycle-log/import": importHtml,
    "/codecs/cycle-log/import/": importHtml,
  },
  async fetch(req) {
    const url = new URL(req.url);
    let pathname = decodeURIComponent(url.pathname);

    // Direct dev serving for generated MKV1 packs & Merkle WASMs
    const packBlobMatch = pathname.match(/^\/(?:packs|\.well-known\/shc2-packs)\/([0-9a-f]{64})\.bin$/i);
    if (packBlobMatch) {
      const genBlob = join(GENERATED_DIR, "packs/objects", `${packBlobMatch[1]!.toLowerCase()}.bin`);
      if (existsSync(genBlob)) {
        return new Response(Bun.file(genBlob), {
          headers: {
            "content-type": "application/octet-stream",
            "cache-control": "public, max-age=31536000, immutable",
          },
        });
      }
    }
    if (pathname === "/packs/catalog.json" || pathname === "/.well-known/shc2-packs/catalog.json") {
      const genCat = join(GENERATED_DIR, "packs/catalog.json");
      if (existsSync(genCat)) {
        return new Response(Bun.file(genCat), {
          headers: { "content-type": "application/json; charset=utf-8" },
        });
      }
    }
    const wasmMatch = pathname.match(/^\/(?:wasm|packs)\/(shc2-merkle-(?:decode|encode)\.wasm(?:\.br)?)$/);
    if (wasmMatch) {
      const genWasm = join(GENERATED_DIR, "wasm", wasmMatch[1]!);
      if (existsSync(genWasm)) {
        return new Response(Bun.file(genWasm), {
          headers: {
            "content-type": genWasm.endsWith(".br") ? "application/octet-stream" : "application/wasm",
          },
        });
      }
    }

    if (pathname.endsWith("/")) pathname += "index.html";
    const full = join(DIST_DIR, pathname.replace(/^\/+/, ""));
    if (!full.startsWith(DIST_DIR)) {
      return new Response("Forbidden", { status: 403 });
    }
    if (existsSync(full) && statSync(full).isDirectory()) {
      const idx = join(full, "index.html");
      if (existsSync(idx)) return new Response(Bun.file(idx));
    }
    if (existsSync(full) && statSync(full).isFile()) {
      const file = Bun.file(full);
      const headers: Record<string, string> = {};
      if (full.endsWith(".wasm")) headers["content-type"] = "application/wasm";
      else if (full.endsWith(".bin")) {
        headers["content-type"] = "application/octet-stream";
        headers["cache-control"] = "public, max-age=31536000, immutable";
      } else if (full.endsWith(".jwe")) headers["content-type"] = "application/jose";
      else if (full.endsWith(".json")) headers["content-type"] = "application/json; charset=utf-8";
      return new Response(file, { headers });
    }
    return new Response("Not Found", { status: 404 });
  },
});

console.log(`SHC2 Lab dev server running at http://localhost:${server.port}/`);
console.log(`  HMR apps: /compose/  /view/  /packs/  /codecs/cycle-log/{explain,lab,import}/`);
console.log(`  Static:   serving web/dist/ + web/generated/packs/ (run \`bun run build\` first if empty)`);
