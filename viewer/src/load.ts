/**
 * load.ts — the single input seam. Everything after loadBundle() works from the
 * returned Bundle alone.
 *
 * Sources:
 *  (a) #sample=<name>  a synthetic Bundle generated at build time (sample.ts +
 *      toBundle), embedded gzip-compressed in app.js: no network request.
 *  (b) a Bundle dropped or pasted as JSON (the page calls loadBundle with
 *      { kind: "json" }).
 *  (c) #shc2:/<digits>  a dense card: digits to bytes, find the codec named by the card among the
 *      registered codecs shipped with this page, run it in WebAssembly, and use the Bundle it returns.
 */
import { SAMPLES } from "./generated/samples.ts";
import { CODECS } from "./generated/codecs.ts";
import { digitsToBytes } from "../../src/transport.ts";
import { parse } from "../../src/card.ts";
import { runCodec } from "../../src/host.ts";

/** What is known about the card most recently decoded, for the page to state. */
export interface CardInfo { cardBytes: number; digits: number; codecId: number; codecName: string; bundleBytes: number; milliseconds: number }
export let lastCard: CardInfo | null = null;

export const SAMPLE_CARDS = new Map(SAMPLES.map((s) => [s.name, { digits: s.card, cardBytes: s.cardBytes, bundleBytes: s.bytes }]));

async function gunzipBytes(b64: string): Promise<Uint8Array> {
  const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
  const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream("gzip"));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

export type Source =
  | { kind: "sample"; name: string }
  | { kind: "json"; text: string }
  | { kind: "shc2"; digits: string }
  | { kind: "none" };

export const SAMPLE_LIST: { name: string; title: string }[] = SAMPLES.map(({ name, title }) => ({ name, title }));

/** Read the source named by the URL fragment (or query string). */
export function sourceFromLocation(loc: { hash: string; search: string } = location): Source {
  const frag = decodeURIComponent(loc.hash.replace(/^#/, ""));
  lastCard = null;
  if (frag.startsWith("shc2:/")) return { kind: "shc2", digits: frag.slice("shc2:/".length) };
  const params = new URLSearchParams(frag.includes("=") ? frag : loc.search);
  const name = params.get("sample");
  if (name) return { kind: "sample", name };
  return { kind: "none" };
}

async function gunzipBase64(b64: string): Promise<string> {
  const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
  const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream("gzip"));
  return await new Response(stream).text();
}

export class NoSource extends Error {}

export async function loadBundle(source: Source = sourceFromLocation(location)): Promise<any> {
  switch (source.kind) {
    case "sample": {
      const s = SAMPLES.find((x) => x.name === source.name);
      if (!s) throw new Error(`No sample named "${source.name}". Available: ${SAMPLES.map((x) => x.name).join(", ")}.`);
      return JSON.parse(await gunzipBase64(s.gz));
    }
    case "json": {
      let b: any;
      try { b = JSON.parse(source.text); } catch (e) { throw new Error(`Not valid JSON: ${(e as Error).message}`); }
      if (b?.resourceType !== "Bundle") throw new Error(`Expected a FHIR Bundle; got resourceType "${b?.resourceType ?? "none"}".`);
      return b;
    }
    case "shc2": {
      let card;
      try { card = parse(digitsToBytes(source.digits)); } catch (e) { throw new Error(`This is not a readable shc2:/ code: ${(e as Error).message}.`); }
      if (!("id" in card.codec)) throw new Error("This card names its codec by hash. This viewer only runs the registered codecs it ships with.");
      const id = card.codec.id;
      const codec = CODECS.find((c) => c.id === id);
      if (!codec) throw new Error(`This card needs codec ${id}, which this viewer does not have.`);
      const run = await runCodec(await gunzipBytes(codec.gz), card.input);
      lastCard = { cardBytes: card.input.length + 1, digits: source.digits.length, codecId: codec.id, codecName: codec.name, bundleBytes: run.outputBytes, milliseconds: run.milliseconds };
      return run.bundle;
    }
    case "none":
      throw new NoSource("No Bundle given.");
  }
}
