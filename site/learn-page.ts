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
import type { CodecName } from "../tools/codec-catalog.ts";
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

/** Inline SVG architecture diagrams embedded in /learn/anatomy/. */
function architectureDiagramSections(wasmBytes: number): string {
  const wasmKB = Math.round(wasmBytes / 1024);
  const style = `<style>
.arch-glossary{display:grid;grid-template-columns:repeat(auto-fit,minmax(240px,1fr));gap:.75rem;margin:1.25rem 0 1.75rem}
.arch-term{background:var(--surface,#fff);border:1px solid var(--border,#cbd5e1);border-radius:10px;padding:.85rem 1rem;border-top:3px solid #2563eb}
.arch-term.teal{border-top-color:#0d9488}.arch-term.amber{border-top-color:#d97706}
.arch-term.purple{border-top-color:#7c3aed}.arch-term.green{border-top-color:#16a34a}.arch-term.rose{border-top-color:#e11d48}
.arch-term h3{margin:0 0 .3rem;font-size:.95rem}.arch-term p{margin:0;font-size:.86rem;color:var(--muted,#475569);line-height:1.45}
.arch-panel{background:var(--surface,#fff);border:1px solid var(--border,#cbd5e1);border-radius:12px;padding:1rem;margin:.75rem 0 1.75rem;overflow-x:auto}
.arch-panel svg{display:block;margin:0 auto;max-width:100%;height:auto}
</style>`;

  return `${style}
<section id="glossary">
<h2>Four core pieces</h2>
<div class="arch-glossary">
  <div class="arch-term">
    <h3>1. Input model</h3>
    <p>A small, typed JSON structure (<a href="../../codecs/cycle-log/input-model/"><code>CycleLog</code></a>) representing <em>only the clinical facts</em>—days, bleeding, pain, BBT, medication doses, exclusions, custom series—stripped of FHIR boilerplate.</p>
  </div>
  <div class="arch-term purple">
    <h3>2. Codec (model &harr; bytes)</h3>
    <p>Compresses the normalized input model into a minimal canonical binary stream in a zero-import, zero-float, zero-panic ${esc(String(wasmKB))} KB Rust WebAssembly module (<a href="../../codecs/cycle-log/format/"><code>cycle-log.wasm</code></a>), and expands bytes back into a standard FHIR R4 Bundle on the receiver.</p>
  </div>
  <div class="arch-term green">
    <h3>3. Transport (bytes &harr; QR)</h3>
    <p>Wraps payload bytes as <code>[codec ref][payload][2B SHA-256 check]</code>, then packs every 7 bytes into 17 decimal digits so the QR uses high-density Numeric Mode (98.8% of raw binary capacity).</p>
  </div>
  <div class="arch-term rose">
    <h3>4. Reduced flag (<code>SUBSETTED</code>)</h3>
    <p>A 1-bit flag on the card (emitted as FHIR Bundle tag <code>SUBSETTED</code>) telling receivers that the sender omitted part of the original history when exporting; everything present is still verbatim.</p>
  </div>
</div>
</section>

<section id="end-to-end">
<h2>Diagram 1: End-to-end architecture &amp; data flow</h2>
<p class="prose">A sending app fills in the <strong>input model</strong> directly (never constructing FHIR) and passes it to the codec's encoder. On the receiving phone, no server is contacted—the codec deterministically reconstructs a standard FHIR R4 Bundle locally.</p>
<div class="arch-panel">
  <svg viewBox="0 0 1060 360" width="1060" height="360" xmlns="http://www.w3.org/2000/svg" font-family="Inter, system-ui, -apple-system, sans-serif">
    <defs>
      <marker id="arr" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
        <path d="M 0 1 L 10 5 L 0 9 z" fill="#475569"/>
      </marker>
      <marker id="arr-blue" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
        <path d="M 0 1 L 10 5 L 0 9 z" fill="#2563eb"/>
      </marker>
    </defs>

    <rect x="10" y="12" width="600" height="334" rx="14" fill="#f8fafc" stroke="#cbd5e1" stroke-dasharray="6 4"/>
    <text x="26" y="34" font-size="12" font-weight="700" fill="#475569" letter-spacing="0.06em">SENDER DEVICE (APP / EXPORT TOOL)</text>

    <rect x="635" y="12" width="415" height="334" rx="14" fill="#f0fdf4" stroke="#86efac" stroke-dasharray="6 4"/>
    <text x="651" y="34" font-size="12" font-weight="700" fill="#15803d" letter-spacing="0.06em">RECEIVER DEVICE (OFFLINE, NO SERVER)</text>

    <rect x="28" y="88" width="150" height="84" rx="10" fill="#eff6ff" stroke="#2563eb" stroke-width="1.6"/>
    <text x="103" y="116" text-anchor="middle" font-size="13" font-weight="700" fill="#1e3a8a">Tracking App</text>
    <text x="103" y="136" text-anchor="middle" font-size="11" fill="#3b82f6">Writes model directly</text>
    <text x="103" y="152" text-anchor="middle" font-size="10.5" fill="#64748b">(never builds FHIR)</text>

    <rect x="218" y="68" width="170" height="122" rx="10" fill="#ffffff" stroke="#2563eb" stroke-width="2.2"/>
    <text x="303" y="92" text-anchor="middle" font-size="13.5" font-weight="700" fill="#1d4ed8">INPUT MODEL</text>
    <text x="303" y="109" text-anchor="middle" font-size="11" font-weight="600" fill="#475569">CycleLog JSON</text>
    <line x1="234" y1="118" x2="372" y2="118" stroke="#e2e8f0"/>
    <text x="303" y="135" text-anchor="middle" font-size="10.5" fill="#334155">validate() + normalize()</text>
    <text x="303" y="151" text-anchor="middle" font-size="10.5" fill="#334155">Explicit negatives</text>
    <text x="303" y="167" text-anchor="middle" font-size="10.5" fill="#334155">Doses &amp; exclusions</text>
    <text x="303" y="182" text-anchor="middle" font-size="10.5" fill="#334155">Custom series / escapes</text>

    <path d="M 178 130 L 216 130" fill="none" stroke="#2563eb" stroke-width="1.8" marker-end="url(#arr-blue)"/>

    <rect x="434" y="88" width="150" height="84" rx="10" fill="#f5f3ff" stroke="#7c3aed" stroke-width="2"/>
    <text x="509" y="113" text-anchor="middle" font-size="13.5" font-weight="700" fill="#6d28d9">CODEC</text>
    <text x="509" y="130" text-anchor="middle" font-size="11" font-weight="600" fill="#5b21b6">shc_encode()</text>
    <text x="509" y="148" text-anchor="middle" font-size="10.5" fill="#334155">Range coder +</text>
    <text x="509" y="162" text-anchor="middle" font-size="10.5" fill="#334155">dominant grids</text>

    <line x1="388" y1="130" x2="432" y2="130" stroke="#475569" stroke-width="1.8" marker-end="url(#arr)"/>

    <rect x="480" y="266" width="268" height="62" rx="10" fill="#0f172a" stroke="#0f172a"/>
    <text x="614" y="290" text-anchor="middle" font-size="12.5" font-weight="700" fill="#ffffff">QR CODE  (shc2:/00599451...)</text>
    <text x="614" y="308" text-anchor="middle" font-size="10.5" fill="#94a3b8">[0x00 || 32B sha256] [payload] [2B SHA-256]</text>
    <text x="614" y="322" text-anchor="middle" font-size="10" fill="#38bdf8">7 bytes &rarr; 17 digits &bull; ~300–1,960 B</text>

    <path d="M 540 172 L 540 264" fill="none" stroke="#475569" stroke-width="1.8" marker-end="url(#arr)"/>
    <text x="548" y="222" font-size="10" fill="#475569">pack()</text>

    <path d="M 700 266 L 700 222" fill="none" stroke="#15803d" stroke-width="2" marker-end="url(#arr)"/>
    <text x="710" y="248" font-size="10" fill="#15803d">camera scan</text>

    <rect x="658" y="130" width="166" height="90" rx="10" fill="#ffffff" stroke="#7c3aed" stroke-width="2"/>
    <text x="741" y="152" text-anchor="middle" font-size="13" font-weight="700" fill="#6d28d9">CODEC shc_decode()</text>
    <text x="741" y="170" text-anchor="middle" font-size="10.5" fill="#334155">1. Verify 2B SHA-256</text>
    <text x="741" y="185" text-anchor="middle" font-size="10.5" fill="#334155">2. Decode &amp; validate</text>
    <text x="741" y="200" text-anchor="middle" font-size="10.5" fill="#334155">3. Re-encode check</text>
    <text x="741" y="214" text-anchor="middle" font-size="10" fill="#64748b">(canonical bytes only)</text>

    <rect x="658" y="54" width="166" height="58" rx="10" fill="#ffffff" stroke="#16a34a" stroke-width="2"/>
    <text x="741" y="76" text-anchor="middle" font-size="13" font-weight="700" fill="#15803d">FHIR R4 Bundle</text>
    <text x="741" y="96" text-anchor="middle" font-size="10.5" fill="#334155">Observations, Meds, Procs</text>

    <line x1="741" y1="130" x2="741" y2="114" stroke="#15803d" stroke-width="1.8" marker-end="url(#arr)"/>

    <rect x="860" y="54" width="170" height="84" rx="10" fill="#dcfce7" stroke="#16a34a" stroke-width="1.8"/>
    <text x="945" y="79" text-anchor="middle" font-size="13" font-weight="700" fill="#166534">Viewer / EHR</text>
    <text x="945" y="97" text-anchor="middle" font-size="10.5" fill="#166534">Charts &amp; cycles</text>
    <text x="945" y="112" text-anchor="middle" font-size="10.5" fill="#166534">Flags SUBSETTED</text>
    <text x="945" y="127" text-anchor="middle" font-size="10.5" fill="#166534">Shows exclusions</text>

    <line x1="824" y1="83" x2="858" y2="83" stroke="#15803d" stroke-width="1.8" marker-end="url(#arr)"/>

    <rect x="860" y="156" width="170" height="84" rx="8" fill="#ffffff" stroke="#bbf7d0"/>
    <text x="945" y="176" text-anchor="middle" font-size="11" font-weight="700" fill="#166534">Key Guarantee</text>
    <text x="945" y="193" text-anchor="middle" font-size="10" fill="#334155">FHIR out, never</text>
    <text x="945" y="207" text-anchor="middle" font-size="10" fill="#334155">FHIR in the QR.</text>
    <text x="945" y="223" text-anchor="middle" font-size="10" fill="#334155">100% deterministic.</text>
  </svg>
</div>
</section>

<section id="stages">
<h2>Diagram 2: Deep dive — the canonical input model</h2>
<p class="prose">The <strong>Input model</strong> defines the exact clinical vocabulary and canonical normalization rules so the same clinical facts always encode to identical bytes.</p>
<div class="arch-panel">
  <svg viewBox="0 0 1060 220" width="1060" height="220" xmlns="http://www.w3.org/2000/svg" font-family="Inter, system-ui, -apple-system, sans-serif">
    <rect x="12" y="12" width="328" height="196" rx="12" fill="#eff6ff" stroke="#2563eb" stroke-width="1.8"/>
    <rect x="12" y="12" width="328" height="38" rx="12" fill="#2563eb"/>
    <rect x="12" y="36" width="328" height="14" fill="#2563eb"/>
    <text x="176" y="35" text-anchor="middle" font-size="13.5" font-weight="700" fill="#ffffff">1. Uniform { date, ... }[] &amp; Absence</text>
    <text x="28" y="76" font-size="11" fill="#334155">&bull; Omitted entry / [] = "Not recorded" (never "no")</text>
    <text x="28" y="98" font-size="11" fill="#334155">&bull; Explicit negatives: "no-bleeding", pain 0, "not-taken"</text>
    <text x="28" y="120" font-size="11" fill="#334155">&bull; Repeats &amp; same-day disagreements kept verbatim</text>
    <text x="28" y="142" font-size="11" fill="#334155">&bull; All fields optional ({} is valid)</text>
    <text x="28" y="168" font-size="10.5" fill="#475569">No root labels map or synthetic window resource.</text>

    <rect x="366" y="12" width="328" height="196" rx="12" fill="#f0fdfa" stroke="#0d9488" stroke-width="1.8"/>
    <rect x="366" y="12" width="328" height="38" rx="12" fill="#0d9488"/>
    <rect x="366" y="36" width="328" height="14" fill="#0d9488"/>
    <text x="530" y="35" text-anchor="middle" font-size="13.5" font-weight="700" fill="#ffffff">2. Keywords, CodeableConcept &amp; Decimals</text>
    <text x="382" y="76" font-size="11" fill="#334155">&bull; FHIR DateTime (&le;10,000d span; Z &amp; :00 accepted)</text>
    <text x="382" y="98" font-size="11" fill="#334155">&bull; Readable keywords + FHIR CodeableConcept escapes</text>
    <text x="382" y="120" font-size="11" fill="#334155">&bull; Natural decimals (36.52 &deg;C, 12.5 mg); 0 floats</text>
    <text x="382" y="142" font-size="11" fill="#334155">&bull; Up to 32 custom series (bool/coded/qty/comp)</text>
    <text x="382" y="168" font-size="10.5" fill="#475569">Built-in keywords expand to SNOMED CT / LOINC.</text>

    <rect x="720" y="12" width="328" height="196" rx="12" fill="#f5f3ff" stroke="#7c3aed" stroke-width="1.8"/>
    <rect x="720" y="12" width="328" height="38" rx="12" fill="#7c3aed"/>
    <rect x="720" y="36" width="328" height="14" fill="#7c3aed"/>
    <text x="884" y="35" text-anchor="middle" font-size="13.5" font-weight="700" fill="#ffffff">3. Canonical Normalization</text>
    <text x="736" y="76" font-size="11" fill="#334155">&bull; Canonical keyword, CodeableConcept &amp; date order</text>
    <text x="736" y="98" font-size="11" fill="#334155">&bull; Touching/overlapping identical intervals merged</text>
    <text x="736" y="120" font-size="11" fill="#334155">&bull; Entries sorted: date-only first, then UTC instant</text>
    <text x="736" y="142" font-size="11" fill="#334155">&bull; Optional reduced: true sets FHIR SUBSETTED tag</text>
    <text x="736" y="168" font-size="10.5" fill="#475569">Guarantees: same clinical facts &rArr; identical bytes.</text>
  </svg>
</div>
</section>

<section id="inside-codec">
<h2>Diagram 3: Inside the codec — outlier-resilient &amp; simple by design</h2>
<p class="prose">The codec replaces multi-level Bayesian mixtures and cycle-phase prediction with three small integer primitives (2-level KT probability chains, Elias-style signed/unsigned integer coding, and script-neutral LZ77 UTF-8 text coding) plus four structural fixes that eliminate single-entry outlier cliffs.</p>
<div class="arch-panel">
  <svg viewBox="0 0 1060 320" width="1060" height="320" xmlns="http://www.w3.org/2000/svg" font-family="Inter, system-ui, -apple-system, sans-serif">
    <rect x="14" y="14" width="506" height="138" rx="10" fill="#ffffff" stroke="#cbd5e1" stroke-width="1.5"/>
    <rect x="14" y="14" width="6" height="138" rx="3" fill="#7c3aed"/>
    <text x="34" y="38" font-size="13.5" font-weight="700" fill="#5b21b6">1. Dominant Grid + Per-Value onGrid Bit (Fixes Numeric &amp; Time Cliffs)</text>
    <text x="34" y="60" font-size="11.5" fill="#be123c"><tspan font-weight="700">Pure GCD:</tspan> 364 sleep values on 15-min steps + 1 value of 421 &rArr; gcd = 1 (all 365 pay 15&times; residuals)</text>
    <text x="34" y="80" font-size="11.5" fill="#15803d"><tspan font-weight="700">Dominant &ge;75%:</tspan> picks g = 15; 364 on-grid pay ~0.04b flag + tiny step; 1 outlier pays exact residual</text>
    <rect x="34" y="96" width="468" height="40" rx="6" fill="#f5f3ff"/>
    <text x="48" y="120" font-size="12" font-weight="700" fill="#6d28d9">Measured stress test:  num-grid-outlier  716 B &rarr; 424 B  (-292 B / -40.8%)</text>

    <rect x="540" y="14" width="506" height="138" rx="10" fill="#ffffff" stroke="#cbd5e1" stroke-width="1.5"/>
    <rect x="540" y="14" width="6" height="138" rx="3" fill="#2563eb"/>
    <text x="560" y="38" font-size="13.5" font-weight="700" fill="#1d4ed8">2. Per-Entry Seconds Flag (Fixes Mixed Manual + Device Exports)</text>
    <text x="560" y="60" font-size="11.5" fill="#be123c"><tspan font-weight="700">Series flag:</tspan> 1 timestamp at :17 among 364 at :00 forces uni(60) (~5.9b) on all 365 readings</text>
    <text x="560" y="80" font-size="11.5" fill="#15803d"><tspan font-weight="700">Adaptive bit:</tspan> each reading codes hasNonZeroSec (~0.04b when rare), then uni(59) only on :17</text>
    <rect x="560" y="96" width="468" height="40" rx="6" fill="#eff6ff"/>
    <text x="574" y="120" font-size="12" font-weight="700" fill="#1d4ed8">Measured stress test:  seconds-outlier  806 B &rarr; 534 B  (-272 B / -33.7%)</text>

    <rect x="14" y="168" width="506" height="138" rx="10" fill="#ffffff" stroke="#cbd5e1" stroke-width="1.5"/>
    <rect x="14" y="168" width="6" height="138" rx="3" fill="#0d9488"/>
    <text x="34" y="192" font-size="13.5" font-weight="700" fill="#0f766e">3. Circular Midnight-Safe Clock (mod 1440)</text>
    <text x="34" y="214" font-size="11.5" fill="#be123c"><tspan font-weight="700">Linear clock:</tspan> 23:50 and 00:05 are 1,425 min apart; habit EMA averages them to ~12:00 noon</text>
    <text x="34" y="234" font-size="11.5" fill="#15803d"><tspan font-weight="700">Modular clock:</tspan> wrapDelta(m, habit) &isin; [&minus;720, +719]; 23:50 &rarr; 00:05 is +15 min; habit stays at midnight</text>
    <rect x="34" y="250" width="468" height="40" rx="6" fill="#f0fdfa"/>
    <text x="48" y="274" font-size="12" font-weight="700" fill="#0f766e">Measured stress test:  midnight-shift  1,046 B &rarr; 676 B  (-370 B / -35.4%)</text>

    <rect x="540" y="168" width="506" height="138" rx="10" fill="#ffffff" stroke="#cbd5e1" stroke-width="1.5"/>
    <rect x="540" y="168" width="6" height="138" rx="3" fill="#d97706"/>
    <text x="560" y="192" font-size="13.5" font-weight="700" fill="#b45309">4. 2-Level KT + LZ77 Shared UTF-8 History + ${esc(String(wasmKB))} KB Zero-Panic WASM</text>
    <text x="560" y="214" font-size="11.5" fill="#334155">&bull; Script-neutral LZ77 back-references over shared UTF-8 history compress free-text labels &amp; non-Latin names.</text>
    <text x="560" y="234" font-size="11.5" fill="#334155">&bull; Zero-import, integer-only Rust WASM (${esc(String(wasmKB))} KB vs ~599 KB earlier; 0 traps in 35,000 fuzz inputs).</text>
    <rect x="560" y="250" width="468" height="40" rx="6" fill="#fffbeb"/>
    <text x="574" y="274" font-size="12" font-weight="700" fill="#b45309">Result:  -38% WASM size &bull; 9–56 ms decode &bull; -12% to -41% on outlier stress cases</text>
  </svg>
</div>
</section>

<section id="sizes">
<h2>Diagram 4: Measured card sizes across sample records &amp; stress tests</h2>
<p class="prose">Exact card bytes (codec output + codec ref + 2B SHA-256 check; 35 B framing for hash-addressed codecs, earlier 3 B baseline bars shown below). Vertical dashed lines mark the comfortable phone-scan threshold (Version 22-L, 983 B bare) and stretch line (Version 30-L, 1,703 B bare).</p>
<div class="arch-panel">
  <svg viewBox="0 0 1060 490" width="1060" height="490" xmlns="http://www.w3.org/2000/svg" font-family="Inter, system-ui, -apple-system, sans-serif">
    <rect x="230" y="8" width="14" height="12" rx="2" fill="#0d9488"/>
    <text x="250" y="18" font-size="11.5" fill="#334155">cycle-log WASM (${esc(String(wasmKB))} KB, zero-panic, LZ77 + dominant grids)</text>
    <rect x="615" y="8" width="14" height="12" rx="2" fill="#94a3b8"/>
    <text x="635" y="18" font-size="11.5" fill="#334155">Earlier pure-GCD / linear-clock baseline (stress tests)</text>

    <line x1="230" y1="36" x2="230" y2="458" stroke="#cbd5e1"/>
    <line x1="420" y1="36" x2="420" y2="458" stroke="#e2e8f0"/>
    <line x1="603.5" y1="36" x2="603.5" y2="458" stroke="#2563eb" stroke-dasharray="5 4" stroke-width="1.3"/>
    <line x1="800" y1="36" x2="800" y2="458" stroke="#e2e8f0"/>
    <line x1="877.1" y1="36" x2="877.1" y2="458" stroke="#d97706" stroke-dasharray="5 4" stroke-width="1.3"/>
    <line x1="990" y1="36" x2="990" y2="458" stroke="#e2e8f0"/>

    <text x="230" y="476" text-anchor="middle" font-size="10.5" fill="#64748b">0 B</text>
    <text x="420" y="476" text-anchor="middle" font-size="10.5" fill="#64748b">500 B</text>
    <text x="603.5" y="476" text-anchor="middle" font-size="10.5" font-weight="700" fill="#2563eb">983 B (Version 22-L)</text>
    <text x="800" y="476" text-anchor="middle" font-size="10.5" fill="#64748b">1,500 B</text>
    <text x="877.1" y="476" text-anchor="middle" font-size="10.5" font-weight="700" fill="#d97706">1,703 B (Version 30-L)</text>
    <text x="990" y="476" text-anchor="middle" font-size="10.5" fill="#64748b">2,000 B</text>

    <text x="16" y="54" font-size="11" font-weight="700" fill="#475569">REPRESENTATIVE SAMPLE RECORDS (OUT OF 20 MEASURED)</text>

    <text x="220" y="77" text-anchor="end" font-size="11.5" fill="#0f172a">copper-iud (365d)</text>
    <rect x="230" y="66" width="122" height="13" rx="2" fill="#0d9488"/>
    <text x="360" y="77" font-size="10.5" fill="#334155">320 B (Version 12-L)</text>

    <text x="220" y="103" text-anchor="end" font-size="11.5" fill="#0f172a">bbt-exclusions-and-fever</text>
    <rect x="230" y="92" width="228" height="13" rx="2" fill="#0d9488"/>
    <text x="466" y="103" font-size="10.5" fill="#334155">600 B (Version 17-L, BBT + fever vital sign + exclusions)</text>

    <text x="220" y="129" text-anchor="end" font-size="11.5" fill="#0f172a">vitals-follow-up (HR, wt, BP)</text>
    <rect x="230" y="118" width="271" height="13" rx="2" fill="#0d9488"/>
    <text x="509" y="129" font-size="10.5" fill="#334155">713 B (Version 19-L)</text>

    <text x="220" y="155" text-anchor="end" font-size="11.5" fill="#0f172a">power-tracker (365d)</text>
    <rect x="230" y="144" width="472" height="13" rx="2" fill="#0d9488"/>
    <text x="710" y="155" font-size="10.5" fill="#334155">1,242 B (Version 25-L)</text>

    <text x="220" y="181" text-anchor="end" font-size="11.5" fill="#0f172a">med-doses (with RxNorm doses)</text>
    <rect x="230" y="170" width="473" height="13" rx="2" fill="#0d9488"/>
    <text x="711" y="181" font-size="10.5" fill="#334155">1,246 B (Version 25-L, +4 B over power-tracker)</text>

    <text x="220" y="207" text-anchor="end" font-size="11.5" fill="#0f172a">own-vocabulary (custom labels)</text>
    <rect x="230" y="196" width="615" height="13" rx="2" fill="#0d9488"/>
    <text x="853" y="207" font-size="10.5" fill="#334155">1,619 B (Version 30-L, LZ77)</text>

    <text x="220" y="233" text-anchor="end" font-size="11.5" fill="#0f172a">bp-twice-daily (2&times;/day BP)</text>
    <rect x="230" y="222" width="690" height="13" rx="2" fill="#0d9488"/>
    <text x="928" y="233" font-size="10.5" fill="#334155">1,815 B (Version 32-L)</text>

    <text x="220" y="259" text-anchor="end" font-size="11.5" fill="#0f172a">timestamped (every fact timed)</text>
    <rect x="230" y="248" width="745" height="13" rx="2" fill="#0d9488"/>
    <text x="981" y="259" font-size="10.5" fill="#334155">1,960 B</text>

    <line x1="16" y1="278" x2="1044" y2="278" stroke="#e2e8f0"/>
    <text x="16" y="296" font-size="11" font-weight="700" fill="#0f766e">ADVERSARIAL OUTLIER &amp; SHIFT STRESS TESTS (DOMINANT GRIDS + MOD-1440 CLOCK)</text>

    <text x="220" y="321" text-anchor="end" font-size="11.5" fill="#0f172a">seconds-outlier (1 :17)</text>
    <rect x="230" y="306" width="306" height="10" rx="2" fill="#94a3b8"/>
    <rect x="230" y="318" width="203" height="10" rx="2" fill="#0d9488"/>
    <text x="544" y="326" font-size="10.5" font-weight="700" fill="#15803d">806 &rarr; 534 B (-33.7%)</text>

    <text x="220" y="351" text-anchor="end" font-size="11.5" fill="#0f172a">time-grid-outlier (1 07:01)</text>
    <rect x="230" y="336" width="239" height="10" rx="2" fill="#94a3b8"/>
    <rect x="230" y="348" width="195" height="10" rx="2" fill="#0d9488"/>
    <text x="477" y="356" font-size="10.5" font-weight="700" fill="#15803d">629 &rarr; 513 B (-18.4%)</text>

    <text x="220" y="381" text-anchor="end" font-size="11.5" fill="#0f172a">num-grid-outlier (sleep/BBT)</text>
    <rect x="230" y="366" width="272" height="10" rx="2" fill="#94a3b8"/>
    <rect x="230" y="378" width="161" height="10" rx="2" fill="#0d9488"/>
    <text x="510" y="386" font-size="10.5" font-weight="700" fill="#15803d">716 &rarr; 424 B (-40.8%)</text>

    <text x="220" y="411" text-anchor="end" font-size="11.5" fill="#0f172a">midnight-shift (23:35–00:25)</text>
    <rect x="230" y="396" width="397" height="10" rx="2" fill="#94a3b8"/>
    <rect x="230" y="408" width="257" height="10" rx="2" fill="#0d9488"/>
    <text x="635" y="416" font-size="10.5" font-weight="700" fill="#15803d">1,046 &rarr; 676 B (-35.4%)</text>

    <text x="220" y="441" text-anchor="end" font-size="11.5" fill="#0f172a">gridded-multi-bp (2&times;/day)</text>
    <rect x="230" y="426" width="232" height="10" rx="2" fill="#94a3b8"/>
    <rect x="230" y="438" width="203" height="10" rx="2" fill="#0d9488"/>
    <text x="470" y="446" font-size="10.5" font-weight="700" fill="#15803d">610 &rarr; 535 B (-12.3%)</text>
  </svg>
</div>
</section>`;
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
  const archSections = architectureDiagramSections(cycleLog.bytes);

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
  const allCodecNames: CodecName[] = [
    fhirGeneric.name as CodecName,
    cycleLog.name as CodecName,
    ...extensions.map((e) => e.name as CodecName),
  ];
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
