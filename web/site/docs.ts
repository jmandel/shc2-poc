// Renders the repository's Markdown documents as pages of the site, at build time, with
// Bun.markdown.html (tables, fenced code and strikethrough built in). Added here:
//   - heading ids (GitHub's slugs) and a contents list per page;
//   - links between documents: a Markdown link to another document, a code span naming one
//     (`MAPPING.md`, `spec/card.md`), and a section reference after it ("MAPPING.md §6",
//     "FORMAT.md 5.1") or on its own ("§4.2", within the same document) become links to the
//     rendered page and heading;
//   - a Markdown link or code span naming a repository file or directory links to GitHub (or to
//     its published site URL for codec hubs and model.d.ts.txt);
//   - tables in a scrolling wrapper, code blocks reachable by keyboard.

import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { basename, dirname, join, posix, relative } from "node:path";
import { DOMAIN_CODECS_ORDERED } from "./shared/codec-groups.ts";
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
  codecTab?: "format" | "mapping" | "notes";
}

const repo = join(import.meta.dir, "../..");

const ALL_CODEC_NAMES: readonly string[] = [
  "raw",
  "fhir-generic",
  ...DOMAIN_CODECS_ORDERED,
];

export function docList(): Doc[] {
  const docs: Doc[] = [
    /* ---- 11 Normative Specifications (spec/merkle-v1/*.md & spec/*.md -> spec/<slug>/) ---- */
    {
      src: "spec/merkle-v1/SPEC.md",
      out: "spec/merkle-v1/",
      label: "Merkle v1 engine & MKV1 packs",
      group: "spec",
      standing: "Normative",
      line: "Unified shc2-merkle (id 3) lossless FHIR engine, SH2 single-stream Dremel + PPMD wire format, canonical MKV1 object store, and declarative views.",
    },
    {
      src: "spec/merkle-v1/EXTENDING.md",
      out: "spec/merkle-v1/extending/",
      label: "Authoring MKV1 packs",
      group: "spec",
      standing: "Normative",
      line: "Permissionless pure-data domain & regional MKV1 pack authoring: atomic per-CodeSystem vocabs, append-only version deltas, priors, tables, and declarative views.",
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
      line: "Merkle v1 WASM Engine ABI (shc2-merkle-decode.wasm / -encode.wasm exports, status codes, zero-import static audit) plus card contents contract and legacy CODEC-ABI appendix.",
    },
    {
      src: "spec/registry.md",
      out: "spec/registry/",
      label: "Registry & pack addressing",
      group: "spec",
      standing: "Normative",
      line: "registry.json schema for built-in raw (id 1) and unified shc2-merkle (id 3) with mandatory SHA-256 pins, 15 shipped MKV1 domain manifests, and hash-addressed lookup.",
    },
    {
      src: "spec/codec-kit.md",
      out: "spec/codec-kit/",
      label: "Pack Authoring & Inputs",
      group: "spec",
      standing: "Normative",
      line: "Shared shc2-merkle engine crate, assets/merkle-inputs/, atomic MKV1 pack objects (VocabObj, PriorObj, TableObj, ViewObj, TextModelObj), build_packs, prepare(), and budget thinning.",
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
      line: "Threat model, the WebAssembly sandbox boundary, check-then-show, honest hash-list anonymity sets, link privacy, and revocation limits.",
    },
    {
      src: "docs/decisions.md",
      out: "learn/decisions/",
      label: "Design decisions & open questions",
      group: "learn",
      standing: "Explanation",
      line: "Goals, non-goals, settled architectural trade-offs across transport, sandboxing, closed FHIR profiles, and post-quantum auth, plus open questions.",
    },
    /* ---- 3 Pack & Domain Authoring Guides (docs/*.md -> build/codec/<slug>/) ---- */
    {
      src: "docs/making-a-codec.md",
      out: "build/codec/making-a-codec/",
      label: "Authoring a new MKV1 domain pack",
      group: "build",
      standing: "Guide",
      line: "End-to-end playbook for evaluating A0 baseline size, defining closed FHIR R4 profiles, building pure-data MKV1 pack overlays (zero WASM), and verifying against repository gates.",
    },
    {
      src: "docs/model-dts-guide.md",
      out: "build/codec/schema-guide/",
      label: "TypeScript schema & model.d.ts guide",
      group: "build",
      standing: "Guide",
      line: "Conventions for self-contained codec model.d.ts files, top-down sections, JSDoc bounds, clinical @code tags, and zero drift from Rust.",
    },
    {
      src: "docs/visualization-guide.md",
      out: "build/codec/visualization-guide/",
      label: "FHIR-native visualization guide",
      group: "build",
      standing: "Guide",
      line: "Best practices for FHIR-native, clinically safe, XSS-hardened, responsive clinical viewer plugins across 320px–1280px viewports.",
    },
  ];

  /* ---- Codec Normative Docs (all 15 codecs!) ---- */
  for (const name of ALL_CODEC_NAMES) {
    docs.push({
      src: `codecs/${name}/FORMAT.md`,
      out: `codecs/${name}/format/`,
      label: "Wire format",
      title: `${name}: wire format`,
      group: "codec",
      standing: "Normative",
      codecName: name,
      codecTab: "format",
      line: `Normative bit- and byte-level wire format specification and checked test vectors for the ${name} codec.`,
    });
    docs.push({
      src: `codecs/${name}/MAPPING.md`,
      out: `codecs/${name}/mapping/`,
      label: "FHIR mapping",
      title: `${name}: FHIR mapping`,
      group: "codec",
      standing: "Normative",
      codecName: name,
      codecTab: "mapping",
      line:
        name === "raw"
          ? "Normative raw-bytes identity specification and optional UTF-8 FHIR JSON convention for built-in codec id 1."
          : name === "fhir-generic"
            ? "Normative mapping between universal FHIR Bundles (R4–R6), resource:N reference rewriting, and the wire format."
            : `Normative mapping between ${name} closed FHIR R4 profiles and the wire format.`,
    });
  }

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
        const codecReadme = /^codecs\/([a-z0-9-]+)\/README\.md$/.exec(file);
        if (codecReadme) return `<a href="${rel(d.out, `codecs/${codecReadme[1]}/`)}"`;
        const codecModel = /^codecs\/([a-z0-9-]+)\/model\.d\.ts$/.exec(file);
        if (codecModel) return `<a href="${rel(d.out, `codecs/${codecModel[1]}/model.d.ts.txt`)}"`;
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
          const codecModel = /^codecs\/([a-z0-9-]+)\/model\.d\.ts$/.exec(file);
          if (codecModel) return `<a href="${rel(d.out, `codecs/${codecModel[1]}/model.d.ts.txt`)}"><code>${name}</code></a>${after ?? ""}`;
          return `<a href="${REPO}/blob/main/${file}"><code>${name}</code></a>${after ?? ""}`;
        }
      }
      return m;
    });
    // plain-text references to another document with a section: "MAPPING.md §6", "FORMAT.md 5.1"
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
