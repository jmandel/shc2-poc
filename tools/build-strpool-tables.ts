#!/usr/bin/env bun
/**
 * Reproducible clinical string-pool table generator for `shc2-codec-kit::strpool`.
 *
 * Generates `crates/shc2-codec-kit/src/strpool_tables.rs` containing:
 *   1. `HUFF_LENGTHS: [u8; 257]` — Canonical Order-0 Huffman code lengths
 *      (symbols 0..=255 + EOF=256, max_len <= 15, Kraft sum == 2^15).
 *   2. `CLINICAL_DICT_8K_DEFLATED` (gated by `#[cfg(feature = "dict-8k")]`) —
 *      raw-DEFLATE-9 compressed 8 KiB held-out clinical preset dictionary.
 *   3. `CLINICAL_DICT_32K_DEFLATED` (gated by `#[cfg(feature = "dict-32k")]`) —
 *      raw-DEFLATE-9 compressed 32 KiB held-out clinical preset dictionary.
 *
 * Strictly held-out training: reads clinical FHIR instances from external FHIR
 * packages, excludes `*ips*` files, and dynamically scans `codecs/` example
 * fixtures so zero benchmark/fixture strings leak into the tables.
 *
 * Usage:
 *   bun tools/build-strpool-tables.ts [--corpus <fhir-packages-dir>] [--out <rs-path>]
 *
 * Environment variables (overridden by CLI flags):
 *   FHIR_CACHE_DIR, SHC2_FHIR_PACKAGES_DIR
 */

import { execFileSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import * as zlib from "node:zlib";

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(HERE, "..");
const DEFAULT_OUT = join(REPO_ROOT, "crates", "shc2-codec-kit", "src", "strpool_tables.rs");

interface CliConfig {
  corpusDir: string;
  outPath: string;
}

function parseArgs(argv: string[]): CliConfig {
  let corpusDir =
    process.env.FHIR_CACHE_DIR ||
    process.env.SHC2_FHIR_PACKAGES_DIR ||
    join(homedir(), ".fhir", "packages");
  let outPath = DEFAULT_OUT;

  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!;
    if (a === "-h" || a === "--help") {
      console.log(`Usage: bun tools/build-strpool-tables.ts [options]
  --corpus <dir>         FHIR packages directory (env: FHIR_CACHE_DIR / SHC2_FHIR_PACKAGES_DIR; default: ~/.fhir/packages)
  --packages-dir <dir>   Alias for --corpus
  --out <path>           Output Rust file (default: crates/shc2-codec-kit/src/strpool_tables.rs)`);
      process.exit(0);
    }
    if (a === "--corpus" || a === "--packages-dir") {
      const val = argv[++i];
      if (!val) throw new Error(`Missing value for ${a}`);
      corpusDir = val;
    } else if (a.startsWith("--corpus=")) {
      corpusDir = a.slice("--corpus=".length);
    } else if (a.startsWith("--packages-dir=")) {
      corpusDir = a.slice("--packages-dir=".length);
    } else if (a === "--out") {
      const val = argv[++i];
      if (!val) throw new Error("Missing value for --out");
      outPath = val;
    } else if (a.startsWith("--out=")) {
      outPath = a.slice("--out=".length);
    } else {
      throw new Error(`Unknown argument: ${a}`);
    }
  }

  return {
    corpusDir: resolve(corpusDir),
    outPath: resolve(outPath),
  };
}

// ---------------------------------------------------------------------------
// 1. Dynamic Anti-Leakage Scanner Over Repo Codec Fixtures
// ---------------------------------------------------------------------------

function cmpAscii(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

const PINNED_ZSTD_DICT_ID = "1397244722"; // 0x53484332 ("SHC2") — avoids random dictID

function collectFixtureStrings(): string[] {
  const excluded = new Set<string>();
  const codecsDir = join(REPO_ROOT, "codecs");
  if (!existsSync(codecsDir)) return [];

  const ISO_TS_RE = /^\d{4}-\d{2}-\d{2}(?:[t ]\d{2}:\d{2}(?::\d{2})?(?:\.\d+)?(?:z|[+-]\d{2}:\d{2})?)?$/;
  const collectJsonStrings = (val: unknown, key = ""): void => {
    if (key === "div" || key === "data" || key === "fullUrl" || key === "reference" || key === "system") {
      return;
    }
    if (typeof val === "string") {
      const s = val.trim().toLowerCase();
      if (
        s.length >= 10 &&
        s.length <= 220 &&
        !s.startsWith("<div") &&
        !s.startsWith("urn:") &&
        !ISO_TS_RE.test(s)
      ) {
        excluded.add(s);
      }
    } else if (Array.isArray(val)) {
      for (const item of val) collectJsonStrings(item, key);
    } else if (val && typeof val === "object") {
      for (const [k, v] of Object.entries(val as Record<string, unknown>)) {
        collectJsonStrings(v, k);
      }
    }
  };

  for (const codec of readdirSync(codecsDir).sort(cmpAscii)) {
    const exDir = join(codecsDir, codec, "examples");
    if (!existsSync(exDir)) continue;
    for (const f of readdirSync(exDir).sort(cmpAscii)) {
      if (!f.endsWith(".json")) continue;
      try {
        const parsed = JSON.parse(readFileSync(join(exDir, f), "utf8"));
        collectJsonStrings(parsed);
      } catch {
        // ignore non-JSON or malformed files
      }
    }
  }

  return Array.from(excluded).sort(cmpAscii);
}

function makeLeakChecker(excludedLower: string[]): (candidate: string) => boolean {
  const exactSet = new Set(excludedLower);
  const longExcluded = excludedLower.filter((s) => s.length >= 16);
  return (candidate: string): boolean => {
    const low = candidate.toLowerCase();
    if (exactSet.has(low)) return true;
    if (low.length >= 16) {
      for (const ts of longExcluded) {
        if (low.includes(ts) || ts.includes(low)) return true;
      }
    }
    return false;
  };
}

// ---------------------------------------------------------------------------
// 2. Held-Out Clinical Free-Text Corpus Extraction
// ---------------------------------------------------------------------------

const CLINICAL_RESOURCE_TYPES = new Set([
  "Patient",
  "Organization",
  "Practitioner",
  "PractitionerRole",
  "Location",
  "Medication",
  "MedicationRequest",
  "MedicationStatement",
  "MedicationDispense",
  "MedicationAdministration",
  "AllergyIntolerance",
  "Condition",
  "Observation",
  "DiagnosticReport",
  "Immunization",
  "CarePlan",
  "CareTeam",
  "Procedure",
  "Encounter",
  "DocumentReference",
  "Device",
  "Composition",
  "Goal",
  "ServiceRequest",
  "FamilyMemberHistory",
  "ClinicalImpression",
  "AdverseEvent",
  "Coverage",
  "ExplanationOfBenefit",
  "Claim",
  "Specimen",
  "ImagingStudy",
]);

const SKIP_KEYS = new Set([
  "div",
  "data",
  "id",
  "fullUrl",
  "resourceType",
  "reference",
  "system",
  "code",
  "profile",
]);

const KEEP_KEYS = new Set([
  "text",
  "display",
  "valueString",
  "name",
  "family",
  "lotNumber",
  "description",
  "comment",
  "conclusion",
  "summary",
  "patientInstruction",
  "title",
  "line",
  "city",
]);

function extractHeldOutFhirStrings(
  corpusDir: string,
  isLeaked: (s: string) => boolean,
): string[] {
  const pkgSubdirs = [
    "hl7.fhir.r4.examples#4.0.1/package",
    "hl7.fhir.us.core#8.0.1/package",
    "hl7.fhir.us.core#6.1.0/package",
    "hl7.fhir.au.core#1.0.0/package",
    "hl7.fhir.au.base#5.0.0/package",
    "hl7.fhir.us.carin-bb#2.1.0/package",
    "hl7.fhir.us.davinci-drug-formulary#2.1.0/package",
    "hl7.fhir.us.davinci-cdex#2.1.0/package",
    "hl7.fhir.us.davinci-pdex#2.1.0/package",
  ];

  const collected: string[] = [];

  const extractFields = (obj: unknown, parentKey = ""): void => {
    if (!obj || typeof obj !== "object") return;
    if (Array.isArray(obj)) {
      for (const item of obj) extractFields(item, parentKey);
      return;
    }
    for (const [k, v] of Object.entries(obj as Record<string, unknown>)) {
      if (SKIP_KEYS.has(k)) continue;
      if (typeof v === "string") {
        const s = v.trim();
        if (s.length < 2 || s.length > 260) continue;
        if (
          s.startsWith("<div") ||
          s.startsWith("urn:") ||
          s.includes("\n") ||
          s.includes("\0") ||
          s.includes(".html") ||
          s.includes("StructureDefinition") ||
          s.includes("hl7.org/fhir")
        ) {
          continue;
        }
        if (KEEP_KEYS.has(k) || parentKey === "given") {
          if (!isLeaked(s)) collected.push(s);
        }
      } else if (typeof v === "object") {
        extractFields(v, k);
      }
    }
  };

  let pkgsFound = 0;
  for (const sub of pkgSubdirs) {
    const baseDir = join(corpusDir, sub);
    if (!existsSync(baseDir)) continue;
    pkgsFound++;
    const scanDirs = [baseDir];
    const exampleDir = join(baseDir, "example");
    if (existsSync(exampleDir)) scanDirs.push(exampleDir);

    for (const dir of scanDirs) {
      const files = readdirSync(dir)
        .filter((f) => f.endsWith(".json") && !f.toLowerCase().includes("ips"))
        .sort(cmpAscii);
      for (const f of files) {
        try {
          const data = JSON.parse(readFileSync(join(dir, f), "utf8"));
          const rt = data?.resourceType;
          if (CLINICAL_RESOURCE_TYPES.has(rt)) {
            extractFields(data);
          } else if (rt === "Bundle" && Array.isArray(data.entry)) {
            for (const e of data.entry) {
              if (CLINICAL_RESOURCE_TYPES.has(e?.resource?.resourceType)) {
                extractFields(e.resource);
              }
            }
          }
        } catch {
          // ignore unparseable files
        }
      }
    }
  }

  if (pkgsFound === 0) {
    throw new Error(
      `No held-out FHIR packages found in ${corpusDir}. Pass --corpus <dir> or set FHIR_CACHE_DIR.`,
    );
  }

  return collected;
}

// Generic clinical/pharmacy/URL word-level lexicon (zero fixture phrases)
const GENERIC_SUPPLEMENT_WORDS: string[] = [
  "by mouth", "once daily", "twice daily", "three times daily", "every 8 hours", "every 12 hours",
  "at bedtime", "in the morning", "in the evening", "with food", "with meals", "as needed",
  "subcutaneously", "intramuscular", "intravenous", "extended release", "delayed release",
  "oral tablet", "oral capsule", "injection", "solution", "suspension", "inhaler",
  "tablet", "tablets", "capsule", "capsules", "units", "puffs", "drops", "bolus",
  "QD", "BID", "TID", "QID", "QHS", "QAM", "PRN", "PO", "IV", "IM", "SC", "Q8H", "Q12H", "Q21D",
  "mg", "mcg", "mL", "mg/dL", "mmol/L", "g/dL", "mL/min", "mmHg",
  "Hospital", "Medical Center", "Health System", "Clinic", "Primary Care", "Cardiology",
  "Oncology", "Emergency", "Trauma", "Regional", "University", "General", "Memorial",
  "Department", "Laboratory", "Pharmacy", "Radiology", "Imaging", "Health Information Exchange",
  "https://", "http://", ".org/", ".com/", ".edu/", ".gov/", ".net/", "/v1/", "/m/", "/shl/", "/manifests/", "/fhir/",
  "US", "CA", "GB", "DE", "FR", "CH", "AU", "JP", "GR", "ES", "IT", "NL",
  "Patient", "Summary", "Record", "Chart", "Report", "Link", "Signature", "Document",
  "allergy", "anaphylaxis", "reaction", "rash", "swelling", "wheezing", "hypotension",
  "diabetes", "hypertension", "hyperlipidemia", "atrial fibrillation", "kidney disease",
  "cardiomegaly", "pneumothorax", "effusion", "edema", "fracture", "fractures",
  "chest pain", "shortness of breath", "nausea", "vomiting", "dizziness", "syncope",
  "severe", "moderate", "mild", "acute", "chronic", "paroxysmal", "essential", "uncontrolled",
  "follow-up", "discharge", "admission", "titrate", "hold if", "fasting glucose", "blood pressure",
  "MRN-", "PAT-", "ONC-", "LOT-", "RX-", "LAB-", "2024", "2025", "2026",
];

function buildTrainingSamples(
  fhirStrings: string[],
  isLeaked: (s: string) => boolean,
): Uint8Array[] {
  const samples: Uint8Array[] = [];
  const enc = new TextEncoder();

  let seed = 0x5eed1234;
  const rand = () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed / 0x100000000;
  };

  const counts = new Map<string, number>();
  const poolSrc: string[] = [];
  for (const s of fhirStrings) {
    const c = counts.get(s) || 0;
    if (c < 4) {
      counts.set(s, c + 1);
      poolSrc.push(s);
    }
  }
  for (let i = poolSrc.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    [poolSrc[i], poolSrc[j]] = [poolSrc[j]!, poolSrc[i]!];
  }

  let idx = 0;
  while (idx < poolSrc.length && samples.length < 2200) {
    const count = 5 + Math.floor(rand() * 14);
    const chunk: string[] = [];
    let bytes = 0;
    while (chunk.length < count && idx < poolSrc.length && bytes < 650) {
      const s = poolSrc[idx++]!;
      chunk.push(s);
      bytes += s.length + 1;
    }
    if (chunk.length > 0) samples.push(enc.encode(chunk.join("\0") + "\0"));
  }

  const safeWords = GENERIC_SUPPLEMENT_WORDS.filter((w) => !isLeaked(w));
  for (let k = 0; k < 400; k++) {
    const fields: string[] = [];
    const nf = 6 + Math.floor(rand() * 8);
    for (let f = 0; f < nf; f++) {
      const nw = 1 + Math.floor(rand() * 5);
      const ws: string[] = [];
      for (let w = 0; w < nw; w++) {
        ws.push(safeWords[Math.floor(rand() * safeWords.length)]!);
      }
      const joined = ws.join(" ");
      if (!isLeaked(joined)) fields.push(joined);
    }
    if (fields.length > 0) samples.push(enc.encode(fields.join("\0") + "\0"));
  }

  return samples;
}

// ---------------------------------------------------------------------------
// 3. Canonical Order-0 Huffman Length Builder (257 symbols, max_len <= 15)
// ---------------------------------------------------------------------------

function buildCanonicalHuffmanLengths(samples: Uint8Array[]): Uint8Array {
  const N = 257;
  const freq = new Float64Array(N);
  for (let i = 0; i < 256; i++) freq[i] = i >= 128 ? 16 : 4;
  freq[256] = samples.length;
  for (const s of samples) {
    for (const b of s) freq[b]! += 1;
  }

  interface Node {
    w: number;
    sym: number;
    l?: Node;
    r?: Node;
  }

  const computeLengths = (weights: Float64Array): Uint8Array => {
    const nodes: Node[] = [];
    for (let i = 0; i < N; i++) nodes.push({ w: weights[i]!, sym: i });
    while (nodes.length > 1) {
      nodes.sort((a, b) => a.w - b.w || a.sym - b.sym);
      const a = nodes.shift()!;
      const b = nodes.shift()!;
      nodes.push({ w: a.w + b.w, sym: -1, l: a, r: b });
    }
    const lens = new Uint8Array(N);
    const walk = (n: Node, d: number) => {
      if (n.sym >= 0) {
        lens[n.sym] = d;
        return;
      }
      walk(n.l!, d + 1);
      walk(n.r!, d + 1);
    };
    walk(nodes[0]!, 0);
    return lens;
  };

  const weights = new Float64Array(freq);
  let lengths = computeLengths(weights);
  for (let iter = 0; iter < 40; iter++) {
    let maxL = 0;
    for (const l of lengths) if (l > maxL) maxL = l;
    if (maxL <= 15) break;
    let minW = Infinity;
    for (const w of weights) if (w < minW) minW = w;
    for (let i = 0; i < N; i++) {
      weights[i] = Math.pow(weights[i]!, 0.92) + minW * 0.5;
    }
    lengths = computeLengths(weights);
  }

  // Strict verification: 1 <= l <= 15 for all 257 symbols, exact Kraft sum == 2^15.
  let kraft = 0;
  let maxL = 0;
  for (let i = 0; i < N; i++) {
    const l = lengths[i]!;
    if (l < 1 || l > 15) {
      throw new Error(`Huffman length out of range for sym ${i}: ${l}`);
    }
    if (l > maxL) maxL = l;
    kraft += 1 << (15 - l);
  }
  if (kraft !== 1 << 15) {
    throw new Error(`Invalid Kraft sum: ${kraft} !== ${1 << 15}`);
  }
  console.log(`Huffman table: 257 symbols, max_len=${maxL}, Kraft sum=${kraft} (exact 2^15)`);
  return lengths;
}

// ---------------------------------------------------------------------------
// 4. Raw DEFLATE Preset Dictionary Trainer (via zstd --train fastcover)
// ---------------------------------------------------------------------------

function buildDeflateDict(
  samples: Uint8Array[],
  targetBytes: number,
  workDir: string,
  tag: string,
): Uint8Array {
  const sampleDir = join(workDir, `samples_${tag}`);
  const outDict = join(workDir, `${tag}.zdict`);
  mkdirSync(sampleDir, { recursive: true });
  const samplePaths: string[] = [];
  for (let i = 0; i < samples.length; i++) {
    const fp = join(sampleDir, `s${i.toString().padStart(4, "0")}.bin`);
    writeFileSync(fp, samples[i]!);
    samplePaths.push(fp);
  }
  execFileSync(
    "zstd",
    [
      "--train",
      "-T1",
      `--dictID=${PINNED_ZSTD_DICT_ID}`,
      `--maxdict=${targetBytes + 1536}`,
      "-o",
      outDict,
      "-q",
      ...samplePaths,
    ],
    { stdio: "pipe" },
  );
  const full = new Uint8Array(readFileSync(outDict));
  // zstd dictionary puts the most valuable content at the end (tail of window).
  return full.length <= targetBytes ? full : full.slice(full.length - targetBytes);
}

// ---------------------------------------------------------------------------
// 5. Rust Source Formatting
// ---------------------------------------------------------------------------

function formatByteArray(bytes: Uint8Array, perLine = 16): string {
  const lines: string[] = [];
  for (let i = 0; i < bytes.length; i += perLine) {
    const chunk = bytes.subarray(i, Math.min(i + perLine, bytes.length));
    const hex = Array.from(chunk, (b) => `0x${b.toString(16).padStart(2, "0")}`).join(", ");
    lines.push(`    ${hex},`);
  }
  return lines.join("\n");
}

function formatU8DecimalArray(bytes: Uint8Array, perLine = 16): string {
  const lines: string[] = [];
  for (let i = 0; i < bytes.length; i += perLine) {
    const chunk = bytes.subarray(i, Math.min(i + perLine, bytes.length));
    const vals = Array.from(chunk, (b) => String(b).padStart(2, " ")).join(", ");
    lines.push(`    ${vals},`);
  }
  return lines.join("\n");
}

// ---------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------

function main(): void {
  const cfg = parseArgs(process.argv.slice(2));
  console.log(`Corpus dir: ${cfg.corpusDir}`);
  console.log(`Output:     ${cfg.outPath}`);

  const excludedLower = collectFixtureStrings();
  console.log(`Anti-leakage exclusion set: ${excludedLower.length} fixture strings`);
  const isLeaked = makeLeakChecker(excludedLower);

  const fhirStrings = extractHeldOutFhirStrings(cfg.corpusDir, isLeaked);
  console.log(`Extracted ${fhirStrings.length} held-out clinical strings`);

  const samples = buildTrainingSamples(fhirStrings, isLeaked);
  console.log(`Built ${samples.length} training pool samples`);

  const huffLengths = buildCanonicalHuffmanLengths(samples);

  const workDir = mkdtempSync(join(tmpdir(), "shc2-strpool-"));
  let dict8kRaw: Uint8Array;
  let dict32kRaw: Uint8Array;
  try {
    dict8kRaw = buildDeflateDict(samples, 8192, workDir, "8k");
    dict32kRaw = buildDeflateDict(samples, 32768, workDir, "32k");
  } finally {
    rmSync(workDir, { recursive: true, force: true });
  }

  const dict8kDeflated = new Uint8Array(zlib.deflateRawSync(dict8kRaw, { level: 9 }));
  const dict32kDeflated = new Uint8Array(zlib.deflateRawSync(dict32kRaw, { level: 9 }));

  // Round-trip sanity check
  const check8k = zlib.inflateRawSync(dict8kDeflated);
  if (Buffer.compare(check8k, dict8kRaw) !== 0) {
    throw new Error("8K dictionary DEFLATE round-trip mismatch");
  }
  const check32k = zlib.inflateRawSync(dict32kDeflated);
  if (Buffer.compare(check32k, dict32kRaw) !== 0) {
    throw new Error("32K dictionary DEFLATE round-trip mismatch");
  }

  console.log(
    `8K dict:  ${dict8kRaw.length} B raw -> ${dict8kDeflated.length} B deflated-9`,
  );
  console.log(
    `32K dict: ${dict32kRaw.length} B raw -> ${dict32kDeflated.length} B deflated-9`,
  );

  const rs = `//! Generated clinical string-pool tables for \`shc2_codec_kit::strpool\`.
//!
//! DO NOT EDIT BY HAND — regenerate with:
//!   \`bun tools/build-strpool-tables.ts\`
//!
//! Trained strictly on held-out external FHIR clinical instances (zero leakage
//! from repository codec examples or IPS bundles).

/// Canonical Order-0 Huffman code lengths for symbols \`0..=255\` + \`EOF = 256\`.
/// Every length is in \`1..=15\` and the Kraft sum equals \`2^15 = 32768\` exactly.
pub const HUFF_LENGTHS: [u8; 257] = [
${formatU8DecimalArray(huffLengths, 16)}
];

/// Uncompressed byte length of the 8 KiB clinical preset DEFLATE dictionary.
#[cfg(feature = "dict-8k")]
pub const CLINICAL_DICT_8K_LEN: usize = ${dict8kRaw.length};

/// Raw-DEFLATE-9 compressed 8 KiB held-out clinical preset dictionary.
#[cfg(feature = "dict-8k")]
pub const CLINICAL_DICT_8K_DEFLATED: &[u8] = &[
${formatByteArray(dict8kDeflated, 16)}
];

/// Uncompressed byte length of the 32 KiB clinical preset DEFLATE dictionary.
#[cfg(feature = "dict-32k")]
pub const CLINICAL_DICT_32K_LEN: usize = ${dict32kRaw.length};

/// Raw-DEFLATE-9 compressed 32 KiB held-out clinical preset dictionary.
#[cfg(feature = "dict-32k")]
pub const CLINICAL_DICT_32K_DEFLATED: &[u8] = &[
${formatByteArray(dict32kDeflated, 16)}
];
`;

  mkdirSync(dirname(cfg.outPath), { recursive: true });
  writeFileSync(cfg.outPath, rs, "utf8");
  console.log(`Wrote ${cfg.outPath} (${rs.length} bytes)`);
}

main();
