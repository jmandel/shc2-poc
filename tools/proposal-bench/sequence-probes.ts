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

// Explicitly constructed size probes. Preserve all support entries, annotations
// and the original sampling cadence. Never use these prefixes for issuance.
export async function* loadProbes() {
  for (const { family, name, text } of await corpus("samples")) {
    if (family !== "ecg-strip" && family !== "cgm-agp") continue;
    const { bundle, shlink } = JSON.parse(text);
    const es: Json[] = bundle.entry;
    if (family === "ecg-strip") {
      for (let seconds = 1; seconds <= 10; ++seconds) {
        const entry = es.map((e) => {
          const s = e.resource.valueSampledData;
          if (!s) return e;
          const count = Math.round(1000 / s.period) * seconds;
          const data = s.data.split(" ").slice(0, count).join(" ");
          return {
            ...e,
            resource: { ...e.resource, valueSampledData: { ...s, data } },
          };
        });
        yield {
          family,
          name: name + "~" + seconds + "s",
          text: JSON.stringify({ bundle: { ...bundle, entry }, shlink }),
        };
      }
    } else {
      const start = Date.parse(es[2]!.resource.effectiveDateTime);
      if (!Number.isFinite(start)) throw Error("missing clock");
      for (let days = 1; ; ++days) {
        const entry = es.filter(
          (e, i) =>
            i < 2 ||
            Date.parse(e.resource.effectiveDateTime) < start + days * 86400000,
        );
        yield {
          family,
          name: name + "~" + days + "d~" + (entry.length - 2),
          text: JSON.stringify({ bundle: { ...bundle, entry }, shlink }),
        };
        if (entry.length === es.length) break;
        if (days >= 30) throw Error("unexpected reading range");
      }
    }
  }
}

export async function* mutations() {
  const names = [
    "fraction-ms",
    "tz-mixed",
    "entries-shuffled",
    "refs-urn-uuid",
    "fraction-zero",
    "ids-uuid",
    "entries-reversed",
  ];
  for (const { family, name, text } of await corpus("samples")) {
    const source = JSON.parse(text);
    for (const p of PERTURBATIONS.filter((p) => names.includes(p.name))) {
      const bundle = p.apply(
        source.bundle,
        ctxFor(name, p.name, "test", 20261211),
      );
      if (bundle)
        yield {
          family,
          name: name + "~" + p.name,
          text: JSON.stringify({ bundle, shlink: source.shlink }),
        };
    }
  }
}

if (import.meta.main) {
  const probes =
    process.argv[2] === "loads"
      ? loadProbes()
      : process.argv[2] === "mutations"
        ? mutations()
        : orderProbes();
  for await (const v of probes)
    console.log([v.family, v.name, v.text].join("\t"));
}
