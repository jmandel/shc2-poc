// The "For developers" page and its runnable example, written at build time. The example model is
// encoded here with the real codec, so the numbers on the page are the codec's; the same JavaScript
// shown on the page runs on developers/example/ against the published module and library (the
// site's checks compare its result with the card made here).

import { decodeCard, encodeModel, load } from "../codecs/cycle-year/codec-host.ts";
import { pack } from "../src/card.ts";
import { bytesToDigits, SCHEME, toViewerQr, VIEWER } from "../src/transport.ts";
import { capacity } from "./shared/qrfit.ts";
import { esc, num, page } from "./layout.ts";

/** A small, real input model: one month, five days of bleeding, pain, a symptom, three nights of sleep. */
export const EXAMPLE_MODEL = {
  start: "2026-11-01",
  days: 30,
  bleeding: ["heavy", "moderate", "moderate", "light", "spotting"],
  pain: [6, 4, 2],
  symptoms: [["431416001"], ["431416001"]],
  sleep: [430, 455, 410],
};

/** The model, one field per line; with quoted keys it is the JSON a developer would send. */
const literal = (json: boolean) => "{\n" + Object.entries(EXAMPLE_MODEL).map(([k, v]) => `  ${json ? JSON.stringify(k) : k}: ${JSON.stringify(v)}`).join(",\n") + "\n}";

const PROD = VIEWER.replace(/#$/, ""); // https://joshuamandel.com/shc2-poc/

/** The example's code, with the site's address and the library's address filled in. */
export function exampleCode(site: string, lib: string): string {
  return `import { bytesToDigits, digitsToBytes, encodeQr, qrToSvg, parse, runCodec } from "${lib}";

const SITE = "${site}";

// 1. The input model: the facts, one value per day per series (see the model document).
const model = ${literal(false)};

// 2. Load the codec by its registry id (1, cycle-year) and encode the model.
const wasm = new Uint8Array(await (await fetch(SITE + "codecs/1.wasm")).arrayBuffer());
const { instance } = await WebAssembly.instantiate(wasm, {}); // no imports: it can only compute
const { memory, shc_alloc, shc_encode } = instance.exports;
const json = new TextEncoder().encode(JSON.stringify(model));
const ptr = shc_alloc(json.length);
new Uint8Array(memory.buffer, ptr, json.length).set(json);
const at = shc_encode(ptr, json.length); // a 12-byte record: status, output pointer, output length
const rec = new DataView(memory.buffer, at, 12);
const status = rec.getInt32(0, true);
const output = new Uint8Array(memory.buffer, rec.getUint32(4, true), rec.getUint32(8, true)).slice();
if (status !== 0) {
  // 1 MALFORMED, 2 UNSUPPORTED, 3 LIMIT; the message starts with the field at fault
  throw new Error(\`refused (\${status}): \${new TextDecoder().decode(output)}\`);
}

// 3. The card: the codec reference (id 1 is the single byte 0x01), then the codec's input.
const card = new Uint8Array([1, ...output]);

// 4. The QR text: the site's address, "#shc2:/", then 17 digits for every 7 bytes.
const prefix = SITE + "#shc2:/";
const digits = bytesToDigits(card);
const qr = encodeQr([{ mode: "byte", data: prefix }, { mode: "numeric", data: digits }], { ecLevel: "L" });
const svg = qrToSvg(qr); // an <svg> string: dark modules on white, with the quiet zone

// Receiving: digits -> card -> codec by id -> FHIR Bundle.
const received = parse(digitsToBytes(digits)); // { codec: { id: 1 }, input }
const { bundle } = await runCodec(wasm, received.input); // checks the module, runs a fresh instance
`;
}

export interface DevFacts { cardBytes: number; digits: string; entries: number; bundleBytes: number; qrVersion: number; refusals: { change: string; message: string }[] }

export async function developerPages(): Promise<{ index: string; example: string; facts: DevFacts }> {
  const mod = await load();
  const enc = encodeModel(mod, JSON.stringify(EXAMPLE_MODEL));
  if (enc.status !== 0) throw new Error(`the developer example model is refused: ${enc.text}`);
  const dec = decodeCard(mod, enc.bytes);
  if (dec.status !== 0) throw new Error(`the developer example card does not decode: ${dec.text}`);
  const card = pack({ codec: { id: 1 }, input: enc.bytes });
  const digits = bytesToDigits(card);
  const qr = toViewerQr(card, { ecLevel: "L" });
  const refusals = [
    { change: `bleeding: ["gushing"]`, model: { ...EXAMPLE_MODEL, bleeding: ["gushing"] } },
    { change: `pain: [11]`, model: { ...EXAMPLE_MODEL, pain: [11] } },
    { change: `days: 500`, model: { ...EXAMPLE_MODEL, days: 500 } },
  ].map((r) => {
    const out = encodeModel(mod, JSON.stringify(r.model));
    if (out.status === 0) throw new Error(`expected the codec to refuse ${r.change}`);
    return { change: r.change, message: `${["OK", "MALFORMED", "UNSUPPORTED", "LIMIT"][out.status]}: ${out.text}` };
  });
  const facts: DevFacts = { cardBytes: card.length, digits, entries: JSON.parse(dec.text).entry.length, bundleBytes: dec.text.length, qrVersion: qr.version, refusals };
  const v40 = capacity(40, "viewer");

  const body = `<div class="pagehead">
<h1>For developers</h1>
<p class="lede">What an app does to show a year of tracking as one of these codes, and what an app does to read one.</p>
<p>The sending app fills in a small input model and calls the codec's encoder; it never builds FHIR or bytes by hand. The receiving app runs the same codec to get a FHIR Bundle. Both sides use one WebAssembly module, published here as <a href="../codecs/1.wasm"><code>codecs/1.wasm</code></a>.</p>
</div>

<section id="model">
<h2>1. Fill in the input model</h2>
<div class="prose">
<p>The <a href="../codecs/cycle-year/model/">cycle-year input model</a> has one value per day for each series (bleeding, pain, basal temperature, mucus, tests, mood, energy, sleep, pill), sets per day (symptoms, medications), intervals, procedures, custom series and an optional name and birth date. A series may be shorter than the window or absent; missing days mean “not recorded”. Concepts outside the built-in vocabulary are allowed and cost more.</p>
<p>A real example, one month:</p>
</div>
<pre tabindex="0"><code>${esc(literal(true))}</code></pre>
<p class="prose">The codec turns this into a card of ${num.format(facts.cardBytes)} bytes (${num.format(digits.length)} digits, a Version ${facts.qrVersion} QR code with this site's link in front), which decodes to a FHIR Bundle of ${num.format(facts.entries)} entries and ${num.format(facts.bundleBytes)} bytes. <code>431416001</code> is SNOMED CT “Menstrual cramp”, one of the built-in symptoms.</p>
</section>

<section id="encode">
<h2>2. Encode it and draw the QR code</h2>
<p class="prose">This runs in a browser as a JavaScript module. It loads the codec module and the site's small library, <a href="../lib/shc2.js"><code>lib/shc2.js</code></a> (digits, card framing, a codec host and a QR encoder, built from the repository's <code>src/</code>), encodes the model, and draws the code. The last two lines are the receiving side.</p>
<pre tabindex="0"><code>${esc(exampleCode(PROD, `${PROD}lib/shc2.js`))}</code></pre>
<p class="prose">For a link to send as text rather than a QR code, <code>toLinkText(card, SITE + "#")</code> writes the same card as <code>${SCHEME}b/</code> and base64url. It is shorter, but once sent it stays wherever the message is stored and cannot be taken back.</p>
<p class="prose"><a href="example/">Run this example</a>: the same code, loading the module and library from this site, with its result shown on the page.</p>
</section>

<section id="refusals">
<h2>3. Handle a refusal</h2>
<div class="prose">
<p>The encoder refuses a model it cannot represent exactly; it never drops or approximates a fact. The status says what kind of problem it is and the message starts with the field at fault, so an app can point at the value. For the example above:</p>
</div>
<div class="tablewrap"><table><thead><tr><th>Change to the model</th><th>What <code>shc_encode</code> returns</th></tr></thead><tbody>
${refusals.map((r) => `<tr><td><code>${esc(r.change)}</code></td><td><code>${esc(r.message)}</code></td></tr>`).join("")}
</tbody></table></div>
<p class="prose">LIMIT means the data is valid but too much for one card: more than ${num.format(v40)} bytes with this site's link in front (what Version 40 holds), a Bundle over 4 MiB, or more coding work than the format allows.</p>
</section>

<section id="receive">
<h2>4. Read a code</h2>
<ol class="dense prose">
<li>Take the text after <code>${SCHEME}</code>. An app that registers <code>${SCHEME}</code>, or recognises this site's link, ignores everything before it and shows the record in its own viewer, with no browser and nothing from this site: the mapping from card to FHIR is in the codec.</li>
<li>Turn the text into bytes. From a QR code it is digits: every 17 digits are one 7-byte block, and a shorter last group holds the remaining 1 to 6 bytes (<code>digitsToBytes</code>). From a link that was pasted or sent it is <code>b/</code> and base64url, about 45% shorter; <code>cardBytesFromText</code> reads either form. A QR code must use the digits, which every scanner returns unchanged.</li>
<li>Read the codec reference: a registry id as a variable-length integer, or a zero byte and the module's SHA-256 (<code>parse</code>).</li>
<li>Find the module for that id in the <a href="../reference/registry/">registry</a> (or bundle it with the app) and check its hash.</li>
<li>Run it as the <a href="../reference/codec-abi/">codec interface</a> describes: no imports, a fresh instance per card, the input through <code>shc_alloc</code>, then <code>shc_decode</code> (<code>runCodec</code>). Status 0 gives a FHIR R4 Bundle; any other status means the card cannot be read.</li>
<li>Treat the result as unsigned, patient-reported data. The first entry is the Patient; it is empty unless the card carries a name or birth date.</li>
</ol>
<p class="prose">A phone with no such app reads the code with its camera and opens this site's <a href="../view/">viewer</a>, which does the same steps in the browser.</p>
</section>

<section id="limits">
<h2>Limits and what is not available yet</h2>
<ul class="dense prose">
<li>One registered codec, cycle-year: a window of 1 to 400 days starting in 2000 to 2099, day precision, one value per day for each series, at most ${num.format(v40)} bytes of card with this site's link in front.</li>
<li>The codec runs wherever WebAssembly runs: browsers, Node, Bun, and WebAssembly runtimes for iOS and Android. There are no native iOS or Android encoder packages. The codec's Rust core could be compiled natively, but that has not been done.</li>
<li>Nothing is signed. The registry, its ids and the <code>${SCHEME}</code> prefix are provisional.</li>
</ul>
</section>`;

  const index = page({ title: "For developers: SHC vNext QR proof of concept", description: "How an app encodes a year of cycle tracking into a QR code with the cycle-year codec, and how an app reads one.", current: "developers", root: "../", body });

  const exampleBody = `<div class="pagehead"><h1>The developer example, running</h1>
<p class="prose">This page runs the code from <a href="../">For developers</a>, with the module and library loaded from this site.</p></div>
<p id="status" role="status">Running…</p>
<div id="qr" class="qr" style="max-width:20rem"></div>
<p class="digits" id="digits"></p>
<script type="module">
${exampleCode("../../", "../../lib/shc2.js").replace(`const SITE = "../../";`, `const SITE = new URL("../../", location.href).href;`)}
window.example = { cardBytes: card.length, digits, version: qr.version, entries: bundle.entry.length, firstEntry: bundle.entry[0].resource.resourceType };
document.getElementById("qr").innerHTML = svg.replace("<svg ", '<svg role="img" aria-label="QR code made by the example" ');
document.getElementById("digits").textContent = prefix + digits;
document.getElementById("status").textContent = \`Card: \${card.length} bytes, QR Version \${qr.version}. Read back: a FHIR Bundle of \${bundle.entry.length} entries.\`;
document.body.dataset.ready = "1";
</script>`;
  const example = page({ title: "The developer example, running", description: "The developer example's code, running against this site's codec module and library.", current: "developers", root: "../../", body: exampleBody });
  return { index, example, facts };
}
