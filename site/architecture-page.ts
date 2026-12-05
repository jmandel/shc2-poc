// The "Architecture & data flow" reference page, embedding inline SVG diagrams explaining the
// input model, the codec, card transport, and measured card sizes.

import { esc } from "./layout.ts";

export function architecturePage(opts: { wasmBytes: number }): { body: string } {
  const wasmKB = Math.round(opts.wasmBytes / 1024);
  const style = `<style>
.arch-glossary{display:grid;grid-template-columns:repeat(auto-fit,minmax(240px,1fr));gap:.75rem;margin:1.25rem 0 1.75rem}
.arch-term{background:var(--surface,#fff);border:1px solid var(--border,#cbd5e1);border-radius:10px;padding:.85rem 1rem;border-top:3px solid #2563eb}
.arch-term.teal{border-top-color:#0d9488}.arch-term.amber{border-top-color:#d97706}
.arch-term.purple{border-top-color:#7c3aed}.arch-term.green{border-top-color:#16a34a}.arch-term.rose{border-top-color:#e11d48}
.arch-term h3{margin:0 0 .3rem;font-size:.95rem}.arch-term p{margin:0;font-size:.86rem;color:var(--muted,#475569);line-height:1.45}
.arch-panel{background:var(--surface,#fff);border:1px solid var(--border,#cbd5e1);border-radius:12px;padding:1rem;margin:.75rem 0 1.75rem;overflow-x:auto}
.arch-panel svg{display:block;margin:0 auto;max-width:100%;height:auto}
</style>`;

  const body = `${style}
<nav class="crumbs" aria-label="Breadcrumb"><ol><li><a href="../">Reference</a></li><li aria-current="page">Architecture &amp; data flow</li></ol></nav>
<div class="pagehead"><h1>Architecture &amp; data flow</h1>
<p class="lede">How menstrual-cycle and health tracking (days, months, or years — up to 10,000 days, bounded naturally by QR capacity; typically 250 KB–1 MB+ of FHIR JSON) fits inside a single offline phone-scannable QR code (300–1,960 bytes), what each component does, and where every clinical safety boundary sits.</p></div>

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
<p class="prose">Exact card bytes (codec output + 1B codec id + 2B SHA-256 check). Vertical dashed lines mark the comfortable phone-scan threshold (Version 22-L, 983 B bare) and stretch line (Version 30-L, 1,703 B bare).</p>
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

  return { body };
}
