// shc2.js — the browser library published at lib/shc2.js (an ES module built from src/ by
// site/build.ts). It has what an app needs around a codec: digits <-> bytes, the card's codec
// reference, a codec host that follows CODEC-ABI.md, a QR encoder that draws SVG, and
// sender-side QR budget fitting helpers (fitToBudget).
export { bytesToDigits, cardBytesFromText, digitCountForBytes, digitsToBytes, qrVersionForBytes, SCHEME, toLinkText } from "../src/transport.ts";
export { pack, parse, type Card, type CodecRef } from "../src/card.ts";
export { CodecError, encodeCodec, hex, hexToBytes, readCodecInfo, runCodec, LIMITS } from "../src/host.ts";
export { encodeQr, qrToSvg, type QrCode, type QrSegment } from "../src/qr.ts";
export {
  fitToBudget,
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
} from "../src/budget.ts";
import type { BudgetMeasurement } from "../src/budget.ts";
export type FitToBudgetResult<M> = BudgetMeasurement<M>;
