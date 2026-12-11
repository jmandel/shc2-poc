/**
 * CodecsPage.tsx — declarative React 19 SSR pages for the platform Codec Directory (/codecs/)
 * and uniform per-codec hub pages (/codecs/raw/, /codecs/fhir-generic/, /codecs/cycle-log/,
 * and all other hash-addressed domain codecs).
 */
import { createElement, Fragment, type ReactNode } from "react";
import { existsSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { renderToStaticMarkup } from "react-dom/server";
import { REPO, renderStaticPageHtml } from "../../components/SiteLayout.tsx";
import { enhanceCodeBlocks } from "../../site/highlight.ts";
import { PAGE_NAMES, qrVersionText, TERMS } from "../../site/shared/terms.ts";
import { CLINICAL_CODEC_GROUPS, domainCodecRank } from "../../site/shared/codec-groups.ts";
import { capacity } from "../../site/shared/qrfit.ts";
import { CHECK_BYTES } from "../../../src/card.ts";
import { toLinkText } from "../../../src/transport.ts";
import type { BudgetStep } from "../../../src/budget.ts";
import { slugify, type Doc } from "../../site/docs.ts";
import {
  fmtSize,
  makeSharedScale,
  qrZoneFor,
  ScaleLegendBar,
  sharedScalePct,
  type PersonaRow,
  type SharedScale,
} from "./HomePage.tsx";
import type { SignedSampleCard } from "../../site/demo-issuer.ts";
import {
  getMeasuredSamples,
  loadCodecManifest,
  loadMeasurements,
  measureFhirGenericSamples,
  REPO_ROOT,
  type CodecManifest,
  type FhirGenericSampleRow,
  type MeasuredExtensionCodec,
  type MeasurementsFile,
  type MeasurementSample,
} from "../../../tools/codec-catalog.ts";

export {
  loadCodecManifest,
  loadMeasurements,
  measureFhirGenericSamples,
  type CodecManifest,
  type FhirGenericSampleRow,
  type MeasurementsFile,
  type MeasurementSample,
};

export type CodecManifestJson = CodecManifest;

const num = new Intl.NumberFormat("en-US");
const HERO = "copper-iud";
const WORDS = [
  "No",
  "One",
  "Two",
  "Three",
  "Four",
  "Five",
  "Six",
  "Seven",
  "Eight",
  "Nine",
  "Ten",
  "Eleven",
  "Twelve",
  "Thirteen",
  "Fourteen",
  "Fifteen",
  "Sixteen",
  "Seventeen",
  "Eighteen",
  "Nineteen",
  "Twenty",
];
const words = (n: number) => WORDS[n] ?? String(n);
const listJoin = (xs: string[]) =>
  xs.length <= 2 ? xs.join(" and ") : `${xs.slice(0, -1).join(", ")} and ${xs.at(-1)}`;
const qrText = (v: number | null) => (v ? `Version ${v}` : "none");

/** Encoding and custom-vocabulary stress-test fixtures within the 20 cycle-log sample records. */
const CYCLE_LOG_STRESS_FIXTURES = new Set<string>([
  "own-vocabulary",
  "wellness-diary",
  "timestamped",
  "bbt-exclusions-and-fever",
  "text-tags",
  "offline-displays",
]);

function hasFshProfiles(name: string): boolean {
  return existsSync(join(REPO_ROOT, "codecs", name, "profiles", "profiles.json"));
}

export type CodecTabId =
  | "overview"
  | "model"
  | "format"
  | "mapping"
  | "examples"
  | "tools"
  | "profiles"
  | "notes";

/**
 * Uniform top tab bar rendered on every codec hub (/codecs/<name>/) and its sub-pages
 * (/codecs/<name>/{format,mapping,profiles,notes}/).
 * `base` is "" on the hub page itself and "../" on direct sub-pages.
 */
export function CodecTabs({
  name,
  active,
  base,
}: {
  name: string;
  active: CodecTabId;
  base: string;
}) {
  const isCycleLog = name === "cycle-log";
  const hasClosedProfiles = isCycleLog || hasFshProfiles(name);
  const examplesAnchor = isCycleLog
    ? "#sample-files"
    : name === "fhir-generic"
      ? "#benchmarks"
      : "#samples";
  const tabs: { id: CodecTabId; label: string; href: string }[] = [
    { id: "overview", label: "Overview", href: base || "./" },
    { id: "model", label: "Model", href: `${base}model.d.ts.txt` },
    { id: "format", label: "Format", href: `${base}format/` },
    { id: "mapping", label: "FHIR Mapping", href: `${base}mapping/` },
    { id: "examples", label: "Examples", href: `${base}${examplesAnchor}` },
  ];
  if (isCycleLog) {
    tabs.push(
      { id: "tools", label: "Tools", href: `${base}#tools` },
      { id: "profiles", label: "Profiles", href: `${base}profiles/` },
      { id: "notes", label: "Notes", href: `${base}notes/` },
    );
  } else if (hasClosedProfiles) {
    tabs.push({ id: "profiles", label: "Profiles", href: `${base}profiles/` });
  }
  return (
    <nav className="codec-tabs" aria-label={`${name} sections`}>
      {tabs.map((t) => (
        <a key={t.id} href={t.href} aria-current={t.id === active ? "page" : undefined}>
          {t.label}
        </a>
      ))}
    </nav>
  );
}

export function codecTabs(opts: { name: string; active: CodecTabId; base: string }): string {
  return renderToStaticMarkup(<CodecTabs {...opts} />);
}

export interface PublishedCodecEntry {
  id: number;
  name: string;
  builtin?: boolean;
  sha256: string;
  bytes: number;
  summary: string;
  module: string;
  moduleBySha256: string;
  documents: string;
  canonical: boolean;
}

export interface HashAddressedCodecEntry {
  name: string;
  title: string;
  paradigm: string;
  sha256: string;
  bytes: number;
  summary: string;
  moduleBySha256: string;
  documents: string;
  canonical: boolean;
}

const decodeEntities = (s: string) =>
  s
    .replace(/<[^>]+>/g, "")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, "&");

function anchorOpenTag(href: string): string {
  return renderToStaticMarkup(<a href={href} />).replace(/><\/a>$/, "");
}

/**
 * Render a codec's README.md for embedding inside its hub page (/codecs/<name>/).
 * Strips the leading h1, shifts remaining headings down by one level, rewrites relative links
 * to published site URLs or GitHub, and wraps tables in accessible scrolling containers.
 */
export function renderCodecReadme(
  md: string,
  opts: { name: string; localFiles?: string[]; wasmHref?: string },
): string {
  const { name, localFiles = [], wasmHref } = opts;
  const localSet = new Set(localFiles);
  let html: string = Bun.markdown.html(md);

  html = html.replace(/<h1(?:\s[^>]*)?>[\s\S]*?<\/h1>\s*/, "");

  const seenIds = new Map<string, number>();
  html = html.replace(/<h([2-6])>([\s\S]*?)<\/h\1>/g, (_m, lvlStr: string, inner: string) => {
    const lvl = Math.min(6, Number(lvlStr) + 1);
    const base = `spec-${slugify(decodeEntities(inner)) || "section"}`;
    const n = seenIds.get(base) ?? 0;
    seenIds.set(base, n + 1);
    const id = n ? `${base}-${n}` : base;
    return renderToStaticMarkup(
      createElement(`h${lvl}`, { id, dangerouslySetInnerHTML: { __html: inner } }),
    );
  });

  const blocks: string[] = [];
  html = html.replace(/<pre>[\s\S]*?<\/pre>/g, (m) => `\u0000${blocks.push(m) - 1}\u0000`);

  html = html.replace(/<a href="([^"]+)"/g, (m, rawHref: string) => {
    const href = rawHref.replace(/&amp;/g, "&");
    if (/^[a-z]+:|^#|^\//i.test(href)) return m;
    const [rawPath, frag] = href.split("#") as [string, string | undefined];
    const clean = rawPath.replace(/^\.\//, "");
    const suffix = frag ? `#${frag}` : "";
    if (!clean) return m;
    if (clean === "model.d.ts") return anchorOpenTag(`model.d.ts.txt${suffix}`);
    if (
      (clean === "budget.ts" || clean === "from-bundle.ts") &&
      existsSync(join(REPO_ROOT, "codecs", name, clean))
    ) {
      return anchorOpenTag(`${clean}.txt${suffix}`);
    }
    if (clean === "FORMAT.md") return anchorOpenTag("format/");
    if (clean === "MAPPING.md") return anchorOpenTag("mapping/");
    if (clean === "NOTES.md" && name === "cycle-log") return anchorOpenTag("notes/");
    if ((clean === "profiles/" || clean === "profiles/README.md") && hasFshProfiles(name)) {
      return anchorOpenTag(`profiles/${suffix}`);
    }
    if (clean === "profiles/profiles.json" && hasFshProfiles(name)) {
      return anchorOpenTag(`profiles/profiles.json${suffix}`);
    }
    if (clean === `${name}.wasm`) return anchorOpenTag(`${wasmHref ?? `${name}.wasm`}${suffix}`);
    if (localSet.has(clean)) return anchorOpenTag(`${clean}${suffix}`);
    const specMatch = /^(?:\.\.\/)+spec\/([a-z0-9-]+)\.md$/.exec(clean);
    if (specMatch) return anchorOpenTag(`../../spec/${specMatch[1]}/`);
    const docsMatch = /^(?:\.\.\/)+docs\/([a-z0-9-]+)\.md$/.exec(clean);
    if (docsMatch) {
      if (docsMatch[1] === "making-a-codec") return anchorOpenTag("../../build/codec/making-a-codec/");
      if (docsMatch[1] === "model-dts-guide") return anchorOpenTag("../../build/codec/schema-guide/");
      if (docsMatch[1] === "visualization-guide") {
        return anchorOpenTag("../../build/codec/visualization-guide/");
      }
      return anchorOpenTag(`../../learn/${docsMatch[1]}/`);
    }
    if (clean.startsWith("../")) {
      const resolved = clean.replace(/^(?:\.\.\/)+/, "");
      return anchorOpenTag(`${REPO}/blob/main/${resolved}${suffix}`);
    }
    return anchorOpenTag(`${REPO}/blob/main/codecs/${name}/${clean}${suffix}`);
  });

  html = html.replace(/\u0000(\d+)\u0000/g, (_m, n) => blocks[Number(n)]!);
  html = enhanceCodeBlocks(html);

  let heading = `${name} overview`;
  const seenTables = new Map<string, number>();
  html = html.replace(
    /<h[2-6] id="[^"]*">([\s\S]*?)<\/h[2-6]>|<table>[\s\S]*?<\/table>/g,
    (m, inner: string | undefined) => {
      if (inner !== undefined) {
        heading = decodeEntities(inner).trim();
        return m;
      }
      const n = (seenTables.get(heading) ?? 0) + 1;
      seenTables.set(heading, n);
      const label = `Table: ${heading}${n > 1 ? ` (${n})` : ""}`;
      return renderToStaticMarkup(
        <div
          className="tablewrap"
          tabIndex={0}
          role="region"
          aria-label={label}
          dangerouslySetInnerHTML={{ __html: `\n${m}\n` }}
        />,
      );
    },
  );

  return html;
}

export function renderExtensionReadme(md: string, ext: MeasuredExtensionCodec): string {
  return renderCodecReadme(md, { name: ext.name, wasmHref: `../sha256/${ext.sha256}.wasm` });
}

/** Compact, mobile-friendly WASM module size label (e.g. "6.67 MiB", "51.2 KB", "8,400 B"). */
export function formatWasmSize(bytes: number): string {
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(2)} MiB`;
  if (bytes >= 10_000) return `${(bytes / 1000).toFixed(1)} KB`;
  return `${num.format(bytes)} B`;
}

/** Compressed transfer-first KiB/MiB label (e.g. "226 KiB", "275 KiB", "6.4 KiB"). */
export function formatTransferKiB(bytes: number): string {
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(2)} MiB`;
  if (bytes >= 100 * 1024) return `${Math.round(bytes / 1024)} KiB`;
  if (bytes >= 1024) return `${(bytes / 1024).toFixed(1)} KiB`;
  return `${num.format(bytes)} B`;
}

interface MerkleRuntimeSizes {
  decodeBrotliBytes: number;
  decodeRawBytes: number;
  encodeBrotliBytes: number;
  encodeRawBytes: number;
  decodeSha256: string;
  manifestsByDomain: Map<string, { sha256: string; overlayBytes: number; id?: string }>;
}

let cachedMerkleSizes: MerkleRuntimeSizes | null = null;

function getMerkleRuntimeSizes(): MerkleRuntimeSizes {
  if (cachedMerkleSizes) return cachedMerkleSizes;
  const safeSize = (rel: string, fallback: number) => {
    const p = join(REPO_ROOT, rel);
    return existsSync(p) ? statSync(p).size : fallback;
  };
  const decodeRawBytes = safeSize("web/generated/wasm/shc2-merkle-decode.wasm", 767_512);
  const decodeBrotliBytes = safeSize("web/generated/wasm/shc2-merkle-decode.wasm.br", 231_302);
  const encodeRawBytes = safeSize("web/generated/wasm/shc2-merkle-encode.wasm", 940_423);
  const encodeBrotliBytes = safeSize("web/generated/wasm/shc2-merkle-encode.wasm.br", 281_620);

  const manifestsByDomain = new Map<string, { sha256: string; overlayBytes: number; id?: string }>();
  let decodeSha256 = "";
  try {
    const reg = JSON.parse(readFileSync(join(REPO_ROOT, "registry.json"), "utf8")) as {
      merkle?: {
        decoderSha256?: string;
        manifests?: { domain: string; id?: string; sha256: string; overlayBytes?: number }[];
      };
    };
    decodeSha256 = reg.merkle?.decoderSha256 ?? "";
    for (const m of reg.merkle?.manifests ?? []) {
      manifestsByDomain.set(m.domain, {
        sha256: m.sha256,
        overlayBytes: m.overlayBytes ?? 0,
        ...(m.id ? { id: m.id } : {}),
      });
    }
  } catch {
    // ignore
  }
  cachedMerkleSizes = {
    decodeBrotliBytes,
    decodeRawBytes,
    encodeBrotliBytes,
    encodeRawBytes,
    decodeSha256,
    manifestsByDomain,
  };
  return cachedMerkleSizes;
}

function qrRangeText(samples: { qrL: number | null }[]): string {
  const qs = samples.map((s) => s.qrL).filter((v): v is number => v != null);
  if (!qs.length) return "—";
  const lo = Math.min(...qs);
  const hi = Math.max(...qs);
  return lo === hi ? qrVersionText(lo, "L") : `Version ${lo}–${hi} (L)`;
}

function medianMs(name: string): string {
  const samples = getMeasuredSamples(loadMeasurements(), name);
  if (!samples.length) return "—";
  const times = samples.map((s) => s.decodeMs).sort((a, b) => a - b);
  const mid = times[Math.floor(times.length / 2)]!;
  return `${mid.toFixed(1)} ms`;
}

function SignedSampleBadge({ signed }: { signed?: SignedSampleCard }) {
  if (!signed || signed.authMode === "unsigned") return null;
  const qr = signed.qrL != null ? ` · ${qrVersionText(signed.qrL, "L")}` : "";
  const label =
    signed.authMode === "es384"
      ? `Signed demo: ES384 · ${num.format(signed.cardBytes)} B${qr}`
      : `Signed demo: ML-DSA-65 hash-list · ${num.format(signed.cardBytes)} B${qr}`;
  return (
    <span className="note" style={{ display: "block", fontWeight: 400 }}>
      {label}
    </span>
  );
}

interface UnifiedCodecItem {
  idAttr: string;
  name: string;
  title: string;
  isUniversal?: boolean;
  addressBadgeText: string;
  addressCell: ReactNode;
  paradigm: string;
  fhirVersion: string;
  summary: string;
  tier1Desc?: string;
  wasmBytes: number;
  sampleCount: number;
  minCard: number | null;
  maxCard: number | null;
  qrRange: string;
  minRatio: number | null;
  maxRatio: number | null;
  featuredCardBytes: number | null;
  featuredFhirBytes: number | null;
  featuredDeflateBytes: number | null;
  featuredQrL: number | null;
  featuredRatio: number | null;
  featuredDetail: string;
  sha256: string;
  wasmHref: string;
  viewerHref: string;
}

function Tier1BaselineCard({ item }: { item: UnifiedCodecItem }) {
  const isFg = item.name === "fhir-generic";
  const wasmLabel = item.wasmBytes === 0 ? "0 B (built-in)" : formatWasmSize(item.wasmBytes);
  const qrBytesLabel =
    item.minCard != null && item.maxCard != null
      ? item.minCard === item.maxCard
        ? `${num.format(item.minCard)} B`
        : `${num.format(item.minCard)}–${num.format(item.maxCard)} B`
      : "Verbatim";
  const ratioLabel = !isFg
    ? "1× pass-through"
    : item.minRatio != null && item.maxRatio != null && item.minRatio !== item.maxRatio
      ? `${num.format(item.minRatio)}×–${num.format(item.maxRatio)}×`
      : item.maxRatio != null
        ? `up to ${num.format(item.maxRatio)}×`
        : "10×–27×";

  return (
    <article className={`tier1-card${isFg ? " is-universal" : ""}`} id={item.idAttr}>
      <div className="tier1-card-top">
        <h3>
          <a href={`${item.name}/`}>{item.title}</a>
        </h3>
        <span className={`addr-badge ${isFg ? "addr-uni" : "addr-hash"}`}>
          {item.addressBadgeText}
        </span>
      </div>
      <p className="tier1-desc">{item.tier1Desc ?? item.summary}</p>
      <div className="tier1-specs">
        <div className="tier1-spec" title={`${num.format(item.wasmBytes)} B`}>
          <span className="tier1-spec-k">WASM:</span>
          <span className="tier1-spec-v">{wasmLabel}</span>
        </div>
        <div className="tier1-spec">
          <span className="tier1-spec-k">Typical QR:</span>
          <span className="tier1-spec-v">{qrBytesLabel}</span>
        </div>
        <div className="tier1-spec">
          <span className="tier1-spec-k">Ratio:</span>
          <span className="tier1-spec-v">{ratioLabel}</span>
        </div>
      </div>
      <div className="tier1-foot">
        {isFg ? (
          <a className="button small primary" href={item.viewerHref}>
            Try in Viewer →
          </a>
        ) : (
          <a className="tile-open" href={item.viewerHref}>
            Try in Viewer →
          </a>
        )}
        <span className="tile-links">
          <a className="tile-hub" href={`${item.name}/`}>
            Overview
          </a>
          {" · "}
          <a className="tile-hub" href={`${item.name}/format/`}>
            Format
          </a>
          {item.wasmHref && (
            <>
              {" · "}
              <a className="tile-hub" href={item.wasmHref} download={`${item.name}.wasm`}>
                WASM
              </a>
            </>
          )}
        </span>
      </div>
    </article>
  );
}

function DomainDensityTile({ item, scale }: { item: UnifiedCodecItem; scale: SharedScale }) {
  const cardBytes = item.featuredCardBytes ?? item.minCard ?? 420;
  const fhirBytes = item.featuredFhirBytes ?? cardBytes * (item.maxRatio ?? 25);
  const deflateBytes = item.featuredDeflateBytes ?? Math.round(fhirBytes * 0.14);
  const ratio = item.featuredRatio ?? item.maxRatio ?? Math.max(1, Math.round(fhirBytes / cardBytes));
  const cardPct = sharedScalePct(cardBytes);
  const deflatePct = sharedScalePct(deflateBytes);
  const fhirPct = sharedScalePct(fhirBytes);
  const spanLeft = Math.min(cardPct, fhirPct);
  const spanWidth = Math.max(0.5, Math.abs(fhirPct - cardPct));
  const zone = qrZoneFor(cardBytes, scale);
  const chipText =
    item.featuredQrL != null ? `${zone.label} · ${qrVersionText(item.featuredQrL, "L")}` : zone.label;

  return (
    <article className="qr-tile" id={item.idAttr}>
      <div className="qr-tile-top">
        <h3>
          <a href={`${item.name}/`}>{item.title}</a>
        </h3>
        <span className="addr-badge addr-hash">{item.addressBadgeText}</span>
      </div>
      <p className="qr-tile-sub">
        <code>{item.name}</code> · {item.featuredDetail}
      </p>
      <div className="qr-tile-metrics">
        <span className="metric-ratio">
          <b>{num.format(ratio)}×</b> smaller
        </span>
        <span className="qr-ver-group">
          <span className="mono metric-flow">
            {fmtSize(fhirBytes)} → <b>{num.format(cardBytes)} B</b>
          </span>
          <span className={`zone-chip ${zone.cls}`}>{chipText}</span>
        </span>
      </div>
      <div className="comp-meter" aria-hidden="true">
        <div className="comp-track">
          <div className="comp-zones">
            <span className="comp-zone z-screen" style={{ left: 0, width: `${scale.screenPct.toFixed(2)}%` }} />
            <span
              className="comp-zone z-paper"
              style={{
                left: `${scale.screenPct.toFixed(2)}%`,
                width: `${(scale.densePct - scale.screenPct).toFixed(2)}%`,
              }}
            />
            <span
              className="comp-zone z-qrmax"
              style={{
                left: `${scale.densePct.toFixed(2)}%`,
                width: `${(scale.qrMaxPct - scale.densePct).toFixed(2)}%`,
              }}
            />
          </div>
          <i className="comp-ref ref-screen" style={{ left: `${scale.screenPct.toFixed(2)}%` }} />
          <i className="comp-ref ref-paper" style={{ left: `${scale.densePct.toFixed(2)}%` }} />
          <i className="comp-ref ref-qrmax" style={{ left: `${scale.qrMaxPct.toFixed(2)}%` }} />
          <span
            className="comp-span"
            style={{ left: `${spanLeft.toFixed(2)}%`, width: `${spanWidth.toFixed(2)}%` }}
          />
          <i className="comp-fhir" style={{ left: `${fhirPct.toFixed(2)}%` }} />
          <i className="comp-deflate" style={{ left: `${deflatePct.toFixed(2)}%` }} />
          <i className="comp-card-dot" style={{ left: `${cardPct.toFixed(2)}%` }} />
        </div>
        <div className="comp-axis">
          <span className="ax-lo">100 B</span>
          <span className="ax-qr" style={{ left: `${scale.qrMaxPct.toFixed(2)}%` }}>
            QR max
          </span>
          <span className="ax-hi">3 MB</span>
        </div>
      </div>
      <div className="qr-tile-foot">
        <a className="tile-open" href={item.viewerHref}>
          Open in Viewer →
        </a>
        <span className="tile-links">
          <a className="tile-hub" href={`${item.name}/`}>
            Overview
          </a>
          {" · "}
          <a className="tile-hub" href={`${item.name}/format/`}>
            Format
          </a>
          {item.wasmHref && (
            <>
              {" · "}
              <a className="tile-hub" href={item.wasmHref} download={`${item.name}.wasm`}>
                WASM
              </a>
            </>
          )}
        </span>
      </div>
    </article>
  );
}

function CodecComparisonRow({ item }: { item: UnifiedCodecItem }) {
  const showProfiles = item.name === "cycle-log" || hasFshProfiles(item.name);
  return (
    <tr>
      <th scope="row">
        <a href={`${item.name}/`}>
          <code>{item.name}</code>
        </a>
        <span className="note" style={{ display: "block", fontWeight: 400 }}>
          {item.title}
        </span>
      </th>
      <td data-label="Addressing">{item.addressCell}</td>
      <td data-label="FHIR">{item.fhirVersion}</td>
      <td className="n" data-label="Transfer size" title={`${num.format(item.wasmBytes)} B compressed`}>
        {item.wasmBytes === 0 ? "built-in (0 B)" : formatTransferKiB(item.wasmBytes)}
      </td>
      <td className="n" data-label="Samples">
        {item.sampleCount}
      </td>
      <td className="n" data-label="Card bytes">
        {item.minCard != null && item.maxCard != null
          ? `${num.format(item.minCard)}–${num.format(item.maxCard)} B`
          : "—"}
      </td>
      <td className="n" data-label="QR L range">
        {item.qrRange}
      </td>
      <td className="n" data-label="Compression">
        {item.maxRatio != null ? `${num.format(item.maxRatio)}×` : "—"}
      </td>
      <td data-label="Docs">
        <a href={`${item.name}/format/`}>Format</a> · <a href={`${item.name}/mapping/`}>Mapping</a>
        {showProfiles && (
          <>
            {" "}
            · <a href={`${item.name}/profiles/`}>Profiles</a>
          </>
        )}
      </td>
      <td data-label="Pack">
        {item.sha256 ? (
          <a href={item.isUniversal ? "../packs/" : `../packs/#${item.name}`}>
            Verified pack →
          </a>
        ) : (
          "—"
        )}
      </td>
    </tr>
  );
}

const CODECS_FILTER_SCRIPT = `(function(){var bar=document.querySelector("[data-codec-filter-bar]");if(!bar)return;var btns=bar.querySelectorAll("[data-cat-filter]");var groups=document.querySelectorAll("[data-codec-group]");btns.forEach(function(btn){btn.addEventListener("click",function(e){var cat=btn.getAttribute("data-cat-filter");if(!cat||!groups.length)return;e.preventDefault();btns.forEach(function(b){var on=b===btn;b.classList.toggle("is-active",on);b.setAttribute("aria-pressed",on?"true":"false");});groups.forEach(function(g){g.hidden=cat!=="all"&&g.getAttribute("data-codec-group")!==cat;});});});})();`;

const SHORT_GROUP_PILL: Record<string, string> = {
  "summaries-directives": "Patient Summaries & Directives",
  "logs-waveforms": "Longitudinal Logs & Waveforms",
  "specialty-genomics": "Specialty & Genomics",
};

/** The platform Codec Directory & Registry (/codecs/). */
export function codecsDirectoryPage(opts: {
  note: string;
  published: PublishedCodecEntry[];
  fhirGenericSamples?: FhirGenericSampleRow[];
  cycleLog: HashAddressedCodecEntry;
  cycleLogRows: PersonaRow[];
  extensions?: MeasuredExtensionCodec[];
  signedSamples?: Record<string, SignedSampleCard>;
}): string {
  const {
    note,
    published,
    fhirGenericSamples = [],
    cycleLog,
    cycleLogRows,
    extensions = [],
    signedSamples,
  } = opts;
  void note;
  const measurements = loadMeasurements();
  const sharedScale = makeSharedScale();

  const isUniversalCodec = (name: string): boolean => name === "shc2-merkle" || name === "fhir-generic";
  const baselineOrder = (name: string): number =>
    isUniversalCodec(name) ? 0 : name === "raw" ? 1 : 2;
  const orderedPublished = [...published].sort(
    (a, b) => baselineOrder(a.name) - baselineOrder(b.name) || a.id - b.id,
  );

  const registeredItems: UnifiedCodecItem[] = orderedPublished.map((c) => {
    const idHex = `0x${c.id.toString(16).padStart(2, "0")}`;
    const isUniversal = isUniversalCodec(c.name);
    const manifest = loadCodecManifest(isUniversal ? "fhir-generic" : c.name);
    const ms = getMeasuredSamples(measurements, isUniversal ? "fhir-generic" : c.name);
    const fgFeatured =
      isUniversal
        ? (fhirGenericSamples.find((s) => s.name === "childhood-immunizations-2020") ??
          fhirGenericSamples[0])
        : undefined;
    const fgFeaturedSigned = fgFeatured
      ? signedSamples?.[`fhir-generic/${fgFeatured.name}`]
      : undefined;
    const minCard = ms.length ? Math.min(...ms.map((s) => s.cardBytes)) : null;
    const maxCard = ms.length ? Math.max(...ms.map((s) => s.cardBytes)) : null;
    const ratios = ms.map((s) => Math.round(s.fhirBytes / s.cardBytes));
    const minRatio = ratios.length ? Math.min(...ratios) : null;
    const maxRatio = ratios.length ? Math.max(...ratios) : null;
    return {
      idAttr: `codec-${c.id}`,
      name: c.name,
      title:
        c.name === "raw"
          ? "Raw Bytes Identity"
          : c.name === "shc2-merkle"
            ? "Unified Merkle v1 (SH2 / MKV1)"
            : c.name === "fhir-generic"
              ? "Universal FHIR Bundle"
              : c.name,
      isUniversal,
      addressBadgeText: `${c.name} · Registry ID ${c.id}`,
      addressCell: (
        <>
          ID {c.id} (<code>{idHex}</code>){c.builtin ? " · built-in" : ""}
        </>
      ),
      paradigm:
        c.name === "raw"
          ? "Arbitrary raw bytes (0 B WASM)"
          : c.name === "shc2-merkle"
            ? "Single fixed decoder WASM + content-addressed MKV1 pure-data packs"
            : c.name === "fhir-generic"
              ? "Pure-Spec v3 engine (SpecDict-2M + Brotli-11 / LZMA1)"
              : "Registered baseline",
      fhirVersion: manifest?.fhirVersion ?? "4.0.1",
      summary: c.summary,
      tier1Desc:
        c.name === "shc2-merkle"
          ? "One fixed ~226 KiB (Brotli) lossless FHIR decoder parameterized by permissionless content-addressed MKV1 knowledge packs — zero per-card arbitrary WASM."
          : c.name === "fhir-generic"
            ? "Any FHIR R4–R6 Bundle with zero custom schema work — universal A0 baseline under unified shc2-merkle (id 3)."
            : c.name === "raw"
              ? "Carries arbitrary binary payloads or verbatim UTF-8 FHIR JSON directly under the SHC2 card envelope with zero WebAssembly download."
              : c.summary,
      wasmBytes: isUniversal ? getMerkleRuntimeSizes().decodeBrotliBytes : c.bytes,
      sampleCount: ms.length,
      minCard,
      maxCard,
      qrRange: qrRangeText(ms),
      minRatio,
      maxRatio,
      featuredCardBytes: fgFeatured?.zstdDefaultCardBytes ?? minCard,
      featuredFhirBytes: fgFeatured?.origJsonBytes ?? null,
      featuredDeflateBytes: fgFeatured?.deflateOrigBytes ?? null,
      featuredQrL: fgFeatured?.qrL ?? null,
      featuredRatio: maxRatio,
      featuredDetail:
        isUniversal ? "Any FHIR R4–R6 Bundle + 15 MKV1 domain packs" : "0 B WASM · 1× verbatim pass-through",
      sha256: c.sha256,
      wasmHref: c.module ? `../${c.module}` : "",
      viewerHref: fgFeaturedSigned
        ? `../view/${toLinkText(fgFeaturedSigned.cardRaw, "#")}`
        : fgFeatured
          ? `../view/${fgFeatured.linkHash}`
          : `${c.name === "shc2-merkle" ? "../packs/" : `${c.name}/`}`,
    };
  });

  const clManifest = loadCodecManifest("cycle-log");
  const clMinCard = cycleLogRows.length ? Math.min(...cycleLogRows.map((r) => r.cardBytes)) : null;
  const clMaxCard = cycleLogRows.length ? Math.max(...cycleLogRows.map((r) => r.cardBytes)) : null;
  const clRatios = cycleLogRows.map((r) => Math.round(r.bundleBytes / r.cardBytes));
  const clMinRatio = clRatios.length ? Math.min(...clRatios) : null;
  const clMaxRatio = clRatios.length ? Math.max(...clRatios) : null;
  const clFeatured = cycleLogRows.find((r) => r.name === "copper-iud") ?? cycleLogRows[0];
  const clFeaturedSigned = clFeatured ? signedSamples?.[`cycle-log/${clFeatured.name}`] : undefined;

  const domainItems: UnifiedCodecItem[] = [
    {
      idAttr: "ext-cycle-log",
      name: "cycle-log",
      title: cycleLog.title,
      addressBadgeText: "MKV1 pack · domain",
      addressCell: (
        <>
          <code>MKV1</code> · sha256
        </>
      ),
      paradigm: cycleLog.paradigm,
      fhirVersion: clManifest?.fhirVersion ?? "4.0.1",
      summary: cycleLog.summary,
      wasmBytes: cycleLog.bytes,
      sampleCount: cycleLogRows.length,
      minCard: clMinCard,
      maxCard: clMaxCard,
      qrRange: qrRangeText(cycleLogRows),
      minRatio: clMinRatio,
      maxRatio: clMaxRatio,
      featuredCardBytes: clFeatured?.cardBytes ?? clMinCard,
      featuredFhirBytes: clFeatured?.bundleBytes ?? null,
      featuredDeflateBytes: clFeatured?.deflateBytes ?? null,
      featuredQrL: clFeatured?.qrL ?? null,
      featuredRatio: clFeatured ? Math.round(clFeatured.bundleBytes / clFeatured.cardBytes) : clMaxRatio,
      featuredDetail: clFeatured
        ? `${num.format(clFeatured.entries)} resources · bleeding, BBT, mucus`
        : cycleLog.paradigm,
      sha256: cycleLog.sha256,
      wasmHref: `../${cycleLog.moduleBySha256}`,
      viewerHref: clFeatured
        ? `../view/${toLinkText(clFeaturedSigned?.cardRaw ?? clFeatured.firstBytes, "#")}`
        : "../view/#cycle-log/copper-iud",
    },
    ...extensions.map((ext): UnifiedCodecItem => {
      const manifest = loadCodecManifest(ext.name);
      const featured = ext.samples.find((s) => s.name === ext.featuredSample) ?? ext.samples[0]!;
      const featuredSigned = signedSamples?.[`${ext.name}/${featured.name}`];
      const minCard = Math.min(...ext.samples.map((s) => s.cardBytes));
      const maxCard = Math.max(...ext.samples.map((s) => s.cardBytes));
      const ratios = ext.samples.map((s) => Math.round(s.bundleBytes / s.cardBytes));
      const minRatio = Math.min(...ratios);
      const maxRatio = Math.max(...ratios);
      return {
        idAttr: `ext-${ext.name}`,
        name: ext.name,
        title: ext.title,
        addressBadgeText: "MKV1 pack · domain",
        addressCell: (
          <>
            <code>MKV1</code> · sha256
          </>
        ),
        paradigm: ext.paradigm,
        fhirVersion: manifest?.fhirVersion ?? "4.0.1",
        summary: ext.summary,
        wasmBytes: ext.wasmBytes,
        sampleCount: ext.samples.length,
        minCard,
        maxCard,
        qrRange: qrRangeText(ext.samples),
        minRatio,
        maxRatio,
        featuredCardBytes: featured.cardBytes,
        featuredFhirBytes: featured.bundleBytes,
        featuredDeflateBytes: featured.deflateBytes,
        featuredQrL: featured.qrL,
        featuredRatio: Math.round(featured.bundleBytes / featured.cardBytes),
        featuredDetail: `${num.format(featured.entries)} resources · ${ext.paradigm}`,
        sha256: ext.sha256,
        wasmHref: `../${ext.moduleBySha256}`,
        viewerHref: `../view/${toLinkText(featuredSigned?.cardRaw ?? featured.cardRaw, "#")}`,
      };
    }),
  ].sort((a, b) => domainCodecRank(a.name) - domainCodecRank(b.name) || a.name.localeCompare(b.name));

  const domainByName = new Map(domainItems.map((item) => [item.name, item]));
  const groupedCodecNames = new Set(CLINICAL_CODEC_GROUPS.flatMap((g) => g.codecs));
  const ungroupedDomainItems = domainItems.filter((item) => !groupedCodecNames.has(item.name));

  const allItems = [...registeredItems, ...domainItems];
  const domainCount = domainItems.length;

  return renderStaticPageHtml({
    title: `${PAGE_NAMES.codecs}: SMART Health Cards Lab`,
    description:
      "Directory of the unified Merkle v1 engine (shc2-merkle id 3), built-in raw (id 1), and 14 clinical domains backed by permissionless pure-data MKV1 packs.",
    current: "codecs",
    root: "../",
    mainClass: "docpage",
    bodyEndScript: CODECS_FILTER_SCRIPT,
    children: (
      <>
        <div className="pagehead">
          <p className="eyebrow">Clinical Use Cases · Powered by One Fixed Codec &amp; Pure-Data Packs</p>
          <h1>{PAGE_NAMES.codecs}</h1>
          <p className="lede">
            SHC2 separates three distinct concepts: <b>Codecs</b> (2 fixed protocol decoders in{" "}
            <a href="../registry.json">
              <code>registry.json</code>
            </a>
            : <code>shc2-merkle</code> id <code>3</code> and built-in <code>raw</code> id <code>1</code>),{" "}
            <b>Packs</b> (pure-data, SHA-256-addressed <a href="../packs/">MKV1</a> vocabularies, priors, and profile
            defaults — zero executable code), and <b>Domains</b> (the {domainCount} clinical use cases below combining
            FHIR profiles, sample records, sender-side thinning, and a domain pack).
          </p>
        </div>
        {"\n"}
        <section id="directory">
          <div className="tier-head">
            <div className="tier-head-left">
              <h2>Protocol Codecs ({published.length})</h2>
              <span className="tier-kicker">
                Fixed decoders pinned in registry.json — zero custom WASM per domain
              </span>
            </div>
          </div>
          <div className="card-grid card-grid-2">
            {registeredItems.map((item) => (
              <Tier1BaselineCard key={item.name} item={item} />
            ))}
          </div>
        </section>
        {"\n"}
        <section id="hash-addressed">
          <div className="tier-head">
            <div className="tier-head-left">
              <h2>Clinical Domains ({domainCount})</h2>
              <span className="tier-kicker">FHIR profiles, samples, thinning &amp; MKV1 domain packs</span>
            </div>
            <div
              className="cat-pills"
              data-codec-filter-bar
              role="group"
              aria-label="Filter clinical domain codecs by category"
            >
              <a
                className="cat-pill is-active"
                href="#hash-addressed"
                data-cat-filter="all"
                aria-pressed="true"
              >
                All {domainCount}
              </a>
              {CLINICAL_CODEC_GROUPS.map((g) => (
                <a
                  key={g.id}
                  className="cat-pill"
                  href={`#group-${g.id}`}
                  data-cat-filter={g.id}
                  aria-pressed="false"
                >
                  {SHORT_GROUP_PILL[g.id] ?? g.label}
                </a>
              ))}
            </div>
          </div>
          <ScaleLegendBar scale={sharedScale} />
          {CLINICAL_CODEC_GROUPS.map((group) => {
            const items = group.codecs
              .map((name) => domainByName.get(name))
              .filter((x): x is UnifiedCodecItem => x !== undefined);
            if (!items.length) return null;
            return (
              <div
                key={group.id}
                id={`group-${group.id}`}
                data-codec-group={group.id}
                className="codec-group"
                style={{ marginTop: "var(--space-5)" }}
              >
                <div className="codec-group-head">
                  <h3>
                    {group.label} ({items.length})
                  </h3>
                  <p className="note">{group.description}</p>
                </div>
                <div className="qr-grid">
                  {items.map((item) => (
                    <DomainDensityTile key={item.name} item={item} scale={sharedScale} />
                  ))}
                </div>
              </div>
            );
          })}
          {ungroupedDomainItems.length > 0 && (
            <div className="qr-grid" style={{ marginTop: "var(--space-4)" }}>
              {ungroupedDomainItems.map((item) => (
                <DomainDensityTile key={item.name} item={item} scale={sharedScale} />
              ))}
            </div>
          )}
        </section>
        {"\n"}
        <section id="compare">
          <h2>All {allItems.length} codecs compared</h2>
          <div
            className="tablewrap stacks"
            tabIndex={0}
            role="region"
            aria-label="All codecs comparison table"
          >
            <table>
              <thead>
                <tr>
                  <th>Codec</th>
                  <th>Addressing</th>
                  <th>FHIR</th>
                  <th className="n">Transfer size</th>
                  <th className="n">Samples</th>
                  <th className="n">Card bytes</th>
                  <th className="n">QR L range</th>
                  <th className="n">Compression</th>
                  <th>Docs</th>
                  <th>Pack</th>
                </tr>
              </thead>
              <tbody>
                {allItems.map((item) => (
                  <CodecComparisonRow key={item.name} item={item} />
                ))}
              </tbody>
            </table>
          </div>
        </section>
        {"\n"}
        <section id="authoring">
          <h2>Publishing a new domain data pack</h2>
          <div className="prose">
            <p>
              Adding a clinical domain, national Implementation Guide, or regional formulary requires{" "}
              <strong>zero custom WebAssembly</strong> — publish tiny SHA-256-addressed pure-data{" "}
              <code>MKV1</code> overlays (typically 3–25 KiB Brotli) paired with closed FHIR R4
              profiles, TypeScript types (<code>model.d.ts</code>), and a FHIR-native viewer plugin.
              Benchmark your records against the A0 universal baseline first, then follow{" "}
              <a href="../spec/merkle-v1/extending/">Authoring MKV1 packs</a>, the{" "}
              <a href="../build/codec/making-a-codec/">domain pack playbook</a>,{" "}
              <a href="../build/codec/schema-guide/">schema guide</a>, and{" "}
              <a href="../build/codec/visualization-guide/">visualization guide</a>.
            </p>
            <p className="actions">
              <a className="button primary" href="../build/codec/">
                Publish a data pack
              </a>{" "}
              <a className="button" href="../packs/">
                Pack Explorer
              </a>{" "}
              <a className="button" href="../profiles/">
                Closed FHIR profiles
              </a>{" "}
              <a className="button" href="../spec/codec-abi/">
                Read WASM Engine ABI
              </a>{" "}
              <a className="button" href="../learn/codecs/">
                Engine &amp; data packs
              </a>
            </p>
          </div>
        </section>
      </>
    ),
  });
}

function OptionalMachineLinks({ name }: { name: string }) {
  const hasBudget = existsSync(join(REPO_ROOT, "codecs", name, "budget.ts"));
  const hasFromBundle = existsSync(join(REPO_ROOT, "codecs", name, "from-bundle.ts"));
  const hasProfiles = hasFshProfiles(name);
  return (
    <>
      {hasBudget && (
        <>
          {" "}
          ·{" "}
          <a href="budget.ts.txt">
            <code>budget.ts</code>
          </a>
        </>
      )}
      {hasFromBundle && (
        <>
          {" "}
          ·{" "}
          <a href="from-bundle.ts.txt">
            <code>from-bundle.ts</code>
          </a>
        </>
      )}
      {hasProfiles && (
        <>
          {" "}
          ·{" "}
          <a href="profiles/">
            <code>profiles/</code>
          </a>{" "}
          ·{" "}
          <a href="profiles/profiles.json">
            <code>profiles.json</code>
          </a>
        </>
      )}
    </>
  );
}

function FromBundleFactRow({ name }: { name: string }) {
  if (!existsSync(join(REPO_ROOT, "codecs", name, "from-bundle.ts"))) return null;
  return (
    <div>
      <dt>FHIR Bundle projection</dt>
      <dd>
        <a href="from-bundle.ts.txt">
          <code>from-bundle.ts</code>
        </a>{" "}
        — optional IG-aware adapter returning{" "}
        <code>{"{ model, clinicalUnmapped[], structuralIgnored[] }"}</code> (paste a FHIR Bundle in{" "}
        <a href="../../compose/">Compose</a> to try)
      </dd>
    </div>
  );
}

function ClosedProfilesFactRow({ name }: { name: string }) {
  if (!hasFshProfiles(name)) return null;
  return (
    <div>
      <dt>Closed FHIR profiles</dt>
      <dd>
        <a href="profiles/">Browse compiled StructureDefinitions, ValueSets &amp; FSH sources</a> ·{" "}
        <a href="profiles/profiles.json">
          <code>profiles.json</code>
        </a>{" "}
        · <a href="../../profiles/">All closed profiles</a>
      </dd>
    </div>
  );
}

export async function loadCodecBudgetSteps(
  name: string,
): Promise<readonly BudgetStep<unknown>[] | null> {
  const p = join(REPO_ROOT, "codecs", name, "budget.ts");
  if (!existsSync(p)) return null;
  const mod = (await import(pathToFileURL(p).href)) as {
    BUDGET_STEPS?: readonly BudgetStep<unknown>[];
  };
  return Array.isArray(mod.BUDGET_STEPS) && mod.BUDGET_STEPS.length > 0 ? mod.BUDGET_STEPS : null;
}

function lossKindPillLabel(step: BudgetStep<unknown>): string {
  if (step.lossKind === "lossless-semantic") return "Lossless";
  if (step.lossKind === "omission-only") {
    return step.id.includes("note") ? "Drop notes" : "Filter / trim";
  }
  if (step.lossKind === "coarsening") return "Reduce detail";
  return "Link offload";
}

function CodecBudgetDetails({
  name,
  steps,
}: {
  name: string;
  steps: readonly BudgetStep<unknown>[] | null;
}) {
  if (!steps?.length) return null;
  const seenKinds = new Set<string>();
  for (const s of steps) seenKinds.add(lossKindPillLabel(s));
  const distinctLossKinds = [...seenKinds].join(", ");
  return (
    <details className="codec-budget-details">
      <summary>
        QR size trimming (<code>fitToBudget</code>) — {steps.length} ordered{" "}
        {steps.length === 1 ? "step" : "steps"} ({distinctLossKinds})
      </summary>
      <div className="codec-budget-body">
        <p className="note">
          <a href={`../../compose/?codec=${name}`}>Try interactively in Card Composer →</a> ·
          Source:{" "}
          <a href="budget.ts.txt">
            <code>budget.ts</code>
          </a>
        </p>
        <div
          className="tablewrap"
          tabIndex={0}
          role="region"
          aria-label={`${name} QR size trimming steps`}
        >
          <table className="codec-budget-table">
            <thead>
              <tr>
                <th>Step</th>
                <th>Effect</th>
                <th>What it does</th>
              </tr>
            </thead>
            <tbody>
              {steps.map((step) => (
                <tr key={step.id}>
                  <th scope="row">
                    {step.label}
                    <span className="note" style={{ display: "block", fontWeight: 400 }}>
                      <code>{step.id}</code>
                    </span>
                  </th>
                  <td>
                    <span className="budget-pills">
                      <span className="tag">{lossKindPillLabel(step)}</span>
                      {step.setsSubsetted && (
                        <>
                          {" "}
                          <span className="tag budget-subsetted">SUBSETTED</span>
                        </>
                      )}
                    </span>
                  </td>
                  <td>{step.description}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </details>
  );
}

function ExportsCodeList({ exportsList }: { exportsList: string[] }) {
  return (
    <>
      {exportsList.map((e, i) => (
        <Fragment key={e}>
          {i > 0 && ", "}
          <code>{e}</code>
        </Fragment>
      ))}
    </>
  );
}

/** Per-codec hub page for a hash-addressed domain codec (/codecs/<name>/). */
export async function extensionCodecHubPage(opts: {
  ext: MeasuredExtensionCodec;
  readmeHtml: string;
  signedSamples?: Record<string, SignedSampleCard>;
}): Promise<string> {
  const { ext, readmeHtml, signedSamples } = opts;
  const manifest = loadCodecManifest(ext.name);
  const budgetSteps = await loadCodecBudgetSteps(ext.name);
  const featured = ext.samples.find((s) => s.name === ext.featuredSample) ?? ext.samples[0]!;
  const signedFor = (sampleName: string) => signedSamples?.[`${ext.name}/${sampleName}`];
  const featuredCardRaw = signedFor(featured.name)?.cardRaw ?? featured.cardRaw;
  const minCard = Math.min(...ext.samples.map((s) => s.cardBytes));
  const maxCard = Math.max(...ext.samples.map((s) => s.cardBytes));
  const maxRatio = Math.max(...ext.samples.map((s) => Math.round(s.bundleBytes / s.cardBytes)));
  const qrLs = ext.samples.map((s) => s.qrL).filter((v): v is number => v != null);
  const bestQrL = qrLs.length ? Math.min(...qrLs) : null;
  const worstQrL = qrLs.length ? Math.max(...qrLs) : null;

  const memPages = manifest?.declaredMaxMemoryPages;
  const memLabel =
    memPages != null ? `${memPages} pages (${Math.round((memPages * 64) / 1024)} MiB)` : "bounded";
  const merkleSizes = getMerkleRuntimeSizes();
  const merkleEntry = merkleSizes.manifestsByDomain.get(ext.name);
  const overlayBytes = merkleEntry?.overlayBytes || ext.wasmBytes;
  const packSha256 = merkleEntry?.sha256 || ext.sha256;
  const packHref = `../../packs/${packSha256}.bin`;
  const decoderBrotliLabel = formatTransferKiB(merkleSizes.decodeBrotliBytes);
  const encoderBrotliLabel = formatTransferKiB(merkleSizes.encodeBrotliBytes);

  return renderStaticPageHtml({
    title: `${ext.name} (${ext.title}): SMART Health Cards Lab`,
    description: ext.summary,
    current: "codecs",
    root: "../../",
    mainClass: "docpage",
    children: (
      <>
        <nav className="crumbs" aria-label="Breadcrumb">
          <ol>
            <li>
              <a href="../">{PAGE_NAMES.codecs}</a>
            </li>
            <li aria-current="page">{ext.name}</li>
          </ol>
        </nav>
        <CodecTabs name={ext.name} active="overview" base="" />

        <div className="pagehead">
          <div className="codec-head-tags">
            <span className="tag">Verified MKV1 pack</span>
            <span className="tag">{manifest?.canonical ? "Canonical" : "Non-canonical"}</span>
            <span className="tag">
              FHIR {manifest?.fhirVersion ?? "4.0.1"} · {manifest?.bundleType ?? "collection"}
            </span>
            <span className="tag">Shared {decoderBrotliLabel} decoder · 0 per-domain WASM</span>
          </div>
          <h1>{ext.title}</h1>
          <p className="lede">{ext.summary}</p>
          <div className="kpi-strip">
            <div className="kpi-tile">
              <span className="k">Domain pack overlay</span>
              <span className="v" title={`${num.format(overlayBytes)} bytes compressed MKV1`}>
                {formatTransferKiB(overlayBytes)}
              </span>
              <span className="d">
                compressed MKV1 · shared {decoderBrotliLabel} brotli{" "}
                <a href={`../../packs/#${ext.name}`}>decoder</a>
              </span>
            </div>
            <div className="kpi-tile">
              <span className="k">Card sizes</span>
              <span className="v">
                {num.format(minCard)}–{num.format(maxCard)} B
              </span>
              <span className="d">
                across {ext.samples.length} {TERMS.samples}
              </span>
            </div>
            <div className="kpi-tile">
              <span className="k">Peak compression</span>
              <span className="v">{num.format(maxRatio)}×</span>
              <span className="d">median decode {medianMs(ext.name)}</span>
            </div>
            <div className="kpi-tile">
              <span className="k">Best QR version</span>
              <span className="v">{bestQrL != null ? qrVersionText(bestQrL, "L") : "—"}</span>
              <span className="d">
                {worstQrL != null && worstQrL !== bestQrL
                  ? `up to ${qrVersionText(worstQrL, "L")}`
                  : "error correction level L"}
              </span>
            </div>
          </div>
          <p className="actions">
            <a className="button primary" href={`../../view/${toLinkText(featuredCardRaw, "#")}`}>
              Try live in Viewer ({featured.name})
            </a>{" "}
            <a className="button" href={`../../compose/?codec=${ext.name}`}>
              Open in Compose
            </a>{" "}
            <a className="button" href="format/">
              Wire format
            </a>{" "}
            <a className="button" href="mapping/">
              FHIR mapping
            </a>
          </p>
          <p className="note">Quick launch any {TERMS.sample} in the viewer:</p>
          <p className="actions" style={{ marginTop: "var(--space-2)" }}>
            {ext.samples.map((s, idx) => {
              const linkCardRaw = signedFor(s.name)?.cardRaw ?? s.cardRaw;
              return (
                <Fragment key={s.name}>
                  {idx > 0 && " "}
                  <a
                    className={`button small${s.name === featured.name ? " primary" : ""}`}
                    href={`../../view/${toLinkText(linkCardRaw, "#")}`}
                  >
                    {s.name}
                  </a>
                </Fragment>
              );
            })}
          </p>
          <dl className="facts">
            <div>
              <dt>Domain pack overlay</dt>
              <dd>
                <strong>{formatTransferKiB(overlayBytes)}</strong> compressed <code>MKV1</code>{" "}
                overlay ({num.format(overlayBytes)} B) ·{" "}
                <a href={`../../packs/#${ext.name}`}>Inspect pack in Explorer →</a>
              </dd>
            </div>
            <div>
              <dt>Shared runtime</dt>
              <dd>
                Runs on the single shared <strong>{decoderBrotliLabel}</strong> brotli{" "}
                <a href="../../wasm/shc2-merkle-decode.wasm" download="shc2-merkle-decode.wasm">
                  <code>shc2-merkle-decode.wasm</code>
                </a>{" "}
                (zero per-domain WASM; Compose uses <strong>{encoderBrotliLabel}</strong> brotli{" "}
                <code>shc2-merkle-encode.wasm</code>)
              </dd>
            </div>
            <div>
              <dt>Integrity</dt>
              <dd>
                Verified immutable <code>MKV1</code> manifest ·{" "}
                <details style={{ display: "inline" }}>
                  <summary style={{ cursor: "pointer", display: "inline" }}>Technical hashes</summary>
                  <div style={{ marginTop: "0.35rem" }}>
                    <code>{packSha256}</code> (
                    <a href={packHref} download={`${ext.name}.mkv1.bin`}>
                      download manifest .bin
                    </a>
                    ) · max memory {memLabel}
                  </div>
                </details>
              </dd>
            </div>
            <div>
              <dt>Machine-readable files</dt>
              <dd>
                <a href="model.d.ts.txt">
                  <code>model.d.ts</code>
                </a>{" "}
                ·{" "}
                <a href="model.schema.json">
                  <code>model.schema.json</code>
                </a>
                <OptionalMachineLinks name={ext.name} /> ·{" "}
                <a href="format/">
                  <code>FORMAT.md</code>
                </a>{" "}
                ·{" "}
                <a href="mapping/">
                  <code>MAPPING.md</code>
                </a>{" "}
                ·{" "}
                <a href={packHref} download={`${ext.name}.mkv1.bin`}>
                  <code>{ext.name}.mkv1.bin</code>
                </a>{" "}
                · <a href={`${REPO}/tree/main/codecs/${ext.name}`}>Source on GitHub</a>
              </dd>
            </div>
            <FromBundleFactRow name={ext.name} />
            <ClosedProfilesFactRow name={ext.name} />
          </dl>
          <CodecBudgetDetails name={ext.name} steps={budgetSteps} />
        </div>

        <section id="samples">
          <h2>Sample records &amp; benchmarks ({ext.samples.length})</h2>
          <p className="prose">
            Each {TERMS.sample} below was encoded at build time with <code>{ext.name}.wasm</code>{" "}
            and decoded back into a standard FHIR R4 Bundle. The table reports raw unsigned card
            bytes; Viewer links and QR text downloads include a Demo Issuer signature (inline{" "}
            <code>ES384</code> for cards ≤ 700 B, or <code>ML-DSA-65</code> hash-list for larger
            cards).
          </p>
          <div
            className="tablewrap"
            tabIndex={0}
            role="region"
            aria-label={`${ext.name} sample records and benchmarks`}
          >
            <table className="samplefiles">
              <thead>
                <tr>
                  <th>Record</th>
                  <th className="n">Card &amp; QR (L / M)</th>
                  <th className="n">FHIR JSON</th>
                  <th className="n">DEFLATE (L9)</th>
                  <th className="n">Compression</th>
                  <th>Downloads</th>
                </tr>
              </thead>
              <tbody>
                {ext.samples.map((s) => {
                  const signed = signedFor(s.name);
                  const linkCardRaw = signed?.cardRaw ?? s.cardRaw;
                  const ratio = Math.round(s.bundleBytes / s.cardBytes);
                  const qrCell = `${s.qrL ? qrVersionText(s.qrL, "L") : "—"} / ${s.qrM ? qrVersionText(s.qrM, "M") : "—"}`;
                  const deflateQrCell = s.deflateQr ? qrVersionText(s.deflateQr, "L") : "fits none";
                  const entriesLabel =
                    s.entries === 0
                      ? "Link only"
                      : `${num.format(s.entries)} ${s.entries === 1 ? "entry" : "entries"}`;
                  return (
                    <tr key={s.name}>
                      <th scope="row">
                        <a href={`../../view/${toLinkText(linkCardRaw, "#")}`}>{s.name}</a>
                        <span className="note" style={{ display: "block", fontWeight: 400 }}>
                          {s.title}
                        </span>
                        <SignedSampleBadge signed={signed} />
                      </th>
                      <td className="n">
                        {num.format(s.cardBytes)} B
                        <span className="note" style={{ display: "block" }}>
                          {qrCell}
                        </span>
                      </td>
                      <td className="n">
                        {num.format(s.bundleBytes)} B
                        <span className="note" style={{ display: "block" }}>
                          {entriesLabel}
                        </span>
                      </td>
                      <td className="n">
                        {num.format(s.deflateBytes)} B
                        <span className="note" style={{ display: "block" }}>
                          {deflateQrCell}
                        </span>
                      </td>
                      <td className="n">
                        <b>{num.format(ratio)}×</b>
                      </td>
                      <td>
                        <a href={`examples/${s.name}.card.json`}>FHIR JSON</a> ·{" "}
                        <a href={`examples/${s.name}.card.txt`}>QR text</a>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </section>

        <section id="overview">
          <h2>Codec notes</h2>
          <p className="meta">
            Rendered from{" "}
            <a href={`${REPO}/blob/main/${ext.readmePath}`}>
              <code>{ext.readmePath}</code>
            </a>
            . For normative details see <a href="format/">Wire format</a> and{" "}
            <a href="mapping/">FHIR mapping</a>.
          </p>
          <article
            className="doc-body"
            data-source="markdown"
            dangerouslySetInnerHTML={{ __html: readmeHtml }}
          />
        </section>
      </>
    ),
  });
}

/** The built-in raw bytes pass-through codec hub (/codecs/raw/). */
export async function rawHubPage(opts: {
  codec: PublishedCodecEntry;
  readmeHtml: string;
  sampleCardRaw: Uint8Array;
  sampleJsonBytes: number;
}): Promise<string> {
  const { codec, readmeHtml, sampleCardRaw, sampleJsonBytes } = opts;
  const idHex = `0x${codec.id.toString(16).padStart(2, "0")}`;
  const viewerHash = toLinkText(sampleCardRaw, "#");

  return renderStaticPageHtml({
    title: "raw codec: SMART Health Cards Lab",
    description: `Hub for raw (registry id ${codec.id}): built-in zero-WASM raw-bytes identity codec for arbitrary binary artifacts or conventional UTF-8 FHIR JSON.`,
    current: "codecs",
    root: "../../",
    mainClass: "docpage",
    children: (
      <>
        <nav className="crumbs" aria-label="Breadcrumb">
          <ol>
            <li>
              <a href="../">{PAGE_NAMES.codecs}</a>
            </li>
            <li aria-current="page">raw</li>
          </ol>
        </nav>
        <CodecTabs name="raw" active="overview" base="" />

        <div className="pagehead">
          <div className="codec-head-tags">
            <span className="tag">
              Registry ID {codec.id} · <code>{idHex}</code>
            </span>
            <span className="tag">Built-in (0 B WASM)</span>
            <span className="tag">Arbitrary binary bytes</span>
            <span className="tag">Optional FHIR R4–R6 JSON convention</span>
          </div>
          <h1>Raw Bytes Identity (raw)</h1>
          <p className="lede">{codec.summary}</p>
          <div className="kpi-strip">
            <div className="kpi-tile">
              <span className="k">WASM size</span>
              <span className="v">0 B</span>
              <span className="d">Built-in envelope identity</span>
            </div>
            <div className="kpi-tile">
              <span className="k">Payload</span>
              <span className="v">Any bytes</span>
              <span className="d">PDF, DICOM, XML, WASM, or FHIR JSON</span>
            </div>
            <div className="kpi-tile">
              <span className="k">Supported FHIR</span>
              <span className="v">Any (R4–R6)</span>
              <span className="d">median decode {medianMs("raw")}</span>
            </div>
            <div className="kpi-tile">
              <span className="k">Framing</span>
              <span className="v">0 header B</span>
              <span className="d">verbatim byte-for-byte identity</span>
            </div>
          </div>
          <p className="actions">
            <a className="button primary" href={`../../view/${viewerHash}`}>
              Open minimal FHIR sample in Viewer
            </a>{" "}
            <a className="button" href="format/">
              Wire format
            </a>{" "}
            <a className="button" href="mapping/">
              FHIR convention
            </a>
          </p>
          <dl className="facts">
            <div>
              <dt>Registry ID</dt>
              <dd>
                {codec.id}, written in a card as the single byte{" "}
                <code>{codec.id.toString(16).padStart(2, "0")}</code> (built-in, no WASM required)
              </dd>
            </div>
            <div>
              <dt>Machine-readable files</dt>
              <dd>
                <a href="model.d.ts.txt">
                  <code>model.d.ts</code>
                </a>{" "}
                ·{" "}
                <a href="model.schema.json">
                  <code>model.schema.json</code>
                </a>{" "}
                ·{" "}
                <a href="format/">
                  <code>FORMAT.md</code>
                </a>{" "}
                ·{" "}
                <a href="mapping/">
                  <code>MAPPING.md</code>
                </a>{" "}
                · <a href={`${REPO}/tree/main/codecs/raw`}>Source on GitHub</a>
              </dd>
            </div>
          </dl>
        </div>

        <section id="samples">
          <h2>Sample FHIR JSON record</h2>
          <div className="tablewrap" tabIndex={0} role="region" aria-label="raw sample record">
            <table className="samplefiles">
              <thead>
                <tr>
                  <th>Record</th>
                  <th className="n">Card bytes</th>
                  <th className="n">Payload bytes</th>
                  <th>Downloads</th>
                </tr>
              </thead>
              <tbody>
                <tr>
                  <th scope="row">
                    <a href={`../../view/${viewerHash}`}>minimal</a>
                    <span className="note" style={{ display: "block", fontWeight: 400 }}>
                      Minimal FHIR R4 Patient Bundle (verbatim UTF-8 JSON convention)
                    </span>
                  </th>
                  <td className="n">{num.format(sampleCardRaw.length)} B</td>
                  <td className="n">{num.format(sampleJsonBytes)} B</td>
                  <td>
                    <a href="examples/minimal.card.json">FHIR JSON</a> ·{" "}
                    <a href="examples/minimal.card.txt">QR text</a>
                  </td>
                </tr>
              </tbody>
            </table>
          </div>
        </section>

        <section id="overview">
          <h2>Codec notes</h2>
          <p className="meta">
            Rendered from{" "}
            <a href={`${REPO}/blob/main/codecs/raw/README.md`}>
              <code>codecs/raw/README.md</code>
            </a>
            . For normative details see <a href="format/">Wire format</a> and{" "}
            <a href="mapping/">FHIR convention</a>.
          </p>
          <article
            className="doc-body"
            data-source="markdown"
            dangerouslySetInnerHTML={{ __html: readmeHtml }}
          />
        </section>
      </>
    ),
  });
}

/** The fhir-generic universal codec hub (/codecs/fhir-generic/). */
export async function fhirGenericHubPage(opts: {
  codec: PublishedCodecEntry;
  samples: FhirGenericSampleRow[];
  readmeHtml: string;
  brotliBytes?: number;
  dictBytes?: number;
  signedSamples?: Record<string, SignedSampleCard>;
}): Promise<string> {
  const {
    codec,
    samples,
    readmeHtml,
    brotliBytes = 1_691_114,
    dictBytes,
    signedSamples,
  } = opts;
  void dictBytes;
  const manifest = loadCodecManifest("fhir-generic");
  const measurements = loadMeasurements();
  const measuredByName = new Map(
    getMeasuredSamples(measurements, "fhir-generic").map((m) => [m.name, m]),
  );
  const budgetSteps = await loadCodecBudgetSteps("fhir-generic");
  const idHex = `0x${codec.id.toString(16).padStart(2, "0")}`;
  const featured = samples.find((s) => s.name === "childhood-immunizations-2020") ?? samples[0]!;
  const signedFor = (sampleName: string) => signedSamples?.[`fhir-generic/${sampleName}`];
  const viewerHashFor = (s: FhirGenericSampleRow) => {
    const signed = signedFor(s.name);
    return signed ? toLinkText(signed.cardRaw, "#") : s.linkHash;
  };
  const merkleSizes = getMerkleRuntimeSizes();
  const decoderBrotliLabel = formatTransferKiB(merkleSizes.decodeBrotliBytes);
  const encoderBrotliLabel = formatTransferKiB(merkleSizes.encodeBrotliBytes);
  const actualBrotli = merkleSizes.decodeBrotliBytes;
  const decodeSha = merkleSizes.decodeSha256 || codec.sha256;
  const minCard = samples.length ? Math.min(...samples.map((s) => s.zstdDefaultCardBytes)) : 0;
  const maxCard = samples.length ? Math.max(...samples.map((s) => s.zstdDefaultCardBytes)) : 0;
  const ratioFor = (s: FhirGenericSampleRow): number => {
    const m = measuredByName.get(s.name);
    const fhirMinifiedBytes =
      m && m.cardBytes === s.zstdDefaultCardBytes ? m.fhirBytes : s.preparedJsonBytes;
    return Math.round(fhirMinifiedBytes / s.zstdDefaultCardBytes);
  };
  const maxRatio = samples.length ? Math.max(...samples.map(ratioFor)) : 0;
  const qrLs = samples.map((s) => s.qrL).filter((v): v is number => v != null);
  const bestQrL = qrLs.length ? Math.min(...qrLs) : null;
  const worstQrL = qrLs.length ? Math.max(...qrLs) : null;
  const exportsList =
    manifest?.exports ?? ["memory", "shc_alloc", "shc_decode", "shc_encode", "shc_info"];

  return renderStaticPageHtml({
    title: "fhir-generic universal baseline: SMART Health Cards Lab",
    description: `Hub for the universal multi-FHIR-version (R4/R4B/R5/R6) baseline powered by unified shc2-merkle (id ${codec.id}) A0 mode (superseding legacy SpecDict-2M + Brotli-11 / LZMA1 baseline) with optional prepare() resource:N reference rewriting and native embedded link support.`,
    current: "codecs",
    root: "../../",
    mainClass: "docpage",
    children: (
      <>
        <nav className="crumbs" aria-label="Breadcrumb">
          <ol>
            <li>
              <a href="../">{PAGE_NAMES.codecs}</a>
            </li>
            <li aria-current="page">fhir-generic</li>
          </ol>
        </nav>
        <CodecTabs name="fhir-generic" active="overview" base="" />

        <div className="pagehead">
          <div className="codec-head-tags">
            <span className="tag">
              Registry ID {codec.id} · <code>{idHex}</code>
            </span>
            <span className="tag">Multi-FHIR-version (R4/R4B/R5/R6)</span>
            <span className="tag">Unified shc2-merkle A0 universal baseline</span>
            <span className="tag">Historical baseline: SpecDict-2M + Brotli-11 / LZMA1</span>
            <span className="tag">Native embedded link</span>
          </div>
          <h1>Universal FHIR Bundle (fhir-generic)</h1>
          <p className="lede">{codec.summary}</p>
          <div className="kpi-strip">
            <div className="kpi-tile">
              <span className="k">Shared decoder WASM</span>
              <span className="v" title={`${num.format(actualBrotli)} bytes brotli (${num.format(merkleSizes.decodeRawBytes)} B raw)`}>
                {decoderBrotliLabel}
              </span>
              <span className="d">
                brotli transfer ({formatTransferKiB(merkleSizes.decodeRawBytes)} raw) ·{" "}
                <a href="../../wasm/shc2-merkle-decode.wasm" download="shc2-merkle-decode.wasm">
                  shc2-merkle-decode.wasm
                </a>
              </span>
            </div>
            <div className="kpi-tile">
              <span className="k">Card sizes</span>
              <span className="v">
                {num.format(minCard)}–{num.format(maxCard)} B
              </span>
              <span className="d">
                across {samples.length} {TERMS.samples} (R4, R5 &amp; link-only)
              </span>
            </div>
            <div className="kpi-tile">
              <span className="k">Peak compression</span>
              <span className="v">{maxRatio > 0 ? `${num.format(maxRatio)}×` : "—"}</span>
              <span className="d">median decode {medianMs("fhir-generic")} · 0 scraped IGs</span>
            </div>
            <div className="kpi-tile">
              <span className="k">Best QR version</span>
              <span className="v">{bestQrL != null ? qrVersionText(bestQrL, "L") : "—"}</span>
              <span className="d">
                {worstQrL != null && worstQrL !== bestQrL
                  ? `up to ${qrVersionText(worstQrL, "L")} · FHIR R4–R6`
                  : "FHIR R4–R6"}
              </span>
            </div>
          </div>
          <p className="actions">
            <a className="button primary" href={`../../view/${viewerHashFor(featured)}`}>
              Open sample in Viewer
            </a>{" "}
            <a className="button" href="../../compose/?codec=fhir-generic">
              Open in Compose
            </a>{" "}
            <a className="button" href="format/">
              Wire format
            </a>{" "}
            <a className="button" href="mapping/">
              FHIR mapping
            </a>
          </p>
          <p className="note">Quick launch any showcase {TERMS.sample} in the viewer:</p>
          <p className="actions" style={{ marginTop: "var(--space-2)" }}>
            {samples.map((s, idx) => (
              <Fragment key={s.name}>
                {idx > 0 && " "}
                <a
                  className={`button small${s.name === featured.name ? " primary" : ""}`}
                  href={`../../view/${viewerHashFor(s)}`}
                >
                  {s.name}
                </a>
              </Fragment>
            ))}
          </p>
          <dl className="facts">
            <div>
              <dt>Registry ID</dt>
              <dd>
                {codec.id}, written in a card as the single byte{" "}
                <code>{codec.id.toString(16).padStart(2, "0")}</code>
              </dd>
            </div>
            <div>
              <dt>Universal engine</dt>
              <dd>
                Unified <code>shc2-merkle</code> (A0 baseline: Uniform Dremel + single-coder PPMD +
                official HL7 FHIR R4/R5 Core Schema + THO 7.5.0 + 345 KiB public-lexicon{" "}
                <code>TextModelObj</code>, zero Brotli on cards; supersedes the legacy{" "}
                <code>SpecDict-2M + Brotli-11 / LZMA1</code> baseline)
              </dd>
            </div>
            <div>
              <dt>Shared runtime</dt>
              <dd>
                <strong>{decoderBrotliLabel}</strong> brotli decoder (<code>shc2-merkle-decode.wasm</code>) ·{" "}
                <strong>{encoderBrotliLabel}</strong> brotli encoder (<code>shc2-merkle-encode.wasm</code>) ·{" "}
                <a href="../../packs/">Inspect MKV1 packs →</a>
              </dd>
            </div>
            <div>
              <dt>Integrity</dt>
              <dd>
                Verified single decoder WASM ·{" "}
                <details style={{ display: "inline" }}>
                  <summary style={{ cursor: "pointer", display: "inline" }}>Technical hashes</summary>
                  <div style={{ marginTop: "0.35rem" }}>
                    <code>{decodeSha}</code> (
                    <a href="../../wasm/shc2-merkle-decode.wasm" download="shc2-merkle-decode.wasm">
                      download decoder WASM
                    </a>
                    )
                  </div>
                </details>
              </dd>
            </div>
            <div>
              <dt>WASM exports</dt>
              <dd>
                <ExportsCodeList exportsList={exportsList} /> (0 host imports, 0 floats
                {manifest?.declaredMaxMemoryPages
                  ? `, max ${manifest.declaredMaxMemoryPages} pages`
                  : ""}
                )
              </dd>
            </div>
            <div>
              <dt>Machine-readable files</dt>
              <dd>
                <a href="model.d.ts.txt">
                  <code>model.d.ts</code>
                </a>{" "}
                ·{" "}
                <a href="model.schema.json">
                  <code>model.schema.json</code>
                </a>
                <OptionalMachineLinks name="fhir-generic" /> ·{" "}
                <a href="format/">
                  <code>FORMAT.md</code>
                </a>{" "}
                ·{" "}
                <a href="mapping/">
                  <code>MAPPING.md</code>
                </a>{" "}
                ·{" "}
                <a href={`../${codec.id}.wasm`} download="fhir-generic.wasm">
                  <code>codecs/{codec.id}.wasm</code>
                </a>{" "}
                · <a href={`${REPO}/tree/main/codecs/fhir-generic`}>Source on GitHub</a>
              </dd>
            </div>
            <FromBundleFactRow name="fhir-generic" />
            <ClosedProfilesFactRow name="fhir-generic" />
          </dl>
          <CodecBudgetDetails name="fhir-generic" steps={budgetSteps} />
        </div>

        <section id="benchmarks">
          <h2>Showcase benchmarks &amp; sample records ({samples.length})</h2>
          <p className="prose">
            Each {TERMS.sample} below was encoded at build time with unified <code>shc2-merkle</code>{" "}
            (A0 universal baseline — Uniform Dremel + single-coder PPMD, zero domain pack required)
            in both modes — shortening internal references to <code>resource:N</code> via{" "}
            <code>prepare()</code> (default) and keeping original IDs verbatim (
            <code>preserveIds: true</code>) — and compared against raw DEFLATE. Compression ratios
            divide minified FHIR JSON by unsigned card bytes; Viewer links and QR text downloads
            include a Demo Issuer signature.
          </p>
          <div
            className="tablewrap"
            tabIndex={0}
            role="region"
            aria-label="fhir-generic showcase benchmarks"
          >
            <table className="samplefiles">
              <thead>
                <tr>
                  <th>Record</th>
                  <th className="n">Minified FHIR JSON</th>
                  <th className="n">
                    Default (<code>resource:N</code>)
                  </th>
                  <th className="n">
                    Preserve IDs (<code>preserveIds: true</code>)
                  </th>
                  <th className="n">ID rewrite savings</th>
                  <th className="n">Raw DEFLATE</th>
                  <th className="n">QR Version-L</th>
                  <th>Downloads</th>
                </tr>
              </thead>
              <tbody>
                {samples.map((s) => {
                  const signed = signedFor(s.name);
                  const m = measuredByName.get(s.name);
                  const minifiedFhirBytes =
                    m && m.cardBytes === s.zstdDefaultCardBytes ? m.fhirBytes : s.preparedJsonBytes;
                  const ratio = ratioFor(s);
                  const savedBytes = s.zstdPreservePayloadBytes - s.zstdDefaultPayloadBytes;
                  const savedPct =
                    s.zstdPreservePayloadBytes > 0
                      ? ((savedBytes / s.zstdPreservePayloadBytes) * 100).toFixed(1)
                      : "0.0";
                  const qrCell = s.qrL ? qrVersionText(s.qrL, "L") : "—";
                  const qrMNote = s.qrM ? qrVersionText(s.qrM, "M") : "—";
                  const deflateQrNote = s.deflateQrL
                    ? qrVersionText(s.deflateQrL, "L")
                    : "fits none";
                  const entriesLabel = !s.hasBundle
                    ? "Link only"
                    : `${num.format(s.entries)} ${s.entries === 1 ? "entry" : "entries"} · ${s.fhirVersion}`;
                  return (
                    <tr key={s.name}>
                      <th scope="row">
                        <a href={`../../view/${viewerHashFor(s)}`}>{s.name}</a>
                        <span className="note" style={{ display: "block", fontWeight: 400 }}>
                          {s.title}
                        </span>
                        <SignedSampleBadge signed={signed} />
                      </th>
                      <td className="n">
                        {num.format(minifiedFhirBytes)} B
                        <span className="note" style={{ display: "block" }}>
                          {entriesLabel}
                        </span>
                      </td>
                      <td className="n">
                        <b>{num.format(s.zstdDefaultCardBytes)} B</b>
                        <span className="note" style={{ display: "block" }}>
                          {num.format(ratio)}× · {num.format(s.zstdDefaultPayloadBytes)} B payload
                        </span>
                      </td>
                      <td className="n">
                        {num.format(s.zstdPreserveCardBytes)} B
                        <span className="note" style={{ display: "block" }}>
                          {num.format(s.zstdPreservePayloadBytes)} B payload
                        </span>
                      </td>
                      <td className="n">
                        {s.hasBundle && savedBytes > 0 ? (
                          <>
                            <b>-{num.format(savedBytes)} B</b>
                            <span className="note" style={{ display: "block" }}>
                              -{savedPct}% ({num.format(s.rewrittenRefs)} refs,{" "}
                              {num.format(s.strippedIds)} ids)
                            </span>
                          </>
                        ) : (
                          <>
                            —
                            <span className="note" style={{ display: "block" }}>
                              {s.hasBundle ? "no internal refs" : "link only"}
                            </span>
                          </>
                        )}
                      </td>
                      <td className="n">
                        {num.format(s.deflateOrigBytes)} B
                        <span className="note" style={{ display: "block" }}>
                          {deflateQrNote}
                        </span>
                      </td>
                      <td className="n">
                        <b>{qrCell}</b>
                        <span className="note" style={{ display: "block" }}>
                          {qrMNote}
                        </span>
                      </td>
                      <td>
                        <a href={`examples/${s.name}.card.json`}>FHIR JSON</a> ·{" "}
                        <a href={`examples/${s.name}.card.txt`}>QR text</a>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </section>

        <section id="overview">
          <h2>Codec notes</h2>
          <p className="meta">
            Rendered from{" "}
            <a href={`${REPO}/blob/main/codecs/fhir-generic/README.md`}>
              <code>codecs/fhir-generic/README.md</code>
            </a>
            . For normative details see <a href="format/">Wire format</a> and{" "}
            <a href="mapping/">FHIR mapping</a>.
          </p>
          <article
            className="doc-body"
            data-source="markdown"
            dangerouslySetInnerHTML={{ __html: readmeHtml }}
          />
        </section>
      </>
    ),
  });
}

function deflateRange(rows: PersonaRow[]): string {
  const pct = rows.map((r) => (100 * (r.deflateDefaultBytes - r.deflateBytes)) / r.deflateBytes);
  return `${Math.round(Math.min(...pct))}% to ${Math.round(Math.max(...pct))}%`;
}

/** The dot plot: card, DEFLATE and FHIR bytes per sample record on one log axis, with what one QR code holds. */
function CycleLogSizePlot({ rows, v22, v40 }: { rows: PersonaRow[]; v22: number; v40: number }) {
  const lo = 1;
  const hi = 6.3; // 10 bytes .. 2 MB
  const x = (n: number) => `${(((Math.log10(n) - lo) / (hi - lo)) * 100).toFixed(2)}%`;
  const ticks = [
    [10, "10 B"],
    [100, "100 B"],
    [1000, "1 kB"],
    [10_000, "10 kB"],
    [100_000, "100 kB"],
    [1_000_000, "1 MB"],
  ] as const;
  const sorted = [...rows].sort((a, b) => a.cardBytes - b.cardBytes);

  return (
    <figure className="plot" aria-labelledby="plot-cap">
      <figcaption id="plot-cap">
        Bytes for each record, on a logarithmic scale: the card, DEFLATE of the FHIR JSON, and the
        FHIR JSON itself. The shaded band is what one QR code holds with the viewer URL prefix; the
        lines mark Version 22 ({num.format(v22)} bytes) and Version 40 ({num.format(v40)} bytes).
        The table below has every value.
      </figcaption>
      <p className="legend" aria-hidden="true">
        <span>
          <i className="m card" />
          Card
        </span>
        <span>
          <i className="m deflate" />
          DEFLATE of the FHIR JSON
        </span>
        <span>
          <i className="m fhir" />
          FHIR JSON
        </span>
        <span>
          <i className="sw" />
          Fits one QR code
        </span>
      </p>
      <div className="plot-rows" aria-hidden="true">
        <div className="prow head">
          <span className="pl" />
          <div className="ptrack axis">
            {ticks.map(([v, l], i) => (
              <span key={v} className={`tick${i % 2 ? " odd" : ""}`} style={{ left: x(v) }}>
                {l}
              </span>
            ))}
          </div>
        </div>
        {sorted.map((r) => (
          <div key={r.name} className="prow">
            <span className="pl">{r.name}</span>
            <div className="ptrack">
              {ticks.map(([v]) => (
                <i key={v} className="gl" style={{ left: x(v) }} />
              ))}
              <i className="fits" style={{ width: x(v40) }} />
              <i className="line" style={{ left: x(v22) }} />
              <i className="line l40" style={{ left: x(v40) }} />
              <i
                className="m fhir"
                style={{ left: x(r.bundleBytes) }}
                title={`${r.name}: FHIR JSON, ${num.format(r.bundleBytes)} bytes`}
              />
              <i
                className="m deflate"
                style={{ left: x(r.deflateBytes) }}
                title={`${r.name}: DEFLATE of the FHIR JSON, ${num.format(r.deflateBytes)} bytes`}
              />
              <i
                className="m card"
                style={{ left: x(r.cardBytes) }}
                title={`${r.name}: card, ${num.format(r.cardBytes)} bytes`}
              />
            </div>
          </div>
        ))}
        <div className="prow foot">
          <span className="pl" />
          <div className="ptrack axis">
            <span className="qlabel to-left" style={{ left: x(v22) }}>
              Version 22
            </span>
            <span className="qlabel to-right" style={{ left: x(v40) }}>
              Version 40
            </span>
          </div>
        </div>
      </div>
    </figure>
  );
}

/** The measured results for the cycle-log sample records, rendered on /codecs/cycle-log/. */
function CycleLogResultsSection({ rows, root }: { rows: PersonaRow[]; root: string }) {
  const v22 = capacity(22, "viewer");
  const v25 = capacity(25, "viewer");
  const v30 = capacity(30, "viewer");
  const v40 = capacity(40, "viewer");
  const hero = rows.find((r) => r.name === HERO) ?? rows[0]!;
  const overV22 = rows.filter((r) => (r.qrL ?? 41) > 22);
  const deflateFits = rows.filter((r) => r.deflateQr != null);
  const oovCount = rows.filter((r) => r.outOfVocabulary).length;
  const oovWord = ["no", "one", "two", "three", "four"][oovCount] ?? oovCount;

  return (
    <section id="results">
      <h2>
        {words(rows.length)} {TERMS.samples}, measured
      </h2>
      <div className="prose">
        <p>
          Each record below was encoded by the codec, decoded back, and checked byte for byte
          against a FHIR Bundle built independently from the same data. QR versions are for the full
          text (viewer URL prefix plus digits) at error correction level L (the level SMART Health
          Cards 1.x uses) and M. SMART Health Cards 1.x treats Version 22 ({num.format(v22)} bytes
          in this form) as the practical limit; Version 40, the largest QR code, holds{" "}
          {num.format(v40)} bytes.
        </p>
        <p>
          {overV22.length
            ? `${overV22.length} of the ${rows.length} records need more than Version 22 at level L: ${overV22.map((r) => `${r.name} (Version ${r.qrL})`).join(", ")}.`
            : "Every record fits within Version 22 at level L."}{" "}
          The {oovWord} records marked “own vocabulary” keep most of their data in an app&apos;s own
          codes and scales, which a card can carry but must spell out once. DEFLATE, the usual
          general-purpose compression, fits{" "}
          {deflateFits.length
            ? listJoin(deflateFits.map((r) => `${r.name} (Version ${r.deflateQr})`))
            : "none of them"}{" "}
          into a QR code{deflateFits.length ? " and none of the others" : ""}.
        </p>
      </div>
      <CycleLogSizePlot rows={rows} v22={v22} v40={v40} />
      <div className="tablewrap" tabIndex={0} role="region" aria-labelledby="results-cap">
        <table className="results">
          <caption id="results-cap">
            Card, QR code, FHIR and DEFLATE sizes for each {TERMS.sample}
          </caption>
          <thead>
            <tr>
              <th>Record</th>
              <th className="n">Card, bytes</th>
              <th className="n">QR at L</th>
              <th className="n">QR at M</th>
              <th className="n">FHIR JSON, bytes</th>
              <th className="n">Entries</th>
              <th className="n">DEFLATE, bytes</th>
              <th className="n">DEFLATE QR at L</th>
              <th className="n">FHIR ÷ card</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => {
              const isStress = CYCLE_LOG_STRESS_FIXTURES.has(r.name);
              return (
                <tr key={r.name} className={r.outOfVocabulary ? "oov" : undefined}>
                  <th scope="row">
                    <a href={`${root}view/${toLinkText(r.firstBytes, "#")}`}>{r.name}</a>
                    {r.outOfVocabulary && (
                      <>
                        {" "}
                        <span className="tag">own vocabulary</span>
                      </>
                    )}
                    {isStress && !r.outOfVocabulary && (
                      <>
                        {" "}
                        <span className="tag">stress-test fixture</span>
                      </>
                    )}
                    <span className="sub">{r.title}</span>
                  </th>
                  <td className="n">{num.format(r.cardBytes)}</td>
                  <td className="n">{qrText(r.qrL)}</td>
                  <td className="n">{qrText(r.qrM)}</td>
                  <td className="n">{num.format(r.bundleBytes)}</td>
                  <td className="n">{num.format(r.entries)}</td>
                  <td className="n">{num.format(r.deflateBytes)}</td>
                  <td className="n">{r.deflateQr ? `Version ${r.deflateQr}` : "fits none"}</td>
                  <td className="n">{num.format(Math.round(r.bundleBytes / r.cardBytes))}×</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      <p className="note prose">
        DEFLATE here is raw DEFLATE (no zlib header) at zlib&apos;s highest level, 9, measured at
        build time on the minified FHIR JSON and written into the QR code the same way as a card.
        The <a href={`${root}codecs/cycle-log/lab/`}>{PAGE_NAMES.lab.toLowerCase()}</a> and browser
        benchmarks use the browser&apos;s <code>CompressionStream</code>, which takes no level and
        gives zlib&apos;s default, 6: {deflateRange(rows)} more bytes for these records ({hero.name}
        : {num.format(hero.deflateDefaultBytes)} against {num.format(hero.deflateBytes)}). Card
        bytes include the 33-byte hash-addressed codec reference (<code>0x00 || sha256</code>) and
        the {CHECK_BYTES}-byte check. Version 25 holds {num.format(v25)} bytes and Version 30 holds{" "}
        {num.format(v30)} in this form.
      </p>
    </section>
  );
}

/** The cycle-log codec hub (/codecs/cycle-log/). */
export async function cycleLogHubPage(opts: {
  codec: HashAddressedCodecEntry;
  docs: Doc[];
  rows: PersonaRow[];
  profileCount: number;
  valueSetCount: number;
  codeSystem: {
    version: string;
    status: string;
    description: string;
    concept: { code: string; display: string; definition?: string }[];
  };
}): Promise<string> {
  const { codec, docs, rows, profileCount, valueSetCount, codeSystem } = opts;
  const manifest = loadCodecManifest("cycle-log");
  const budgetSteps = await loadCodecBudgetSteps("cycle-log");
  const minCard = Math.min(...rows.map((r) => r.cardBytes));
  const maxCard = Math.max(...rows.map((r) => r.cardBytes));
  const maxRatio = Math.max(...rows.map((r) => Math.round(r.bundleBytes / r.cardBytes)));
  const qrLs = rows.map((r) => r.qrL).filter((v): v is number => v != null);
  const bestQrL = qrLs.length ? Math.min(...qrLs) : null;
  const worstQrL = qrLs.length ? Math.max(...qrLs) : null;
  const heroRow = rows.find((r) => r.name === HERO) ?? rows[0];
  const heroViewerHref = heroRow
    ? `../../view/${toLinkText(heroRow.firstBytes, "#")}`
    : "../../view/#cycle-log/copper-iud";
  const clinicalRows = rows.filter((r) => !CYCLE_LOG_STRESS_FIXTURES.has(r.name));
  const stressRows = rows.filter((r) => CYCLE_LOG_STRESS_FIXTURES.has(r.name));

  const tools = [
    {
      title: "Open in Viewer",
      href: heroViewerHref,
      desc: "Inspect sample cycle-log cards with the specialized clinical view: KPI snapshot, calendar, cycles, BBT, symptoms, medications, and scannable QR.",
      meta: "cycle-log viewer plugin",
    },
    {
      title: PAGE_NAMES.import,
      href: "import/",
      desc: "Turn period days in a calendar export (.ics) into a cycle-log record, card, and QR code locally in your browser.",
      meta: "Client-side .ics importer",
    },
    {
      title: PAGE_NAMES.lab,
      href: "lab/",
      desc: "Trim span, toggle categories, and watch the real WASM encoder's card size, QR version, and byte breakdown react live.",
      meta: "Interactive budget explorer",
    },
    {
      title: PAGE_NAMES.explain,
      href: "explain/",
      desc: "Take a real cycle-log card apart symbol by symbol, from QR digits and card bytes down to each day's range-coder cost.",
      meta: "Bit-level explainer",
    },
  ];

  const relDoc = (outPath: string) => outPath.replace(/^codecs\/cycle-log\//, "");
  const cycleDocs = docs.filter((d) => d.group === "codec" && d.codecName === "cycle-log");
  const docItems = [
    {
      href: "model.d.ts.txt",
      label: "Card-contents contract (model.d.ts)",
      line: "Normative TypeScript definition of the closed FHIR R4 { bundle?, shlink? } envelope mirroring the FSH StructureDefinitions 1:1.",
    },
    {
      href: "profiles/",
      label: PAGE_NAMES.profiles,
      line: `${profileCount} closed FHIR R4 StructureDefinitions and ${valueSetCount} ValueSets compiled from FSH / SUSHI.`,
    },
    ...cycleDocs.map((d) => ({ href: relDoc(d.out), label: d.label, line: d.line })),
  ];

  const merkleSizes = getMerkleRuntimeSizes();
  const merkleEntry = merkleSizes.manifestsByDomain.get("cycle-log");
  const overlayBytes = merkleEntry?.overlayBytes || codec.bytes;
  const packSha256 = merkleEntry?.sha256 || codec.sha256;
  const packHref = `../../packs/${packSha256}.bin`;
  const decoderBrotliLabel = formatTransferKiB(merkleSizes.decodeBrotliBytes);
  const encoderBrotliLabel = formatTransferKiB(merkleSizes.encodeBrotliBytes);
  const exportsList = manifest?.exports ?? [
    "memory",
    "shc_alloc",
    "shc_decode",
    "shc_encode",
    "shc_info",
  ];

  return renderStaticPageHtml({
    title: "cycle-log codec: SMART Health Cards Lab",
    description:
      "Hub for cycle-log (hash-addressed, 0x00 || sha256): interactive tools, closed FHIR R4 profiles, TypeScript contract, wire format, CodeSystem, and sample records.",
    current: "codecs",
    root: "../../",
    css: "../../home.css",
    mainClass: "docpage",
    children: (
      <>
        <nav className="crumbs" aria-label="Breadcrumb">
          <ol>
            <li>
              <a href="../">{PAGE_NAMES.codecs}</a>
            </li>
            <li aria-current="page">cycle-log</li>
          </ol>
        </nav>
        <CodecTabs name="cycle-log" active="overview" base="" />

        <div className="pagehead">
          <div className="codec-head-tags">
            <span className="tag">Verified MKV1 pack</span>
            <span className="tag">{codec.canonical ? "Canonical" : "Non-canonical"}</span>
            <span className="tag">
              FHIR {manifest?.fhirVersion ?? "4.0.1"} · {manifest?.bundleType ?? "collection"}
            </span>
            <span className="tag">Shared {decoderBrotliLabel} decoder · 0 per-domain WASM</span>
          </div>
          <h1>Menstrual Cycle &amp; Health Log (cycle-log)</h1>
          <p className="lede">{codec.summary}</p>
          <div className="kpi-strip">
            <div className="kpi-tile">
              <span className="k">Domain pack overlay</span>
              <span className="v" title={`${num.format(overlayBytes)} bytes compressed MKV1`}>
                {formatTransferKiB(overlayBytes)}
              </span>
              <span className="d">
                compressed MKV1 · shared {decoderBrotliLabel} brotli{" "}
                <a href="../../packs/#cycle-log">decoder</a>
              </span>
            </div>
            <div className="kpi-tile">
              <span className="k">Card sizes</span>
              <span className="v">
                {num.format(minCard)}–{num.format(maxCard)} B
              </span>
              <span className="d">
                {stressRows.length > 0
                  ? `${clinicalRows.length} clinical ${TERMS.samples} + ${stressRows.length} stress-test fixtures`
                  : `across ${rows.length} ${TERMS.samples}`}
              </span>
            </div>
            <div className="kpi-tile">
              <span className="k">Peak compression</span>
              <span className="v">{num.format(maxRatio)}×</span>
              <span className="d">median decode {medianMs("cycle-log")}</span>
            </div>
            <div className="kpi-tile">
              <span className="k">Best QR version</span>
              <span className="v">{bestQrL != null ? qrVersionText(bestQrL, "L") : "—"}</span>
              <span className="d">
                {worstQrL != null && worstQrL !== bestQrL
                  ? `up to ${qrVersionText(worstQrL, "L")}`
                  : "error correction level L"}
              </span>
            </div>
          </div>
          <p className="actions">
            <a className="button primary" href={heroViewerHref}>
              Try live in Viewer ({heroRow?.name ?? "copper-iud"})
            </a>{" "}
            <a className="button" href="../../compose/?codec=cycle-log">
              Open in Compose
            </a>{" "}
            <a className="button" href="import/">
              {PAGE_NAMES.import}
            </a>{" "}
            <a className="button" href="format/">
              Wire format
            </a>{" "}
            <a className="button" href="mapping/">
              FHIR mapping
            </a>
          </p>
          <p className="note">
            Quick launch clinical {TERMS.samples} in the viewer
            {stressRows.length > 0
              ? ` (${stressRows.length} encoding & vocabulary stress-test fixtures listed below)`
              : ""}
            :
          </p>
          <p className="actions" style={{ marginTop: "var(--space-2)" }}>
            {clinicalRows.map((r, idx) => (
              <Fragment key={r.name}>
                {idx > 0 && " "}
                <a
                  className={`button small${r.name === heroRow?.name ? " primary" : ""}`}
                  href={`../../view/${toLinkText(r.firstBytes, "#")}`}
                >
                  {r.name}
                </a>
              </Fragment>
            ))}
          </p>
          <dl className="facts">
            <div>
              <dt>Domain pack overlay</dt>
              <dd>
                <strong>{formatTransferKiB(overlayBytes)}</strong> compressed <code>MKV1</code>{" "}
                overlay ({num.format(overlayBytes)} B) ·{" "}
                <a href="../../packs/#cycle-log">Inspect pack in Explorer →</a>
              </dd>
            </div>
            <div>
              <dt>Shared runtime</dt>
              <dd>
                Runs on the single shared <strong>{decoderBrotliLabel}</strong> brotli{" "}
                <a href="../../wasm/shc2-merkle-decode.wasm" download="shc2-merkle-decode.wasm">
                  <code>shc2-merkle-decode.wasm</code>
                </a>{" "}
                (zero per-domain WASM; Compose uses <strong>{encoderBrotliLabel}</strong> brotli{" "}
                <code>shc2-merkle-encode.wasm</code>)
              </dd>
            </div>
            <div>
              <dt>Integrity</dt>
              <dd>
                Verified immutable <code>MKV1</code> manifest ·{" "}
                <details style={{ display: "inline" }}>
                  <summary style={{ cursor: "pointer", display: "inline" }}>Technical hashes</summary>
                  <div style={{ marginTop: "0.35rem" }}>
                    <code>{packSha256}</code> (
                    <a href={packHref} download="cycle-log.mkv1.bin">
                      download manifest .bin
                    </a>
                    )
                  </div>
                </details>
              </dd>
            </div>
            <div>
              <dt>Profiles &amp; terminology</dt>
              <dd>
                <a href="profiles/">{profileCount} closed FHIR R4 StructureDefinitions</a> ·{" "}
                {valueSetCount} ValueSets ·{" "}
                <a href="#codesystem">{codeSystem.concept.length} proposed CodeSystem concepts</a>
              </dd>
            </div>
            <div>
              <dt>Machine-readable files</dt>
              <dd>
                <a href="model.d.ts.txt">
                  <code>model.d.ts</code>
                </a>{" "}
                ·{" "}
                <a href="model.schema.json">
                  <code>model.schema.json</code>
                </a>
                <OptionalMachineLinks name="cycle-log" /> ·{" "}
                <a href="../../CodeSystem/cycle-log.json">
                  <code>CodeSystem/cycle-log.json</code>
                </a>{" "}
                ·{" "}
                <a href="examples/minimal-teaching.card.json">
                  <code>minimal-teaching.card.json</code>
                </a>{" "}
                ·{" "}
                <a href={packHref} download="cycle-log.mkv1.bin">
                  <code>cycle-log.mkv1.bin</code>
                </a>
              </dd>
            </div>
            <FromBundleFactRow name="cycle-log" />
          </dl>
          <CodecBudgetDetails name="cycle-log" steps={budgetSteps} />
        </div>

        <section id="tools">
          <h2>Interactive tools</h2>
          <p className="prose">
            Interactive tools built for exploring, importing, and inspecting <code>cycle-log</code>{" "}
            records:
          </p>
          <div className="card-grid">
            {tools.map((t) => (
              <article key={t.href} className="card-tile">
                <h3>
                  <a href={t.href}>{t.title}</a>
                </h3>
                <p>{t.desc}</p>
                <div className="tile-meta">
                  <span>{t.meta}</span>
                </div>
              </article>
            ))}
          </div>
        </section>

        <section id="specs">
          <h2>Specification &amp; documentation</h2>
          <dl className="facts">
            {docItems.map((d) => (
              <div key={d.href}>
                <dt>
                  <a href={d.href}>{d.label}</a>
                </dt>
                <dd>{d.line}</dd>
              </div>
            ))}
          </dl>
        </section>

        <section id="sample-files">
          <h2>Sample records ({rows.length})</h2>
          <p className="prose">
            Each {TERMS.sample} in two forms: the closed FHIR <code>{"{ bundle }"}</code> card
            contents accepted and emitted by <code>cycle-log.wasm</code>, and the encoded QR card.
            {stressRows.length > 0 && (
              <>
                {" "}
                The suite pairs <strong>{clinicalRows.length} clinical {TERMS.samples}</strong>{" "}
                (routine cycle tracking, contraception, fertility charting, perimenopause, and
                gynecologic follow-up) with{" "}
                <strong>{stressRows.length} stress-test fixtures</strong> exercising custom app
                vocabularies, dense timestamps, exclusions, and offline display labels.
              </>
            )}
          </p>
          <div className="tablewrap">
            <table className="samplefiles">
              <thead>
                <tr>
                  <th>Record</th>
                  <th>Card contents (FHIR)</th>
                  <th>Card</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((r) => {
                  const viewerHref = `../../view/${toLinkText(r.firstBytes, "#")}`;
                  const isStress = CYCLE_LOG_STRESS_FIXTURES.has(r.name);
                  return (
                    <tr key={r.name}>
                      <th scope="row">
                        <a href={viewerHref}>{r.name}</a>
                        {isStress && (
                          <>
                            {" "}
                            <span className="tag">
                              {r.outOfVocabulary ? "own vocabulary · stress test" : "stress-test fixture"}
                            </span>
                          </>
                        )}
                      </th>
                      <td>
                        <a href={`examples/${r.name}.card.json`}>FHIR JSON</a>{" "}
                        <span className="note">
                          {num.format(r.bundleBytes)} B closed FHIR <code>{"{ bundle }"}</code>
                        </span>
                      </td>
                      <td>
                        <a href={`examples/${r.name}.card.txt`}>QR text</a> ·{" "}
                        <a href={viewerHref}>Viewer link</a>{" "}
                        <span className="note">{num.format(r.cardBytes)} B</span>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          <p className="note">
            Also published:{" "}
            <a href="examples/minimal-teaching.card.json">minimal-teaching.card.json</a>, the
            smallest useful example.
          </p>
        </section>

        <CycleLogResultsSection rows={rows} root="../../" />

        <section id="codesystem">
          <h2>Proposed CodeSystem ({codeSystem.concept.length} concepts)</h2>
          <p className="prose">
            {codeSystem.description} Version {codeSystem.version}, status {codeSystem.status}. FHIR
            JSON:{" "}
            <a href="../../CodeSystem/cycle-log.json">
              <code>CodeSystem/cycle-log.json</code>
            </a>
            , also served at its canonical address{" "}
            <a href="../../CodeSystem/cycle-log">
              <code>CodeSystem/cycle-log</code>
            </a>
            .
          </p>
          <details>
            <summary>Show all {codeSystem.concept.length} proposed concepts</summary>
            <div className="tablewrap" tabIndex={0} role="region" aria-label="Proposed concepts">
              <table className="concepts">
                <thead>
                  <tr>
                    <th>Code</th>
                    <th>Display</th>
                    <th>Definition</th>
                  </tr>
                </thead>
                <tbody>
                  {codeSystem.concept.map((c) => (
                    <tr key={c.code}>
                      <td>
                        <code>{c.code}</code>
                      </td>
                      <td>{c.display}</td>
                      <td>{c.definition ?? ""}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </details>
        </section>
      </>
    ),
  });
}
