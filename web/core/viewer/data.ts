import rawData from "../../generated/viewer-data.json";
import type {
  CycleLogCardEntry,
  CycleLogSampleMeta,
  DemoCardItem,
  DemoCardKind,
  ExtensionCodecEntry,
  ExtensionSampleEntry,
  GenericCardEntry,
  HashCodecPin,
  MerkleManifestPin,
  RegisteredCodecPin,
  SampleAuthMode,
  ViewerData,
} from "./types.ts";
import type { Jwks } from "../../../src/auth.ts";

export type {
  CycleLogCardEntry,
  CycleLogSampleMeta,
  DemoCardItem,
  DemoCardKind,
  ExtensionCodecEntry,
  ExtensionSampleEntry,
  GenericCardEntry,
  HashCodecPin,
  MerkleManifestPin,
  RegisteredCodecPin,
  SampleAuthMode,
  ViewerData,
};

const data = rawData as unknown as ViewerData;

export const SAMPLES: CycleLogSampleMeta[] = data.samples;
export const CODECS: RegisteredCodecPin[] = data.codecs;
export const CODEC_PINS: HashCodecPin[] = data.codecPins;
export const CARDS: CycleLogCardEntry[] = data.cards;
export const GENERIC_CARDS: GenericCardEntry[] = data.genericCards;
export const EXTENSIONS: ExtensionCodecEntry[] = data.extensions;
export const DEMO_ISSUER: string = data.demoIssuer;
export const DEMO_ISSUER_URL: string = data.demoIssuerUrl;
export const DEMO_ISSUER_KID: string = data.demoIssuerKid;
export const DEMO_ISSUER_ES384_KID: string = data.demoIssuerEs384Kid;
export const DEMO_LISTS = data.demoLists ?? {};
export const DEMO_JWKS: Jwks = data.demoJwks;
export const DEMO_SHL_PATHS: string[] = data.demoShlPaths;
export const DEMO_CARDS: DemoCardItem[] = data.demoCards;
export const MERKLE_CONFIG = data.merkle ?? {
  a0BaselineHash: "",
  decodeWasmUrl: "../wasm/shc2-merkle-decode.wasm",
  catalogUrl: "../packs/catalog.json",
  manifests: [] as MerkleManifestPin[],
};
