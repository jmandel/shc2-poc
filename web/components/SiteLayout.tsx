import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import {
  DOC_LINKS,
  MENU_AGENT_LINKS,
  MENU_BUILD_LINKS,
  MENU_LEARN_LINKS,
  MENU_SPEC_LINKS,
  MENU_TOOL_LINKS,
  REPO,
  SITE_LINKS,
  type NavPage,
  type SitePage,
} from "../site/nav.ts";
import { PAGE_NAMES } from "../site/shared/terms.ts";

export {
  DOC_LINKS,
  MENU_AGENT_LINKS,
  MENU_BUILD_LINKS,
  MENU_LEARN_LINKS,
  MENU_SPEC_LINKS,
  MENU_TOOL_LINKS,
  REPO,
  SITE_LINKS,
  type NavPage,
  type SitePage,
};

function normalizePage(page: NavPage): SitePage {
  if (page === "developers") return "build";
  if (page === "reference") return "spec";
  if (page === "codecs") return "packs";
  return page;
}

function resolveHref(root: string, h: string): string {
  if (/^https?:/.test(h)) return h;
  return root + h || "./";
}

export function SmartSpectrum() {
  return (
    <div className="smart-spectrum" aria-hidden="true">
      <i />
      <i />
      <i />
      <i />
      <i />
      <i />
    </div>
  );
}

export function SmartMark() {
  return (
    <svg viewBox="59 -1 91 75" aria-hidden="true" focusable="false">
      <polygon fill="#722772" points="83.91 0 93.42 0 104.56 18.47 116.03 0 125.28 0 104.58 33.96" />
      <polygon fill="#e24a31" points="60.61 35.72 65.37 28.16 87.76 28.16 76.67 9.49 81.3 1.87 101.89 35.72" />
      <polygon fill="#e77d26" points="128 1.73 132.76 9.55 121.5 28.16 144.06 28.16 148.69 35.72 107.4 35.72" />
      <polygon fill="#89bf44" points="148.72 38.78 143.97 46.33 121.57 46.33 132.66 65.16 128.03 72.78 107.44 38.78" />
      <polygon fill="#f1b42a" points="81.28 72.77 76.53 64.94 87.78 46.33 65.23 46.33 60.6 38.78 101.89 38.78" />
      <polygon fill="#64aed0" points="125.46 73.22 115.89 73.22 104.68 54.63 93.14 73.22 83.82 73.22 104.66 39.04" />
    </svg>
  );
}

function ComposeSlidersIcon() {
  return (
    <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" aria-hidden="true">
      <line x1="2.5" y1="4.5" x2="13.5" y2="4.5" />
      <circle cx="6" cy="4.5" r="1.6" fill="var(--surface)" />
      <line x1="2.5" y1="8.5" x2="13.5" y2="8.5" />
      <circle cx="10.5" cy="8.5" r="1.6" fill="var(--surface)" />
      <line x1="2.5" y1="12.5" x2="13.5" y2="12.5" />
      <circle cx="5.5" cy="12.5" r="1.6" fill="var(--surface)" />
    </svg>
  );
}

function ViewerScanIcon() {
  return (
    <svg
      className="nav-view-ico"
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.6"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M2.5 5.2V3.3a.8.8 0 0 1 .8-.8h1.9" />
      <path d="M10.8 2.5h1.9a.8.8 0 0 1 .8.8v1.9" />
      <path d="M13.5 10.8v1.9a.8.8 0 0 1-.8.8h-1.9" />
      <path d="M5.2 13.5H3.3a.8.8 0 0 1-.8-.8v-1.9" />
      <rect x="5.5" y="5.5" width="5" height="5" rx="0.8" />
    </svg>
  );
}

function MenuBarsIcon() {
  return (
    <svg
      className="menu-bars-ico"
      viewBox="0 0 14 14"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.6"
      strokeLinecap="round"
      aria-hidden="true"
    >
      <line x1="2" y1="4.5" x2="12" y2="4.5" />
      <line x1="2" y1="9.5" x2="12" y2="9.5" />
    </svg>
  );
}

export function SiteHeader({ currentPage, root = "" }: { currentPage: NavPage; root?: string }) {
  const current = normalizePage(currentPage);
  const editorialLinks = SITE_LINKS.filter((l) => l.page !== "compose");
  const composeLink = SITE_LINKS.find((l) => l.page === "compose");
  return (
    <>
      <a
        className="skip"
        href="#main"
        onClick={(event) => {
          // Viewer and the Pack inspector keep their input in the fragment.
          const main = document.getElementById("main");
          if (!main) return;
          event.preventDefault();
          main.focus({ preventScroll: true });
          main.scrollIntoView();
        }}
      >
        Skip to content
      </a>
      <header className="site">
        <SmartSpectrum />
        <div className="rail bar">
          <a
            className="mark-link"
            href={root || "./"}
            aria-current={current === "home" ? "page" : undefined}
          >
            <SmartMark />
            <span className="mark-title">
              <b>SMART Health Cards Lab</b> <span>lab.smarthealth.cards</span>
            </span>
          </a>
          <nav className="sections" aria-label="Sections">
            <ul>
              {editorialLinks.map((l) => (
                <li key={l.page}>
                  <a
                    href={resolveHref(root, l.href)}
                    aria-current={l.page === current ? "page" : undefined}
                  >
                    {l.label}
                  </a>
                </li>
              ))}
              {composeLink && (
                <li key={composeLink.page} className="nav-workbench-item">
                  <a
                    className="nav-compose-btn"
                    href={resolveHref(root, composeLink.href)}
                    aria-current={composeLink.page === current ? "page" : undefined}
                  >
                    <ComposeSlidersIcon />
                    {composeLink.label}
                  </a>
                </li>
              )}
            </ul>
          </nav>
          <a
            className="nav-view-btn"
            href={resolveHref(root, "view/")}
            aria-current={current === "viewer" ? "page" : undefined}
          >
            <ViewerScanIcon />
            <span className="view-lbl-desk">Open Viewer</span>
            <span className="view-lbl-mobile">Viewer</span>
          </a>
          <details className="menu">
            <summary>
              <MenuBarsIcon />
              <span className="menu-lbl-mobile">Menu</span>
              <span className="menu-lbl-desk">More</span>{" "}
              <svg className="menu-caret" viewBox="0 0 10 10" aria-hidden="true">
                <path
                  d="M2 4l3 3 3-3"
                  stroke="currentColor"
                  strokeWidth="1.6"
                  fill="none"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
              </svg>
            </summary>
            <nav aria-label="Site menu">
              <ul>
                <li className="menu-group menu-tools">Navigate</li>
                <li className="menu-tools">
                  <a href={root || "./"} aria-current={current === "home" ? "page" : undefined}>
                    {PAGE_NAMES.home}
                  </a>
                </li>
                <li className="menu-tools">
                  <a
                    href={resolveHref(root, "cards/")}
                    aria-current={current === "cards" ? "page" : undefined}
                  >
                    Cards
                  </a>
                </li>

                <li className="menu-group menu-desk-first">Learn</li>
                {MENU_LEARN_LINKS.map((l) => (
                  <li key={l.href}>
                    <a href={resolveHref(root, l.href)} aria-current={l.href === current + "/" ? "page" : undefined}>{l.label}</a>
                  </li>
                ))}

                <li className="menu-group">Build</li>
                {MENU_BUILD_LINKS.map((l) => (
                  <li key={l.href}>
                    <a href={resolveHref(root, l.href)} aria-current={l.href === current + "/" ? "page" : undefined}>{l.label}</a>
                  </li>
                ))}

                <li className="menu-group">Spec</li>
                {MENU_SPEC_LINKS.map((l) => (
                  <li key={l.href}>
                    <a href={resolveHref(root, l.href)} aria-current={l.href === current + "/" ? "page" : undefined}>{l.label}</a>
                  </li>
                ))}

                <li className="menu-group">Tools</li>
                {MENU_TOOL_LINKS.map((l) => (
                  <li key={l.href} className={l.page === "compose" ? "menu-tools" : undefined}>
                    <a
                      href={resolveHref(root, l.href)}
                      aria-current={l.page === current ? "page" : undefined}
                    >
                      {l.label}
                    </a>
                  </li>
                ))}

                <li className="menu-group">Agents &amp; Source</li>
                {MENU_AGENT_LINKS.map((l) => (
                  <li key={l.href}>
                    <a href={resolveHref(root, l.href)} aria-current={l.href === current + "/" ? "page" : undefined}>{l.label}</a>
                  </li>
                ))}
              </ul>
            </nav>
          </details>
        </div>
      </header>
    </>
  );
}

const FOOTER_EXPLORE = [
  { label: PAGE_NAMES.home, href: "" },
  { label: "How it works", href: "learn/" },
  { label: "Cards", href: "cards/" },
  { label: PAGE_NAMES.packs, href: "packs/" },
  { label: "Trust & security", href: "learn/trust/" },
  { label: "Benchmarks & evidence", href: "evidence/" },
];

const FOOTER_BUILD = [
  { label: "Build guides", href: "build/" },
  { label: PAGE_NAMES.viewer, href: "view/" },
  { label: PAGE_NAMES.inspector, href: "packs/inspector/" },
  { label: "Compose", href: "compose/" },
  { label: PAGE_NAMES.scan, href: "scan-test/" },
  { label: "Issue a card", href: "build/issue/" },
  { label: "Define a card", href: "build/define/" },
  { label: "Publish a Pack", href: "build/codec/" },
];

const FOOTER_PROJECT = [
  { label: "llms.txt", href: "llms.txt" },
  { label: "llms-full.txt", href: "llms-full.txt" },
  { label: "packs/catalog.json", href: "packs/catalog.json" },
  { label: "registry.json", href: "registry.json" },
  { label: "Source on GitHub", href: REPO },
  { label: "MIT license", href: `${REPO}/blob/main/LICENSE` },
  { label: "Fonts and licenses", href: "evidence/#fonts" },
];

function FooterColumn({
  title,
  links,
  root,
}: {
  title: string;
  links: { label: string; href: string }[];
  root: string;
}) {
  return (
    <div>
      <h2>{title}</h2>
      <ul>
        {links.map((l) => (
          <li key={`${title}-${l.href}`}>
            <a href={resolveHref(root, l.href)}>{l.label}</a>
          </li>
        ))}
      </ul>
    </div>
  );
}

export function SiteFooter({ root = "" }: { root?: string }) {
  return (
    <footer className="site">
      <SmartSpectrum />
      <div className="rail">
        <div className="foot-cols">
          <FooterColumn title="Explore" links={FOOTER_EXPLORE} root={root} />
          <FooterColumn title="Build & Tools" links={FOOTER_BUILD} root={root} />
          <FooterColumn
            title="Specification"
            links={[{ label: "All specifications", href: "spec/" }, ...DOC_LINKS]}
            root={root}
          />
          <FooterColumn title="Project" links={FOOTER_PROJECT} root={root} />
        </div>
        <div className="foot-fine">
          <p>
            SMART Health Cards Lab (<code>lab.smarthealth.cards</code>) — experimental R&amp;D workbench for
            FHIR Codec QR compression, content-addressed Packs, linked records, and post-quantum signatures.
            Not a published SMART specification; all records are synthetic.
          </p>
          <p>MIT</p>
        </div>
      </div>
    </footer>
  );
}

export function SiteLayout({
  current,
  root = "",
  mainClass,
  app = false,
  children,
}: {
  current: NavPage;
  root?: string;
  mainClass?: string;
  /** An interactive page whose content arrives after load: hold a screen's height so the footer does not jump. */
  app?: boolean;
  children: ReactNode;
}) {
  const cls = [mainClass, app ? "app-main" : ""].filter(Boolean).join(" ") || undefined;
  return (
    <>
      <SiteHeader currentPage={current} root={root} />
      <main id="main" tabIndex={-1} className={cls}>
        {children}
      </main>
      <SiteFooter root={root} />
    </>
  );
}

const COPY_SCRIPT_BODY = `(function(){document.addEventListener("click",function(e){var b=e.target&&e.target.closest&&e.target.closest(".code-copy");if(!b)return;var c=b.closest(".codeblock");var code=c&&c.querySelector("pre code");if(!code)return;var txt=code.textContent||"";var done=function(){var l=b.querySelector(".code-copy-lbl");b.classList.add("copied");if(l)l.textContent="\\u2713 Copied";clearTimeout(b._t);b._t=setTimeout(function(){b.classList.remove("copied");if(l)l.textContent="Copy";},1800);};var fb=function(){var ta=document.createElement("textarea");ta.value=txt;ta.setAttribute("readonly","");ta.style.position="fixed";ta.style.opacity="0";document.body.appendChild(ta);ta.select();try{document.execCommand("copy");done();}catch(_){}document.body.removeChild(ta);};if(navigator.clipboard&&navigator.clipboard.writeText){navigator.clipboard.writeText(txt).then(done,fb);}else{fb();}});})();`;

const QR_SNAP_SCRIPT_BODY = `(function(){var svgs=document.querySelectorAll("svg[data-qr-grid]");if(!svgs.length)return;svgs.forEach(function(svg){var M=Number(svg.getAttribute("data-qr-grid"));var p=svg.querySelector("path");var host=svg.parentElement;if(!M||!p||!host)return;var d=p.getAttribute("d")||"";var runs=[];var re=/M(\\d+),(\\d+)h(\\d+)/g,m;while((m=re.exec(d)))runs.push([+m[1],+m[2],+m[3]]);var box=null,cv=null,last="";function snap(){if(!box||!cv||box.style.display==="none")return;var dpr=window.devicePixelRatio||1;var r=box.getBoundingClientRect();if(r.width<=0||r.height<=0)return;var nx=Math.round(r.left*dpr)/dpr-r.left,ny=Math.round(r.top*dpr)/dpr-r.top;if(Math.abs(nx)<1e-9)nx=0;if(Math.abs(ny)<1e-9)ny=0;var parts=[];if(nx!==0||ny!==0)parts.push("translate("+nx+"px,"+ny+"px)");if(Math.abs(dpr-1)>1e-9)parts.push("scale("+(1/dpr)+")");var tf=parts.join(" ");if(cv.style.transform!==tf)cv.style.transform=tf;}function update(physOverride){var dpr=window.devicePixelRatio||1;var physW=physOverride&&physOverride>0?physOverride:Math.floor(host.getBoundingClientRect().width*dpr+1e-6);if(physW<=0)return;var k=Math.floor(physW/M);var key=k+":"+dpr;if(key===last){snap();return;}last=key;if(k>=1){var phys=k*M,css=phys/dpr;if(!box){box=document.createElement("span");box.className="qr-box";box.style.position="relative";box.style.display="block";box.style.flex="none";box.style.overflow="hidden";box.style.contain="layout";box.style.background="#fff";cv=document.createElement("canvas");cv.setAttribute("aria-hidden","true");cv.style.position="absolute";cv.style.left="0";cv.style.top="0";cv.style.boxSizing="content-box";cv.style.transformOrigin="0 0";cv.style.imageRendering="pixelated";cv.style.display="block";cv.style.background="#fff";box.appendChild(cv);host.insertBefore(box,svg);}box.style.display="block";box.style.width=css+"px";box.style.height=css+"px";cv.width=phys;cv.height=phys;cv.style.width=phys+"px";cv.style.height=phys+"px";cv.dataset.qrGrid=String(M);cv.dataset.qrPxPerModule=String(k);cv.dataset.qrPhysicalPx=String(phys);cv.dataset.qrSnapped="true";var ctx=cv.getContext("2d");if(ctx){ctx.imageSmoothingEnabled=false;ctx.fillStyle="#ffffff";ctx.fillRect(0,0,phys,phys);ctx.fillStyle="#000000";for(var i=0;i<runs.length;i++){var r=runs[i];ctx.fillRect(r[0]*k,r[1]*k,r[2]*k,k);}}svg.style.display="none";snap();}else{if(box)box.style.display="none";svg.style.display="block";svg.setAttribute("shape-rendering","auto");svg.dataset.qrSnapped="false";}}update();if(window.ResizeObserver){var ro=new ResizeObserver(function(es){var e=es[0];if(!e)return;var dpr=window.devicePixelRatio||1;var rw=e.contentRect&&e.contentRect.width>0?e.contentRect.width:host.getBoundingClientRect().width;var dp=e.devicePixelContentBoxSize&&e.devicePixelContentBoxSize[0];var scaled=rw*dpr;var pw=dp&&dp.inlineSize>0&&Math.abs(dp.inlineSize-scaled)<=1.5?Math.floor(dp.inlineSize+1e-6):Math.floor(scaled+1e-6);if(pw>0)update(pw);});try{ro.observe(host,{box:"device-pixel-content-box"});}catch(_){ro.observe(host);}}var mql=null;function onDpr(){last="";update();watchDpr();}function watchDpr(){if(mql)mql.removeEventListener("change",onDpr);mql=window.matchMedia("(resolution:"+(window.devicePixelRatio||1)+"dppx)");mql.addEventListener("change",onDpr,{once:true});}if(window.matchMedia)watchDpr();var raf=0;function sched(){if(raf)return;raf=requestAnimationFrame(function(){raf=0;snap();});}window.addEventListener("resize",function(){update();},{passive:true});window.addEventListener("scroll",sched,{passive:true});if(window.visualViewport)window.visualViewport.addEventListener("resize",function(){update();},{passive:true});if(document.fonts&&document.fonts.ready)document.fonts.ready.then(snap);});})();`;

export interface StaticPageOptions {
  title: string;
  description: string;
  current: NavPage;
  root: string;
  css?: string;
  mainClass?: string;
  headExtra?: ReactNode;
  bodyEndScript?: string;
  children: ReactNode;
}

/** Render a complete static HTML document using React 19 `renderToStaticMarkup`. */
export function renderStaticPageHtml(opts: StaticPageOptions): string {
  const bodyHtml = renderToStaticMarkup(
    <SiteLayout current={opts.current} root={opts.root} mainClass={opts.mainClass}>
      {opts.children}
    </SiteLayout>,
  );
  const needsCopy = bodyHtml.includes('class="code-copy"');
  const needsQrSnap = bodyHtml.includes('data-qr-grid="');
  const headExtraHtml = opts.headExtra ? renderToStaticMarkup(<>{opts.headExtra}</>) : "";
  const escapeAttr = (s: string) =>
    s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

  return (
    `<!doctype html>\n` +
    `<html lang="en">\n` +
    `<head>\n` +
    `<meta charset="utf-8">\n` +
    `<meta name="viewport" content="width=device-width, initial-scale=1">\n` +
    `<meta name="text-scale" content="scale">\n` +
    `<title>${escapeAttr(opts.title)}</title>\n` +
    `<meta name="description" content="${escapeAttr(opts.description)}">\n` +
    `<link rel="icon" href="data:,">\n` +
    `${headExtraHtml}` +
    // The two text faces load with the stylesheet rather than after it, so the first paint is
    // usually already in them and the opening paragraphs do not rewrap when they arrive.
    `<link rel="preload" href="${opts.root}fonts/inter-latin-wght-normal.woff2" as="font" type="font/woff2" crossorigin>\n` +
    `<link rel="preload" href="${opts.root}fonts/source-serif-4-latin-wght-normal.woff2" as="font" type="font/woff2" crossorigin>\n` +
    `<link rel="stylesheet" href="${opts.root}common.css">\n` +
    `${opts.css ? `<link rel="stylesheet" href="${opts.css}">\n` : ""}` +
    `</head>\n` +
    `<body>\n` +
    `${bodyHtml}\n` +
    `${needsCopy ? `<script>${COPY_SCRIPT_BODY}</script>\n` : ""}` +
    `${needsQrSnap ? `<script>${QR_SNAP_SCRIPT_BODY}</script>\n` : ""}` +
    `${opts.bodyEndScript ? `<script>${opts.bodyEndScript}</script>\n` : ""}` +
    `</body>\n` +
    `</html>\n`
  );
}
