import { REPO, renderStaticPageHtml, type SitePage } from "../../components/SiteLayout.tsx";
import { PAGE_NAMES } from "../../site/shared/terms.ts";
import { rel, stripLeadingStanding, tocHtml, type Rendered } from "../../site/docs.ts";
import { codecTabs } from "./CodecsPage.tsx";

export function renderDocPageHtml(r: Rendered): string {
  const back = r.doc.out.split("/").filter(Boolean).length;
  const rootRel = "../".repeat(back);
  let current: SitePage = "spec";
  let crumbs: { label: string; href: string }[];
  let tabsHtml = "";

  if (r.doc.group === "codec" && r.doc.codecName) {
    current = "codecs";
    crumbs = [
      { label: PAGE_NAMES.codecs, href: rel(r.doc.out, "codecs/") },
      { label: r.doc.codecName, href: rel(r.doc.out, `codecs/${r.doc.codecName}/`) },
    ];
    if (r.doc.codecTab) {
      tabsHtml = codecTabs({ name: r.doc.codecName, active: r.doc.codecTab, base: "../" });
    }
  } else if ((r.doc.group as string) === "build" || r.doc.out.startsWith("build/")) {
    current = "build";
    crumbs = r.doc.out.startsWith("build/codec/")
      ? [
          { label: "Build", href: rel(r.doc.out, "build/") },
          { label: "Publish a data pack", href: rel(r.doc.out, "build/codec/") },
        ]
      : [{ label: "Build", href: rel(r.doc.out, "build/") }];
  } else if (r.doc.group === "learn") {
    current = "learn";
    crumbs = [{ label: "Learn", href: rel(r.doc.out, "learn/") }];
  } else if (r.doc.group === "research") {
    current = "evidence";
    crumbs = [
      { label: "Evidence", href: rel(r.doc.out, "evidence/") },
      { label: "Research", href: `${rel(r.doc.out, "evidence/")}#research` },
    ];
  } else {
    current = "spec";
    crumbs = [{ label: "Spec", href: rel(r.doc.out, "spec/") }];
  }

  const toc = tocHtml(r.toc).replace('<nav class="toc"', '<nav class="toc" data-source="markdown"');
  const bodyHtml = r.doc.standing ? stripLeadingStanding(r.body) : r.body;

  return renderStaticPageHtml({
    title: `${r.title}: SMART Health Cards Lab`,
    description: r.doc.line,
    current,
    root: rootRel,
    mainClass: "docpage",
    bodyEndScript: `(function(){var t=document.getElementById("toc");if(t&&matchMedia("(max-width: 63.99rem)").matches)t.open=false;})();`,
    children: (
      <>
        <nav className="crumbs" aria-label="Breadcrumb">
          <ol>
            {crumbs.map((c) => (
              <li key={c.href}>
                <a href={c.href}>{c.label}</a>
              </li>
            ))}
            <li aria-current="page">{r.doc.label}</li>
          </ol>
        </nav>
        {tabsHtml && <div dangerouslySetInnerHTML={{ __html: tabsHtml }} />}
        <header className="doc-head">
          {r.doc.standing && (
            <div className="spec-standing">
              <span className="tag">{r.doc.standing}</span>
            </div>
          )}
          <h1>{r.title}</h1>
          <p className="meta">
            Rendered from{" "}
            <a href={`${REPO}/blob/main/${r.doc.src}`}>
              <code>{r.doc.src}</code>
            </a>
          </p>
        </header>
        <div className={`doc${toc ? " has-toc" : ""}`}>
          {toc && <div dangerouslySetInnerHTML={{ __html: toc }} />}
          <article
            className="doc-body"
            data-source="markdown"
            dangerouslySetInnerHTML={{ __html: bodyHtml }}
          />
        </div>
      </>
    ),
  });
}
