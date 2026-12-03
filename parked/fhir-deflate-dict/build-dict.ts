// Builds dict.bin, the preset DEFLATE dictionary for fhir-deflate-dict, from
// the "train" files of ../fhir-deflate/corpus.ts only.
//
//   bun build-dict.ts [budgetBytes=4096] [outPath=dict.bin]
//
// Method (all choices fixed before looking at held-out sizes):
//  1. Samples. Each training Bundle is split into samples: one per entry
//     (the {"fullUrl":..,"resource":{..}} text) plus the Bundle's own head
//     (its JSON up to and including `"entry":[`). A preset dictionary only
//     pays for the first occurrence of a string in a message, so what counts
//     is in how many samples a string appears, not how often.
//  2. Candidates. The minified JSON is tokenised (punctuation, strings,
//     numbers, literals) and every run of 1..32 consecutive tokens that is
//     4..200 bytes long is a candidate. Runs containing an instance-shaped
//     string are excluded: a UUID, a date or date-time, or a string over 64
//     bytes that is not a URL (narrative XHTML, base64). Those are per-record
//     values that cannot recur in someone else's data.
//     A candidate must also recur: appear in at least two samples (the
//     Bundle head, of which each document has one, is exempt). This keeps out
//     one-off values such as an organisation's street address.
//  3. Score = df x (bytes - 3), where df sums, over training documents, the
//     fraction of that document's samples containing the candidate (so each
//     document has equal weight however many entries it has), and bytes - 3
//     approximates what a match saves over literals.
//  4. Greedy selection on marginal gain: df x (number of the candidate's
//     8-byte substrings not already in the selection), recomputed lazily, so
//     overlapping and shifted variants of a chosen fragment stop counting.
//     Stop at the byte budget.
//  5. Order: ascending gain at selection time, so the most useful strings end up last, nearest
//     the data (short distances cost fewer extra bits), as zlib advises.

import { loadCorpus } from "../fhir-deflate/corpus.ts";

const TOKEN = /"(?:[^"\\]|\\.)*"|-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?|true|false|null|[{}\[\],:]/g;
const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;
const DATE = /^"\d{4}-\d{2}-\d{2}/;

function instanceShaped(tok: string): boolean {
  if (tok[0] !== '"') return false;
  if (UUID.test(tok) || DATE.test(tok)) return true;
  return tok.length > 66 && !/^"https?:\/\//.test(tok);
}

export interface Fragment { text: string; df: number; score: number }

export function samplesOf(bundleJson: string): string[] {
  const b = JSON.parse(bundleJson);
  const head = bundleJson.slice(0, bundleJson.indexOf('"entry":[') + '"entry":['.length);
  return [head, ...(b.entry ?? []).map((e: unknown) => JSON.stringify(e))];
}

export function buildDictionary(trainDocs: string[], budget: number): { dict: Uint8Array; picked: Fragment[] } {
  const stats = new Map<string, number>(); // candidate -> df
  const count = new Map<string, number>(); // candidate -> samples containing it (all documents)
  const inHead = new Set<string>();
  for (const doc of trainDocs) {
    const samples = samplesOf(doc);
    const perDoc = new Map<string, number>();
    for (const [k, s] of samples.entries()) {
      const toks = s.match(TOKEN) ?? [];
      const seen = new Set<string>();
      for (let i = 0; i < toks.length; i++) {
        let text = "";
        for (let j = i; j < toks.length && j < i + 32; j++) {
          if (instanceShaped(toks[j]!)) break;
          text += toks[j];
          if (text.length > 200) break;
          if (text.length >= 4) seen.add(text);
        }
      }
      for (const t of seen) {
        perDoc.set(t, (perDoc.get(t) ?? 0) + 1);
        count.set(t, (count.get(t) ?? 0) + 1);
        if (k === 0) inHead.add(t);
      }
    }
    for (const [t, n] of perDoc) stats.set(t, (stats.get(t) ?? 0) + n / samples.length);
  }
  const ranked: Fragment[] = [...stats].filter(([t]) => count.get(t)! >= 2 || inHead.has(t)).map(([text, df]) => ({ text, df, score: df * (Buffer.byteLength(text) - 3) }));
  ranked.sort((a, b) => b.score - a.score || (a.text < b.text ? -1 : 1));

  // Lazy greedy on marginal gain: a candidate's gain counts only its D-byte
  // substrings that the selection does not already contain, so shifted and
  // overlapping variants of a chosen fragment lose their value once it is in.
  const D = 8;
  const covered = new Set<string>();
  const gain = (c: Fragment) => {
    let fresh = 0;
    for (let i = 0; i + D <= c.text.length; i++) if (!covered.has(c.text.slice(i, i + D))) fresh++;
    return c.df * fresh;
  };
  const picked: Fragment[] = [];
  let size = 0;
  const queue = ranked.filter((c) => c.text.length >= D).map((c) => ({ c, g: c.score }));
  while (queue.length && size < budget - D) {
    // pop the best (queue kept sorted descending by stale gain)
    const top = queue.shift()!;
    const g = gain(top.c);
    if (g <= 0) continue;
    if (queue.length && g < queue[0]!.g) {
      // re-insert with its updated gain
      let lo = 0, hi = queue.length;
      while (lo < hi) { const mid = (lo + hi) >> 1; if (queue[mid]!.g > g) lo = mid + 1; else hi = mid; }
      queue.splice(lo, 0, { c: top.c, g });
      continue;
    }
    const len = Buffer.byteLength(top.c.text);
    if (size + len > budget) continue;
    picked.push({ ...top.c, score: g });
    size += len;
    for (let i = 0; i + D <= top.c.text.length; i++) covered.add(top.c.text.slice(i, i + D));
  }
  picked.sort((a, b) => a.score - b.score || (a.text < b.text ? -1 : 1));
  return { dict: new TextEncoder().encode(picked.map((p) => p.text).join("")), picked };
}

if (import.meta.main) {
  const budget = Number(process.argv[2] ?? 4096);
  const out = process.argv[3] ?? new URL("./dict.bin", import.meta.url).pathname;
  const corpus = await loadCorpus();
  const train = corpus.filter((f) => f.role === "train");
  const { dict, picked } = buildDictionary(train.map((f) => f.json), budget);
  await Bun.write(out, dict);
  console.log(`training: ${train.map((f) => f.name).join(", ")}`);
  console.log(`${picked.length} fragments, ${dict.length} bytes -> ${out}`);
  for (const p of picked.slice(-15).reverse()) console.log(`  ${p.score.toFixed(1).padStart(7)}  ${p.text.slice(0, 110)}`);
}
