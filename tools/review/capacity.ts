// Offline review only. Never emit transformed patient documents or use these
// experiments in an issuer. All inputs are synthetic or published examples.
import assert from "node:assert/strict";
import { writeLex } from "../../src/bundle-json.ts";
import { packMerkleCard } from "../../src/card.ts";
import { preview } from "../../src/card-issuer.ts";
import { compileShape } from "../../src/card-shape.ts";
import { orderCollection } from "../../src/issuer-order.ts";
import { cycleOrder, cycleOrderId } from "../../codecs/cycle-log/order.ts";
import { recipes } from "../cards/recipes.ts";
import { corpus } from "../proposal-bench/corpora.ts";
import { digest, extras, type Case } from "../proposal-bench/next/inputs.ts";
import { warm } from "../proposal-bench/runtime.ts";
import { ctxFor, PERTURBATIONS } from "../rigidity/perturbations.ts";
import { diffLex, parseLex, type Lex } from "../rigidity/json-lex.ts";

function visit(node: Lex, fn: (obj: Map<string, Lex>) => void) {
  if (node.k === "obj") fn(node.v);
  if (node.k === "arr" || node.k === "obj") for (const v of node.v.values()) visit(v, fn);
}

// Measure a different structured-summary contract, including omissions that
// invalidate the source profile. Do not infer clinical equivalence.
function summary(text: string, omitText: boolean, local: boolean) {
  const root = parseLex(text);
  const bundle = root.k === "obj" && root.v.get("bundle");
  const entries = bundle && bundle.k === "obj" && bundle.v.get("entry");
  assert(entries && entries.k === "arr");
  const targets = new Map<string, string>();
  let omitted = 0,
    rewritten = 0;
  if (local)
    entries.v.forEach((entry, i) => {
      assert(entry.k === "obj");
      const full = entry.v.get("fullUrl"),
        resource = entry.v.get("resource");
      assert(full?.k === "str" && resource?.k === "obj");
      const old = full.v,
        alias = "resource:" + i;
      assert(!targets.has(old));
      targets.set(old, alias);
      const id = resource.v.get("id"),
        type = resource.v.get("resourceType");
      assert(id?.k === "str" && type?.k === "str");
      const relative = type.v + "/" + id.v;
      if (old.endsWith("/" + relative)) {
        assert(!targets.has(relative));
        targets.set(relative, alias);
      }
      full.v = alias;
      resource.v.delete("id");
    });
  visit(root, (obj) => {
    // Retain additional/extended narratives and sections whose only content
    // is prose. Never treat CodeableConcept.text as a narrative.
    const t = obj.get("text");
    if (
      omitText &&
      t?.k === "obj" &&
      t.v.has("div") &&
      t.v.size === 2 &&
      ["resourceType", "entry", "emptyReason", "section"].some((k) => obj.has(k))
    ) {
      const status = t.v.get("status");
      if (status?.k === "str" && ["generated", "empty"].includes(status.v)) {
        obj.delete("text");
        omitted++;
      }
    }
    const ref = obj.get("reference");
    if (local && ref?.k === "str" && !ref.v.startsWith("#")) {
      const alias = targets.get(ref.v);
      assert(alias, "Unmapped literal reference " + ref.v);
      ref.v = alias;
      rewritten++;
    }
  });
  return { text: writeLex(root), omitted, rewritten };
}

// Experimental alternative framing. A two-byte count and 16-byte values in
// first occurrence order precede SH2. Reserve ~u for decimal indices.
// Exclude pre-existing markers and member-name matches from this prototype.
const uuid = /[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}/g;
function dictionary(input: Lex, repeatsOnly = false) {
  const table = new Map<string, number>();
  function substitute(node: Lex, replace: (s: string) => string) {
    if (node.k === "str") node.v = replace(node.v);
    if (node.k === "arr" || node.k === "obj") for (const x of node.v.values()) substitute(x, replace);
  }
  const doc = parseLex(writeLex(input));
  const seen = new Set<string>(),
    repeats = new Set<string>();
  if (repeatsOnly)
    substitute(doc, (s) => {
      for (const id of s.match(uuid) ?? []) {
        if (seen.has(id)) repeats.add(id);
        seen.add(id);
      }
      return s;
    });
  substitute(doc, (s) => {
    assert(!s.includes("~u"));
    return s.replace(uuid, (value) => {
      if (repeatsOnly && !repeats.has(value)) return value;
      if (!table.has(value)) table.set(value, table.size);
      return "~u" + table.get(value) + ";";
    });
  });
  if (!table.size) return;
  assert(table.size < 65536);
  const data = Buffer.alloc(2 + 16 * table.size);
  data.writeUInt16BE(table.size);
  for (const [id, i] of table) data.write(id.replaceAll("-", ""), 2 + 16 * i, 16, "hex");
  return {
    text: writeLex(doc),
    data,
    restore(decoded: Lex) {
      substitute(decoded, (s) =>
        s.replace(/~u(\d+);/g, (_, n) => {
          assert(+n < data.readUInt16BE());
          const start = 2 + 16 * n;
          return data
            .toString("hex", start, start + 16)
            .replace(/^(.{8})(....)(....)(....)(.+)$/, "$1-$2-$3-$4-$5");
        }),
      );
      assert.deepEqual(diffLex(input, decoded), []);
    },
  };
}

assert(process.argv[2] && process.argv[3], "Usage: bun tools/review/capacity.ts MAIN_ASSETS PRIOR_ASSETS");
const main = await warm(process.argv[2]);
const current = await warm(process.cwd());
assert.deepEqual(
  main.metadata,
  (await Bun.file("measurements/proposal-bench/main-samples.json").json()).metadata,
);

// Replay the prior pinned modules even if the local installation still
// matches them. Never mistake changed candidate assets for the previous build.
const prior = await warm(process.argv[3]);
const previous = Bun.spawnSync(["git", "show", "cdd1db7:measurements/next/selected/assets.json"]);
assert.equal(previous.exitCode, 0);
assert.deepEqual(prior.metadata, JSON.parse(previous.stdout.toString()));
assert.deepEqual(
  current.metadata,
  (await Bun.file("measurements/proposal-bench/candidate-samples.json").json()).metadata,
);
const columns = [
  "family",
  "source",
  "variant",
  "sha256",
  "entries",
  "obs",
  "days",
  "leads",
  "samples",
  "sections",
  "omitted",
  "refs",
  "mainB",
  "mainMismatch",
  "priorB",
  "reviewB",
  "baseB",
  "euB",
  "uuidCount",
  "dictionaryB",
  "repeatsB",
];
console.log(columns.join(","));
function measure(c: Case, variant: string, omitted = 0, refs = 0) {
  const { family, name, text } = c;
  const expected = parseLex(text);
  const {
    bundle: { entry },
  } = JSON.parse(text);
  let obs = 0,
    leads = 0,
    samples = 0,
    sections = 0;
  const days = new Set();
  for (const { resource: r } of entry) {
    if (r.resourceType === "Observation") obs++;
    const date = r.effectiveDateTime ?? r.effectivePeriod?.start;
    if (date) days.add(date.slice(0, 10));
    if (r.valueSampledData) {
      leads += r.valueSampledData.dimensions;
      samples += r.valueSampledData.data.trim().split(/\s+/).length;
    }
    if (r.resourceType === "Composition") sections += r.section?.length ?? 0;
  }
  function encode({ rt }: typeof current, pack = family, source = text) {
    const { bytes } = rt.encoder.encodeCard(source, { manifestHash: rt.manifestHashForDomain(pack) });
    const decoded = parseLex(rt.decoder.decodeCardRaw(bytes).text);
    const mismatch = diffLex(source === text ? expected : parseLex(source), decoded, 1)[0]?.path ?? "";
    if (rt !== main.rt) assert.equal(mismatch, "");
    return { size: packMerkleCard(bytes).length, decoded, mismatch };
  }
  const upstream = encode(main),
    size = encode(current).size;
  const side = dictionary(expected);
  let alternative, repeated;
  if (side) {
    const trial = encode(current, family, side.text);
    side.restore(trial.decoded);
    alternative = trial.size + side.data.length;
    const repeat = dictionary(expected, true);
    if (repeat) {
      const r = encode(current, family, repeat.text);
      repeat.restore(r.decoded);
      repeated = r.size + repeat.data.length;
    }
  }
  const row = [
    family,
    name,
    variant,
    digest(text),
    entry.length,
    obs,
    days.size,
    leads,
    samples,
    sections,
    omitted,
    refs,
    upstream.size,
    upstream.mismatch,
    encode(prior).size,
    size,
    family === "a0-baseline" ? size : encode(current, "a0-baseline").size,
    family === "ips-full" ? encode(current, "ips-eu").size : "",
    side?.data.readUInt16BE() ?? 0,
    alternative,
    repeated,
  ];
  assert(row.every((x) => !String(x).includes(",")));
  console.log(row.join(","));
}

const targets = [
  "stage2-90d",
  "us-polypharmacy-ips",
  "family-ppo-full",
  "stage3-periodontitis",
  "med-doses",
  "libre-14d",
  "full-childhood-0-to-18y",
  "poag-glaucoma-3yr",
  "wearable-6lead-limb",
];
const cases = (await corpus("samples")).filter((c) => targets.includes(c.name));
assert.equal(cases.length, targets.length);
for (const c of cases) {
  const { name, family, text } = c;
  const { bundle } = JSON.parse(text);
  measure(c, "original");
  const assess = compileShape(await Bun.file("cards/" + family + ".json").json());
  assert.equal(assess(bundle).match, "strict");
  const steps = recipes[family]?.[0];
  if (steps) {
    const p = preview(bundle, assess, steps, { mode: "strict" });
    assert.equal(p.assessment.match, "strict");
    assert.deepEqual(p.issues, []);
    if (p.changes.length)
      measure({ ...c, text: JSON.stringify({ bundle: p.bundle }) }, steps.map((s) => s.id).join("+"));
  }
  if (family === "cycle-log") {
    // Price a separate minute-of-day stream with a free empirical model
    // per medication. The clock-free probe still carries dates and offsets.
    const probe = JSON.parse(text);
    const counts = new Map<string, Map<string, number>>();
    for (const { resource: r } of probe.bundle.entry) {
      if (r.resourceType !== "MedicationStatement") continue;
      const code = r.medicationCodeableConcept.coding[0].code;
      const minutes = r.effectiveDateTime.slice(11, 16);
      const group = counts.get(code) ?? new Map<string, number>();
      group.set(minutes, (group.get(minutes) ?? 0) + 1);
      counts.set(code, group);
      r.effectiveDateTime = r.effectiveDateTime.replace(/T\d\d:\d\d/, "T00:00");
    }
    let bits = 0;
    for (const group of counts.values()) {
      const total = [...group.values()].reduce((a, b) => a + b);
      for (const n of group.values()) bits += n * Math.log2(total / n);
    }
    console.error("ideal medication clock bytes", bits / 8);
    measure({ ...c, text: JSON.stringify(probe) }, "midnight");
  }
  if (family === "cgm-agp") {
    // Counterfactual inputs isolate load from values, timestamps and wrapper.
    // Jitter adds a reproducible 0–59 seconds per slot with no offset change.
    for (const variant of ["flat", "jitter", "flat+jitter"]) {
      const probe = JSON.parse(text);
      const jitter = ctxFor(name, "seconds", "test", 20261212).r;
      let i = 0;
      for (const { resource: r } of probe.bundle.entry) {
        if (r.resourceType !== "Observation") continue;
        if (variant.includes("flat")) r.valueQuantity.value = 88;
        if (variant.includes("jitter")) {
          assert.match(r.effectiveDateTime, /:00-05:00$/);
          const seconds = String(Math.floor(jitter() * 60)).padStart(2, "0");
          r.effectiveDateTime = r.effectiveDateTime.replace(/:00-05:00$/, ":" + seconds + "-05:00");
        }
        i++;
      }
      assert.equal(i, 4019);
      measure({ ...c, text: JSON.stringify(probe) }, variant);
    }
  }
  if (!["bp-smbp", "cycle-log", "eye-exam", "growth-chart"].includes(family)) continue;
  function mutate(...names: string[]) {
    let b = bundle;
    for (const n of names) {
      b = PERTURBATIONS.find((p) => p.name === n)!.apply(b, ctxFor(name, n, "test", 20261212));
      assert(b && typeof b === "object");
    }
    return b;
  }
  for (const variant of [
    "entries-shuffled",
    "ids-uuid",
    "refs-urn-uuid",
    "coding-local-first",
    "ext-unknown",
    "coding-local-first+ext-unknown",
    "entries-shuffled+coding-local-first+ext-unknown",
    "ids-uuid+refs-urn-uuid",
  ]) {
    const b = mutate(...variant.split("+"));
    measure({ ...c, text: JSON.stringify({ bundle: b }) }, variant);
    if (variant === "entries-shuffled" && family === "cycle-log") {
      const ordered = orderCollection(JSON.stringify(b), cycleOrderId, cycleOrder, {
        incidental: true,
        addresses: "resource-index",
      });
      assert.equal(assess(JSON.parse(ordered.text)).match, "strict");
      measure({ ...c, text: '{"bundle":' + ordered.text + "}" }, cycleOrderId);
    }
  }
}
for (const c of await corpus("independent")) if (c.family === "ips-full") study(c);
for await (const c of extras("withheld"))
  if (c.family === "ips-full") study(c);
  else measure(c, "original");
for await (const c of extras("traces")) {
  if (!c.name.endsWith("/5s") && !c.name.endsWith("/3s")) continue;
  measure(c, "original");
  const probe = JSON.parse(c.text);
  for (const { resource: r } of probe.bundle.entry)
    r.valueSampledData.data = r.valueSampledData.data.replace(/-?\d+/g, "0");
  measure({ ...c, text: JSON.stringify(probe) }, "flat");
}
function study(c: Case) {
  measure(c, "original");
  for (const [omit, local] of [
    [true, false],
    [false, true],
    [true, true],
  ]) {
    const { text, omitted, rewritten } = summary(c.text, omit, local);
    measure(
      { ...c, text },
      [omit ? "structured" : "", local ? "local" : ""].filter(Boolean).join("+"),
      omitted,
      rewritten,
    );
  }
}

for (const release of [main, prior, current])
  console.error("decoder", release.metadata.decoder, release.rt.decoder.memoryBytes);
