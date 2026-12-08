/**
 * renderers.test.ts — comprehensive tests for:
 *  1. FHIR-native `canRender(bundle): priority` plugin dispatch (all 15 plugins, pasted Bundles, multi-domain tabs)
 *  2. All 13 additional hash-addressed codecs (14 with `cycle-log`, 15 total with `fhir-generic`),
 *     including all `ips-full`, `eye-exam` (unified glaucoma + VisionPrescription), and all 8 new clinical codecs
 *  3. D1–D3 reader behavior: check-then-show for signed cards, hash-listed cards, linked records
 *     (bound, unbound, bad-sig, hash-listed, unsigned `application/shc2`, plain `application/fhir+json`,
 *     and multi-file manifests), D3 refusals, and `demoFetch` local browser demo SHL fallback!
 */
import { beforeAll, describe, expect, test } from "bun:test";
import {
  BIND_NONE,
  BIND_TO_CARD,
  CardError,
  createDemoFetch,
  DEMO_CARDS,
  DEMO_ISSUER,
  DEMO_ISSUER_KID,
  DEMO_ISSUER_URL,
  EXTENSIONS,
  GENERIC_CARDS,
  loadRecord,
  loadVerifierWasm,
  resolveAndVerifyShlink,
} from "../src/load.ts";
import {
  mountPluginCss,
  pluginCssFor,
  registerPlugin,
  renderGenericBundle,
  resolvePlugins,
  scoreCycleLog,
} from "../src/renderers.ts";
import {
  autoSectionJumpNavHtml,
  bundleSafetyBannersHtml,
  isSubsettedBundle,
  pluginTabsHtml,
  subsettedBannerHtml,
} from "../src/trust-ui.ts";
import {
  ALL_DOMAIN_PLUGINS,
  adiPolstPlugin,
  bpSmbpPlugin,
  cgmAgpPlugin,
  ciedImplantPlugin,
  dentalChartPlugin,
  ecgStripPlugin,
  eyeExamPlugin,
  geneticPedigreePlugin,
  growthChartPlugin,
  insuranceCardPlugin,
  ipsSummaryPlugin,
  oncologyMcodePlugin,
  pgxCpicPlugin,
  registerAllDomainPlugins,
  visionRxPlugin,
} from "../src/plugins/index.ts";
import {
  bundleResources,
  ccLabel,
  codingsOf,
  esc as sharedEsc,
  fmtDate as sharedFmtDate,
  hasCode,
  profilesOf,
} from "../src/plugins/shared.ts";
import { renderEcgStrip } from "../src/plugins/ecg-strip.ts";
import { renderCgmAgp } from "../src/plugins/cgm-agp.ts";
import { renderVisionRx } from "../src/plugins/vision-rx.ts";
import { renderDentalChart } from "../src/plugins/dental-chart.ts";
import { renderPgxCpic } from "../src/plugins/pgx-cpic.ts";
import { renderIpsSummary } from "../src/plugins/ips-summary.ts";
import { esc, renderRecord } from "../src/render.ts";
import { transformBundle } from "../src/transform.ts";
import { analyse } from "../src/derive.ts";
import { dayBody, rowsFor } from "../src/daypanel.ts";
import { buildDemoIssuer } from "../../site/demo-issuer.ts";
import { sha256Sync } from "../../src/sha256.ts";
import { bytesToDigits, cardBytesFromText, digitsToBytes, toLinkText } from "../../src/transport.ts";
import {
  ENVELOPE_SENTINEL_0,
  ENVELOPE_SENTINEL_1,
  ENVELOPE_SIGNED,
  pack,
  packAuthHashCheck,
  packInnerBody,
  parseEnvelope,
} from "../../src/card.ts";
import { computeSaltedCardHash, kidPrefix8, signCardInline } from "../../src/auth.ts";
import { encodeCodec, FHIR_GENERIC_CODEC_ID, hex } from "../../src/host.ts";
import { b64uEncode, encryptShlJwe } from "../../src/shl.ts";
import { signHashBucketBrowser } from "../../verify/demo-signer.ts";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const FHIR_GENERIC_MOD = await WebAssembly.compile(
  new Uint8Array(readFileSync(join(import.meta.dir, "../../codecs/fhir-generic/fhir-generic.wasm"))),
);

// Register all 15 clinical plugins using FHIR-native scoring (14 domain plugins via barrel + cycle-log)
registerAllDomainPlugins();
registerPlugin({
  id: "cycle-log",
  label: "Cycle & Symptom Log",
  canRender: scoreCycleLog,
  render: () => ({ html: "<header class=\"top\"><h1>Cycle Log</h1></header>", downloadName: "cycle-log.fhir.json" }),
});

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
    expect(html).not.toMatch(/SHA-256 extension/i);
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
  "ips-full": (html) => {
    expect(html).toMatch(/International Patient Summary|IPS/i);
    expect(html).toMatch(/Allergies/i);
    expect(html).toMatch(/Medications/i);
    expect(html).toMatch(/Problems/i);
  },
  "bp-smbp": (html) => {
    expect(html).toContain("<svg");
    expect(html).toMatch(/Blood Pressure|SMBP/i);
    expect(html).toMatch(/mmHg/i);
    expect(html).not.toMatch(/SHA-256 extension/i);
  },
  "cied-implant": (html) => {
    expect(html).toMatch(/Cardiac|CIED|Pacemaker|Defibrillator|ICD|CRT|Leadless/i);
    expect(html).toMatch(/MRI|MR Conditional|MR Unsafe/i);
    expect(html).not.toMatch(/SHA-256 extension/i);
  },
  "adi-polst": (html) => {
    expect(html).toMatch(/Advance Directive|POLST|Proxy|Healthcare Agent|Resuscitation/i);
    expect(html).toMatch(/CPR|Full Code|DNR|Comfort|Selective|Proxy|Agent/i);
    expect(html).not.toMatch(/SHA-256 extension/i);
  },
  "insurance-card": (html) => {
    expect(html).toMatch(/Insurance|Coverage|Plan|Health Plan/i);
    expect(html).toMatch(/RxBIN|Member|Subscriber|Payer|Copay|Deductible/i);
    expect(html).not.toMatch(/SHA-256 extension/i);
  },
  "eye-exam": (html) => {
    expect(html).toContain("<svg");
    expect(html).toMatch(/Eye Exam|Glaucoma|Intraocular Pressure|IOP/i);
    expect(html).toMatch(/OD|OS/i);
    expect(html).not.toMatch(/SHA-256 extension/i);
  },
  "oncology-mcode": (html) => {
    expect(html).toMatch(/Oncology|mCODE|Cancer|Adenocarcinoma|Carcinoma/i);
    expect(html).toMatch(/Stage|ECOG|Biomarker|Therapy|Surveillance/i);
    expect(html).not.toMatch(/SHA-256 extension/i);
  },
  "growth-chart": (html) => {
    expect(html).toContain("<svg");
    expect(html).toMatch(/Growth|Height|Length|Weight|BMI/i);
    expect(html).toMatch(/cm|kg/i);
    expect(html).not.toMatch(/SHA-256 extension/i);
  },
  "genetic-pedigree": (html) => {
    expect(html).toContain("<svg");
    expect(html).toMatch(/Pedigree|Family|Proband/i);
    expect(html).toMatch(/Generation|BRCA|MSH2|MYBPC3|History|Relative/i);
    expect(html).not.toMatch(/SHA-256 extension/i);
  },
};

function recomputeCheck(bytes: Uint8Array): Uint8Array {
  const out = bytes.slice();
  const body = out.subarray(0, out.length - 2);
  out.set(sha256Sync(body).subarray(0, 2), body.length);
  return out;
}

function appendCheck(body: Uint8Array): Uint8Array {
  const out = new Uint8Array(body.length + 2);
  out.set(body);
  out.set(sha256Sync(body).subarray(0, 2), body.length);
  return out;
}

describe("codec renderer plugin registry & FHIR-native dispatch", () => {
  test("falls back to the universal FHIR Bundle renderer when no domain plugin matches", () => {
    const unknownBundle = { resourceType: "Bundle", type: "collection", entry: [] };
    const [top] = resolvePlugins(unknownBundle, "immunization-card");
    expect(top?.isGeneric).toBe(true);
    expect(top?.renderer).toBe(renderGenericBundle);
  });

  test("dispatches to a custom plugin registered via registerPlugin", () => {
    const custom = () => ({ html: "<header class=\"top\"><h1>Custom</h1></header>", downloadName: "custom.fhir.json" });
    registerPlugin({
      id: "demo-vitals",
      label: "Demo Vitals",
      canRender: (bundle) => (bundle?.meta?.tag?.[0]?.code === "demo-vitals" ? 90 : 0),
      render: custom,
    });
    const [top] = resolvePlugins({ resourceType: "Bundle", type: "collection", meta: { tag: [{ code: "demo-vitals" }] }, entry: [] });
    expect(top?.isGeneric).toBe(false);
    expect(top?.renderer).toBe(custom);
  });

  test("FHIR-native canRender(bundle) scores all 15 clinical domains without any codecName hint and zero cross-domain false positives", () => {
    const ipsProfiled = {
      resourceType: "Bundle",
      type: "document",
      meta: { profile: ["http://hl7.org/fhir/uv/ips/StructureDefinition/Bundle-uv-ips"] },
      entry: [{ resource: { resourceType: "Composition", type: { coding: [{ system: "http://loinc.org", code: "60591-5" }] } } }],
    };
    expect(resolvePlugins(ipsProfiled)[0]).toMatchObject({ id: "ips-summary", priority: 100, isGeneric: false });

    const ipsUnprofiled = {
      resourceType: "Bundle",
      type: "document",
      entry: [{ resource: { resourceType: "Composition", type: { coding: [{ system: "http://loinc.org", code: "60591-5" }] } } }],
    };
    expect(resolvePlugins(ipsUnprofiled)[0]).toMatchObject({ id: "ips-summary", priority: 85, isGeneric: false });

    const vision = {
      resourceType: "Bundle",
      type: "collection",
      entry: [{ resource: { resourceType: "VisionPrescription", status: "active" } }],
    };
    expect(resolvePlugins(vision)[0]).toMatchObject({ id: "vision-rx", priority: 85 });

    const ecg = {
      resourceType: "Bundle",
      type: "collection",
      entry: [{ resource: { resourceType: "Observation", valueSampledData: { data: "1 2 3" } } }],
    };
    expect(resolvePlugins(ecg)[0]).toMatchObject({ id: "ecg-strip", priority: 85 });

    const cgmProfiled = {
      resourceType: "Bundle",
      type: "collection",
      entry: [{ resource: { resourceType: "Observation", meta: { profile: ["http://hl7.org/fhir/uv/cgm/StructureDefinition/cgm-summary"] } } }],
    };
    expect(resolvePlugins(cgmProfiled)[0]).toMatchObject({ id: "cgm-agp", priority: 100 });

    const cgmLoinc = {
      resourceType: "Bundle",
      type: "collection",
      entry: [{ resource: { resourceType: "Observation", code: { coding: [{ system: "http://loinc.org", code: "99504-3" }] } } }],
    };
    expect(resolvePlugins(cgmLoinc)[0]).toMatchObject({ id: "cgm-agp", priority: 85 });

    const pgxProfiled = {
      resourceType: "Bundle",
      type: "collection",
      entry: [{ resource: { resourceType: "DiagnosticReport", meta: { profile: ["http://hl7.org/fhir/uv/genomics-reporting/StructureDefinition/genomics-report"] } } }],
    };
    expect(resolvePlugins(pgxProfiled)[0]).toMatchObject({ id: "pgx-cpic", priority: 100 });

    const pgxLoinc = {
      resourceType: "Bundle",
      type: "collection",
      entry: [{ resource: { resourceType: "Observation", code: { coding: [{ system: "http://loinc.org", code: "84413-4" }] } } }],
    };
    expect(resolvePlugins(pgxLoinc)[0]).toMatchObject({ id: "pgx-cpic", priority: 85 });

    const dentalCs = {
      resourceType: "Bundle",
      type: "collection",
      entry: [{ resource: { resourceType: "Observation", code: { coding: [{ system: "https://lab.smarthealth.cards/CodeSystem/dental-chart", code: "tooth-status" }] } } }],
    };
    expect(resolvePlugins(dentalCs)[0]).toMatchObject({ id: "dental-chart", priority: 100 });

    const dentalAda = {
      resourceType: "Bundle",
      type: "collection",
      entry: [{ resource: { resourceType: "Observation", bodySite: { coding: [{ system: "http://example.org/CodeSystem/ada-universal-tooth-designation", code: "14" }] } } }],
    };
    expect(resolvePlugins(dentalAda)[0]).toMatchObject({ id: "dental-chart", priority: 85 });

    const cycleCs = {
      resourceType: "Bundle",
      type: "collection",
      entry: [{ resource: { resourceType: "Observation", code: { coding: [{ system: "https://lab.smarthealth.cards/CodeSystem/cycle-log", code: "menstrual-bleeding" }] } } }],
    };
    expect(resolvePlugins(cycleCs)[0]).toMatchObject({ id: "cycle-log", priority: 100 });

    const cycleLoinc = {
      resourceType: "Bundle",
      type: "collection",
      entry: [{ resource: { resourceType: "Observation", code: { coding: [{ system: "http://loinc.org", code: "92656-8" }] } } }],
    };
    expect(resolvePlugins(cycleLoinc)[0]).toMatchObject({ id: "cycle-log", priority: 75 });

    // All 8 new clinical plugins (each must win cleanly with zero cross-domain false positives)
    const newDomainCases: { id: string; minScore: number; bundle: any }[] = [
      {
        id: "bp-smbp",
        minScore: 85,
        bundle: {
          resourceType: "Bundle",
          type: "collection",
          entry: [
            { resource: { resourceType: "Observation", code: { coding: [{ system: "http://loinc.org", code: "85354-9" }] } } },
            { resource: { resourceType: "Observation", code: { coding: [{ system: "http://loinc.org", code: "85354-9" }] } } },
          ],
        },
      },
      {
        id: "cied-implant",
        minScore: 85,
        bundle: {
          resourceType: "Bundle",
          type: "collection",
          entry: [
            { resource: { resourceType: "Device", type: { coding: [{ system: "http://snomed.info/sct", code: "14106009" }] } } },
            { resource: { resourceType: "Observation", code: { coding: [{ system: "http://loinc.org", code: "75529-8" }] } } },
          ],
        },
      },
      {
        id: "adi-polst",
        minScore: 85,
        bundle: {
          resourceType: "Bundle",
          type: "document",
          entry: [{ resource: { resourceType: "Composition", type: { coding: [{ system: "http://loinc.org", code: "100821-8" }] } } }],
        },
      },
      {
        id: "insurance-card",
        minScore: 85,
        bundle: {
          resourceType: "Bundle",
          type: "collection",
          entry: [{ resource: { resourceType: "Coverage", status: "active" } }],
        },
      },
      {
        id: "eye-exam",
        minScore: 95,
        bundle: {
          resourceType: "Bundle",
          type: "collection",
          entry: [{ resource: { resourceType: "Observation", code: { coding: [{ system: "http://loinc.org", code: "79892-6" }] } } }],
        },
      },
      {
        id: "oncology-mcode",
        minScore: 85,
        bundle: {
          resourceType: "Bundle",
          type: "collection",
          entry: [{ resource: { resourceType: "Observation", code: { coding: [{ system: "http://loinc.org", code: "21908-9" }] } } }],
        },
      },
      {
        id: "growth-chart",
        minScore: 85,
        bundle: {
          resourceType: "Bundle",
          type: "collection",
          entry: [
            { resource: { resourceType: "Observation", effectiveDateTime: "2025-01-15", code: { coding: [{ system: "http://loinc.org", code: "9843-4" }] } } },
            { resource: { resourceType: "Observation", effectiveDateTime: "2025-01-15", code: { coding: [{ system: "http://loinc.org", code: "29463-7" }] } } },
          ],
        },
      },
      {
        id: "genetic-pedigree",
        minScore: 75,
        bundle: {
          resourceType: "Bundle",
          type: "collection",
          entry: [{ resource: { resourceType: "FamilyMemberHistory", status: "completed" } }],
        },
      },
    ];
    for (const tc of newDomainCases) {
      const matches = resolvePlugins(tc.bundle);
      expect(matches[0]!.id).toBe(tc.id);
      expect(matches[0]!.priority).toBeGreaterThanOrEqual(tc.minScore);
      expect(matches.filter((m) => !m.isGeneric).map((m) => m.id)).toEqual([tc.id]);
    }

    // Unified eye-exam + vision-rx: exam + VisionPrescription puts eye-exam first & vision-rx second
    const eyePlusRx = {
      resourceType: "Bundle",
      type: "collection",
      entry: [
        { resource: { resourceType: "Observation", code: { coding: [{ system: "http://loinc.org", code: "79892-6" }] } } },
        { resource: { resourceType: "VisionPrescription", status: "active", extension: [{ url: "http://example.org/expires", valueDate: "2028-01-01" }] } },
      ],
    };
    expect(resolvePlugins(eyePlusRx).filter((m) => !m.isGeneric).map((m) => m.id)).toEqual(["eye-exam", "vision-rx"]);

    // Legacy `expires` extension URL still renders cleanly in renderVisionRx alongside standard `visionprescription-expirationDate`
    const legacyExpiresView = renderVisionRx({
      source: { kind: "json", text: "{}" },
      bundle: {
        resourceType: "Bundle",
        type: "collection",
        entry: [
          {
            resource: {
              resourceType: "VisionPrescription",
              status: "active",
              dateWritten: "2026-03-01",
              extension: [{ url: "http://example.org/StructureDefinition/expires", valueDate: "2028-03-01" }],
              lensSpecification: [{ product: { coding: [{ code: "lens" }] }, eye: "right", sphere: -2.0 }],
            },
          },
        ],
      },
      text: "{}",
      label: "test",
      hasCard: false,
      bundleBytes: 100,
      qrVersion: null,
    });
    expect(legacyExpiresView.html).toContain("Mar 1, 2028");
    expect(legacyExpiresView.html).not.toMatch(/SHA-256 extension/i);

    const emptyCycleHint = { resourceType: "Bundle", type: "collection", entry: [{ resource: { resourceType: "Patient" } }] };
    expect(resolvePlugins(emptyCycleHint)[0]).toMatchObject({ id: "generic-fhir", priority: 1, isGeneric: true });
    expect(resolvePlugins(emptyCycleHint, "cycle-log")[0]).toMatchObject({ id: "cycle-log", priority: 60, isGeneric: false });
  });

  test("multi-domain composite FHIR Bundle returns all matching clinical plugins sorted by priority", () => {
    const composite = {
      resourceType: "Bundle",
      type: "document",
      meta: { profile: ["http://hl7.org/fhir/uv/ips/StructureDefinition/Bundle-uv-ips"] },
      entry: [
        { resource: { resourceType: "Composition", type: { coding: [{ system: "http://loinc.org", code: "60591-5" }] } } },
        { resource: { resourceType: "Observation", code: { coding: [{ system: "http://loinc.org", code: "97507-8" }] } } },
        { resource: { resourceType: "VisionPrescription", status: "active" } },
      ],
    };
    const matches = resolvePlugins(composite);
    expect(matches.map((m) => [m.id, m.priority])).toEqual([
      ["ips-summary", 100],
      ["cgm-agp", 85],
      ["vision-rx", 85],
      ["generic-fhir", 1],
    ]);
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
      label: "Card of 88 bytes, decoded on this device by registered codec immunization-summary (id 7) in 2 ms",
      hasCard: true,
      cardBytes: 88,
      bundleBytes: text.length,
      qrVersion: 10,
    });
    expect(view.hasDayPanel).toBe(false);
    expect(view.downloadName).toBe("immunization-summary.fhir.json");
    expect(view.html).toContain("immunization-summary (id 7)");
    expect(view.html).toContain('<header class="top">');
    expect(view.html).toContain("COVID-19 mRNA");
    expect(view.html).toContain("Hemoglobin A1c");
    expect(view.html).toContain("5.4 %");
    expect(view.html).toContain("Version 10-L");
    expect(view.html).not.toMatch(/menstrual|bleeding|cycle-log/i);
  });
});

const sharedDemoPromise = buildDemoIssuer();
const sharedWasmPromise = loadVerifierWasm();

async function makeSharedDemoFetch(): Promise<typeof fetch> {
  const demo = await sharedDemoPromise;
  const byUrl = new Map<string, string>();
  for (const f of demo.files) {
    byUrl.set(`${DEMO_ISSUER_URL}/${f.path}`, f.content);
  }
  return (async (input: RequestInfo | URL) => {
    const raw = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    const clean = raw.split("?")[0]!;
    const body = byUrl.get(clean);
    if (body !== undefined) {
      return new Response(body, { status: 200, headers: { "content-type": "application/json" } });
    }
    return new Response("Not Found", { status: 404 });
  }) as typeof fetch;
}

describe("Hash-addressed codecs (all 13 additional domains) and FHIR-native clinical rendering", () => {
  beforeAll(async () => {
    await Promise.all([sharedDemoPromise, sharedWasmPromise]);
  }, 90_000);

  test("manifest contains all 13 hash-addressed extension codecs with valid SHA-256 digests", () => {
    expect(EXTENSIONS.map((e) => e.name).sort()).toEqual([
      "adi-polst",
      "bp-smbp",
      "cgm-agp",
      "cied-implant",
      "dental-chart",
      "ecg-strip",
      "eye-exam",
      "genetic-pedigree",
      "growth-chart",
      "insurance-card",
      "ips-full",
      "oncology-mcode",
      "pgx-cpic",
    ]);
    for (const ext of EXTENSIONS) {
      expect(ext.sha256).toMatch(/^[0-9a-f]{64}$/);
      expect(ext.samples.length).toBeGreaterThanOrEqual(4);
    }
  });

  for (const ext of EXTENSIONS) {
    describe(ext.name, () => {
      for (const sample of ext.samples) {
        test(`${sample.name}: verifies auth (${sample.authMode}), decodes via hash-addressed WASM and dispatches cleanly`, async () => {
          const source = { kind: "shc2" as const, digits: sample.card };
          const fetchFn = await makeSharedDemoFetch();
          const wasmBytes = await sharedWasmPromise;
          const rec = await loadRecord(source, { fetchFn, wasmBytes });

          if (sample.authMode === "es384") {
            expect(rec.auth.kind).toBe("signed-ok");
            if (rec.auth.kind === "signed-ok") {
              expect(rec.auth.algName).toBe("ES384");
              expect(rec.auth.issuer).toBe(DEMO_ISSUER);
            }
          } else if (sample.authMode === "hash-listed") {
            expect(rec.auth.kind).toBe("hash-listed-ok");
            if (rec.auth.kind === "hash-listed-ok") {
              expect(rec.auth.issuer).toBe(DEMO_ISSUER_URL);
            }
          } else {
            expect(rec.auth.kind).toBe("unsigned");
          }

          expect(rec.card).not.toBeNull();
          expect(rec.card!.codecId).toBeNull();
          expect(rec.card!.codecName).toBe(ext.name);
          expect(rec.card!.codecSha256).toBe(ext.sha256);
          expect(rec.card!.cardBytes).toBe(sample.cardBytes);
          expect(rec.card!.bundleBytes).toBe(sample.bundleBytes);
          expect(rec.text.length).toBeGreaterThan(0);

          expect(rec.card!.codecInfo?.name).toBe(ext.name);
          expect(rec.card!.codecInfo?.abi).toBe("0.2");

          if (sample.name === "shlink-only-compact") {
            expect(rec.bundle).toBeNull();
            expect(rec.shlink).toBeDefined();
            expect(rec.shlink!.url).toMatch(/^https?:\/\//);
            expect(rec.shlink!.key.length).toBeGreaterThan(20);
            expect(rec.card!.shlinkOnly).toBe(true);
            return;
          }

          if (sample.name.includes("hybrid-shl") || sample.name.includes("with-shlink")) {
            expect(rec.shlink).toBeDefined();
            expect(rec.shlink!.url).toMatch(/^https?:\/\//);
            expect(rec.shlink!.key.length).toBeGreaterThan(20);
          }

          const bundle = rec.bundle;
          expect(bundle?.resourceType).toBe("Bundle");
          expect(Array.isArray(bundle.entry)).toBe(true);
          expect(bundle.entry.length).toBeGreaterThan(0);

          // Pure FHIR-native dispatch (NO codecName hint!)
          const matches = resolvePlugins(bundle);
          const domainIds = matches.filter((m) => !m.isGeneric).map((m) => m.id);
          const isRxOnlyEyeExam = ext.name === "eye-exam" && sample.name === "glasses-and-contacts-rx";
          const expectedPluginId =
            ext.name === "ips-full"
              ? "ips-summary"
              : isRxOnlyEyeExam
                ? "vision-rx"
                : ext.name;
          expect(matches[0]!.id).toBe(expectedPluginId);
          expect(matches[0]!.isGeneric).toBe(false);

          // Zero cross-domain false positives (unified eye-exam + VisionPrescription matches both; Mikko's IPS includes 4 BP panels so bp-smbp also offers a secondary tab)
          const hasVisionRx = bundle.entry.some((e: any) => e?.resource?.resourceType === "VisionPrescription");
          if (ext.name === "eye-exam" && !isRxOnlyEyeExam && hasVisionRx) {
            expect(domainIds).toEqual(["eye-exam", "vision-rx"]);
          } else if (ext.name === "ips-full" && sample.name === "mikko-virtanen-eu-ips") {
            expect(domainIds).toEqual(["ips-summary", "bp-smbp"]);
          } else {
            expect(domainIds).toEqual([expectedPluginId]);
          }

          const view = matches[0]!.renderer({
            source,
            bundle,
            text: rec.text,
            codecId: undefined,
            codecName: ext.name,
            codecSha256: ext.sha256,
            label: `Card of ${rec.card!.cardBytes} bytes, decoded on this device by hash-addressed codec ${ext.name} (${ext.sha256.slice(0, 12)}…) in ${Math.max(1, Math.round(rec.card!.milliseconds))} ms`,
            hasCard: true,
            cardBytes: rec.card!.cardBytes,
            bundleBytes: rec.card!.bundleBytes,
            qrVersion: sample.qrL,
          });

          expect(view.html.length).toBeGreaterThan(500);
          expect(view.html).toContain('<header class="top">');
          expect(view.html).toContain("</header>");
          expect(view.downloadName).toMatch(/\.fhir\.json$/);
          expect(view.hasDayPanel).toBe(false);

          const checkKey = isRxOnlyEyeExam ? "vision-rx" : ext.name;
          CLINICAL_CHECKS[checkKey]!(view.html);

          if (isRxOnlyEyeExam) {
            expect(view.html).toContain("Eyeglasses Prescription");
            expect(view.html).toContain("Contact Lenses Prescription");
            expect(view.html).toContain("Mar 15, 2028");
            expect(view.html).toContain("Mar 15, 2027");
            expect(view.html).toContain("Acuvue Oasys 1-Day for Astigmatism");
          } else if (ext.name === "eye-exam" && hasVisionRx) {
            expect(view.html).toContain("Active Vision Prescriptions");
            expect(view.html).toContain("Expires:");
          }
        });
      }
    });
  }
});

describe("D1–D3 Reader Behaviour, Trust States & Demo Issuer via verify/ml-dsa-65.wasm", () => {
  const demoPromise = sharedDemoPromise;
  const wasmPromise = sharedWasmPromise;
  const makeDemoFetch = makeSharedDemoFetch;

  test("demo issuer spotlight references canonical catalog with clean D6 labels and exports remoteInnerB64 on all 9 shlTargets", async () => {
    const demo = await demoPromise;
    expect(DEMO_ISSUER).toBe("lab.smarthealth.cards");
    expect(DEMO_ISSUER_URL).toBe("https://lab.smarthealth.cards");
    expect(DEMO_CARDS.length).toBe(6);

    const kinds = new Set(DEMO_CARDS.map((c) => c.kind));
    expect(kinds).toEqual(new Set(["signed", "hash-listed", "linked", "hash-listed-link"]));

    // Canonical spotlight card IDs & auth kinds (without locking exact marketing copy)
    const cardById = new Map(DEMO_CARDS.map((c) => [c.id, c]));
    expect(cardById.get("ips-full/us-polypharmacy-ips")?.kind).toBe("signed");
    expect(cardById.get("ips-full/epatient-dave")?.kind).toBe("hash-listed");
    expect(cardById.get("ips-full/hybrid-ips-with-shlink")?.kind).toBe("linked");
    expect(cardById.get("ips-full/mikko-virtanen-eu-ips")?.kind).toBe("hash-listed-link");
    expect(cardById.get("fhir-generic/shlink-only")?.kind).toBe("hash-listed-link");
    expect(cardById.get("ips-full/oncology-traveler-mldsa")?.kind).toBe("signed");
    expect(cardById.get("ips-full/oncology-traveler-mldsa")?.isLinkForm).toBe(true);

    // Every non-link-form spotlight card is byte-identical to its canonical catalog sample and has non-empty, clean metadata
    for (const c of DEMO_CARDS) {
      expect(c.modeBadge.trim().length).toBeGreaterThan(0);
      expect(c.title.trim().length).toBeGreaterThan(0);
      expect(c.subtitle.trim().length).toBeGreaterThan(0);
      expect(`${c.modeBadge} ${c.title} ${c.subtitle}`).not.toMatch(/Mode [A-F]|1A|Codec #[0-9]|SHA-256 extension/i);
      if (!c.isLinkForm && c.sampleKey) {
        const [codecName, sampleName] = c.sampleKey.split("/") as [string, string];
        const canonicalCard =
          codecName === "fhir-generic"
            ? GENERIC_CARDS.find((g) => g.name === sampleName)?.card
            : EXTENSIONS.find((e) => e.name === codecName)?.samples.find((s) => s.name === sampleName)?.card;
        expect(c.cardBody).toBe(canonicalCard!);
      }
    }

    // All 9 shlTargets export remoteInnerB64 and remoteCodecName for live browser signing in /compose/
    expect(demo.shlTargets.length).toBe(9);
    for (const target of demo.shlTargets) {
      expect(typeof target.remoteInnerB64).toBe("string");
      expect(target.remoteInnerB64.length).toBeGreaterThan(20);
      expect(["fhir-generic", "cgm-agp", "pgx-cpic", "ips-full"]).toContain(target.remoteCodecName);
    }

    // Mikko Virtanen hybrid EU/UV IPS stress test is ML-DSA-65 hash-listed (<= Version 30-L) with bound verbatim SHL
    const mikkoCard = DEMO_CARDS.find((c) => c.id === "ips-full/mikko-virtanen-eu-ips");
    expect(mikkoCard).toBeDefined();
    expect(mikkoCard!.kind).toBe("hash-listed-link");
    expect(mikkoCard!.qrL).not.toBeNull();
    expect(mikkoCard!.qrL!).toBeLessThanOrEqual(30);
    expect(mikkoCard!.shlPath).toBe("demo-shl/ips-mikko-eu-full.jwe");
  }, 30_000);

  test("D1/D2 Signed card: valid signature -> signed-ok; 1-bit tampered signature STILL decodes as loud signed-invalid; missing key -> signed-unchecked", async () => {
    const fetchFn = await makeDemoFetch();
    const wasmBytes = await wasmPromise;
    const card = DEMO_CARDS.find((c) => c.id === "ips-full/oncology-traveler-mldsa")!;
    expect(card.isLinkForm).toBe(true);

    // 1. Valid signed card
    const rec = await loadRecord({ kind: "shc2", digits: card.cardBody }, { fetchFn, wasmBytes, forceWasm: true });
    expect(rec.auth.kind).toBe("signed-ok");
    expect(rec.auth.loud).toBe(false);
    expect(rec.auth.label).toContain(DEMO_ISSUER);
    if (rec.auth.kind === "signed-ok") {
      expect(rec.auth.engine).toBe("Built-in WASM verifier");
      expect(rec.auth.algName).toBe("ML-DSA-65");
      expect(rec.auth.postQuantum).toBe(true);
      expect(rec.auth.algId).toBe(0x01);
      expect(rec.auth.issuer).toBe(DEMO_ISSUER);
      expect(rec.auth.kid).toBe(DEMO_ISSUER_KID);
      expect(rec.auth.keyRefKind).toBe("iss-kid");
      expect(rec.auth.bindKind).toBe(BIND_NONE);
      expect(rec.auth.bindsSha256Hex).toBeUndefined();
      expect(rec.auth.sigBytes).toBe(3309);
      expect(rec.auth.sigHexPreview).toMatch(/^[0-9a-f]{48}…$/);
    }
    expect(rec.bundle?.resourceType).toBe("Bundle");
    expect(resolvePlugins(rec.bundle)[0]!.id).toBe("ips-summary");

    // 2. Flip 1 bit inside the ML-DSA-65 signature + recompute 2-byte check:
    //    D1/D2: Signature check runs BEFORE decode, STILL decodes inner card, and returns loud signed-invalid!
    const rawBytes = cardBytesFromText(`shc2:/${card.cardBody}`);
    const tamperedSig = rawBytes.slice();
    const sigPos = tamperedSig.length - 2 - rec.envelope!.inner.rawBody.length - 10;
    tamperedSig[sigPos] ^= 0x01;
    const forgedLink = toLinkText(recomputeCheck(tamperedSig), "#").slice("#shc2:/".length);

    let jwksFetched = false;
    const spyFetch: typeof fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      if (url.includes("/.well-known/jwks.json")) jwksFetched = true;
      return fetchFn(input, init);
    }) as typeof fetch;

    const badSigRec = await loadRecord(
      { kind: "shc2", digits: forgedLink },
      { fetchFn: spyFetch, wasmBytes, forceWasm: true },
    );
    expect(jwksFetched).toBe(true);
    expect(badSigRec.auth.kind).toBe("signed-invalid");
    expect(badSigRec.auth.loud).toBe(true);
    expect(badSigRec.auth.trustLevel).toBe("loud");
    expect(badSigRec.auth.label.trim().length).toBeGreaterThan(0);
    if (badSigRec.auth.kind === "signed-invalid") {
      expect(badSigRec.auth.status).toBe("bad-sig");
      expect(badSigRec.auth.algName).toBe("ML-DSA-65");
      expect(badSigRec.auth.sigBytes).toBe(3309);
    }
    // D1/D2: Content is NOT hidden!
    expect(badSigRec.bundle?.resourceType).toBe("Bundle");
    expect(resolvePlugins(badSigRec.bundle)[0]!.id).toBe("ips-summary");

    // 3. Key not found -> signed-unchecked (caution, NOT loud), still decodes
    const emptyJwks = { keys: [] };
    const uncheckedRec = await loadRecord(
      { kind: "shc2", digits: card.cardBody },
      { fetchFn, jwks: emptyJwks, wasmBytes, forceWasm: true },
    );
    expect(uncheckedRec.auth.kind).toBe("signed-unchecked");
    expect(uncheckedRec.auth.loud).toBe(false);
    expect(uncheckedRec.auth.trustLevel).toBe("caution");
    expect(uncheckedRec.auth.label.trim().length).toBeGreaterThan(0);
    expect(uncheckedRec.bundle?.resourceType).toBe("Bundle");
  }, 30_000);

  test("D3 Refusals: damaged 2-byte check, reserved envelope tag, reserved key_ref tag, and reserved bind_kind tag throw CardError without decoding", async () => {
    const emptyEncoded = (await encodeCodec(FHIR_GENERIC_MOD, { bundle: { resourceType: "Bundle", type: "collection", entry: [] } })).bytes;
    const inner = packInnerBody({
      codec: { id: FHIR_GENERIC_CODEC_ID },
      input: emptyEncoded,
    });

    // 1. Damaged 2-byte check
    const good = pack({ codec: { id: FHIR_GENERIC_CODEC_ID }, input: emptyEncoded });
    const badCheck = good.slice();
    badCheck[badCheck.length - 1] ^= 0x01;
    await expect(loadRecord({ kind: "shc2", digits: bytesToDigits(badCheck) })).rejects.toThrow(CardError);

    // 2. Reserved envelope tag (0x80 0x00 0x7f)
    const reservedEnv = appendCheck(new Uint8Array([ENVELOPE_SENTINEL_0, ENVELOPE_SENTINEL_1, 0x7f, ...inner]));
    await expect(loadRecord({ kind: "shc2", digits: bytesToDigits(reservedEnv) })).rejects.toThrow(CardError);

    // 3. Reserved key_ref tag (0x02) inside signed wrapper
    const reservedKeyRef = appendCheck(new Uint8Array([ENVELOPE_SENTINEL_0, ENVELOPE_SENTINEL_1, ENVELOPE_SIGNED, 0x01, 0x02, 0x00, 0x01, 0xaa, ...inner]));
    await expect(loadRecord({ kind: "shc2", digits: bytesToDigits(reservedKeyRef) })).rejects.toThrow(CardError);

    // 4. Reserved bind_kind tag (0x02) inside signed wrapper
    const reservedBind = appendCheck(new Uint8Array([
      ENVELOPE_SENTINEL_0, ENVELOPE_SENTINEL_1, ENVELOPE_SIGNED, 0x01,
      0x01, 0, 1, 2, 3, 4, 5, 6, 7, // valid key-hint (9 bytes)
      0x02, // reserved bind_kind
      0x01, 0xaa, ...inner,
    ]));
    await expect(loadRecord({ kind: "shc2", digits: bytesToDigits(reservedBind) })).rejects.toThrow(CardError);
  }, 30_000);

  test("D1/D2 Hash-listed cards: listed (positive), tampered/unlisted (loud), offline (caution), and revoked (loud) all decode content", async () => {
    const fetchFn = await makeDemoFetch();
    const wasmBytes = await wasmPromise;
    const hashListedCards = DEMO_CARDS.filter(
      (c) => c.kind === "hash-listed" || (c.kind === "hash-listed-link" && c.id !== "fhir-generic/shlink-only"),
    );
    expect(hashListedCards.length).toBeGreaterThanOrEqual(2);

    for (const card of hashListedCards) {
      const rec = await loadRecord({ kind: "shc2", digits: card.cardBody }, { fetchFn, wasmBytes, forceWasm: true });
      expect(rec.auth.kind).toBe("hash-listed-ok");
      expect(rec.auth.loud).toBe(false);
      expect(rec.auth.label).toContain(DEMO_ISSUER);
      if (rec.auth.kind === "hash-listed-ok") {
        expect(rec.auth.engine).toBe("Built-in WASM verifier");
        expect(rec.auth.prefix).toBe(card.hashPrefix!);
        expect(rec.auth.issuer).toBe(DEMO_ISSUER_URL);
        expect(rec.auth.saltHex).toMatch(/^[0-9a-f]{32}$/);
        expect(rec.auth.hashHex).toMatch(/^[0-9a-f]{64}$/);
        expect(rec.auth.hashHex.startsWith(rec.auth.prefix)).toBe(true);
        expect(rec.auth.bucketUrl).toBe(`${DEMO_ISSUER_URL}/.well-known/shc2-hashes/${rec.auth.prefix}.json`);
        expect(rec.auth.bucketJwsHeader).toMatchObject({ alg: "ML-DSA-65", typ: "shc2-hash-bucket+jwt", kid: DEMO_ISSUER_KID });
        expect(rec.auth.bucketPayload!.hashes).toContain(rec.auth.hashHex);
        expect(rec.auth.bucketSigBytes).toBe(3309);
      }
      expect(rec.bundle?.resourceType).toBe("Bundle");
      expect(resolvePlugins(rec.bundle)[0]!.isGeneric).toBe(false);

      // Flip 1 bit in salt + recompute 2-byte check -> hash-listed-failed (LOUD) AND still decodes!
      const raw = digitsToBytes(card.cardBody);
      const issLen = raw[3]!;
      raw[4 + issLen] ^= 0x01;
      const forgedDigits = bytesToDigits(recomputeCheck(raw));
      const badRec = await loadRecord({ kind: "shc2", digits: forgedDigits }, { fetchFn, wasmBytes, forceWasm: true });
      expect(badRec.auth.kind).toBe("hash-listed-failed");
      expect(badRec.auth.loud).toBe(true);
      expect(badRec.auth.label).toContain(DEMO_ISSUER);
      expect(badRec.bundle?.resourceType).toBe("Bundle");
    }

    // Offline test: unreachable network -> hash-listed-offline (caution, NOT loud) AND still decodes
    const offlineFetch = (async () => { throw new Error("network offline"); }) as unknown as typeof fetch;
    const offlineRec = await loadRecord({ kind: "shc2", digits: hashListedCards[0]!.cardBody }, { fetchFn: offlineFetch, wasmBytes, forceWasm: true });
    expect(offlineRec.auth.kind).toBe("hash-listed-offline");
    expect(offlineRec.auth.loud).toBe(false);
    expect(offlineRec.auth.trustLevel).toBe("caution");
    expect(offlineRec.auth.label).toContain(DEMO_ISSUER);
    expect(offlineRec.bundle?.resourceType).toBe("Bundle");
  }, 30_000);

  test("D1/D2 Hash-listed local demo bucket & issuer revocation -> hash-listed-revoked (loud) + decoded content", async () => {
    const wasmBytes = await wasmPromise;
    const signerWasm = new Uint8Array(readFileSync(join(import.meta.dir, "../../verify/ml-dsa-65-demo-signer.wasm")));
    const keyFile = JSON.parse(readFileSync(join(import.meta.dir, "../../site/demo-key.jwk.json"), "utf8"));
    const demo = await demoPromise;
    const jwks = JSON.parse(demo.jwksJson);

    const sampleBundle = {
      resourceType: "Bundle" as const,
      type: "collection",
      entry: [{ fullUrl: "resource:0", resource: { resourceType: "Patient", birthDate: "1990-01-01" } }],
    };
    const encoded = await encodeCodec(FHIR_GENERIC_MOD, { bundle: sampleBundle });
    const innerBody = packInnerBody({ codec: { id: FHIR_GENERIC_CODEC_ID }, input: encoded.bytes });
    const salt = new Uint8Array(16).fill(0x42);
    const hashHex = hex(await computeSaltedCardHash(salt, innerBody));
    const prefix = hashHex.slice(0, 4);
    const cardBytes = packAuthHashCheck({ iss: DEMO_ISSUER, salt, inner: innerBody });
    const digits = bytesToDigits(cardBytes);

    // 1. Active signed bucket returned with X-SHC2-Demo-Bucket: localStorage
    const activeJws = await signHashBucketBrowser({
      bucket: { iss: DEMO_ISSUER_URL, prefix, iat: Math.floor(Date.now() / 1000), hashes: [hashHex] },
      privateKey: keyFile.privateJwk,
      kid: DEMO_ISSUER_KID,
      wasmBytes: signerWasm,
    });
    const localFetch = (async (input: RequestInfo | URL) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      if (url.endsWith(`/.well-known/shc2-hashes/${prefix}.json`)) {
        return new Response(JSON.stringify({ jws: activeJws }), {
          status: 200,
          headers: { "Content-Type": "application/json", "X-SHC2-Demo-Bucket": "localStorage" },
        });
      }
      return new Response("Not Found", { status: 404 });
    }) as typeof fetch;

    const okRec = await loadRecord({ kind: "shc2", digits }, { fetchFn: localFetch, jwks, wasmBytes, forceWasm: true });
    expect(okRec.auth.kind).toBe("hash-listed-ok");
    expect(okRec.auth.loud).toBe(false);
    if (okRec.auth.kind === "hash-listed-ok") {
      expect(okRec.auth.localDemoBucket).toBe(true);
    }
    expect(okRec.bundle?.resourceType).toBe("Bundle");

    // 2. Revoke the SAME card in the bucket -> hash-listed-revoked (LOUD) + still decodes!
    const revokedJws = await signHashBucketBrowser({
      bucket: { iss: DEMO_ISSUER_URL, prefix, iat: Math.floor(Date.now() / 1000), hashes: [], revoked: [hashHex] },
      privateKey: keyFile.privateJwk,
      kid: DEMO_ISSUER_KID,
      wasmBytes: signerWasm,
    });
    const revokedFetch = (async (input: RequestInfo | URL) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      if (url.endsWith(`/.well-known/shc2-hashes/${prefix}.json`)) {
        return new Response(JSON.stringify({ jws: revokedJws }), {
          status: 200,
          headers: { "Content-Type": "application/json", "X-SHC2-Demo-Bucket": "localStorage" },
        });
      }
      return new Response("Not Found", { status: 404 });
    }) as typeof fetch;

    const revRec = await loadRecord({ kind: "shc2", digits }, { fetchFn: revokedFetch, jwks, wasmBytes, forceWasm: true });
    expect(revRec.auth.kind).toBe("hash-listed-revoked");
    expect(revRec.auth.loud).toBe(true);
    expect(revRec.auth.label).toContain(DEMO_ISSUER);
    expect(revRec.auth.label).toMatch(/revoked/i);
    expect(revRec.bundle?.resourceType).toBe("Bundle");
    if (revRec.auth.kind === "hash-listed-revoked") {
      expect(revRec.auth.revoked).toBe(true);
      expect(revRec.auth.localDemoBucket).toBe(true);
    }
  }, 30_000);

  test("D1/D2 Linked records: bound signed, unbound signed (loud), tampered sig (loud), unsigned FHIR & SHC2, hash-listed SHC2, and multi-file manifest", async () => {
    const fetchFn = await makeDemoFetch();
    const wasmBytes = await wasmPromise;
    const demo = await demoPromise;
    const jwks = JSON.parse(demo.jwksJson);
    const keyFile = JSON.parse(readFileSync(join(import.meta.dir, "../../site/demo-key.jwk.json"), "utf8"));
    const privateKey = await crypto.subtle.importKey("jwk", keyFile.privateJwk, { name: "ML-DSA-65" }, true, ["sign"]);
    const kp8 = await kidPrefix8(DEMO_ISSUER_KID);
    const signerWasm = new Uint8Array(readFileSync(join(import.meta.dir, "../../verify/ml-dsa-65-demo-signer.wasm")));

    // 1. Unsigned summary-with-bound-linked-record card (`ips-full/hybrid-ips-with-shlink`): bound -> positive; mismatched preview -> loud unbound (still decoded!)
    const linkedCards = DEMO_CARDS.filter((c) => c.kind === "linked");
    expect(linkedCards.length).toBe(1);

    for (const card of linkedCards) {
      const rec = await loadRecord({ kind: "shc2", digits: card.cardBody }, { fetchFn, wasmBytes, forceWasm: true });
      expect(rec.auth.kind).toBe("unsigned");
      expect(rec.auth.label).toMatch(/unsigned/i);
      expect(rec.bundle?.resourceType).toBe("Bundle");
      expect(rec.shlink).toBeDefined();

      // Bound linked record
      const resolved = await resolveAndVerifyShlink(rec.shlink!, {
        fetchFn,
        innerRawBody: rec.envelope!.inner.rawBody,
        wasmBytes,
        forceWasm: true,
      });
      expect(resolved.resolvedFiles.length).toBe(1);
      const f0 = resolved.resolvedFiles[0]!;
      expect(f0.trust.kind).toBe("linked-signed-bound");
      expect(f0.trust.loud).toBe(false);
      expect(f0.trust.label).toContain(DEMO_ISSUER);
      expect(resolved.verifiedShc2?.valid).toBe(true);
      expect(resolved.verifiedShc2?.previewBound).toBe(true);
      expect(resolved.verifiedShc2?.bindKind).toBe(BIND_TO_CARD);
      expect(resolved.primaryBundle?.resourceType).toBe("Bundle");

      // Unbound linked record (1 bit changed in preview innerRawBody) -> loud linked-signed-unbound, STILL decoded!
      const badRawBody = rec.envelope!.inner.rawBody.slice();
      badRawBody[badRawBody.length - 1] ^= 0x01;
      const unbound = await resolveAndVerifyShlink(rec.shlink!, {
        fetchFn,
        innerRawBody: badRawBody,
        wasmBytes,
        forceWasm: true,
      });
      expect(unbound.resolvedFiles.length).toBe(1);
      const uf = unbound.resolvedFiles[0]!;
      expect(uf.trust.kind).toBe("linked-signed-unbound");
      expect(uf.trust.loud).toBe(true);
      expect(uf.trust.label).toContain(DEMO_ISSUER);
      expect(unbound.verifiedShc2).toBeNull();
      expect(unbound.remoteShc2?.sigValid).toBe(true);
      expect(unbound.remoteShc2?.previewBound).toBe(false);
      // D1/D2: Content is decoded and available immediately!
      expect(unbound.primaryBundle?.resourceType).toBe("Bundle");
      expect(uf.bundle?.resourceType).toBe("Bundle");
    }

    // 2a. Hash-listed link-only canonical card (`fhir-generic/shlink-only`)
    const efCard = DEMO_CARDS.find((c) => c.id === "fhir-generic/shlink-only")!;
    const efRec = await loadRecord({ kind: "shc2", digits: efCard.cardBody }, { fetchFn, wasmBytes, forceWasm: true });
    expect(efRec.auth.kind).toBe("hash-listed-ok");
    expect(efRec.bundle).toBeNull();
    expect(efRec.card!.shlinkOnly).toBe(true);
    const efResolved = await resolveAndVerifyShlink(efRec.shlink!, {
      fetchFn,
      innerRawBody: efRec.envelope!.inner.rawBody,
      wasmBytes,
      forceWasm: true,
    });
    expect(efResolved.resolvedFiles[0]!.trust.kind).toBe("linked-signed-bound");
    expect(efResolved.primaryBundle?.resourceType).toBe("Bundle");

    // 2b. All 7 hash-listed canonical hybrid summary cards with live bound SHLs:
    //     `ips-full/mikko-virtanen-eu-ips`, `cgm-agp/clinic-3d-hybrid-shl`, `pgx-cpic/high-risk-hybrid-shl`,
    //     `insurance-card/c4dic-hybrid-shl`, `oncology-mcode/mcode-jenny-m-hybrid-shl`,
    //     `adi-polst/pacio-adi-pmo-hybrid-shl`, `eye-exam/eyecare-glaucoma-hybrid-shl`
    for (const [codecName, sampleName] of [
      ["ips-full", "mikko-virtanen-eu-ips"],
      ["cgm-agp", "clinic-3d-hybrid-shl"],
      ["pgx-cpic", "high-risk-hybrid-shl"],
      ["insurance-card", "c4dic-hybrid-shl"],
      ["oncology-mcode", "mcode-jenny-m-hybrid-shl"],
      ["adi-polst", "pacio-adi-pmo-hybrid-shl"],
      ["eye-exam", "eyecare-glaucoma-hybrid-shl"],
    ] as const) {
      const sample = EXTENSIONS.find((e) => e.name === codecName)!.samples.find((s) => s.name === sampleName)!;
      const rec = await loadRecord({ kind: "shc2", digits: sample.card }, { fetchFn, wasmBytes, forceWasm: true });
      expect(rec.auth.kind).toBe("hash-listed-ok");
      expect(rec.bundle?.resourceType).toBe("Bundle");
      expect(rec.shlink).toBeDefined();
      const resolved = await resolveAndVerifyShlink(rec.shlink!, {
        fetchFn,
        innerRawBody: rec.envelope!.inner.rawBody,
        wasmBytes,
        forceWasm: true,
      });
      expect(resolved.resolvedFiles[0]!.trust.kind).toBe("linked-signed-bound");
      expect(resolved.primaryBundle?.resourceType).toBe("Bundle");
    }

    // 3. Synthetic linked records: tampered-sig SHC2 (loud), unsigned FHIR (neutral/caution, NEVER verified),
    //    hash-listed SHC2 (checked before decode!), and multi-file manifest returning 2 application/shc2 files!
    const shlKey = new Uint8Array(32).fill(0x33);
    const makeSampleBundle = (birthDate: string) => ({
      resourceType: "Bundle" as const,
      type: "collection",
      entry: [{ fullUrl: "resource:0", resource: { resourceType: "Patient", birthDate } }],
    });
    const bundleA = makeSampleBundle("1985-04-12");
    const bundleB = makeSampleBundle("1992-11-08");
    const innerA = packInnerBody({ codec: { id: FHIR_GENERIC_CODEC_ID }, input: (await encodeCodec(FHIR_GENERIC_MOD, { bundle: bundleA })).bytes });
    const innerB = packInnerBody({ codec: { id: FHIR_GENERIC_CODEC_ID }, input: (await encodeCodec(FHIR_GENERIC_MOD, { bundle: bundleB })).bytes });
    const previewBody = innerA;

    // 3a. Tampered signature application/shc2
    const signedA = await signCardInline({
      card: innerA,
      keyRef: { kind: "iss-kid", iss: DEMO_ISSUER, kidPrefix: kp8 },
      privateKey,
      previewInnerBody: previewBody,
    });
    const tamperedSigA = signedA.slice();
    tamperedSigA[tamperedSigA.length - 2 - innerA.length - 5] ^= 0x01;
    const tamperedSigCard = recomputeCheck(tamperedSigA);
    const tamperedJwe = await encryptShlJwe(tamperedSigCard, shlKey, "application/shc2");

    // 3b. Plain unsigned application/fhir+json
    const fhirJwe = await encryptShlJwe(new TextEncoder().encode(JSON.stringify(bundleA)), shlKey, "application/fhir+json");

    // 3c. Hash-listed application/shc2 (revoked!)
    const hlSalt = new Uint8Array(16).fill(0x77);
    const hlHash = hex(await computeSaltedCardHash(hlSalt, innerB));
    const hlPrefix = hlHash.slice(0, 4);
    const hlCard = packAuthHashCheck({ iss: DEMO_ISSUER, salt: hlSalt, inner: innerB });
    const hlJwe = await encryptShlJwe(hlCard, shlKey, "application/shc2");
    const hlBucketJws = await signHashBucketBrowser({
      bucket: { iss: DEMO_ISSUER_URL, prefix: hlPrefix, iat: Math.floor(Date.now() / 1000), hashes: [], revoked: [hlHash] },
      privateKey: keyFile.privateJwk,
      kid: DEMO_ISSUER_KID,
      wasmBytes: signerWasm,
    });

    // 3d. Signed bound card B for multi-file manifest
    const signedB = await signCardInline({
      card: innerB,
      keyRef: { kind: "iss-kid", iss: DEMO_ISSUER, kidPrefix: kp8 },
      privateKey,
      previewInnerBody: previewBody,
    });
    const signedAJwe = await encryptShlJwe(signedA, shlKey, "application/shc2");
    const signedBJwe = await encryptShlJwe(signedB, shlKey, "application/shc2");

    const customFetch: typeof fetch = (async (input: RequestInfo | URL) => {
      const url = (typeof input === "string" ? input : input instanceof URL ? input.href : input.url).split("?")[0]!;
      if (url === "https://example.org/shl/tampered.jwe") return new Response(tamperedJwe, { status: 200 });
      if (url === "https://example.org/shl/plain.fhir.jwe") return new Response(fhirJwe, { status: 200 });
      if (url === "https://example.org/shl/hash-listed-revoked.jwe") return new Response(hlJwe, { status: 200 });
      if (url === "https://example.org/shl/manifest") {
        return new Response(
          JSON.stringify({
            files: [
              { contentType: "application/shc2", location: "https://example.org/shl/file1.jwe" },
              { contentType: "application/shc2", location: "https://example.org/shl/file2.jwe" },
            ],
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      if (url === "https://example.org/shl/file1.jwe") return new Response(signedAJwe, { status: 200 });
      if (url === "https://example.org/shl/file2.jwe") return new Response(signedBJwe, { status: 200 });
      if (url.endsWith(`/.well-known/shc2-hashes/${hlPrefix}.json`)) {
        return new Response(JSON.stringify({ jws: hlBucketJws }), { status: 200, headers: { "content-type": "application/json" } });
      }
      if (url.endsWith("/.well-known/jwks.json")) {
        return new Response(demo.jwksJson, { status: 200, headers: { "content-type": "application/json" } });
      }
      return new Response("Not Found", { status: 404 });
    }) as typeof fetch;

    const keyB64u = b64uEncode(shlKey);

    // Check 3a: tampered sig linked card -> loud linked-signed-invalid + STILL decoded!
    const resTampered = await resolveAndVerifyShlink(
      { url: "https://example.org/shl/tampered.jwe", key: keyB64u, flag: "U" },
      { fetchFn: customFetch, jwks, innerRawBody: previewBody, wasmBytes, forceWasm: true },
    );
    expect(resTampered.resolvedFiles[0]!.trust.kind).toBe("linked-signed-invalid");
    expect(resTampered.resolvedFiles[0]!.trust.loud).toBe(true);
    expect(resTampered.resolvedFiles[0]!.trust.label.trim().length).toBeGreaterThan(0);
    expect(resTampered.verifiedShc2).toBeNull();
    expect(resTampered.primaryBundle?.entry?.[0]?.resource?.birthDate).toBe("1985-04-12");

    // Check 3b: unsigned plain FHIR -> linked-unsigned (NEVER verified!)
    const resPlain = await resolveAndVerifyShlink(
      { url: "https://example.org/shl/plain.fhir.jwe", key: keyB64u, flag: "U" },
      { fetchFn: customFetch, innerRawBody: previewBody, wasmBytes, forceWasm: true },
    );
    expect(resPlain.resolvedFiles[0]!.trust.kind).toBe("linked-unsigned");
    expect(resPlain.resolvedFiles[0]!.trust.loud).toBe(false);
    expect(resPlain.resolvedFiles[0]!.trust.label).toMatch(/unsigned/i);
    expect(resPlain.resolvedFiles[0]!.trust.label.toLowerCase()).not.toContain("verified");
    expect(resPlain.verifiedShc2).toBeNull();
    expect(resPlain.primaryBundle?.entry?.[0]?.resource?.birthDate).toBe("1985-04-12");

    // Check 3c: hash-listed application/shc2 inside link -> checked BEFORE decode, revoked is LOUD!
    const resRevokedLinked = await resolveAndVerifyShlink(
      { url: "https://example.org/shl/hash-listed-revoked.jwe", key: keyB64u, flag: "U" },
      { fetchFn: customFetch, jwks, innerRawBody: previewBody, wasmBytes, forceWasm: true },
    );
    expect(resRevokedLinked.resolvedFiles[0]!.trust.kind).toBe("linked-hash-listed-revoked");
    expect(resRevokedLinked.resolvedFiles[0]!.trust.loud).toBe(true);
    expect(resRevokedLinked.resolvedFiles[0]!.trust.label).toContain(DEMO_ISSUER);
    expect(resRevokedLinked.resolvedFiles[0]!.trust.label).toMatch(/revoked/i);
    expect(resRevokedLinked.resolvedFiles[0]!.hashListAuth?.kind).toBe("hash-listed-revoked");
    expect(resRevokedLinked.primaryBundle?.entry?.[0]?.resource?.birthDate).toBe("1992-11-08");

    // Check 3d: Multi-file manifest returning 2 application/shc2 files!
    const resManifest = await resolveAndVerifyShlink(
      { url: "https://example.org/shl/manifest", key: keyB64u },
      { fetchFn: customFetch, jwks, innerRawBody: previewBody, wasmBytes, forceWasm: true },
    );
    expect(resManifest.resolvedFiles.length).toBe(2);
    expect(resManifest.activeIndex).toBe(0);
    expect(resManifest.bundles.length).toBe(2);
    expect(resManifest.resolvedFiles[0]!.trust.kind).toBe("linked-signed-bound");
    expect(resManifest.resolvedFiles[0]!.bundle?.entry?.[0]?.resource?.birthDate).toBe("1985-04-12");
    expect(resManifest.resolvedFiles[1]!.trust.kind).toBe("linked-signed-bound");
    expect(resManifest.resolvedFiles[1]!.bundle?.entry?.[0]?.resource?.birthDate).toBe("1992-11-08");
  }, 30_000);

  test("Finding #7: demoFetch local browser demo SHL fallback (shc2-demo-shl:local-*) + localDemoShl tracking", async () => {
    const prevLocation = (globalThis as any).location;
    const prevStorage = (globalThis as any).localStorage;
    const store = new Map<string, string>();
    const mockStorage = {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => { store.set(k, v); },
      removeItem: (k: string) => { store.delete(k); },
    };

    try {
      (globalThis as any).location = {
        href: "https://lab.smarthealth.cards/view/",
        origin: "https://lab.smarthealth.cards",
      };
      (globalThis as any).localStorage = mockStorage;

      const shlKey = new Uint8Array(32).fill(0x55);
      const sampleBundle = {
        resourceType: "Bundle" as const,
        type: "collection",
        entry: [{ fullUrl: "resource:0", resource: { resourceType: "Patient", birthDate: "2001-02-03" } }],
      };
      const jwe = await encryptShlJwe(new TextEncoder().encode(JSON.stringify(sampleBundle)), shlKey, "application/fhir+json");

      // 1. JSON { jwe, expiresAt } in future -> 200 with X-SHC2-Demo-SHL: localStorage
      store.set("shc2-demo-shl:local-a1b2c3d4", JSON.stringify({ jwe, expiresAt: Date.now() + 60_000 }));
      // 2. Expired entry -> ignored (remains 404)
      store.set("shc2-demo-shl:local-expired1", JSON.stringify({ jwe, expiresAt: Date.now() - 10_000 }));
      // 3. Raw JWE string -> also accepted
      store.set("shc2-demo-shl:local-raw12345", jwe);

      const notFoundBase = (async () => new Response("Not Found", { status: 404 })) as unknown as typeof fetch;
      const wrappedFetch = createDemoFetch(notFoundBase);

      const okRes = await wrappedFetch("https://lab.smarthealth.cards/demo-shl/local-a1b2c3d4.jwe?recipient=test");
      expect(okRes.status).toBe(200);
      expect(okRes.headers.get("X-SHC2-Demo-SHL")).toBe("localStorage");
      expect(await okRes.text()).toBe(jwe);

      const expRes = await wrappedFetch("https://lab.smarthealth.cards/demo-shl/local-expired1.jwe");
      expect(expRes.status).toBe(404);

      const rawRes = await wrappedFetch("https://lab.smarthealth.cards/demo-shl/local-raw12345.jwe");
      expect(rawRes.status).toBe(200);
      expect(rawRes.headers.get("X-SHC2-Demo-SHL")).toBe("localStorage");

      // External origin must NEVER read localStorage
      const extRes = await wrappedFetch("https://external.example/demo-shl/local-a1b2c3d4.jwe");
      expect(extRes.status).toBe(404);

      // End-to-end via resolveAndVerifyShlink tracks localDemoShl: true
      const resolved = await resolveAndVerifyShlink(
        { url: "https://lab.smarthealth.cards/demo-shl/local-a1b2c3d4.jwe", key: b64uEncode(shlKey), flag: "U" },
        { fetchFn: wrappedFetch },
      );
      expect(resolved.localDemoShl).toBe(true);
      expect(resolved.primaryBundle?.entry?.[0]?.resource?.birthDate).toBe("2001-02-03");
    } finally {
      if (prevLocation === undefined) delete (globalThis as any).location;
      else (globalThis as any).location = prevLocation;
      if (prevStorage === undefined) delete (globalThis as any).localStorage;
      else (globalThis as any).localStorage = prevStorage;
    }
  });
});

describe("Registered fhir-generic offline showcase cards", () => {
  test("exports all 6 fhir-generic examples with valid QR budgets", () => {
    expect(GENERIC_CARDS.map((c) => c.name)).toEqual([
      "childhood-immunizations-2020",
      "immunization-4doses",
      "lab-bmp-cbc",
      "r5-medication-summary",
      "ips-with-urls",
      "shlink-only",
    ]);
    for (const c of GENERIC_CARDS) {
      expect(c.cardBytes).toBeGreaterThan(50);
      expect(c.qrL).not.toBeNull();
    }
  });

  for (const sample of GENERIC_CARDS) {
    test(`${sample.name}: verifies auth (${sample.authMode}), decodes via fhir-generic and renders via canRender(bundle)`, async () => {
      const source = { kind: "shc2" as const, digits: sample.card };
      const fetchFn = await makeSharedDemoFetch();
      const wasmBytes = await sharedWasmPromise;
      const rec = await loadRecord(source, { fetchFn, wasmBytes });

      if (sample.authMode === "es384") {
        expect(rec.auth.kind).toBe("signed-ok");
        if (rec.auth.kind === "signed-ok") {
          expect(rec.auth.algName).toBe("ES384");
          expect(rec.auth.issuer).toBe(DEMO_ISSUER);
        }
      } else if (sample.authMode === "hash-listed") {
        expect(rec.auth.kind).toBe("hash-listed-ok");
        if (rec.auth.kind === "hash-listed-ok") {
          expect(rec.auth.issuer).toBe(DEMO_ISSUER_URL);
        }
      } else {
        expect(rec.auth.kind).toBe("unsigned");
      }

      expect(rec.card).not.toBeNull();
      expect(rec.card!.codecId).toBe(FHIR_GENERIC_CODEC_ID);
      expect(rec.card!.codecName).toBe("fhir-generic");
      expect(rec.card!.codecInfo?.abi).toBe("0.2");
      expect(rec.card!.codecInfo?.fhirVersion).toBe("any");

      if (sample.name === "shlink-only") {
        expect(rec.bundle).toBeNull();
        expect(rec.card!.shlinkOnly).toBe(true);
        expect(rec.shlink).toBeDefined();
        expect(rec.shlink!.url).toMatch(/^https:\/\//);
        return;
      }

      expect(rec.bundle?.resourceType).toBe("Bundle");
      expect(Array.isArray(rec.bundle.entry)).toBe(true);
      expect(rec.bundle.entry.length).toBeGreaterThan(0);

      const matches = resolvePlugins(rec.bundle);
      if (sample.name === "ips-with-urls") {
        expect(matches[0]!.id).toBe("ips-summary");
        expect(matches[0]!.isGeneric).toBe(false);
      } else {
        expect(matches[0]!.id).toBe("generic-fhir");
        expect(matches[0]!.isGeneric).toBe(true);
      }

      const view = matches[0]!.renderer({
        source,
        bundle: rec.bundle,
        text: rec.text,
        codecId: 1,
        codecName: "fhir-generic",
        codecSha256: rec.card!.codecSha256,
        label: `Card of ${rec.card!.cardBytes} bytes, decoded on this device by registered codec fhir-generic (id ${FHIR_GENERIC_CODEC_ID})`,
        hasCard: true,
        cardBytes: rec.card!.cardBytes,
        bundleBytes: rec.card!.bundleBytes,
        qrVersion: sample.qrL,
      });
      expect(view.html).toContain('<header class="top">');
      expect(view.html).toContain("</header>");
    });
  }
});

describe("Browser XSS, DOM/URL hardening & live chart regression tests", () => {
  const XSS_IMG = '"><img src=x onerror=alert(1)>';
  const XSS_SVG = '"><svg onload=alert(1)>';
  const XSS_SQ = "' onclick='alert(1)";
  const JS_URL = "javascript:alert(1)";

  function assertNoXss(html: string, opts?: { allowSafeChartSvg?: boolean }) {
    expect(html).not.toMatch(/<img\b/i);
    expect(html).not.toMatch(/<script\b/i);
    expect(html).not.toMatch(/href\s*=\s*["']\s*javascript:/i);
    expect(html).not.toMatch(/href\s*=\s*["']\s*data:/i);
    if (!opts?.allowSafeChartSvg) {
      expect(html).not.toMatch(/<svg\b/i);
    }
    // Parse every HTML/SVG tag and strip quoted attribute values so inert escaped text
    // inside title="..." / aria-label="..." does not mask or false-positive on real attributes.
    for (const m of html.matchAll(/<([a-zA-Z][a-zA-Z0-9:-]*)(\s[^>]*)?>/g)) {
      const tagName = m[1]!.toLowerCase();
      const rawAttrs = m[2] ?? "";
      expect(tagName).not.toBe("img");
      expect(tagName).not.toBe("script");
      if (!opts?.allowSafeChartSvg) {
        expect(tagName).not.toBe("svg");
      }
      // Remove properly quoted attribute values to inspect only attribute names / unquoted tokens
      const attrSkeleton = rawAttrs.replace(/"[^"]*"|'[^']*'/g, '""');
      expect(attrSkeleton).not.toMatch(/\bon[a-z]+\s*=/i);
    }
  }

  test("esc() escapes single quotes as &#39; alongside &, <, >, and double quotes", () => {
    expect(esc(`a'b"c<d>&`)).toBe("a&#39;b&quot;c&lt;d&gt;&amp;");
  });

  test("renderGenericBundle escapes untrusted resourceType (aria-label C1), Patient.name, Observation.code.text, Bundle.link.url, and metadata", () => {
    const bundle = {
      resourceType: "Bundle",
      type: `collection${XSS_IMG}`,
      timestamp: `2026-04-01T12:00:00Z${XSS_SVG}`,
      link: [{ relation: "self", url: JS_URL }],
      entry: [
        {
          resource: {
            resourceType: `Patient${XSS_IMG}`,
            id: `pat-${XSS_SQ}`,
            name: [{ text: `Alice ${XSS_SVG} ${XSS_SQ}` }],
            birthDate: `1990-01-01${XSS_IMG}`,
            gender: `female${XSS_SVG}`,
          },
        },
        {
          resource: {
            resourceType: `Observation${XSS_SVG}`,
            id: `obs-${XSS_IMG}`,
            code: { text: `Lab ${XSS_IMG} ${JS_URL}` },
            effectiveDateTime: `2026-04-01${XSS_SQ}`,
            valueString: `${XSS_SVG} ${XSS_IMG}`,
          },
        },
      ],
    };
    const text = JSON.stringify(bundle);
    const view = renderGenericBundle({
      source: { kind: "json", text },
      bundle,
      text,
      codecName: `evil-codec${XSS_IMG}`,
      label: `label ${XSS_SVG} ${XSS_SQ}`,
      hasCard: false,
      bundleBytes: text.length,
      qrVersion: null,
    });

    assertNoXss(view.html, { allowSafeChartSvg: false });
    // Verify C1 aria-label attribute is properly escaped instead of breaking out of the attribute
    expect(view.html).toContain('aria-label="Resource type breakdown: ');
    expect(view.html).toContain("&quot;&gt;&lt;img src=x onerror=alert(1)&gt;");
    expect(view.html).toContain("&#39;");
  });

  test("pgx-cpic plugin escapes XSS payloads and rejects unsafe/userinfo guideline URLs via URL parser", () => {
    const bundle = {
      resourceType: "Bundle",
      type: "collection",
      link: [{ relation: "self", url: JS_URL }],
      entry: [
        {
          resource: {
            resourceType: "Patient",
            id: "p1",
            name: [{ text: `Jane ${XSS_IMG}` }],
            birthDate: `1985-01-01${XSS_SVG}`,
          },
        },
        {
          resource: {
            resourceType: "Organization",
            id: "o1",
            name: `Genomics Lab ${XSS_SVG} ${XSS_SQ}`,
          },
        },
        {
          resource: {
            resourceType: "DiagnosticReport",
            id: "dr1",
            meta: { profile: ["http://hl7.org/fhir/uv/genomics-reporting/StructureDefinition/genomics-report"] },
            code: { text: `PGx Report ${XSS_IMG}` },
            conclusion: `Summary ${XSS_SVG}`,
          },
        },
        {
          resource: {
            resourceType: "Observation",
            id: "geno-1",
            code: { coding: [{ system: "http://loinc.org", code: "84413-4" }], text: `Genotype ${XSS_IMG}` },
            valueCodeableConcept: { text: `*2/*2 ${XSS_SVG}` },
            component: [
              {
                code: { coding: [{ system: "http://loinc.org", code: "48018-6" }] },
                valueCodeableConcept: { text: `CYP2C19${XSS_IMG}` },
              },
            ],
          },
        },
        {
          resource: {
            resourceType: "DetectedIssue",
            id: "di-js",
            severity: "high",
            detail: `Avoid clopidogrel ${XSS_IMG}. Recommendation: Use prasugrel ${XSS_SVG}`,
            reference: JS_URL,
            implicated: [{ display: `Clopidogrel ${XSS_IMG}` }],
          },
        },
        {
          resource: {
            resourceType: "DetectedIssue",
            id: "di-userinfo",
            severity: "moderate",
            detail: "Userinfo link must be dropped",
            reference: "https://user:pass@cpicpgx.org/guidelines/clopidogrel",
            implicated: [{ display: "Voriconazole" }],
          },
        },
        {
          resource: {
            resourceType: "DetectedIssue",
            id: "di-safe-http",
            severity: "low",
            detail: "Safe HTTP and HTTPS guideline links remain clickable",
            reference: "https://cpicpgx.org/guidelines/guideline-for-clopidogrel/",
            implicated: [{ display: "Omeprazole" }],
          },
        },
      ],
    };
    const text = JSON.stringify(bundle);
    const view = renderPgxCpic({
      source: { kind: "json", text },
      bundle,
      text,
      label: `pgx ${XSS_SVG}`,
      hasCard: false,
      bundleBytes: text.length,
      qrVersion: null,
    });

    assertNoXss(view.html, { allowSafeChartSvg: false });
    expect(view.html).not.toContain("user:pass@cpicpgx.org");
    expect(view.html).toContain('href="https://cpicpgx.org/guidelines/guideline-for-clopidogrel/"');
  });

  test("insurance-card plugin escapes XSS payloads and requires https: without userinfo for portal links", () => {
    const bundle = {
      resourceType: "Bundle",
      type: "collection",
      link: [{ relation: "self", url: JS_URL }],
      entry: [
        {
          resource: {
            resourceType: "Patient",
            id: "p1",
            name: [{ text: `Pat ${XSS_IMG} ${XSS_SQ}` }],
            identifier: [{ value: `MEM-${XSS_SVG}` }],
          },
        },
        {
          resource: {
            resourceType: "Organization",
            id: "org1",
            name: `Acme Health ${XSS_IMG}`,
            telecom: [
              { system: "url", value: JS_URL },
              { system: "url", value: "http://insecure.payer.example/portal" },
              { system: "url", value: "https://user:secret@payer.example/portal" },
              { system: "url", value: "https://portal.payer.example/members" },
              { system: "phone", value: `800-555-0100${XSS_IMG}` },
            ],
            address: [{ text: `123 Main St ${XSS_SVG}` }],
          },
        },
        {
          resource: {
            resourceType: "Coverage",
            id: "cov1",
            status: "active",
            type: { text: `PPO ${XSS_SVG}` },
            subscriberId: `SUB-${XSS_IMG}`,
            class: [
              { type: { coding: [{ code: "plan" }] }, value: `Gold Plan ${XSS_IMG}` },
              { type: { coding: [{ code: "group" }] }, value: `GRP-${XSS_SVG}` },
            ],
            costToBeneficiary: [
              {
                type: { text: `Deductible ${XSS_IMG}` },
                valueMoney: { value: 1500, currency: "USD" },
              },
            ],
          },
        },
      ],
    };
    const text = JSON.stringify(bundle);
    const view = insuranceCardPlugin.render({
      source: { kind: "json", text },
      bundle,
      text,
      label: `ins ${XSS_IMG}`,
      hasCard: false,
      bundleBytes: text.length,
      qrVersion: null,
    });

    assertNoXss(view.html, { allowSafeChartSvg: true });
    // http:// and userinfo https:// URLs must NOT be turned into clickable <a href=...> links
    expect(view.html).not.toContain('href="http://insecure.payer.example/portal"');
    expect(view.html).not.toContain('href="https://user:secret@payer.example/portal"');
    // Valid https:// URL without userinfo IS rendered as a link
    expect(view.html).toContain('href="https://portal.payer.example/members"');
  });

  test("additional clinical plugins (ips-summary, vision-rx, ecg-strip, cgm-agp, dental-chart, bp-smbp, cied-implant, adi-polst, eye-exam, oncology-mcode, growth-chart, genetic-pedigree) neutralize XSS payloads", () => {
    const xssPatient = {
      resourceType: "Patient",
      id: "p1",
      name: [{ text: `Patient ${XSS_IMG} ${XSS_SVG} ${XSS_SQ}` }],
      birthDate: "1990-01-01",
      gender: "female",
    };
    const makeCtx = (bundle: any) => {
      const text = JSON.stringify(bundle);
      return {
        source: { kind: "json" as const, text },
        bundle,
        text,
        label: `test ${XSS_IMG}`,
        hasCard: false,
        bundleBytes: text.length,
        qrVersion: null,
      };
    };

    const cases: { name: string; allowSafeChartSvg: boolean; render: () => { html: string } }[] = [
      {
        name: "ips-summary",
        allowSafeChartSvg: false,
        render: () =>
          renderIpsSummary(
            makeCtx({
              resourceType: "Bundle",
              type: "document",
              link: [{ relation: "self", url: JS_URL }],
              entry: [
                { resource: { resourceType: "Composition", title: `IPS ${XSS_IMG}`, type: { coding: [{ system: "http://loinc.org", code: "60591-5" }] } } },
                { resource: xssPatient },
                { resource: { resourceType: "AllergyIntolerance", code: { text: `Penicillin ${XSS_SVG}` } } },
                { resource: { resourceType: "Observation", code: { text: `Obs ${XSS_IMG}` }, valueString: XSS_SVG } },
              ],
            }),
          ),
      },
      {
        name: "vision-rx",
        allowSafeChartSvg: true,
        render: () =>
          renderVisionRx(
            makeCtx({
              resourceType: "Bundle",
              type: "collection",
              entry: [
                { resource: xssPatient },
                {
                  resource: {
                    resourceType: "VisionPrescription",
                    status: "active",
                    dateWritten: "2026-03-01",
                    lensSpecification: [
                      { product: { coding: [{ code: "lens" }], text: `Lens ${XSS_IMG}` }, eye: "right", sphere: -2.0, note: [{ text: XSS_SVG }] },
                    ],
                  },
                },
              ],
            }),
          ),
      },
      {
        name: "ecg-strip",
        allowSafeChartSvg: true,
        render: () =>
          renderEcgStrip(
            makeCtx({
              resourceType: "Bundle",
              type: "collection",
              entry: [
                { resource: xssPatient },
                {
                  resource: {
                    resourceType: "Observation",
                    code: { text: `Lead II ${XSS_IMG}` },
                    valueSampledData: { origin: { value: 0, unit: "uV" }, period: 4, factor: 1, dimensions: 1, data: "0 10 20 10 0" },
                  },
                },
              ],
            }),
          ),
      },
      {
        name: "cgm-agp",
        allowSafeChartSvg: true,
        render: () =>
          renderCgmAgp(
            makeCtx({
              resourceType: "Bundle",
              type: "collection",
              entry: [
                { resource: xssPatient },
                {
                  resource: {
                    resourceType: "Observation",
                    code: { coding: [{ system: "http://loinc.org", code: "99504-3" }], text: `CGM ${XSS_IMG}` },
                    valueQuantity: { value: 118, unit: "mg/dL" },
                  },
                },
              ],
            }),
          ),
      },
      {
        name: "dental-chart",
        allowSafeChartSvg: true,
        render: () =>
          renderDentalChart(
            makeCtx({
              resourceType: "Bundle",
              type: "collection",
              entry: [
                { resource: xssPatient },
                {
                  resource: {
                    resourceType: "Observation",
                    code: { coding: [{ system: "https://lab.smarthealth.cards/CodeSystem/dental-chart", code: "tooth-status" }], text: `Tooth ${XSS_IMG}` },
                    bodySite: { coding: [{ system: "http://example.org/CodeSystem/ada-universal-tooth-designation", code: "14" }] },
                    valueString: XSS_SVG,
                  },
                },
              ],
            }),
          ),
      },
      {
        name: "bp-smbp",
        allowSafeChartSvg: true,
        render: () =>
          bpSmbpPlugin.render(
            makeCtx({
              resourceType: "Bundle",
              type: "collection",
              entry: [
                { resource: xssPatient },
                {
                  resource: {
                    resourceType: "Observation",
                    effectiveDateTime: "2026-04-01T08:00:00Z",
                    code: { coding: [{ system: "http://loinc.org", code: "85354-9" }], text: `BP ${XSS_IMG}` },
                    component: [
                      { code: { coding: [{ system: "http://loinc.org", code: "8480-6" }] }, valueQuantity: { value: 120, unit: "mmHg" } },
                      { code: { coding: [{ system: "http://loinc.org", code: "8462-4" }] }, valueQuantity: { value: 78, unit: "mmHg" } },
                    ],
                  },
                },
              ],
            }),
          ),
      },
      {
        name: "cied-implant",
        allowSafeChartSvg: true,
        render: () =>
          ciedImplantPlugin.render(
            makeCtx({
              resourceType: "Bundle",
              type: "collection",
              entry: [
                { resource: xssPatient },
                { resource: { resourceType: "Device", manufacturer: `Med ${XSS_IMG}`, modelNumber: XSS_SVG, type: { coding: [{ system: "http://snomed.info/sct", code: "14106009" }] } } },
                { resource: { resourceType: "Observation", code: { coding: [{ system: "http://loinc.org", code: "75529-8" }], text: XSS_IMG }, valueString: XSS_SVG } },
              ],
            }),
          ),
      },
      {
        name: "adi-polst",
        allowSafeChartSvg: false,
        render: () =>
          adiPolstPlugin.render(
            makeCtx({
              resourceType: "Bundle",
              type: "document",
              entry: [
                { resource: { resourceType: "Composition", title: `POLST ${XSS_IMG}`, type: { coding: [{ system: "http://loinc.org", code: "100821-8" }] } } },
                { resource: xssPatient },
                { resource: { resourceType: "Observation", code: { text: `CPR ${XSS_SVG}` }, valueString: XSS_IMG } },
              ],
            }),
          ),
      },
      {
        name: "eye-exam",
        allowSafeChartSvg: true,
        render: () =>
          eyeExamPlugin.render(
            makeCtx({
              resourceType: "Bundle",
              type: "collection",
              entry: [
                { resource: xssPatient },
                { resource: { resourceType: "Observation", code: { coding: [{ system: "http://loinc.org", code: "79892-6" }], text: `IOP ${XSS_IMG}` }, valueQuantity: { value: 15, unit: "mmHg" } } },
              ],
            }),
          ),
      },
      {
        name: "oncology-mcode",
        allowSafeChartSvg: true,
        render: () =>
          oncologyMcodePlugin.render(
            makeCtx({
              resourceType: "Bundle",
              type: "collection",
              entry: [
                { resource: xssPatient },
                { resource: { resourceType: "Condition", code: { text: `Tumor ${XSS_IMG}` } } },
                { resource: { resourceType: "Observation", code: { coding: [{ system: "http://loinc.org", code: "21908-9" }], text: `Stage ${XSS_SVG}` }, valueCodeableConcept: { text: `Stage II ${XSS_IMG}` } } },
              ],
            }),
          ),
      },
      {
        name: "growth-chart",
        allowSafeChartSvg: true,
        render: () =>
          growthChartPlugin.render(
            makeCtx({
              resourceType: "Bundle",
              type: "collection",
              entry: [
                { resource: xssPatient },
                { resource: { resourceType: "Observation", effectiveDateTime: "2025-01-15", code: { coding: [{ system: "http://loinc.org", code: "29463-7" }], text: `Weight ${XSS_IMG}` }, valueQuantity: { value: 12.5, unit: "kg" } } },
              ],
            }),
          ),
      },
      {
        name: "genetic-pedigree",
        allowSafeChartSvg: true,
        render: () =>
          geneticPedigreePlugin.render(
            makeCtx({
              resourceType: "Bundle",
              type: "collection",
              entry: [
                { resource: xssPatient },
                {
                  resource: {
                    resourceType: "FamilyMemberHistory",
                    status: "completed",
                    name: `Mother ${XSS_IMG}`,
                    relationship: { text: `Mother ${XSS_SVG}` },
                    condition: [{ code: { text: `BRCA1 ${XSS_IMG}` } }],
                  },
                },
              ],
            }),
          ),
      },
    ];

    for (const tc of cases) {
      const { html } = tc.render();
      assertNoXss(html, { allowSafeChartSvg: tc.allowSafeChartSvg });
    }
  });

  test("renderRecord: custom numeric quantities series in otherSection renders real bar heights in weeklyBarsSvg and escapes XSS", () => {
    const bundle = {
      resourceType: "Bundle",
      type: "collection",
      entry: [
        {
          resource: {
            resourceType: "Patient",
            id: "p1",
            name: [{ given: ["Anne"], family: `O'Malley ${XSS_IMG}` }],
          },
        },
        {
          resource: {
            resourceType: "Observation",
            id: "q1",
            status: "final",
            effectiveDateTime: "2026-01-01",
            code: { coding: [{ system: "https://example.org/custom", code: "steps", display: `Daily Steps ${XSS_IMG}` }] },
            valueQuantity: { value: 2000, unit: "steps" },
          },
        },
        {
          resource: {
            resourceType: "Observation",
            id: "q2",
            status: "final",
            effectiveDateTime: "2026-01-08",
            code: { coding: [{ system: "https://example.org/custom", code: "steps", display: `Daily Steps ${XSS_IMG}` }] },
            valueQuantity: { value: 6000, unit: "steps" },
          },
        },
        {
          resource: {
            resourceType: "Observation",
            id: "q3",
            status: "final",
            effectiveDateTime: "2026-01-15",
            code: { coding: [{ system: "https://example.org/custom", code: "steps", display: `Daily Steps ${XSS_IMG}` }] },
            valueQuantity: { value: 10000, unit: "steps" },
          },
        },
      ],
    };

    const vm = transformBundle(bundle);
    const a = analyse(vm);
    const { html, charts } = renderRecord(vm, a, `custom ${XSS_SVG}`);

    assertNoXss(html, { allowSafeChartSvg: true });
    expect(html).toContain("O&#39;Malley");

    const dayHtml = dayBody(vm, a, rowsFor(vm, a), 0);
    assertNoXss(dayHtml, { allowSafeChartSvg: false });

    const otherChart = charts.find((c) => c.id === "other-q");
    expect(otherChart).toBeDefined();
    const svg = otherChart!.draw(600, 16);
    assertNoXss(svg, { allowSafeChartSvg: true });

    // Extract bar heights from weeklyBarsSvg <rect ... height="..." fill="#5b7088" .../>
    const heights = [...svg.matchAll(/height="([^"]+)" fill="#5b7088"/g)].map((m) => Number(m[1]));
    expect(heights.length).toBe(3);
    expect(heights.every((h) => Number.isFinite(h) && h > 0)).toBe(true);
    // Monotonically increasing for 2000 < 6000 < 10000 (previously all were silently null/empty!)
    expect(heights[0]!).toBeLessThan(heights[1]!);
    expect(heights[1]!).toBeLessThan(heights[2]!);
  });
});

describe("Unified ViewerPlugin contract, shared helpers & head CSS mounting", () => {
  test("ALL_DOMAIN_PLUGINS exports all 14 unified plugins with id, label, canRender, render, and scoped css", () => {
    expect(ALL_DOMAIN_PLUGINS.length).toBe(14);
    const ids = new Set<string>();
    for (const p of ALL_DOMAIN_PLUGINS) {
      expect(typeof p.id).toBe("string");
      expect(p.id.length).toBeGreaterThan(0);
      expect(ids.has(p.id)).toBe(false);
      ids.add(p.id);
      expect(typeof p.label).toBe("string");
      expect(typeof p.canRender).toBe("function");
      expect(typeof p.render).toBe("function");
      expect(typeof p.css).toBe("string");
      expect(p.css!.trim().length).toBeGreaterThan(20);
      expect(p.css).not.toContain("<style");
      expect(p.css).not.toContain("</style>");
    }
    // Verify the 6 newly unified plugins are all present alongside the existing 8
    for (const p of [ipsSummaryPlugin, visionRxPlugin, ecgStripPlugin, cgmAgpPlugin, pgxCpicPlugin, dentalChartPlugin]) {
      expect(ALL_DOMAIN_PLUGINS).toContain(p);
    }
  });

  test("shared FHIR plugin helpers handle escaping, extraction, codings, profiles, labels, and dates cleanly", () => {
    expect(sharedEsc(`<a title="x" data-k='y'>&`)).toBe("&lt;a title=&quot;x&quot; data-k=&#39;y&#39;&gt;&amp;");

    const bundle = {
      resourceType: "Bundle",
      meta: { profile: ["http://hl7.org/fhir/uv/ips/StructureDefinition/Bundle-uv-ips", 42] },
      entry: [
        { resource: { resourceType: "Patient", id: "p1" } },
        { resource: null },
        { resource: { resourceType: "Observation", id: "o1" } },
      ],
    };
    expect(bundleResources(bundle).length).toBe(2);
    expect(bundleResources(bundle, "Observation").map((r) => r.id)).toEqual(["o1"]);
    expect(bundleResources(null)).toEqual([]);
    expect(profilesOf(bundle)).toEqual(["http://hl7.org/fhir/uv/ips/StructureDefinition/Bundle-uv-ips"]);

    const cc = {
      coding: [{ system: "http://loinc.org", code: "60591-5", display: "Patient summary Document" }],
    };
    expect(codingsOf(cc)).toEqual([{ system: "http://loinc.org", code: "60591-5", display: "Patient summary Document" }]);
    expect(hasCode(cc, "60591-5")).toBe(true);
    expect(hasCode(cc, "60591-5", "loinc.org")).toBe(true);
    expect(hasCode(cc, "60591-5", "snomed.info")).toBe(false);
    expect(ccLabel(cc)).toBe("Patient summary Document");
    expect(ccLabel({ text: "Custom Label", coding: cc.coding })).toBe("Custom Label");
    expect(ccLabel(null, "None")).toBe("None");

    expect(sharedFmtDate("2026-04-07")).toBe("Apr 7, 2026");
    expect(sharedFmtDate("2026-12-06T17:22:28Z")).toBe("Dec 6, 2026");
    expect(sharedFmtDate(undefined)).toBe("");
    expect(sharedFmtDate(undefined, "Not recorded")).toBe("Not recorded");
  });

  test("mountPluginCss & pluginCssFor preserve SSR inline style and mount once into document.head when DOM exists", () => {
    // 1. SSR / Bun test mode (document is undefined): pluginCssFor returns inline <style data-plugin-id="...">
    expect(typeof (globalThis as any).document).toBe("undefined");
    expect(mountPluginCss(visionRxPlugin)).toBe(false);
    const ssrTag = pluginCssFor(visionRxPlugin);
    expect(ssrTag).toContain('<style data-plugin-id="vision-rx">');
    expect(ssrTag).toContain(".vrx-protractor-grid");

    // 2. Simulated browser DOM: mounts once into document.head and omits <style> from rendered HTML
    const headChildren: Array<{ attrs: Record<string, string>; textContent: string | null }> = [];
    const fakeDocument = {
      head: {
        querySelector(sel: string) {
          const m = /^style\[data-plugin-id="([^"]+)"\]$/.exec(sel);
          if (!m) return null;
          return headChildren.find((el) => el.attrs["data-plugin-id"] === m[1]) ?? null;
        },
        appendChild(el: { attrs: Record<string, string>; textContent: string | null }) {
          headChildren.push(el);
          return el;
        },
      },
      createElement(_tag: string) {
        const el = {
          attrs: {} as Record<string, string>,
          textContent: "" as string | null,
          setAttribute(k: string, v: string) {
            this.attrs[k] = v;
          },
        };
        return el;
      },
    };

    const prevDoc = (globalThis as any).document;
    (globalThis as any).document = fakeDocument;
    try {
      const rxBundle = {
        resourceType: "Bundle",
        type: "collection",
        entry: [{ resource: { resourceType: "VisionPrescription", status: "active", lensSpecification: [] } }],
      };
      const matches = resolvePlugins(rxBundle);
      expect(matches[0]!.id).toBe("vision-rx");

      const ctx = {
        source: { kind: "json" as const, text: "{}" },
        bundle: rxBundle,
        text: "{}",
        label: "DOM mount test",
        hasCard: false,
        bundleBytes: 2,
        qrVersion: null,
      };
      const first = matches[0]!.renderer(ctx);
      const second = matches[0]!.renderer(ctx);

      expect(headChildren.length).toBe(1);
      expect(headChildren[0]!.attrs["data-plugin-id"]).toBe("vision-rx");
      expect(headChildren[0]!.textContent).toContain(".vrx-protractor-grid");
      expect(first.html).not.toContain("<style");
      expect(second.html).not.toContain("<style");
    } finally {
      if (prevDoc === undefined) delete (globalThis as any).document;
      else (globalThis as any).document = prevDoc;
    }
  });

  test("ips-summary renders IPS 2.0.1 closed-profile features (MedicationRequest, component BP, comparator, referenceRange, valueDateTime, allergy verification/type, condition recorded/abatement, emptyReason) with XSS escaping", () => {
    const bundle = {
      resourceType: "Bundle",
      type: "document",
      meta: { profile: ["https://lab.smarthealth.cards/StructureDefinition/shc2-ips-bundle"] },
      timestamp: "2026-04-07T00:00:00Z",
      entry: [
        {
          fullUrl: "urn:uuid:comp-1",
          resource: {
            resourceType: "Composition",
            status: "final",
            type: { coding: [{ system: "http://loinc.org", code: "60591-5", display: "Patient summary Document" }] },
            subject: { reference: "urn:uuid:pat-1" },
            date: "2026-04-07",
            author: [{ reference: "urn:uuid:org-1" }],
            title: "International Patient Summary",
            section: [
              {
                title: "Allergies",
                code: { coding: [{ system: "http://loinc.org", code: "48765-2" }] },
                entry: [{ reference: "urn:uuid:alg-1" }, { reference: "urn:uuid:alg-2" }],
              },
              {
                title: "Medications",
                code: { coding: [{ system: "http://loinc.org", code: "10160-0" }] },
                entry: [{ reference: "urn:uuid:mreq-1" }],
              },
              {
                title: "Problems",
                code: { coding: [{ system: "http://loinc.org", code: "11450-4" }] },
                entry: [{ reference: "urn:uuid:cond-1" }],
              },
            ],
          },
        },
        {
          fullUrl: "urn:uuid:pat-1",
          resource: {
            resourceType: "Patient",
            name: [{ family: "Chen", given: ["Maya"] }],
            gender: "female",
            birthDate: "1990-05-12",
          },
        },
        {
          fullUrl: "urn:uuid:org-1",
          resource: { resourceType: "Organization", name: "Metro Health", address: [{ country: "US" }] },
        },
        {
          fullUrl: "urn:uuid:alg-1",
          resource: {
            resourceType: "AllergyIntolerance",
            type: "intolerance",
            category: ["food"],
            criticality: "low",
            clinicalStatus: { coding: [{ system: "http://terminology.hl7.org/CodeSystem/allergyintolerance-clinical", code: "active" }] },
            verificationStatus: { coding: [{ system: "http://terminology.hl7.org/CodeSystem/allergyintolerance-verification", code: "unconfirmed" }] },
            code: { coding: [{ system: "http://snomed.info/sct", code: "47703008", display: "Lactose" }] },
            patient: { reference: "urn:uuid:pat-1" },
          },
        },
        {
          fullUrl: "urn:uuid:alg-2",
          resource: {
            resourceType: "AllergyIntolerance",
            type: "allergy",
            category: ["medication"],
            criticality: "high",
            verificationStatus: { coding: [{ system: "http://terminology.hl7.org/CodeSystem/allergyintolerance-verification", code: "refuted" }] },
            code: { coding: [{ system: "http://snomed.info/sct", code: "764146007", display: "Penicillin" }] },
            patient: { reference: "urn:uuid:pat-1" },
          },
        },
        {
          fullUrl: "urn:uuid:med-1",
          resource: {
            resourceType: "Medication",
            code: { coding: [{ system: "http://www.nlm.nih.gov/research/umls/rxnorm", code: "197361", display: "Amlodipine 5 MG Oral Tablet" }] },
            form: { coding: [{ system: "http://snomed.info/sct", code: "385055001", display: "Tablet" }] },
          },
        },
        {
          fullUrl: "urn:uuid:mreq-1",
          resource: {
            resourceType: "MedicationRequest",
            status: "active",
            intent: "order",
            medicationReference: { reference: "urn:uuid:med-1" },
            subject: { reference: "urn:uuid:pat-1" },
            authoredOn: "2026-03-01",
            dosageInstruction: [
              {
                text: "Take 1 tablet <script>alert(1)</script> for chest pain",
                asNeededBoolean: true,
                doseAndRate: [{ doseQuantity: { value: 5, unit: "mg" } }],
              },
            ],
          },
        },
        {
          fullUrl: "urn:uuid:cond-1",
          resource: {
            resourceType: "Condition",
            clinicalStatus: { coding: [{ system: "http://terminology.hl7.org/CodeSystem/condition-clinical", code: "resolved" }] },
            verificationStatus: { coding: [{ system: "http://terminology.hl7.org/CodeSystem/condition-verification", code: "confirmed" }] },
            code: { coding: [{ system: "http://snomed.info/sct", code: "38341003", display: "Hypertension" }] },
            subject: { reference: "urn:uuid:pat-1" },
            onsetDateTime: "2022-01-10",
            abatementDateTime: "2025-11-01",
            recordedDate: "2022-02-01",
          },
        },
        {
          fullUrl: "urn:uuid:obs-bp",
          resource: {
            resourceType: "Observation",
            status: "final",
            category: [{ coding: [{ system: "http://terminology.hl7.org/CodeSystem/observation-category", code: "vital-signs" }] }],
            code: { coding: [{ system: "http://loinc.org", code: "85354-9", display: "Blood pressure panel" }] },
            subject: { reference: "urn:uuid:pat-1" },
            effectiveDateTime: "2026-04-06",
            component: [
              { code: { coding: [{ system: "http://loinc.org", code: "8480-6", display: "Systolic" }] }, valueQuantity: { value: 122, unit: "mmHg" } },
              { code: { coding: [{ system: "http://loinc.org", code: "8462-4", display: "Diastolic" }] }, valueQuantity: { value: 78, unit: "mmHg" } },
            ],
          },
        },
        {
          fullUrl: "urn:uuid:obs-egfr",
          resource: {
            resourceType: "Observation",
            status: "preliminary",
            category: [{ coding: [{ system: "http://terminology.hl7.org/CodeSystem/observation-category", code: "laboratory" }] }],
            code: { coding: [{ system: "http://loinc.org", code: "98979-8", display: "eGFR" }] },
            subject: { reference: "urn:uuid:pat-1" },
            effectiveDateTime: "2026-04-05",
            valueQuantity: { comparator: ">", value: 60, unit: "mL/min/1.73m2" },
            referenceRange: [{ low: { value: 60, unit: "mL/min/1.73m2" }, text: "Normal >60 <img onerror=alert(2)>" }],
          },
        },
        {
          fullUrl: "urn:uuid:obs-edd",
          resource: {
            resourceType: "Observation",
            status: "final",
            code: { coding: [{ system: "http://loinc.org", code: "11778-8", display: "Delivery date Estimated" }] },
            subject: { reference: "urn:uuid:pat-1" },
            effectiveDateTime: "2026-04-01",
            valueDateTime: "2026-10-15",
          },
        },
      ],
    };

    // Closed-profile shc2-ips-bundle scores 100
    expect(resolvePlugins(bundle)[0]).toMatchObject({ id: "ips-summary", priority: 100 });

    const out = renderIpsSummary({
      source: { kind: "json", text: "{}" },
      bundle,
      text: "{}",
      label: "IPS 2.0.1 test",
      hasCard: false,
      bundleBytes: 1000,
      qrVersion: null,
    });

    // MedicationRequest resolved via top-level Medication + intent/PRN/authoredOn
    expect(out.html).toContain("Amlodipine 5 MG Oral Tablet");
    expect(out.html).toContain("Order");
    expect(out.html).toContain("PRN");
    expect(out.html).toContain("2026-03-01");

    // Blood Pressure component[], comparator Quantity, referenceRange, preliminary badge, valueDateTime
    expect(out.html).toContain("122/78 mmHg");
    expect(out.html).toContain("&gt; 60 mL/min/1.73m2");
    expect(out.html).toContain("ref ≥ 60 mL/min/1.73m2");
    expect(out.html).toContain("Preliminary");
    expect(out.html).toContain("2026-10-15");

    // Allergy verificationStatus & type: refuted Penicillin excluded from top alert banner, shown in table
    const bannerSection = out.html.slice(0, out.html.indexOf('id="ips-allergies"'));
    expect(bannerSection).toContain("Lactose");
    expect(bannerSection).toContain("(unconfirmed)");
    expect(bannerSection).not.toContain("Penicillin");
    expect(out.html).toContain("Intolerance · Food");
    expect(out.html).toContain("Refuted");

    // Condition abatementDateTime & recordedDate
    expect(out.html).toContain("Resolved 2025-11-01");
    expect(out.html).toContain("Recorded 2022-02-01");

    // Track 1A XSS invariants
    expect(out.html).not.toContain("<script>");
    expect(out.html).not.toContain("<img onerror=");
    expect(out.html).not.toContain("onclick=");
    expect(out.html).toContain("&lt;script&gt;alert(1)&lt;/script&gt;");

    // Empty reasons: unavailable allergies renders caution banner (not green "No known allergies")
    const emptyBundle = {
      resourceType: "Bundle",
      type: "document",
      entry: [
        {
          resource: {
            resourceType: "Composition",
            status: "final",
            type: { coding: [{ system: "http://loinc.org", code: "60591-5" }] },
            title: "IPS",
            section: [
              {
                title: "Allergies",
                code: { coding: [{ system: "http://loinc.org", code: "48765-2" }] },
                emptyReason: { coding: [{ system: "http://terminology.hl7.org/CodeSystem/list-empty-reason", code: "unavailable" }] },
              },
              {
                title: "Medications",
                code: { coding: [{ system: "http://loinc.org", code: "10160-0" }] },
                emptyReason: { coding: [{ system: "http://terminology.hl7.org/CodeSystem/list-empty-reason", code: "notasked" }] },
              },
              {
                title: "Problems",
                code: { coding: [{ system: "http://loinc.org", code: "11450-4" }] },
                emptyReason: { coding: [{ system: "http://terminology.hl7.org/CodeSystem/list-empty-reason", code: "nilknown" }] },
              },
            ],
          },
        },
        { resource: { resourceType: "Patient", name: [{ family: "Doe", given: ["Pat"] }] } },
      ],
    };
    const emptyOut = renderIpsSummary({
      source: { kind: "json", text: "{}" },
      bundle: emptyBundle,
      text: "{}",
      label: "Empty IPS",
      hasCard: false,
      bundleBytes: 300,
      qrVersion: null,
    });
    expect(emptyOut.html).toContain('class="ips-allergy-unknown"');
    expect(emptyOut.html).not.toContain('class="ips-allergy-clear"');
    expect(emptyOut.html).toContain("Unavailable — no allergies information available");
    expect(emptyOut.html).toContain("Not Asked — patient not asked about medications");
    expect(emptyOut.html).toContain("No known problems");
  });

  test("renders Consent permit/deny provisions, SUBSETTED banner, Flag alerts, safe Patient.photo, and blocks XSS URIs", () => {
    const bundle = {
      resourceType: "Bundle",
      type: "document",
      meta: {
        tag: [{ system: "http://terminology.hl7.org/CodeSystem/v3-ObservationValue", code: "SUBSETTED", display: "subsetted" }],
      },
      entry: [
        {
          fullUrl: "resource:0",
          resource: {
            resourceType: "Composition",
            status: "final",
            type: { coding: [{ system: "http://loinc.org", code: "60591-5" }] },
            subject: { reference: "resource:1" },
            date: "2026-02-13",
            title: "International Patient Summary",
            section: [],
          },
        },
        {
          fullUrl: "resource:1",
          resource: {
            resourceType: "Patient",
            name: [{ family: "Virtanen", given: ["Mikko"] }],
            photo: [{ contentType: "image/jpeg", data: "/9j/4AAQSkZJRg==" }],
          },
        },
        {
          fullUrl: "resource:2",
          resource: {
            resourceType: "Consent",
            status: "active",
            scope: { coding: [{ system: "http://terminology.hl7.org/CodeSystem/consentscope", code: "adr" }] },
            category: [{ coding: [{ system: "http://loinc.org", code: "64292-6", display: "Release of information consent" }] }],
            patient: { reference: "resource:1" },
            dateTime: "2026-02-13",
            policy: [{ uri: "https://eur-lex.europa.eu/eli/reg/2016/679/oj" }],
            provision: {
              type: "deny",
              purpose: [{ system: "http://terminology.hl7.org/CodeSystem/v3-ActReason", code: "MLTRAINING", display: "machine learning training" }],
            },
          },
        },
        {
          fullUrl: "resource:3",
          resource: {
            resourceType: "Consent",
            status: "active",
            scope: { coding: [{ system: "http://terminology.hl7.org/CodeSystem/consentscope", code: "adr" }] },
            category: [{ coding: [{ system: "http://terminology.hl7.org/CodeSystem/consentcategorycodes", code: "acd", display: "Advance Directive" }] }],
            patient: { reference: "resource:1" },
            policy: [{ uri: "javascript:alert(1)" }],
            provision: {
              type: "permit",
              action: [{ coding: [{ system: "http://terminology.hl7.org/CodeSystem/consentaction", code: "access", display: "Access" }] }],
            },
          },
        },
        {
          fullUrl: "resource:4",
          resource: {
            resourceType: "Flag",
            status: "active",
            code: { text: "Fall risk" },
            subject: { reference: "resource:1" },
          },
        },
      ],
    };
    const out = renderIpsSummary({
      source: { kind: "json", text: "{}" },
      bundle,
      text: "{}",
      label: "Mikko IPS",
      hasCard: false,
      bundleBytes: 1200,
      qrVersion: 25,
    });
    // SUBSETTED notice lives generically in the viewer shell (not per-plugin in ips-summary)
    expect(out.html).not.toContain('class="ips-subset-note"');
    expect(isSubsettedBundle(bundle)).toBe(true);
    const linkedSub = subsettedBannerHtml(bundle, { hasLinkedRecord: true });
    expect(linkedSub).toContain('class="subsetted-banner"');
    expect(linkedSub).toContain('role="status"');
    expect(linkedSub).toContain("SUBSETTED");
    expect(linkedSub).toMatch(/linked record/i);
    const standaloneSub = subsettedBannerHtml(bundle, { hasLinkedRecord: false });
    expect(standaloneSub).toContain('class="subsetted-banner"');
    expect(standaloneSub).toContain("SUBSETTED");
    expect(standaloneSub).not.toMatch(/linked record/i);
    expect(subsettedBannerHtml({ resourceType: "Bundle", type: "collection", entry: [] })).toBe("");
    expect(out.html).toContain('class="ips-deny-strip"');
    expect(out.html).toContain("⊘ DENY");
    expect(out.html).toContain("✓ PERMIT");
    expect(out.html).toContain("machine learning training");
    expect(out.html).toContain("https://eur-lex.europa.eu/eli/reg/2016/679/oj");
    expect(out.html).not.toContain("javascript:alert");
    expect(out.html).toContain('class="ips-photo"');
    expect(out.html).toContain("data:image/jpeg;base64,/9j/4AAQSkZJRg==");
    expect(out.html).toContain("Fall risk");
  });

  test("generic viewer shell renders Flag & Consent deny safety banners, always-on Universal FHIR tab, auto jump nav, and upgraded renderGenericBundle", () => {
    const bundle = {
      resourceType: "Bundle",
      type: "collection",
      timestamp: "2026-06-01T10:30:00Z",
      entry: [
        {
          fullUrl: "resource:0",
          resource: {
            resourceType: "Patient",
            id: "0",
            name: [{ prefix: ["Dr."], given: ["Ada"], family: "Lovelace" }],
            birthDate: "1985-12-10",
            gender: "female",
            photo: [{ contentType: "image/png", data: "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=" }],
          },
        },
        {
          fullUrl: "resource:1",
          resource: {
            resourceType: "Flag",
            id: "1",
            status: "active",
            code: { text: "Latex anaphylaxis precautions" },
            category: [{ coding: [{ display: "Safety" }] }],
          },
        },
        {
          fullUrl: "resource:2",
          resource: {
            resourceType: "Flag",
            id: "2",
            status: "inactive",
            code: { text: "Old resolved flag" },
          },
        },
        {
          fullUrl: "resource:3",
          resource: {
            resourceType: "Consent",
            id: "3",
            status: "active",
            category: [{ coding: [{ display: "Privacy" }] }],
            provision: { type: "deny", purpose: [{ code: "HRESCH", display: "Healthcare Research" }] },
          },
        },
        {
          fullUrl: "resource:4",
          resource: {
            resourceType: "Medication",
            id: "4",
            code: { coding: [{ display: "Apixaban 5 mg Oral Tablet" }] },
          },
        },
        {
          fullUrl: "resource:5",
          resource: {
            resourceType: "MedicationRequest",
            id: "5",
            status: "active",
            medicationReference: { reference: "resource:4" },
            meta: { tag: [{ system: "https://lab.smarthealth.cards/CodeSystem/shc2-provenance", code: "codec-derived" }] },
            note: [{ text: "Take with food" }, { text: "Hold 48h pre-op" }],
          },
        },
      ],
    };

    const safety = bundleSafetyBannersHtml(bundle);
    expect(safety).toContain('class="safety-flag-banner"');
    expect(safety).toContain("Latex anaphylaxis precautions");
    expect(safety).not.toContain("Old resolved flag");
    expect(safety).toContain('class="safety-deny-banner"');
    expect(safety).toContain("Healthcare Research");
    expect(bundleSafetyBannersHtml(bundle, { skipFlags: true, skipDenyConsents: true })).toBe("");

    // pluginTabsHtml exposes Universal FHIR Inspector even for single-domain Bundles
    const oneDomainTabs = pluginTabsHtml(
      [
        { id: "ecg-strip", label: "ECG Rhythm Strip", priority: 100, renderer: renderGenericBundle, isGeneric: false },
        { id: "generic-fhir", label: "Universal FHIR Inspector", priority: 1, renderer: renderGenericBundle, isGeneric: true },
      ],
      "ecg-strip",
    );
    expect(oneDomainTabs).toContain("View:");
    expect(oneDomainTabs).toContain("Universal FHIR Inspector");
    expect(pluginTabsHtml([{ id: "generic-fhir", label: "Universal FHIR Inspector", priority: 1, renderer: renderGenericBundle, isGeneric: true }], "generic-fhir")).toBe("");

    // autoSectionJumpNavHtml generates <nav class="jump"><ul><li>... when >= 4 sections exist without double-escaping entities
    const fourSec = `<section id="a"><h2>Alpha</h2></section><section id="b"><h2>Allergies &amp; Intolerances</h2></section><section id="c"><h2>Gamma</h2></section><section id="d"><h2>Delta</h2></section>`;
    const jumpHtml = autoSectionJumpNavHtml(fourSec);
    expect(jumpHtml).toContain('<nav class="jump"');
    expect(jumpHtml).toContain("<ul><li><a href=\"#a\"");
    expect(jumpHtml).toContain("Allergies &amp; Intolerances</a>");
    expect(jumpHtml).not.toContain("&amp;amp;");
    expect(autoSectionJumpNavHtml(`<section id="a"><h2>Only One</h2></section>`)).toBe("");

    // Upgraded renderGenericBundle renders Patient photo/banner, resolved med ref, derived pill, and all notes
    const gen = renderGenericBundle({
      source: { kind: "json", text: "{}" },
      bundle,
      text: JSON.stringify(bundle),
      label: "Generic test",
      hasCard: false,
      bundleBytes: 1000,
      qrVersion: null,
    });
    expect(gen.html).toContain('class="generic-pat-banner"');
    expect(gen.html).toContain('class="pat-photo"');
    expect(gen.html).toContain("Dr. Ada Lovelace");
    expect(gen.html).toContain("Apixaban 5 mg Oral Tablet");
    expect(gen.html).toContain('class="pill pill-derived"');
    expect(gen.html).toContain("Take with food · Hold 48h pre-op");
    expect(gen.html).toContain("Healthcare Research");
  });
});
