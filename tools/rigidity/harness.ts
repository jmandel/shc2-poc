// Core of the rigidity harness: encode/decode one variant and check it, then sweep a target.

import { decodeLocalMerkle, encodeLocalMerkle, getLocalMerkleRuntime } from "../../src/merkle-local.ts";
import { MerkleWasmDecoder, MerkleWasmEncoder } from "../../src/merkle-wasm.ts";
import { prepareBundle } from "../../src/prepare.ts";
import { diffLex, parseLex, type LexDiff } from "./json-lex.ts";
import { ctxFor, type Perturbation } from "./perturbations.ts";
import type { Sample } from "./samples.ts";

export type Mode = "verbatim" | "compact";
export type Variant = "base" | "test" | "control";
export type Status = "ok" | "n/a" | "skipped" | "encode_error" | "decode_error" | "mismatch" | "number_form";

export interface Row {
  pack: string;
  sample: string;
  perturbation: string;
  group: string;
  variant: Variant;
  mode: Mode;
  status: Status;
  cardBytes: number | null;
  jsonBytes: number | null;
  error: string;
}

/** Stable CSV column order: keep it fixed so runs can be compared over time. */
export const CSV_COLUMNS = ["pack", "sample", "perturbation", "group", "variant", "mode", "status", "card_bytes", "json_bytes", "error"] as const;

export interface Failure {
  row: Row;
  inputText: string;
  expectedText: string;
  diffs: LexDiff[];
}

export interface MeasureResult {
  status: Status;
  cardBytes: number | null;
  jsonBytes: number;
  error: string;
  diffs: LexDiff[];
  inputText: string;
  expectedText: string;
}

/**
 * A WASM trap (Rust panic) leaves that instance unusable: every later call through it fails too.
 * After any encode/decode error, swap fresh instances into the shared runtime so one bad card does
 * not turn every later measurement into a failure.
 */
export async function resetWasm(): Promise<void> {
  const rt = await getLocalMerkleRuntime();
  rt.decoder = await MerkleWasmDecoder.create({ wasmBytes: rt.decodeWasmBytes });
  rt.encoder = await MerkleWasmEncoder.create({ wasmBytes: rt.encodeWasmBytes });
}

function cardText(bundleOrText: any, shlink: any): string {
  const b = typeof bundleOrText === "string" ? bundleOrText : JSON.stringify(bundleOrText);
  return shlink === undefined ? `{"bundle":${b}}` : `{"bundle":${b},"shlink":${JSON.stringify(shlink)}}`;
}

/**
 * Encodes card contents with the Pack, decodes, and compares the decoded document with what the
 * encoder was given (after prepare, in compact mode). Member order is ignored (the decoder sorts
 * keys); number spelling is not.
 */
export async function measure(bundleOrText: any, shlink: any, pack: string, mode: Mode): Promise<MeasureResult> {
  const inputText = cardText(bundleOrText, shlink);
  let expectedText = inputText;
  let encodeInput: unknown = inputText;
  const res: MeasureResult = { status: "ok", cardBytes: null, jsonBytes: Buffer.byteLength(inputText), error: "", diffs: [], inputText, expectedText };
  let card: Uint8Array;
  try {
    if (mode === "compact") {
      const rt = await getLocalMerkleRuntime();
      const prepared = prepareBundle(JSON.parse(inputText), { mode: "compact" }, { wasmEncoder: rt.encoder });
      expectedText = JSON.stringify(prepared.bundle);
      encodeInput = expectedText;
      res.expectedText = expectedText;
    }
    // Verbatim prepare is the identity, so the text goes to the encoder as is (keeps number spelling).
    const enc = await encodeLocalMerkle(encodeInput, pack);
    card = enc.cardRaw;
    res.cardBytes = card.length;
  } catch (e) {
    await resetWasm();
    return { ...res, status: "encode_error", error: String((e as Error)?.message ?? e).slice(0, 300) };
  }
  let decText: string;
  try {
    decText = (await decodeLocalMerkle(card)).text;
  } catch (e) {
    await resetWasm();
    return { ...res, status: "decode_error", error: String((e as Error)?.message ?? e).slice(0, 300) };
  }
  let diffs: LexDiff[];
  try {
    diffs = diffLex(parseLex(expectedText), parseLex(decText));
  } catch (e) {
    return { ...res, status: "decode_error", error: `decoded text is not JSON: ${(e as Error).message}` };
  }
  if (diffs.length) {
    res.diffs = diffs;
    res.status = diffs.every((d) => d.numberForm) ? "number_form" : "mismatch";
    res.error = diffs.slice(0, 3).map((d) => `${d.path}: ${d.expected} -> ${d.actual}`).join("; ").slice(0, 300);
  }
  return res;
}

export interface SweepOptions {
  pack: string;
  label: string;
  samples: Sample[];
  perturbations: Perturbation[];
  modes: Mode[];
  seed: number;
  onRow?: (row: Row) => void;
  onFailure?: (f: Failure) => void;
}

/** Every sample x (base, each perturbation's test and control) x mode, sequentially. */
export async function sweep(opts: SweepOptions): Promise<Row[]> {
  const rows: Row[] = [];
  const push = (r: Row) => {
    rows.push(r);
    opts.onRow?.(r);
  };
  for (const s of opts.samples) {
    const baseJson = JSON.stringify(s.bundle);
    const run = async (pert: Perturbation | null, variant: Variant, input: any) => {
      for (const mode of opts.modes) {
        const row: Row = {
          pack: opts.label, sample: s.name, perturbation: pert?.name ?? "(none)", group: pert?.group ?? "",
          variant, mode, status: "ok", cardBytes: null, jsonBytes: null, error: "",
        };
        const unchanged = input === null || input === undefined || (typeof input !== "string" && JSON.stringify(input) === baseJson);
        if (variant !== "base" && unchanged) {
          push({ ...row, status: "n/a" });
          continue;
        }
        if (typeof input === "string" && mode === "compact") {
          push({ ...row, status: "skipped", error: "spelling-level variation: verbatim only" });
          continue;
        }
        const m = await measure(input, s.shlink, opts.pack, mode);
        const full: Row = { ...row, status: m.status, cardBytes: m.cardBytes, jsonBytes: m.jsonBytes, error: m.error };
        push(full);
        if (m.status !== "ok") opts.onFailure?.({ row: full, inputText: m.inputText, expectedText: m.expectedText, diffs: m.diffs });
      }
    };
    // One variant in memory at a time: some samples are megabytes of JSON.
    await run(null, "base", s.bundle);
    for (const p of opts.perturbations) {
      await run(p, "test", p.apply(s.bundle, ctxFor(s.name, p.name, "test", opts.seed)));
      if (p.control) await run(p, "control", p.control(s.bundle, ctxFor(s.name, p.name, "control", opts.seed)));
    }
  }
  return rows;
}
