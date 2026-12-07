/**
 * evidence-page.ts — builds the visual, data-rich /evidence/ page.
 *
 * Every benchmark figure, compression ratio, decode time, WASM audit result, QR capacity,
 * auth byte overhead, and conformance vector count is computed live from committed repository
 * files (measurements/codecs.json, codecs/*\/codec.json, spec/vectors/*.json,
 * codecs/*\/vectors/*.json, verify/*.wasm, demo-issuer, and site/shared/qrfit.ts).
 */
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import * as zlib from "node:zlib";
import { auditWasm } from "../src/wasm-audit.ts";
import { CHECK_BYTES, parseEnvelope } from "../src/card.ts";
import { cardBytesFromText, toLinkText } from "../src/transport.ts";
import { esc, num, page } from "./layout.ts";
import { REPO } from "./nav.ts";
import { rel, type Doc } from "./docs.ts";
import {
  formatWasmSize,
  type HashAddressedCodecEntry,
  type PublishedCodecEntry,
} from "./codecs-page.ts";
import {
  getMeasuredSamples,
  loadCodecManifest,
  loadMeasurements,
  type FhirGenericSampleRow,
  type MeasuredExtensionCodec,
  type MeasurementSample,
} from "../tools/codec-catalog.ts";
import type { DemoIssuerBundle } from "./demo-issuer.ts";
import type { PersonaRow } from "./home.ts";
import { capacity, modulesFor, versionFor } from "./shared/qrfit.ts";
import { qrVersionText, sampleTitle } from "./shared/terms.ts";

const repo = join(import.meta.dir, "..");

export interface EvidencePageOptions {
  published: PublishedCodecEntry[];
  cycleLog: HashAddressedCodecEntry;
  cycleLogRows: PersonaRow[];
  fhirGenericSamples: FhirGenericSampleRow[];
  extensions: MeasuredExtensionCodec[];
  demo: DemoIssuerBundle;
  docs: Doc[];
  builtPages: string[];
  mlDsaVerifier: { bytes: number; sha256: string; wasm: Uint8Array };
  mlDsaDemoSigner: { bytes: number; sha256: string; wasm: Uint8Array };
  codeSystemConceptCount: number;
  profileCount: number;
  valueSetCount: number;
  profileSuiteCount?: number;
  fontFiles: number;
  fontBytes: number;
}

interface FlagshipSpec {
  codec: string;
  sample: string;
  label: string;
}

const FLAGSHIP_SPECS: FlagshipSpec[] = [
  { codec: "fhir-generic", sample: "childhood-immunizations-2020", label: "Childhood vaccines (born 2020, 42 doses)" },
  { codec: "fhir-generic", sample: "lab-bmp-cbc", label: "BMP & CBC lab panel" },
  { codec: "fhir-generic", sample: "r5-medication-summary", label: "FHIR R5 medication summary" },
  { codec: "ips-full", sample: "us-polypharmacy-ips", label: "US polypharmacy IPS (Elena Martinez)" },
  { codec: "cycle-log", sample: "copper-iud", label: "1-year cycle, BBT & mucus log" },
  { codec: "cycle-log", sample: "power-tracker", label: "Heavy fertility & cycle log" },
  { codec: "bp-smbp", sample: "stage2-90d", label: "90-day Stage 2 home BP log (180 readings)" },
  { codec: "cied-implant", sample: "icd-abandoned-lead-mri-unsafe", label: "ICD with abandoned lead (MRI-unsafe)" },
  { codec: "adi-polst", sample: "dnr-comfort-polst", label: "DNR comfort POLST & 2 healthcare proxies" },
  { codec: "insurance-card", sample: "family-ppo-full", label: "Family PPO insurance card (15 benefits)" },
  { codec: "eye-exam", sample: "poag-glaucoma-3yr", label: "3-year POAG glaucoma exam & glasses Rx" },
  { codec: "oncology-mcode", sample: "nsclc-egfr-targeted", label: "Stage IV NSCLC, 5 biomarkers & targeted tx" },
  { codec: "growth-chart", sample: "full-childhood-0-to-18y", label: "Birth–18 yr pediatric growth curve (30 visits)" },
  { codec: "genetic-pedigree", sample: "lynch-syndrome-4gen", label: "4-generation Lynch syndrome pedigree (22 relatives)" },
  { codec: "ecg-strip", sample: "afib", label: "Atrial fibrillation ECG (10 s, 360 Hz)" },
  { codec: "cgm-agp", sample: "libre-14d", label: "14-day FreeStyle Libre (4,019 readings)" },
  { codec: "dental-chart", sample: "stage3-periodontitis", label: "32-tooth periodontal & dental exam" },
  { codec: "pgx-cpic", sample: "high-risk-multi", label: "14-gene CPIC panel (16 alerts)" },
];

interface FlagshipRow {
  codec: string;
  sample: string;
  label: string;
  fhirBytes: number;
  deflateBytes: number;
  fhirGenericBytes: number | null;
  fhirGenericQrL: number | null;
  cardBytes: number;
  qrL: number | null;
  ratio: number;
  decodeMs: number;
  viewerHref: string;
}

function fmtBytesCompact(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(2)} MB`;
  if (n >= 10_000) return `${(n / 1000).toFixed(1)} KB`;
  return `${num.format(n)} B`;
}

function fmtBytesAxis(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(n % 1_000_000 === 0 ? 0 : 1)} MB`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(n % 1_000 === 0 ? 0 : 1)} KB`;
  return `${n} B`;
}

function median(values: number[]): number {
  if (!values.length) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2;
}

function countConformanceVectors(): { totalVectors: number; totalSuites: number; protocolSuites: number; codecSuites: number } {
  const countFile = (absPath: string): number => {
    const j = JSON.parse(readFileSync(absPath, "utf8")) as Record<string, unknown>;
    if (Array.isArray(j.vectors)) return j.vectors.length;
    if (Array.isArray(j.cases)) return j.cases.length;
    if (Array.isArray(j)) return j.length;
    return 1;
  };

  let totalVectors = 0;
  let protocolSuites = 0;
  let codecSuites = 0;

  const specVecDir = join(repo, "spec/vectors");
  if (existsSync(specVecDir)) {
    for (const f of readdirSync(specVecDir).filter((x: string) => x.endsWith(".json")).sort()) {
      protocolSuites++;
      totalVectors += countFile(join(specVecDir, f));
    }
  }

  const codecsDir = join(repo, "codecs");
  if (existsSync(codecsDir)) {
    for (const c of readdirSync(codecsDir).sort()) {
      const vecDir = join(codecsDir, c, "vectors");
      if (!existsSync(vecDir)) continue;
      for (const f of readdirSync(vecDir).filter((x: string) => x.endsWith(".json")).sort()) {
        codecSuites++;
        totalVectors += countFile(join(vecDir, f));
      }
    }
  }

  return { totalVectors, totalSuites: protocolSuites + codecSuites, protocolSuites, codecSuites };
}

function renderCompressionSvg(rows: FlagshipRow[], cap22: number, cap40: number, codecCount: number): string {
  const W = 820;
  const rowH = 34;
  const yTop = 44;
  const plotX0 = 192;
  const plotX1 = 746;
  const plotW = plotX1 - plotX0;
  const yBottom = yTop + rows.length * rowH;
  const H = yBottom + 48;

  const logMin = Math.log10(45);
  const logMax = Math.log10(3_500_000);
  const xPos = (bytes: number): number => {
    const clamped = Math.max(45, Math.min(3_500_000, bytes));
    return plotX0 + ((Math.log10(clamped) - logMin) / (logMax - logMin)) * plotW;
  };

  const x22 = xPos(cap22);
  const x40 = xPos(cap40);

  const ticks = [100, 1_000, 10_000, 100_000, 1_000_000];
  const gridSvg = ticks
    .map((v) => {
      const x = xPos(v).toFixed(1);
      return `<line x1="${x}" y1="${yTop}" x2="${x}" y2="${yBottom}" stroke="#E4E7EB" stroke-width="1"/>
<text x="${x}" y="${yTop - 12}" text-anchor="middle" fill="#5B6675" font-size="10.5" font-family="JetBrains Mono, monospace">${fmtBytesAxis(v)}</text>`;
    })
    .join("\n");

  const rowsSvg = rows
    .map((r, i) => {
      const yRow = yTop + i * rowH;
      const cy = yRow + rowH / 2;
      const xCard = xPos(r.cardBytes);
      const xDef = xPos(r.deflateBytes);
      const xFhir = xPos(r.fhirBytes);
      const fgMarker =
        r.codec !== "fhir-generic" && r.fhirGenericBytes != null
          ? (() => {
              const xFg = xPos(r.fhirGenericBytes);
              return `\n<polygon points="${xFg.toFixed(1)},${(cy - 5.2).toFixed(1)} ${(xFg + 5).toFixed(1)},${(cy + 4.2).toFixed(1)} ${(xFg - 5).toFixed(1)},${(cy + 4.2).toFixed(1)}" fill="#0A7B64" stroke="#FFFFFF" stroke-width="1.2"/>`;
            })()
          : "";
      const stripe = i % 2 === 1 ? `<rect x="0" y="${yRow}" width="${W}" height="${rowH}" fill="#F8FAFC"/>` : "";

      // Place compact card byte text on the open side so it never collides with DEFLATE or plot left edge.
      const labelOnLeft = xCard - plotX0 >= 56;
      const cardLblX = labelOnLeft ? xCard - 9 : xCard + 9;
      const cardLblAnchor = labelOnLeft ? "end" : "start";

      return `${stripe}
<text x="6" y="${(cy - 2).toFixed(1)}" fill="#1F2933" font-size="11.5" font-weight="700" font-family="Inter, system-ui, sans-serif">${esc(r.codec)}</text>
<text x="6" y="${(cy + 11).toFixed(1)}" fill="#5B6675" font-size="9.5" font-family="JetBrains Mono, monospace">${esc(r.sample)}</text>
<line x1="${xCard.toFixed(1)}" y1="${cy.toFixed(1)}" x2="${xFhir.toFixed(1)}" y2="${cy.toFixed(1)}" stroke="#CBD2D9" stroke-width="2"/>
<rect x="${(xFhir - 4.5).toFixed(1)}" y="${(cy - 4.5).toFixed(1)}" width="9" height="9" rx="1.5" fill="#CBD2D9" stroke="#4B5563" stroke-width="1.5"/>
<polygon points="${xDef.toFixed(1)},${(cy - 5.5).toFixed(1)} ${(xDef + 5.5).toFixed(1)},${cy.toFixed(1)} ${xDef.toFixed(1)},${(cy + 5.5).toFixed(1)} ${(xDef - 5.5).toFixed(1)},${cy.toFixed(1)}" fill="#FFFFFF" stroke="#4B5563" stroke-width="1.75"/>${fgMarker}
<circle cx="${xCard.toFixed(1)}" cy="${cy.toFixed(1)}" r="5.5" fill="#0E6FB8" stroke="#FFFFFF" stroke-width="1.5"/>
<text x="${cardLblX.toFixed(1)}" y="${(cy + 3.5).toFixed(1)}" text-anchor="${cardLblAnchor}" fill="#094D80" font-size="10" font-weight="600" font-family="JetBrains Mono, monospace">${esc(fmtBytesCompact(r.cardBytes))}</text>
<text x="${W - 6}" y="${(cy + 4).toFixed(1)}" text-anchor="end" fill="#1F2933" font-size="11" font-weight="700" font-family="JetBrains Mono, monospace">${num.format(r.ratio)}×</text>`;
    })
    .join("\n");

  return `<svg viewBox="0 0 ${W} ${H}" width="${W}" height="${H}" role="img" aria-label="Log-scale byte comparison across all ${codecCount} codecs showing SHC2 card bytes, fhir-generic (id: 1) baseline bytes, Raw DEFLATE bytes, and FHIR JSON bytes relative to QR Version 22-L and Version 40-L capacities">
<title>Compression benchmark across all ${codecCount} codecs (log10 byte scale)</title>
<rect x="${plotX0}" y="${yTop}" width="${(x22 - plotX0).toFixed(1)}" height="${yBottom - yTop}" fill="#EAF4FC"/>
<rect x="${x22.toFixed(1)}" y="${yTop}" width="${(x40 - x22).toFixed(1)}" height="${yBottom - yTop}" fill="#F3F6FA"/>
${gridSvg}
${rowsSvg}
<line x1="${x22.toFixed(1)}" y1="${yTop - 4}" x2="${x22.toFixed(1)}" y2="${yBottom + 8}" stroke="#0E6FB8" stroke-width="1.5" stroke-dasharray="4 3"/>
<line x1="${x40.toFixed(1)}" y1="${yTop - 4}" x2="${x40.toFixed(1)}" y2="${yBottom + 8}" stroke="#4B5563" stroke-width="1.5" stroke-dasharray="4 3"/>
<line x1="${plotX0}" y1="${yBottom}" x2="${plotX1}" y2="${yBottom}" stroke="#CBD2D9" stroke-width="1"/>
<text x="6" y="${yTop - 12}" fill="#4B5563" font-size="10.5" font-weight="700" font-family="Inter, system-ui, sans-serif">CODEC / SAMPLE</text>
<text x="${W - 6}" y="${yTop - 12}" text-anchor="end" fill="#4B5563" font-size="10.5" font-weight="700" font-family="Inter, system-ui, sans-serif">VS. FHIR</text>
<text x="${(x22 - 4).toFixed(1)}" y="${yBottom + 23}" text-anchor="end" fill="#094D80" font-size="10.5" font-weight="700" font-family="Inter, system-ui, sans-serif">Version 22-L (${num.format(cap22)} B)</text>
<text x="${(x22 - 4).toFixed(1)}" y="${yBottom + 37}" text-anchor="end" fill="#5B6675" font-size="9.5" font-family="Inter, system-ui, sans-serif">Comfortable phone scan ceiling</text>
<text x="${(x40 + 4).toFixed(1)}" y="${yBottom + 23}" text-anchor="start" fill="#1F2933" font-size="10.5" font-weight="700" font-family="Inter, system-ui, sans-serif">Version 40-L (${num.format(cap40)} B)</text>
<text x="${(x40 + 4).toFixed(1)}" y="${yBottom + 37}" text-anchor="start" fill="#5B6675" font-size="9.5" font-family="Inter, system-ui, sans-serif">Maximum QR symbol capacity</text>
</svg>`;
}

interface AuthBudgetData {
  unsignedBytes: number;
  unsignedQrL: number | null;
  hashListedBytes: number;
  hashListedOverhead: number;
  hashListedQrL: number | null;
  secondHashCodec: string | null;
  secondHashBytes: number | null;
  secondHashQrL: number | null;
  es384InnerBytes: number;
  es384InnerQrL: number | null;
  es384TotalBytes: number;
  es384Overhead: number;
  es384SigBytes: number;
  es384QrL: number | null;
  signedInnerBytes: number;
  signedInnerQrL: number | null;
  signedTotalBytes: number;
  signedOverhead: number;
  signedSigBytes: number;
  hybridQrBytes: number;
  hybridQrL: number | null;
  hybridJweBytes: number;
  hybridRemoteTitle: string;
}

function renderAuthBudgetSvg(data: AuthBudgetData, cap22: number, cap40: number): string {
  const W = 780;
  const H = 314;
  const x0 = 196;
  const x1 = 720;
  const trackW = x1 - x0;
  const maxBytes = Math.max(3800, data.signedTotalBytes + 150);
  const scale = (b: number) => (b / maxBytes) * trackW;

  const x22 = x0 + scale(cap22);
  const x40 = x0 + scale(cap40);

  const yTop = 34;
  const rowH = 46;
  const barH = 22;
  const yBottom = yTop + 5 * rowH;

  const wUnsigned = scale(data.unsignedBytes);
  const wHashWrap = Math.max(6, scale(data.hashListedOverhead));
  const wHashInner = scale(data.unsignedBytes);
  const wHybrid = scale(data.hybridQrBytes);
  const wEsInner = scale(data.es384InnerBytes);
  const wEsWrap = Math.max(10, scale(data.es384Overhead));
  const wSigInner = scale(data.signedInnerBytes);
  const wSigWrap = scale(data.signedOverhead);

  const row1Y = yTop + 12;
  const row2Y = yTop + rowH + 12;
  const row3Y = yTop + 2 * rowH + 12;
  const row4Y = yTop + 3 * rowH + 12;
  const row5Y = yTop + 4 * rowH + 12;

  return `<svg viewBox="0 0 ${W} ${H}" width="${W}" height="${H}" role="img" aria-label="Horizontal byte-budget comparison of unsigned, post-quantum hash-listed, summary with bound linked record, classical transitional ES384 inline QR, and post-quantum inline ML-DSA-65 signed cards against QR Version 22-L and Version 40-L limits">
<title>Authentication and linked-record byte budget (post-quantum ML-DSA-65 and classical transitional ES384)</title>
<defs>
  <pattern id="ev-sig-hatch" width="7" height="7" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
    <rect width="7" height="7" fill="#E8F0F8"/>
    <line x1="0" y1="0" x2="0" y2="7" stroke="#094D80" stroke-width="2" stroke-opacity="0.32"/>
  </pattern>
  <pattern id="ev-es384-hatch" width="7" height="7" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
    <rect width="7" height="7" fill="#FFF7E0"/>
    <line x1="0" y1="0" x2="0" y2="7" stroke="#B47B00" stroke-width="2" stroke-opacity="0.4"/>
  </pattern>
</defs>
<rect x="${x0}" y="${yTop}" width="${(x22 - x0).toFixed(1)}" height="${yBottom - yTop}" fill="#EAF4FC"/>
<rect x="${x22.toFixed(1)}" y="${yTop}" width="${(x40 - x22).toFixed(1)}" height="${yBottom - yTop}" fill="#F3F6FA"/>
<line x1="${x22.toFixed(1)}" y1="${yTop - 4}" x2="${x22.toFixed(1)}" y2="${yBottom + 6}" stroke="#0E6FB8" stroke-width="1.5" stroke-dasharray="4 3"/>
<line x1="${x40.toFixed(1)}" y1="${yTop - 4}" x2="${x40.toFixed(1)}" y2="${yBottom + 6}" stroke="#4B5563" stroke-width="1.5" stroke-dasharray="4 3"/>
<text x="6" y="${yTop - 12}" fill="#4B5563" font-size="10.5" font-weight="700" font-family="Inter, system-ui, sans-serif">AUTH / LINK PATTERN</text>
<text x="${x0}" y="${yTop - 12}" fill="#4B5563" font-size="10.5" font-weight="700" font-family="Inter, system-ui, sans-serif">WIRE BYTE SIZE (LINEAR SCALE)</text>

<!-- Row 1: Unsigned -->
<text x="6" y="${row1Y + 9}" fill="#1F2933" font-size="11.5" font-weight="700" font-family="Inter, system-ui, sans-serif">Unsigned card</text>
<text x="6" y="${row1Y + 22}" fill="#5B6675" font-size="9.5" font-family="JetBrains Mono, monospace">+0 B auth · ${CHECK_BYTES} B check</text>
<rect x="${x0}" y="${row1Y}" width="${wUnsigned.toFixed(1)}" height="${barH}" rx="3" fill="#0E6FB8"/>
<text x="${(x0 + wUnsigned + 8).toFixed(1)}" y="${row1Y + 15}" fill="#1F2933" font-size="10.5" font-weight="600" font-family="JetBrains Mono, monospace">${num.format(data.unsignedBytes)} B (${data.unsignedQrL ? qrVersionText(data.unsignedQrL, "L") : "—"})</text>

<!-- Row 2: Hash-Listed PQ -->
<text x="6" y="${row2Y + 9}" fill="#1F2933" font-size="11.5" font-weight="700" font-family="Inter, system-ui, sans-serif">Hash-listed (PQ)</text>
<text x="6" y="${row2Y + 22}" fill="#5B6675" font-size="9.5" font-family="JetBrains Mono, monospace">0x80 0x00 0x01 (+${data.hashListedOverhead} B)</text>
<rect x="${x0}" y="${row2Y}" width="${wHashWrap.toFixed(1)}" height="${barH}" rx="2" fill="#1F2933"/>
<rect x="${(x0 + wHashWrap + 1).toFixed(1)}" y="${row2Y}" width="${wHashInner.toFixed(1)}" height="${barH}" rx="2" fill="#0E6FB8"/>
<text x="${(x0 + wHashWrap + wHashInner + 9).toFixed(1)}" y="${row2Y + 15}" fill="#1F2933" font-size="10.5" font-weight="600" font-family="JetBrains Mono, monospace">${num.format(data.hashListedBytes)} B (${data.hashListedQrL ? qrVersionText(data.hashListedQrL, "L") : "—"} · +1 QR version)</text>

<!-- Row 3: Offline QR + Bound Linked Record -->
<text x="6" y="${row3Y + 9}" fill="#1F2933" font-size="11.5" font-weight="700" font-family="Inter, system-ui, sans-serif">Summary QR + bound link</text>
<text x="6" y="${row3Y + 22}" fill="#5B6675" font-size="9.5" font-family="JetBrains Mono, monospace">bind_kind = 0x01 || sha256</text>
<rect x="${x0}" y="${row3Y}" width="${wHybrid.toFixed(1)}" height="${barH}" rx="3" fill="#0E6FB8"/>
<text x="${(x0 + wHybrid + 8).toFixed(1)}" y="${row3Y + 15}" fill="#1F2933" font-size="10.5" font-weight="600" font-family="JetBrains Mono, monospace">${num.format(data.hybridQrBytes)} B (${data.hybridQrL ? qrVersionText(data.hybridQrL, "L") : "—"}) → ${fmtBytesCompact(data.hybridJweBytes)} ML-DSA-65 JWE</text>

<!-- Row 4: Inline Signed QR (ES384 classical transitional) -->
<text x="6" y="${row4Y + 9}" fill="#1F2933" font-size="11.5" font-weight="700" font-family="Inter, system-ui, sans-serif">Inline QR (ES384)</text>
<text x="6" y="${row4Y + 22}" fill="#6E4900" font-size="9.5" font-family="JetBrains Mono, monospace">alg_id = 4 (+${num.format(data.es384Overhead)} B · classical)</text>
<rect x="${x0}" y="${row4Y}" width="${wEsInner.toFixed(1)}" height="${barH}" rx="2" fill="#0E6FB8"/>
<rect x="${(x0 + wEsInner + 1).toFixed(1)}" y="${row4Y}" width="${wEsWrap.toFixed(1)}" height="${barH}" rx="2" fill="url(#ev-es384-hatch)" stroke="#B47B00" stroke-width="1.2"/>
<text x="${(x0 + wEsInner + wEsWrap + 9).toFixed(1)}" y="${row4Y + 15}" fill="#1F2933" font-size="10.5" font-weight="600" font-family="JetBrains Mono, monospace">${num.format(data.es384TotalBytes)} B (${data.es384QrL ? qrVersionText(data.es384QrL, "L") : "—"} · classical transitional)</text>

<!-- Row 5: Inline Signed ML-DSA-65 (PQ) -->
<text x="6" y="${row5Y + 9}" fill="#1F2933" font-size="11.5" font-weight="700" font-family="Inter, system-ui, sans-serif">Inline link (ML-DSA-65)</text>
<text x="6" y="${row5Y + 22}" fill="#5B6675" font-size="9.5" font-family="JetBrains Mono, monospace">alg_id = 1 (+${num.format(data.signedOverhead)} B · PQ)</text>
<rect x="${x0}" y="${row5Y}" width="${wSigInner.toFixed(1)}" height="${barH}" rx="2" fill="#0E6FB8"/>
<rect x="${(x0 + wSigInner + 1).toFixed(1)}" y="${row5Y}" width="${wSigWrap.toFixed(1)}" height="${barH}" rx="2" fill="url(#ev-sig-hatch)" stroke="#094D80" stroke-width="1.2"/>
<text x="${(x0 + wSigInner + wSigWrap / 2).toFixed(1)}" y="${row5Y + 14.5}" text-anchor="middle" fill="#094D80" font-size="10" font-weight="700" font-family="Inter, system-ui, sans-serif">+${num.format(data.signedOverhead)} B (FIPS 204 ML-DSA-65: ${num.format(data.signedSigBytes)} B sig + header)</text>
<text x="${(x0 + wSigInner + wSigWrap + 8).toFixed(1)}" y="${row5Y + 15}" fill="#1F2933" font-size="10.5" font-weight="700" font-family="JetBrains Mono, monospace">${num.format(data.signedTotalBytes)} B</text>

<line x1="${x0}" y1="${yBottom}" x2="${x1}" y2="${yBottom}" stroke="#CBD2D9" stroke-width="1"/>
<text x="${x22.toFixed(1)}" y="${yBottom + 21}" text-anchor="middle" fill="#094D80" font-size="10" font-weight="700" font-family="Inter, system-ui, sans-serif">Version 22-L (${num.format(cap22)} B)</text>
<text x="${x40.toFixed(1)}" y="${yBottom + 21}" text-anchor="middle" fill="#1F2933" font-size="10" font-weight="700" font-family="Inter, system-ui, sans-serif">Version 40-L (${num.format(cap40)} B)</text>
<text x="${x1}" y="${yBottom + 38}" text-anchor="end" fill="#5B6675" font-size="9.5" font-family="Inter, system-ui, sans-serif">ES384 (alg_id = 4) fits offline in QR today (classical transitional); ML-DSA-65 (alg_id = 1) travels in shc2:/b/ links or linked records.</text>
</svg>`;
}

const RESEARCH_SUMMARIES: Record<string, { highlights: string[] }> = {
  "scan-density.md": {
    highlights: [
      "15,261 synthetic camera frames evaluated across Play-services ML Kit, bundled ML Kit 17.3.0, ZXing 3.5.3, and zbar 0.23.95 with 0 misdecodes.",
      "Comfortable phone-to-phone ceiling: Version 20–22 at Error Correction Level L; stretch range up to Version 27–30 at 1920×1080.",
      "At equal payload bytes, Level M required as many or more camera pixels than Level L in every tested comparison.",
    ],
  },
  "qr-interop-and-prior-art.md": {
    highlights: [
      "Audits iOS AVFoundation/Vision, Android ML Kit, Web BarcodeDetector, ZXing, and zbar: arbitrary binary in QR byte mode breaks text-oriented paths, while numeric digits pass byte-identical everywhere at 98.8% density.",
      "Surveys prior credentials (Aadhaar, SHC 1.x, EU DCC, ICAO VDS, Swiss QR-bill), self-decoding Wasm systems (F3, AnyBlox, IPLD), and hash-anchored verification (W3C VC Forgery Defense, EU DCC revocation, HIBP).",
    ],
  },
  "adversarial-histories-prompt.md": {
    highlights: [
      "Structured methodology for generating plausible and adversarial longitudinal health-tracking histories to stress-test clinical expressiveness and entropy-coding predictions.",
      "Targets life-stage diversity, irregular logging bursts, custom vocabularies, timezone shifts, and high-entropy worst cases.",
    ],
  },
};

export async function evidencePage(opts: EvidencePageOptions): Promise<string> {
  const {
    published,
    cycleLog,
    cycleLogRows,
    fhirGenericSamples,
    extensions,
    demo,
    docs,
    builtPages,
    mlDsaVerifier,
    mlDsaDemoSigner,
    codeSystemConceptCount,
    profileCount,
    valueSetCount,
    profileSuiteCount = 14,
    fontFiles,
    fontBytes,
  } = opts;

  const measurements = loadMeasurements();
  const allCodecNames = [...published.map((c) => c.name), cycleLog.name, ...extensions.map((e) => e.name)];

  /* ---- Live viewer link lookup for every codec sample ---- */
  const viewerHrefFor = (codec: string, sampleName: string): string => {
    if (codec === "cycle-log") return `../view/#sample=${encodeURIComponent(sampleName)}`;
    if (codec === "fhir-generic") {
      const s = fhirGenericSamples.find((x) => x.name === sampleName);
      if (s) return `../view/${s.linkHash}`;
    }
    const ext = extensions.find((e) => e.name === codec);
    const s = ext?.samples.find((x) => x.name === sampleName);
    if (s) return `../view/${toLinkText(s.cardRaw, "#")}`;
    return `../codecs/${codec}/`;
  };

  /* ---- Headline KPIs (100% live from committed data) ---- */
  const allSamples: { codec: string; sample: MeasurementSample }[] = [];
  for (const name of allCodecNames) {
    for (const s of getMeasuredSamples(measurements, name)) {
      allSamples.push({ codec: name, sample: s });
    }
  }

  let peakSample = allSamples[0]!;
  let peakRatio = 0;
  for (const entry of allSamples) {
    const r = Math.round(entry.sample.fhirBytes / entry.sample.cardBytes);
    if (r > peakRatio) {
      peakRatio = r;
      peakSample = entry;
    }
  }

  const allDecodeTimes = allSamples.map((e) => e.sample.decodeMs);
  const medianDecodeMs = median(allDecodeTimes);
  const minDecodeMs = Math.min(...allDecodeTimes);
  const maxDecodeMs = Math.max(...allDecodeTimes);

  const vectors = countConformanceVectors();

  /* ---- Live WASM Sandbox Audit for all codecs + ml-dsa-65.wasm ---- */
  interface SandboxRow {
    moduleLabel: string;
    href: string;
    addressing: string;
    wasmBytes: number;
    brotliBytes: number;
    maxMemoryPages: number;
    imports: number;
    violations: number;
    abi: string;
    canonical: string;
    sha256: string;
  }

  const sandboxRows: SandboxRow[] = [];
  for (const name of allCodecNames) {
    const manifest = loadCodecManifest(name);
    if (!manifest) throw new Error(`Missing codecs/${name}/codec.json`);
    const wasm = new Uint8Array(readFileSync(join(repo, manifest.module)));
    const compiled = await WebAssembly.compile(wasm);
    const imports = WebAssembly.Module.imports(compiled).length;
    const audit = auditWasm(wasm, { mode: "codec" });
    const abi = typeof manifest.shcInfo?.abi === "string" ? manifest.shcInfo.abi : "0.2";
    sandboxRows.push({
      moduleLabel: name,
      href: `../codecs/${esc(name)}/`,
      addressing: manifest.addressing === "registered" ? `Registry ID ${manifest.id}` : "0x00 || sha256",
      wasmBytes: wasm.length,
      brotliBytes: manifest.brotliBytes,
      maxMemoryPages: audit.memoryMaxPages ?? manifest.declaredMaxMemoryPages ?? 0,
      imports,
      violations: audit.violations.length,
      abi: `CODEC-ABI ${abi}`,
      canonical: manifest.canonical ? "Canonical" : "Universal",
      sha256: manifest.sha256,
    });
  }

  const verifierCompiled = await WebAssembly.compile(mlDsaVerifier.wasm);
  const verifierImports = WebAssembly.Module.imports(verifierCompiled).length;
  const verifierAudit = auditWasm(mlDsaVerifier.wasm, { mode: "verifier" });
  const verifierBrotli = zlib.brotliCompressSync(mlDsaVerifier.wasm, {
    params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 11 },
  }).length;
  sandboxRows.push({
    moduleLabel: "ml-dsa-65.wasm",
    href: "../verify/ml-dsa-65.wasm",
    addressing: "Policy-pinned",
    wasmBytes: mlDsaVerifier.bytes,
    brotliBytes: verifierBrotli,
    maxMemoryPages: verifierAudit.memoryMaxPages ?? 128,
    imports: verifierImports,
    violations: verifierAudit.violations.length,
    abi: "VERIFY-ABI 0.1",
    canonical: "Deterministic",
    sha256: mlDsaVerifier.sha256,
  });

  const totalImports = sandboxRows.reduce((a, r) => a + r.imports, 0);
  const totalViolations = sandboxRows.reduce((a, r) => a + r.violations, 0);

  const signerBrotli = zlib.brotliCompressSync(mlDsaDemoSigner.wasm, {
    params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 11 },
  }).length;
  const signerCompiled = await WebAssembly.compile(mlDsaDemoSigner.wasm);
  const signerImports = WebAssembly.Module.imports(signerCompiled).length;

  /* ---- Section 1: Compression Benchmark (Flagship rows across all codecs) ---- */
  const cap16 = capacity(16, "viewer");
  const cap22 = capacity(22, "viewer");
  const cap30 = capacity(30, "viewer");
  const cap35 = capacity(35, "viewer");
  const cap40 = capacity(40, "viewer");

  const flagshipRows: FlagshipRow[] = FLAGSHIP_SPECS.map((spec) => {
    const sample = getMeasuredSamples(measurements, spec.codec).find((s) => s.name === spec.sample);
    if (!sample) throw new Error(`Missing flagship sample ${spec.codec}/${spec.sample} in measurements/codecs.json`);
    const deflateBytes = "deflateBytes" in sample ? sample.deflateBytes : sample.rawDeflateBytes;
    const isGeneric = spec.codec === "fhir-generic";
    return {
      codec: spec.codec,
      sample: spec.sample,
      label: spec.label,
      fhirBytes: sample.fhirBytes,
      deflateBytes,
      fhirGenericBytes: isGeneric || !("fhirGenericBytes" in sample) ? null : sample.fhirGenericBytes,
      fhirGenericQrL: isGeneric || !("fhirGenericQrL" in sample) ? null : sample.fhirGenericQrL,
      cardBytes: sample.cardBytes,
      qrL: sample.qrL,
      ratio: Math.round(sample.fhirBytes / sample.cardBytes),
      decodeMs: sample.decodeMs,
      viewerHref: viewerHrefFor(spec.codec, spec.sample),
    };
  });

  // Compute live takeaway ranges for fhir-generic (excluding link-only 0-entry sample) and domain codecs.
  const fgBundleRatios = (measurements.codecs["fhir-generic"]?.samples ?? [])
    .filter((s) => s.entries > 0 && s.rawDeflateBytes > 0)
    .map((s) => s.rawDeflateBytes / s.cardBytes);
  const fgMinVsDeflate = Math.min(...fgBundleRatios).toFixed(1);
  const fgMaxVsDeflate = Math.max(...fgBundleRatios).toFixed(1);

  const domainVsDeflate = allSamples
    .filter((e) => e.codec !== "fhir-generic" && e.sample.entries > 0 && "deflateBytes" in e.sample && e.sample.deflateBytes > 0)
    .map((e) => ("deflateBytes" in e.sample ? e.sample.deflateBytes : 0) / e.sample.cardBytes);
  const domMinVsDeflate = Math.min(...domainVsDeflate).toFixed(1);
  const domMaxVsDeflate = Math.round(Math.max(...domainVsDeflate));

  const domainVsFg = allSamples
    .filter(
      (e) => e.codec !== "fhir-generic" && e.sample.entries > 0 && "fhirGenericBytes" in e.sample && e.sample.fhirGenericBytes > 0,
    )
    .map((e) => ("fhirGenericBytes" in e.sample ? e.sample.fhirGenericBytes : 0) / e.sample.cardBytes);
  const domMinVsFg = domainVsFg.length ? Math.min(...domainVsFg).toFixed(1) : null;
  const domMaxVsFg = domainVsFg.length ? Math.round(Math.max(...domainVsFg)) : null;

  const fmtWinRatio = (baselineBytes: number | null, cardBytes: number): string => {
    if (baselineBytes == null || cardBytes <= 0) return "—";
    const win = baselineBytes / cardBytes;
    return win >= 10 ? `${num.format(Math.round(win))}×` : `${win.toFixed(1)}×`;
  };

  const flagshipTableRows = flagshipRows
    .map((r) => {
      const fgCell =
        r.fhirGenericBytes != null
          ? `${fmtBytesCompact(r.fhirGenericBytes)}<span class="note" style="display:block">${r.fhirGenericQrL ? esc(qrVersionText(r.fhirGenericQrL, "L")) : "over Version 40-L"}</span>`
          : "—";
      const winVsFg = fmtWinRatio(r.fhirGenericBytes, r.cardBytes);
      return `<tr>
<th scope="row"><a href="../codecs/${esc(r.codec)}/"><code>${esc(r.codec)}</code></a></th>
<td data-label="Sample"><code>${esc(r.sample)}</code><span class="note" style="display:block">${esc(r.label)}</span></td>
<td class="n" data-label="FHIR JSON">${fmtBytesCompact(r.fhirBytes)}</td>
<td class="n" data-label="Raw DEFLATE">${fmtBytesCompact(r.deflateBytes)}</td>
<td class="n" data-label="fhir-generic (id: 1)">${fgCell}</td>
<td class="n" data-label="SHC2 Card"><strong>${num.format(r.cardBytes)} B</strong><span class="note" style="display:block">${r.qrL ? esc(qrVersionText(r.qrL, "L")) : "—"}</span></td>
<td class="n" data-label="Win vs. id: 1">${winVsFg === "—" ? "—" : `<strong>${winVsFg}</strong>`}</td>
<td class="n" data-label="vs. FHIR"><strong>${num.format(r.ratio)}×</strong></td>
<td class="n" data-label="Decode">${r.decodeMs.toFixed(1)} ms</td>
<td class="n" data-label="Viewer"><a href="${r.viewerHref}">Open →</a></td>
</tr>`;
    })
    .join("\n");

  /* ---- Section 2: Post-Quantum Auth & Linked-Record Byte Budget (live from demo.cards) ---- */
  const findDemoCard = (id: string) => {
    const c = demo.cards.find((x) => x.id === id);
    if (!c) throw new Error(`Missing demo card ${id}`);
    return c;
  };

  const ipsHashCard = findDemoCard("ips-mode-e-hash-bucket");
  const ipsHashRaw = cardBytesFromText(ipsHashCard.viewerHash);
  const ipsHashEnv = parseEnvelope(ipsHashRaw);
  const ipsUnsignedBytes = ipsHashEnv.inner.rawBody.length + CHECK_BYTES;
  const ipsUnsignedQrL = versionFor(ipsUnsignedBytes, "viewer");
  const hashListedOverhead = ipsHashRaw.length - ipsUnsignedBytes;

  const secondHashCard = demo.cards.find((x) => x.kind === "hash-listed" && x.id !== "ips-mode-e-hash-bucket") ?? null;

  const es384Card = demo.cards.find((x) => x.id === "childhood-vaccines-es384");
  const es384Raw = es384Card ? cardBytesFromText(es384Card.viewerHash) : null;
  const es384Env = es384Raw ? parseEnvelope(es384Raw) : null;
  const es384InnerBytes = es384Env
    ? es384Env.inner.rawBody.length + CHECK_BYTES
    : (fhirGenericSamples.find((s) => s.name === "childhood-immunizations-2020")?.zstdDefaultCardBytes ?? 934);
  const es384InnerQrL = versionFor(es384InnerBytes, "viewer");
  const es384TotalBytes = es384Card?.cardBytes ?? es384InnerBytes + 134;
  const es384Overhead = es384TotalBytes - es384InnerBytes;
  const es384SigBytes = es384Env?.auth.kind === "inline-sig" ? es384Env.auth.sig.length : 96;
  const es384QrL = es384Card?.qrL ?? versionFor(es384TotalBytes, "viewer");

  const signedCard = findDemoCard("ips-mode-d-inline-mldsa");
  const signedRaw = cardBytesFromText(signedCard.viewerHash);
  const signedEnv = parseEnvelope(signedRaw);
  const signedInnerBytes = signedEnv.inner.rawBody.length + CHECK_BYTES;
  const signedInnerQrL = versionFor(signedInnerBytes, "viewer");
  const signedOverhead = signedRaw.length - signedInnerBytes;
  const signedSigBytes = signedEnv.auth.kind === "inline-sig" ? signedEnv.auth.sig.length : 3309;

  const hybridIpsCard = findDemoCard("ips-hybrid-full");
  const hybridIpsJwe = demo.files.find((f) => f.path === hybridIpsCard.shlPath);
  const hybridIpsTarget = demo.shlTargets.find((t) => t.id === "ips-polypharmacy-full");

  const authBudget: AuthBudgetData = {
    unsignedBytes: ipsUnsignedBytes,
    unsignedQrL: ipsUnsignedQrL,
    hashListedBytes: ipsHashCard.cardBytes,
    hashListedOverhead,
    hashListedQrL: ipsHashCard.qrL,
    secondHashCodec: secondHashCard?.codecName ?? null,
    secondHashBytes: secondHashCard?.cardBytes ?? null,
    secondHashQrL: secondHashCard?.qrL ?? null,
    es384InnerBytes,
    es384InnerQrL,
    es384TotalBytes,
    es384Overhead,
    es384SigBytes,
    es384QrL,
    signedInnerBytes,
    signedInnerQrL,
    signedTotalBytes: signedCard.cardBytes,
    signedOverhead,
    signedSigBytes,
    hybridQrBytes: hybridIpsCard.cardBytes,
    hybridQrL: hybridIpsCard.qrL,
    hybridJweBytes: hybridIpsJwe?.content.length ?? 0,
    hybridRemoteTitle: (hybridIpsTarget?.title ?? "Full Longitudinal EHR IPS").replace(/\bV(\d+)-([LMQH])\b/g, "Version $1-$2"),
  };

  /* ---- Section 5: Full Per-Codec Summary & Per-Codec Sample Disclosures ---- */
  const codecSummaryRows = allCodecNames
    .map((name) => {
      const m = loadCodecManifest(name);
      const samples = getMeasuredSamples(measurements, name);
      const minCard = samples.length ? Math.min(...samples.map((s) => s.cardBytes)) : 0;
      const maxCard = samples.length ? Math.max(...samples.map((s) => s.cardBytes)) : 0;
      const qrLs = samples.map((s) => s.qrL).filter((v): v is number => v != null);
      const qrRange = !qrLs.length
        ? "—"
        : Math.min(...qrLs) === Math.max(...qrLs)
          ? qrVersionText(Math.min(...qrLs), "L")
          : `Version ${Math.min(...qrLs)}–${Math.max(...qrLs)} (L)`;
      const maxRatio = samples.length ? Math.max(...samples.map((s) => Math.round(s.fhirBytes / s.cardBytes))) : 0;
      const medMs = samples.length ? `${median(samples.map((s) => s.decodeMs)).toFixed(1)} ms` : "—";
      return `<tr>
<th scope="row"><a href="../codecs/${esc(name)}/"><code>${esc(name)}</code></a></th>
<td class="n" data-label="WASM">${m ? formatWasmSize(m.wasmBytes) : "—"}</td>
<td class="n" data-label="Brotli">${m ? formatWasmSize(m.brotliBytes) : "—"}</td>
<td class="n" data-label="Samples">${samples.length}</td>
<td class="n" data-label="Card range">${num.format(minCard)}–${num.format(maxCard)} B</td>
<td class="n" data-label="QR L range">${esc(qrRange)}</td>
<td class="n" data-label="Peak FHIR ÷ card">${num.format(maxRatio)}×</td>
<td class="n" data-label="Median decode">${medMs}</td>
</tr>`;
    })
    .join("\n");

  const perCodecDisclosures = allCodecNames
    .map((name) => {
      const samples = getMeasuredSamples(measurements, name);
      const minCard = samples.length ? Math.min(...samples.map((s) => s.cardBytes)) : 0;
      const maxCard = samples.length ? Math.max(...samples.map((s) => s.cardBytes)) : 0;
      const maxRatio = samples.length ? Math.max(...samples.map((s) => Math.round(s.fhirBytes / s.cardBytes))) : 0;

      const isGeneric = name === "fhir-generic";
      const rowsHtml = samples
        .map((s) => {
          const defBytes = "deflateBytes" in s ? s.deflateBytes : s.rawDeflateBytes;
          const rawTitle =
            "title" in s && s.title ? (name === "cycle-log" ? sampleTitle(s.title) : s.title) : "";
          const cleanTitle = rawTitle.replace(/\bV(\d+)-([LMQH])\b/g, "Version $1-$2");
          const ratio = Math.round(s.fhirBytes / s.cardBytes);
          const fgBaselineCells = isGeneric
            ? ""
            : (() => {
                const fgBytes = "fhirGenericBytes" in s ? s.fhirGenericBytes : null;
                const fgQrL = "fhirGenericQrL" in s ? s.fhirGenericQrL : null;
                const fgCell =
                  fgBytes != null
                    ? `${fmtBytesCompact(fgBytes)}<span class="note" style="display:block">${fgQrL ? esc(qrVersionText(fgQrL, "L")) : "over Version 40-L"}</span>`
                    : "—";
                const win = fmtWinRatio(fgBytes, s.cardBytes);
                return `<td class="n" data-label="fhir-generic (id: 1)">${fgCell}</td><td class="n" data-label="Win vs. id: 1">${win === "—" ? "—" : `<strong>${win}</strong>`}</td>`;
              })();
          return `<tr>
<th scope="row"><a href="${viewerHrefFor(name, s.name)}"><code>${esc(s.name)}</code></a>${cleanTitle ? `<span class="note" style="display:block;font-weight:400">${esc(cleanTitle)}</span>` : ""}</th>
<td class="n" data-label="Card">${num.format(s.cardBytes)} B</td>
<td class="n" data-label="QR L">${s.qrL ? esc(qrVersionText(s.qrL, "L")) : "—"}</td>
${fgBaselineCells}
<td class="n" data-label="FHIR JSON">${fmtBytesCompact(s.fhirBytes)}</td>
<td class="n" data-label="Raw DEFLATE">${defBytes ? fmtBytesCompact(defBytes) : "—"}</td>
<td class="n" data-label="FHIR ÷ card">${num.format(ratio)}×</td>
<td class="n" data-label="Decode">${s.decodeMs.toFixed(1)} ms</td>
</tr>`;
        })
        .join("\n");

      return `<details>
<summary><code>${esc(name)}</code> — ${samples.length} samples (${num.format(minCard)}–${num.format(maxCard)} B · peak ${num.format(maxRatio)}×)</summary>
<p class="note" style="margin-bottom:var(--space-2)">Full wire format, FHIR mapping, and downloadable files: <a href="../codecs/${esc(name)}/"><code>/codecs/${esc(name)}/</code></a></p>
<div class="tablewrap stacks" tabindex="0" role="region" aria-label="${esc(`${name} measured samples`)}">
<table>
<thead><tr><th>Sample</th><th class="n">Card</th><th class="n">QR L</th>${isGeneric ? "" : `<th class="n">fhir-generic (id: 1)</th><th class="n">Win vs. id: 1</th>`}<th class="n">FHIR JSON</th><th class="n">Raw DEFLATE</th><th class="n">FHIR ÷ card</th><th class="n">Decode</th></tr></thead>
<tbody>${rowsHtml}</tbody>
</table>
</div>
</details>`;
    })
    .join("\n");

  /* ---- Dated Research Notes Cards ---- */
  const researchCards = docs
    .filter((d) => d.group === "research")
    .map((d) => {
      const fileName = d.src.split("/").pop() ?? "";
      const info = RESEARCH_SUMMARIES[fileName];
      const href = rel("evidence/", d.out);
      const bullets = info
        ? `<ul>${info.highlights.map((h) => `<li>${esc(h)}</li>`).join("")}</ul>`
        : `<p>${esc(d.line)}</p>`;
      return `<article class="ev-research-card">
<div>${d.standing ? `<span class="tag">${esc(d.standing)}</span>` : ""}</div>
<h3><a href="${href}">${esc(d.label)}</a></h3>
${bullets}
<p class="actions"><a class="button small" href="${href}">Read full note →</a></p>
</article>`;
    })
    .join("\n");

  /* ---- Machine-Readable Artifacts & Generated Sitemap ---- */
  const artifacts: { label: string; href: string; note: string }[] = [
    { label: "llms.txt", href: "../llms.txt", note: "Concise coding-agent integration guide generated from spec & codec.json" },
    { label: "llms-full.txt", href: "../llms-full.txt", note: "Full bundled protocol specifications, authoring guides, explanations, and cycle-log model.d.ts" },
    { label: "registry.json", href: "../registry.json", note: `Pinned codec registry (${published.length} registered baseline codec)` },
    ...published.map((c) => ({
      label: c.module,
      href: `../${c.module}`,
      note: `${c.name} WASM (${num.format(c.bytes)} B, SHA-256 ${c.sha256.slice(0, 12)}…)`,
    })),
    {
      label: cycleLog.moduleBySha256,
      href: `../${cycleLog.moduleBySha256}`,
      note: `${cycleLog.name} hash-addressed WASM (${num.format(cycleLog.bytes)} B)`,
    },
    ...extensions.map((e) => ({
      label: e.moduleBySha256,
      href: `../${e.moduleBySha256}`,
      note: `${e.name} hash-addressed WASM (${num.format(e.wasmBytes)} B)`,
    })),
    {
      label: "verify/ml-dsa-65.wasm",
      href: "../verify/ml-dsa-65.wasm",
      note: `Policy-pinned ML-DSA-65 verifier (${num.format(mlDsaVerifier.bytes)} B, SHA-256 ${mlDsaVerifier.sha256.slice(0, 12)}…)`,
    },
    {
      label: "verify/ml-dsa-65-demo-signer.wasm",
      href: "../verify/ml-dsa-65-demo-signer.wasm",
      note: `Browser ML-DSA-65 demo signer for Compose (${num.format(mlDsaDemoSigner.bytes)} B, SHA-256 ${mlDsaDemoSigner.sha256.slice(0, 12)}…)`,
    },
    {
      label: ".well-known/jwks.json",
      href: "../.well-known/jwks.json",
      note: `Demo issuer mixed JWKS: ML-DSA-65 AKP (kid ${demo.kid}) + ES384 EC P-384 key`,
    },
    {
      label: "CodeSystem/cycle-log.json",
      href: "../CodeSystem/cycle-log.json",
      note: `cycle-log FHIR CodeSystem (${codeSystemConceptCount} concepts)`,
    },
    {
      label: "codecs/cycle-log/profiles/profiles.json",
      href: "../codecs/cycle-log/profiles/profiles.json",
      note: `cycle-log FSH closed profiles (${profileCount} StructureDefinitions & ${valueSetCount} ValueSets)`,
    },
    {
      label: "profiles/",
      href: "../profiles/",
      note: `All ${profileSuiteCount} closed FHIR R4 profile suites (StructureDefinitions, ValueSets & FSH sources)`,
    },
    { label: "lib/shc2.js", href: "../lib/shc2.js", note: "Browser / Node / Bun helper ES module" },
  ];

  const sandboxTableRows = sandboxRows
    .map(
      (r) => `<tr>
<th scope="row"><a href="${r.href}"><code>${esc(r.moduleLabel)}</code></a></th>
<td data-label="Addressing"><code>${esc(r.addressing)}</code></td>
<td class="n" data-label="WASM">${formatWasmSize(r.wasmBytes)}</td>
<td class="n" data-label="Brotli">${formatWasmSize(r.brotliBytes)}</td>
<td class="n" data-label="Max Memory">${Math.round((r.maxMemoryPages * 64) / 1024)} MiB <span class="note">(${num.format(r.maxMemoryPages)} pg)</span></td>
<td class="n" data-label="Imports">${r.imports}</td>
<td class="n" data-label="Audit Violations">${r.violations}</td>
<td data-label="ABI"><code>${esc(r.abi)}</code></td>
<td data-label="Canonical">${esc(r.canonical)}</td>
<td data-label="SHA-256"><code>${esc(r.sha256.slice(0, 12))}…</code></td>
</tr>`,
    )
    .join("\n");

  const body = `<div class="pagehead">
<p class="eyebrow">SMART Health Cards Lab · Evidence &amp; Benchmarks</p>
<h1>Evidence</h1>
<p class="lede">Compression benchmarks across all ${allCodecNames.length} codecs, post-quantum authentication byte budgets, camera scan-density measurements, static WebAssembly sandbox audits, and conformance counts — every figure computed live from committed data.</p>
<nav class="ev-jump" aria-label="Evidence sections">
<a href="#compression">Compression</a>
<a href="#auth-budget">Auth byte budget</a>
<a href="#scan-density">Scan density</a>
<a href="#sandbox">WASM audit</a>
<a href="#samples">All ${allSamples.length} samples</a>
<a href="#research">Research notes</a>
<a href="#sitemap">Sitemap &amp; artifacts</a>
</nav>
</div>

<div class="ev-kpis" role="region" aria-label="Headline benchmark metrics">
<div class="ev-kpi">
<span class="ev-kpi-label">Peak FHIR compression</span>
<span class="ev-kpi-value">${num.format(peakRatio)}×</span>
<span class="ev-kpi-sub"><code>${esc(peakSample.codec)}</code> · <code>${esc(peakSample.sample.name)}</code> (${fmtBytesCompact(peakSample.sample.fhirBytes)} → ${num.format(peakSample.sample.cardBytes)} B)</span>
</div>
<div class="ev-kpi">
<span class="ev-kpi-label">Median decode time</span>
<span class="ev-kpi-value">${medianDecodeMs.toFixed(1)} ms</span>
<span class="ev-kpi-sub">Pure WebAssembly across ${allSamples.length} samples (${minDecodeMs.toFixed(1)}–${maxDecodeMs.toFixed(1)} ms)</span>
</div>
<div class="ev-kpi">
<span class="ev-kpi-label">Pure WASM sandbox</span>
<span class="ev-kpi-value">${allCodecNames.length} + 1</span>
<span class="ev-kpi-sub">${allCodecNames.length} codecs + 1 verifier · ${totalImports} host imports · 0 floats · ${totalViolations} <code>auditWasm</code> violations</span>
</div>
<div class="ev-kpi">
<span class="ev-kpi-label">Checked conformance</span>
<span class="ev-kpi-value">${num.format(vectors.totalVectors)} vectors</span>
<span class="ev-kpi-sub">${vectors.totalSuites} suites (${vectors.protocolSuites} protocol + ${vectors.codecSuites} codec) · verified by <code>bun run docs:check</code></span>
</div>
</div>

<section id="compression">
<h2>Compression benchmark: FHIR JSON → Raw DEFLATE → <code>fhir-generic</code> (<code>id: 1</code>) → Domain Codec</h2>
<p class="prose">Representative samples across all ${allCodecNames.length} codecs comparing minified FHIR JSON, raw DEFLATE level 9 (the baseline compression style used by SMART Health Cards 1.x), the universal <code>fhir-generic</code> (<code>id: 1</code>) baseline, and each hash-addressed domain codec (full framed SHC2 card including codec reference, payload, and ${CHECK_BYTES}-byte SHA-256 check). Every QR version shown uses the full viewer link at Error Correction Level L.</p>

<figure class="ev-chart">
<figcaption>Byte sizes on a shared logarithmic scale (<code>100 B</code> to <code>1 MB</code>). The shaded bands mark single-QR viewer-link capacity at Error Correction Level L: Version 22-L (${num.format(cap22)} B) and Version 40-L (${num.format(cap40)} B).</figcaption>
<p class="ev-legend" aria-hidden="true">
<span class="ev-legend-item"><i class="ev-dot"></i>SHC2 Card</span>
<span class="ev-legend-item"><svg width="11" height="10" viewBox="0 0 11 10" aria-hidden="true"><polygon points="5.5,1 10.5,9.2 0.5,9.2" fill="#0A7B64" stroke="#FFFFFF" stroke-width="1.2"/></svg>fhir-generic (id: 1)</span>
<span class="ev-legend-item"><i class="ev-diamond"></i>Raw DEFLATE (level 9)</span>
<span class="ev-legend-item"><i class="ev-square"></i>FHIR JSON</span>
<span class="ev-legend-item"><i class="ev-swatch ev-swatch-22"></i>≤ Version 22-L</span>
<span class="ev-legend-item"><i class="ev-swatch ev-swatch-40"></i>Version 23–40 (L) · stretch / full-page print</span>
</p>
${renderCompressionSvg(flagshipRows, cap22, cap40, allCodecNames.length)}
</figure>

<div class="tablewrap stacks" tabindex="0" role="region" aria-label="Flagship cross-codec compression benchmark">
<table>
<thead><tr><th>Codec</th><th>Sample</th><th class="n">FHIR JSON</th><th class="n">Raw DEFLATE</th><th class="n"><code>fhir-generic</code> (<code>id: 1</code>)</th><th class="n">SHC2 Card</th><th class="n">Win vs. <code>id: 1</code></th><th class="n">vs. FHIR</th><th class="n">Decode</th><th class="n">Viewer</th></tr></thead>
<tbody>${flagshipTableRows}</tbody>
</table>
</div>

<div class="notice ev-takeaways">
<p><strong>Key takeaways</strong></p>
<ul>
<li><code>fhir-generic</code> (registry <code>id: 1</code>, Zstd + 112 KiB FHIR dictionary + <code>resource:N</code> rewriting) shrinks arbitrary FHIR R4–R6 Bundles <strong>${fgMinVsDeflate}–${fgMaxVsDeflate}× smaller than raw DEFLATE</strong> with zero schema coupling — <a href="../build/codec/making-a-codec/">benchmark here first</a> before writing a custom codec.</li>
<li>Hash-addressed domain codecs (<code>0x00 || sha256</code>) go <strong>${domMinVsDeflate}–${num.format(domMaxVsDeflate)}× smaller than raw DEFLATE</strong>${domMinVsFg && domMaxVsFg ? ` (and <strong>${domMinVsFg}–${num.format(domMaxVsFg)}× smaller than <code>fhir-generic</code></strong>)` : ""}, fitting clinical ECG rhythm strips, 14-day CGM traces, full IPS charts, 90-day BP logs, 30-visit growth charts, 4-generation pedigrees, and year-long daily health logs inside a single QR code.</li>
</ul>
</div>
</section>

<section id="auth-budget">
<h2>Post-quantum &amp; algorithm-agile auth byte budget</h2>
<p class="prose">Authentication is an optional outer wrapper introduced by the 2-byte sentinel <code>0x80 0x00</code>. Because post-quantum signatures (FIPS 204 <code>ML-DSA-65</code>, ${num.format(authBudget.signedSigBytes)} B) exceed a single QR code, SHC2 supports post-quantum QR hash lists (<code>+${authBudget.hashListedOverhead} B</code>), preview-bound linked records, classical transitional inline <code>ES384</code> QR signatures (<code>alg_id = 4</code>, <code>+${num.format(authBudget.es384Overhead)} B</code>), and inline <code>ML-DSA-65</code> signatures on links and files.</p>

<figure class="ev-chart">
<figcaption>Measured wire bytes from the live demo issuer (<code>${esc(demo.issuer)}</code>) comparing unsigned, post-quantum hash-listed, summary-with-linked-record, classical transitional inline <code>ES384</code> QR, and post-quantum inline <code>ML-DSA-65</code> signed cards on one linear byte scale.</figcaption>
${renderAuthBudgetSvg(authBudget, cap22, cap40)}
</figure>

<div class="tablewrap stacks" tabindex="0" role="region" aria-label="Authentication and linked-record byte overhead">
<table>
<thead><tr><th>Pattern</th><th>Wire wrapper</th><th>Measured demo card</th><th class="n">Total bytes</th><th>QR / carrier</th><th>Trust &amp; revocation</th></tr></thead>
<tbody>
<tr>
<th scope="row">Unsigned card</th>
<td data-label="Wire wrapper"><code>+0 B</code> wrapper (<code>${CHECK_BYTES} B</code> SHA-256 check)</td>
<td data-label="Measured demo card"><code>us-polypharmacy-ips</code> (<code>ips-full</code>)</td>
<td class="n" data-label="Total bytes">${num.format(authBudget.unsignedBytes)} B</td>
<td data-label="QR / carrier">${authBudget.unsignedQrL ? esc(qrVersionText(authBudget.unsignedQrL, "L")) : "—"}</td>
<td data-label="Trust &amp; revocation">Self-curated or patient-held card; truncation/corruption check only.</td>
</tr>
<tr>
<th scope="row">Hash-listed card (Post-quantum · <code>ML-DSA-65</code>)</th>
<td data-label="Wire wrapper"><code>0x80 0x00 0x01</code> (<code>+${authBudget.hashListedOverhead} B</code> for <code>${esc(demo.issuer)}</code>)</td>
<td data-label="Measured demo card"><code>us-polypharmacy-ips</code>${authBudget.secondHashCodec ? ` &amp; <code>${esc(authBudget.secondHashCodec)}</code>` : ""}</td>
<td class="n" data-label="Total bytes">${num.format(authBudget.hashListedBytes)} B${authBudget.secondHashBytes != null ? ` / ${num.format(authBudget.secondHashBytes)} B` : ""}</td>
<td data-label="QR / carrier">${authBudget.hashListedQrL ? esc(qrVersionText(authBudget.hashListedQrL, "L")) : "—"}${authBudget.secondHashBytes != null ? ` / ${authBudget.secondHashQrL ? esc(qrVersionText(authBudget.secondHashQrL, "L")) : "—"}` : ""} (<strong>+1 QR version</strong>)</td>
<td data-label="Trust &amp; revocation">Post-quantum (<code>ML-DSA-65</code>) authenticity via signed 4-hex prefix bucket + immediate revocation by omission.</td>
</tr>
<tr>
<th scope="row">Inline signed QR (<code>ES384</code> · classical transitional)</th>
<td data-label="Wire wrapper"><code>0x80 0x00 0x02</code>, <code>alg_id = 4</code> (<code>+${num.format(authBudget.es384Overhead)} B</code> incl. ${authBudget.es384SigBytes} B raw <code>r || s</code> sig)</td>
<td data-label="Measured demo card"><code>childhood-immunizations-2020</code> (<code>fhir-generic</code>, ${num.format(authBudget.es384InnerBytes)} B inner — 42 doses)</td>
<td class="n" data-label="Total bytes">${num.format(authBudget.es384TotalBytes)} B</td>
<td data-label="QR / carrier">${authBudget.es384QrL ? esc(qrVersionText(authBudget.es384QrL, "L")) : "—"} (fits inline in QR today)</td>
<td data-label="Trust &amp; revocation">Classical transitional · fits inline in QR today (native WebCrypto, air-gapped offline; not quantum-resistant; PQ-only readers reject via <code>allowedAlgs</code>).</td>
</tr>
<tr>
<th scope="row">Inline signed link / file (Post-quantum · <code>ML-DSA-65</code>)</th>
<td data-label="Wire wrapper"><code>0x80 0x00 0x02</code>, <code>alg_id = 1</code> (<code>+${num.format(authBudget.signedOverhead)} B</code> incl. ${num.format(authBudget.signedSigBytes)} B <code>ML-DSA-65</code> sig)</td>
<td data-label="Measured demo card"><code>oncology-traveler</code> (<code>ips-full</code>, ${num.format(authBudget.signedInnerBytes)} B inner)</td>
<td class="n" data-label="Total bytes">${num.format(authBudget.signedTotalBytes)} B</td>
<td data-label="QR / carrier"><code>shc2:/b/</code> link text, <code>.shc2</code> file, or linked record</td>
<td data-label="Trust &amp; revocation">Post-quantum (<code>ML-DSA-65</code>) air-gapped offline verification before codec decode; 1-byte <code>alg_id</code> ready for compact future PQ schemes.</td>
</tr>
<tr>
<th scope="row">Offline QR + bound linked record (Post-quantum · <code>ML-DSA-65</code>)</th>
<td data-label="Wire wrapper"><code>bind_kind = 0x01 || sha256(preview)</code> inside remote signed card</td>
<td data-label="Measured demo card">${esc(authBudget.hybridRemoteTitle)}</td>
<td class="n" data-label="Total bytes">${num.format(authBudget.hybridQrBytes)} B QR → ${fmtBytesCompact(authBudget.hybridJweBytes)} JWE</td>
<td data-label="QR / carrier">${authBudget.hybridQrL ? esc(qrVersionText(authBudget.hybridQrL, "L")) : "—"} offline QR + encrypted <code>application/shc2</code></td>
<td data-label="Trust &amp; revocation">Immediate offline clinical summary; fetched ${esc(authBudget.hybridRemoteTitle)} record is cryptographically bound to the QR's exact bytes.</td>
</tr>
</tbody>
</table>
</div>
<p class="actions"><a class="button primary" href="../learn/trust/">Explore live trust demos →</a> <a class="button" href="../spec/auth/">Read Auth specification</a></p>
</section>

<section id="scan-density">
<h2>Physical QR scanning &amp; camera density</h2>
<p class="prose">Findings from <a href="research/scan-density/"><code>research/scan-density.md</code></a> (15,261 synthetic camera frames across Play-services ML Kit, bundled ML Kit 17.3.0, ZXing 3.5.3, and zbar 0.23.95; 0 misdecodes across all non-empty results). Defocus blur (σ) dominates phone-to-phone scanning — far more than screen moiré, banding, glare, or 7–15° tilt.</p>

<div class="ev-bands" role="region" aria-label="QR Version density bands at Error Correction Level L">
<div class="ev-band ev-band-1">
<div class="ev-band-head"><span class="ev-band-ver">Version 1–16</span><span class="tag">Instant scan</span></div>
<span class="ev-band-cap">≤ ${num.format(cap16)} B viewer link · ${modulesFor(1)}–${modulesFor(16)} modules</span>
<p class="ev-band-note">Scans quickly even on older phones, CameraX 640×480 defaults, 15 cm holding distance, or screen glare.</p>
</div>
<div class="ev-band ev-band-2">
<div class="ev-band-head"><span class="ev-band-ver">Version 17–22</span><span class="tag">Comfortable target</span></div>
<span class="ev-band-cap">${num.format(cap16 + 1)}–${num.format(cap22)} B viewer link · ${modulesFor(17)}–${modulesFor(22)} modules</span>
<p class="ev-band-note">Single-frame phone-to-phone sweet spot (≥95% per frame at 1280×960 or 1920×1080, σ = 1 px blur, ~10 cm). Matches the SMART Health Cards 1.x ceiling.</p>
</div>
<div class="ev-band ev-band-3">
<div class="ev-band-head"><span class="ev-band-ver">Version 23–30</span><span class="tag">Stretch single-frame</span></div>
<span class="ev-band-cap">${num.format(cap22 + 1)}–${num.format(cap30)} B viewer link · ${modulesFor(23)}–${modulesFor(30)} modules</span>
<p class="ev-band-note">Reliable under good lighting with a 1920×1080 analysis stream (or auto-zoom) and the symbol filling ≥70% of the frame.</p>
</div>
<div class="ev-band ev-band-4">
<div class="ev-band-head"><span class="ev-band-ver">Version 31–40</span><span class="tag">Full-page print / link</span></div>
<span class="ev-band-cap">${num.format(cap30 + 1)}–${num.format(cap40)} B viewer link · ${modulesFor(31)}–${modulesFor(40)} modules</span>
<p class="ev-band-note">Requires sharp focus (σ ≤ 0.5 px), high-resolution displays, or a full-page print (4–5″ 600 DPI matte printout up to Version 35-L, ${num.format(cap35)} B — not a small wallet card or thermal receipt). Above ~2 KB, prefer an offline summary QR + bound linked record.</p>
</div>
</div>

<div class="notice ev-takeaways">
<p><strong>Why Error Correction Level L beats Level M for phone-to-phone scanning:</strong> at equal payload bytes, Level M pushes the symbol to a higher QR version and shrinks every module, requiring <em>more</em> camera pixels rather than fewer under defocus blur (no local occlusion or missing modules).</p>
</div>

<div class="tablewrap stacks" tabindex="0" role="region" aria-label="Equal payload Level L versus Level M required camera pixels">
<table>
<caption>Equal-payload comparison: camera pixels across symbol required for ≥95% decode (ML Kit, from <code>scan-density.md</code> §4.6)</caption>
<thead><tr><th class="n">Card payload</th><th>Level L version</th><th>Level M version</th><th class="n">Span needed, σ = 0.5 (L / M)</th><th class="n">Span needed, σ = 1.0 (L / M)</th></tr></thead>
<tbody>
<tr><td class="n" data-label="Card payload">300 B</td><td data-label="Level L version">Version 11</td><td data-label="Level M version">Version 13</td><td class="n" data-label="Span σ = 0.5">192–264 / 192–264 px</td><td class="n" data-label="Span σ = 1.0">192–336 / 264–336 px</td></tr>
<tr><td class="n" data-label="Card payload">700 B</td><td data-label="Level L version">Version 18</td><td data-label="Level M version">Version 22</td><td class="n" data-label="Span σ = 0.5">264–396 / 396 px</td><td class="n" data-label="Span σ = 1.0">336–504 / 594 px</td></tr>
<tr><td class="n" data-label="Card payload">1,100 B</td><td data-label="Level L version">Version 24</td><td data-label="Level M version">Version 27</td><td class="n" data-label="Span σ = 0.5">408–594 / 594 px</td><td class="n" data-label="Span σ = 1.0">594–756 / 756 px</td></tr>
<tr><td class="n" data-label="Card payload">1,700 B</td><td data-label="Level L version">Version 30</td><td data-label="Level M version">Version 35</td><td class="n" data-label="Span σ = 0.5">594 / 756 px</td><td class="n" data-label="Span σ = 1.0">918 px / not reached by 918 px</td></tr>
</tbody>
</table>
</div>

<p class="actions"><a class="button primary" href="../scan-test/">Run QR Scan Test on your phone</a> <a class="button" href="research/scan-density/">Read full scan-density study</a></p>
</section>

<section id="sandbox">
<h2>WASM sandbox, determinism &amp; wire footprint audit</h2>
<p class="prose">Every codec and the policy-pinned <code>ML-DSA-65</code> verifier are audited statically by <code>auditWasm()</code> at build time and before execution. Zero host imports mean a module can never read the clock, network, storage, or DOM; forbidding floating-point opcodes, SIMD, threads, start sections, and <code>table.*</code> bulk operations eliminates cross-architecture nondeterminism; declared memory caps plus Web Worker isolation prevent an untrusted hash-addressed module from exhausting memory or blocking a clinical reader.</p>

<div class="tablewrap stacks" tabindex="0" role="region" aria-label="Static WebAssembly sandbox and footprint audit">
<table>
<thead><tr><th>Module</th><th>Addressing</th><th class="n">WASM</th><th class="n">Brotli</th><th class="n">Max Memory</th><th class="n">Imports</th><th class="n">Audit</th><th>ABI</th><th>Canonical</th><th>SHA-256</th></tr></thead>
<tbody>${sandboxTableRows}</tbody>
</table>
</div>
<p class="note prose">Demo-only authoring helper (never executed by readers): <a href="../verify/ml-dsa-65-demo-signer.wasm"><code>verify/ml-dsa-65-demo-signer.wasm</code></a> (${formatWasmSize(mlDsaDemoSigner.bytes)} raw, ${formatWasmSize(signerBrotli)} Brotli, ${signerImports} imports, SHA-256 <code>${esc(mlDsaDemoSigner.sha256.slice(0, 12))}…</code>) powers browser signing in <a href="../compose/">Compose</a>.</p>
</section>

<section id="samples">
<span id="measurements"></span>
<h2>Full per-codec sample measurements (${allCodecNames.length} codecs · ${allSamples.length} samples)</h2>
<p class="prose">Summary across all committed codecs read from <code>codecs/*/codec.json</code> and <code>measurements/codecs.json</code>. Expand any codec below to inspect every individual sample and open it in the live Viewer.</p>
<div class="tablewrap stacks" tabindex="0" role="region" aria-label="Cross-codec measurements summary">
<table>
<thead><tr><th>Codec</th><th class="n">WASM</th><th class="n">Brotli</th><th class="n">Samples</th><th class="n">Card range</th><th class="n">QR L range</th><th class="n">Peak FHIR ÷ card</th><th class="n">Median decode</th></tr></thead>
<tbody>${codecSummaryRows}</tbody>
</table>
</div>

<h3>Individual samples by codec</h3>
${perCodecDisclosures}
<p class="actions"><a class="button" href="../codecs/">Browse Codec Directory</a> <a class="button" href="${REPO}/tree/main/measurements">Inspect measurements/codecs.json (GitHub)</a></p>
</section>

<section id="research">
<h2>Dated research notes</h2>
<p class="prose">Empirical studies and literature audits committed under <code>research/</code>, with verified vs. unverified provenance tags.</p>
<div class="ev-research-grid">
${researchCards}
</div>
</section>

<section id="sitemap">
<h2>Published artifacts &amp; generated sitemap</h2>
<p class="prose">Generated automatically during the site build from <code>site/dist/</code> (${builtPages.length} HTML pages plus ${artifacts.length} machine-readable binaries, schemas, profiles, and demo issuer endpoints).</p>
<details>
<summary>Machine-readable artifacts (${artifacts.length})</summary>
<dl class="facts">${artifacts.map((it) => `<div><dt><a href="${it.href}"><code>${esc(it.label)}</code></a></dt><dd>${esc(it.note)}</dd></div>`).join("")}</dl>
</details>
<details>
<summary>All published HTML pages (${builtPages.length})</summary>
<ul class="dense">${builtPages.map((pg) => `<li><a href="${pg ? `../${pg}` : "../"}"><code>/${esc(pg)}</code></a></li>`).join("")}</ul>
</details>
</section>

<section id="fonts">
<h2>Fonts &amp; licences</h2>
<p class="prose">These pages use Inter, Source Serif 4, and JetBrains Mono served directly from this site (${fontFiles} files, ${num.format(Math.round(fontBytes / 1024))} KB, Latin subsets from Fontsource) under the SIL Open Font License 1.1: <a href="../fonts/LICENSE-Inter.txt">Inter</a>, <a href="../fonts/LICENSE-SourceSerif4.txt">Source Serif 4</a>, <a href="../fonts/LICENSE-JetBrainsMono.txt">JetBrains Mono</a>. The look adapts the SMART Health IT design system as used on smart-health-checkin.org.</p>
</section>`;

  // Guard against unused variable warning if cycleLogRows is ever inspected in future extensions.
  void cycleLogRows;

  return page({
    title: "Evidence: SMART Health Cards Lab",
    description: `Live compression benchmarks across all ${allCodecNames.length} codecs, post-quantum authentication byte budgets, QR scan density findings, WebAssembly sandbox audits, and conformance counts.`,
    current: "evidence",
    root: "../",
    body,
    mainClass: "docpage",
  });
}
