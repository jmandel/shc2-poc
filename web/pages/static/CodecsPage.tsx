/**
 * CodecsPage.tsx — declarative React 19 SSR pages for the Packs directory (/packs/) and the
 * per-codec and per-Pack pages (/codecs/raw/, /codecs/cycle-log/ and the other clinical Packs).
 */
import { createElement, type ReactNode } from "react";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { renderToStaticMarkup } from "react-dom/server";
import { REPO, renderStaticPageHtml } from "../../components/SiteLayout.tsx";
import { enhanceCodeBlocks } from "../../site/highlight.ts";
import { PAGE_NAMES, qrVersionText } from "../../site/shared/terms.ts";
import { CLINICAL_CODEC_GROUPS, domainCodecRank } from "../../site/shared/codec-groups.ts";
import { ownPieceBytes, PackAnatomy, PackContentsSection } from "./PackParts.tsx";
import { qrVersionForBytes, toLinkText } from "../../../src/transport.ts";
import { slugify } from "../../site/docs.ts";
import type { PersonaRow } from "./HomePage.tsx";
import type { SignedSampleCard } from "../../site/demo-issuer.ts";
import {
  loadCodecManifest,
  measureFhirGenericSamples,
  REPO_ROOT,
  type CodecManifest,
  type FhirGenericSampleRow,
  type MeasuredExtensionCodec,
} from "../../../tools/codec-catalog.ts";

export { loadCodecManifest, measureFhirGenericSamples, type CodecManifest, type FhirGenericSampleRow };

export type CodecManifestJson = CodecManifest;

const num = new Intl.NumberFormat("en-US");
const HERO = "copper-iud";
function hasFshProfiles(name: string): boolean {
  return existsSync(join(REPO_ROOT, "codecs", name, "profiles", "profiles.json"));
}

export type CodecTabId = "overview" | "format" | "examples" | "tools" | "profiles" | "pieces" | "notes";

/**
 * Uniform top tab bar rendered on every codec hub (/codecs/<name>/) and its sub-pages
 * (/codecs/<name>/{format,profiles,notes}/).
 * `base` is "" on the hub page itself and "../" on direct sub-pages.
 */
export function CodecTabs({ name, active, base }: { name: string; active: CodecTabId; base: string }) {
  const isCycleLog = name === "cycle-log";
  const hasClosedProfiles = isCycleLog || hasFshProfiles(name);
  const examplesAnchor = isCycleLog ? "#sample-files" : name === "fhir-generic" ? "#benchmarks" : "#samples";
  const tabs: { id: CodecTabId; label: string; href: string }[] = [
    { id: "overview", label: "Overview", href: base || "./" },
    ...(name === "raw" ? [{ id: "format" as const, label: "Format", href: `${base}format/` }] : []),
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
  sha256: string;
  bytes: number;
  summary: string;
  moduleBySha256: string;
  documents: string;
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

const SITE_ORIGIN = "https://lab.smarthealth.cards/";

/**
 * Render a codec's or Pack's README.md for embedding inside its page (/codecs/<name>/).
 * Strips the leading h1, shifts remaining headings down by one level, rewrites relative links
 * and absolute links to this site to published site URLs (or GitHub), and wraps tables in
 * accessible scrolling containers.
 */
export function renderCodecReadme(md: string, opts: { name: string; localFiles?: string[] }): string {
  const { name, localFiles = [] } = opts;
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
    return renderToStaticMarkup(createElement(`h${lvl}`, { id, dangerouslySetInnerHTML: { __html: inner } }));
  });

  const blocks: string[] = [];
  html = html.replace(/<pre>[\s\S]*?<\/pre>/g, (m) => `\u0000${blocks.push(m) - 1}\u0000`);

  html = html.replace(/<a href="([^"]+)"/g, (m, rawHref: string) => {
    const href = rawHref.replace(/&amp;/g, "&");
    if (href.startsWith(SITE_ORIGIN)) return anchorOpenTag(`../../${href.slice(SITE_ORIGIN.length)}`);
    if (/^[a-z]+:|^#|^\//i.test(href)) return m;
    const [rawPath, frag] = href.split("#") as [string, string | undefined];
    const clean = rawPath.replace(/^\.\//, "");
    const suffix = frag ? `#${frag}` : "";
    if (!clean) return m;
    const source = /^\.\.\/\.\.\/packs\/([a-z0-9_-]+\.json)$/.exec(clean);
    if (source) return anchorOpenTag(`../../packs/source/${source[1]}`);
    if (clean === `../../cards/${name}.json`) return anchorOpenTag(clean);
    if (clean === "../../tools/cards/recipes.ts")
      return anchorOpenTag("../../build/codec/card-shapes/#issuer-control");
    if (clean === "examples/") return anchorOpenTag(`${REPO}/tree/main/codecs/${name}/examples`);
    if (clean === "CodeSystem-cycle-log.json") return anchorOpenTag("../../CodeSystem/cycle-log.json");
    if (clean === "FORMAT.md") return anchorOpenTag("format/");
    if (clean === "NOTES.md" && name === "cycle-log") return anchorOpenTag("notes/");
    if ((clean === "profiles/" || clean === "profiles/README.md") && hasFshProfiles(name)) {
      return anchorOpenTag(`profiles/${suffix}`);
    }
    if (clean === "profiles/profiles.json" && hasFshProfiles(name)) {
      return anchorOpenTag(`profiles/profiles.json${suffix}`);
    }
    if (localSet.has(clean)) return anchorOpenTag(`${clean}${suffix}`);
    const specMatch = /^(?:\.\.\/)+spec\/([a-z0-9-]+)\.md$/.exec(clean);
    if (specMatch) return anchorOpenTag(`../../spec/${specMatch[1]}/`);
    const docsMatch = /^(?:\.\.\/)+docs\/([a-z0-9-]+)\.md$/.exec(clean);
    if (docsMatch) {
      if (docsMatch[1] === "making-a-codec") return anchorOpenTag("../../build/codec/making-a-codec/");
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
  return renderCodecReadme(md, { name: ext.name });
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
}

function PackSampleList({ samples }: { samples: PackSampleLink[] }) {
  return (
    <ul className="pack-samples">
      {samples.map((s) => (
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
      <p className="pack-entry-meta">
        {own != null && <>{formatTransferKiB(own)} of Pack-specific data · </>}
        <a href={`inspector/#${pack.name}`}>Inspect Pack</a> ·{" "}
        <a href={`../view/?offline=${pack.name}`}>Preload for offline use</a>
      </p>
    </article>
  );
}

/** Links from before the inspector moved went to packs/#<pack or hash>; send those on to the inspector. */
const OLD_PACK_LINK_SCRIPT = `(function(){var h=location.hash.slice(1);if(h&&!document.getElementById(h)&&/^[a-z0-9-]+$/.test(h))location.replace("inspector/#"+h);})();`;

/** /packs/: what a Pack is, what goes into one, and every Pack with its sample cards. */
export function codecsDirectoryPage(opts: {
  fhirGenericSamples?: FhirGenericSampleRow[];
  cycleLog: HashAddressedCodecEntry;
  extensions?: MeasuredExtensionCodec[];
}): string {
  const { fhirGenericSamples = [], cycleLog, extensions = [] } = opts;
  const packs: PackListing[] = [cycleLog, ...extensions].sort(
    (a, b) => domainCodecRank(a.name) - domainCodecRank(b.name) || a.name.localeCompare(b.name),
  );
  const byName = new Map(packs.map((p) => [p.name, p]));
  const grouped = new Set(CLINICAL_CODEC_GROUPS.flatMap((g) => g.codecs));
  const ungrouped = packs.filter((p) => !grouped.has(p.name));
  const baseSamples: PackSampleLink[] = fhirGenericSamples.map((s) => {
    return {
      name: s.name,
      title: s.title,
      cardBytes: s.cardBytes,
      qrL: s.qrL,
      href: `../view/${s.linkHash}`,
    };
  });

  return renderStaticPageHtml({
    title: "Packs: SMART Health Cards Lab",
    description: "Inspect the compression data for each card type and preload it for offline use.",
    current: "packs",
    root: "../",
    mainClass: "docpage",
    bodyEndScript: OLD_PACK_LINK_SCRIPT,
    children: (
      <>
        <div className="pagehead">
          <h1>Packs</h1>
          <p className="lede">
            A Pack helps the FHIR Codec predict common codes, values and structures. Preload Base and the
            shared Packs for your use cases. A card using a specialty Pack carries its 32-byte hash. The{" "}
            <a href="../profiles/">card profiles</a> define clinical requirements separately. See{" "}
            <a href="../build/recognition/">how the viewer recognizes each card type</a> from the decoded
            Bundle, including records carried with Base.
          </p>
        </div>
        {"\n"}
        <PackAnatomy />
        {"\n"}
        <section id="hash-addressed">
          <h2>Default Packs by card type ({packs.length})</h2>
          <p className="prose">
            Open a card type for its examples or inspect its Pack to see the shared vocabulary and
            predictions. For European IPS, preload the optional <a href="inspector/#ips-eu">ips-eu</a> Pack.
            This also installs the default IPS Pack.
          </p>
          {CLINICAL_CODEC_GROUPS.map((group) => {
            const items = group.codecs
              .map((n) => byName.get(n))
              .filter((p): p is PackListing => p !== undefined);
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
          <h2>Generic FHIR with Base</h2>
          <p className="prose">
            A Bundle can use Base even when it matches a clinical definition. The reader needs the pinned FHIR
            codec and Base. The examples below show unsigned sizes.
          </p>
          {baseSamples.length > 0 && <PackSampleList samples={baseSamples} />}
        </section>
        {"\n"}
        <section id="authoring">
          <h2>Making a Pack</h2>
          <p className="prose">
            A new card type can use Base. Where measurements show a benefit, publish shared predictions and
            vocabulary as a Pack. Start with <a href="../build/codec/">Author a Pack</a> and the{" "}
            <a href="../spec/fhir-codec/extending/">Pack spec</a>. To see every piece of every Pack by hash
            and check it in your browser, use the <a href="inspector/">{PAGE_NAMES.inspector}</a>.
          </p>
        </section>
      </>
    ),
  });
}

interface CardExample {
  name: string;
  title: string;
  bytes: Uint8Array;
  signed?: SignedSampleCard;
}

function cardPage({
  name,
  title,
  summary,
  readmeHtml,
  samples,
  featured,
  terminology,
}: {
  name: string;
  title: string;
  summary: string;
  readmeHtml: string;
  samples: CardExample[];
  featured: string;
  terminology?: ReactNode;
}) {
  const cycle = name === "cycle-log";
  const first = samples.find((s) => s.name === featured) ?? samples[0]!;
  const bytes = (s: CardExample) => s.signed?.cardRaw ?? s.bytes;
  const viewer = (s: CardExample) => "../../view/" + toLinkText(bytes(s), "#");
  const compose = `../../compose/?codec=${name}&sample=${first.name}`;
  return renderStaticPageHtml({
    title: `${title} · SMART Health Cards Lab`,
    description: summary,
    current: "cards",
    root: "../../",
    mainClass: "docpage",
    children: (
      <>
        <div className="crumbs">
          <a href={"../../cards/#" + name}>← All card types</a>
        </div>
        <div className="pagehead">
          <h1>{title}</h1>
          <p className="lede">{summary}</p>
          <p className="actions" id={cycle ? "tools" : undefined}>
            <a className="button primary" href={viewer(first)}>
              View example
            </a>{" "}
            <a className="button" href={compose}>
              Open in Compose
            </a>{" "}
            {cycle && (
              <a className="button" href="import/">
                {PAGE_NAMES.import}
              </a>
            )}
          </p>
          <p>
            <a href="#about">Requirements and mapping</a> ·{" "}
            <a href={`../../cards/#${name}`}>Preparation options</a> ·{" "}
            <a href="#contents">Compression Pack</a>
          </p>
        </div>
        <section id={cycle ? "sample-files" : "samples"}>
          <h2 className="examples-heading" id={cycle ? "results" : undefined}>
            Examples <span>{samples.length}</span>
          </h2>
          <div className="example-list">
            <table aria-label={title + " examples"}>
              <thead>
                <tr>
                  <th>Record</th>
                  <th>Authentication</th>
                  <th>Card size</th>
                  <th>Viewer QR</th>
                  <th>Downloads</th>
                </tr>
              </thead>
              <tbody>
                {samples.map((s) => {
                  const size = bytes(s).length;
                  const qr = qrVersionForBytes(size);
                  const mode = s.signed?.authMode;
                  const auth =
                    mode === "es384" ? "ES384" : mode === "hash-listed" ? "Signed list" : "Unsigned";
                  const extra = / +\(([^()]+)\)$/.exec(s.title);
                  return (
                    <tr key={s.name}>
                      <th scope="row">
                        <a className="example-open" href={viewer(s)}>
                          <span>
                            {extra ? s.title.slice(0, extra.index) : s.title}
                            {extra && <small>{extra[1]}</small>}
                          </span>
                          <svg viewBox="0 0 20 20" width="20" height="20" aria-hidden="true">
                            <path
                              d="m7 4 6 6-6 6"
                              fill="none"
                              stroke="currentColor"
                              strokeWidth="1.8"
                              strokeLinecap="round"
                              strokeLinejoin="round"
                            />
                          </svg>
                        </a>
                      </th>
                      <td>
                        <span className="example-auth">{auth}</span>
                      </td>
                      <td>{num.format(size)} B</td>
                      <td>{qr ? `QR V${qr}-L` : "Too large"}</td>
                      <td>
                        <details>
                          <summary aria-label={"Files for " + s.title}>Files</summary>
                          <div>
                            <a href={`examples/${s.name}.card.json`} download>
                              JSON
                            </a>
                            <a href={`examples/${s.name}.card.txt`} download>
                              Card text
                            </a>
                          </div>
                        </details>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          <p className="note">
            Sizes include the authentication shown. QR versions include the viewer address.
          </p>
          <p>
            <a href="../../evidence/#samples">Compare unsigned sizes</a> ·{" "}
            <a href="../../learn/trust/">Compare authentication methods</a>
          </p>
        </section>
        <section id="about">
          <h2>Requirements and mapping</h2>
          <p id={cycle ? "specs" : undefined}>
            <a href={`../../profiles/#${name}`}>Open and strict profiles</a> ·{" "}
            <a href={`../../cards/${name}.json`}>Card definition</a>
            {hasFshProfiles(name) && (
              <>
                {" "}
                · <a href="profiles/">Example FHIR profiles</a>
              </>
            )}
            {cycle && (
              <>
                {" "}
                · <a href="notes/">Tracking notes</a> · <a href="#codesystem">Cycle codes</a> ·{" "}
                <a href="examples/minimal-teaching.card.json">Minimal example</a>
              </>
            )}
          </p>
          <article
            className="doc-body mapping-content"
            data-source="markdown"
            dangerouslySetInnerHTML={{ __html: readmeHtml }}
          />
          <a href={`${REPO}/tree/main/codecs/${name}`}>Source on GitHub</a>
        </section>
        {terminology}
        <PackContentsSection name={name} root="../../" />
      </>
    ),
  });
}

export async function extensionCodecHubPage({
  ext,
  readmeHtml,
  signedSamples,
}: {
  ext: MeasuredExtensionCodec;
  readmeHtml: string;
  signedSamples?: Record<string, SignedSampleCard>;
}): Promise<string> {
  return cardPage({
    name: ext.name,
    title: ext.title,
    summary: ext.summary,
    featured: ext.featuredSample,
    readmeHtml,
    samples: ext.samples.map((s) => ({
      name: s.name,
      title: s.title,
      bytes: s.cardRaw,
      signed: signedSamples?.[`${ext.name}/${s.name}`],
    })),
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
  const viewerHash = toLinkText(sampleCardRaw, "#");

  return renderStaticPageHtml({
    title: "raw codec: SMART Health Cards Lab",
    description: `Carry arbitrary bytes unchanged in the card envelope.`,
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
          <h1>Raw bytes</h1>
          <p className="lede">
            The built-in raw codec carries the exact bytes supplied by the issuer. The reader needs to know
            how to interpret the content.
          </p>
          <p className="actions">
            <a className="button primary" href={`../../view/${viewerHash}`}>
              Open minimal FHIR sample in Viewer
            </a>{" "}
            <a className="button" href="format/">
              Wire format
            </a>
          </p>
          <dl className="facts">
            <div>
              <dt>Registry ID</dt>
              <dd>
                {codec.id}, written in a card as the single byte{" "}
                <code>{codec.id.toString(16).padStart(2, "0")}</code>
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

export async function cycleLogHubPage(opts: {
  codec: HashAddressedCodecEntry;
  readmeHtml: string;
  rows: PersonaRow[];
  codeSystem: {
    version: string;
    status: string;
    description: string;
    concept: { code: string; display: string; definition?: string }[];
  };
}): Promise<string> {
  const { codec, rows, readmeHtml, codeSystem } = opts;
  return cardPage({
    name: codec.name,
    title: codec.title,
    summary: codec.summary,
    featured: HERO,
    readmeHtml,
    samples: rows.map((r) => ({
      name: r.name,
      title: r.title.charAt(0).toUpperCase() + r.title.slice(1),
      bytes: r.firstBytes,
    })),
    terminology: (
      <section id="codesystem">
        <h2>Proposed CodeSystem ({codeSystem.concept.length} concepts)</h2>
        <p className="prose">
          {codeSystem.description} Version {codeSystem.version}, status {codeSystem.status}. FHIR JSON:{" "}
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
    ),
  });
}
