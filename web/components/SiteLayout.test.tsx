import { describe, expect, test } from "bun:test";
import { renderStaticPageHtml } from "./SiteLayout.tsx";
import { checkSpecRetiredTerms, retiredTerms } from "../site/shared/terms.ts";

describe("web/components/SiteLayout.tsx", () => {
  test("renders full accessible static HTML document with zero retired terms or unfilled markers", () => {
    const html = renderStaticPageHtml({
      title: "Test Page: SMART Health Cards Lab",
      description: "Test page description",
      current: "codecs",
      root: "../",
      mainClass: "docpage",
      children: (
        <section>
          <h1>Hello SHC2</h1>
          <p>Pure React static markup.</p>
        </section>
      ),
    });
    expect(html).toContain("<!doctype html>");
    expect(html).toContain('<main id="main" tabindex="-1" class="docpage">');
    expect(html).toContain("Hello SHC2");
    expect(html).toContain('aria-current="page"');
    expect(html).not.toContain("<!--site-");
    expect(retiredTerms(html)).toEqual([]);
    expect(checkSpecRetiredTerms(html)).toEqual([]);
  });
});
