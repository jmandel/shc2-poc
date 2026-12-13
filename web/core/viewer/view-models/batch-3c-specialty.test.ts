import { resolveReactCards } from "../../../components/cards/index.ts";
import { describe, expect, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { RenderContext } from "../renderers.ts";
import { bpSmbpCard } from "../../../components/cards/BpSmbpCard.tsx";
import { eyeExamCard } from "../../../components/cards/EyeExamCard.tsx";
import { visionRxCard } from "../../../components/cards/VisionRxCard.tsx";
import { classifyAccAha, extractBpSmbpViewModel } from "./bp-smbp.ts";
import { extractEyeExamViewModel } from "./eye-exam.ts";
import { extractVisionRxViewModel } from "./vision-rx.ts";
import { fmtAxis, fmtDiopter, fmtPdKpi } from "./vision-rx-shared.ts";

const ROOT = new URL("../../../../", import.meta.url).pathname;

async function readJson(relPath: string): Promise<any> {
  return Bun.file(`${ROOT}${relPath}`).json();
}

function makeCtx(bundle: any, overrides: Partial<RenderContext> = {}): RenderContext {
  const text = JSON.stringify(bundle);
  return {
    source: { kind: "json", text },
    bundle,
    text,
    label: "Test fixture",
    hasCard: true,
    cardBytes: 312,
    bundleBytes: text.length,
    qrVersion: 14,
    ...overrides,
  };
}

function renderCard(card: typeof bpSmbpCard, bundle: any, overrides: Partial<RenderContext> = {}): string {
  const ctx = makeCtx(bundle, overrides);
  return renderToStaticMarkup(
    createElement(card.Component, {
      ctx,
      recActions: createElement("button", { type: "button" }, "Download"),
      afterHeader: createElement("div", { className: "test-after-header" }, "Trust OK"),
    }),
  );
}

describe("Batch 3C — Home Blood Pressure (BP SMBP)", () => {
  test("extracts sample bundles and renders declarative SVG trend chart", async () => {
    const minimalBundle = (await readJson("codecs/bp-smbp/examples/minimal-7d.json")).bundle;
    const controlledBundle = (await readJson("codecs/bp-smbp/examples/controlled-30d.json")).bundle;

    expect(resolveReactCards(minimalBundle).map((m) => m.id)).toContain("bp-smbp");
    expect(resolveReactCards(controlledBundle).map((m) => m.id)).toContain("bp-smbp");
    expect(bpSmbpCard.id).toBe("bp-smbp");
    expect(bpSmbpCard.downloadName(makeCtx(minimalBundle))).toBe("bp-smbp.fhir.json");

    const minVm = extractBpSmbpViewModel(minimalBundle);
    expect(minVm.readings.length).toBeGreaterThan(0);
    expect(minVm.overall).not.toBeNull();
    expect(minVm.stageCode).toBe("normal");
    expect(minVm.derivedResourceCount).toBeGreaterThan(0);

    const ctrlVm = extractBpSmbpViewModel(controlledBundle);
    expect(ctrlVm.goal).not.toBeNull();
    for (const average of [ctrlVm.overall, ctrlVm.recent7d, ctrlVm.amAvg, ctrlVm.pmAvg]) {
      expect(average?.viewerEstimated).toBe(false);
    }
    expect(ctrlVm.device).not.toBeNull();
    expect(ctrlVm.readings.length).toBeGreaterThan(0);

    const htmlMin = renderCard(bpSmbpCard, minimalBundle);
    expect(htmlMin).toContain("<svg");
    expect(htmlMin).toContain('id="bp-crisis-hatch"');
    expect(htmlMin).toContain("Home Blood Pressure Log");
    expect(htmlMin).toContain("QR card size");
    expect(htmlMin).toContain("test-after-header");
    expect(htmlMin).toContain("NORMAL HOME BLOOD PRESSURE AVERAGE");

    const htmlCtrl = renderCard(bpSmbpCard, controlledBundle);
    expect(htmlCtrl.indexOf('id="bp-trend"')).toBeLessThan(htmlCtrl.indexOf('id="bp-ampm"'));
    expect(htmlCtrl).toContain("Target Goal");
    expect(htmlCtrl).toContain("bp-dot-goal");
    expect(bpSmbpCard.shareCaption?.(makeCtx(controlledBundle)).filename).toBe("bp-smbp-qr.png");
  });

  test("shows a BP panel within IPS and handles unprofiled crisis and irregular pulse readings", () => {
    const ipsSingleBp = {
      resourceType: "Bundle",
      type: "document",
      entry: [
        {
          resource: {
            resourceType: "Composition",
            type: { coding: [{ system: "http://loinc.org", code: "60591-5" }] },
          },
        },
        {
          resource: {
            resourceType: "Observation",
            code: { coding: [{ system: "http://loinc.org", code: "85354-9" }] },
            component: [
              { code: { coding: [{ code: "8480-6" }] }, valueQuantity: { value: 122 } },
              { code: { coding: [{ code: "8462-4" }] }, valueQuantity: { value: 78 } },
            ],
          },
        },
      ],
    };
    expect(resolveReactCards(ipsSingleBp).map((m) => m.id)).toEqual(["ips-summary", "bp-smbp", "fhir-generic"]);

    const crisisBundle = {
      resourceType: "Bundle",
      type: "collection",
      entry: [
        {
          resource: {
            resourceType: "Patient",
            name: [{ given: ["Alex"], family: ["Rivera"] }],
            birthDate: "1960-04-12",
            gender: "female",
          },
        },
        {
          resource: {
            resourceType: "Observation",
            id: "r1",
            code: { coding: [{ system: "http://loinc.org", code: "85354-9" }] },
            effectiveDateTime: "2026-05-01T08:15:00Z",
            component: [
              { code: { coding: [{ code: "8480-6" }] }, valueQuantity: { value: 186 } },
              { code: { coding: [{ code: "8462-4" }] }, valueQuantity: { value: 112 } },
              { code: { coding: [{ code: "8867-4" }] }, valueQuantity: { value: 74 } },
              { code: { coding: [{ code: "irregular-pulse" }] }, valueBoolean: true },
            ],
          },
        },
        {
          resource: {
            resourceType: "Observation",
            id: "r2",
            code: { coding: [{ system: "http://loinc.org", code: "85354-9" }] },
            effectiveDateTime: "2026-05-02T19:45:00Z",
            component: [
              { code: { coding: [{ code: "8480-6" }] }, valueQuantity: { value: 152 } },
              { code: { coding: [{ code: "8462-4" }] }, valueQuantity: { value: 94 } },
            ],
          },
        },
      ],
    };

    expect(resolveReactCards(crisisBundle).map((m) => m.id)).toContain("bp-smbp");
    expect(classifyAccAha(186, 112).code).toBe("hypertensive-crisis");

    const vm = extractBpSmbpViewModel(crisisBundle);
    expect(vm.overall?.viewerEstimated).toBe(true);
    expect(vm.crisisReadings.length).toBe(1);
    expect(vm.irregReadings.length).toBe(1);
    expect(vm.amAvg?.sys).toBe(186);
    expect(vm.pmAvg?.sys).toBe(152);
    expect(vm.morningDiff).toBe(34);

    const html = renderCard(bpSmbpCard, crisisBundle);
    expect(html).toContain("HYPERTENSIVE CRISIS READING RECORDED");
    expect(html).toContain("IRREGULAR PULSE DETECTED");
    expect(html).toContain("Viewer-estimated averages");
    expect(html).toContain("+34 mmHg higher");
  });
});

describe("Batch 3C — Ophthalmology & Glaucoma (Eye Exam)", () => {
  test("extracts site/demo-eyecare-glaucoma-bundle.json and POAG 3-year vector bundle", async () => {
    const demoBundle = await readJson("web/site/demo-eyecare-glaucoma-bundle.json");
    expect(resolveReactCards(demoBundle).map((m) => m.id)).toContain("eye-exam");

    const demoVm = extractEyeExamViewModel(demoBundle);
    expect(demoVm.visits.length).toBeGreaterThan(0);
    expect(demoVm.patient.name).toBeTruthy();

    const demoHtml = renderCard(eyeExamCard, demoBundle);
    expect(demoHtml).toContain("Eye Exam &amp; Glaucoma Log");
    expect(demoHtml).toContain("<svg");
    expect(demoHtml).toContain("Intraocular Pressure (IOP) Trajectory");

    const poagBundle = (await readJson("codecs/eye-exam/examples/poag-glaucoma-3yr.json")).bundle;
    expect(resolveReactCards(poagBundle).map((m) => m.id)).toContain("eye-exam");

    const poagVm = extractEyeExamViewModel(poagBundle);
    expect(poagVm.diagnosis).not.toBeNull();
    expect(poagVm.dropRegimens.length).toBeGreaterThan(0);
    expect(poagVm.targetIop.od).not.toBeNull();
    expect(poagVm.pachymetry.od).not.toBeNull();
    expect(poagVm.visits.length).toBeGreaterThanOrEqual(2);
    expect(poagVm.hasRnfl).toBe(true);
    expect(poagVm.hasVf).toBe(true);
    expect(poagVm.visionPrescriptions.length).toBe(1);

    const poagHtml = renderCard(eyeExamCard, poagBundle);
    expect(poagHtml).toContain("OCT RNFL Average Thickness");
    expect(poagHtml).toContain("Visual Field Mean Deviation (MD)");
    expect(poagHtml).toContain("Latest measurements by eye and date");
    expect(poagHtml).toContain("OD · Right");
    expect(poagHtml).toContain("OS · Left");
    expect(poagHtml).toContain("Active Vision Prescriptions");
    expect(poagHtml).toContain("Pachymetry (Central Corneal Thickness)");
    expect(poagHtml).toContain("QR card size");
    expect(eyeExamCard.downloadName(makeCtx(poagBundle))).toBe("eye-exam.fhir.json");
    expect(eyeExamCard.shareCaption?.(makeCtx(poagBundle)).filename).toBe("eye-exam-qr.png");
  });

  test("does not claim pure VisionPrescription + PD bundle", async () => {
    const vrxBundle = (await readJson("codecs/eye-exam/examples/glasses-and-contacts-rx.json")).bundle;
    expect(resolveReactCards(vrxBundle).map((m) => m.id)).not.toContain("eye-exam");
  });
});

describe("Batch 3C — Vision Prescription", () => {
  test("extracts the glasses-and-contacts-rx sample bundle and renders TABO protractors", async () => {
    const bundle = (await readJson("codecs/eye-exam/examples/glasses-and-contacts-rx.json")).bundle;

    expect(resolveReactCards(bundle).map((m) => m.id)).toContain("vision-rx");

    const vm = extractVisionRxViewModel(bundle);
    expect(vm.glasses.length).toBeGreaterThan(0);
    expect(vm.contacts.length).toBeGreaterThan(0);
    expect(vm.productLabel).toBe("Eyeglasses + Contacts");
    expect(vm.pd).not.toBeNull();
    expect(vm.prescriber.hasPractitioner).toBe(true);
    expect(fmtDiopter(0)).toBe("PLANO");
    expect(fmtDiopter(-2.25)).toBe("-2.25");
    expect(fmtAxis(5)).toBe("005°");
    expect(fmtPdKpi(vm.pd).value).toContain("mm");

    const html = renderCard(visionRxCard, bundle, { codecName: "eye-exam" });
    expect(html).toContain("Eyeglasses Prescription");
    expect(html).toContain("Contact Lenses Prescription");
    expect(html).toContain("vrx-protractor-svg");
    expect(html).toContain("TABO 0°–180°");
    expect(html).toContain("Vision Prescription");
    expect(html).toContain('aria-label="Eyeglasses prescription by eye"');
    expect(html).toContain('aria-label="Contact lens prescription by eye"');
    expect(visionRxCard.downloadName(makeCtx(bundle))).toMatch(/^vision-rx-.*\.fhir\.json$/);
    expect(visionRxCard.shareCaption?.(makeCtx(bundle)).caption).toContain("Eyeglasses + Contacts");
  });

  test("renders prism callout and spherical-only protractor branch cleanly", () => {
    const bundle = {
      resourceType: "Bundle",
      type: "collection",
      entry: [
        {
          resource: {
            resourceType: "VisionPrescription",
            status: "active",
            dateWritten: "2026-06-01",
            lensSpecification: [
              {
                product: { coding: [{ code: "lens" }] },
                eye: "right",
                sphere: -1.5,
                cylinder: -0.75,
                axis: 180,
                prism: [{ amount: 1.5, base: "in" }],
                note: [{ text: "Anti-reflective coating" }],
              },
              {
                product: { coding: [{ code: "lens" }] },
                eye: "left",
                sphere: 0.0,
                note: [{ text: "Anti-reflective coating" }],
              },
            ],
          },
        },
      ],
    };

    const vm = extractVisionRxViewModel(bundle);
    expect(vm.dispensingNotes).toEqual([
      { scope: "Eyeglasses (OD & OS)", text: "Anti-reflective coating" },
    ]);

    const html = renderCard(visionRxCard, bundle);
    expect(html).toContain("PRISM ▶ 1.50Δ BI");
    expect(html).toContain("AXIS 180°");
    expect(html).toContain("PLANO SPH");
    expect(html).toContain("No cylinder axis");
  });
});

describe("Batch 3C — Architectural Hygiene & Purity Guards", () => {
  test("ViewModels have zero React, DOM, HTML string, or node:* dependencies", async () => {
    const vmFiles = [
      "web/core/viewer/view-models/bp-smbp.ts",
      "web/core/viewer/view-models/eye-exam.ts",
      "web/core/viewer/view-models/vision-rx.ts",
      "web/core/viewer/view-models/vision-rx-shared.ts",
    ];
    for (const rel of vmFiles) {
      const src = await Bun.file(`${ROOT}${rel}`).text();
      expect(src).not.toMatch(/from\s+["']react/);
      expect(src).not.toMatch(/from\s+["']node:/);
      expect(src).not.toContain("dangerouslySetInnerHTML");
      expect(src).not.toContain("document.");
      expect(src).not.toContain("window.");
    }
  });

  test("React Cards have zero dangerouslySetInnerHTML or esc() HTML escaping", async () => {
    const cardFiles = [
      "web/components/cards/BpSmbpCard.tsx",
      "web/components/cards/EyeExamCard.tsx",
      "web/components/cards/VisionRxCard.tsx",
    ];
    for (const rel of cardFiles) {
      const src = await Bun.file(`${ROOT}${rel}`).text();
      expect(src).not.toContain("dangerouslySetInnerHTML");
      expect(src).not.toMatch(/\besc\(/);
    }
  });
});
