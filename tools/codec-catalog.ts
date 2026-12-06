/**
 * tools/codec-catalog.ts — unified canonical registry, metadata, manifest/measurement schemas,
 * and memoized build-time measurement engine for all 15 codecs (`fhir-generic`, `cycle-log`,
 * and the 13 additional hash-addressed domain codecs).
 *
 * Shared across `tools/gen-docs.ts`, `tools/docs-check.ts`, `site/build.ts`, `site/codecs-page.ts`,
 * `site/evidence-page.ts`, `site/home.ts`, `viewer/build.ts`, and `compose/build.ts`.
 */
import { existsSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import * as zlib from "node:zlib";
import { pack } from "../src/card.ts";
import { encodeCodec, hex, LIMITS, runCodec, sha256, type CodecInfo } from "../src/host.ts";
import { bytesToDigits, qrVersionForBytes, toLinkText } from "../src/transport.ts";
import { prepareBundle } from "../codecs/fhir-generic/prepare.ts";
import type { FhirGenericInput } from "../codecs/fhir-generic/model.d.ts";
import { versionFor } from "../site/shared/qrfit.ts";

export const REPO_ROOT = join(import.meta.dir, "..");

const utf8 = new TextEncoder();

/* ============================================================================
 * 1. Canonical 15-codec list & metadata
 * ========================================================================== */

export const ALL_CODECS = [
  "fhir-generic",
  "cycle-log",
  "ips-full",
  "ecg-strip",
  "cgm-agp",
  "dental-chart",
  "pgx-cpic",
  "bp-smbp",
  "cied-implant",
  "adi-polst",
  "insurance-card",
  "eye-exam",
  "oncology-mcode",
  "growth-chart",
  "genetic-pedigree",
] as const;

export type CodecName = (typeof ALL_CODECS)[number];
export type DomainCodecName = Exclude<CodecName, "fhir-generic">;

export interface CycleLogMeta {
  readonly name: "cycle-log";
  readonly title: string;
  readonly paradigm: string;
  readonly summary: string;
  readonly module: string;
  readonly toolsModule: string;
  readonly documents: string;
  readonly canonical: true;
}

export const CYCLE_LOG_META: CycleLogMeta = {
  name: "cycle-log",
  title: "Menstrual Cycle & Health Log",
  paradigm: "Canonical adaptive range coder + dominant grids + strpool (up to 10,000 days)",
  summary:
    "Longitudinal menstrual-cycle and health tracking spanning up to 10,000 days (bounded naturally by QR capacity): uniform FHIR-aligned entry arrays for bleeding and flow, pain, symptoms, basal and wearable temperature (with exclusions), fertility signs, wellbeing series, pill log, medications (with optional doses), contraception, pregnancy and breastfeeding intervals, procedures, screening answers, custom series, optional export timestamp, name and birth date.",
  module: "codecs/cycle-log/cycle-log.wasm",
  toolsModule: "codecs/cycle-log/cycle-log-tools.wasm",
  documents: "codecs/cycle-log/",
  canonical: true,
};

/* ============================================================================
 * 2. Unified manifest (`codec.json`) & measurements (`measurements/codecs.json`) schemas
 * ========================================================================== */

export interface CodecManifest {
  name: CodecName;
  addressing: "registered" | "hash-addressed";
  id: number | null;
  module: string;
  sha256: string;
  wasmBytes: number;
  brotliBytes: number;
  exports: string[];
  declaredMaxMemoryPages: number | null;
  canonical: boolean;
  fhirVersion: string;
  bundleType: string | null;
  hasEncode: boolean;
  preserveOriginalIds: boolean;
  shcInfo: CodecInfo;
  sampleCount: number;
}

export interface FhirGenericSampleMeasurement {
  name: string;
  file: string;
  origJsonBytes: number;
  preparedJsonBytes: number;
  payloadBytes: number;
  preserveIdsPayloadBytes: number;
  rawDeflateBytes: number;
  deflateQrL: number | null;
  cardBytes: number;
  preserveIdsCardBytes: number;
  qrL: number | null;
  qrM: number | null;
  fhirBytes: number;
  entries: number;
  ratio: number;
  decodeMs: number;
}

export interface DomainSampleMeasurement {
  name: string;
  title: string;
  file?: string;
  payloadBytes: number;
  cardBytes: number;
  qrL: number | null;
  qrM: number | null;
  fhirBytes: number;
  entries: number;
  deflateBytes: number;
  deflateQrL: number | null;
  fhirGenericBytes: number;
  fhirGenericQrL: number | null;
  ratio: number;
  decodeMs: number;
}

export type MeasurementSample = FhirGenericSampleMeasurement | DomainSampleMeasurement;

export interface DemoCardMeasurement {
  id: string;
  kind: string;
  modeBadge: string;
  title: string;
  codecName: string;
  cardBytes: number;
  qrL: number | null;
  isLinkForm: boolean;
  hashPrefix: string | null;
  shlPath: string | null;
  shlJweBytes: number | null;
}

export interface MeasurementsFile {
  qrForm: "viewer";
  codecs: {
    "fhir-generic": { samples: FhirGenericSampleMeasurement[] };
  } & Record<DomainCodecName, { samples: DomainSampleMeasurement[] }>;
  demoCards: DemoCardMeasurement[];
}

export function loadCodecManifest(name: string, root: string = REPO_ROOT): CodecManifest | null {
  const p = join(root, "codecs", name, "codec.json");
  if (!existsSync(p)) return null;
  return JSON.parse(readFileSync(p, "utf8")) as CodecManifest;
}

let cachedMeasurements: MeasurementsFile | null = null;

export function loadMeasurements(root: string = REPO_ROOT): MeasurementsFile {
  if (root === REPO_ROOT) {
    if (!cachedMeasurements) {
      cachedMeasurements = JSON.parse(
        readFileSync(join(root, "measurements/codecs.json"), "utf8"),
      ) as MeasurementsFile;
    }
    return cachedMeasurements;
  }
  return JSON.parse(readFileSync(join(root, "measurements/codecs.json"), "utf8")) as MeasurementsFile;
}

export function getMeasuredSamples(measurements: MeasurementsFile, codecName: string): MeasurementSample[] {
  const entry = (measurements.codecs as Record<string, { samples: MeasurementSample[] } | undefined>)[codecName];
  return entry?.samples ?? [];
}

/* ============================================================================
 * 3. Baseline (`fhir-generic`) showcase catalog & memoized measurement
 * ========================================================================== */

export interface FhirGenericExampleSpec {
  /** Canonical sample name matching `codecs/fhir-generic/examples/<name>.json`. */
  readonly name: string;
  /** Preset ID used in Card Composer (`generic:<slug>`). */
  readonly composeId: string;
  /** Preset slug used in Card Composer (`link-only` for `shlink-only`, otherwise `name`). */
  readonly composeName: string;
  /** Repository-relative path to the example JSON file. */
  readonly file: string;
  /** Concise title for Viewer and Codec hub tables. */
  readonly title: string;
  /** Descriptive title for Card Composer dropdown. */
  readonly composeTitle: string;
  /** One-sentence description shown in Viewer and Composer. */
  readonly subtitle: string;
  /** Short plain-English offline card summary for Composer. */
  readonly offlineSummary: string;
  /** FHIR version / card kind label for Viewer and Codec hub. */
  readonly fhirVersion: string;
  /** Short badge label for Composer (`"Link-only"` for `shlink-only`, otherwise `fhirVersion`). */
  readonly badge: string;
  /** Whether the example carries only an embedded SMART Health Link (no inline FHIR Bundle). */
  readonly shlinkOnly?: boolean;
}

export const FHIR_GENERIC_EXAMPLES: readonly FhirGenericExampleSpec[] = [
  {
    name: "childhood-immunizations-2020",
    composeId: "generic:childhood-immunizations-2020",
    composeName: "childhood-immunizations-2020",
    file: "codecs/fhir-generic/examples/childhood-immunizations-2020.json",
    title: "Childhood Vaccine Record (Born 2020 · 42 Doses)",
    composeTitle: "Childhood Vaccine Record — Born 2020 (42 Doses incl. COVID-19, FHIR R4)",
    subtitle:
      "Full CDC birth-to-kindergarten schedule (HepB, RV, DTaP, Hib, PCV13, IPV, MMR, Varicella, HepA, 7 annual flu & 6 pediatric COVID-19 doses) in one QR code.",
    offlineSummary: "Childhood vaccine record (42 doses)",
    fhirVersion: "FHIR R4",
    badge: "FHIR R4",
  },
  {
    name: "immunization-4doses",
    composeId: "generic:immunization-4doses",
    composeName: "immunization-4doses",
    file: "codecs/fhir-generic/examples/immunization-4doses.json",
    title: "4-Dose Immunization Record",
    composeTitle: "4-Dose COVID-19 Immunization Record (FHIR R4)",
    subtitle: "FHIR R4 Patient + 4 Immunizations with long HTTPS fullUrls rewritten to resource:#.",
    offlineSummary: "4-dose COVID-19 immunization record",
    fhirVersion: "FHIR R4",
    badge: "FHIR R4",
  },
  {
    name: "lab-bmp-cbc",
    composeId: "generic:lab-bmp-cbc",
    composeName: "lab-bmp-cbc",
    file: "codecs/fhir-generic/examples/lab-bmp-cbc.json",
    title: "BMP & CBC Lab Panel",
    composeTitle: "Basic Metabolic & CBC Lab Panel (FHIR R4)",
    subtitle: "FHIR R4 DiagnosticReport + 10 LOINC lab Observations with urn:uuid references rewritten to resource:#.",
    offlineSummary: "BMP + CBC lab panel (10 LOINC results)",
    fhirVersion: "FHIR R4",
    badge: "FHIR R4",
  },
  {
    name: "r5-medication-summary",
    composeId: "generic:r5-medication-summary",
    composeName: "r5-medication-summary",
    file: "codecs/fhir-generic/examples/r5-medication-summary.json",
    title: "R5 Medication Summary",
    composeTitle: "MedicationRequest Summary (FHIR R5 · 5.0.0)",
    subtitle: "Native FHIR R5 (5.0.0) Bundle using R5 MedicationRequest.medication.reference & R5 schemas.",
    offlineSummary: "FHIR R5 medication summary",
    fhirVersion: "FHIR R5",
    badge: "FHIR R5",
  },
  {
    name: "ips-with-urls",
    composeId: "generic:ips-with-urls",
    composeName: "ips-with-urls",
    file: "codecs/fhir-generic/examples/ips-with-urls.json",
    title: "IPS with Mixed URLs & Contained Author",
    composeTitle: "IPS Summary with Mixed URLs & Contained Author (FHIR R4)",
    subtitle:
      "FHIR R4 IPS document keeping #contained refs, external URLs, and Bundle.link intact while rewriting internal refs.",
    offlineSummary: "IPS summary card",
    fhirVersion: "FHIR R4 · IPS",
    badge: "FHIR R4 · IPS",
  },
  {
    name: "shlink-only",
    composeId: "generic:link-only",
    composeName: "link-only",
    file: "codecs/fhir-generic/examples/shlink-only.json",
    title: "Link-Only Card (SMART Health Link)",
    composeTitle: "Link-Only Card (Zero Inline Health Data)",
    subtitle: "Zero inline PHI — bit-packed embedded link (https:// elision + 32 B AES-GCM key) in under 100 bytes.",
    offlineSummary: "Link-only card (zero inline health data)",
    fhirVersion: "Embedded link",
    badge: "Link-only",
    shlinkOnly: true,
  },
] as const;

export interface FhirGenericSampleRow {
  name: string;
  title: string;
  subtitle: string;
  fhirVersion: string;
  origJsonBytes: number;
  preparedJsonBytes: number;
  zstdDefaultPayloadBytes: number;
  zstdDefaultCardBytes: number;
  zstdPreservePayloadBytes: number;
  zstdPreserveCardBytes: number;
  deflateOrigBytes: number;
  deflateQrL: number | null;
  qrL: number | null;
  qrM: number | null;
  digits: string;
  linkHash: string;
  entries: number;
  hasBundle: boolean;
  hasShlink: boolean;
  rewrittenRefs: number;
  strippedIds: number;
  savedBytes: number;
  origText: string;
  decodedText: string;
}

export interface MeasuredFhirGenericResult {
  samples: FhirGenericSampleRow[];
  brotliBytes: number;
  dictBytes: number;
}

const cachedFhirGenericPromises = new Map<number, Promise<MeasuredFhirGenericResult>>();

/**
 * Memoized measurement of all 6 `fhir-generic` showcase examples in both default (`resource:#`)
 * and `preserveIds` modes through the real `fhir-generic.wasm` module.
 */
export function measureFhirGenericSamples(codecId = 1): Promise<MeasuredFhirGenericResult> {
  let pending = cachedFhirGenericPromises.get(codecId);
  if (!pending) {
    pending = (async () => {
      const wasmBytes = new Uint8Array(readFileSync(join(REPO_ROOT, "codecs/fhir-generic/fhir-generic.wasm")));
      const wasmMod = await WebAssembly.compile(wasmBytes);
      const dictBytes = statSync(join(REPO_ROOT, "codecs/fhir-generic/fhir112k.dict")).size;
      const brotliBytes = zlib.brotliCompressSync(wasmBytes, {
        params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 11 },
      }).length;

      const samples: FhirGenericSampleRow[] = [];
      for (const spec of FHIR_GENERIC_EXAMPLES) {
        const rawText = readFileSync(join(REPO_ROOT, spec.file), "utf8");
        const input = JSON.parse(rawText) as FhirGenericInput;
        const minifiedOrig = JSON.stringify(input);
        const origJsonBytes = utf8.encode(minifiedOrig).length;

        let defaultInput: unknown = input;
        let prepareStats = { rewrittenEntries: 0, rewrittenRefs: 0, strippedIds: 0, savedBytes: 0 };
        let preparedJsonBytes = origJsonBytes;
        if ("resourceType" in input && input.resourceType === "Bundle") {
          const prep = prepareBundle(input, { preserveIds: false });
          defaultInput = prep.bundle;
          prepareStats = prep.stats;
          preparedJsonBytes = utf8.encode(JSON.stringify(prep.bundle)).length;
        } else if ("bundle" in input && input.bundle) {
          const prep = prepareBundle(input.bundle, { preserveIds: false });
          defaultInput = { ...input, bundle: prep.bundle };
          prepareStats = prep.stats;
          preparedJsonBytes = utf8.encode(JSON.stringify(prep.bundle)).length;
        }

        const encDefault = await encodeCodec(wasmMod, defaultInput);
        const encPreserve = await encodeCodec(wasmMod, input);

        const cardDefault = pack({ codec: { id: codecId }, input: encDefault.bytes });
        const cardPreserve = pack({ codec: { id: codecId }, input: encPreserve.bytes });

        const decoded = await runCodec(wasmMod, encDefault.bytes);
        if (!decoded.bundle && !decoded.shlink) {
          throw new Error(`fhir-generic/${spec.name}: decoded output lacked bundle and shlink`);
        }
        const deflateOrigBytes = Bun.deflateSync(utf8.encode(minifiedOrig), { level: 9 }).length;

        const hasBundle = Boolean(decoded.bundle);
        const hasShlink = Boolean(decoded.shlink);
        const entries = hasBundle && Array.isArray(decoded.bundle?.entry) ? decoded.bundle.entry.length : 0;

        samples.push({
          name: spec.name,
          title: spec.title,
          subtitle: spec.subtitle,
          fhirVersion: spec.fhirVersion,
          origJsonBytes,
          preparedJsonBytes,
          zstdDefaultPayloadBytes: encDefault.bytes.length,
          zstdDefaultCardBytes: cardDefault.length,
          zstdPreservePayloadBytes: encPreserve.bytes.length,
          zstdPreserveCardBytes: cardPreserve.length,
          deflateOrigBytes,
          deflateQrL: versionFor(deflateOrigBytes, "viewer"),
          qrL: qrVersionForBytes(cardDefault.length, { ecLevel: "L" }),
          qrM: qrVersionForBytes(cardDefault.length, { ecLevel: "M" }),
          digits: bytesToDigits(cardDefault),
          linkHash: toLinkText(cardDefault, "#"),
          entries,
          hasBundle,
          hasShlink,
          rewrittenRefs: prepareStats.rewrittenRefs,
          strippedIds: prepareStats.strippedIds,
          savedBytes: prepareStats.savedBytes,
          origText: rawText,
          decodedText: decoded.text,
        });
      }

      return { samples, brotliBytes, dictBytes };
    })();
    cachedFhirGenericPromises.set(codecId, pending);
  }
  return pending;
}

/* ============================================================================
 * 4. Thirteen additional hash-addressed domain codecs & memoized measurement
 * ========================================================================== */

export interface ExtensionSampleSpec {
  name: string;
  title: string;
  file: string;
}

export interface ExtensionCodecSpec {
  name: string;
  title: string;
  paradigm: string;
  summary: string;
  featuredSample: string;
  module: string;
  readme: string;
  modelDts: string;
  samples: ExtensionSampleSpec[];
}

export interface MeasuredExtensionSample {
  name: string;
  title: string;
  file: string;
  modelBytes: number;
  modelText: string;
  cardBytes: number;
  cardRaw: Uint8Array;
  digits: string;
  qrL: number | null;
  qrM: number | null;
  bundleBytes: number;
  bundleText: string;
  entries: number;
  deflateBytes: number;
  deflateQr: number | null;
}

export interface MeasuredExtensionCodec {
  name: string;
  title: string;
  paradigm: string;
  summary: string;
  featuredSample: string;
  sha256: string;
  sha256Bytes: Uint8Array;
  wasmBytes: number;
  wasmRaw: Uint8Array;
  moduleBySha256: string;
  readmePath: string;
  modelDtsPath: string;
  exports: string[];
  imports: number;
  samples: MeasuredExtensionSample[];
}

export const EXTENSION_SPECS: ExtensionCodecSpec[] = [
  {
    name: "ecg-strip",
    title: "ECG Rhythm Strip",
    paradigm: "Lossless 1D signal codec (LPC + Golomb-Rice)",
    summary:
      "100% bit-exact lossless compression of 10-second human ECG rhythm strips (PhysioNet MIT-BIH & European ST-T) expanding to FHIR R4 Observation.valueSampledData.",
    featuredSample: "afib",
    module: "codecs/ecg-strip/ecg-strip.wasm",
    readme: "codecs/ecg-strip/README.md",
    modelDts: "codecs/ecg-strip/model.d.ts",
    samples: [
      { name: "nsr", title: "Normal sinus rhythm (~74 bpm, MIT-BIH 100)", file: "codecs/ecg-strip/examples/nsr.json" },
      { name: "afib", title: "Atrial fibrillation with irregular R-R (MIT-BIH 201)", file: "codecs/ecg-strip/examples/afib.json" },
      { name: "bigeminy", title: "Ventricular bigeminy with alternating PVCs (MIT-BIH 106)", file: "codecs/ecg-strip/examples/bigeminy.json" },
      { name: "lbbb", title: "Complete left bundle branch block (MIT-BIH 109)", file: "codecs/ecg-strip/examples/lbbb.json" },
      { name: "paced", title: "Ventricular paced rhythm with spikes (MIT-BIH 107)", file: "codecs/ecg-strip/examples/paced.json" },
      { name: "vtach", title: "Ventricular tachycardia / flutter (MIT-BIH 207)", file: "codecs/ecg-strip/examples/vtach.json" },
      { name: "av-block", title: "2nd-degree Mobitz II AV block (MIT-BIH 231)", file: "codecs/ecg-strip/examples/av-block.json" },
      { name: "stemi", title: "Acute inferior ST-segment elevation (European ST-T e0103)", file: "codecs/ecg-strip/examples/stemi.json" },
      { name: "wearable-6lead-limb", title: "6-lead wearable limb ECG (I + II + 4 codec-derived Einthoven/Goldberger leads)", file: "codecs/ecg-strip/examples/wearable-6lead-limb.model.json" },
    ],
  },
  {
    name: "cgm-agp",
    title: "CGM & Ambulatory Glucose Profile",
    paradigm: "Lossless time-series + deterministic FHIR summary synthesizer",
    summary:
      "100% lossless 14-day FreeStyle Libre CGM glucose traces (up to 4,019 readings) expanding into full HL7 FHIR R4 CGM IG Bundles with integer-computed GMI, CV, Mean, and 5-band TIR.",
    featuredSample: "libre-14d",
    module: "codecs/cgm-agp/cgm-agp.wasm",
    readme: "codecs/cgm-agp/README.md",
    modelDts: "codecs/cgm-agp/model.d.ts",
    samples: [
      { name: "libre-14d", title: "14-day FreeStyle Libre trace (4,019 readings, real sensor)", file: "codecs/cgm-agp/examples/libre-14d.json" },
      { name: "libre-7d-exact", title: "7-day exact 1-second timestamp trace (2,016 readings)", file: "codecs/cgm-agp/examples/libre-7d-exact.json" },
      { name: "t1d-variable-14d", title: "14-day high-variability Type 1 diabetes trace (3,792 readings)", file: "codecs/cgm-agp/examples/t1d-variable-14d.json" },
      { name: "clinic-3d-compact", title: "3-day compact clinic snapshot (864 readings)", file: "codecs/cgm-agp/examples/clinic-3d-compact.json" },
      { name: "clinic-3d-hybrid-shl", title: "Hybrid: 3-day offline preview + embedded SHLink to 14-day trace", file: "codecs/cgm-agp/examples/clinic-3d-hybrid-shl.json" },
    ],
  },
  {
    name: "ips-full",
    title: "IPS Full (732k Big-4 Termpack)",
    paradigm: "732,411 active concepts (SNOMED US + LOINC 2.83 + RxNorm + ICD-10-CM + ATC/EDQM/CVX) + embedded link",
    summary:
      "Full HL7 IPS 2.0.1 + Big-4 US clinical codec embedding 732,411 active concepts across 10 terminologies in a zero-import WebAssembly module, with deterministic check-digit reconstruction and optional embedded SMART Health Links.",
    featuredSample: "us-polypharmacy-ips",
    module: "codecs/ips-full/ips-full.wasm",
    readme: "codecs/ips-full/README.md",
    modelDts: "codecs/ips-full/model.d.ts",
    samples: [
      { name: "us-polypharmacy-ips", title: "Complex US polypharmacy IPS (RxNorm SCD, ICD-10-CM, rare SNOMED, LOINC 2.83)", file: "codecs/ips-full/examples/us-polypharmacy-ips.model.json" },
      { name: "epatient-dave", title: "Real-world IPS: ePatient Dave (37 conditions, 13 medications incl. on-hold, 54 FHIR entries — V23-L offline QR)", file: "codecs/ips-full/examples/epatient-dave.model.json" },
      { name: "ed-trauma-transfer", title: "ED trauma transfer IPS with blood gas, troponin, devices & allergies", file: "codecs/ips-full/examples/ed-trauma-transfer.model.json" },
      { name: "oncology-traveler", title: "Oncology traveler IPS with antineoplastics, pathology & EDQM IV routes", file: "codecs/ips-full/examples/oncology-traveler.model.json" },
      { name: "hybrid-ips-with-shlink", title: "Summary with link: offline IPS snapshot + embedded SMART Health Link to full EHR", file: "codecs/ips-full/examples/hybrid-ips-with-shlink.model.json" },
      { name: "shlink-only-compact", title: "Link-only card (compact remote pointer, no inline Bundle)", file: "codecs/ips-full/examples/shlink-only-compact.model.json" },
    ],
  },
  {
    name: "dental-chart",
    title: "Dental & Periodontal Exam",
    paradigm: "2D spatial anatomical differential coding (32 teeth × 6 sites)",
    summary:
      "Full 32-tooth adult restorative and 6-site periodontal charting using arch-order spatial prediction, expanding to FHIR R4 Observation bundles plus computed AAP/EFP summary metrics.",
    featuredSample: "stage3-periodontitis",
    module: "codecs/dental-chart/dental-chart.wasm",
    readme: "codecs/dental-chart/README.md",
    modelDts: "codecs/dental-chart/model.d.ts",
    samples: [
      { name: "stage3-periodontitis", title: "Stage III periodontitis with furcations, mobility & deep pockets", file: "codecs/dental-chart/examples/stage3-periodontitis.model.json" },
      { name: "restorative-implants", title: "Extensive crowns, implants, root canals & composite fillings", file: "codecs/dental-chart/examples/restorative-implants.model.json" },
      { name: "caries-recall", title: "Routine recall with interproximal caries & localized gingivitis", file: "codecs/dental-chart/examples/caries-recall.model.json" },
      { name: "healthy-adult", title: "Healthy adult 28-tooth dentition (wisdom teeth absent)", file: "codecs/dental-chart/examples/healthy-adult.model.json" },
    ],
  },
  {
    name: "pgx-cpic",
    title: "Pharmacogenomics (CPIC Panel)",
    paradigm: "Embedded CPIC knowledge base + deterministic CDS expansion",
    summary:
      "14-gene pharmacogenomics diplotype panel in ~90 bytes that expands via embedded CPIC clinical tables into FHIR R4 Genomics Observations and actionable DetectedIssue drug-gene alerts.",
    featuredSample: "high-risk-multi",
    module: "codecs/pgx-cpic/pgx-cpic.wasm",
    readme: "codecs/pgx-cpic/README.md",
    modelDts: "codecs/pgx-cpic/model.d.ts",
    samples: [
      { name: "high-risk-multi", title: "High-risk multi-gene profile (16 actionable CPIC alerts)", file: "codecs/pgx-cpic/examples/high-risk-multi.model.json" },
      { name: "cardio-warfarin", title: "Cardiology & anticoagulation panel (CYP2C19, VKORC1, SLCO1B1)", file: "codecs/pgx-cpic/examples/cardio-warfarin.model.json" },
      { name: "oncology-immuno", title: "Oncology & transplant safety panel (DPYD, TPMT, UGT1A1, CYP3A5)", file: "codecs/pgx-cpic/examples/oncology-immuno.model.json" },
      { name: "all-normal-14", title: "All 14 CPIC genes tested — normal metabolizer baseline", file: "codecs/pgx-cpic/examples/all-normal-14.model.json" },
      { name: "high-risk-hybrid-shl", title: "Summary with link: 14-gene high-risk panel + embedded SMART Health Link to full report", file: "codecs/pgx-cpic/examples/high-risk-hybrid-shl.model.json" },
    ],
  },
  {
    name: "bp-smbp",
    title: "Home Blood Pressure (SMBP)",
    paradigm: "AM/PM delta-predicted Rice time-series + CardX summary synthesizer",
    summary:
      "Lossless 7–90 day home blood pressure logs (up to 512 readings) with cuff UDI metadata and clinician targets, expanding to CardX/US Core FHIR R4 Bundles with integer-computed overall, 7-day, AM/PM averages and ACC/AHA 2017 category.",
    featuredSample: "stage2-90d",
    module: "codecs/bp-smbp/bp-smbp.wasm",
    readme: "codecs/bp-smbp/README.md",
    modelDts: "codecs/bp-smbp/model.d.ts",
    samples: [
      { name: "stage2-90d", title: "90-day Stage 2 morning-surge hypertension log (180 readings, Omron UDI)", file: "codecs/bp-smbp/examples/stage2-90d.json" },
      { name: "controlled-30d", title: "30-day treated hypertension log well-controlled on lisinopril (60 readings)", file: "codecs/bp-smbp/examples/controlled-30d.json" },
      { name: "pregnancy-preeclampsia-watch", title: "14-day third-trimester preeclampsia watch + embedded SMART Health Link", file: "codecs/bp-smbp/examples/pregnancy-preeclampsia-watch.json" },
      { name: "minimal-7d", title: "7-day normal home blood pressure log (14 readings)", file: "codecs/bp-smbp/examples/minimal-7d.json" },
    ],
  },
  {
    name: "cied-implant",
    title: "Cardiac Implantable Device (CIED)",
    paradigm: "Bit-packed device telemetry & MRI-safety wallet card (CardX CIED)",
    summary:
      "Emergency-ready pacemaker, ICD, CRT-D/P, leadless, and ILR wallet cards with UDI identity, implanted and abandoned leads, MRI safety conditions, pacing/shock zones, and interrogation telemetry expanding to CardX CIED & IEEE 11073 FHIR R4 Bundles.",
    featuredSample: "crt-d-heart-failure",
    module: "codecs/cied-implant/cied-implant.wasm",
    readme: "codecs/cied-implant/README.md",
    modelDts: "codecs/cied-implant/model.d.ts",
    samples: [
      { name: "crt-d-heart-failure", title: "Biventricular CRT-D defibrillator (3 leads, VT/VF zones, 1.5 T MR Conditional + SHLink)", file: "codecs/cied-implant/examples/crt-d-heart-failure.json" },
      { name: "dual-chamber-pacemaker", title: "Dual-chamber DDD pacemaker (1.5/3.0 T MR Conditional, full telemetry)", file: "codecs/cied-implant/examples/dual-chamber-pacemaker.json" },
      { name: "icd-abandoned-lead-mri-unsafe", title: "Single-chamber ICD with abandoned legacy lead (MR Unsafe red alert)", file: "codecs/cied-implant/examples/icd-abandoned-lead-mri-unsafe.json" },
      { name: "leadless-micra", title: "Minimal intracardiac leadless pacemaker (VVIR, 0 leads, 3.0 T MR Conditional)", file: "codecs/cied-implant/examples/leadless-micra.json" },
    ],
  },
  {
    name: "adi-polst",
    title: "Advance Directives & POLST (ADI)",
    paradigm: "Bit-packed resuscitation orders, proxy & care-preference document",
    summary:
      "Emergency-ready Advance Directives, Healthcare Agent/Proxy designations, and Portable Medical Orders (POLST) with attestation metadata and optional wet-signed PDF link, expanding to PACIO ADI & National POLST FHIR R4 document Bundles.",
    featuredSample: "dnr-comfort-polst",
    module: "codecs/adi-polst/adi-polst.wasm",
    readme: "codecs/adi-polst/README.md",
    modelDts: "codecs/adi-polst/model.d.ts",
    samples: [
      { name: "dnr-comfort-polst", title: "Comfort-focused DNR/DNI POLST with proxies, clinician NPI & wet-signed PDF link", file: "codecs/adi-polst/examples/dnr-comfort-polst.json" },
      { name: "selective-treatment-polst", title: "Selective-treatment DNR POLST (IV fluids & antibiotics, no ICU intubation)", file: "codecs/adi-polst/examples/selective-treatment-polst.json" },
      { name: "full-code-advance-directive", title: "Full-code advance directive with proxies, organ donation & notarized attestation", file: "codecs/adi-polst/examples/full-code-advance-directive.json" },
      { name: "minimal-proxy-only", title: "Minimal healthcare proxy card (single primary healthcare agent)", file: "codecs/adi-polst/examples/minimal-proxy-only.json" },
    ],
  },
  {
    name: "insurance-card",
    title: "Health Insurance & Benefit Card",
    paradigm: "Structured CARIN C4DIC coverage + pharmacy routing & cost-sharing grid",
    summary:
      "Digital health insurance wallet cards carrying member/subscriber identity, NCPDP pharmacy routing (RxBIN/RxPCN/RxGroup/RxId), payer contacts, up to 16 benefit cost-sharing rows, and optional SBC link expanding to CARIN Digital Insurance Card FHIR R4 Bundles.",
    featuredSample: "family-ppo-full",
    module: "codecs/insurance-card/insurance-card.wasm",
    readme: "codecs/insurance-card/README.md",
    modelDts: "codecs/insurance-card/model.d.ts",
    samples: [
      { name: "family-ppo-full", title: "Full family PPO card (RxBIN/PCN, 15 cost-sharing rows + 2026 SBC link)", file: "codecs/insurance-card/examples/family-ppo-full.json" },
      { name: "hdhp-hsa-individual", title: "Individual HSA-eligible high-deductible health plan with preventive tier", file: "codecs/insurance-card/examples/hdhp-hsa-individual.json" },
      { name: "medicare-advantage-hmo", title: "Medicare Advantage HMO with assigned PCP and Part D pharmacy routing", file: "codecs/insurance-card/examples/medicare-advantage-hmo.json" },
      { name: "minimal-pharmacy-card", title: "Minimal medical and pharmacy routing card (3 FHIR resources)", file: "codecs/insurance-card/examples/minimal-pharmacy-card.json" },
    ],
  },
  {
    name: "eye-exam",
    title: "Eye Exam & Vision Prescription",
    paradigm: "Bilateral OD/OS longitudinal delta coding + quarter-diopter optical quantizer",
    summary:
      "Unified HL7 Eyes on FHIR codec packing longitudinal glaucoma/ophthalmic visits (IOP, LogMAR VA, C/D, visual field MD/PSD, OCT RNFL, pachymetry) together with eyeglasses and contact lens VisionPrescriptions into FHIR R4 Bundles.",
    featuredSample: "poag-glaucoma-3yr",
    module: "codecs/eye-exam/eye-exam.wasm",
    readme: "codecs/eye-exam/README.md",
    modelDts: "codecs/eye-exam/model.d.ts",
    samples: [
      { name: "poag-glaucoma-3yr", title: "3-year POAG glaucoma trajectory (12 visits, diurnal IOP, VF/OCT, progressive Rx + SHLink)", file: "codecs/eye-exam/examples/poag-glaucoma-3yr.json" },
      { name: "normal-tension-glaucoma", title: "Normal-tension glaucoma (6 visits, thin corneas, 11 mmHg target IOP & progressive Rx)", file: "codecs/eye-exam/examples/normal-tension-glaucoma.json" },
      { name: "post-cataract-va-recovery", title: "Post-cataract VA recovery (4 visits, 20/80 to 20/20 + reading/computer glasses Rx)", file: "codecs/eye-exam/examples/post-cataract-va-recovery.json" },
      { name: "glasses-and-contacts-rx", title: "Dual optical prescription (progressive prism glasses + daily toric contacts)", file: "codecs/eye-exam/examples/glasses-and-contacts-rx.json" },
      { name: "minimal-screening", title: "Minimal bilateral eye screening (iCare IOP & 20/20 BCVA)", file: "codecs/eye-exam/examples/minimal-screening.json" },
    ],
  },
  {
    name: "oncology-mcode",
    title: "Oncology & Biomarker Passport (mCODE)",
    paradigm: "Structured cancer staging, genomics & therapy summary + irAE Flag synthesis",
    summary:
      "Portable oncology treatment and survivorship passport covering primary diagnosis, AJCC TNM staging, metastases, ECOG/Karnofsky status, somatic biomarkers, systemic/radiation/surgical therapies, and derived immunotherapy irAE emergency Flags expanding to HL7 mCODE FHIR R4 Bundles.",
    featuredSample: "nsclc-egfr-targeted",
    module: "codecs/oncology-mcode/oncology-mcode.wasm",
    readme: "codecs/oncology-mcode/README.md",
    modelDts: "codecs/oncology-mcode/model.d.ts",
    samples: [
      { name: "nsclc-egfr-targeted", title: "Stage IVA EGFR+ lung adenocarcinoma (osimertinib, prior IO irAE Flag, SBRT + SHLink)", file: "codecs/oncology-mcode/examples/nsclc-egfr-targeted.json" },
      { name: "breast-cancer-survivorship", title: "Stage IIA ER+/PR+/HER2- breast cancer survivorship (AC-T cardiotoxicity, IMRT, letrozole)", file: "codecs/oncology-mcode/examples/breast-cancer-survivorship.json" },
      { name: "colorectal-msi-h-immunotherapy", title: "Stage IIIB MSI-H colon cancer on active pembrolizumab (emergency irAE Flag)", file: "codecs/oncology-mcode/examples/colorectal-msi-h-immunotherapy.json" },
      { name: "minimal-early-prostate", title: "Stage IA prostate adenocarcinoma on active surveillance (ECOG 0)", file: "codecs/oncology-mcode/examples/minimal-early-prostate.json" },
    ],
  },
  {
    name: "growth-chart",
    title: "Pediatric Growth Curves",
    paradigm: "Longitudinal monotonic anthropometric delta coding + integer BMI synthesis",
    summary:
      "Birth-to-21 pediatric anthropometric trajectories (up to 128 visits with height/length, weight, head circumference, gestational age, mid-parental target, and bone age) expanding to US Core Pediatric Vital Signs FHIR R4 Bundles with pure-integer derived BMI.",
    featuredSample: "full-childhood-0-to-18y",
    module: "codecs/growth-chart/growth-chart.wasm",
    readme: "codecs/growth-chart/README.md",
    modelDts: "codecs/growth-chart/model.d.ts",
    samples: [
      { name: "full-childhood-0-to-18y", title: "Full childhood 0–18y curve (30 well-child visits, 19 derived BMI observations)", file: "codecs/growth-chart/examples/full-childhood-0-to-18y.json" },
      { name: "preterm-catchup-0-to-3y", title: "Preterm 31w4d catch-up curve 0–3y (14 visits + NICU discharge link)", file: "codecs/growth-chart/examples/preterm-catchup-0-to-3y.json" },
      { name: "short-stature-endocrine-workup", title: "Short-stature endocrine workup (10 visits, delayed bone age & mid-parental target)", file: "codecs/growth-chart/examples/short-stature-endocrine-workup.json" },
      { name: "minimal-newborn-6m", title: "Minimal newborn-to-6-month curve (4 visits)", file: "codecs/growth-chart/examples/minimal-newborn-6m.json" },
    ],
  },
  {
    name: "genetic-pedigree",
    title: "Family History & Genetic Pedigree",
    paradigm: "DAG adjacency graph + ACMG gene table & familial HGVS deduplication",
    summary:
      "3- to 4-generation family health history and genetic pedigree graphs (up to 48 relatives) with embedded v3-RoleCode, SNOMED hereditary condition, and 31 ACMG/HGNC gene tables expanding to FHIR R4 FamilyMemberHistory, Group, Condition, and Genomics Observation Bundles.",
    featuredSample: "brca1-hboc-3gen",
    module: "codecs/genetic-pedigree/genetic-pedigree.wasm",
    readme: "codecs/genetic-pedigree/README.md",
    modelDts: "codecs/genetic-pedigree/model.d.ts",
    samples: [
      { name: "brca1-hboc-3gen", title: "3-generation BRCA1 HBOC pedigree (18 members, twins, variant segregation + SHLink)", file: "codecs/genetic-pedigree/examples/brca1-hboc-3gen.json" },
      { name: "lynch-syndrome-4gen", title: "4-generation Lynch syndrome pedigree (22 members, MSH2 splice variant)", file: "codecs/genetic-pedigree/examples/lynch-syndrome-4gen.json" },
      { name: "hcm-cardiomyopathy-family", title: "3-generation HCM & sudden cardiac death family (14 members, MYBPC3 + escape gene)", file: "codecs/genetic-pedigree/examples/hcm-cardiomyopathy-family.json" },
      { name: "minimal-nuclear-trio", title: "Minimal 3-member nuclear trio family health history", file: "codecs/genetic-pedigree/examples/minimal-nuclear-trio.json" },
    ],
  },
];

let cachedExtensionsPromise: Promise<MeasuredExtensionCodec[]> | null = null;

/** Measure the 13 additional hash-addressed domain codecs and every showcase sample through its real WASM module. */
export function measureExtensions(): Promise<MeasuredExtensionCodec[]> {
  return (cachedExtensionsPromise ??= (async () => {
    const results: MeasuredExtensionCodec[] = [];
    for (const spec of EXTENSION_SPECS) {
      const wasmRaw = new Uint8Array(readFileSync(join(REPO_ROOT, spec.module)));
      const sha256Bytes = await sha256(wasmRaw);
      const digest = hex(sha256Bytes);
      const compiled = await WebAssembly.compile(wasmRaw);
      const exports = WebAssembly.Module.exports(compiled).map((e) => e.name);
      const imports = WebAssembly.Module.imports(compiled).length;
      if (imports !== 0) throw new Error(`${spec.name}: expected 0 WASM imports, got ${imports}`);

      const samples: MeasuredExtensionSample[] = [];
      for (const s of spec.samples) {
        const modelText = readFileSync(join(REPO_ROOT, s.file), "utf8");
        const modelBytes = utf8.encode(modelText).length;
        const enc = await encodeCodec(compiled, modelText);
        const dec = await runCodec(compiled, enc.bytes, { maxInputBytes: LIMITS.linkedInputBytes });
        const bundleText = dec.text;
        const bundleRaw = utf8.encode(bundleText);
        const bundleObj = dec.bundle ?? null;
        const hasShlink = Boolean(dec.shlink);
        if (!bundleObj && !hasShlink) {
          throw new Error(
            `${spec.name}/${s.name}: decoded output is neither a FHIR Bundle nor a { bundle?, shlink? } card contents object`,
          );
        }
        const cardRaw = pack({ codec: { sha256: sha256Bytes }, input: enc.bytes });
        const digits = bytesToDigits(cardRaw);
        const deflateBytes = Bun.deflateSync(bundleRaw, { level: 9 }).length;
        samples.push({
          name: s.name,
          title: s.title,
          file: s.file,
          modelBytes,
          modelText,
          cardBytes: cardRaw.length,
          cardRaw,
          digits,
          qrL: qrVersionForBytes(cardRaw.length, { ecLevel: "L" }),
          qrM: qrVersionForBytes(cardRaw.length, { ecLevel: "M" }),
          bundleBytes: bundleRaw.length,
          bundleText,
          entries: Array.isArray(bundleObj?.entry) ? bundleObj.entry.length : 0,
          deflateBytes,
          deflateQr: versionFor(deflateBytes, "viewer"),
        });
      }

      results.push({
        name: spec.name,
        title: spec.title,
        paradigm: spec.paradigm,
        summary: spec.summary,
        featuredSample: spec.featuredSample,
        sha256: digest,
        sha256Bytes,
        wasmBytes: wasmRaw.length,
        wasmRaw,
        moduleBySha256: `codecs/sha256/${digest}.wasm`,
        readmePath: spec.readme,
        modelDtsPath: spec.modelDts,
        exports,
        imports,
        samples,
      });
    }
    return results;
  })());
}
