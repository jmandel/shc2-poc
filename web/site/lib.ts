// shc2.js — the browser library published at lib/shc2.js (an ES module built from src/ by
// site/build.ts). It has what an app needs around a codec: digits <-> bytes, the card's codec
// reference and authentication envelope, a codec host that follows CODEC-ABI.md, verified WASM
// loading/auditing, a QR encoder that draws SVG, and sender-side QR budget fitting helpers.
export { bytesToDigits, cardBytesFromText, digitCountForBytes, digitsToBytes, qrVersionForBytes, SCHEME, toLinkText } from "../../src/transport.ts";
export { b64uDecode, b64uEncode } from "../../src/encoding.ts";
export { pack, parse, parseEnvelope, MERKLE_CODEC_ID, type Card, type CodecRef, type ParsedEnvelope } from "../../src/card.ts";
export {
  MerkleObjectFetcher,
  type MerkleFetchProgress,
  type MerkleFetchTelemetry,
  type MerkleManifest,
} from "../../src/merkle-store.ts";
export {
  decodeMerkleCard,
  encodeMerkleCard,
  getMerkleDecoder,
  getMerkleEncoder,
  isMerkleCardBytes,
  MerkleWasmError,
  parseMerkleCardHeader,
  type DecodedMerkleCardResult,
  type DecodeMerkleCardOptions,
  type EncodedMerkleCardResult,
  type EncodeMerkleCardOptions,
  type MerkleCardHeader,
  type MerkleWasmDecoder,
  type MerkleWasmEncoder,
} from "../../src/merkle-wasm.ts";
export {
  canUseMerkleWorker,
  decodeMerkleCardInWorker,
  encodeMerkleCardInWorker,
  getMerkleWorkerClient,
  prepareBundleInWorker,
  type MerkleWorkerProgress,
} from "../../src/merkle-worker.ts";
export {
  prepareBundle,
  prepareBundleSync,
  type PreparePolicy,
  type ThinningReport,
} from "../../src/prepare.ts";
export {
  canDecodeWithoutWasm,
  CodecError,
  decodeRawBytes,
  encodeCodec,
  encodeRawBytes,
  FHIR_GENERIC_CODEC_ID,
  hex,
  hexToBytes,
  LIMITS,
  RAW_CODEC_ID,
  RAW_CODEC_INFO,
  readCodecInfo,
  runCodec,
  sha256,
} from "../../src/host.ts";
export { auditWasm, type AuditOptions, type AuditResult } from "../../src/wasm-audit.ts";
export { fetchVerifiedWasm, WasmModuleCache, type VerifiedWasmSource } from "../../src/wasm-loader.ts";
export { encodeQr, qrToSvg, type QrCode, type QrSegment } from "../../src/qr.ts";
export {
  fitToBudget,
  applyBudgetSteps,
  evaluateBudgetSteps,
  measureCardQrVersion,
  BUDGET_LOSS_RANK,
  type BudgetStep,
  type BudgetStepResult,
  type BudgetMeasurement,
  type BudgetLossKind,
  type BudgetClinicalRisk,
  type BudgetOptions,
  type FitToBudgetOptions,
  type BudgetStepEvaluation,
  type BudgetEvaluation,
  type EncodeCardBytes,
} from "../../src/budget.ts";
import type { BudgetMeasurement } from "../../src/budget.ts";
export type FitToBudgetResult<M> = BudgetMeasurement<M>;
