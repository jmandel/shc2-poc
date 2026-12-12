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
}

export interface DomainPreset {
  id: string;
  group: "hash-addressed";
  codecName: string;
  sampleName: string;
  title: string;
  subtitle: string;
  offlineSummary: string;
  defaultShlTargetId?: string;
  modelJson: string;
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
  overlayBytes: number;
}

export interface ComposeData {
  shapes: import("../../../src/card-shape.ts").Shape[];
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
