#!/usr/bin/env bun
/**
 * build.ts — `bun compose/build.ts` builds the zero-server interactive Card Composer into compose/dist/:
 *   compose/dist/index.html, compose/dist/app.js, compose/dist/style.css
 *
 * Generates compose/src/generated/presets.ts containing:
 *  - All 6 baseline (`fhir-generic`) examples carrying raw FHIR JSON + `prepareBundle` metrics
 *    for live in-browser `fhir-generic.wasm` (`shc_encode`) compression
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
import { prepareBundle } from "../codecs/fhir-generic/prepare.ts";
import { SAMPLES } from "../codecs/cycle-log/sample.ts";
import { stringify, stringifyCardContents, toBundle } from "../codecs/cycle-log/to-bundle.ts";
import { buildFullLongitudinalIpsBundle } from "../site/demo-ips-full-bundle.ts";
import {
  FHIR_GENERIC_EXAMPLES,
  measureExtensions,
  type MeasuredExtensionCodec,
} from "../tools/codec-catalog.ts";
import { buildDemoIssuer, DEMO_ISSUER, DEMO_ISSUER_URL, type DemoIssuerBundle } from "../site/demo-issuer.ts";
import { kidPrefix8 } from "../src/auth.ts";
import { pack, packInnerBody, parse } from "../src/card.ts";
import { encodeCodec, FHIR_GENERIC_CODEC_ID, hex, sha256 } from "../src/host.ts";

const root = import.meta.dir;
const repo = `${root}/..`;
const dist = `${root}/dist`;

export interface ComposeBuildContext {
  extensions?: MeasuredExtensionCodec[];
  demoIssuer?: DemoIssuerBundle;
}

function stripShlinkField(modelText: string): string {
  const parsed = JSON.parse(modelText);
  if (parsed && typeof parsed === "object" && !Array.isArray(parsed) && "shlink" in parsed) {
    delete parsed.shlink;
  }
  return JSON.stringify(parsed);
}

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
    title: "US Polypharmacy Patient Summary (IPS)",
    subtitle: "Complete US polypharmacy International Patient Summary compressed with an embedded clinical dictionary.",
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
    title: "14-Day FreeStyle Libre CGM Trace",
    subtitle: "4,019 lossless 5-minute glucose readings (1,884 B · Version 32-L) — great for testing live QR size trimming.",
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
    subtitle: "Lossless 10-second atrial fibrillation ECG waveform (MIT-BIH 201) expanding to a FHIR SampledData observation.",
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
    sampleName: "pacio-adi-pmo-hybrid-shl",
    title: "PACIO ADI 2.0 Portable Medical Orders (POLST)",
    subtitle: "Offline QR resuscitation orders & healthcare proxy (Betsy Smith-Johnson), paired with the full PACIO ADI 2.0 PMO + wet-signed PDF.",
    offlineSummary: "PACIO ADI 2.0 POLST summary",
    defaultShlTargetId: "adi-polst-pacio-pmo",
  },
  {
    codecName: "insurance-card",
    sampleName: "c4dic-hybrid-shl",
    title: "CARIN Digital Insurance Card (Family PPO)",
    subtitle: "Offline QR summary with member/RxBIN routing and 16 benefit tiers, paired with a full CARIN C4DIC linked card.",
    offlineSummary: "CARIN C4DIC Family PPO summary",
    defaultShlTargetId: "insurance-c4dic-full",
  },
  {
    codecName: "eye-exam",
    sampleName: "eyecare-glaucoma-hybrid-shl",
    title: "Eyes on FHIR Glaucoma Exam (Eve Bill)",
    subtitle: "Offline QR IOP, BCVA, refraction & visual field summary, paired with the full 32-resource Eyes on FHIR exam + PDFs.",
    offlineSummary: "Eyes on FHIR glaucoma exam summary",
    defaultShlTargetId: "eye-exam-glaucoma-32",
  },
  {
    codecName: "oncology-mcode",
    sampleName: "mcode-jenny-m-hybrid-shl",
    title: "HL7 mCODE STU4 Breast Cancer Passport (Jenny M)",
    subtitle: "Offline QR TNM staging, ER/PR/HER2 biomarkers, PALB2 variant & therapies, paired with the full 40-resource mCODE STU4 chart.",
    offlineSummary: "HL7 mCODE STU4 oncology summary",
    defaultShlTargetId: "oncology-mcode-jenny-m",
  },
  {
    codecName: "growth-chart",
    sampleName: "full-childhood-0-to-18y",
    title: "Pediatric Growth Curve 0–18 Years",
    subtitle: "30 well-child height, weight, and head-circumference visits with computed BMI.",
    offlineSummary: "Pediatric growth curve (30 visits, 0–18y)",
  },
  {
    codecName: "genetic-pedigree",
    sampleName: "lynch-syndrome-4gen",
    title: "4-Generation Lynch Syndrome Pedigree",
    subtitle: "22-member family tree with MSH2 variant tracking and hereditary cancer history.",
    offlineSummary: "4-gen Lynch syndrome pedigree (22 members)",
  },
];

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

export async function buildCompose(ctx?: ComposeBuildContext): Promise<void> {
  await mkdir(`${root}/src/generated`, { recursive: true });

  // 1. Baseline codec (fhir-generic) presets (all 6 examples from tools/codec-catalog.ts)
  const registry = JSON.parse(readFileSync(`${repo}/registry.json`, "utf8")).codecs as { id: number; name: string }[];
  const fhirGenericId = registry.find((c) => c.name === "fhir-generic")?.id ?? FHIR_GENERIC_CODEC_ID;
  const fhirGenericWasm = new Uint8Array(readFileSync(`${repo}/codecs/fhir-generic/fhir-generic.wasm`));
  const fhirGenericMod = await WebAssembly.compile(fhirGenericWasm);
  const fhirGenericWasmSha256Hex = hex(await sha256(fhirGenericWasm));

  const genericPresets = FHIR_GENERIC_EXAMPLES.map((spec) => {
    const rawText = readFileSync(`${repo}/${spec.file}`, "utf8").trim();
    const parsed = JSON.parse(rawText);

    if (spec.shlinkOnly) {
      const origJsonBytes = Buffer.byteLength(JSON.stringify(parsed), "utf8");
      return {
        id: spec.composeId,
        name: spec.composeName,
        title: spec.composeTitle,
        subtitle: spec.subtitle,
        offlineSummary: spec.offlineSummary,
        fhirVersion: spec.badge,
        shlinkOnly: true,
        rawJson: "",
        origJsonBytes,
        entries: 0,
        preparedJsonBytes: 0,
        rewrittenStats: { rewrittenEntries: 0, rewrittenRefs: 0, strippedIds: 0, savedBytes: 0 },
      };
    }

    const bundle = parsed.bundle ?? parsed;
    const bundleJson = JSON.stringify(bundle, null, 2);
    const origJsonBytes = Buffer.byteLength(JSON.stringify(bundle), "utf8");
    const entries = Array.isArray(bundle?.entry) ? bundle.entry.length : 0;
    const prepared = prepareBundle(bundle, { preserveIds: false });
    const preparedJsonBytes = Buffer.byteLength(JSON.stringify(prepared.bundle), "utf8");

    return {
      id: spec.composeId,
      name: spec.composeName,
      title: spec.composeTitle,
      subtitle: spec.subtitle,
      offlineSummary: spec.offlineSummary,
      fhirVersion: spec.badge,
      shlinkOnly: false,
      rawJson: bundleJson,
      origJsonBytes,
      entries,
      preparedJsonBytes,
      rewrittenStats: prepared.stats,
    };
  });

  // 2. Domain codec presets (all 14 hash-addressed domain codecs including cycle-log)
  const cycleLogWasm = new Uint8Array(readFileSync(`${repo}/codecs/cycle-log/cycle-log.wasm`));
  const cycleLogSha256 = await sha256(cycleLogWasm);
  const cycleLogSha256Hex = hex(cycleLogSha256);
  const copperIud = SAMPLES.find((s) => s.name === "copper-iud")!;
  const copperModelJson = stringifyCardContents(copperIud.model);
  const copperEncoded = await encodeCodec(cycleLogWasm, copperModelJson);
  const copperCardBytes = pack({ codec: { sha256: cycleLogSha256 }, input: copperEncoded.bytes }).length;
  const copperBundle = toBundle(copperIud.model);
  const copperFhirBytes = Buffer.byteLength(stringify(copperBundle), "utf8");
  const copperEntries = Array.isArray(copperBundle.entry) ? copperBundle.entry.length : 0;

  const measuredExtensions = ctx?.extensions ?? (await measureExtensions());
  const domainPresets = [
    {
      id: "domain:cycle-log/copper-iud",
      group: "hash-addressed" as const,
      codecName: "cycle-log",
      codecLabel: "Hash-addressed · cycle-log",
      sampleName: "copper-iud",
      title: "Cycle & Symptom Log — Copper IUD (18 months)",
      subtitle: `18-month menstrual cycle and symptom log compressed to ${copperCardBytes} B.`,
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
  const demoIssuer = ctx?.demoIssuer ?? (await buildDemoIssuer(measuredExtensions));
  const es384KeyFile = JSON.parse(readFileSync(`${repo}/site/demo-key-es384.jwk.json`, "utf8"));
  const es384KidPrefix8Hex = hex(await kidPrefix8(demoIssuer.es384Kid));

  async function computeTargetStats(id: string): Promise<{
    remoteInnerB64: string;
    remoteCodecName: string;
    targetEntries: number;
    targetFhirBytes: number;
  }> {
    const byName = (name: string) => {
      const ext = measuredExtensions.find((e) => e.name === name);
      if (!ext) throw new Error(`Missing codec ${name} for linked-record target ${id}`);
      return ext;
    };
    if (id === "ips-polypharmacy-full") {
      const ipsFull = byName("ips-full");
      const offlineDecoded = JSON.parse(ipsFull.samples.find((s) => s.name === "us-polypharmacy-ips")!.bundleText);
      const offlineBundle = offlineDecoded.bundle ?? offlineDecoded;
      const fullBundle = buildFullLongitudinalIpsBundle(offlineBundle);
      const fullJsonBytes = Buffer.byteLength(JSON.stringify(fullBundle), "utf8");
      const fullEntries = Array.isArray(fullBundle.entry) ? fullBundle.entry.length : 0;
      const encRemote = (await encodeCodec(fhirGenericMod, { bundle: prepareBundle(fullBundle).bundle })).bytes;
      const remoteInner = packInnerBody({ codec: { id: fhirGenericId }, input: encRemote });
      return {
        remoteInnerB64: Buffer.from(remoteInner).toString("base64"),
        remoteCodecName: "fhir-generic",
        targetEntries: fullEntries,
        targetFhirBytes: fullJsonBytes,
      };
    }
    if (id === "ips-mikko-eu-full") {
      const mikkoRawText = readFileSync(new URL("../site/demo-ips-mikko-bundle.json", import.meta.url), "utf8");
      const mikkoBundle = JSON.parse(mikkoRawText);
      const fullJsonBytes = Buffer.byteLength(mikkoRawText, "utf8");
      const fullEntries = Array.isArray(mikkoBundle.entry) ? mikkoBundle.entry.length : 0;
      const encRemote = (await encodeCodec(fhirGenericMod, { bundle: mikkoBundle })).bytes;
      const remoteInner = packInnerBody({ codec: { id: fhirGenericId }, input: encRemote });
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
    const verbatimBundleTargets: Record<string, string> = {
      "insurance-c4dic-full": "../site/demo-c4dic-full-bundle.json",
      "oncology-mcode-jenny-m": "../site/demo-mcode-jenny-m-bundle.json",
      "adi-polst-pacio-pmo": "../site/demo-pacio-adi-pmo-bundle.json",
      "eye-exam-glaucoma-32": "../site/demo-eyecare-glaucoma-bundle.json",
    };
    const verbatimRel = verbatimBundleTargets[id];
    if (verbatimRel) {
      const rawText = readFileSync(new URL(verbatimRel, import.meta.url), "utf8");
      const bundle = JSON.parse(rawText);
      const fullJsonBytes = Buffer.byteLength(rawText, "utf8");
      const fullEntries = Array.isArray(bundle.entry) ? bundle.entry.length : 0;
      const encRemote = (await encodeCodec(fhirGenericMod, { bundle })).bytes;
      const remoteInner = packInnerBody({ codec: { id: fhirGenericId }, input: encRemote });
      return {
        remoteInnerB64: Buffer.from(remoteInner).toString("base64"),
        remoteCodecName: "fhir-generic",
        targetEntries: fullEntries,
        targetFhirBytes: fullJsonBytes,
      };
    }
    throw new Error(`Unknown linked-record target: ${id}`);
  }

  const shlTargets = await Promise.all(
    demoIssuer.shlTargets.map(async (t) => {
      const maybe = t as typeof t & { remoteInnerB64?: string; remoteCodecName?: string };
      const stats = await computeTargetStats(t.id);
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
    }),
  );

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
      `export const FHIR_GENERIC_CODEC_ID = ${fhirGenericId};\n` +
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
      `export const DEMO_ES384_PRIVATE_JWK: JsonWebKey & { kid?: string } = ${JSON.stringify(es384KeyFile.privateJwk, null, 1)};\n`,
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
}

if (import.meta.main) {
  await buildCompose();
}
