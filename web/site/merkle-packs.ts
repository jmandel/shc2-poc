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
 *     all domain manifests + `a0_baseline`, exact flat child-object DAGs, cross-domain
 *     sharing counts, and deduplication statistics.
 *  4. Load `measurements/proposal-bench/` into
 *     typed `MerkleV1SiteData` for `EvidencePage`, `HomePage`, and the `/packs/` Explorer.
 */
import { buildPacks } from "../../tools/build-packs.ts";
import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import * as zlib from "node:zlib";
import { packResults } from "../../tools/pack-results.ts";
import { REPO_ROOT } from "../../tools/codec-catalog.ts";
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
import { decodeCbor } from "../core/packs/cbor.ts";

export { decodeCbor };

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
    groupId: "summaries-coverage",
  },
  "ips-eu": {
    title: "EU Regional IPS Overlay",
    description: "Thin regional delta manifest layering European IPS profile & coding priors onto shared IPS objects.",
    groupId: "summaries-coverage",
  },
  "insurance-card": {
    title: "CARIN Digital Insurance Card (C4DIC)",
    description: "Coverage routing, RxBIN/PCN identifiers, and multi-tier benefit cost-sharing tables.",
    groupId: "summaries-coverage",
  },
  "cycle-log": {
    title: "Menstrual Cycle & Fertility Log",
    description: "Daily calendar-grid priors, symptom set matrices, temperature series and companion entries.",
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
  "eye-exam": {
    title: "Ophthalmology & Glaucoma Exam",
    description: "IOP, visual acuity, refraction prescriptions, and Eyes on FHIR predictions.",
    groupId: "eye-dental",
  },
  "dental-chart": {
    title: "Periodontal & Dental Chart",
    description: "32-tooth spatial odontogram and 6-site probing/BOP neighbor-conditioned matrices.",
    groupId: "eye-dental",
  },
  "a0-baseline": {
    title: "A0 Universal Baseline (Zero Domain Overlay)",
    description: "Pure FHIR R4 core schema + SpecDict + shared atomic vocabularies for any arbitrary FHIR Bundle.",
    groupId: "baseline",
  },
};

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
        seriesPredictorCount: countArr(cbor.series_predictors),
        neighborPredictorCount: countArr(cbor.neighbor_predictors),
        hasCalendarGrid: Boolean(cbor.calendar_grid),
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
      return {
        predictionCount: Array.isArray(cbor.predictions) ? cbor.predictions.length : 0,
        indexedTableCount: Array.isArray(cbor.indexedTables) ? cbor.indexedTables.length : 0,
      };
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

export function loadMerkleV1Benchmarks(): MerkleV1SiteData {
  const {domains, bundlesVerified, totals} = packResults(REPO_ROOT);
  const wasms = locateMerkleWasms();
  return {
    bundlesVerified,
    domains,
    totals: {
      ...totals,
      decoderWasmBytes: wasms.decodeWasmBytes,
      decoderWasmBrotliBytes: wasms.decodeWasmBrotliBytes,
      encoderWasmBytes: wasms.encodeWasmBytes,
      encoderWasmBrotliBytes: wasms.encodeWasmBrotliBytes,
    },
  };
}

/* ---------- Pack Store Builder & Catalog Compiler ---------- */

interface BuildPacksManifestsJson {
  objects_dir: string;
  shared_bytes: number;
  shared_kb: number;
  manifests: Record<string, string>;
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
    } else {
      newest = Math.max(newest, st.mtimeMs);
    }
  }
  return newest;
}

export interface EnsurePacksOptions {
  outDir?: string;
  forceRebuild?: boolean;
  /** When true, reuse existing packs even if Rust sources were edited more recently (for fast unit tests). */
  allowStale?: boolean;
}

/**
 * Ensures all MKV1 `.bin` objects and `manifests.json` are present and up-to-date in
 * `web/generated/packs/`, invoking `cargo run --release ... --bin build_packs` when needed
 * for this checkout.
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
  const srcNewest = Math.max(
    ...["crates/shc2-merkle/src", "packs", "assets/merkle-inputs"].map(dir => newestMtimeMs(join(REPO_ROOT, dir))),
    ...["Cargo.toml", "Cargo.lock"].map(name => statSync(join(REPO_ROOT, "crates/shc2-merkle", name)).mtimeMs),
  );

  const isPresent = (dir: string): boolean => {
    const idx = join(dir, "manifests.json");
    const objs = join(dir, "objects");
    if (!existsSync(idx) || !existsSync(objs)) return false;
    const index = JSON.parse(readFileSync(idx, "utf8"));
    return Object.values(index.manifests).every((hash) => existsSync(join(objs, hash + ".bin")));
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

  buildPacks(packsDir);
  return { packsDir, objectsDir, manifestsJsonPath, rebuilt: true };
}

/**
 * Compiles `catalog.json` by decoding every MKV1 binary blob in `objectsDir` and cross-linking
 * all domain manifests + `a0_baseline`, sharing counts, overlay sizes, and benchmark stats.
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
    const meta = DOMAIN_METADATA[pm.domain] ?? {
      title: pm.domain,
      description: `Flat Merkle-v1 manifest for ${pm.domain}.`,
      groupId: clinicalGroupForCodec(pm.domain)?.id ?? "eye-dental",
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

  // Sort manifests: canonical clinical order (ips-full, ips-eu, insurance-card, ...), a0-baseline last
  manifests.sort((a, b) => {
    if (a.manifestKey === "a0_baseline") return 1;
    if (b.manifestKey === "a0_baseline") return -1;
    const rankA = a.domain === "ips-eu" ? domainCodecRank("ips-full") + 0.5 : domainCodecRank(a.domain);
    const rankB = b.domain === "ips-eu" ? domainCodecRank("ips-full") + 0.5 : domainCodecRank(b.domain);
    return rankA - rankB || a.domain.localeCompare(b.domain);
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

  const catalog: PackCatalog = {
    schemaVersion: 1,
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
    },
    manifests,
    objects: objectEntries,
  };

  writeFileSync(join(opts.packsDir, "catalog.json"), JSON.stringify(catalog, null, 2) + "\n");
  return catalog;
}
