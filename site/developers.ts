// The "For developers" page and its runnable example, written at build time. The example model is
// encoded here with the real codec, so the numbers on the page are the codec's; the same JavaScript
// shown on the page runs on developers/example/ against the published module and library (the
// site's checks compare its result with the card made here).

import { decodeCard, encodeModel, load } from "../codecs/cycle-log/codec-host.ts";
import { pack } from "../src/card.ts";
import { bytesToDigits, SCHEME, toViewerQr, VIEWER } from "../src/transport.ts";
import { capacity } from "./shared/qrfit.ts";
import { esc, num, page } from "./layout.ts";
import { PAGE_NAMES } from "./shared/terms.ts";
import { readFileSync } from "node:fs";
import { join } from "node:path";

/** The published teaching example: three months of bleeding days (codecs/cycle-log/examples). */
export const EXAMPLE_PATH = "codecs/cycle-log/examples/minimal-teaching.model.json";
const exampleText = readFileSync(join(import.meta.dir, "..", EXAMPLE_PATH), "utf8");
export const EXAMPLE_MODEL = JSON.parse(exampleText);

const PROD = VIEWER.replace(/#$/, ""); // https://lab.smarthealth.cards/
const registryCodecs = JSON.parse(readFileSync(join(import.meta.dir, "..", "registry.json"), "utf8")).codecs as {
  id: number;
  name: string;
}[];
const FHIR_GENERIC_ID = registryCodecs.find((c) => c.name === "fhir-generic")!.id;
const CYCLE_LOG_ID = registryCodecs.find((c) => c.name === "cycle-log")!.id;
const hexByte = (n: number) => `0x${n.toString(16).padStart(2, "0")}`;

/** The example's code, with the site's address and the library's address filled in. */
export function exampleCode(site: string, lib: string): string {
  return `import { bytesToDigits, digitsToBytes, encodeQr, qrToSvg, pack, parse, runCodec } from "${lib}";

const SITE = "${site}";

// 1. The input model: readable built-in keywords, uniform { date, ... }[] arrays, FHIR CodeableConcept escapes, and dateTime (see the Input model page).
//    Here, the published teaching example; an app builds this object from its own data.
const model = await (await fetch(SITE + "${EXAMPLE_PATH}")).json();

// 2. Load the codec by its registry id (${CYCLE_LOG_ID}, cycle-log) and encode the model.
const wasm = new Uint8Array(await (await fetch(SITE + "codecs/${CYCLE_LOG_ID}.wasm")).arrayBuffer());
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

// 3. The card: the codec reference (id ${CYCLE_LOG_ID} is the single byte ${hexByte(CYCLE_LOG_ID)}), the codec's input, and a
//    2-byte check (the first 2 bytes of the SHA-256 of the rest), which pack() appends.
const card = pack({ codec: { id: ${CYCLE_LOG_ID} }, input: output });

// 4. The QR text: the site's address, "#shc2:/", then 17 digits for every 7 bytes.
const prefix = SITE + "#shc2:/";
const digits = bytesToDigits(card);
const qr = encodeQr([{ mode: "byte", data: prefix }, { mode: "numeric", data: digits }], { ecLevel: "L" });
const svg = qrToSvg(qr); // an <svg> string: dark modules on white, with the quiet zone

// Receiving: digits -> card -> codec by id -> FHIR Bundle.
const received = parse(digitsToBytes(digits)); // checks the check, then { codec: { id: ${CYCLE_LOG_ID} }, input }
const { bundle } = await runCodec(wasm, received.input); // checks the module, runs a fresh instance
console.log(\`card \${card.length} bytes, \${digits.length} digits, QR Version \${qr.version}; read back: \${bundle.entry.length} entries\`);
`;
}

export interface DevFacts { cardBytes: number; digits: string; entries: number; bundleBytes: number; qrVersion: number; refusals: { change: string; message: string }[] }

export async function developerPages(): Promise<{ index: string; example: string; facts: DevFacts }> {
  const mod = await load();
  const enc = encodeModel(mod, JSON.stringify(EXAMPLE_MODEL));
  if (enc.status !== 0) throw new Error(`the developer example model is refused: ${enc.text}`);
  const dec = decodeCard(mod, enc.bytes);
  if (dec.status !== 0) throw new Error(`the developer example card does not decode: ${dec.text}`);
  const card = pack({ codec: { id: CYCLE_LOG_ID }, input: enc.bytes });
  const digits = bytesToDigits(card);
  const qr = toViewerQr(card, { ecLevel: "L" });
  const refusals = [
    { change: `bleeding: [{ date: "2026-01-01", value: "gushing" }]`, model: { ...EXAMPLE_MODEL, bleeding: [{ date: "2026-01-01", value: "gushing" }] } },
    { change: `pain: [{ date: "2026-01-01", value: 11 }]`, model: { ...EXAMPLE_MODEL, pain: [{ date: "2026-01-01", value: 11 }] } },
    { change: `bleeding: [{ date: "2026-02-30", value: "light" }]`, model: { ...EXAMPLE_MODEL, bleeding: [{ date: "2026-02-30", value: "light" }] } },
  ].map((r) => {
    const out = encodeModel(mod, JSON.stringify(r.model));
    if (out.status === 0) throw new Error(`expected the codec to refuse ${r.change}`);
    return { change: r.change, message: `${["OK", "MALFORMED", "UNSUPPORTED", "LIMIT"][out.status]}: ${out.text}` };
  });
  const facts: DevFacts = { cardBytes: card.length, digits, entries: JSON.parse(dec.text).entry.length, bundleBytes: dec.text.length, qrVersion: qr.version, refusals };
  const v40 = capacity(40, "viewer");

  const body = `<div class="pagehead">
<h1>For developers</h1>
<p class="lede">What an app does to show a tracking history as one of these codes, and what an app does to read one.</p>
<p>The walkthrough below uses <b>Codec #${CYCLE_LOG_ID} (<code>cycle-log</code>, <code>${hexByte(CYCLE_LOG_ID)}</code>)</b>: the sending app fills in a small input model and calls the codec's encoder; it never builds FHIR or bytes by hand. The receiving app runs the same codec to get a FHIR Bundle. Both sides use one WebAssembly module, published here as <a href="../codecs/${CYCLE_LOG_ID}.wasm"><code>codecs/${CYCLE_LOG_ID}.wasm</code></a>.</p>
<aside class="notice" aria-label="Universal FHIR Bundle codec">
<p><b>Encoding an arbitrary FHIR Bundle (R4, R4B, R5, or R6) or a <code>1A</code> SHLink?</b> Use <b>Codec #${FHIR_GENERIC_ID} (<a href="../codecs/fhir-generic/"><code>fhir-generic</code></a>, <a href="../codecs/${FHIR_GENERIC_ID}.wasm"><code>codecs/${FHIR_GENERIC_ID}.wasm</code></a>, <code>${hexByte(FHIR_GENERIC_ID)}</code>)</b> — Zstd with a trained 112 KiB multi-version FHIR dictionary, default deep <code>resource:#</code> reference rewriting, and native <code>1A</code> embedded SHLink support. You can test it live (including browser <code>ML-DSA-65</code> signing) in the <a href="../compose/">Card Composer</a>.</p>
</aside>
</div>

<section id="model">
<h2>1. Fill in the input model</h2>
<div class="prose">
<p>The <a href="../codecs/cycle-log/input-model/">input model</a> is defined by a TypeScript file, <a href="../codecs/cycle-log/model.d.ts" download>model.d.ts</a> (<a href="../codecs/cycle-log/model.d.ts.txt">view as text</a>), which is normative; a <a href="../codecs/cycle-log/model.schema.json">JSON Schema</a> is derived from it. Every per-day series is a uniform flat array of <code>{ date, ... }</code> entries using standard FHIR <code>DateTime</code> (<code>YYYY-MM-DD</code> or full date with time and UTC offset, accepting <code>Z</code> and <code>:00</code> seconds); an omitted entry or absent field means "not recorded", never "no". Numbers are natural JSON integers or exact decimals (<code>36.52</code>, <code>12.5</code>), and every top-level field is optional (including <code>exportedAt</code>, a FHIR instant mapped to <code>Bundle.timestamp</code>). Built-in slots use readable string keywords (<code>SymptomKind</code>, <code>MedicationKind</code>, <code>ConditionKind</code>, <code>Mucus</code>, <code>Sex</code>, <code>Mood</code>, <code>Energy</code>, <code>ProcedureKind</code>, <code>IntervalKind</code>, <code>ExcludeReason</code>, …) that expand on decode to canonical SNOMED CT, LOINC, or <code>cycle-log</code> codings. Escapes and <code>custom[]</code> use genuine FHIR R4 <code>CodeableConcept</code> objects (<code>{ coding: [{ system, code, display? }], text? }</code> or text-only <code>{ text }</code> without fake app URIs), preserving <code>display</code> and <code>text</code> on any non-built-in escape concept for offline readability. What has no built-in slot goes in <code>custom[]</code>, declaring its FHIR <code>Observation.value[x]</code> via <code>valueType</code>: <code>"boolean"</code> (<code>valueBoolean</code>), <code>"coded"</code> (<code>valueCodeableConcept</code>), <code>"quantity"</code> (<code>valueQuantity</code> decimal in UCUM <code>unit</code>), or <code>"components"</code> (<code>component[]</code>, such as blood pressure) (<a href="../codecs/cycle-log/input-model/#conventions">core rules</a>); vital-sign codes are allowed there. Multiple entries on one date (timed or untimed, even disagreeing) are simply additional elements in the array, and procedures and answers carry their own FHIR <code>date</code> directly. In FHIR, what a card can hold is stated by the codec's <a href="../codecs/cycle-log/profiles/">${PAGE_NAMES.profiles}</a>: a Bundle that conforms to them lifts into the model exactly, and the decoder's output always conforms.</p>
<p>The smallest useful model, three months of bleeding days, published as <a href="../${EXAMPLE_PATH}"><code>minimal-teaching.model.json</code></a> and explained line by line on the input model page:</p>
</div>
<pre tabindex="0"><code>${esc(exampleText)}</code></pre>
<p class="prose">The codec turns this into a card of ${num.format(facts.cardBytes)} bytes (${num.format(digits.length)} digits, a Version ${facts.qrVersion} QR code with this site's link in front), which decodes to a FHIR Bundle of ${num.format(facts.entries)} entries and ${num.format(facts.bundleBytes)} bytes. One model for each sample record is among <a href="../codecs/cycle-log/#sample-files">the sample files</a>.</p>
</section>

<section id="encode">
<h2>2. Encode it and draw the QR code</h2>
<p class="prose">This script fetches the example model, loads the codec module and the site's small library, <a href="../lib/shc2.js"><code>lib/shc2.js</code></a> (digits, card framing, a codec host and a QR encoder, built from the repository's <code>src/</code>), encodes the model, and draws the code. The last lines are the receiving side. It runs as shown with Bun or Node, once the library is saved next to it as <code>shc2.mjs</code> (the <code>.mjs</code> ending tells Node it is a module):</p>
<pre tabindex="0"><code>curl -o shc2.mjs ${esc(PROD)}lib/shc2.js
# save the code below as example.mjs, then:
node example.mjs      # or: bun example.mjs</code></pre>
<p class="prose">Bun and Node cannot import a module from an https address, hence the download. In a browser, a <code>&lt;script type="module"&gt;</code> can import the library from its address instead: <code>from "${esc(PROD)}lib/shc2.js"</code>.</p>
<pre tabindex="0"><code>${esc(exampleCode(PROD, "./shc2.mjs"))}</code></pre>
<p class="prose">For a link to send as text rather than a QR code, <code>toLinkText(card, SITE + "#")</code> writes the same card as <code>${SCHEME}b/</code> and base64url. It is shorter, but once sent it stays wherever the message is stored and cannot be taken back.</p>
<p class="prose"><a href="example/">Run this example in the browser</a>: the same code, loading the module and library from this site, with its result shown on the page.</p>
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
<p class="prose">Two experimental tools sit beside the encoder for an app that starts from FHIR or needs a smaller code. The lifter reads an arbitrary FHIR Bundle into the input model, with a report saying for every resource whether it is carried exactly, carried with a named change, or left out and why. The planner reduces a model by named steps until its card fits a chosen QR code, and says what each step lost. <a href="../codecs/cycle-log/fit/">${PAGE_NAMES.fit}</a> runs both in the browser; <a href="../codecs/cycle-log/lift/">Lifting and fitting</a> documents them.</p>
</section>

<section id="receive">
<h2>4. Read a code</h2>
<ol class="dense prose">
<li>Take the text after <code>${SCHEME}</code>. An app that registers <code>${SCHEME}</code>, or recognises this site's link, ignores everything before it and shows the record in its own viewer, with no browser and nothing from this site: the mapping from card to FHIR is in the codec.</li>
<li>Turn the text into bytes. From a QR code it is digits: every 17 digits are one 7-byte block, and a shorter last group holds the remaining 1 to 6 bytes (<code>digitsToBytes</code>). From a link that was pasted or sent it is <code>b/</code> and base64url, about 45% shorter; <code>cardBytesFromText</code> reads either form. A QR code must use the digits, which every scanner returns unchanged.</li>
<li>Check the card: its last 2 bytes must equal the first 2 bytes of the SHA-256 of the bytes before them. A card that fails was cut short or changed on the way; refuse it and ask for the code or link again (<code>parse</code> does this). Then read the codec reference: a registry id as a variable-length integer, or a zero byte and the module's SHA-256.</li>
<li>Find the module for that id in the <a href="../codecs/">codec directory</a> (or bundle it with the app) and check its hash.</li>
<li>Run it as the <a href="../reference/codec-abi/">codec interface</a> describes: no imports, a fresh instance per card, the input through <code>shc_alloc</code>, then <code>shc_decode</code> (<code>runCodec</code>). Status 0 gives a FHIR R4 Bundle; any other status means the card cannot be read.</li>
<li>Treat the result as unsigned, patient-reported data. The first entry is the Patient; it is empty unless the card carries a name or birth date.</li>
</ol>
<p class="prose">A phone with no such app reads the code with its camera and opens this site's <a href="../view/">viewer</a>, which does the same steps in the browser.</p>
</section>

<section id="limits">
<h2>Limits and what is not available yet</h2>
<ul class="dense prose">
<li>Two registered codecs: <b>Codec #${FHIR_GENERIC_ID} (<code>fhir-generic</code>)</b> for arbitrary R4/R4B/R5/R6 FHIR Bundles and optional <code>1A</code> SHLinks, and <b>Codec #${CYCLE_LOG_ID} (<code>cycle-log</code>)</b> for uniform dated arrays whose recorded dates fall in 2000 to 2099 and span up to 10,000 days (~27 years), with multiple entries per date and optional FHIR <code>dateTime</code> timestamps allowed, bounded naturally by QR capacity (at most ${num.format(v40)} bytes of card with this site's link in front). Plus seven SHA-256 content-addressed extension codecs in the <a href="../codecs/">codec directory</a>.</li>
<li>The codecs run wherever WebAssembly runs: browsers, Node, Bun, and WebAssembly runtimes for iOS and Android. There are no native iOS or Android encoder packages. The codecs' Rust cores could be compiled natively, but that has not been done.</li>
<li>Baseline cards are unsigned (optional outer <code>0x80 0x00</code> envelopes and <code>1A</code> SHLinks demonstrate FIPS 204 <code>ML-DSA-65</code> auth with a demo-only keypair). The registry, its ids and the <code>${SCHEME}</code> prefix are provisional.</li>
</ul>
</section>`;

  const index = page({ title: "For developers: SMART Health Cards Lab", description: "How an app encodes a tracking history into a QR code with the cycle-log codec, and how an app reads one.", current: "developers", root: "../", body });

  const exampleBody = `<div class="pagehead"><h1>The developer example, running</h1>
<p class="prose">This page runs the code from <a href="../">For developers</a>, with the module and library loaded from this site.</p></div>
<p id="status" role="status">Running…</p>
<noscript><p class="error">This example is JavaScript, and JavaScript is turned off or not available here, so it cannot run. Its code is on <a href="../">For developers</a>.</p><style>#status { display: none; }</style></noscript>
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
