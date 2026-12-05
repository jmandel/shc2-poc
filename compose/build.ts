#!/usr/bin/env bun
/**
 * build.ts — `bun compose/build.ts` builds the zero-server interactive Card Composer into compose/dist/:
 *   compose/dist/index.html, compose/dist/app.js, compose/dist/style.css
 *
 * Generates compose/src/generated/presets.ts containing:
 *  - All 5 Codec #1 (fhir-generic) examples with BOTH pre-compressed Zstd-19+112K payloads
 *    (resource:# rewritten AND preserveIds) plus raw JSON for live editing
 *  - Selected domain codec presets (cycle-log/copper-iud + 6 SHA-256 extensions) as pre-encoded
 *    inner card payloads ready for live Mode A / Mode E / Mode D post-quantum wrapping
 *  - All 4 real static encrypted demo-shl/*.jwe targets from buildDemoIssuer()
 */
import { mkdir, rm } from "node:fs/promises";
import { readFileSync } from "node:fs";
import { fillChrome } from "../site/nav.ts";
import { encodeGenericCard } from "../codecs/fhir-generic/encode.ts";
import { SAMPLES } from "../codecs/cycle-log/sample.ts";
import { normalize } from "../codecs/cycle-log/model.ts";
import { stringify, toBundle } from "../codecs/cycle-log/to-bundle.ts";
import { encodeModel, load as loadCycleLog } from "../codecs/cycle-log/codec-host.ts";
import { measureExtensions } from "../site/extensions.ts";
import { buildDemoIssuer, DEMO_ISSUER, DEMO_ISSUER_URL } from "../site/demo-issuer.ts";
import { parse } from "../src/card.ts";

const root = import.meta.dir;
const repo = `${root}/..`;
const dist = `${root}/dist`;

await mkdir(`${root}/src/generated`, { recursive: true });

// 1. Codec #1 (fhir-generic) presets (all 5 examples from codecs/fhir-generic/examples/)
const GENERIC_PRESET_SPECS: {
  id: string;
  name: string;
  title: string;
  subtitle: string;
  fhirVersion: string;
  file: string;
  shlinkOnly?: boolean;
}[] = [
  {
    id: "generic:immunization-4doses",
    name: "immunization-4doses",
    title: "4-Dose COVID-19 Immunization Record (FHIR R4)",
    subtitle: "Patient + 4 Immunizations with long HTTPS fullUrls — ideal for seeing resource:# savings.",
    fhirVersion: "FHIR R4",
    file: "codecs/fhir-generic/examples/immunization-4doses.json",
  },
  {
    id: "generic:lab-bmp-cbc",
    name: "lab-bmp-cbc",
    title: "Basic Metabolic & CBC Lab Panel (FHIR R4)",
    subtitle: "DiagnosticReport + 10 LOINC lab Observations with urn:uuid references.",
    fhirVersion: "FHIR R4",
    file: "codecs/fhir-generic/examples/lab-bmp-cbc.json",
  },
  {
    id: "generic:r5-medication-summary",
    name: "r5-medication-summary",
    title: "MedicationRequest Summary (FHIR R5 · 5.0.0)",
    subtitle: "Native FHIR R5 Bundle demonstrating FHIR-version-agnostic encoding & resource:# rewriting.",
    fhirVersion: "FHIR R5",
    file: "codecs/fhir-generic/examples/r5-medication-summary.json",
  },
  {
    id: "generic:ips-with-urls",
    name: "ips-with-urls",
    title: "IPS Summary with Mixed URLs & Contained Author (FHIR R4)",
    subtitle: "IPS document preserving #contained refs, external URLs, and Bundle.link while rewriting internal refs.",
    fhirVersion: "FHIR R4 · IPS",
    file: "codecs/fhir-generic/examples/ips-with-urls.json",
  },
  {
    id: "generic:shlink-only",
    name: "shlink-only",
    title: "1A SMART Health Link Only (Zero Inline PHI)",
    subtitle: "Compact pointer-only card (<100 B) — pair with Mode E to authenticate the Health Link before any fetch.",
    fhirVersion: "1A SHLink",
    file: "codecs/fhir-generic/examples/shlink-only.json",
    shlinkOnly: true,
  },
];

const genericPresets = GENERIC_PRESET_SPECS.map((spec) => {
  const rawText = readFileSync(`${repo}/${spec.file}`, "utf8").trim();
  const parsed = JSON.parse(rawText);
  const origJsonBytes = Buffer.byteLength(JSON.stringify(parsed), "utf8");

  if (spec.shlinkOnly) {
    return {
      id: spec.id,
      name: spec.name,
      title: spec.title,
      subtitle: spec.subtitle,
      fhirVersion: spec.fhirVersion,
      shlinkOnly: true,
      rawJson: "",
      origJsonBytes,
      preparedJsonBytes: 0,
      zstdRewrittenB64: "",
      zstdPreservedB64: "",
      rewrittenStats: { rewrittenEntries: 0, rewrittenRefs: 0, strippedIds: 0, savedBytes: 0 },
    };
  }

  const encRew = encodeGenericCard(parsed, { compress: "zstd", preserveIds: false });
  const encPres = encodeGenericCard(parsed, { compress: "zstd", preserveIds: true });
  // Byte 0 is the flags byte (0x01); bytes 1..end are the raw Zstd-19+112K frame
  const zstdRewrittenB64 = Buffer.from(encRew.payload.subarray(1)).toString("base64");
  const zstdPreservedB64 = Buffer.from(encPres.payload.subarray(1)).toString("base64");

  return {
    id: spec.id,
    name: spec.name,
    title: spec.title,
    subtitle: spec.subtitle,
    fhirVersion: spec.fhirVersion,
    shlinkOnly: false,
    rawJson: rawText,
    origJsonBytes,
    preparedJsonBytes: encRew.bundleJsonBytes,
    zstdRewrittenB64,
    zstdPreservedB64,
    rewrittenStats: encRew.prepareStats,
  };
});

// 2. Domain codec presets (Codec #2 cycle-log + 6 SHA-256 extensions)
const registry = JSON.parse(readFileSync(`${repo}/registry.json`, "utf8")).codecs as {
  id: number;
  name: string;
  module: string;
}[];
const cycleLogReg = registry.find((c) => c.name === "cycle-log")!;
const cycleLogCodec = await loadCycleLog();
const copperIud = SAMPLES.find((s) => s.name === "copper-iud")!;
const copperEncoded = encodeModel(cycleLogCodec, JSON.stringify(normalize(copperIud.model)));
if (copperEncoded.status !== 0) {
  throw new Error(`cycle-log/copper-iud encode failed: ${copperEncoded.text}`);
}
const copperFhirBytes = Buffer.byteLength(stringify(toBundle(copperIud.model)), "utf8");

const measuredExtensions = await measureExtensions();
const DOMAIN_EXT_PICKS: { codecName: string; sampleName: string; title: string; subtitle: string }[] = [
  {
    codecName: "ips-full",
    sampleName: "us-polypharmacy-ips",
    title: "US Polypharmacy IPS (732k Termpack)",
    subtitle: "Complete US polypharmacy IPS Bundle compressed with 732k-term clinical dictionary.",
  },
  {
    codecName: "vision-rx",
    sampleName: "progressive-prism",
    title: "Progressive Prism Vision Rx",
    subtitle: "Binocular eyeglass prescription with progressive add & prism diopters.",
  },
  {
    codecName: "pgx-cpic",
    sampleName: "high-risk-multi",
    title: "14-Gene High-Risk PGx Panel (CPIC)",
    subtitle: "Multi-gene pharmacogenomic panel with 16 actionable CPIC drug-gene alerts.",
  },
  {
    codecName: "cgm-agp",
    sampleName: "clinic-3d-compact",
    title: "3-Day Clinic CGM / AGP Trace",
    subtitle: "864 lossless glucose readings expanding to full HL7 FHIR CGM IG Bundle.",
  },
  {
    codecName: "dental-chart",
    sampleName: "stage3-periodontitis",
    title: "Stage III Periodontitis Dental Chart",
    subtitle: "Full 32-tooth odontogram + 6-site periodontal probing depths and BOP.",
  },
  {
    codecName: "ecg-strip",
    sampleName: "afib",
    title: "10-Second Atrial Fibrillation ECG Strip",
    subtitle: "Bit-exact lossless 10-second ECG waveform (MIT-BIH 201) expanding to SampledData.",
  },
];

const domainPresets = [
  {
    id: "domain:cycle-log/copper-iud",
    group: "cycle-log" as const,
    codecName: "cycle-log",
    codecLabel: `Codec #${cycleLogReg.id} · cycle-log`,
    sampleName: "copper-iud",
    title: "Cycle & Symptom Log — Copper IUD (18 months)",
    subtitle: "Registered Codec #2 longitudinal cycle record compressed to ~300 B.",
    codecRef: { id: cycleLogReg.id } as { id: number } | { sha256Hex: string },
    inputB64: Buffer.from(copperEncoded.bytes).toString("base64"),
    fhirBytes: copperFhirBytes,
  },
  ...DOMAIN_EXT_PICKS.map((pick) => {
    const ext = measuredExtensions.find((e) => e.name === pick.codecName);
    if (!ext) throw new Error(`Missing extension codec: ${pick.codecName}`);
    const sample = ext.samples.find((s) => s.name === pick.sampleName);
    if (!sample) throw new Error(`Missing sample ${pick.codecName}/${pick.sampleName}`);
    const parsedCard = parse(sample.cardRaw);
    return {
      id: `domain:${pick.codecName}/${pick.sampleName}`,
      group: "extension" as const,
      codecName: pick.codecName,
      codecLabel: `SHA-256 · ${pick.codecName}`,
      sampleName: pick.sampleName,
      title: pick.title,
      subtitle: pick.subtitle,
      codecRef: { sha256Hex: ext.sha256 } as { id: number } | { sha256Hex: string },
      inputB64: Buffer.from(parsedCard.input).toString("base64"),
      fhirBytes: sample.bundleBytes,
    };
  }),
];

// 3. Static encrypted SHLink targets + Demo Issuer metadata
const demoIssuer = await buildDemoIssuer(measuredExtensions);

await Bun.write(
  `${root}/src/generated/presets.ts`,
  `// Generated by compose/build.ts. Do not edit.\n` +
    `export interface GenericPreset {\n` +
    `  id: string;\n` +
    `  name: string;\n` +
    `  title: string;\n` +
    `  subtitle: string;\n` +
    `  fhirVersion: string;\n` +
    `  shlinkOnly: boolean;\n` +
    `  rawJson: string;\n` +
    `  origJsonBytes: number;\n` +
    `  preparedJsonBytes: number;\n` +
    `  zstdRewrittenB64: string;\n` +
    `  zstdPreservedB64: string;\n` +
    `  rewrittenStats: { rewrittenEntries: number; rewrittenRefs: number; strippedIds: number; savedBytes: number };\n` +
    `}\n\n` +
    `export interface DomainPreset {\n` +
    `  id: string;\n` +
    `  group: "cycle-log" | "extension";\n` +
    `  codecName: string;\n` +
    `  codecLabel: string;\n` +
    `  sampleName: string;\n` +
    `  title: string;\n` +
    `  subtitle: string;\n` +
    `  codecRef: { id: number } | { sha256Hex: string };\n` +
    `  inputB64: string;\n` +
    `  fhirBytes: number;\n` +
    `}\n\n` +
    `export interface ShlTargetPreset {\n` +
    `  id: string;\n` +
    `  title: string;\n` +
    `  subtitle: string;\n` +
    `  url: string;\n` +
    `  key: string;\n` +
    `  flag: string;\n` +
    `  exp: number;\n` +
    `  label: string;\n` +
    `}\n\n` +
    `export const GENERIC_PRESETS: GenericPreset[] = ${JSON.stringify(genericPresets, null, 1)};\n\n` +
    `export const DOMAIN_PRESETS: DomainPreset[] = ${JSON.stringify(domainPresets, null, 1)};\n\n` +
    `export const SHL_TARGETS: ShlTargetPreset[] = ${JSON.stringify(demoIssuer.shlTargets, null, 1)};\n\n` +
    `export const DEMO_ISSUER = ${JSON.stringify(DEMO_ISSUER)};\n` +
    `export const DEMO_ISSUER_URL = ${JSON.stringify(DEMO_ISSUER_URL)};\n` +
    `export const DEMO_ISSUER_KID = ${JSON.stringify(demoIssuer.kid)};\n`,
);

// 4. Bundle compose/src/main.ts -> compose/dist/app.js + index.html + style.css
await rm(dist, { recursive: true, force: true });
await mkdir(dist, { recursive: true });

const built = await Bun.build({
  entrypoints: [`${root}/src/main.ts`],
  outdir: dist,
  naming: { entry: "app.js" },
  target: "browser",
  format: "esm",
  minify: true,
});
if (!built.success) {
  for (const log of built.logs) console.error(log);
  process.exit(1);
}

await Bun.write(`${dist}/index.html`, fillChrome(readFileSync(`${root}/static/index.html`, "utf8"), "compose", "../"));
await Bun.write(`${dist}/style.css`, Bun.file(`${root}/static/style.css`));

const appSize = (await Bun.file(`${dist}/app.js`).arrayBuffer()).byteLength;
console.log(
  `compose/dist/: index.html, style.css, app.js (${(appSize / 1024).toFixed(1)} KiB); generic presets: ${genericPresets.length}; domain presets: ${domainPresets.length}; shl targets: ${demoIssuer.shlTargets.length}`,
);
