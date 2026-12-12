import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import * as zlib from "node:zlib";
import { REPO_ROOT } from "../../../tools/codec-catalog.ts";
import { ensureMerklePackStore } from "../../site/merkle-packs.ts";
import { decodeCbor } from "./cbor.ts";
import {
  decodeOrdinalList,
  decodePiece,
  loadBrotliDecompress,
  mergeHotOrdinals,
  parseMkv1Envelope,
  readTextModelSummary,
  SNOMED_TAGS,
  stackVocabSystem,
  type DecodedPiece,
  type ManifestPiece,
  type PriorPiece,
  type VocabPiece,
} from "./piece-decode.ts";

const packStore = ensureMerklePackStore({ outDir: join(REPO_ROOT, "web/generated/packs"), allowStale: true });
const files = readdirSync(packStore.objectsDir).filter((f) => f.endsWith(".bin")).sort();
const pieces = new Map<string, DecodedPiece>();

function readObject(sha256: string): Uint8Array {
  return new Uint8Array(readFileSync(join(packStore.objectsDir, `${sha256}.bin`)));
}

/** Reference payload: Node's native Brotli. */
function referencePayload(bytes: Uint8Array): Uint8Array {
  const env = parseMkv1Envelope(bytes);
  return env.encoding === "brotli" ? new Uint8Array(zlib.brotliDecompressSync(env.body)) : env.body;
}

interface RefConcept {
  code: string;
  pt: string;
  mode: number;
  fsn?: string;
}

/** Straightforward eager decode of a front-coded `VocabSystem.data` (mirrors `vocab.rs` `decode_concepts`). */
function referenceConcepts(data: Uint8Array): RefConcept[] {
  const td = new TextDecoder();
  let pos = 0;
  const uv = () => {
    let v = 0;
    let mul = 1;
    for (;;) {
      const b = data[pos++]!;
      v += (b & 0x7f) * mul;
      if (!(b & 0x80)) return v;
      mul *= 128;
    }
  };
  const count = uv();
  const out: RefConcept[] = [];
  let prev = new Uint8Array(0);
  for (let i = 0; i < count; i++) {
    const plen = uv();
    const slen = uv();
    const code = new Uint8Array(plen + slen);
    code.set(prev.subarray(0, plen));
    code.set(data.subarray(pos, pos + slen), plen);
    pos += slen;
    prev = code;
    const ptLen = uv();
    const pt = td.decode(data.subarray(pos, pos + ptLen));
    pos += ptLen;
    const mode = data[pos++]!;
    const c: RefConcept = { code: td.decode(code), pt, mode };
    if (mode === 1) {
      const fl = uv();
      c.fsn = td.decode(data.subarray(pos, pos + fl));
      pos += fl;
    } else if (mode === 2) {
      c.fsn = `${pt} (${SNOMED_TAGS[data[pos++]!]})`;
    }
    out.push(c);
  }
  expect(pos).toBe(data.length);
  return out;
}

function vocabPieceById(id: string): VocabPiece {
  const p = [...pieces.values()].find((x) => x.kind === "vocab" && x.id === id);
  if (!p || p.kind !== "vocab") throw new Error(`no vocab piece ${id}`);
  return p;
}

describe("web/core/packs/piece-decode.ts", () => {
  test("every generated piece decodes in-browser identically to a Node zlib + CBOR reference", async () => {
    expect(files.length).toBeGreaterThan(20);
    const brotli = await loadBrotliDecompress();
    for (const file of files) {
      const sha = file.slice(0, -4);
      const bytes = readObject(sha);
      const env = parseMkv1Envelope(bytes);
      const ref = referencePayload(bytes);
      const browserPayload = env.encoding === "brotli" ? brotli(env.body) : env.body;
      expect(Buffer.compare(Buffer.from(browserPayload), Buffer.from(ref))).toBe(0);

      const piece = await decodePiece(bytes); // default path: lazily imported `brotli/decompress`
      pieces.set(sha, piece);
      expect(piece.kind).toBe(env.kind);
      expect(piece.wireBytes).toBe(bytes.length);
      expect(piece.payloadBytes).toBe(ref.length);
      if (piece.kind === "text_model") {
        expect(piece.textModel).toEqual(readTextModelSummary(ref));
        expect(piece.textModel.byteLength).toBe(ref.length);
      } else if (piece.kind !== "dict") {
        expect(piece.obj).toEqual(decodeCbor(ref) as typeof piece.obj);
        expect(piece.id).toBe((decodeCbor(ref) as { id: string }).id);
      }
    }
    expect(new Set([...pieces.values()].map((p) => p.kind))).toEqual(
      new Set(["manifest", "schema", "vocab", "prior", "table", "view", "text_model"]),
    );
  });

  test("text_model TM01 header reads every order", () => {
    const tm = [...pieces.values()].find((p) => p.kind === "text_model");
    if (tm?.kind !== "text_model") throw new Error("no text_model piece");
    expect(tm.textModel.magic).toBe("TM01");
    expect(tm.textModel.order0Symbols).toBeGreaterThan(50);
    expect(tm.textModel.order1Pairs).toBeGreaterThan(0);
    expect(tm.textModel.order2Contexts).toBeGreaterThan(0);
    expect(tm.textModel.order3Contexts).toBeGreaterThan(0);
  });

  test("vocab readers round-trip every system: counts, strict bytewise code order, rows", () => {
    let systems = 0;
    for (const piece of pieces.values()) {
      if (piece.kind !== "vocab") continue;
      expect(piece.systems.length).toBe(piece.obj.systems?.length ?? 0);
      for (const [i, reader] of piece.systems.entries()) {
        systems++;
        const sys = piece.obj.systems![i]!;
        expect(reader.uri).toBe(sys.uri);
        expect(reader.size).toBe(sys.count);
        const ref = referenceConcepts(sys.data);
        expect(ref.length).toBe(sys.count);
        let prev: Buffer | null = null;
        for (let o = 0; o < reader.size; o++) {
          const row = reader.row(o);
          const want = ref[o]!;
          if (row.code !== want.code || row.display !== want.pt || row.fsn !== want.fsn || row.fsnMode !== want.mode || row.ordinal !== o) {
            throw new Error(`${piece.id} ${sys.uri} row ${o}: ${JSON.stringify(row)} != ${JSON.stringify(want)}`);
          }
          const cur = Buffer.from(row.code, "utf8");
          if (prev && Buffer.compare(prev, cur) >= 0) throw new Error(`${sys.uri}: codes not strictly increasing at ${o}`);
          prev = cur;
        }
        expect(reader.page(reader.size - 2, 10).length).toBe(Math.min(2, reader.size));
        expect([...reader.rows(Math.max(0, reader.size - 3))].length).toBe(Math.min(3, reader.size));
        if (reader.size > 0) {
          const mid = ref[reader.size >> 1]!;
          expect(reader.findCode(mid.code)).toBe(reader.size >> 1);
        }
        expect(reader.findCode("\u{10FFFF}not-a-code")).toBe(-1);
      }
    }
    expect(systems).toBeGreaterThan(20);
  });

  test("known codes, code-prefix search and display search", () => {
    const loinc = vocabPieceById("cs-loinc-v1").systems.find((s) => s.uri === "http://loinc.org")!;
    expect(loinc.lookup("8716-3")?.display).toBe("Vital signs note");
    const prefix = loinc.searchCode("8716", 5);
    expect(prefix.rows[0]?.code).toBe("8716-3");
    expect(prefix.rows.length).toBe(5);
    expect(prefix.total).toBe(referenceConcepts(loinc.data).filter((c) => c.code.startsWith("8716")).length);
    expect(loinc.searchCode("", 3).total).toBe(loinc.size);
    expect(loinc.searchCode("zzz", 3)).toEqual({ total: 0, rows: [] });

    const snomed = vocabPieceById("cs-snomed-ct-int-v1").systems.find((s) => s.uri === "http://snomed.info/sct")!;
    expect(snomed.size).toBeGreaterThan(300_000);
    const htn = snomed.lookup("38341003")!;
    expect(htn.display).toBe("Hypertensive disorder");
    expect(htn.fsn).toBe("Hypertensive disorder, systemic arterial (disorder)");

    const ref = referenceConcepts(snomed.data);
    const q = "HyperTensive";
    const expected = ref
      .map((c, i) => ({ c, i }))
      .filter(({ c }) => c.pt.toLowerCase().includes(q.toLowerCase()) || (c.mode === 1 && c.fsn!.toLowerCase().includes(q.toLowerCase())));
    const found = snomed.searchDisplay(q, 10);
    expect(found.total).toBe(expected.length);
    expect(found.rows.map((r) => r.ordinal)).toEqual(expected.slice(0, 10).map((e) => e.i));
    expect(snomed.searchDisplay("", 2).total).toBe(snomed.size);
    expect(snomed.searchDisplay("no such display xyzzy", 5)).toEqual({ total: 0, rows: [] });
  });

  test("hot_ordinals decode and resolve to codes in each manifest's stacked vocab", () => {
    const manifests = [...pieces.values()].filter((p): p is ManifestPiece => p.kind === "manifest");
    let resolved = 0;
    for (const m of manifests) {
      const vocabInput = (m.obj.vocab ?? []).map((sha) => ({ piece: pieces.get(sha) as VocabPiece, sha256: sha }));
      expect(vocabInput.every((v) => v.piece?.kind === "vocab")).toBe(true);
      const priors = (m.obj.prior ?? []).map((sha) => pieces.get(sha) as PriorPiece);
      const uris = new Set(priors.flatMap((p) => Object.keys(p.hotOrdinals)));
      for (const uri of uris) {
        const stacked = stackVocabSystem(uri, vocabInput);
        const merged = mergeHotOrdinals(priors, uri);
        for (const p of priors) {
          const list = p.hotOrdinals[uri];
          if (list?.mode === "sorted") {
            for (let i = 1; i < list.ordinals.length; i++) expect(list.ordinals[i]!).toBeGreaterThanOrEqual(list.ordinals[i - 1]!);
          }
        }
        for (const hit of stacked.resolveOrdinals(merged)) {
          if (!hit) throw new Error(`${m.id}: ${uri} ordinal out of range (total ${stacked.totalCount})`);
          const seg = stacked.segments[hit.segmentIndex]!;
          expect(hit.globalOrdinal).toBe(seg.baseOrdinal + hit.localOrdinal);
          // Round trip: the code looks up to the same (first-segment) position.
          expect(stacked.lookup(hit.concept.code)?.globalOrdinal).toBe(hit.globalOrdinal);
          resolved++;
        }
      }
    }
    expect(resolved).toBeGreaterThan(1000);
  });

  test("stacking: segments in manifest order, cumulative base ordinals, repeated pieces once", () => {
    const loincPiece = vocabPieceById("cs-loinc-v1");
    const extra = [...pieces.values()].find(
      (p): p is VocabPiece => p.kind === "vocab" && p !== loincPiece && p.systems.some((s) => s.uri === "http://loinc.org" && s.size > 0),
    );
    const input = [{ piece: loincPiece }, ...(extra ? [{ piece: extra }] : []), { piece: loincPiece }];
    const stacked = stackVocabSystem("http://loinc.org", input);
    const loincSize = loincPiece.systems.find((s) => s.uri === "http://loinc.org")!.size;
    expect(stacked.segments[0]!.baseOrdinal).toBe(0);
    expect(stacked.segments.length).toBe(extra ? 2 : 1);
    if (extra) {
      expect(stacked.segments[1]!.baseOrdinal).toBe(loincSize);
      expect(stacked.resolveOrdinal(loincSize)?.segmentIndex).toBe(1);
    }
    expect(stacked.resolveOrdinal(stacked.totalCount)).toBeNull();
    expect(stacked.resolveOrdinal(0)?.concept.code).toBe("1-8");
  });

  test("ordinal list modes and envelope errors", () => {
    expect([...decodeOrdinalList(new Uint8Array([0, 3, 5, 1, 130, 1])).ordinals]).toEqual([5, 6, 136]);
    expect(decodeOrdinalList(new Uint8Array([1, 2, 9, 3]))).toEqual({ mode: "ranked", ordinals: new Uint32Array([9, 3]) });
    expect(() => decodeOrdinalList(new Uint8Array([2, 0]))).toThrow("mode");
    expect(() => parseMkv1Envelope(new Uint8Array([1, 2, 3, 4, 5, 6, 7]))).toThrow("magic");
    expect(() => parseMkv1Envelope(new Uint8Array([0x4d, 0x4b, 0x56, 0x31, 1, 9, 0]))).toThrow("kind");
    expect(() => readTextModelSummary(new Uint8Array([1, 2, 3, 4]))).toThrow("TM01");
  });
});
