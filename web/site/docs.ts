// Renders the repository's Markdown documents as pages of the site, at build time, with
// Bun.markdown.html (tables, fenced code and strikethrough built in). Added here:
//   - heading ids (GitHub's slugs) and a contents list per page;
//   - links between documents: a Markdown link to another document, a code span naming one
//     (`FORMAT.md`, `spec/card.md`), and a section reference after it ("SPEC.md §6",
//     "FORMAT.md 5.1") or on its own ("§4.2", within the same document) become links to the
//     rendered page and heading;
//   - a Markdown link or code span naming a repository file or directory links to GitHub (or to
//     its published site URL for codec and Pack pages);
//   - tables in a scrolling wrapper, code blocks reachable by keyboard.

import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { basename, dirname, join, posix, relative } from "node:path";
import { enhanceCodeBlocks } from "./highlight.ts";
import { REPO } from "./nav.ts";
import { esc } from "./shared/html.ts";

export interface Doc {
  /** Repository path of the Markdown source. */
  src: string;
  /** Site path of the rendered page (a directory, ending in "/"). */
  out: string;
  /** Short name for lists and the breadcrumb. */
  label: string;
  /** One factual line for hub listings and meta description. */
  line: string;
  /** The page's h1, when the site's name for the document differs from its own first heading. */
  title?: string;
  group: "spec" | "learn" | "codec" | "research" | "build";
  /** Standing line (e.g. "Normative", "Explanation", "Guide", "Evidence"). */
  standing?: string;
  /** Codec directory name when group === "codec". */
  codecName?: string;
  /** Uniform codec hub tab when group === "codec". */
  codecTab?: "format" | "notes";
}

const repo = join(import.meta.dir, "../..");

export function docList(): Doc[] {
  const docs: Doc[] = [
    {
      src: "spec/conformance.md",
      out: "spec/conformance/",
      label: "Which rules apply?",
      group: "spec",
      standing: "Guide",
      line: "Trace rules, reader choices and failure cases to tests.",
    },
    {
      src: "spec/vectors/README.md",
      out: "spec/protocol-vectors/",
      label: "Read a 55-byte card",
      group: "spec",
      standing: "Guide",
      line: "Trace a complete card and verify issuer signatures independently.",
    },
    /* ---- Protocol and implementation documents (spec/fhir-codec/*.md & spec/*.md -> spec/<slug>/) ---- */
    {
      src: "spec/fhir-codec/SPEC.md",
      out: "spec/fhir-codec/",
      label: "FHIR Codec & Packs",
      group: "spec",
      standing: "Normative",
      line: "Shared lossless FHIR codec (id 2), columnar + PPMD wire format, content-addressed Packs, and declarative predictions.",
    },
    {
      src: "spec/fhir-codec/EXTENDING.md",
      out: "spec/fhir-codec/extending/",
      label: "Authoring Packs",
      group: "spec",
      standing: "Guide",
      line: "Define predictions, compile a Pack and measure it against Base.",
    },
    {
      src: "spec/overview.md",
      out: "spec/overview/",
      label: "Specification overview",
      group: "spec",
      standing: "Normative",
      line: "Roles (issuer, sending app, reader, pack author, registry), canonical structure names, conformance rules, versioning, and glossary.",
    },
    {
      src: "spec/transport.md",
      out: "spec/transport/",
      label: "Transport: bytes, QR & link text",
      group: "spec",
      standing: "Normative",
      line: "7-byte to 17-digit QR numeric coding, shc2:/ and viewer link prefixes, shc2:/b/ link text, and QR version/EC guidance.",
    },
    {
      src: "spec/card.md",
      out: "spec/card/",
      label: "Card framing, check & reserved tags",
      group: "spec",
      standing: "Normative",
      line: "Card body, codec reference, 2-byte SHA-256 check, 0x80 0x00 authentication wrapper sentinel, exact parse order, and reserved tags.",
    },
    {
      src: "spec/codec-abi.md",
      out: "spec/codec-abi/",
      label: "WASM Engine ABI",
      group: "spec",
      standing: "Normative",
      line: "FHIR Codec WASM Engine ABI (shc2-merkle-decode.wasm / -encode.wasm exports, status codes, zero-import static audit) plus card contents contract.",
    },
    {
      src: "spec/registry.md",
      out: "spec/registry/",
      label: "Registry & pack addressing",
      group: "spec",
      standing: "Normative",
      line: "registry.json schema for built-in raw (id 1) and FHIR Codec (fhir, id 2) with SHA-256 pins for the decoder and the shared Pack catalog.",
    },
    {
      src: "spec/codec-kit.md",
      out: "spec/codec-kit/",
      label: "Pack Authoring & Inputs",
      group: "spec",
      standing: "Guide",
      line: "Shared FHIR Codec engine, Pack sources and compiled objects.",
    },
    {
      src: "spec/auth.md",
      out: "spec/auth/",
      label: "Issuer authentication & VERIFY-ABI",
      group: "spec",
      standing: "Normative",
      line: "Hash-listed cards, inline ML-DSA-65 and classical transitional ES384 signed cards, key references, mixed AKP/EC JWKS, hash lists, revocation, and VERIFY-ABI.",
    },
    {
      src: "spec/evidence.md",
      out: "spec/evidence/",
      label: "Offline verification lists",
      group: "spec",
      standing: "Normative",
      line: "Publish signed binary snapshots, apply incremental updates and verify hash-listed cards offline.",
    },
    {
      src: "spec/preparation.md",
      out: "spec/preparation/",
      label: "Bundle preparation",
      group: "spec",
      standing: "Normative",
      line: "Run optional issuer operations across platforms with a small WebAssembly interface.",
    },
    {
      src: "spec/compact-ips.md",
      out: "spec/compact-ips/",
      label: "Compact patient summaries",
      group: "spec",
      standing: "Normative",
      line: "Prepare compact IPS content before encoding and review changes to narratives and references.",
    },
    {
      src: "spec/linked-records.md",
      out: "spec/linked-records/",
      label: "Linked records & application/shc2",
      group: "spec",
      standing: "Normative",
      line: "Embedded SMART Health Links, AES-256-GCM application/shc2, card binding (binds_sha256), direct U-flag and manifest POST resolution, and inflate caps.",
    },
    {
      src: "spec/reader.md",
      out: "spec/reader/",
      label: "Reader behavior, trust states & refusals",
      group: "spec",
      standing: "Normative",
      line: "Fixed check-then-show order, persistent Worker shc2-merkle-decode.wasm, parallel SHA-256 MKV1 pack fetch, all reader trust states, loud untrusted rules, and outright refusals.",
    },

    /* ---- 2 Explanations (docs/*.md -> learn/<slug>/) ---- */
    {
      src: "docs/security.md",
      out: "learn/security/",
      label: "Security & privacy model",
      group: "learn",
      standing: "Explanation",
      line: "Threat model, the WebAssembly sandbox boundary, check-then-show, hash-list privacy sets, link privacy, and revocation limits.",
    },
    {
      src: "docs/proposal/results.md",
      out: "learn/capacity/",
      label: "How much fits in one QR?",
      group: "learn",
      standing: "Explanation",
      line: "Compare complete cards and issuer-selected alternatives by readings, samples, dates and QR version.",
    },
    {
      src: "docs/proposal/design.md",
      out: "learn/card-design/",
      label: "From a FHIR shape to an offline card",
      group: "learn",
      standing: "Explanation",
      line: "Follow the roles of authors, issuers and readers through the nine card types and optional European IPS Pack.",
    },
    {
      src: "docs/decisions.md",
      out: "learn/decisions/",
      label: "Design decisions & open questions",
      group: "learn",
      standing: "Explanation",
      line: "What the pilot assumes about clinical conformance, shared Packs and offline installation, and what remains before release.",
    },
    {
      src: "docs/review/capacity.md",
      out: "learn/capacity/",
      label: "Which clinical loads fit?",
      group: "learn",
      standing: "Guide",
      line: "Compare retained facts and byte costs across all nine types and two earlier builds.",
    },
    {
      src: "docs/review/trials.md",
      out: "learn/trials/",
      label: "Participant trials",
      group: "learn",
      standing: "Evidence",
      line: "Which handoffs worked in clean checkouts, and where participants needed help.",
    },
    {
      src: "docs/review/compose.md",
      out: "learn/browser-tests/",
      label: "Test the issuer and reader",
      group: "learn",
      standing: "Guide",
      line: "Check keyboard flows, size limits and what the browser can establish.",
    },
    {
      src: "docs/review/baseline.md",
      out: "learn/baseline/",
      label: "Reproduce the baselines",
      group: "learn",
      standing: "Guide",
      line: "Pin both earlier branches and replay the same inputs.",
    },
    {
      src: "docs/review/explore.md",
      out: "learn/experiment/",
      label: "Find a QR boundary",
      group: "learn",
      standing: "Guide",
      line: "Explore a measured crossing with repeated readings.",
    },
    {
      src: "docs/recognition.md",
      out: "build/recognition/",
      label: "Recognizing card types",
      group: "build",
      standing: "Guide",
      line: "See how a reader finds likely uses, checks local requirements and chooses a clinical view.",
    },
    {
      src: "docs/card-ecosystem.md",
      out: "build/ecosystem/",
      label: "Publication and updates",
      group: "build",
      standing: "Guide",
      line: "Clinical versions, optional declarations and catalog updates.",
    },
    {
      src: "tools/cards/example/README.md",
      out: "build/vaccination/",
      label: "Vaccination workshop",
      group: "build",
      standing: "Guide",
      line: "Define a card type and test an independent release.",
    },
    {
      src: "docs/review/quickstart.md",
      out: "build/quickstart/",
      label: "Issue and read a first card",
      group: "build",
      standing: "Guide",
      line: "Install BP support, encode a Bundle, read offline and try a standalone Health Link.",
    },
    {
      src: "docs/review/journey.md",
      out: "build/journey/",
      label: "Follow a signed card",
      group: "build",
      standing: "Guide",
      line: "Reproduce two digital scans from source data to offline verification.",
    },
    {
      src: "cards/README.md",
      out: "build/codec/card-shapes/",
      label: "Author a card from one FHIR shape",
      group: "build",
      standing: "Guide",
      line: "Draft and test a minimal shape, publish open and strict profiles, and try an offline reader.",
    },
    {
      src: "cards/order/README.md",
      out: "build/codec/cycle-order/",
      label: "Cycle log entry order",
      group: "build",
      standing: "Guide",
      line: "Generate a new collection in day order or review an authorized, reversible change to an existing record.",
    },
    {
      src: "docs/making-a-codec.md",
      out: "build/codec/making-a-codec/",
      label: "Authoring a new Pack",
      group: "build",
      standing: "Guide",
      line: "Evaluate Base and a proposed shared Pack on representative FHIR Bundles.",
    },
    {
      src: "docs/visualization-guide.md",
      out: "build/codec/visualization-guide/",
      label: "FHIR-native visualization guide",
      group: "build",
      standing: "Guide",
      line: "Connect a view to a clinical definition, keep source entries accessible and test small screens.",
    },
  ];

  /* ---- Codec docs: only raw has its own FORMAT.md; all Packs share spec/fhir-codec/SPEC.md ---- */
  docs.push({
    src: "codecs/raw/FORMAT.md",
    out: "codecs/raw/format/",
    label: "Wire format",
    title: "raw: wire format",
    group: "codec",
    standing: "Normative",
    codecName: "raw",
    codecTab: "format",
    line: "Normative wire format for built-in raw bytes pass-through (codec id 1).",
  });

  docs.push({
    src: "codecs/cycle-log/NOTES.md",
    out: "codecs/cycle-log/notes/",
    label: "Design notes",
    title: "cycle-log: design notes & expressiveness",
    group: "codec",
    standing: "Explanation",
    codecName: "cycle-log",
    codecTab: "notes",
    line: "Expressiveness survey across common tracking apps, built-in vocabulary evidence, and model design rationale.",
  });

  /* ---- Research (research/*.md -> evidence/research/<slug>/) ---- */
  const research = join(repo, "research");
  if (existsSync(research)) {
    for (const f of readdirSync(research).filter((f: string) => f.endsWith(".md")).sort()) {
      const text = readFileSync(join(research, f), "utf8");
      const title = /^#\s+(.+)$/m.exec(text)?.[1] ?? f;
      const dateMatch = /Research date:\s*(\d{4}-\d{2}-\d{2})/i.exec(text);
      docs.push({
        src: `research/${f}`,
        out: `evidence/research/${f.replace(/\.md$/, "")}/`,
        label: title.replace(/`/g, ""),
        group: "research",
        standing: dateMatch ? `Evidence · ${dateMatch[1]}` : "Evidence",
        line: RESEARCH_LINES[f] ?? firstSentence(text),
      });
    }
  }

  return docs.filter((d) => existsSync(join(repo, d.src)));
}

const RESEARCH_LINES: Record<string, string> = {
  "qr-interop-and-prior-art.md":
    "What scanners and platforms do with binary and digits, prior dense encodings, practical scanning limits, and decoders that ship as code; each fact marked verified or not.",
  "scan-density.md":
    "Practical on-screen QR scan density limits for commodity Android devices, module sizes, and camera framing constraints.",
  "adversarial-histories-prompt.md":
    "Prompt and methodology for discovering edge-case longitudinal tracking histories that stress the cycle-log codec.",
};

function firstSentence(md: string): string {
  const para = md
    .split(/\n\s*\n/)
    .map((p) => p.trim())
    .find((p) => p && !p.startsWith("#")) ?? "";
  return (para.replace(/[*_`]/g, "").split(/(?<=\.)\s/)[0] ?? "").slice(0, 200);
}

/* ---------------------------------------------------------------- */

export function slugify(text: string): string {
  return text
    .toLowerCase()
    .trim()
    .replace(/<[^>]+>/g, "")
    .replace(/&[a-z]+;|&#\d+;/g, "")
    .replace(/[^\p{L}\p{N}\s_-]/gu, "")
    .replace(/\s/g, "-");
}

const decode = (s: string) =>
  s
    .replace(/<[^>]+>/g, "")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, "&");

export interface Heading {
  level: number;
  id: string;
  text: string;
  html: string;
}

/** The headings of a rendered document, with GitHub-style unique ids. */
function headings(html: string): Heading[] {
  const seen = new Map<string, number>();
  const out: Heading[] = [];
  for (const m of html.matchAll(/<h([1-6])>([\s\S]*?)<\/h\1>/g)) {
    const base = slugify(decode(m[2]!)) || "section";
    const n = seen.get(base) ?? 0;
    seen.set(base, n + 1);
    out.push({ level: Number(m[1]), id: n ? `${base}-${n}` : base, text: decode(m[2]!), html: m[2]! });
  }
  return out;
}

/** Repository files a code span may name, by repository path. Generated and ignored directories are left out. */
let fileIndex: string[] | null = null;
function repoFiles(): string[] {
  if (fileIndex) return fileIndex;
  const skip = new Set(["node_modules", ".git", "target", "dist", "generated", ".scratch", "parked"]);
  const out: string[] = [];
  const walk = (dir: string) => {
    for (const name of readdirSync(join(repo, dir))) {
      if (skip.has(name)) continue;
      const rel = dir ? `${dir}/${name}` : name;
      if (statSync(join(repo, rel)).isDirectory()) walk(rel);
      else out.push(rel);
    }
  };
  walk("");
  fileIndex = out;
  return out;
}

/** The repository path a name in a document refers to, looked up next to the document, then from the root, then by unique file name. */
function resolveFile(name: string, docDir: string): string | null {
  const files = repoFiles();
  const clean = name.replace(/^\.\//, "");
  for (const cand of [posix.normalize(posix.join(docDir, clean)), posix.normalize(clean)]) {
    if (files.includes(cand)) return cand;
  }
  if (!clean.includes("/")) {
    const byName = files.filter((f) => basename(f) === clean);
    const near = byName.filter((f) => f.startsWith(docDir + "/"));
    if (near.length === 1) return near[0]!;
    if (byName.length === 1) return byName[0]!;
  } else {
    const tail = files.filter((f) => f.endsWith("/" + clean));
    if (tail.length === 1) return tail[0]!;
  }
  return null;
}

/** Resolve a repository directory referenced by a relative Markdown link (e.g. "../crates/shc2-merkle/" or "spec/"). */
function resolveDir(name: string, docDir: string): string | null {
  const clean = name.replace(/^\.\//, "").replace(/\/+$/, "");
  if (!clean || clean.startsWith("/")) return null;
  for (const cand of [posix.normalize(posix.join(docDir, clean)), posix.normalize(clean)]) {
    if (cand.startsWith("..")) continue;
    const abs = join(repo, cand);
    if (existsSync(abs) && statSync(abs).isDirectory()) return cand;
  }
  return null;
}

/** Relative URL from one site path (a directory) to another site path. */
export function rel(from: string, to: string): string {
  const [toPath, frag] = to.split("#") as [string, string | undefined];
  let r = posix.relative("/" + from, "/" + toPath);
  if (toPath.endsWith("/") && r) r += "/";
  if (!r) r = "./";
  return r + (frag !== undefined ? "#" + frag : "");
}

const LEADING_STANDING_HTML_RE =
  /^\s*(?:<blockquote>\s*<p>\s*(?:<(?:strong|b)>)?Standing:?(?:<\/(?:strong|b)>)?\s*:?[\s\S]*?<\/p>\s*<\/blockquote>|<p>\s*(?:<(?:strong|b)>)?Standing:?(?:<\/(?:strong|b)>)?\s*:?[\s\S]*?<\/p>)\s*/i;

/** Strip a leading `Standing: ...` paragraph or blockquote when the page chrome already displays a standing pill. */
export function stripLeadingStanding(html: string): string {
  return html.replace(LEADING_STANDING_HTML_RE, "");
}

export interface Rendered {
  doc: Doc;
  title: string;
  body: string;
  toc: Heading[];
}

export function renderDocs(docs: Doc[]): Rendered[] {
  const bySrc = new Map(docs.map((d) => [d.src, d]));
  const raw = new Map<string, { html: string; heads: Heading[] }>();
  for (const d of docs) {
    const html = Bun.markdown.html(readFileSync(join(repo, d.src), "utf8"));
    raw.set(d.src, { html, heads: headings(html) });
  }
  /** The document a name refers to, from the document at docDir. */
  const docFor = (name: string, docDir: string): Doc | undefined => {
    const p = resolveFile(name, docDir);
    return p ? bySrc.get(p) : undefined;
  };
  /** The heading of a document numbered "2.2" or "5.1" (heading text starts with the number). */
  const sectionId = (src: string, number: string): string | undefined => {
    const n = number.replace(/\.$/, "");
    return raw.get(src)!.heads.find((h) => h.level >= 2 && new RegExp(`^${n.replace(/\./g, "\\.")}\\.?\\s`).test(h.text))?.id;
  };

  return docs.map((d) => {
    const docDir = dirname(d.src) === "." ? "" : dirname(d.src);
    let { html, heads } = raw.get(d.src)!;
    // heading ids
    let i = 0;
    html = html.replace(/<h([1-6])>([\s\S]*?)<\/h\1>/g, (_m, lvl, inner) => `<h${lvl} id="${heads[i++]!.id}">${inner}</h${lvl}>`);
    // code blocks are left exactly as written: set them aside while links are added
    const blocks: string[] = [];
    html = html.replace(/<pre>[\s\S]*?<\/pre>/g, (m) => `\u0000${blocks.push(m) - 1}\u0000`);
    // Markdown links to other documents, published codec pages, or repository files/directories
    html = html.replace(/<a href="([^"]+)"/g, (m, href: string) => {
      if (/^[a-z]+:|^#|^\//i.test(href)) return m;
      const [path, frag] = href.split("#") as [string, string | undefined];
      const fragSuffix = frag ? "#" + frag : "";
      const target = docFor(path, docDir);
      if (target) {
        // Validate fragment against target headings so no dead anchor is ever emitted.
        const targetHeads = raw.get(target.src)!.heads;
        const validFrag = frag && targetHeads.some((h) => h.id === frag) ? `#${frag}` : "";
        return `<a href="${rel(d.out, target.out + validFrag)}"`;
      }
      const file = resolveFile(path, docDir);
      if (file) {
        const source = /^packs\/([a-z0-9_-]+\.json)$/.exec(file);
        if (source && file !== "packs/catalog.json") return `<a href="${rel(d.out, "packs/source/" + source[1])}"`;
        if (/^cards\/(?:order\/)?[a-z0-9.-]+\.json$/.test(file)) return `<a href="${rel(d.out, file)}"`;
        const codecReadme = /^codecs\/([a-z0-9-]+)\/README\.md$/.exec(file);
        if (codecReadme) return `<a href="${rel(d.out, `codecs/${codecReadme[1]}/`)}"`;
        return `<a href="${REPO}/blob/main/${file}${fragSuffix}"`;
      }
      const dir = resolveDir(path, docDir);
      if (dir) {
        if (dir === "spec") return `<a href="${rel(d.out, "spec/")}"`;
        if (dir === "docs") return `<a href="${rel(d.out, "learn/")}"`;
        return `<a href="${REPO}/tree/main/${dir}${fragSuffix}"`;
      }
      return m;
    });
    // code spans naming a document, with an optional section number after them; code spans naming a file
    html = html.replace(/(<a [^>]*>[\s\S]*?<\/a>)|<code>([^<\s]+?)<\/code>(\s+(?:§\s?)?(\d+(?:\.\d+)*[a-z]?)\b\.?)?/g, (m, anchor, name, after, number) => {
      if (anchor) return m;
      const target = docFor(name, docDir);
      if (target) {
        const sec = number ? sectionId(target.src, number) : undefined;
        if (sec) return `<a href="${rel(d.out, `${target.out}#${sec}`)}"><code>${name}</code>${after.replace(/\.$/, "")}</a>${after.endsWith(".") ? "." : ""}`;
        return `<a href="${rel(d.out, target.out)}"><code>${name}</code></a>${after ?? ""}`;
      }
      if (/^[\w./-]+\.[a-z]{1,5}$/i.test(name) && !/^https?:/.test(name)) {
        const file = resolveFile(name, docDir);
        if (file) {
          return `<a href="${REPO}/blob/main/${file}"><code>${name}</code></a>${after ?? ""}`;
        }
      }
      return m;
    });
    // plain-text references to another document with a section: "SPEC.md §6", "FORMAT.md 5.1"
    html = html.replace(/(<a [^>]*>[\s\S]*?<\/a>|<[^>]+>)|\b([A-Z][A-Z-]+\.md)(\s+§?\s?(\d+(?:\.\d+)*))?/g, (m, tag, name, after, number) => {
      if (tag) return m;
      const target = docFor(name, docDir);
      if (!target) return m;
      const sec = number ? sectionId(target.src, number) : undefined;
      return sec ? `<a href="${rel(d.out, `${target.out}#${sec}`)}">${name}${after}</a>` : `<a href="${rel(d.out, target.out)}">${name}</a>${after ?? ""}`;
    });
    // "§4.2" on its own: a section of this document
    html = html.replace(/(<a [^>]*>[\s\S]*?<\/a>|<[^>]+>)|§\s?(\d+(?:\.\d+)*[a-z]?)/g, (m, tag, number) => {
      if (tag) return m;
      const sec = sectionId(d.src, number);
      return sec ? `<a href="#${sec}">${m}</a>` : m;
    });
    html = html.replace(/\u0000(\d+)\u0000/g, (_m, n) => blocks[Number(n)]!);
    // tables scroll inside a wrapper; code blocks can be reached and scrolled by keyboard
    {
      let heading = heads.find((h) => h.level === 1)?.text ?? d.label;
      const seen = new Map<string, number>();
      html = html
        .replace(/<h[2-6] id="[^"]*">([\s\S]*?)<\/h[2-6]>|<table>/g, (m, inner: string | undefined) => {
          if (inner !== undefined) {
            heading = decode(inner).trim();
            return m;
          }
          const n = (seen.get(heading) ?? 0) + 1;
          seen.set(heading, n);
          return `<div class="tablewrap" tabindex="0" role="region" aria-label="${esc(`Table: ${heading}${n > 1 ? ` (${n})` : ""}`)}">\n<table>`;
        })
        .replace(/<\/table>/g, "</table>\n</div>");
    }
    html = enhanceCodeBlocks(html);
    // the document's own title becomes the page's h1
    const h1 = heads.find((h) => h.level === 1);
    const title = d.title ?? (h1 ? h1.text : d.label);
    html = html.replace(/<h1 id="[^"]*">[\s\S]*?<\/h1>\s*/, "");
    if (d.standing) {
      html = stripLeadingStanding(html);
    }
    return { doc: d, title, body: html, toc: heads.filter((h) => h.level === 2 || h.level === 3) };
  });
}

export function tocHtml(toc: Heading[]): string {
  if (toc.length < 3) return "";
  let out = "";
  let open = false;
  for (const h of toc) {
    if (h.level === 2) {
      if (open) out += "</ol></li>";
      out += `<li><a href="#${h.id}">${inlineText(h.html)}</a>`;
      open = false;
      const next = toc[toc.indexOf(h) + 1];
      if (next && next.level === 3) {
        out += "<ol>";
        open = true;
      } else out += "</li>";
    } else out += `<li><a href="#${h.id}">${inlineText(h.html)}</a></li>`;
  }
  if (open) out += "</ol></li>";
  return `<nav class="toc" aria-labelledby="toc-h"><details id="toc" open><summary id="toc-h">Contents</summary><ol>${out}</ol></details></nav>`;
}

/** Heading markup without links, for the contents list. */
const inlineText = (h: string) => h.replace(/<\/?a[^>]*>/g, "");

export const repoPath = (abs: string) => relative(repo, abs);
export { esc };
