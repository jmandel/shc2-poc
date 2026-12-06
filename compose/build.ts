#!/usr/bin/env bun
/**
 * build.ts — `bun compose/build.ts` builds the zero-server interactive Card Composer into compose/dist/:
 *   compose/dist/index.html, compose/dist/app.js, compose/dist/style.css
 *
 * Generates compose/src/generated/presets.ts containing:
 *  - All 6 baseline (`fhir-generic`) examples with BOTH pre-compressed Zstd-19+112K payloads
 *    (resource:# rewritten AND preserveIds) plus raw JSON for live editing
 *  - All 14 hash-addressed domain codec presets (`cycle-log` + 13 additional domain codecs)
 *    carrying BOTH pre-encoded fallback bytes (instant fast path) AND compact model JSON +
 *    `wasmSha256` for live in-browser `shc_encode` with embedded links or live model edits
 *  - All 4 demo linked-record targets from buildDemoIssuer(), each carrying clean plain-English
 *    labels, full FHIR entry counts & byte sizes, and its raw inner SHC2 card body
 *    (`remoteInnerB64` + `remoteCodecName`) so Compose can sign & bind linked records live
 */
import { mkdir, rm } from "node:fs/promises";
import { readFileSync } from "node:fs";
import { fillChrome } from "../site/nav.ts";
import { encodeGenericCard, encodeGenericPayload } from "../codecs/fhir-generic/encode.ts";
import { SAMPLES } from "../codecs/cycle-log/sample.ts";
import { normalize } from "../codecs/cycle-log/model.ts";
import { stringify, toBundle } from "../codecs/cycle-log/to-bundle.ts";
import { encodeModel, load as loadCycleLog, MODULE as CYCLE_LOG_MODULE } from "../codecs/cycle-log/codec-host.ts";
import { buildFullLongitudinalIpsBundle } from "../site/demo-ips-full-bundle.ts";
import { measureExtensions } from "../site/extensions.ts";
import { buildDemoIssuer, DEMO_ISSUER, DEMO_ISSUER_URL } from "../site/demo-issuer.ts";
import { kidPrefix8 } from "../src/auth.ts";
import { pack, packInnerBody, parse } from "../src/card.ts";
import { hex, sha256 } from "../src/host.ts";

const root = import.meta.dir;
const repo = `${root}/..`;
const dist = `${root}/dist`;

await mkdir(`${root}/src/generated`, { recursive: true });

// 1. Baseline codec (fhir-generic) presets (all 6 examples from codecs/fhir-generic/examples/)
const fhirGenericWasm = new Uint8Array(readFileSync(`${repo}/codecs/fhir-generic/fhir-generic.wasm`));
const fhirGenericWasmSha256Hex = hex(await sha256(fhirGenericWasm));
const GENERIC_PRESET_SPECS: {
  id: string;
  name: string;
  title: string;
  subtitle: string;
  offlineSummary: string;
  fhirVersion: string;
  file: string;
  shlinkOnly?: boolean;
}[] = [
  {
    id: "generic:childhood-immunizations-2020",
    name: "childhood-immunizations-2020",
    title: "Childhood Vaccine Record — Born 2020 (42 Doses incl. COVID-19, FHIR R4)",
    subtitle: "Full CDC birth-to-kindergarten schedule (HepB, RV, DTaP, Hib, PCV13, IPV, MMR, Varicella, HepA, 7 flu & 6 pediatric COVID-19 doses) in one QR.",
    offlineSummary: "Childhood vaccine record (42 doses)",
    fhirVersion: "FHIR R4",
    file: "codecs/fhir-generic/examples/childhood-immunizations-2020.json",
  },
  {
    id: "generic:immunization-4doses",
    name: "immunization-4doses",
    title: "4-Dose COVID-19 Immunization Record (FHIR R4)",
    subtitle: "Patient + 4 Immunizations with long HTTPS fullUrls — ideal for seeing resource:# savings.",
    offlineSummary: "4-dose COVID-19 immunization record",
    fhirVersion: "FHIR R4",
    file: "codecs/fhir-generic/examples/immunization-4doses.json",
  },
  {
    id: "generic:lab-bmp-cbc",
    name: "lab-bmp-cbc",
    title: "Basic Metabolic & CBC Lab Panel (FHIR R4)",
    subtitle: "DiagnosticReport + 10 LOINC lab Observations with urn:uuid references.",
    offlineSummary: "BMP + CBC lab panel (10 LOINC results)",
    fhirVersion: "FHIR R4",
    file: "codecs/fhir-generic/examples/lab-bmp-cbc.json",
  },
  {
    id: "generic:r5-medication-summary",
    name: "r5-medication-summary",
    title: "MedicationRequest Summary (FHIR R5 · 5.0.0)",
    subtitle: "Native FHIR R5 Bundle demonstrating FHIR-version-agnostic encoding & resource:# rewriting.",
    offlineSummary: "FHIR R5 medication summary",
    fhirVersion: "FHIR R5",
    file: "codecs/fhir-generic/examples/r5-medication-summary.json",
  },
  {
    id: "generic:ips-with-urls",
    name: "ips-with-urls",
    title: "IPS Summary with Mixed URLs & Contained Author (FHIR R4)",
    subtitle: "IPS document preserving #contained refs, external URLs, and Bundle.link while rewriting internal refs.",
    offlineSummary: "IPS summary card",
    fhirVersion: "FHIR R4 · IPS",
    file: "codecs/fhir-generic/examples/ips-with-urls.json",
  },
  {
    id: "generic:link-only",
    name: "link-only",
    title: "Link-Only Card (Zero Inline Health Data)",
    subtitle: "Compact link-only card (<100 B) — pair with a hash-listed card to authenticate the embedded link before any fetch.",
    offlineSummary: "Link-only card (zero inline health data)",
    fhirVersion: "Link-only",
    file: "codecs/fhir-generic/examples/shlink-only.json",
    shlinkOnly: true,
  },
];

const genericPresets = GENERIC_PRESET_SPECS.map((spec) => {
  const rawText = readFileSync(`${repo}/${spec.file}`, "utf8").trim();
  const parsed = JSON.parse(rawText);
  const origJsonBytes = Buffer.byteLength(JSON.stringify(parsed), "utf8");
  const entries = Array.isArray(parsed?.entry) ? parsed.entry.length : 0;

  if (spec.shlinkOnly) {
    return {
      id: spec.id,
      name: spec.name,
      title: spec.title,
      subtitle: spec.subtitle,
      offlineSummary: spec.offlineSummary,
      fhirVersion: spec.fhirVersion,
      shlinkOnly: true,
      rawJson: "",
      origJsonBytes,
      entries: 0,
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
    offlineSummary: spec.offlineSummary,
    fhirVersion: spec.fhirVersion,
    shlinkOnly: false,
    rawJson: rawText,
    origJsonBytes,
    entries,
    preparedJsonBytes: encRew.bundleJsonBytes,
    zstdRewrittenB64,
    zstdPreservedB64,
    rewrittenStats: encRew.prepareStats,
  };
});

// 2. Domain codec presets (all 14 hash-addressed domain codecs including cycle-log)
const cycleLogWasm = new Uint8Array(readFileSync(CYCLE_LOG_MODULE));
const cycleLogSha256 = await sha256(cycleLogWasm);
const cycleLogSha256Hex = hex(cycleLogSha256);
const cycleLogCodec = await loadCycleLog();
const copperIud = SAMPLES.find((s) => s.name === "copper-iud")!;
const copperModel = normalize(copperIud.model);
const copperModelJson = JSON.stringify(copperModel);
const copperEncoded = encodeModel(cycleLogCodec, copperModelJson);
if (copperEncoded.status !== 0) {
  throw new Error(`cycle-log/copper-iud encode failed: ${copperEncoded.text}`);
}
const copperCardBytes = pack({ codec: { sha256: cycleLogSha256 }, input: copperEncoded.bytes }).length;
const copperBundle = toBundle(copperIud.model);
const copperFhirBytes = Buffer.byteLength(stringify(copperBundle), "utf8");
const copperEntries = Array.isArray(copperBundle.entry) ? copperBundle.entry.length : 0;

function stripShlinkField(modelText: string): string {
  const parsed = JSON.parse(modelText);
  if (parsed && typeof parsed === "object" && !Array.isArray(parsed) && "shlink" in parsed) {
    delete parsed.shlink;
  }
  return JSON.stringify(parsed);
}

const measuredExtensions = await measureExtensions();
const DOMAIN_EXT_PICKS: {
  codecName: string;
  sampleName: string;
  title: string;
  subtitle: string;
  offlineSummary: string;
  defaultShlTargetId?: string;
}[] = [
  {
    codecName: "ips-full",
    sampleName: "us-polypharmacy-ips",
    title: "US Polypharmacy IPS (732k Termpack)",
    subtitle: "Complete US polypharmacy IPS Bundle compressed with 732k-term clinical dictionary.",
    offlineSummary: "US polypharmacy IPS summary",
    defaultShlTargetId: "ips-polypharmacy-full",
  },
  {
    codecName: "pgx-cpic",
    sampleName: "high-risk-multi",
    title: "14-Gene High-Risk PGx Panel (CPIC)",
    subtitle: "Multi-gene pharmacogenomic panel with 16 actionable CPIC drug-gene alerts.",
    offlineSummary: "14-gene PGx panel (16 CPIC alerts)",
    defaultShlTargetId: "pgx-full-report",
  },
  {
    codecName: "cgm-agp",
    sampleName: "clinic-3d-compact",
    title: "3-Day Clinic CGM / AGP Trace",
    subtitle: "864 lossless glucose readings expanding to full HL7 FHIR CGM IG Bundle.",
    offlineSummary: "3-day CGM preview (864 readings)",
    defaultShlTargetId: "cgm-14d-libre",
  },
  {
    codecName: "cgm-agp",
    sampleName: "libre-14d",
    title: "CGM / AGP — 14-day Libre trace (V32-L → V23-L w/ fitToBudget)",
    subtitle: "4,019 lossless 5-minute glucose readings (1,884 B · V32-L) — ideal for trying live QR Budget thinning.",
    offlineSummary: "14-day CGM trace (4,019 readings)",
    defaultShlTargetId: "cgm-14d-libre",
  },
  {
    codecName: "dental-chart",
    sampleName: "stage3-periodontitis",
    title: "Stage III Periodontitis Dental Chart",
    subtitle: "Full 32-tooth odontogram + 6-site periodontal probing depths and BOP.",
    offlineSummary: "32-tooth periodontal & dental chart",
  },
  {
    codecName: "ecg-strip",
    sampleName: "afib",
    title: "10-Second Atrial Fibrillation ECG Strip",
    subtitle: "Bit-exact lossless 10-second ECG waveform (MIT-BIH 201) expanding to SampledData.",
    offlineSummary: "10-second lossless AFib ECG strip",
  },
  {
    codecName: "bp-smbp",
    sampleName: "stage2-90d",
    title: "90-Day Home Blood Pressure Log (SMBP)",
    subtitle: "180 lossless morning/evening BP readings with Omron UDI and CardX averages.",
    offlineSummary: "90-day home BP log (180 readings)",
  },
  {
    codecName: "cied-implant",
    sampleName: "dual-chamber-pacemaker",
    title: "Dual-Chamber Pacemaker Wallet Card (CIED)",
    subtitle: "DDD pacemaker UDI, implanted leads, MRI conditional parameters, and telemetry.",
    offlineSummary: "Dual-chamber pacemaker wallet card",
  },
  {
    codecName: "adi-polst",
    sampleName: "selective-treatment-polst",
    title: "Selective-Treatment DNR POLST (ADI)",
    subtitle: "Portable resuscitation orders, healthcare proxy, and clinician attestation.",
    offlineSummary: "Selective-treatment DNR POLST orders",
  },
  {
    codecName: "insurance-card",
    sampleName: "medicare-advantage-hmo",
    title: "Medicare Advantage HMO Insurance Card",
    subtitle: "CARIN C4DIC coverage with PCP assignment, Part D RxBIN/PCN routing, and copays.",
    offlineSummary: "Medicare Advantage HMO coverage card",
  },
  {
    codecName: "eye-exam",
    sampleName: "normal-tension-glaucoma",
    title: "Glaucoma Exam & Progressive Vision Rx",
    subtitle: "6-visit bilateral IOP/VA/VF/RNFL trajectory paired with an active progressive glasses Rx.",
    offlineSummary: "6-visit glaucoma exam + progressive Rx",
  },
  {
    codecName: "oncology-mcode",
    sampleName: "colorectal-msi-h-immunotherapy",
    title: "MSI-H Colon Cancer Immunotherapy Passport (mCODE)",
    subtitle: "AJCC staging, somatic MSI-H biomarkers, pembrolizumab therapy, and irAE emergency Flag.",
    offlineSummary: "Oncology immunotherapy passport (mCODE)",
  },
  {
    codecName: "growth-chart",
    sampleName: "full-childhood-0-to-18y",
    title: "Pediatric Growth Curve 0–18 Years",
    subtitle: "30 well-child anthropometric visits with deterministic integer-computed BMI.",
    offlineSummary: "Pediatric growth curve (30 visits, 0–18y)",
  },
  {
    codecName: "genetic-pedigree",
    sampleName: "lynch-syndrome-4gen",
    title: "4-Generation Lynch Syndrome Pedigree",
    subtitle: "22-member family DAG with MSH2 variant segregation and hereditary cancer history.",
    offlineSummary: "4-gen Lynch syndrome pedigree (22 members)",
  },
];

const domainPresets = [
  {
    id: "domain:cycle-log/copper-iud",
    group: "hash-addressed" as const,
    codecName: "cycle-log",
    codecLabel: "Hash-addressed · cycle-log",
    sampleName: "copper-iud",
    title: "Cycle & Symptom Log — Copper IUD (18 months)",
    subtitle: `Hash-addressed cycle-log longitudinal record compressed to ${copperCardBytes} B.`,
    offlineSummary: "18-month cycle & symptom log",
    codecRef: { sha256Hex: cycleLogSha256Hex } as { id: number } | { sha256Hex: string },
    wasmSha256: cycleLogSha256Hex,
    modelJson: copperModelJson,
    inputB64: Buffer.from(copperEncoded.bytes).toString("base64"),
    fhirBytes: copperFhirBytes,
    entries: copperEntries,
  },
  ...DOMAIN_EXT_PICKS.map((pick) => {
    const ext = measuredExtensions.find((e) => e.name === pick.codecName);
    if (!ext) throw new Error(`Missing hash-addressed codec: ${pick.codecName}`);
    const sample = ext.samples.find((s) => s.name === pick.sampleName);
    if (!sample) throw new Error(`Missing sample ${pick.codecName}/${pick.sampleName}`);
    const parsedCard = parse(sample.cardRaw);
    return {
      id: `domain:${pick.codecName}/${pick.sampleName}`,
      group: "hash-addressed" as const,
      codecName: pick.codecName,
      codecLabel: `Hash-addressed · ${pick.codecName}`,
      sampleName: pick.sampleName,
      title: pick.title,
      subtitle: pick.subtitle,
      offlineSummary: pick.offlineSummary,
      ...(pick.defaultShlTargetId ? { defaultShlTargetId: pick.defaultShlTargetId } : {}),
      codecRef: { sha256Hex: ext.sha256 } as { id: number } | { sha256Hex: string },
      wasmSha256: ext.sha256,
      modelJson: stripShlinkField(sample.modelText),
      inputB64: Buffer.from(parsedCard.input).toString("base64"),
      fhirBytes: sample.bundleBytes,
      entries: sample.entries,
    };
  }),
];

// 3. Linked-record targets (with raw inner SHC2 bodies for live browser bound signing) + Demo Issuer metadata
const demoIssuer = await buildDemoIssuer(measuredExtensions);
const es384KeyFile = JSON.parse(readFileSync(`${repo}/site/demo-key-es384.jwk.json`, "utf8"));
const es384KidPrefix8Hex = hex(await kidPrefix8(demoIssuer.es384Kid));

function computeTargetStats(id: string): {
  remoteInnerB64: string;
  remoteCodecName: string;
  targetEntries: number;
  targetFhirBytes: number;
} {
  const byName = (name: string) => {
    const ext = measuredExtensions.find((e) => e.name === name);
    if (!ext) throw new Error(`Missing codec ${name} for linked-record target ${id}`);
    return ext;
  };
  if (id === "ips-polypharmacy-full") {
    const ipsFull = byName("ips-full");
    const offlineBundle = JSON.parse(ipsFull.samples.find((s) => s.name === "us-polypharmacy-ips")!.bundleText);
    const fullBundle = buildFullLongitudinalIpsBundle(offlineBundle);
    const fullJsonBytes = Buffer.byteLength(JSON.stringify(fullBundle), "utf8");
    const fullEntries = Array.isArray(fullBundle.entry) ? fullBundle.entry.length : 0;
    const encRemote = encodeGenericPayload({ bundle: fullBundle });
    const remoteInner = packInnerBody({ codec: { id: 1 }, input: encRemote });
    return {
      remoteInnerB64: Buffer.from(remoteInner).toString("base64"),
      remoteCodecName: "fhir-generic",
      targetEntries: fullEntries,
      targetFhirBytes: fullJsonBytes,
    };
  }
  if (id === "cgm-14d-libre") {
    const sample = byName("cgm-agp").samples.find((s) => s.name === "libre-14d")!;
    const remoteInner = packInnerBody(parse(sample.cardRaw));
    return {
      remoteInnerB64: Buffer.from(remoteInner).toString("base64"),
      remoteCodecName: "cgm-agp",
      targetEntries: sample.entries,
      targetFhirBytes: sample.bundleBytes,
    };
  }
  if (id === "pgx-full-report") {
    const sample = byName("pgx-cpic").samples.find((s) => s.name === "high-risk-multi")!;
    const remoteInner = packInnerBody(parse(sample.cardRaw));
    return {
      remoteInnerB64: Buffer.from(remoteInner).toString("base64"),
      remoteCodecName: "pgx-cpic",
      targetEntries: sample.entries,
      targetFhirBytes: sample.bundleBytes,
    };
  }
  if (id === "ips-ed-trauma") {
    const sample = byName("ips-full").samples.find((s) => s.name === "ed-trauma-transfer")!;
    const remoteInner = packInnerBody(parse(sample.cardRaw));
    return {
      remoteInnerB64: Buffer.from(remoteInner).toString("base64"),
      remoteCodecName: "ips-full",
      targetEntries: sample.entries,
      targetFhirBytes: sample.bundleBytes,
    };
  }
  throw new Error(`Unknown linked-record target: ${id}`);
}

/** Clean, plain-English clinical labels for embedded shlink.label defaults (zero crypto jargon). */
function cleanShlinkLabel(id: string, fallback: string): string {
  switch (id) {
    case "ips-ed-trauma":
      return "Full ED Trauma Transfer Summary + Labs";
    case "cgm-14d-libre":
      return "Full 14-Day CGM Trace (4,019 readings)";
    case "pgx-full-report":
      return "Complete PGx Report & Drug-Gene Dosing Guidance";
    case "ips-polypharmacy-full":
      return "Full Historical Health Summary";
    default:
      return fallback;
  }
}

function targetSubtitle(id: string, fallback: string): string {
  switch (id) {
    case "ips-polypharmacy-full":
      return "3-year labs, Echo/ECG/CXR reports, full medication & vaccine history, blood group, and CarePlan";
    case "cgm-14d-libre":
      return "Complete 14-day FreeStyle Libre glucose trace (4,019 lossless readings + AGP metrics)";
    case "pgx-full-report":
      return "Full 14-gene pharmacogenomic report with 16 actionable CPIC drug-gene dosing recommendations";
    case "ips-ed-trauma":
      return "ED trauma transfer summary with blood gas, troponin, implanted devices, and allergy alerts";
    default:
      return fallback;
  }
}

const shlTargets = demoIssuer.shlTargets.map((t) => {
  const maybe = t as typeof t & { remoteInnerB64?: string; remoteCodecName?: string };
  const stats = computeTargetStats(t.id);
  return {
    id: t.id,
    title: cleanShlinkLabel(t.id, t.title),
    subtitle: targetSubtitle(t.id, t.subtitle),
    url: t.url,
    key: t.key,
    flag: t.flag,
    exp: t.exp,
    label: cleanShlinkLabel(t.id, t.label),
    remoteInnerB64: maybe.remoteInnerB64 ?? stats.remoteInnerB64,
    remoteCodecName: maybe.remoteCodecName ?? stats.remoteCodecName,
    targetEntries: stats.targetEntries,
    targetFhirBytes: stats.targetFhirBytes,
  };
});

await Bun.write(
  `${root}/src/generated/presets.ts`,
  `// Generated by compose/build.ts. Do not edit.\n` +
    `export interface GenericPreset {\n` +
    `  id: string;\n` +
    `  name: string;\n` +
    `  title: string;\n` +
    `  subtitle: string;\n` +
    `  offlineSummary: string;\n` +
    `  fhirVersion: string;\n` +
    `  shlinkOnly: boolean;\n` +
    `  rawJson: string;\n` +
    `  origJsonBytes: number;\n` +
    `  entries: number;\n` +
    `  preparedJsonBytes: number;\n` +
    `  zstdRewrittenB64: string;\n` +
    `  zstdPreservedB64: string;\n` +
    `  rewrittenStats: { rewrittenEntries: number; rewrittenRefs: number; strippedIds: number; savedBytes: number };\n` +
    `}\n\n` +
    `export interface DomainPreset {\n` +
    `  id: string;\n` +
    `  group: "hash-addressed";\n` +
    `  codecName: string;\n` +
    `  codecLabel: string;\n` +
    `  sampleName: string;\n` +
    `  title: string;\n` +
    `  subtitle: string;\n` +
    `  offlineSummary: string;\n` +
    `  defaultShlTargetId?: string;\n` +
    `  codecRef: { id: number } | { sha256Hex: string };\n` +
    `  wasmSha256: string;\n` +
    `  modelJson: string;\n` +
    `  inputB64: string;\n` +
    `  fhirBytes: number;\n` +
    `  entries: number;\n` +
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
    `  remoteInnerB64: string;\n` +
    `  remoteCodecName: string;\n` +
    `  targetEntries: number;\n` +
    `  targetFhirBytes: number;\n` +
    `}\n\n` +
    `export const FHIR_GENERIC_WASM_SHA256 = ${JSON.stringify(fhirGenericWasmSha256Hex)};\n\n` +
    `export const GENERIC_PRESETS: GenericPreset[] = ${JSON.stringify(genericPresets, null, 1)};\n\n` +
    `export const DOMAIN_PRESETS: DomainPreset[] = ${JSON.stringify(domainPresets, null, 1)};\n\n` +
    `export const SHL_TARGETS: ShlTargetPreset[] = ${JSON.stringify(shlTargets, null, 1)};\n\n` +
    `export const DEMO_ISSUER = ${JSON.stringify(DEMO_ISSUER)};\n` +
    `export const DEMO_ISSUER_URL = ${JSON.stringify(DEMO_ISSUER_URL)};\n` +
    `export const DEMO_ISSUER_KID = ${JSON.stringify(demoIssuer.kid)};\n` +
    `export const DEMO_ISSUER_ES384_KID = ${JSON.stringify(demoIssuer.es384Kid)};\n` +
    `export const DEMO_ES384_KID_PREFIX8_HEX = ${JSON.stringify(es384KidPrefix8Hex)};\n` +
    `/** DEMO-ONLY ECDSA P-384 (ES384) private JWK for live browser demo signing — NOT SECRET. */\n` +
    `export const DEMO_ES384_PRIVATE_JWK: JsonWebKey = ${JSON.stringify(es384KeyFile.privateJwk, null, 1)};\n`,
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
