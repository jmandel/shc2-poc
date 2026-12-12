import rawData from "../../generated/compose-data.json";
import { CLINICAL_CODEC_GROUPS, domainCodecRank } from "../../site/shared/codec-groups.ts";
import type { ComposeData, DomainPreset, GenericPreset, MerkleManifestRef, ShlTargetPreset } from "./types.ts";

export type { ComposeData, DomainPreset, GenericPreset, MerkleManifestRef, ShlTargetPreset };

export interface DomainPresetGroup {
  readonly id: string;
  readonly label: string;
  readonly presets: DomainPreset[];
}

const data = rawData as unknown as ComposeData;

export const FHIR_GENERIC_CODEC_ID: number = data.fhirGenericCodecId;
export const FHIR_GENERIC_WASM_SHA256: string = data.fhirGenericWasmSha256;
export const CARD_SHAPES = data.shapes;
export const RAW_CODEC_ID: number = data.rawCodecId;
export const GENERIC_PRESETS: GenericPreset[] = data.genericPresets;
export const DOMAIN_PRESETS: DomainPreset[] = [...data.domainPresets].sort(
  (a, b) => domainCodecRank(a.codecName) - domainCodecRank(b.codecName),
);

export const DOMAIN_PRESET_GROUPS: readonly DomainPresetGroup[] = (() => {
  const groupedIds = new Set<string>();
  const groups: DomainPresetGroup[] = CLINICAL_CODEC_GROUPS.map((g) => {
    const inGroup = new Set(g.codecs);
    const presets = DOMAIN_PRESETS.filter((p) => inGroup.has(p.codecName));
    for (const p of presets) groupedIds.add(p.id);
    return { id: g.id, label: g.label, presets };
  }).filter((g) => g.presets.length > 0);

  const ungrouped = DOMAIN_PRESETS.filter((p) => !groupedIds.has(p.id));
  if (ungrouped.length > 0) {
    groups.push({ id: "other-specialty", label: "Other specialty codecs", presets: ungrouped });
  }
  return groups;
})();

export const SHL_TARGETS: ShlTargetPreset[] = data.shlTargets;
export const DEMO_ISSUER: string = data.demoIssuer;
export const DEMO_ISSUER_URL: string = data.demoIssuerUrl;
export const DEMO_ISSUER_KID: string = data.demoIssuerKid;
export const DEMO_ISSUER_ES384_KID: string = data.demoIssuerEs384Kid;
export const DEMO_ES384_KID_PREFIX8_HEX: string = data.demoEs384KidPrefix8Hex;
export const DEMO_ES384_PRIVATE_JWK: JsonWebKey & { kid?: string } = data.demoEs384PrivateJwk;
export const MERKLE_COMPOSE_CONFIG = data.merkle ?? {
  a0BaselineHash: "",
  decodeWasmUrl: "../wasm/shc2-merkle-decode.wasm",
  encodeWasmUrl: "../wasm/shc2-merkle-encode.wasm",
  manifests: [] as MerkleManifestRef[],
};
