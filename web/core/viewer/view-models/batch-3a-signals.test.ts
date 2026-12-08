/**
 * web/core/viewer/view-models/batch-3a-signals.test.ts
 *
 * Pure ViewModel unit tests (zero DOM) + React `renderToStaticMarkup` smoke tests
 * for Stage M3 Batch 3A clinical viewer cards:
 *   1. cgm-agp (`extractCgmAgpViewModel` + `cgmAgpCard`)
 *   2. ecg-strip (`extractEcgStripViewModel` + `ecgStripCard`)
 *   3. adi-polst (`extractAdiPolstViewModel` + `adiPolstCard`)
 *   4. insurance-card (`extractInsuranceCardViewModel` + `insuranceCard`)
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

import {
  extractCgmAgpMeta,
  extractCgmAgpViewModel,
  scoreCgmAgp,
} from "./cgm-agp.ts";
import {
  estimateHeartRate,
  extractEcgStripViewModel,
  scoreEcgStrip,
} from "./ecg-strip.ts";
import {
  extractAdiPolstViewModel,
  scoreAdiPolst,
} from "./adi-polst.ts";
import {
  extractInsuranceCardViewModel,
  scoreInsuranceCard,
} from "./insurance-card.ts";

import { cgmAgpCard } from "../../../components/cards/CgmAgpCard.tsx";
import { ecgStripCard } from "../../../components/cards/EcgStripCard.tsx";
import { adiPolstCard } from "../../../components/cards/AdiPolstCard.tsx";
import { insuranceCard } from "../../../components/cards/InsuranceCard.tsx";
import type { ReactCardPlugin } from "../../../components/cards/registry.ts";
import type { RenderContext } from "../renderers.ts";

const ROOT = resolve(import.meta.dir, "../../../..");

function loadExampleBundle(relPath: string): any {
  const raw = JSON.parse(readFileSync(resolve(ROOT, relPath), "utf8"));
  return raw?.bundle ?? raw;
}

function makeCtx(bundle: any, overrides: Partial<RenderContext> = {}): RenderContext {
  const text = JSON.stringify(bundle);
  return {
    source: { kind: "json", text },
    bundle,
    text,
    label: "Test fixture",
    hasCard: true,
    cardBytes: 850,
    bundleBytes: new TextEncoder().encode(text).length,
    qrVersion: 18,
    ...overrides,
  };
}

function renderCardMarkup(plugin: ReactCardPlugin, bundle: any, overrides: Partial<RenderContext> = {}): string {
  const ctx = makeCtx(bundle, overrides);
  return renderToStaticMarkup(
    createElement(plugin.Component, {
      ctx,
      recActions: createElement("button", { type: "button" }, "Show QR"),
      afterHeader: createElement("div", { "data-after-header": "1" }, "Trust Banner"),
    }),
  );
}

/* =========================================================================
 * 1. CGM / AGP
 * ========================================================================= */
describe("cgm-agp ViewModel & Card", () => {
  const compactBundle = loadExampleBundle("codecs/cgm-agp/examples/clinic-3d-compact.json");
  const hybridBundle = loadExampleBundle("codecs/cgm-agp/examples/clinic-3d-hybrid-shl.json");
  const libre7dBundle = loadExampleBundle("codecs/cgm-agp/examples/libre-7d-exact.json");

  test("scores CGM bundles accurately and rejects unrelated domains", () => {
    expect(scoreCgmAgp(compactBundle)).toBe(100);
    expect(scoreCgmAgp(libre7dBundle)).toBe(100);
    // Unprofiled LOINC 99504-3 observation scores 85
    const loincOnly = {
      resourceType: "Bundle",
      type: "collection",
      entry: [
        {
          resource: {
            resourceType: "Observation",
            code: { coding: [{ system: "http://loinc.org", code: "99504-3" }] },
            effectiveDateTime: "2026-01-10T08:00:00Z",
            valueQuantity: { value: 112, unit: "mg/dL" },
          },
        },
      ],
    };
    expect(scoreCgmAgp(loincOnly)).toBe(85);
    expect(scoreCgmAgp({ resourceType: "Bundle", entry: [] })).toBe(0);
  });

  test("extracts summary KPIs, 5-band TIR, monotonic AGP percentiles, and daily traces", () => {
    const vm = extractCgmAgpViewModel(compactBundle);
    expect(vm.readings.length).toBeGreaterThan(100);
    expect(vm.summary.meanMgdl).toBeGreaterThan(60);
    expect(vm.summary.gmiPct).toBeGreaterThan(4);
    expect(vm.summary.cvPct).toBeGreaterThan(0);
    expect(vm.tirBands).not.toBeNull();
    expect(vm.tirBands!.length).toBe(5);

    const tirSum = vm.tirBands!.reduce((s, b) => s + b.pct, 0);
    expect(tirSum).toBeGreaterThan(99);
    expect(tirSum).toBeLessThan(101);

    expect(vm.agpChart).not.toBeNull();
    expect(vm.agpChart!.bins.length).toBeGreaterThan(10);
    for (const bin of vm.agpChart!.bins) {
      expect(bin.p5).toBeLessThanOrEqual(bin.p25);
      expect(bin.p25).toBeLessThanOrEqual(bin.p50);
      expect(bin.p50).toBeLessThanOrEqual(bin.p75);
      expect(bin.p75).toBeLessThanOrEqual(bin.p95);
    }
    expect(vm.agpChart!.p50Path).toMatch(/^M[\d.,]+/);
    expect(vm.agpChart!.outerRibbonPath).toContain("Z");

    expect(vm.dailyGrid).not.toBeNull();
    expect(vm.dailyGrid!.days.length).toBeGreaterThanOrEqual(2);
    expect(vm.dailyGrid!.days[0]!.basePaths.length).toBeGreaterThan(0);

    const meta = extractCgmAgpMeta(compactBundle);
    expect(meta.slug).toBe(vm.slug);
    expect(meta.rangeText).toBe(vm.rangeText);
  });

  test("renders declarative React TSX/SVG markup with truthful fidelity copy", () => {
    expect(cgmAgpCard.id).toBe("cgm-agp");
    expect(cgmAgpCard.label).toBe("CGM / AGP");
    expect(cgmAgpCard.css).toContain(".cgm-agp-svg");

    const html = renderCardMarkup(cgmAgpCard, compactBundle, { codecName: "cgm-agp" });
    expect(html).toContain("<svg");
    expect(html).toContain('class="cgm-agp-svg"');
    expect(html).toContain('class="cgm-day-svg"');
    expect(html).toContain("Ambulatory Glucose Profile");
    expect(html).toContain("Time in Ranges (ADA / ATTD)");
    expect(html).toContain('data-after-header="1"');
    expect(html).toContain("Show QR");
    expect(html).toContain('<nav class="jump"');
    expect(html).toContain("QR card size");
    expect(html).not.toMatch(/100%\s*lossless/i);

    const hybridHtml = renderCardMarkup(cgmAgpCard, hybridBundle, { codecName: "cgm-agp" });
    expect(hybridHtml).toContain("<svg");
    expect(hybridHtml).not.toMatch(/100%\s*lossless/i);

    const ctx = makeCtx(compactBundle);
    expect(cgmAgpCard.downloadName(ctx)).toMatch(/^cgm-agp-\d{4}-\d{2}-\d{2}\.fhir\.json$/);
    expect(cgmAgpCard.shareCaption!(ctx).filename).toMatch(/^cgm-agp-\d{4}-\d{2}-\d{2}-qr\.png$/);
  });
});

/* =========================================================================
 * 2. ECG Rhythm Strip
 * ========================================================================= */
describe("ecg-strip ViewModel & Card", () => {
  const nsrBundle = loadExampleBundle("codecs/ecg-strip/examples/nsr.json");
  const afibBundle = loadExampleBundle("codecs/ecg-strip/examples/afib.json");
  const sixLeadBundle = loadExampleBundle("codecs/ecg-strip/examples/wearable-6lead-limb.json");

  test("scores ECG bundles accurately", () => {
    expect(scoreEcgStrip(nsrBundle)).toBe(100);
    expect(scoreEcgStrip(sixLeadBundle)).toBe(100);
    const genericSampled = {
      resourceType: "Bundle",
      type: "collection",
      entry: [
        {
          resource: {
            resourceType: "Observation",
            valueSampledData: { period: 4, factor: 0.005, origin: { value: 0 }, data: "0 10 20 0" },
          },
        },
      ],
    };
    expect(scoreEcgStrip(genericSampled)).toBe(85);
    expect(scoreEcgStrip({ resourceType: "Bundle", entry: [] })).toBe(0);
  });

  test("extracts single-lead NSR and 6-lead limb waveforms with HR estimation and paper geometry", () => {
    const nsrVm = extractEcgStripViewModel(nsrBundle);
    expect(nsrVm.leads.length).toBe(1);
    expect(nsrVm.isSixLeadLimb).toBe(false);
    expect(nsrVm.primary).not.toBeNull();
    expect(nsrVm.primary!.samples.length).toBeGreaterThan(500);
    expect(nsrVm.hr?.bpm).toBeGreaterThan(40);
    expect(nsrVm.hr?.bpm).toBeLessThan(150);
    expect(nsrVm.leadCharts.length).toBe(1);
    expect(nsrVm.leadCharts[0]!.rows.length).toBeGreaterThanOrEqual(1);
    expect(nsrVm.leadCharts[0]!.rows[0]!.calPath).toContain("L 3.0");
    expect(nsrVm.leadCharts[0]!.rows[0]!.polylinePoints.length).toBeGreaterThan(50);

    const afibVm = extractEcgStripViewModel(afibBundle);
    expect(afibVm.hr?.beats).toBeGreaterThan(2);

    const sixVm = extractEcgStripViewModel(sixLeadBundle);
    expect(sixVm.isSixLeadLimb).toBe(true);
    expect(sixVm.leads.map((l) => l.leadName)).toEqual(["I", "II", "III", "aVR", "aVL", "aVF"]);
    expect(sixVm.wiredLeads.length).toBe(2);
    expect(sixVm.derivedLeads.length).toBe(4);
    expect(sixVm.primary?.leadName).toBe("II");
    expect(sixVm.slug).toBe("6lead-limb");
    expect(sixVm.leadCharts.length).toBe(6);

    // Direct HR estimator handles short signals gracefully
    expect(estimateHeartRate([0, 0.1, 0], 250).bpm).toBeNull();
  });

  test("renders declarative React TSX/SVG graph paper and truthful fidelity copy", () => {
    expect(ecgStripCard.id).toBe("ecg-strip");
    expect(ecgStripCard.label).toBe("ECG Rhythm Strip");
    expect(ecgStripCard.css).toContain(".ecg-svg");

    const nsrHtml = renderCardMarkup(ecgStripCard, nsrBundle, { codecName: "ecg-strip" });
    expect(nsrHtml).toContain("<svg");
    expect(nsrHtml).toContain('class="ecg-svg"');
    expect(nsrHtml).toContain("25 mm/s");
    expect(nsrHtml).toContain("<polyline");
    expect(nsrHtml).toContain("1 mV");
    expect(nsrHtml).toContain('data-after-header="1"');
    expect(nsrHtml).not.toMatch(/100%\s*lossless/i);

    const sixHtml = renderCardMarkup(ecgStripCard, sixLeadBundle, { codecName: "ecg-strip" });
    expect(sixHtml).toContain("ecg-limb-grid");
    expect(sixHtml).toContain("codec-derived");
    expect(sixHtml).toContain("Einthoven/Goldberger");
    expect(sixHtml).not.toMatch(/100%\s*lossless/i);

    const ctx6 = makeCtx(sixLeadBundle);
    expect(ecgStripCard.downloadName(ctx6)).toBe("ecg-strip-6lead-limb.fhir.json");
    expect(ecgStripCard.shareCaption!(ctx6).filename).toBe("ecg-strip-6lead-limb-qr.png");
  });
});

/* =========================================================================
 * 3. Advance Directives & POLST
 * ========================================================================= */
describe("adi-polst ViewModel & Card", () => {
  const dnrBundle = loadExampleBundle("codecs/adi-polst/examples/dnr-comfort-polst.json");
  const fullCodeBundle = loadExampleBundle("codecs/adi-polst/examples/full-code-advance-directive.json");
  const selectiveBundle = loadExampleBundle("codecs/adi-polst/examples/selective-treatment-polst.json");
  const proxyOnlyBundle = loadExampleBundle("codecs/adi-polst/examples/minimal-proxy-only.json");
  const hybridBundle = loadExampleBundle("codecs/adi-polst/examples/pacio-adi-pmo-hybrid-shl.json");

  test("scores ADI/POLST bundles accurately", () => {
    expect(scoreAdiPolst(dnrBundle)).toBe(100);
    expect(scoreAdiPolst(fullCodeBundle)).toBe(100);
    expect(scoreAdiPolst(proxyOnlyBundle)).toBe(100);
    expect(scoreAdiPolst(hybridBundle)).toBe(100);
    // Unprofiled RelatedPerson HPOWATT scores 85
    const hpowattOnly = {
      resourceType: "Bundle",
      type: "collection",
      entry: [
        {
          resource: {
            resourceType: "RelatedPerson",
            relationship: [{ coding: [{ code: "HPOWATT" }] }],
          },
        },
      ],
    };
    expect(scoreAdiPolst(hpowattOnly)).toBe(85);
    expect(scoreAdiPolst({ resourceType: "Bundle", entry: [] })).toBe(0);
  });

  test("extracts DNR/DNI, Full Code, Selective, and Proxy-Only directives and proxies", () => {
    const dnrVm = extractAdiPolstViewModel(dnrBundle);
    expect(dnrVm.cprStatus).toBe("dnr");
    expect(dnrVm.treatmentLevel).toBe("comfort-focused");
    expect(dnrVm.banner.kind).toBe("active");
    if (dnrVm.banner.kind === "active") {
      expect(dnrVm.banner.variant).toBe("dnr");
      expect(dnrVm.banner.role).toBe("alert");
      expect(dnrVm.banner.isDnr).toBe(true);
    }
    expect(dnrVm.proxies.length).toBeGreaterThan(0);
    expect(dnrVm.orders.length).toBeGreaterThan(0);
    for (let i = 1; i < dnrVm.proxies.length; i++) {
      expect(dnrVm.proxies[i - 1]!.priority).toBeLessThanOrEqual(dnrVm.proxies[i]!.priority);
    }

    const fullVm = extractAdiPolstViewModel(fullCodeBundle);
    expect(fullVm.cprStatus).toBe("attempt-cpr");
    expect(fullVm.banner.kind).toBe("active");

    const selVm = extractAdiPolstViewModel(selectiveBundle);
    expect(selVm.treatmentLevel).toBe("selective-treatment");

    const proxyVm = extractAdiPolstViewModel(proxyOnlyBundle);
    expect(proxyVm.orders.length).toBe(0);
    expect(proxyVm.banner.kind).toBe("none");
    expect(proxyVm.proxies.length).toBeGreaterThan(0);
  });

  test("renders declarative React TSX markup for DNR and proxy-only directives", () => {
    expect(adiPolstCard.id).toBe("adi-polst");
    expect(adiPolstCard.label).toBe("Advance Directives & POLST");
    expect(adiPolstCard.css).toContain(".adi-code-banner");

    const dnrHtml = renderCardMarkup(adiPolstCard, dnrBundle);
    expect(dnrHtml).toContain("adi-code-dnr");
    expect(dnrHtml).toContain("DO NOT ATTEMPT RESUSCITATION");
    expect(dnrHtml).toContain("Healthcare Proxies");
    expect(dnrHtml).toContain("Portable Medical Orders Detail");
    expect(dnrHtml).toContain("Legal Authority &amp; Attestation");
    expect(dnrHtml).toContain('data-after-header="1"');
    expect(dnrHtml).toContain('<nav class="jump"');

    const proxyHtml = renderCardMarkup(adiPolstCard, proxyOnlyBundle);
    expect(proxyHtml).toContain("adi-code-none");
    expect(proxyHtml).toContain("No Portable Medical Orders (POLST) Recorded");

    const ctx = makeCtx(dnrBundle);
    expect(adiPolstCard.downloadName(ctx)).toBe("adi-polst.fhir.json");
    expect(adiPolstCard.shareCaption!(ctx).filename).toBe("adi-polst-qr.png");
    expect(adiPolstCard.shareCaption!(ctx).caption).toContain("DNR");
  });
});

/* =========================================================================
 * 4. Digital Health Insurance Card
 * ========================================================================= */
describe("insurance-card ViewModel & Card", () => {
  const familyPpoBundle = loadExampleBundle("codecs/insurance-card/examples/family-ppo-full.json");
  const c4dicHybridBundle = loadExampleBundle("codecs/insurance-card/examples/c4dic-hybrid-shl.json");
  const hdhpBundle = loadExampleBundle("codecs/insurance-card/examples/hdhp-hsa-individual.json");
  const minimalRxBundle = loadExampleBundle("codecs/insurance-card/examples/minimal-pharmacy-card.json");

  test("scores Insurance Card bundles accurately", () => {
    expect(scoreInsuranceCard(familyPpoBundle)).toBe(100);
    expect(scoreInsuranceCard(c4dicHybridBundle)).toBe(100);
    expect(scoreInsuranceCard(minimalRxBundle)).toBe(100);
    const plainCov = {
      resourceType: "Bundle",
      type: "collection",
      entry: [{ resource: { resourceType: "Coverage", status: "active" } }],
    };
    expect(scoreInsuranceCard(plainCov)).toBe(85);
    expect(scoreInsuranceCard({ resourceType: "Bundle", entry: [] })).toBe(0);
  });

  test("extracts wallet identity, Rx routing, cost-sharing benefits, and deductible/OOP limits chart", () => {
    const vm = extractInsuranceCardViewModel(familyPpoBundle);
    expect(vm.payerName.length).toBeGreaterThan(0);
    expect(vm.memberName.length).toBeGreaterThan(0);
    expect(vm.hasRx).toBe(true);
    expect(vm.rxBin.length).toBeGreaterThan(0);
    expect(vm.benefits.length).toBeGreaterThan(0);
    expect(vm.limitsChart).not.toBeNull();
    expect(vm.limitsChart!.rows.length).toBeGreaterThan(0);
    expect(vm.limitsChart!.gridTicks.length).toBe(5);
    expect(vm.deductibleKpi).not.toBeNull();
    expect(vm.oopMaxKpi).not.toBeNull();

    const hdhpVm = extractInsuranceCardViewModel(hdhpBundle);
    expect(hdhpVm.benefits.length).toBeGreaterThan(0);

    const minVm = extractInsuranceCardViewModel(minimalRxBundle);
    expect(minVm.hasRx).toBe(true);
  });

  test("renders declarative React TSX/SVG card and blocks XSS / unsafe URLs / SVG attachments", () => {
    expect(insuranceCard.id).toBe("insurance-card");
    expect(insuranceCard.label).toBe("Health Insurance Card");
    expect(insuranceCard.css).toContain(".ins-wallet");

    const html = renderCardMarkup(insuranceCard, familyPpoBundle);
    expect(html).toContain('class="ins-wallet"');
    expect(html).toContain("Pharmacy Claims Routing (NCPDP)");
    expect(html).toContain("<svg");
    expect(html).toContain("ins-oon-hatch");
    expect(html).toContain("Benefit Cost-Sharing");
    expect(html).toContain("Payer Contacts &amp; Claims Billing");
    expect(html).toContain('data-after-header="1"');

    // Security check: reject javascript:/http:/userinfo URLs, SVG image extensions, and escape XSS strings
    const hostileBundle = {
      resourceType: "Bundle",
      type: "collection",
      entry: [
        {
          resource: {
            resourceType: "Patient",
            id: "p1",
            name: [{ text: '<img src=x onerror=alert(1)>' }],
          },
        },
        {
          resource: {
            resourceType: "Organization",
            id: "o1",
            name: "<script>alert(1)</script>",
            contact: [
              {
                purpose: { coding: [{ code: "PATINF" }] },
                telecom: [
                  { system: "url", value: "javascript:alert(1)" },
                  { system: "url", value: "http://insecure.example.com" },
                  { system: "url", value: "https://user:pass@portal.example.com" },
                  { system: "url", value: "https://portal.example.com/member" },
                ],
              },
            ],
          },
        },
        {
          resource: {
            resourceType: "Coverage",
            id: "c1",
            status: "cancelled",
            beneficiary: { reference: "Patient/p1" },
            extension: [
              {
                url: "http://hl7.org/fhir/us/insurance-card/StructureDefinition/C4DIC-Barcode-extension",
                extension: [
                  {
                    url: "image",
                    valueAttachment: {
                      contentType: "image/svg+xml",
                      data: "PHN2ZyBvbmxvYWQ9YWxlcnQoMSk+PC9zdmc+",
                    },
                  },
                ],
              },
            ],
          },
        },
      ],
    };

    const hostileVm = extractInsuranceCardViewModel(hostileBundle);
    expect(hostileVm.isCancelled).toBe(true);
    expect(hostileVm.barcodeImage).toBeNull();
    expect(hostileVm.contacts.filter((c) => c.safeUrl !== "").map((c) => c.safeUrl)).toEqual([
      "https://portal.example.com/member",
    ]);

    const hostileHtml = renderCardMarkup(insuranceCard, hostileBundle);
    expect(hostileHtml).not.toContain("<script>");
    expect(hostileHtml).not.toContain("<img src=x");
    expect(hostileHtml).not.toMatch(/href=["']\s*javascript:/i);
    expect(hostileHtml).not.toContain('href="http://insecure.example.com"');
    expect(hostileHtml).not.toContain('href="https://user:pass@');
    expect(hostileHtml).not.toContain("image/svg+xml");
    expect(hostileHtml).toContain("COVERAGE CANCELLED / INACTIVE");
    expect(hostileHtml).toContain('href="https://portal.example.com/member"');

    const ctx = makeCtx(familyPpoBundle);
    expect(insuranceCard.downloadName(ctx)).toBe("insurance-card.fhir.json");
    expect(insuranceCard.shareCaption!(ctx).filename).toBe("insurance-card-qr.png");
  });
});

/* =========================================================================
 * 5. Cross-domain scorer isolation
 * ========================================================================= */
describe("Cross-domain scorer isolation (Batch 3A)", () => {
  const cgm = loadExampleBundle("codecs/cgm-agp/examples/clinic-3d-compact.json");
  const ecg = loadExampleBundle("codecs/ecg-strip/examples/nsr.json");
  const adi = loadExampleBundle("codecs/adi-polst/examples/dnr-comfort-polst.json");
  const ins = loadExampleBundle("codecs/insurance-card/examples/family-ppo-full.json");

  test("each scorer matches its own domain at 100 and scores 0 on the other 3 domains", () => {
    expect([scoreCgmAgp(cgm), scoreEcgStrip(cgm), scoreAdiPolst(cgm), scoreInsuranceCard(cgm)]).toEqual([100, 0, 0, 0]);
    expect([scoreCgmAgp(ecg), scoreEcgStrip(ecg), scoreAdiPolst(ecg), scoreInsuranceCard(ecg)]).toEqual([0, 100, 0, 0]);
    expect([scoreCgmAgp(adi), scoreEcgStrip(adi), scoreAdiPolst(adi), scoreInsuranceCard(adi)]).toEqual([0, 0, 100, 0]);
    expect([scoreCgmAgp(ins), scoreEcgStrip(ins), scoreAdiPolst(ins), scoreInsuranceCard(ins)]).toEqual([0, 0, 0, 100]);
  });
});
