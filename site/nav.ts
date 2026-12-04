/**
 * nav.ts — the header and footer shared by every page of the site, in the house style of
 * smart-health-checkin.org (spectrum stripe, SMART logo mark, sections on the right, a footer that
 * is a site map). Pair with site/common.css. No script is needed to show or use them.
 *
 *   siteHeader("lab", "../")   on lab/index.html; `root` is the relative path from the page to the site root
 *   siteFooter("../")
 * Static page templates hold the markers <!--site-header--> and <!--site-footer-->; fillChrome()
 * replaces them. Kept free of Node imports: browser code imports REPO from here.
 */
import { PAGE_NAMES, TERMS } from "./shared/terms.ts";

export type SitePage = "home" | "viewer" | "import" | "lab" | "explain" | "scan" | "developers" | "reference" | "fit";

export const REPO = "https://github.com/jmandel/shc2-poc";

/**
 * The sections, in the order the bar shows them, by who comes for what: a clinician opens a record
 * (Viewer) and a person makes one from their calendar (Import a calendar); someone weighing the
 * design tries the squeeze lab and reads how a card is packed; a tester checks a phone with the
 * scan test; a developer fits their own FHIR and reads For developers; a standards reader goes to
 * the Reference. Names come from site/shared/terms.ts, as do the pages' h1s and the home page's links.
 */
export const SITE_LINKS: { page: SitePage | null; label: string; href: string }[] = [
  { page: "viewer", label: PAGE_NAMES.viewer, href: "view/" },
  { page: "import", label: PAGE_NAMES.import, href: "import/" },
  { page: "lab", label: PAGE_NAMES.lab, href: "lab/" },
  { page: "explain", label: PAGE_NAMES.explain, href: "explain/" },
  { page: "scan", label: PAGE_NAMES.scan, href: "scan-test/" },
  { page: "fit", label: PAGE_NAMES.fit, href: "fit/" },
  { page: "developers", label: PAGE_NAMES.developers, href: "developers/" },
  { page: "reference", label: PAGE_NAMES.reference, href: "reference/" },
];

/** The documents rendered as pages (site/docs.ts), by site path. Research notes are listed on reference/. */
export const DOC_LINKS: { label: string; href: string }[] = [
  { label: "Architecture & data flow", href: "reference/architecture/" },
  { label: "Principles", href: "reference/principles/" },
  { label: "Design", href: "reference/design/" },
  { label: "Codec interface", href: "reference/codec-abi/" },
  { label: "Codec registry", href: "reference/registry/" },
  { label: "cycle-log codec", href: "codecs/cycle-log/" },
  { label: TERMS.inputModel, href: "codecs/cycle-log/input-model/" },
  { label: TERMS.modelDesign, href: "codecs/cycle-log/model/" },
  { label: "FHIR mapping", href: "codecs/cycle-log/mapping/" },
  { label: PAGE_NAMES.profiles, href: "reference/profiles/" },
  { label: "Wire format", href: "codecs/cycle-log/format/" },
  { label: "What the model carries", href: "codecs/cycle-log/expressiveness/" },
  { label: "Lifting and fitting", href: "codecs/cycle-log/lift/" },
  { label: "Research notes", href: "reference/#research" },
];

/** Links exposed in the header Menu / More dropdown under Specs & Architecture and Agents & Source. */
export const MENU_SPEC_LINKS: { label: string; href: string }[] = [
  { label: "Architecture & data flow", href: "reference/architecture/" },
  { label: TERMS.inputModel, href: "codecs/cycle-log/input-model/" },
  { label: PAGE_NAMES.profiles, href: "reference/profiles/" },
  { label: "Codec registry", href: "reference/registry/" },
  { label: "FHIR mapping", href: "codecs/cycle-log/mapping/" },
  { label: "Wire format", href: "codecs/cycle-log/format/" },
  { label: "Lifting and fitting", href: "codecs/cycle-log/lift/" },
];

export const MENU_AGENT_LINKS: { label: string; href: string }[] = [
  { label: "llms.txt", href: "llms.txt" },
  { label: "llms-full.txt", href: "llms-full.txt" },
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
  const toolItems = `<li class="menu-group menu-tools">Tools</li>`
    + `<li class="menu-tools"><a href="${root || "./"}"${current === "home" ? ' aria-current="page"' : ""}>${PAGE_NAMES.home}</a></li>`
    + SITE_LINKS.map((l) => `<li class="menu-tools"><a href="${href(root, l.href)}"${l.page === current ? ' aria-current="page"' : ""}>${l.label}</a></li>`).join("");
  const specItems = `<li class="menu-group menu-desk-first">Specs &amp; Architecture</li>`
    + MENU_SPEC_LINKS.map((l) => `<li><a href="${href(root, l.href)}">${l.label}</a></li>`).join("");
  const agentItems = `<li class="menu-group">Agents &amp; Source</li>`
    + MENU_AGENT_LINKS.map((l) => `<li><a href="${href(root, l.href)}">${l.label}</a></li>`).join("");
  const menuItems = toolItems + specItems + agentItems;
  return `<a class="skip" href="#main">Skip to content</a>
<header class="site">${SPECTRUM}
<div class="rail bar">
<a class="mark-link" href="${root || "./"}"${current === "home" ? ' aria-current="page"' : ""}>${MARK}<span class="mark-title"><b>SHC vNext QR</b> <span>proof of concept</span></span></a>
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
${col("Try it", [{ label: PAGE_NAMES.home, href: "" }, ...SITE_LINKS.filter((l) => l.page !== "reference")])}
${col("Reference", DOC_LINKS)}
${col("Project", [{ label: "llms.txt", href: "llms.txt" }, { label: "llms-full.txt", href: "llms-full.txt" }, { label: "Source on GitHub", href: REPO }, { label: "MIT licence", href: `${REPO}/blob/main/LICENSE` }, { label: "Fonts and their licences", href: "reference/#fonts" }])}
</div>
<div class="foot-fine"><p>An experiment towards the QR form of SMART Health Cards vNext; not a published SMART specification. Every record on this site is synthetic. Cards are unsigned and carry patient-reported data.</p><p>MIT</p></div>
</div>
</footer>`;
}

/** Fill the header and footer markers of a static page template. */
export function fillChrome(html: string, current: SitePage, root: string): string {
  if (!html.includes("<!--site-header-->") || !html.includes("<!--site-footer-->")) throw new Error(`page template for ${current} lacks the header or footer marker`);
  return html.replace("<!--site-header-->", siteHeader(current, root)).replace("<!--site-footer-->", siteFooter(root));
}
