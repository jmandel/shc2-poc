#!/usr/bin/env bun
/**
 * tools/gen-site-data.ts — Single build-time pure data generator for the React/Zustand/Bun web app.
 *
 * Computes shared measurements, demo issuer artifacts, codec pins, presets, and viewer cards ONCE,
 * writing typed JSON manifests into web/generated/ so both `bun web/pages/<app>/index.html`,
 * `bun web/dev.ts`, and `bun web/build.ts` consume one single source of truth.
 */
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { bundleJson } from "../src/bundle-json.ts";
import { SAMPLES } from "../codecs/cycle-log/sample.ts";
import { stringify, stringifyCardContents, toBundle } from "../codecs/cycle-log/to-bundle.ts";
import { buildDemoIssuer, DEMO_ISSUER, DEMO_ISSUER_URL, type DemoIssuerBundle } from "../web/site/demo-issuer.ts";
import { sampleTitle } from "../web/site/shared/terms.ts";
import { kidPrefix8 } from "../src/auth.ts";
import { MERKLE_CODEC_ID, pack } from "../src/card.ts";
import { hex, hexToBytes, RAW_CODEC_ID, sha256 } from "../src/host.ts";
import { getLocalMerkleRuntime } from "../src/merkle-local.ts";
import { bytesToDigits } from "../src/transport.ts";
import {
  cachedMerkleEncode,
  cachedMerkleRoundTrip,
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

/** Personas whose data lie mostly outside the built-in vocabularies (MODEL.md 7.2 h, i, s). */
export const OUT_OF_VOCABULARY = ["own-vocabulary", "wellness-diary", "text-tags"];

export interface CycleLogGeneratedData {
  codecSha256Hex: string;
  toolsSha256Hex: string;
  manifestHash: string;
  personas: { name: string; title: string; outOfVocabulary: boolean }[];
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
    subtitle: "Complete US polypharmacy International Patient Summary.",
    offlineSummary: "US polypharmacy IPS summary",
    defaultShlTargetId: "ips-polypharmacy-full",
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
    subtitle: "4,019 glucose readings at five-minute intervals. Try the 15-minute thinning recipe.",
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
    codecName: "growth-chart",
    sampleName: "full-childhood-0-to-18y",
    title: "Pediatric Growth Curve 0–18 Years",
    subtitle: "30 well-child height, weight, and head-circumference visits with computed BMI.",
    offlineSummary: "Pediatric growth curve (30 visits, 0–18y)",
  },
];

function cleanShlinkLabel(id: string, fallback: string): string {
  switch (id) {
    case "ips-ed-trauma":
      return "Full ED Trauma Transfer Summary + Labs";
    case "cgm-14d-libre":
      return "Full 14-Day CGM Trace (4,019 readings)";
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

  // Build / ensure MKV1 atomic pack store + catalog benchmarks + catalog.json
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
    overlayBytes: m.overlayBytes,
  }));

  const registry = JSON.parse(readFileSync(join(REPO_ROOT, "registry.json"), "utf8")) as {
    note: string;
    codecs: { id: number; name: string; builtin?: boolean; module?: string; summary: string; canonical?: boolean }[];
  };
  const rawId = registry.codecs.find((c) => c.name === "raw")?.id ?? RAW_CODEC_ID;
  const merkleId = registry.codecs.find((c) => c.name === "fhir")?.id ?? MERKLE_CODEC_ID;

  const merkleRt = await getLocalMerkleRuntime();
  const cycleLogManifestHash = merkleRt.manifestHashForDomain("cycle-log")!;
  const cycleLogWasm = merkleRt.decodeWasmBytes;
  const cycleLogSha256Hex = cycleLogManifestHash;
  const cycleLogSha256Bytes = hexToBytes(cycleLogSha256Hex);
  const merkleDecodeSha256Hex = merkleRt.decodeWasmSha256;

  const extensions = await measureExtensions();
  const demoIssuer = await buildDemoIssuer(extensions);
  const fhirGenericMeasured = await measureFhirGenericSamples(merkleId);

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
      };
    }
    const bundle = parsed.bundle ?? parsed;
    const origJsonBytes = Buffer.byteLength(bundleJson(rawText), "utf8");
    const entries = Array.isArray(bundle?.entry) ? bundle.entry.length : 0;
    return {
      id: spec.composeId,
      name: spec.composeName,
      title: spec.composeTitle,
      subtitle: spec.subtitle,
      offlineSummary: spec.offlineSummary,
      fhirVersion: spec.badge,
      shlinkOnly: false,
      rawJson: bundleJson(rawText, true),
      origJsonBytes,
      entries,
    };
  });

  const copperIud = SAMPLES.find((s) => s.name === "copper-iud")!;
  const copperModelJson = stringifyCardContents(copperIud.model);
  const copperEncoded = await cachedMerkleEncode("cycle-log", copperModelJson);
  const copperCardBytes = pack({ codec: { id: merkleId }, input: copperEncoded.bytes }).length;
  const copperBundle = toBundle(copperIud.model);
  const copperFhirBytes = Buffer.byteLength(stringify(copperBundle), "utf8");
  const copperEntries = Array.isArray(copperBundle.entry) ? copperBundle.entry.length : 0;

  const domainPresets = [
    {
      id: "domain:cycle-log/copper-iud",
      group: "hash-addressed" as const,
      codecName: "cycle-log",
      sampleName: "copper-iud",
      title: "Cycle & Symptom Log — Copper IUD (18 months)",
      subtitle: `18-month menstrual cycle and symptom log compressed to ${copperCardBytes} B.`,
      offlineSummary: "18-month cycle & symptom log",
      modelJson: copperModelJson,
      fhirBytes: copperFhirBytes,
      entries: copperEntries,
    },
    ...DOMAIN_EXT_PICKS.map((pick) => {
      const ext = extensions.find((e) => e.name === pick.codecName);
      if (!ext) throw new Error(`Missing domain pack: ${pick.codecName}`);
      const sample = ext.samples.find((s) => s.name === pick.sampleName);
      if (!sample) throw new Error(`Missing sample ${pick.codecName}/${pick.sampleName}`);
      return {
        id: `domain:${pick.codecName}/${pick.sampleName}`,
        group: "hash-addressed" as const,
        codecName: pick.codecName,
        sampleName: pick.sampleName,
        title: pick.title,
        subtitle: pick.subtitle,
        offlineSummary: pick.offlineSummary,
        ...(pick.defaultShlTargetId ? { defaultShlTargetId: pick.defaultShlTargetId } : {}),
        modelJson: bundleJson(sample.modelText),
        fhirBytes: sample.bundleBytes,
        entries: sample.entries,
      };
    }),
  ];

  const es384KeyFile = JSON.parse(readFileSync(join(REPO_ROOT, "web/site/demo-key-es384.jwk.json"), "utf8"));
  const es384KidPrefix8Hex = hex(await kidPrefix8(demoIssuer.es384Kid));

  const shlTargets = demoIssuer.shlTargets.map((t) => ({
    ...t,
    title: cleanShlinkLabel(t.id, t.title),
    subtitle: targetSubtitle(t.id, t.subtitle),
    label: cleanShlinkLabel(t.id, t.label),
  }));

  const shapeDir = join(REPO_ROOT, "cards");
  const shapes = readdirSync(shapeDir).filter((name) => name.endsWith(".json")).sort()
    .map((name) => JSON.parse(readFileSync(join(shapeDir, name), "utf8")));

  const composeData: ComposeData = {
    shapes,
    fhirGenericCodecId: merkleId,
    fhirGenericWasmSha256: merkleDecodeSha256Hex,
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
      const url = c.name === "fhir" ? "../wasm/shc2-merkle-decode.wasm" : `../codecs/${c.id}.wasm`;
      return {
        id: c.id,
        name: c.name,
        sha256: hex(await sha256(wasm)),
        url,
        wasmBytes: wasm.length,
      };
    }),
  );

  const codecPins: { name: string; sha256: string; url: string; wasmBytes: number }[] = [];

  const cards = await Promise.all(
    SAMPLES.map(async (s, k) => {
      const rt = await cachedMerkleRoundTrip("cycle-log", stringifyCardContents(s.model));
      if (stringify(rt.bundle) !== bundles[k]!.json) {
        throw new Error(`${s.name}: the card does not decode to the sample Bundle`);
      }
      const packed = pack({ codec: { id: merkleId }, input: rt.encBytes });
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
      cardBytes: signed?.cardBytes ?? s.cardBytes,
      origJsonBytes: s.origJsonBytes,
      qrL: signed ? signed.qrL : s.qrL,
      shlinkOnly: !s.hasBundle && s.hasShlink,
      authMode: signed?.authMode ?? ("unsigned" as const),
    };
  });

  const extensionEntries = extensions.map((e) => ({
    name: e.name,
    title: e.title,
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
    demoLists: Object.fromEntries(demoIssuer.files.flatMap(({ path, content }) => {
      const match = /^\.well-known\/shc2-hashes\/(.+)\.json$/.exec(path);
      return match ? [[match[1], content]] : [];
    })),
    demoShlPaths,
    demoCards: demoIssuer.cards,
    merkle: {
      a0BaselineHash: packCatalog.a0BaselineHash,
      decodeWasmUrl: "../wasm/shc2-merkle-decode.wasm",
      catalogUrl: "../packs/catalog.json",
      manifests: merkleManifestList,
    },
  };

  const cycleLogData: CycleLogGeneratedData = {
    codecSha256Hex: merkleRt.encodeWasmSha256,
    toolsSha256Hex: merkleRt.decodeWasmSha256,
    manifestHash: cycleLogManifestHash,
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
