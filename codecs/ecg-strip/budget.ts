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
        lead.samples = lead.samples.map((s) => clampI16((s * oldUv) / newUv));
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
    id: "downsample-half-rate",
    label: "Downsample to ambulatory rate (< 250 Hz)",
    description: "Decimate sample rate by powers of 2 when >= 250 Hz (e.g., 360 -> 180 Hz, 250 -> 125 Hz, 500 -> 125 Hz), staying >= 125 Hz ambulatory monitoring grade.",
    lossKind: "coarsening",
    clinicalRisk: "moderate",
    setsSubsetted: true,
    apply(model) {
      const next = cloneInput(model);
      if (!isClinicalStrip(next)) {
        return { model: next, changed: false, receipt: "Link-only ECG card has no waveform samples" };
      }
      const sampleCount = next.leads[0]?.samples.length ?? 0;
      if (next.sampleRateHz < 250 || sampleCount < 2) {
        return {
          model: next,
          changed: false,
          receipt: `Sample rate already ${next.sampleRateHz} Hz (< 250 Hz)`,
        };
      }

      const oldRate = next.sampleRateHz;
      let factor = 1;
      let newRate = oldRate;
      while (newRate >= 250 && Math.floor(sampleCount / (factor * 2)) >= 1) {
        const candidateRate = Math.round(oldRate / (factor * 2));
        if (candidateRate < 50) break;
        factor *= 2;
        newRate = candidateRate;
      }

      if (factor === 1) {
        return {
          model: next,
          changed: false,
          receipt: `Sample rate ${oldRate} Hz cannot be decimated further`,
        };
      }

      for (const lead of next.leads) {
        const decimated: number[] = [];
        for (let i = 0; i < lead.samples.length; i += factor) {
          decimated.push(lead.samples[i]!);
        }
        lead.samples = decimated;
      }
      next.sampleRateHz = newRate;
      const newCount = next.leads[0]?.samples.length ?? 0;
      return {
        model: next,
        changed: true,
        receipt: `Downsampled ${next.leads.length} lead(s) by ${factor}x from ${oldRate} Hz to ${newRate} Hz (${sampleCount} -> ${newCount} samples/lead)`,
      };
    },
  },
];
