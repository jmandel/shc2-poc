/**
 * nav.ts — the header and footer shared by every page of the site, in the house style of
 * smart-health-checkin.org (spectrum stripe, SMART logo mark, platform sections on the right,
 * a platform-level footer). Pair with site/common.css. No script is needed to show or use them.
 *
 *   siteHeader("codecs", "../../../")   `root` is the relative path from the page to the site root
 *   siteFooter("../../../")
 * Static page templates hold the markers <!--site-header--> and <!--site-footer-->; fillChrome()
 * replaces them. Kept free of Node imports: browser code imports REPO from here.
 */
import { PAGE_NAMES } from "./shared/terms.ts";

export type SitePage = "home" | "viewer" | "compose" | "codecs" | "scan" | "developers" | "reference";

export const REPO = "https://github.com/jmandel/shc2-poc";

/**
 * Top-level platform navigation: intentionally codec-agnostic so the site scales from 1 to 100
 * codecs without crowding the header. Codec-specific tools, profiles, and sample records live
 * under each codec's hub at codecs/<name>/.
 */
export const SITE_LINKS: { page: SitePage; label: string; href: string }[] = [
  { page: "viewer", label: PAGE_NAMES.viewer, href: "view/" },
  { page: "compose", label: "Compose", href: "compose/" },
  { page: "codecs", label: PAGE_NAMES.codecs, href: "codecs/" },
  { page: "scan", label: PAGE_NAMES.scan, href: "scan-test/" },
  { page: "developers", label: PAGE_NAMES.developers, href: "developers/" },
  { page: "reference", label: PAGE_NAMES.reference, href: "reference/" },
];

/** Platform-level specification documents rendered as pages (site/docs.ts). */
export const DOC_LINKS: { label: string; href: string }[] = [
  { label: "Architecture & data flow", href: "reference/architecture/" },
  { label: "Principles", href: "reference/principles/" },
  { label: "Design", href: "reference/design/" },
  { label: "Codec interface (ABI)", href: "reference/codec-abi/" },
  { label: "Codec directory & registry", href: "codecs/" },
  { label: "Research notes", href: "reference/#research" },
];

/** Links exposed in the header More / Menu dropdown under Specs & Architecture and Agents & Source. */
export const MENU_SPEC_LINKS: { label: string; href: string }[] = [
  { label: "Architecture & data flow", href: "reference/architecture/" },
  { label: "Codec directory & registry", href: "codecs/" },
  { label: "Codec interface (ABI)", href: "reference/codec-abi/" },
  { label: "Design", href: "reference/design/" },
  { label: "Principles", href: "reference/principles/" },
  { label: "Research notes", href: "reference/#research" },
];

export const MENU_AGENT_LINKS: { label: string; href: string }[] = [
  { label: "llms.txt", href: "llms.txt" },
  { label: "llms-full.txt", href: "llms-full.txt" },
  { label: "registry.json", href: "registry.json" },
  { label: "Source on GitHub", href: REPO },
];

/** The SMART logo mark, as smart-health-checkin.org's site chrome draws it. */
export const MARK = `<svg viewBox="59 -1 91 75" aria-hidden="true" focusable="false">`
  + `<polygon fill="#722772" points="83.91 0 93.42 0 104.56 18.47 116.03 0 125.28 0 104.58 33.96"/>`
  + `<polygon fill="#e24a31" points="60.61 35.72 65.37 28.16 87.76 28.16 76.67 9.49 81.3 1.87 101.89 35.72"/>`
  + `<polygon fill="#e77d26" points="128 1.73 132.76 9.55 121.5 28.16 144.06 28.16 148.69 35.72 107.4 35.72"/>`
  + `<polygon fill="#89bf44" points="148.72 38.78 143.97 46.33 121.57 46.33 132.66 65.16 128.03 72.78 107.44 38.78"/>`
  + `<polygon fill="#f1b42a" points="81.28 72.77 76.53 64.94 87.78 46.33 65.23 46.33 60.6 38.78 101.89 38.78"/>`
  + `<polygon fill="#64aed0" points="125.46 73.22 115.89 73.22 104.68 54.63 93.14 73.22 83.82 73.22 104.66 39.04"/>`
  + `</svg>`;

const SPECTRUM = `<div class="smart-spectrum" aria-hidden="true"><i></i><i></i><i></i><i></i><i></i><i></i></div>`;
const CARET = `<svg viewBox="0 0 10 10" aria-hidden="true"><path d="M2 4l3 3 3-3" stroke="currentColor" stroke-width="1.6" fill="none" stroke-linecap="round" stroke-linejoin="round"/></svg>`;
const href = (root: string, h: string) => (/^https?:/.test(h) ? h : root + h || "./");

export function siteHeader(current: SitePage, root = ""): string {
  const items = SITE_LINKS.map((l) => `<li><a href="${href(root, l.href)}"${l.page === current ? ' aria-current="page"' : ""}>${l.label}</a></li>`).join("");
  const navItems = `<li class="menu-group menu-tools">Navigate</li>`
    + `<li class="menu-tools"><a href="${root || "./"}"${current === "home" ? ' aria-current="page"' : ""}>${PAGE_NAMES.home}</a></li>`
    + SITE_LINKS.map((l) => `<li class="menu-tools"><a href="${href(root, l.href)}"${l.page === current ? ' aria-current="page"' : ""}>${l.label}</a></li>`).join("");
  const specItems = `<li class="menu-group menu-desk-first">Specs &amp; Architecture</li>`
    + MENU_SPEC_LINKS.map((l) => `<li><a href="${href(root, l.href)}">${l.label}</a></li>`).join("");
  const agentItems = `<li class="menu-group">Agents &amp; Source</li>`
    + MENU_AGENT_LINKS.map((l) => `<li><a href="${href(root, l.href)}">${l.label}</a></li>`).join("");
  const menuItems = navItems + specItems + agentItems;
  return `<a class="skip" href="#main">Skip to content</a>
<header class="site">${SPECTRUM}
<div class="rail bar">
<a class="mark-link" href="${root || "./"}"${current === "home" ? ' aria-current="page"' : ""}>${MARK}<span class="mark-title"><b>SMART Health Cards Lab</b> <span>lab.smarthealth.cards</span></span></a>
<nav class="sections" aria-label="Sections"><ul>${items}</ul></nav>
<details class="menu"><summary><span class="menu-lbl-mobile">Menu</span><span class="menu-lbl-desk">More</span> ${CARET}</summary><nav aria-label="Site menu"><ul>${menuItems}</ul></nav></details>
</div>
</header>`;
}

export function siteFooter(root = ""): string {
  const col = (title: string, links: { label: string; href: string }[]) =>
    `<div><h2>${title}</h2><ul>${links.map((l) => `<li><a href="${href(root, l.href)}">${l.label}</a></li>`).join("")}</ul></div>`;
  return `<footer class="site">${SPECTRUM}
<div class="rail">
<div class="foot-cols">
${col("Platform", [{ label: PAGE_NAMES.home, href: "" }, ...SITE_LINKS.filter((l) => l.page !== "reference")])}
${col("Specification", [{ label: PAGE_NAMES.reference, href: "reference/" }, ...DOC_LINKS.filter((l) => l.href !== "codecs/")])}
${col("Project", [{ label: "llms.txt", href: "llms.txt" }, { label: "llms-full.txt", href: "llms-full.txt" }, { label: "registry.json", href: "registry.json" }, { label: "Source on GitHub", href: REPO }, { label: "MIT licence", href: `${REPO}/blob/main/LICENSE` }, { label: "Fonts and their licences", href: "reference/#fonts" }])}
</div>
<div class="foot-fine"><p>SMART Health Cards Lab (<code>lab.smarthealth.cards</code>) — an experimental R&amp;D workbench for portable WebAssembly QR codecs, embedded SHLinks, and post-quantum auth; not a published SMART specification. Every record on this site is synthetic.</p><p>MIT</p></div>
</div>
</footer>`;
}

/** Fill the header and footer markers of a static page template. */
export function fillChrome(html: string, current: SitePage, root: string): string {
  if (!html.includes("<!--site-header-->") || !html.includes("<!--site-footer-->")) throw new Error(`page template for ${current} lacks the header or footer marker`);
  return html.replace("<!--site-header-->", siteHeader(current, root)).replace("<!--site-footer-->", siteFooter(root));
}
