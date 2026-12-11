/**
 * nav.ts — the header and footer shared by every page of the site, in the house style of
 * smart-health-checkin.org (spectrum stripe, SMART logo mark, platform sections on the right,
 * a prominent View button, and a platform-level footer). Pair with site/common.css. No script is
 * needed to show or use them.
 *
 *   siteHeader("codecs", "../../../")   `root` is the relative path from the page to the site root
 *   siteFooter("../../../")
 * Static page templates hold the markers <!--site-header--> and <!--site-footer-->; fillChrome()
 * replaces them. Kept free of Node imports: browser code imports REPO from here.
 */
import { PAGE_NAMES } from "./shared/terms.ts";

export type SitePage =
  | "home"
  | "learn"
  | "build"
  | "spec"
  | "codecs"
  | "packs"
  | "tools"
  | "evidence"
  | "viewer"
  | "compose"
  | "scan";

/** Legacy aliases accepted by fillChrome() / siteHeader() so sub-app builds never break. */
export type NavPage = SitePage | "developers" | "reference";

function normalizePage(page: NavPage): SitePage {
  if (page === "developers") return "build";
  if (page === "reference") return "spec";
  return page;
}

export const REPO = "https://github.com/jmandel/shc2-poc";

/** Top-level platform navigation links (beside the prominent View button and More / Menu dropdown). */
export const SITE_LINKS: { page: SitePage; label: string; href: string }[] = [
  { page: "learn", label: "Learn", href: "learn/" },
  { page: "build", label: "Build", href: "build/" },
  { page: "spec", label: "Spec", href: "spec/" },
  { page: "codecs", label: PAGE_NAMES.codecs, href: "codecs/" },
  { page: "packs", label: PAGE_NAMES.packs, href: "packs/" },
  { page: "evidence", label: "Evidence", href: "evidence/" },
  { page: "compose", label: "Compose", href: "compose/" },
];

export const MENU_LEARN_LINKS: { label: string; href: string }[] = [
  { label: "Learn overview", href: "learn/" },
  { label: "Card anatomy", href: "learn/anatomy/" },
  { label: "Trust & verification", href: "learn/trust/" },
  { label: "Engine & data packs", href: "learn/codecs/" },
  { label: "Security & privacy", href: "learn/security/" },
  { label: "Design decisions", href: "learn/decisions/" },
];

export const MENU_BUILD_LINKS: { label: string; href: string }[] = [
  { label: "Build overview", href: "build/" },
  { label: "Read a card", href: "build/read/" },
  { label: "Make a card", href: "build/make/" },
  { label: "Issue signed cards", href: "build/issue/" },
  { label: "Publish a data pack", href: "build/codec/" },
];

export const MENU_SPEC_LINKS: { label: string; href: string }[] = [
  { label: "All specifications", href: "spec/" },
  { label: "Merkle v1 wire & MKV1", href: "spec/merkle-v1/" },
  { label: "Authoring MKV1 packs", href: "spec/merkle-v1/extending/" },
  { label: "Overview", href: "spec/overview/" },
  { label: "Transport", href: "spec/transport/" },
  { label: "Card framing", href: "spec/card/" },
  { label: "Issuer auth", href: "spec/auth/" },
  { label: "WASM Engine ABI", href: "spec/codec-abi/" },
  { label: "Registry", href: "spec/registry/" },
  { label: "Pack Authoring & Inputs", href: "spec/codec-kit/" },
  { label: "Linked records", href: "spec/linked-records/" },
  { label: "Reader behavior", href: "spec/reader/" },
  { label: PAGE_NAMES.profiles, href: "profiles/" },
];

export const MENU_TOOL_LINKS: { page: SitePage; label: string; href: string }[] = [
  { page: "viewer", label: PAGE_NAMES.viewer, href: "view/" },
  { page: "compose", label: "Compose", href: "compose/" },
  { page: "packs", label: "Manifest & Pack Explorer", href: "packs/" },
  { page: "scan", label: PAGE_NAMES.scan, href: "scan-test/" },
];

export const MENU_AGENT_LINKS: { label: string; href: string }[] = [
  { label: "llms.txt", href: "llms.txt" },
  { label: "llms-full.txt", href: "llms-full.txt" },
  { label: "packs/catalog.json", href: "packs/catalog.json" },
  { label: "registry.json", href: "registry.json" },
  { label: "Source on GitHub", href: REPO },
];

/** Platform-level specification links for footer and external references. */
export const DOC_LINKS: { label: string; href: string }[] = [
  { label: "Merkle v1 engine & MKV1 packs", href: "spec/merkle-v1/" },
  { label: "Authoring MKV1 packs", href: "spec/merkle-v1/extending/" },
  { label: "Specification overview", href: "spec/overview/" },
  { label: "Transport (QR & link text)", href: "spec/transport/" },
  { label: "Card framing & check", href: "spec/card/" },
  { label: "Issuer auth & VERIFY-ABI", href: "spec/auth/" },
  { label: "WASM Engine ABI", href: "spec/codec-abi/" },
  { label: "Registry & pack addressing", href: "spec/registry/" },
  { label: "Pack Authoring & Inputs", href: "spec/codec-kit/" },
  { label: "Linked records", href: "spec/linked-records/" },
  { label: "Reader behavior", href: "spec/reader/" },
  { label: PAGE_NAMES.profiles, href: "profiles/" },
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

export function siteHeader(currentPage: NavPage, root = ""): string {
  const current = normalizePage(currentPage);
  const items = SITE_LINKS.map(
    (l) => `<li><a href="${href(root, l.href)}"${l.page === current ? ' aria-current="page"' : ""}>${l.label}</a></li>`,
  ).join("");

  const navItems = `<li class="menu-group menu-tools">Navigate</li>`
    + `<li class="menu-tools"><a href="${root || "./"}"${current === "home" ? ' aria-current="page"' : ""}>${PAGE_NAMES.home}</a></li>`
    + `<li class="menu-tools"><a href="${href(root, "codecs/")}"${current === "codecs" ? ' aria-current="page"' : ""}>${PAGE_NAMES.codecs}</a></li>`
    + `<li class="menu-tools"><a href="${href(root, "evidence/")}"${current === "evidence" ? ' aria-current="page"' : ""}>Evidence</a></li>`;

  const learnItems = `<li class="menu-group menu-desk-first">Learn</li>`
    + MENU_LEARN_LINKS.map((l) => `<li><a href="${href(root, l.href)}">${l.label}</a></li>`).join("");

  const buildItems = `<li class="menu-group">Build</li>`
    + MENU_BUILD_LINKS.map((l) => `<li><a href="${href(root, l.href)}">${l.label}</a></li>`).join("");

  const specItems = `<li class="menu-group">Spec</li>`
    + MENU_SPEC_LINKS.map((l) => `<li><a href="${href(root, l.href)}">${l.label}</a></li>`).join("");

  const toolItems = `<li class="menu-group">Tools</li>`
    + MENU_TOOL_LINKS.map(
      (l) => `<li${l.page === "compose" ? ' class="menu-tools"' : ""}><a href="${href(root, l.href)}"${l.page === current ? ' aria-current="page"' : ""}>${l.label}</a></li>`,
    ).join("");

  const agentItems = `<li class="menu-group">Agents &amp; Source</li>`
    + MENU_AGENT_LINKS.map((l) => `<li><a href="${href(root, l.href)}">${l.label}</a></li>`).join("");

  const menuItems = navItems + learnItems + buildItems + specItems + toolItems + agentItems;

  return `<a class="skip" href="#main">Skip to content</a>
<header class="site">${SPECTRUM}
<div class="rail bar">
<a class="mark-link" href="${root || "./"}"${current === "home" ? ' aria-current="page"' : ""}>${MARK}<span class="mark-title"><b>SMART Health Cards Lab</b> <span>lab.smarthealth.cards</span></span></a>
<nav class="sections" aria-label="Sections"><ul>${items}</ul></nav>
<a class="nav-view-btn" href="${href(root, "view/")}"${current === "viewer" ? ' aria-current="page"' : ""}>View</a>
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
${col("Explore", [
    { label: PAGE_NAMES.home, href: "" },
    { label: "Learn", href: "learn/" },
    { label: "Card anatomy", href: "learn/anatomy/" },
    { label: "Trust & verification", href: "learn/trust/" },
    { label: PAGE_NAMES.codecs, href: "codecs/" },
    { label: "Manifest & Pack Explorer", href: "packs/" },
    { label: "Evidence & benchmarks", href: "evidence/" },
  ])}
${col("Build & Tools", [
    { label: "Build guides", href: "build/" },
    { label: PAGE_NAMES.viewer, href: "view/" },
    { label: "Compose", href: "compose/" },
    { label: PAGE_NAMES.scan, href: "scan-test/" },
    { label: "Make a card", href: "build/make/" },
    { label: "Publish a data pack", href: "build/codec/" },
  ])}
${col("Specification", [{ label: "All specifications", href: "spec/" }, ...DOC_LINKS])}
${col("Project", [
    { label: "llms.txt", href: "llms.txt" },
    { label: "llms-full.txt", href: "llms-full.txt" },
    { label: "packs/catalog.json", href: "packs/catalog.json" },
    { label: "registry.json", href: "registry.json" },
    { label: "Source on GitHub", href: REPO },
    { label: "MIT license", href: `${REPO}/blob/main/LICENSE` },
    { label: "Fonts and licenses", href: "evidence/#fonts" },
  ])}
</div>
<div class="foot-fine"><p>SMART Health Cards Lab (<code>lab.smarthealth.cards</code>) — experimental R&amp;D workbench for unified Merkle v1 WebAssembly QR compression, content-addressed MKV1 data packs, linked records, and post-quantum signatures. Not a published SMART specification; all records are synthetic.</p><p>MIT</p></div>
</div>
</footer>`;
}

/** Fill the header and footer markers of a static page template. */
export function fillChrome(html: string, current: NavPage, root: string): string {
  if (!html.includes("<!--site-header-->") || !html.includes("<!--site-footer-->")) {
    throw new Error(`page template for ${current} lacks the header or footer marker`);
  }
  return html.replace("<!--site-header-->", siteHeader(current, root)).replace("<!--site-footer-->", siteFooter(root));
}
