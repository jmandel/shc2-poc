#!/usr/bin/env bun
/**
 * tools/gen-site-data.ts — Single build-time pure data generator for the React/Zustand/Bun web app.
 *
 * Computes shared measurements, demo issuer artifacts, codec pins, presets, and viewer cards ONCE,
 * writing typed JSON manifests into web/generated/ so both `bun web/pages/<app>/index.html`,
 * `bun web/dev.ts`, and `bun web/build.ts` consume one single source of truth.
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { prepareBundle } from "../codecs/fhir-generic/prepare.ts";
import { SAMPLES } from "../codecs/cycle-log/sample.ts";
import { stringify, stringifyCardContents, toBundle } from "../codecs/cycle-log/to-bundle.ts";
import { buildFullLongitudinalIpsBundle } from "../web/site/demo-ips-full-bundle.ts";
import { buildDemoIssuer, DEMO_ISSUER, DEMO_ISSUER_URL, type DemoIssuerBundle } from "../web/site/demo-issuer.ts";
import { sampleTitle } from "../web/site/shared/terms.ts";
import { kidPrefix8 } from "../src/auth.ts";
import { pack, packInnerBody, parse } from "../src/card.ts";
import { encodeCodec, FHIR_GENERIC_CODEC_ID, hex, RAW_CODEC_ID, runCodec, sha256 } from "../src/host.ts";
import { bytesToDigits } from "../src/transport.ts";
import {
  CYCLE_LOG_META,
  FHIR_GENERIC_EXAMPLES,
  measureExtensions,
  measureFhirGenericSamples,
  REPO_ROOT,
  type MeasuredExtensionCodec,
} from "./codec-catalog.ts";
import type { ComposeData } from "../web/core/compose/types.ts";
import type { ViewerData } from "../web/core/viewer/types.ts";
import type { MerkleV1SiteData, PackCatalog } from "../web/core/packs/types.ts";
import {
  buildPackCatalog,
  ensureMerklePackStore,
  loadMerkleV1Benchmarks,
} from "../web/site/merkle-packs.ts";

const GENERATED_DIR = join(REPO_ROOT, "web/generated");
const CYCLE_LOG_WASM_PATH = join(REPO_ROOT, CYCLE_LOG_META.module);
const CYCLE_LOG_TOOLS_WASM_PATH = join(REPO_ROOT, CYCLE_LOG_META.toolsModule);

/** Personas whose data lie mostly outside the built-in vocabularies (MODEL.md 7.2 h, i, s). */
export const OUT_OF_VOCABULARY = ["own-vocabulary", "wellness-diary", "text-tags"];

export interface CycleLogGeneratedData {
  codecSha256Hex: string;
  toolsSha256Hex: string;
  personas: { name: string; title: string; outOfVocabulary: boolean }[];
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

export interface SiteDataResult {
  extensions: MeasuredExtensionCodec[];
  demoIssuer: DemoIssuerBundle;
  fhirGenericMeasured: Awaited<ReturnType<typeof measureFhirGenericSamples>>;
  cycleLogWasm: Uint8Array;
  cycleLogSha256Bytes: Uint8Array;
  cycleLogSha256Hex: string;
  composeData: ComposeData;
  viewerData: ViewerData;
  cycleLogData: CycleLogGeneratedData;
  merkleBenchmarks: MerkleV1SiteData;
  packCatalog: PackCatalog;
  packsDir: string;
}

export async function generateSiteData(): Promise<SiteDataResult> {
  mkdirSync(GENERATED_DIR, { recursive: true });

  // Build / ensure MKV1 atomic pack store + 14-domain Merkle v1 benchmarks + catalog.json
  const packStore = ensureMerklePackStore({
    outDir: join(GENERATED_DIR, "packs"),
    allowStale: process.env.SHC2_ALLOW_STALE_PACKS === "1",
  });
  const merkleBenchmarks = loadMerkleV1Benchmarks();
  const packCatalog = buildPackCatalog({
    packsDir: packStore.packsDir,
    benchmarks: merkleBenchmarks,
  });
  const merkleManifestList = packCatalog.manifests.map((m) => ({
    domain: m.domain,
    id: m.id,
    sha256: m.sha256,
    alias: m.alias,
    overlayBytes: m.overlayBytes,
  }));

  const registry = JSON.parse(readFileSync(join(REPO_ROOT, "registry.json"), "utf8")) as {
    note: string;
    codecs: { id: number; name: string; builtin?: boolean; module?: string; summary: string; canonical?: boolean }[];
  };
  const rawId = registry.codecs.find((c) => c.name === "raw")?.id ?? RAW_CODEC_ID;
  const fhirGenericId = registry.codecs.find((c) => c.name === "fhir-generic")?.id ?? FHIR_GENERIC_CODEC_ID;

  const fhirGenericWasm = new Uint8Array(readFileSync(join(REPO_ROOT, "codecs/fhir-generic/fhir-generic.wasm")));
  const fhirGenericMod = await WebAssembly.compile(fhirGenericWasm);
  const fhirGenericWasmSha256Hex = hex(await sha256(fhirGenericWasm));

  const cycleLogWasm = new Uint8Array(readFileSync(CYCLE_LOG_WASM_PATH));
  const cycleLogSha256Bytes = await sha256(cycleLogWasm);
  const cycleLogSha256Hex = hex(cycleLogSha256Bytes);
  const cycleLogMod = await WebAssembly.compile(cycleLogWasm);

  const extensions = await measureExtensions();
  const demoIssuer = await buildDemoIssuer(extensions);
  const fhirGenericMeasured = await measureFhirGenericSamples(fhirGenericId);

  // --- Compose data ---
  const genericPresets = FHIR_GENERIC_EXAMPLES.map((spec) => {
    const rawText = readFileSync(join(REPO_ROOT, spec.file), "utf8").trim();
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

  const copperIud = SAMPLES.find((s) => s.name === "copper-iud")!;
  const copperModelJson = stringifyCardContents(copperIud.model);
  const copperEncoded = await encodeCodec(cycleLogMod, copperModelJson);
  const copperCardBytes = pack({ codec: { sha256: cycleLogSha256Bytes }, input: copperEncoded.bytes }).length;
  const copperBundle = toBundle(copperIud.model);
  const copperFhirBytes = Buffer.byteLength(stringify(copperBundle), "utf8");
  const copperEntries = Array.isArray(copperBundle.entry) ? copperBundle.entry.length : 0;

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
      const ext = extensions.find((e) => e.name === pick.codecName);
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

  const es384KeyFile = JSON.parse(readFileSync(join(REPO_ROOT, "web/site/demo-key-es384.jwk.json"), "utf8"));
  const es384KidPrefix8Hex = hex(await kidPrefix8(demoIssuer.es384Kid));

  async function computeTargetStats(id: string) {
    const byName = (name: string) => {
      const ext = extensions.find((e) => e.name === name);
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
      const rawText = readFileSync(join(REPO_ROOT, "web/site/demo-ips-mikko-bundle.json"), "utf8");
      const bundle = JSON.parse(rawText);
      const encRemote = (await encodeCodec(fhirGenericMod, { bundle })).bytes;
      const remoteInner = packInnerBody({ codec: { id: fhirGenericId }, input: encRemote });
      return {
        remoteInnerB64: Buffer.from(remoteInner).toString("base64"),
        remoteCodecName: "fhir-generic",
        targetEntries: Array.isArray(bundle.entry) ? bundle.entry.length : 0,
        targetFhirBytes: Buffer.byteLength(rawText, "utf8"),
      };
    }
    if (id === "cgm-14d-libre") {
      const sample = byName("cgm-agp").samples.find((s) => s.name === "libre-14d")!;
      return {
        remoteInnerB64: Buffer.from(packInnerBody(parse(sample.cardRaw))).toString("base64"),
        remoteCodecName: "cgm-agp",
        targetEntries: sample.entries,
        targetFhirBytes: sample.bundleBytes,
      };
    }
    if (id === "pgx-full-report") {
      const sample = byName("pgx-cpic").samples.find((s) => s.name === "high-risk-multi")!;
      return {
        remoteInnerB64: Buffer.from(packInnerBody(parse(sample.cardRaw))).toString("base64"),
        remoteCodecName: "pgx-cpic",
        targetEntries: sample.entries,
        targetFhirBytes: sample.bundleBytes,
      };
    }
    if (id === "ips-ed-trauma") {
      const sample = byName("ips-full").samples.find((s) => s.name === "ed-trauma-transfer")!;
      return {
        remoteInnerB64: Buffer.from(packInnerBody(parse(sample.cardRaw))).toString("base64"),
        remoteCodecName: "ips-full",
        targetEntries: sample.entries,
        targetFhirBytes: sample.bundleBytes,
      };
    }
    const verbatimBundleTargets: Record<string, string> = {
      "insurance-c4dic-full": "web/site/demo-c4dic-full-bundle.json",
      "oncology-mcode-jenny-m": "web/site/demo-mcode-jenny-m-bundle.json",
      "adi-polst-pacio-pmo": "web/site/demo-pacio-adi-pmo-bundle.json",
      "eye-exam-glaucoma-32": "web/site/demo-eyecare-glaucoma-bundle.json",
    };
    const rel = verbatimBundleTargets[id];
    if (rel) {
      const rawText = readFileSync(join(REPO_ROOT, rel), "utf8");
      const bundle = JSON.parse(rawText);
      const encRemote = (await encodeCodec(fhirGenericMod, { bundle })).bytes;
      const remoteInner = packInnerBody({ codec: { id: fhirGenericId }, input: encRemote });
      return {
        remoteInnerB64: Buffer.from(remoteInner).toString("base64"),
        remoteCodecName: "fhir-generic",
        targetEntries: Array.isArray(bundle.entry) ? bundle.entry.length : 0,
        targetFhirBytes: Buffer.byteLength(rawText, "utf8"),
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

  const composeData: ComposeData = {
    fhirGenericCodecId: fhirGenericId,
    fhirGenericWasmSha256: fhirGenericWasmSha256Hex,
    rawCodecId: rawId,
    genericPresets,
    domainPresets,
    shlTargets,
    demoIssuer: DEMO_ISSUER,
    demoIssuerUrl: DEMO_ISSUER_URL,
    demoIssuerKid: demoIssuer.kid,
    demoIssuerEs384Kid: demoIssuer.es384Kid,
    demoEs384KidPrefix8Hex: es384KidPrefix8Hex,
    demoEs384PrivateJwk: es384KeyFile.privateJwk,
    merkle: {
      a0BaselineHash: packCatalog.a0BaselineHash,
      decodeWasmUrl: "../wasm/shc2-merkle-decode.wasm",
      encodeWasmUrl: "../wasm/shc2-merkle-encode.wasm",
      manifests: merkleManifestList,
    },
  };

  // --- Viewer data ---
  const bundles = SAMPLES.map((s) => {
    const json = stringify(toBundle(s.model));
    return { name: s.name, title: s.title, json, bytes: Buffer.byteLength(json, "utf8") };
  });

  const codecEntries = await Promise.all(
    registry.codecs.map(async (c) => {
      if (c.builtin || !c.module) {
        return {
          id: c.id,
          name: c.name,
          builtin: true,
          sha256: "",
          url: "",
        };
      }
      const wasm = new Uint8Array(readFileSync(join(REPO_ROOT, c.module)));
      return {
        id: c.id,
        name: c.name,
        sha256: hex(await sha256(wasm)),
        url: `../codecs/${c.id}.wasm`,
        wasmBytes: wasm.length,
      };
    }),
  );

  const codecPins = [
    {
      name: "cycle-log",
      sha256: cycleLogSha256Hex,
      url: `../codecs/sha256/${cycleLogSha256Hex}.wasm`,
      wasmBytes: cycleLogWasm.length,
    },
  ];

  const cards = await Promise.all(
    SAMPLES.map(async (s, k) => {
      const encoded = await encodeCodec(cycleLogMod, stringifyCardContents(s.model));
      const decoded = await runCodec(cycleLogMod, encoded.bytes);
      if (stringify(decoded.bundle) !== bundles[k]!.json) {
        throw new Error(`${s.name}: the card does not decode to the sample Bundle`);
      }
      const packed = pack({ codec: { sha256: cycleLogSha256Bytes }, input: encoded.bytes });
      return { name: s.name, card: bytesToDigits(packed), cardBytes: packed.length };
    }),
  );

  const genericCards = fhirGenericMeasured.samples.map((s) => {
    const signed = demoIssuer.signedSamples[`fhir-generic/${s.name}`];
    return {
      name: s.name,
      title: s.title,
      subtitle: s.subtitle,
      fhirVersion: s.fhirVersion,
      card: signed?.digits ?? s.digits,
      cardBytes: signed?.cardBytes ?? s.zstdDefaultCardBytes,
      origJsonBytes: s.origJsonBytes,
      preparedJsonBytes: s.preparedJsonBytes,
      qrL: signed ? signed.qrL : s.qrL,
      rewrittenRefs: s.rewrittenRefs,
      strippedIds: s.strippedIds,
      savedBytes: s.savedBytes,
      shlinkOnly: !s.hasBundle && s.hasShlink,
      authMode: signed?.authMode ?? ("unsigned" as const),
    };
  });

  const extensionEntries = extensions.map((e) => ({
    name: e.name,
    title: e.title,
    paradigm: e.paradigm,
    summary: e.summary,
    featuredSample: e.featuredSample,
    sha256: e.sha256,
    wasmBytes: e.wasmBytes,
    samples: e.samples.map((s) => {
      const signed = demoIssuer.signedSamples[`${e.name}/${s.name}`];
      return {
        name: s.name,
        title: s.title,
        card: signed?.digits ?? s.digits,
        cardBytes: signed?.cardBytes ?? s.cardBytes,
        bundleBytes: s.bundleBytes,
        qrL: signed ? signed.qrL : s.qrL,
        authMode: signed?.authMode ?? ("unsigned" as const),
      };
    }),
  }));

  const demoShlPaths = demoIssuer.shlTargets.map((t) => new URL(t.url).pathname.replace(/^\/+/, ""));

  const viewerData: ViewerData = {
    samples: bundles.map(({ name, title, bytes }) => ({ name, title, bytes })),
    codecs: codecEntries,
    codecPins,
    cards,
    genericCards,
    extensions: extensionEntries,
    demoIssuer: DEMO_ISSUER,
    demoIssuerUrl: DEMO_ISSUER_URL,
    demoIssuerKid: demoIssuer.kid,
    demoIssuerEs384Kid: demoIssuer.es384Kid,
    demoJwks: JSON.parse(demoIssuer.jwksJson),
    demoShlPaths,
    demoCards: demoIssuer.cards,
    merkle: {
      a0BaselineHash: packCatalog.a0BaselineHash,
      decodeWasmUrl: "../wasm/shc2-merkle-decode.wasm",
      catalogUrl: "../packs/catalog.json",
      manifests: merkleManifestList,
    },
  };

  const cycleLogToolsWasm = new Uint8Array(readFileSync(CYCLE_LOG_TOOLS_WASM_PATH));
  const cycleLogToolsSha256Hex = hex(await sha256(cycleLogToolsWasm));
  const cycleLogData: CycleLogGeneratedData = {
    codecSha256Hex: cycleLogSha256Hex,
    toolsSha256Hex: cycleLogToolsSha256Hex,
    personas: SAMPLES.map((s) => ({
      name: s.name,
      title: sampleTitle(s.title),
      outOfVocabulary: OUT_OF_VOCABULARY.includes(s.name),
    })),
  };

  writeFileSync(join(GENERATED_DIR, "compose-data.json"), JSON.stringify(composeData, null, 1) + "\n");
  writeFileSync(join(GENERATED_DIR, "viewer-data.json"), JSON.stringify(viewerData, null, 1) + "\n");
  writeFileSync(join(GENERATED_DIR, "cycle-log-data.json"), JSON.stringify(cycleLogData, null, 1) + "\n");
  writeFileSync(join(GENERATED_DIR, "merkle-v1-data.json"), JSON.stringify(merkleBenchmarks, null, 2) + "\n");

  return {
    extensions,
    demoIssuer,
    fhirGenericMeasured,
    cycleLogWasm,
    cycleLogSha256Bytes,
    cycleLogSha256Hex,
    composeData,
    viewerData,
    cycleLogData,
    merkleBenchmarks,
    packCatalog,
    packsDir: packStore.packsDir,
  };
}

if (import.meta.main) {
  const res = await generateSiteData();
  console.log(
    `web/generated/: compose-data.json (${res.composeData.genericPresets.length} generic + ${res.composeData.domainPresets.length} domain + ${res.composeData.shlTargets.length} shl), viewer-data.json (${res.viewerData.demoCards.length} demo cards, ${res.viewerData.extensions.length} extensions), merkle-v1-data.json (${res.merkleBenchmarks.domains.length} domains), packs/catalog.json (${res.packCatalog.summary.domainManifestCount} manifests, ${res.packCatalog.summary.uniqueObjectCount} unique MKV1 objects)`,
  );
}
