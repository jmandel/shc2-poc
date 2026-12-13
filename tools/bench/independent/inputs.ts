// The six guides and both PhysioNet sources are evaluation-only. Never feed
// their strings, identifiers, codes or model statistics to the Pack generator.
import { createHash } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { REPO_ROOT } from "../../../src/merkle-local.ts";
import { codeableConcepts, rng, uuid } from "../../rigidity/fhir-walk.ts";
import { corpus } from "../corpora.ts";
import traces from "./traces.json";

export interface Case {
  family: string;
  name: string;
  text: string;
}
export const digest = (s: string | Buffer) => createHash("sha256").update(s).digest("hex");
const cache = process.env.FHIR_PACKAGES || join(homedir(), ".fhir/packages");
const guides = [
  "hl7.at.fhir.elga.aps.r4#1.0.0",
  "hl7.fhir.be.pss#1.1.0",
  "hl7.fhir.cz.lab#1.0.0",
  "medcom.fhir.dk.homecareobservation#1.2.2",
  "tw.gov.mohw.twcore#1.0.0",
  "hl7.fhir.uv.phd#2.0.0",
];

// Compare routine fields and local structure without volatile identifiers.
function fingerprint(text: string) {
  const { bundle } = JSON.parse(text);
  const patients = new Set<string>();
  for (const { resource: r } of bundle.entry ?? []) {
    if (r?.resourceType !== "Patient") continue;
    for (const n of r.name ?? []) {
      if (n.family && n.given?.length && r.birthDate)
        patients.add(digest([n.family, n.given[0], r.birthDate].join(" ").toLowerCase()));
    }
    for (const i of r.identifier ?? [])
      if (i.system && i.value) patients.add(digest([i.system, i.value].join("|")));
  }
  const values: string[] = [];
  function walk(v: unknown, path: string) {
    if (Array.isArray(v)) for (const x of v) walk(x, path);
    else if (v && typeof v === "object") {
      for (const [k, x] of Object.entries(v).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) {
        if (!["id", "fullUrl", "meta", "timestamp", "reference"].includes(k)) walk(x, path + "." + k);
      }
    } else values.push(path + "=" + String(v));
  }
  walk(bundle, "");
  return { patients, content: new Set(values) };
}

function overlap(a: Set<string>, b: Set<string>) {
  let count = 0;
  for (const x of a) if (b.has(x)) count++;
  return count;
}

export async function withheld() {
  const seen = [...(await corpus("samples")), ...(await corpus("independent"))].map((c) =>
    fingerprint(c.text)
  );
  const devCount = seen.length;
  const accepted: Case[] = [],
    excluded: Record<string, number> = {};
  for (const pkg of guides) {
    const path = join(cache, pkg, "package", "example");
    const files = readdirSync(path)
      .filter((f) => /^Bundle-.*\.json$/.test(f))
      .sort();
    if (!files.length) throw Error("Empty guide " + pkg);
    for (const [i, file] of files.entries()) {
      const text = '{"bundle":' + readFileSync(join(path, file), "utf8").trim() + "}";
      const { patients, content } = fingerprint(text);
      const duplicate = seen.some((prior, index) => {
        if (index < devCount && overlap(patients, prior.patients)) return true;
        const both = overlap(content, prior.content);
        return both >= 0.9 * (content.size + prior.content.size - both);
      });
      if (duplicate) {
        excluded[pkg] = (excluded[pkg] ?? 0) + 1;
        continue;
      }
      const family = pkg.startsWith("hl7.at.") ? "ips-full" : "a0-baseline";
      accepted.push({ family, name: pkg + "/" + (i + 1), text });
      seen.push({ patients, content });
    }
  }
  return { accepted, excluded };
}

function waveforms() {
  const inputs: Case[] = [];
  function read(key: string) {
    const b = readFileSync(join(REPO_ROOT, ".scratch/traces", key));
    if (digest(b) !== traces[key as keyof typeof traces]) throw Error("Unexpected trace digest " + key);
    return b;
  }
  let sample = 0;
  for (const file of Object.keys(traces).filter((k) => k.endsWith(".dat"))) {
    const [top, ...channels] = read(file.replace(".dat", ".hea")).toString().split("\n");
    const [, n, hz, frames] = top!.split(" ").map(Number);
    const data = read(file);
    const single = file.startsWith("ecgiddb/");
    if (hz !== 500 || n !== (single ? 2 : 12) || data.length !== 2 * n * frames!)
      throw Error("Header mismatch");
    const entries = channels.slice(0, single ? 1 : n).map((line, ch) => {
      const [, format, gain, , , first, check, , ...label] = line.split(/\s+/);
      const samples = Array.from({ length: frames! }, (_, i) => data.readInt16LE((i * n + ch) * 2));
      if (
        format !== "16" ||
        samples[0] !== Number(first) ||
        (samples.reduce((a, b) => a + b, 0) - Number(check)) & 65535
      )
        throw Error("Invalid WFDB channel");
      return { gain, label: label.join(" "), samples };
    });
    sample++;
    for (const [leads, seconds] of single
      ? ([
          [1, 2],
          [1, 5],
          [1, 20],
        ] as const)
      : ([
          [2, 1],
          [2, 3],
          [12, 10],
        ] as const)) {
      const entry = entries.slice(0, leads).map(({ gain, label, samples }) => ({
        resource: {
          resourceType: "Observation",
          status: "final",
          code: { text: label },
          extension: [{ url: "https://example.org/wfdb-gain", valueString: gain }],
          valueSampledData: {
            origin: { value: 0, unit: "ADC counts" },
            period: 2,
            dimensions: 1,
            data: samples.slice(0, seconds * 500).join(" "),
          },
        },
      }));
      inputs.push({
        family: "ecg-strip",
        name: [file.split("/")[0], sample, leads + "ch", seconds + "s"].join("/"),
        text: JSON.stringify({ bundle: { resourceType: "Bundle", type: "collection", entry } }),
      });
    }
  }
  return inputs;
}

// Synthetic transport stress cases only. This generator never processes issuer records.
function combinations(boundary = false) {
  const cases: Case[] = [];
  for (const seed of [117, 9401, 33409])
    for (const count of boundary ? [95, 100, 177, 184, 276, 286, 405, 413, 551, 559] : [14, 60, 180, 730])
      for (const sparse of [false, true])
        for (const style of ["bare", "coded", "interleaved", "all"]) {
          if (boundary && (sparse || style !== "all")) continue;
          const r = rng(seed),
            detail = style === "all" || style === "coded";
          const interleave = style === "all" || style === "interleaved";
          const prefix = "urn:uuid:" + uuid(r);
          const patient = {
            fullUrl: prefix,
            resource: { resourceType: "Patient", identifier: [{ value: String(seed) }] },
          };
          const entry: unknown[] = [patient];
          for (let i = 0; i < count; i++) {
            const alt = sparse && i % 3 === 0;
            const hours = sparse ? (2 * i - (i % 4)) * 24 : Math.floor(i / 2) * 12;
            const stamp = new Date(
              Date.UTC(2020, 0, 1, hours, 0, 0, detail ? (i * 7) % 1000 : 0)
            ).toISOString();
            const date = detail && i % 2 ? stamp.replace("Z", "+00:00") : stamp;
            const coding = [{ system: "http://loinc.org", code: "85354-9" }];
            if (detail) coding.unshift({ system: "https://example.org/local", code: "BP" });
            const component = ["8480-6", "8462-4"].map((code, j) => ({
              code: { coding: [{ system: "http://loinc.org", code }] },
              valueQuantity: {
                system: "http://unitsofmeasure.org",
                code: "mm[Hg]",
                unit: alt ? "mmHg" : "mm[Hg]",
                value: Math.floor(r() * 25) + 110 - 40 * j,
              },
            }));
            entry.push({
              resource: {
                resourceType: "Observation",
                status: "final",
                code: { coding },
                subject: { reference: prefix },
                ...(!(sparse && i % 7 === 0) ? { effectiveDateTime: date } : {}),
                ...(detail
                  ? { extension: [{ url: "https://example.org/custom", valueString: "device-" + (i % 2) }] }
                  : {}),
                component,
              },
            });
            if (interleave && i % 5 === 0)
              entry.push({
                resource: {
                  resourceType: "FutureReading",
                  id: "e-" + i,
                  value: [seed, i],
                  text: {
                    status: "additional",
                    div: '<div xmlns="http://www.w3.org/1999/xhtml">測定 ' + i + "</div>",
                  },
                },
              });
          }
          cases.push({
            family: "bp-smbp",
            name: [seed, count, sparse ? "sparse" : "dense", style].join("/"),
            text: JSON.stringify({ bundle: { resourceType: "Bundle", type: "collection", entry } }),
          });
        }
  return cases;
}

// One compact case per Pack, plus three longer histories. Keep the exact
// original Coding order relative to itself, and reuse each mapping per system.
const compact = new Set([
  "a0-baseline/immunization-4doses",
  "bp-smbp/minimal-7d",
  "bp-smbp/stage2-90d",
  "cgm-agp/clinic-3d-compact",
  "cycle-log/minimal",
  "cycle-log/med-doses",
  "dental-chart/healthy-adult",
  "ecg-strip/wearable-6lead-limb",
  "eye-exam/minimal-screening",
  "growth-chart/minimal-newborn-6m",
  "growth-chart/short-stature-endocrine-workup",
  "insurance-card/minimal-pharmacy-card",
  "ips-full/oncology-traveler",
  "ips-eu/mikko-virtanen-eu-ips",
]);
async function* codingSeries() {
  for (const c of await corpus("samples")) {
    if (!compact.has(c.family + "/" + c.name)) continue;
    for (const strategy of ["single", "first", "last"])
      for (const n of [1, 2, 5, 10]) {
        const doc = JSON.parse(c.text);
        const targets = codeableConcepts(doc.bundle);
        if (!targets.length) throw Error("No codeable concepts in " + c.name);
        const map = new Map<string, number>();
        for (const cc of strategy === "single" ? targets.slice(0, 1) : targets) {
          const { system, code } = cc.coding[0];
          const key = JSON.stringify([system, code]);
          if (!map.has(key)) map.set(key, map.size + 1000);
          const entries = Array.from({ length: n }, (_, i) => ({
            system: "https://example.org/local/" + (1 + i),
            code: "L" + (1 + i) + "-" + map.get(key),
          }));
          if (strategy === "first") cc.coding.unshift(...entries);
          else cc.coding.push(...entries);
        }
        yield { ...c, name: c.name + "/" + strategy + "/" + n, text: JSON.stringify(doc) };
      }
  }
}

export async function* extras(mode: string): AsyncGenerator<Case> {
  if (mode === "coding") return yield* codingSeries();
  if (mode === "withheld") return yield* (await withheld()).accepted;
  if (mode === "traces") return yield* waveforms();
  if (mode === "boundary") return yield* combinations(true);
  if (mode === "combinations") return yield* combinations();
  throw Error("Unknown suite " + mode);
}
