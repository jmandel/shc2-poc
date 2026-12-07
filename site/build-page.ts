/**
 * build-page.ts — builds the /build/ hub and all 4 task-shaped role guides:
 *   /build/               Hub introducing the 4 role guides
 *   /build/read/          Reader guide (parse, check-then-show order, Worker sandbox, linked records, trust UI)
 *   /build/make/          App developer guide (+ runnable /build/make/example/)
 *   /build/issue/         Issuer guide (AKP JWKS, 4-hex hash lists, signed cards, application/shc2, revocation)
 *   /build/codec/         Codec author roadmap linking the 3 authoring playbooks and closed-profile suites
 */
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { toCardContents } from "../codecs/cycle-log/to-bundle.ts";
import { pack } from "../src/card.ts";
import { callCodecExport, encodeCodec, runCodec, STATUS } from "../src/host.ts";
import { bytesToDigits, SCHEME, toViewerQr, VIEWER } from "../src/transport.ts";
import { capacity } from "./shared/qrfit.ts";
import { esc, num, page } from "./layout.ts";
import { codeBlock } from "./highlight.ts";
import { REPO } from "./nav.ts";

const repo = join(import.meta.dir, "..");
const CYCLE_LOG_WASM_PATH = join(repo, "codecs/cycle-log/cycle-log.wasm");

/** The published teaching example: three months of bleeding days (codecs/cycle-log/examples). */
export const EXAMPLE_PATH = "codecs/cycle-log/examples/minimal-teaching.model.json";
export const EXAMPLE_CARD_PATH = "codecs/cycle-log/examples/minimal-teaching.card.json";
const exampleText = readFileSync(join(repo, EXAMPLE_PATH), "utf8");
export const EXAMPLE_MODEL = JSON.parse(exampleText);
export const EXAMPLE_CARD = toCardContents(EXAMPLE_MODEL);
const exampleCardText = JSON.stringify(EXAMPLE_CARD, null, 2);

export const CYCLE_LOG_SHA256_BYTES = new Uint8Array(
  createHash("sha256").update(readFileSync(CYCLE_LOG_WASM_PATH)).digest(),
);
export const CYCLE_LOG_SHA256 = Buffer.from(CYCLE_LOG_SHA256_BYTES).toString("hex");

/** The example's code, with the site's address and the library's address filled in. */
export function exampleCode(site: string, lib: string): string {
  return `import { bytesToDigits, digitsToBytes, encodeQr, qrToSvg, pack, parse, runCodec } from "${lib}";

const SITE = "${site}";
const CYCLE_LOG_SHA256 = "${CYCLE_LOG_SHA256}";
const hexToBytes = (h) => Uint8Array.from(h.match(/../g), (b) => parseInt(b, 16));

// 1. Card contents: a closed FHIR R4 Bundle wrapped in { bundle?, shlink? } conforming to
//    codecs/cycle-log/model.d.ts and the shc2-cycle-log-bundle closed profile.
const cardContents = await (await fetch(SITE + "${EXAMPLE_CARD_PATH}")).json();

// 2. Load the hash-addressed cycle-log codec by its SHA-256 digest and encode the closed FHIR Bundle.
const wasm = new Uint8Array(await (await fetch(SITE + "codecs/sha256/" + CYCLE_LOG_SHA256 + ".wasm")).arrayBuffer());
const { instance } = await WebAssembly.instantiate(wasm, {}); // no imports: it can only compute
const { memory, shc_alloc, shc_encode } = instance.exports;
const json = new TextEncoder().encode(JSON.stringify(cardContents));
const ptr = shc_alloc(json.length);
new Uint8Array(memory.buffer, ptr, json.length).set(json);
const at = shc_encode(ptr, json.length); // a 12-byte record: status, output pointer, output length
const rec = new DataView(memory.buffer, at, 12);
const status = rec.getInt32(0, true);
const output = new Uint8Array(memory.buffer, rec.getUint32(4, true), rec.getUint32(8, true)).slice();
if (status !== 0) {
  // 1 MALFORMED, 2 UNSUPPORTED, 3 LIMIT; the message names the closed-profile rule violated
  throw new Error(\`refused (\${status}): \${new TextDecoder().decode(output)}\`);
}

// 3. The card: the 33-byte hash-addressed codec reference (0x00 || sha256), the codec's input, and a
//    2-byte check (the first 2 bytes of the SHA-256 of the rest), which pack() appends.
const card = pack({ codec: { sha256: hexToBytes(CYCLE_LOG_SHA256) }, input: output });

// 4. The QR text: the site's address, "#shc2:/", then 17 digits for every 7 bytes.
const prefix = SITE + "#shc2:/";
const digits = bytesToDigits(card);
const qr = encodeQr([{ mode: "byte", data: prefix }, { mode: "numeric", data: digits }], { ecLevel: "L" });
const svg = qrToSvg(qr); // an <svg> string: dark modules on white, with the quiet zone

// Receiving: digits -> card -> codec by SHA-256 -> identical closed FHIR Bundle.
const received = parse(digitsToBytes(digits)); // checks the check, then { codec: { sha256 }, input }
const { bundle } = await runCodec(wasm, received.input); // checks the module, runs a fresh instance
console.log(\`card \${card.length} bytes, \${digits.length} digits, QR Version \${qr.version}; read back: \${bundle.entry.length} entries\`);
`;
}

export interface DevFacts {
  cardBytes: number;
  digits: string;
  entries: number;
  bundleBytes: number;
  qrVersion: number;
  refusals: { change: string; message: string }[];
}

const PROD = VIEWER.replace(/#$/, "");
const registryCodecs = JSON.parse(readFileSync(join(repo, "registry.json"), "utf8")).codecs as {
  id: number;
  name: string;
}[];
const FHIR_GENERIC_ID = registryCodecs.find((c) => c.name === "fhir-generic")!.id;
const hexByte = (n: number) => `0x${n.toString(16).padStart(2, "0")}`;

export interface BuildPagesOutput {
  index: string;
  read: string;
  make: string;
  makeExample: string;
  issue: string;
  codec: string;
  facts: DevFacts;
}

export async function buildPages(opts?: { codecCount?: number }): Promise<BuildPagesOutput> {
  const codecCountLabel = opts?.codecCount ? `all ${opts.codecCount}` : "all";
  /* ---- Live measurements for /build/make/ ---- */
  const mod = await WebAssembly.compile(new Uint8Array(readFileSync(CYCLE_LOG_WASM_PATH)));
  const enc = await encodeCodec(mod, EXAMPLE_CARD);
  const dec = await runCodec(mod, enc.bytes);
  const card = pack({ codec: { sha256: CYCLE_LOG_SHA256_BYTES }, input: enc.bytes });
  const digits = bytesToDigits(card);
  const qr = toViewerQr(card, { ecLevel: "L" });
  const badStatusCard = structuredClone(EXAMPLE_CARD);
  badStatusCard.bundle.entry[1].resource.status = "entered-in-error";
  const badDateCard = structuredClone(EXAMPLE_CARD);
  badDateCard.bundle.entry[1].resource.effectiveDateTime = "2026-02-30";
  const bareBundle = structuredClone(EXAMPLE_CARD.bundle);
  const refusals = await Promise.all(
    [
      { change: `entry[1].resource.status = "entered-in-error"`, model: badStatusCard },
      { change: `entry[1].resource.effectiveDateTime = "2026-02-30"`, model: badDateCard },
      { change: `bare Bundle (missing { bundle } wrapper)`, model: bareBundle },
    ].map(async (r) => {
      const out = await callCodecExport(mod, "shc_encode", JSON.stringify(r.model));
      if (out.status === 0) throw new Error(`expected the codec to refuse ${r.change}`);
      return { change: r.change, message: `${STATUS[out.status]}: ${out.text}` };
    }),
  );
  const facts: DevFacts = {
    cardBytes: card.length,
    digits,
    entries: dec.bundle.entry.length,
    bundleBytes: Buffer.byteLength(JSON.stringify(dec.bundle), "utf8"),
    qrVersion: qr.version,
    refusals,
  };

  const cap40Viewer = capacity(40, "viewer");

  /* ---- /build/ (hub) ---- */
  const indexBody = `<div class="pagehead">
<p class="eyebrow">SMART Health Cards Lab · Build</p>
<h1>Build</h1>
<p class="lede">Four short, task-shaped guides organized by role. Each guide links directly to the normative specifications under <a href="../spec/">Spec</a> rather than restating wire layouts.</p>
</div>

<section id="roles">
<h2>Choose your role</h2>
<div class="card-grid card-grid-2">
<article class="card-tile">
<h3><a href="read/">Read a card</a> <span class="tag">Reader</span></h3>
<p>Parse QR text or link text, verify the 2-byte check and authentication wrapper before decode, run codecs in a Web Worker sandbox, resolve linked records, and render honest trust states.</p>
<p class="actions" style="margin:var(--space-2) 0 0"><a class="button small primary" href="read/">Reader guide</a></p>
</article>
<article class="card-tile">
<h3><a href="make/">Make a card</a> <span class="tag">App developer</span></h3>
<p>Pick a codec (<code>fhir-generic</code> for any open FHIR Bundle or a domain codec like <code>cycle-log</code> for a closed FHIR R4 Bundle), wrap it in <code>{ bundle?, shlink? }</code>, draw the QR code, handle refusals, and run the live browser example.</p>
<p class="actions" style="margin:var(--space-2) 0 0"><a class="button small primary" href="make/">App developer guide</a> <a class="button small" href="make/example/">Run live example</a></p>
</article>
<article class="card-tile">
<h3><a href="issue/">Issue signed cards</a> <span class="tag">Issuer</span></h3>
<p>Publish a mixed RFC 9964 <code>AKP</code> (<code>ML-DSA-65</code>) + optional <code>EC</code> P-384 (<code>ES384</code>) JWKS, maintain 4-hex hash lists with revocation, sign inline QR or link cards, and host card-bound <code>application/shc2</code> linked records.</p>
<p class="actions" style="margin:var(--space-2) 0 0"><a class="button small primary" href="issue/">Issuer guide</a> <a class="button small" href="../compose/">Try in Compose</a></p>
</article>
<article class="card-tile">
<h3><a href="codec/">Write a codec</a> <span class="tag">Codec author</span></h3>
<p>Start with closed FHIR R4 FSH profiles, benchmark against <code>fhir-generic</code> (<code>id: 1</code>) first, then build a zero-import, integer-only WebAssembly codec with <code>shc2-codec-kit</code> (including <code>fhir_bundle.rs</code>), 1:1 <code>model.d.ts</code>, and a FHIR-native viewer plugin.</p>
<p class="note" style="margin:0 0 var(--space-2)"><b>Authoring guides:</b> <a href="codec/making-a-codec/">Making a codec</a> · <a href="codec/schema-guide/">Schema guide (<code>model.d.ts</code>)</a> · <a href="codec/visualization-guide/">Visualization guide</a></p>
<p class="actions" style="margin:var(--space-2) 0 0"><a class="button small primary" href="codec/">Codec author guide</a></p>
</article>
</div>
</section>

<section id="agents">
<h2>Building with a coding agent?</h2>
<p class="prose">Machine-readable guides and bundled specifications are generated directly from the live specs and codec manifests:</p>
<p class="actions"><a class="button" href="../llms.txt">llms.txt</a> <a class="button" href="../llms-full.txt">llms-full.txt</a> <a class="button" href="../registry.json">registry.json</a> <a class="button" href="../lib/shc2.js">lib/shc2.js</a></p>
</section>`;

  const index = page({
    title: "Build: SMART Health Cards Lab",
    description: "Task-shaped implementation guides for readers, app developers, issuers, and codec authors.",
    current: "build",
    root: "../",
    body: indexBody,
    mainClass: "docpage",
  });

  /* ---- /build/read/ ---- */
  const readBody = `<nav class="crumbs" aria-label="Breadcrumb"><ol><li><a href="../">Build</a></li><li aria-current="page">Read a card</li></ol></nav>
<div class="pagehead">
<p class="eyebrow">Guide · Reader</p>
<h1>Read a card</h1>
<p class="lede">How a reader parses QR text or link text, checks integrity and authentication before running WebAssembly, executes codecs inside a sandboxed Worker, resolves linked records, and displays the exact reader trust state.</p>
</div>

<section id="check-order">
<h2>1. Follow the fixed check-then-show order</h2>
<ol class="dense prose">
<li><b>Transport decode:</b> extract text after <code>${SCHEME}</code> and convert numeric digits or <code>${SCHEME}b/</code> base64url to raw bytes (<a href="../../spec/transport/"><code>spec/transport.md</code></a>). Refuse invalid text outright.</li>
<li><b>Integrity check &amp; wrapper parse:</b> verify the trailing 2-byte SHA-256 check, dispatch the optional <code>0x80 0x00</code> authentication wrapper, and parse the inner card body (<a href="../../spec/card/"><code>spec/card.md</code></a>). Refuse damaged cards and reserved tags outright.</li>
<li><b>Authenticate before running any codec:</b>
  <ul>
  <li><b>Unsigned:</b> record neutral unsigned state.</li>
  <li><b>Hash-listed (<code>0x80 0x00 0x01</code>):</b> compute salted hash, fetch 4-hex bucket (<code>/.well-known/shc2-hashes/&lt;4-hex&gt;.json</code>) and issuer JWKS, verify <code>ML-DSA-65</code> signature, required claims, expiry, revocation, and membership (<a href="../../spec/auth/"><code>spec/auth.md</code></a>).</li>
  <li><b>Signed (<code>0x80 0x00 0x02</code>):</b> enforce your reader's <code>allowedAlgs</code> policy (e.g., pass <code>allowedAlgs: [AUTH_ALG.ML_DSA_65]</code> for post-quantum-only readers; disallowed algorithms yield status <code>unsupported-alg</code> and caution state #7), resolve the matching key by strict <code>alg_id</code> and <code>key_ref</code> kind, verify either <code>ML-DSA-65</code> (<code>alg_id = 1</code>, post-quantum, via WebCrypto or policy-pinned <code>verify/ml-dsa-65.wasm</code>) or <code>ES384</code> (<code>alg_id = 4</code>, classical transitional offline QR, 96 B raw <code>r || s</code> via native WebCrypto), and — for linked records — require <code>bind_kind === 0x01</code> matching <code>SHA-256(scanned_card_body)</code>.</li>
  </ul>
</li>
<li><b>Pin check &amp; static audit:</b> fetch registered codec (verifying mandatory <code>registry.json</code> <code>sha256</code> pin) or hash-addressed codec (verifying exact 32-byte <code>sha256</code>), then run <code>auditWasm</code> (<a href="../../spec/registry/"><code>spec/registry.md</code></a>, <a href="../../spec/codec-abi/"><code>spec/codec-abi.md</code></a>).</li>
<li><b>Sandboxed execution:</b> run the codec in a fresh isolated Web Worker (<code>src/worker-host.ts</code>) with host policy limits (recommended mobile web defaults: 16 MiB module, 4 KiB QR input / 16 MiB linked input, 64 MiB / 1,024 pages memory, 32 MiB output, 2,000 ms timeout).</li>
<li><b>Show with exact trust wording:</b> never hide a failed auth check behind a generic error, never use the word "verified" unless every applicable check passed, and clearly label derived clinical outputs and <code>SUBSETTED</code> bundles (<a href="../../spec/reader/"><code>spec/reader.md</code></a>).</li>
</ol>
</section>

<section id="minimal-code">
<h2>2. Minimal decode flow with <code>lib/shc2.js</code></h2>
${codeBlock(
`import { cardBytesFromText, parse, runCodec } from "${PROD}lib/shc2.js";

export async function readUnsignedCard(scannedText, fetchCodecWasm) {
  const raw = cardBytesFromText(scannedText);      // Step 1: digits or shc2:/b/
  const { codec, input } = parse(raw);             // Step 2: 2-byte SHA-256 check + codec ref
  const wasm = await fetchCodecWasm(codec);        // Step 4: verify sha256 pin before running
  const { bundle, shlink, info } = await runCodec(wasm, input); // Step 5: audit + fresh instance
  const isReduced = bundle?.meta?.tag?.some((t) => t.code === "SUBSETTED") ?? false;
  return { bundle, shlink, info, isReduced };
}`,
  "js",
  { filename: "read-card.mjs" },
)}
<p class="prose">For full browser production readers with authentication wrappers, Web Worker isolation, and linked-record resolution, see the reference implementation in <a href="${REPO}/blob/main/src/worker-host.ts"><code>src/worker-host.ts</code></a>, <a href="${REPO}/blob/main/src/auth.ts"><code>src/auth.ts</code></a>, <a href="${REPO}/blob/main/src/shl.ts"><code>src/shl.ts</code></a>, and <a href="${REPO}/blob/main/viewer/src/load.ts"><code>viewer/src/load.ts</code></a>.</p>
</section>

<section id="linked">
<h2>3. Resolving linked records safely</h2>
<ul class="dense prose">
<li><b>Never auto-fetch on loud failures:</b> if the scanned card failed hash-list or signature verification loudly, require an explicit warned user click before fetching <code>shlink.url</code> (<a href="../../spec/reader/"><code>spec/reader.md</code> §3.1</a>).</li>
<li><b>Direct &amp; Manifest modes:</b> support direct <code>flag: "U"</code> static <code>GET</code> and manifest <code>POST</code> (with optional passcode <code>P</code> and multi-file manifests). Reject <code>zip: "DEF"</code> on <code>application/shc2</code> and enforce a bounded streaming inflate cap (<code>maxInflateBytes</code>) on deflate-compressed JSON payloads (<a href="../../spec/linked-records/"><code>spec/linked-records.md</code></a>).</li>
<li><b>Verify card binding:</b> when a linked <code>application/shc2</code> file is signed, check that <code>bind_kind === 0x01</code> and <code>binds_sha256</code> equals <code>SHA-256(scanned_card_body)</code>; otherwise show loud untrusted treatment: <em>"Signed by &lt;iss&gt;, but not issued for this card"</em>.</li>
</ul>
<p class="actions"><a class="button primary" href="../../learn/trust/">Test all 11 trust states live</a> <a class="button" href="../../spec/reader/">Read spec/reader.md</a></p>
</section>`;

  const read = page({
    title: "Read a card: SMART Health Cards Lab",
    description: "Reader implementation guide: check-then-show parse order, verification and outright refusals, Web Worker sandbox, linked records, and trust UI.",
    current: "build",
    root: "../../",
    body: readBody,
    mainClass: "docpage",
  });

  /* ---- /build/make/ & /build/make/example/ ---- */
  const makeBody = `<nav class="crumbs" aria-label="Breadcrumb"><ol><li><a href="../">Build</a></li><li aria-current="page">Make a card</li></ol></nav>
<div class="pagehead">
<p class="eyebrow">Guide · App developer</p>
<h1>Make a card</h1>
<p class="lede">What an app does to turn clinical data into a scannable QR card — either by packing any open FHIR Bundle with <code>fhir-generic</code> or by packing a closed FHIR R4 Bundle with a canonical domain codec inside the universal <code>{ bundle?, shlink? }</code> envelope.</p>
<aside class="notice" aria-label="Universal FHIR Bundle codec">
<p><b>Already have an open FHIR Bundle (R4, R4B, R5, or R6) or want a link-only card?</b> Use <a href="../../codecs/fhir-generic/"><code>fhir-generic</code></a> (registry id ${FHIR_GENERIC_ID}, <code>${hexByte(FHIR_GENERIC_ID)}</code>, <a href="../../codecs/${FHIR_GENERIC_ID}.wasm"><code>codecs/${FHIR_GENERIC_ID}.wasm</code></a>) — Zstd with a trained 112 KiB multi-version FHIR dictionary, default deep <code>resource:N</code> reference rewriting, and native embedded link support. Test it interactively in <a href="../../compose/">Compose</a>.</p>
</aside>
</div>

<section id="model">
<h2>1. Assemble or project the closed FHIR Bundle</h2>
<div class="prose">
<p>Every codec in the platform (all 15/15: <code>fhir-generic</code> plus all 14 hash-addressed domain codecs, including <a href="../../codecs/cycle-log/"><code>cycle-log</code></a>) speaks one exact JSON card-contents contract on both <code>shc_encode</code> and <code>shc_decode</code>: <code>{ "bundle"?: ClosedFhirBundle, "shlink"?: EmbeddedLink }</code> (at least one present; bare top-level <code>Bundle</code> objects are rejected).</p>
<p>The walkthrough below uses <a href="../../codecs/cycle-log/"><code>cycle-log</code></a> (hash-addressed, <code>0x00 || sha256</code>, <a href="../../codecs/sha256/${CYCLE_LOG_SHA256}.wasm"><code>codecs/sha256/${CYCLE_LOG_SHA256.slice(0, 12)}….wasm</code></a>): the sending app passes a pure closed FHIR R4 <code>Bundle</code> inside <code>{ "bundle": ... }</code> to <code>shc_encode</code>, and the receiving app runs the exact same WebAssembly module to decode the identical closed FHIR R4 <code>Bundle</code> (<code>shc_encode(shc_decode(wire)) === wire</code> bit-for-bit idempotent, at zero extra QR wire bytes).</p>
<aside class="notice" aria-label="Ways to produce closed FHIR card contents">
<p><b>Two ways to produce <code>{ bundle }</code> for a domain codec:</b> (a) <b>Construct the closed FHIR R4 <code>Bundle</code> directly</b> against <code>model.d.ts</code> and the codec's closed FSH <code>StructureDefinition</code>s (optional <code>codec-derived</code> summaries may be omitted or supplied for mathematical verification inside WASM); or (b) call a reference IG-aware <code>fromBundle(bundle)</code> projector when starting from an open upstream EHR FHIR Bundle. Reference projectors ship on <a href="../../codecs/ips-full/"><code>ips-full</code></a>, <a href="../../codecs/bp-smbp/"><code>bp-smbp</code></a>, and <a href="../../codecs/cgm-agp/"><code>cgm-agp</code></a>, returning <code>{ model: { bundle: ClosedFhirBundle }, clinicalUnmapped[], structuralIgnored[] }</code> with hybrid <code>Bundle.meta.profile</code> strict opt-in (<code>strict: true</code> whenever the closed Bundle profile URL is declared) so unmapped clinical items or <code>status: "additional"</code> narratives are never silently dropped. For arbitrary open FHIR Bundles without a closed domain profile, use <a href="../../codecs/fhir-generic/"><code>fhir-generic</code></a>.</p>
</aside>
<p>The card-contents contract is defined by <a href="../../codecs/cycle-log/model.d.ts" download><code>model.d.ts</code></a> (<a href="../../codecs/cycle-log/model.d.ts.txt">view as text</a>), derived <a href="../../codecs/cycle-log/model.schema.json">JSON Schema</a>, and closed <a href="../../codecs/cycle-log/profiles/">FSH FHIR R4 profiles</a>, mirroring each closed <code>StructureDefinition</code> 1:1. The smallest teaching card (<a href="../../${EXAMPLE_CARD_PATH}"><code>minimal-teaching.card.json</code></a>):</p>
</div>
${codeBlock(exampleCardText.split("\n").slice(0, 48).join("\n") + "\n  ...\n}", "json", { filename: "minimal-teaching.card.json (excerpt)" })}
<p class="prose">Encoded by <code>cycle-log</code>, this becomes a card of <b>${num.format(facts.cardBytes)} bytes</b> (${num.format(digits.length)} digits, QR Version ${facts.qrVersion}-L with viewer URL prefix) that expands to a FHIR Bundle of ${num.format(facts.entries)} entries (${num.format(facts.bundleBytes)} bytes). See all sample records on the <a href="../../codecs/cycle-log/#sample-files">cycle-log hub</a>.</p>
</section>

<section id="budget">
<h2>2. Fit to a QR target <em>(optional: <code>fitToBudget</code>)</em></h2>
<div class="prose">
<p>Codecs are lossless serializers; when a longitudinal record (such as a 14-day CGM trace or 10-second ECG strip) exceeds your QR scan target (e.g., Version 25-L for phone screens), call <code>fitToBudget</code> from <a href="../../lib/shc2.js"><code>lib/shc2.js</code></a> with the codec's ordered <code>BUDGET_STEPS</code> (<code>codecs/&lt;name&gt;/budget.ts</code>). Whenever a step subsets clinical data (<code>setsSubsetted: true</code>), reserve <code>shlink</code> bytes (<code>reserveShlinkBytes: 110</code>) and attach an embedded SMART Health Link to the full record.</p>
</div>
${codeBlock(
`import { fitToBudget, pack } from "./shc2.mjs";
import { BUDGET_STEPS } from "./codecs/cgm-agp/budget.ts";

// cgmCard is a closed FHIR card-contents envelope: { bundle: Shc2CgmAgpBundle }
const result = await fitToBudget(
  cgmCard,
  BUDGET_STEPS,
  (card) => pack({ codec: { sha256: cgmSha256 }, input: encodeCgm(card) }),
  { targetQrVersion: 25, reserveShlinkBytes: 110 },
);
if (result.shlinkRecommended) {
  result.model.shlink = await publishFullRecordShl(cgmCard);
}`,
  "js",
  { filename: "fit-to-budget.mjs" },
)}
<p class="actions"><a class="button" href="../../compose/?codec=cgm-agp&amp;sample=libre-14d">Try fitToBudget live in Compose (14-day CGM) →</a></p>
</section>

<section id="encode">
<h2>3. Encode it and draw the QR code</h2>
<p class="prose">This script fetches the example closed FHIR card contents, loads the hash-addressed <code>cycle-log</code> module (<code>codecs/sha256/${CYCLE_LOG_SHA256.slice(0, 12)}….wasm</code>) and <a href="../../lib/shc2.js"><code>lib/shc2.js</code></a>, encodes the closed FHIR Bundle, draws an SVG QR code, and decodes it back. It runs as shown in Bun or Node:</p>
${codeBlock(
`curl -o shc2.mjs ${PROD}lib/shc2.js
# save the code below as example.mjs, then:
node example.mjs      # or: bun example.mjs`,
  "bash",
  { filename: "Terminal" },
)}
<p class="prose">In a browser, a <code>&lt;script type="module"&gt;</code> can import <code>${esc(PROD)}lib/shc2.js</code> directly.</p>
${codeBlock(exampleCode(PROD, "./shc2.mjs"), "js", { filename: "example.mjs" })}
<p class="prose">For text messaging or clipboard links (never QR codes), <code>toLinkText(card, SITE + "#")</code> writes the same card as <code>${SCHEME}b/</code> + base64url (~45% shorter). Remember that a link pasted into a message persists wherever that message is stored.</p>
<p class="actions"><a class="button primary" href="example/">Run this example in the browser</a> <a class="button" href="../../compose/">Try Compose</a></p>
</section>

<section id="refusals">
<h2>4. Handle encoder refusals</h2>
<div class="prose">
<p>A canonical encoder refuses any input that violates its closed FHIR R4 profiles or cannot be represented verbatim; it never silently drops or rounds a clinical value. The status code classifies the refusal (<code>1 MALFORMED</code>, <code>2 UNSUPPORTED</code>, <code>3 LIMIT</code>) and the UTF-8 message names the rule or field at fault:</p>
</div>
<div class="tablewrap"><table><thead><tr><th>Change to the card contents</th><th>What <code>shc_encode</code> returns</th></tr></thead><tbody>
${refusals.map((r) => `<tr><td><code>${esc(r.change)}</code></td><td><code>${esc(r.message)}</code></td></tr>`).join("")}
</tbody></table></div>
<p class="prose"><code>LIMIT</code> means the data is valid but exceeds one card's size or work budget (at most ${num.format(cap40Viewer)} bytes with this site's viewer prefix at Version 40-L). To stay within a smaller QR target, run <a href="#budget"><code>fitToBudget</code></a> (or trim older entries and add the FHIR <code>v3-ObservationValue#SUBSETTED</code> tag on <code>bundle.meta.tag</code> so readers mark the card <code>SUBSETTED</code>), or carry the full record via an embedded SMART Health Link (<a href="../../spec/linked-records/"><code>spec/linked-records.md</code></a>).</p>
</section>

<section id="next">
<h2>Next steps</h2>
<p class="actions"><a class="button" href="../read/">Read a card</a> <a class="button" href="../issue/">Add issuer signing</a> <a class="button" href="../../spec/transport/">Transport spec</a></p>
</section>`;

  const make = page({
    title: "Make a card: SMART Health Cards Lab",
    description: "App developer guide: pick a codec, encode a closed or open FHIR Bundle inside { bundle?, shlink? }, draw the QR code, handle refusals, and run the live browser example.",
    current: "build",
    root: "../../",
    body: makeBody,
    mainClass: "docpage",
  });

  const makeExampleBody = `<nav class="crumbs" aria-label="Breadcrumb"><ol><li><a href="../../">Build</a></li><li><a href="../">Make a card</a></li><li aria-current="page">Live example</li></ol></nav>
<div class="pagehead">
<p class="eyebrow">Guide · App developer · Live browser execution</p>
<h1>The app developer example, running</h1>
<p class="prose">This page executes the exact script from <a href="../">Make a card</a> directly in your browser against this site's published hash-addressed <code>cycle-log</code> module (<code>codecs/sha256/${CYCLE_LOG_SHA256.slice(0, 12)}….wasm</code>) and <code>lib/shc2.js</code>.</p>
</div>
<p id="status" class="note" role="status">Running…</p>
<noscript><p class="error">This example is JavaScript, and JavaScript is turned off or not available here, so it cannot run. Its code is on <a href="../">Make a card</a>.</p><style>#status, #example-card { display: none; }</style></noscript>

<section class="shc-card-widget" id="example-card" aria-labelledby="example-card-h">
  <div class="shc-card-head">
    <h2 id="example-card-h">Live Card &amp; QR Output</h2>
    <span class="tag mono" id="card-ver-badge">Encoding…</span>
  </div>
  <div class="shc-card-stage">
    <a id="qr-link" class="shc-card-qr-link" href="../../../view/" aria-label="Open this generated card in Viewer">
      <div id="qr" class="qr"></div>
    </a>
    <p class="shc-card-caption" id="qr-caption">Generating QR code in browser…</p>
  </div>
  <ol class="shc-card-kpis" aria-label="Card measurements">
    <li><span class="k">QR code</span><span class="v" id="kpi-qr">—</span><span class="d" id="kpi-qr-sub">Error correction L</span></li>
    <li><span class="k">Card bytes</span><span class="v" id="kpi-bytes">—</span><span class="d" id="kpi-bytes-sub">0-import WASM</span></li>
    <li><span class="k">FHIR R4 output</span><span class="v" id="kpi-fhir">—</span><span class="d" id="kpi-fhir-sub">Round-trip decoded</span></li>
  </ol>
  <div class="shc-card-actions">
    <a class="button primary shc-card-open" id="open-viewer-btn" href="../../../view/">Open this card in Viewer →</a>
    <div class="shc-card-copy-row">
      <button type="button" class="small" id="copy-link-btn" disabled>Copy shc2:/b/ link</button>
      <button type="button" class="small" id="copy-digits-btn" disabled>Copy shc2:/ digits</button>
    </div>
  </div>
  <p class="shc-card-copy-status" id="copy-status" role="status" aria-live="polite" hidden></p>
  <div class="shc-card-link-box">
    <span class="shc-card-link-k">Compact card link (<code>shc2:/b/</code>)</span>
    <a id="card-link-anchor" class="shc-card-link-url" href="../../../view/">…</a>
  </div>
  <details class="shc-card-details">
    <summary>Inspect numeric QR payload (<code>shc2:/</code> digits)</summary>
    <p class="digits" id="digits"></p>
  </details>
  <details class="shc-card-details">
    <summary id="fhir-details-summary">Inspect round-tripped FHIR R4 Bundle</summary>
    <pre class="shc-card-pre"><code id="fhir-preview"></code></pre>
  </details>
</section>

<p class="actions" style="margin-top:var(--space-5)"><a class="button" href="../">← Back to Make a card</a> <a class="button" href="../../../compose/?codec=cycle-log">Open in Card Composer →</a></p>

<script type="module">
import { toLinkText } from "../../../lib/shc2.js";
${exampleCode("../../../", "../../../lib/shc2.js").replace(`const SITE = "../../../";`, `const SITE = new URL("../../../", location.href).href;`)}
const fmt = new Intl.NumberFormat("en-US");
const bundleJson = JSON.stringify(bundle);
const bundleBytes = new TextEncoder().encode(bundleJson).length;
const ratio = card.length > 0 ? Math.round(bundleBytes / card.length) : 1;
const viewBase = new URL("../../../view/", location.href).href;
const compactLink = toLinkText(card, viewBase + "#");
const relativeViewHref = toLinkText(card, "../../../view/#");
const qrText = prefix + digits;

window.example = { cardBytes: card.length, digits, version: qr.version, entries: bundle.entry.length, firstEntry: bundle.entry[0].resource.resourceType };

document.getElementById("qr").innerHTML = svg.replace("<svg ", '<svg aria-hidden="true" ');
const qrLink = document.getElementById("qr-link");
qrLink.href = relativeViewHref;
qrLink.setAttribute("aria-label", \`Open this Version \${qr.version}-L card (\${card.length} bytes) in Viewer\`);

document.getElementById("card-ver-badge").textContent = \`Version \${qr.version}-L · Unsigned\`;
document.getElementById("qr-caption").textContent = \`Version \${qr.version}-L · \${qr.size}×\${qr.size} modules · \${fmt.format(digits.length)} digits — click QR or scan with a phone camera\`;
document.getElementById("kpi-qr").textContent = \`Version \${qr.version}-L\`;
document.getElementById("kpi-qr-sub").textContent = \`\${qr.size}×\${qr.size} modules · fits any screen\`;
document.getElementById("kpi-bytes").textContent = \`\${fmt.format(card.length)} B\`;
document.getElementById("kpi-bytes-sub").textContent = \`\${fmt.format(digits.length)} digits · 0-import WASM\`;
document.getElementById("kpi-fhir").textContent = bundleBytes >= 1024 ? \`\${(bundleBytes / 1024).toFixed(1)} KB\` : \`\${fmt.format(bundleBytes)} B\`;
document.getElementById("kpi-fhir-sub").textContent = \`\${fmt.format(bundle.entry.length)} entries · \${fmt.format(ratio)}× smaller\`;

const openBtn = document.getElementById("open-viewer-btn");
openBtn.href = relativeViewHref;

const linkAnchor = document.getElementById("card-link-anchor");
linkAnchor.href = relativeViewHref;
linkAnchor.textContent = compactLink;

document.getElementById("digits").textContent = qrText;
document.getElementById("fhir-details-summary").textContent = \`Inspect round-tripped FHIR R4 Bundle (\${fmt.format(bundle.entry.length)} entries · \${fmt.format(bundleBytes)} B)\`;
document.getElementById("fhir-preview").textContent = JSON.stringify(bundle, null, 2);

const copyStatus = document.getElementById("copy-status");
const copyLinkBtn = document.getElementById("copy-link-btn");
const copyDigitsBtn = document.getElementById("copy-digits-btn");
copyLinkBtn.disabled = false;
copyDigitsBtn.disabled = false;

async function copyText(text, label) {
  copyStatus.hidden = false;
  try {
    await navigator.clipboard.writeText(text);
    copyStatus.textContent = \`Copied \${label} (\${fmt.format(text.length)} chars).\`;
  } catch {
    copyStatus.textContent = \`Clipboard blocked — copy directly from the link box below.\`;
  }
}
copyLinkBtn.addEventListener("click", () => copyText(compactLink, "shc2:/b/ link"));
copyDigitsBtn.addEventListener("click", () => copyText(qrText, "shc2:/ QR digits"));

document.getElementById("status").textContent = \`Encoded \${fmt.format(card.length)} B (QR Version \${qr.version}-L) and decoded back \${fmt.format(bundle.entry.length)} FHIR R4 entries locally in this browser.\`;
document.body.dataset.ready = "1";
</script>`;

  const makeExample = page({
    title: "Live app developer example: SMART Health Cards Lab",
    description: "The app developer guide's example running live against this site's published codec module and browser library.",
    current: "build",
    root: "../../../",
    body: makeExampleBody,
  });

  /* ---- /build/issue/ ---- */
  const issueBody = `<nav class="crumbs" aria-label="Breadcrumb"><ol><li><a href="../">Build</a></li><li aria-current="page">Issue signed cards</li></ol></nav>
<div class="pagehead">
<p class="eyebrow">Guide · Issuer</p>
<h1>Issue signed cards &amp; bound linked records</h1>
<p class="lede">How a clinical issuer publishes post-quantum <code>ML-DSA-65</code> and optional classical transitional <code>ES384</code> keys, signs hash-listed and inline cards, hosts card-bound <code>application/shc2</code> linked records, and handles revocation.</p>
</div>

<section id="jwks">
<h2>1. Publish a mixed <code>AKP</code> + <code>EC</code> JWKS</h2>
<div class="prose">
<p>Generate a FIPS 204 <code>ML-DSA-65</code> keypair and publish the public key at <code>https://&lt;your-issuer&gt;/.well-known/jwks.json</code> using RFC 9964 Algorithm Key Pair format (<code>kty: "AKP"</code>, <code>alg: "ML-DSA-65"</code>, <code>use: "sig"</code>, plus RFC 7638 / RFC 9964 thumbprint <code>kid</code>). This key signs hash-list buckets, inline <code>shc2:/b/</code> links, <code>.shc2</code> files, and bound linked records.</p>
<p>If you also need air-gapped offline QR signatures today, publish a sibling RFC 7517 ECDSA P-384 key in the same <code>keys</code> array (<code>kty: "EC"</code>, <code>crv: "P-384"</code>, <code>alg: "ES384"</code>, <code>use: "sig"</code>, plus RFC 7638 thumbprint <code>kid</code>). Readers match keys strictly by <code>alg_id</code> and <code>key_ref</code> — <code>alg_id = 1</code> only matches <code>AKP</code> <code>ML-DSA-65</code> keys and <code>alg_id = 4</code> only matches <code>EC</code> P-384 keys. See this site's live demonstration JWKS at <a href="../../.well-known/jwks.json"><code>.well-known/jwks.json</code></a> and normative requirements in <a href="../../spec/auth/"><code>spec/auth.md</code></a>.</p>
</div>
</section>

<section id="patterns">
<h2>2. Choose an authentication pattern</h2>
<div class="tablewrap stacks" tabindex="0" role="region" aria-label="Issuer authentication patterns">
<table>
<thead><tr><th>Pattern</th><th>Card overhead</th><th>Offline?</th><th>Revocable?</th><th>Best for</th></tr></thead>
<tbody>
<tr><th scope="row">Hash-listed card (<code>0x80 0x00 0x01</code>, <code>ML-DSA-65</code> PQ)</th><td data-label="Overhead">~41 bytes</td><td data-label="Offline?">No (bucket lookup)</td><td data-label="Revocable?">Yes</td><td data-label="Best for">Post-quantum QR-sized authenticated cards with instant revocation and no linked-record server.</td></tr>
<tr><th scope="row">Summary with bound linked record (<code>ML-DSA-65</code> PQ)</th><td data-label="Overhead">Embedded link only</td><td data-label="Offline?">Summary offline; proof online</td><td data-label="Revocable?">Yes (drop/expire link)</td><td data-label="Best for">Offline QR summary linked to a full signed <code>application/shc2</code> EHR record.</td></tr>
<tr><th scope="row">Inline signed QR (<code>0x80 0x00 0x02</code>, <code>alg_id = 4</code>, <code>ES384</code>)</th><td data-label="Overhead">~134 bytes (96 B raw <code>r || s</code>)</td><td data-label="Offline?">Yes (after key cache)</td><td data-label="Revocable?">No</td><td data-label="Best for">Classical transitional offline QR verification today (native WebCrypto; not quantum-resistant; PQ-only readers can reject via <code>allowedAlgs</code>).</td></tr>
<tr><th scope="row">Inline signed link / file (<code>0x80 0x00 0x02</code>, <code>alg_id = 1</code>, <code>ML-DSA-65</code> PQ)</th><td data-label="Overhead">~3,347 bytes (3,309 B sig)</td><td data-label="Offline?">Yes (after key cache)</td><td data-label="Revocable?">No</td><td data-label="Best for">Post-quantum air-gapped <code>shc2:/b/</code> links, <code>.shc2</code> files, and remote <code>application/shc2</code> files.</td></tr>
<tr><th scope="row">Hash-listed link-only card (<code>ML-DSA-65</code> PQ)</th><td data-label="Overhead">~41 bytes + link</td><td data-label="Offline?">No</td><td data-label="Revocable?">Yes (hash list &amp; link)</td><td data-label="Best for">Zero-PHI QR codes whose link URL and key are authenticated before any HTTP fetch.</td></tr>
</tbody>
</table>
</div>
<p class="note prose"><b>Post-quantum policy note:</b> <code>ES384</code> (<code>alg_id = 4</code>) uses raw 96-byte IEEE P1363 <code>r || s</code> signatures (never ASN.1 DER) and is explicitly labeled classical transitional so readers and verifiers never confuse it with post-quantum <code>ML-DSA-65</code>. Post-quantum-only readers enforce <code>allowedAlgs: [AUTH_ALG.ML_DSA_65]</code>.</p>
</section>

<section id="hash-lists">
<h2>3. Maintain 4-hex prefix hash lists &amp; revocation</h2>
<div class="prose">
<p>For each hash-listed card, pick a fresh random 16-byte <code>salt</code>, compute <code>SHA-256("shc2-hash-v1\\0" || salt || card_body)</code>, and add the lowercase hex digest to the signed bucket file at <code>/.well-known/shc2-hashes/&lt;4-hex&gt;.json</code> (with <code>typ: "shc2-hash-bucket+jwt"</code> and required claims <code>iss</code>, <code>prefix</code>, <code>iat</code>, <code>hashes</code>). Issuers with smaller active card populations may choose a shorter prefix (such as 2 hex characters = 256 buckets) to widen per-bucket anonymity sets (<a href="../../learn/security/">Security &amp; privacy model</a>).</p>
<p>To revoke a card, remove its hash from <code>hashes</code> (or place it in the bucket's <code>revoked</code> array for an explicit <em>"Revoked by issuer &lt;iss&gt;"</em> banner) and re-sign the bucket.</p>
</div>
</section>

<section id="linked-records">
<h2>4. Host bound <code>application/shc2</code> linked records</h2>
<div class="prose">
<p>Encrypt a signed <code>application/shc2</code> card inside a standard AES-256-GCM SMART Health Link JWE (<code>alg: "dir"</code>, <code>enc: "A256GCM"</code>, <code>cty: "application/shc2"</code> — never set <code>zip: "DEF"</code> on already-compressed <code>application/shc2</code> payloads). Set <code>bind_kind = 0x01</code> (<code>BIND_TO_CARD</code>) with <code>SHA-256(qr_card_body)</code> so the remote signature cryptographically binds to the exact offline QR summary.</p>
<ul class="dense">
<li><b>Direct mode (<code>flag: "U"</code>):</b> host the static JWE at <code>shlink.url</code> over HTTPS <code>GET</code> — works on static CDNs and GitHub Pages with zero backend compute.</li>
<li><b>Manifest mode (<code>POST</code>):</b> return <code>{ files: [{ contentType: "application/shc2", location | embedded }, ...] }</code> to support passcodes (<code>flag: "P"</code>), long-term updates (<code>flag: "L"</code>), multi-file bundles, or optional sibling <code>application/fhir+json</code> files for FHIR-JSON-only readers.</li>
</ul>
<p class="actions"><a class="button primary" href="../../compose/">Sign &amp; bind live cards in Compose</a> <a class="button" href="../../spec/auth/">spec/auth.md</a> <a class="button" href="../../spec/linked-records/">spec/linked-records.md</a></p>
</div>
</section>`;

  const issue = page({
    title: "Issue signed cards: SMART Health Cards Lab",
    description: "Issuer guide: mixed AKP (ML-DSA-65) and EC P-384 (ES384) JWKS, 4-hex ML-DSA-65 hash lists, inline signed QR and link cards, self-hosted application/shc2 linked records, and revocation.",
    current: "build",
    root: "../../",
    body: issueBody,
    mainClass: "docpage",
  });

  /* ---- /build/codec/ ---- */
  const codecBody = `<nav class="crumbs" aria-label="Breadcrumb"><ol><li><a href="../">Build</a></li><li aria-current="page">Write a codec</li></ol></nav>
<div class="pagehead">
<p class="eyebrow">Guide · Codec author</p>
<h1>Write a codec</h1>
<p class="lede">Start with closed FHIR R4 FSH profiles and benchmark against <code>fhir-generic</code> (<code>id: 1</code>) first — then build, visualize, and verify a zero-import, integer-only WebAssembly codec on <code>shc2-codec-kit</code>.</p>
</div>

<section id="authoring-guides">
<h2>Three authoring playbooks</h2>
<p class="prose">Each stage of codec development has one authoritative playbook rather than scattered checklists:</p>
<div class="card-grid">
<article class="card-tile">
<h3><a href="making-a-codec/">Making a new codec</a> <span class="tag">Playbook</span></h3>
<p>Six-step end-to-end guide: author closed FSH profiles, benchmark 4 sample Bundles against <code>fhir-generic</code> first, implement <code>#![no_std]</code> WASM on <code>shc2-codec-kit</code>, and pass all verification gates.</p>
<p class="actions" style="margin:var(--space-2) 0 0"><a class="button small primary" href="making-a-codec/">Read playbook</a></p>
</article>
<article class="card-tile">
<h3><a href="schema-guide/">TypeScript <code>model.d.ts</code> guide</a> <span class="tag">Schema</span></h3>
<p>Mirror closed FSH <code>StructureDefinition</code>s 1:1 inside <code>{ bundle?, shlink? }</code>: file-top banner, JSDoc bounds, exact UCUM decimals, <code>@code</code> bindings, and verified <code>codec-derived</code> summaries.</p>
<p class="actions" style="margin:var(--space-2) 0 0"><a class="button small primary" href="schema-guide/">Read schema guide</a></p>
</article>
<article class="card-tile">
<h3><a href="visualization-guide/">FHIR-native visualization guide</a> <span class="tag">Viewer</span></h3>
<p>Build zero-codec-coupling <code>canRender(bundle)</code> viewer plugins with clinical safety alerts, honest provenance, pure inline SVGs, strict XSS escaping, and responsive <code>320px–1280px</code> layouts.</p>
<p class="actions" style="margin:var(--space-2) 0 0"><a class="button small primary" href="visualization-guide/">Read visualization guide</a></p>
</article>
</div>
</section>

<section id="closed-profiles">
<h2>Five-step authoring roadmap</h2>
<ol class="dense prose">
<li><b>Define closed FHIR R4 profiles &amp; mirror 1:1 in <code>model.d.ts</code>:</b> Derive closed FSH/SUSHI profiles in <code>codecs/&lt;name&gt;/profiles/</code> (from a pinned upstream HL7 IG where one exists, or base FHIR R4) and mirror them 1:1 in <code>model.d.ts</code> inside the universal <code>{ "bundle"?: ClosedFhirBundle, "shlink"?: EmbeddedLink }</code> contract. Browse all 14 published suites on <a href="../../profiles/">Closed FHIR profiles</a>.</li>
<li><b>Benchmark <code>fhir-generic</code> (<code>id: 1</code>) first:</b> Pack four representative closed FHIR Bundles (minimal, typical, complex, hybrid with <code>shlink</code>) through <a href="../../codecs/fhir-generic/"><code>fhir-generic</code></a>. If it already fits your QR target (e.g. Version 25-L on phone screens), stop there and ship a FHIR-native viewer plugin directly.</li>
<li><b>Build zero-import WASM on <code>shc2-codec-kit</code>:</b> Implement a <code>#![no_std]</code>, <code>#[forbid(unsafe_code)]</code>, zero-float <code>wasm32-unknown-unknown</code> module reusing <a href="${REPO}/tree/main/crates/shc2-codec-kit"><code>crates/shc2-codec-kit</code></a> (<code>fhir_bundle</code>, <code>strpool</code>, <code>shlink</code>, <code>bits</code>, <code>date</code>, <code>json</code>, <code>export_shc_codec!</code>). Canonical codecs guarantee bit-for-bit idempotence (<code>shc_encode(shc_decode(wire)) === wire</code>), strict <code>resource:N</code> references, and mathematically verified optional <code>codec-derived</code> summaries (<a href="../../spec/codec-abi/"><code>spec/codec-abi.md</code></a>, <a href="../../spec/codec-kit/"><code>spec/codec-kit.md</code></a>).</li>
<li><b>Verify all gates:</b> Run <code>bun run docs:gen &amp;&amp; bun run docs:check</code> (static <code>auditWasm</code>, <code>shc_info()</code>, enum lint, live <code>shlink</code> smoke test, JSON Schema freshness, test vectors) and <code>bun tools/check-profiles.ts &lt;name&gt; --compile --tx online</code> (5-stage SUSHI + HL7 FHIR Validator 7.0.5 + WASM round-trip check).</li>
<li><b>Deploy permissionlessly by SHA-256:</b> Wrap cards with <code>0x00 || sha256(wasm)</code> and publish the verified module at <code>codecs/sha256/&lt;hex&gt;.wasm</code> — no central registry approval required (<a href="../../spec/registry/"><code>spec/registry.md</code></a>).</li>
</ol>
<p class="actions"><a class="button primary" href="making-a-codec/">Start with Making a new codec</a> <a class="button" href="../../profiles/">Browse all 14 closed profile suites</a> <a class="button" href="../../spec/codec-abi/">Codec ABI spec</a> <a class="button" href="../../codecs/">Browse ${codecCountLabel} reference codecs</a></p>
</section>`;

  const codec = page({
    title: "Write a codec: SMART Health Cards Lab",
    description: "Codec author roadmap linking the making-a-codec playbook, model.d.ts schema guide, FHIR-native visualization guide, closed FHIR profiles, and normative ABI specs.",
    current: "build",
    root: "../../",
    body: codecBody,
    mainClass: "docpage",
  });

  return { index, read, make, makeExample, issue, codec, facts };
}
