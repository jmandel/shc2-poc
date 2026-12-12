/**
 * tools/codec-catalog.ts — the list of codecs and Packs, their metadata, current per-sample
 * numbers, and the memoized build-time measurement of every sample through the shared FHIR Codec
 * (the Base Pack showcase in `fhir-generic`, `cycle-log`, and the 13 other clinical Packs).
 *
 * Shared across `tools/gen-docs.ts`, `tools/docs-check.ts`, `site/build.ts`, `site/codecs-page.ts`,
 * `site/evidence-page.ts`, `site/home.ts`, `viewer/build.ts`, and `compose/build.ts`.
 */
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as zlib from "node:zlib";
import { MERKLE_CODEC_ID, pack } from "../src/card.ts";
import { encodeCodec, hex, hexToBytes, runCodec } from "../src/host.ts";
import {
  decodeLocalMerkle,
  domainToManifestKey,
  encodeLocalMerkle,
  getLocalMerkleRuntime,
  type LocalMerkleManifestsIndex,
} from "../src/merkle-local.ts";
import { sha256Sync } from "../src/sha256.ts";
import { bytesToDigits, qrVersionForBytes, toLinkText } from "../src/transport.ts";
import { prepareBundle } from "../codecs/fhir-generic/prepare.ts";
import type { FhirGenericInput } from "../codecs/fhir-generic/types.ts";
import { versionFor } from "../web/site/shared/qrfit.ts";

export const REPO_ROOT = join(import.meta.dir, "..");

const utf8 = new TextEncoder();
const MEASURE_CACHE_DIR = join(tmpdir(), "shc2-measure-cache-v2");

function measureCacheEnabled(): boolean {
  return process.env.SHC2_NO_MEASURE_CACHE !== "1";
}

function atomicWriteJson(filePath: string, data: unknown): void {
  try {
    mkdirSync(MEASURE_CACHE_DIR, { recursive: true });
    const tmp = `${filePath}.${process.pid}.${Math.random().toString(36).slice(2)}.tmp`;
    writeFileSync(tmp, JSON.stringify(data));
    renameSync(tmp, filePath);
  } catch {
    // Cache is strictly best-effort; never fail a measurement on tmpdir write errors.
  }
}

export async function cachedEncodeCodec(
  wasmDigestHex: string,
  compiled: WebAssembly.Module,
  input: string | object,
): Promise<{ bytes: Uint8Array }> {
  const inputJson = typeof input === "string" ? input : JSON.stringify(input);
  const inputHash = hex(sha256Sync(utf8.encode(inputJson)));
  const cachePath = join(MEASURE_CACHE_DIR, `enc-${wasmDigestHex.slice(0, 16)}-${inputHash.slice(0, 16)}.json`);
  if (measureCacheEnabled() && existsSync(cachePath)) {
    try {
      const hit = JSON.parse(readFileSync(cachePath, "utf8")) as { encB64: string };
      if (typeof hit.encB64 === "string") {
        return { bytes: new Uint8Array(Buffer.from(hit.encB64, "base64")) };
      }
    } catch {
      // Fall through to live WASM execution
    }
  }
  const enc = await encodeCodec(compiled, inputJson);
  if (measureCacheEnabled()) {
    atomicWriteJson(cachePath, { encB64: Buffer.from(enc.bytes).toString("base64") });
  }
  return { bytes: enc.bytes };
}

export async function cachedMerkleEncode(
  domainName: string | null,
  input: string | object,
): Promise<{ bytes: Uint8Array; manifestHash: string | null }> {
  const rt = await getLocalMerkleRuntime();
  const manifestHash = rt.manifestHashForDomain(domainName);
  const inputJson = typeof input === "string" ? input : JSON.stringify(input);
  const inputHash = hex(sha256Sync(utf8.encode(inputJson)));
  const mKey = (manifestHash ?? rt.a0BaselineHash).slice(0, 16);
  const cachePath = join(
    MEASURE_CACHE_DIR,
    `mk-enc-${rt.encodeWasmSha256.slice(0, 12)}-${mKey}-${inputHash.slice(0, 16)}.json`,
  );
  if (measureCacheEnabled() && existsSync(cachePath)) {
    try {
      const hit = JSON.parse(readFileSync(cachePath, "utf8")) as { encB64: string };
      if (typeof hit.encB64 === "string") {
        return { bytes: new Uint8Array(Buffer.from(hit.encB64, "base64")), manifestHash };
      }
    } catch {
      // Fall through to live WASM execution
    }
  }
  const parsed = typeof input === "string" ? JSON.parse(input) : input;
  const enc = await encodeLocalMerkle(parsed, domainName);
  if (measureCacheEnabled()) {
    atomicWriteJson(cachePath, { encB64: Buffer.from(enc.bytes).toString("base64") });
  }
  return { bytes: enc.bytes, manifestHash };
}

export async function cachedMerkleRoundTrip(
  domainName: string | null,
  inputJson: string,
): Promise<{ encBytes: Uint8Array; decText: string; bundle: any; shlink: any; manifestHash: string | null }> {
  const rt = await getLocalMerkleRuntime();
  const manifestHash = rt.manifestHashForDomain(domainName);
  const inputHash = hex(sha256Sync(utf8.encode(inputJson)));
  const mKey = (manifestHash ?? rt.a0BaselineHash).slice(0, 16);
  const cachePath = join(
    MEASURE_CACHE_DIR,
    `mk-rt-${rt.encodeWasmSha256.slice(0, 12)}-${mKey}-${inputHash.slice(0, 16)}.json`,
  );
  if (measureCacheEnabled() && existsSync(cachePath)) {
    try {
      const hit = JSON.parse(readFileSync(cachePath, "utf8")) as { encB64: string; decText: string };
      if (typeof hit.encB64 === "string" && typeof hit.decText === "string") {
        const parsed = JSON.parse(hit.decText);
        const bundle = parsed?.resourceType === "Bundle" ? parsed : parsed?.bundle;
        const shlink = parsed?.shlink;
        return {
          encBytes: new Uint8Array(Buffer.from(hit.encB64, "base64")),
          decText: hit.decText,
          bundle,
          shlink,
          manifestHash,
        };
      }
    } catch {
      // Fall through
    }
  }
  const parsedIn = JSON.parse(inputJson);
  const enc = await encodeLocalMerkle(parsedIn, domainName);
  const dec = await decodeLocalMerkle(enc.bytes);
  if (measureCacheEnabled()) {
    atomicWriteJson(cachePath, {
      encB64: Buffer.from(enc.bytes).toString("base64"),
      decText: dec.text,
    });
  }
  return {
    encBytes: enc.bytes,
    decText: dec.text,
    bundle: dec.bundle,
    shlink: dec.shlink,
    manifestHash,
  };
}

function cachedBrotli11Length(wasmDigestHex: string, wasmBytes: Uint8Array): number {
  const cachePath = join(MEASURE_CACHE_DIR, `br11-${wasmDigestHex.slice(0, 24)}.json`);
  if (measureCacheEnabled() && existsSync(cachePath)) {
    try {
      const hit = JSON.parse(readFileSync(cachePath, "utf8")) as { brotliBytes: number };
      if (typeof hit.brotliBytes === "number" && hit.brotliBytes > 0) return hit.brotliBytes;
    } catch {
      // Fall through
    }
  }
  const brotliBytes = zlib.brotliCompressSync(wasmBytes, {
    params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 11 },
  }).length;
  if (measureCacheEnabled()) atomicWriteJson(cachePath, { brotliBytes });
  return brotliBytes;
}

/* ============================================================================
 * 1. Canonical 16-codec list & metadata
 * ========================================================================== */

export const ALL_CODECS = [
  "raw",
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
export type RegisteredCodecName = "raw" | "fhir-generic";
export type DomainCodecName = Exclude<CodecName, RegisteredCodecName>;

export {
  CLINICAL_CODEC_GROUPS,
  DOMAIN_CODECS_ORDERED,
  clinicalGroupForCodec,
  domainCodecRank,
  type ClinicalCodecGroup,
} from "../web/site/shared/codec-groups.ts";

export const RAW_EXAMPLES = [
  {
    name: "minimal",
    title: "Minimal FHIR R4 Patient Bundle (verbatim UTF-8 JSON convention)",
    file: "codecs/raw/examples/minimal.json",
  },
] as const;

export interface CycleLogMeta {
  readonly name: "cycle-log";
  readonly title: string;
  readonly summary: string;
  readonly documents: string;
}

export const CYCLE_LOG_META: CycleLogMeta = {
  name: "cycle-log",
  title: "Menstrual Cycle & Health Log",
  summary:
    "Packs years of daily menstrual cycle and health logs — bleeding, flow, temperature, symptoms, medications, and fertility signs — into a single offline FHIR R4 QR card.",
  documents: "codecs/cycle-log/",
};

/* ============================================================================
 * 2. Per-codec metadata (`codec.json`) & current per-sample numbers
 * ========================================================================== */

/** `codecs/<name>/codec.json`: the FHIR version and Bundle type a codec's or Pack's cards carry. */
export interface CodecManifest {
  name: CodecName;
  fhirVersion: string;
  bundleType: string | null;
}

export function loadCodecManifest(name: string, root: string = REPO_ROOT): CodecManifest | null {
  const p = join(root, "codecs", name, "codec.json");
  if (!existsSync(p)) return null;
  return JSON.parse(readFileSync(p, "utf8")) as CodecManifest;
}

/**
 * One sample's numbers, measured at build time from its current card: card bytes and QR
 * versions, the decoded FHIR JSON bytes and entry count, and DEFLATE-9 of that JSON for comparison.
 */
export interface SampleNumbers {
  name: string;
  title: string;
  cardBytes: number;
  qrL: number | null;
  qrM: number | null;
  fhirBytes: number;
  entries: number;
  deflateBytes: number;
  deflateQrL: number | null;
}

/** The build-time measurements `currentSampleNumbers` reads (cycle-log rows are `PersonaRow`s). */
export interface SampleNumberSources {
  cycleLogRows: readonly {
    name: string;
    title: string;
    cardBytes: number;
    qrL: number | null;
    qrM: number | null;
    bundleBytes: number;
    entries: number;
    deflateBytes: number;
    deflateQr: number | null;
  }[];
  fhirGenericSamples: readonly FhirGenericSampleRow[];
  extensions: readonly MeasuredExtensionCodec[];
}

/** Built-in `raw` codec (registry id 1): the card carries the minified card-contents JSON verbatim. */
function rawSampleNumbers(): SampleNumbers[] {
  return RAW_EXAMPLES.map((ex) => {
    const contents = JSON.parse(readFileSync(join(REPO_ROOT, ex.file), "utf8")) as { bundle?: { entry?: unknown[] } };
    const json = utf8.encode(JSON.stringify(contents));
    const card = pack({ codec: { id: 1 }, input: json });
    const bundle = contents.bundle;
    const deflateBytes = Bun.deflateSync(json, { level: 9 }).length;
    return {
      name: ex.name,
      title: ex.title,
      cardBytes: card.length,
      qrL: qrVersionForBytes(card.length, { ecLevel: "L" }),
      qrM: qrVersionForBytes(card.length, { ecLevel: "M" }),
      fhirBytes: json.length,
      entries: bundle?.entry?.length ?? 0,
      deflateBytes,
      deflateQrL: versionFor(deflateBytes, "viewer"),
    };
  });
}

/**
 * Current per-sample numbers for every registered codec and Pack, keyed by name (`raw`, `fhir`
 * for the shared FHIR Codec without a Pack, `cycle-log`, and each other Pack), all derived from
 * the cards the build just produced. This is the one place pages get per-sample numbers from.
 */
export function currentSampleNumbers(src: SampleNumberSources): Map<string, SampleNumbers[]> {
  const out = new Map<string, SampleNumbers[]>();
  out.set("raw", rawSampleNumbers());
  out.set(
    "fhir",
    src.fhirGenericSamples.map((s) => ({
      name: s.name,
      title: s.title,
      cardBytes: s.zstdDefaultCardBytes,
      qrL: s.qrL,
      qrM: s.qrM,
      fhirBytes: utf8.encode(s.decodedText).length,
      entries: s.entries,
      deflateBytes: s.deflateOrigBytes,
      deflateQrL: s.deflateQrL,
    })),
  );
  out.set(
    "cycle-log",
    src.cycleLogRows.map((r) => ({
      name: r.name,
      title: r.title,
      cardBytes: r.cardBytes,
      qrL: r.qrL,
      qrM: r.qrM,
      fhirBytes: r.bundleBytes,
      entries: r.entries,
      deflateBytes: r.deflateBytes,
      deflateQrL: r.deflateQr,
    })),
  );
  for (const ext of src.extensions) {
    out.set(
      ext.name,
      ext.samples.map((s) => ({
        name: s.name,
        title: s.title,
        cardBytes: s.cardBytes,
        qrL: s.qrL,
        qrM: s.qrM,
        fhirBytes: s.bundleBytes,
        entries: s.entries,
        deflateBytes: s.deflateBytes,
        deflateQrL: s.deflateQr,
      })),
    );
  }
  return out;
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
    composeTitle: "Childhood Vaccine Record — Born 2020 (42 Doses, FHIR R4)",
    subtitle:
      "Complete CDC birth-to-kindergarten schedule (42 doses, including annual flu and pediatric COVID-19) in a single QR code.",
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
    subtitle: "FHIR R4 Patient and 4 immunizations with long HTTPS resource URLs shortened for compact QR packing.",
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
    subtitle: "FHIR R4 DiagnosticReport and 10 LOINC lab Observations with internal UUID references shortened.",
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
    subtitle: "Native FHIR R5 (5.0.0) medication summary Bundle showing multi-version support.",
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
      "FHIR R4 IPS document preserving contained resources, external URLs, and Bundle links while shortening internal references.",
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
    subtitle: "Link-only card with no inline health data — carries an encrypted SMART Health Link to a bound ED trauma transfer record.",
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
}

const cachedFhirGenericPromises = new Map<number, Promise<MeasuredFhirGenericResult>>();

/**
 * Memoized measurement of all 6 `fhir-generic` showcase examples in both default (`resource:#`)
 * and `preserveIds` modes through the unified `shc2-merkle` WASM engine (A0 baseline).
 */
export function measureFhirGenericSamples(codecId = MERKLE_CODEC_ID): Promise<MeasuredFhirGenericResult> {
  let pending = cachedFhirGenericPromises.get(codecId);
  if (!pending) {
    pending = (async () => {
      const rt = await getLocalMerkleRuntime();
      const brotliBytes = cachedBrotli11Length(rt.decodeWasmSha256, rt.decodeWasmBytes);

      const samples: FhirGenericSampleRow[] = [];
      for (const spec of FHIR_GENERIC_EXAMPLES) {
        const rawText = readFileSync(join(REPO_ROOT, spec.file), "utf8");
        const input = JSON.parse(rawText) as FhirGenericInput;
        const origBasis = input.bundle ?? input;
        const minifiedOrig = JSON.stringify(origBasis);
        const origJsonBytes = utf8.encode(minifiedOrig).length;

        let defaultInput: FhirGenericInput = input;
        let prepareStats = { rewrittenEntries: 0, rewrittenRefs: 0, strippedIds: 0, savedBytes: 0 };
        let preparedJsonBytes = origJsonBytes;
        if (input.bundle) {
          const prep = prepareBundle(input.bundle, { preserveIds: false });
          defaultInput = { ...input, bundle: prep.bundle };
          prepareStats = prep.stats;
          preparedJsonBytes = utf8.encode(JSON.stringify(prep.bundle)).length;
        }

        const rtDefault = await cachedMerkleRoundTrip(null, JSON.stringify(defaultInput));
        const encPreserve = await cachedMerkleEncode(null, input);

        const cardDefault = pack({ codec: { id: codecId }, input: rtDefault.encBytes });
        const cardPreserve = pack({ codec: { id: codecId }, input: encPreserve.bytes });

        if (!rtDefault.bundle && !rtDefault.shlink) {
          throw new Error(`fhir-generic/${spec.name}: decoded output lacked bundle and shlink`);
        }
        const deflateOrigBytes = Bun.deflateSync(utf8.encode(minifiedOrig), { level: 9 }).length;

        const hasBundle = Boolean(rtDefault.bundle);
        const hasShlink = Boolean(rtDefault.shlink);
        const entries = hasBundle && Array.isArray(rtDefault.bundle?.entry) ? rtDefault.bundle.entry.length : 0;

        samples.push({
          name: spec.name,
          title: spec.title,
          subtitle: spec.subtitle,
          fhirVersion: spec.fhirVersion,
          origJsonBytes,
          preparedJsonBytes,
          zstdDefaultPayloadBytes: rtDefault.encBytes.length,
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
          decodedText: rtDefault.decText,
        });
      }

      return { samples, brotliBytes };
    })();
    cachedFhirGenericPromises.set(codecId, pending);
  }
  return pending;
}

/* ============================================================================
 * 4. The 13 other clinical Packs & memoized measurement
 * ========================================================================== */

export interface ExtensionSampleSpec {
  name: string;
  title: string;
  file: string;
}

export interface ExtensionCodecSpec {
  name: string;
  title: string;
  summary: string;
  featuredSample: string;
  readme: string;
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
  summary: string;
  featuredSample: string;
  sha256: string;
  sha256Bytes: Uint8Array;
  wasmBytes: number;
  wasmRaw: Uint8Array;
  moduleBySha256: string;
  readmePath: string;
  exports: string[];
  imports: number;
  samples: MeasuredExtensionSample[];
}

export const EXTENSION_SPECS: ExtensionCodecSpec[] = [
  {
    name: "ecg-strip",
    title: "ECG Rhythm Strip",
    summary:
      "10-second clinical ECG rhythm strips (1-lead or 6-lead) as FHIR R4 SampledData Observations, carried losslessly in one QR card.",
    featuredSample: "afib",
    readme: "codecs/ecg-strip/README.md",
    samples: [
      { name: "nsr", title: "Normal sinus rhythm (~74 bpm, MIT-BIH 100)", file: "codecs/ecg-strip/examples/nsr.json" },
      { name: "afib", title: "Atrial fibrillation with irregular R-R (MIT-BIH 201)", file: "codecs/ecg-strip/examples/afib.json" },
      { name: "bigeminy", title: "Ventricular bigeminy with alternating PVCs (MIT-BIH 106)", file: "codecs/ecg-strip/examples/bigeminy.json" },
      { name: "lbbb", title: "Complete left bundle branch block (MIT-BIH 109)", file: "codecs/ecg-strip/examples/lbbb.json" },
      { name: "paced", title: "Ventricular paced rhythm with spikes (MIT-BIH 107)", file: "codecs/ecg-strip/examples/paced.json" },
      { name: "vtach", title: "Ventricular tachycardia / flutter (MIT-BIH 207)", file: "codecs/ecg-strip/examples/vtach.json" },
      { name: "av-block", title: "2nd-degree Mobitz II AV block (MIT-BIH 231)", file: "codecs/ecg-strip/examples/av-block.json" },
      { name: "stemi", title: "Acute inferior ST-segment elevation (European ST-T e0103)", file: "codecs/ecg-strip/examples/stemi.json" },
      { name: "wearable-6lead-limb", title: "6-lead wearable limb ECG (Leads I, II + 4 derived limb leads)", file: "codecs/ecg-strip/examples/wearable-6lead-limb.json" },
    ],
  },
  {
    name: "cgm-agp",
    title: "CGM & Ambulatory Glucose Profile",
    summary:
      "Up to 14 days of continuous glucose readings (4,000+ points) as a FHIR R4 CGM Bundle in one QR card.",
    featuredSample: "libre-14d",
    readme: "codecs/cgm-agp/README.md",
    samples: [
      { name: "libre-14d", title: "14-day FreeStyle Libre trace (4,019 readings, real sensor)", file: "codecs/cgm-agp/examples/libre-14d.json" },
      { name: "libre-7d-exact", title: "7-day exact 1-second timestamp trace (2,016 readings)", file: "codecs/cgm-agp/examples/libre-7d-exact.json" },
      { name: "t1d-variable-14d", title: "14-day high-variability Type 1 diabetes trace (3,792 readings)", file: "codecs/cgm-agp/examples/t1d-variable-14d.json" },
      { name: "clinic-3d-compact", title: "3-day compact clinic snapshot (864 readings)", file: "codecs/cgm-agp/examples/clinic-3d-compact.json" },
      { name: "clinic-3d-hybrid-shl", title: "3-day offline summary + linked 14-day glucose trace", file: "codecs/cgm-agp/examples/clinic-3d-hybrid-shl.json" },
    ],
  },
  {
    name: "ips-full",
    title: "International Patient Summary (IPS)",
    summary:
      "Packs a full HL7 International Patient Summary using {codes} built-in codes from {systems} code systems, with optional embedded SMART Health Links to the full chart.",
    featuredSample: "us-polypharmacy-ips",
    readme: "codecs/ips-full/README.md",
    samples: [
      { name: "us-polypharmacy-ips", title: "US polypharmacy IPS (multi-condition, RxNorm, ICD-10-CM, SNOMED, LOINC)", file: "codecs/ips-full/examples/us-polypharmacy-ips.json" },
      { name: "epatient-dave", title: "Real-world IPS: ePatient Dave (37 conditions, 13 medications, 54 FHIR entries)", file: "codecs/ips-full/examples/epatient-dave.json" },
      { name: "mikko-virtanen-eu-ips", title: "Real-world EU IPS: Mikko Virtanen (115 entries, 5 consents + linked 786 KB chart)", file: "codecs/ips-full/examples/mikko-virtanen-eu-ips.json" },
      { name: "ed-trauma-transfer", title: "ED trauma transfer IPS with blood gas, troponin, devices & allergies", file: "codecs/ips-full/examples/ed-trauma-transfer.json" },
      { name: "oncology-traveler", title: "Oncology traveler IPS with antineoplastics, pathology & EDQM IV routes", file: "codecs/ips-full/examples/oncology-traveler.json" },
      { name: "hybrid-ips-with-shlink", title: "Summary with link: offline IPS snapshot + embedded SMART Health Link to full EHR", file: "codecs/ips-full/examples/hybrid-ips-with-shlink.json" },
      { name: "shlink-only-compact", title: "Link-only card (compact remote pointer, no inline Bundle)", file: "codecs/ips-full/examples/shlink-only-compact.json" },
    ],
  },
  {
    name: "dental-chart",
    title: "Dental & Periodontal Exam",
    summary:
      "A complete 32-tooth adult restorative and 6-site periodontal exam as FHIR R4 Observations, with a periodontal summary, in a single QR card.",
    featuredSample: "stage3-periodontitis",
    readme: "codecs/dental-chart/README.md",
    samples: [
      { name: "stage3-periodontitis", title: "Stage III periodontitis with furcations, mobility & deep pockets", file: "codecs/dental-chart/examples/stage3-periodontitis.json" },
      { name: "restorative-implants", title: "Extensive crowns, implants, root canals & composite fillings", file: "codecs/dental-chart/examples/restorative-implants.json" },
      { name: "caries-recall", title: "Routine recall with interproximal caries & localized gingivitis", file: "codecs/dental-chart/examples/caries-recall.json" },
      { name: "healthy-adult", title: "Healthy adult 28-tooth dentition (wisdom teeth absent)", file: "codecs/dental-chart/examples/healthy-adult.json" },
    ],
  },
  {
    name: "pgx-cpic",
    title: "Pharmacogenomics (CPIC Panel)",
    summary:
      "A 14-gene pharmacogenomics panel as FHIR R4 Genomics Observations, with CPIC phenotypes and drug-gene implications, in one QR card.",
    featuredSample: "high-risk-multi",
    readme: "codecs/pgx-cpic/README.md",
    samples: [
      { name: "high-risk-multi", title: "High-risk multi-gene profile (16 actionable CPIC alerts)", file: "codecs/pgx-cpic/examples/high-risk-multi.json" },
      { name: "cardio-warfarin", title: "Cardiology & anticoagulation panel (CYP2C19, VKORC1, SLCO1B1)", file: "codecs/pgx-cpic/examples/cardio-warfarin.json" },
      { name: "oncology-immuno", title: "Oncology & transplant safety panel (DPYD, TPMT, UGT1A1, CYP3A5)", file: "codecs/pgx-cpic/examples/oncology-immuno.json" },
      { name: "all-normal-14", title: "All 14 CPIC genes tested — normal metabolizer baseline", file: "codecs/pgx-cpic/examples/all-normal-14.json" },
      { name: "high-risk-hybrid-shl", title: "Summary with link: 14-gene high-risk panel + embedded SMART Health Link to full report", file: "codecs/pgx-cpic/examples/high-risk-hybrid-shl.json" },
    ],
  },
  {
    name: "bp-smbp",
    title: "Home Blood Pressure (SMBP)",
    summary:
      "7 to 90 days of home blood pressure readings (up to 512 entries) as CardX FHIR R4 Bundles, with averages and BP category, in one QR card.",
    featuredSample: "stage2-90d",
    readme: "codecs/bp-smbp/README.md",
    samples: [
      { name: "stage2-90d", title: "90-day Stage 2 morning-surge hypertension log (180 readings, Omron UDI)", file: "codecs/bp-smbp/examples/stage2-90d.json" },
      { name: "controlled-30d", title: "30-day treated hypertension log well-controlled on lisinopril (60 readings)", file: "codecs/bp-smbp/examples/controlled-30d.json" },
      { name: "pregnancy-preeclampsia-watch", title: "14-day third-trimester preeclampsia watch (28 readings)", file: "codecs/bp-smbp/examples/pregnancy-preeclampsia-watch.json" },
      { name: "minimal-7d", title: "7-day normal home blood pressure log (14 readings)", file: "codecs/bp-smbp/examples/minimal-7d.json" },
    ],
  },
  {
    name: "cied-implant",
    title: "Cardiac Implantable Device (CIED)",
    summary:
      "Emergency pacemaker and defibrillator wallet card covering device UDI, leads, MRI safety conditions, and telemetry as FHIR R4 Bundles.",
    featuredSample: "crt-d-heart-failure",
    readme: "codecs/cied-implant/README.md",
    samples: [
      { name: "crt-d-heart-failure", title: "Biventricular CRT-D defibrillator (3 leads, 1.5 T MR Conditional, full telemetry)", file: "codecs/cied-implant/examples/crt-d-heart-failure.json" },
      { name: "dual-chamber-pacemaker", title: "Dual-chamber DDD pacemaker (1.5/3.0 T MR Conditional, full telemetry)", file: "codecs/cied-implant/examples/dual-chamber-pacemaker.json" },
      { name: "icd-abandoned-lead-mri-unsafe", title: "Single-chamber ICD with abandoned legacy lead (MR Unsafe red alert)", file: "codecs/cied-implant/examples/icd-abandoned-lead-mri-unsafe.json" },
      { name: "leadless-micra", title: "Minimal intracardiac leadless pacemaker (VVIR, 0 leads, 3.0 T MR Conditional)", file: "codecs/cied-implant/examples/leadless-micra.json" },
    ],
  },
  {
    name: "adi-polst",
    title: "Advance Directives & POLST (ADI)",
    summary:
      "Emergency Advance Directives, healthcare proxy designations, and POLST resuscitation orders — with optional link to the signed PDF — as PACIO ADI FHIR R4 Bundles.",
    featuredSample: "pacio-adi-pmo-hybrid-shl",
    readme: "codecs/adi-polst/README.md",
    samples: [
      { name: "pacio-adi-pmo-hybrid-shl", title: "PACIO ADI 2.0 Portable Medical Orders (Betsy Smith-Johnson) + bound full PMO & signed PDF", file: "codecs/adi-polst/examples/pacio-adi-pmo-hybrid-shl.json" },
      { name: "dnr-comfort-polst", title: "Comfort-focused DNR/DNI POLST with proxies, clinician NPI & witnesses", file: "codecs/adi-polst/examples/dnr-comfort-polst.json" },
      { name: "selective-treatment-polst", title: "Selective-treatment DNR POLST (IV fluids & antibiotics, no ICU intubation)", file: "codecs/adi-polst/examples/selective-treatment-polst.json" },
      { name: "full-code-advance-directive", title: "Full-code advance directive with proxies, organ donation & notarized attestation", file: "codecs/adi-polst/examples/full-code-advance-directive.json" },
      { name: "minimal-proxy-only", title: "Minimal healthcare proxy card (single primary healthcare agent)", file: "codecs/adi-polst/examples/minimal-proxy-only.json" },
    ],
  },
  {
    name: "insurance-card",
    title: "Health Insurance & Benefit Card",
    summary:
      "Digital health insurance wallet card covering member identity, pharmacy routing (RxBIN/PCN), payer contacts, and up to 16 benefit cost-sharing rows in CARIN C4DIC FHIR R4.",
    featuredSample: "c4dic-hybrid-shl",
    readme: "codecs/insurance-card/README.md",
    samples: [
      { name: "c4dic-hybrid-shl", title: "CARIN Digital Insurance Card summary + bound full card (logo, barcode, 4-member roster & SBC)", file: "codecs/insurance-card/examples/c4dic-hybrid-shl.json" },
      { name: "family-ppo-full", title: "Full family PPO card (RxBIN/PCN, 15 in-network & out-of-network cost-sharing rows)", file: "codecs/insurance-card/examples/family-ppo-full.json" },
      { name: "hdhp-hsa-individual", title: "Individual HSA-eligible high-deductible health plan with preventive tier", file: "codecs/insurance-card/examples/hdhp-hsa-individual.json" },
      { name: "medicare-advantage-hmo", title: "Medicare Advantage HMO with assigned PCP and Part D pharmacy routing", file: "codecs/insurance-card/examples/medicare-advantage-hmo.json" },
      { name: "minimal-pharmacy-card", title: "Minimal medical and pharmacy routing card (3 FHIR resources)", file: "codecs/insurance-card/examples/minimal-pharmacy-card.json" },
    ],
  },
  {
    name: "eye-exam",
    title: "Eye Exam & Vision Prescription",
    summary:
      "Packs longitudinal glaucoma and eye exam visits alongside eyeglasses and contact lens prescriptions into HL7 Eyes on FHIR R4 Bundles.",
    featuredSample: "eyecare-glaucoma-hybrid-shl",
    readme: "codecs/eye-exam/README.md",
    samples: [
      { name: "eyecare-glaucoma-hybrid-shl", title: "Eyes on FHIR glaucoma exam (Eve Bill) + bound 32-resource full exam & visual field PDFs", file: "codecs/eye-exam/examples/eyecare-glaucoma-hybrid-shl.json" },
      { name: "poag-glaucoma-3yr", title: "3-year glaucoma history (12 visits, IOP, VF/OCT, progressive glasses Rx)", file: "codecs/eye-exam/examples/poag-glaucoma-3yr.json" },
      { name: "normal-tension-glaucoma", title: "Normal-tension glaucoma (6 visits, thin corneas, 11 mmHg target IOP & progressive Rx)", file: "codecs/eye-exam/examples/normal-tension-glaucoma.json" },
      { name: "post-cataract-va-recovery", title: "Post-cataract VA recovery (4 visits, 20/80 to 20/20 + reading/computer glasses Rx)", file: "codecs/eye-exam/examples/post-cataract-va-recovery.json" },
      { name: "glasses-and-contacts-rx", title: "Dual optical prescription (progressive prism glasses + daily toric contacts)", file: "codecs/eye-exam/examples/glasses-and-contacts-rx.json" },
      { name: "minimal-screening", title: "Minimal bilateral eye screening (iCare IOP & 20/20 BCVA)", file: "codecs/eye-exam/examples/minimal-screening.json" },
    ],
  },
  {
    name: "oncology-mcode",
    title: "Oncology & Biomarker Passport (mCODE)",
    summary:
      "Portable cancer treatment and survivorship passport covering staging, biomarkers, therapies, and immunotherapy emergency alerts as HL7 mCODE FHIR R4 Bundles.",
    featuredSample: "mcode-jenny-m-hybrid-shl",
    readme: "codecs/oncology-mcode/README.md",
    samples: [
      { name: "mcode-jenny-m-hybrid-shl", title: "Official HL7 mCODE STU4 breast cancer summary (Jenny M) + bound 40-resource full chart", file: "codecs/oncology-mcode/examples/mcode-jenny-m-hybrid-shl.json" },
      { name: "nsclc-egfr-targeted", title: "Stage IVA EGFR+ lung cancer (osimertinib, irAE alert, SBRT)", file: "codecs/oncology-mcode/examples/nsclc-egfr-targeted.json" },
      { name: "breast-cancer-survivorship", title: "Stage IIA ER+/PR+/HER2- breast cancer survivorship (AC-T, IMRT, letrozole)", file: "codecs/oncology-mcode/examples/breast-cancer-survivorship.json" },
      { name: "colorectal-msi-h-immunotherapy", title: "Stage IIIB MSI-H colon cancer on active pembrolizumab (emergency irAE Flag)", file: "codecs/oncology-mcode/examples/colorectal-msi-h-immunotherapy.json" },
      { name: "minimal-early-prostate", title: "Stage IA prostate adenocarcinoma on active surveillance (ECOG 0)", file: "codecs/oncology-mcode/examples/minimal-early-prostate.json" },
    ],
  },
  {
    name: "growth-chart",
    title: "Pediatric Growth Curves",
    summary:
      "Birth-to-21 pediatric growth curves (up to 128 visits with height, weight, head circumference and BMI) as FHIR R4 vital-signs Bundles in one QR card.",
    featuredSample: "full-childhood-0-to-18y",
    readme: "codecs/growth-chart/README.md",
    samples: [
      { name: "full-childhood-0-to-18y", title: "Full childhood 0–18y curve (30 well-child visits, 19 derived BMI observations)", file: "codecs/growth-chart/examples/full-childhood-0-to-18y.json" },
      { name: "preterm-catchup-0-to-3y", title: "Preterm 31w4d catch-up curve 0–3y (14 infant/toddler visits)", file: "codecs/growth-chart/examples/preterm-catchup-0-to-3y.json" },
      { name: "short-stature-endocrine-workup", title: "Short-stature endocrine workup (10 visits, delayed bone age & mid-parental target)", file: "codecs/growth-chart/examples/short-stature-endocrine-workup.json" },
      { name: "minimal-newborn-6m", title: "Minimal newborn-to-6-month curve (4 visits)", file: "codecs/growth-chart/examples/minimal-newborn-6m.json" },
    ],
  },
  {
    name: "genetic-pedigree",
    title: "Family History & Genetic Pedigree",
    summary:
      "Packs 3- to 4-generation family health histories and genetic pedigrees (up to 48 relatives) with hereditary variants into FHIR R4 FamilyMemberHistory and Genomics Bundles.",
    featuredSample: "brca1-hboc-3gen",
    readme: "codecs/genetic-pedigree/README.md",
    samples: [
      { name: "brca1-hboc-3gen", title: "3-generation BRCA1 pedigree (18 relatives, monozygotic twins)", file: "codecs/genetic-pedigree/examples/brca1-hboc-3gen.json" },
      { name: "lynch-syndrome-4gen", title: "4-generation Lynch syndrome pedigree (22 members, MSH2 splice variant)", file: "codecs/genetic-pedigree/examples/lynch-syndrome-4gen.json" },
      { name: "hcm-cardiomyopathy-family", title: "3-generation HCM & sudden cardiac death family (14 members, MYBPC3 + escape gene)", file: "codecs/genetic-pedigree/examples/hcm-cardiomyopathy-family.json" },
      { name: "minimal-nuclear-trio", title: "Minimal 3-member nuclear trio family health history", file: "codecs/genetic-pedigree/examples/minimal-nuclear-trio.json" },
    ],
  },
];

let cachedExtensionsPromise: Promise<MeasuredExtensionCodec[]> | null = null;

/** Measure the 13 additional clinical domains and every showcase sample through the unified Merkle v1 WASM + MKV1 domain packs. */
export function measureExtensions(): Promise<MeasuredExtensionCodec[]> {
  return (cachedExtensionsPromise ??= (async () => {
    const rt = await getLocalMerkleRuntime();
    const index = JSON.parse(
      readFileSync(join(rt.packsDir, "manifests.json"), "utf8"),
    ) as LocalMerkleManifestsIndex;
    const decodeExports = WebAssembly.Module.exports(rt.decoder.module).map((e) => e.name);
    const decodeImports = WebAssembly.Module.imports(rt.decoder.module).length;
    if (decodeImports !== 0) throw new Error(`shc2-merkle-decode.wasm: expected 0 WASM imports, got ${decodeImports}`);

    const results: MeasuredExtensionCodec[] = [];
    for (const spec of EXTENSION_SPECS) {
      const manifestHash = rt.manifestHashForDomain(spec.name)!;
      const manifestKey = domainToManifestKey(spec.name)!;
      const manifestRaw = new Uint8Array(readFileSync(join(rt.objectsDir, `${manifestHash}.bin`)));
      const overlayBytes = index.overlays?.[manifestKey]?.bytes ?? manifestRaw.length;
      const sha256Bytes = hexToBytes(manifestHash);

      const samples: MeasuredExtensionSample[] = [];
      for (const s of spec.samples) {
        const modelText = readFileSync(join(REPO_ROOT, s.file), "utf8");
        const modelBytes = utf8.encode(modelText).length;
        const roundTrip = await cachedMerkleRoundTrip(spec.name, modelText);
        const bundleText = roundTrip.decText;
        const bundleRaw = utf8.encode(bundleText);
        const bundleObj = roundTrip.bundle ?? null;
        const hasShlink = Boolean(roundTrip.shlink);
        if (!bundleObj && !hasShlink) {
          throw new Error(
            `${spec.name}/${s.name}: decoded output is not a valid { bundle?, shlink? } card contents object`,
          );
        }
        const cardRaw = pack({ codec: { id: MERKLE_CODEC_ID }, input: roundTrip.encBytes });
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
        // `{codes}` / `{systems}`: counted from the Pack's vocabulary pieces at build time.
        summary: spec.summary
          .replace("{codes}", (index.vocab?.[manifestKey]?.codes ?? 0).toLocaleString("en-US"))
          .replace("{systems}", (index.vocab?.[manifestKey]?.systems ?? 0).toLocaleString("en-US")),
        featuredSample: spec.featuredSample,
        sha256: manifestHash,
        sha256Bytes,
        wasmBytes: overlayBytes,
        wasmRaw: manifestRaw,
        moduleBySha256: `packs/${manifestHash}.bin`,
        readmePath: spec.readme,
        exports: decodeExports,
        imports: decodeImports,
        samples,
      });
    }
    return results;
  })());
}
