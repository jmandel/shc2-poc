#!/usr/bin/env bun
/**
 * Deterministic Pure-Spec HL7 Core + THO 7.5.0 Pack Compiler & Shared `TPK2` Format
 * =================================================================================
 *
 * Defines the unified `TPK2` binary terminology pack format shared across ALL THREE tiers:
 *   - Tier 1: `crates/shc2-fhir-engine/assets/tho-7.5.0.tpk.br` (official R4 Core + THO 7.5.0)
 *   - Tier 2: `crates/shc2-fhir-engine/assets/packs/pack-*.tpk.br` (complete published standards)
 *   - Tier 3: ~3 KiB Domain Pocket Card packs (IG-local codes & extension URLs)
 *
 * Strictly Zero-Overfit (Tier 1):
 *   Reads ONLY official `hl7.fhir.r4.core#4.0.1/package/` and `hl7.terminology#7.5.0/package/`
 *   CodeSystem & ValueSet resources (ZERO IG packages, ZERO US Core, ZERO example resources).
 *
 * ============================================================================
 * BINARY FORMAT SPECIFICATION: `TPK2` v2 (Little-Endian, Unsigned LEB128)
 * ============================================================================
 *
 * On disk / embedded in WASM, packs are Brotli-11 compressed (`*.tpk.br`).
 * After single-shot Brotli decompression, the uncompressed `TPK2` byte slice supports:
 *   - O(log S) `system_uri -> system_id` via `uri_sorted_order` (zero HashMap needed!)
 *   - O(log B) + <= block_size scan `(system_id, code) -> (global_ordinal, pt, fsn?)`
 *   - O(log S) + O(1) block jump + <= block_size scan `global_ordinal -> (system_id, uri, code, pt, fsn?)`
 *   - Dual `PT + HL7-FSN` lossless display hydration (with suffix-share encoding when `fsn = pt + suffix`)
 *
 * All string ordering for binary search uses exact raw UTF-8 byte order (`&[u8]::cmp` in Rust).
 *
 * Header (24 bytes, offsets 0..24):
 *   [0..4]   magic              : [u8; 4] = b"TPK2" (0x54 0x50 0x4B 0x32)
 *   [4]      format_version     : u8      = 2
 *   [5]      flags              : u8      bitmask:
 *                                   bit 0 (0x01): has_dual_fsn (at least one concept carries an FSN)
 *                                   bit 1 (0x02): has_priority_order (systems ordered by priority tier)
 *                                   bits 2..7:    reserved (0)
 *   [6..8]   block_size         : u16le   concepts per block (default 128; last block may have fewer)
 *   [8..12]  system_count       : u32le   number of CodeSystems S
 *   [12..16] total_concepts     : u32le   total concepts N across all systems
 *   [16..20] systems_dir_off    : u32le   byte offset to System Directory (S * 28 bytes)
 *   [20..24] uri_order_off      : u32le   byte offset to URI-sorted system_id table (S * 4 bytes)
 *
 * Metadata & URI String Blob (starting at offset 24, ending at `systems_dir_off`):
 *   pack_name    : str (`uvar len` + UTF-8 bytes, e.g. "tho-7.5.0")
 *   pack_version : str (`uvar len` + UTF-8 bytes, e.g. "7.5.0")
 *   uri_blob     : concatenated raw UTF-8 bytes of all S system URIs (referenced by `uri_off`, `uri_len`)
 *
 * System Directory (at `systems_dir_off`, fixed 28 bytes per entry, indexed by `system_id` in 0..S):
 *   [0..4]   uri_off            : u32le   absolute byte offset of system URI UTF-8 bytes
 *   [4..6]   uri_len            : u16le   byte length of system URI
 *   [6..8]   sys_flags          : u16le   bit 0 (0x01) = system contains at least one dual FSN
 *   [8..12]  base_ordinal       : u32le   starting global ordinal (strictly increasing across 0..S)
 *   [12..16] concept_count      : u32le   number of concepts C in this system (codes strictly UTF-8 sorted)
 *   [16..20] block_count        : u32le   B = ceil(C / block_size)
 *   [20..24] block_offsets_off  : u32le   absolute offset to `[u32le; B + 1]` relative offsets into block_data
 *   [24..28] block_data_off     : u32le   absolute offset to concatenated block bytes for this system
 *
 * URI-Sorted System Index (at `uri_order_off`, `S * 4` bytes):
 *   `[u32le; S]` containing `system_id`s sorted by their system URI in exact UTF-8 byte order.
 *   Enables O(log S) binary search from `system_uri -> system_id` with zero allocation.
 *
 * Per-System Block Offsets & Block Data (after `uri_order_off`):
 *   For each system `s in 0..S`:
 *     block_offsets : `[u32le; B + 1]` where block `b` spans
 *                     `[block_data_off + block_offsets[b] .. block_data_off + block_offsets[b + 1])`.
 *     block `b` (containing `n = min(block_size, C - b * block_size)` entries):
 *       1. `n` front-coded UTF-8 codes (strictly sorted in UTF-8 byte order):
 *            shared_prefix : u8     (ALWAYS 0 for entry 0 so first_code is O(1) readable at block start!)
 *            suffix_len    : uvar
 *            suffix        : [u8; suffix_len]
 *       2. `n` display records (immediately following the `n` codes):
 *            disp_flags    : u8:
 *              0x00 = no display (`pt = ""`, `fsn = None`)
 *              0x01 = PT only (`str pt`)
 *              0x02 = PT + full FSN (`str pt`, `str fsn`)
 *              0x03 = PT + suffix FSN (`str pt`, `str suffix`, where `fsn = pt + suffix`)
 *
 * Usage:
 *   bun tools/gen-tho-pack.ts [--fhir-cache <dir>] [--out <path>] [--block-size 128]
 */

import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import { resolveFhirCacheDir } from "./gen-fhir-schema.ts";

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

export const TPK2_MAGIC = "TPK2";
export const TPK2_FORMAT_VERSION = 2;
export const TPK2_DEFAULT_BLOCK_SIZE = 128;

export const TPK2_FLAG_HAS_DUAL_FSN = 0x01;
export const TPK2_FLAG_HAS_PRIORITY_ORDER = 0x02;

export const TPK2_SYS_FLAG_HAS_FSN = 0x01;

export const TPK2_DISP_NONE = 0x00;
export const TPK2_DISP_PT_ONLY = 0x01;
export const TPK2_DISP_PT_AND_FULL_FSN = 0x02;
export const TPK2_DISP_PT_AND_SUFFIX_FSN = 0x03;

const HEADER_SIZE = 24;
const SYS_DIR_ENTRY_SIZE = 28;

const UTF8_ENC = new TextEncoder();
const UTF8_DEC = new TextDecoder("utf-8", { fatal: true });

// ---------------------------------------------------------------------------
// Public Types
// ---------------------------------------------------------------------------

export interface Tpk2ConceptInput {
  code: string;
  pt: string;
  fsn?: string;
}

export interface Tpk2SystemInput {
  system: string;
  concepts: Tpk2ConceptInput[];
}

export interface Tpk2BuildOptions {
  packName: string;
  packVersion: string;
  systems: Tpk2SystemInput[];
  blockSize?: number;
  hasPriorityOrder?: boolean;
}

export interface Tpk2SystemMeta {
  systemId: number;
  uri: string;
  uriOff: number;
  uriLen: number;
  sysFlags: number;
  baseOrdinal: number;
  conceptCount: number;
  blockCount: number;
  blockOffsetsOff: number;
  blockDataOff: number;
}

export interface Tpk2DecodedConcept {
  ordinal: number;
  systemId: number;
  system: string;
  code: string;
  pt: string;
  fsn?: string;
}

export interface GenThoPackResult {
  brPath: string;
  rawBytes: number;
  br11Bytes: number;
  systemCount: number;
  conceptCount: number;
  dualFsnCount: number;
  r4VsR5FileDelta: { same: number; added: number; removed: number } | null;
}

// ---------------------------------------------------------------------------
// Exact UTF-8 Byte Comparison (matches Rust `&[u8]::cmp`)
// ---------------------------------------------------------------------------

export function cmpUtf8Bytes(a: Uint8Array, b: Uint8Array): number {
  const minLen = Math.min(a.length, b.length);
  for (let i = 0; i < minLen; i++) {
    const diff = a[i]! - b[i]!;
    if (diff !== 0) return diff;
  }
  return a.length - b.length;
}

export function cmpUtf8Str(a: string, b: string): number {
  return cmpUtf8Bytes(UTF8_ENC.encode(a), UTF8_ENC.encode(b));
}

function isSnomedFsnShape(s: string): boolean {
  return /\s\([a-z][a-z0-9 /,-]*\)$/.test(s);
}

/**
 * Merge two display strings for the same `(system, code)` into canonical `{ pt, fsn? }`.
 * When one is a SNOMED-style FSN `"Term (semantic tag)"` and the other is the PT `"Term"`,
 * places PT in `pt` and FSN in `fsn`!
 */
export function mergeDualDisplays(
  existingPt: string,
  existingFsn: string | undefined,
  incoming: string,
  preferIncomingAsPt = false,
): { pt: string; fsn?: string } {
  const clean = incoming.trim();
  if (!clean) return { pt: existingPt, fsn: existingFsn };
  if (!existingPt) return { pt: clean, fsn: existingFsn };
  if (clean === existingPt || clean === existingFsn) return { pt: existingPt, fsn: existingFsn };

  if (preferIncomingAsPt) {
    return { pt: clean, fsn: existingFsn ?? existingPt };
  }

  // If existing looks like an FSN and incoming does not (e.g. shorter PT), promote incoming to PT!
  if (!existingFsn && isSnomedFsnShape(existingPt) && !isSnomedFsnShape(clean)) {
    return { pt: clean, fsn: existingPt };
  }

  if (!existingFsn) {
    return { pt: existingPt, fsn: clean };
  }
  return { pt: existingPt, fsn: existingFsn };
}

// ---------------------------------------------------------------------------
// Growable Binary Writer
// ---------------------------------------------------------------------------

class BinWriter {
  private buf: Uint8Array;
  len = 0;

  constructor(initial = 65536) {
    this.buf = new Uint8Array(initial);
  }

  private ensure(extra: number): void {
    if (this.len + extra <= this.buf.length) return;
    let next = this.buf.length * 2;
    while (next < this.len + extra) next *= 2;
    const grown = new Uint8Array(next);
    grown.set(this.buf.subarray(0, this.len));
    this.buf = grown;
  }

  writeU8(v: number): void {
    this.ensure(1);
    this.buf[this.len++] = v & 0xff;
  }

  writeU16LE(v: number): void {
    this.ensure(2);
    this.buf[this.len++] = v & 0xff;
    this.buf[this.len++] = (v >>> 8) & 0xff;
  }

  writeU32LE(v: number): void {
    this.ensure(4);
    this.buf[this.len++] = v & 0xff;
    this.buf[this.len++] = (v >>> 8) & 0xff;
    this.buf[this.len++] = (v >>> 16) & 0xff;
    this.buf[this.len++] = (v >>> 24) & 0xff;
  }

  patchU32LE(offset: number, v: number): void {
    this.buf[offset] = v & 0xff;
    this.buf[offset + 1] = (v >>> 8) & 0xff;
    this.buf[offset + 2] = (v >>> 16) & 0xff;
    this.buf[offset + 3] = (v >>> 24) & 0xff;
  }

  writeBytes(b: Uint8Array): void {
    this.ensure(b.length);
    this.buf.set(b, this.len);
    this.len += b.length;
  }

  writeUvar(n: number): void {
    let v = n >>> 0;
    this.ensure(5);
    while (v >= 0x80) {
      this.buf[this.len++] = (v & 0x7f) | 0x80;
      v >>>= 7;
    }
    this.buf[this.len++] = v;
  }

  writeStrBytes(b: Uint8Array): void {
    this.writeUvar(b.length);
    this.writeBytes(b);
  }

  writeStr(s: string): void {
    this.writeStrBytes(UTF8_ENC.encode(s));
  }

  finish(): Uint8Array {
    return this.buf.slice(0, this.len);
  }
}

// ---------------------------------------------------------------------------
// TPK2 Binary Encoder
// ---------------------------------------------------------------------------

export function encodeTpk2(opts: Tpk2BuildOptions): {
  bytes: Uint8Array;
  systemCount: number;
  conceptCount: number;
  dualFsnCount: number;
} {
  const blockSize = opts.blockSize ?? TPK2_DEFAULT_BLOCK_SIZE;
  if (!Number.isInteger(blockSize) || blockSize < 1 || blockSize > 4096) {
    throw new RangeError(`Invalid TPK2 blockSize: ${blockSize}`);
  }

  // Filter out empty systems & sort each system's concepts strictly by UTF-8 byte order (deduped by code)
  interface PreparedSystem {
    uri: string;
    uriBytes: Uint8Array;
    entries: Array<{ codeBytes: Uint8Array; pt: string; fsn?: string }>;
    hasFsn: boolean;
    baseOrdinal: number;
    blockCount: number;
    blockOffsets: number[];
    blockData: Uint8Array;
  }

  const prepared: PreparedSystem[] = [];
  let totalConcepts = 0;
  let totalDualFsn = 0;

  for (const sys of opts.systems) {
    if (sys.concepts.length === 0) continue;
    const dedup = new Map<string, { codeBytes: Uint8Array; pt: string; fsn?: string }>();
    for (const c of sys.concepts) {
      if (!c.code) continue;
      const existing = dedup.get(c.code);
      if (!existing) {
        const cleanFsn = c.fsn && c.fsn !== c.pt ? c.fsn : undefined;
        dedup.set(c.code, {
          codeBytes: UTF8_ENC.encode(c.code),
          pt: c.pt ?? "",
          fsn: cleanFsn,
        });
      } else {
        const m1 = mergeDualDisplays(existing.pt, existing.fsn, c.pt ?? "");
        const m2 = c.fsn ? mergeDualDisplays(m1.pt, m1.fsn, c.fsn) : m1;
        existing.pt = m2.pt;
        existing.fsn = m2.fsn;
      }
    }
    if (dedup.size === 0) continue;

    const entries = [...dedup.values()].sort((a, b) => cmpUtf8Bytes(a.codeBytes, b.codeBytes));
    let hasFsn = false;
    for (const e of entries) {
      if (e.fsn) {
        hasFsn = true;
        totalDualFsn++;
      }
    }

    // Build blocks for this system
    const blockCount = Math.ceil(entries.length / blockSize);
    const blockOffsets: number[] = [0];
    const bw = new BinWriter(Math.max(256, entries.length * 16));

    for (let blk = 0; blk < blockCount; blk++) {
      const start = blk * blockSize;
      const end = Math.min(start + blockSize, entries.length);

      // 1. Front-coded UTF-8 codes (entry 0 ALWAYS has shared_prefix = 0)
      let prevCode: Uint8Array = new Uint8Array(0);
      for (let i = start; i < end; i++) {
        const cur = entries[i]!.codeBytes;
        let shared = 0;
        if (i > start) {
          const maxShared = Math.min(prevCode.length, cur.length, 255);
          while (shared < maxShared && prevCode[shared] === cur[shared]) shared++;
        }
        bw.writeU8(shared);
        bw.writeStrBytes(cur.subarray(shared));
        prevCode = cur;
      }

      // 2. Display records (dual PT + optional FSN with lossless suffix share)
      for (let i = start; i < end; i++) {
        const e = entries[i]!;
        if (!e.pt && !e.fsn) {
          bw.writeU8(TPK2_DISP_NONE);
        } else if (!e.fsn || e.fsn === e.pt) {
          bw.writeU8(TPK2_DISP_PT_ONLY);
          bw.writeStr(e.pt);
        } else if (e.pt.length > 0 && e.fsn.startsWith(e.pt)) {
          bw.writeU8(TPK2_DISP_PT_AND_SUFFIX_FSN);
          bw.writeStr(e.pt);
          bw.writeStr(e.fsn.slice(e.pt.length));
        } else {
          bw.writeU8(TPK2_DISP_PT_AND_FULL_FSN);
          bw.writeStr(e.pt);
          bw.writeStr(e.fsn);
        }
      }

      blockOffsets.push(bw.len);
    }

    prepared.push({
      uri: sys.system,
      uriBytes: UTF8_ENC.encode(sys.system),
      entries,
      hasFsn,
      baseOrdinal: totalConcepts,
      blockCount,
      blockOffsets,
      blockData: bw.finish(),
    });
    totalConcepts += entries.length;
  }

  const systemCount = prepared.length;
  const flags =
    (totalDualFsn > 0 ? TPK2_FLAG_HAS_DUAL_FSN : 0) |
    (opts.hasPriorityOrder ? TPK2_FLAG_HAS_PRIORITY_ORDER : 0);

  // Assemble full TPK2 binary
  const w = new BinWriter(Math.max(4096, totalConcepts * 20));

  // Header (24 bytes)
  w.writeBytes(UTF8_ENC.encode(TPK2_MAGIC));
  w.writeU8(TPK2_FORMAT_VERSION);
  w.writeU8(flags);
  w.writeU16LE(blockSize);
  w.writeU32LE(systemCount);
  w.writeU32LE(totalConcepts);
  const sysDirOffPos = w.len;
  w.writeU32LE(0); // patched below
  const uriOrderOffPos = w.len;
  w.writeU32LE(0); // patched below
  if (w.len !== HEADER_SIZE) throw new Error(`Internal header size mismatch: ${w.len}`);

  // Metadata + URI blob
  w.writeStr(opts.packName);
  w.writeStr(opts.packVersion);

  const uriOffs: number[] = [];
  for (const s of prepared) {
    uriOffs.push(w.len);
    if (s.uriBytes.length > 0xffff) throw new Error(`System URI exceeds 65535 bytes: ${s.uri}`);
    w.writeBytes(s.uriBytes);
  }

  // Reserve System Directory
  const systemsDirOff = w.len;
  w.patchU32LE(sysDirOffPos, systemsDirOff);
  for (let i = 0; i < systemCount * SYS_DIR_ENTRY_SIZE; i++) w.writeU8(0);

  // Write URI-Sorted System Index
  const uriOrderOff = w.len;
  w.patchU32LE(uriOrderOffPos, uriOrderOff);
  const uriSortedIds = prepared
    .map((s, id) => ({ id, uriBytes: s.uriBytes }))
    .sort((a, b) => cmpUtf8Bytes(a.uriBytes, b.uriBytes))
    .map((x) => x.id);
  for (const id of uriSortedIds) w.writeU32LE(id);

  // Write Per-System Block Offsets + Block Data and patch System Directory entries
  for (let id = 0; id < systemCount; id++) {
    const s = prepared[id]!;
    const blockOffsetsOff = w.len;
    for (const bo of s.blockOffsets) w.writeU32LE(bo);
    const blockDataOff = w.len;
    w.writeBytes(s.blockData);

    const entryOff = systemsDirOff + id * SYS_DIR_ENTRY_SIZE;
    w.patchU32LE(entryOff + 0, uriOffs[id]!);
    // Patch u16le uri_len + u16le sys_flags via a single u32le
    const lenAndFlags = (s.uriBytes.length & 0xffff) | ((s.hasFsn ? TPK2_SYS_FLAG_HAS_FSN : 0) << 16);
    w.patchU32LE(entryOff + 4, lenAndFlags >>> 0);
    w.patchU32LE(entryOff + 8, s.baseOrdinal);
    w.patchU32LE(entryOff + 12, s.entries.length);
    w.patchU32LE(entryOff + 16, s.blockCount);
    w.patchU32LE(entryOff + 20, blockOffsetsOff);
    w.patchU32LE(entryOff + 24, blockDataOff);
  }

  return {
    bytes: w.finish(),
    systemCount,
    conceptCount: totalConcepts,
    dualFsnCount: totalDualFsn,
  };
}

// ---------------------------------------------------------------------------
// TPK2 Reference Reader (Zero-HashMap O(log S) / O(log B) Lookup & Decode)
// ---------------------------------------------------------------------------

function readU16LE(buf: Uint8Array, off: number): number {
  return buf[off]! | (buf[off + 1]! << 8);
}

function readU32LE(buf: Uint8Array, off: number): number {
  return (buf[off]! | (buf[off + 1]! << 8) | (buf[off + 2]! << 16) | (buf[off + 3]! << 24)) >>> 0;
}

function readUvarAt(buf: Uint8Array, state: { pos: number }): number {
  let v = 0;
  let shift = 0;
  while (true) {
    const b = buf[state.pos++]!;
    v |= (b & 0x7f) << shift;
    if ((b & 0x80) === 0) return v >>> 0;
    shift += 7;
    if (shift > 35) throw new Error("TPK2 uvar overflow");
  }
}

export class Tpk2Reader {
  readonly formatVersion: number;
  readonly flags: number;
  readonly blockSize: number;
  readonly systemCount: number;
  readonly totalConcepts: number;
  readonly systemsDirOff: number;
  readonly uriOrderOff: number;
  readonly packName: string;
  readonly packVersion: string;

  constructor(readonly data: Uint8Array) {
    if (data.length < HEADER_SIZE) throw new Error("TPK2 buffer too short");
    const magic = UTF8_DEC.decode(data.subarray(0, 4));
    if (magic !== TPK2_MAGIC) throw new Error(`Bad TPK2 magic: ${magic}`);
    this.formatVersion = data[4]!;
    if (this.formatVersion !== TPK2_FORMAT_VERSION) {
      throw new Error(`Unsupported TPK2 version: ${this.formatVersion}`);
    }
    this.flags = data[5]!;
    this.blockSize = readU16LE(data, 6);
    this.systemCount = readU32LE(data, 8);
    this.totalConcepts = readU32LE(data, 12);
    this.systemsDirOff = readU32LE(data, 16);
    this.uriOrderOff = readU32LE(data, 20);

    const st = { pos: HEADER_SIZE };
    const nameLen = readUvarAt(data, st);
    this.packName = UTF8_DEC.decode(data.subarray(st.pos, st.pos + nameLen));
    st.pos += nameLen;
    const verLen = readUvarAt(data, st);
    this.packVersion = UTF8_DEC.decode(data.subarray(st.pos, st.pos + verLen));
  }

  static fromBrotli(brBytes: Uint8Array): Tpk2Reader {
    const raw = zlib.brotliDecompressSync(brBytes);
    return new Tpk2Reader(new Uint8Array(raw.buffer, raw.byteOffset, raw.byteLength));
  }

  getSystemMeta(systemId: number): Tpk2SystemMeta {
    if (systemId < 0 || systemId >= this.systemCount) {
      throw new RangeError(`systemId out of bounds: ${systemId}`);
    }
    const off = this.systemsDirOff + systemId * SYS_DIR_ENTRY_SIZE;
    const uriOff = readU32LE(this.data, off + 0);
    const uriLen = readU16LE(this.data, off + 4);
    return {
      systemId,
      uri: UTF8_DEC.decode(this.data.subarray(uriOff, uriOff + uriLen)),
      uriOff,
      uriLen,
      sysFlags: readU16LE(this.data, off + 6),
      baseOrdinal: readU32LE(this.data, off + 8),
      conceptCount: readU32LE(this.data, off + 12),
      blockCount: readU32LE(this.data, off + 16),
      blockOffsetsOff: readU32LE(this.data, off + 20),
      blockDataOff: readU32LE(this.data, off + 24),
    };
  }

  /** O(log S) lookup of system_id by system URI. */
  findSystemId(uri: string): number | undefined {
    const target = UTF8_ENC.encode(uri);
    let lo = 0;
    let hi = this.systemCount;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      const sid = readU32LE(this.data, this.uriOrderOff + mid * 4);
      const off = this.systemsDirOff + sid * SYS_DIR_ENTRY_SIZE;
      const uOff = readU32LE(this.data, off);
      const uLen = readU16LE(this.data, off + 4);
      const cmp = cmpUtf8Bytes(this.data.subarray(uOff, uOff + uLen), target);
      if (cmp === 0) return sid;
      if (cmp < 0) lo = mid + 1;
      else hi = mid;
    }
    return undefined;
  }

  private readFirstCodeOfBlock(sys: Tpk2SystemMeta, blk: number): Uint8Array {
    const blkStart = sys.blockDataOff + readU32LE(this.data, sys.blockOffsetsOff + blk * 4);
    const st = { pos: blkStart + 1 }; // byte 0 is shared_prefix (= 0)
    const len = readUvarAt(this.data, st);
    return this.data.subarray(st.pos, st.pos + len);
  }

  private readDisplayAt(pos: number, count: number, targetIdx: number): { pt: string; fsn?: string } {
    const st = { pos };
    for (let i = 0; i < count; i++) {
      const df = this.data[st.pos++]!;
      if (df === TPK2_DISP_NONE) {
        if (i === targetIdx) return { pt: "" };
      } else if (df === TPK2_DISP_PT_ONLY) {
        const ptLen = readUvarAt(this.data, st);
        if (i === targetIdx) {
          return { pt: UTF8_DEC.decode(this.data.subarray(st.pos, st.pos + ptLen)) };
        }
        st.pos += ptLen;
      } else if (df === TPK2_DISP_PT_AND_FULL_FSN) {
        const ptLen = readUvarAt(this.data, st);
        const ptStart = st.pos;
        st.pos += ptLen;
        const fsnLen = readUvarAt(this.data, st);
        if (i === targetIdx) {
          const pt = UTF8_DEC.decode(this.data.subarray(ptStart, ptStart + ptLen));
          const fsn = UTF8_DEC.decode(this.data.subarray(st.pos, st.pos + fsnLen));
          return { pt, fsn };
        }
        st.pos += fsnLen;
      } else if (df === TPK2_DISP_PT_AND_SUFFIX_FSN) {
        const ptLen = readUvarAt(this.data, st);
        const ptStart = st.pos;
        st.pos += ptLen;
        const sufLen = readUvarAt(this.data, st);
        if (i === targetIdx) {
          const pt = UTF8_DEC.decode(this.data.subarray(ptStart, ptStart + ptLen));
          const suf = UTF8_DEC.decode(this.data.subarray(st.pos, st.pos + sufLen));
          return { pt, fsn: pt + suf };
        }
        st.pos += sufLen;
      } else {
        throw new Error(`Invalid TPK2 display flags: 0x${df.toString(16)}`);
      }
    }
    throw new Error(`Target display index ${targetIdx} out of bounds (${count})`);
  }

  /** Fast O(log B) + <=blockSize lookup: `(systemId, code) -> ordinal`. */
  lookupBySystemId(systemId: number, code: string): number | undefined {
    const sys = this.getSystemMeta(systemId);
    if (sys.blockCount === 0) return undefined;
    const target = UTF8_ENC.encode(code);

    // Binary search for the rightmost block with first_code <= target
    let lo = 0;
    let hi = sys.blockCount;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      const cmp = cmpUtf8Bytes(this.readFirstCodeOfBlock(sys, mid), target);
      if (cmp <= 0) lo = mid + 1;
      else hi = mid;
    }
    if (lo === 0) return undefined;
    const blk = lo - 1;

    const entryCount = Math.min(this.blockSize, sys.conceptCount - blk * this.blockSize);
    const st = { pos: sys.blockDataOff + readU32LE(this.data, sys.blockOffsetsOff + blk * 4) };
    let cur = new Uint8Array(0);
    for (let i = 0; i < entryCount; i++) {
      const shared = this.data[st.pos++]!;
      const sufLen = readUvarAt(this.data, st);
      const next = new Uint8Array(shared + sufLen);
      if (shared > 0) next.set(cur.subarray(0, shared), 0);
      next.set(this.data.subarray(st.pos, st.pos + sufLen), shared);
      st.pos += sufLen;
      cur = next;

      const cmp = cmpUtf8Bytes(cur, target);
      if (cmp === 0) return sys.baseOrdinal + blk * this.blockSize + i;
      if (cmp > 0) return undefined;
    }
    return undefined;
  }

  /** Fast lookup by `(systemUri, code) -> ordinal`. */
  lookup(systemUri: string, code: string): number | undefined {
    const sid = this.findSystemId(systemUri);
    if (sid === undefined) return undefined;
    return this.lookupBySystemId(sid, code);
  }

  /** Fast O(log S) + O(1) block jump reverse decode: `ordinal -> (systemId, system, code, pt, fsn?)`. */
  decodeOrdinal(ordinal: number): Tpk2DecodedConcept | undefined {
    if (ordinal < 0 || ordinal >= this.totalConcepts) return undefined;

    // Binary search system directory on base_ordinal
    let lo = 0;
    let hi = this.systemCount;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      const baseOrd = readU32LE(this.data, this.systemsDirOff + mid * SYS_DIR_ENTRY_SIZE + 8);
      if (baseOrd <= ordinal) lo = mid + 1;
      else hi = mid;
    }
    if (lo === 0) return undefined;
    const sys = this.getSystemMeta(lo - 1);
    const localIdx = ordinal - sys.baseOrdinal;
    const blk = Math.floor(localIdx / this.blockSize);
    const inBlk = localIdx - blk * this.blockSize;
    const entryCount = Math.min(this.blockSize, sys.conceptCount - blk * this.blockSize);

    const st = { pos: sys.blockDataOff + readU32LE(this.data, sys.blockOffsetsOff + blk * 4) };
    let cur = new Uint8Array(0);
    let targetCodeBytes: Uint8Array = cur;
    for (let i = 0; i < entryCount; i++) {
      const shared = this.data[st.pos++]!;
      const sufLen = readUvarAt(this.data, st);
      if (i <= inBlk) {
        const next = new Uint8Array(shared + sufLen);
        if (shared > 0) next.set(cur.subarray(0, shared), 0);
        next.set(this.data.subarray(st.pos, st.pos + sufLen), shared);
        cur = next;
        if (i === inBlk) targetCodeBytes = cur;
      }
      st.pos += sufLen;
    }

    const disp = this.readDisplayAt(st.pos, entryCount, inBlk);
    return {
      ordinal,
      systemId: sys.systemId,
      system: sys.uri,
      code: UTF8_DEC.decode(targetCodeBytes),
      pt: disp.pt,
      fsn: disp.fsn,
    };
  }
}

// ---------------------------------------------------------------------------
// Strictly Official HL7 Package Term Extraction (R4 Core + THO 7.5.0 ONLY!)
// ---------------------------------------------------------------------------

export interface ExtractedTerm {
  system: string;
  code: string;
  pt: string;
  fsn?: string;
}

function addExtractedTerm(
  out: Map<string, ExtractedTerm>,
  system: string,
  code: string,
  display: string,
): void {
  if (!system || !code || code.length > 128) return;
  const key = `${system}\x00${code}`;
  const prev = out.get(key);
  if (!prev) {
    out.set(key, { system, code, pt: display.trim() });
  } else {
    const merged = mergeDualDisplays(prev.pt, prev.fsn, display);
    prev.pt = merged.pt;
    prev.fsn = merged.fsn;
  }
}

function walkCodeSystemConcepts(
  system: string,
  concepts: unknown,
  out: Map<string, ExtractedTerm>,
): void {
  if (!Array.isArray(concepts)) return;
  for (const c of concepts) {
    if (c && typeof c === "object") {
      const obj = c as { code?: unknown; display?: unknown; concept?: unknown };
      if (typeof obj.code === "string") {
        addExtractedTerm(out, system, obj.code, typeof obj.display === "string" ? obj.display : "");
      }
      if (obj.concept) walkCodeSystemConcepts(system, obj.concept, out);
    }
  }
}

export function extractOfficialPackageTerms(fhirCache: string, pkgNames: readonly string[]): Map<string, ExtractedTerm> {
  const out = new Map<string, ExtractedTerm>();
  for (const pkg of pkgNames) {
    const pkgDir = path.join(fhirCache, pkg, "package");
    if (!fs.existsSync(pkgDir)) {
      throw new Error(`Missing required official HL7 package directory: ${pkgDir}`);
    }
    const files = fs.readdirSync(pkgDir).sort(cmpUtf8Str);
    for (const f of files) {
      if (!f.endsWith(".json")) continue;
      if (!f.startsWith("CodeSystem-") && !f.startsWith("ValueSet-")) continue;
      let json: Record<string, unknown>;
      try {
        json = JSON.parse(fs.readFileSync(path.join(pkgDir, f), "utf8")) as Record<string, unknown>;
      } catch {
        continue;
      }

      if (json.resourceType === "CodeSystem" && typeof json.url === "string") {
        walkCodeSystemConcepts(json.url, json.concept, out);
      } else if (json.resourceType === "ValueSet") {
        const compose = json.compose as { include?: Array<{ system?: string; concept?: Array<{ code?: string; display?: string }> }> } | undefined;
        if (Array.isArray(compose?.include)) {
          for (const inc of compose.include) {
            if (typeof inc?.system !== "string" || !Array.isArray(inc.concept)) continue;
            for (const c of inc.concept) {
              if (typeof c?.code === "string") {
                addExtractedTerm(out, inc.system, c.code, typeof c.display === "string" ? c.display : "");
              }
            }
          }
        }
        const expansion = json.expansion as { contains?: unknown[] } | undefined;
        const walkExp = (arr: unknown) => {
          if (!Array.isArray(arr)) return;
          for (const item of arr) {
            if (item && typeof item === "object") {
              const c = item as { system?: unknown; code?: unknown; display?: unknown; contains?: unknown };
              if (typeof c.system === "string" && typeof c.code === "string") {
                addExtractedTerm(out, c.system, c.code, typeof c.display === "string" ? c.display : "");
              }
              if (c.contains) walkExp(c.contains);
            }
          }
        };
        walkExp(expansion?.contains);
      }
    }
  }
  return out;
}

// ---------------------------------------------------------------------------
// Public Tier-1 THO 7.5.0 Generator
// ---------------------------------------------------------------------------

export function generateThoPackAsset(options?: {
  fhirCache?: string;
  outBrPath?: string;
  blockSize?: number;
}): GenThoPackResult {
  const repoRoot = path.resolve(import.meta.dir, "..");
  const fhirCache = resolveFhirCacheDir(options?.fhirCache);
  const brPath = path.resolve(
    options?.outBrPath ?? path.join(repoRoot, "crates", "shc2-fhir-engine", "assets", "tho-7.5.0.tpk.br"),
  );

  // Strictly official R4 Core + THO 7.5.0 (ZERO IG packages, ZERO examples!)
  const combined = extractOfficialPackageTerms(fhirCache, [
    "hl7.fhir.r4.core#4.0.1",
    "hl7.terminology#7.5.0",
  ]);

  // Group concepts by system URI
  const bySystem = new Map<string, Tpk2ConceptInput[]>();
  for (const e of combined.values()) {
    let arr = bySystem.get(e.system);
    if (!arr) {
      arr = [];
      bySystem.set(e.system, arr);
    }
    arr.push({ code: e.code, pt: e.pt, fsn: e.fsn });
  }

  // Deterministic priority tier ordering of systems (matches R12 M3: HL7 Core/THO first -> LOINC/SNOMED -> DICOM)
  const tierForSystem = (sys: string): number => {
    if (sys === "http://dicom.nema.org/resources/ontology/DCM") return 3;
    if (sys === "http://loinc.org" || sys === "http://snomed.info/sct") return 2;
    return 1;
  };

  const systems: Tpk2SystemInput[] = [...bySystem.entries()]
    .sort((a, b) => {
      const ta = tierForSystem(a[0]);
      const tb = tierForSystem(b[0]);
      return ta !== tb ? ta - tb : cmpUtf8Str(a[0], b[0]);
    })
    .map(([system, concepts]) => ({ system, concepts }));

  const encoded = encodeTpk2({
    packName: "tho-7.5.0",
    packVersion: "7.5.0",
    systems,
    blockSize: options?.blockSize ?? TPK2_DEFAULT_BLOCK_SIZE,
    hasPriorityOrder: true,
  });

  const brBuf = zlib.brotliCompressSync(encoded.bytes, {
    params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 11 },
  });

  fs.mkdirSync(path.dirname(brPath), { recursive: true });
  fs.writeFileSync(brPath, brBuf);

  // Optional sanity check: R4 vs R5 THO 7.5.0 file delta (0 B delta verified in R1/R12)
  let r4VsR5FileDelta: { same: number; added: number; removed: number } | null = null;
  const r4TermDir = path.join(fhirCache, "hl7.terminology.r4#7.5.0", "package");
  const r5TermDir = path.join(fhirCache, "hl7.terminology.r5#7.5.0", "package");
  if (fs.existsSync(r4TermDir) && fs.existsSync(r5TermDir)) {
    const r4Files = new Set(fs.readdirSync(r4TermDir).filter((f) => f.endsWith(".json")));
    const r5Files = new Set(fs.readdirSync(r5TermDir).filter((f) => f.endsWith(".json")));
    let same = 0;
    let added = 0;
    let removed = 0;
    for (const f of r5Files) {
      if (r4Files.has(f)) same++;
      else added++;
    }
    for (const f of r4Files) {
      if (!r5Files.has(f)) removed++;
    }
    r4VsR5FileDelta = { same, added, removed };
  }

  return {
    brPath,
    rawBytes: encoded.bytes.length,
    br11Bytes: brBuf.length,
    systemCount: encoded.systemCount,
    conceptCount: encoded.conceptCount,
    dualFsnCount: encoded.dualFsnCount,
    r4VsR5FileDelta,
  };
}

// ---------------------------------------------------------------------------
// CLI Entry Point
// ---------------------------------------------------------------------------

function parseCliArgs(argv: string[]): { fhirCache?: string; outBrPath?: string; blockSize?: number } {
  let fhirCache: string | undefined;
  let outBrPath: string | undefined;
  let blockSize: number | undefined;
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!;
    if (a === "-h" || a === "--help") {
      console.log(`Usage: bun tools/gen-tho-pack.ts [--fhir-cache <dir>] [--out <path>] [--block-size 128]`);
      process.exit(0);
    } else if (a === "--fhir-cache") {
      fhirCache = argv[++i];
    } else if (a.startsWith("--fhir-cache=")) {
      fhirCache = a.slice("--fhir-cache=".length);
    } else if (a === "--out") {
      outBrPath = argv[++i];
    } else if (a.startsWith("--out=")) {
      outBrPath = a.slice("--out=".length);
    } else if (a === "--block-size") {
      blockSize = Number(argv[++i]);
    } else if (a.startsWith("--block-size=")) {
      blockSize = Number(a.slice("--block-size=".length));
    }
  }
  return { fhirCache, outBrPath, blockSize };
}

if (import.meta.main) {
  const args = parseCliArgs(process.argv.slice(2));
  const res = generateThoPackAsset(args);
  console.log(
    `Generated tho-7.5.0.tpk.br (${res.rawBytes.toLocaleString()} B raw TPK2, ${res.br11Bytes.toLocaleString()} B Br11):\n` +
      `  Systems: ${res.systemCount.toLocaleString()} | Concepts: ${res.conceptCount.toLocaleString()} | Dual PT+FSN: ${res.dualFsnCount.toLocaleString()}` +
      (res.r4VsR5FileDelta
        ? `\n  R4 vs R5 THO 7.5.0 delta: ${res.r4VsR5FileDelta.same} same, +${res.r4VsR5FileDelta.added} added, -${res.r4VsR5FileDelta.removed} removed`
        : ""),
  );
}
