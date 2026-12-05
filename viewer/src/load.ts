/**
 * load.ts — the single input seam. Everything after loadBundle() works from the
 * returned Bundle alone.
 *
 * Sources:
 *  (a) #sample=<name>  a synthetic Bundle generated at build time (sample.ts +
 *      toBundle), embedded gzip-compressed in app.js: no network request.
 *  (b) a Bundle dropped or pasted as JSON (the page calls loadBundle with
 *      { kind: "json" }): parsed here, then read by the lifter (paste.ts); the page draws the
 *      Bundle the codec writes for the lifted record, never the pasted JSON itself.
 *  (c) #shc2:/<digits> (the QR form) or #shc2:/b/<base64url> (the link form)  a dense card: text to bytes, find the codec named by the card among the
 *      registered codecs shipped with this page, run it in WebAssembly, and use the Bundle it returns.
 */
import { SAMPLES } from "./generated/samples.ts";
import { CODECS } from "./generated/codecs.ts";
import { CARDS } from "./generated/cards.ts";
import { EXTENSIONS, type ExtensionCodecEntry, type ExtensionSampleEntry } from "./generated/extensions.ts";
import { cardBytesFromText, digitsToBytes, SCHEME } from "../../src/transport.ts";
import { parse } from "../../src/card.ts";
import { CodecError, hex, runCodec, sha256 } from "../../src/host.ts";
import { compile, decodeInput } from "../../site/shared/codec.ts";

export { EXTENSIONS, type ExtensionCodecEntry, type ExtensionSampleEntry };

/** What is known about the card most recently decoded, for the page to state. */
export interface CardInfo { bytes: Uint8Array; cardBytes: number; digits: number; codecId: number | null; codecName: string; codecSha256: string; bundleBytes: number; milliseconds: number }
export let lastCard: CardInfo | null = null;
/** The exact minified JSON text of the Bundle most recently loaded: for a card, the codec's own output byte for byte;
 *  for a sample, the build's Bundle (which the build checks equals the codec's output). Empty for a pasted Bundle (see paste.ts). */
export let lastText = "";

export const SAMPLE_CARDS = new Map(CARDS.map((c) => [c.name, { digits: c.card, cardBytes: c.cardBytes, bundleBytes: SAMPLES.find((s) => s.name === c.name)!.bytes }]));

/** In-memory cache of SHA-256 verified extension codec WASM binaries, keyed by lowercase hex digest. */
const extensionWasmCache = new Map<string, Uint8Array>();

async function loadExtensionWasm(ext: ExtensionCodecEntry): Promise<Uint8Array> {
  const cached = extensionWasmCache.get(ext.sha256);
  if (cached) return cached;

  let wasm: Uint8Array;
  if (typeof location !== "undefined" && /^https?:/.test(location.href)) {
    const url = new URL(`../codecs/sha256/${ext.sha256}.wasm`, location.href);
    let res: Response;
    try {
      res = await fetch(url);
    } catch (e) {
      throw new CardError(`Could not fetch the ${ext.name} extension codec (${ext.sha256.slice(0, 12)}…): ${(e as Error).message}`);
    }
    if (!res.ok) {
      throw new CardError(`Could not load the ${ext.name} extension codec (${ext.sha256.slice(0, 12)}…): server returned HTTP ${res.status}.`);
    }
    wasm = new Uint8Array(await res.arrayBuffer());
  } else {
    const bunRuntime = (globalThis as { Bun?: { file: (path: URL) => { arrayBuffer: () => Promise<ArrayBuffer> } } }).Bun;
    if (!bunRuntime) {
      throw new CardError(`Cannot load extension codec ${ext.name} (${ext.sha256.slice(0, 12)}…) in this environment.`);
    }
    const fileUrl = new URL(`../../codecs/${ext.name}/${ext.name}.wasm`, import.meta.url);
    wasm = new Uint8Array(await bunRuntime.file(fileUrl).arrayBuffer());
  }

  const actual = hex(await sha256(wasm));
  if (actual !== ext.sha256) {
    throw new CardError(`The ${ext.name} extension codec failed SHA-256 verification (expected ${ext.sha256.slice(0, 12)}…, got ${actual.slice(0, 12)}…). Refusing to run it.`);
  }

  extensionWasmCache.set(ext.sha256, wasm);
  return wasm;
}

async function gunzipBytes(b64: string): Promise<Uint8Array> {
  const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
  const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream("gzip"));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

/** The cycle-log codec, compiled once: the paste path encodes the lifted record with it and decodes the card. */
let cycleLog: Promise<WebAssembly.Module> | null = null;
export function codecModule(): Promise<WebAssembly.Module> {
  const c = CODECS.find((x) => x.name === "cycle-log");
  if (!c) return Promise.reject(new Error("the cycle-log codec is not registered with this viewer"));
  return (cycleLog ??= gunzipBytes(c.gz).then(compile));
}

export type Source =
  | { kind: "sample"; name: string }
  | { kind: "json"; text: string }
  | { kind: "shc2"; digits: string }
  /** a fragment that is none of the above: said so, rather than silently showing the index */
  | { kind: "unknown"; fragment: string }
  | { kind: "none" };

export const SAMPLE_LIST: { name: string; title: string }[] = SAMPLES.map(({ name, title }) => ({ name, title }));

/** Read the source named by the URL fragment (or query string). */
export function sourceFromLocation(loc: { hash: string; search: string } = location): Source {
  let frag = loc.hash.replace(/^#/, "");
  try { frag = decodeURIComponent(frag); } catch { /* keep it as typed; a malformed escape is reported below */ }
  if (frag.startsWith("shc2:/")) return { kind: "shc2", digits: frag.slice("shc2:/".length) };
  const params = new URLSearchParams(frag.includes("=") ? frag : loc.search);
  const name = params.get("sample");
  if (name) return { kind: "sample", name };
  if (frag.trim()) return { kind: "unknown", fragment: frag };
  return { kind: "none" };
}

async function gunzipBase64(b64: string): Promise<string> {
  const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
  const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream("gzip"));
  return await new Response(stream).text();
}

export class NoSource extends Error {}
/** A fragment the viewer does not recognise. */
export class UnknownLink extends Error {}
/** The message for a card whose check fails: cut short or changed on the way. */
export const CHECK_FAILED = "This code or link is incomplete or was changed on the way, so the record cannot be trusted and is not shown. Scan the code again, or copy the whole link again.";

/** A QR card that could not be opened; the message says why in plain terms. */
export class CardError extends Error {}

/** The text after "shc2:/" -> card bytes, with each way it can fail put in plain terms. */
function cardText(body: string): Uint8Array {
  if (body.startsWith("b/")) {
    if (body.length === 2) throw new CardError(`The link has nothing after "${SCHEME}b/"; the text that holds the record is missing.`);
    try { return cardBytesFromText(SCHEME + body); }
    catch (e) {
      const m = (e as Error).message;
      if (/not base64url/.test(m)) throw new CardError(`The link must contain only letters, digits, "-" and "_" after "${SCHEME}b/", but this one has other characters. It may have been copied incompletely or changed by the program it passed through.`);
      // a wrong length or undecodable text: the link was cut off or changed, as with a failed check
      throw new CardError(CHECK_FAILED);
    }
  }
  return digitsToBytes(body);
}

/** The text after "shc2:/" -> card, with each way it can fail put in plain terms. */
function readCard(digits: string) {
  if (!digits) throw new CardError(`The code has nothing after "${"shc2:/"}"; the digits that hold the record are missing.`);
  let bytes: Uint8Array;
  try { bytes = cardText(digits); }
  catch (e) {
    if (e instanceof CardError) throw e;
    const m = (e as Error).message;
    if (/not a digit string/.test(m)) throw new CardError("The code must be digits only after \"shc2:/\", but this one contains other characters. It may have been copied incompletely or edited.");
    // a wrong length or out-of-range digits: the code was cut off or changed, as with a failed check
    throw new CardError(CHECK_FAILED);
  }
  try { return { ...parse(bytes), bytes }; }
  catch (e) {
    const m = (e as Error).message;
    if (/card check failed|card is too short/.test(m)) throw new CardError(CHECK_FAILED);
    if (/truncated codec reference/.test(m)) throw new CardError("The card is empty: it does not even say which codec reads it.");
    if (/truncated codec hash/.test(m)) throw new CardError("The card names its codec by a hash, but the hash is cut off. The code is incomplete.");
    throw new CardError("The card's codec number is malformed; the code is damaged.");
  }
}

/** What a codec failure means for the person holding the card. */
function codecFailure(name: string, e: unknown): string {
  if (e instanceof CodecError) {
    const said = e.message ? ` (codec message: ${e.message})` : "";
    switch (e.status) {
      case "MALFORMED": return `The ${name} codec could not read this card: it is damaged, cut off, or was not made for this codec${said}.`;
      case "UNSUPPORTED": return `This card uses a version or feature of ${name} that the codec shipped with this viewer does not support${said}.`;
      case "LIMIT": return `The record on this card would be larger than this viewer allows${said}.`;
      default: return `The viewer stopped the ${name} codec: ${e.message}.`;
    }
  }
  // A trap inside the module (or anything else thrown while running it) counts as a damaged card.
  return `The ${name} codec failed while reading this card, which means the card is damaged or was not made for this codec.`;
}

export async function loadBundle(source: Source = sourceFromLocation(location)): Promise<any> {
  lastCard = null;
  lastText = "";
  switch (source.kind) {
    case "sample": {
      const s = SAMPLES.find((x) => x.name === source.name);
      if (!s) throw new Error(`No sample named "${source.name}". Available: ${SAMPLES.map((x) => x.name).join(", ")}.`);
      lastText = await gunzipBase64(s.gz);
      return JSON.parse(lastText);
    }
    case "json": {
      let b: any;
      try { b = JSON.parse(source.text); } catch (e) { throw new Error(`Not valid JSON: ${(e as Error).message}`); }
      if (b?.resourceType !== "Bundle") throw new Error(`Expected a FHIR Bundle; got resourceType "${b?.resourceType ?? "none"}".`);
      // not drawn as given: the page reads it with the lifter and draws the codec's Bundle for the result (paste.ts)
      return b;
    }
    case "shc2": {
      const card = readCard(source.digits);
      let codecId: number | null;
      let codecName: string;
      let codecSha256: string;
      let wasm: Uint8Array;
      if ("id" in card.codec) {
        const id = card.codec.id;
        const codec = CODECS.find((c) => c.id === id);
        if (!codec) throw new CardError(`This card needs codec number ${id}, which is not registered with this viewer (it has ${CODECS.map((c) => `number ${c.id}, ${c.name}`).join("; ")}).`);
        codecId = codec.id;
        codecName = codec.name;
        codecSha256 = codec.sha256;
        wasm = await gunzipBytes(codec.gz);
      } else {
        const digest = hex(card.codec.sha256);
        const codec = CODECS.find((c) => c.sha256 === digest);
        if (codec) {
          codecId = codec.id;
          codecName = codec.name;
          codecSha256 = codec.sha256;
          wasm = await gunzipBytes(codec.gz);
        } else {
          const ext = EXTENSIONS.find((e) => e.sha256 === digest);
          if (!ext) {
            throw new CardError(`This card names its codec by a SHA-256 hash (${digest.slice(0, 12)}…) instead of a registered number. This viewer runs only its registered codecs and published extension codecs, so it cannot open this card.`);
          }
          codecId = null;
          codecName = ext.name;
          codecSha256 = digest;
          wasm = await loadExtensionWasm(ext);
        }
      }
      let run;
      try { run = await runCodec(wasm, card.input); }
      catch (e) { throw new CardError(codecFailure(codecName, e)); }
      // runCodec checked the module and the output and parsed it; keep the codec's own text as well, from a second fresh instance.
      const again = await decodeInput(await compile(wasm), card.input);
      if (again.status !== 0 || again.bytes.length !== run.outputBytes) throw new CardError(codecFailure(codecName, new Error("the codec gave different output on a second run")));
      lastText = again.text;
      lastCard = { bytes: card.bytes, cardBytes: card.bytes.length, digits: source.digits.length, codecId, codecName, codecSha256, bundleBytes: run.outputBytes, milliseconds: run.milliseconds };
      return run.bundle;
    }
    case "unknown":
      throw new UnknownLink(`The part of the link after "#" ("${source.fragment.length > 40 ? source.fragment.slice(0, 40) + "…" : source.fragment}") is not a card, a sample or anything else this viewer opens. A card's link has "${SCHEME}" after the "#".`);
    case "none":
      throw new NoSource("No Bundle given.");
  }
}
