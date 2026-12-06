// Sender-side budget steps for `ecg-strip` (`EcgStripInput`).
// Pure, deterministic, and idempotent; never mutates input models.

import type { BudgetStep } from "../../src/budget.ts";
import type { EcgStrip, EcgStripInput } from "./model.d.ts";

function cloneInput(model: EcgStripInput): EcgStripInput {
  return structuredClone(model);
}

function isClinicalStrip(model: EcgStripInput): model is EcgStrip {
  return "leads" in model;
}

function clampI16(v: number): number {
  const n = Math.max(-32768, Math.min(32767, Math.round(v)));
  return n === 0 ? 0 : n;
}

/**
 * Symmetric zero-phase 3-tap triangular `[1, 2, 1] / 4` anti-aliasing low-pass filter
 * followed by exact 2x decimation. Preserves DC exactly and avoids QRS phase shift.
 */
function decimate2xAntiAliased(samples: readonly number[]): number[] {
  const len = samples.length;
  const out: number[] = [];
  for (let i = 0; i < len; i += 2) {
    const prev = samples[i > 0 ? i - 1 : 0]!;
    const curr = samples[i]!;
    const next = samples[i + 1 < len ? i + 1 : len - 1]!;
    out.push(clampI16((prev + 2 * curr + next) / 4));
  }
  return out;
}

/**
 * Applies repeated exact 2x anti-aliased decimation while `shouldDecimate(rate)` holds,
 * strictly guarding `oldRate % (factor * 2) === 0` so odd/non-divisible sample rates
 * never incur timing/QTc rounding drift.
 */
function applyExact2xDownsample(
  model: EcgStripInput,
  shouldDecimate: (rateHz: number) => boolean,
  alreadyOkReceipt: (rateHz: number) => string,
): { model: EcgStripInput; changed: boolean; receipt: string } {
  const next = cloneInput(model);
  if (!isClinicalStrip(next)) {
    return { model: next, changed: false, receipt: "Link-only ECG card has no waveform samples" };
  }
  const sampleCount = next.leads[0]?.samples.length ?? 0;
  const oldRate = next.sampleRateHz;
  if (!shouldDecimate(oldRate) || sampleCount < 2) {
    return {
      model: next,
      changed: false,
      receipt: alreadyOkReceipt(oldRate),
    };
  }

  let factor = 1;
  let newRate = oldRate;
  let curLen = sampleCount;
  let passes = 0;
  while (shouldDecimate(newRate) && curLen >= 2) {
    const nextFactor = factor * 2;
    if (oldRate % nextFactor !== 0) break;
    const candidateRate = oldRate / nextFactor;
    if (candidateRate < 50) break;
    factor = nextFactor;
    newRate = candidateRate;
    curLen = Math.ceil(curLen / 2);
    passes++;
  }

  if (passes === 0) {
    return {
      model: next,
      changed: false,
      receipt: `Sample rate ${oldRate} Hz is not evenly divisible by 2 (skipped to avoid timing/QTc drift)`,
    };
  }

  for (const lead of next.leads) {
    let samples = lead.samples;
    for (let p = 0; p < passes; p++) {
      samples = decimate2xAntiAliased(samples);
    }
    lead.samples = samples;
  }
  next.sampleRateHz = newRate;
  const newCount = next.leads[0]?.samples.length ?? 0;
  return {
    model: next,
    changed: true,
    receipt: `Anti-aliased 2x downsample (${factor}x total) across ${next.leads.length} lead(s) from ${oldRate} Hz to ${newRate} Hz (${sampleCount} -> ${newCount} samples/lead)`,
  };
}

export const BUDGET_STEPS: readonly BudgetStep<EcgStripInput>[] = [
  {
    id: "drop-strip-notes",
    label: "Drop strip note",
    description: "Remove the optional free-text attribution or clinical note attached to the ECG strip.",
    lossKind: "omission-only",
    clinicalRisk: "low",
    setsSubsetted: true,
    apply(model) {
      const next = cloneInput(model);
      if (!isClinicalStrip(next) || next.note === undefined) {
        return { model: next, changed: false, receipt: "No strip note present" };
      }
      delete next.note;
      return { model: next, changed: true, receipt: "Dropped 1 strip note" };
    },
  },
  {
    id: "quantize-10uv",
    label: "Quantize amplitude to 10 µV/unit",
    description: "Rescale integer ADC samples to 10 µV/LSB (0.1 mm ECG paper precision) when microvoltsPerUnit < 10.",
    lossKind: "coarsening",
    clinicalRisk: "low",
    setsSubsetted: true,
    apply(model) {
      const next = cloneInput(model);
      if (!isClinicalStrip(next) || next.microvoltsPerUnit >= 10) {
        return {
          model: next,
          changed: false,
          receipt: isClinicalStrip(next)
            ? `Amplitude resolution already ${next.microvoltsPerUnit} µV/unit (>= 10 µV/unit)`
            : "Link-only ECG card has no waveform samples",
        };
      }
      const oldUv = next.microvoltsPerUnit;
      const newUv = 10;
      let totalSamples = 0;
      for (const lead of next.leads) {
        lead.samples = lead.samples.map((s: number) => clampI16((s * oldUv) / newUv));
        totalSamples += lead.samples.length;
      }
      next.microvoltsPerUnit = newUv;
      return {
        model: next,
        changed: true,
        receipt: `Rescaled ${totalSamples} samples across ${next.leads.length} lead(s) from ${oldUv} µV/unit to ${newUv} µV/unit`,
      };
    },
  },
  {
    id: "downsample-to-250hz",
    label: "Downsample to <= 250 Hz (anti-aliased 2x)",
    description: "Apply symmetric [1, 2, 1]/4 low-pass anti-aliasing pre-filter and exact 2x decimation when sampleRateHz > 250 (e.g., 500 -> 250 Hz, 360 -> 180 Hz). Skips odd sample rates to prevent timing/QTc rounding drift.",
    lossKind: "coarsening",
    clinicalRisk: "moderate",
    setsSubsetted: true,
    apply(model) {
      return applyExact2xDownsample(
        model,
        (rate) => rate > 250,
        (rate) => `Sample rate already ${rate} Hz (<= 250 Hz)`,
      );
    },
  },
  {
    id: "downsample-half-rate",
    label: "Downsample to ambulatory rate (< 250 Hz, anti-aliased 2x)",
    description: "Apply symmetric [1, 2, 1]/4 low-pass anti-aliasing pre-filter and exact 2x decimation when sampleRateHz >= 250 (e.g., 250 -> 125 Hz, 360 -> 180 Hz), staying >= 125 Hz ambulatory monitoring grade. Skips odd sample rates to prevent timing/QTc rounding drift.",
    lossKind: "coarsening",
    clinicalRisk: "moderate",
    setsSubsetted: true,
    apply(model) {
      return applyExact2xDownsample(
        model,
        (rate) => rate >= 250,
        (rate) => `Sample rate already ${rate} Hz (< 250 Hz)`,
      );
    },
  },
];
