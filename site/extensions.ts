/**
 * extensions.ts — build-time registry and measurement harness for the seven additional
 * hash-addressed domain codecs (`0x00 || sha256(wasm)`, alongside `cycle-log`). Used by both
 * `viewer/build.ts` and `site/build.ts` so the viewer manifest, `/codecs/` directory, per-codec
 * hub pages, home page, `/learn/`, `/evidence/`, and `llms.txt` all read from one source of truth.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { pack } from "../src/card.ts";
import { hex, sha256 } from "../src/host.ts";
import { bytesToDigits, toViewerQr } from "../src/transport.ts";
import { versionFor } from "./shared/qrfit.ts";

const repo = join(import.meta.dir, "..");
const utf8 = new TextEncoder();
const decUtf8 = new TextDecoder();

export interface ExtensionSampleSpec {
  name: string;
  title: string;
  file: string;
}

export interface ExtensionCodecSpec {
  name: string;
  title: string;
  paradigm: string;
  summary: string;
  featuredSample: string;
  module: string;
  readme: string;
  modelDts: string;
  samples: ExtensionSampleSpec[];
}

export interface MeasuredExtensionSample {
  name: string;
  title: string;
  file: string;
  modelBytes: number;
  modelText: string;
  cardBytes: number;
  cardRaw: Uint8Array;
  digits: string;
  qrL: number | null;
  qrM: number | null;
  bundleBytes: number;
  bundleText: string;
  entries: number;
  deflateBytes: number;
  deflateQr: number | null;
}

export interface MeasuredExtensionCodec {
  name: string;
  title: string;
  paradigm: string;
  summary: string;
  featuredSample: string;
  sha256: string;
  sha256Bytes: Uint8Array;
  wasmBytes: number;
  wasmRaw: Uint8Array;
  moduleBySha256: string;
  moduleLocal: string;
  readmePath: string;
  modelDtsPath: string;
  exports: string[];
  imports: number;
  samples: MeasuredExtensionSample[];
}

export const EXTENSION_SPECS: ExtensionCodecSpec[] = [
  {
    name: "ecg-strip",
    title: "ECG Rhythm Strip",
    paradigm: "Lossless 1D signal codec (LPC + Golomb-Rice)",
    summary:
      "100% bit-exact lossless compression of 10-second human ECG rhythm strips (PhysioNet MIT-BIH & European ST-T) expanding to FHIR R4 Observation.valueSampledData.",
    featuredSample: "afib",
    module: "codecs/ecg-strip/ecg-strip.wasm",
    readme: "codecs/ecg-strip/README.md",
    modelDts: "codecs/ecg-strip/model.d.ts",
    samples: [
      { name: "nsr", title: "Normal sinus rhythm (~74 bpm, MIT-BIH 100)", file: "codecs/ecg-strip/examples/nsr.json" },
      { name: "afib", title: "Atrial fibrillation with irregular R-R (MIT-BIH 201)", file: "codecs/ecg-strip/examples/afib.json" },
      { name: "bigeminy", title: "Ventricular bigeminy with alternating PVCs (MIT-BIH 106)", file: "codecs/ecg-strip/examples/bigeminy.json" },
      { name: "lbbb", title: "Complete left bundle branch block (MIT-BIH 109)", file: "codecs/ecg-strip/examples/lbbb.json" },
      { name: "paced", title: "Ventricular paced rhythm with spikes (MIT-BIH 107)", file: "codecs/ecg-strip/examples/paced.json" },
      { name: "vtach", title: "Ventricular tachycardia / flutter (MIT-BIH 207)", file: "codecs/ecg-strip/examples/vtach.json" },
      { name: "av-block", title: "2nd-degree Mobitz II AV block (MIT-BIH 231)", file: "codecs/ecg-strip/examples/av-block.json" },
      { name: "stemi", title: "Acute inferior ST-segment elevation (European ST-T e0103)", file: "codecs/ecg-strip/examples/stemi.json" },
    ],
  },
  {
    name: "cgm-agp",
    title: "CGM & Ambulatory Glucose Profile",
    paradigm: "Lossless time-series + deterministic FHIR summary synthesizer",
    summary:
      "100% lossless 14-day FreeStyle Libre CGM glucose traces (up to 4,019 readings) expanding into full HL7 FHIR R4 CGM IG Bundles with integer-computed GMI, CV, Mean, and 5-band TIR.",
    featuredSample: "libre-14d",
    module: "codecs/cgm-agp/cgm-agp.wasm",
    readme: "codecs/cgm-agp/README.md",
    modelDts: "codecs/cgm-agp/model.d.ts",
    samples: [
      { name: "libre-14d", title: "14-day FreeStyle Libre trace (4,019 readings, real sensor)", file: "codecs/cgm-agp/examples/libre-14d.json" },
      { name: "libre-7d-exact", title: "7-day exact 1-second timestamp trace (2,016 readings)", file: "codecs/cgm-agp/examples/libre-7d-exact.json" },
      { name: "t1d-variable-14d", title: "14-day high-variability Type 1 diabetes trace (3,792 readings)", file: "codecs/cgm-agp/examples/t1d-variable-14d.json" },
      { name: "clinic-3d-compact", title: "3-day compact clinic snapshot (864 readings)", file: "codecs/cgm-agp/examples/clinic-3d-compact.json" },
      { name: "clinic-3d-hybrid-shl", title: "Hybrid: 3-day offline preview + embedded SHLink to 14-day trace", file: "codecs/cgm-agp/examples/clinic-3d-hybrid-shl.json" },
    ],
  },
  {
    name: "ips-full",
    title: "IPS Full (732k Big-4 Termpack)",
    paradigm: "732,411 active concepts (SNOMED US + LOINC 2.83 + RxNorm + ICD-10-CM + ATC/EDQM/CVX) + embedded link",
    summary:
      "Full HL7 IPS 2.0.1 + Big-4 US clinical codec embedding 732,411 active concepts across 10 terminologies in a zero-import WebAssembly module, with deterministic check-digit reconstruction and optional embedded SMART Health Links.",
    featuredSample: "us-polypharmacy-ips",
    module: "codecs/ips-full/ips-full.wasm",
    readme: "codecs/ips-full/README.md",
    modelDts: "codecs/ips-full/model.d.ts",
    samples: [
      { name: "us-polypharmacy-ips", title: "Complex US polypharmacy IPS (RxNorm SCD, ICD-10-CM, rare SNOMED, LOINC 2.83)", file: "codecs/ips-full/examples/us-polypharmacy-ips.model.json" },
      { name: "ed-trauma-transfer", title: "ED trauma transfer IPS with blood gas, troponin, devices & allergies", file: "codecs/ips-full/examples/ed-trauma-transfer.model.json" },
      { name: "oncology-traveler", title: "Oncology traveler IPS with antineoplastics, pathology & EDQM IV routes", file: "codecs/ips-full/examples/oncology-traveler.model.json" },
      { name: "hybrid-ips-with-shlink", title: "Summary with link: offline IPS snapshot + embedded SMART Health Link to full EHR", file: "codecs/ips-full/examples/hybrid-ips-with-shlink.model.json" },
      { name: "shlink-only-compact", title: "Link-only card (compact remote pointer, no inline Bundle)", file: "codecs/ips-full/examples/shlink-only-compact.model.json" },
    ],
  },
  {
    name: "ips-summary",
    title: "IPS Lite (IPS Free Set)",
    paradigm: "Embedded 8,207-concept SNOMED CT IPS Free Set + EDQM + LOINC dictionary",
    summary:
      "Compact HL7 FHIR R4 International Patient Summary codec embedding the 8,207-concept SNOMED CT IPS Free Set, EDQM, and LOINC terms inside WebAssembly.",
    featuredSample: "complex-multimorbid",
    module: "codecs/ips-summary/ips-summary.wasm",
    readme: "codecs/ips-summary/README.md",
    modelDts: "codecs/ips-summary/model.d.ts",
    samples: [
      { name: "complex-multimorbid", title: "Complex older adult traveler (68 yo, 41 FHIR resources)", file: "codecs/ips-summary/examples/complex-multimorbid.model.json" },
      { name: "pediatric-asthma", title: "Pediatric asthma & severe peanut allergy (9 yo)", file: "codecs/ips-summary/examples/pediatric-asthma.model.json" },
      { name: "prenatal-summary", title: "Pregnant traveler IPS with obstetrics & Rh status (31 yo)", file: "codecs/ips-summary/examples/prenatal-summary.model.json" },
      { name: "healthy-minimal", title: "Healthy adult traveler minimal IPS (34 yo)", file: "codecs/ips-summary/examples/healthy-minimal.model.json" },
    ],
  },
  {
    name: "dental-chart",
    title: "Dental & Periodontal Exam",
    paradigm: "2D spatial anatomical differential coding (32 teeth × 6 sites)",
    summary:
      "Full 32-tooth adult restorative and 6-site periodontal charting using arch-order spatial prediction, expanding to FHIR R4 Observation bundles plus computed AAP/EFP summary metrics.",
    featuredSample: "stage3-periodontitis",
    module: "codecs/dental-chart/dental-chart.wasm",
    readme: "codecs/dental-chart/README.md",
    modelDts: "codecs/dental-chart/model.d.ts",
    samples: [
      { name: "stage3-periodontitis", title: "Stage III periodontitis with furcations, mobility & deep pockets", file: "codecs/dental-chart/examples/stage3-periodontitis.model.json" },
      { name: "restorative-implants", title: "Extensive crowns, implants, root canals & composite fillings", file: "codecs/dental-chart/examples/restorative-implants.model.json" },
      { name: "caries-recall", title: "Routine recall with interproximal caries & localized gingivitis", file: "codecs/dental-chart/examples/caries-recall.model.json" },
      { name: "healthy-adult", title: "Healthy adult 28-tooth dentition (wisdom teeth absent)", file: "codecs/dental-chart/examples/healthy-adult.model.json" },
    ],
  },
  {
    name: "pgx-cpic",
    title: "Pharmacogenomics (CPIC Panel)",
    paradigm: "Embedded CPIC knowledge base + deterministic CDS expansion",
    summary:
      "14-gene pharmacogenomics diplotype panel in ~90 bytes that expands via embedded CPIC clinical tables into FHIR R4 Genomics Observations and actionable DetectedIssue drug-gene alerts.",
    featuredSample: "high-risk-multi",
    module: "codecs/pgx-cpic/pgx-cpic.wasm",
    readme: "codecs/pgx-cpic/README.md",
    modelDts: "codecs/pgx-cpic/model.d.ts",
    samples: [
      { name: "high-risk-multi", title: "High-risk multi-gene profile (16 actionable CPIC alerts)", file: "codecs/pgx-cpic/examples/high-risk-multi.model.json" },
      { name: "cardio-warfarin", title: "Cardiology & anticoagulation panel (CYP2C19, VKORC1, SLCO1B1)", file: "codecs/pgx-cpic/examples/cardio-warfarin.model.json" },
      { name: "oncology-immuno", title: "Oncology & transplant safety panel (DPYD, TPMT, UGT1A1, CYP3A5)", file: "codecs/pgx-cpic/examples/oncology-immuno.model.json" },
      { name: "all-normal-14", title: "All 14 CPIC genes tested — normal metabolizer baseline", file: "codecs/pgx-cpic/examples/all-normal-14.model.json" },
      { name: "high-risk-hybrid-shl", title: "Summary with link: 14-gene high-risk panel + embedded SMART Health Link to full report", file: "codecs/pgx-cpic/examples/high-risk-hybrid-shl.model.json" },
    ],
  },
  {
    name: "vision-rx",
    title: "Vision Prescription",
    paradigm: "Bit-packed clinical quantizer (quarter-diopter optical fields)",
    summary:
      "Bit-packed eyeglasses and contact lens prescriptions (sphere, cylinder, axis, add, prism, base curve, diameter, PD) expanding to FHIR R4 VisionPrescription + LOINC 79886-8 Observation.",
    featuredSample: "progressive-prism",
    module: "codecs/vision-rx/vision-rx.wasm",
    readme: "codecs/vision-rx/README.md",
    modelDts: "codecs/vision-rx/model.d.ts",
    samples: [
      { name: "progressive-prism", title: "Progressive eyeglasses with astigmatism & vertical prism", file: "codecs/vision-rx/examples/progressive-prism.model.json" },
      { name: "toric-contacts", title: "Daily toric contact lenses (OD/OS)", file: "codecs/vision-rx/examples/toric-contacts.model.json" },
      { name: "glasses-plus-contacts", title: "Dual prescription (eyeglasses + multifocal contacts)", file: "codecs/vision-rx/examples/glasses-plus-contacts.model.json" },
      { name: "simple-myopia", title: "Single-vision myopia eyeglasses (70 B, Version 5-L)", file: "codecs/vision-rx/examples/simple-myopia.model.json" },
    ],
  },
];

function callAbi(
  mod: WebAssembly.Module,
  fnName: "shc_encode" | "shc_decode",
  input: Uint8Array,
): { status: number; bytes: Uint8Array } {
  const inst = new WebAssembly.Instance(mod, {});
  const ex = inst.exports as {
    memory: WebAssembly.Memory;
    shc_alloc: (n: number) => number;
    shc_encode?: (p: number, n: number) => number;
    shc_decode: (p: number, n: number) => number;
  };
  const fn = ex[fnName];
  if (!fn) throw new Error(`missing export ${fnName}`);
  const inPtr = ex.shc_alloc(Math.max(input.length, 1)) >>> 0;
  if (input.length) new Uint8Array(ex.memory.buffer, inPtr, input.length).set(input);
  const record = fn(inPtr, input.length) >>> 0;
  const view = new DataView(ex.memory.buffer);
  const status = view.getInt32(record, true);
  const outPtr = view.getUint32(record + 4, true);
  const outLen = view.getUint32(record + 8, true);
  const bytes = new Uint8Array(ex.memory.buffer, outPtr, outLen).slice();
  return { status, bytes };
}

function qrVersion(card: Uint8Array, ecLevel: "L" | "M"): number | null {
  try {
    return toViewerQr(card, { ecLevel, maxVersion: 40 }).version;
  } catch {
    return null;
  }
}

let cachedPromise: Promise<MeasuredExtensionCodec[]> | null = null;

/** Measure the 7 additional hash-addressed domain codecs and every showcase sample through its real WASM module. */
export function measureExtensions(): Promise<MeasuredExtensionCodec[]> {
  return (cachedPromise ??= (async () => {
    const results: MeasuredExtensionCodec[] = [];
    for (const spec of EXTENSION_SPECS) {
      const wasmRaw = new Uint8Array(readFileSync(join(repo, spec.module)));
      const sha256Bytes = await sha256(wasmRaw);
      const digest = hex(sha256Bytes);
      const compiled = await WebAssembly.compile(wasmRaw);
      const exports = WebAssembly.Module.exports(compiled).map((e) => e.name);
      const imports = WebAssembly.Module.imports(compiled).length;
      if (imports !== 0) throw new Error(`${spec.name}: expected 0 WASM imports, got ${imports}`);

      const samples: MeasuredExtensionSample[] = [];
      for (const s of spec.samples) {
        const modelText = readFileSync(join(repo, s.file), "utf8");
        const modelBytes = utf8.encode(modelText).length;
        const enc = callAbi(compiled, "shc_encode", utf8.encode(modelText));
        if (enc.status !== 0) {
          throw new Error(`${spec.name}/${s.name}: shc_encode failed (${enc.status}): ${decUtf8.decode(enc.bytes)}`);
        }
        const dec = callAbi(compiled, "shc_decode", enc.bytes);
        if (dec.status !== 0) {
          throw new Error(`${spec.name}/${s.name}: shc_decode failed (${dec.status}): ${decUtf8.decode(dec.bytes)}`);
        }
        const bundleText = decUtf8.decode(dec.bytes);
        const parsed = JSON.parse(bundleText);
        const bundleObj = parsed?.resourceType === "Bundle" ? parsed : parsed?.bundle?.resourceType === "Bundle" ? parsed.bundle : null;
        const hasShlink = !!(parsed?.shlink && typeof parsed.shlink.url === "string" && typeof parsed.shlink.key === "string");
        if (!bundleObj && !hasShlink) {
          throw new Error(`${spec.name}/${s.name}: decoded output is neither a FHIR Bundle nor a { bundle?, shlink? } card contents object`);
        }
        const cardRaw = pack({ codec: { sha256: sha256Bytes }, input: enc.bytes });
        const digits = bytesToDigits(cardRaw);
        const deflateBytes = Bun.deflateSync(dec.bytes, { level: 9 }).length;
        samples.push({
          name: s.name,
          title: s.title,
          file: s.file,
          modelBytes,
          modelText,
          cardBytes: cardRaw.length,
          cardRaw,
          digits,
          qrL: qrVersion(cardRaw, "L"),
          qrM: qrVersion(cardRaw, "M"),
          bundleBytes: dec.bytes.length,
          bundleText,
          entries: Array.isArray(bundleObj?.entry) ? bundleObj.entry.length : 0,
          deflateBytes,
          deflateQr: versionFor(deflateBytes, "viewer"),
        });
      }

      results.push({
        name: spec.name,
        title: spec.title,
        paradigm: spec.paradigm,
        summary: spec.summary,
        featuredSample: spec.featuredSample,
        sha256: digest,
        sha256Bytes,
        wasmBytes: wasmRaw.length,
        wasmRaw,
        moduleBySha256: `codecs/sha256/${digest}.wasm`,
        moduleLocal: `codecs/${spec.name}/${spec.name}.wasm`,
        readmePath: spec.readme,
        modelDtsPath: spec.modelDts,
        exports,
        imports,
        samples,
      });
    }
    return results;
  })());
}
