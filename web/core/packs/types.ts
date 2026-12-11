/**
 * web/core/packs/types.ts — Pure TypeScript types for the Merkle-v1 Pack Catalog,
 * content-addressed MKV1 objects, and 14-domain Merkle benchmark data.
 * Zero Node or DOM imports (safe for browser, Bun, and tests).
 */

export type Mkv1ObjectKind =
  | "manifest"
  | "schema"
  | "vocab"
  | "prior"
  | "table"
  | "view"
  | "dict"
  | "text_model";

export type Mkv1Encoding = "raw" | "brotli";

export interface VocabSystemSummary {
  uri: string;
  releaseVersion?: string;
  edition?: string;
  count: number;
}

export interface PackObjectDetails {
  /** Schema metadata (kind === "schema") */
  fhirVersion?: string;
  typeCount?: number;
  valueSetCount?: number;
  /** Vocab metadata (kind === "vocab") */
  systems?: VocabSystemSummary[];
  exactUriCount?: number;
  hotWeightSystems?: number;
  /** Prior metadata (kind === "prior") */
  presencePriorCount?: number;
  enumWeightCount?: number;
  numericHintCount?: number;
  seriesPredictorCount?: number;
  neighborPredictorCount?: number;
  hasCalendarGrid?: boolean;
  hotOrdinalSystems?: number;
  textDictChunkCount?: number;
  /** Table metadata (kind === "table") */
  tableNames?: string[];
  tableRowCount?: number;
  tableRuleCount?: number;
  /** View metadata (kind === "view") */
  profileIds?: string[];
  indexedTableCount?: number;
  resourceRuleCount?: number;
  /** TextModel metadata (kind === "text_model") */
  o1Pairs?: number;
  o2Contexts?: number;
  o3Contexts?: number;
}

export interface PackObjectEntry {
  sha256: string;
  kind: Mkv1ObjectKind;
  kindCode: number;
  encoding: Mkv1Encoding;
  /** Compressed MKV1 envelope size on disk / over the wire (bytes). */
  wireBytes: number;
  /** Decompressed CBOR or raw payload bytes. */
  rawBytes: number;
  /** Logical object id from CBOR payload (or inferred label for dict). */
  id: string;
  /** Human-friendly label from build_packs or derived from id. */
  label: string;
  /** Domain slugs (display names) of manifests referencing this object. */
  sharedBy: string[];
  /** Number of domain manifests (out of 15) referencing this object. */
  sharedCount: number;
  /** True if part of the shared base / atomic CodeSystem pool (not single-domain overlay). */
  isSharedBase: boolean;
  /** Relative URL path under /packs/<sha256>.bin */
  url: string;
  /** Relative URL path under /.well-known/shc2-packs/<sha256>.bin */
  wellKnownUrl: string;
  details?: PackObjectDetails;
}

export interface ManifestChildRef {
  sha256: string;
  kind: Exclude<Mkv1ObjectKind, "manifest">;
  role: "schema" | "dict" | "text_model" | "vocab" | "prior" | "table" | "view";
  order: number;
  wireBytes: number;
  id: string;
  label: string;
  isSharedBase: boolean;
  sharedCount: number;
}

export interface PackManifestEntry {
  /** Normalized display domain name (e.g., "ips-full", "ips-eu", "cycle-log", "a0-baseline"). */
  domain: string;
  /** Key used in build_packs manifests.json (e.g., "ips", "ips_eu", "cycle-log", "a0_baseline"). */
  manifestKey: string;
  /** Logical manifest ID inside CBOR (e.g., "ips-full-v1", "cycle-log-v1"). */
  id: string;
  /** Registered 1-byte alias (1..15), or null for a0_baseline. */
  alias: number | null;
  /** Clinical group ID for UI grouping. */
  groupId: string;
  /** Human-readable title. */
  title: string;
  /** Short clinical description. */
  description: string;
  /** SHA-256 hex of this ManifestObj MKV1 envelope. */
  sha256: string;
  /** Wire size of the ManifestObj itself (bytes). */
  manifestWireBytes: number;
  /** Domain-specific overlay bytes (manifest + domain-only child objects). */
  overlayBytes: number;
  /** Sum of wire bytes of all child objects referenced by this manifest (shared + overlay). */
  totalReferencedBytes: number;
  /** Sum of wire bytes of shared base objects referenced by this manifest. */
  sharedReferencedBytes: number;
  /** Flat ordered child references (single-hop DAG). */
  children: ManifestChildRef[];
  /** Counts by object kind. */
  counts: {
    schema: number;
    dict: number;
    text_model: number;
    vocab: number;
    prior: number;
    table: number;
    view: number;
  };
  /** Optional benchmark metrics from measurements/merkle-v1.json. */
  benchmark?: MerkleDomainBenchmark;
}

export interface MerkleDomainBenchmark {
  domain: string;
  manifestKey: string;
  alias: number;
  manifestHash: string;
  sampleCount: number;
  overlayBytes: number;
  overlayKb: number;
  medianFhirBytes: number;
  medianDeflateBytes: number;
  medianFgV3Bytes: number;
  medianBespokeCardBytes: number;
  medianBespokeDecodeMs: number;
  medianA0Bytes: number;
  medianA4_32Bytes: number;
  medianA4_16Bytes: number;
  medianA4_1Bytes: number;
  medianA4PayloadBytes: number;
  encMsMedian: number;
  decMsMedian: number;
  ratioA4_32VsBespoke: number;
  ratioA4_32VsFgV3: number;
  qrVersionA4_32: number | null;
  qrVersionA4_1: number | null;
  qrVersionBespoke: number | null;
  qrVersionFgV3: number | null;
  legacyWasmBytes: number | null;
  legacyWasmBrotliBytes: number | null;
}

export interface PackCatalogSummary {
  manifestCount: number;
  domainManifestCount: number;
  uniqueObjectCount: number;
  totalUniqueBytes: number;
  sharedBaseBytes: number;
  combinedOverlayBytes: number;
  /** Sum of referenced bytes across all 15 domain manifests WITHOUT deduplication. */
  unsharedNaiveBytes: number;
  /** Bytes saved via content-addressed deduplication across the 15 domain manifests. */
  dedupSavedBytes: number;
  dedupFactor: number;
  decoderWasmBytes: number | null;
  decoderWasmBrotliBytes: number | null;
  encoderWasmBytes: number | null;
  encoderWasmBrotliBytes: number | null;
  legacyTotalWasmBytes: number;
  legacyTotalWasmBrotliBytes: number;
  legacyMinWasmBytes: number;
  legacyMaxWasmBytes: number;
}

export interface PackCatalog {
  schemaVersion: 1;
  generatedAt: string;
  a0BaselineHash: string;
  summary: PackCatalogSummary;
  manifests: PackManifestEntry[];
  objects: Record<string, PackObjectEntry>;
}

export interface MerkleV1SiteData {
  generatedAt: string;
  bundlesVerified: number;
  crossDomainChecks: number;
  totals: {
    encMsMedian: number;
    encMsP95: number;
    decMsMedian: number;
    decMsP95: number;
    sharedAtomicBytes: number;
    combinedOverlayBytes: number;
    uniqueObjects: number;
    decoderWasmBytes: number | null;
    decoderWasmBrotliBytes: number | null;
    encoderWasmBytes: number | null;
    encoderWasmBrotliBytes: number | null;
    legacyTotalWasmBytes: number;
    legacyMinWasmBytes: number;
    legacyMaxWasmBytes: number;
  };
  domains: MerkleDomainBenchmark[];
  openWorld?: {
    domain: string;
    sampleCount: number;
    medianFhirBytes: number;
    medianFgV3Bytes: number;
    medianA0Bytes: number;
    encMsMedian: number;
    decMsMedian: number;
  };
}
