// Renders the repository's Markdown documents as pages of the site, at build time, with
// Bun.markdown.html (Bun 1.4; tables, fenced code and strikethrough built in). Added here:
//   - heading ids (GitHub's slugs) and a contents list per page;
//   - links between documents: a Markdown link to another document, a code span naming one
//     (`MAPPING.md`), and a section reference after it ("MAPPING.md §6", "FORMAT.md 5.1") or on its
//     own ("§4.2", within the same document) become links to the rendered page and heading;
//   - a code span naming a file of the repository (`model.ts`, `rust/core/src/walk.rs`) links to
//     that file on GitHub;
//   - tables in a scrolling wrapper, code blocks reachable by keyboard.

import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { basename, dirname, join, posix, relative } from "node:path";
import { REPO } from "./nav.ts";
import { esc } from "./layout.ts";
import { TERMS } from "./shared/terms.ts";

export interface Doc {
  /** Repository path of the Markdown source. */
  src: string;
  /** Site path of the rendered page (a directory, ending in "/"). */
  out: string;
  /** Short name for lists and the breadcrumb. */
  label: string;
  /** One factual line for the Reference page. */
  line: string;
  /** The page's h1, when the site's name for the document differs from its own first heading. */
  title?: string;
  group: "project" | "codec" | "research";
}

const repo = join(import.meta.dir, "..");

export function docList(): Doc[] {
  const docs: Doc[] = [
    { src: "DESIGN.md", out: "reference/design/", label: "Card format & design", group: "project", line: "The design: digits in the QR, the card, the codec, what has been measured and what is still open." },
    { src: "CODEC-ABI.md", out: "reference/codec-abi/", label: "Codec interface (ABI)", group: "project", line: "What a codec module must export and guarantee, 1A envelopes, shared strpool compression, and what a host does to run one." },
    { src: "SIGNING.md", out: "reference/signing/", label: "Signing & SHLinks", group: "project", line: "Post-quantum ML-DSA-65 signing (hash buckets, self-hosted application/shc2 behind direct or manifest SHLinks, inline signatures), binds_sha256 preview binding, AKP JWKS, and VERIFY-ABI." },
    { src: "PRINCIPLES.md", out: "reference/principles/", label: "Principles", group: "project", line: "How this is meant to work: the statements the design, the model, the profiles and the pages are held to." },
    { src: "codecs/cycle-log/README.md", out: "codecs/cycle-log/readme/", label: "Build & files (README)", group: "codec", line: "The cycle-log codec's source layout, build commands, tests, and measurements for each sample record." },
    { src: "codecs/cycle-log/MODEL.md", out: "codecs/cycle-log/model/", label: TERMS.modelDesign, title: `cycle-log: ${TERMS.modelDesign.toLowerCase()}`, group: "codec", line: "The model's design: what it carries and why, the evidence for the built-in vocabulary, the samples and the measurements." },
    { src: "codecs/cycle-log/MAPPING.md", out: "codecs/cycle-log/mapping/", label: "FHIR mapping", group: "codec", line: "How each fact of the model becomes FHIR resources, with every code used and how it was checked." },
    { src: "codecs/cycle-log/FORMAT.md", out: "codecs/cycle-log/format/", label: "Wire format", group: "codec", line: "The bit-level format: the range coder, its probability models and the order of the walk, precise enough to reimplement." },
    { src: "codecs/cycle-log/EXPRESSIVENESS.md", out: "codecs/cycle-log/expressiveness/", label: "What the model carries", group: "codec", line: "What common tracking apps record, field by field, and which of it the model carries, approximates or leaves out." },
    { src: "codecs/cycle-log/lift/LIFT.md", out: "codecs/cycle-log/lift/", label: "Lifting and fitting", group: "codec", line: "Reading any FHIR Bundle into the model with a report on every resource, and reducing a record step by step to fit a QR code (experimental)." },
    { src: "codecs/cycle-log/lift/REDUCTIONS.md", out: "codecs/cycle-log/reductions/", label: "Reductions measured", group: "codec", line: "Each kind of reduction step measured on the samples: the bytes it saves and what it changes or leaves out." },
  ];
  const research = join(repo, "research");
  if (existsSync(research)) {
    for (const f of readdirSync(research).filter((f) => f.endsWith(".md")).sort()) {
      const text = readFileSync(join(research, f), "utf8");
      const title = /^#\s+(.+)$/m.exec(text)?.[1] ?? f;
      docs.push({ src: `research/${f}`, out: `reference/research/${f.replace(/\.md$/, "")}/`, label: title.replace(/`/g, ""), group: "research", line: RESEARCH_LINES[f] ?? firstSentence(text) });
    }
  }
  return docs.filter((d) => existsSync(join(repo, d.src)));
}

const RESEARCH_LINES: Record<string, string> = {
  "qr-interop-and-prior-art.md": "What scanners and platforms do with binary and digits, prior dense encodings, practical scanning limits, and decoders that ship as code; each fact marked verified or not.",
};

function firstSentence(md: string): string {
  const para = md.split(/\n\s*\n/).map((p) => p.trim()).find((p) => p && !p.startsWith("#")) ?? "";
  return (para.replace(/[*_`]/g, "").split(/(?<=\.)\s/)[0] ?? "").slice(0, 200);
}

/* ---------------------------------------------------------------- */

export function slugify(text: string): string {
  return text.toLowerCase().trim().replace(/<[^>]+>/g, "").replace(/&[a-z]+;|&#\d+;/g, "").replace(/[^\p{L}\p{N}\s_-]/gu, "").replace(/\s/g, "-");
}

const decode = (s: string) => s.replace(/<[^>]+>/g, "").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, "&");

interface Heading { level: number; id: string; text: string; html: string }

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
  for (const cand of [posix.normalize(posix.join(docDir, clean)), posix.normalize(clean)]) if (files.includes(cand)) return cand;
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

/** Relative URL from one site path (a directory) to another site path. */
export function rel(from: string, to: string): string {
  const [toPath, frag] = to.split("#") as [string, string | undefined];
  let r = posix.relative("/" + from, "/" + toPath);
  if (toPath.endsWith("/") && r) r += "/";
  if (!r) r = "./";
  return r + (frag !== undefined ? "#" + frag : "");
}

export interface Rendered { doc: Doc; title: string; body: string; toc: Heading[] }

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
    // Markdown links to other documents or repository files
    html = html.replace(/<a href="([^"]+)"/g, (m, href: string) => {
      if (/^[a-z]+:|^#|^\//i.test(href)) return m;
      const [path, frag] = href.split("#") as [string, string | undefined];
      const target = docFor(path, docDir);
      if (target) return `<a href="${rel(d.out, target.out + (frag ? "#" + frag : ""))}"`;
      const file = resolveFile(path, docDir);
      return file ? `<a href="${REPO}/blob/main/${file}${frag ? "#" + frag : ""}"` : m;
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
        if (file) return `<a href="${REPO}/blob/main/${file}"><code>${name}</code></a>${after ?? ""}`;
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
    // Each scrolling table is a region named after the heading it sits under ("Table: Sizes"), numbered
    // when one heading has several, so no two landmarks share a name.
    {
      let heading = heads.find((h) => h.level === 1)?.text ?? d.label;
      const seen = new Map<string, number>();
      html = html.replace(/<h[2-6] id="[^"]*">([\s\S]*?)<\/h[2-6]>|<table>/g, (m, inner: string | undefined) => {
        if (inner !== undefined) { heading = decode(inner).trim(); return m; }
        const n = (seen.get(heading) ?? 0) + 1;
        seen.set(heading, n);
        return `<div class="tablewrap" tabindex="0" role="region" aria-label="${esc(`Table: ${heading}${n > 1 ? ` (${n})` : ""}`)}">\n<table>`;
      }).replace(/<\/table>/g, "</table>\n</div>");
    }
    html = html.replace(/<pre>/g, `<pre tabindex="0">`);
    // the document's own title becomes the page's h1
    const h1 = heads.find((h) => h.level === 1);
    const title = d.title ?? (h1 ? h1.text : d.label);
    html = html.replace(/<h1 id="[^"]*">[\s\S]*?<\/h1>\s*/, "");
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
      if (next && next.level === 3) { out += "<ol>"; open = true; } else out += "</li>";
    } else out += `<li><a href="#${h.id}">${inlineText(h.html)}</a></li>`;
  }
  if (open) out += "</ol></li>";
  return `<nav class="toc" aria-labelledby="toc-h"><details id="toc" open><summary id="toc-h">Contents</summary><ol>${out}</ol></details></nav>`;
}

/** Heading markup without links, for the contents list. */
const inlineText = (h: string) => h.replace(/<\/?a[^>]*>/g, "");

export const repoPath = (abs: string) => relative(repo, abs);
export { esc };
