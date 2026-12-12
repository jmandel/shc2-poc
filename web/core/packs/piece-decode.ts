/**
 * web/core/packs/piece-decode.ts — Browser-side decoder for MKV1 Pack pieces
 * (`spec/fhir-codec/SPEC.md` §2–3).
 * Zero Node or DOM imports (safe for browser, Bun, and tests).
 *
 *  - `decodePiece(bytes)` parses the MKV1 envelope, Brotli-decompresses the payload (the
 *    pure-JS `brotli` decompressor is loaded lazily on first use), and returns a typed
 *    `DecodedPiece` discriminated by `kind`. For CBOR kinds, `obj` is the canonical CBOR map
 *    exactly as decoded (snake_case wire keys, byte strings as `Uint8Array` views).
 *  - `VocabSystemReader` reads one front-coded `VocabSystem.data` stream (§3.3) without
 *    materialising concepts: one pass indexes code bytes and row offsets, rows decode on demand.
 *  - `StackedVocabSystem` stacks one system's segments across a manifest's vocab pieces in
 *    manifest order (§3.3 "Append-Only Multi-Chunk Stacking", `vocab.rs` `CompiledVocab`) so
 *    `PriorObj.hot_ordinals` (§3.4) resolve to concrete codes.
 */
import { decodeCbor } from "./cbor.ts";
import type { Mkv1Encoding, Mkv1ObjectKind } from "./types.ts";

/* ---------- MKV1 envelope (§2.1) ---------- */

export const MKV1_KIND_BY_CODE: Readonly<Record<number, Mkv1ObjectKind>> = {
  1: "manifest",
  2: "schema",
  3: "vocab",
  4: "prior",
  5: "table",
  6: "view",
  7: "dict",
  8: "text_model",
};

export const MKV1_HEADER_BYTES = 7;

export interface Mkv1Envelope {
  version: number;
  kindCode: number;
  kind: Mkv1ObjectKind;
  encoding: Mkv1Encoding;
  /** Whole envelope size (the bytes the SHA-256 covers). */
  wireBytes: number;
  /** Payload as stored (still Brotli-compressed when `encoding === "brotli"`). */
  body: Uint8Array;
}

/** Parse `magic "MKV1" || version || kind || encoding || payload`. */
export function parseMkv1Envelope(bytes: Uint8Array): Mkv1Envelope {
  if (bytes.length < MKV1_HEADER_BYTES) throw new Error(`MKV1 envelope too short (${bytes.length} B)`);
  if (bytes[0] !== 0x4d || bytes[1] !== 0x4b || bytes[2] !== 0x56 || bytes[3] !== 0x31) {
    throw new Error("Invalid MKV1 magic header");
  }
  const version = bytes[4]!;
  if (version !== 1) throw new Error(`Unsupported MKV1 version ${version}`);
  const kindCode = bytes[5]!;
  const kind = MKV1_KIND_BY_CODE[kindCode];
  if (!kind) throw new Error(`Unknown MKV1 object kind ${kindCode}`);
  const encCode = bytes[6]!;
  if (encCode !== 0 && encCode !== 1) throw new Error(`Unknown MKV1 encoding ${encCode}`);
  return {
    version,
    kindCode,
    kind,
    encoding: encCode === 1 ? "brotli" : "raw",
    wireBytes: bytes.length,
    body: bytes.subarray(MKV1_HEADER_BYTES),
  };
}

/* ---------- Lazy Brotli ---------- */

export type BrotliDecompress = (compressed: Uint8Array) => Uint8Array;

let brotliLoad: Promise<BrotliDecompress> | null = null;

/**
 * Lazily import the pure-JS Brotli decompressor (browsers have no native Brotli
 * `DecompressionStream`). It is split out of the inspector's first-load bundle.
 */
export function loadBrotliDecompress(): Promise<BrotliDecompress> {
  brotliLoad ??= import("brotli/decompress").then(
    (m) => (compressed: Uint8Array) => m.decompress(compressed),
    (e) => {
      brotliLoad = null;
      throw e;
    },
  );
  return brotliLoad;
}

/** Envelope + decompressed payload. */
export function decompressPiece(bytes: Uint8Array, brotli: BrotliDecompress): { envelope: Mkv1Envelope; payload: Uint8Array } {
  const envelope = parseMkv1Envelope(bytes);
  const payload = envelope.encoding === "brotli" ? brotli(envelope.body) : envelope.body;
  return { envelope, payload };
}

/* ---------- Wire object types (CBOR maps, §3.1–3.6) ---------- */

export interface ManifestObj {
  id: string;
  schema?: string;
  text_model?: string;
  vocab?: string[];
  prior?: string[];
  table?: string[];
  view?: string[];
}

export interface SchemaElemDef {
  name: string;
  /** `0x01` array, `0x02` choice, `0x04` has_vs, `0x08` boilerplate. */
  flags: number;
  types: string[];
  vs_idx?: number;
}

export interface SchemaTypeDef {
  name: string;
  /** `1` Resource, `2` Complex, `3` Backbone. */
  kind: number;
  elements: SchemaElemDef[];
}

export interface SchemaObj {
  id: string;
  fhir_version?: string;
  primitives?: string[];
  url_prefixes?: string[];
  valuesets?: { codes: string[] }[];
  types?: SchemaTypeDef[];
}

export interface VocabSystemObj {
  uri: string;
  release_version?: string;
  edition?: string;
  count: number;
  /** Front-coded concept stream (read it through `VocabPiece.systems`). */
  data: Uint8Array;
}

export interface VocabObj {
  id: string;
  exact_uris?: string[];
  url_prefixes?: string[];
  systems?: VocabSystemObj[];
  /** `system_uri -> { code -> u16 weight }` (Tier-0). */
  hot_weights?: Record<string, Record<string, number>>;
  /** `system_uri -> [code, ...]` (Tier-1 overflow). */
  hot_lists?: Record<string, string[]>;
}

export interface PriorObj {
  id: string;
  presence_p0?: Record<string, number>;
  enum_weights?: Record<string, Record<string, number>>;
  markov_2level?: Record<string, Record<string, [number, number]>>;
  numeric_hints?: Record<string, { lo: number; hi: number; grid: number }>;
  series_predictors?: { name: string; terms: [number, number][]; divisor: number; rounding: unknown }[];
  calendar_grid?: Record<string, unknown>;
  neighbor_predictors?: ({ id: string } & Record<string, unknown>)[];
  text_dict_chunks?: string[];
  /** `system_uri -> ordinal list bytes`; decoded in `PriorPiece.hotOrdinals`. */
  hot_ordinals?: Record<string, Uint8Array>;
}

export interface TableRule {
  id: string;
  target_type: string;
  table: string;
  key_order: string[];
  template: unknown;
}

export interface TableObj {
  id: string;
  /** `table_name -> { key -> row object or scalar }`. */
  tables?: Record<string, Record<string, unknown>>;
  table_rules?: TableRule[];
}

/** View profiles carry camelCase section keys on the wire (`match`, `resourceRules`, `indexedTables`, ...). */
export interface ViewProfile {
  id: string;
  [section: string]: unknown;
}

export interface ViewObj {
  id: string;
  profiles?: ViewProfile[];
}

/* ---------- Decoded pieces ---------- */

interface PieceCommon {
  kindCode: number;
  encoding: Mkv1Encoding;
  wireBytes: number;
  /** Decompressed payload size. */
  payloadBytes: number;
}

export interface ManifestPiece extends PieceCommon {
  kind: "manifest";
  id: string;
  obj: ManifestObj;
}

export interface SchemaPiece extends PieceCommon {
  kind: "schema";
  id: string;
  obj: SchemaObj;
}

export interface VocabPiece extends PieceCommon {
  kind: "vocab";
  id: string;
  obj: VocabObj;
  /** One reader per `obj.systems[i]`, same order. */
  systems: VocabSystemReader[];
}

export interface PriorPiece extends PieceCommon {
  kind: "prior";
  id: string;
  obj: PriorObj;
  /** Decoded `obj.hot_ordinals`: global ordinals into the manifest's stacked vocab per system. */
  hotOrdinals: Record<string, OrdinalList>;
}

export interface TablePiece extends PieceCommon {
  kind: "table";
  id: string;
  obj: TableObj;
}

export interface ViewPiece extends PieceCommon {
  kind: "view";
  id: string;
  obj: ViewObj;
}

export interface TextModelPiece extends PieceCommon {
  kind: "text_model";
  textModel: TextModelSummary;
}

/** Legacy raw dictionary bytes (kind 7, reserved); only the size is reported. */
export interface DictPiece extends PieceCommon {
  kind: "dict";
}

export type DecodedPiece =
  | ManifestPiece
  | SchemaPiece
  | VocabPiece
  | PriorPiece
  | TablePiece
  | ViewPiece
  | TextModelPiece
  | DictPiece;

/** Decode a whole MKV1 envelope (verify its SHA-256 first). Loads Brotli lazily unless one is passed. */
export async function decodePiece(bytes: Uint8Array, opts: { brotli?: BrotliDecompress } = {}): Promise<DecodedPiece> {
  const envelope = parseMkv1Envelope(bytes);
  const brotli = envelope.encoding === "brotli" ? (opts.brotli ?? (await loadBrotliDecompress())) : undefined;
  const payload = brotli ? brotli(envelope.body) : envelope.body;
  return decodePiecePayload(envelope, payload);
}

/** Decode an already-decompressed payload for the given envelope. */
export function decodePiecePayload(envelope: Mkv1Envelope, payload: Uint8Array): DecodedPiece {
  const common: PieceCommon = {
    kindCode: envelope.kindCode,
    encoding: envelope.encoding,
    wireBytes: envelope.wireBytes,
    payloadBytes: payload.length,
  };
  switch (envelope.kind) {
    case "text_model":
      return { kind: "text_model", ...common, textModel: readTextModelSummary(payload) };
    case "dict":
      return { kind: "dict", ...common };
    default:
      break;
  }
  const map = decodeCbor(payload);
  if (!map || typeof map !== "object" || Array.isArray(map) || map instanceof Uint8Array) {
    throw new Error(`${envelope.kind} payload is not a CBOR map`);
  }
  const rec = map as Record<string, unknown>;
  const id = typeof rec.id === "string" ? rec.id : "";
  switch (envelope.kind) {
    case "manifest":
      return { kind: "manifest", ...common, id, obj: rec as unknown as ManifestObj };
    case "schema":
      return { kind: "schema", ...common, id, obj: rec as unknown as SchemaObj };
    case "vocab": {
      const obj = rec as unknown as VocabObj;
      const systems = (obj.systems ?? []).map((s, i) => {
        if (typeof s?.uri !== "string" || !(s.data instanceof Uint8Array)) {
          throw new Error(`vocab ${id}: systems[${i}] lacks uri/data`);
        }
        return new VocabSystemReader(s);
      });
      return { kind: "vocab", ...common, id, obj, systems };
    }
    case "prior": {
      const obj = rec as unknown as PriorObj;
      const hotOrdinals: Record<string, OrdinalList> = {};
      for (const [uri, bytes] of Object.entries(obj.hot_ordinals ?? {})) {
        if (!(bytes instanceof Uint8Array)) throw new Error(`prior ${id}: hot_ordinals[${uri}] is not a byte string`);
        hotOrdinals[uri] = decodeOrdinalList(bytes);
      }
      return { kind: "prior", ...common, id, obj, hotOrdinals };
    }
    case "table":
      return { kind: "table", ...common, id, obj: rec as unknown as TableObj };
    case "view":
      return { kind: "view", ...common, id, obj: rec as unknown as ViewObj };
  }
}

/* ---------- uvarint ---------- */

/** Little-endian base-128 varint; returns `[value, nextPos]`. */
export function readUvarint(buf: Uint8Array, pos: number): [number, number] {
  let v = 0;
  let mul = 1;
  for (;;) {
    if (pos >= buf.length) throw new Error("Truncated uvarint");
    const b = buf[pos++]!;
    v += (b & 0x7f) * mul;
    if ((b & 0x80) === 0) return [v, pos];
    mul *= 128;
    if (mul > 2 ** 63) throw new Error("uvarint too long");
  }
}

/* ---------- hot_ordinals (§3.4) ---------- */

export interface OrdinalList {
  /** `sorted`: stored as ascending deltas (mode 0); `ranked`: stored in rank order (mode 1). */
  mode: "sorted" | "ranked";
  ordinals: Uint32Array;
}

/** `[u8 mode][uvarint len][len uvarints]` (`vocab.rs` `decode_ordinal_list`). */
export function decodeOrdinalList(buf: Uint8Array): OrdinalList {
  if (buf.length === 0) return { mode: "sorted", ordinals: new Uint32Array(0) };
  const mode = buf[0]!;
  if (mode !== 0 && mode !== 1) throw new Error(`Bad ordinal list mode ${mode}`);
  let [len, pos] = readUvarint(buf, 1);
  const ordinals = new Uint32Array(len);
  let cur = 0;
  for (let i = 0; i < len; i++) {
    let v: number;
    [v, pos] = readUvarint(buf, pos);
    cur = mode === 0 ? cur + v : v;
    if (cur > 0xffffffff) throw new Error("Ordinal overflow");
    ordinals[i] = cur;
  }
  if (pos !== buf.length) throw new Error(`Ordinal list has ${buf.length - pos} trailing bytes`);
  return { mode: mode === 0 ? "sorted" : "ranked", ordinals };
}

/**
 * Merge `hot_ordinals[uri]` across a manifest's prior pieces in manifest order
 * (append-only, first occurrence wins; `merkle.rs` `merge_prior`).
 */
export function mergeHotOrdinals(priors: readonly PriorPiece[], uri: string): number[] {
  const seen = new Set<number>();
  const out: number[] = [];
  for (const p of priors) {
    const list = p.hotOrdinals[uri];
    if (!list) continue;
    for (const o of list.ordinals) {
      if (!seen.has(o)) {
        seen.add(o);
        out.push(o);
      }
    }
  }
  return out;
}

/* ---------- Vocab front-coded reader (§3.3) ---------- */

/** SNOMED CT semantic tags for `fsn_mode = 2` (mirrors `vocab.rs` `SNOMED_TAGS`). */
export const SNOMED_TAGS: readonly string[] = [
  "disorder", "finding", "procedure", "qualifier value", "substance", "body structure",
  "morphologic abnormality", "observable entity", "situation", "physical object",
  "regime/therapy", "product", "clinical drug", "medicinal product", "medicinal product form",
  "organism", "occupation", "person", "environment", "event", "specimen", "tumor staging",
  "staging scale", "assessment scale", "cell structure", "attribute", "navigational concept",
  "social concept", "record artifact", "geographic location", "dose form", "unit of presentation",
];

export interface VocabConcept {
  /** Position in this system's sorted stream (the in-segment ordinal). */
  ordinal: number;
  code: string;
  /** Preferred term (`pt`). */
  display: string;
  /** `0` none, `1` full FSN, `2` SNOMED tag. */
  fsnMode: 0 | 1 | 2;
  /** Fully specified name (expanded to `"{pt} ({tag})"` for `fsnMode = 2`). */
  fsn?: string;
  snomedTag?: string;
}

export interface VocabSearchResult {
  /** All matching rows (not capped by `limit`). */
  total: number;
  /** First `limit` matches in code order. */
  rows: VocabConcept[];
}

interface VocabIndex {
  /** Concatenated UTF-8 codes; code `i` is `codeBytes[codeOff[i]..codeOff[i+1])`. */
  codeBytes: Uint8Array;
  codeOff: Uint32Array;
  /** Offset of each entry's `pt_len` in `data`. */
  rowOff: Uint32Array;
}

const utf8 = new TextDecoder("utf-8");
const utf8Encoder = new TextEncoder();

/**
 * Reader over one `VocabSystem` (`[uvarint count]` then entries
 * `[prefix_len][suffix_len][suffix][pt_len][pt][u8 fsn_mode][fsn data]`, sorted bytewise by code).
 *
 * The first call that needs rows runs one pass over `data` (SNOMED: ~16 MB) building a compact
 * code/offset index; rows are decoded on demand. The first display search additionally builds a
 * lowercased text haystack.
 */
export class VocabSystemReader {
  readonly uri: string;
  readonly releaseVersion?: string;
  readonly edition?: string;
  /** `count` as declared in the CBOR map. */
  readonly declaredCount: number;
  readonly data: Uint8Array;
  private idx: VocabIndex | null = null;
  private hay: { text: string; rowStart: Uint32Array } | null = null;

  constructor(sys: VocabSystemObj) {
    this.uri = sys.uri;
    if (sys.release_version) this.releaseVersion = sys.release_version;
    if (sys.edition) this.edition = sys.edition;
    this.declaredCount = sys.count;
    this.data = sys.data;
  }

  /** Entry count from the stream header (no index pass needed). */
  get size(): number {
    return this.data.length === 0 ? 0 : readUvarint(this.data, 0)[0];
  }

  /** True once the code/offset index exists (rows can be read without a full pass). */
  get indexed(): boolean {
    return this.idx !== null;
  }

  /** Build the code/offset index now (otherwise built on first use). */
  ensureIndex(): void {
    if (!this.idx) this.idx = buildVocabIndex(this.data, this.uri);
  }

  private index(): VocabIndex {
    this.ensureIndex();
    return this.idx!;
  }

  codeAt(ordinal: number): string {
    const { codeBytes, codeOff } = this.index();
    this.checkOrdinal(ordinal);
    return utf8.decode(codeBytes.subarray(codeOff[ordinal]!, codeOff[ordinal + 1]!));
  }

  /** Decode one concept by in-system ordinal. */
  row(ordinal: number): VocabConcept {
    const { rowOff } = this.index();
    this.checkOrdinal(ordinal);
    const d = this.data;
    let [ptLen, pos] = readUvarint(d, rowOff[ordinal]!);
    const display = utf8.decode(d.subarray(pos, pos + ptLen));
    pos += ptLen;
    const mode = d[pos++]!;
    const concept: VocabConcept = { ordinal, code: this.codeAt(ordinal), display, fsnMode: mode as 0 | 1 | 2 };
    if (mode === 1) {
      const [fl, p] = readUvarint(d, pos);
      concept.fsn = utf8.decode(d.subarray(p, p + fl));
    } else if (mode === 2) {
      const tag = SNOMED_TAGS[d[pos]!];
      concept.snomedTag = tag;
      concept.fsn = `${display} (${tag})`;
    }
    return concept;
  }

  /** Rows `[offset, offset + limit)` clamped to the system size. */
  page(offset: number, limit: number): VocabConcept[] {
    const n = this.size;
    const start = Math.max(0, Math.min(n, Math.floor(offset)));
    const end = Math.min(n, start + Math.max(0, Math.floor(limit)));
    const out: VocabConcept[] = [];
    for (let i = start; i < end; i++) out.push(this.row(i));
    return out;
  }

  /** Iterate rows lazily from `start`. */
  *rows(start = 0): Generator<VocabConcept> {
    const n = this.size;
    for (let i = Math.max(0, start); i < n; i++) yield this.row(i);
  }

  /** In-system ordinal of an exact code, or `-1`. */
  findCode(code: string): number {
    const q = utf8Encoder.encode(code);
    const i = this.lowerBound(q, false);
    return i < this.size && this.compareCode(i, q, false) === 0 ? i : -1;
  }

  lookup(code: string): VocabConcept | null {
    const i = this.findCode(code);
    return i < 0 ? null : this.row(i);
  }

  /** Codes starting with `prefix` (bytewise), in code order. */
  searchCode(prefix: string, limit = 50): VocabSearchResult {
    const q = utf8Encoder.encode(prefix);
    const lo = this.lowerBound(q, false);
    const hi = this.lowerBound(q, true);
    return { total: hi - lo, rows: this.page(lo, Math.min(limit, hi - lo)) };
  }

  /**
   * Case-insensitive substring search over each row's display (and full FSN when `fsnMode = 1`),
   * in code order. An empty query matches every row.
   */
  searchDisplay(query: string, limit = 50): VocabSearchResult {
    const q = query.replace(/\u0000/g, "").toLowerCase();
    if (!q) return { total: this.size, rows: this.page(0, limit) };
    const { text, rowStart } = this.haystack();
    const rows: VocabConcept[] = [];
    let total = 0;
    let from = 0;
    for (;;) {
      const at = text.indexOf(q, from);
      if (at < 0) break;
      const r = upperBound(rowStart, at) - 1;
      total++;
      if (rows.length < limit) rows.push(this.row(r));
      from = rowStart[r + 1]!;
    }
    return { total, rows };
  }

  private checkOrdinal(ordinal: number): void {
    if (!(ordinal >= 0 && ordinal < this.size) || !Number.isInteger(ordinal)) {
      throw new RangeError(`Ordinal ${ordinal} out of range for ${this.uri} (size ${this.size})`);
    }
  }

  /** Compare code `i` with `q` bytewise; with `prefixOnly`, code `i` is truncated to `q.length`. */
  private compareCode(i: number, q: Uint8Array, prefixOnly: boolean): number {
    const { codeBytes, codeOff } = this.index();
    const s = codeOff[i]!;
    let len = codeOff[i + 1]! - s;
    if (prefixOnly && len > q.length) len = q.length;
    const m = Math.min(len, q.length);
    for (let k = 0; k < m; k++) {
      const diff = codeBytes[s + k]! - q[k]!;
      if (diff !== 0) return diff;
    }
    return len - q.length;
  }

  /**
   * First ordinal whose code is `>= q` (or, with `afterPrefix`, whose `q.length`-byte
   * truncation is `> q`, i.e. one past the last code starting with `q`).
   */
  private lowerBound(q: Uint8Array, afterPrefix: boolean): number {
    let lo = 0;
    let hi = this.size;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      const c = this.compareCode(mid, q, afterPrefix);
      if (afterPrefix ? c <= 0 : c < 0) lo = mid + 1;
      else hi = mid;
    }
    return lo;
  }

  private haystack(): { text: string; rowStart: Uint32Array } {
    if (this.hay) return this.hay;
    const { rowOff } = this.index();
    const d = this.data;
    const n = this.size;
    // Copy each row's searchable UTF-8 into one NUL-separated buffer, decode once, lowercase once.
    const buf = new Uint8Array(d.length + n);
    let w = 0;
    for (let i = 0; i < n; i++) {
      let [ptLen, pos] = readUvarint(d, rowOff[i]!);
      buf.set(d.subarray(pos, pos + ptLen), w);
      w += ptLen;
      pos += ptLen;
      if (d[pos] === 1) {
        const [fl, p] = readUvarint(d, pos + 1);
        buf[w++] = 0x0a;
        buf.set(d.subarray(p, p + fl), w);
        w += fl;
      }
      buf[w++] = 0;
    }
    const text = utf8.decode(buf.subarray(0, w)).toLowerCase();
    const rowStart = new Uint32Array(n + 1);
    let at = 0;
    for (let i = 0; i < n; i++) {
      rowStart[i] = at;
      at = text.indexOf("\u0000", at) + 1;
    }
    rowStart[n] = text.length;
    this.hay = { text, rowStart };
    return this.hay;
  }
}

/** First index `i` with `arr[i] > v`. */
function upperBound(arr: Uint32Array, v: number): number {
  let lo = 0;
  let hi = arr.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (arr[mid]! <= v) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

function buildVocabIndex(d: Uint8Array, uri: string): VocabIndex {
  if (d.length === 0) return { codeBytes: new Uint8Array(0), codeOff: new Uint32Array(1), rowOff: new Uint32Array(0) };
  let [n, pos] = readUvarint(d, 0);
  const codeOff = new Uint32Array(n + 1);
  const rowOff = new Uint32Array(n);
  let codeBytes = new Uint8Array(Math.max(64, n * 12));
  let w = 0;
  let prevStart = 0;
  let prevLen = 0;
  for (let i = 0; i < n; i++) {
    let plen: number;
    let slen: number;
    [plen, pos] = readUvarint(d, pos);
    [slen, pos] = readUvarint(d, pos);
    if (plen > prevLen || pos + slen > d.length) throw new Error(`Corrupt vocab entry ${i} in ${uri}`);
    if (w + plen + slen > codeBytes.length) {
      const grown = new Uint8Array(Math.max(codeBytes.length * 2, w + plen + slen));
      grown.set(codeBytes.subarray(0, w));
      codeBytes = grown;
    }
    codeBytes.copyWithin(w, prevStart, prevStart + plen);
    codeBytes.set(d.subarray(pos, pos + slen), w + plen);
    pos += slen;
    codeOff[i] = w;
    prevStart = w;
    prevLen = plen + slen;
    w += prevLen;
    rowOff[i] = pos;
    let ptLen: number;
    [ptLen, pos] = readUvarint(d, pos);
    pos += ptLen;
    if (pos >= d.length) throw new Error(`Truncated vocab pt at entry ${i} in ${uri}`);
    const mode = d[pos++]!;
    if (mode === 1) {
      let fl: number;
      [fl, pos] = readUvarint(d, pos);
      pos += fl;
    } else if (mode === 2) {
      if (d[pos]! >= SNOMED_TAGS.length) throw new Error(`Bad SNOMED tag at entry ${i} in ${uri}`);
      pos += 1;
    } else if (mode !== 0) {
      throw new Error(`Unknown fsn_mode ${mode} at entry ${i} in ${uri}`);
    }
    if (pos > d.length) throw new Error(`Truncated vocab entry ${i} in ${uri}`);
  }
  codeOff[n] = w;
  if (pos !== d.length) throw new Error(`Vocab stream for ${uri} has ${d.length - pos} trailing bytes`);
  return { codeBytes: codeBytes.slice(0, w), codeOff, rowOff };
}

/* ---------- Multi-chunk stacking (§3.3) ---------- */

export interface StackedSegment {
  /** Vocab piece id (and sha256 when supplied) owning this segment. */
  pieceId: string;
  sha256?: string;
  reader: VocabSystemReader;
  /** First global ordinal owned by this segment. */
  baseOrdinal: number;
}

export interface StackedHit {
  segmentIndex: number;
  localOrdinal: number;
  globalOrdinal: number;
  concept: VocabConcept;
}

/** One system's segments stacked in manifest order (`vocab.rs` `CompiledSystem`). */
export class StackedVocabSystem {
  readonly uri: string;
  readonly segments: readonly StackedSegment[];
  readonly totalCount: number;

  constructor(uri: string, segments: StackedSegment[]) {
    this.uri = uri;
    this.segments = segments;
    const last = segments[segments.length - 1];
    this.totalCount = last ? last.baseOrdinal + last.reader.size : 0;
  }

  /** First segment (in manifest order) holding `code`. */
  lookup(code: string): StackedHit | null {
    for (let si = 0; si < this.segments.length; si++) {
      const seg = this.segments[si]!;
      const local = seg.reader.findCode(code);
      if (local >= 0) {
        return { segmentIndex: si, localOrdinal: local, globalOrdinal: seg.baseOrdinal + local, concept: seg.reader.row(local) };
      }
    }
    return null;
  }

  resolveOrdinal(globalOrdinal: number): StackedHit | null {
    for (let si = 0; si < this.segments.length; si++) {
      const seg = this.segments[si]!;
      const local = globalOrdinal - seg.baseOrdinal;
      if (local >= 0 && local < seg.reader.size) {
        return { segmentIndex: si, localOrdinal: local, globalOrdinal, concept: seg.reader.row(local) };
      }
    }
    return null;
  }

  /** Resolve many ordinals (e.g. `PriorPiece.hotOrdinals[uri].ordinals`); `null` where out of range. */
  resolveOrdinals(ordinals: ArrayLike<number>): (StackedHit | null)[] {
    return Array.from(ordinals, (o) => this.resolveOrdinal(o));
  }
}

/**
 * Stack `uri`'s segments across vocab pieces given in manifest order. Repeated pieces count once
 * and empty systems own no ordinals, as in `CompiledVocab::compile`.
 */
export function stackVocabSystem(
  uri: string,
  pieces: readonly { piece: VocabPiece; sha256?: string }[],
): StackedVocabSystem {
  const segments: StackedSegment[] = [];
  const seenSha = new Set<string>();
  const seenPiece = new Set<VocabPiece>();
  let base = 0;
  for (const { piece, sha256 } of pieces) {
    if (seenPiece.has(piece) || (sha256 && seenSha.has(sha256))) continue;
    seenPiece.add(piece);
    if (sha256) seenSha.add(sha256);
    for (const reader of piece.systems) {
      if (reader.uri !== uri || reader.size === 0) continue;
      segments.push({ pieceId: piece.id, ...(sha256 ? { sha256 } : {}), reader, baseOrdinal: base });
      base += reader.size;
    }
  }
  return new StackedVocabSystem(uri, segments);
}

/* ---------- text_model (TM01, `text_ppm.rs` `StaticTextModel::from_bytes`) ---------- */

export interface TextModelSummary {
  magic: "TM01";
  byteLength: number;
  /** Order-0 symbols with a non-zero weight, and the weight sum. */
  order0Symbols: number;
  order0WeightSum: number;
  /** Order-1: previous bytes with at least one pair, and total `(sym, weight)` pairs. */
  order1Contexts: number;
  order1Pairs: number;
  order2Contexts: number;
  order2Pairs: number;
  order3Contexts: number;
  order3Pairs: number;
}

export function readTextModelSummary(buf: Uint8Array): TextModelSummary {
  if (buf.length < 4 || buf[0] !== 0x54 || buf[1] !== 0x4d || buf[2] !== 0x30 || buf[3] !== 0x31) {
    throw new Error("Bad TextModelObj magic (expected TM01)");
  }
  let pos = 4;
  let v: number;
  let order0Symbols = 0;
  let order0WeightSum = 0;
  for (let i = 0; i < 256; i++) {
    [v, pos] = readUvarint(buf, pos);
    if (v > 0) order0Symbols++;
    order0WeightSum += v;
  }
  let order1Contexts = 0;
  let order1Pairs = 0;
  for (let i = 0; i < 256; i++) {
    [v, pos] = readUvarint(buf, pos);
    if (v > 0) order1Contexts++;
    order1Pairs += v;
  }
  pos += order1Pairs * 2;
  // Orders 2 and 3: `[uvarint n][n delta keys][n lengths][pairs]`.
  const readOrder = (): [number, number] => {
    let n: number;
    [n, pos] = readUvarint(buf, pos);
    for (let i = 0; i < n; i++) [, pos] = readUvarint(buf, pos);
    let pairs = 0;
    for (let i = 0; i < n; i++) {
      [v, pos] = readUvarint(buf, pos);
      pairs += v;
    }
    pos += pairs * 2;
    if (pos > buf.length) throw new Error("Truncated TextModelObj pairs");
    return [n, pairs];
  };
  const [order2Contexts, order2Pairs] = readOrder();
  const [order3Contexts, order3Pairs] = readOrder();
  if (pos !== buf.length) throw new Error(`TextModelObj has ${buf.length - pos} trailing bytes`);
  return {
    magic: "TM01",
    byteLength: buf.length,
    order0Symbols,
    order0WeightSum,
    order1Contexts,
    order1Pairs,
    order2Contexts,
    order2Pairs,
    order3Contexts,
    order3Pairs,
  };
}
