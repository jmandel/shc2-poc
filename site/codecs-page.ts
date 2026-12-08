/**
 * codecs-page.ts — builds the platform Codec Directory (/codecs/) and uniform per-codec hub
 * pages (/codecs/fhir-generic/, /codecs/cycle-log/, and all other hash-addressed domain codecs).
 * Reads live manifests from codecs/<name>/codec.json and benchmarks from measurements/codecs.json.
 */
import { existsSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { esc, num, page } from "./layout.ts";
import { enhanceCodeBlocks } from "./highlight.ts";
import { REPO } from "./nav.ts";
import { PAGE_NAMES, qrVersionText, TERMS } from "./shared/terms.ts";
import { toLinkText } from "../src/transport.ts";
import type { BudgetStep } from "../src/budget.ts";
import { slugify } from "./docs.ts";
import { resultsSection, type PersonaRow } from "./home.ts";
import type { Doc } from "./docs.ts";
import type { SignedSampleCard } from "./demo-issuer.ts";
import {
  getMeasuredSamples,
  loadCodecManifest,
  loadMeasurements,
  measureFhirGenericSamples,
  type CodecManifest,
  type FhirGenericSampleRow,
  type MeasuredExtensionCodec,
  type MeasurementsFile,
  type MeasurementSample,
} from "../tools/codec-catalog.ts";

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

const repo = join(import.meta.dir, "..");

function hasFshProfiles(name: string): boolean {
  return existsSync(join(repo, "codecs", name, "profiles", "profiles.json"));
}

export type CodecTabId = "overview" | "model" | "format" | "mapping" | "examples" | "tools" | "profiles" | "notes";

/**
 * Uniform top tab bar rendered on every codec hub (/codecs/<name>/) and its sub-pages
 * (/codecs/<name>/{format,mapping,profiles,notes}/).
 * `base` is "" on the hub page itself and "../" on direct sub-pages.
 */
export function codecTabs(opts: { name: string; active: CodecTabId; base: string }): string {
  const { name, active, base } = opts;
  const isCycleLog = name === "cycle-log";
  const hasClosedProfiles = isCycleLog || hasFshProfiles(name);
  const examplesAnchor = isCycleLog ? "#sample-files" : name === "fhir-generic" ? "#benchmarks" : "#samples";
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
  return `<nav class="codec-tabs" aria-label="${esc(`${name} sections`)}">${tabs
    .map((t) => `<a href="${t.href}"${t.id === active ? ' aria-current="page"' : ""}>${esc(t.label)}</a>`)
    .join("")}</nav>`;
}

export interface PublishedCodecEntry {
  id: number;
  name: string;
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
    return `<h${lvl} id="${id}">${inner}</h${lvl}>`;
  });

  const blocks: string[] = [];
  html = html.replace(/<pre>[\s\S]*?<\/pre>/g, (m) => `\u0000${blocks.push(m) - 1}\u0000`);

  html = html.replace(/<a href="([^"]+)"/g, (m, href: string) => {
    if (/^[a-z]+:|^#|^\//i.test(href)) return m;
    const [rawPath, frag] = href.split("#") as [string, string | undefined];
    const clean = rawPath.replace(/^\.\//, "");
    const suffix = frag ? `#${frag}` : "";
    if (!clean) return m;
    if (clean === "model.d.ts") return `<a href="model.d.ts.txt${suffix}"`;
    if ((clean === "budget.ts" || clean === "from-bundle.ts") && existsSync(join(repo, "codecs", name, clean))) {
      return `<a href="${clean}.txt${suffix}"`;
    }
    if (clean === "FORMAT.md") return `<a href="format/"`;
    if (clean === "MAPPING.md") return `<a href="mapping/"`;
    if (clean === "NOTES.md" && name === "cycle-log") return `<a href="notes/"`;
    if ((clean === "profiles/" || clean === "profiles/README.md") && hasFshProfiles(name)) {
      return `<a href="profiles/${suffix}"`;
    }
    if (clean === "profiles/profiles.json" && hasFshProfiles(name)) {
      return `<a href="profiles/profiles.json${suffix}"`;
    }
    if (clean === `${name}.wasm`) return `<a href="${esc(wasmHref ?? `${name}.wasm`)}${suffix}"`;
    if (localSet.has(clean)) return `<a href="${esc(clean)}${suffix}"`;
    const specMatch = /^(?:\.\.\/)+spec\/([a-z0-9-]+)\.md$/.exec(clean);
    if (specMatch) return `<a href="../../spec/${specMatch[1]}/"`;
    const docsMatch = /^(?:\.\.\/)+docs\/([a-z0-9-]+)\.md$/.exec(clean);
    if (docsMatch) {
      if (docsMatch[1] === "making-a-codec") return `<a href="../../build/codec/making-a-codec/"`;
      if (docsMatch[1] === "model-dts-guide") return `<a href="../../build/codec/schema-guide/"`;
      if (docsMatch[1] === "visualization-guide") return `<a href="../../build/codec/visualization-guide/"`;
      return `<a href="../../learn/${docsMatch[1]}/"`;
    }
    if (clean.startsWith("../")) {
      const resolved = clean.replace(/^(?:\.\.\/)+/, "");
      return `<a href="${REPO}/blob/main/${resolved}${suffix}"`;
    }
    return `<a href="${REPO}/blob/main/codecs/${esc(name)}/${clean}${suffix}"`;
  });

  html = html.replace(/\u0000(\d+)\u0000/g, (_m, n) => blocks[Number(n)]!);
  html = enhanceCodeBlocks(html);

  let heading = `${name} overview`;
  const seenTables = new Map<string, number>();
  html = html
    .replace(/<h[2-6] id="[^"]*">([\s\S]*?)<\/h[2-6]>|<table>/g, (m, inner: string | undefined) => {
      if (inner !== undefined) {
        heading = decodeEntities(inner).trim();
        return m;
      }
      const n = (seenTables.get(heading) ?? 0) + 1;
      seenTables.set(heading, n);
      return `<div class="tablewrap" tabindex="0" role="region" aria-label="${esc(`Table: ${heading}${n > 1 ? ` (${n})` : ""}`)}">\n<table>`;
    })
    .replace(/<\/table>/g, "</table>\n</div>");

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

function signedSampleBadge(signed?: SignedSampleCard): string {
  if (!signed || signed.authMode === "unsigned") return "";
  const qr = signed.qrL != null ? ` · ${qrVersionText(signed.qrL, "L")}` : "";
  const label =
    signed.authMode === "es384"
      ? `Signed demo: ES384 · ${num.format(signed.cardBytes)} B${qr}`
      : `Signed demo: ML-DSA-65 hash-list · ${num.format(signed.cardBytes)} B${qr}`;
  return `<span class="note" style="display:block;font-weight:400">${esc(label)}</span>`;
}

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
  const { note, published, fhirGenericSamples = [], cycleLog, cycleLogRows, extensions = [], signedSamples } = opts;
  const measurements = loadMeasurements();

  interface UnifiedCodecItem {
    idAttr: string;
    name: string;
    title: string;
    addressBadgeHtml: string;
    addressCellHtml: string;
    paradigm: string;
    fhirVersion: string;
    summary: string;
    wasmBytes: number;
    sampleCount: number;
    minCard: number | null;
    maxCard: number | null;
    qrRange: string;
    maxRatio: number | null;
    sha256: string;
    wasmHref: string;
    viewerHref: string;
  }

  const renderCodecTile = (item: UnifiedCodecItem): string => `<article class="card-tile" id="${esc(item.idAttr)}">
<h3><a href="${esc(item.name)}/">${esc(item.title)}</a> ${item.addressBadgeHtml}</h3>
<p class="note"><code>${esc(item.name)}</code> · ${esc(item.paradigm)} · ${esc(item.fhirVersion)}</p>
<p>${esc(item.summary)}</p>
<div class="tile-meta">
<span title="${num.format(item.wasmBytes)} B"><b>WASM:</b> ${formatWasmSize(item.wasmBytes)}</span>
<span><b>Card:</b> ${item.minCard != null && item.maxCard != null ? `${num.format(item.minCard)}–${num.format(item.maxCard)} B` : "—"}</span>
<span><b>Compression:</b> ${item.maxRatio != null ? `up to ${num.format(item.maxRatio)}×` : "—"}</span>
<span><b>SHA-256:</b> <code>${item.sha256.slice(0, 12)}…</code></span>
</div>
<p class="actions" style="margin:var(--space-2) 0 0"><a class="button small primary" href="${esc(item.viewerHref)}">Try in Viewer</a> <a class="button small" href="${esc(item.name)}/">Overview</a> <a class="button small" href="${esc(item.name)}/format/">Format</a> <a class="button small" href="${esc(item.wasmHref)}" download="${esc(item.name)}.wasm">Download WASM</a></p>
</article>`;

  const renderCodecRow = (item: UnifiedCodecItem): string => {
    const profilesLink =
      item.name === "cycle-log" || hasFshProfiles(item.name)
        ? ` · <a href="${esc(item.name)}/profiles/">Profiles</a>`
        : "";
    return `<tr>
<th scope="row"><a href="${esc(item.name)}/"><code>${esc(item.name)}</code></a><span class="note" style="display:block;font-weight:400">${esc(item.title)}</span></th>
<td data-label="Addressing">${item.addressCellHtml}</td>
<td data-label="FHIR">${esc(item.fhirVersion)}</td>
<td class="n" data-label="WASM size" title="${num.format(item.wasmBytes)} B">${formatWasmSize(item.wasmBytes)}</td>
<td class="n" data-label="Samples">${item.sampleCount}</td>
<td class="n" data-label="Card bytes">${item.minCard != null && item.maxCard != null ? `${num.format(item.minCard)}–${num.format(item.maxCard)} B` : "—"}</td>
<td class="n" data-label="QR L range">${esc(item.qrRange)}</td>
<td class="n" data-label="Compression">${item.maxRatio != null ? `${num.format(item.maxRatio)}×` : "—"}</td>
<td data-label="Docs"><a href="${esc(item.name)}/format/">Format</a> · <a href="${esc(item.name)}/mapping/">Mapping</a>${profilesLink}</td>
<td data-label="SHA-256"><a href="${esc(item.wasmHref)}" download="${esc(item.name)}.wasm"><code>${item.sha256.slice(0, 16)}…</code></a></td>
</tr>`;
  };

  const registeredItems: UnifiedCodecItem[] = published.map((c) => {
    const idHex = `0x${c.id.toString(16).padStart(2, "0")}`;
    const manifest = loadCodecManifest(c.name);
    const ms = getMeasuredSamples(measurements, c.name);
    const fgFeatured =
      c.name === "fhir-generic"
        ? (fhirGenericSamples.find((s) => s.name === "childhood-immunizations-2020") ?? fhirGenericSamples[0])
        : undefined;
    const fgFeaturedSigned = fgFeatured ? signedSamples?.[`${c.name}/${fgFeatured.name}`] : undefined;
    const minCard = ms.length ? Math.min(...ms.map((s) => s.cardBytes)) : null;
    const maxCard = ms.length ? Math.max(...ms.map((s) => s.cardBytes)) : null;
    const maxRatio = ms.length ? Math.max(...ms.map((s) => Math.round(s.ratio))) : null;
    return {
      idAttr: `codec-${c.id}`,
      name: c.name,
      title:
        c.name === "raw-json"
          ? "Eternal Raw JSON Pass-Through"
          : c.name === "fhir-generic"
            ? "Universal FHIR Bundle"
            : c.name,
      addressBadgeHtml: `<span class="tag">Registry ID ${c.id} · <code>${idHex}</code></span>`,
      addressCellHtml: `ID ${c.id} (<code>${idHex}</code>)`,
      paradigm:
        c.name === "raw-json"
          ? "Verbatim UTF-8 JSON (O(1) RAM)"
          : c.name === "fhir-generic"
            ? "Pure-Spec Tier-1 engine"
            : "Registered baseline",
      fhirVersion: manifest?.fhirVersion ?? "4.0.1",
      summary: c.summary,
      wasmBytes: c.bytes,
      sampleCount: ms.length,
      minCard,
      maxCard,
      qrRange: qrRangeText(ms),
      maxRatio,
      sha256: c.sha256,
      wasmHref: `../${c.module}`,
      viewerHref: fgFeaturedSigned
        ? `../view/${toLinkText(fgFeaturedSigned.cardRaw, "#")}`
        : fgFeatured
          ? `../view/${fgFeatured.linkHash}`
          : `${c.name}/`,
    };
  });

  const clManifest = loadCodecManifest("cycle-log");
  const clMinCard = Math.min(...cycleLogRows.map((r) => r.cardBytes));
  const clMaxCard = Math.max(...cycleLogRows.map((r) => r.cardBytes));
  const clMaxRatio = Math.max(...cycleLogRows.map((r) => Math.round(r.bundleBytes / r.cardBytes)));
  const clFeatured = cycleLogRows.find((r) => r.name === "copper-iud") ?? cycleLogRows[0];

  const domainItems: UnifiedCodecItem[] = [
    {
      idAttr: "ext-cycle-log",
      name: "cycle-log",
      title: cycleLog.title,
      addressBadgeHtml: `<span class="tag">Hash-addressed · <code>0x00</code></span>`,
      addressCellHtml: `<code>0x00</code> · sha256`,
      paradigm: cycleLog.paradigm,
      fhirVersion: clManifest?.fhirVersion ?? "4.0.1",
      summary: cycleLog.summary,
      wasmBytes: cycleLog.bytes,
      sampleCount: cycleLogRows.length,
      minCard: clMinCard,
      maxCard: clMaxCard,
      qrRange: qrRangeText(cycleLogRows),
      maxRatio: clMaxRatio,
      sha256: cycleLog.sha256,
      wasmHref: `../${cycleLog.moduleBySha256}`,
      viewerHref: clFeatured ? `../view/#sample=${clFeatured.name}` : "../view/#sample=copper-iud",
    },
    ...extensions.map((ext): UnifiedCodecItem => {
      const manifest = loadCodecManifest(ext.name);
      const featured = ext.samples.find((s) => s.name === ext.featuredSample) ?? ext.samples[0]!;
      const featuredSigned = signedSamples?.[`${ext.name}/${featured.name}`];
      const minCard = Math.min(...ext.samples.map((s) => s.cardBytes));
      const maxCard = Math.max(...ext.samples.map((s) => s.cardBytes));
      const maxRatio = Math.max(...ext.samples.map((s) => Math.round(s.bundleBytes / s.cardBytes)));
      return {
        idAttr: `ext-${ext.name}`,
        name: ext.name,
        title: ext.title,
        addressBadgeHtml: `<span class="tag">Hash-addressed · <code>0x00</code></span>`,
        addressCellHtml: `<code>0x00</code> · sha256`,
        paradigm: ext.paradigm,
        fhirVersion: manifest?.fhirVersion ?? "4.0.1",
        summary: ext.summary,
        wasmBytes: ext.wasmBytes,
        sampleCount: ext.samples.length,
        minCard,
        maxCard,
        qrRange: qrRangeText(ext.samples),
        maxRatio,
        sha256: ext.sha256,
        wasmHref: `../${ext.moduleBySha256}`,
        viewerHref: `../view/${toLinkText(featuredSigned?.cardRaw ?? featured.cardRaw, "#")}`,
      };
    }),
  ];

  const allItems = [...registeredItems, ...domainItems];
  const cards = registeredItems.map(renderCodecTile).join("\n");
  const extCards = domainItems.map(renderCodecTile).join("\n");
  const allRows = allItems.map(renderCodecRow).join("\n");
  const domainCount = domainItems.length;

  const extensionSection = `<section id="hash-addressed">
<h2>Hash-addressed domain codecs (${domainCount})</h2>
<div class="prose">
<p>These ${domainCount} domain codecs — including <code>cycle-log</code> and ${extensions.length} clinical specialties — deploy without central registry approval. Each card references its codec by SHA-256 hash (<code>0x00 || sha256</code>), so readers verify the exact WebAssembly bytes before running the decoder in an isolated sandbox.</p>
</div>
<div class="card-grid">${extCards}</div>
</section>

<section id="compare">
<h2>All ${allItems.length} codecs compared</h2>
<div class="tablewrap stacks" tabindex="0" role="region" aria-label="All codecs comparison table">
<table>
<thead><tr><th>Codec</th><th>Addressing</th><th>FHIR</th><th class="n">WASM size</th><th class="n">Samples</th><th class="n">Card bytes</th><th class="n">QR L range</th><th class="n">Compression</th><th>Docs</th><th>SHA-256</th></tr></thead>
<tbody>${allRows}</tbody>
</table>
</div>
</section>`;

  const body = `<div class="pagehead">
<p class="eyebrow">SMART Health Cards Lab · Codec Directory</p>
<h1>${PAGE_NAMES.codecs}</h1>
<p class="lede">Sandboxed WebAssembly codecs that pack clinical records into scannable QR cards and expand them back into standard FHIR Bundles. Start with <code>raw-json</code> (registry ID 1, zero-dependency UTF-8 pass-through) or <code>fhir-generic</code> (registry ID 2) for any FHIR R4–R6 Bundle, or pick one of the ${domainCount} domain codecs below when you need maximum QR compression.</p>
<p class="prose">${esc(note)} The machine-readable registry lives at <a href="../registry.json"><code>registry.json</code></a> with mandatory SHA-256 pins (<a href="../spec/registry/">registry specification</a>). Specialty domain codecs are referenced directly by their module SHA-256 hash.</p>
</div>

<section id="directory">
<h2>Registered baseline codecs (${published.length})</h2>
<div class="card-grid">${cards}</div>
</section>

${extensionSection}

<section id="authoring">
<h2>Writing or adding a codec</h2>
<div class="prose">
<p>Every codec runs in a sandboxed, deterministic WebAssembly environment with zero host imports and ships with closed FHIR R4 profiles, TypeScript types (<code>model.d.ts</code>), wire documentation, and checked test vectors. Benchmark your records against <code>fhir-generic</code> first, then follow the <a href="../build/codec/making-a-codec/">Making a new codec playbook</a>, <a href="../build/codec/schema-guide/">schema guide</a>, and <a href="../build/codec/visualization-guide/">visualization guide</a>.</p>
<p class="actions"><a class="button primary" href="../build/codec/">Write a codec</a> <a class="button" href="../profiles/">Closed FHIR profiles</a> <a class="button" href="../build/codec/making-a-codec/">Making a new codec</a> <a class="button" href="../spec/codec-abi/">Read Codec ABI</a> <a class="button" href="../learn/codecs/">How codecs work</a></p>
</div>
</section>`;

  return page({
    title: `${PAGE_NAMES.codecs}: SMART Health Cards Lab`,
    description: "Directory and registry of portable WebAssembly codecs (registered and hash-addressed) for SMART Health Cards Lab QR codes.",
    current: "codecs",
    root: "../",
    body,
    mainClass: "docpage",
  });
}

function optionalMachineLinks(name: string): string {
  const parts: string[] = [];
  if (existsSync(join(repo, "codecs", name, "budget.ts"))) {
    parts.push(` · <a href="budget.ts.txt"><code>budget.ts</code></a>`);
  }
  if (existsSync(join(repo, "codecs", name, "from-bundle.ts"))) {
    parts.push(` · <a href="from-bundle.ts.txt"><code>from-bundle.ts</code></a>`);
  }
  if (hasFshProfiles(name)) {
    parts.push(` · <a href="profiles/"><code>profiles/</code></a> · <a href="profiles/profiles.json"><code>profiles.json</code></a>`);
  }
  return parts.join("");
}

function fromBundleFactRow(name: string): string {
  if (!existsSync(join(repo, "codecs", name, "from-bundle.ts"))) return "";
  return `\n<div><dt>FHIR Bundle projection</dt><dd><a href="from-bundle.ts.txt"><code>from-bundle.ts</code></a> — optional IG-aware adapter returning <code>{ model, clinicalUnmapped[], structuralIgnored[] }</code> (paste a FHIR Bundle in <a href="../../compose/">Compose</a> to try)</dd></div>`;
}

function closedProfilesFactRow(name: string): string {
  if (!hasFshProfiles(name)) return "";
  return `\n<div><dt>Closed FHIR profiles</dt><dd><a href="profiles/">Browse compiled StructureDefinitions, ValueSets &amp; FSH sources</a> · <a href="profiles/profiles.json"><code>profiles.json</code></a> · <a href="../../profiles/">All closed profiles</a></dd></div>`;
}

export async function loadCodecBudgetSteps(name: string): Promise<readonly BudgetStep<unknown>[] | null> {
  const p = join(repo, "codecs", name, "budget.ts");
  if (!existsSync(p)) return null;
  const mod = (await import(pathToFileURL(p).href)) as { BUDGET_STEPS?: readonly BudgetStep<unknown>[] };
  return Array.isArray(mod.BUDGET_STEPS) && mod.BUDGET_STEPS.length > 0 ? mod.BUDGET_STEPS : null;
}

function lossKindPillLabel(step: BudgetStep<unknown>): string {
  if (step.lossKind === "lossless-semantic") return "Lossless";
  if (step.lossKind === "omission-only") return step.id.includes("note") ? "Drop notes" : "Filter / trim";
  if (step.lossKind === "coarsening") return "Reduce detail";
  return "Link offload";
}

function codecBudgetDetailsHtml(name: string, steps: readonly BudgetStep<unknown>[] | null): string {
  if (!steps?.length) return "";
  const seenKinds = new Set<string>();
  for (const s of steps) seenKinds.add(lossKindPillLabel(s));
  const distinctLossKinds = [...seenKinds].join(", ");
  const rows = steps
    .map(
      (step) => `<tr>
<th scope="row">${esc(step.label)}<span class="note" style="display:block;font-weight:400"><code>${esc(step.id)}</code></span></th>
<td><span class="budget-pills"><span class="tag">${esc(lossKindPillLabel(step))}</span>${step.setsSubsetted ? ` <span class="tag budget-subsetted">SUBSETTED</span>` : ""}</span></td>
<td>${esc(step.description)}</td>
</tr>`,
    )
    .join("\n");
  return `\n<details class="codec-budget-details">
<summary>QR size trimming (<code>fitToBudget</code>) — ${steps.length} ordered ${steps.length === 1 ? "step" : "steps"} (${esc(distinctLossKinds)})</summary>
<div class="codec-budget-body">
<p class="note"><a href="../../compose/?codec=${esc(name)}">Try interactively in Card Composer →</a> · Source: <a href="budget.ts.txt"><code>budget.ts</code></a></p>
<div class="tablewrap" tabindex="0" role="region" aria-label="${esc(`${name} QR size trimming steps`)}">
<table class="codec-budget-table">
<thead><tr><th>Step</th><th>Effect</th><th>What it does</th></tr></thead>
<tbody>${rows}</tbody>
</table>
</div>
</div>
</details>`;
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

  const sampleRows = ext.samples.map((s) => {
    const signed = signedFor(s.name);
    const linkCardRaw = signed?.cardRaw ?? s.cardRaw;
    const ratio = Math.round(s.bundleBytes / s.cardBytes);
    const qrCell = `${s.qrL ? qrVersionText(s.qrL, "L") : "—"} / ${s.qrM ? qrVersionText(s.qrM, "M") : "—"}`;
    const deflateQrCell = s.deflateQr ? qrVersionText(s.deflateQr, "L") : "fits none";
    const entriesLabel = s.entries === 0 ? "Link only" : `${num.format(s.entries)} ${s.entries === 1 ? "entry" : "entries"}`;
    return `<tr>
<th scope="row"><a href="../../view/${toLinkText(linkCardRaw, "#")}">${esc(s.name)}</a><span class="note" style="display:block;font-weight:400">${esc(s.title)}</span>${signedSampleBadge(signed)}</th>
<td class="n">${num.format(s.cardBytes)} B<span class="note" style="display:block">${esc(qrCell)}</span></td>
<td class="n">${num.format(s.bundleBytes)} B<span class="note" style="display:block">${entriesLabel}</span></td>
<td class="n">${num.format(s.deflateBytes)} B<span class="note" style="display:block">${esc(deflateQrCell)}</span></td>
<td class="n"><b>${num.format(ratio)}×</b></td>
<td><a href="examples/${esc(s.name)}.card.json">FHIR JSON</a> · <a href="examples/${esc(s.name)}.card.txt">QR text</a></td>
</tr>`;
  }).join("\n");

  const quickLaunch = ext.samples
    .map((s) => {
      const linkCardRaw = signedFor(s.name)?.cardRaw ?? s.cardRaw;
      return `<a class="button small${s.name === featured.name ? " primary" : ""}" href="../../view/${toLinkText(linkCardRaw, "#")}">${esc(s.name)}</a>`;
    })
    .join(" ");

  const memPages = manifest?.declaredMaxMemoryPages;
  const memLabel = memPages != null ? `${memPages} pages (${Math.round((memPages * 64) / 1024)} MiB)` : "bounded";
  const wasmHref = `../sha256/${ext.sha256}.wasm`;

  const body = `<nav class="crumbs" aria-label="Breadcrumb"><ol><li><a href="../">${PAGE_NAMES.codecs}</a></li><li aria-current="page">${esc(ext.name)}</li></ol></nav>
${codecTabs({ name: ext.name, active: "overview", base: "" })}

<div class="pagehead">
<div class="codec-head-tags">
<span class="tag">Hash-addressed · <code>0x00</code></span>
<span class="tag">${manifest?.canonical ? "Canonical" : "Non-canonical"}</span>
<span class="tag">FHIR ${esc(manifest?.fhirVersion ?? "4.0.1")} · ${esc(manifest?.bundleType ?? "collection")}</span>
<span class="tag">${ext.imports} WASM imports · 0 floats</span>
</div>
<h1>${esc(ext.title)}</h1>
<p class="lede">${esc(ext.summary)}</p>
<div class="kpi-strip">
<div class="kpi-tile"><span class="k">WASM module</span><span class="v" title="${num.format(ext.wasmBytes)} bytes">${formatWasmSize(ext.wasmBytes)}</span><span class="d">${manifest ? `${formatWasmSize(manifest.brotliBytes)} brotli · ` : ""}<a href="${esc(wasmHref)}" download="${esc(ext.name)}.wasm">${esc(ext.name)}.wasm</a></span></div>
<div class="kpi-tile"><span class="k">Card sizes</span><span class="v">${num.format(minCard)}–${num.format(maxCard)} B</span><span class="d">across ${ext.samples.length} ${TERMS.samples}</span></div>
<div class="kpi-tile"><span class="k">Peak compression</span><span class="v">${num.format(maxRatio)}×</span><span class="d">median decode ${medianMs(ext.name)}</span></div>
<div class="kpi-tile"><span class="k">Best QR version</span><span class="v">${bestQrL != null ? esc(qrVersionText(bestQrL, "L")) : "—"}</span><span class="d">${worstQrL != null && worstQrL !== bestQrL ? `up to ${esc(qrVersionText(worstQrL, "L"))}` : "error correction level L"}</span></div>
</div>
<p class="actions">
<a class="button primary" href="../../view/${toLinkText(featuredCardRaw, "#")}">Try live in Viewer (${esc(featured.name)})</a>
<a class="button" href="../../compose/?codec=${esc(ext.name)}">Open in Compose</a>
<a class="button" href="format/">Wire format</a>
<a class="button" href="mapping/">FHIR mapping</a>
</p>
<p class="note">Quick launch any ${TERMS.sample} in the viewer:</p>
<p class="actions" style="margin-top:var(--space-2)">${quickLaunch}</p>
<dl class="facts">
<div><dt>Card reference</dt><dd>Hash-addressed (<code>0x00</code> + 32-byte module SHA-256; 35 B total framing including 2-byte integrity check)</dd></div>
<div><dt>SHA-256</dt><dd><code>${ext.sha256}</code> (<a href="${esc(wasmHref)}" download="${esc(ext.name)}.wasm">download by hash</a>)</dd></div>
<div><dt>WASM size &amp; memory</dt><dd>${formatWasmSize(ext.wasmBytes)} (${num.format(ext.wasmBytes)} bytes${manifest ? `, ${formatWasmSize(manifest.brotliBytes)} brotli` : ""}) · max memory ${esc(memLabel)}</dd></div>
<div><dt>WASM exports</dt><dd>${ext.exports.map((e) => `<code>${esc(e)}</code>`).join(", ")} (${ext.imports} host imports)</dd></div>
<div><dt>Machine-readable files</dt><dd><a href="model.d.ts.txt"><code>model.d.ts</code></a> · <a href="model.schema.json"><code>model.schema.json</code></a>${optionalMachineLinks(ext.name)} · <a href="format/"><code>FORMAT.md</code></a> · <a href="mapping/"><code>MAPPING.md</code></a> · <a href="${esc(wasmHref)}" download="${esc(ext.name)}.wasm"><code>${esc(ext.name)}.wasm</code></a> · <a href="${REPO}/tree/main/codecs/${esc(ext.name)}">Source on GitHub</a></dd></div>${fromBundleFactRow(ext.name)}${closedProfilesFactRow(ext.name)}
</dl>${codecBudgetDetailsHtml(ext.name, budgetSteps)}
</div>

<section id="samples">
<h2>Sample records &amp; benchmarks (${ext.samples.length})</h2>
<p class="prose">Each ${TERMS.sample} below was encoded at build time with <code>${esc(ext.name)}.wasm</code> and decoded back into a standard FHIR R4 Bundle. The table reports raw unsigned card bytes; Viewer links and QR text downloads include a Demo Issuer signature (inline <code>ES384</code> for cards &le; 700 B, or <code>ML-DSA-65</code> hash-list for larger cards).</p>
<div class="tablewrap" tabindex="0" role="region" aria-label="${esc(`${ext.name} sample records and benchmarks`)}">
<table class="samplefiles">
<thead><tr><th>Record</th><th class="n">Card &amp; QR (L / M)</th><th class="n">FHIR JSON</th><th class="n">DEFLATE (L9)</th><th class="n">Compression</th><th>Downloads</th></tr></thead>
<tbody>${sampleRows}</tbody>
</table>
</div>
</section>

<section id="overview">
<h2>Codec notes</h2>
<p class="meta">Rendered from <a href="${REPO}/blob/main/${ext.readmePath}"><code>${esc(ext.readmePath)}</code></a>. For normative details see <a href="format/">Wire format</a> and <a href="mapping/">FHIR mapping</a>.</p>
<article class="doc-body" data-source="markdown">
${readmeHtml}
</article>
</section>`;

  return page({
    title: `${ext.name} (${ext.title}): SMART Health Cards Lab`,
    description: ext.summary,
    current: "codecs",
    root: "../../",
    body,
    mainClass: "docpage",
  });
}

/** The raw-json eternal pass-through codec hub (/codecs/raw-json/). */
export async function rawJsonHubPage(opts: {
  codec: PublishedCodecEntry;
  readmeHtml: string;
  sampleCardRaw: Uint8Array;
  sampleJsonBytes: number;
}): Promise<string> {
  const { codec, readmeHtml, sampleCardRaw, sampleJsonBytes } = opts;
  const manifest = loadCodecManifest("raw-json");
  const idHex = `0x${codec.id.toString(16).padStart(2, "0")}`;
  const wasmKiB = (codec.bytes / 1024).toFixed(1);
  const brotliKiB = manifest ? (manifest.brotliBytes / 1024).toFixed(1) : "—";
  const viewerHash = toLinkText(sampleCardRaw, "#");

  const body = `<nav class="crumbs" aria-label="Breadcrumb"><ol><li><a href="../">${PAGE_NAMES.codecs}</a></li><li aria-current="page">raw-json</li></ol></nav>
${codecTabs({ name: "raw-json", active: "overview", base: "" })}

<div class="pagehead">
<div class="codec-head-tags">
<span class="tag">Registry ID ${codec.id} · <code>${idHex}</code></span>
<span class="tag">Multi-FHIR-version (R4/R4B/R5/R6)</span>
<span class="tag">Eternal zero-dependency pass-through</span>
<span class="tag">Zero-WASM O(1) fast-path</span>
</div>
<h1>Eternal Raw JSON Pass-Through (raw-json)</h1>
<p class="lede">${esc(codec.summary)}</p>
<div class="kpi-strip">
<div class="kpi-tile"><span class="k">WASM size</span><span class="v" title="${num.format(codec.bytes)} bytes">${wasmKiB} KiB</span><span class="d">${brotliKiB} KiB brotli · <a href="../${codec.id}.wasm" download="raw-json.wasm">codecs/${codec.id}.wasm</a></span></div>
<div class="kpi-tile"><span class="k">Extra RAM</span><span class="v">O(1)</span><span class="d">0 heap allocs · 0 copies</span></div>
<div class="kpi-tile"><span class="k">Supported FHIR</span><span class="v">Any (R4–R6)</span><span class="d">median decode ${medianMs("raw-json")}</span></div>
<div class="kpi-tile"><span class="k">Framing</span><span class="v">0 header B</span><span class="d">verbatim UTF-8 JSON</span></div>
</div>
<p class="actions">
<a class="button primary" href="../../view/${viewerHash}">Open minimal sample in Viewer</a>
<a class="button" href="format/">Wire format</a>
<a class="button" href="mapping/">FHIR mapping</a>
</p>
<dl class="facts">
<div><dt>Registry ID</dt><dd>${codec.id}, written in a card as the single byte <code>${codec.id.toString(16).padStart(2, "0")}</code></dd></div>
<div><dt>SHA-256</dt><dd><code>${codec.sha256}</code> (<a href="../sha256/${codec.sha256}.wasm" download="raw-json.wasm">download by hash</a>)</dd></div>
<div><dt>WASM exports</dt><dd>${(manifest?.exports ?? ["memory", "shc_alloc", "shc_decode", "shc_encode", "shc_info"]).map((e) => `<code>${esc(e)}</code>`).join(", ")} (0 host imports, 0 floats, host-policy bounded memory)</dd></div>
<div><dt>Machine-readable files</dt><dd><a href="model.d.ts.txt"><code>model.d.ts</code></a> · <a href="model.schema.json"><code>model.schema.json</code></a> · <a href="format/"><code>FORMAT.md</code></a> · <a href="mapping/"><code>MAPPING.md</code></a> · <a href="../${codec.id}.wasm" download="raw-json.wasm"><code>codecs/${codec.id}.wasm</code></a> · <a href="${REPO}/tree/main/codecs/raw-json">Source on GitHub</a></dd></div>
</dl>
</div>

<section id="samples">
<h2>Sample record</h2>
<div class="tablewrap" tabindex="0" role="region" aria-label="raw-json sample record">
<table class="samplefiles">
<thead><tr><th>Record</th><th class="n">Card bytes</th><th class="n">FHIR JSON</th><th>Downloads</th></tr></thead>
<tbody>
<tr>
<th scope="row"><a href="../../view/${viewerHash}">minimal</a><span class="note" style="display:block;font-weight:400">Minimal FHIR R4 Patient Bundle (verbatim UTF-8 JSON)</span></th>
<td class="n">${num.format(sampleCardRaw.length)} B</td>
<td class="n">${num.format(sampleJsonBytes)} B</td>
<td><a href="examples/minimal.card.json">FHIR JSON</a> · <a href="examples/minimal.card.txt">QR text</a></td>
</tr>
</tbody>
</table>
</div>
</section>

<section id="overview">
<h2>Codec notes</h2>
<p class="meta">Rendered from <a href="${REPO}/blob/main/codecs/raw-json/README.md"><code>codecs/raw-json/README.md</code></a>. For normative details see <a href="format/">Wire format</a> and <a href="mapping/">FHIR mapping</a>.</p>
<article class="doc-body" data-source="markdown">
${readmeHtml}
</article>
</section>`;

  return page({
    title: "raw-json codec: SMART Health Cards Lab",
    description: `Hub for raw-json (registry id ${codec.id}): eternal zero-dependency UTF-8 JSON pass-through codec for any FHIR R4–R6 Bundle or SMART Health Link.`,
    current: "codecs",
    root: "../../",
    body,
    mainClass: "docpage",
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
  const { codec, samples, readmeHtml, brotliBytes = 46_670, dictBytes = 114_688, signedSamples } = opts;
  const manifest = loadCodecManifest("fhir-generic");
  const budgetSteps = await loadCodecBudgetSteps("fhir-generic");
  const idHex = `0x${codec.id.toString(16).padStart(2, "0")}`;
  const featured = samples.find((s) => s.name === "childhood-immunizations-2020") ?? samples[0]!;
  const signedFor = (sampleName: string) => signedSamples?.[`fhir-generic/${sampleName}`];
  const viewerHashFor = (s: FhirGenericSampleRow) => {
    const signed = signedFor(s.name);
    return signed ? toLinkText(signed.cardRaw, "#") : s.linkHash;
  };
  const wasmKiB = (codec.bytes / 1024).toFixed(1);
  const brotliKiB = ((manifest?.brotliBytes ?? brotliBytes) / 1024).toFixed(1);
  const dictKiB = Math.round(dictBytes / 1024);

  const sampleRows = samples.map((s) => {
    const signed = signedFor(s.name);
    const savedBytes = s.zstdPreservePayloadBytes - s.zstdDefaultPayloadBytes;
    const savedPct = s.zstdPreservePayloadBytes > 0 ? ((savedBytes / s.zstdPreservePayloadBytes) * 100).toFixed(1) : "0.0";
    const savingsCell = s.hasBundle && savedBytes > 0
      ? `<b>-${num.format(savedBytes)} B</b><span class="note" style="display:block">-${savedPct}% (${num.format(s.rewrittenRefs)} refs, ${num.format(s.strippedIds)} ids)</span>`
      : `—<span class="note" style="display:block">${s.hasBundle ? "no internal refs" : "link only"}</span>`;
    const qrCell = s.qrL ? qrVersionText(s.qrL, "L") : "—";
    const qrMNote = s.qrM ? qrVersionText(s.qrM, "M") : "—";
    const deflateQrNote = s.deflateQrL ? qrVersionText(s.deflateQrL, "L") : "fits none";
    const entriesLabel = !s.hasBundle
      ? "Link only"
      : `${num.format(s.entries)} ${s.entries === 1 ? "entry" : "entries"} · ${esc(s.fhirVersion)}`;
    return `<tr>
<th scope="row"><a href="../../view/${viewerHashFor(s)}">${esc(s.name)}</a><span class="note" style="display:block;font-weight:400">${esc(s.title)}</span>${signedSampleBadge(signed)}</th>
<td class="n">${num.format(s.origJsonBytes)} B<span class="note" style="display:block">${entriesLabel}</span></td>
<td class="n"><b>${num.format(s.zstdDefaultCardBytes)} B</b><span class="note" style="display:block">${num.format(s.zstdDefaultPayloadBytes)} B payload</span></td>
<td class="n">${num.format(s.zstdPreserveCardBytes)} B<span class="note" style="display:block">${num.format(s.zstdPreservePayloadBytes)} B payload</span></td>
<td class="n">${savingsCell}</td>
<td class="n">${num.format(s.deflateOrigBytes)} B<span class="note" style="display:block">${esc(deflateQrNote)}</span></td>
<td class="n"><b>${esc(qrCell)}</b><span class="note" style="display:block">${esc(qrMNote)}</span></td>
<td><a href="examples/${esc(s.name)}.card.json">FHIR JSON</a> · <a href="examples/${esc(s.name)}.card.txt">QR text</a></td>
</tr>`;
  }).join("\n");

  const quickLaunch = samples
    .map((s) => `<a class="button small${s.name === featured.name ? " primary" : ""}" href="../../view/${viewerHashFor(s)}">${esc(s.name)}</a>`)
    .join(" ");

  const body = `<nav class="crumbs" aria-label="Breadcrumb"><ol><li><a href="../">${PAGE_NAMES.codecs}</a></li><li aria-current="page">fhir-generic</li></ol></nav>
${codecTabs({ name: "fhir-generic", active: "overview", base: "" })}

<div class="pagehead">
<div class="codec-head-tags">
<span class="tag">Registry ID ${codec.id} · <code>${idHex}</code></span>
<span class="tag">Multi-FHIR-version (R4/R4B/R5/R6)</span>
<span class="tag">${codec.canonical ? "Canonical" : "Non-canonical baseline"}</span>
<span class="tag">Zstd + ${dictKiB} KiB FHIR dict</span>
<span class="tag">Native embedded link</span>
</div>
<h1>Universal FHIR Bundle (fhir-generic)</h1>
<p class="lede">${esc(codec.summary)}</p>
<div class="kpi-strip">
<div class="kpi-tile"><span class="k">WASM size</span><span class="v" title="${num.format(codec.bytes)} bytes">${wasmKiB} KiB</span><span class="d">${brotliKiB} KiB brotli · <a href="../${codec.id}.wasm" download="fhir-generic.wasm">codecs/${codec.id}.wasm</a></span></div>
<div class="kpi-tile"><span class="k">Dictionary</span><span class="v">${dictKiB} KiB</span><span class="d"><a href="fhir112k.dict" download>fhir112k.dict</a></span></div>
<div class="kpi-tile"><span class="k">Supported FHIR</span><span class="v">Any (R4–R6)</span><span class="d">median decode ${medianMs("fhir-generic")}</span></div>
<div class="kpi-tile"><span class="k">Samples</span><span class="v">${samples.length}</span><span class="d">R4, R5 &amp; link-only benchmarks</span></div>
</div>
<p class="actions">
<a class="button primary" href="../../view/${viewerHashFor(featured)}">Open sample in Viewer</a>
<a class="button" href="../../compose/?codec=fhir-generic">Open in Compose</a>
<a class="button" href="format/">Wire format</a>
<a class="button" href="mapping/">FHIR mapping</a>
</p>
<p class="note">Quick launch any showcase ${TERMS.sample} in the viewer:</p>
<p class="actions" style="margin-top:var(--space-2)">${quickLaunch}</p>
<dl class="facts">
<div><dt>Registry ID</dt><dd>${codec.id}, written in a card as the single byte <code>${codec.id.toString(16).padStart(2, "0")}</code></dd></div>
<div><dt>SHA-256</dt><dd><code>${codec.sha256}</code> (<a href="../sha256/${codec.sha256}.wasm" download="fhir-generic.wasm">download by hash</a>)</dd></div>
<div><dt>WASM exports</dt><dd>${(manifest?.exports ?? ["memory", "shc_alloc", "shc_decode", "shc_info"]).map((e) => `<code>${esc(e)}</code>`).join(", ")} (0 host imports, 0 floats${manifest?.declaredMaxMemoryPages ? `, max ${manifest.declaredMaxMemoryPages} pages` : ""})</dd></div>
<div><dt>Machine-readable files</dt><dd><a href="model.d.ts.txt"><code>model.d.ts</code></a> · <a href="model.schema.json"><code>model.schema.json</code></a>${optionalMachineLinks("fhir-generic")} · <a href="format/"><code>FORMAT.md</code></a> · <a href="mapping/"><code>MAPPING.md</code></a> · <a href="fhir112k.dict" download><code>fhir112k.dict</code></a> · <a href="../${codec.id}.wasm" download="fhir-generic.wasm"><code>codecs/${codec.id}.wasm</code></a> · <a href="${REPO}/tree/main/codecs/fhir-generic">Source on GitHub</a></dd></div>${fromBundleFactRow("fhir-generic")}${closedProfilesFactRow("fhir-generic")}
</dl>${codecBudgetDetailsHtml("fhir-generic", budgetSteps)}
</div>

<section id="benchmarks">
<h2>Showcase benchmarks &amp; sample records (${samples.length})</h2>
<p class="prose">Each ${TERMS.sample} below was encoded at build time with <code>fhir-generic.wasm</code> (Zstd with a ${dictKiB} KiB FHIR dictionary) in both modes — shortening internal references to <code>resource:N</code> (default) and keeping original IDs verbatim (<code>preserveIds: true</code>) — and compared against raw DEFLATE. Table columns show unsigned card bytes; Viewer links and QR text downloads include a Demo Issuer signature.</p>
<div class="tablewrap" tabindex="0" role="region" aria-label="fhir-generic showcase benchmarks">
<table class="samplefiles">
<thead><tr><th>Record</th><th class="n">Original JSON</th><th class="n">Zstd (<code>resource:N</code> default)</th><th class="n">Zstd (<code>preserveIds: true</code>)</th><th class="n">Savings</th><th class="n">Raw DEFLATE</th><th class="n">QR Version-L</th><th>Downloads</th></tr></thead>
<tbody>${sampleRows}</tbody>
</table>
</div>
</section>

<section id="overview">
<h2>Codec notes</h2>
<p class="meta">Rendered from <a href="${REPO}/blob/main/codecs/fhir-generic/README.md"><code>codecs/fhir-generic/README.md</code></a>. For normative details see <a href="format/">Wire format</a> and <a href="mapping/">FHIR mapping</a>.</p>
<article class="doc-body" data-source="markdown">
${readmeHtml}
</article>
</section>`;

  return page({
    title: "fhir-generic codec: SMART Health Cards Lab",
    description: `Hub for fhir-generic (registry id ${codec.id}): universal multi-FHIR-version (R4/R4B/R5/R6) Zstd + 112 KiB dictionary baseline codec with deep resource:N reference rewriting and native embedded link support.`,
    current: "codecs",
    root: "../../",
    body,
    mainClass: "docpage",
  });
}

/** The cycle-log codec hub (/codecs/cycle-log/). */
export async function cycleLogHubPage(opts: {
  codec: HashAddressedCodecEntry;
  docs: Doc[];
  rows: PersonaRow[];
  profileCount: number;
  valueSetCount: number;
  codeSystem: { version: string; status: string; description: string; concept: { code: string; display: string; definition?: string }[] };
}): Promise<string> {
  const { codec, docs, rows, profileCount, valueSetCount, codeSystem } = opts;
  const manifest = loadCodecManifest("cycle-log");
  const budgetSteps = await loadCodecBudgetSteps("cycle-log");
  const minCard = Math.min(...rows.map((r) => r.cardBytes));
  const maxCard = Math.max(...rows.map((r) => r.cardBytes));

  const tools = [
    {
      title: "Open in Viewer",
      href: "../../view/#sample=copper-iud",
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

  const toolCards = tools.map((t) => `<article class="card-tile">
<h3><a href="${t.href}">${esc(t.title)}</a></h3>
<p>${esc(t.desc)}</p>
<div class="tile-meta"><span>${esc(t.meta)}</span></div>
</article>`).join("\n");

  const relDoc = (outPath: string) => outPath.replace(/^codecs\/cycle-log\//, "");
  const cycleDocs = docs.filter((d) => d.group === "codec" && d.codecName === "cycle-log");
  const docItems = [
    { href: "model.d.ts.txt", label: "Card-contents contract (model.d.ts)", line: "Normative TypeScript definition of the closed FHIR R4 { bundle?, shlink? } envelope mirroring the FSH StructureDefinitions 1:1." },
    { href: "profiles/", label: PAGE_NAMES.profiles, line: `${profileCount} closed FHIR R4 StructureDefinitions and ${valueSetCount} ValueSets compiled from FSH / SUSHI.` },
    ...cycleDocs.map((d) => ({ href: relDoc(d.out), label: d.label, line: d.line })),
  ].map((d) => `<div><dt><a href="${d.href}">${esc(d.label)}</a></dt><dd>${esc(d.line)}</dd></div>`).join("\n");

  const sampleRows = rows.map((r) => `<tr>
<th scope="row"><a href="../../view/#sample=${r.name}">${esc(r.name)}</a></th>
<td><a href="examples/${r.name}.card.json">FHIR JSON</a> <span class="note">${num.format(r.bundleBytes)} B closed FHIR <code>{ bundle }</code></span></td>
<td><a href="examples/${r.name}.card.txt">QR text</a> · <a href="../../${toLinkText(r.firstBytes, "#").replace(/^#/, "#")}">Viewer link</a> <span class="note">${num.format(r.cardBytes)} B</span></td>
</tr>`).join("\n");

  const concepts = codeSystem.concept.map((c) => `<tr><td><code>${esc(c.code)}</code></td><td>${esc(c.display)}</td><td>${esc(c.definition ?? "")}</td></tr>`).join("\n");

  const wasmHref = `../sha256/${codec.sha256}.wasm`;

  const body = `<nav class="crumbs" aria-label="Breadcrumb"><ol><li><a href="../">${PAGE_NAMES.codecs}</a></li><li aria-current="page">cycle-log</li></ol></nav>
${codecTabs({ name: "cycle-log", active: "overview", base: "" })}

<div class="pagehead">
<div class="codec-head-tags">
<span class="tag">Hash-addressed · <code>0x00 || sha256</code></span>
<span class="tag">${codec.canonical ? "Canonical" : "Non-canonical"}</span>
<span class="tag">FHIR ${esc(manifest?.fhirVersion ?? "4.0.1")} · ${esc(manifest?.bundleType ?? "collection")}</span>
<span class="tag">0 WASM imports · 0 floats</span>
</div>
<h1>Menstrual Cycle &amp; Health Log (cycle-log)</h1>
<p class="lede">${esc(codec.summary)}</p>
<div class="kpi-strip">
<div class="kpi-tile"><span class="k">WASM module</span><span class="v" title="${num.format(codec.bytes)} bytes">${formatWasmSize(codec.bytes)}</span><span class="d">${manifest ? `${formatWasmSize(manifest.brotliBytes)} brotli · ` : ""}<a href="${esc(wasmHref)}" download="cycle-log.wasm">cycle-log.wasm</a></span></div>
<div class="kpi-tile"><span class="k">Card sizes</span><span class="v">${num.format(minCard)}–${num.format(maxCard)} B</span><span class="d">across ${rows.length} ${TERMS.samples}</span></div>
<div class="kpi-tile"><span class="k">FHIR profiles</span><span class="v">${profileCount}</span><span class="d">${valueSetCount} value sets · median decode ${medianMs("cycle-log")}</span></div>
<div class="kpi-tile"><span class="k">Proposed codes</span><span class="v">${codeSystem.concept.length}</span><span class="d"><a href="#codesystem">CodeSystem/cycle-log</a></span></div>
</div>
<p class="actions">
<a class="button primary" href="../../view/#sample=copper-iud">Try live in Viewer (copper-iud)</a>
<a class="button" href="../../compose/?codec=cycle-log">Open in Compose</a>
<a class="button" href="format/">Wire format</a>
<a class="button" href="mapping/">FHIR mapping</a>
</p>
<dl class="facts">
<div><dt>Card reference</dt><dd>Hash-addressed (<code>0x00</code> + 32-byte module SHA-256; 35 B total framing including 2-byte integrity check)</dd></div>
<div><dt>SHA-256</dt><dd><code>${codec.sha256}</code> (<a href="${esc(wasmHref)}" download="cycle-log.wasm">download by hash</a>)</dd></div>
<div><dt>WASM exports</dt><dd>${(manifest?.exports ?? ["memory", "shc_alloc", "shc_decode", "shc_encode", "shc_info"]).map((e) => `<code>${esc(e)}</code>`).join(", ")}${manifest?.declaredMaxMemoryPages ? ` · max ${manifest.declaredMaxMemoryPages} pages` : ""}</dd></div>
<div><dt>Machine-readable files</dt><dd><a href="model.d.ts.txt"><code>model.d.ts</code></a> · <a href="model.schema.json"><code>model.schema.json</code></a>${optionalMachineLinks("cycle-log")} · <a href="../../CodeSystem/cycle-log.json"><code>CodeSystem/cycle-log.json</code></a> · <a href="examples/minimal-teaching.card.json"><code>minimal-teaching.card.json</code></a> · <a href="${esc(wasmHref)}" download="cycle-log.wasm"><code>cycle-log.wasm</code></a></dd></div>${fromBundleFactRow("cycle-log")}
</dl>${codecBudgetDetailsHtml("cycle-log", budgetSteps)}
</div>

<section id="tools">
<h2>Interactive tools</h2>
<p class="prose">Interactive tools built for exploring, importing, and inspecting <code>cycle-log</code> records:</p>
<div class="card-grid">${toolCards}</div>
</section>

<section id="specs">
<h2>Specification &amp; documentation</h2>
<dl class="facts">${docItems}</dl>
</section>

<section id="sample-files">
<h2>Sample records (${rows.length})</h2>
<p class="prose">Each ${TERMS.sample} in two forms: the closed FHIR <code>{ bundle }</code> card contents accepted and emitted by <code>cycle-log.wasm</code>, and the encoded QR card.</p>
<div class="tablewrap">
<table class="samplefiles">
<thead><tr><th>Record</th><th>Card contents (FHIR)</th><th>Card</th></tr></thead>
<tbody>${sampleRows}</tbody>
</table>
</div>
<p class="note">Also published: <a href="examples/minimal-teaching.card.json">minimal-teaching.card.json</a>, the smallest useful example.</p>
</section>

${resultsSection(rows, "../../")}

<section id="codesystem">
<h2>Proposed CodeSystem (${codeSystem.concept.length} concepts)</h2>
<p class="prose">${esc(codeSystem.description)} Version ${esc(codeSystem.version)}, status ${esc(codeSystem.status)}. FHIR JSON: <a href="../../CodeSystem/cycle-log.json"><code>CodeSystem/cycle-log.json</code></a>, also served at its canonical address <a href="../../CodeSystem/cycle-log"><code>CodeSystem/cycle-log</code></a>.</p>
<details>
<summary>Show all ${codeSystem.concept.length} proposed concepts</summary>
<div class="tablewrap" tabindex="0" role="region" aria-label="Proposed concepts">
<table class="concepts"><thead><tr><th>Code</th><th>Display</th><th>Definition</th></tr></thead><tbody>${concepts}</tbody></table>
</div>
</details>
</section>`;

  return page({
    title: "cycle-log codec: SMART Health Cards Lab",
    description: "Hub for cycle-log (hash-addressed, 0x00 || sha256): interactive tools, closed FHIR R4 profiles, TypeScript contract, wire format, CodeSystem, and sample records.",
    current: "codecs",
    root: "../../",
    css: "../../home.css",
    body,
    mainClass: "docpage",
  });
}
