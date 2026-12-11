import type { Jwks } from "../../../src/auth.ts";

export type SampleAuthMode = "es384" | "hash-listed" | "unsigned";

export interface RegisteredCodecPin {
  id: number;
  name: string;
  sha256: string;
  url: string;
  wasmBytes?: number;
}

export interface HashCodecPin {
  name: string;
  sha256: string;
  url: string;
  wasmBytes?: number;
}

export interface CycleLogSampleMeta {
  name: string;
  title: string;
  bytes: number;
}

export interface CycleLogCardEntry {
  name: string;
  card: string;
  cardBytes: number;
}

export interface GenericCardEntry {
  name: string;
  title: string;
  subtitle: string;
  fhirVersion: string;
  card: string;
  cardBytes: number;
  origJsonBytes: number;
  preparedJsonBytes: number;
  qrL: number | null;
  rewrittenRefs: number;
  strippedIds: number;
  savedBytes: number;
  shlinkOnly: boolean;
  authMode: SampleAuthMode;
}

export interface ExtensionSampleEntry {
  name: string;
  title: string;
  card: string;
  cardBytes: number;
  bundleBytes: number;
  qrL: number | null;
  authMode: SampleAuthMode;
}

export interface ExtensionCodecEntry {
  name: string;
  title: string;
  paradigm: string;
  summary: string;
  featuredSample: string;
  sha256: string;
  wasmBytes: number;
  samples: ExtensionSampleEntry[];
}

export type DemoCardKind = "hash-listed" | "linked" | "signed" | "hash-listed-link";

export interface DemoCardItem {
  id: string;
  kind: DemoCardKind;
  modeBadge: string;
  title: string;
  subtitle: string;
  codecName: string;
  cardBytes: number;
  qrL: number | null;
  viewerHash: string;
  cardBody: string;
  isLinkForm: boolean;
  sampleKey?: string;
  hashPrefix?: string;
  shlPath?: string;
}

export interface MerkleManifestPin {
  domain: string;
  id: string;
  sha256: string;
  alias: number | null;
  overlayBytes: number;
}

/** Metadata attached to `LoadedRecord` when an exact legacy v0 demo QR was decoded via its Merkle v1 equivalent. */
export interface LegacyUpgradeInfo {
  legacyCodec: string;
  legacyBytes: number;
  merkleBytes: number;
  domain: string;
  sampleName: string;
}

export interface ViewerData {
  samples: CycleLogSampleMeta[];
  codecs: RegisteredCodecPin[];
  codecPins: HashCodecPin[];
  cards: CycleLogCardEntry[];
  genericCards: GenericCardEntry[];
  extensions: ExtensionCodecEntry[];
  demoIssuer: string;
  demoIssuerUrl: string;
  demoIssuerKid: string;
  demoIssuerEs384Kid: string;
  demoJwks: Jwks;
  demoShlPaths: string[];
  demoCards: DemoCardItem[];
  merkle?: {
    a0BaselineHash: string;
    decodeWasmUrl: string;
    catalogUrl: string;
    manifests: MerkleManifestPin[];
  };
}
