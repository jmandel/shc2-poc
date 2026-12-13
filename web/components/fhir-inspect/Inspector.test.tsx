import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { renderToStaticMarkup } from "react-dom/server";
import { detailFor, inspectBundle } from "../../core/viewer/fhir-inspect/index.ts";
import { hiddenLeaves } from "../../core/viewer/fhir-inspect/test-utils.ts";
import { AUTO_EXPAND_MAX, Inspector, sourceFor } from "./Inspector.tsx";
import { ResourceJsonTree } from "./JsonTree.tsx";

const ROOT = join(import.meta.dir, "../../..");

function loadExampleBundle(relPath: string): any {
  const j = JSON.parse(readFileSync(join(ROOT, relPath), "utf8"));
  return j.resourceType === "Bundle" ? j : j.bundle;
}

describe("web/components/fhir-inspect", () => {
  test("auto-expands small bundles (<= AUTO_EXPAND_MAX) and starts compact on larger bundles", () => {
    const small = loadExampleBundle("codecs/insurance-card/examples/family-ppo-full.json");
    const smallModel = inspectBundle(small);
    expect(smallModel.total).toBeLessThanOrEqual(AUTO_EXPAND_MAX);
    const smallHtml = renderToStaticMarkup(<Inspector model={smallModel} />);
    const smallOpenCount = (smallHtml.match(/class="fi-res is-open"/g) ?? []).length;
    expect(smallOpenCount).toBe(smallModel.total);
    expect(smallHtml).toContain("Copy JSON");

    const large = loadExampleBundle("codecs/ips-full/examples/us-polypharmacy-ips.json");
    const largeModel = inspectBundle(large);
    expect(largeModel.total).toBeGreaterThan(AUTO_EXPAND_MAX);
    const largeHtml = renderToStaticMarkup(<Inspector model={largeModel} />);
    expect(largeHtml).not.toContain('class="fi-res is-open"');
    // The document outline can be opened without losing the current filter.
    expect(largeHtml).toContain('class="fi-outline"');
  });

  test("surfaces modifierExtension expanded with warning container while ordinary extensions stay collapsed", () => {
    const bundle = {
      resourceType: "Bundle",
      type: "collection",
      entry: [
        {
          fullUrl: "urn:uuid:p1",
          resource: {
            resourceType: "Patient",
            id: "p1",
            name: [{ text: "Alex Example" }],
            extension: [{ url: "https://example.org/fhir/StructureDefinition/fav-color", valueString: "teal" }],
            modifierExtension: [
              {
                url: "https://example.org/fhir/StructureDefinition/do-not-contact",
                valueBoolean: true,
              },
            ],
          },
        },
      ],
    };
    const model = inspectBundle(bundle);
    const detail = detailFor(model, model.summaries[0]!.key)!;
    expect(hiddenLeaves(bundle.entry[0]!.resource, detail)).toEqual([]);
    expect(detail.modifierExtensions.length).toBe(1);
    expect(detail.extensions.length).toBe(1);

    const html = renderToStaticMarkup(<Inspector model={model} />);
    expect(html).toContain('class="fi-modifier"');
    expect(html).toContain("do-not-contact");
    // Ordinary Extensions disclosure is present but not open by default
    expect(html).toMatch(/<details class="fi-disc ">\s*<summary>Extensions/);
  });

  test("handles unknown future resourceTypes losslessly with resolved intra-bundle reference pills", () => {
    const futureRes = {
      resourceType: "FutureClinicalArtifact",
      id: "fca-1",
      status: "active",
      subject: { reference: "Patient/pat-1" },
      customMetric: { value: 42.5, unit: "kPa", system: "http://unitsofmeasure.org", code: "kPa" },
      nestedArray: [
        { label: "alpha", flag: false },
        { label: "beta", count: 7 },
      ],
      _status: {
        extension: [{ url: "http://hl7.org/fhir/StructureDefinition/data-absent-reason", valueCode: "masked" }],
      },
    };
    const bundle = {
      resourceType: "Bundle",
      type: "collection",
      entry: [
        { resource: { resourceType: "Patient", id: "pat-1", name: [{ family: "Hopper", given: ["Grace"] }] } },
        { resource: futureRes },
      ],
    };
    const model = inspectBundle(bundle);
    const fcaKey = model.summaries.find((s) => s.resourceType === "FutureClinicalArtifact")!.key;
    const detail = detailFor(model, fcaKey)!;
    expect(hiddenLeaves(futureRes, detail)).toEqual([]);
    expect(detail.refsOut.some((r) => r.ref.targetKey === "Patient/pat-1")).toBe(true);

    const html = renderToStaticMarkup(<Inspector model={model} />);
    expect(html).toContain("FutureClinicalArtifact");
    expect(html).toContain("Grace Hopper");
    expect(html).toContain("42.5 kPa");
  });

  test("clinical sorting retains original entry indices and exact decimals in source JSON", () => {
    const text =
      '{"bundle":{"resourceType":"Bundle","entry":[{},{"resource":{"resourceType":"Observation","valueQuantity":{"value":1.50}}}]}}';
    const bundle = JSON.parse(text).bundle;
    const model = inspectBundle(bundle);
    const html = renderToStaticMarkup(<Inspector model={model} text={text} />);
    expect(html).toContain("Show JSON for Bundle.entry[1].resource");
    expect(html).not.toContain("Show JSON for Bundle.entry[0].resource");
    const source = sourceFor(text);
    const tree = renderToStaticMarkup(<ResourceJsonTree value={bundle.entry[1].resource} lex={source(1)} />);
    expect(tree).toContain('class="jt-num">1.50</span>');
    expect(source(0)).toBeUndefined();
  });

  test("ResourceJsonTree lazily collapses deeper levels and escapes unsafe strings", () => {
    const resource = {
      resourceType: "Basic",
      id: "xss-check",
      note: "<script>alert('xss')</script>",
      deep: { level2: { level3: { secretLeaf: "hidden-until-expanded" } } },
    };
    const html = renderToStaticMarkup(<ResourceJsonTree value={resource} initialDepth={2} />);
    expect(html).not.toContain("<script>");
    expect(html).toContain("&lt;script&gt;");
    // initialDepth=2 renders root (0) and its immediate object children (1), leaving level2 (depth 2) collapsed
    expect(html).not.toContain("hidden-until-expanded");
  });
});
