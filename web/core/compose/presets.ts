import rawData from "../../generated/compose-data.json";
import type { ComposeData, DomainPreset, GenericPreset, ShlTargetPreset } from "./types.ts";

export type { ComposeData, DomainPreset, GenericPreset, ShlTargetPreset };

const data = rawData as unknown as ComposeData;

export const FHIR_GENERIC_CODEC_ID: number = data.fhirGenericCodecId;
export const FHIR_GENERIC_WASM_SHA256: string = data.fhirGenericWasmSha256;
export const RAW_JSON_CODEC_ID: number = data.rawJsonCodecId;
export const GENERIC_PRESETS: GenericPreset[] = data.genericPresets;
export const DOMAIN_PRESETS: DomainPreset[] = data.domainPresets;
export const SHL_TARGETS: ShlTargetPreset[] = data.shlTargets;
export const DEMO_ISSUER: string = data.demoIssuer;
export const DEMO_ISSUER_URL: string = data.demoIssuerUrl;
export const DEMO_ISSUER_KID: string = data.demoIssuerKid;
export const DEMO_ISSUER_ES384_KID: string = data.demoIssuerEs384Kid;
export const DEMO_ES384_KID_PREFIX8_HEX: string = data.demoEs384KidPrefix8Hex;
export const DEMO_ES384_PRIVATE_JWK: JsonWebKey & { kid?: string } = data.demoEs384PrivateJwk;
