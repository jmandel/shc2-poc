#!/usr/bin/env bun
/**
 * Deterministic Tier-2 Complete Published Standard Pack Compiler (`TPK2`)
 * =======================================================================
 *
 * Compiles 100% complete published clinical terminologies (ZERO sample cherry-picking,
 * ZERO IG-specific codes — TPK1 table 9 `IPS-Absent` is explicitly excluded!) into three
 * modular `TPK2` Brotli-11 packs under `crates/shc2-fhir-engine/assets/packs/`:
 *
 *   1. `pack-open-clinical.tpk.br`
 *        CVX + UCUM + LOINC (+ R4/THO LA* answer codes) + ICD-10-CM + HCPCS
 *        (+ IEEE 11073-10101 MDC from R4 Core / optional `--mdc-file`, optional `--hgnc-file`)
 *   2. `pack-drug-standards.tpk.br`
 *        EDQM + WHO-ATC + RxNorm
 *   3. `pack-snomed-full.tpk.br`
 *        Full SNOMED-CT (390K+ concepts) with **dual `PT + HL7-FSN`** display hydration
 *        (TPK1 Preferred Terms paired with official HL7 R4 Core + THO 7.5.0 Fully Specified Names!)
 *
 * Sources (no hardcoded personal paths!):
 *   - Default published `TPK1` base: `codecs/ips-full/rust/core/src/termpack.tpk` (overridable via `--tpk1`)
 *   - Official HL7 R4 Core + THO 7.5.0 in `--fhir-cache` / `$FHIR_PACKAGE_CACHE` / `$HOME/.fhir/packages`
 *   - Optional local files: `--hgnc-file <tsv|json>`, `--mdc-file <json>`
 *
 * Usage:
 *   bun tools/gen-std-packs.ts [--tpk1 <path>] [--fhir-cache <dir>] [--out-dir <dir>]
 *                              [--hgnc-file <path>] [--mdc-file <path>] [--block-size 128]
 */

import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import { resolveFhirCacheDir } from "./gen-fhir-schema.ts";
import {
  encodeTpk2,
  extractOfficialPackageTerms,
  mergeDualDisplays,
  TPK2_DEFAULT_BLOCK_SIZE,
  type Tpk2ConceptInput,
  type Tpk2SystemInput,
} from "./gen-tho-pack.ts";

// ---------------------------------------------------------------------------
// Published TPK1 Reader (Self-Contained, Zero External Scratch Imports)
// ---------------------------------------------------------------------------

const TPK1_SYSTEM_URIS: Record<number, string> = {
  0: "http://snomed.info/sct",
  1: "http://loinc.org",
  2: "http://www.nlm.nih.gov/research/umls/rxnorm",
  3: "http://hl7.org/fhir/sid/icd-10-cm",
  4: "http://www.whocc.no/atc",
  5: "http://standardterms.edqm.eu",
  6: "http://unitsofmeasure.org",
  7: "http://hl7.org/fhir/sid/cvx",
  8: "http://www.cms.gov/Medicare/Coding/HCPCSReleaseCodeSets",
  // Table 9 (IPS-Absent) intentionally omitted from Tier-2 Standard Packs!
};

const VERHOEFF_D = [
  [0, 1, 2, 3, 4, 5, 6, 7, 8, 9],
  [1, 2, 3, 4, 0, 6, 7, 8, 9, 5],
  [2, 3, 4, 0, 1, 7, 8, 9, 5, 6],
  [3, 4, 0, 1, 2, 8, 9, 5, 6, 7],
  [4, 0, 1, 2, 3, 9, 5, 6, 7, 8],
  [5, 9, 8, 7, 6, 0, 4, 3, 2, 1],
  [6, 5, 9, 8, 7, 1, 0, 4, 3, 2],
  [7, 6, 5, 9, 8, 2, 1, 0, 4, 3],
  [8, 7, 6, 5, 9, 3, 2, 1, 0, 4],
  [9, 8, 7, 6, 5, 4, 3, 2, 1, 0],
];
const VERHOEFF_P = [
  [0, 1, 2, 3, 4, 5, 6, 7, 8, 9],
  [1, 5, 7, 6, 2, 8, 3, 0, 9, 4],
  [5, 8, 0, 3, 7, 9, 6, 1, 4, 2],
  [8, 9, 1, 6, 0, 4, 3, 5, 2, 7],
  [9, 4, 5, 3, 1, 2, 6, 8, 7, 0],
  [4, 2, 8, 6, 5, 7, 3, 9, 0, 1],
  [2, 7, 9, 3, 8, 0, 6, 4, 1, 5],
  [7, 0, 4, 6, 9, 1, 3, 2, 5, 8],
];
const VERHOEFF_INV = [0, 4, 3, 2, 1, 5, 6, 7, 8, 9];

function verhoeffCheckBigInt(body: bigint): number {
  let c = 0;
  let pos = 1;
  let b = body;
  do {
    const digit = Number(b % 10n);
    c = VERHOEFF_D[c]![VERHOEFF_P[pos & 7]![digit]!]!;
    b /= 10n;
    pos++;
  } while (b > 0n);
  return VERHOEFF_INV[c]!;
}

function loincLuhnBigInt(body: bigint): number {
  let sum = 0;
  let idx = 0;
  let b = body;
  do {
    const d = Number(b % 10n);
    if ((idx & 1) === 0) {
      const dbl = d * 2;
      sum += dbl > 9 ? dbl - 9 : dbl;
    } else {
      sum += d;
    }
    b /= 10n;
    idx++;
  } while (b > 0n);
  return (10 - (sum % 10)) % 10;
}

function snomedKeyToCode(key: bigint): string {
  const tag = key >> 62n;
  const item = key & ((1n << 62n) - 1n);
  let body: bigint;
  if (tag === 0n) body = item * 100n;
  else if (tag === 1n) body = item * 1_000_000_000n + 100_011_910n;
  else if (tag === 2n) body = item * 1_000_000_000n + 100_012_410n;
  else body = item;
  const cd = verhoeffCheckBigInt(body);
  return (body * 10n + BigInt(cd)).toString();
}

function loincKeyToCode(body: bigint): string {
  return `${body.toString()}-${loincLuhnBigInt(body)}`;
}

function readUlebBuf(buf: Buffer, state: { pos: number }): bigint {
  let v = 0n;
  let shift = 0n;
  while (true) {
    const b = buf[state.pos++]!;
    v |= BigInt(b & 0x7f) << shift;
    if ((b & 0x80) === 0) return v;
    shift += 7n;
  }
}

interface Tpk1TableData {
  tableId: number;
  system: string;
  entries: Array<{ code: string; display: string }>;
}

function readTpk1PublishedTables(tpk1Path: string): Map<number, Tpk1TableData> {
  if (!fs.existsSync(tpk1Path)) {
    throw new Error(`Missing published TPK1 source file at: ${tpk1Path}`);
  }
  const tpk = fs.readFileSync(tpk1Path);
  if (tpk.subarray(0, 4).toString("ascii") !== "TPK1") {
    throw new Error(`Invalid TPK1 magic in: ${tpk1Path}`);
  }
  const tableCount = tpk.readUInt16LE(6);
  const dictOff = tpk.readUInt32LE(8);
  const dictLen = tpk.readUInt32LE(12);
  const sharedDict = dictLen > 0 ? tpk.subarray(dictOff, dictOff + dictLen) : Buffer.alloc(0);

  const tables = new Map<number, Tpk1TableData>();

  for (let slot = 0; slot < tableCount; slot++) {
    const off = 16 + slot * 36;
    const tableId = tpk.readUInt8(off);
    const system = TPK1_SYSTEM_URIS[tableId];
    if (!system) continue; // Explicitly skip table 9 (IPS-Absent)

    const codecKind = tpk.readUInt8(off + 1);
    const conceptCount = tpk.readUInt32LE(off + 4);
    const blockCount = tpk.readUInt32LE(off + 8);
    const blockOffsetsOff = tpk.readUInt32LE(off + 12);
    const blockDataOff = tpk.readUInt32LE(off + 16);
    const firstCodesOff = tpk.readUInt32LE(off + 20);
    const tDictOff = tpk.readUInt32LE(off + 28);
    const tDictLen = tpk.readUInt32LE(off + 32);
    const dict = tDictLen > 0 ? tpk.subarray(tDictOff, tDictOff + tDictLen) : sharedDict;

    const entries: Array<{ code: string; display: string }> = new Array(conceptCount);
    let writeIdx = 0;

    for (let blk = 0; blk < blockCount; blk++) {
      const c0 = tpk.readUInt32LE(blockOffsetsOff + blk * 4);
      const c1 = tpk.readUInt32LE(blockOffsetsOff + (blk + 1) * 4);
      const raw = zlib.inflateRawSync(tpk.subarray(blockDataOff + c0, blockDataOff + c1), {
        dictionary: dict,
      });
      const entryCount = raw.readUInt16LE(0);
      const st = { pos: 2 };
      const codes: string[] = new Array(entryCount);

      if (codecKind === 3) {
        let cur: Buffer = Buffer.alloc(0);
        for (let i = 0; i < entryCount; i++) {
          const shared = raw[st.pos++]!;
          const suff = raw[st.pos++]!;
          cur = Buffer.concat([cur.subarray(0, shared), raw.subarray(st.pos, st.pos + suff)]);
          st.pos += suff;
          codes[i] = cur.toString("utf8");
        }
      } else {
        let curKey = tpk.readBigUInt64LE(firstCodesOff + blk * 8);
        for (let i = 0; i < entryCount; i++) {
          if (i > 0) curKey += readUlebBuf(raw, st);
          if (codecKind === 0) codes[i] = snomedKeyToCode(curKey);
          else if (codecKind === 1) codes[i] = loincKeyToCode(curKey);
          else codes[i] = curKey.toString();
        }
      }

      for (let i = 0; i < entryCount; i++) {
        const end = raw.indexOf(0, st.pos);
        if (end === -1) throw new Error(`Missing NUL terminator in TPK1 table ${tableId}`);
        const display = raw.subarray(st.pos, end).toString("utf8");
        st.pos = end + 1;
        entries[writeIdx++] = { code: codes[i]!, display };
      }
    }

    tables.set(tableId, { tableId, system, entries });
  }

  return tables;
}

// ---------------------------------------------------------------------------
// Optional Local HGNC / MDC Loaders
// ---------------------------------------------------------------------------

function loadOptionalCodeSystemFile(filePath: string): Tpk2ConceptInput[] {
  const raw = fs.readFileSync(filePath, "utf8");
  if (filePath.endsWith(".json")) {
    const j = JSON.parse(raw) as { concept?: unknown[]; compose?: { include?: Array<{ concept?: Array<{ code?: string; display?: string }> }> } };
    const out: Tpk2ConceptInput[] = [];
    const walk = (arr: unknown) => {
      if (!Array.isArray(arr)) return;
      for (const item of arr) {
        if (item && typeof item === "object") {
          const c = item as { code?: unknown; display?: unknown; concept?: unknown };
          if (typeof c.code === "string" && c.code.length > 0) {
            out.push({ code: c.code, pt: typeof c.display === "string" ? c.display : "" });
          }
          if (c.concept) walk(c.concept);
        }
      }
    };
    walk(j.concept);
    for (const inc of j.compose?.include ?? []) {
      for (const c of inc.concept ?? []) {
        if (typeof c.code === "string" && c.code.length > 0) {
          out.push({ code: c.code, pt: typeof c.display === "string" ? c.display : "" });
        }
      }
    }
    return out;
  }
  // Simple TSV loader (e.g. HGNC complete set: hgnc_id \t symbol \t name)
  const lines = raw.split(/\r?\n/);
  if (lines.length < 2) return [];
  const headers = lines[0]!.split("\t").map((h) => h.trim().toLowerCase());
  const idIdx = headers.indexOf("hgnc_id");
  const symIdx = headers.indexOf("symbol");
  const nameIdx = headers.indexOf("name");
  const codeCol = idIdx >= 0 ? idIdx : 0;
  const ptCol = symIdx >= 0 ? symIdx : 1;
  const fsnCol = nameIdx >= 0 ? nameIdx : -1;
  const out: Tpk2ConceptInput[] = [];
  for (let i = 1; i < lines.length; i++) {
    const cols = lines[i]!.split("\t");
    const code = cols[codeCol]?.trim();
    if (!code) continue;
    const pt = cols[ptCol]?.trim() ?? "";
    const fsn = fsnCol >= 0 ? cols[fsnCol]?.trim() : undefined;
    out.push({ code, pt, fsn: fsn && fsn !== pt ? fsn : undefined });
  }
  return out;
}

// ---------------------------------------------------------------------------
// Pack Builders
// ---------------------------------------------------------------------------

export interface StdPackStats {
  name: string;
  brPath: string;
  rawBytes: number;
  br11Bytes: number;
  systemCount: number;
  conceptCount: number;
  dualFsnCount: number;
  systems: Array<{ system: string; count: number }>;
}

export interface GenStdPacksResult {
  openClinical: StdPackStats;
  drugStandards: StdPackStats;
  snomedFull: StdPackStats;
  totalBr11Bytes: number;
}

function mergeSystemConcepts(
  primary: Array<{ code: string; display: string }>,
  secondary: Array<{ code: string; pt: string; fsn?: string }>,
): Tpk2ConceptInput[] {
  const byCode = new Map<string, Tpk2ConceptInput>();
  for (const e of primary) {
    byCode.set(e.code, { code: e.code, pt: e.display });
  }
  for (const s of secondary) {
    const existing = byCode.get(s.code);
    if (!existing) {
      byCode.set(s.code, { code: s.code, pt: s.pt, fsn: s.fsn });
    } else {
      const m1 = mergeDualDisplays(existing.pt, existing.fsn, s.pt);
      const m2 = s.fsn ? mergeDualDisplays(m1.pt, m1.fsn, s.fsn) : m1;
      existing.pt = m2.pt;
      existing.fsn = m2.fsn;
    }
  }
  return [...byCode.values()];
}

function writeTpk2Pack(
  outPath: string,
  packName: string,
  packVersion: string,
  systems: Tpk2SystemInput[],
  blockSize: number,
): StdPackStats {
  const encoded = encodeTpk2({
    packName,
    packVersion,
    systems,
    blockSize,
    hasPriorityOrder: true,
  });
  const brBuf = zlib.brotliCompressSync(encoded.bytes, {
    params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 11 },
  });
  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  fs.writeFileSync(outPath, brBuf);

  return {
    name: packName,
    brPath: outPath,
    rawBytes: encoded.bytes.length,
    br11Bytes: brBuf.length,
    systemCount: encoded.systemCount,
    conceptCount: encoded.conceptCount,
    dualFsnCount: encoded.dualFsnCount,
    systems: systems.map((s) => ({ system: s.system, count: s.concepts.length })),
  };
}

export function generateStdPackAssets(options?: {
  tpk1Path?: string;
  fhirCache?: string;
  outDir?: string;
  hgncFile?: string;
  mdcFile?: string;
  blockSize?: number;
}): GenStdPacksResult {
  const repoRoot = path.resolve(import.meta.dir, "..");
  const tpk1Path = path.resolve(
    options?.tpk1Path ?? path.join(repoRoot, "codecs", "ips-full", "rust", "core", "src", "termpack.tpk"),
  );
  const fhirCache = resolveFhirCacheDir(options?.fhirCache);
  const outDir = path.resolve(
    options?.outDir ?? path.join(repoRoot, "crates", "shc2-fhir-engine", "assets", "packs"),
  );
  const blockSize = options?.blockSize ?? TPK2_DEFAULT_BLOCK_SIZE;

  const tpk1 = readTpk1PublishedTables(tpk1Path);

  // Pull official HL7 R4 Core + THO 7.5.0 terms for dual PT+FSN enrichment & official LA*/UCUM/MDC coverage
  const officialTerms = extractOfficialPackageTerms(fhirCache, [
    "hl7.fhir.r4.core#4.0.1",
    "hl7.terminology#7.5.0",
  ]);
  const officialBySystem = new Map<string, Array<{ code: string; pt: string; fsn?: string }>>();
  for (const t of officialTerms.values()) {
    let arr = officialBySystem.get(t.system);
    if (!arr) {
      arr = [];
      officialBySystem.set(t.system, arr);
    }
    arr.push({ code: t.code, pt: t.pt, fsn: t.fsn });
  }

  // 1. Pack-Open-Clinical: CVX + UCUM + LOINC (+ LA*) + ICD-10-CM + HCPCS (+ MDC, optional HGNC)
  const openSystems: Tpk2SystemInput[] = [
    {
      system: "http://hl7.org/fhir/sid/cvx",
      concepts: mergeSystemConcepts(
        tpk1.get(7)?.entries ?? [],
        officialBySystem.get("http://hl7.org/fhir/sid/cvx") ?? [],
      ),
    },
    {
      system: "http://unitsofmeasure.org",
      concepts: mergeSystemConcepts(
        tpk1.get(6)?.entries ?? [],
        officialBySystem.get("http://unitsofmeasure.org") ?? [],
      ),
    },
    {
      system: "http://loinc.org",
      concepts: mergeSystemConcepts(
        tpk1.get(1)?.entries ?? [],
        officialBySystem.get("http://loinc.org") ?? [],
      ),
    },
    {
      system: "http://hl7.org/fhir/sid/icd-10-cm",
      concepts: (tpk1.get(3)?.entries ?? []).map((e) => ({ code: e.code, pt: e.display })),
    },
    {
      system: "http://www.cms.gov/Medicare/Coding/HCPCSReleaseCodeSets",
      concepts: (tpk1.get(8)?.entries ?? []).map((e) => ({ code: e.code, pt: e.display })),
    },
  ];

  const mdcOfficial = officialBySystem.get("urn:iso:std:iso:11073:10101") ?? [];
  const mdcExtra = options?.mdcFile && fs.existsSync(options.mdcFile) ? loadOptionalCodeSystemFile(options.mdcFile) : [];
  if (mdcOfficial.length > 0 || mdcExtra.length > 0) {
    openSystems.push({
      system: "urn:iso:std:iso:11073:10101",
      concepts: mergeSystemConcepts(
        mdcExtra.map((c) => ({ code: c.code, display: c.pt })),
        mdcOfficial,
      ),
    });
  }

  if (options?.hgncFile && fs.existsSync(options.hgncFile)) {
    const hgncConcepts = loadOptionalCodeSystemFile(options.hgncFile);
    if (hgncConcepts.length > 0) {
      openSystems.push({
        system: "http://www.genenames.org",
        concepts: hgncConcepts,
      });
    }
  }

  const openClinical = writeTpk2Pack(
    path.join(outDir, "pack-open-clinical.tpk.br"),
    "pack-open-clinical",
    "2026.1",
    openSystems,
    blockSize,
  );

  // 2. Pack-Drug-Standards: EDQM + WHO-ATC + RxNorm
  const drugSystems: Tpk2SystemInput[] = [
    {
      system: "http://standardterms.edqm.eu",
      concepts: (tpk1.get(5)?.entries ?? []).map((e) => ({ code: e.code, pt: e.display })),
    },
    {
      system: "http://www.whocc.no/atc",
      concepts: (tpk1.get(4)?.entries ?? []).map((e) => ({ code: e.code, pt: e.display })),
    },
    {
      system: "http://www.nlm.nih.gov/research/umls/rxnorm",
      concepts: (tpk1.get(2)?.entries ?? []).map((e) => ({ code: e.code, pt: e.display })),
    },
  ];

  const drugStandards = writeTpk2Pack(
    path.join(outDir, "pack-drug-standards.tpk.br"),
    "pack-drug-standards",
    "2026.1",
    drugSystems,
    blockSize,
  );

  // 3. Pack-SNOMED-Full: Full SNOMED-CT (PT from TPK1 + dual official HL7-FSN from R4 Core & THO 7.5.0!)
  const snomedConcepts = mergeSystemConcepts(
    tpk1.get(0)?.entries ?? [],
    officialBySystem.get("http://snomed.info/sct") ?? [],
  );

  const snomedFull = writeTpk2Pack(
    path.join(outDir, "pack-snomed-full.tpk.br"),
    "pack-snomed-full",
    "2026.1",
    [{ system: "http://snomed.info/sct", concepts: snomedConcepts }],
    blockSize,
  );

  return {
    openClinical,
    drugStandards,
    snomedFull,
    totalBr11Bytes: openClinical.br11Bytes + drugStandards.br11Bytes + snomedFull.br11Bytes,
  };
}

// ---------------------------------------------------------------------------
// CLI Entry Point
// ---------------------------------------------------------------------------

function parseCliArgs(argv: string[]): {
  tpk1Path?: string;
  fhirCache?: string;
  outDir?: string;
  hgncFile?: string;
  mdcFile?: string;
  blockSize?: number;
} {
  const out: ReturnType<typeof parseCliArgs> = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!;
    if (a === "-h" || a === "--help") {
      console.log(
        `Usage: bun tools/gen-std-packs.ts [--tpk1 <path>] [--fhir-cache <dir>] [--out-dir <dir>] [--hgnc-file <path>] [--mdc-file <path>] [--block-size 128]`,
      );
      process.exit(0);
    } else if (a === "--tpk1") out.tpk1Path = argv[++i];
    else if (a.startsWith("--tpk1=")) out.tpk1Path = a.slice("--tpk1=".length);
    else if (a === "--fhir-cache") out.fhirCache = argv[++i];
    else if (a.startsWith("--fhir-cache=")) out.fhirCache = a.slice("--fhir-cache=".length);
    else if (a === "--out-dir") out.outDir = argv[++i];
    else if (a.startsWith("--out-dir=")) out.outDir = a.slice("--out-dir=".length);
    else if (a === "--hgnc-file") out.hgncFile = argv[++i];
    else if (a.startsWith("--hgnc-file=")) out.hgncFile = a.slice("--hgnc-file=".length);
    else if (a === "--mdc-file") out.mdcFile = argv[++i];
    else if (a.startsWith("--mdc-file=")) out.mdcFile = a.slice("--mdc-file=".length);
    else if (a === "--block-size") out.blockSize = Number(argv[++i]);
    else if (a.startsWith("--block-size=")) out.blockSize = Number(a.slice("--block-size=".length));
  }
  return out;
}

if (import.meta.main) {
  const args = parseCliArgs(process.argv.slice(2));
  const res = generateStdPackAssets(args);
  for (const p of [res.openClinical, res.drugStandards, res.snomedFull]) {
    console.log(
      `Generated ${p.name}.tpk.br: ${p.conceptCount.toLocaleString()} concepts across ${p.systemCount} system(s) | dual PT+FSN: ${p.dualFsnCount.toLocaleString()} | raw=${p.rawBytes.toLocaleString()} B -> Br11=${p.br11Bytes.toLocaleString()} B`,
    );
  }
  console.log(
    `Total Tier-2 Standard Packs Br11: ${res.totalBr11Bytes.toLocaleString()} B (${(res.totalBr11Bytes / 1024 / 1024).toFixed(2)} MiB)`,
  );
}
