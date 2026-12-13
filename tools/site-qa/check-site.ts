// Check every static page and local destination. Browser journeys cover dynamic state.
import { existsSync, readFileSync, statSync } from "node:fs";
import { resolveCardAlias } from "../../web/core/viewer/aliases.ts";
import { join } from "node:path";

const root = join(import.meta.dir, "../../web/dist");
const catalog = JSON.parse(readFileSync(join(root, "packs/catalog.json"), "utf8"));
const inspectorRoutes = new Set<string>();
for (const m of catalog.manifests) {
  inspectorRoutes.add(m.domain);
  for (const child of m.children) inspectorRoutes.add(m.domain + "/" + child.id);
}
const pages = new Map<string, Set<string>>();
const links: [string, string][] = [];
for (const file of new Bun.Glob("**/*.html").scanSync(root)) {
  const ids = new Set<string>();
  pages.set(file, ids);
  const rewrite = new HTMLRewriter().on("[id]", {
    element(e) {
      ids.add(e.getAttribute("id")!);
    },
  });
  for (const attribute of ["href", "src"]) {
    rewrite.on("[" + attribute + "]", {
      element(e) {
        const path = e.getAttribute(attribute)!;
        links.push([file, path]);
      },
    });
  }
  rewrite.transform(readFileSync(join(root, file), "utf8"));
}
// The short agent index also contains bare URLs for examples, modules and manifests.
const agentIndex = readFileSync(join(root, "llms.txt"), "utf8");
for (const match of agentIndex.matchAll(/https:\/\/lab\.smarthealth\.cards\/([^\s`\]\)\|<>"']*)/g)) {
  links.push(["llms.txt", "/" + match[1].replace(/[.,;]+$/, "")]);
}
const errors = new Set<string>();
let local = 0;
const base = "https://lab.invalid/";
for (const [from, path] of links) {
  const url = new URL(path, base + from);
  if (!url.href.startsWith(base)) continue;
  local++;
  let file = decodeURIComponent(url.pathname.slice(1));
  if (!existsSync(join(root, file))) {
    errors.add("Missing " + file + " from " + from);
    continue;
  }
  if (statSync(join(root, file)).isDirectory())
    file += (file && !file.endsWith("/") ? "/" : "") + "index.html";
  if (!existsSync(join(root, file))) {
    errors.add("No index " + file + " from " + from);
    continue;
  }
  const id = decodeURIComponent(url.hash.slice(1));
  if (file === "view/index.html" && id && !id.startsWith("shc2:") && resolveCardAlias(id)) continue;
  if (file === "packs/inspector/index.html" && inspectorRoutes.has(id)) continue;
  if (id && pages.has(file) && !pages.get(file)!.has(id) && !/^(shc2:|sample=|p=|alias=)/.test(id)) {
    errors.add("Unknown fragment " + file + "#" + id.slice(0, 75) + " from " + from);
  }
}
if (!pages.size || !local) throw Error("Build the site first");
console.log(pages.size, "pages", local, "local links and resources", errors.size, "errors");
if (errors.size) {
  console.error([...errors].join("\n"));
  process.exitCode = 1;
}
