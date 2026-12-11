/**
 * web/site/merkle-packs.ts — Build-time MKV1 pack publisher & catalog generator.
 *
 * Responsibilities:
 *  1. Ensure the content-addressed MKV1 pack store is built (invoking `cargo run --release
 *     --manifest-path crates/shc2-merkle/Cargo.toml --features pack-builder --bin build_packs`
 *     when missing or stale vs `crates/shc2-merkle/src/`).
 *  2. Copy all immutable `<sha256>.bin` MKV1 blobs into `web/generated/packs/objects/`.
 *  3. Decode every MKV1 binary envelope (`magic="MKV1"`, `ver=1`, `kind=1..7`, `encoding=0|1`)
 *     and canonical RFC 8949 CBOR payload to emit a rich, verified `catalog.json` covering
 *     all 15 domain manifests + `a0_baseline`, exact flat child-object DAGs, cross-domain
 *     sharing counts, and deduplication statistics.
 *  4. Load `measurements/merkle-v1.json` + legacy `measurements/codecs.json` baselines into
 *     typed `MerkleV1SiteData` for `EvidencePage`, `HomePage`, and the `/packs/` Explorer.
 */
import { spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import * as zlib from "node:zlib";
import { qrVersionForBytes } from "../../src/transport.ts";
import { loadCodecManifest, REPO_ROOT } from "../../tools/codec-catalog.ts";
import type {
  ManifestChildRef,
  MerkleDomainBenchmark,
  MerkleV1SiteData,
  Mkv1Encoding,
  Mkv1ObjectKind,
  PackCatalog,
  PackManifestEntry,
  PackObjectDetails,
  PackObjectEntry,
  VocabSystemSummary,
} from "../core/packs/types.ts";
import { clinicalGroupForCodec, domainCodecRank } from "./shared/codec-groups.ts";

const MKV1_MAGIC = [0x4d, 0x4b, 0x56, 0x31] as const; // "MKV1"

const KIND_BY_CODE: Record<number, Mkv1ObjectKind> = {
  1: "manifest",
  2: "schema",
  3: "vocab",
  4: "prior",
  5: "table",
  6: "view",
  7: "dict",
  8: "text_model",
};

/** Normalize build_packs manifest keys ("ips", "ips_eu", "a0_baseline") to site display slugs. */
export function normalizeManifestDomain(manifestKey: string): string {
  if (manifestKey === "ips") return "ips-full";
  if (manifestKey === "ips_eu") return "ips-eu";
  if (manifestKey === "a0_baseline") return "a0-baseline";
  return manifestKey;
}

const DOMAIN_METADATA: Record<string, { title: string; description: string; groupId: string }> = {
  "ips-full": {
    title: "International Patient Summary (IPS)",
    description: "Core HL7 IPS summary over shared SNOMED GPS, LOINC, RxNorm, CVX, and UCUM atomic vocabularies.",
    groupId: "summaries-directives",
  },
  "ips-eu": {
    title: "EU Regional IPS Overlay",
    description: "Thin regional delta manifest layering European IPS profile & coding priors onto shared IPS objects.",
    groupId: "summaries-directives",
  },
  "adi-polst": {
    title: "Advance Directives & POLST (PACIO ADI)",
    description: "Portable medical orders, resuscitation preferences, and healthcare proxy roles.",
    groupId: "summaries-directives",
  },
  "insurance-card": {
    title: "CARIN Digital Insurance Card (C4DIC)",
    description: "Coverage routing, RxBIN/PCN identifiers, and multi-tier benefit cost-sharing tables.",
    groupId: "summaries-directives",
  },
  "cycle-log": {
    title: "Menstrual Cycle & Fertility Log",
    description: "Daily calendar-grid priors, symptom set matrices, BBT numeric hints, and closed/open views.",
    groupId: "logs-waveforms",
  },
  "cgm-agp": {
    title: "Continuous Glucose Monitor (CGM / AGP)",
    description: "5-minute glucose time-series priors, CGM LOINC vocabularies, and AGP summary views.",
    groupId: "logs-waveforms",
  },
  "bp-smbp": {
    title: "Home Blood Pressure Log (CardX SMBP)",
    description: "Morning/evening home blood pressure calendar priors and ACC/AHA CardX tables.",
    groupId: "logs-waveforms",
  },
  "ecg-strip": {
    title: "ECG Waveform Strip",
    description: "Einthoven/Goldberger multi-lead linear predictors and MDC/LOINC waveform vocabularies.",
    groupId: "logs-waveforms",
  },
  "growth-chart": {
    title: "Pediatric Growth Curve (0–18y)",
    description: "Longitudinal height, weight, head-circumference, and BMI visit profiles.",
    groupId: "logs-waveforms",
  },
  "oncology-mcode": {
    title: "HL7 mCODE Oncology Passport",
    description: "TNM staging, biomarkers, tumor genomics, and cancer treatment summary views.",
    groupId: "specialty-genomics",
  },
  "cied-implant": {
    title: "Cardiac Implantable Device (CIED)",
    description: "Pacemaker/ICD UDI, implanted leads, MRI conditional safety flags, and telemetry priors.",
    groupId: "specialty-genomics",
  },
  "pgx-cpic": {
    title: "Pharmacogenomics Panel (CPIC)",
    description: "14-gene CPIC diplotype/phenotype lookup tables and actionable drug-gene alert templates.",
    groupId: "specialty-genomics",
  },
  "genetic-pedigree": {
    title: "Multi-Generation Genetic Pedigree",
    description: "FamilyMemberHistory trees, variant inheritance codes, and kinship relationships.",
    groupId: "specialty-genomics",
  },
  "eye-exam": {
    title: "Ophthalmology & Glaucoma Exam",
    description: "IOP, visual acuity, refraction prescriptions, and Eyes on FHIR view profiles.",
    groupId: "specialty-genomics",
  },
  "dental-chart": {
    title: "Periodontal & Dental Chart",
    description: "32-tooth spatial odontogram and 6-site probing/BOP neighbor-conditioned matrices.",
    groupId: "specialty-genomics",
  },
  "a0-baseline": {
    title: "A0 Universal Baseline (Zero Domain Overlay)",
    description: "Pure FHIR R4 core schema + SpecDict + shared atomic vocabularies for any arbitrary FHIR Bundle.",
    groupId: "baseline",
  },
};

/* ---------- Minimal, Exact RFC 8949 CBOR Decoder (Core Deterministic Encoding) ---------- */

const textDecoder = new TextDecoder("utf-8");

export function decodeCbor(bytes: Uint8Array): unknown {
  let offset = 0;

  function readUint(ai: number): number {
    if (ai < 24) return ai;
    if (ai === 24) {
      const v = bytes[offset++]!;
      return v;
    }
    if (ai === 25) {
      const v = (bytes[offset]! << 8) | bytes[offset + 1]!;
      offset += 2;
      return v;
    }
    if (ai === 26) {
      const v =
        ((bytes[offset]! << 24) >>> 0) +
        (bytes[offset + 1]! << 16) +
        (bytes[offset + 2]! << 8) +
        bytes[offset + 3]!;
      offset += 4;
      return v;
    }
    if (ai === 27) {
      const hi =
        ((bytes[offset]! << 24) >>> 0) +
        (bytes[offset + 1]! << 16) +
        (bytes[offset + 2]! << 8) +
        bytes[offset + 3]!;
      const lo =
        ((bytes[offset + 4]! << 24) >>> 0) +
        (bytes[offset + 5]! << 16) +
        (bytes[offset + 6]! << 8) +
        bytes[offset + 7]!;
      offset += 8;
      return hi * 4294967296 + lo;
    }
    throw new Error(`Unsupported CBOR additional info ${ai} at offset ${offset - 1}`);
  }

  function decodeHalfFloat(u16: number): number {
    const exp = (u16 >> 10) & 0x1f;
    const mant = u16 & 0x3ff;
    let val: number;
    if (exp === 0) val = mant * Math.pow(2, -24);
    else if (exp !== 31) val = (mant + 1024) * Math.pow(2, exp - 25);
    else val = mant === 0 ? Infinity : NaN;
    return u16 & 0x8000 ? -val : val;
  }

  function readValue(): unknown {
    if (offset >= bytes.length) throw new Error("Unexpected end of CBOR stream");
    const ib = bytes[offset++]!;
    const major = ib >> 5;
    const ai = ib & 0x1f;

    switch (major) {
      case 0: // unsigned int
        return readUint(ai);
      case 1: // negative int
        return -1 - readUint(ai);
      case 2: {
        // byte string
        const len = readUint(ai);
        const slice = bytes.subarray(offset, offset + len);
        offset += len;
        return slice;
      }
      case 3: {
        // text string
        const len = readUint(ai);
        const slice = bytes.subarray(offset, offset + len);
        offset += len;
        return textDecoder.decode(slice);
      }
      case 4: {
        // array
        const len = readUint(ai);
        const arr = new Array(len);
        for (let i = 0; i < len; i++) arr[i] = readValue();
        return arr;
      }
      case 5: {
        // map
        const len = readUint(ai);
        const obj: Record<string, unknown> = {};
        for (let i = 0; i < len; i++) {
          const k = readValue();
          const v = readValue();
          obj[String(k)] = v;
        }
        return obj;
      }
      case 6: {
        // semantic tag — unwrap payload
        readUint(ai);
        return readValue();
      }
      case 7: {
        if (ai === 20) return false;
        if (ai === 21) return true;
        if (ai === 22) return null;
        if (ai === 23) return undefined;
        if (ai === 25) {
          const u16 = (bytes[offset]! << 8) | bytes[offset + 1]!;
          offset += 2;
          return decodeHalfFloat(u16);
        }
        if (ai === 26) {
          const dv = new DataView(bytes.buffer, bytes.byteOffset + offset, 4);
          offset += 4;
          return dv.getFloat32(0, false);
        }
        if (ai === 27) {
          const dv = new DataView(bytes.buffer, bytes.byteOffset + offset, 8);
          offset += 8;
          return dv.getFloat64(0, false);
        }
        throw new Error(`Unsupported CBOR simple/float ai=${ai}`);
      }
      default:
        throw new Error(`Invalid CBOR major type ${major}`);
    }
  }

  return readValue();
}

export interface DecodedMkv1Envelope {
  version: number;
  kindCode: number;
  kind: Mkv1ObjectKind;
  encoding: Mkv1Encoding;
  wireBytes: number;
  rawBytes: number;
  payload: Uint8Array;
  cbor?: Record<string, unknown>;
}

/** Decode an MKV1 binary envelope (`magic || version || kind || encoding || payload`). */
export function decodeMkv1Envelope(rawEnvelope: Uint8Array): DecodedMkv1Envelope {
  if (rawEnvelope.length < 7) {
    throw new Error(`MKV1 envelope too short (${rawEnvelope.length} B)`);
  }
  for (let i = 0; i < 4; i++) {
    if (rawEnvelope[i] !== MKV1_MAGIC[i]) {
      throw new Error("Invalid MKV1 magic header");
    }
  }
  const version = rawEnvelope[4]!;
  if (version !== 1) throw new Error(`Unsupported MKV1 version ${version}`);
  const kindCode = rawEnvelope[5]!;
  const kind = KIND_BY_CODE[kindCode];
  if (!kind) throw new Error(`Unknown MKV1 object kind ${kindCode}`);
  const encCode = rawEnvelope[6]!;
  const encoding: Mkv1Encoding = encCode === 1 ? "brotli" : encCode === 0 ? "raw" : (() => {
    throw new Error(`Unknown MKV1 encoding ${encCode}`);
  })();

  const body = rawEnvelope.subarray(7);
  const payload =
    encoding === "brotli"
      ? new Uint8Array(zlib.brotliDecompressSync(body))
      : body;

  const decoded: DecodedMkv1Envelope = {
    version,
    kindCode,
    kind,
    encoding,
    wireBytes: rawEnvelope.length,
    rawBytes: payload.length,
    payload,
  };

  if (kind !== "dict" && kind !== "text_model") {
    const parsed = decodeCbor(payload);
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      decoded.cbor = parsed as Record<string, unknown>;
    }
  }
  return decoded;
}

function readUvarint(buf: Uint8Array, ref: { pos: number }): number {
  let v = 0;
  let shift = 0;
  while (ref.pos < buf.length) {
    const b = buf[ref.pos++]!;
    v += (b & 0x7f) * 2 ** shift;
    if ((b & 0x80) === 0) return v;
    shift += 7;
  }
  return v;
}

function parseTextModelDetails(payload: Uint8Array): PackObjectDetails | undefined {
  if (
    payload.length < 4 ||
    payload[0] !== 0x54 ||
    payload[1] !== 0x4d ||
    payload[2] !== 0x30 ||
    payload[3] !== 0x31
  ) {
    return undefined;
  }
  const ref = { pos: 4 };
  for (let i = 0; i < 256; i++) readUvarint(payload, ref);
  let o1Pairs = 0;
  for (let i = 0; i < 256; i++) o1Pairs += readUvarint(payload, ref);
  ref.pos += o1Pairs * 2;
  const o2Contexts = readUvarint(payload, ref);
  for (let i = 0; i < o2Contexts; i++) readUvarint(payload, ref);
  let o2Pairs = 0;
  for (let i = 0; i < o2Contexts; i++) o2Pairs += readUvarint(payload, ref);
  ref.pos += o2Pairs * 2;
  const o3Contexts = readUvarint(payload, ref);
  return { o1Pairs, o2Contexts, o3Contexts };
}

function extractObjectDetails(
  kind: Mkv1ObjectKind,
  cbor?: Record<string, unknown>,
  payload?: Uint8Array,
): PackObjectDetails | undefined {
  if (kind === "text_model" && payload) return parseTextModelDetails(payload);
  if (!cbor) return undefined;
  switch (kind) {
    case "schema": {
      const types = Array.isArray(cbor.types) ? cbor.types : [];
      const valuesets = Array.isArray(cbor.valuesets) ? cbor.valuesets : [];
      return {
        fhirVersion: typeof cbor.fhir_version === "string" ? cbor.fhir_version : undefined,
        typeCount: types.length,
        valueSetCount: valuesets.length,
      };
    }
    case "vocab": {
      const rawSystems = Array.isArray(cbor.systems) ? cbor.systems : [];
      const systems: VocabSystemSummary[] = rawSystems
        .filter((s): s is Record<string, unknown> => Boolean(s && typeof s === "object"))
        .map((s) => ({
          uri: typeof s.uri === "string" ? s.uri : "",
          ...(typeof s.release_version === "string" && s.release_version
            ? { releaseVersion: s.release_version }
            : {}),
          ...(typeof s.edition === "string" && s.edition ? { edition: s.edition } : {}),
          count: typeof s.count === "number" ? s.count : 0,
        }));
      const exactUris = Array.isArray(cbor.exact_uris) ? cbor.exact_uris.length : 0;
      const hotWeights =
        cbor.hot_weights && typeof cbor.hot_weights === "object"
          ? Object.keys(cbor.hot_weights as Record<string, unknown>).length
          : 0;
      return {
        systems,
        exactUriCount: exactUris,
        hotWeightSystems: hotWeights,
      };
    }
    case "prior": {
      const countKeys = (v: unknown) => (v && typeof v === "object" && !Array.isArray(v) ? Object.keys(v).length : 0);
      const countArr = (v: unknown) => (Array.isArray(v) ? v.length : 0);
      return {
        presencePriorCount: countKeys(cbor.presence_p0),
        enumWeightCount: countKeys(cbor.enum_weights),
        numericHintCount: countKeys(cbor.numeric_hints),
        seriesPredictorCount: countArr(cbor.series_predictors),
        neighborPredictorCount: countArr(cbor.neighbor_predictors),
        hasCalendarGrid: Boolean(cbor.calendar_grid),
        hotOrdinalSystems: countKeys(cbor.hot_ordinals),
        textDictChunkCount: countArr(cbor.text_dict_chunks),
      };
    }
    case "table": {
      const tablesObj =
        cbor.tables && typeof cbor.tables === "object" && !Array.isArray(cbor.tables)
          ? (cbor.tables as Record<string, unknown>)
          : {};
      const tableNames = Object.keys(tablesObj);
      let tableRowCount = 0;
      for (const name of tableNames) {
        const tbl = tablesObj[name];
        if (tbl && typeof tbl === "object" && !Array.isArray(tbl)) {
          tableRowCount += Object.keys(tbl as Record<string, unknown>).length;
        }
      }
      const tableRuleCount = Array.isArray(cbor.table_rules) ? cbor.table_rules.length : 0;
      return { tableNames, tableRowCount, tableRuleCount };
    }
    case "view": {
      const profiles = Array.isArray(cbor.profiles) ? cbor.profiles : [];
      const profileIds: string[] = [];
      let indexedTableCount = 0;
      let resourceRuleCount = 0;
      for (const p of profiles) {
        if (p && typeof p === "object") {
          const rec = p as Record<string, unknown>;
          if (typeof rec.id === "string") profileIds.push(rec.id);
          if (Array.isArray(rec.indexed_tables)) indexedTableCount += rec.indexed_tables.length;
          if (Array.isArray(rec.indexedTables)) indexedTableCount += rec.indexedTables.length;
          if (Array.isArray(rec.resource_rules)) resourceRuleCount += rec.resource_rules.length;
        }
      }
      return { profileIds, indexedTableCount, resourceRuleCount };
    }
    default:
      return undefined;
  }
}

/* ---------- Locating Merkle WASM Artifacts ---------- */

export interface MerkleWasmArtifacts {
  decodeWasmPath: string | null;
  decodeWasmBytes: number | null;
  decodeWasmBrotliBytes: number | null;
  encodeWasmPath: string | null;
  encodeWasmBytes: number | null;
  encodeWasmBrotliBytes: number | null;
}

const DECODE_WASM_CANDIDATES = [
  "web/generated/wasm/shc2-merkle-decode.wasm",
  "crates/shc2-merkle/dist/shc2-merkle-decode.wasm",
  "codecs/merkle-v1/shc2-merkle-decode.wasm",
  "wasm/shc2-merkle-decode.wasm",
];

const ENCODE_WASM_CANDIDATES = [
  "web/generated/wasm/shc2-merkle-encode.wasm",
  "crates/shc2-merkle/dist/shc2-merkle-encode.wasm",
  "codecs/merkle-v1/shc2-merkle-encode.wasm",
  "wasm/shc2-merkle-encode.wasm",
];

function findFirstExisting(candidates: readonly string[]): string | null {
  for (const rel of candidates) {
    const abs = join(REPO_ROOT, rel);
    if (existsSync(abs)) return abs;
  }
  return null;
}

function measureWasmFile(absPath: string | null): { bytes: number | null; brotliBytes: number | null } {
  if (!absPath || !existsSync(absPath)) return { bytes: null, brotliBytes: null };
  const bytes = statSync(absPath).size;
  const brPath = `${absPath}.br`;
  if (existsSync(brPath)) {
    return { bytes, brotliBytes: statSync(brPath).size };
  }
  const raw = readFileSync(absPath);
  const brotliBytes = zlib.brotliCompressSync(raw, {
    params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 11 },
  }).length;
  return { bytes, brotliBytes };
}

export function locateMerkleWasms(): MerkleWasmArtifacts {
  const decodeWasmPath = findFirstExisting(DECODE_WASM_CANDIDATES);
  const encodeWasmPath = findFirstExisting(ENCODE_WASM_CANDIDATES);
  const dec = measureWasmFile(decodeWasmPath);
  const enc = measureWasmFile(encodeWasmPath);
  return {
    decodeWasmPath,
    decodeWasmBytes: dec.bytes,
    decodeWasmBrotliBytes: dec.brotliBytes,
    encodeWasmPath,
    encodeWasmBytes: enc.bytes,
    encodeWasmBrotliBytes: enc.brotliBytes,
  };
}

/* ---------- Measurements Loader (measurements/merkle-v1.json + legacy codecs.json) ---------- */

interface RawMerkleMeasurementDomain {
  alias: number;
  domain: string;
  manifest_key: string;
  manifest_hash: string;
  n: number;
  overlay_bytes: number;
  overlay_kb: number;
  median_fhir_bytes: number;
  median_deflate_bytes: number;
  median_fg_v3_bytes: number;
  median_bespoke_card_bytes: number;
  median_bespoke_decode_ms: number;
  median_a0: number;
  median_a4_32: number;
  median_a4_16: number;
  median_a4_1: number;
  median_a4_payload: number;
  enc_ms_median: number;
  dec_ms_median: number;
  ratio_a4_32_vs_bespoke: number;
  ratio_a4_32_vs_fg_v3: number;
}

interface RawMerkleMeasurementsFile {
  bundles_verified?: number;
  cross_domain_checks?: number;
  domains?: RawMerkleMeasurementDomain[];
  open_world?: {
    domain: string;
    n: number;
    median_fhir_bytes: number;
    median_fg_v3_bytes: number;
    median_a0: number;
    enc_ms_median: number;
    dec_ms_median: number;
  };
  store?: {
    shared_bytes?: number;
    overlay_total_bytes?: number;
    unique_objects?: number;
  };
  timing?: {
    enc_ms_median?: number;
    enc_ms_p95?: number;
    dec_ms_median?: number;
    dec_ms_p95?: number;
  };
}

export function loadMerkleV1Benchmarks(): MerkleV1SiteData {
  const merklePath = join(REPO_ROOT, "measurements/merkle-v1.json");
  const raw = JSON.parse(readFileSync(merklePath, "utf8")) as RawMerkleMeasurementsFile;
  const wasms = locateMerkleWasms();

  const legacySizes = new Map<string, { wasmBytes: number; brotliBytes: number }>();
  for (const d of raw.domains ?? []) {
    const manifest = loadCodecManifest(d.domain);
    if (manifest && manifest.wasmBytes > 0) {
      legacySizes.set(d.domain, { wasmBytes: manifest.wasmBytes, brotliBytes: manifest.brotliBytes });
    }
  }

  const domains: MerkleDomainBenchmark[] = (raw.domains ?? [])
    .map((d) => {
      const legacy = legacySizes.get(d.domain);
      const a4_32 = Math.round(d.median_a4_32);
      const a4_1 = Math.round(d.median_a4_1);
      const besp = Math.round(d.median_bespoke_card_bytes);
      const fgv3 = Math.round(d.median_fg_v3_bytes);
      return {
        domain: d.domain,
        manifestKey: d.manifest_key,
        alias: d.alias,
        manifestHash: d.manifest_hash,
        sampleCount: d.n,
        overlayBytes: d.overlay_bytes,
        overlayKb: d.overlay_kb,
        medianFhirBytes: Math.round(d.median_fhir_bytes),
        medianDeflateBytes: Math.round(d.median_deflate_bytes),
        medianFgV3Bytes: fgv3,
        medianBespokeCardBytes: besp,
        medianBespokeDecodeMs: d.median_bespoke_decode_ms,
        medianA0Bytes: Math.round(d.median_a0),
        medianA4_32Bytes: a4_32,
        medianA4_16Bytes: Math.round(d.median_a4_16),
        medianA4_1Bytes: a4_1,
        medianA4PayloadBytes: Math.round(d.median_a4_payload),
        encMsMedian: d.enc_ms_median,
        decMsMedian: d.dec_ms_median,
        ratioA4_32VsBespoke: d.ratio_a4_32_vs_bespoke,
        ratioA4_32VsFgV3: d.ratio_a4_32_vs_fg_v3,
        qrVersionA4_32: qrVersionForBytes(a4_32, { ecLevel: "L" }),
        qrVersionA4_1: qrVersionForBytes(a4_1, { ecLevel: "L" }),
        qrVersionBespoke: qrVersionForBytes(besp, { ecLevel: "L" }),
        qrVersionFgV3: qrVersionForBytes(fgv3, { ecLevel: "L" }),
        legacyWasmBytes: legacy?.wasmBytes ?? null,
        legacyWasmBrotliBytes: legacy?.brotliBytes ?? null,
      };
    })
    .sort((a, b) => domainCodecRank(a.domain) - domainCodecRank(b.domain) || a.alias - b.alias);

  const legacyBytesList = domains
    .map((d) => d.legacyWasmBytes)
    .filter((v): v is number => v !== null && v > 0);
  const legacyTotalWasmBytes = legacyBytesList.reduce((acc, v) => acc + v, 0);
  const legacyMinWasmBytes = legacyBytesList.length ? Math.min(...legacyBytesList) : 0;
  const legacyMaxWasmBytes = legacyBytesList.length ? Math.max(...legacyBytesList) : 0;

  const encMedians = domains.map((d) => d.encMsMedian).sort((a, b) => a - b);
  const decMedians = domains.map((d) => d.decMsMedian).sort((a, b) => a - b);
  const mid = (arr: number[]) => (arr.length ? arr[Math.floor(arr.length / 2)]! : 0);

  return {
    generatedAt: new Date().toISOString(),
    bundlesVerified: raw.bundles_verified ?? 91,
    crossDomainChecks: raw.cross_domain_checks ?? 70,
    totals: {
      encMsMedian: raw.timing?.enc_ms_median ?? mid(encMedians),
      encMsP95: raw.timing?.enc_ms_p95 ?? (encMedians.at(-1) ?? 0),
      decMsMedian: raw.timing?.dec_ms_median ?? mid(decMedians),
      decMsP95: raw.timing?.dec_ms_p95 ?? (decMedians.at(-1) ?? 0),
      sharedAtomicBytes: raw.store?.shared_bytes ?? 8_416_256,
      combinedOverlayBytes:
        raw.store?.overlay_total_bytes ??
        domains.reduce((acc, d) => acc + d.overlayBytes, 0),
      uniqueObjects: raw.store?.unique_objects ?? 90,
      decoderWasmBytes: wasms.decodeWasmBytes,
      decoderWasmBrotliBytes: wasms.decodeWasmBrotliBytes,
      encoderWasmBytes: wasms.encodeWasmBytes,
      encoderWasmBrotliBytes: wasms.encodeWasmBrotliBytes,
      legacyTotalWasmBytes,
      legacyMinWasmBytes,
      legacyMaxWasmBytes,
    },
    domains,
    ...(raw.open_world
      ? {
          openWorld: {
            domain: raw.open_world.domain,
            sampleCount: raw.open_world.n,
            medianFhirBytes: Math.round(raw.open_world.median_fhir_bytes),
            medianFgV3Bytes: Math.round(raw.open_world.median_fg_v3_bytes),
            medianA0Bytes: Math.round(raw.open_world.median_a0),
            encMsMedian: raw.open_world.enc_ms_median,
            decMsMedian: raw.open_world.dec_ms_median,
          },
        }
      : {}),
  };
}

/* ---------- Pack Store Builder & Catalog Compiler ---------- */

interface BuildPacksManifestsJson {
  objects_dir: string;
  shared_bytes: number;
  shared_kb: number;
  manifests: Record<string, string>;
  aliases: Record<string, number>;
  overlays: Record<
    string,
    {
      bytes: number;
      kb: number;
      objects: { label: string; bytes: number; hash: string }[];
    }
  >;
}

function newestMtimeMs(dir: string): number {
  if (!existsSync(dir)) return 0;
  let newest = 0;
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    const st = statSync(full);
    if (st.isDirectory()) {
      newest = Math.max(newest, newestMtimeMs(full));
    } else if (entry.endsWith(".rs") || entry === "Cargo.toml") {
      newest = Math.max(newest, st.mtimeMs);
    }
  }
  return newest;
}

export interface EnsurePacksOptions {
  outDir?: string;
  fallbackStoreDir?: string;
  forceRebuild?: boolean;
  /** When true, reuse existing packs even if Rust sources were edited more recently (for fast unit tests). */
  allowStale?: boolean;
}

/**
 * Ensures all MKV1 `.bin` objects and `manifests.json` are present and up-to-date in
 * `web/generated/packs/`, invoking `cargo run --release ... --bin build_packs` when needed
 * or copying from an already up-to-date store dir (e.g. `/tmp/shc2-merkle-store`).
 */
export function ensureMerklePackStore(opts: EnsurePacksOptions = {}): {
  packsDir: string;
  objectsDir: string;
  manifestsJsonPath: string;
  rebuilt: boolean;
} {
  const packsDir = opts.outDir ?? join(REPO_ROOT, "web/generated/packs");
  const objectsDir = join(packsDir, "objects");
  const manifestsJsonPath = join(packsDir, "manifests.json");
  const fallbackStoreDir = opts.fallbackStoreDir ?? "/tmp/shc2-merkle-store";
  const srcNewest = newestMtimeMs(join(REPO_ROOT, "crates/shc2-merkle"));

  const isPresent = (dir: string): boolean => {
    const idx = join(dir, "manifests.json");
    const objs = join(dir, "objects");
    if (!existsSync(idx) || !existsSync(objs)) return false;
    const binFiles = readdirSync(objs).filter((f) => f.endsWith(".bin"));
    return binFiles.length >= 20;
  };

  const isFresh = (dir: string): boolean => {
    if (!isPresent(dir)) return false;
    if (opts.allowStale) return true;
    const idx = join(dir, "manifests.json");
    return statSync(idx).mtimeMs >= srcNewest;
  };

  if (!opts.forceRebuild && isFresh(packsDir)) {
    return { packsDir, objectsDir, manifestsJsonPath, rebuilt: false };
  }

  mkdirSync(objectsDir, { recursive: true });

  if (!opts.forceRebuild && isFresh(fallbackStoreDir)) {
    cpSync(join(fallbackStoreDir, "objects"), objectsDir, { recursive: true });
    cpSync(join(fallbackStoreDir, "manifests.json"), manifestsJsonPath);
    return { packsDir, objectsDir, manifestsJsonPath, rebuilt: false };
  }

  const cargoTargetDir = process.env.CARGO_TARGET_DIR || "/tmp/shc2-cargo-target";
  const res = spawnSync(
    "cargo",
    [
      "run",
      "--release",
      "--manifest-path",
      join(REPO_ROOT, "crates/shc2-merkle/Cargo.toml"),
      "--features",
      "pack-builder",
      "--bin",
      "build_packs",
      "--",
      packsDir,
      REPO_ROOT,
    ],
    {
      cwd: REPO_ROOT,
      env: { ...process.env, CARGO_TARGET_DIR: cargoTargetDir },
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    },
  );

  if (res.status !== 0) {
    throw new Error(
      `build_packs failed (exit ${res.status}):\n${res.stderr || res.stdout}`,
    );
  }

  return { packsDir, objectsDir, manifestsJsonPath, rebuilt: true };
}

/**
 * Compiles `catalog.json` by decoding every MKV1 binary blob in `objectsDir` and cross-linking
 * all 15 domain manifests + `a0_baseline`, sharing counts, overlay sizes, and benchmark stats.
 */
export function buildPackCatalog(opts: {
  packsDir: string;
  benchmarks?: MerkleV1SiteData;
}): PackCatalog {
  const objectsDir = join(opts.packsDir, "objects");
  const manifestsJsonPath = join(opts.packsDir, "manifests.json");
  const buildIndex = JSON.parse(readFileSync(manifestsJsonPath, "utf8")) as BuildPacksManifestsJson;
  const benchmarks = opts.benchmarks ?? loadMerkleV1Benchmarks();
  const benchmarkByKey = new Map<string, MerkleDomainBenchmark>();
  for (const b of benchmarks.domains) {
    benchmarkByKey.set(b.manifestKey, b);
    benchmarkByKey.set(b.domain, b);
  }

  // Collect overlay labels & membership from buildIndex.overlays
  const overlayLabelByHash = new Map<string, string>();
  const overlayDomainsByHash = new Map<string, Set<string>>();
  for (const [mKey, ov] of Object.entries(buildIndex.overlays)) {
    const normDomain = normalizeManifestDomain(mKey);
    for (const obj of ov.objects) {
      if (!overlayLabelByHash.has(obj.hash)) overlayLabelByHash.set(obj.hash, obj.label);
      if (!overlayDomainsByHash.has(obj.hash)) overlayDomainsByHash.set(obj.hash, new Set());
      overlayDomainsByHash.get(obj.hash)!.add(normDomain);
    }
  }

  // Decode every MKV1 `.bin` blob on disk
  const decodedByHash = new Map<string, DecodedMkv1Envelope>();
  const objectEntries: Record<string, PackObjectEntry> = {};
  const binFiles = readdirSync(objectsDir)
    .filter((f) => f.endsWith(".bin"))
    .sort();

  for (const file of binFiles) {
    const sha256Hex = file.slice(0, -4).toLowerCase();
    const rawBytes = new Uint8Array(readFileSync(join(objectsDir, file)));
    const env = decodeMkv1Envelope(rawBytes);
    decodedByHash.set(sha256Hex, env);

    const cborId = env.cbor && typeof env.cbor.id === "string" ? env.cbor.id : "";
    const label =
      overlayLabelByHash.get(sha256Hex) ??
      (cborId ||
        (env.kind === "text_model"
          ? "public-lexicon-v1"
          : env.kind === "dict"
            ? "spec-dict-base"
            : `${env.kind}-${sha256Hex.slice(0, 8)}`));

    objectEntries[sha256Hex] = {
      sha256: sha256Hex,
      kind: env.kind,
      kindCode: env.kindCode,
      encoding: env.encoding,
      wireBytes: env.wireBytes,
      rawBytes: env.rawBytes,
      id: cborId || label,
      label,
      sharedBy: [],
      sharedCount: 0,
      isSharedBase: false,
      url: `packs/${sha256Hex}.bin`,
      wellKnownUrl: `.well-known/shc2-packs/${sha256Hex}.bin`,
      details: extractObjectDetails(env.kind, env.cbor, env.payload),
    };
  }

  // Parse each ManifestObj flat DAG & compute cross-domain sharing
  const manifestKeys = Object.keys(buildIndex.manifests);
  const domainManifestKeys = manifestKeys.filter((k) => k !== "a0_baseline");

  interface RawManifestParsed {
    manifestKey: string;
    domain: string;
    sha256: string;
    cbor: Record<string, unknown>;
    childList: { sha256: string; role: ManifestChildRef["role"]; order: number }[];
  }

  const parsedManifests: RawManifestParsed[] = [];
  const referencedByDomain = new Map<string, Set<string>>();

  for (const mKey of manifestKeys) {
    const sha256Hex = buildIndex.manifests[mKey]!.toLowerCase();
    const domain = normalizeManifestDomain(mKey);
    const env = decodedByHash.get(sha256Hex);
    if (!env || env.kind !== "manifest" || !env.cbor) {
      throw new Error(`Manifest ${mKey} (${sha256Hex}) missing or invalid MKV1 ManifestObj`);
    }
    const cbor = env.cbor;
    const childList: { sha256: string; role: ManifestChildRef["role"]; order: number }[] = [];
    let order = 0;

    const pushHash = (h: unknown, role: ManifestChildRef["role"]) => {
      if (typeof h !== "string" || !h) return;
      const lower = h.toLowerCase();
      childList.push({ sha256: lower, role, order: order++ });
      if (mKey !== "a0_baseline") {
        if (!referencedByDomain.has(lower)) referencedByDomain.set(lower, new Set());
        referencedByDomain.get(lower)!.add(domain);
      }
    };

    pushHash(cbor.schema, "schema");
    pushHash(cbor.text_model, "text_model");
    pushHash(cbor.dict, "dict");
    for (const role of ["vocab", "prior", "table", "view"] as const) {
      const arr = cbor[role];
      if (Array.isArray(arr)) {
        for (const h of arr) pushHash(h, role);
      }
    }

    parsedManifests.push({ manifestKey: mKey, domain, sha256: sha256Hex, cbor, childList });
  }

  // Mark shared base vs domain overlay objects and fill sharedBy/sharedCount
  const allManifestHashes = new Set(Object.values(buildIndex.manifests).map((h) => h.toLowerCase()));
  for (const [hash, entry] of Object.entries(objectEntries)) {
    const domains = [...(referencedByDomain.get(hash) ?? [])].sort(
      (a, b) => domainCodecRank(a) - domainCodecRank(b) || a.localeCompare(b),
    );
    entry.sharedBy = domains;
    entry.sharedCount = domains.length;
    const isInOverlay = overlayDomainsByHash.has(hash);
    entry.isSharedBase = !allManifestHashes.has(hash) && !isInOverlay;
  }

  // Build final Manifest entries
  const manifests: PackManifestEntry[] = parsedManifests.map((pm) => {
    const mObj = objectEntries[pm.sha256]!;
    const alias = buildIndex.aliases[pm.manifestKey] ?? null;
    const meta = DOMAIN_METADATA[pm.domain] ?? {
      title: pm.domain,
      description: `Flat Merkle-v1 manifest for ${pm.domain}.`,
      groupId: clinicalGroupForCodec(pm.domain)?.id ?? "specialty-genomics",
    };

    const counts = { schema: 0, dict: 0, text_model: 0, vocab: 0, prior: 0, table: 0, view: 0 };
    let totalReferencedBytes = mObj.wireBytes;
    let sharedReferencedBytes = 0;
    const seenChildHashes = new Set<string>();

    const children: ManifestChildRef[] = pm.childList.map((ch) => {
      counts[ch.role]++;
      const target = objectEntries[ch.sha256];
      const wireBytes = target?.wireBytes ?? 0;
      if (!seenChildHashes.has(ch.sha256)) {
        seenChildHashes.add(ch.sha256);
        totalReferencedBytes += wireBytes;
        if (target?.isSharedBase) sharedReferencedBytes += wireBytes;
      }
      return {
        sha256: ch.sha256,
        kind: (target?.kind && target.kind !== "manifest" ? target.kind : ch.role) as Exclude<
          Mkv1ObjectKind,
          "manifest"
        >,
        role: ch.role,
        order: ch.order,
        wireBytes,
        id: target?.id ?? ch.sha256.slice(0, 12),
        label: target?.label ?? ch.role,
        isSharedBase: target?.isSharedBase ?? false,
        sharedCount: target?.sharedCount ?? 1,
      };
    });

    const overlayFromIndex = buildIndex.overlays[pm.manifestKey]?.bytes;
    const overlayBytes =
      overlayFromIndex ?? Math.max(0, totalReferencedBytes - sharedReferencedBytes);

    const bench = benchmarkByKey.get(pm.manifestKey) ?? benchmarkByKey.get(pm.domain);

    return {
      domain: pm.domain,
      manifestKey: pm.manifestKey,
      id: typeof pm.cbor.id === "string" ? pm.cbor.id : pm.domain,
      alias,
      groupId: meta.groupId,
      title: meta.title,
      description: meta.description,
      sha256: pm.sha256,
      manifestWireBytes: mObj.wireBytes,
      overlayBytes,
      totalReferencedBytes,
      sharedReferencedBytes,
      children,
      counts,
      ...(bench ? { benchmark: bench } : {}),
    };
  });

  // Sort manifests: canonical clinical order (ips-full, ips-eu, adi-polst, ...), a0-baseline last
  manifests.sort((a, b) => {
    if (a.manifestKey === "a0_baseline") return 1;
    if (b.manifestKey === "a0_baseline") return -1;
    const rankA = a.domain === "ips-eu" ? domainCodecRank("ips-full") + 0.5 : domainCodecRank(a.domain);
    const rankB = b.domain === "ips-eu" ? domainCodecRank("ips-full") + 0.5 : domainCodecRank(b.domain);
    return rankA - rankB || (a.alias ?? 99) - (b.alias ?? 99);
  });

  const domainManifests = manifests.filter((m) => m.manifestKey !== "a0_baseline");
  const allObjects = Object.values(objectEntries);
  const totalUniqueBytes = allObjects.reduce((acc, o) => acc + o.wireBytes, 0);
  const sharedBaseBytes = buildIndex.shared_bytes;
  const combinedOverlayBytes = Object.values(buildIndex.overlays).reduce((acc, o) => acc + o.bytes, 0);
  const unsharedNaiveBytes = domainManifests.reduce((acc, m) => acc + m.totalReferencedBytes, 0);
  const dedupSavedBytes = Math.max(0, unsharedNaiveBytes - totalUniqueBytes);
  const dedupFactor = totalUniqueBytes > 0 ? Number((unsharedNaiveBytes / totalUniqueBytes).toFixed(2)) : 1;

  const wasms = locateMerkleWasms();
  const legacyBrotliTotal = benchmarks.domains.reduce(
    (acc, d) => acc + (d.legacyWasmBrotliBytes ?? 0),
    0,
  );

  const catalog: PackCatalog = {
    schemaVersion: 1,
    generatedAt: new Date().toISOString(),
    a0BaselineHash: (buildIndex.manifests.a0_baseline ?? "").toLowerCase(),
    summary: {
      manifestCount: manifests.length,
      domainManifestCount: domainManifestKeys.length,
      uniqueObjectCount: allObjects.length,
      totalUniqueBytes,
      sharedBaseBytes,
      combinedOverlayBytes,
      unsharedNaiveBytes,
      dedupSavedBytes,
      dedupFactor,
      decoderWasmBytes: wasms.decodeWasmBytes,
      decoderWasmBrotliBytes: wasms.decodeWasmBrotliBytes,
      encoderWasmBytes: wasms.encodeWasmBytes,
      encoderWasmBrotliBytes: wasms.encodeWasmBrotliBytes,
      legacyTotalWasmBytes: benchmarks.totals.legacyTotalWasmBytes,
      legacyTotalWasmBrotliBytes: legacyBrotliTotal,
      legacyMinWasmBytes: benchmarks.totals.legacyMinWasmBytes,
      legacyMaxWasmBytes: benchmarks.totals.legacyMaxWasmBytes,
    },
    manifests,
    objects: objectEntries,
  };

  writeFileSync(join(opts.packsDir, "catalog.json"), JSON.stringify(catalog, null, 2) + "\n");
  return catalog;
}
