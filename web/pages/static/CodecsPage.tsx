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
import { ownPieceBytes, PackAnatomy, PackContentsSection } from "./PackParts.tsx";
import { capacity } from "../../site/shared/qrfit.ts";
import { CHECK_BYTES } from "../../../src/card.ts";
import { toLinkText } from "../../../src/transport.ts";
import type { BudgetStep } from "../../../src/budget.ts";
import { slugify, type Doc } from "../../site/docs.ts";
import type { PersonaRow } from "./HomePage.tsx";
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
  | "pieces"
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
    ...(name === "raw" ? [{ id: "format" as const, label: "Format", href: `${base}format/` }] : []),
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

/** One sample card under a Pack on the Packs page: its name opens it in the Viewer. */
interface PackSampleLink {
  name: string;
  title: string;
  cardBytes: number;
  qrL: number | null;
  href: string;
}

interface PackListing {
  name: string;
  title: string;
  summary: string;
  samples: PackSampleLink[];
}

/** Sample cards shown under each Pack on the Packs page; the rest are on the Pack's own page. */
const SAMPLES_SHOWN = 8;

function PackSampleList({ samples, moreHref }: { samples: PackSampleLink[]; moreHref?: string }) {
  const shown = moreHref ? samples.slice(0, SAMPLES_SHOWN) : samples;
  const more = samples.length - shown.length;
  return (
    <ul className="pack-samples">
      {shown.map((s) => (
        <li key={s.name}>
          <a className="pack-sample-name" href={s.href}>
            {s.name}
          </a>
          <span className="pack-sample-title">{s.title}</span>
          <span className="pack-sample-size">
            {num.format(s.cardBytes)} B{s.qrL != null && <> · {qrVersionText(s.qrL, "L")}</>}
          </span>
        </li>
      ))}
      {more > 0 && (
        <li className="pack-samples-more">
          <a href={moreHref}>
            {more} more sample {more === 1 ? "card" : "cards"} on the Pack page
          </a>
        </li>
      )}
    </ul>
  );
}

function PackEntry({ pack }: { pack: PackListing }) {
  const own = ownPieceBytes(pack.name);
  const page = `../codecs/${pack.name}/`;
  return (
    <article className="pack-entry" id={`ext-${pack.name}`}>
      <h4>
        <a href={page}>{pack.title}</a> <code>{pack.name}</code>
      </h4>
      <p className="pack-entry-sum">{pack.summary}</p>
      <p className="pack-entry-meta">
        {own != null && <>{formatTransferKiB(own)} of its own pieces · </>}
        <a href={`${page}#contents`}>What&apos;s in it</a>
        {hasFshProfiles(pack.name) && (
          <>
            {" "}
            · <a href={`${page}profiles/`}>FHIR profiles</a>
          </>
        )}
      </p>
      <PackSampleList samples={pack.samples} moreHref={`${page}${pack.name === "cycle-log" ? "#sample-files" : "#samples"}`} />
    </article>
  );
}

/** Links from before the inspector moved went to packs/#<pack or hash>; send those on to the inspector. */
const OLD_PACK_LINK_SCRIPT = `(function(){var h=location.hash.slice(1);if(h&&!document.getElementById(h)&&/^[a-z0-9-]+$/.test(h))location.replace("inspector/#"+h);})();`;

/** /packs/: what a Pack is, what goes into one, and every Pack with its sample cards. */
export function codecsDirectoryPage(opts: {
  note: string;
  published: PublishedCodecEntry[];
  fhirGenericSamples?: FhirGenericSampleRow[];
  cycleLog: HashAddressedCodecEntry;
  cycleLogRows: PersonaRow[];
  extensions?: MeasuredExtensionCodec[];
  signedSamples?: Record<string, SignedSampleCard>;
}): string {
  const { fhirGenericSamples = [], cycleLog, cycleLogRows, extensions = [], signedSamples } = opts;
  const viewerHref = (codec: string, name: string, raw: Uint8Array) =>
    `../view/${toLinkText(signedSamples?.[`${codec}/${name}`]?.cardRaw ?? raw, "#")}`;

  const packs: PackListing[] = [
    {
      name: "cycle-log",
      title: cycleLog.title,
      summary: cycleLog.summary,
      samples: cycleLogRows.map((r) => ({
        name: r.name,
        title: r.title,
        cardBytes: r.cardBytes,
        qrL: r.qrL,
        href: viewerHref("cycle-log", r.name, r.firstBytes),
      })),
    },
    ...extensions.map((ext) => ({
      name: ext.name,
      title: ext.title,
      summary: ext.summary,
      samples: ext.samples.map((s) => ({
        name: s.name,
        title: s.title,
        cardBytes: s.cardBytes,
        qrL: s.qrL,
        href: viewerHref(ext.name, s.name, s.cardRaw),
      })),
    })),
  ].sort((a, b) => domainCodecRank(a.name) - domainCodecRank(b.name) || a.name.localeCompare(b.name));
  const byName = new Map(packs.map((p) => [p.name, p]));
  const grouped = new Set(CLINICAL_CODEC_GROUPS.flatMap((g) => g.codecs));
  const ungrouped = packs.filter((p) => !grouped.has(p.name));
  const baseSamples: PackSampleLink[] = fhirGenericSamples.map((s) => {
    const signed = signedSamples?.[`fhir-generic/${s.name}`];
    return {
      name: s.name,
      title: s.title,
      cardBytes: s.zstdDefaultCardBytes,
      qrL: s.qrL,
      href: signed ? `../view/${toLinkText(signed.cardRaw, "#")}` : `../view/${s.linkHash}`,
    };
  });

  return renderStaticPageHtml({
    title: "Packs: SMART Health Cards Lab",
    description:
      "What a Pack is, what goes into one, and every Pack with sample cards you can open in the Viewer.",
    current: "packs",
    root: "../",
    mainClass: "docpage",
    bodyEndScript: OLD_PACK_LINK_SCRIPT,
    children: (
      <>
        <div className="pagehead">
          <h1>Packs</h1>
          <p className="lede">
            A Pack is the reference data that lets one shared FHIR Codec squeeze a kind of clinical record into a
            QR code: code lists, typical values, and the rules of its FHIR profiles. A card carries only the
            record and the hash of its Pack; the reader supplies the rest.
          </p>
        </div>
        {"\n"}
        <PackAnatomy />
        {"\n"}
        <section id="hash-addressed">
          <h2>The Packs ({packs.length})</h2>
          <p className="prose">
            Each Pack below lists its sample cards. Open one to see the record decoded on your device; the name
            above it leads to the Pack&apos;s page, with its pieces, FHIR profiles and size measurements.
          </p>
          {CLINICAL_CODEC_GROUPS.map((group) => {
            const items = group.codecs.map((n) => byName.get(n)).filter((p): p is PackListing => p !== undefined);
            if (!items.length) return null;
            return (
              <div key={group.id} id={`group-${group.id}`} className="pack-group">
                <h3>{group.label}</h3>
                {items.map((p) => (
                  <PackEntry key={p.name} pack={p} />
                ))}
              </div>
            );
          })}
          {ungrouped.map((p) => (
            <PackEntry key={p.name} pack={p} />
          ))}
        </section>
        {"\n"}
        <section id="base">
          <h2>Records that fit no Pack</h2>
          <p className="prose">
            Any other FHIR record still fits a card using the <b>Base Pack</b>: the shared FHIR schema, text model
            and two small vocabularies, named in the card by a single <code>0x00</code> byte. Cards come out larger
            than with a matching Pack, but nothing needs to be published first.
          </p>
          {baseSamples.length > 0 && <PackSampleList samples={baseSamples} />}
        </section>
        {"\n"}
        <section id="authoring">
          <h2>Making a Pack</h2>
          <p className="prose">
            A new Pack needs no new code: closed FHIR profiles for the record, then a small set of pieces built
            from them and from sample records, published under their SHA-256. Start with{" "}
            <a href="../build/codec/">Author a Pack</a> and the <a href="../spec/fhir-codec/extending/">Pack spec</a>.
            To see every piece of every Pack by hash and check it in your browser, use the{" "}
            <a href="inspector/">{PAGE_NAMES.inspector}</a>.
          </p>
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
              <span className="k">Own pieces</span>
              <span className="v" title={`${num.format(overlayBytes)} bytes compressed MKV1`}>
                {formatTransferKiB(overlayBytes)}
              </span>
              <span className="d">
                manifest and <a href="#contents">Pack-specific pieces</a>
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
            <a className="button" href="#contents">
              What&apos;s in this Pack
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
                <a href="../../spec/fhir-codec/">
                  <code>FHIR Codec SPEC.md</code>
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

        <PackContentsSection name={ext.name} root="../../" />

        <section id="samples">
          <h2>Sample records &amp; benchmarks ({ext.samples.length})</h2>
          <p className="prose">
            Each {TERMS.sample} below was encoded at build time with the shared FHIR Codec (<code>fhir</code>, ID 2)
            and the <code>{ext.name}</code> Pack, then decoded back into a standard FHIR R4 Bundle. The table reports
            raw unsigned card bytes; Viewer links and QR text downloads include a Demo Issuer signature (inline{" "}
            <code>ES384</code> for cards ≤ 700 B, or <code>ML-DSA-65</code> hash-list for larger cards).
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
    description: `Hub for the universal multi-FHIR-version (R4/R4B/R5/R6) baseline powered by unified fhir (id ${codec.id}) A0 mode (superseding legacy SpecDict-2M + Brotli-11 / LZMA1 baseline) with optional prepare() resource:N reference rewriting and native embedded link support.`,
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
            <span className="tag">FHIR Codec · Base Pack</span>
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
            <a className="button" href="#contents">
              What&apos;s in the Base Pack
            </a>{" "}
            <a className="button" href="../../spec/fhir-codec/">
              FHIR Codec Spec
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
                Unified <code>fhir</code> (Base Pack: Uniform Dremel + single-coder PPMD +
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
                <a href="../../packs/">All Packs →</a>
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

        <PackContentsSection name="fhir-generic" root="../../" />

        <section id="benchmarks">
          <h2>Showcase benchmarks &amp; sample records ({samples.length})</h2>
          <p className="prose">
            Each {TERMS.sample} below was encoded at build time with unified <code>fhir</code>{" "}
            (A0 universal baseline — Uniform Dremel + single-coder PPMD, zero Pack required)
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
              <span className="k">Own pieces</span>
              <span className="v" title={`${num.format(overlayBytes)} bytes compressed MKV1`}>
                {formatTransferKiB(overlayBytes)}
              </span>
              <span className="d">
                manifest and <a href="#contents">Pack-specific pieces</a>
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
            <a className="button" href="#contents">
              What&apos;s in this Pack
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

        <PackContentsSection name="cycle-log" root="../../" />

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
            contents encoded by the shared FHIR Codec with the <code>cycle-log</code> Pack, and the
            encoded QR card.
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
