// The page shell for pages written at build time (home, reference, documents, registry).

import { siteFooter, siteHeader, type SitePage } from "./nav.ts";

export const esc = (s: unknown) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
export const num = new Intl.NumberFormat("en-US");

export interface PageSpec {
  title: string;
  description: string;
  current: SitePage;
  /** Relative path from the page to the site root: "" for the root, "../" one level down, and so on. */
  root: string;
  body: string;
  /** Extra markup for <head>, before the stylesheets. */
  head?: string;
  /** The page's own stylesheet, relative to the page. */
  css?: string;
  mainClass?: string;
}

export function page(p: PageSpec): string {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="text-scale" content="scale">
<title>${esc(p.title)}</title>
<meta name="description" content="${esc(p.description)}">
<link rel="icon" href="data:,">
${p.head ?? ""}<link rel="stylesheet" href="${p.root}common.css">
${p.css ? `<link rel="stylesheet" href="${p.css}">\n` : ""}</head>
<body>
${siteHeader(p.current, p.root)}
<main id="main"${p.mainClass ? ` class="${p.mainClass}"` : ""}>
${p.body}
</main>
${siteFooter(p.root)}
</body>
</html>
`;
}
