// Two synthetic training cases only. Export aggregate counts over approved SD fields.
// No data-derived keys, references, names, identifier examples or free text.
import { corpus } from "../corpora.ts";
import { digest } from "../next/inputs.ts";
const reviewed = new Set([
  "a07cf5ee7c4047078e8af07bca1bfea98e7d91897aa510997e6413f38f134b82",
  "a2765d7a9270a8584a188e06743f325c4e0b074eab1b20bd6395d894b2053643",
]);
const { paths, codes } = JSON.parse(await Bun.stdin.text()) as { paths: string[]; codes: string[] };
const rows = [];
for (const { family, text } of await corpus("samples")) {
  const sha = digest(text);
  if (!reviewed.delete(sha)) continue;
  const obs: Record<string, unknown>[] = JSON.parse(text)
    .bundle.entry.map((e: { resource: Record<string, unknown> }) => e.resource)
    .filter((o: Record<string, unknown>) => o.resourceType === "Observation");
  const presence = Object.fromEntries(
    paths.map((k) => [
      k,
      obs.filter((o) =>
        k.endsWith("[x]") ? Object.keys(o).some((f) => f.startsWith(k.slice(0, -3))) : Object.hasOwn(o, k)
      ).length,
    ])
  );
  const status = Object.fromEntries(codes.map((k) => [k, obs.filter((o) => o.status === k).length]));
  rows.push({ sha, family, count: obs.length, presence, status });
}
if (reviewed.size) throw Error("Training inputs changed");
console.log(JSON.stringify(rows));
