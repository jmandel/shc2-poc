// Experimental inputs only. This deliberately exercises order and addressing
// independently. It is neither an issuer recipe nor a reference safety check.
import { corpus } from "./corpora.ts";
import { reorderEntries, type Json } from "../rigidity/fhir-walk.ts";
import { ctxFor, PERTURBATIONS } from "../rigidity/perturbations.ts";

function permute(tag: string, name: string, b: Json, seed = 20261211): Json {
  const op = PERTURBATIONS.find((p) => p.name === tag)!;
  const v = op.apply(b, ctxFor(name, tag, "test", seed));
  if (!v || typeof v === "string") throw Error(tag);
  return v;
}

function orders(b: Json, name: string) {
  const es: Json[] = b.entry;
  const indexes = es.map((_, i) => i);
  const by = (fn: (r: Json) => string) =>
    indexes.slice().sort((a, b) => {
      const x = fn(es[a]!.resource),
        y = fn(es[b]!.resource);
      return x < y ? -1 : x > y ? 1 : 0;
    });
  const emit = (p: number[]) => reorderEntries(b, p);
  const near = indexes.slice();
  for (let i = 10; i + 1 < es.length; i += 57)
    [near[i], near[i + 1]] = [near[i + 1]!, near[i]!];
  const k = Math.floor(es.length / 4);
  const shuffled = (seed: number) => permute("entries-shuffled", name, b, seed);
  const code = (r: Json) =>
    r.code?.coding?.[0]?.code ??
    r.medicationCodeableConcept?.coding?.[0]?.code ??
    "";
  return {
    producer: b,
    reverse: emit(indexes.slice().reverse()),
    type: emit(by((r) => r.resourceType)),
    device: emit(
      by((r) => [r.device?.reference ?? "", r.resourceType, code(r)].join("|")),
    ),
    chronological: emit(
      by(
        (r) =>
          r.effectiveDateTime ??
          r.effectivePeriod?.start ??
          r.performedDateTime ??
          "",
      ),
    ),
    nearly: emit(near),
    blocks: emit([
      ...indexes.slice(0, k),
      ...indexes.slice(2 * k, 3 * k),
      ...indexes.slice(k, 2 * k),
      ...indexes.slice(3 * k),
    ]),
    interleaved: emit(indexes.slice().sort((i, j) => (i % 2) - (j % 2))),
    seed1: shuffled(20261211),
    seed2: shuffled(20261212),
    seed3: shuffled(20261213),
  };
}

export async function* orderProbes() {
  for (const { family, name, text } of await corpus("samples")) {
    if (
      ![
        "med-doses",
        "perimenopause",
        "timestamped",
        "wearable-6lead-limb",
        "poag-glaucoma-3yr",
        "clinic-3d-compact",
        "stage2-90d",
      ].includes(name)
    )
      continue;
    const { bundle, shlink } = JSON.parse(text);
    for (const [tag, b] of Object.entries(orders(bundle, name))) {
      for (const address of ["original", "refs-urn-uuid"]) {
        const variant = address === "original" ? b : permute(address, name, b);
        yield {
          family,
          name: [name, tag, address].join("~"),
          text: JSON.stringify({ bundle: variant, shlink }),
        };
      }
    }
  }
}

if (import.meta.main)
  for await (const v of orderProbes())
    console.log([v.family, v.name, v.text].join("\t"));
