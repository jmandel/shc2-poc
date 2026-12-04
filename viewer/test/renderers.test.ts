/** renderers.test.ts — tests codec visualization plugin dispatch and the generic FHIR Bundle fallback renderer. */
import { describe, expect, test } from "bun:test";
import { registerRenderer, renderGenericBundle, resolveRenderer } from "../src/renderers.ts";

describe("codec renderer plugin registry", () => {
  test("falls back to the universal FHIR Bundle renderer for unregistered codec names", () => {
    const { renderer, isGeneric } = resolveRenderer("immunization-card");
    expect(isGeneric).toBe(true);
    expect(renderer).toBe(renderGenericBundle);
  });

  test("dispatches to a registered codec visualization plugin by codec name", () => {
    const custom = () => ({ html: "<header class=\"top\"><h1>Custom</h1></header>", downloadName: "custom.fhir.json" });
    registerRenderer("demo-vitals", custom);
    const { renderer, isGeneric } = resolveRenderer("demo-vitals");
    expect(isGeneric).toBe(false);
    expect(renderer).toBe(custom);
  });

  test("renderGenericBundle summarizes arbitrary FHIR R4 Bundles cleanly", () => {
    const bundle = {
      resourceType: "Bundle",
      type: "collection",
      timestamp: "2026-04-01T12:00:00Z",
      entry: [
        { resource: { resourceType: "Patient", id: "0", birthDate: "1990-05-12", gender: "female" } },
        {
          resource: {
            resourceType: "Immunization",
            id: "1",
            status: "completed",
            occurrenceDateTime: "2025-10-14",
            vaccineCode: { coding: [{ system: "http://hl7.org/fhir/sid/cvx", code: "208", display: "COVID-19 mRNA" }] },
          },
        },
        {
          resource: {
            resourceType: "Observation",
            id: "2",
            status: "final",
            effectiveDateTime: "2026-03-20",
            code: { coding: [{ system: "http://loinc.org", code: "4548-4", display: "Hemoglobin A1c" }] },
            valueQuantity: { value: 5.4, unit: "%" },
          },
        },
      ],
    };
    const text = JSON.stringify(bundle);
    const view = renderGenericBundle({
      source: { kind: "shc2", digits: "123" },
      bundle,
      text,
      codecId: 7,
      codecName: "immunization-summary",
      label: "QR card of 88 bytes, decoded on this device by registered codec 7 (immunization-summary) in 2 ms",
      hasCard: true,
      cardBytes: 88,
      bundleBytes: text.length,
      qrVersion: 10,
    });
    expect(view.hasDayPanel).toBe(false);
    expect(view.downloadName).toBe("immunization-summary.fhir.json");
    expect(view.html).toContain("Codec #7 · immunization-summary");
    expect(view.html).toContain("Universal FHIR view");
    expect(view.html).toContain("COVID-19 mRNA");
    expect(view.html).toContain("Hemoglobin A1c");
    expect(view.html).toContain("5.4 %");
    expect(view.html).toContain("Version 10-L");
    expect(view.html).not.toMatch(/menstrual|bleeding|cycle-log/i);
  });
});
