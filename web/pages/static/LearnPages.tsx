/**
 * LearnPages.tsx — builds the /learn/ hub and illustrated walkthroughs using React 19 SSR:
 *   /learn/            Hub linking walkthroughs & design explanations
 *   /learn/anatomy/    Walkthrough (QR text -> bytes -> card -> codec -> FHIR) + architecture diagrams
 *   /learn/trust/      Trust & verification walkthrough + 11-state reader trust table + live demo cards
 *   /learn/codecs/     Baseline (fhir-generic) vs canonical domain codecs, closed FHIR profiles, shared strpool
 */
import { Fragment } from "react";
import { packAuthHashCheck, packInnerBody, parse, parseEnvelope } from "../../../src/card.ts";
import { sha256 } from "../../../src/host.ts";
import { cardBytesFromText, SCHEME, toLinkText, toViewerQr } from "../../../src/transport.ts";
import type { CodecName } from "../../../tools/codec-catalog.ts";
import {
  formatWasmSize,
  loadCodecManifest,
  loadMeasurements,
  type HashAddressedCodecEntry,
  type PublishedCodecEntry,
} from "./CodecsPage.tsx";
import { DEMO_ISSUER, type DemoIssuerBundle } from "../../site/demo-issuer.ts";
import type { MeasuredExtensionCodec } from "../../site/extensions.ts";
import { domainCodecRank } from "../../site/shared/codec-groups.ts";
import { capacity } from "../../site/shared/qrfit.ts";
import { qrVersionText } from "../../site/shared/terms.ts";
import { QrSvg } from "../../components/QrSvg.tsx";
import { renderStaticPageHtml } from "../../components/SiteLayout.tsx";
import type { PersonaRow } from "./HomePage.tsx";

const utf8 = new TextEncoder();
const num = new Intl.NumberFormat("en-US");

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

const ARCH_CSS = `
.anatomy-hero{align-items:start}
@media (min-width:56rem){.hero.anatomy-hero{grid-template-columns:18rem minmax(0,1fr);align-items:start}}
@media (max-width:48rem){.anatomy-hero ol.stages{grid-template-columns:minmax(0,1fr)}}
.arch-glossary{display:grid;grid-template-columns:repeat(auto-fit,minmax(240px,1fr));gap:.85rem;margin:1.25rem 0 1.75rem}
.arch-term{background:var(--surface,#fff);border:1px solid var(--border,#e2e8f0);border-radius:12px;padding:1rem 1.1rem;box-shadow:var(--shadow-card)}
.arch-term h3{margin:0 0 .35rem;font-size:.95rem}.arch-term p{margin:0;font-size:.86rem;color:var(--fg-2,#334155);line-height:1.5}
.arch-panel{background:var(--surface,#fff);border:1px solid var(--border,#e2e8f0);border-radius:12px;padding:1rem;margin:.75rem 0 1.75rem;overflow-x:auto;-webkit-overflow-scrolling:touch;max-width:100%;box-shadow:var(--shadow-card)}
.arch-panel.svg-scroll svg,.arch-panel svg{display:block;margin:0 auto;width:100%;min-width:44rem;max-width:none;height:auto}
`;

interface AnatomySizeBar {
  key: string;
  label: string;
  cardBytes: number;
  fhirBytes: number;
  qrL: number | null;
  isBaseline?: boolean;
}

/** Inline SVG architecture diagrams embedded in /learn/anatomy/. */
function ArchitectureDiagramSections({
  wasmBytes,
  fhirGenericId,
  fhirGenericBytes,
  rows,
  measurements,
}: {
  wasmBytes: number;
  fhirGenericId: number;
  fhirGenericBytes: number;
  rows: PersonaRow[];
  measurements: ReturnType<typeof loadMeasurements>;
}) {
  const cycleWasmLabel = formatWasmSize(wasmBytes);
  const fgWasmLabel = formatWasmSize(fhirGenericBytes);
  const cap22 = capacity(22, "viewer");
  const cap30 = capacity(30, "viewer");
  const cap40 = capacity(40, "viewer");

  const crossDomainSpecs: { codec: CodecName; sample: string; label: string; isBaseline?: boolean }[] = [
    { codec: "fhir-generic", sample: "childhood-immunizations-2020", label: "fhir-generic · 42 vaccines", isBaseline: true },
    { codec: "ips-full", sample: "us-polypharmacy-ips", label: "ips-full · emergency IPS" },
    { codec: "adi-polst", sample: "dnr-comfort-polst", label: "adi-polst · DNR & proxies" },
    { codec: "cycle-log", sample: "copper-iud", label: "cycle-log · 1-year log" },
    { codec: "bp-smbp", sample: "stage2-90d", label: "bp-smbp · 90-day BP" },
    { codec: "oncology-mcode", sample: "nsclc-egfr-targeted", label: "oncology-mcode · NSCLC" },
    { codec: "dental-chart", sample: "stage3-periodontitis", label: "dental-chart · 32 teeth" },
    { codec: "ecg-strip", sample: "afib", label: "ecg-strip · 10s ECG" },
    { codec: "cgm-agp", sample: "libre-14d", label: "cgm-agp · 14-day CGM" },
  ];

  const chartBars: AnatomySizeBar[] = [];
  for (const spec of crossDomainSpecs) {
    const ms = measurements.codecs[spec.codec]?.samples ?? [];
    const found = ms.find((s) => s.name === spec.sample);
    if (found) {
      chartBars.push({
        key: `${spec.codec}/${spec.sample}`,
        label: spec.label,
        cardBytes: found.cardBytes,
        fhirBytes: found.fhirBytes,
        qrL: found.qrL,
        isBaseline: spec.isBaseline,
      });
    } else if (spec.codec === "cycle-log") {
      const r = rows.find((x) => x.name === spec.sample);
      if (r) {
        chartBars.push({
          key: `cycle-log/${r.name}`,
          label: spec.label,
          cardBytes: r.cardBytes,
          fhirBytes: r.bundleBytes,
          qrL: r.qrL,
        });
      }
    }
  }
  if (chartBars.length < 4) {
    for (const r of [...rows].sort((a, b) => a.cardBytes - b.cardBytes).slice(0, 8)) {
      chartBars.push({
        key: `cycle-log/${r.name}`,
        label: r.name,
        cardBytes: r.cardBytes,
        fhirBytes: r.bundleBytes,
        qrL: r.qrL,
      });
    }
  }
  chartBars.sort((a, b) => a.cardBytes - b.cardBytes);

  const plotX0 = 215;
  const plotX1 = 790;
  const plotW = plotX1 - plotX0;
  const maxCardInChart = Math.max(...chartBars.map((r) => r.cardBytes), cap30 + 250);
  const axisMax = Math.ceil(maxCardInChart / 250) * 250;
  const scaleX = (b: number) => plotX0 + (Math.min(b, axisMax) / axisMax) * plotW;

  const x22 = scaleX(cap22);
  const x30 = scaleX(cap30);
  const rowStep = 30;
  const yStart = 58;
  const yBottom = yStart + chartBars.length * rowStep + 14;
  const svgH = yBottom + 36;

  const gridTicks = [0, 500, 1000, 1500, 2000, 2500].filter((t) => t <= axisMax);

  return (
    <>
      <style dangerouslySetInnerHTML={{ __html: ARCH_CSS }} />

      <section id="glossary">
        <h2>Core building blocks</h2>
        <div className="arch-glossary">
          <div className="arch-term">
            <h3>Universal card-contents envelope</h3>
            <p>
              Every card exchanges one JSON envelope — <code>{"{ bundle?, shlink? }"}</code> — carrying any open FHIR
              R4–R6 Bundle (zero domain pack needed via universal A0 / <code>fhir-generic</code> baseline) or a closed
              FHIR R4 Bundle defined 1:1 by <a href="../../profiles/">FSH profiles</a> and <code>model.d.ts</code> with
              a pure-data domain pack.
            </p>
          </div>
          <div className="arch-term purple">
            <h3>Fixed Merkle v1 WASM engine + MKV1 packs</h3>
            <p>
              One fixed, zero-import lossless WebAssembly decoder —{" "}
              <a href="../../spec/merkle-v1/">
                <code>shc2-merkle</code>
              </a>{" "}
              (1-byte ID <code>0x0{fhirGenericId}</code>, ~226 KiB Brotli, Uniform Dremel + single-coder PPMD, zero
              Brotli on cards) — decodes every clinical domain using SHA-256-verified pure-data{" "}
              <a href="../../packs/">MKV1 packs</a> (no custom WASM per card).
            </p>
          </div>
          <div className="arch-term green">
            <h3>Framing, auth &amp; QR transport</h3>
            <p>
              Wraps payload bytes as <code>[optional auth][1B id 0x03][SH2 header + payload][2B SHA-256 check]</code>,
              then packs every 7 bytes into 17 decimal digits so QR codes use high-density Numeric Mode (98.8% of raw
              binary capacity).
            </p>
          </div>
          <div className="arch-term rose">
            <h3>
              Explicit subsetting &amp; linked charts
            </h3>
            <p>
              When a sender trims a large record with <code>prepare()</code> or <code>fitToBudget()</code> to fit a QR
              target, it marks <code>Bundle.meta.tag</code> with <code>SUBSETTED</code> (keeping every included fact
              verbatim) and can attach an optional <code>shlink</code> to the full encrypted EHR chart.
            </p>
          </div>
        </div>
      </section>

      <section id="end-to-end">
        <h2>End-to-end architecture &amp; data flow</h2>
        <p className="prose">
          A sending app or EHR packages a FHIR <code>Bundle</code> (and optional <code>shlink</code>) into{" "}
          <code>{"{ bundle?, shlink? }"}</code>, optionally compacts internal references with <code>prepare()</code>,
          and passes it to <code>shc2_encode()</code> in unified <code>shc2-merkle</code> (<code>1-byte</code>{" "}
          registered ID <code>0x0{fhirGenericId}</code>) referencing either the universal A0 baseline (any open FHIR
          R4–R6 Bundle) or a content-addressed domain <code>MKV1</code> manifest hash (only 128 KiB of combined overlays
          across all 14 clinical domains). On the receiving phone, the reader verifies any signature wrapper first,
          fetches only missing SHA-256 pure-data <code>MKV1</code> objects, and runs the fixed 226 KiB decoder inside a
          persistent Web Worker to rebuild standard FHIR JSON losslessly.
        </p>
        <div className="arch-panel svg-scroll">
          <svg
            viewBox="0 0 1060 360"
            width="1060"
            height="360"
            xmlns="http://www.w3.org/2000/svg"
            fontFamily="Inter, system-ui, -apple-system, sans-serif"
          >
            <defs>
              <marker
                id="arr"
                viewBox="0 0 10 10"
                refX="9"
                refY="5"
                markerWidth="7"
                markerHeight="7"
                orient="auto-start-reverse"
              >
                <path d="M 0 1 L 10 5 L 0 9 z" fill="#475569" />
              </marker>
              <marker
                id="arr-blue"
                viewBox="0 0 10 10"
                refX="9"
                refY="5"
                markerWidth="7"
                markerHeight="7"
                orient="auto-start-reverse"
              >
                <path d="M 0 1 L 10 5 L 0 9 z" fill="#2563eb" />
              </marker>
            </defs>

            <rect x="10" y="12" width="600" height="334" rx="14" fill="#f8fafc" stroke="#cbd5e1" strokeDasharray="6 4" />
            <text x="26" y="34" fontSize="12" fontWeight="700" fill="#475569" letterSpacing="0.06em">
              SENDER DEVICE (APP / EHR EXPORT)
            </text>

            <rect x="635" y="12" width="415" height="334" rx="14" fill="#f0fdf4" stroke="#86efac" strokeDasharray="6 4" />
            <text x="651" y="34" fontSize="12" fontWeight="700" fill="#15803d" letterSpacing="0.06em">
              RECEIVER DEVICE (FIXED 226 KiB ENGINE + MKV1 PACKS)
            </text>

            <rect x="28" y="88" width="150" height="84" rx="10" fill="#eff6ff" stroke="#2563eb" strokeWidth="1.6" />
            <text x="103" y="114" textAnchor="middle" fontSize="13" fontWeight="700" fill="#1e3a8a">
              Sending App / EHR
            </text>
            <text x="103" y="134" textAnchor="middle" fontSize="11" fill="#3b82f6">
              Any R4–R6 Bundle
            </text>
            <text x="103" y="150" textAnchor="middle" fontSize="10.5" fill="#64748b">
              or domain profile
            </text>

            <rect x="214" y="68" width="178" height="122" rx="10" fill="#ffffff" stroke="#2563eb" strokeWidth="2.2" />
            <text x="303" y="92" textAnchor="middle" fontSize="13" fontWeight="700" fill="#1d4ed8">
              CARD CONTENTS
            </text>
            <text x="303" y="109" textAnchor="middle" fontSize="10.5" fontWeight="600" fill="#475569">
              {"{ bundle?, shlink? }"}
            </text>
            <line x1="230" y1="118" x2="376" y2="118" stroke="#e2e8f0" />
            <text x="303" y="135" textAnchor="middle" fontSize="10.5" fill="#334155">
              Optional prepare() thinning
            </text>
            <text x="303" y="151" textAnchor="middle" fontSize="10.5" fill="#334155">
              A0 baseline or 14 MKV1 packs
            </text>
            <text x="303" y="167" textAnchor="middle" fontSize="10.5" fill="#334155">
              100% lossless round-trip
            </text>
            <text x="303" y="182" textAnchor="middle" fontSize="10.5" fill="#334155">
              Optional SUBSETTED + shlink
            </text>

            <path d="M 178 130 L 212 130" fill="none" stroke="#2563eb" strokeWidth="1.8" markerEnd="url(#arr-blue)" />

            <rect x="434" y="88" width="150" height="84" rx="10" fill="#f5f3ff" stroke="#7c3aed" strokeWidth="2" />
            <text x="509" y="113" textAnchor="middle" fontSize="13.5" fontWeight="700" fill="#6d28d9">
              SHC2-MERKLE
            </text>
            <text x="509" y="130" textAnchor="middle" fontSize="11" fontWeight="600" fill="#5b21b6">
              shc2_encode()
            </text>
            <text x="509" y="148" textAnchor="middle" fontSize="10" fill="#334155">
              1B id 0x0{fhirGenericId} (id {fhirGenericId})
            </text>
            <text x="509" y="162" textAnchor="middle" fontSize="10" fill="#334155">
              Dremel + PPMD + MKV1 hash
            </text>

            <line x1="392" y1="130" x2="432" y2="130" stroke="#475569" strokeWidth="1.8" markerEnd="url(#arr)" />

            <rect x="466" y="266" width="296" height="62" rx="10" fill="#0f172a" stroke="#0f172a" />
            <text x="614" y="290" textAnchor="middle" fontSize="12.5" fontWeight="700" fill="#ffffff">
              QR CODE  (shc2:/...)
            </text>
            <text x="614" y="308" textAnchor="middle" fontSize="10.2" fill="#94a3b8">
              [opt auth] [0x0{fhirGenericId}] [SH2 + manifest hash + range stream] [2B check]
            </text>
            <text x="614" y="322" textAnchor="middle" fontSize="10" fill="#38bdf8">
              7 bytes → 17 digits • 98.8% binary density
            </text>

            <path d="M 540 172 L 540 264" fill="none" stroke="#475569" strokeWidth="1.8" markerEnd="url(#arr)" />
            <text x="548" y="222" fontSize="10" fill="#475569">
              pack()
            </text>

            <path d="M 700 266 L 700 222" fill="none" stroke="#15803d" strokeWidth="2" markerEnd="url(#arr)" />
            <text x="710" y="248" fontSize="10" fill="#15803d">
              camera scan
            </text>

            <rect x="658" y="130" width="166" height="90" rx="10" fill="#ffffff" stroke="#7c3aed" strokeWidth="2" />
            <text x="741" y="152" textAnchor="middle" fontSize="13" fontWeight="700" fill="#6d28d9">
              shc2_decode()
            </text>
            <text x="741" y="170" textAnchor="middle" fontSize="10.5" fill="#334155">
              1. Verify 2B check &amp; auth
            </text>
            <text x="741" y="185" textAnchor="middle" fontSize="10.5" fill="#334155">
              2. Fetch &amp; hash MKV1 packs
            </text>
            <text x="741" y="200" textAnchor="middle" fontSize="10.5" fill="#334155">
              3. Persistent Web Worker
            </text>
            <text x="741" y="214" textAnchor="middle" fontSize="10" fill="#64748b">
              (226 KiB .br • 0 imports)
            </text>

            <rect x="658" y="54" width="166" height="58" rx="10" fill="#ffffff" stroke="#16a34a" strokeWidth="2" />
            <text x="741" y="76" textAnchor="middle" fontSize="12.5" fontWeight="700" fill="#15803d">
              Standard FHIR Output
            </text>
            <text x="741" y="96" textAnchor="middle" fontSize="10.2" fill="#334155">
              {"Lossless R4–R6 { bundle? }"}
            </text>

            <line x1="741" y1="130" x2="741" y2="114" stroke="#15803d" strokeWidth="1.8" markerEnd="url(#arr)" />

            <rect x="860" y="54" width="170" height="84" rx="10" fill="#dcfce7" stroke="#16a34a" strokeWidth="1.8" />
            <text x="945" y="79" textAnchor="middle" fontSize="13" fontWeight="700" fill="#166534">
              Viewer / EHR
            </text>
            <text x="945" y="97" textAnchor="middle" fontSize="10.5" fill="#166534">
              FHIR-native cards
            </text>
            <text x="945" y="112" textAnchor="middle" fontSize="10.5" fill="#166534">
              Flags SUBSETTED
            </text>
            <text x="945" y="127" textAnchor="middle" fontSize="10.5" fill="#166534">
              Shows trust banner
            </text>

            <line x1="824" y1="83" x2="858" y2="83" stroke="#15803d" strokeWidth="1.8" markerEnd="url(#arr)" />

            <rect x="860" y="156" width="170" height="84" rx="8" fill="#ffffff" stroke="#bbf7d0" />
            <text x="945" y="176" textAnchor="middle" fontSize="11" fontWeight="700" fill="#166534">
              Key Guarantees
            </text>
            <text x="945" y="193" textAnchor="middle" fontSize="10" fill="#334155">
              Auth verified before decode.
            </text>
            <text x="945" y="207" textAnchor="middle" fontSize="10" fill="#334155">
              Zero per-card custom WASM.
            </text>
            <text x="945" y="223" textAnchor="middle" fontSize="10" fill="#334155">
              Pure-data SHA-256 packs.
            </text>
          </svg>
        </div>
      </section>

      <section id="stages">
        <h2>Lossless schema coding, declarative views &amp; sender-side preparation</h2>
        <p className="prose">
          Every card — whether open-world FHIR R4–R6 (universal A0 / <code>fhir-generic</code> baseline) or one of the
          14 clinical domains — runs through the exact same lossless <code>shc2-merkle</code> engine. Domain packs add
          pure-data <code>VocabObj</code>, <code>PriorObj</code>, <code>TableObj</code>, and declarative{" "}
          <code>ViewObj</code> objects backed by lossless <code>structural_diff</code>, so unexpected extensions or
          open-world fields never cause an error.
        </p>
        <div className="arch-panel svg-scroll">
          <svg
            viewBox="0 0 1060 220"
            width="1060"
            height="220"
            xmlns="http://www.w3.org/2000/svg"
            fontFamily="Inter, system-ui, -apple-system, sans-serif"
          >
            <rect x="12" y="12" width="328" height="196" rx="12" fill="#eff6ff" stroke="#2563eb" strokeWidth="1.8" />
            <rect x="12" y="12" width="328" height="38" rx="12" fill="#2563eb" />
            <rect x="12" y="36" width="328" height="14" fill="#2563eb" />
            <text x="176" y="35" textAnchor="middle" fontSize="13.5" fontWeight="700" fill="#ffffff">
              1. Uniform Dremel + Honest Absence
            </text>
            <text x="28" y="76" fontSize="11" fill="#334155">
              • Omitted element = &quot;Not recorded&quot; (never &quot;no&quot;)
            </text>
            <text x="28" y="98" fontSize="11" fill="#334155">
              • Schema-guided columns for every FHIR R4/R5 type
            </text>
            <text x="28" y="120" fontSize="11" fill="#334155">
              • Unknown extensions &amp; codes round-trip losslessly
            </text>
            <text x="28" y="142" fontSize="11" fill="#334155">
              {"• Universal { bundle?, shlink? } card contents"}
            </text>
            <text x="28" y="168" fontSize="10.5" fill="#475569">
              100% lossless by construction — zero silent drops.
            </text>

            <rect x="366" y="12" width="328" height="196" rx="12" fill="#f0fdfa" stroke="#0d9488" strokeWidth="1.8" />
            <rect x="366" y="12" width="328" height="38" rx="12" fill="#0d9488" />
            <rect x="366" y="36" width="328" height="14" fill="#0d9488" />
            <text x="530" y="35" textAnchor="middle" fontSize="13.5" fontWeight="700" fill="#ffffff">
              2. Atomic Vocabs, Views &amp; Single-Coder PPMD
            </text>
            <text x="382" y="76" fontSize="11" fill="#334155">
              • 8.1 MB shared atomic SNOMED/LOINC/RxNorm packs
            </text>
            <text x="382" y="98" fontSize="11" fill="#334155">
              • 345 KiB public-lexicon TextModelObj (0 Brotli on cards)
            </text>
            <text x="382" y="120" fontSize="11" fill="#334155">
              • Only 128 KiB combined overlays across all 14 domains
            </text>
            <text x="382" y="142" fontSize="11" fill="#334155">
              • Pure static declarative ViewObj + structural_diff
            </text>
            <text x="382" y="168" fontSize="10.5" fill="#475569">
              Common facts cost bits; novel concepts stay lossless.
            </text>

            <rect x="720" y="12" width="328" height="196" rx="12" fill="#f5f3ff" stroke="#7c3aed" strokeWidth="1.8" />
            <rect x="720" y="12" width="328" height="38" rx="12" fill="#7c3aed" />
            <rect x="720" y="36" width="328" height="14" fill="#7c3aed" />
            <text x="884" y="35" textAnchor="middle" fontSize="13.5" fontWeight="700" fill="#ffffff">
              3. Optional prepare() &amp; Budget Thinning
            </text>
            <text x="736" y="76" fontSize="11" fill="#334155">
              • Optional resource:N reference compaction upstream
            </text>
            <text x="736" y="98" fontSize="11" fill="#334155">
              • Clinically ordered fitToBudget() thinning steps
            </text>
            <text x="736" y="120" fontSize="11" fill="#334155">
              • Explicit SUBSETTED tag on Bundle.meta.tag
            </text>
            <text x="736" y="142" fontSize="11" fill="#334155">
              • Optional embedded shlink to full encrypted EHR
            </text>
            <text x="736" y="168" fontSize="10.5" fill="#475569">
              Sender controls tradeoffs; wire decode stays lossless.
            </text>
          </svg>
        </div>
      </section>

      <section id="inside-codec">
        <h2>
          Case study: pure-data calendar priors &amp; views inside <code>cycle-log</code> ({cycleWasmLabel} overlay)
        </h2>
        <p className="prose">
          Each domain supplies a tiny content-addressed{" "}
          <code>MKV1</code> overlay (only 128 KiB combined across all 14 domains!) that parameterizes the single fixed{" "}
          <code>shc2-merkle</code> engine ({fgWasmLabel} raw / ~226 KiB Brotli) — atomic CodeSystems in{" "}
          <code>ips-full</code>, linear-predictive series priors in <code>ecg-strip</code>, or indexed tooth tables in{" "}
          <code>dental-chart</code>. In the <code>copper-iud</code> card traced above, the <code>cycle-log</code> data
          pack ({cycleWasmLabel} overlay) pairs declarative calendar-grid priors with the unified range coder so one
          unusual entry never inflates the whole year:
        </p>
        <div className="arch-panel svg-scroll">
          <svg
            viewBox="0 0 1060 320"
            width="1060"
            height="320"
            xmlns="http://www.w3.org/2000/svg"
            fontFamily="Inter, system-ui, -apple-system, sans-serif"
          >
            <rect x="14" y="14" width="506" height="138" rx="10" fill="#ffffff" stroke="#cbd5e1" strokeWidth="1.5" />
            <rect x="14" y="14" width="6" height="138" rx="3" fill="#7c3aed" />
            <text x="32" y="38" fontSize="13" fontWeight="700" fill="#5b21b6">
              1. Dominant Grid + Per-Value onGrid Bit (Fixes Numeric &amp; Time Cliffs)
            </text>
            <text x="32" y="60" fontSize="10.2" fill="#be123c">
              <tspan fontWeight="700">Pure GCD:</tspan> 364 sleep values on 15-min steps + 1 at 421 ⇒ gcd = 1 (all 365
              pay 15×)
            </text>
            <text x="32" y="80" fontSize="10.2" fill="#15803d">
              <tspan fontWeight="700">Dominant ≥75%:</tspan> picks g = 15; 364 pay ~0.04b flag + step; 1 outlier pays
              exact residual
            </text>
            <rect x="32" y="96" width="470" height="40" rx="6" fill="#f5f3ff" />
            <text x="46" y="120" fontSize="11.5" fontWeight="700" fill="#6d28d9">
              Stress test (num-grid-outlier): avoids ~40% size cliff from 1 off-grid reading
            </text>

            <rect x="540" y="14" width="506" height="138" rx="10" fill="#ffffff" stroke="#cbd5e1" strokeWidth="1.5" />
            <rect x="540" y="14" width="6" height="138" rx="3" fill="#2563eb" />
            <text x="558" y="38" fontSize="13" fontWeight="700" fill="#1d4ed8">
              2. Per-Entry Seconds Flag (Fixes Mixed Manual + Device Exports)
            </text>
            <text x="558" y="60" fontSize="10.2" fill="#be123c">
              <tspan fontWeight="700">Series flag:</tspan> 1 timestamp at :17 among 364 at :00 forces uni(60) (~5.9b)
              on all 365
            </text>
            <text x="558" y="80" fontSize="10.2" fill="#15803d">
              <tspan fontWeight="700">Adaptive bit:</tspan> each entry codes hasNonZeroSec (~0.04b when rare), uni(59)
              only on :17
            </text>
            <rect x="558" y="96" width="470" height="40" rx="6" fill="#eff6ff" />
            <text x="572" y="120" fontSize="11.5" fontWeight="700" fill="#1d4ed8">
              Stress test (seconds-outlier): avoids ~34% size cliff from 1 timed reading
            </text>

            <rect x="14" y="168" width="506" height="138" rx="10" fill="#ffffff" stroke="#cbd5e1" strokeWidth="1.5" />
            <rect x="14" y="168" width="6" height="138" rx="3" fill="#0d9488" />
            <text x="32" y="192" fontSize="13" fontWeight="700" fill="#0f766e">
              3. Circular Midnight-Safe Clock (mod 1440)
            </text>
            <text x="32" y="214" fontSize="10.2" fill="#be123c">
              <tspan fontWeight="700">Linear clock:</tspan> 23:50 and 00:05 are 1,425 min apart; habit EMA averages to
              ~12:00 noon
            </text>
            <text x="32" y="234" fontSize="10.2" fill="#15803d">
              <tspan fontWeight="700">Modular clock:</tspan> wrapDelta(m, habit) ∈ [−720, +719]; 23:50 → 00:05 is
              +15m; stays at 00:00
            </text>
            <rect x="32" y="250" width="470" height="40" rx="6" fill="#f0fdfa" />
            <text x="46" y="274" fontSize="11.5" fontWeight="700" fill="#0f766e">
              Stress test (midnight-shift): avoids ~35% size cliff across midnight logging
            </text>

            <rect x="540" y="168" width="506" height="138" rx="10" fill="#ffffff" stroke="#cbd5e1" strokeWidth="1.5" />
            <rect x="540" y="168" width="6" height="138" rx="3" fill="#d97706" />
            <text x="558" y="192" fontSize="13" fontWeight="700" fill="#b45309">
              4. Single-Coder PPMD + Public TextModelObj (Zero Brotli on Cards)
            </text>
            <text x="558" y="214" fontSize="10.2" fill="#334155">
              • Pass-1-warmed Order-0..5 PPMD + 345 KiB public-lexicon prior compresses free text cleanly.
            </text>
            <text x="558" y="234" fontSize="10.2" fill="#334155">
              • One fixed 226 KiB (.br) zero-import decoder serves all 14 domains ({cycleWasmLabel} data overlay).
            </text>
            <rect x="558" y="250" width="470" height="40" rx="6" fill="#fffbeb" />
            <text x="572" y="274" fontSize="11.5" fontWeight="700" fill="#b45309">
              Deterministic range coder • Lossless structural_diff fallback
            </text>
          </svg>
        </div>
      </section>

      <section id="sizes">
        <h2>Measured card sizes across clinical domains</h2>
        <p className="prose">
          Live build-time Merkle v1 card bytes (<code>0x03</code> registered engine ID + <code>SH2</code> manifest
          header + single-stream range payload + 2-byte SHA-256 check) across {chartBars.length} representative
          clinical records. Vertical dashed lines mark viewer-link QR capacity at comfortable phone scanning (Version
          22-L, {num.format(cap22)} B) and stretch scanning (Version 30-L, {num.format(cap30)} B; hard Version 40-L
          ceiling {num.format(cap40)} B).
        </p>
        <div className="arch-panel svg-scroll">
          <svg
            viewBox={`0 0 1060 ${svgH}`}
            width="1060"
            height={svgH}
            xmlns="http://www.w3.org/2000/svg"
            fontFamily="Inter, system-ui, -apple-system, sans-serif"
          >
            <rect x={plotX0} y="8" width="14" height="12" rx="2" fill="#2563eb" />
            <text x={plotX0 + 20} y="18" fontSize="11.5" fill="#334155">
              Universal A0 baseline (shc2-merkle, 0 domain pack)
            </text>
            <rect x={plotX0 + 315} y="8" width="14" height="12" rx="2" fill="#0d9488" />
            <text x={plotX0 + 335} y="18" fontSize="11.5" fill="#334155">
              Domain MKV1 pure-data packs (shc2-merkle + SHA-256 manifest)
            </text>

            {gridTicks.map((t) => {
              const x = scaleX(t).toFixed(1);
              return (
                <Fragment key={t}>
                  <line x1={x} y1="34" x2={x} y2={yBottom} stroke={t === 0 ? "#cbd5e1" : "#e2e8f0"} />
                  <text x={x} y={yBottom + 18} textAnchor="middle" fontSize="10.5" fill="#64748b">
                    {num.format(t)} B
                  </text>
                </Fragment>
              );
            })}

            <line
              x1={x22.toFixed(1)}
              y1="34"
              x2={x22.toFixed(1)}
              y2={yBottom}
              stroke="#2563eb"
              strokeDasharray="5 4"
              strokeWidth="1.4"
            />
            <line
              x1={x30.toFixed(1)}
              y1="34"
              x2={x30.toFixed(1)}
              y2={yBottom}
              stroke="#d97706"
              strokeDasharray="5 4"
              strokeWidth="1.4"
            />

            <text x={x22.toFixed(1)} y={yBottom + 32} textAnchor="middle" fontSize="10.5" fontWeight="700" fill="#2563eb">
              Version 22-L ({num.format(cap22)} B)
            </text>
            <text x={x30.toFixed(1)} y={yBottom + 32} textAnchor="middle" fontSize="10.5" fontWeight="700" fill="#d97706">
              Version 30-L ({num.format(cap30)} B)
            </text>

            <text x="16" y="48" fontSize="11" fontWeight="700" fill="#475569">
              REPRESENTATIVE RECORDS (LIVE MEASURED)
            </text>

            {chartBars.map((r, i) => {
              const y = yStart + i * rowStep;
              const barW = Math.max(4, scaleX(r.cardBytes) - plotX0);
              const qrLabel = r.qrL != null ? qrVersionText(r.qrL, "L") : "over Version 40-L";
              const ratio = Math.round(r.fhirBytes / r.cardBytes);
              return (
                <Fragment key={r.key}>
                  <text x={plotX0 - 10} y={y + 11} textAnchor="end" fontSize="11.2" fill="#0f172a">
                    {r.label}
                  </text>
                  <rect
                    x={plotX0}
                    y={y}
                    width={barW.toFixed(1)}
                    height="14"
                    rx="2"
                    fill={r.isBaseline ? "#2563eb" : "#0d9488"}
                  />
                  <text x={(plotX0 + barW + 8).toFixed(1)} y={y + 11} fontSize="10.5" fill="#334155">
                    {num.format(r.cardBytes)} B ({qrLabel}, {num.format(ratio)}× smaller than FHIR)
                  </text>
                </Fragment>
              );
            })}
          </svg>
        </div>
      </section>
    </>
  );
}

const TRUST_STATE_ROWS: [string, string, string, "pos" | "neu" | "caut" | "loud", string, string][] = [
  ["1", "Unsigned card", "Yes", "neu", "Neutral", "Unsigned. No issuer has vouched for this card."],
  ["2", "Hash list: card is on the issuer's list", "Yes", "pos", "Positive", "Hash-listed by <iss>"],
  [
    "3",
    "Hash list: list unreachable (offline / network error)",
    "Yes",
    "caut",
    "Caution",
    "Could not reach issuer <iss> to check this card.",
  ],
  [
    "4",
    "Hash list: card not on list, or list signature invalid / expired / missing claims",
    "Yes",
    "loud",
    "Loud",
    "Issuer <iss> does not list this card",
  ],
  ["5", "Hash list: card revoked", "Yes", "loud", "Loud", "Revoked by issuer <iss>"],
  [
    "6",
    "Signed card: signature invalid",
    "Yes",
    "loud",
    "Loud",
    "Signature does not match. This card may have been altered or forged.",
  ],
  [
    "7",
    "Signed card: key not found, algorithm unsupported, or verifier/JWKS unreachable",
    "Yes",
    "caut",
    "Caution",
    "Signed, but the signature could not be checked.",
  ],
  [
    "8",
    "Linked record: signed and bound to this card",
    "Yes",
    "pos",
    "Positive",
    "Signed by <iss> and bound to this card",
  ],
  [
    "9",
    "Linked record: signed, but bound to a different card or not bound (bind_kind = 0x00)",
    "Yes",
    "loud",
    "Loud",
    "Signed by <iss>, but not issued for this card",
  ],
  [
    "10",
    "Linked record: signature invalid",
    "Yes",
    "loud",
    "Loud",
    "Signature does not match. This card may have been altered or forged.",
  ],
  [
    "11",
    "Linked record: unsigned (plain application/fhir+json or unsigned application/shc2)",
    "Yes",
    "neu",
    "Neutral / Caution",
    "Unsigned linked record",
  ],
];

export async function learnPages(opts: {
  published: PublishedCodecEntry[];
  cycleLog: HashAddressedCodecEntry;
  rows: PersonaRow[];
  extensions: MeasuredExtensionCodec[];
  demo: DemoIssuerBundle;
}): Promise<LearnPagesOutput> {
  const { published, cycleLog, rows, extensions, demo } = opts;
  const fhirGeneric =
    published.find((c) => c.name === "shc2-merkle" || c.name === "fhir-generic") ?? published[0]!;
  const measurements = loadMeasurements();
  const peakRatio = Math.max(
    ...Object.values(measurements.codecs).flatMap((c) =>
      c.samples.map((s) => Math.round(s.fhirBytes / s.cardBytes)),
    ),
  );
  const hero = rows.find((r) => r.name === "copper-iud") ?? rows[0]!;
  const qr = toViewerQr(hero.firstBytes, { ecLevel: "L", maxVersion: 40 });
  const ratio = Math.round(hero.bundleBytes / hero.cardBytes);
  const heroLink = toLinkText(hero.firstBytes, "#");

  /* ---- /learn/ (hub) ---- */
  const index = renderStaticPageHtml({
    title: "Learn: SMART Health Cards Lab",
    description:
      "Illustrated walkthroughs and design explanations for SMART Health Cards Lab: card anatomy, trust states, codecs, security, and architectural decisions.",
    current: "learn",
    root: "../",
    mainClass: "docpage",
    children: (
      <>
        <div className="pagehead">
          <p className="eyebrow">SMART Health Cards Lab · Learn</p>
          <h1>Learn</h1>
          <p className="lede">
            Illustrated walkthroughs and design notes explaining how a single QR code carries a full clinical record
            offline, how readers verify issuer trust, how specialized codecs achieve 10×–{num.format(peakRatio)}×
            compression, and why the system is designed this way.
          </p>
        </div>

        <section id="walkthroughs">
          <h2>Illustrated walkthroughs</h2>
          <div className="card-grid">
            <article className="card-tile">
              <h3>
                <a href="anatomy/">Card anatomy</a>
              </h3>
              <p>
                Follow one real record from camera scan to FHIR Bundle: QR text, binary framing, 2-byte integrity check,
                sandboxed WebAssembly decoding, and end-to-end architecture diagrams.
              </p>
              <p className="actions" style={{ margin: "var(--space-2) 0 0" }}>
                <a className="button small primary" href="anatomy/">
                  Read walkthrough
                </a>{" "}
                <a className="button small" href="../codecs/cycle-log/explain/">
                  Bit-level explainer
                </a>
              </p>
            </article>
            <article className="card-tile">
              <h3>
                <a href="trust/">Trust &amp; verification</a>
              </h3>
              <p>
                Unsigned, hash-listed, signed, and linked records: the complete 11-state reader trust table with live
                clickable cards — including deliberately tampered and unlisted cards.
              </p>
              <p className="actions" style={{ margin: "var(--space-2) 0 0" }}>
                <a className="button small primary" href="trust/">
                  Explore trust states
                </a>{" "}
                <a className="button small" href="../view/">
                  Open Viewer
                </a>
              </p>
            </article>
            <article className="card-tile">
              <h3>
                <a href="codecs/">Engine &amp; data packs</a>
              </h3>
              <p>
                How one fixed 226 KiB Brotli <code>shc2-merkle</code> engine (<code>id 3</code>) plus permissionless
                pure-data <code>MKV1</code> packs compress clinical FHIR Bundles up to{" "}
                {num.format(peakRatio)}×.
              </p>
              <p className="actions" style={{ margin: "var(--space-2) 0 0" }}>
                <a className="button small primary" href="codecs/">
                  Read explainer
                </a>{" "}
                <a className="button small" href="../packs/">
                  Pack Explorer
                </a>
              </p>
            </article>
          </div>
        </section>

        <section id="explanations">
          <h2>Design explanations</h2>
          <dl className="facts">
            <div>
              <dt>
                <a href="security/">Security &amp; privacy model</a>
              </dt>
              <dd>
                Threat model, why the WebAssembly sandbox — not the signature — protects against hostile inputs,
                hash-list privacy guarantees, link privacy, and revocation limits.
              </dd>
            </div>
            <div>
              <dt>
                <a href="decisions/">Design decisions &amp; open questions</a>
              </dt>
              <dd>
                Goals, non-goals, settled architectural trade-offs across transport, sandboxing, closed FHIR profiles,
                and post-quantum auth, plus open questions under investigation.
              </dd>
            </div>
          </dl>
        </section>

        <section id="next">
          <h2>Ready to build or read the spec?</h2>
          <p className="actions">
            <a className="button" href="../build/">
              Build guides by role
            </a>{" "}
            <a className="button" href="../spec/">
              Normative specifications
            </a>{" "}
            <a className="button" href="../evidence/">
              Evidence &amp; measurements
            </a>
          </p>
        </section>
      </>
    ),
  });

  /* ---- /learn/anatomy/ ---- */
  const heroAlt = `QR code, Version ${qr.version}-${qr.ecLevel}: ${hero.name} sample record as ${num.format(hero.digits.length)} digits`;
  const checkHex = hexPrefix(hero.firstBytes.subarray(hero.firstBytes.length - 2), 2);

  const anatomy = renderStaticPageHtml({
    title: "Card anatomy: SMART Health Cards Lab",
    description:
      "Walkthrough of QR text, card framing, 2-byte check, zero-import WebAssembly codec execution, and architecture diagrams.",
    current: "learn",
    root: "../../",
    css: "../../home.css",
    mainClass: "docpage",
    children: (
      <>
        <nav className="crumbs" aria-label="Breadcrumb">
          <ol>
            <li>
              <a href="../">Learn</a>
            </li>
            <li aria-current="page">Card anatomy</li>
          </ol>
        </nav>
        <div className="pagehead">
          <p className="eyebrow">Walkthrough</p>
          <h1>Card anatomy: QR text to FHIR Bundle</h1>
          <p className="lede">
            Follow one scannable QR code carrying a full year of clinical data offline. The reader turns the QR text
            into bytes, checks a 2-byte integrity tag, loads the codec named in the header, and runs a sandboxed
            WebAssembly decoder to expand standard FHIR JSON — all on the device.
          </p>
        </div>

        <section id="walkthrough">
          <h2>One real card, step by step</h2>
          <div className="hero anatomy-hero" style={{ padding: "var(--space-3) 0 var(--space-4)" }}>
            <figure className="hero-qr" style={{ margin: 0 }}>
              <div className="qr">
                <a
                  className="qr-link"
                  href={`../../view/${heroLink}`}
                  aria-label={`Open this card in Viewer — ${heroAlt}`}
                >
                  <QrSvg qr={qr} border={4} ariaHidden />
                </a>
              </div>
            </figure>
            <div className="hero-facts">
              <p className="hero-who">
                Sample record: <b>{hero.name}</b> — {hero.title}.
              </p>
              <ol className="stages">
                <li>
                  <span className="k">
                    1. QR text (<a href="../../spec/transport/">transport</a>)
                  </span>
                  <span className="v">
                    Version {qr.version}-{qr.ecLevel}
                  </span>
                  <span className="d">
                    <code>https://lab.smarthealth.cards/#shc2:/</code> + {num.format(hero.digits.length)} numeric digits
                    (7 bytes → 17 digits, 98.8% density)
                  </span>
                </li>
                <li>
                  <span className="k">
                    2. Card bytes (<a href="../../spec/card/">card framing</a>)
                  </span>
                  <span className="v">{num.format(hero.cardBytes)} bytes</span>
                  <span className="d">
                    1-byte registered ref <code>03</code> (<code>shc2-merkle</code>) + <code>SH2</code> payload with{" "}
                    <code>cycle-log</code> manifest <code>{cycleLog.sha256.slice(0, 8)}…</code> + 2-byte SHA-256 check{" "}
                    <code>{checkHex}</code>
                  </span>
                </li>
                <li>
                  <span className="k">
                    3. Fixed WASM engine (<a href="../../spec/codec-abi/">WASM Engine ABI</a>)
                  </span>
                  <span className="v">{num.format(hero.bundleBytes)} bytes FHIR</span>
                  <span className="d">
                    {num.format(hero.entries)} entries ({num.format(ratio)}× expansion), single 226 KiB (.br) decoder +
                    pure-data MKV1 pack, zero host imports
                  </span>
                </li>
              </ol>
              <p className="actions">
                <a className="button primary" href={`../../view/${heroLink}`}>
                  Open in Viewer
                </a>{" "}
                <a className="button" href="../../codecs/cycle-log/explain/">
                  See how every bit is packed
                </a>
              </p>
            </div>
          </div>
          <p className="prose">
            Outside QR codes — in downloadable <code>.shc2</code> files or shared URLs — the same card bytes can travel
            directly or as compact base64url in a URL fragment (<code>#{SCHEME}b/&lt;base64url&gt;</code>). Either way,
            the card sits after the URL fragment <code>#</code> so the browser never sends patient data to a server.
          </p>
          <p className="prose">
            Normative specifications: <a href="../../spec/merkle-v1/">Merkle v1 wire &amp; MKV1</a> ·{" "}
            <a href="../../spec/transport/">Transport</a> · <a href="../../spec/card/">Card framing</a> ·{" "}
            <a href="../../spec/codec-abi/">WASM Engine ABI</a>.
          </p>
        </section>

        <ArchitectureDiagramSections
          wasmBytes={cycleLog.bytes}
          fhirGenericId={fhirGeneric.id}
          fhirGenericBytes={fhirGeneric.bytes}
          rows={rows}
          measurements={measurements}
        />
      </>
    ),
  });

  /* ---- /learn/trust/ ---- */
  const pickDemo = (id: string) => demo.cards.find((c) => c.id === id);
  const hashListedCard = pickDemo("ips-full/epatient-dave");
  const es384QrCard = pickDemo("ips-full/us-polypharmacy-ips");
  const boundLinkedCard = pickDemo("ips-full/hybrid-ips-with-shlink");
  const signedCard = pickDemo("ips-full/oncology-traveler-mldsa");
  const hashListedLinkCard = pickDemo("fhir-generic/shlink-only");
  const unlistedExt = extensions.find((e) => e.name === "eye-exam") ?? extensions[0]!;

  const tamperedSignedHash = signedCard ? await buildTamperedSignedLink(signedCard.cardBody) : null;
  const unlistedHashCard = await buildUnlistedHashCard(unlistedExt);
  const truncatedDigitsHash = `#${SCHEME}${hero.digits.slice(0, -3)}`;

  const qrMaxBytes = capacity(40, "viewer");
  const matrixScaleMax = 3_600;
  const qrCeilPct = ((qrMaxBytes / matrixScaleMax) * 100).toFixed(2);
  const overheadPct = (b: number) => Math.min(100, (b / matrixScaleMax) * 100).toFixed(2);

  const trust = renderStaticPageHtml({
    title: "Trust & verification: SMART Health Cards Lab",
    description:
      "Post-quantum ML-DSA-65 and classical ES384 authentication, linked-record verification, the complete 11-state reader trust table, and live working and broken demo cards.",
    current: "learn",
    root: "../../",
    mainClass: "docpage",
    children: (
      <>
        <nav className="crumbs" aria-label="Breadcrumb">
          <ol>
            <li>
              <a href="../">Learn</a>
            </li>
            <li aria-current="page">Trust &amp; verification</li>
          </ol>
        </nav>

        <div className="doc has-toc" style={{ paddingTop: "var(--space-4)" }}>
          <nav className="toc" aria-label="On this page">
            <details open>
              <summary>On this page</summary>
              <ol>
                <li>
                  <a className="is-active" href="#auth-patterns">
                    Authentication patterns
                  </a>
                </li>
                <li>
                  <a href="#nist-pq-guidance">NIST post-quantum guidance</a>
                </li>
                <li>
                  <a href="#live-demos">Interactive tamper testbench</a>
                </li>
                <li>
                  <a href="#trust-states">Reader trust states (11)</a>
                </li>
                <li>
                  <a href="#check-order">Revocation &amp; check order</a>
                </li>
              </ol>
            </details>
          </nav>

          <div className="doc-body" style={{ maxWidth: "56rem" }}>
            <div className="doc-head" style={{ paddingTop: 0 }}>
              <p className="eyebrow">Security Architecture</p>
              <h1>Trust, signatures &amp; post-quantum verification</h1>
              <p className="lede">
                Patient-shared cards stay unsigned by default. When issuer provenance is required, readers verify
                cryptographic wrappers before executing any WebAssembly codec — reconciling 3,309-byte FIPS 204{" "}
                <code>ML-DSA-65</code> signatures with the {num.format(qrMaxBytes)}-byte QR ceiling.
              </p>
            </div>

            <section id="auth-patterns" style={{ borderTop: 0, paddingTop: 0 }}>
              <div className="trust-matrix-card">
                <div className="trust-matrix-head">
                  <h2>Authentication Patterns &amp; QR Capacity Matrix</h2>
                  <span className="addr-badge addr-hash">
                    Version 40-L ceiling · {num.format(qrMaxBytes)} B
                  </span>
                </div>
                <div
                  className="tablewrap stacks"
                  tabIndex={0}
                  role="region"
                  aria-label="Trust and signature algorithm patterns"
                >
                  <table className="trust-matrix-table stacks">
                    <thead>
                      <tr>
                        <th>Pattern</th>
                        <th>Wrapper</th>
                        <th>Byte overhead vs {num.format(qrMaxBytes)} B QR max</th>
                        <th>Quantum &amp; migration status</th>
                        <th>Live test</th>
                      </tr>
                    </thead>
                    <tbody>
                      <tr>
                        <th scope="row">
                          <span className="trust-pattern-name">Unsigned</span>
                          <span className="trust-pattern-sub">(Default)</span>
                        </th>
                        <td data-label="Wrapper">None</td>
                        <td data-label="Byte overhead">
                          <div className="overhead-meter">
                            <div className="overhead-top">
                              <span>+0 B · 2 B check</span>
                              <span className="overhead-ceil-lbl">2.9 KB QR Max</span>
                            </div>
                            <div className="overhead-track" aria-hidden="true">
                              <span className="overhead-fill is-zero" />
                              <i className="overhead-ceil" style={{ left: `${qrCeilPct}%` }} />
                            </div>
                          </div>
                        </td>
                        <td data-label="Quantum status">
                          <span className="treat treat-neu">Patient-held</span>
                        </td>
                        <td data-label="Live test">
                          <div className="matrix-actions">
                            <a className="matrix-action" href={`../../view/${heroLink}`}>
                              Open card →
                            </a>
                          </div>
                        </td>
                      </tr>
                      <tr>
                        <th scope="row">
                          <span className="trust-pattern-name">Hash-Listed QR</span>
                          <span className="trust-pattern-sub">(ML-DSA-65 · k-anonymous)</span>
                        </th>
                        <td data-label="Wrapper">
                          <code>0x80 0x00 0x01</code>
                        </td>
                        <td data-label="Byte overhead">
                          <div className="overhead-meter">
                            <div className="overhead-top">
                              <span>+41 B</span>
                              <span className="overhead-ceil-lbl">Instant revocation</span>
                            </div>
                            <div className="overhead-track" aria-hidden="true">
                              <span className="overhead-fill" style={{ width: `${overheadPct(41)}%` }} />
                              <i className="overhead-ceil" style={{ left: `${qrCeilPct}%` }} />
                            </div>
                          </div>
                        </td>
                        <td data-label="Quantum status">
                          <span className="treat treat-pq">Post-Quantum · FIPS 204</span>
                        </td>
                        <td data-label="Live test">
                          <div className="matrix-actions">
                            <a
                              className="matrix-action"
                              href={hashListedCard ? `../../view/${hashListedCard.viewerHash}` : "#live-demos"}
                            >
                              Verify live →
                            </a>
                          </div>
                        </td>
                      </tr>
                      <tr>
                        <th scope="row">
                          <span className="trust-pattern-name">Inline Signed QR</span>
                          <span className="trust-pattern-sub">(Classical ECDSA · ES384)</span>
                        </th>
                        <td data-label="Wrapper">
                          <code>alg_id = 4</code>
                        </td>
                        <td data-label="Byte overhead">
                          <div className="overhead-meter">
                            <div className="overhead-top">
                              <span>+134 B</span>
                              <span className="overhead-ceil-lbl">Offline WebCrypto</span>
                            </div>
                            <div className="overhead-track" aria-hidden="true">
                              <span className="overhead-fill" style={{ width: `${overheadPct(134)}%` }} />
                              <i className="overhead-ceil" style={{ left: `${qrCeilPct}%` }} />
                            </div>
                          </div>
                        </td>
                        <td data-label="Quantum status">
                          <span className="treat treat-caut">Classical · Transitional</span>
                        </td>
                        <td data-label="Live test">
                          <div className="matrix-actions">
                            <a
                              className="matrix-action"
                              href={es384QrCard ? `../../view/${es384QrCard.viewerHash}` : "#live-demos"}
                            >
                              Verify live →
                            </a>
                          </div>
                        </td>
                      </tr>
                      <tr>
                        <th scope="row">
                          <span className="trust-pattern-name">Inline Signed File / SHL</span>
                          <span className="trust-pattern-sub">(ML-DSA-65 · air-gapped)</span>
                        </th>
                        <td data-label="Wrapper">
                          <code>alg_id = 1</code>
                        </td>
                        <td data-label="Byte overhead">
                          <div className="overhead-meter">
                            <div className="overhead-top">
                              <span>+3,347 B</span>
                              <span className="overhead-transport-chip">.shc2 / URL / SHL</span>
                            </div>
                            <div className="overhead-track" aria-hidden="true">
                              <span className="overhead-fill" style={{ width: `${overheadPct(3347)}%` }} />
                              <i className="overhead-ceil" style={{ left: `${qrCeilPct}%` }} />
                            </div>
                          </div>
                        </td>
                        <td data-label="Quantum status">
                          <span className="treat treat-pq">Post-Quantum · FIPS 204</span>
                        </td>
                        <td data-label="Live test">
                          <div className="matrix-actions">
                            <a
                              className="matrix-action"
                              href={signedCard ? `../../view/${signedCard.viewerHash}` : "#live-demos"}
                            >
                              Verify live →
                            </a>
                            {tamperedSignedHash && (
                              <a className="matrix-action is-tamper" href={`../../view/${tamperedSignedHash}`}>
                                Test tamper →
                              </a>
                            )}
                          </div>
                        </td>
                      </tr>
                    </tbody>
                  </table>
                </div>
              </div>

              <aside
                id="nist-pq-guidance"
                className="nist-callout"
                aria-label="NIST post-quantum guidance and algorithm agility"
              >
                <svg
                  className="nist-callout-ico"
                  width="18"
                  height="18"
                  viewBox="0 0 18 18"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.6"
                  aria-hidden="true"
                >
                  <circle cx="9" cy="9" r="7.2" />
                  <line x1="9" y1="8" x2="9" y2="12.5" strokeLinecap="round" />
                  <circle cx="9" cy="5.5" r="0.8" fill="currentColor" stroke="none" />
                </svg>
                <p>
                  <b>NIST Post-Quantum Guidance &amp; Algorithm Agility</b> — Aligning with NIST’s accelerated
                  post-quantum transition timeline, ECDSA P-384 (<code>ES384</code>, <code>alg_id = 4</code>) is clearly
                  labeled <b>Classical · Transitional</b> (not quantum-safe) for offline QR signatures via built-in
                  WebCrypto today, while the 1-byte <code>alg_id</code> envelope (<code>0x80 0x00 0x02</code>) reserves
                  space for future compact <code>FN-DSA</code> / <code>FALCON-512</code> inline QR signatures and lets
                  post-quantum-only readers restrict <code>allowedAlgs</code> (falling into caution state #7:{" "}
                  <em>&quot;Signed, but the signature could not be checked.&quot;</em>).
                </p>
              </aside>
            </section>

        <section id="live-demos">
          <h2>Try live trust states in the Viewer</h2>
          <p className="prose">
            Every card below uses this site’s demonstration issuer keys (
            <a href="../../.well-known/jwks.json">
              <code>.well-known/jwks.json</code>
            </a>
            ) — both an <code>ML-DSA-65</code> post-quantum key and an <code>ES384</code> key — verified locally in
            your browser via native WebCrypto (for <code>ES384</code>, and <code>ML-DSA-65</code> where supported) or
            the built-in{" "}
            <a href="../../verify/ml-dsa-65.wasm">
              <code>ml-dsa-65.wasm</code>
            </a>{" "}
            verifier. Open both valid and deliberately broken cards to see how the Viewer handles verified records, loud
            warnings, and outright refusals.
          </p>

          <h3>Valid &amp; unsigned cards</h3>
          <div className="card-grid">
            <article className="card-tile card-neu">
              <h3>
                <span>Unsigned card</span> <span className="treat treat-neu">Neutral</span>
              </h3>
              <p>
                Self-reported <code>cycle-log</code> record ({num.format(hero.cardBytes)} B, Version {qr.version}-L). No
                issuer signature wrapper; shows <em>&quot;Unsigned. No issuer has vouched for this card.&quot;</em>
              </p>
              <p className="actions" style={{ margin: "var(--space-2) 0 0" }}>
                <a className="button small primary" href={`../../view/${heroLink}`}>
                  Open unsigned card
                </a>
              </p>
            </article>
            {hashListedCard && (
              <article className="card-tile card-pos">
                <h3>
                  <span>Hash-listed card</span> <span className="treat treat-pos">Positive · PQ</span>
                </h3>
                <p>
                  {hashListedCard.title} ({num.format(hashListedCard.cardBytes)} B). Looked up in{" "}
                  <code>.well-known/shc2-hashes/{hashListedCard.hashPrefix ?? ""}.json</code>; shows{" "}
                  <em>&quot;Hash-listed by {DEMO_ISSUER}&quot;</em>.
                </p>
                <p className="actions" style={{ margin: "var(--space-2) 0 0" }}>
                  <a className="button small primary" href={`../../view/${hashListedCard.viewerHash}`}>
                    Open hash-listed card
                  </a>
                </p>
              </article>
            )}
            {es384QrCard && (
              <article className="card-tile card-pos">
                <h3>
                  <span>
                    Inline signed QR (<code>ES384</code>)
                  </span>{" "}
                  <span className="treat treat-caut">Offline QR · Classical</span>
                </h3>
                <p>
                  {es384QrCard.title} ({num.format(es384QrCard.cardBytes)} B
                  {es384QrCard.qrL != null ? `, Version ${es384QrCard.qrL}-L` : ""}). Carries an inline 96-byte{" "}
                  <code>ES384</code> (<code>alg_id = 4</code>) signature directly inside one scannable QR code —
                  verified offline via WebCrypto before decode.
                </p>
                <p className="actions" style={{ margin: "var(--space-2) 0 0" }}>
                  <a className="button small primary" href={`../../view/${es384QrCard.viewerHash}`}>
                    Open ES384 signed QR card
                  </a>
                </p>
              </article>
            )}
            {boundLinkedCard && (
              <article className="card-tile card-pos">
                <h3>
                  <span>Summary with linked record</span> <span className="treat treat-pos">Positive · PQ</span>
                </h3>
                <p>
                  Elena Martinez’s offline emergency summary ({num.format(boundLinkedCard.cardBytes)} B) with a linked
                  record that decrypts her full signed chart and proves it matches this QR card.
                </p>
                <p className="actions" style={{ margin: "var(--space-2) 0 0" }}>
                  <a className="button small primary" href={`../../view/${boundLinkedCard.viewerHash}`}>
                    Open linked card
                  </a>
                </p>
              </article>
            )}
            {signedCard && (
              <article className="card-tile card-pos">
                <h3>
                  <span>Signed card (file / inline URL)</span> <span className="treat treat-pos">Positive · PQ</span>
                </h3>
                <p>
                  Oncology IPS carrying an inline 3,309-byte <code>ML-DSA-65</code> signature in an inline{" "}
                  <code>#shc2:/b/</code> URL ({num.format(signedCard.cardBytes)} B). Verifies offline before decode;
                  shows <em>&quot;Signed by {DEMO_ISSUER}&quot;</em>.
                </p>
                <p className="actions" style={{ margin: "var(--space-2) 0 0" }}>
                  <a className="button small primary" href={`../../view/${signedCard.viewerHash}`}>
                    Open signed card
                  </a>
                </p>
              </article>
            )}
            {hashListedLinkCard && (
              <article className="card-tile card-pos">
                <h3>
                  <span>Hash-listed link-only card</span> <span className="treat treat-pos">Positive · PQ</span>
                </h3>
                <p>
                  Contains no clinical data in the QR itself ({num.format(hashListedLinkCard.cardBytes)} B). The
                  issuer’s signed hash list vouches for the linked record URL and decryption key <em>before</em> your
                  browser makes any network request.
                </p>
                <p className="actions" style={{ margin: "var(--space-2) 0 0" }}>
                  <a className="button small primary" href={`../../view/${hashListedLinkCard.viewerHash}`}>
                    Open link-only card
                  </a>
                </p>
              </article>
            )}
          </div>

          <h3>Deliberately broken cards (test loud failures &amp; outright refusals)</h3>
          <div className="card-grid">
            {tamperedSignedHash && (
              <article className="card-tile card-loud">
                <h3>
                  <span>1-bit flipped signed card</span> <span className="treat treat-loud">Loud failure</span>
                </h3>
                <p>
                  Valid 2-byte transport check and intact inner record, with 1 bit flipped inside the inline{" "}
                  <code>ML-DSA-65</code> signature. Triggers the non-dismissible banner:{" "}
                  <em>&quot;Signature does not match. This card may have been altered or forged.&quot;</em>
                </p>
                <p className="actions" style={{ margin: "var(--space-2) 0 0" }}>
                  <a className="button small" href={`../../view/${tamperedSignedHash}`}>
                    Test tampered signature
                  </a>
                </p>
              </article>
            )}
            <article className="card-tile card-loud">
              <h3>
                <span>Card missing from issuer’s hash list</span> <span className="treat treat-loud">Loud failure</span>
              </h3>
              <p>
                Wraps a real <code>{unlistedExt.name}</code> card ({num.format(unlistedHashCard.cardBytes)} B) naming{" "}
                <code>{DEMO_ISSUER}</code> with a salt never published in its hash lists. Triggers the non-dismissible
                banner: <em>&quot;Issuer {DEMO_ISSUER} does not list this card&quot;</em>.
              </p>
              <p className="actions" style={{ margin: "var(--space-2) 0 0" }}>
                <a className="button small" href={`../../view/${unlistedHashCard.viewerHash}`}>
                  Test unlisted card
                </a>
              </p>
            </article>
            <article className="card-tile card-loud">
              <h3>
                <span>Truncated card (bad 2-byte check)</span>{" "}
                <span className="treat treat-loud">Outright refusal</span>
              </h3>
              <p>
                Drops the last 3 digits from a valid QR card. Fails the 2-byte integrity check: the reader refuses
                outright and decodes nothing.
              </p>
              <p className="actions" style={{ margin: "var(--space-2) 0 0" }}>
                <a className="button small" href={`../../view/${truncatedDigitsHash}`}>
                  Test outright refusal
                </a>
              </p>
            </article>
          </div>
        </section>

        <section id="trust-states">
          <h2>Complete reader trust states</h2>
          <p className="prose">
            Per{" "}
            <a href="../../spec/reader/">
              <code>spec/reader.md</code>
            </a>
            , every structurally valid card is still shown to the user — even when signature checks fail — so clinicians
            are never locked out of urgent data, while broken or corrupted bytes are refused outright before this table
            applies. The word <b>&quot;verified&quot;</b> appears in the UI only in positive states where every
            cryptographic and binding check passed; whenever a card is in a <b>Loud</b> state, the reader MUST show a
            non-dismissible alert banner, style the record as untrusted, suppress all positive trust wording, and
            require an explicit warned click before fetching any linked record.
          </p>
          <div className="tablewrap stacks" tabIndex={0} role="region" aria-label="Complete reader trust states table">
            <table>
              <thead>
                <tr>
                  <th className="n">#</th>
                  <th>Situation</th>
                  <th>Shown?</th>
                  <th>Treatment</th>
                  <th>Required label wording</th>
                </tr>
              </thead>
              <tbody>
                {TRUST_STATE_ROWS.map(([n, sit, shown, cls, treat, label]) => (
                  <tr key={n}>
                    <td className="n" data-label="#">
                      {n}
                    </td>
                    <th scope="row">{sit}</th>
                    <td data-label="Shown?">{shown}</td>
                    <td data-label="Treatment">
                      <span className={`treat treat-${cls}`}>{treat}</span>
                    </td>
                    <td data-label="Required label">
                      <code>{label}</code>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>

        <section id="check-order">
          <h2>Fixed check-then-show order &amp; outright refusals</h2>
          <ol className="dense prose">
            <li>
              <b>Transport decode:</b> convert QR digits or <code>shc2:/b/</code> base64url into raw card bytes.
              Malformed text is refused outright.
            </li>
            <li>
              <b>Integrity check &amp; wrapper framing:</b> verify the trailing 2-byte SHA-256 check, dispatch any{" "}
              <code>0x80 0x00</code> authentication wrapper, and parse the inner card body. Bad checks or reserved tags
              are refused outright.
            </li>
            <li>
              <b>Cryptographic &amp; online authentication (before any codec runs):</b> verify hash-list buckets, inline
              signatures (<code>ML-DSA-65</code> post-quantum or <code>ES384</code> classical (not quantum-safe),
              subject to the reader&apos;s <code>allowedAlgs</code> policy), and linked-record{" "}
              <code>binds_sha256</code> commitments. Failures record a loud untrusted state without hiding what the card
              claims.
            </li>
            <li>
              <b>Decoder pin, MKV1 pack integrity &amp; static audit:</b> preload the fixed SHA-256-pinned{" "}
              <code>shc2-merkle-decode.wasm</code> (226 KiB Brotli) verified by <code>auditWasm</code>, fetch only
              missing pure-data <code>MKV1</code> pack objects in parallel, and verify every blob&apos;s SHA-256 via
              WebCrypto. Any violation is refused outright.
            </li>
            <li>
              <b>Persistent Web Worker execution:</b> run <code>shc2_decode</code> inside the isolated zero-import Web
              Worker under host memory, output, and timeout limits — zero per-card custom WASM execution.
            </li>
            <li>
              <b>Display with exact trust label:</b> show the decoded FHIR record strictly under the state determined in
              Step 3, with any derived clinical guidance clearly labeled as derived.
            </li>
          </ol>
          <p className="prose">
            Read more: <a href="../../spec/reader/">Reader behavior spec</a> ·{" "}
            <a href="../../spec/auth/">Issuer auth spec</a> · <a href="../../spec/linked-records/">Linked records spec</a>{" "}
            · <a href="../security/">Security &amp; privacy model</a> · <a href="../../build/issue/">Issuer guide</a>.
          </p>
        </section>
          </div>
        </div>
      </>
    ),
  });

  /* ---- /learn/codecs/ ---- */
  const domainCodecNames: CodecName[] = [
    cycleLog.name as CodecName,
    ...extensions.map((e) => e.name as CodecName),
  ].sort((a, b) => domainCodecRank(a) - domainCodecRank(b));
  const allCodecNames: string[] = [
    ...published.map((c) => c.name),
    ...domainCodecNames,
  ];
  const totalCodecs = allCodecNames.length;
  const domainCount = domainCodecNames.length;
  const compareRows = allCodecNames.map((name) => {
    const isMerkle = name === "shc2-merkle";
    const m = isMerkle ? undefined : loadCodecManifest(name);
    const ms =
      (isMerkle ? measurements.codecs["fhir-generic"]?.samples : measurements.codecs[name as CodecName]?.samples) ??
      [];
    const minCard = ms.length ? Math.min(...ms.map((s) => s.cardBytes)) : 0;
    const maxCard = ms.length ? Math.max(...ms.map((s) => s.cardBytes)) : 0;
    const maxRatio = ms.length ? Math.max(...ms.map((s) => Math.round(s.ratio))) : 0;
    const isRegistered = name === "raw" || isMerkle || m?.addressing === "registered";
    const kind =
      name === "raw"
        ? "Registered (1)"
        : isMerkle
          ? "Registered (3)"
          : "MKV1 pack (SHA-256)";
    const href = isMerkle ? "../../spec/merkle-v1/" : `../../codecs/${name}/`;
    const sizeLabel =
      name === "raw"
        ? "0 B (built-in)"
        : isMerkle
          ? "226 KiB (.br WASM)"
          : m
            ? formatWasmSize(m.wasmBytes)
            : "—";
    return {
      name,
      href,
      kind,
      cls: isRegistered ? "Universal baseline" : "Specialty domain",
      fhirVersion: isMerkle ? "R4–R6" : m?.fhirVersion ?? "4.0.1",
      wasmSize: sizeLabel,
      cardRange: ms.length ? `${num.format(minCard)}–${num.format(maxCard)} B` : "—",
      peakRatio: ms.length ? `${num.format(maxRatio)}×` : "—",
    };
  });

  const codecs = renderStaticPageHtml({
    title: "Engine & data packs: SMART Health Cards Lab",
    description:
      "One fixed 226 KiB Brotli shc2-merkle engine (id 3, Dremel + single-coder PPMD) plus permissionless content-addressed pure-data MKV1 packs across 14 clinical domains.",
    current: "learn",
    root: "../../",
    mainClass: "docpage",
    children: (
      <>
        <nav className="crumbs" aria-label="Breadcrumb">
          <ol>
            <li>
              <a href="../">Learn</a>
            </li>
            <li aria-current="page">Engine &amp; data packs</li>
          </ol>
        </nav>
        <div className="pagehead">
          <p className="eyebrow">Walkthrough</p>
          <h1>Codec vs. Pack vs. Domain</h1>
          <p className="lede">
            SMART Health Cards vNext separates the <b>codec</b> (the fixed wire decoder: built-in <code>raw</code> id{" "}
            <code>1</code>, or the single <b>226 KiB Brotli</b> <code>shc2-merkle</code> engine id <code>3</code>),
            from <b>MKV1 data packs</b> (content-addressed static vocabularies, priors, tables, and profile defaults —
            zero executable code), from <b>clinical domains</b> (the 14 use cases combining FHIR profiles, sample
            records, sender-side thinning, and a domain pack).
          </p>
        </div>

        <section id="two-classes">
          <h2>2 protocol codecs · 15 pure-data MKV1 packs · 14 clinical domains</h2>
          <div className="door-grid">
            <article className="door-card">
              <h3>
                Protocol codecs (<code>raw</code> id 1, <code>shc2-merkle</code> id 3)
              </h3>
              <p>
                Two centrally registered engines cover all payload transport: <code>raw</code> (<code>0x01</code>,
                built-in zero-WASM raw-bytes pass-through for arbitrary binary artifacts or verbatim UTF-8 FHIR JSON)
                and <code>shc2-merkle</code> (<code>0x03</code>, unified ~226 KiB Brotli decoder + ~275 KiB encoder
                handling <em>any</em> FHIR R4–R6 Bundle losslessly — matching or beating legacy{" "}
                <code>fhir-generic</code> out of the box with its A0 universal baseline and 0 domain pack).
              </p>
              <p className="actions">
                <a className="button small" href="../../spec/merkle-v1/">
                  Merkle v1 spec
                </a>{" "}
                <a className="button small" href="../../codecs/fhir-generic/">
                  A0 / fhir-generic baseline
                </a>{" "}
                <a className="button small" href="../../codecs/raw/">
                  Explore raw
                </a>
              </p>
            </article>
            <article className="door-card">
              <h3>Permissionless pure-data MKV1 packs ({domainCount} domains)</h3>
              <p>
                All {domainCount} clinical domains — spanning patient summaries and directives, longitudinal logs and
                physiological waveforms, and specialty passports — publish tiny SHA-256-addressed pure-data{" "}
                <code>MKV1</code> overlays (<b>only 128 KiB combined across all {domainCount} domains</b>!) sharing an{" "}
                <b>8.1 MB atomic CodeSystem base</b> and a <b>345 KiB public-lexicon TextModelObj</b>. Zero custom WASM
                per card, zero central registration, up to {num.format(peakRatio)}× smaller than FHIR JSON.
              </p>
              <p className="actions">
                <a className="button small" href="../../packs/">
                  Explore MKV1 packs
                </a>{" "}
                <a className="button small" href="../../build/codec/">
                  Publish a data pack
                </a>
              </p>
            </article>
          </div>
        </section>

        <section id="why-closed-profiles">
          <h2>Why pure-data MKV1 packs match bespoke codecs — without executable code</h2>
          <div className="prose">
            <p>
              Standard FHIR JSON repeats resource scaffolding, system URIs, reference boilerplate, and code displays on
              every entry. General-purpose compression (DEFLATE or Zstd) removes repeated syntax, but cannot exploit
              clinical domain structure — such as daily menstrual cycle calendars (<code>cycle-log</code>), 360 Hz ECG
              waveform autocorrelation (<code>ecg-strip</code>), or 32-tooth dental arch grids (
              <code>dental-chart</code>).
            </p>
            <p>
              Merkle v1 captures those domain gains inside <b>immutable pure-data objects</b> interpreted by one fixed
              lossless engine, following one rule:{" "}
              <b>make expected clinical content cheap, and keep everything else 100% lossless.</b>
            </p>
            <ul className="dense">
              <li>
                <b>Shared atomic terminologies &amp; public text prior:</b> an 8.1 MB deduplicated pool of versioned
                per-CodeSystem <code>VocabObj</code> blobs (SNOMED CT, LOINC, RxNorm, ICD-10-CM, UCUM, ATC, CVX, MDC)
                and a 345 KiB public-lexicon <code>TextModelObj</code> warm every domain without duplicating megabytes
                of tables.
              </li>
              <li>
                <b>Declarative pure-data views &amp; statistical priors:</b> each domain manifest adds ~3–25 KiB of{" "}
                <code>PriorObj</code>, <code>TableObj</code>, and pure static <code>ViewObj</code> projections (zero
                expression language) backed by lossless <code>structural_diff</code>, so unexpected extensions or
                out-of-profile fields never fail.
              </li>
              <li>
                <b>Optional sender-side <code>prepare()</code> &amp; budget thinning:</b> because the wire engine is
                strictly lossless, reference compaction (<code>resource:N</code>) and clinically ordered QR budget
                fitting (<code>fitToBudget</code> with explicit <code>SUBSETTED</code> tags) run transparently on the
                sender side before encoding.
              </li>
            </ul>
          </div>
        </section>

        <section id="all-codecs">
          <h2>Engine &amp; clinical domain comparison</h2>
          <p className="prose">
            Live numbers generated from <code>registry.json</code>, <code>measurements/merkle-v1.json</code>, and{" "}
            <code>measurements/codecs.json</code>:
          </p>
          <div
            className="tablewrap stacks"
            tabIndex={0}
            role="region"
            aria-label={`Comparison of all ${totalCodecs} registered engines and clinical domains`}
          >
            <table>
              <thead>
                <tr>
                  <th>Engine / Domain</th>
                  <th>Addressing</th>
                  <th>Class</th>
                  <th>FHIR</th>
                  <th className="n">Engine / Overlay</th>
                  <th className="n">Card range</th>
                  <th className="n">Peak FHIR ÷ card</th>
                </tr>
              </thead>
              <tbody>
                {compareRows.map((r) => (
                  <tr key={r.name}>
                    <th scope="row">
                      <a href={r.href}>
                        <code>{r.name}</code>
                      </a>
                    </th>
                    <td data-label="Addressing">{r.kind}</td>
                    <td data-label="Class">{r.cls}</td>
                    <td data-label="FHIR">{r.fhirVersion}</td>
                    <td className="n" data-label="Engine / Overlay">
                      {r.wasmSize}
                    </td>
                    <td className="n" data-label="Card range">
                      {r.cardRange}
                    </td>
                    <td className="n" data-label="Peak FHIR ÷ card">
                      {r.peakRatio}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="actions">
            <a className="button primary" href="../../packs/">
              Open Pack Explorer
            </a>{" "}
            <a className="button" href="../../codecs/">
              Clinical Domain Directory
            </a>{" "}
            <a className="button" href="../../spec/merkle-v1/extending/">
              Authoring MKV1 packs
            </a>{" "}
            <a className="button" href="../../spec/codec-abi/">
              WASM Engine ABI spec
            </a>{" "}
            <a className="button" href="../../spec/codec-kit/">
              Pack Authoring &amp; Inputs
            </a>
          </p>
        </section>
      </>
    ),
  });

  return { index, anatomy, trust, codecs };
}
