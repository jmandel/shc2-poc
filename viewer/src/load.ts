/**
 * load.ts — the single input seam. Everything after loadBundle() works from the
 * returned Bundle alone.
 *
 * Sources:
 *  (a) #sample=<name>  a synthetic Bundle generated at build time (sample.ts +
 *      toBundle), embedded gzip-compressed in app.js: no network request.
 *  (b) a Bundle dropped or pasted as JSON (the page calls loadBundle with
 *      { kind: "json" }).
 *  (c) #shc2:/<digits>  NOT IMPLEMENTED: decode with the WebAssembly codec.
 */
import { SAMPLES } from "./generated/samples.ts";

export type Source =
  | { kind: "sample"; name: string }
  | { kind: "json"; text: string }
  | { kind: "shc2"; digits: string }
  | { kind: "none" };

export const SAMPLE_LIST: { name: string; title: string }[] = SAMPLES.map(({ name, title }) => ({ name, title }));

/** Read the source named by the URL fragment (or query string). */
export function sourceFromLocation(loc: { hash: string; search: string } = location): Source {
  const frag = decodeURIComponent(loc.hash.replace(/^#/, ""));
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
    case "shc2":
      // (c) TODO: decode a dense card. Digits -> bytes (src/transport.ts digitsToBytes), parse the card
      // (src/card.ts) to find the codec, run the registered WebAssembly codec (src/host.ts runCodec), and
      // return its Bundle. Only this branch should need to change.
      throw new Error("Decoding shc2:/ codes is not implemented in this viewer yet.");
    case "none":
      throw new NoSource("No Bundle given.");
  }
}
