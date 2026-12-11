export interface GenericPreset {
  id: string;
  name: string;
  title: string;
  subtitle: string;
  offlineSummary: string;
  fhirVersion: string;
  shlinkOnly: boolean;
  rawJson: string;
  origJsonBytes: number;
  entries: number;
  preparedJsonBytes: number;
  rewrittenStats: {
    rewrittenEntries: number;
    rewrittenRefs: number;
    strippedIds: number;
    savedBytes: number;
  };
}

export interface DomainPreset {
  id: string;
  group: "hash-addressed";
  codecName: string;
  codecLabel: string;
  sampleName: string;
  title: string;
  subtitle: string;
  offlineSummary: string;
  defaultShlTargetId?: string;
  codecRef: { id: number } | { sha256Hex: string };
  wasmSha256: string;
  modelJson: string;
  inputB64: string;
  fhirBytes: number;
  entries: number;
}

export interface ShlTargetPreset {
  id: string;
  title: string;
  subtitle: string;
  url: string;
  key: string;
  flag: string;
  exp: number;
  label: string;
  remoteInnerB64: string;
  remoteCodecName: string;
  targetEntries: number;
  targetFhirBytes: number;
}

export interface MerkleManifestRef {
  domain: string;
  id: string;
  sha256: string;
  alias: number | null;
  overlayBytes: number;
}

export interface ComposeData {
  fhirGenericCodecId: number;
  fhirGenericWasmSha256: string;
  rawCodecId: number;
  genericPresets: GenericPreset[];
  domainPresets: DomainPreset[];
  shlTargets: ShlTargetPreset[];
  demoIssuer: string;
  demoIssuerUrl: string;
  demoIssuerKid: string;
  demoIssuerEs384Kid: string;
  demoEs384KidPrefix8Hex: string;
  demoEs384PrivateJwk: JsonWebKey & { kid?: string };
  merkle?: {
    a0BaselineHash: string;
    decodeWasmUrl: string;
    encodeWasmUrl: string;
    manifests: MerkleManifestRef[];
  };
}
