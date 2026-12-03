#!/usr/bin/env bun
/**
 * Serves the built site (site/dist, from `bun site/build.ts`) under the sub-path it has when
 * published, for local checks:
 *   bun site/shared/scripts/serve.ts [port]        http://localhost:<port>/shc2-poc/
 * Also importable: serveSite(port) returns the server.
 */
import { join } from "node:path";
const dist = join(import.meta.dir, "../../dist");
export const PREFIX = "/shc2-poc/";

export function serveSite(port = 0) {
  return Bun.serve({
    port,
    async fetch(req) {
      const path = decodeURIComponent(new URL(req.url).pathname);
      if (path === PREFIX.slice(0, -1)) return Response.redirect(PREFIX, 301);
      if (!path.startsWith(PREFIX)) return new Response("not found", { status: 404 });
      let rest = path.slice(PREFIX.length);
      if (rest.includes("..")) return new Response("no", { status: 400 });
      if (rest === "" || rest.endsWith("/")) rest += "index.html";
      let f = Bun.file(join(dist, rest));
      if (!(await f.exists())) {
        // a directory without its trailing slash, as GitHub Pages redirects it
        if (await Bun.file(join(dist, rest, "index.html")).exists()) return Response.redirect(path + "/", 301);
        return new Response("not found", { status: 404 });
      }
      // the extensionless CodeSystem path is JSON
      const headers = rest === "CodeSystem/cycle-year" ? { "content-type": "application/fhir+json" } : undefined;
      return new Response(f, { headers });
    },
  });
}

if (import.meta.main) {
  const server = serveSite(Number(process.argv[2] ?? 8765));
  console.log(`http://localhost:${server.port}${PREFIX}`);
}
