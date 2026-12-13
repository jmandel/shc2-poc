// One checked source for the site, specification tables and publication checks.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { qrVersionForBytes } from "../src/transport.ts";

interface Sample {
  family: string;
  name: string;
  size: number;
  input: number;
  mismatch?: string[];
}

type Timing = Pick<Sample, "family" | "name"> & { enc: number; dec: number };
type Control = { pack: string; name: string; base: { unsigned: number }; original: { unsigned: number } };

function median(values: number[]) {
  values.sort((a, b) => a - b);
  const m = Math.floor(values.length / 2);
  if (!values.length) throw Error("No measurements");
  return values.length % 2 ? values[m]! : (values[m - 1]! + values[m]!) / 2;
}

export function packResults(root: string) {
  const load = (name: string) => JSON.parse(readFileSync(join(root, name + ".json"), "utf8"));
  const read = (file: string) => load("measurements/proposal-bench/current-" + file);
  const { rows, metadata } = read("samples") as {
    rows: Sample[];
    metadata: { encoder: string; decoder: string; storeBytes: number; manifests: Record<string, string> };
  };
  const timings: Timing[] = read("samples-ms").timing;
  const controls: Control[] = load("measurements/card-shapes");
  const registry: typeof import("../registry.json") = load("registry");
  const samples = rows.map((row, i) => {
    const time = timings[i], base = controls[i];
    if (row.mismatch?.length || !time || !base || !base.base.unsigned || base.original.unsigned !== row.size ||
      time.family !== row.family || time.name !== row.name || base.pack !== row.family || base.name !== row.name)
      throw Error("Mismatched benchmark rows for " + row.name);
    return { ...row, ...time, base: base.base.unsigned };
  });
  const domains = registry.merkle.manifests.map((m) => {
    const group = samples.filter((r) => r.family === m.domain);
    const size = median(group.map((r) => r.size));
    return {
      domain: m.domain,
      manifestKey: m.key,
      manifestHash: metadata.manifests[m.key]!,
      sampleCount: group.length,
      overlayBytes: m.overlayBytes,
      overlayKb: m.overlayBytes / 1024,
      medianFhirBytes: median(group.map((r) => r.input)),
      medianA0Bytes: median(group.map((r) => r.base)),
      medianA4_32Bytes: size,
      qrVersionA4_32: qrVersionForBytes(Math.ceil(size)),
      encMsMedian: median(group.map((r) => r.enc)),
      decMsMedian: median(group.map((r) => r.dec)),
    };
  });
  const p95 = (xs: number[]) => xs.sort((a,b) => a-b)[Math.ceil(.95 * xs.length)-1]!;
  return {
    domains, metadata, bundlesVerified: samples.length,
    totals: {
      storeBytes: metadata.storeBytes,
      encMsMedian: median(samples.map((r) => r.enc)),
      decMsMedian: median(samples.map((r) => r.dec)),
      encMsP95: p95(samples.map((r) => r.enc)),
      decMsP95: p95(samples.map((r) => r.dec)),
    },
  };
}
