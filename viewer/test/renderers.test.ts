/** renderers.test.ts — tests codec visualization plugin dispatch, the generic FHIR Bundle fallback renderer,
 *  and end-to-end SHA-256 extension codec loading + clinical plugin rendering for all 6 extension domains. */
import { describe, expect, test } from "bun:test";
import { EXTENSIONS, lastCard, lastText, loadBundle } from "../src/load.ts";
import { registerRenderer, renderGenericBundle, resolveRenderer } from "../src/renderers.ts";
import { renderEcgStrip } from "../src/plugins/ecg-strip.ts";
import { renderCgmAgp } from "../src/plugins/cgm-agp.ts";
import { renderVisionRx } from "../src/plugins/vision-rx.ts";
import { renderDentalChart } from "../src/plugins/dental-chart.ts";
import { renderPgxCpic } from "../src/plugins/pgx-cpic.ts";
import { renderIpsSummary } from "../src/plugins/ips-summary.ts";

registerRenderer("ecg-strip", renderEcgStrip);
registerRenderer("cgm-agp", renderCgmAgp);
registerRenderer("vision-rx", renderVisionRx);
registerRenderer("dental-chart", renderDentalChart);
registerRenderer("pgx-cpic", renderPgxCpic);
registerRenderer("ips-summary", renderIpsSummary);

const CLINICAL_CHECKS: Record<string, (html: string) => void> = {
  "ecg-strip": (html) => {
    expect(html).toContain("<svg");
    expect(html).toMatch(/ECG Rhythm Strip|25 mm\/s|SampledData|bit-exact lossless/i);
    expect(html).toMatch(/Lead/i);
  },
  "cgm-agp": (html) => {
    expect(html).toContain("<svg");
    expect(html).toContain("Ambulatory Glucose Profile");
    expect(html).toMatch(/mg\/dL/i);
    expect(html).toMatch(/Time in Range|70–180/i);
  },
  "vision-rx": (html) => {
    expect(html).toContain("<svg");
    expect(html).toMatch(/Vision Prescription/i);
    expect(html).toMatch(/OD|Right/i);
    expect(html).toMatch(/OS|Left/i);
  },
  "dental-chart": (html) => {
    expect(html).toContain("<svg");
    expect(html).toMatch(/Odontogram|Dental|Periodontal/i);
    expect(html).toMatch(/Probing|BOP/i);
  },
  "pgx-cpic": (html) => {
    expect(html).toMatch(/Pharmacogenomics|CPIC/i);
    expect(html).toMatch(/CYP2C19|CYP2D6|SLCO1B1|DPYD/i);
    expect(html).toMatch(/Phenotype|Diplotype/i);
  },
  "ips-summary": (html) => {
    expect(html).toMatch(/International Patient Summary|IPS/i);
    expect(html).toMatch(/Allergies/i);
    expect(html).toMatch(/Medications/i);
    expect(html).toMatch(/Problems/i);
  },
};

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

describe("SHA-256 extension codecs and clinical viewer plugins", () => {
  test("manifest contains all 6 extension codecs with valid SHA-256 digests", () => {
    expect(EXTENSIONS.map((e) => e.name).sort()).toEqual([
      "cgm-agp",
      "dental-chart",
      "ecg-strip",
      "ips-summary",
      "pgx-cpic",
      "vision-rx",
    ]);
    for (const ext of EXTENSIONS) {
      expect(ext.sha256).toMatch(/^[0-9a-f]{64}$/);
      expect(ext.samples.length).toBeGreaterThanOrEqual(4);
    }
  });

  for (const ext of EXTENSIONS) {
    describe(ext.name, () => {
      for (const sample of ext.samples) {
        test(`${sample.name}: decodes via SHA-256 and renders cleanly through its plugin`, async () => {
          const source = { kind: "shc2" as const, digits: sample.card };
          const bundle = await loadBundle(source);
          expect(bundle?.resourceType).toBe("Bundle");
          expect(Array.isArray(bundle.entry)).toBe(true);
          expect(bundle.entry.length).toBeGreaterThan(0);

          expect(lastCard).not.toBeNull();
          expect(lastCard!.codecId).toBeNull();
          expect(lastCard!.codecName).toBe(ext.name);
          expect(lastCard!.codecSha256).toBe(ext.sha256);
          expect(lastCard!.cardBytes).toBe(sample.cardBytes);
          expect(lastCard!.bundleBytes).toBe(sample.bundleBytes);
          expect(lastText.length).toBeGreaterThan(0);

          const { renderer, isGeneric } = resolveRenderer(ext.name);
          expect(isGeneric).toBe(false);

          const view = renderer({
            source,
            bundle,
            text: lastText,
            codecId: undefined,
            codecName: ext.name,
            codecSha256: ext.sha256,
            label: `QR card of ${lastCard!.cardBytes} bytes, decoded on this device by SHA-256 extension codec ${ext.name} (${ext.sha256.slice(0, 12)}…) in ${Math.max(1, Math.round(lastCard!.milliseconds))} ms`,
            hasCard: true,
            cardBytes: lastCard!.cardBytes,
            bundleBytes: lastCard!.bundleBytes,
            qrVersion: sample.qrL,
          });

          expect(view.html.length).toBeGreaterThan(500);
          expect(view.html).toContain('<header class="top">');
          expect(view.html).toContain("</header>");
          expect(view.downloadName).toMatch(/\.fhir\.json$/);
          expect(view.hasDayPanel).toBe(false);
          CLINICAL_CHECKS[ext.name]!(view.html);
        });
      }
    });
  }
});
