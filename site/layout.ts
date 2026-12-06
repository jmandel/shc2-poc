// The page shell for pages written at build time (home, reference, documents, registry).

import { siteFooter, siteHeader, type NavPage } from "./nav.ts";

export const esc = (s: unknown) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
export const num = new Intl.NumberFormat("en-US");

export interface PageSpec {
  title: string;
  description: string;
  current: NavPage;
  /** Relative path from the page to the site root: "" for the root, "../" one level down, and so on. */
  root: string;
  body: string;
  /** Extra markup for <head>, before the stylesheets. */
  head?: string;
  /** The page's own stylesheet, relative to the page. */
  css?: string;
  mainClass?: string;
}

const COPY_SCRIPT = `<script>(function(){document.addEventListener("click",function(e){var b=e.target&&e.target.closest&&e.target.closest(".code-copy");if(!b)return;var c=b.closest(".codeblock");var code=c&&c.querySelector("pre code");if(!code)return;var txt=code.textContent||"";var done=function(){var l=b.querySelector(".code-copy-lbl");b.classList.add("copied");if(l)l.textContent="\\u2713 Copied";clearTimeout(b._t);b._t=setTimeout(function(){b.classList.remove("copied");if(l)l.textContent="Copy";},1800);};var fb=function(){var ta=document.createElement("textarea");ta.value=txt;ta.setAttribute("readonly","");ta.style.position="fixed";ta.style.opacity="0";document.body.appendChild(ta);ta.select();try{document.execCommand("copy");done();}catch(_){}document.body.removeChild(ta);};if(navigator.clipboard&&navigator.clipboard.writeText){navigator.clipboard.writeText(txt).then(done,fb);}else{fb();}});})();</script>\n`;

export function page(p: PageSpec): string {
  const copyScript = p.body.includes('class="code-copy"') ? COPY_SCRIPT : "";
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
${copyScript}</body>
</html>
`;
}
