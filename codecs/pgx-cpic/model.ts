/**
 * pgx-cpic model specification, canonical bit-packed wire encoder/decoder,
 * and FHIR R4 Bundle -> PgxPanel lossless round-trip extractor.
 */
import type { CodeableConcept, Coding, GeneSpec, PgxGene, PgxGeneResult, PgxPanel, ShLink } from "./model.d.ts";
export type { CodeableConcept, Coding, PgxGene, PgxGeneResult, PgxPanel, ShLink } from "./model.d.ts";

export const CODEC_PROVENANCE_SYSTEM = "https://lab.smarthealth.cards/CodeSystem/codec-provenance";
export const CPIC_PROVENANCE_TAG = {
  system: CODEC_PROVENANCE_SYSTEM,
  code: "codec-derived",
  display: "Synthesized by deterministic WASM codec from CPIC guideline snapshot",
} as const;
export const CPIC_SNAPSHOT_LABEL = "CPIC guideline snapshot 2026-03 (immutable codec table)";

export const PGX_GENES = [
  "CYP2C19",
  "CYP2D6",
  "CYP2C9",
  "VKORC1",
  "SLCO1B1",
  "DPYD",
  "TPMT",
  "NUDT15",
  "UGT1A1",
  "CYP3A5",
  "HLA-B*57:01",
  "HLA-B*58:01",
  "HLA-B*15:02",
  "G6PD",
] as const;

export const GENE_SPECS: readonly GeneSpec[] = [
  {
    index: 0,
    gene: "CYP2C19",
    slug: "cyp2c19",
    hgncId: "HGNC:2621",
    hgncSymbol: "CYP2C19",
    bits: 4,
    escapeCode: 15,
    diplotypes: [
      { diplotype: "*1/*1", phenotype: "Normal Metabolizer" },
      { diplotype: "*1/*2", phenotype: "Intermediate Metabolizer" },
      { diplotype: "*1/*3", phenotype: "Intermediate Metabolizer" },
      { diplotype: "*2/*2", phenotype: "Poor Metabolizer" },
      { diplotype: "*2/*3", phenotype: "Poor Metabolizer" },
      { diplotype: "*3/*3", phenotype: "Poor Metabolizer" },
      { diplotype: "*1/*17", phenotype: "Rapid Metabolizer" },
      { diplotype: "*17/*17", phenotype: "Ultrarapid Metabolizer" },
      { diplotype: "*2/*17", phenotype: "Intermediate Metabolizer" },
      { diplotype: "*3/*17", phenotype: "Intermediate Metabolizer" },
      { diplotype: "*1/*4", phenotype: "Intermediate Metabolizer" },
      { diplotype: "*2/*4", phenotype: "Poor Metabolizer" },
      { diplotype: "*4/*4", phenotype: "Poor Metabolizer" },
      { diplotype: "*1/*8", phenotype: "Intermediate Metabolizer" },
      { diplotype: "*1/*38", phenotype: "Normal Metabolizer" },
    ],
  },
  {
    index: 1,
    gene: "CYP2D6",
    slug: "cyp2d6",
    hgncId: "HGNC:2625",
    hgncSymbol: "CYP2D6",
    bits: 5,
    escapeCode: 31,
    diplotypes: [
      { diplotype: "*1/*1", phenotype: "Normal Metabolizer" },
      { diplotype: "*1/*2", phenotype: "Normal Metabolizer" },
      { diplotype: "*2/*2", phenotype: "Normal Metabolizer" },
      { diplotype: "*1/*4", phenotype: "Intermediate Metabolizer" },
      { diplotype: "*1/*5", phenotype: "Intermediate Metabolizer" },
      { diplotype: "*1/*3", phenotype: "Intermediate Metabolizer" },
      { diplotype: "*1/*6", phenotype: "Intermediate Metabolizer" },
      { diplotype: "*1/*9", phenotype: "Normal Metabolizer" },
      { diplotype: "*1/*10", phenotype: "Normal Metabolizer" },
      { diplotype: "*1/*41", phenotype: "Normal Metabolizer" },
      { diplotype: "*2/*4", phenotype: "Intermediate Metabolizer" },
      { diplotype: "*2/*5", phenotype: "Intermediate Metabolizer" },
      { diplotype: "*4/*10", phenotype: "Intermediate Metabolizer" },
      { diplotype: "*4/*41", phenotype: "Intermediate Metabolizer" },
      { diplotype: "*10/*10", phenotype: "Intermediate Metabolizer" },
      { diplotype: "*10/*41", phenotype: "Intermediate Metabolizer" },
      { diplotype: "*41/*41", phenotype: "Intermediate Metabolizer" },
      { diplotype: "*4/*4", phenotype: "Poor Metabolizer" },
      { diplotype: "*4/*5", phenotype: "Poor Metabolizer" },
      { diplotype: "*3/*4", phenotype: "Poor Metabolizer" },
      { diplotype: "*4/*6", phenotype: "Poor Metabolizer" },
      { diplotype: "*5/*5", phenotype: "Poor Metabolizer" },
      { diplotype: "*3/*5", phenotype: "Poor Metabolizer" },
      { diplotype: "*1/*1xN", phenotype: "Ultrarapid Metabolizer" },
      { diplotype: "*1/*2xN", phenotype: "Ultrarapid Metabolizer" },
      { diplotype: "*2/*2xN", phenotype: "Ultrarapid Metabolizer" },
      { diplotype: "*1xN/*2", phenotype: "Ultrarapid Metabolizer" },
      { diplotype: "*1/*17", phenotype: "Normal Metabolizer" },
      { diplotype: "*1/*29", phenotype: "Normal Metabolizer" },
      { diplotype: "*17/*17", phenotype: "Intermediate Metabolizer" },
      { diplotype: "*4/*17", phenotype: "Intermediate Metabolizer" },
    ],
  },
  {
    index: 2,
    gene: "CYP2C9",
    slug: "cyp2c9",
    hgncId: "HGNC:2623",
    hgncSymbol: "CYP2C9",
    bits: 4,
    escapeCode: 15,
    diplotypes: [
      { diplotype: "*1/*1", phenotype: "Normal Metabolizer" },
      { diplotype: "*1/*2", phenotype: "Intermediate Metabolizer" },
      { diplotype: "*1/*3", phenotype: "Intermediate Metabolizer" },
      { diplotype: "*2/*2", phenotype: "Intermediate Metabolizer" },
      { diplotype: "*2/*3", phenotype: "Poor Metabolizer" },
      { diplotype: "*3/*3", phenotype: "Poor Metabolizer" },
      { diplotype: "*1/*5", phenotype: "Intermediate Metabolizer" },
      { diplotype: "*1/*6", phenotype: "Intermediate Metabolizer" },
      { diplotype: "*1/*8", phenotype: "Intermediate Metabolizer" },
      { diplotype: "*1/*11", phenotype: "Intermediate Metabolizer" },
      { diplotype: "*2/*8", phenotype: "Intermediate Metabolizer" },
      { diplotype: "*3/*5", phenotype: "Poor Metabolizer" },
      { diplotype: "*3/*6", phenotype: "Poor Metabolizer" },
      { diplotype: "*8/*8", phenotype: "Intermediate Metabolizer" },
      { diplotype: "*3/*8", phenotype: "Poor Metabolizer" },
    ],
  },
  {
    index: 3,
    gene: "VKORC1",
    slug: "vkorc1",
    hgncId: "HGNC:23663",
    hgncSymbol: "VKORC1",
    bits: 2,
    escapeCode: 3,
    diplotypes: [
      { diplotype: "G/G", phenotype: "Normal Warfarin Sensitivity" },
      { diplotype: "G/A", phenotype: "Intermediate Warfarin Sensitivity" },
      { diplotype: "A/A", phenotype: "High Warfarin Sensitivity" },
    ],
  },
  {
    index: 4,
    gene: "SLCO1B1",
    slug: "slco1b1",
    hgncId: "HGNC:10959",
    hgncSymbol: "SLCO1B1",
    bits: 4,
    escapeCode: 15,
    diplotypes: [
      { diplotype: "*1/*1", phenotype: "Normal Function" },
      { diplotype: "*1/*5", phenotype: "Decreased Function" },
      { diplotype: "*1/*15", phenotype: "Decreased Function" },
      { diplotype: "*5/*5", phenotype: "Poor Function" },
      { diplotype: "*5/*15", phenotype: "Poor Function" },
      { diplotype: "*15/*15", phenotype: "Poor Function" },
      { diplotype: "*1/*14", phenotype: "Increased Function" },
      { diplotype: "*14/*14", phenotype: "Increased Function" },
      { diplotype: "*1/*37", phenotype: "Normal Function" },
      { diplotype: "*37/*37", phenotype: "Normal Function" },
      { diplotype: "*14/*15", phenotype: "Decreased Function" },
      { diplotype: "*14/*5", phenotype: "Decreased Function" },
      { diplotype: "*5/*37", phenotype: "Decreased Function" },
      { diplotype: "*15/*37", phenotype: "Decreased Function" },
      { diplotype: "*1/*17", phenotype: "Decreased Function" },
    ],
  },
  {
    index: 5,
    gene: "DPYD",
    slug: "dpyd",
    hgncId: "HGNC:3012",
    hgncSymbol: "DPYD",
    bits: 4,
    escapeCode: 15,
    diplotypes: [
      { diplotype: "*1/*1", phenotype: "Normal Metabolizer" },
      { diplotype: "*1/*2A", phenotype: "Intermediate Metabolizer" },
      { diplotype: "*1/*13", phenotype: "Intermediate Metabolizer" },
      { diplotype: "*1/c.2846A>T", phenotype: "Intermediate Metabolizer" },
      { diplotype: "*1/HapB3", phenotype: "Intermediate Metabolizer" },
      { diplotype: "*2A/*2A", phenotype: "Poor Metabolizer" },
      { diplotype: "*2A/*13", phenotype: "Poor Metabolizer" },
      { diplotype: "*13/*13", phenotype: "Poor Metabolizer" },
      { diplotype: "*2A/c.2846A>T", phenotype: "Poor Metabolizer" },
      { diplotype: "*2A/HapB3", phenotype: "Poor Metabolizer" },
      { diplotype: "HapB3/HapB3", phenotype: "Intermediate Metabolizer" },
      { diplotype: "c.2846A>T/c.2846A>T", phenotype: "Intermediate Metabolizer" },
      { diplotype: "c.2846A>T/HapB3", phenotype: "Intermediate Metabolizer" },
      { diplotype: "*13/HapB3", phenotype: "Poor Metabolizer" },
      { diplotype: "*1/c.1905+1G>A", phenotype: "Intermediate Metabolizer" },
    ],
  },
  {
    index: 6,
    gene: "TPMT",
    slug: "tpmt",
    hgncId: "HGNC:12014",
    hgncSymbol: "TPMT",
    bits: 4,
    escapeCode: 15,
    diplotypes: [
      { diplotype: "*1/*1", phenotype: "Normal Metabolizer" },
      { diplotype: "*1/*2", phenotype: "Intermediate Metabolizer" },
      { diplotype: "*1/*3A", phenotype: "Intermediate Metabolizer" },
      { diplotype: "*1/*3B", phenotype: "Intermediate Metabolizer" },
      { diplotype: "*1/*3C", phenotype: "Intermediate Metabolizer" },
      { diplotype: "*3A/*3A", phenotype: "Poor Metabolizer" },
      { diplotype: "*3A/*3C", phenotype: "Poor Metabolizer" },
      { diplotype: "*2/*3A", phenotype: "Poor Metabolizer" },
      { diplotype: "*3C/*3C", phenotype: "Poor Metabolizer" },
      { diplotype: "*2/*3C", phenotype: "Poor Metabolizer" },
      { diplotype: "*2/*2", phenotype: "Poor Metabolizer" },
      { diplotype: "*3B/*3C", phenotype: "Poor Metabolizer" },
      { diplotype: "*1/*4", phenotype: "Intermediate Metabolizer" },
      { diplotype: "*1/*1S", phenotype: "Normal Metabolizer" },
      { diplotype: "*3A/*4", phenotype: "Poor Metabolizer" },
    ],
  },
  {
    index: 7,
    gene: "NUDT15",
    slug: "nudt15",
    hgncId: "HGNC:23063",
    hgncSymbol: "NUDT15",
    bits: 3,
    escapeCode: 7,
    diplotypes: [
      { diplotype: "*1/*1", phenotype: "Normal Metabolizer" },
      { diplotype: "*1/*2", phenotype: "Intermediate Metabolizer" },
      { diplotype: "*1/*3", phenotype: "Intermediate Metabolizer" },
      { diplotype: "*2/*2", phenotype: "Poor Metabolizer" },
      { diplotype: "*2/*3", phenotype: "Poor Metabolizer" },
      { diplotype: "*3/*3", phenotype: "Poor Metabolizer" },
      { diplotype: "*1/*9", phenotype: "Intermediate Metabolizer" },
    ],
  },
  {
    index: 8,
    gene: "UGT1A1",
    slug: "ugt1a1",
    hgncId: "HGNC:12530",
    hgncSymbol: "UGT1A1",
    bits: 3,
    escapeCode: 7,
    diplotypes: [
      { diplotype: "*1/*1", phenotype: "Normal Metabolizer" },
      { diplotype: "*1/*28", phenotype: "Intermediate Metabolizer" },
      { diplotype: "*1/*6", phenotype: "Intermediate Metabolizer" },
      { diplotype: "*28/*28", phenotype: "Poor Metabolizer" },
      { diplotype: "*6/*6", phenotype: "Poor Metabolizer" },
      { diplotype: "*6/*28", phenotype: "Poor Metabolizer" },
      { diplotype: "*1/*80", phenotype: "Intermediate Metabolizer" },
    ],
  },
  {
    index: 9,
    gene: "CYP3A5",
    slug: "cyp3a5",
    hgncId: "HGNC:2638",
    hgncSymbol: "CYP3A5",
    bits: 3,
    escapeCode: 7,
    diplotypes: [
      { diplotype: "*3/*3", phenotype: "Poor Metabolizer" },
      { diplotype: "*1/*1", phenotype: "Normal Metabolizer" },
      { diplotype: "*1/*3", phenotype: "Intermediate Metabolizer" },
      { diplotype: "*1/*6", phenotype: "Intermediate Metabolizer" },
      { diplotype: "*1/*7", phenotype: "Intermediate Metabolizer" },
      { diplotype: "*3/*6", phenotype: "Poor Metabolizer" },
      { diplotype: "*3/*7", phenotype: "Poor Metabolizer" },
    ],
  },
  {
    index: 10,
    gene: "HLA-B*57:01",
    slug: "hla-b-5701",
    hgncId: "HGNC:4932",
    hgncSymbol: "HLA-B",
    bits: 2,
    escapeCode: 2,
    diplotypes: [
      { diplotype: "negative", phenotype: "Low Risk Negative" },
      { diplotype: "positive", phenotype: "High Risk Positive" },
    ],
  },
  {
    index: 11,
    gene: "HLA-B*58:01",
    slug: "hla-b-5801",
    hgncId: "HGNC:4932",
    hgncSymbol: "HLA-B",
    bits: 2,
    escapeCode: 2,
    diplotypes: [
      { diplotype: "negative", phenotype: "Low Risk Negative" },
      { diplotype: "positive", phenotype: "High Risk Positive" },
    ],
  },
  {
    index: 12,
    gene: "HLA-B*15:02",
    slug: "hla-b-1502",
    hgncId: "HGNC:4932",
    hgncSymbol: "HLA-B",
    bits: 2,
    escapeCode: 2,
    diplotypes: [
      { diplotype: "negative", phenotype: "Low Risk Negative" },
      { diplotype: "positive", phenotype: "High Risk Positive" },
    ],
  },
  {
    index: 13,
    gene: "G6PD",
    slug: "g6pd",
    hgncId: "HGNC:4057",
    hgncSymbol: "G6PD",
    bits: 2,
    escapeCode: 3,
    diplotypes: [
      { diplotype: "normal", phenotype: "Normal Function" },
      { diplotype: "deficient", phenotype: "Deficient" },
      { diplotype: "variable", phenotype: "Variable Function" },
    ],
  },
];

const GENE_BY_NAME = new Map<string, GeneSpec>(GENE_SPECS.map((g) => [g.gene, g]));

const EPOCH_MS = Date.UTC(1900, 0, 1);
const DAY_MS = 86_400_000;

export function ymdToDays(ymd: string): number {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(ymd)) throw new Error(`invalid YYYY-MM-DD date: ${ymd}`);
  const y = Number(ymd.slice(0, 4));
  const m = Number(ymd.slice(5, 7));
  const d = Number(ymd.slice(8, 10));
  const ms = Date.UTC(y, m - 1, d);
  const dt = new Date(ms);
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() + 1 !== m || dt.getUTCDate() !== d) {
    throw new Error(`non-existent calendar date: ${ymd}`);
  }
  const days = Math.floor((ms - EPOCH_MS) / DAY_MS);
  if (days < 0 || days > 65535) throw new Error(`date out of range (1900-01-01..2079-06-06): ${ymd}`);
  return days;
}

export function daysToYmd(days: number): string {
  if (!Number.isInteger(days) || days < 0 || days > 65535) throw new Error(`day out of range: ${days}`);
  const dt = new Date(EPOCH_MS + days * DAY_MS);
  const y = String(dt.getUTCFullYear()).padStart(4, "0");
  const m = String(dt.getUTCMonth() + 1).padStart(2, "0");
  const d = String(dt.getUTCDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

const enc = new TextEncoder();
const dec = new TextDecoder("utf-8", { fatal: true });

function checkTextBytes(label: string, text: string, maxBytes: number): Uint8Array {
  const bytes = enc.encode(text);
  if (bytes.length === 0 || bytes.length > maxBytes) {
    throw new Error(`${label} must be 1..${maxBytes} UTF-8 bytes`);
  }
  for (const b of bytes) {
    if (b < 0x20 || b === 0x7f) throw new Error(`${label} contains control characters`);
  }
  return bytes;
}

const B64URL_ALPHA = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
const MAX_SAFE_INT = Number.MAX_SAFE_INTEGER;
const SHL_FLAG_EXP = 0x01;
const SHL_FLAG_FLAG = 0x02;
const SHL_FLAG_LABEL = 0x04;
const SHL_FLAG_RAW_KEY32 = 0x08;
const SHL_FLAG_HTTPS = 0x10;
const SHL_FLAG_RESERVED = 0xe0;

function b64urlVal(c: number): number {
  if (c >= 65 && c <= 90) return c - 65;
  if (c >= 97 && c <= 122) return c - 97 + 26;
  if (c >= 48 && c <= 57) return c - 48 + 52;
  if (c === 45) return 62;
  if (c === 95) return 63;
  return -1;
}

function tryDecodeB64Url32(bytes: Uint8Array): Uint8Array | null {
  if (bytes.length !== 43) return null;
  const out = new Uint8Array(32);
  let i = 0;
  let o = 0;
  while (i < 40) {
    const v0 = b64urlVal(bytes[i]!);
    const v1 = b64urlVal(bytes[i + 1]!);
    const v2 = b64urlVal(bytes[i + 2]!);
    const v3 = b64urlVal(bytes[i + 3]!);
    if ((v0 | v1 | v2 | v3) < 0) return null;
    out[o++] = (v0 << 2) | (v1 >> 4);
    out[o++] = ((v1 & 0x0f) << 4) | (v2 >> 2);
    out[o++] = ((v2 & 0x03) << 6) | v3;
    i += 4;
  }
  const v0 = b64urlVal(bytes[40]!);
  const v1 = b64urlVal(bytes[41]!);
  const v2 = b64urlVal(bytes[42]!);
  if ((v0 | v1 | v2) < 0 || (v2 & 0x03) !== 0) return null;
  out[30] = (v0 << 2) | (v1 >> 4);
  out[31] = ((v1 & 0x0f) << 4) | (v2 >> 2);
  return out;
}

function encodeB64Url32(raw: Uint8Array): string {
  let s = "";
  for (let i = 0; i < 30; i += 3) {
    const b0 = raw[i]!;
    const b1 = raw[i + 1]!;
    const b2 = raw[i + 2]!;
    s += B64URL_ALPHA[b0 >> 2];
    s += B64URL_ALPHA[((b0 & 0x03) << 4) | (b1 >> 4)];
    s += B64URL_ALPHA[((b1 & 0x0f) << 2) | (b2 >> 6)];
    s += B64URL_ALPHA[b2 & 0x3f];
  }
  const b0 = raw[30]!;
  const b1 = raw[31]!;
  s += B64URL_ALPHA[b0 >> 2];
  s += B64URL_ALPHA[((b0 & 0x03) << 4) | (b1 >> 4)];
  s += B64URL_ALPHA[(b1 & 0x0f) << 2];
  return s;
}

function pushUleb64(out: number[], v: number): void {
  if (!Number.isInteger(v) || v < 0 || v > MAX_SAFE_INT) throw new Error(`invalid uint: ${v}`);
  let n = BigInt(v);
  while (true) {
    let byte = Number(n & 0x7fn);
    n >>= 7n;
    if (n !== 0n) byte |= 0x80;
    out.push(byte);
    if (n === 0n) break;
  }
}

function readUleb64(bytes: Uint8Array, posRef: { pos: number }): number {
  let val = 0n;
  let shift = 0n;
  let nbytes = 0;
  while (true) {
    if (posRef.pos >= bytes.length) throw new Error("truncated varint");
    const byte = bytes[posRef.pos++]!;
    nbytes++;
    if (nbytes > 8) throw new Error("varint exceeds safe integer range");
    val |= BigInt(byte & 0x7f) << shift;
    if ((byte & 0x80) === 0) {
      if (nbytes > 1 && byte === 0) throw new Error("non-canonical varint");
      const num = Number(val);
      if (num > MAX_SAFE_INT) throw new Error("varint exceeds safe integer");
      return num;
    }
    shift += 7n;
  }
}

/**
 * Encodes a PgxPanel into the canonical bit-packed pgx-cpic wire format.
 * Matches `shc_encode` in pgx-cpic.wasm byte-for-byte.
 */
export function encodePanel(panel: PgxPanel): Uint8Array {
  if (!panel || typeof panel !== "object") throw new Error("panel must be an object");
  const testDays = ymdToDays(panel.testDate);
  if (!Array.isArray(panel.results) || panel.results.length === 0) {
    throw new Error("results must be a non-empty array");
  }

  const byIdx = new Map<number, string>();
  let geneMask = 0;
  for (const r of panel.results) {
    if (typeof r.gene !== "string") {
      throw new Error("TS reference encodePanel supports built-in genes only; use WASM shc_encode for custom CodeableConcept genes");
    }
    const spec = GENE_BY_NAME.get(r.gene);
    if (!spec) throw new Error(`unknown gene: ${r.gene}`);
    if (byIdx.has(spec.index)) throw new Error(`duplicate gene: ${r.gene}`);
    if (typeof r.diplotype !== "string" || r.diplotype.length === 0) {
      throw new Error(`empty diplotype for ${r.gene}`);
    }
    byIdx.set(spec.index, r.diplotype);
    geneMask |= 1 << spec.index;
  }

  let flags = 0;
  let familyBytes: Uint8Array | undefined;
  let givenBytes: Uint8Array[] | undefined;
  let birthDays: number | undefined;
  let labBytes: Uint8Array | undefined;

  if (panel.patient?.family !== undefined) {
    familyBytes = checkTextBytes("patient.family", panel.patient.family, 128);
    flags |= 1 << 0;
  }
  if (panel.patient?.given !== undefined) {
    if (!Array.isArray(panel.patient.given) || panel.patient.given.length === 0 || panel.patient.given.length > 8) {
      throw new Error("patient.given must have 1..8 entries when present");
    }
    givenBytes = panel.patient.given.map((g, i) => checkTextBytes(`patient.given[${i}]`, g, 64));
    flags |= 1 << 1;
  }
  if (panel.patient?.birthDate !== undefined) {
    birthDays = ymdToDays(panel.patient.birthDate);
    flags |= 1 << 2;
  }
  if (panel.lab !== undefined) {
    labBytes = checkTextBytes("lab.name", panel.lab.name, 128);
    flags |= 1 << 3;
  }
  if (panel.shlink !== undefined) {
    flags |= 1 << 4;
  }

  const out: number[] = [];
  out.push(flags); // version 0 in bits 7..5, bit 4 = has_shlink
  out.push(testDays & 0xff, (testDays >> 8) & 0xff);
  out.push(geneMask & 0xff, (geneMask >> 8) & 0xff);

  // Bit-pack diplotype codes LSB-first in canonical gene order 0..13
  let bitBuf = 0;
  let bitCount = 0;
  const escapes: Uint8Array[] = [];
  for (let i = 0; i < GENE_SPECS.length; i++) {
    if (((geneMask >> i) & 1) === 0) continue;
    const spec = GENE_SPECS[i]!;
    const dip = byIdx.get(i)!;
    const found = spec.diplotypes.findIndex((d) => d.diplotype === dip);
    const code = found >= 0 ? found : spec.escapeCode;
    if (found < 0) escapes.push(checkTextBytes(`${spec.gene} diplotype`, dip, 64));
    bitBuf |= code << bitCount;
    bitCount += spec.bits;
    while (bitCount >= 8) {
      out.push(bitBuf & 0xff);
      bitBuf >>= 8;
      bitCount -= 8;
    }
  }
  if (bitCount > 0) out.push(bitBuf & 0xff);

  // Escape strings
  for (const eb of escapes) {
    out.push(eb.length, ...eb);
  }

  // Optional fields
  if (familyBytes) out.push(familyBytes.length, ...familyBytes);
  if (givenBytes) {
    out.push(givenBytes.length);
    for (const gb of givenBytes) out.push(gb.length, ...gb);
  }
  if (birthDays !== undefined) out.push(birthDays & 0xff, (birthDays >> 8) & 0xff);
  if (labBytes) out.push(labBytes.length, ...labBytes);
  if (panel.shlink !== undefined) {
    const shl = panel.shlink;
    const urlBytes = checkTextBytes("shlink.url", shl.url, 512);
    const keyBytes = checkTextBytes("shlink.key", shl.key, 64);
    const isHttps = shl.url.startsWith("https://") && urlBytes.length > 8;
    const urlRest = isHttps ? urlBytes.subarray(8) : urlBytes;
    const rawKey = tryDecodeB64Url32(keyBytes);

    let sflags = 0;
    let flagBytes: Uint8Array | undefined;
    let labelBytes: Uint8Array | undefined;
    if (shl.exp !== undefined) {
      if (!Number.isInteger(shl.exp) || shl.exp < 0 || shl.exp > MAX_SAFE_INT) {
        throw new Error("shlink.exp must be a non-negative safe integer");
      }
      sflags |= SHL_FLAG_EXP;
    }
    if (shl.flag !== undefined) {
      flagBytes = checkTextBytes("shlink.flag", shl.flag, 16);
      sflags |= SHL_FLAG_FLAG;
    }
    if (shl.label !== undefined) {
      labelBytes = checkTextBytes("shlink.label", shl.label, 80);
      sflags |= SHL_FLAG_LABEL;
    }
    if (rawKey) sflags |= SHL_FLAG_RAW_KEY32;
    if (isHttps) sflags |= SHL_FLAG_HTTPS;

    out.push(sflags);
    pushUleb64(out, urlRest.length);
    out.push(...urlRest);
    if (rawKey) {
      out.push(...rawKey);
    } else {
      out.push(keyBytes.length, ...keyBytes);
    }
    if (shl.exp !== undefined) pushUleb64(out, shl.exp);
    if (flagBytes) out.push(flagBytes.length, ...flagBytes);
    if (labelBytes) out.push(labelBytes.length, ...labelBytes);
  }

  return new Uint8Array(out);
}

/**
 * Decodes canonical pgx-cpic wire bytes back into a PgxPanel.
 */
export function decodeWire(bytes: Uint8Array): PgxPanel {
  if (bytes.length < 5) throw new Error("wire input too short");
  const header = bytes[0]!;
  if ((header >> 5) !== 0) throw new Error("unsupported format version");
  const testDays = bytes[1]! | (bytes[2]! << 8);
  const geneMask = bytes[3]! | (bytes[4]! << 8);
  if ((geneMask & 0xc000) !== 0) throw new Error("reserved geneMask bits set");
  if (geneMask === 0) throw new Error("no genes tested");

  let pos = 5;
  let bitBuf = 0;
  let bitCount = 0;
  const readBits = (n: number): number => {
    while (bitCount < n) {
      if (pos >= bytes.length) throw new Error("truncated bit stream");
      bitBuf |= bytes[pos++]! << bitCount;
      bitCount += 8;
    }
    const v = bitBuf & ((1 << n) - 1);
    bitBuf >>= n;
    bitCount -= n;
    return v;
  };

  const results: PgxGeneResult[] = [];
  const escapeIndices: number[] = [];
  for (let i = 0; i < GENE_SPECS.length; i++) {
    if (((geneMask >> i) & 1) === 0) continue;
    const spec = GENE_SPECS[i]!;
    const code = readBits(spec.bits);
    if (code < spec.diplotypes.length) {
      results.push({ gene: spec.gene, diplotype: spec.diplotypes[code]!.diplotype });
    } else if (code === spec.escapeCode) {
      escapeIndices.push(results.length);
      results.push({ gene: spec.gene, diplotype: "" });
    } else {
      throw new Error(`invalid diplotype code ${code} for ${spec.gene}`);
    }
  }
  if (bitBuf !== 0) throw new Error("non-zero padding bits");

  const readStr = (maxLen: number): string => {
    if (pos >= bytes.length) throw new Error("truncated string length");
    const len = bytes[pos++]!;
    if (len === 0 || len > maxLen || pos + len > bytes.length) throw new Error("invalid string length");
    const slice = bytes.subarray(pos, pos + len);
    for (const b of slice) if (b < 0x20 || b === 0x7f) throw new Error("control character in string");
    pos += len;
    return dec.decode(slice);
  };

  for (const rIdx of escapeIndices) {
    const r = results[rIdx]!;
    const s = readStr(64);
    const spec = GENE_BY_NAME.get(r.gene as PgxGene)!;
    if (spec.diplotypes.some((d) => d.diplotype === s)) {
      throw new Error(`non-canonical escape for built-in diplotype ${String(r.gene)} ${s}`);
    }
    r.diplotype = s;
  }

  const patient: PgxPanel["patient"] = {};
  if (header & 1) patient.family = readStr(128);
  if (header & 2) {
    if (pos >= bytes.length) throw new Error("truncated given count");
    const n = bytes[pos++]!;
    if (n === 0 || n > 8) throw new Error("invalid given count");
    patient.given = [];
    for (let i = 0; i < n; i++) patient.given.push(readStr(64));
  }
  if (header & 4) {
    if (pos + 2 > bytes.length) throw new Error("truncated birthDate");
    const bd = bytes[pos]! | (bytes[pos + 1]! << 8);
    pos += 2;
    patient.birthDate = daysToYmd(bd);
  }
  let lab: PgxPanel["lab"];
  if (header & 8) lab = { name: readStr(128) };
  let shlink: ShLink | undefined;
  if (header & 16) {
    if (pos >= bytes.length) throw new Error("truncated shlink flags");
    const sflags = bytes[pos++]!;
    if ((sflags & SHL_FLAG_RESERVED) !== 0) throw new Error("reserved shlink flags set");
    const posRef = { pos };
    const urlLen = readUleb64(bytes, posRef);
    pos = posRef.pos;
    const isHttps = (sflags & SHL_FLAG_HTTPS) !== 0;
    const maxRest = isHttps ? 504 : 512;
    if (urlLen === 0 || urlLen > maxRest || pos + urlLen > bytes.length) throw new Error("invalid shlink url length");
    const urlSlice = bytes.subarray(pos, pos + urlLen);
    for (const b of urlSlice) if (b < 0x20 || b === 0x7f) throw new Error("control character in shlink.url");
    pos += urlLen;
    const urlRest = dec.decode(urlSlice);
    if (!isHttps && urlRest.startsWith("https://") && urlSlice.length > 8) {
      throw new Error("non-canonical https shlink url");
    }
    const url = isHttps ? `https://${urlRest}` : urlRest;

    let key: string;
    if ((sflags & SHL_FLAG_RAW_KEY32) !== 0) {
      if (pos + 32 > bytes.length) throw new Error("truncated shlink raw key");
      key = encodeB64Url32(bytes.subarray(pos, pos + 32));
      pos += 32;
    } else {
      key = readStr(64);
      if (tryDecodeB64Url32(enc.encode(key)) !== null) {
        throw new Error("non-canonical shlink key");
      }
    }
    shlink = { url, key };
    if ((sflags & SHL_FLAG_EXP) !== 0) {
      const p2 = { pos };
      shlink.exp = readUleb64(bytes, p2);
      pos = p2.pos;
    }
    if ((sflags & SHL_FLAG_FLAG) !== 0) shlink.flag = readStr(16);
    if ((sflags & SHL_FLAG_LABEL) !== 0) shlink.label = readStr(80);
  }

  if (pos !== bytes.length) throw new Error("trailing bytes");

  const panel: PgxPanel = { patient, testDate: daysToYmd(testDays), results };
  if (lab) panel.lab = lab;
  if (shlink) panel.shlink = shlink;
  return panel;
}

/**
 * Extracts a PgxPanel back out of a decoded FHIR R4 Bundle OR `{ bundle, shlink }` card contents
 * to verify 100% lossless round-trip of patient, lab, testDate, every gene/diplotype, and shlink.
 */
export function extractPanelFromBundle(output: any): PgxPanel {
  const isEnvelope = output && typeof output === "object" && !("resourceType" in output) && "bundle" in output;
  const bundle = isEnvelope ? output.bundle : output;
  if (bundle?.resourceType !== "Bundle" || !Array.isArray(bundle.entry)) {
    throw new Error("not a FHIR Bundle");
  }
  const resources = bundle.entry.map((e: any) => e.resource);
  const pat = resources.find((r: any) => r.resourceType === "Patient");
  const org = resources.find((r: any) => r.resourceType === "Organization");
  const report = resources.find((r: any) => r.resourceType === "DiagnosticReport");
  if (!pat || !report) throw new Error("Bundle missing Patient or DiagnosticReport");

  const patient: PgxPanel["patient"] = {};
  const name0 = pat.name?.[0];
  if (name0?.family) patient.family = name0.family;
  if (Array.isArray(name0?.given) && name0.given.length > 0) patient.given = [...name0.given];
  if (pat.birthDate) patient.birthDate = pat.birthDate;

  const results: PgxGeneResult[] = [];
  for (const r of resources) {
    if (r.resourceType !== "Observation") continue;
    const isGenotype = r.code?.coding?.some((c: any) => c.system === "http://loinc.org" && c.code === "84413-4");
    if (!isGenotype) continue;
    const geneComp = r.component?.find((c: any) =>
      c.code?.coding?.some((k: any) => k.system === "http://loinc.org" && k.code === "48018-6"),
    );
    const vcc = geneComp?.valueCodeableConcept;
    const diplotype = r.valueCodeableConcept?.text as string | undefined;
    if (!vcc || !diplotype) throw new Error("genotype observation missing gene or diplotype");
    if (typeof r.id === "string" && r.id.startsWith("geno-custom-")) {
      const cc: CodeableConcept = {};
      if (Array.isArray(vcc.coding) && vcc.coding.length > 0) {
        cc.coding = vcc.coding.map((c: any) => {
          const co: Coding = {};
          if (c.system !== undefined) co.system = c.system;
          if (c.code !== undefined) co.code = c.code;
          if (c.display !== undefined) co.display = c.display;
          return co;
        });
      }
      if (vcc.text !== undefined) cc.text = vcc.text;
      results.push({ gene: cc, diplotype });
    } else {
      const gene = vcc.text as PgxGene | undefined;
      if (!gene) throw new Error("built-in genotype observation missing gene text");
      results.push({ gene, diplotype });
    }
  }

  const panel: PgxPanel = { patient, testDate: report.effectiveDateTime, results };
  if (org?.name) panel.lab = { name: org.name };
  if (isEnvelope && output.shlink) {
    panel.shlink = {
      url: output.shlink.url,
      key: output.shlink.key,
      ...(output.shlink.exp !== undefined ? { exp: output.shlink.exp } : {}),
      ...(output.shlink.flag !== undefined ? { flag: output.shlink.flag } : {}),
      ...(output.shlink.label !== undefined ? { label: output.shlink.label } : {}),
    };
  }
  return panel;
}

/** Canonicalizes a PgxPanel by sorting built-in results into canonical PGX_GENES order followed by custom genes in input order. */
export function canonicalizePanel(panel: PgxPanel): PgxPanel {
  const order = new Map<string, number>(PGX_GENES.map((g, i) => [g, i]));
  const builtins = panel.results
    .filter((r) => typeof r.gene === "string")
    .sort((a, b) => (order.get(a.gene as string) ?? 99) - (order.get(b.gene as string) ?? 99));
  const customs = panel.results.filter((r) => typeof r.gene !== "string");
  const sorted = [...builtins, ...customs];
  const out: PgxPanel = {
    patient: {
      ...(panel.patient.family !== undefined ? { family: panel.patient.family } : {}),
      ...(panel.patient.given !== undefined ? { given: [...panel.patient.given] } : {}),
      ...(panel.patient.birthDate !== undefined ? { birthDate: panel.patient.birthDate } : {}),
    },
    testDate: panel.testDate,
    results: sorted.map((r) => ({ gene: r.gene, diplotype: r.diplotype })),
  };
  if (panel.lab) out.lab = { name: panel.lab.name };
  if (panel.shlink) {
    out.shlink = {
      url: panel.shlink.url,
      key: panel.shlink.key,
      ...(panel.shlink.exp !== undefined ? { exp: panel.shlink.exp } : {}),
      ...(panel.shlink.flag !== undefined ? { flag: panel.shlink.flag } : {}),
      ...(panel.shlink.label !== undefined ? { label: panel.shlink.label } : {}),
    };
  }
  return out;
}
