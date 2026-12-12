// Sender-side budget steps for `ecg-strip` (`EcgStripCardContents`: `{ bundle?, shlink? }`).
// Operates natively on closed FHIR R4 `Observation.valueSampledData.{period, factor, data}`
// and `Observation.note`, preserving Track 1C's `[1, 2, 1]/4` anti-aliasing low-pass filter,
// two-stage 2x decimation, and `oldRate % nextFactor === 0` guard, and keeping any
// `codec-derived` Einthoven/Goldberger limb leads (`III`, `aVR`, `aVL`, `aVF`) mathematically
// synchronized with leads `I` and `II`. Pure, deterministic, and idempotent.

import type { BudgetStep } from "../../src/budget.ts";
import type {
  EcgStripBundleCard,
  EcgStripCardContents,
  Shc2EcgStripDerivedLeadObservation,
  Shc2EcgStripLeadObservation,
} from "./types.ts";
import {
  CODEC_PROVENANCE_SYSTEM,
  deriveLimbLeadSamples,
  periodMsFromSampleRate,
  sampleRateFromPeriodMs,
} from "./test-helpers.ts";

type AnyEcgObs = Shc2EcgStripLeadObservation | Shc2EcgStripDerivedLeadObservation;

function cloneCard(model: EcgStripCardContents): EcgStripCardContents {
  return structuredClone(model);
}

function isBundleCard(model: EcgStripCardContents): model is EcgStripBundleCard {
  return "bundle" in model && model.bundle !== undefined;
}

function isDerivedObs(obs: AnyEcgObs): obs is Shc2EcgStripDerivedLeadObservation {
  const tags = (obs.meta as { tag?: Array<{ system?: string; code?: string }> } | undefined)?.tag;
  const hasTag = Array.isArray(tags) &&
    tags.some((t) => t.system === CODEC_PROVENANCE_SYSTEM && t.code === "codec-derived");
  return hasTag || "derivedFrom" in obs;
}

function splitLeadObservations(card: EcgStripBundleCard): {
  all: AnyEcgObs[];
  direct: Shc2EcgStripLeadObservation[];
  derived: Shc2EcgStripDerivedLeadObservation[];
} {
  const all: AnyEcgObs[] = [];
  const direct: Shc2EcgStripLeadObservation[] = [];
  const derived: Shc2EcgStripDerivedLeadObservation[] = [];
  for (const e of card.bundle.entry) {
    if (e.resource.resourceType !== "Observation") continue;
    all.push(e.resource);
    if (isDerivedObs(e.resource)) {
      derived.push(e.resource);
    } else {
      direct.push(e.resource);
    }
  }
  return { all, direct, derived };
}

function parseSamples(data: string): number[] {
  return data.trim().split(" ").map((tok) => Number.parseInt(tok, 10));
}

function clampI16(v: number): number {
  const n = Math.max(-32768, Math.min(32767, Math.round(v)));
  return n === 0 ? 0 : n;
}

/**
 * Recompute any `codec-derived` limb leads (`III`, `aVR`, `aVL`, `aVF`) from updated direct
 * leads `I` and `II` so the derived leads in the FHIR Bundle stay consistent with the leads they come from.
 */
function syncDerivedLimbLeads(
  direct: readonly Shc2EcgStripLeadObservation[],
  derived: readonly Shc2EcgStripDerivedLeadObservation[],
  directSamples: readonly number[][],
  period: number,
  factor: number,
): void {
  if (derived.length === 0 || direct.length < 2) return;
  const computed = deriveLimbLeadSamples(directSamples[0]!, directSamples[1]!);
  const byMdc: Record<string, number[]> = {
    "131389": computed.III,
    "131390": computed.aVR,
    "131391": computed.aVL,
    "131392": computed.aVF,
  };
  for (const obs of derived) {
    const mdc = obs.code.coding[0]?.code;
    const vals = mdc ? byMdc[mdc] : undefined;
    obs.valueSampledData.period = period;
    obs.valueSampledData.factor = factor;
    if (vals) {
      obs.valueSampledData.data = vals.join(" ");
    }
  }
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
  model: EcgStripCardContents,
  shouldDecimate: (rateHz: number) => boolean,
  alreadyOkReceipt: (rateHz: number) => string,
): { model: EcgStripCardContents; changed: boolean; receipt: string } {
  const next = cloneCard(model);
  if (!isBundleCard(next)) {
    return { model: next, changed: false, receipt: "Link-only ECG card has no waveform samples" };
  }
  const { direct, derived } = splitLeadObservations(next);
  const first = direct[0];
  if (!first) {
    return { model: next, changed: false, receipt: "No ECG lead observations present" };
  }
  const oldRate = sampleRateFromPeriodMs(first.valueSampledData.period);
  if (oldRate === null) {
    return { model: next, changed: false, receipt: "Could not infer integer sample rate from period" };
  }
  const parsedDirect = direct.map((obs) => parseSamples(obs.valueSampledData.data));
  const sampleCount = parsedDirect[0]?.length ?? 0;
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

  const newPeriod = periodMsFromSampleRate(newRate);
  const currentFactor = first.valueSampledData.factor;
  const updatedDirect: number[][] = [];
  for (let k = 0; k < direct.length; k++) {
    let samples = parsedDirect[k]!;
    for (let p = 0; p < passes; p++) {
      samples = decimate2xAntiAliased(samples);
    }
    updatedDirect.push(samples);
    direct[k]!.valueSampledData.period = newPeriod;
    direct[k]!.valueSampledData.data = samples.join(" ");
  }
  syncDerivedLimbLeads(direct, derived, updatedDirect, newPeriod, currentFactor);

  const newCount = updatedDirect[0]?.length ?? 0;
  return {
    model: next,
    changed: true,
    receipt: `Anti-aliased 2x downsample (${factor}x total) across ${direct.length} lead(s) from ${oldRate} Hz to ${newRate} Hz (${sampleCount} -> ${newCount} samples/lead)`,
  };
}

export const BUDGET_STEPS: readonly BudgetStep<EcgStripCardContents>[] = [
  {
    id: "drop-strip-notes",
    label: "Drop strip note",
    description: "Remove the optional free-text attribution or clinical note attached to the ECG strip Observations.",
    lossKind: "omission-only",
    clinicalRisk: "low",
    setsSubsetted: true,
    apply(model) {
      const next = cloneCard(model);
      if (!isBundleCard(next)) {
        return { model: next, changed: false, receipt: "Link-only ECG card has no strip note" };
      }
      const { all } = splitLeadObservations(next);
      let hadNote = false;
      for (const obs of all) {
        if (obs.note !== undefined) {
          delete obs.note;
          hadNote = true;
        }
      }
      if (!hadNote) {
        return { model: next, changed: false, receipt: "No strip note present" };
      }
      return { model: next, changed: true, receipt: "Dropped 1 strip note" };
    },
  },
  {
    id: "quantize-10uv",
    label: "Quantize amplitude to 10 µV/unit",
    description: "Rescale integer ADC samples to 10 µV/LSB (factor 0.01 mV, 0.1 mm ECG paper precision) when factor < 0.01 mV.",
    lossKind: "coarsening",
    clinicalRisk: "low",
    setsSubsetted: true,
    apply(model) {
      const next = cloneCard(model);
      if (!isBundleCard(next)) {
        return { model: next, changed: false, receipt: "Link-only ECG card has no waveform samples" };
      }
      const { direct, derived } = splitLeadObservations(next);
      const first = direct[0];
      if (!first) {
        return { model: next, changed: false, receipt: "No ECG lead observations present" };
      }
      const oldUv = Math.round(first.valueSampledData.factor * 1000);
      if (oldUv >= 10) {
        return {
          model: next,
          changed: false,
          receipt: `Amplitude resolution already ${oldUv} µV/unit (>= 10 µV/unit)`,
        };
      }
      const newUv = 10;
      const newFactor = newUv / 1000;
      const period = first.valueSampledData.period;
      let totalSamples = 0;
      const updatedDirect: number[][] = [];
      for (const obs of direct) {
        const rescaled = parseSamples(obs.valueSampledData.data).map((s) =>
          clampI16((s * oldUv) / newUv),
        );
        updatedDirect.push(rescaled);
        obs.valueSampledData.factor = newFactor;
        obs.valueSampledData.data = rescaled.join(" ");
        totalSamples += rescaled.length;
      }
      syncDerivedLimbLeads(direct, derived, updatedDirect, period, newFactor);
      return {
        model: next,
        changed: true,
        receipt: `Rescaled ${totalSamples} samples across ${direct.length} lead(s) from ${oldUv} µV/unit to ${newUv} µV/unit`,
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
