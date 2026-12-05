/**
 * pgx-cpic model specification, canonical bit-packed wire encoder/decoder,
 * and FHIR R4 Bundle -> PgxPanel lossless round-trip extractor.
 */
import type { GeneSpec, PgxGene, PgxGeneResult, PgxPanel } from "./model.d.ts";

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

  const out: number[] = [];
  out.push(flags); // version 0 in bits 7..5, reserved bit 4 = 0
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

  return new Uint8Array(out);
}

/**
 * Decodes canonical pgx-cpic wire bytes back into a PgxPanel.
 */
export function decodeWire(bytes: Uint8Array): PgxPanel {
  if (bytes.length < 5) throw new Error("wire input too short");
  const header = bytes[0]!;
  if ((header >> 5) !== 0) throw new Error("unsupported format version");
  if ((header & 0x10) !== 0) throw new Error("reserved header bit set");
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
    const spec = GENE_BY_NAME.get(r.gene)!;
    if (spec.diplotypes.some((d) => d.diplotype === s)) {
      throw new Error(`non-canonical escape for built-in diplotype ${r.gene} ${s}`);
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

  if (pos !== bytes.length) throw new Error("trailing bytes");

  const panel: PgxPanel = { patient, testDate: daysToYmd(testDays), results };
  if (lab) panel.lab = lab;
  return panel;
}

/**
 * Extracts a PgxPanel back out of a decoded FHIR R4 Genomics Reporting Bundle
 * to verify 100% lossless round-trip of patient, lab, testDate, and every gene/diplotype.
 */
export function extractPanelFromBundle(bundle: any): PgxPanel {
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
    const gene = geneComp?.valueCodeableConcept?.text as PgxGene | undefined;
    const diplotype = r.valueCodeableConcept?.text as string | undefined;
    if (!gene || !diplotype) throw new Error("genotype observation missing gene or diplotype");
    results.push({ gene, diplotype });
  }

  const panel: PgxPanel = { patient, testDate: report.effectiveDateTime, results };
  if (org?.name) panel.lab = { name: org.name };
  return panel;
}

/** Canonicalizes a PgxPanel by sorting results into canonical PGX_GENES order. */
export function canonicalizePanel(panel: PgxPanel): PgxPanel {
  const order = new Map<string, number>(PGX_GENES.map((g, i) => [g, i]));
  const sorted = [...panel.results].sort((a, b) => (order.get(a.gene) ?? 99) - (order.get(b.gene) ?? 99));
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
  return out;
}
