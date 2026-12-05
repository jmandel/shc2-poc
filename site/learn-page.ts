/**
 * learn-page.ts — builds the /learn/ hub and illustrated walkthroughs:
 *   /learn/            Hub linking all 6 walkthroughs & explanations
 *   /learn/anatomy/    C1–C3 walkthrough (QR text -> bytes -> card -> codec -> FHIR) + architecture diagrams
 *   /learn/trust/      C7–C9 walkthrough + complete D2 Trust States table + live working & broken demo cards
 *   /learn/codecs/     Baseline (fhir-generic) vs canonical domain codecs, closed models, shared strpool
 */
import { packAuthHashCheck, packInnerBody, parse, parseEnvelope } from "../src/card.ts";
import { sha256 } from "../src/host.ts";
import { qrToSvg } from "../src/qr.ts";
import { bytesToDigits, cardBytesFromText, SCHEME, toLinkText, toViewerQr } from "../src/transport.ts";
import { architecturePage } from "./architecture-page.ts";
import {
  formatWasmSize,
  loadCodecManifest,
  loadMeasurements,
  type HashAddressedCodecEntry,
  type PublishedCodecEntry,
} from "./codecs-page.ts";
import { DEMO_ISSUER, type DemoIssuerBundle } from "./demo-issuer.ts";
import type { MeasuredExtensionCodec } from "./extensions.ts";
import type { PersonaRow } from "./home.ts";
import { esc, num, page } from "./layout.ts";
import { PAGE_NAMES } from "./shared/terms.ts";

const utf8 = new TextEncoder();

export interface LearnPagesOutput {
  index: string;
  anatomy: string;
  trust: string;
  codecs: string;
}

const hexPrefix = (bytes: Uint8Array, n: number) =>
  Array.from(bytes.subarray(0, n), (b) => b.toString(16).padStart(2, "0")).join(" ");

/** Build a deliberately broken signed card (1-bit flipped in ML-DSA-65 signature, valid 2-byte check). */
async function buildTamperedSignedLink(validLinkBody: string): Promise<string> {
  const raw = cardBytesFromText(`${SCHEME}${validLinkBody}`);
  const parsed = parseEnvelope(raw);
  if (parsed.auth.kind !== "inline-sig") {
    throw new Error(`expected inline-sig card for tampered demo, got ${parsed.auth.kind}`);
  }
  const tampered = raw.slice();
  const sigEnd = raw.length - 2 - parsed.inner.rawBody.length;
  const flipIndex = Math.max(sigEnd - 16, 4);
  tampered[flipIndex] = tampered[flipIndex]! ^ 0x01;
  const bodyWithoutCheck = tampered.subarray(0, tampered.length - 2);
  const newCheck = (await sha256(bodyWithoutCheck)).subarray(0, 2);
  tampered.set(newCheck, tampered.length - 2);
  return toLinkText(tampered, "#");
}

/** Build a deliberately unlisted hash-listed card (valid wrapper & check, salt not published by issuer). */
async function buildUnlistedHashCard(ext: MeasuredExtensionCodec): Promise<{ viewerHash: string; cardBytes: number }> {
  const sample =
    ext.samples.find((s) => s.name === "glasses-and-contacts-rx" || s.name === "minimal-screening") ?? ext.samples[0]!;
  const inner = packInnerBody(parse(sample.cardRaw));
  const salt = (await sha256(utf8.encode("shc2-demo-unlisted-salt-v1"))).slice(0, 16);
  const card = packAuthHashCheck({ iss: DEMO_ISSUER, salt, inner });
  return {
    viewerHash: toLinkText(card, "#"),
    cardBytes: card.length,
  };
}

export async function learnPages(opts: {
  published: PublishedCodecEntry[];
  cycleLog: HashAddressedCodecEntry;
  rows: PersonaRow[];
  extensions: MeasuredExtensionCodec[];
  demo: DemoIssuerBundle;
}): Promise<LearnPagesOutput> {
  const { published, cycleLog, rows, extensions, demo } = opts;
  const fhirGeneric = published.find((c) => c.name === "fhir-generic")!;
  const hero = rows.find((r) => r.name === "copper-iud") ?? rows[0]!;
  const qr = toViewerQr(hero.firstBytes, { ecLevel: "L", maxVersion: 40 });
  const ratio = Math.round(hero.bundleBytes / hero.cardBytes);

  /* ---- /learn/ (hub) ---- */
  const indexBody = `<div class="pagehead">
<p class="eyebrow">SMART Health Cards Lab · Learn</p>
<h1>Learn</h1>
<p class="lede">Six illustrated walkthroughs and explanations covering how a QR code carries a full clinical record offline, how readers check issuer trust, how codecs achieve 10×–1,000× compression, and why the protocol is designed this way.</p>
</div>

<section id="walkthroughs">
<h2>Illustrated walkthroughs</h2>
<div class="card-grid">
<article class="card-tile">
<h3><a href="anatomy/">Card anatomy</a> <span class="tag">C1–C3</span></h3>
<p>Follow one real record from camera scan to FHIR Bundle: QR text, binary card framing, 2-byte integrity check, zero-import WebAssembly execution, and four architecture diagrams.</p>
<p class="actions" style="margin:var(--space-2) 0 0"><a class="button small primary" href="anatomy/">Read walkthrough</a> <a class="button small" href="../codecs/cycle-log/explain/">Bit-level explainer</a></p>
</article>
<article class="card-tile">
<h3><a href="trust/">Trust &amp; verification</a> <span class="tag">C7–C9</span></h3>
<p>Unsigned, hash-listed, signed, and card-bound linked records: the complete 11-state reader trust table (D2) with live clickable cards — including deliberately tampered and unlisted cards.</p>
<p class="actions" style="margin:var(--space-2) 0 0"><a class="button small primary" href="trust/">Explore trust states</a> <a class="button small" href="../view/">Open Viewer</a></p>
</article>
<article class="card-tile">
<h3><a href="codecs/">How codecs work</a> <span class="tag">C3–C6</span></h3>
<p>Universal baseline (<code>fhir-generic</code>) versus canonical domain codecs, closed input models with open FHIR escapes, and the shared <code>shc2-codec-kit</code> string pool.</p>
<p class="actions" style="margin:var(--space-2) 0 0"><a class="button small primary" href="codecs/">Read explainer</a> <a class="button small" href="../codecs/">Codec directory</a></p>
</article>
</div>
</section>

<section id="explanations">
<h2>Design explanations</h2>
<dl class="facts">
<div><dt><a href="rationale/">Design rationale</a></dt><dd>Goals, non-goals, why decimal-digit QR transport, why zero-import WebAssembly, and why closed input models beat raw FHIR JSON.</dd></div>
<div><dt><a href="security/">Security &amp; privacy model</a></dt><dd>Threat model, why the WebAssembly sandbox (not the signature) guards against hostile bytes, honest hash-list anonymity sets, link privacy, and revocation limits.</dd></div>
<div><dt><a href="decisions/">Design decisions &amp; open questions</a></dt><dd>Settled architectural decisions (D1–D6) recorded so they are not reopened, plus open questions under investigation.</dd></div>
</dl>
</section>

<section id="next">
<h2>Ready to build or read the spec?</h2>
<p class="actions"><a class="button" href="../build/">Build guides by role</a> <a class="button" href="../spec/">Normative specifications</a> <a class="button" href="../evidence/">Evidence &amp; measurements</a></p>
</section>`;

  const index = page({
    title: "Learn: SMART Health Cards Lab",
    description: "Illustrated walkthroughs and design explanations for SMART Health Cards Lab: card anatomy, trust states, codecs, rationale, security, and decisions.",
    current: "learn",
    root: "../",
    body: indexBody,
    mainClass: "docpage",
  });

  /* ---- /learn/anatomy/ ---- */
  const archRaw = architecturePage({ wasmBytes: cycleLog.bytes }).body;
  // Strip architecture-page's own breadcrumb and pagehead so /learn/anatomy/ has one clean h1 and breadcrumb,
  // and update diagram labels to reflect hash-addressed cycle-log (0x00 || sha256, 33-byte codec reference).
  const archSections = archRaw
    .replace(/<nav class="crumbs"[\s\S]*?<\/nav>\s*/, "")
    .replace(/<div class="pagehead">[\s\S]*?<\/div>\s*/, "")
    .replace(/\[1B codec id 1\]/g, `[33B 0x00 || sha256]`)
    .replace(/<code>\[codec id\]\[payload\]\[2B SHA-256 check\]<\/code>/g, `<code>[codec ref][payload][2B SHA-256 check]</code>`)
    .replace(/\(codec output \+ 1B codec id \+ 2B SHA-256 check\)/g, `(codec output + codec ref + 2B SHA-256 check; 35 B framing for hash-addressed codecs, earlier 3 B baseline bars shown below)`);

  const heroAlt = `QR code, Version ${qr.version}-${qr.ecLevel}: ${hero.name} sample record as ${num.format(hero.digits.length)} digits`;
  const checkHex = hexPrefix(hero.firstBytes.subarray(hero.firstBytes.length - 2), 2);
  const anatomyBody = `<nav class="crumbs" aria-label="Breadcrumb"><ol><li><a href="../">Learn</a></li><li aria-current="page">Card anatomy</li></ol></nav>
<div class="pagehead">
<p class="eyebrow">Walkthrough · C1–C3</p>
<h1>Card anatomy: QR text to FHIR Bundle</h1>
<p class="lede">How one scannable QR code carries a year of clinical data offline: QR text becomes raw bytes, the card names a codec (registered <code>fhir-generic</code> id 1, or a hash-addressed domain codec <code>0x00 || sha256</code>) and verifies a 2-byte check, and a zero-import WebAssembly program expands the payload into standard FHIR JSON on the reading device.</p>
</div>

<section id="walkthrough">
<h2>One real card, step by step</h2>
<div class="hero" style="padding:var(--space-3) 0 var(--space-4)">
<figure class="hero-qr" style="margin:0">
<div class="qr"><a class="qr-link" href="../../view/${toLinkText(hero.firstBytes, "#")}" aria-label="Open this card in Viewer — ${esc(heroAlt)}">${qrToSvg(qr, { border: 4 }).replace("<svg ", '<svg aria-hidden="true" ')}</a></div>
</figure>
<div class="hero-facts">
<p class="hero-who">Sample record: <b>${esc(hero.name)}</b> — ${esc(hero.title)}.</p>
<ol class="stages">
<li><span class="k">1. QR text (<a href="../../spec/transport/">transport</a>)</span><span class="v">Version ${qr.version}-${qr.ecLevel}</span><span class="d"><code>https://lab.smarthealth.cards/#shc2:/</code> + ${num.format(hero.digits.length)} numeric digits (7 bytes → 17 digits, 98.8% density)</span></li>
<li><span class="k">2. Card bytes (<a href="../../spec/card/">card framing</a>)</span><span class="v">${num.format(hero.cardBytes)} bytes</span><span class="d">33-byte hash-addressed ref <code>00 ${cycleLog.sha256.slice(0, 8)}…</code> (<code>cycle-log</code>) + ${num.format(hero.cardBytes - 35)}-byte codec input + 2-byte SHA-256 check <code>${checkHex}</code></span></li>
<li><span class="k">3. Sandboxed codec (<a href="../../spec/codec-abi/">CODEC-ABI v0.2</a>)</span><span class="v">${num.format(hero.bundleBytes)} bytes FHIR</span><span class="d">${num.format(hero.entries)} entries (${num.format(ratio)}× expansion), zero host imports, deterministic bytes</span></li>
</ol>
<p class="actions">
<a class="button primary" href="../../view/${toLinkText(hero.firstBytes, "#")}">Open in Viewer</a>
<a class="button" href="../../codecs/cycle-log/explain/">Inspect every bit (${PAGE_NAMES.explain})</a>
</p>
</div>
</div>
<p class="prose">For pasted or messaged links (never QR codes), the same card bytes can also be written as compact base64url link text: <code>${SCHEME}b/&lt;base64url&gt;</code>. Either way, the card sits after the URL fragment <code>#</code> so the browser never sends patient data to a server.</p>
<p class="prose">Normative specifications: <a href="../../spec/transport/">Transport (C1)</a> · <a href="../../spec/card/">Card framing (C2)</a> · <a href="../../spec/codec-abi/">Codec interface (C3)</a>.</p>
</section>

${archSections}`;

  const anatomy = page({
    title: "Card anatomy: SMART Health Cards Lab",
    description: "Walkthrough of QR text, card framing, 2-byte check, zero-import WebAssembly codec execution, and architecture diagrams.",
    current: "learn",
    root: "../../",
    css: "../../home.css",
    body: anatomyBody,
    mainClass: "docpage",
  });

  /* ---- /learn/trust/ ---- */
  const pickDemo = (id: string) => demo.cards.find((c) => c.id === id);
  const hashListedCard = pickDemo("ips-mode-e-hash-bucket");
  const es384QrCard = pickDemo("childhood-vaccines-es384");
  const boundLinkedCard = pickDemo("ips-hybrid-full");
  const signedCard = pickDemo("ips-mode-d-inline-mldsa");
  const hashListedLinkCard = pickDemo("authenticated-shlink-only");
  const unlistedExt = extensions.find((e) => e.name === "eye-exam") ?? extensions[0]!;

  const tamperedSignedHash = signedCard ? await buildTamperedSignedLink(signedCard.cardBody) : null;
  const unlistedHashCard = await buildUnlistedHashCard(unlistedExt);
  const truncatedDigitsHash = `#${SCHEME}${hero.digits.slice(0, -3)}`;

  const d2Rows: [string, string, string, "pos" | "neu" | "caut" | "loud", string, string][] = [
    ["1", "Unsigned card", "Yes", "neu", "Neutral", "Unsigned. No issuer has vouched for this card."],
    ["2", "Hash list: card is on the issuer's list", "Yes", "pos", "Positive", "Hash-listed by <iss>"],
    ["3", "Hash list: list unreachable (offline / network error)", "Yes", "caut", "Caution", "Could not reach issuer <iss> to check this card."],
    ["4", "Hash list: card not on list, or list signature invalid / expired / missing claims", "Yes", "loud", "Loud", "Issuer <iss> does not list this card"],
    ["5", "Hash list: card revoked", "Yes", "loud", "Loud", "Revoked by issuer <iss>"],
    ["6", "Signed card: signature invalid", "Yes", "loud", "Loud", "Signature does not match. This card may have been altered or forged."],
    ["7", "Signed card: key not found, algorithm unsupported, or verifier/JWKS unreachable", "Yes", "caut", "Caution", "Signed, but the signature could not be checked."],
    ["8", "Linked record: signed and bound to this card", "Yes", "pos", "Positive", "Signed by <iss> and bound to this card"],
    ["9", "Linked record: signed, but bound to a different card or not bound (bind_kind = 0x00)", "Yes", "loud", "Loud", "Signed by <iss>, but not issued for this card"],
    ["10", "Linked record: signature invalid", "Yes", "loud", "Loud", "Signature does not match. This card may have been altered or forged."],
    ["11", "Linked record: unsigned (plain application/fhir+json or unsigned application/shc2)", "Yes", "neu", "Neutral / Caution", "Unsigned linked record"],
  ];

  const trustBody = `<nav class="crumbs" aria-label="Breadcrumb"><ol><li><a href="../">Learn</a></li><li aria-current="page">Trust &amp; verification</li></ol></nav>
<div class="pagehead">
<p class="eyebrow">Walkthrough · C7–C9</p>
<h1>Trust, post-quantum auth &amp; algorithm agility</h1>
<p class="lede">Cards are unsigned by default for patient-shared records. When an issuer vouches for a card, the algorithm-agile authentication wrapper supports post-quantum <code>ML-DSA-65</code> (hash-listed QR cards and inline links/files) alongside classical transitional <code>ES384</code> (<code>alg_id = 4</code>) for offline-verifiable QR codes today. Readers always verify authentication <em>before</em> running any codec (D1), never hide a failure (D2), and refuse outright only damaged, reserved, or unsafe bytes (D3).</p>
</div>

<section id="auth-patterns">
<h2>Authentication patterns &amp; algorithm agility</h2>
<p class="prose">A FIPS 204 <code>ML-DSA-65</code> signature is 3,309 bytes — larger than the 2,879-byte maximum of a single Version 40-L QR code. Rather than forcing one trade-off on every transport, the signed-card envelope (<code>0x80 0x00 0x02</code>) carries a <code>1-byte alg_id</code> and <code>sig_len</code>:</p>
<div class="tablewrap stacks" tabindex="0" role="region" aria-label="Trust and signature algorithm patterns">
<table>
<thead><tr><th>Pattern</th><th>Wrapper / <code>alg_id</code></th><th>Overhead</th><th>Quantum status</th><th>Transport &amp; revocation</th></tr></thead>
<tbody>
<tr><th scope="row">Unsigned</th><td data-label="Wrapper">None (<code>2 B</code> SHA-256 check)</td><td data-label="Overhead"><code>+0 B</code></td><td data-label="Quantum status">No issuer signature</td><td data-label="Transport">Any QR or link; patient-held default.</td></tr>
<tr><th scope="row">Hash-listed (<code>ML-DSA-65</code>)</th><td data-label="Wrapper"><code>0x80 0x00 0x01</code></td><td data-label="Overhead"><code>~+41 B</code></td><td data-label="Quantum status"><span class="treat treat-pos">Post-quantum</span></td><td data-label="Transport">Fits in QR (+1 version); k-anonymous 4-hex bucket lookup + instant revocation.</td></tr>
<tr><th scope="row">Inline signed QR (<code>ES384</code>)</th><td data-label="Wrapper"><code>0x80 0x00 0x02</code>, <code>alg_id = 4</code></td><td data-label="Overhead"><code>~+134 B</code> (96 B <code>r || s</code>)</td><td data-label="Quantum status"><span class="treat treat-caut">Classical transitional</span></td><td data-label="Transport">Fits inline in QR today; air-gapped offline verify via native WebCrypto; not revocable.</td></tr>
<tr><th scope="row">Inline signed link / file (<code>ML-DSA-65</code>)</th><td data-label="Wrapper"><code>0x80 0x00 0x02</code>, <code>alg_id = 1</code></td><td data-label="Overhead"><code>~+3,347 B</code> (3,309 B sig)</td><td data-label="Quantum status"><span class="treat treat-pos">Post-quantum</span></td><td data-label="Transport">Air-gapped offline PQ verify for <code>shc2:/b/</code> links, <code>.shc2</code> files, and bound linked records.</td></tr>
</tbody>
</table>
</div>
<aside class="notice" aria-label="Why ES384 is labeled classical transitional">
<p><b>Why <code>ES384</code> is explicitly labeled classical transitional:</b> ECDSA P-384 / SHA-384 (<code>alg_id = 4</code>) provides offline QR issuer signatures today with native WebCrypto and zero extra WASM verifier, while proving live <code>alg_id</code> agility until compact NIST post-quantum signatures (<code>alg_id 5+</code>) can slot into the exact same QR envelope. Because <code>ES384</code> is <em>not</em> quantum-resistant, readers surface it as classical transitional — and post-quantum-only readers can restrict <code>allowedAlgs</code> (e.g., <code>[AUTH_ALG.ML_DSA_65]</code>) so classical signatures are rejected with D2 caution state #7 (<em>"Signed, but the signature could not be checked."</em>).</p>
</aside>
</section>

<section id="live-demos">
<h2>Try live trust states in the Viewer</h2>
<p class="prose">Every card below is built with this site's demonstration mixed JWKS (<a href="../../.well-known/jwks.json"><code>.well-known/jwks.json</code></a>) publishing both a FIPS 204 <code>ML-DSA-65</code> key (<code>kty: "AKP"</code>) and an <code>ES384</code> P-384 key (<code>kty: "EC"</code>), verified in your browser via native WebCrypto or the pinned 14 KB <a href="../../verify/ml-dsa-65.wasm"><code>ml-dsa-65.wasm</code></a> verifier. Click both valid cards and deliberately broken cards to see D1–D3 live.</p>

<h3>Valid &amp; unsigned cards</h3>
<div class="card-grid">
<article class="card-tile card-neu">
<h3>Unsigned card <span class="treat treat-neu">Neutral</span></h3>
<p>Self-reported <code>cycle-log</code> record (${num.format(hero.cardBytes)} B, Version ${qr.version}-L). No issuer signature wrapper; shows <em>"Unsigned. No issuer has vouched for this card."</em></p>
<p class="actions" style="margin:var(--space-2) 0 0"><a class="button small primary" href="../../view/${toLinkText(hero.firstBytes, "#")}">Open unsigned card</a></p>
</article>
${hashListedCard ? `<article class="card-tile card-pos">
<h3>Hash-listed card <span class="treat treat-pos">Positive · PQ</span></h3>
<p>${esc(hashListedCard.title)} (${num.format(hashListedCard.cardBytes)} B). Looked up in <code>.well-known/shc2-hashes/${esc(hashListedCard.hashPrefix ?? "")}.json</code>; shows <em>"Hash-listed by ${DEMO_ISSUER}"</em>.</p>
<p class="actions" style="margin:var(--space-2) 0 0"><a class="button small primary" href="../../view/${hashListedCard.viewerHash}">Open hash-listed card</a></p>
</article>` : ""}
${es384QrCard ? `<article class="card-tile card-pos">
<h3>Inline signed QR (<code>ES384</code>) <span class="treat treat-caut">Offline QR · Classical transitional</span></h3>
<p>${esc(es384QrCard.title)} (${num.format(es384QrCard.cardBytes)} B${es384QrCard.qrL != null ? `, Version ${es384QrCard.qrL}-L` : ""}). Carries an inline 96-byte <code>ES384</code> (<code>alg_id = 4</code>) signature directly inside one scannable QR code — verified offline via WebCrypto before decode.</p>
<p class="actions" style="margin:var(--space-2) 0 0"><a class="button small primary" href="../../view/${es384QrCard.viewerHash}">Open ES384 signed QR card</a></p>
</article>` : ""}
${boundLinkedCard ? `<article class="card-tile card-pos">
<h3>Summary with bound linked record <span class="treat treat-pos">Positive · PQ</span></h3>
<p>Elena Martinez IPS offline summary (${num.format(boundLinkedCard.cardBytes)} B) whose embedded link decrypts a signed <code>application/shc2</code> longitudinal record bound via <code>binds_sha256</code>.</p>
<p class="actions" style="margin:var(--space-2) 0 0"><a class="button small primary" href="../../view/${boundLinkedCard.viewerHash}">Open bound linked card</a></p>
</article>` : ""}
${signedCard ? `<article class="card-tile card-pos">
<h3>Signed card (link text) <span class="treat treat-pos">Positive · PQ</span></h3>
<p>Oncology IPS carrying an inline 3,309-byte <code>ML-DSA-65</code> signature in <code>shc2:/b/</code> link text (${num.format(signedCard.cardBytes)} B). Verifies offline before decode; shows <em>"Signed by ${DEMO_ISSUER}"</em>.</p>
<p class="actions" style="margin:var(--space-2) 0 0"><a class="button small primary" href="../../view/${signedCard.viewerHash}">Open signed card</a></p>
</article>` : ""}
${hashListedLinkCard ? `<article class="card-tile card-pos">
<h3>Hash-listed link-only card <span class="treat treat-pos">Positive · PQ</span></h3>
<p>Zero inline PHI (${num.format(hashListedLinkCard.cardBytes)} B). Issuer's signed hash list vouches for the embedded link URL and key <em>before</em> any HTTP fetch occurs.</p>
<p class="actions" style="margin:var(--space-2) 0 0"><a class="button small primary" href="../../view/${hashListedLinkCard.viewerHash}">Open link-only card</a></p>
</article>` : ""}
</div>

<h3>Deliberately broken cards (test D2 loud failures &amp; D3 refusals)</h3>
<div class="card-grid">
${tamperedSignedHash ? `<article class="card-tile card-loud">
<h3>1-bit flipped signed card <span class="treat treat-loud">Loud failure</span></h3>
<p>Valid 2-byte transport check and intact inner record, with 1 bit flipped inside the inline <code>ML-DSA-65</code> signature. Triggers the non-dismissible banner: <em>"Signature does not match. This card may have been altered or forged."</em></p>
<p class="actions" style="margin:var(--space-2) 0 0"><a class="button small" href="../../view/${tamperedSignedHash}">Test tampered signature</a></p>
</article>` : ""}
<article class="card-tile card-loud">
<h3>Unlisted hash-listed card <span class="treat treat-loud">Loud failure</span></h3>
<p>Wraps a real <code>${esc(unlistedExt.name)}</code> card (${num.format(unlistedHashCard.cardBytes)} B) naming <code>${DEMO_ISSUER}</code> with a salt never published in its hash lists. Triggers the non-dismissible banner: <em>"Issuer ${DEMO_ISSUER} does not list this card"</em>.</p>
<p class="actions" style="margin:var(--space-2) 0 0"><a class="button small" href="../../view/${unlistedHashCard.viewerHash}">Test unlisted card</a></p>
</article>
<article class="card-tile card-loud">
<h3>Truncated card (bad 2-byte check) <span class="treat treat-loud">Outright refusal</span></h3>
<p>Drops the last 3 digits from a valid QR card. Fails the 2-byte SHA-256 check in Step 2 (D3): the reader refuses outright and decodes nothing.</p>
<p class="actions" style="margin:var(--space-2) 0 0"><a class="button small" href="../../view/${truncatedDigitsHash}">Test outright refusal</a></p>
</article>
</div>
</section>

<section id="d2-table">
<h2>Complete reader trust states (D2)</h2>
<p class="prose">Per <a href="../../spec/reader/"><code>spec/reader.md</code></a>, the word <b>"verified"</b> appears in the UI only in positive states where every cryptographic and binding check passed. Whenever a card is in a <b>Loud</b> state, the reader MUST show a non-dismissible alert banner, style the record as untrusted, suppress all positive trust wording, and require an explicit warned click before fetching any embedded link.</p>
<div class="tablewrap stacks" tabindex="0" role="region" aria-label="Complete D2 reader trust states table">
<table>
<thead><tr><th class="n">#</th><th>Situation</th><th>Shown?</th><th>Treatment</th><th>Required label wording</th></tr></thead>
<tbody>
${d2Rows.map(([n, sit, shown, cls, treat, label]) => `<tr>
<td class="n" data-label="#">${n}</td>
<th scope="row">${esc(sit)}</th>
<td data-label="Shown?">${shown}</td>
<td data-label="Treatment"><span class="treat treat-${cls}">${treat}</span></td>
<td data-label="Required label"><code>${esc(label)}</code></td>
</tr>`).join("\n")}
</tbody>
</table>
</div>
</section>

<section id="check-order">
<h2>Fixed check order (D1) &amp; outright refusals (D3)</h2>
<ol class="dense prose">
<li><b>Transport decode:</b> convert QR digits or <code>shc2:/b/</code> base64url into raw card bytes. Malformed text is refused outright (D3).</li>
<li><b>Integrity check &amp; wrapper framing:</b> verify the trailing 2-byte SHA-256 check, dispatch any <code>0x80 0x00</code> authentication wrapper, and parse the inner card body. Bad checks or reserved tags are refused outright (D3).</li>
<li><b>Cryptographic &amp; online authentication (before any codec runs):</b> verify hash-list buckets, inline signatures (<code>ML-DSA-65</code> post-quantum or <code>ES384</code> classical transitional, subject to the reader's <code>allowedAlgs</code> policy), and linked-record <code>binds_sha256</code> commitments. Failures record a loud untrusted state without hiding what the card claims.</li>
<li><b>Codec resolution, pin check &amp; static audit:</b> verify mandatory <code>registry.json</code> or 32-byte hash pin, and run <code>auditWasm</code>. Any violation is refused outright (D3).</li>
<li><b>Sandboxed Web Worker execution:</b> run the zero-import codec under host memory, output, and timeout limits.</li>
<li><b>Display with exact trust label:</b> show the decoded FHIR record strictly under the state determined in Step 3, with any derived clinical guidance clearly labelled as derived.</li>
</ol>
<p class="prose">Read more: <a href="../../spec/reader/">Reader behavior spec (C9)</a> · <a href="../../spec/auth/">Issuer auth spec (C7)</a> · <a href="../../spec/linked-records/">Linked records spec (C8)</a> · <a href="../security/">Security &amp; privacy model</a> · <a href="../../build/issue/">Issuer guide</a>.</p>
</section>`;

  const trust = page({
    title: "Trust & verification: SMART Health Cards Lab",
    description: "Post-quantum ML-DSA-65 and classical transitional ES384 authentication, linked-record binding, the complete 11-state D2 reader trust table, and live working and broken demo cards.",
    current: "learn",
    root: "../../",
    body: trustBody,
    mainClass: "docpage",
  });

  /* ---- /learn/codecs/ ---- */
  const measurements = loadMeasurements();
  const allCodecNames = [fhirGeneric.name, cycleLog.name, ...extensions.map((e) => e.name)];
  const totalCodecs = allCodecNames.length;
  const domainCount = totalCodecs - published.length;
  const extraDomainCount = extensions.length;
  const compareRows = allCodecNames.map((name) => {
    const m = loadCodecManifest(name);
    const ms = measurements.codecs[name]?.samples ?? [];
    const minCard = ms.length ? Math.min(...ms.map((s) => s.cardBytes)) : 0;
    const maxCard = ms.length ? Math.max(...ms.map((s) => s.cardBytes)) : 0;
    const maxRatio = ms.length ? Math.max(...ms.map((s) => Math.round(s.ratio))) : 0;
    const kind = m?.addressing === "registered" ? `Registered (${m.id})` : "Hash-addressed";
    return `<tr>
<th scope="row"><a href="../../codecs/${esc(name)}/"><code>${esc(name)}</code></a></th>
<td data-label="Addressing">${kind}</td>
<td data-label="Class">${m?.canonical ? "Canonical domain" : "Universal baseline"}</td>
<td data-label="FHIR">${esc(m?.fhirVersion ?? "4.0.1")}</td>
<td class="n" data-label="WASM">${m ? formatWasmSize(m.wasmBytes) : "—"}</td>
<td class="n" data-label="Card range">${num.format(minCard)}–${num.format(maxCard)} B</td>
<td class="n" data-label="Peak FHIR ÷ card">${num.format(maxRatio)}×</td>
</tr>`;
  }).join("\n");

  const codecsBody = `<nav class="crumbs" aria-label="Breadcrumb"><ol><li><a href="../">Learn</a></li><li aria-current="page">How codecs work</li></ol></nav>
<div class="pagehead">
<p class="eyebrow">Walkthrough · C3–C6</p>
<h1>How codecs work</h1>
<p class="lede">A codec is a tiny, zero-import WebAssembly program that turns compact binary bytes into a standard FHIR Bundle. Two kinds coexist on the same platform: a universal FHIR baseline and canonical domain codecs.</p>
</div>

<section id="two-classes">
<h2>Registered baseline vs. hash-addressed domain codecs</h2>
<div class="door-grid">
<article class="door-card">
<h3>Registered universal baseline (<code>fhir-generic</code>, id 1)</h3>
<p>The sole registered codec in <code>registry.json</code> (1-byte reference <code>0x01</code>). Compresses <em>any</em> FHIR Bundle (R4, R4B, R5, or R6) and/or an embedded SMART Health Link using Zstd with a trained 112 KiB multi-version FHIR dictionary and deep <code>resource:N</code> reference rewriting — typical 6×–12× compression.</p>
<p class="actions"><a class="button small" href="../../codecs/fhir-generic/">Explore fhir-generic</a> <a class="button small" href="../../compose/">Try in Compose</a></p>
</article>
<article class="door-card">
<h3>Hash-addressed canonical domain codecs (${domainCount} domains)</h3>
<p>All ${domainCount} domain codecs — <code>cycle-log</code> plus ${extraDomainCount} clinical domains — deploy without central registration via <code>0x00 || sha256(wasm)</code>. Each defines a closed clinical input model (<code>model.d.ts</code>) and deterministic wire format (range coding, LPC+Golomb-Rice, spatial prediction, or embedded terminology packs) — achieving 40×–1,000× compression over raw FHIR JSON.</p>
<p class="actions"><a class="button small" href="../../codecs/">Browse all ${totalCodecs} codecs</a> <a class="button small" href="../../build/codec/">Write a codec</a></p>
</article>
</div>
</section>

<section id="why-closed-models">
<h2>Why closed models + shared <code>strpool</code> beat raw FHIR</h2>
<div class="prose">
<p>Standard FHIR JSON repeats resource scaffolding, system URIs, reference boilerplate, and code displays on every entry. General-purpose compression (DEFLATE or Zstd) can remove repeated syntax, but it still pays for every field and cannot know domain correlations — such as daily menstrual cycle patterns, 360 Hz ECG sample autocorrelation, or 32-tooth dental arch symmetry.</p>
<p>Canonical domain codecs follow one design rule: <b>make expected clinical content cheap, and keep everything else possible.</b></p>
<ul class="dense">
<li><b>Expected content uses tight domain tables &amp; models:</b> built-in vocabularies, embedded terminology packs (like 732,411 active concepts in <code>ips-full</code>), and integer-only statistical or differential coders shrink common facts to a few bits.</li>
<li><b>Unexpected content uses open escapes:</b> free-text notes, non-built-in <code>CodeableConcept</code> codings, and custom series remain expressible without dropping facts or inventing synthetic URIs.</li>
<li><b>Shared <code>shc2-codec-kit::strpool</code>:</b> all ${domainCount} domain codecs share one byte-aligned <code>\\0</code>-delimited string pool supporting raw UTF-8, static canonical Huffman, and deterministic preset-dictionary RFC 1951 raw DEFLATE (<a href="../../spec/codec-kit/"><code>spec/codec-kit.md</code></a>), compressing names, displays, and embedded link URLs/labels in one pass while keeping high-entropy 32-byte link keys out of the pool.</li>
</ul>
</div>
</section>

<section id="all-codecs">
<h2>All ${totalCodecs} codecs compared</h2>
<p class="prose">Live numbers generated from <code>codecs/*/codec.json</code> and <code>measurements/codecs.json</code>:</p>
<div class="tablewrap stacks" tabindex="0" role="region" aria-label="Comparison of all ${totalCodecs} codecs">
<table>
<thead><tr><th>Codec</th><th>Addressing</th><th>Class</th><th>FHIR</th><th class="n">WASM</th><th class="n">Card range</th><th class="n">Peak FHIR ÷ card</th></tr></thead>
<tbody>${compareRows}</tbody>
</table>
</div>
<p class="actions"><a class="button primary" href="../../codecs/">Open Codec Directory</a> <a class="button" href="../../build/codec/making-a-codec/">Making a new codec</a> <a class="button" href="../../spec/codec-abi/">CODEC-ABI v0.2</a> <a class="button" href="../../spec/codec-kit/">Codec Kit spec</a></p>
</section>`;

  const codecs = page({
    title: "How codecs work: SMART Health Cards Lab",
    description: "Universal fhir-generic baseline vs canonical domain codecs, closed input models with open escapes, and shared strpool compression.",
    current: "learn",
    root: "../../",
    body: codecsBody,
    mainClass: "docpage",
  });

  return { index, anatomy, trust, codecs };
}
