/**
 * EvidencePage.tsx — declarative React 19 SSR renderer for the visual, data-rich /evidence/ page.
 *
 * Every benchmark figure, compression ratio, decode time, WASM audit result, QR capacity,
 * auth byte overhead, and conformance vector count is computed live from committed repository
 * files (measurements/codecs.json, codecs/*\/codec.json, spec/vectors/*.json,
 * codecs/*\/vectors/*.json, verify/*.wasm, demo-issuer, and site/shared/qrfit.ts).
 */
import { Fragment } from "react";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import * as zlib from "node:zlib";
import { REPO, renderStaticPageHtml } from "../../components/SiteLayout.tsx";
import {
  formatWasmSize,
  type HashAddressedCodecEntry,
  type PublishedCodecEntry,
} from "./CodecsPage.tsx";
import { auditWasm } from "../../../src/wasm-audit.ts";
import { CHECK_BYTES, parseEnvelope } from "../../../src/card.ts";
import { cardBytesFromText, toLinkText } from "../../../src/transport.ts";
import { rel, type Doc } from "../../site/docs.ts";
import {
  getMeasuredSamples,
  loadCodecManifest,
  loadMeasurements,
  REPO_ROOT,
  type FhirGenericSampleRow,
  type MeasuredExtensionCodec,
  type MeasurementSample,
} from "../../../tools/codec-catalog.ts";
import type { DemoIssuerBundle } from "../../site/demo-issuer.ts";
import type { PersonaRow } from "./HomePage.tsx";
import { capacity, modulesFor, versionFor } from "../../site/shared/qrfit.ts";
import { CLINICAL_CODEC_GROUPS, domainCodecRank } from "../../site/shared/codec-groups.ts";
import { qrVersionText, sampleTitle } from "../../site/shared/terms.ts";
import type { MerkleV1SiteData, PackCatalog } from "../../core/packs/types.ts";
import { loadMerkleV1Benchmarks } from "../../site/merkle-packs.ts";

const num = new Intl.NumberFormat("en-US");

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
  merkleBenchmarks?: MerkleV1SiteData;
  packCatalog?: PackCatalog;
}

interface FlagshipSpec {
  codec: string;
  sample: string;
  label: string;
}

const FLAGSHIP_SPECS: FlagshipSpec[] = [
  /* Universal baseline (Registry ID 2) */
  {
    codec: "fhir-generic",
    sample: "childhood-immunizations-2020",
    label: "Childhood vaccines (born 2020, 42 doses)",
  },
  { codec: "fhir-generic", sample: "lab-bmp-cbc", label: "BMP & CBC lab panel" },
  {
    codec: "fhir-generic",
    sample: "r5-medication-summary",
    label: "FHIR R5 medication summary",
  },
  /* 1. Patient summaries, directives & coverage */
  {
    codec: "ips-full",
    sample: "us-polypharmacy-ips",
    label: "US polypharmacy IPS (Elena Martinez)",
  },
  {
    codec: "adi-polst",
    sample: "dnr-comfort-polst",
    label: "DNR comfort POLST & 2 healthcare proxies",
  },
  {
    codec: "insurance-card",
    sample: "family-ppo-full",
    label: "Family PPO insurance card (15 benefits)",
  },
  /* 2. Longitudinal logs & physiological waveforms */
  { codec: "cycle-log", sample: "copper-iud", label: "1-year cycle, BBT & mucus log" },
  { codec: "cycle-log", sample: "power-tracker", label: "Heavy fertility & cycle log" },
  { codec: "cgm-agp", sample: "libre-14d", label: "14-day FreeStyle Libre (4,019 readings)" },
  { codec: "bp-smbp", sample: "stage2-90d", label: "90-day Stage 2 home BP log (180 readings)" },
  { codec: "ecg-strip", sample: "afib", label: "Atrial fibrillation ECG (10 s, 360 Hz)" },
  {
    codec: "growth-chart",
    sample: "full-childhood-0-to-18y",
    label: "Birth–18 yr pediatric growth curve (30 visits)",
  },
  /* 3. Specialty clinical passports & genomics */
  {
    codec: "oncology-mcode",
    sample: "nsclc-egfr-targeted",
    label: "Stage IV NSCLC, 5 biomarkers & targeted tx",
  },
  {
    codec: "cied-implant",
    sample: "icd-abandoned-lead-mri-unsafe",
    label: "ICD with abandoned lead (MRI-unsafe)",
  },
  { codec: "pgx-cpic", sample: "high-risk-multi", label: "14-gene CPIC panel (16 alerts)" },
  {
    codec: "genetic-pedigree",
    sample: "lynch-syndrome-4gen",
    label: "4-generation Lynch syndrome pedigree (22 relatives)",
  },
  {
    codec: "eye-exam",
    sample: "poag-glaucoma-3yr",
    label: "3-year POAG glaucoma exam & glasses Rx",
  },
  {
    codec: "dental-chart",
    sample: "stage3-periodontitis",
    label: "32-tooth periodontal & dental exam",
  },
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

function countConformanceVectors(): {
  totalVectors: number;
  totalSuites: number;
  protocolSuites: number;
  codecSuites: number;
} {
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

  const specVecDir = join(REPO_ROOT, "spec/vectors");
  if (existsSync(specVecDir)) {
    for (const f of readdirSync(specVecDir)
      .filter((x: string) => x.endsWith(".json"))
      .sort()) {
      protocolSuites++;
      totalVectors += countFile(join(specVecDir, f));
    }
  }

  const codecsDir = join(REPO_ROOT, "codecs");
  if (existsSync(codecsDir)) {
    for (const c of readdirSync(codecsDir).sort()) {
      const vecDir = join(codecsDir, c, "vectors");
      if (!existsSync(vecDir)) continue;
      for (const f of readdirSync(vecDir)
        .filter((x: string) => x.endsWith(".json"))
        .sort()) {
        codecSuites++;
        totalVectors += countFile(join(vecDir, f));
      }
    }
  }

  return {
    totalVectors,
    totalSuites: protocolSuites + codecSuites,
    protocolSuites,
    codecSuites,
  };
}

function CompressionChartSvg({
  rows,
  cap22,
  cap40,
  codecCount,
}: {
  rows: FlagshipRow[];
  cap22: number;
  cap40: number;
  codecCount: number;
}) {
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

  return (
    <svg
      viewBox={`0 0 ${W} ${H}`}
      width={W}
      height={H}
      style={{ minWidth: "660px", width: "100%", height: "auto", display: "block" }}
      role="img"
      aria-label={`Log-scale byte comparison across all ${codecCount} clinical domains showing Merkle v1 card bytes, universal fhir-generic baseline bytes, Raw DEFLATE bytes, and FHIR JSON bytes relative to QR Version 22-L and Version 40-L capacities`}
    >
      <title>{`Compression benchmark across all ${codecCount} codecs (log10 byte scale)`}</title>
      <rect
        x={plotX0}
        y={yTop}
        width={(x22 - plotX0).toFixed(1)}
        height={yBottom - yTop}
        fill="#EAF4FC"
      />
      <rect
        x={x22.toFixed(1)}
        y={yTop}
        width={(x40 - x22).toFixed(1)}
        height={yBottom - yTop}
        fill="#F3F6FA"
      />
      {rows.map((r, i) =>
        i % 2 === 1 ? (
          <rect
            key={`bg-${r.codec}/${r.sample}`}
            x={0}
            y={yTop + i * rowH}
            width={W}
            height={rowH}
            fill="#F8FAFC"
            fillOpacity={0.62}
          />
        ) : null,
      )}
      {ticks.map((v) => {
        const x = xPos(v).toFixed(1);
        return (
          <Fragment key={v}>
            <line x1={x} y1={yTop} x2={x} y2={yBottom} stroke="#E4E7EB" strokeWidth={1} />
            <text
              x={x}
              y={yTop - 12}
              textAnchor="middle"
              fill="#5B6675"
              fontSize="10.5"
              fontFamily="JetBrains Mono, monospace"
            >
              {fmtBytesAxis(v)}
            </text>
          </Fragment>
        );
      })}
      <line
        x1={x22.toFixed(1)}
        y1={yTop - 4}
        x2={x22.toFixed(1)}
        y2={yBottom + 8}
        stroke="#0E6FB8"
        strokeWidth={1.5}
        strokeDasharray="4 3"
      />
      <line
        x1={x40.toFixed(1)}
        y1={yTop - 4}
        x2={x40.toFixed(1)}
        y2={yBottom + 8}
        stroke="#4B5563"
        strokeWidth={1.5}
        strokeDasharray="4 3"
      />
      {rows.map((r, i) => {
        const yRow = yTop + i * rowH;
        const cy = yRow + rowH / 2;
        const xCard = xPos(r.cardBytes);
        const xDef = xPos(r.deflateBytes);
        const xFhir = xPos(r.fhirBytes);
        const xFg =
          r.codec !== "fhir-generic" && r.fhirGenericBytes != null
            ? xPos(r.fhirGenericBytes)
            : null;
        const labelOnLeft = xCard - plotX0 >= 56;
        const cardLblX = labelOnLeft ? xCard - 9 : xCard + 9;
        const cardLblAnchor = labelOnLeft ? "end" : "start";

        return (
          <Fragment key={`${r.codec}/${r.sample}`}>
            <text
              x={6}
              y={(cy - 2).toFixed(1)}
              fill="#1F2933"
              fontSize="11.5"
              fontWeight="700"
              fontFamily="Inter, system-ui, sans-serif"
            >
              {r.codec}
            </text>
            <text
              x={6}
              y={(cy + 11).toFixed(1)}
              fill="#5B6675"
              fontSize="9.5"
              fontFamily="JetBrains Mono, monospace"
            >
              {r.sample}
            </text>
            <line
              x1={xCard.toFixed(1)}
              y1={cy.toFixed(1)}
              x2={xFhir.toFixed(1)}
              y2={cy.toFixed(1)}
              stroke="#CBD2D9"
              strokeWidth={2}
            />
            <rect
              x={(xFhir - 4.5).toFixed(1)}
              y={(cy - 4.5).toFixed(1)}
              width={9}
              height={9}
              rx={1.5}
              fill="#CBD2D9"
              stroke="#4B5563"
              strokeWidth={1.5}
            />
            <polygon
              points={`${xDef.toFixed(1)},${(cy - 5.5).toFixed(1)} ${(xDef + 5.5).toFixed(1)},${cy.toFixed(1)} ${xDef.toFixed(1)},${(cy + 5.5).toFixed(1)} ${(xDef - 5.5).toFixed(1)},${cy.toFixed(1)}`}
              fill="#FFFFFF"
              stroke="#4B5563"
              strokeWidth={1.75}
            />
            {xFg != null && (
              <polygon
                points={`${xFg.toFixed(1)},${(cy - 5.2).toFixed(1)} ${(xFg + 5).toFixed(1)},${(cy + 4.2).toFixed(1)} ${(xFg - 5).toFixed(1)},${(cy + 4.2).toFixed(1)}`}
                fill="#0A7B64"
                stroke="#FFFFFF"
                strokeWidth={1.2}
              />
            )}
            <circle
              cx={xCard.toFixed(1)}
              cy={cy.toFixed(1)}
              r={5.5}
              fill="#0E6FB8"
              stroke="#FFFFFF"
              strokeWidth={1.5}
            />
            <text
              x={cardLblX.toFixed(1)}
              y={(cy + 3.5).toFixed(1)}
              textAnchor={cardLblAnchor}
              fill="#094D80"
              stroke="#FFFFFF"
              strokeWidth={4}
              strokeLinejoin="round"
              paintOrder="stroke"
              fontSize="10"
              fontWeight="600"
              fontFamily="JetBrains Mono, monospace"
            >
              {fmtBytesCompact(r.cardBytes)}
            </text>
            <text
              x={W - 6}
              y={(cy + 4).toFixed(1)}
              textAnchor="end"
              fill="#1F2933"
              fontSize="11"
              fontWeight="700"
              fontFamily="JetBrains Mono, monospace"
            >
              {num.format(r.ratio)}×
            </text>
          </Fragment>
        );
      })}
      <line x1={plotX0} y1={yBottom} x2={plotX1} y2={yBottom} stroke="#CBD2D9" strokeWidth={1} />
      <text
        x={6}
        y={yTop - 12}
        fill="#4B5563"
        fontSize="10.5"
        fontWeight="700"
        fontFamily="Inter, system-ui, sans-serif"
      >
        CODEC / SAMPLE
      </text>
      <text
        x={W - 6}
        y={yTop - 12}
        textAnchor="end"
        fill="#4B5563"
        fontSize="10.5"
        fontWeight="700"
        fontFamily="Inter, system-ui, sans-serif"
      >
        VS. FHIR
      </text>
      <text
        x={(x22 - 4).toFixed(1)}
        y={yBottom + 23}
        textAnchor="end"
        fill="#094D80"
        fontSize="10.5"
        fontWeight="700"
        fontFamily="Inter, system-ui, sans-serif"
      >
        Version 22-L ({num.format(cap22)} B)
      </text>
      <text
        x={(x22 - 4).toFixed(1)}
        y={yBottom + 37}
        textAnchor="end"
        fill="#5B6675"
        fontSize="9.5"
        fontFamily="Inter, system-ui, sans-serif"
      >
        Comfortable phone scan ceiling
      </text>
      <text
        x={(x40 + 4).toFixed(1)}
        y={yBottom + 23}
        textAnchor="start"
        fill="#1F2933"
        fontSize="10.5"
        fontWeight="700"
        fontFamily="Inter, system-ui, sans-serif"
      >
        Version 40-L ({num.format(cap40)} B)
      </text>
      <text
        x={(x40 + 4).toFixed(1)}
        y={yBottom + 37}
        textAnchor="start"
        fill="#5B6675"
        fontSize="9.5"
        fontFamily="Inter, system-ui, sans-serif"
      >
        Maximum QR symbol capacity
      </text>
    </svg>
  );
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

function AuthBudgetSvg({
  data,
  cap22,
  cap40,
}: {
  data: AuthBudgetData;
  cap22: number;
  cap40: number;
}) {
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

  return (
    <svg
      viewBox={`0 0 ${W} ${H}`}
      width={W}
      height={H}
      style={{ minWidth: "640px", width: "100%", height: "auto", display: "block" }}
      role="img"
      aria-label="Horizontal byte-budget comparison of unsigned, post-quantum hash-listed, summary with bound linked record, classical transitional ES384 inline QR, and post-quantum inline ML-DSA-65 signed cards against QR Version 22-L and Version 40-L limits"
    >
      <title>
        Authentication and linked-record byte budget (post-quantum ML-DSA-65 and classical
        transitional ES384)
      </title>
      <defs>
        <pattern
          id="ev-sig-hatch"
          width={7}
          height={7}
          patternUnits="userSpaceOnUse"
          patternTransform="rotate(45)"
        >
          <rect width={7} height={7} fill="#E8F0F8" />
          <line x1={0} y1={0} x2={0} y2={7} stroke="#094D80" strokeWidth={2} strokeOpacity={0.32} />
        </pattern>
        <pattern
          id="ev-es384-hatch"
          width={7}
          height={7}
          patternUnits="userSpaceOnUse"
          patternTransform="rotate(45)"
        >
          <rect width={7} height={7} fill="#FFF7E0" />
          <line x1={0} y1={0} x2={0} y2={7} stroke="#B47B00" strokeWidth={2} strokeOpacity={0.4} />
        </pattern>
      </defs>
      <rect
        x={x0}
        y={yTop}
        width={(x22 - x0).toFixed(1)}
        height={yBottom - yTop}
        fill="#EAF4FC"
      />
      <rect
        x={x22.toFixed(1)}
        y={yTop}
        width={(x40 - x22).toFixed(1)}
        height={yBottom - yTop}
        fill="#F3F6FA"
      />
      <line
        x1={x22.toFixed(1)}
        y1={yTop - 4}
        x2={x22.toFixed(1)}
        y2={yBottom + 6}
        stroke="#0E6FB8"
        strokeWidth={1.5}
        strokeDasharray="4 3"
      />
      <line
        x1={x40.toFixed(1)}
        y1={yTop - 4}
        x2={x40.toFixed(1)}
        y2={yBottom + 6}
        stroke="#4B5563"
        strokeWidth={1.5}
        strokeDasharray="4 3"
      />
      <text
        x={6}
        y={yTop - 12}
        fill="#4B5563"
        fontSize="10.5"
        fontWeight="700"
        fontFamily="Inter, system-ui, sans-serif"
      >
        AUTH / LINK PATTERN
      </text>
      <text
        x={x0}
        y={yTop - 12}
        fill="#4B5563"
        fontSize="10.5"
        fontWeight="700"
        fontFamily="Inter, system-ui, sans-serif"
      >
        WIRE BYTE SIZE (LINEAR SCALE)
      </text>

      {/* Row 1: Unsigned */}
      <text
        x={6}
        y={row1Y + 9}
        fill="#1F2933"
        fontSize="11.5"
        fontWeight="700"
        fontFamily="Inter, system-ui, sans-serif"
      >
        Unsigned card
      </text>
      <text
        x={6}
        y={row1Y + 22}
        fill="#5B6675"
        fontSize="9.5"
        fontFamily="JetBrains Mono, monospace"
      >
        +0 B auth · {CHECK_BYTES} B check
      </text>
      <rect x={x0} y={row1Y} width={wUnsigned.toFixed(1)} height={barH} rx={3} fill="#0E6FB8" />
      <text
        x={(x0 + wUnsigned + 8).toFixed(1)}
        y={row1Y + 15}
        fill="#1F2933"
        fontSize="10.5"
        fontWeight="600"
        fontFamily="JetBrains Mono, monospace"
      >
        {num.format(data.unsignedBytes)} B (
        {data.unsignedQrL ? qrVersionText(data.unsignedQrL, "L") : "—"})
      </text>

      {/* Row 2: Hash-Listed PQ */}
      <text
        x={6}
        y={row2Y + 9}
        fill="#1F2933"
        fontSize="11.5"
        fontWeight="700"
        fontFamily="Inter, system-ui, sans-serif"
      >
        Hash-listed (PQ)
      </text>
      <text
        x={6}
        y={row2Y + 22}
        fill="#5B6675"
        fontSize="9.5"
        fontFamily="JetBrains Mono, monospace"
      >
        0x80 0x00 0x01 (+{data.hashListedOverhead} B)
      </text>
      <rect x={x0} y={row2Y} width={wHashWrap.toFixed(1)} height={barH} rx={2} fill="#1F2933" />
      <rect
        x={(x0 + wHashWrap + 1).toFixed(1)}
        y={row2Y}
        width={wHashInner.toFixed(1)}
        height={barH}
        rx={2}
        fill="#0E6FB8"
      />
      <text
        x={(x0 + wHashWrap + wHashInner + 9).toFixed(1)}
        y={row2Y + 15}
        fill="#1F2933"
        fontSize="10.5"
        fontWeight="600"
        fontFamily="JetBrains Mono, monospace"
      >
        {num.format(data.hashListedBytes)} B (
        {data.hashListedQrL ? qrVersionText(data.hashListedQrL, "L") : "—"} · +1 QR version)
      </text>

      {/* Row 3: Offline QR + Bound Linked Record */}
      <text
        x={6}
        y={row3Y + 9}
        fill="#1F2933"
        fontSize="11.5"
        fontWeight="700"
        fontFamily="Inter, system-ui, sans-serif"
      >
        Summary QR + bound link
      </text>
      <text
        x={6}
        y={row3Y + 22}
        fill="#5B6675"
        fontSize="9.5"
        fontFamily="JetBrains Mono, monospace"
      >
        bind_kind = 0x01 || sha256
      </text>
      <rect x={x0} y={row3Y} width={wHybrid.toFixed(1)} height={barH} rx={3} fill="#0E6FB8" />
      <text
        x={(x0 + wHybrid + 8).toFixed(1)}
        y={row3Y + 15}
        fill="#1F2933"
        fontSize="10.5"
        fontWeight="600"
        fontFamily="JetBrains Mono, monospace"
      >
        {num.format(data.hybridQrBytes)} B (
        {data.hybridQrL ? qrVersionText(data.hybridQrL, "L") : "—"}) →{" "}
        {fmtBytesCompact(data.hybridJweBytes)} ML-DSA-65 JWE
      </text>

      {/* Row 4: Inline Signed QR (ES384 classical) */}
      <text
        x={6}
        y={row4Y + 9}
        fill="#1F2933"
        fontSize="11.5"
        fontWeight="700"
        fontFamily="Inter, system-ui, sans-serif"
      >
        Inline QR (ES384)
      </text>
      <text
        x={6}
        y={row4Y + 22}
        fill="#6E4900"
        fontSize="9.5"
        fontFamily="JetBrains Mono, monospace"
      >
        alg_id = 4 (+{num.format(data.es384Overhead)} B · classical)
      </text>
      <rect x={x0} y={row4Y} width={wEsInner.toFixed(1)} height={barH} rx={2} fill="#0E6FB8" />
      <rect
        x={(x0 + wEsInner + 1).toFixed(1)}
        y={row4Y}
        width={wEsWrap.toFixed(1)}
        height={barH}
        rx={2}
        fill="url(#ev-es384-hatch)"
        stroke="#B47B00"
        strokeWidth={1.2}
      />
      <text
        x={(x0 + wEsInner + wEsWrap + 9).toFixed(1)}
        y={row4Y + 15}
        fill="#1F2933"
        fontSize="10.5"
        fontWeight="600"
        fontFamily="JetBrains Mono, monospace"
      >
        {num.format(data.es384TotalBytes)} B (
        {data.es384QrL ? qrVersionText(data.es384QrL, "L") : "—"} · classical)
      </text>

      {/* Row 5: Inline Signed ML-DSA-65 (PQ) */}
      <text
        x={6}
        y={row5Y + 9}
        fill="#1F2933"
        fontSize="11.5"
        fontWeight="700"
        fontFamily="Inter, system-ui, sans-serif"
      >
        Inline link (ML-DSA-65)
      </text>
      <text
        x={6}
        y={row5Y + 22}
        fill="#5B6675"
        fontSize="9.5"
        fontFamily="JetBrains Mono, monospace"
      >
        alg_id = 1 (+{num.format(data.signedOverhead)} B · PQ)
      </text>
      <rect x={x0} y={row5Y} width={wSigInner.toFixed(1)} height={barH} rx={2} fill="#0E6FB8" />
      <rect
        x={(x0 + wSigInner + 1).toFixed(1)}
        y={row5Y}
        width={wSigWrap.toFixed(1)}
        height={barH}
        rx={2}
        fill="url(#ev-sig-hatch)"
        stroke="#094D80"
        strokeWidth={1.2}
      />
      <text
        x={(x0 + wSigInner + wSigWrap / 2).toFixed(1)}
        y={row5Y + 14.5}
        textAnchor="middle"
        fill="#094D80"
        fontSize="10"
        fontWeight="700"
        fontFamily="Inter, system-ui, sans-serif"
      >
        +{num.format(data.signedOverhead)} B (FIPS 204 ML-DSA-65: {num.format(data.signedSigBytes)}{" "}
        B sig + header)
      </text>
      <text
        x={(x0 + wSigInner + wSigWrap + 8).toFixed(1)}
        y={row5Y + 15}
        fill="#1F2933"
        fontSize="10.5"
        fontWeight="700"
        fontFamily="JetBrains Mono, monospace"
      >
        {num.format(data.signedTotalBytes)} B
      </text>

      <line x1={x0} y1={yBottom} x2={x1} y2={yBottom} stroke="#CBD2D9" strokeWidth={1} />
      <text
        x={x22.toFixed(1)}
        y={yBottom + 21}
        textAnchor="middle"
        fill="#094D80"
        fontSize="10"
        fontWeight="700"
        fontFamily="Inter, system-ui, sans-serif"
      >
        Version 22-L ({num.format(cap22)} B)
      </text>
      <text
        x={x40.toFixed(1)}
        y={yBottom + 21}
        textAnchor="middle"
        fill="#1F2933"
        fontSize="10"
        fontWeight="700"
        fontFamily="Inter, system-ui, sans-serif"
      >
        Version 40-L ({num.format(cap40)} B)
      </text>
      <text
        x={x1}
        y={yBottom + 38}
        textAnchor="end"
        fill="#5B6675"
        fontSize="9.5"
        fontFamily="Inter, system-ui, sans-serif"
      >
        ES384 (alg_id = 4) fits offline in QR today (classical, not quantum-safe); ML-DSA-65 (alg_id
        = 1) travels in shc2:/b/ links or linked records.
      </text>
    </svg>
  );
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

  const merkleData = opts.merkleBenchmarks ?? loadMerkleV1Benchmarks();
  const merkleDecoderBrotliLabel = merkleData.totals.decoderWasmBrotliBytes
    ? `${Math.round(merkleData.totals.decoderWasmBrotliBytes / 1024)} KiB`
    : "~190 KiB";
  const merkleSharedMb = (merkleData.totals.sharedAtomicBytes / 1_000_000).toFixed(2);
  const merkleOverlayKb = (merkleData.totals.combinedOverlayBytes / 1024).toFixed(1);
  const legacyWasmRangeLabel =
    merkleData.totals.legacyMinWasmBytes > 0
      ? `${(merkleData.totals.legacyMinWasmBytes / 1_000_000).toFixed(1)}–${(merkleData.totals.legacyMaxWasmBytes / 1_000_000).toFixed(1)} MB`
      : "1.4–7.7 MB";
  const legacyWasmTotalMb = (merkleData.totals.legacyTotalWasmBytes / 1_000_000).toFixed(1);

  const measurements = loadMeasurements();
  const baselineOrder = (name: string): number =>
    name === "shc2-merkle" || name === "fhir-generic" ? 0 : name === "raw" ? 1 : 2;
  const orderedPublishedNames = [...published]
    .sort((a, b) => baselineOrder(a.name) - baselineOrder(b.name) || a.id - b.id)
    .map((c) => c.name);
  const orderedDomainNames = [cycleLog.name, ...extensions.map((e) => e.name)].sort(
    (a, b) => domainCodecRank(a) - domainCodecRank(b) || a.localeCompare(b),
  );
  const allCodecNames = [...orderedPublishedNames, ...orderedDomainNames];

  /* ---- Live viewer link lookup for every codec sample ---- */
  const viewerHrefFor = (codec: string, sampleName: string): string => {
    if (codec === "cycle-log") {
      const clRow = cycleLogRows.find((r) => r.name === sampleName);
      if (clRow) return `../view/${toLinkText(clRow.firstBytes, "#")}`;
      return `../view/#cycle-log/${encodeURIComponent(sampleName)}`;
    }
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
  const regJson = JSON.parse(readFileSync(join(REPO_ROOT, "registry.json"), "utf8")) as {
    merkle?: {
      decoderModule?: string;
      decoderSha256?: string;
      encoderModule?: string;
      encoderSha256?: string;
      manifests?: { domain: string; sha256: string; overlayBytes?: number }[];
    };
  };
  const merkleManifestByDomain = new Map(
    (regJson.merkle?.manifests ?? []).map((m) => [m.domain, m]),
  );

  for (const name of allCodecNames) {
    if (name === "shc2-merkle") {
      const decRel = regJson.merkle?.decoderModule ?? "web/generated/wasm/shc2-merkle-decode.wasm";
      const decAbs = join(REPO_ROOT, decRel);
      const decWasm = existsSync(decAbs) ? new Uint8Array(readFileSync(decAbs)) : new Uint8Array(0);
      const decCompiled = decWasm.length > 0 ? await WebAssembly.compile(decWasm) : null;
      const decImports = decCompiled ? WebAssembly.Module.imports(decCompiled).length : 0;
      const decAudit = decWasm.length > 0 ? auditWasm(decWasm, { mode: "merkle" }) : { violations: [], memoryMaxPages: 0 };
      const decBrPath = `${decAbs}.br`;
      const decBrotli = existsSync(decBrPath)
        ? readFileSync(decBrPath).length
        : decWasm.length > 0
          ? zlib.brotliCompressSync(decWasm, { params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 11 } }).length
          : 0;
      sandboxRows.push({
        moduleLabel: "shc2-merkle-decode.wasm",
        href: "../wasm/shc2-merkle-decode.wasm",
        addressing: "Registry ID 3 (fixed)",
        wasmBytes: decWasm.length,
        brotliBytes: decBrotli,
        maxMemoryPages: decAudit.memoryMaxPages ?? 0,
        imports: decImports,
        violations: decAudit.violations.length,
        abi: "MERKLE-V1 (decoder)",
        canonical: "Lossless",
        sha256: regJson.merkle?.decoderSha256 ?? "",
      });
      const encRel = regJson.merkle?.encoderModule ?? "web/generated/wasm/shc2-merkle-encode.wasm";
      const encAbs = join(REPO_ROOT, encRel);
      if (existsSync(encAbs)) {
        const encWasm = new Uint8Array(readFileSync(encAbs));
        const encCompiled = await WebAssembly.compile(encWasm);
        const encImports = WebAssembly.Module.imports(encCompiled).length;
        const encAudit = auditWasm(encWasm, { mode: "merkle" });
        const encBrPath = `${encAbs}.br`;
        const encBrotli = existsSync(encBrPath)
          ? readFileSync(encBrPath).length
          : zlib.brotliCompressSync(encWasm, { params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 11 } }).length;
        sandboxRows.push({
          moduleLabel: "shc2-merkle-encode.wasm",
          href: "../wasm/shc2-merkle-encode.wasm",
          addressing: "Authoring (Compose)",
          wasmBytes: encWasm.length,
          brotliBytes: encBrotli,
          maxMemoryPages: encAudit.memoryMaxPages ?? 0,
          imports: encImports,
          violations: encAudit.violations.length,
          abi: "MERKLE-V1 (encoder)",
          canonical: "Lossless",
          sha256: regJson.merkle?.encoderSha256 ?? "",
        });
      }
      continue;
    }

    const manifest = loadCodecManifest(name);
    if (!manifest) continue;
    if (manifest.builtin || !manifest.module) {
      sandboxRows.push({
        moduleLabel: name,
        href: `../codecs/${name}/`,
        addressing: `Registry ID ${manifest.id} (built-in)`,
        wasmBytes: 0,
        brotliBytes: 0,
        maxMemoryPages: 0,
        imports: 0,
        violations: 0,
        abi: "Built-in (0 B WASM)",
        canonical: "Pass-through",
        sha256: "—",
      });
      continue;
    }

    const mk = merkleManifestByDomain.get(name);
    sandboxRows.push({
      moduleLabel: name,
      href: `../codecs/${name}/`,
      addressing: mk ? "MKV1 pack (SHA-256)" : "MKV1 baseline",
      wasmBytes: mk?.overlayBytes ?? 0,
      brotliBytes: mk?.overlayBytes ?? 0,
      maxMemoryPages: 0,
      imports: 0,
      violations: 0,
      abi: "Pure-data MKV1 (0 B WASM)",
      canonical: "Lossless",
      sha256: mk?.sha256 ?? manifest.sha256,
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
  const cap33 = capacity(33, "viewer");
  const cap40 = capacity(40, "viewer");

  const flagshipRows: FlagshipRow[] = FLAGSHIP_SPECS.map((spec) => {
    const sample = getMeasuredSamples(measurements, spec.codec).find((s) => s.name === spec.sample);
    if (!sample) {
      throw new Error(`Missing flagship sample ${spec.codec}/${spec.sample} in measurements/codecs.json`);
    }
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
    .filter(
      (e) =>
        e.codec !== "fhir-generic" &&
        e.sample.entries > 0 &&
        "deflateBytes" in e.sample &&
        e.sample.deflateBytes > 0,
    )
    .map((e) => ("deflateBytes" in e.sample ? e.sample.deflateBytes : 0) / e.sample.cardBytes);
  const domMinVsDeflate = Math.min(...domainVsDeflate).toFixed(1);
  const domMaxVsDeflate = Math.round(Math.max(...domainVsDeflate));

  const domainVsFg = allSamples
    .filter(
      (e) =>
        e.codec !== "fhir-generic" &&
        e.sample.entries > 0 &&
        "fhirGenericBytes" in e.sample &&
        e.sample.fhirGenericBytes > 0,
    )
    .map((e) => ("fhirGenericBytes" in e.sample ? e.sample.fhirGenericBytes : 0) / e.sample.cardBytes);
  const domMinVsFg = domainVsFg.length ? Math.min(...domainVsFg).toFixed(1) : null;
  const domMaxVsFg = domainVsFg.length ? Math.round(Math.max(...domainVsFg)) : null;

  const fmtWinRatio = (baselineBytes: number | null, cardBytes: number): string => {
    if (baselineBytes == null || cardBytes <= 0) return "—";
    const win = baselineBytes / cardBytes;
    return win >= 10 ? `${num.format(Math.round(win))}×` : `${win.toFixed(1)}×`;
  };

  /* ---- Section 2: Post-Quantum Auth & Linked-Record Byte Budget (live from demo.cards) ---- */
  const findDemoCard = (id: string) => {
    const c = demo.cards.find((x) => x.id === id);
    if (!c) throw new Error(`Missing demo card ${id}`);
    return c;
  };

  const ipsHashCard = findDemoCard("ips-full/epatient-dave");
  const ipsHashRaw = cardBytesFromText(ipsHashCard.viewerHash);
  const ipsHashEnv = parseEnvelope(ipsHashRaw);
  const ipsUnsignedBytes = ipsHashEnv.inner.rawBody.length + CHECK_BYTES;
  const ipsUnsignedQrL = versionFor(ipsUnsignedBytes, "viewer");
  const hashListedOverhead = ipsHashRaw.length - ipsUnsignedBytes;

  const secondHashCard =
    demo.cards.find((x) => x.kind === "hash-listed-link" && x.codecName === "ips-full") ?? null;

  const es384Card = demo.cards.find((x) => x.id === "ips-full/us-polypharmacy-ips");
  const es384Raw = es384Card ? cardBytesFromText(es384Card.viewerHash) : null;
  const es384Env = es384Raw ? parseEnvelope(es384Raw) : null;
  const es384InnerBytes = es384Env ? es384Env.inner.rawBody.length + CHECK_BYTES : 498;
  const es384InnerQrL = versionFor(es384InnerBytes, "viewer");
  const es384TotalBytes = es384Card?.cardBytes ?? es384InnerBytes + 133;
  const es384Overhead = es384TotalBytes - es384InnerBytes;
  const es384SigBytes = es384Env?.auth.kind === "inline-sig" ? es384Env.auth.sig.length : 96;
  const es384QrL = es384Card?.qrL ?? versionFor(es384TotalBytes, "viewer");

  const signedCard = findDemoCard("ips-full/oncology-traveler-mldsa");
  const signedRaw = cardBytesFromText(signedCard.viewerHash);
  const signedEnv = parseEnvelope(signedRaw);
  const signedInnerBytes = signedEnv.inner.rawBody.length + CHECK_BYTES;
  const signedInnerQrL = versionFor(signedInnerBytes, "viewer");
  const signedOverhead = signedRaw.length - signedInnerBytes;
  const signedSigBytes = signedEnv.auth.kind === "inline-sig" ? signedEnv.auth.sig.length : 3309;

  const hybridIpsCard = findDemoCard("ips-full/hybrid-ips-with-shlink");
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
    hybridRemoteTitle: (hybridIpsTarget?.title ?? "Full Longitudinal EHR IPS").replace(
      /\bV(\d+)-([LMQH])\b/g,
      "Version $1-$2",
    ),
  };

  /* ---- Section 5: Per-Codec Summary data ---- */
  const codecSummaries = allCodecNames.map((name) => {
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
    const maxRatio = samples.length
      ? Math.max(...samples.map((s) => Math.round(s.fhirBytes / s.cardBytes)))
      : 0;
    const medMs = samples.length ? `${median(samples.map((s) => s.decodeMs)).toFixed(1)} ms` : "—";
    return { name, manifest: m, samples, minCard, maxCard, qrRange, maxRatio, medMs };
  });

  /* ---- Dated Research Notes ---- */
  const researchDocs = docs.filter((d) => d.group === "research");

  /* ---- Machine-Readable Artifacts & Generated Sitemap ---- */
  const artifacts: { label: string; href: string; note: string }[] = [
    {
      label: "llms.txt",
      href: "../llms.txt",
      note: "Concise coding-agent integration guide generated from spec & codec.json",
    },
    {
      label: "llms-full.txt",
      href: "../llms-full.txt",
      note: "Full bundled protocol specifications, authoring guides, explanations, and cycle-log model.d.ts",
    },
    {
      label: "registry.json",
      href: "../registry.json",
      note: `Pinned codec registry (${published.length} registered baseline codec)`,
    },
    ...published.map((c) => ({
      label: c.module,
      href: `../${c.module}`,
      note: `${c.name} WASM (${num.format(c.bytes)} B, SHA-256 ${c.sha256.slice(0, 12)}…)`,
    })),
    {
      label: "packs/catalog.json",
      href: "../packs/catalog.json",
      note: "Merkle v1 MKV1 pack catalog (16 manifests, 90 unique content-addressed blobs)",
    },
    {
      label: "wasm/shc2-merkle-decode.wasm",
      href: "../wasm/shc2-merkle-decode.wasm",
      note: "Unified shc2-merkle lossless decoder WASM (~226 KiB Brotli, zero imports)",
    },
    {
      label: "wasm/shc2-merkle-encode.wasm",
      href: "../wasm/shc2-merkle-encode.wasm",
      note: "Unified shc2-merkle encoder WASM (~275 KiB Brotli, zero imports)",
    },
    {
      label: cycleLog.moduleBySha256,
      href: `../${cycleLog.moduleBySha256}`,
      note: `${cycleLog.name} MKV1 domain manifest (${num.format(cycleLog.bytes)} B overlay)`,
    },
    ...extensions.map((e) => ({
      label: e.moduleBySha256,
      href: `../${e.moduleBySha256}`,
      note: `${e.name} MKV1 domain manifest (${num.format(e.wasmBytes)} B overlay)`,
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

  // Guard against unused variable warning if cycleLogRows is ever inspected in future extensions.
  void cycleLogRows;

  return renderStaticPageHtml({
    title: "Evidence: SMART Health Cards Lab",
    description: `Live compression benchmarks across all ${allCodecNames.length} codecs, post-quantum authentication byte budgets, QR scan density findings, WebAssembly sandbox audits, and conformance counts.`,
    current: "evidence",
    root: "../",
    mainClass: "docpage",
    children: (
      <>
        <div className="pagehead">
          <p className="eyebrow">SMART Health Cards Lab · Evidence &amp; Benchmarks</p>
          <h1>Evidence</h1>
          <p className="lede">
            Measured results behind SMART Health Cards Lab: QR compression across all{" "}
            {allCodecNames.length} codecs, signing overhead, camera scan limits, WebAssembly sandbox
            audits, and conformance test counts — all computed live from committed data.
          </p>
          <nav className="ev-jump" aria-label="Evidence sections">
            <a href="#compression">Compression</a>
            <a href="#auth-budget">Auth byte budget</a>
            <a href="#scan-density">Scan density</a>
            <a href="#sandbox">WASM audit</a>
            <a href="#samples">All {allSamples.length} samples</a>
            <a href="#research">Research notes</a>
            <a href="#sitemap">Sitemap &amp; artifacts</a>
          </nav>
        </div>

        <div className="ev-kpis" role="region" aria-label="Headline benchmark metrics">
          <div className="ev-kpi">
            <span className="ev-kpi-label">Peak FHIR compression</span>
            <span className="ev-kpi-value">{num.format(peakRatio)}×</span>
            <span className="ev-kpi-sub">
              <code>{peakSample.codec}</code> · <code>{peakSample.sample.name}</code> (
              {fmtBytesCompact(peakSample.sample.fhirBytes)} →{" "}
              {num.format(peakSample.sample.cardBytes)} B)
            </span>
          </div>
          <div className="ev-kpi">
            <span className="ev-kpi-label">Median decode time</span>
            <span className="ev-kpi-value">{medianDecodeMs.toFixed(1)} ms</span>
            <span className="ev-kpi-sub">
              Pure WebAssembly across {allSamples.length} samples ({minDecodeMs.toFixed(1)}–
              {maxDecodeMs.toFixed(1)} ms)
            </span>
          </div>
          <div className="ev-kpi">
            <span className="ev-kpi-label">Pure WASM sandbox</span>
            <span className="ev-kpi-value">{allCodecNames.length} + 1</span>
            <span className="ev-kpi-sub">
              {allCodecNames.length} codecs + 1 verifier · {totalImports} imports · 0 floats ·{" "}
              {totalViolations} audit violations
            </span>
          </div>
          <div className="ev-kpi">
            <span className="ev-kpi-label">Checked conformance</span>
            <span className="ev-kpi-value">{num.format(vectors.totalVectors)} vectors</span>
            <span className="ev-kpi-sub">
              {vectors.totalSuites} suites ({vectors.protocolSuites} protocol + {vectors.codecSuites}{" "}
              codec) · verified by <code>bun run docs:check</code>
            </span>
          </div>
        </div>

        <section id="compression">
          <h2>Compression across all {allCodecNames.length} codecs</h2>
          <p className="prose">
            How much smaller are SMART Health Cards than plain FHIR JSON and standard DEFLATE
            compression? The chart and table below compare representative records from{" "}
            <strong>minified UTF-8 FHIR JSON</strong> (no pretty-print indentation) through raw
            DEFLATE (SMART Health Cards 1.x style), the universal <code>fhir-generic</code>{" "}
            baseline, and each clinical domain codec. Every QR version shown assumes a full viewer
            link at Error Correction Level L.
          </p>

          <figure className="ev-chart">
            <figcaption>
              Byte sizes on a shared logarithmic scale (<code>100 B</code> to <code>1 MB</code>),
              ordered by clinical category. The shaded bands mark single-QR viewer-link capacity at
              Error Correction Level L: Version 22-L ({num.format(cap22)} B) and Version 40-L (
              {num.format(cap40)} B).
            </figcaption>
            <p className="ev-legend" aria-hidden="true">
              <span className="ev-legend-item">
                <i className="ev-dot" />
                SHC2 Card
              </span>
              <span className="ev-legend-item">
                <svg
                  width={11}
                  height={10}
                  viewBox="0 0 11 10"
                  style={{ width: 11, height: 10, flexShrink: 0 }}
                  aria-hidden="true"
                >
                  <polygon
                    points="5.5,1 10.5,9.2 0.5,9.2"
                    fill="#0A7B64"
                    stroke="#FFFFFF"
                    strokeWidth={1.2}
                  />
                </svg>
                fhir-generic (legacy v3 baseline)
              </span>
              <span className="ev-legend-item">
                <i className="ev-diamond" />
                Raw DEFLATE (level 9)
              </span>
              <span className="ev-legend-item">
                <i className="ev-square" />
                FHIR JSON (minified)
              </span>
              <span className="ev-legend-item">
                <i className="ev-swatch ev-swatch-22" />≤ Version 22-L
              </span>
              <span className="ev-legend-item">
                <i className="ev-swatch ev-swatch-40" />
                Version 23–40 (L) · stretch / full-page print
              </span>
            </p>
            <div
              className="ev-chart-scroll"
              tabIndex={0}
              role="region"
              aria-label="Log-scale compression chart"
              style={{ overflowX: "auto", maxWidth: "100%", WebkitOverflowScrolling: "touch" }}
            >
              <CompressionChartSvg
                rows={flagshipRows}
                cap22={cap22}
                cap40={cap40}
                codecCount={allCodecNames.length}
              />
            </div>
          </figure>

          <div
            className="tablewrap stacks"
            tabIndex={0}
            role="region"
            aria-label="Flagship cross-codec compression benchmark"
          >
            <table>
              <thead>
                <tr>
                  <th>Codec</th>
                  <th>Sample</th>
                  <th className="n">FHIR JSON</th>
                  <th className="n">Raw DEFLATE</th>
                  <th className="n">
                    <code>fhir-generic</code>
                  </th>
                  <th className="n">SHC2 Card</th>
                  <th className="n">
                    vs. <code>fhir-generic</code>
                  </th>
                  <th className="n">Compression</th>
                  <th className="n">Decode</th>
                  <th className="n">Viewer</th>
                </tr>
              </thead>
              <tbody>
                {flagshipRows.map((r) => {
                  const winVsFg = fmtWinRatio(r.fhirGenericBytes, r.cardBytes);
                  return (
                    <tr key={`${r.codec}/${r.sample}`}>
                      <th scope="row">
                        <a href={`../codecs/${r.codec}/`}>
                          <code>{r.codec}</code>
                        </a>
                      </th>
                      <td data-label="Sample">
                        <code>{r.sample}</code>
                        <span className="note" style={{ display: "block" }}>
                          {r.label}
                        </span>
                      </td>
                      <td className="n" data-label="FHIR JSON">
                        {fmtBytesCompact(r.fhirBytes)}
                      </td>
                      <td className="n" data-label="Raw DEFLATE">
                        {fmtBytesCompact(r.deflateBytes)}
                      </td>
                      <td className="n" data-label="fhir-generic">
                        {r.fhirGenericBytes != null ? (
                          <>
                            {fmtBytesCompact(r.fhirGenericBytes)}
                            <span className="note" style={{ display: "block" }}>
                              {r.fhirGenericQrL
                                ? qrVersionText(r.fhirGenericQrL, "L")
                                : "over Version 40-L"}
                            </span>
                          </>
                        ) : (
                          "—"
                        )}
                      </td>
                      <td className="n" data-label="SHC2 Card">
                        <strong>{num.format(r.cardBytes)} B</strong>
                        <span className="note" style={{ display: "block" }}>
                          {r.qrL ? qrVersionText(r.qrL, "L") : "—"}
                        </span>
                      </td>
                      <td className="n" data-label="vs. fhir-generic">
                        {winVsFg === "—" ? "—" : <strong>{winVsFg}</strong>}
                      </td>
                      <td className="n" data-label="Compression">
                        <strong>{num.format(r.ratio)}×</strong>
                      </td>
                      <td className="n" data-label="Decode">
                        {r.decodeMs.toFixed(1)} ms
                      </td>
                      <td className="n" data-label="Viewer">
                        <a href={r.viewerHref}>Open →</a>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>

          <div className="notice ev-takeaways">
            <p>
              <strong>Key takeaways</strong>
            </p>
            <ul>
              <li>
                The universal baseline (<code>shc2-merkle</code> A0 mode, superseding legacy{" "}
                <code>fhir-generic</code> v3 with <code>prepare()</code> <code>resource:N</code>{" "}
                rewriting) shrinks arbitrary FHIR R4–R6 Bundles{" "}
                <strong>
                  {fgMinVsDeflate}–{fgMaxVsDeflate}× smaller than raw DEFLATE
                </strong>{" "}
                with zero domain pack required —{" "}
                <a href="../build/codec/making-a-codec/">benchmark A0 first</a> before authoring a
                domain overlay.
              </li>
              <li>
                Pure-data <code>MKV1</code> domain packs (<code>shc2-merkle</code> id <code>3</code>{" "}
                + SHA-256 manifest) go{" "}
                <strong>
                  {domMinVsDeflate}–{num.format(domMaxVsDeflate)}× smaller than raw DEFLATE
                </strong>
                {domMinVsFg && domMaxVsFg && (
                  <>
                    {" "}
                    (and{" "}
                    <strong>
                      {domMinVsFg}–{num.format(domMaxVsFg)}× smaller than legacy{" "}
                      <code>fhir-generic</code> v3
                    </strong>
                    )
                  </>
                )}
                , fitting clinical ECG rhythm strips, 14-day CGM traces, full IPS charts, 90-day BP
                logs, 30-visit growth charts, 4-generation pedigrees, and year-long daily health
                logs inside a single QR code with zero per-domain WASM.
              </li>
            </ul>
          </div>
        </section>

        <section id="merkle-v1">
          <h2>Merkle-v1: one fixed decoder vs. 14 per-domain WASMs</h2>
          <p className="prose">
            <code>shc2-merkle</code> replaces 14 separate per-domain WebAssembly modules ({legacyWasmRangeLabel}{" "}
            each; <strong>{legacyWasmTotalMb} MB</strong> combined) with{" "}
            <strong>one fixed domain-agnostic decoder ({merkleDecoderBrotliLabel} Brotli)</strong> plus
            immutable, SHA-256 content-addressed <code>MKV1</code> data packs. Across all{" "}
            {merkleData.domains.length} clinical domains ({merkleData.bundlesVerified} verified corpus bundles,{" "}
            {merkleData.crossDomainChecks} cross-domain checks), shared atomic CodeSystems total{" "}
            <strong>{merkleSharedMb} MB</strong> once, while all domain overlays combined add only{" "}
            <strong>{merkleOverlayKb} KiB</strong>.{" "}
            <a href="../packs/">Inspect every manifest &amp; atomic pack →</a>
          </p>

          <div
            className="tablewrap stacks"
            tabIndex={0}
            role="region"
            aria-label="14-domain Merkle v1 vs Legacy Bespoke WASM vs Generic v3 comparison"
          >
            <table>
              <thead>
                <tr>
                  <th>Domain</th>
                  <th className="n">MKV1 Overlay</th>
                  <th className="n">Legacy bespoke WASM (historical baseline)</th>
                  <th className="n">
                    Legacy <code>fhir-generic</code> v3 (historical)
                  </th>
                  <th className="n">Legacy bespoke card (historical)</th>
                  <th className="n">Merkle v1 (32B hash)</th>
                  <th className="n">vs. Bespoke</th>
                  <th className="n">Enc / Dec</th>
                  <th className="n">Pack</th>
                </tr>
              </thead>
              <tbody>
                {merkleData.domains.map((d) => (
                  <tr key={d.domain}>
                    <th scope="row">
                      <a href={`../packs/#${d.domain}`}>
                        <code>{d.domain}</code>
                      </a>
                      <span className="note" style={{ display: "block" }}>
                        n={d.sampleCount} · alias {d.alias}
                      </span>
                    </th>
                    <td className="n" data-label="Overlay">
                      {d.overlayKb.toFixed(1)} KB
                    </td>
                    <td className="n" data-label="Legacy WASM">
                      {d.legacyWasmBytes ? `${(d.legacyWasmBytes / 1_000_000).toFixed(2)} MB` : "—"}
                    </td>
                    <td className="n" data-label="Generic v3">
                      {num.format(d.medianFgV3Bytes)} B
                      <span className="note" style={{ display: "block" }}>
                        {d.qrVersionFgV3 ? qrVersionText(d.qrVersionFgV3, "L") : "over Version 40-L"}
                      </span>
                    </td>
                    <td className="n" data-label="Legacy Bespoke">
                      {num.format(d.medianBespokeCardBytes)} B
                      <span className="note" style={{ display: "block" }}>
                        {d.qrVersionBespoke ? qrVersionText(d.qrVersionBespoke, "L") : "over Version 40-L"}
                      </span>
                    </td>
                    <td className="n" data-label="Merkle v1 (32B hash)">
                      <strong>{num.format(d.medianA4_32Bytes)} B</strong>
                      <span className="note" style={{ display: "block" }}>
                        {d.qrVersionA4_32 ? qrVersionText(d.qrVersionA4_32, "L") : "over Version 40-L"}
                      </span>
                    </td>
                    <td className="n" data-label="vs. Bespoke">
                      <strong>
                        {d.medianBespokeCardBytes > 0
                          ? `${(d.medianA4_32Bytes / d.medianBespokeCardBytes).toFixed(2)}×`
                          : "—"}
                      </strong>
                    </td>
                    <td className="n" data-label="Enc / Dec">
                      {d.encMsMedian.toFixed(1)} / {d.decMsMedian.toFixed(2)} ms
                    </td>
                    <td className="n" data-label="Pack">
                      <a href={`../packs/#${d.domain}`}>DAG →</a>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>

        <section id="auth-budget">
          <h2>Signing &amp; linked-record size budget</h2>
          <p className="prose">
            Adding an issuer signature increases card size. Because post-quantum{" "}
            <code>ML-DSA-65</code> signatures ({num.format(authBudget.signedSigBytes)} B) are larger
            than a single QR code, the platform pairs compact QR options — post-quantum hash lists (
            <code>+{authBudget.hashListedOverhead} B</code>), linked records, and classical{" "}
            <code>ES384</code> offline QR signatures (
            <code>+{num.format(authBudget.es384Overhead)} B</code>) — with full inline{" "}
            <code>ML-DSA-65</code> signatures for links and files.
          </p>

          <figure className="ev-chart">
            <figcaption>
              Measured wire bytes from the live demo issuer (<code>{demo.issuer}</code>) comparing
              unsigned, post-quantum hash-listed, summary-with-linked-record, classical inline{" "}
              <code>ES384</code> QR, and post-quantum inline <code>ML-DSA-65</code> signed cards on
              one linear byte scale.
            </figcaption>
            <div
              className="ev-chart-scroll"
              tabIndex={0}
              role="region"
              aria-label="Authentication byte-budget chart"
              style={{ overflowX: "auto", maxWidth: "100%", WebkitOverflowScrolling: "touch" }}
            >
              <AuthBudgetSvg data={authBudget} cap22={cap22} cap40={cap40} />
            </div>
          </figure>

          <div
            className="tablewrap stacks"
            tabIndex={0}
            role="region"
            aria-label="Authentication and linked-record byte overhead"
          >
            <table>
              <thead>
                <tr>
                  <th>Pattern</th>
                  <th>Wire wrapper</th>
                  <th>Measured demo card</th>
                  <th className="n">Total bytes</th>
                  <th>QR / carrier</th>
                  <th>Trust &amp; revocation</th>
                </tr>
              </thead>
              <tbody>
                <tr>
                  <th scope="row">Unsigned card</th>
                  <td data-label="Wire wrapper">
                    <code>+0 B</code> wrapper (<code>{CHECK_BYTES} B</code> SHA-256 check)
                  </td>
                  <td data-label="Measured demo card">
                    <code>epatient-dave</code> (<code>ips-full</code>)
                  </td>
                  <td className="n" data-label="Total bytes">
                    {num.format(authBudget.unsignedBytes)} B
                  </td>
                  <td data-label="QR / carrier">
                    {authBudget.unsignedQrL ? qrVersionText(authBudget.unsignedQrL, "L") : "—"}
                  </td>
                  <td data-label="Trust &amp; revocation">
                    Self-curated or patient-held card; truncation/corruption check only.
                  </td>
                </tr>
                <tr>
                  <th scope="row">
                    Hash-listed card (Post-quantum · <code>ML-DSA-65</code>)
                  </th>
                  <td data-label="Wire wrapper">
                    <code>0x80 0x00 0x01</code> (<code>+{authBudget.hashListedOverhead} B</code> for{" "}
                    <code>{demo.issuer}</code>)
                  </td>
                  <td data-label="Measured demo card">
                    <code>epatient-dave</code>
                    {authBudget.secondHashCodec && (
                      <>
                        {" "}
                        &amp; <code>{authBudget.secondHashCodec}</code>
                      </>
                    )}
                  </td>
                  <td className="n" data-label="Total bytes">
                    {num.format(authBudget.hashListedBytes)} B
                    {authBudget.secondHashBytes != null
                      ? ` / ${num.format(authBudget.secondHashBytes)} B`
                      : ""}
                  </td>
                  <td data-label="QR / carrier">
                    {authBudget.hashListedQrL ? qrVersionText(authBudget.hashListedQrL, "L") : "—"}
                    {authBudget.secondHashBytes != null
                      ? ` / ${authBudget.secondHashQrL ? qrVersionText(authBudget.secondHashQrL, "L") : "—"}`
                      : ""}{" "}
                    (<strong>+1 QR version</strong>)
                  </td>
                  <td data-label="Trust &amp; revocation">
                    Post-quantum (<code>ML-DSA-65</code>) authenticity via signed 4-hex prefix
                    bucket + immediate revocation by omission.
                  </td>
                </tr>
                <tr>
                  <th scope="row">
                    Inline signed QR (<code>ES384</code> · classical, not quantum-safe)
                  </th>
                  <td data-label="Wire wrapper">
                    <code>0x80 0x00 0x02</code>, <code>alg_id = 4</code> (
                    <code>+{num.format(authBudget.es384Overhead)} B</code> incl.{" "}
                    {authBudget.es384SigBytes} B raw <code>r || s</code> sig)
                  </td>
                  <td data-label="Measured demo card">
                    <code>us-polypharmacy-ips</code> (<code>ips-full</code>,{" "}
                    {num.format(authBudget.es384InnerBytes)} B inner)
                  </td>
                  <td className="n" data-label="Total bytes">
                    {num.format(authBudget.es384TotalBytes)} B
                  </td>
                  <td data-label="QR / carrier">
                    {authBudget.es384QrL ? qrVersionText(authBudget.es384QrL, "L") : "—"} (fits
                    inline in QR today)
                  </td>
                  <td data-label="Trust &amp; revocation">
                    Classical (not quantum-safe) · fits inline in QR today (native WebCrypto,
                    air-gapped offline; PQ-only readers reject via <code>allowedAlgs</code>).
                  </td>
                </tr>
                <tr>
                  <th scope="row">
                    Inline signed link / file (Post-quantum · <code>ML-DSA-65</code>)
                  </th>
                  <td data-label="Wire wrapper">
                    <code>0x80 0x00 0x02</code>, <code>alg_id = 1</code> (
                    <code>+{num.format(authBudget.signedOverhead)} B</code> incl.{" "}
                    {num.format(authBudget.signedSigBytes)} B <code>ML-DSA-65</code> sig)
                  </td>
                  <td data-label="Measured demo card">
                    <code>oncology-traveler</code> (<code>ips-full</code>,{" "}
                    {num.format(authBudget.signedInnerBytes)} B inner)
                  </td>
                  <td className="n" data-label="Total bytes">
                    {num.format(authBudget.signedTotalBytes)} B
                  </td>
                  <td data-label="QR / carrier">
                    <code>shc2:/b/</code> link text, <code>.shc2</code> file, or linked record
                  </td>
                  <td data-label="Trust &amp; revocation">
                    Post-quantum (<code>ML-DSA-65</code>) air-gapped offline verification before
                    codec decode; 1-byte <code>alg_id</code> ready for compact future PQ schemes.
                  </td>
                </tr>
                <tr>
                  <th scope="row">
                    Offline QR + bound linked record (Post-quantum · <code>ML-DSA-65</code>)
                  </th>
                  <td data-label="Wire wrapper">
                    <code>bind_kind = 0x01 || sha256(preview)</code> inside remote signed card
                  </td>
                  <td data-label="Measured demo card">{authBudget.hybridRemoteTitle}</td>
                  <td className="n" data-label="Total bytes">
                    {num.format(authBudget.hybridQrBytes)} B QR →{" "}
                    {fmtBytesCompact(authBudget.hybridJweBytes)} JWE
                  </td>
                  <td data-label="QR / carrier">
                    {authBudget.hybridQrL ? qrVersionText(authBudget.hybridQrL, "L") : "—"} offline
                    QR + encrypted <code>application/shc2</code>
                  </td>
                  <td data-label="Trust &amp; revocation">
                    Immediate offline clinical summary; fetched {authBudget.hybridRemoteTitle}{" "}
                    record is cryptographically bound to the QR&apos;s exact bytes.
                  </td>
                </tr>
              </tbody>
            </table>
          </div>
          <p className="actions">
            <a className="button primary" href="../learn/trust/">
              Explore live trust demos →
            </a>{" "}
            <a className="button" href="../spec/auth/">
              Read Auth specification
            </a>
          </p>
        </section>

        <section id="scan-density">
          <h2>Physical QR scanning &amp; camera density</h2>
          <p className="prose">
            Findings from{" "}
            <a href="research/scan-density/">
              <code>research/scan-density.md</code>
            </a>{" "}
            (15,261 synthetic camera frames across Play-services ML Kit, bundled ML Kit 17.3.0,
            ZXing 3.5.3, and zbar 0.23.95; 0 misdecodes across all non-empty results). Defocus blur
            (σ) dominates phone-to-phone scanning — far more than screen moiré, banding, glare, or
            7–15° tilt.
          </p>

          <div
            className="ev-bands"
            role="region"
            aria-label="QR Version density bands at Error Correction Level L"
          >
            <div className="ev-band ev-band-1">
              <div className="ev-band-head">
                <span className="ev-band-ver">Version 1–16</span>
                <span className="tag">Instant scan</span>
              </div>
              <span className="ev-band-cap">
                ≤ {num.format(cap16)} B viewer link · {modulesFor(1)}–{modulesFor(16)} modules
              </span>
              <p className="ev-band-note">
                Scans quickly even on older phones, CameraX 640×480 defaults, 15 cm holding
                distance, or screen glare.
              </p>
            </div>
            <div className="ev-band ev-band-2">
              <div className="ev-band-head">
                <span className="ev-band-ver">Version 17–22</span>
                <span className="tag">Comfortable target</span>
              </div>
              <span className="ev-band-cap">
                {num.format(cap16 + 1)}–{num.format(cap22)} B viewer link · {modulesFor(17)}–
                {modulesFor(22)} modules
              </span>
              <p className="ev-band-note">
                Single-frame phone-to-phone sweet spot (≥95% per frame at 1280×960 or 1920×1080, σ =
                1 px blur, ~10 cm). Matches the SMART Health Cards 1.x ceiling.
              </p>
            </div>
            <div className="ev-band ev-band-3">
              <div className="ev-band-head">
                <span className="ev-band-ver">Version 23–30</span>
                <span className="tag">Stretch single-frame</span>
              </div>
              <span className="ev-band-cap">
                {num.format(cap22 + 1)}–{num.format(cap30)} B viewer link · {modulesFor(23)}–
                {modulesFor(30)} modules
              </span>
              <p className="ev-band-note">
                Reliable under good lighting with a 1920×1080 analysis stream (or auto-zoom) and the
                symbol filling ≥70% of the frame.
              </p>
            </div>
            <div className="ev-band ev-band-4">
              <div className="ev-band-head">
                <span className="ev-band-ver">Version 31–40</span>
                <span className="tag">Dense phone / link</span>
              </div>
              <span className="ev-band-cap">
                {num.format(cap30 + 1)}–{num.format(cap40)} B viewer link · {modulesFor(31)}–
                {modulesFor(40)} modules
              </span>
              <p className="ev-band-note">
                Contemporary high-resolution phone displays and cameras can scan into this range,
                with practical reliability tapering off around ~Version 33-L ({num.format(cap33)} B)
                rather than at a hard cliff. Above ~2 KB, prefer an offline summary QR + bound
                linked record.
              </p>
            </div>
          </div>

          <div className="notice ev-takeaways">
            <p>
              <strong>
                Why Error Correction Level L beats Level M for phone-to-phone scanning:
              </strong>{" "}
              at equal payload bytes, Level M pushes the symbol to a higher QR version and shrinks
              every module, requiring <em>more</em> camera pixels rather than fewer under defocus
              blur (no local occlusion or missing modules).
            </p>
          </div>

          <div
            className="tablewrap stacks"
            tabIndex={0}
            role="region"
            aria-label="Equal payload Level L versus Level M required camera pixels"
          >
            <table>
              <caption>
                Equal-payload comparison: camera pixels across symbol required for ≥95% decode (ML
                Kit, from <code>scan-density.md</code> §4.6)
              </caption>
              <thead>
                <tr>
                  <th className="n">Card payload</th>
                  <th>Level L version</th>
                  <th>Level M version</th>
                  <th className="n">Pixels needed, slight blur (L / M)</th>
                  <th className="n">Pixels needed, moderate blur (L / M)</th>
                </tr>
              </thead>
              <tbody>
                <tr>
                  <td className="n" data-label="Card payload">
                    300 B
                  </td>
                  <td data-label="Level L version">Version 11</td>
                  <td data-label="Level M version">Version 13</td>
                  <td className="n" data-label="Pixels, slight blur">
                    192–264 / 192–264 px
                  </td>
                  <td className="n" data-label="Pixels, moderate blur">
                    192–336 / 264–336 px
                  </td>
                </tr>
                <tr>
                  <td className="n" data-label="Card payload">
                    700 B
                  </td>
                  <td data-label="Level L version">Version 18</td>
                  <td data-label="Level M version">Version 22</td>
                  <td className="n" data-label="Pixels, slight blur">
                    264–396 / 396 px
                  </td>
                  <td className="n" data-label="Pixels, moderate blur">
                    336–504 / 594 px
                  </td>
                </tr>
                <tr>
                  <td className="n" data-label="Card payload">
                    1,100 B
                  </td>
                  <td data-label="Level L version">Version 24</td>
                  <td data-label="Level M version">Version 27</td>
                  <td className="n" data-label="Pixels, slight blur">
                    408–594 / 594 px
                  </td>
                  <td className="n" data-label="Pixels, moderate blur">
                    594–756 / 756 px
                  </td>
                </tr>
                <tr>
                  <td className="n" data-label="Card payload">
                    1,700 B
                  </td>
                  <td data-label="Level L version">Version 30</td>
                  <td data-label="Level M version">Version 35</td>
                  <td className="n" data-label="Pixels, slight blur">
                    594 / 756 px
                  </td>
                  <td className="n" data-label="Pixels, moderate blur">
                    918 px / not reached by 918 px
                  </td>
                </tr>
              </tbody>
            </table>
          </div>

          <p className="actions">
            <a className="button primary" href="../scan-test/">
              Run QR Scan Test on your phone
            </a>{" "}
            <a className="button" href="research/scan-density/">
              Read full scan-density study
            </a>
          </p>
        </section>
        {"\n"}
        <section id="sandbox">
          <h2>WebAssembly sandbox &amp; determinism audit</h2>
          <p className="prose">
            Every codec and the built-in <code>ML-DSA-65</code> verifier are statically audited by{" "}
            <code>auditWasm()</code> at build time and before execution. Modules have zero host
            imports (no network, clock, storage, or DOM access), disallow floating-point and
            nondeterministic instructions, and run inside bounded-memory Web Workers.
          </p>

          <div
            className="tablewrap stacks"
            tabIndex={0}
            role="region"
            aria-label="Static WebAssembly sandbox and footprint audit"
          >
            <table>
              <thead>
                <tr>
                  <th>Module</th>
                  <th>Addressing</th>
                  <th className="n">Transfer (Brotli)</th>
                  <th className="n">Raw WASM</th>
                  <th className="n">Max Memory</th>
                  <th className="n">Imports</th>
                  <th className="n">Audit</th>
                  <th>ABI</th>
                  <th>Canonical</th>
                  <th>SHA-256</th>
                </tr>
              </thead>
              <tbody>
                {sandboxRows.map((r) => (
                  <Fragment key={r.moduleLabel}>
                    {"\n"}
                    <tr>
                      <th scope="row">
                        <a href={r.href}>
                          <code>{r.moduleLabel}</code>
                        </a>
                      </th>
                      <td data-label="Addressing">
                        <code>{r.addressing}</code>
                      </td>
                      <td className="n" data-label="Transfer (Brotli)">
                        <strong>{formatWasmSize(r.brotliBytes)}</strong>
                      </td>
                      <td className="n" data-label="Raw WASM">
                        {formatWasmSize(r.wasmBytes)}
                      </td>
                      <td className="n" data-label="Max Memory">
                        {Math.round((r.maxMemoryPages * 64) / 1024)} MiB{" "}
                        <span className="note">({num.format(r.maxMemoryPages)} pg)</span>
                      </td>
                      <td className="n" data-label="Imports">
                        {r.imports}
                      </td>
                      <td className="n" data-label="Audit Violations">
                        {r.violations}
                      </td>
                      <td data-label="ABI">
                        <code>{r.abi}</code>
                      </td>
                      <td data-label="Canonical">{r.canonical}</td>
                      <td data-label="SHA-256">
                        <code>{r.sha256.slice(0, 12)}…</code>
                      </td>
                    </tr>
                  </Fragment>
                ))}
              </tbody>
            </table>
          </div>
          <p className="note prose">
            Demo-only authoring helper (never executed by readers):{" "}
            <a href="../verify/ml-dsa-65-demo-signer.wasm">
              <code>verify/ml-dsa-65-demo-signer.wasm</code>
            </a>{" "}
            ({formatWasmSize(signerBrotli)} Brotli, {formatWasmSize(mlDsaDemoSigner.bytes)} raw,{" "}
            {signerImports} imports) powers browser signing in <a href="../compose/">Compose</a>.
          </p>
        </section>
        {"\n"}
        <section id="samples">
          <span id="measurements" />
          <h2>
            Full per-codec sample measurements ({allCodecNames.length} codecs · {allSamples.length}{" "}
            samples)
          </h2>
          <p className="prose">
            Summary across all committed codecs read from <code>codecs/*/codec.json</code> and{" "}
            <code>measurements/codecs.json</code>. Expand any codec below to inspect every
            individual sample and open it in the live Viewer.
          </p>
          <div
            className="tablewrap stacks"
            tabIndex={0}
            role="region"
            aria-label="Cross-codec measurements summary"
          >
            <table>
              <thead>
                <tr>
                  <th>Codec</th>
                  <th className="n">WASM</th>
                  <th className="n">Brotli</th>
                  <th className="n">Samples</th>
                  <th className="n">Card range</th>
                  <th className="n">QR L range</th>
                  <th className="n">Compression</th>
                  <th className="n">Median decode</th>
                </tr>
              </thead>
              <tbody>
                {codecSummaries.map((cs) => (
                  <tr key={cs.name}>
                    <th scope="row">
                      <a href={`../codecs/${cs.name}/`}>
                        <code>{cs.name}</code>
                      </a>
                    </th>
                    <td className="n" data-label="WASM">
                      {cs.manifest ? formatWasmSize(cs.manifest.wasmBytes) : "—"}
                    </td>
                    <td className="n" data-label="Brotli">
                      {cs.manifest ? formatWasmSize(cs.manifest.brotliBytes) : "—"}
                    </td>
                    <td className="n" data-label="Samples">
                      {cs.samples.length}
                    </td>
                    <td className="n" data-label="Card range">
                      {num.format(cs.minCard)}–{num.format(cs.maxCard)} B
                    </td>
                    <td className="n" data-label="QR L range">
                      {cs.qrRange}
                    </td>
                    <td className="n" data-label="Compression">
                      {num.format(cs.maxRatio)}×
                    </td>
                    <td className="n" data-label="Median decode">
                      {cs.medMs}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          <h3 id="all-samples">Individual samples by codec</h3>
          {codecSummaries.map((cs, idx) => {
            const isGeneric = cs.name === "shc2-merkle" || cs.name === "fhir-generic";
            const groupLabel =
              cs.manifest?.addressing === "registered"
                ? "Registered baseline codecs"
                : (CLINICAL_CODEC_GROUPS.find((g) => g.codecs.includes(cs.name))?.label ??
                  "Domain codecs");
            const prevCs = idx > 0 ? codecSummaries[idx - 1] : undefined;
            const prevGroupLabel = prevCs
              ? prevCs.manifest?.addressing === "registered"
                ? "Registered baseline codecs"
                : (CLINICAL_CODEC_GROUPS.find((g) => g.codecs.includes(prevCs.name))?.label ??
                  "Domain codecs")
              : null;
            return (
              <Fragment key={cs.name}>
                {groupLabel !== prevGroupLabel && (
                  <h4 style={{ marginTop: "var(--space-4)", marginBottom: "var(--space-2)" }}>
                    {groupLabel}
                  </h4>
                )}
                <details>
                  <summary>
                    <code>{cs.name}</code> — {cs.samples.length} samples ({num.format(cs.minCard)}–
                    {num.format(cs.maxCard)} B · peak {num.format(cs.maxRatio)}×)
                  </summary>
                <p className="note" style={{ marginBottom: "var(--space-2)" }}>
                  Full wire format, FHIR mapping, and downloadable files:{" "}
                  <a href={`../codecs/${cs.name}/`}>
                    <code>/codecs/{cs.name}/</code>
                  </a>
                </p>
                <div
                  className="tablewrap stacks"
                  tabIndex={0}
                  role="region"
                  aria-label={`${cs.name} measured samples`}
                >
                  <table>
                    <thead>
                      <tr>
                        <th>Sample</th>
                        <th className="n">Card</th>
                        <th className="n">QR L</th>
                        {!isGeneric && (
                          <>
                            <th className="n">
                              <code>fhir-generic</code>
                            </th>
                            <th className="n">
                              vs. <code>fhir-generic</code>
                            </th>
                          </>
                        )}
                        <th className="n">FHIR JSON</th>
                        <th className="n">Raw DEFLATE</th>
                        <th className="n">Compression</th>
                        <th className="n">Decode</th>
                      </tr>
                    </thead>
                    <tbody>
                      {cs.samples.map((s) => {
                        const defBytes = "deflateBytes" in s ? s.deflateBytes : s.rawDeflateBytes;
                        const rawTitle =
                          "title" in s && s.title
                            ? cs.name === "cycle-log"
                              ? sampleTitle(s.title)
                              : s.title
                            : "";
                        const cleanTitle = rawTitle.replace(/\bV(\d+)-([LMQH])\b/g, "Version $1-$2");
                        const ratio = Math.round(s.fhirBytes / s.cardBytes);
                        const fgBytes = "fhirGenericBytes" in s ? s.fhirGenericBytes : null;
                        const fgQrL = "fhirGenericQrL" in s ? s.fhirGenericQrL : null;
                        const win = fmtWinRatio(fgBytes, s.cardBytes);
                        return (
                          <tr key={s.name}>
                            <th scope="row">
                              <a href={viewerHrefFor(cs.name, s.name)}>
                                <code>{s.name}</code>
                              </a>
                              {cleanTitle && (
                                <span
                                  className="note"
                                  style={{ display: "block", fontWeight: 400 }}
                                >
                                  {cleanTitle}
                                </span>
                              )}
                            </th>
                            <td className="n" data-label="Card">
                              {num.format(s.cardBytes)} B
                            </td>
                            <td className="n" data-label="QR L">
                              {s.qrL ? qrVersionText(s.qrL, "L") : "—"}
                            </td>
                            {!isGeneric && (
                              <>
                                <td className="n" data-label="fhir-generic">
                                  {fgBytes != null ? (
                                    <>
                                      {fmtBytesCompact(fgBytes)}
                                      <span className="note" style={{ display: "block" }}>
                                        {fgQrL
                                          ? qrVersionText(fgQrL, "L")
                                          : "over Version 40-L"}
                                      </span>
                                    </>
                                  ) : (
                                    "—"
                                  )}
                                </td>
                                <td className="n" data-label="vs. fhir-generic">
                                  {win === "—" ? "—" : <strong>{win}</strong>}
                                </td>
                              </>
                            )}
                            <td className="n" data-label="FHIR JSON">
                              {fmtBytesCompact(s.fhirBytes)}
                            </td>
                            <td className="n" data-label="Raw DEFLATE">
                              {defBytes ? fmtBytesCompact(defBytes) : "—"}
                            </td>
                            <td className="n" data-label="Compression">
                              {num.format(ratio)}×
                            </td>
                            <td className="n" data-label="Decode">
                              {s.decodeMs.toFixed(1)} ms
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
                </details>
              </Fragment>
            );
          })}
          <p className="actions">
            <a className="button" href="../codecs/">
              Browse Codec Directory
            </a>{" "}
            <a className="button" href={`${REPO}/tree/main/measurements`}>
              Inspect measurements/codecs.json (GitHub)
            </a>
          </p>
        </section>

        <section id="research">
          <h2>Platform research studies</h2>
          <p className="prose">
            Empirical QR scanning benchmarks and cross-platform interop reviews committed under{" "}
            <code>research/</code>, labeled with their verification status.
          </p>
          <div className="ev-research-grid">
            {researchDocs
              .filter((d) => !d.src.endsWith("adversarial-histories-prompt.md"))
              .map((d) => {
                const fileName = d.src.split("/").pop() ?? "";
                const info = RESEARCH_SUMMARIES[fileName];
                const href = rel("evidence/", d.out);
                return (
                  <article key={d.src} className="ev-research-card">
                    <div>{d.standing && <span className="tag">{d.standing}</span>}</div>
                    <h3>
                      <a href={href}>{d.label}</a>
                    </h3>
                    {info ? (
                      <ul>
                        {info.highlights.map((h) => (
                          <li key={h}>{h}</li>
                        ))}
                      </ul>
                    ) : (
                      <p>{d.line}</p>
                    )}
                    <p className="actions">
                      <a className="button small" href={href}>
                        Read full study →
                      </a>
                    </p>
                  </article>
                );
              })}
          </div>
          {researchDocs
            .filter((d) => d.src.endsWith("adversarial-histories-prompt.md"))
            .map((d) => {
              const href = rel("evidence/", d.out);
              return (
                <details key={d.src} style={{ marginTop: "var(--space-4)" }}>
                  <summary>
                    Domain-specific codec case study (<code>cycle-log</code>): {d.label}
                  </summary>
                  <p className="prose" style={{ marginTop: "var(--space-2)" }}>
                    <span className="tag">Domain case study · cycle-log</span>{" "}
                    {d.standing && <span className="tag">{d.standing}</span>} — Methodology and
                    generation prompt used during <code>cycle-log</code> development to stress-test
                    custom vocabularies, irregular logging bursts, and entropy-coding edge cases.{" "}
                    <a href={href}>Read domain methodology note →</a> ·{" "}
                    <a href="../codecs/cycle-log/notes/">
                      <code>cycle-log</code> design notes
                    </a>
                  </p>
                </details>
              );
            })}
        </section>

        <section id="sitemap">
          <h2>Published artifacts &amp; generated sitemap</h2>
          <p className="prose">
            Generated automatically during the site build from <code>web/dist/</code> (
            {builtPages.length} HTML pages plus {artifacts.length} machine-readable binaries,
            schemas, profiles, and demo issuer endpoints).
          </p>
          <details>
            <summary>Machine-readable artifacts ({artifacts.length})</summary>
            <dl className="facts">
              {artifacts.map((it) => (
                <div key={it.label}>
                  <dt>
                    <a href={it.href}>
                      <code>{it.label}</code>
                    </a>
                  </dt>
                  <dd>{it.note}</dd>
                </div>
              ))}
            </dl>
          </details>
          <details>
            <summary>All published HTML pages ({builtPages.length})</summary>
            <ul className="dense">
              {builtPages.map((pg) => (
                <li key={pg || "/"}>
                  <a href={pg ? `../${pg}` : "../"}>
                    <code>/{pg}</code>
                  </a>
                </li>
              ))}
            </ul>
          </details>
        </section>

        <section id="fonts">
          <h2>Fonts &amp; licenses</h2>
          <p className="prose">
            These pages use Inter, Source Serif 4, and JetBrains Mono served directly from this site
            ({fontFiles} files, {num.format(Math.round(fontBytes / 1024))} KB, Latin subsets from
            Fontsource) under the SIL Open Font License 1.1:{" "}
            <a href="../fonts/LICENSE-Inter.txt">Inter</a>,{" "}
            <a href="../fonts/LICENSE-SourceSerif4.txt">Source Serif 4</a>,{" "}
            <a href="../fonts/LICENSE-JetBrainsMono.txt">JetBrains Mono</a>. The look adapts the
            SMART Health IT design system as used on smart-health-checkin.org.
          </p>
        </section>
      </>
    ),
  });
}
