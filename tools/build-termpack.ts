#!/usr/bin/env bun
/**
 * Reproducible TPK1 Terminology Pack Compiler (Tier T7: Big-4 Clinical + IPS 2.0.1 Union).
 *
 * Compiles 10 clinical code systems (~730k+ active concepts) into a compact, block-compressed
 * binary `TPK1` pack with a 32 KiB clinical DEFLATE dictionary, Verhoeff D5 check-digit
 * stripping for SNOMED CT, Mod-10 Luhn stripping for LOINC, ULEB128 delta coding for RxNorm,
 * and front-coding for ICD-10-CM, WHO ATC, EDQM, UCUM, CVX, HCPCS, and IPS Absent/Unknown.
 *
 * Usage:
 *   bun tools/build-termpack.ts \
 *     --tx-dir <dir> \
 *     --editions-dir <dir> \
 *     --support-dir <dir> \
 *     [--state-dir <dir>] \
 *     [--out codecs/ips-full/rust/core/src/termpack.tpk] \
 *     [--block-size 256]
 *
 * Environment variables (overridden by CLI flags):
 *   SHC2_TX_DIR, SHC2_EDITIONS_DIR, SHC2_SUPPORT_DIR, SHC2_STATE_DIR, SHC2_TERMPACK_OUT
 */

import { Database } from "bun:sqlite";
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { deflateRawSync, inflateRawSync } from "node:zlib";

// ---------------------------------------------------------------------------
// CLI & Environment Configuration (no hardcoded personal paths!)
// ---------------------------------------------------------------------------

interface CliConfig {
  txDir: string;
  editionsDir: string;
  supportDir: string;
  stateDir: string;
  fromJsonPath: string;
  exportJsonPath: string;
  tpkInPath: string;
  outPath: string;
  blockSize: number;
}

function parseArgs(argv: string[]): CliConfig {
  const flags = new Map<string, string>();
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!;
    if (a === "-h" || a === "--help") {
      printUsage();
      process.exit(0);
    }
    if (a.startsWith("--")) {
      const eq = a.indexOf("=");
      if (eq !== -1) {
        flags.set(a.slice(2, eq), a.slice(eq + 1));
      } else {
        const val = argv[++i];
        if (!val) throw new Error(`Missing value for --${a.slice(2)}`);
        flags.set(a.slice(2), val);
      }
    }
  }

  const fromJsonPath = flags.get("from-json") ?? process.env.SHC2_TERMPACK_JSON ?? "";
  const exportJsonPath = flags.get("export-json") ?? "";
  const tpkInPath = resolve(
    flags.get("tpk") ?? "codecs/ips-full/rust/core/src/termpack.tpk",
  );
  const txDir = flags.get("tx-dir") ?? process.env.SHC2_TX_DIR ?? "";
  const editionsDir = flags.get("editions-dir") ?? process.env.SHC2_EDITIONS_DIR ?? txDir;
  const supportDir =
    flags.get("support-dir") ??
    process.env.SHC2_SUPPORT_DIR ??
    (txDir ? join(txDir, "fhir.tx.support#1.0.4", "package") : "");
  const stateDir = flags.get("state-dir") ?? process.env.SHC2_STATE_DIR ?? "";
  const outPath = resolve(
    flags.get("out") ??
      process.env.SHC2_TERMPACK_OUT ??
      "codecs/ips-full/rust/core/src/termpack.tpk",
  );
  const blockSize = Number(flags.get("block-size") ?? "384");

  if (!exportJsonPath && !fromJsonPath && (!txDir || !editionsDir || !supportDir)) {
    printUsage();
    throw new Error(
      "Missing required input paths. Provide --from-json <tables.ndjson>, --export-json <out.ndjson>, or --tx-dir / --editions-dir / --support-dir.",
    );
  }
  if (!Number.isInteger(blockSize) || blockSize < 16 || blockSize > 2048) {
    throw new Error(`Invalid --block-size: ${blockSize}`);
  }

  return {
    txDir: txDir ? resolve(txDir) : "",
    editionsDir: editionsDir ? resolve(editionsDir) : "",
    supportDir: supportDir ? resolve(supportDir) : "",
    stateDir: stateDir ? resolve(stateDir) : "",
    fromJsonPath: fromJsonPath ? resolve(fromJsonPath) : "",
    exportJsonPath: exportJsonPath ? resolve(exportJsonPath) : "",
    tpkInPath,
    outPath,
    blockSize,
  };
}

function printUsage(): void {
  console.log(`Usage: bun tools/build-termpack.ts [options]
  --from-json <file>     Compile TPK1 directly from minimal canonical NDJSON lookup tables (env: SHC2_TERMPACK_JSON)
  --export-json <file>   Export an existing TPK1 file (--tpk) into minimal canonical NDJSON lookup tables
  --tpk <file>           Input TPK1 path for --export-json (default: codecs/ips-full/rust/core/src/termpack.tpk)
  --tx-dir <dir>         Directory with loinc-2.83.db, rxnorm-*.db (env: SHC2_TX_DIR)
  --editions-dir <dir>   Directory with sct-us-20260901.db or sct-us-*.db (env: SHC2_EDITIONS_DIR)
  --support-dir <dir>    Directory with fhir.tx.support CodeSystem-*.json (env: SHC2_SUPPORT_DIR)
  --state-dir <dir>      Optional directory with CodeSystem-atc-2025.json, ucum-common-stu3.json (env: SHC2_STATE_DIR)
  --out <path>           Output TPK1 file path (default: codecs/ips-full/rust/core/src/termpack.tpk)
  --block-size <n>       Entries per compressed block (default: 384)`);
}

function findFirstExisting(candidates: string[], label: string): string {
  for (const c of candidates) {
    if (c && existsSync(c)) return c;
  }
  throw new Error(`Could not find ${label}. Checked:\n  - ${candidates.filter(Boolean).join("\n  - ")}`);
}

function cmpAscii(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function findMatchingFile(dir: string, pattern: RegExp): string {
  if (!dir || !existsSync(dir)) return "";
  const matches = readdirSync(dir)
    .filter((f) => pattern.test(f))
    .sort(cmpAscii)
    .reverse();
  return matches[0] ? join(dir, matches[0]) : "";
}

// ---------------------------------------------------------------------------
// Check-Digit & Canonical Key Math (must match crates/shc2-termpack/src/checkdigit.rs!)
// ---------------------------------------------------------------------------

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

function snomedCodeToKey(code: string): bigint {
  if (!/^[1-9][0-9]{5,17}$/.test(code)) {
    throw new Error(`Invalid SNOMED SCTID: ${code}`);
  }
  const sctid = BigInt(code);
  const body = sctid / 10n;
  const cd = Number(sctid % 10n);
  if (verhoeffCheckBigInt(body) !== cd) {
    throw new Error(`Verhoeff check failed for SNOMED SCTID: ${code}`);
  }
  if (body % 100n === 0n) {
    return body / 100n;
  }
  if (body >= 1_000_000_000n && body % 1_000_000_000n === 100_011_910n) {
    return (1n << 62n) | (body / 1_000_000_000n);
  }
  if (body >= 1_000_000_000n && body % 1_000_000_000n === 100_012_410n) {
    return (2n << 62n) | (body / 1_000_000_000n);
  }
  return (3n << 62n) | body;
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

function loincCodeToKey(code: string): bigint {
  const m = /^([1-9][0-9]*)-([0-9])$/.exec(code);
  if (!m) throw new Error(`Invalid LOINC code: ${code}`);
  const body = BigInt(m[1]!);
  const cd = Number(m[2]!);
  if (loincLuhnBigInt(body) !== cd) {
    throw new Error(`Luhn check failed for LOINC code: ${code}`);
  }
  return body;
}

function loincKeyToCode(body: bigint): string {
  return `${body.toString()}-${loincLuhnBigInt(body)}`;
}

// ---------------------------------------------------------------------------
// Table Definitions & Loaders
// ---------------------------------------------------------------------------

const TABLE_SNOMED = 0;
const TABLE_LOINC = 1;
const TABLE_RXNORM = 2;
const TABLE_ICD10CM = 3;
const TABLE_ATC = 4;
const TABLE_EDQM = 5;
const TABLE_UCUM = 6;
const TABLE_CVX = 7;
const TABLE_HCPCS = 8;
const TABLE_IPS_ABSENT = 9;

const CODEC_SNOMED_VERHOEFF = 0;
const CODEC_LOINC_LUHN = 1;
const CODEC_NUMERIC_DELTA = 2;
const CODEC_FRONT_CODED_UTF8 = 3;

interface Entry {
  code: string;
  key?: bigint;
  display: string;
}

interface TableInput {
  tableId: number;
  name: string;
  codecKind: number;
  entries: Entry[];
}

const IPS_ABSENT_UNKNOWN: Entry[] = [
  { code: "no-allergy-info", display: "No information about allergies" },
  { code: "no-device-info", display: "No information about device" },
  { code: "no-immunization-info", display: "No information about immunizations" },
  { code: "no-known-allergies", display: "No known allergies" },
  { code: "no-known-devices", display: "No known devices in use" },
  { code: "no-known-environmental-allergies", display: "No known environmental allergies" },
  { code: "no-known-food-allergies", display: "No known food allergies" },
  { code: "no-known-immunizations", display: "No known immunizations" },
  { code: "no-known-medication-allergies", display: "No known medication allergies" },
  { code: "no-known-medications", display: "No known medications" },
  { code: "no-known-problems", display: "No known problems" },
  { code: "no-known-procedures", display: "No known procedures" },
  { code: "no-medication-info", display: "No information about medications" },
  { code: "no-problem-info", display: "No information about current problems" },
  { code: "no-procedure-info", display: "No information about past history of procedures" },
];

function extractCodeSystemJson(filePath: string): Entry[] {
  const json = JSON.parse(readFileSync(filePath, "utf8"));
  const map = new Map<string, string>();
  function walk(concepts: any[] | undefined): void {
    if (!concepts) return;
    for (const c of concepts) {
      if (typeof c?.code === "string" && c.code.length > 0 && c.code.length <= 64) {
        const disp = typeof c.display === "string" && c.display.length > 0 ? c.display : c.code;
        if (!map.has(c.code)) map.set(c.code, disp);
      }
      if (Array.isArray(c?.concept)) walk(c.concept);
    }
  }
  if (Array.isArray(json.concept)) {
    walk(json.concept);
  } else if (Array.isArray(json.compose?.include)) {
    for (const inc of json.compose.include) {
      for (const c of inc.concept ?? []) {
        if (typeof c?.code === "string" && c.code.length > 0 && c.code.length <= 64) {
          const disp = typeof c.display === "string" && c.display.length > 0 ? c.display : c.code;
          if (!map.has(c.code)) map.set(c.code, disp);
        }
      }
    }
  }
  return [...map.entries()].map(([code, display]) => ({ code, display }));
}

function loadTables(cfg: CliConfig): TableInput[] {
  // 1. SNOMED CT US
  const sctPath = findFirstExisting(
    [
      join(cfg.editionsDir, "sct-us-20260901.db"),
      findMatchingFile(cfg.editionsDir, /^sct-us-\d+\.db$/),
      findMatchingFile(cfg.txDir, /^sct-us-\d+\.db$/),
    ],
    "SNOMED CT US SQLite DB",
  );
  const sctDb = new Database(sctPath, { readonly: true });
  const sctRows = sctDb
    .query("SELECT code, display FROM concept WHERE active=1 AND display IS NOT NULL AND display != '' ORDER BY code, display")
    .all() as { code: string; display: string }[];
  sctDb.close();
  const sctMap = new Map<bigint, Entry>();
  for (const r of sctRows) {
    const key = snomedCodeToKey(r.code);
    if (!sctMap.has(key)) sctMap.set(key, { code: r.code, key, display: r.display });
  }
  const sctEntries = [...sctMap.values()].sort((a, b) => (a.key! < b.key! ? -1 : a.key! > b.key! ? 1 : 0));

  // 2. LOINC 2.83 (active numeric LOINC codes)
  const loincPath = findFirstExisting(
    [join(cfg.txDir, "loinc-2.83.db"), findMatchingFile(cfg.txDir, /^loinc-[\d.]+\.db$/)],
    "LOINC 2.83 SQLite DB",
  );
  const loincDb = new Database(loincPath, { readonly: true });
  const loincRows = loincDb
    .query(
      `SELECT c.code, c.display
       FROM concept c
       JOIN concept_literal l ON l.concept_id = c.concept_id
       JOIN property_def p ON p.property_id = l.property_id
       WHERE p.code = 'STATUS' AND l.value = 'ACTIVE'
         AND c.code GLOB '[0-9]*-[0-9]'
         AND c.display IS NOT NULL AND c.display != ''
       ORDER BY c.code, c.display`,
    )
    .all() as { code: string; display: string }[];
  loincDb.close();
  const loincMap = new Map<bigint, Entry>();
  for (const r of loincRows) {
    const key = loincCodeToKey(r.code);
    if (!loincMap.has(key)) loincMap.set(key, { code: r.code, key, display: r.display });
  }
  const loincEntries = [...loincMap.values()].sort((a, b) => (a.key! < b.key! ? -1 : a.key! > b.key! ? 1 : 0));

  // 3. RxNorm 2026 (active numeric RXCUIs, unsuppressed SUPPRESS='N' or all active)
  const rxPath = findFirstExisting(
    [join(cfg.txDir, "rxnorm-03022026.db"), findMatchingFile(cfg.txDir, /^rxnorm-\d+\.db$/)],
    "RxNorm SQLite DB",
  );
  const rxDb = new Database(rxPath, { readonly: true });
  const rxRows = rxDb
    .query(
      `SELECT DISTINCT c.code, c.display
       FROM concept c
       LEFT JOIN (
         SELECT l.concept_id, l.value
         FROM concept_literal l
         JOIN property_def p ON p.property_id = l.property_id
         WHERE p.code = 'SUPPRESS'
       ) sup ON sup.concept_id = c.concept_id
       WHERE c.active = 1
         AND (sup.value IS NULL OR sup.value = 'N')
         AND c.code GLOB '[0-9]*'
         AND c.display IS NOT NULL AND c.display != ''
       ORDER BY c.code, c.display`,
    )
    .all() as { code: string; display: string }[];
  rxDb.close();
  const rxMap = new Map<bigint, Entry>();
  for (const r of rxRows) {
    if (!/^[1-9][0-9]*$/.test(r.code)) continue;
    const key = BigInt(r.code);
    if (!rxMap.has(key)) rxMap.set(key, { code: r.code, key, display: r.display });
  }
  const rxEntries = [...rxMap.values()].sort((a, b) => (a.key! < b.key! ? -1 : a.key! > b.key! ? 1 : 0));

  // 4. ICD-10-CM 2026
  const icdPath = findFirstExisting([join(cfg.supportDir, "CodeSystem-icd-10-cm.json")], "ICD-10-CM CodeSystem JSON");
  const icdEntries = sortUtf8(extractCodeSystemJson(icdPath));

  // 5. WHO ATC
  const atcPath = findFirstExisting(
    [
      cfg.stateDir ? join(cfg.stateDir, "CodeSystem-atc-2025.json") : "",
      join(cfg.supportDir, "CodeSystem-atc.json"),
    ],
    "WHO ATC CodeSystem JSON",
  );
  const atcEntries = sortUtf8(extractCodeSystemJson(atcPath));

  // 6. EDQM
  const edqmPath = findFirstExisting([join(cfg.supportDir, "CodeSystem-edqm.json")], "EDQM CodeSystem JSON");
  const edqmEntries = sortUtf8(extractCodeSystemJson(edqmPath));

  // 7. UCUM Common (merge STU3 + R4/THO ucum-common for maximum coverage)
  const ucumMap = new Map<string, string>();
  const ucumCandidates = [
    cfg.stateDir ? join(cfg.stateDir, "ucum-common-stu3.json") : "",
    join(cfg.txDir, "hl7.terminology#7.5.0", "package", "ValueSet-ucum-common.json"),
    join(cfg.txDir, "hl7.fhir.r4.core#4.0.1", "package", "ValueSet-ucum-common.json"),
  ].filter((p) => p && existsSync(p));
  if (ucumCandidates.length === 0) {
    throw new Error("Could not find UCUM common ValueSet JSON in --state-dir or --tx-dir.");
  }
  for (const p of ucumCandidates) {
    for (const e of extractCodeSystemJson(p)) {
      if (!ucumMap.has(e.code)) ucumMap.set(e.code, e.display);
    }
  }
  const ucumEntries = sortUtf8([...ucumMap.entries()].map(([code, display]) => ({ code, display })));

  // 8. CVX
  const cvxPath = findFirstExisting([join(cfg.supportDir, "CodeSystem-cvx.json")], "CVX CodeSystem JSON");
  const cvxEntries = sortUtf8(extractCodeSystemJson(cvxPath));

  // 9. HCPCS
  const hcpcsPath = findFirstExisting([join(cfg.supportDir, "CodeSystem-hcpcs.json")], "HCPCS CodeSystem JSON");
  const hcpcsEntries = sortUtf8(extractCodeSystemJson(hcpcsPath));

  // 10. HL7 IPS Absent/Unknown
  const absentEntries = sortUtf8([...IPS_ABSENT_UNKNOWN]);

  return [
    { tableId: TABLE_SNOMED, name: "SNOMED CT US", codecKind: CODEC_SNOMED_VERHOEFF, entries: sctEntries },
    { tableId: TABLE_LOINC, name: "LOINC 2.83", codecKind: CODEC_LOINC_LUHN, entries: loincEntries },
    { tableId: TABLE_RXNORM, name: "RxNorm 2026", codecKind: CODEC_NUMERIC_DELTA, entries: rxEntries },
    { tableId: TABLE_ICD10CM, name: "ICD-10-CM 2026", codecKind: CODEC_FRONT_CODED_UTF8, entries: icdEntries },
    { tableId: TABLE_ATC, name: "WHO ATC", codecKind: CODEC_FRONT_CODED_UTF8, entries: atcEntries },
    { tableId: TABLE_EDQM, name: "EDQM", codecKind: CODEC_FRONT_CODED_UTF8, entries: edqmEntries },
    { tableId: TABLE_UCUM, name: "UCUM Common", codecKind: CODEC_FRONT_CODED_UTF8, entries: ucumEntries },
    { tableId: TABLE_CVX, name: "CVX", codecKind: CODEC_FRONT_CODED_UTF8, entries: cvxEntries },
    { tableId: TABLE_HCPCS, name: "HCPCS 2025", codecKind: CODEC_FRONT_CODED_UTF8, entries: hcpcsEntries },
    { tableId: TABLE_IPS_ABSENT, name: "IPS Absent/Unknown", codecKind: CODEC_FRONT_CODED_UTF8, entries: absentEntries },
  ];
}

function compareUtf8Bytes(a: string, b: string): number {
  const ba = Buffer.from(a, "utf8");
  const bb = Buffer.from(b, "utf8");
  return Buffer.compare(ba, bb);
}

function sortUtf8(entries: Entry[]): Entry[] {
  return entries.sort((a, b) => compareUtf8Bytes(a.code, b.code));
}

// ---------------------------------------------------------------------------
// Deterministic Per-Table 32 KiB Clinical DEFLATE Dictionary Trainer
// ---------------------------------------------------------------------------

function buildDictionaryForEntries(entries: Entry[], maxBytes = 32_768): Buffer {
  const phraseCounts = new Map<string, number>();
  const bump = (s: string, w: number) => {
    if (s.length < 3 || s.length > 48) return;
    phraseCounts.set(s, (phraseCounts.get(s) ?? 0) + w);
  };

  const step = Math.max(1, Math.floor(entries.length / 40_000));
  for (let i = 0; i < entries.length; i += step) {
    const d = entries[i]!.display;
    const parts = d.split(/(?=[ ,(\/:-])/);
    for (let j = 0; j < parts.length; j++) {
      const p1 = parts[j]!;
      if (p1.length >= 3) bump(p1, step);
      if (j + 1 < parts.length) {
        const bi = p1 + parts[j + 1]!;
        bump(bi, step);
        if (j + 2 < parts.length) {
          const tri = bi + parts[j + 2]!;
          bump(tri, step);
        }
      }
    }
    // Include NUL-prefixed start phrase too so dictionary matches right across display boundaries!
    const sp = d.indexOf(" ", 6);
    if (sp > 3 && sp < 36) bump("\0" + d.slice(0, sp), step);
  }

  const ranked = [...phraseCounts.entries()]
    .map(([s, c]) => ({ s, score: c * (s.length - 2) }))
    .filter((x) => x.score > 40)
    .sort((a, b) => b.score - a.score || cmpAscii(a.s, b.s));

  const chosen: Buffer[] = [];
  let total = 0;
  for (const item of ranked) {
    if (total >= maxBytes) break;
    const b = Buffer.from(item.s, "utf8");
    if (total + b.length > maxBytes) continue;
    chosen.push(b);
    total += b.length;
  }
  chosen.reverse();
  return Buffer.concat(chosen);
}

// ---------------------------------------------------------------------------
// Binary Serialization Helpers
// ---------------------------------------------------------------------------

function pushUleb(out: number[], v: bigint): void {
  let x = v;
  while (true) {
    let b = Number(x & 0x7fn);
    x >>= 7n;
    if (x !== 0n) b |= 0x80;
    out.push(b);
    if (x === 0n) break;
  }
}

function encodeBlock(codecKind: number, entries: Entry[]): Buffer {
  const bytes: number[] = [];
  bytes.push(entries.length & 0xff, (entries.length >> 8) & 0xff);

  if (codecKind === CODEC_FRONT_CODED_UTF8) {
    let prev = Buffer.alloc(0);
    for (let i = 0; i < entries.length; i++) {
      const cur = Buffer.from(entries[i]!.code, "utf8");
      let shared = 0;
      const maxShared = Math.min(prev.length, cur.length, 255);
      while (shared < maxShared && prev[shared] === cur[shared]) shared++;
      const suff = cur.subarray(shared);
      if (suff.length > 255) throw new Error(`Code suffix too long: ${entries[i]!.code}`);
      bytes.push(shared, suff.length);
      for (const b of suff) bytes.push(b);
      prev = cur;
    }
  } else {
    let prevKey = entries[0]!.key!;
    for (let i = 1; i < entries.length; i++) {
      const k = entries[i]!.key!;
      if (k <= prevKey) {
        throw new Error(`Non-strictly increasing numeric key at idx ${i}: ${k} <= ${prevKey}`);
      }
      pushUleb(bytes, k - prevKey);
      prevKey = k;
    }
  }

  for (const e of entries) {
    const db = Buffer.from(e.display, "utf8");
    for (const b of db) {
      if (b === 0) throw new Error(`NUL byte in display for ${e.code}`);
      bytes.push(b);
    }
    bytes.push(0);
  }

  return Buffer.from(bytes);
}

interface CompiledTable {
  tableId: number;
  name: string;
  codecKind: number;
  blockSize: number;
  conceptCount: number;
  blockCount: number;
  blockOffsetsBuf: Buffer;
  blockDataBuf: Buffer;
  firstCodesBuf: Buffer;
  dictBuf: Buffer;
  maxRawBlockBytes: number;
}

function compileTable(table: TableInput, blockSize: number, sharedDict: Buffer): CompiledTable {
  const useOwnDict = table.entries.length >= 10_000;
  const dict = useOwnDict ? buildDictionaryForEntries(table.entries, 32_768) : sharedDict;
  const blockCount = Math.ceil(table.entries.length / blockSize);
  const compBlocks: Buffer[] = [];
  const blockOffsets = Buffer.alloc((blockCount + 1) * 4);
  let compOff = 0;
  let maxRawBlockBytes = 0;

  const firstKeys: bigint[] = [];
  const firstStrs: Buffer[] = [];

  for (let b = 0; b < blockCount; b++) {
    const slice = table.entries.slice(b * blockSize, (b + 1) * blockSize);
    if (table.codecKind === CODEC_FRONT_CODED_UTF8) {
      firstStrs.push(Buffer.from(slice[0]!.code, "utf8"));
    } else {
      firstKeys.push(slice[0]!.key!);
    }

    const raw = encodeBlock(table.codecKind, slice);
    if (raw.length > maxRawBlockBytes) maxRawBlockBytes = raw.length;
    if (raw.length > 65_536) {
      throw new Error(
        `Uncompressed block ${b} of ${table.name} is ${raw.length} bytes (> 65536 scratch limit)! Reduce --block-size.`,
      );
    }
    const comp = deflateRawSync(raw, { level: 9, dictionary: dict });
    blockOffsets.writeUInt32LE(compOff, b * 4);
    compBlocks.push(comp);
    compOff += comp.length;
  }
  blockOffsets.writeUInt32LE(compOff, blockCount * 4);

  let firstCodesBuf: Buffer;
  if (table.codecKind === CODEC_FRONT_CODED_UTF8) {
    const offs = Buffer.alloc((blockCount + 1) * 4);
    let sOff = 0;
    for (let i = 0; i < firstStrs.length; i++) {
      offs.writeUInt32LE(sOff, i * 4);
      sOff += firstStrs[i]!.length;
    }
    offs.writeUInt32LE(sOff, blockCount * 4);
    firstCodesBuf = Buffer.concat([offs, ...firstStrs]);
  } else {
    firstCodesBuf = Buffer.alloc(blockCount * 8);
    for (let i = 0; i < firstKeys.length; i++) {
      firstCodesBuf.writeBigUInt64LE(firstKeys[i]!, i * 8);
    }
  }

  return {
    tableId: table.tableId,
    name: table.name,
    codecKind: table.codecKind,
    blockSize,
    conceptCount: table.entries.length,
    blockCount,
    blockOffsetsBuf: blockOffsets,
    blockDataBuf: Buffer.concat(compBlocks),
    firstCodesBuf,
    dictBuf: useOwnDict ? dict : Buffer.alloc(0),
    maxRawBlockBytes,
  };
}

function assembleTpk1(tables: CompiledTable[], sharedDict: Buffer): Buffer {
  const headerSize = 16;
  const dirSize = tables.length * 36;
  let cursor = headerSize + dirSize;

  const dictOff = sharedDict.length > 0 ? cursor : 0;
  cursor += sharedDict.length;

  const chunks: Buffer[] = [];
  const header = Buffer.alloc(headerSize);
  header.write("TPK1", 0, 4, "ascii");
  header.writeUInt8(1, 4); // version 1
  header.writeUInt8(0, 5); // compression 0 = raw DEFLATE + dictionary
  header.writeUInt16LE(tables.length, 6);
  header.writeUInt32LE(dictOff, 8);
  header.writeUInt32LE(sharedDict.length, 12);

  const dir = Buffer.alloc(dirSize);
  chunks.push(header, dir);
  if (sharedDict.length > 0) chunks.push(sharedDict);

  for (let i = 0; i < tables.length; i++) {
    const t = tables[i]!;
    const pad0 = (4 - (cursor % 4)) % 4;
    if (pad0 > 0) {
      chunks.push(Buffer.alloc(pad0));
      cursor += pad0;
    }
    const tDictOff = t.dictBuf.length > 0 ? cursor : 0;
    if (t.dictBuf.length > 0) {
      chunks.push(t.dictBuf);
      cursor += t.dictBuf.length;
    }

    const pad1 = (4 - (cursor % 4)) % 4;
    if (pad1 > 0) {
      chunks.push(Buffer.alloc(pad1));
      cursor += pad1;
    }
    const firstCodesOff = cursor;
    chunks.push(t.firstCodesBuf);
    cursor += t.firstCodesBuf.length;

    const pad2 = (4 - (cursor % 4)) % 4;
    if (pad2 > 0) {
      chunks.push(Buffer.alloc(pad2));
      cursor += pad2;
    }
    const blockOffsetsOff = cursor;
    chunks.push(t.blockOffsetsBuf);
    cursor += t.blockOffsetsBuf.length;

    const blockDataOff = cursor;
    chunks.push(t.blockDataBuf);
    cursor += t.blockDataBuf.length;

    const off = i * 36;
    dir.writeUInt8(t.tableId, off);
    dir.writeUInt8(t.codecKind, off + 1);
    dir.writeUInt16LE(t.blockSize, off + 2);
    dir.writeUInt32LE(t.conceptCount, off + 4);
    dir.writeUInt32LE(t.blockCount, off + 8);
    dir.writeUInt32LE(blockOffsetsOff, off + 12);
    dir.writeUInt32LE(blockDataOff, off + 16);
    dir.writeUInt32LE(firstCodesOff, off + 20);
    dir.writeUInt32LE(t.firstCodesBuf.length, off + 24);
    dir.writeUInt32LE(tDictOff, off + 28);
    dir.writeUInt32LE(t.dictBuf.length, off + 32);
  }

  return Buffer.concat(chunks);
}

// ---------------------------------------------------------------------------
// Self-Verification Reader (lossless check across all 10 terminologies)
// ---------------------------------------------------------------------------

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

function verifyPack(tpk: Buffer, tables: TableInput[]): void {
  if (tpk.subarray(0, 4).toString("ascii") !== "TPK1") throw new Error("Bad TPK1 magic");
  const tableCount = tpk.readUInt16LE(6);
  const dictOff = tpk.readUInt32LE(8);
  const dictLen = tpk.readUInt32LE(12);
  const sharedDict = dictLen > 0 ? tpk.subarray(dictOff, dictOff + dictLen) : Buffer.alloc(0);

  let checked = 0;
  for (let slot = 0; slot < tableCount; slot++) {
    const off = 16 + slot * 36;
    const tableId = tpk.readUInt8(off);
    const codecKind = tpk.readUInt8(off + 1);
    const blockSize = tpk.readUInt16LE(off + 2);
    const conceptCount = tpk.readUInt32LE(off + 4);
    const blockOffsetsOff = tpk.readUInt32LE(off + 12);
    const blockDataOff = tpk.readUInt32LE(off + 16);
    const firstCodesOff = tpk.readUInt32LE(off + 20);
    const tDictOff = tpk.readUInt32LE(off + 28);
    const tDictLen = tpk.readUInt32LE(off + 32);
    const dict = tDictLen > 0 ? tpk.subarray(tDictOff, tDictOff + tDictLen) : sharedDict;

    const srcTable = tables.find((t) => t.tableId === tableId)!;
    if (conceptCount !== srcTable.entries.length) {
      throw new Error(`Count mismatch for ${srcTable.name}`);
    }

    const sampleOrds = new Set<number>([0, conceptCount - 1]);
    const nSamples = Math.min(50, conceptCount);
    for (let k = 0; k < nSamples; k++) {
      sampleOrds.add(Math.floor(((k + 0.5) * conceptCount) / nSamples));
    }

    for (const ord of sampleOrds) {
      const blk = Math.floor(ord / blockSize);
      const local = ord % blockSize;
      const c0 = tpk.readUInt32LE(blockOffsetsOff + blk * 4);
      const c1 = tpk.readUInt32LE(blockOffsetsOff + (blk + 1) * 4);
      const raw = inflateRawSync(tpk.subarray(blockDataOff + c0, blockDataOff + c1), { dictionary: dict });
      const entryCount = raw.readUInt16LE(0);
      const st = { pos: 2 };
      let gotCode = "";

      if (codecKind === CODEC_FRONT_CODED_UTF8) {
        let cur = Buffer.alloc(0);
        for (let i = 0; i < entryCount; i++) {
          const shared = raw[st.pos++]!;
          const suff = raw[st.pos++]!;
          const next = Buffer.concat([cur.subarray(0, shared), raw.subarray(st.pos, st.pos + suff)]);
          st.pos += suff;
          cur = next;
          if (i === local) gotCode = cur.toString("utf8");
        }
      } else {
        let curKey = tpk.readBigUInt64LE(firstCodesOff + blk * 8);
        let foundKey = curKey;
        for (let i = 0; i < entryCount; i++) {
          if (i > 0) curKey += readUlebBuf(raw, st);
          if (i === local) foundKey = curKey;
        }
        if (codecKind === CODEC_SNOMED_VERHOEFF) gotCode = snomedKeyToCode(foundKey);
        else if (codecKind === CODEC_LOINC_LUHN) gotCode = loincKeyToCode(foundKey);
        else gotCode = foundKey.toString();
      }

      let gotDisp = "";
      for (let i = 0; i < entryCount; i++) {
        const end = raw.indexOf(0, st.pos);
        if (end === -1) throw new Error(`Missing NUL terminator in ${srcTable.name}`);
        if (i === local) gotDisp = raw.subarray(st.pos, end).toString("utf8");
        st.pos = end + 1;
      }

      const expected = srcTable.entries[ord]!;
      if (gotCode !== expected.code || gotDisp !== expected.display) {
        throw new Error(
          `Verification failed in ${srcTable.name} ord=${ord}: got (${gotCode}, ${gotDisp}) vs expected (${expected.code}, ${expected.display})`,
        );
      }
      checked++;
    }
  }
  console.log(`✓ Verified ${checked} round-trip lookups across all ${tableCount} tables (100% exact).`);
}

// ---------------------------------------------------------------------------
// Minimal Canonical NDJSON Export & Loader (reproducible, human-inspectable)
// ---------------------------------------------------------------------------

const TABLE_NAMES: Record<number, string> = {
  [TABLE_SNOMED]: "SNOMED CT",
  [TABLE_LOINC]: "LOINC",
  [TABLE_RXNORM]: "RxNorm",
  [TABLE_ICD10CM]: "ICD-10-CM",
  [TABLE_ATC]: "WHO ATC",
  [TABLE_EDQM]: "EDQM",
  [TABLE_UCUM]: "UCUM",
  [TABLE_CVX]: "CVX",
  [TABLE_HCPCS]: "HCPCS",
  [TABLE_IPS_ABSENT]: "IPS-Absent",
};

function decodeTpk1ToTables(tpk: Buffer): { blockSize: number; tables: TableInput[] } {
  if (tpk.subarray(0, 4).toString("ascii") !== "TPK1") throw new Error("Bad TPK1 magic");
  const tableCount = tpk.readUInt16LE(6);
  const dictOff = tpk.readUInt32LE(8);
  const dictLen = tpk.readUInt32LE(12);
  const sharedDict = dictLen > 0 ? tpk.subarray(dictOff, dictOff + dictLen) : Buffer.alloc(0);

  let blockSize = 384;
  const tables: TableInput[] = [];

  for (let slot = 0; slot < tableCount; slot++) {
    const off = 16 + slot * 36;
    const tableId = tpk.readUInt8(off);
    const codecKind = tpk.readUInt8(off + 1);
    const tBlockSize = tpk.readUInt16LE(off + 2);
    const conceptCount = tpk.readUInt32LE(off + 4);
    const blockCount = tpk.readUInt32LE(off + 8);
    const blockOffsetsOff = tpk.readUInt32LE(off + 12);
    const blockDataOff = tpk.readUInt32LE(off + 16);
    const firstCodesOff = tpk.readUInt32LE(off + 20);
    const tDictOff = tpk.readUInt32LE(off + 28);
    const tDictLen = tpk.readUInt32LE(off + 32);
    const dict = tDictLen > 0 ? tpk.subarray(tDictOff, tDictOff + tDictLen) : sharedDict;
    if (slot === 0) blockSize = tBlockSize;

    const entries: Entry[] = [];
    for (let blk = 0; blk < blockCount; blk++) {
      const c0 = tpk.readUInt32LE(blockOffsetsOff + blk * 4);
      const c1 = tpk.readUInt32LE(blockOffsetsOff + (blk + 1) * 4);
      const raw = inflateRawSync(tpk.subarray(blockDataOff + c0, blockDataOff + c1), { dictionary: dict });
      const entryCount = raw.readUInt16LE(0);
      const st = { pos: 2 };
      const codes: string[] = [];

      if (codecKind === CODEC_FRONT_CODED_UTF8) {
        let cur = Buffer.alloc(0);
        for (let i = 0; i < entryCount; i++) {
          const shared = raw[st.pos++]!;
          const suff = raw[st.pos++]!;
          const next = Buffer.concat([cur.subarray(0, shared), raw.subarray(st.pos, st.pos + suff)]);
          st.pos += suff;
          cur = next;
          codes.push(cur.toString("utf8"));
        }
      } else {
        let curKey = tpk.readBigUInt64LE(firstCodesOff + blk * 8);
        for (let i = 0; i < entryCount; i++) {
          if (i > 0) curKey += readUlebBuf(raw, st);
          if (codecKind === CODEC_SNOMED_VERHOEFF) codes.push(snomedKeyToCode(curKey));
          else if (codecKind === CODEC_LOINC_LUHN) codes.push(loincKeyToCode(curKey));
          else codes.push(curKey.toString());
        }
      }

      for (let i = 0; i < entryCount; i++) {
        const end = raw.indexOf(0, st.pos);
        if (end === -1) throw new Error(`Missing NUL terminator in table ${tableId}`);
        entries.push({ code: codes[i]!, display: raw.subarray(st.pos, end).toString("utf8") });
        st.pos = end + 1;
      }
    }
    if (entries.length !== conceptCount) {
      throw new Error(`Table ${tableId}: expected ${conceptCount} entries, decoded ${entries.length}`);
    }
    tables.push({
      tableId,
      name: TABLE_NAMES[tableId] ?? `Table-${tableId}`,
      codecKind,
      entries,
    });
  }
  return { blockSize, tables };
}

function exportTpk1ToNdjson(tpkPath: string, outNdjsonPath: string): void {
  const tpk = readFileSync(tpkPath);
  const { blockSize, tables } = decodeTpk1ToTables(tpk);
  const lines: string[] = [
    JSON.stringify({
      format: "shc2-reference-tables-v1",
      blockSize,
      tables: tables.map((t) => ({
        id: t.tableId,
        name: t.name,
        codecKind: t.codecKind,
        count: t.entries.length,
      })),
    }),
  ];
  for (const t of tables) {
    for (const e of t.entries) {
      lines.push(JSON.stringify([t.tableId, e.code, e.display]));
    }
  }
  mkdirSync(dirname(outNdjsonPath), { recursive: true });
  writeFileSync(outNdjsonPath, lines.join("\n") + "\n");
  const total = tables.reduce((s, t) => s + t.entries.length, 0);
  console.log(`Exported ${total.toLocaleString()} entries across ${tables.length} tables to ${outNdjsonPath}`);
}

function loadTablesFromNdjson(ndjsonPath: string): { blockSize: number; tables: TableInput[] } {
  const raw = readFileSync(ndjsonPath, "utf8");
  const lines = raw.split("\n");
  const headerLine = lines[0]?.trim();
  if (!headerLine) throw new Error(`Empty NDJSON file: ${ndjsonPath}`);
  const header = JSON.parse(headerLine) as {
    format: string;
    blockSize: number;
    tables: { id: number; name: string; codecKind: number; count?: number }[];
  };
  if (header.format !== "shc2-reference-tables-v1") {
    throw new Error(`Unsupported reference tables format: ${header.format}`);
  }
  const byId = new Map<number, TableInput>();
  for (const meta of header.tables) {
    byId.set(meta.id, { tableId: meta.id, name: meta.name, codecKind: meta.codecKind, entries: [] });
  }
  for (let i = 1; i < lines.length; i++) {
    const line = lines[i]?.trim();
    if (!line) continue;
    const [tableId, code, display] = JSON.parse(line) as [number, string, string];
    const t = byId.get(tableId);
    if (!t) throw new Error(`Line ${i + 1}: unknown tableId ${tableId}`);
    let key: bigint | undefined;
    if (t.codecKind === CODEC_SNOMED_VERHOEFF) key = snomedCodeToKey(code);
    else if (t.codecKind === CODEC_LOINC_LUHN) key = loincCodeToKey(code);
    else if (t.codecKind === CODEC_NUMERIC_DELTA) key = BigInt(code);
    t.entries.push(key !== undefined ? { code, key, display } : { code, display });
  }
  const tables = [...byId.values()].sort((a, b) => a.tableId - b.tableId);
  for (const t of tables) {
    if (t.codecKind === CODEC_FRONT_CODED_UTF8) {
      t.entries.sort((a, b) => Buffer.compare(Buffer.from(a.code, "utf8"), Buffer.from(b.code, "utf8")));
    } else {
      t.entries.sort((a, b) => (a.key! < b.key! ? -1 : a.key! > b.key! ? 1 : 0));
    }
  }
  return { blockSize: header.blockSize || 384, tables };
}

// ---------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------

function main(): void {
  const t0 = performance.now();
  const cfg = parseArgs(process.argv.slice(2));
  if (cfg.exportJsonPath) {
    exportTpk1ToNdjson(cfg.tpkInPath, cfg.exportJsonPath);
    return;
  }

  let blockSize = cfg.blockSize;
  let tables: TableInput[];
  if (cfg.fromJsonPath) {
    const loaded = loadTablesFromNdjson(cfg.fromJsonPath);
    tables = loaded.tables;
    blockSize = loaded.blockSize;
  } else {
    tables = loadTables(cfg);
  }

  const totalConcepts = tables.reduce((s, t) => s + t.entries.length, 0);
  console.log(`Loaded ${totalConcepts.toLocaleString()} active concepts across ${tables.length} terminologies.`);

  const smallEntries = tables.filter((t) => t.entries.length < 10_000).flatMap((t) => t.entries);
  const sharedDict = buildDictionaryForEntries(smallEntries, 16_384);
  console.log(`Built shared small-table dictionary: ${sharedDict.length.toLocaleString()} bytes.`);

  const compiled: CompiledTable[] = [];
  for (const t of tables) {
    const ct = compileTable(t, blockSize, sharedDict);
    compiled.push(ct);
    const tblBytes = ct.blockDataBuf.length + ct.blockOffsetsBuf.length + ct.firstCodesBuf.length + ct.dictBuf.length;
    console.log(
      `  [${t.tableId}] ${t.name.padEnd(20)} ${t.entries.length.toLocaleString().padStart(9)} concepts | ` +
        `${ct.blockCount.toString().padStart(5)} blocks | ` +
        `${(tblBytes / 1024).toFixed(1).padStart(8)} KiB | ` +
        `${(tblBytes / t.entries.length).toFixed(2)} B/concept | ` +
        `maxRawBlk=${ct.maxRawBlockBytes} B`,
    );
  }

  const tpk = assembleTpk1(compiled, sharedDict);
  mkdirSync(dirname(cfg.outPath), { recursive: true });
  writeFileSync(cfg.outPath, tpk);

  verifyPack(tpk, tables);

  const elapsed = ((performance.now() - t0) / 1000).toFixed(2);
  console.log(
    `\nWrote ${cfg.outPath}: ${tpk.length.toLocaleString()} bytes (${(tpk.length / (1024 * 1024)).toFixed(2)} MiB) ` +
      `for ${totalConcepts.toLocaleString()} concepts (${(tpk.length / totalConcepts).toFixed(2)} B/concept) in ${elapsed}s.`,
  );
}

main();
