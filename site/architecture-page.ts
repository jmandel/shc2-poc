// The "Architecture & data flow" reference page (reference/architecture/), embedding four inline
// SVG diagrams explaining the input model, lifting, omission-only planning, and the v2 codec.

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
<h2>Six core pieces</h2>
<div class="arch-glossary">
  <div class="arch-term">
    <h3>1. Input model</h3>
    <p>A small, typed JSON structure (<a href="../../codecs/cycle-log/input-model/"><code>CycleLog</code></a>) representing <em>only the clinical facts</em>—days, bleeding, pain, BBT, medication doses, exclusions, custom series—stripped of FHIR boilerplate.</p>
  </div>
  <div class="arch-term teal">
    <h3>2. Lifting (FHIR &rarr; model)</h3>
    <p>Translates an arbitrary real-world FHIR R4 Bundle (EHR, wearable, portal export) into the input model while reporting every item kept, reshaped, dropped, or blocked on safety modifiers (<a href="../../codecs/cycle-log/lift/"><code>lift.ts</code></a>).</p>
  </div>
  <div class="arch-term amber">
    <h3>3. Planning (fit to QR budget)</h3>
    <p>When a model is too big for a target QR size (e.g. Version 22-L = 949 B with viewer link), tries named <strong>omission-only</strong> steps (drop times, thin repeats, omit low-priority series, trim oldest cycles) without ever altering a recorded value.</p>
  </div>
  <div class="arch-term purple">
    <h3>4. Codec (model &harr; bytes)</h3>
    <p>Compresses the normalized input model into a minimal canonical binary stream in a zero-import, zero-float, zero-panic ${esc(String(wasmKB))} KB Rust WebAssembly module (<a href="../../codecs/cycle-log/format/"><code>cycle-log.wasm</code></a>), and expands bytes back into a standard FHIR R4 Bundle on the receiver.</p>
  </div>
  <div class="arch-term green">
    <h3>5. Transport (bytes &harr; QR)</h3>
    <p>Wraps payload bytes as <code>[codec id][payload][2B SHA-256 check]</code>, then packs every 7 bytes into 17 decimal digits so the QR uses high-density Numeric Mode (98.8% of raw binary capacity).</p>
  </div>
  <div class="arch-term rose">
    <h3>6. Reduced flag (<code>SUBSETTED</code>)</h3>
    <p>A 1-bit flag on the card (emitted as FHIR Bundle tag <code>SUBSETTED</code>) telling receivers that something from the original source was omitted during lifting or planning; everything present is still verbatim.</p>
  </div>
</div>
</section>

<section id="end-to-end">
<h2>Diagram 1: End-to-end architecture &amp; data flow</h2>
<p class="prose">There are two ways onto a card: an app can fill in the <strong>input model</strong> directly (never constructing FHIR), or an existing <strong>FHIR R4 Bundle</strong> can be <em>lifted</em> into the input model. On the receiving phone, no server is contacted—the codec deterministically reconstructs a standard FHIR R4 Bundle locally.</p>
<div class="arch-panel">
  <svg viewBox="0 0 1060 440" width="1060" height="440" xmlns="http://www.w3.org/2000/svg" font-family="Inter, system-ui, -apple-system, sans-serif">
    <defs>
      <marker id="arr" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
        <path d="M 0 1 L 10 5 L 0 9 z" fill="#475569"/>
      </marker>
      <marker id="arr-amber" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
        <path d="M 0 1 L 10 5 L 0 9 z" fill="#d97706"/>
      </marker>
      <marker id="arr-blue" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
        <path d="M 0 1 L 10 5 L 0 9 z" fill="#2563eb"/>
      </marker>
    </defs>

    <rect x="10" y="12" width="675" height="414" rx="14" fill="#f8fafc" stroke="#cbd5e1" stroke-dasharray="6 4"/>
    <text x="26" y="34" font-size="12" font-weight="700" fill="#475569" letter-spacing="0.06em">SENDER DEVICE (APP / EXPORT TOOL)</text>

    <rect x="705" y="12" width="345" height="414" rx="14" fill="#f0fdf4" stroke="#86efac" stroke-dasharray="6 4"/>
    <text x="721" y="34" font-size="12" font-weight="700" fill="#15803d" letter-spacing="0.06em">RECEIVER DEVICE (OFFLINE, NO SERVER)</text>

    <rect x="28" y="62" width="150" height="68" rx="10" fill="#eff6ff" stroke="#2563eb" stroke-width="1.6"/>
    <text x="103" y="88" text-anchor="middle" font-size="13" font-weight="700" fill="#1e3a8a">Tracking App</text>
    <text x="103" y="106" text-anchor="middle" font-size="11" fill="#3b82f6">Writes model directly</text>
    <text x="103" y="120" text-anchor="middle" font-size="10.5" fill="#64748b">(never builds FHIR)</text>

    <rect x="28" y="182" width="150" height="74" rx="10" fill="#f0fdfa" stroke="#0d9488" stroke-width="1.6"/>
    <text x="103" y="207" text-anchor="middle" font-size="13" font-weight="700" fill="#115e59">Existing FHIR R4</text>
    <text x="103" y="224" text-anchor="middle" font-size="11" fill="#0f766e">EHR / Portal / Wearable</text>
    <text x="103" y="241" text-anchor="middle" font-size="10.5" fill="#64748b">~250 KB – 1.2 MB JSON</text>

    <rect x="210" y="176" width="132" height="86" rx="10" fill="#ffffff" stroke="#0d9488" stroke-width="2"/>
    <text x="276" y="200" text-anchor="middle" font-size="13.5" font-weight="700" fill="#0d9488">LIFTER</text>
    <text x="276" y="218" text-anchor="middle" font-size="10.5" fill="#334155">Checks isModifier</text>
    <text x="276" y="233" text-anchor="middle" font-size="10.5" fill="#334155">8310-5 &ne; BBT</text>
    <text x="276" y="248" text-anchor="middle" font-size="10.5" fill="#64748b">Emits Lift Report</text>

    <line x1="178" y1="219" x2="208" y2="219" stroke="#475569" stroke-width="1.8" marker-end="url(#arr)"/>

    <rect x="374" y="68" width="144" height="122" rx="10" fill="#ffffff" stroke="#2563eb" stroke-width="2.2"/>
    <text x="446" y="92" text-anchor="middle" font-size="13.5" font-weight="700" fill="#1d4ed8">INPUT MODEL</text>
    <text x="446" y="109" text-anchor="middle" font-size="11" font-weight="600" fill="#475569">CycleLog JSON</text>
    <line x1="390" y1="118" x2="502" y2="118" stroke="#e2e8f0"/>
    <text x="446" y="135" text-anchor="middle" font-size="10.5" fill="#334155">validate() + normalize()</text>
    <text x="446" y="151" text-anchor="middle" font-size="10.5" fill="#334155">Explicit negatives</text>
    <text x="446" y="167" text-anchor="middle" font-size="10.5" fill="#334155">Doses &amp; exclusions</text>
    <text x="446" y="182" text-anchor="middle" font-size="10.5" fill="#334155">Custom series / escapes</text>

    <path d="M 178 96 L 372 96" fill="none" stroke="#2563eb" stroke-width="1.8" marker-end="url(#arr-blue)"/>
    <path d="M 342 219 L 358 219 L 358 148 L 372 148" fill="none" stroke="#475569" stroke-width="1.8" marker-end="url(#arr)"/>

    <rect x="374" y="254" width="144" height="106" rx="10" fill="#fffbeb" stroke="#d97706" stroke-width="2"/>
    <text x="446" y="278" text-anchor="middle" font-size="13.5" font-weight="700" fill="#b45309">PLANNER</text>
    <text x="446" y="295" text-anchor="middle" font-size="10.5" font-weight="600" fill="#92400e">Omission-Only Loop</text>
    <line x1="390" y1="304" x2="502" y2="304" stroke="#fde68a"/>
    <text x="446" y="320" text-anchor="middle" font-size="10.5" fill="#334155">Only if card &gt; target</text>
    <text x="446" y="335" text-anchor="middle" font-size="10.5" fill="#334155">Never alters values</text>
    <text x="446" y="350" text-anchor="middle" font-size="10.5" fill="#334155">Sets reduced=true</text>

    <path d="M 432 190 L 432 252" fill="none" stroke="#d97706" stroke-width="1.8" marker-end="url(#arr-amber)"/>
    <path d="M 460 254 L 460 192" fill="none" stroke="#d97706" stroke-width="1.8" stroke-dasharray="4 3" marker-end="url(#arr-amber)"/>
    <text x="366" y="226" text-anchor="end" font-size="10" fill="#b45309">too big?</text>
    <text x="468" y="226" font-size="10" fill="#b45309">reduced model</text>

    <rect x="548" y="88" width="120" height="84" rx="10" fill="#f5f3ff" stroke="#7c3aed" stroke-width="2"/>
    <text x="608" y="113" text-anchor="middle" font-size="13.5" font-weight="700" fill="#6d28d9">CODEC</text>
    <text x="608" y="130" text-anchor="middle" font-size="11" font-weight="600" fill="#5b21b6">shc_encode()</text>
    <text x="608" y="148" text-anchor="middle" font-size="10.5" fill="#334155">Range coder +</text>
    <text x="608" y="162" text-anchor="middle" font-size="10.5" fill="#334155">dominant grids</text>

    <line x1="518" y1="130" x2="546" y2="130" stroke="#475569" stroke-width="1.8" marker-end="url(#arr)"/>

    <path d="M 518 308 L 608 308 L 608 174" fill="none" stroke="#d97706" stroke-width="1.5" stroke-dasharray="4 3" marker-end="url(#arr-amber)"/>
    <text x="562" y="299" text-anchor="middle" font-size="10" fill="#b45309">measures exact bytes</text>

    <rect x="564" y="346" width="236" height="62" rx="10" fill="#0f172a" stroke="#0f172a"/>
    <text x="682" y="370" text-anchor="middle" font-size="12.5" font-weight="700" fill="#ffffff">QR CODE  (shc2:/00599451...)</text>
    <text x="682" y="388" text-anchor="middle" font-size="10.5" fill="#94a3b8">[1B codec id 1] [payload] [2B SHA-256]</text>
    <text x="682" y="402" text-anchor="middle" font-size="10" fill="#38bdf8">7 bytes &rarr; 17 digits &bull; ~300–1,960 B</text>

    <path d="M 642 172 L 642 344" fill="none" stroke="#475569" stroke-width="1.8" marker-end="url(#arr)"/>
    <text x="650" y="264" font-size="10" fill="#475569">pack()</text>

    <path d="M 762 346 L 762 292" fill="none" stroke="#15803d" stroke-width="2" marker-end="url(#arr)"/>
    <text x="772" y="324" font-size="10" fill="#15803d">camera scan</text>

    <rect x="726" y="198" width="150" height="92" rx="10" fill="#ffffff" stroke="#7c3aed" stroke-width="2"/>
    <text x="801" y="220" text-anchor="middle" font-size="13" font-weight="700" fill="#6d28d9">CODEC shc_decode()</text>
    <text x="801" y="238" text-anchor="middle" font-size="10.5" fill="#334155">1. Verify 2B SHA-256</text>
    <text x="801" y="253" text-anchor="middle" font-size="10.5" fill="#334155">2. Decode &amp; validate</text>
    <text x="801" y="268" text-anchor="middle" font-size="10.5" fill="#334155">3. Re-encode check</text>
    <text x="801" y="282" text-anchor="middle" font-size="10" fill="#64748b">(canonical bytes only)</text>

    <rect x="726" y="70" width="150" height="84" rx="10" fill="#ffffff" stroke="#16a34a" stroke-width="2"/>
    <text x="801" y="95" text-anchor="middle" font-size="13" font-weight="700" fill="#15803d">FHIR R4 Bundle</text>
    <text x="801" y="113" text-anchor="middle" font-size="10.5" fill="#334155">toBundle(model)</text>
    <text x="801" y="129" text-anchor="middle" font-size="10.5" fill="#334155">Standard Observations,</text>
    <text x="801" y="143" text-anchor="middle" font-size="10.5" fill="#334155">Meds, Procs, Conditions</text>

    <line x1="801" y1="198" x2="801" y2="156" stroke="#15803d" stroke-width="1.8" marker-end="url(#arr)"/>

    <rect x="904" y="70" width="130" height="84" rx="10" fill="#dcfce7" stroke="#16a34a" stroke-width="1.8"/>
    <text x="969" y="95" text-anchor="middle" font-size="13" font-weight="700" fill="#166534">Viewer / EHR</text>
    <text x="969" y="113" text-anchor="middle" font-size="10.5" fill="#166534">Charts &amp; cycles</text>
    <text x="969" y="128" text-anchor="middle" font-size="10.5" fill="#166534">Flags SUBSETTED</text>
    <text x="969" y="143" text-anchor="middle" font-size="10.5" fill="#166534">Shows exclusions</text>

    <line x1="876" y1="112" x2="902" y2="112" stroke="#15803d" stroke-width="1.8" marker-end="url(#arr)"/>

    <rect x="896" y="202" width="138" height="84" rx="8" fill="#ffffff" stroke="#bbf7d0"/>
    <text x="965" y="222" text-anchor="middle" font-size="11" font-weight="700" fill="#166534">Key Guarantee</text>
    <text x="965" y="239" text-anchor="middle" font-size="10" fill="#334155">FHIR out, never</text>
    <text x="965" y="253" text-anchor="middle" font-size="10" fill="#334155">FHIR in the QR.</text>
    <text x="965" y="269" text-anchor="middle" font-size="10" fill="#334155">100% deterministic.</text>
  </svg>
</div>
</section>

<section id="stages">
<h2>Diagram 2: Deep dive — lifting, input model, and omission-only planning</h2>
<p class="prose">These three stages all touch clinical meaning, so each has a strict, separate boundary: <strong>Lifting</strong> safely ingests messy FHIR without dropping modifiers, the <strong>Input model</strong> defines the exact clinical vocabulary, and <strong>Planning</strong> shrinks a valid model to fit a QR budget using omissions only.</p>
<div class="arch-panel">
  <svg viewBox="0 0 1060 470" width="1060" height="470" xmlns="http://www.w3.org/2000/svg" font-family="Inter, system-ui, -apple-system, sans-serif">
    <rect x="12" y="12" width="328" height="446" rx="12" fill="#f0fdfa" stroke="#0d9488" stroke-width="1.8"/>
    <rect x="12" y="12" width="328" height="42" rx="12" fill="#0d9488"/>
    <rect x="12" y="40" width="328" height="14" fill="#0d9488"/>
    <text x="176" y="38" text-anchor="middle" font-size="14" font-weight="700" fill="#ffffff">A. LIFTING  (lift/lift.ts)</text>

    <text x="28" y="76" font-size="11.5" font-weight="700" fill="#115e59">Job: Messy FHIR R4 &rarr; Clean Input Model</text>

    <rect x="26" y="90" width="300" height="114" rx="8" fill="#fff1f2" stroke="#e11d48" stroke-width="1.4"/>
    <text x="38" y="110" font-size="11.5" font-weight="700" fill="#be123c">1. Strict isModifier Safety Gate</text>
    <text x="38" y="128" font-size="10.5" fill="#334155">&bull; entered-in-error / refuted &rarr; BLOCK (retracted)</text>
    <text x="38" y="144" font-size="10.5" fill="#334155">&bull; Quantity.comparator (&lt;, &gt;) &rarr; BLOCK (qualified)</text>
    <text x="38" y="160" font-size="10.5" fill="#334155">&bull; dataAbsentReason, modifierExtension &rarr; BLOCK</text>
    <text x="38" y="176" font-size="10.5" fill="#334155">&bull; HumanName.use, Patient.deceased &rarr; BLOCK</text>
    <text x="38" y="194" font-size="10" font-style="italic" fill="#9f1239">Never strips a modifier; caller must allow omission.</text>

    <rect x="26" y="216" width="300" height="118" rx="8" fill="#ffffff" stroke="#99f6e4" stroke-width="1.4"/>
    <text x="38" y="236" font-size="11.5" font-weight="700" fill="#0f766e">2. Clinical Routing &amp; Exact Conversions</text>
    <text x="38" y="254" font-size="10.5" fill="#334155">&bull; LOINC 8310-5 (fever) &rarr; vital-sign custom series</text>
    <text x="38" y="270" font-size="10.5" fill="#334155">&bull; basal-body-temperature &rarr; built-in bbt</text>
    <text x="38" y="286" font-size="10.5" fill="#334155">&bull; reading-excluded component &rarr; TempEntry.excluded</text>
    <text x="38" y="302" font-size="10.5" fill="#334155">&bull; dosage.doseQuantity &rarr; MedEntry.dose</text>
    <text x="38" y="318" font-size="10.5" fill="#334155">&bull; Exact UCUM only (h&rarr;min, L&rarr;mL, cm[Hg]&rarr;mm[Hg])</text>

    <rect x="26" y="346" width="300" height="96" rx="8" fill="#ffffff" stroke="#99f6e4" stroke-width="1.4"/>
    <text x="38" y="366" font-size="11.5" font-weight="700" fill="#0f766e">3. Item-by-Item Accounting</text>
    <text x="38" y="384" font-size="10.5" fill="#334155">Every input resource gets one outcome:</text>
    <text x="38" y="401" font-size="10.5" fill="#15803d">  exact | changed | left-out | blocked</text>
    <text x="38" y="418" font-size="10.5" fill="#334155">Any loss sets reduced=true (SUBSETTED).</text>
    <text x="38" y="433" font-size="10" fill="#64748b">Strict mode accepts conformant Bundles losslessly.</text>

    <rect x="366" y="12" width="328" height="446" rx="12" fill="#eff6ff" stroke="#2563eb" stroke-width="1.8"/>
    <rect x="366" y="12" width="328" height="42" rx="12" fill="#2563eb"/>
    <rect x="366" y="40" width="328" height="14" fill="#2563eb"/>
    <text x="530" y="38" text-anchor="middle" font-size="14" font-weight="700" fill="#ffffff">B. INPUT MODEL  (model.ts)</text>

    <text x="382" y="76" font-size="11.5" font-weight="700" fill="#1e3a8a">Job: Canonical Truth of What a Card Can Say</text>

    <rect x="380" y="90" width="300" height="104" rx="8" fill="#ffffff" stroke="#bfdbfe" stroke-width="1.4"/>
    <text x="392" y="110" font-size="11.5" font-weight="700" fill="#1d4ed8">Uniform { date, ... }[] &amp; Absence</text>
    <text x="392" y="128" font-size="10.5" fill="#334155">&bull; Omitted entry / [] / absent = "Not recorded" (never "no")</text>
    <text x="392" y="146" font-size="10.5" fill="#334155">&bull; Explicit negative = "no-bleeding", pain 0, "not-taken"</text>
    <text x="392" y="166" font-size="10" fill="#475569">Repeats &amp; same-day disagreements kept verbatim;</text>
    <text x="392" y="180" font-size="10" fill="#475569">all fields optional ({} valid); no root labels or window.</text>

    <rect x="380" y="206" width="300" height="122" rx="8" fill="#ffffff" stroke="#bfdbfe" stroke-width="1.4"/>
    <text x="392" y="226" font-size="11.5" font-weight="700" fill="#1d4ed8">Keywords, CodeableConcept &amp; Decimals</text>
    <text x="392" y="244" font-size="10.5" fill="#334155">&bull; FHIR DateTime (&le;10,000d span; Z &amp; :00 accepted)</text>
    <text x="392" y="260" font-size="10.5" fill="#334155">&bull; Readable keywords + FHIR CodeableConcept ({text} ok)</text>
    <text x="392" y="276" font-size="10.5" fill="#334155">&bull; Natural decimals (36.52 &deg;C, 12.5 mg); 0 floats in WASM</text>
    <text x="392" y="292" font-size="10.5" fill="#334155">&bull; Unified procedures, meds w/ dose, opt Patient/Source</text>
    <text x="392" y="308" font-size="10.5" fill="#334155">&bull; Up to 32 custom series (valueType: bool/coded/qty/comp)</text>

    <rect x="380" y="340" width="300" height="102" rx="8" fill="#ffffff" stroke="#bfdbfe" stroke-width="1.4"/>
    <text x="392" y="360" font-size="11.5" font-weight="700" fill="#1d4ed8">Canonical Normalization</text>
    <text x="392" y="378" font-size="10.5" fill="#334155">&bull; Canonical keyword, CodeableConcept &amp; date order</text>
    <text x="392" y="394" font-size="10.5" fill="#334155">&bull; Touching/overlapping identical intervals merged</text>
    <text x="392" y="410" font-size="10.5" fill="#334155">&bull; Entries sorted: date-only first, then UTC instant</text>
    <text x="392" y="426" font-size="10" fill="#475569">Guarantees: same clinical facts &rArr; identical bytes.</text>

    <rect x="720" y="12" width="328" height="446" rx="12" fill="#fffbeb" stroke="#d97706" stroke-width="1.8"/>
    <rect x="720" y="12" width="328" height="42" rx="12" fill="#d97706"/>
    <rect x="720" y="40" width="328" height="14" fill="#d97706"/>
    <text x="884" y="38" text-anchor="middle" font-size="14" font-weight="700" fill="#ffffff">C. PLANNING  (lift/plan.ts)</text>

    <text x="736" y="76" font-size="11.5" font-weight="700" fill="#92400e">Job: Fit Model Into QR Budget (Omission-Only)</text>

    <rect x="734" y="90" width="300" height="180" rx="8" fill="#ffffff" stroke="#fde68a" stroke-width="1.4"/>
    <text x="746" y="110" font-size="11.5" font-weight="700" fill="#b45309">Ordered Loss Classes (Mildest First)</text>
    <rect x="746" y="120" width="276" height="24" rx="5" fill="#f0fdf4" stroke="#86efac"/>
    <text x="756" y="136" font-size="10.5" fill="#166534"><tspan font-weight="700">Class 0:</tspan> Drop redundant display (code == display)</text>
    <rect x="746" y="149" width="276" height="24" rx="5" fill="#eff6ff" stroke="#93c5fd"/>
    <text x="756" y="165" font-size="10.5" fill="#1e40af"><tspan font-weight="700">Class 1:</tspan> Drop times of day (dateTime &rarr; date)</text>
    <rect x="746" y="178" width="276" height="24" rx="5" fill="#f5f3ff" stroke="#c4b5fd"/>
    <text x="756" y="194" font-size="10.5" fill="#5b21b6"><tspan font-weight="700">Class 2:</tspan> Readable-code displays &amp; flow-none</text>
    <rect x="746" y="207" width="276" height="24" rx="5" fill="#fef3c7" stroke="#fcd34d"/>
    <text x="756" y="223" font-size="10.5" fill="#92400e"><tspan font-weight="700">Class 5:</tspan> Thin days / negatives / omit series</text>
    <rect x="746" y="236" width="276" height="24" rx="5" fill="#fff1f2" stroke="#fda4af"/>
    <text x="756" y="252" font-size="10.5" fill="#9f1239"><tspan font-weight="700">Class 6:</tspan> Trim oldest cycles from record</text>

    <rect x="734" y="282" width="300" height="160" rx="8" fill="#ffffff" stroke="#fde68a" stroke-width="1.4"/>
    <text x="746" y="302" font-size="11.5" font-weight="700" fill="#b45309">Clinical Safety Guardrails</text>
    <text x="746" y="320" font-size="10.5" fill="#334155">&bull; <tspan font-weight="700">No value alteration:</tspan> exact 0.01&deg; temps, exact</text>
    <text x="756" y="334" font-size="10.5" fill="#334155">sleep, no time rounding, no pain banding.</text>
    <text x="746" y="352" font-size="10.5" fill="#334155">&bull; <tspan font-weight="700">BP &amp; multi-component safety:</tspan> never split</text>
    <text x="756" y="366" font-size="10.5" fill="#334155">BP or max-thin multi-component panels.</text>
    <text x="746" y="384" font-size="10.5" fill="#334155">&bull; <tspan font-weight="700">source coupled to skinTemp:</tspan> keeps device</text>
    <text x="756" y="398" font-size="10.5" fill="#334155">name while wearable temp stays on card.</text>
    <text x="746" y="416" font-size="10.5" fill="#334155">&bull; <tspan font-weight="700">Opaque &amp; rich-display guard:</tspan> keeps display on</text>
    <text x="756" y="430" font-size="10.5" fill="#334155">IDs &amp; free-text phrases; supports pin hints.</text>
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
