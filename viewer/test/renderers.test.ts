/**
 * renderers.test.ts — comprehensive tests for:
 *  1. FHIR-native `canRender(bundle): priority` plugin dispatch (all 7 domains, pasted Bundles, multi-domain tabs)
 *  2. All 7 SHA-256 extension codecs (including all 5 `ips-full` samples, `pgx-cpic/high-risk-hybrid-shl`,
 *     `cgm-agp/clinic-3d-hybrid-shl`, `shlink-only-compact`, and `shc_info()` metadata)
 *  3. Live FIPS 204 ML-DSA-65 auth patterns (Mode D, Mode E, Mode F, Mode E+F) via `verify/ml-dsa-65.wasm`
 *     AND cryptographic rejection of 1-bit tampered cards!
 */
import { describe, expect, test } from "bun:test";
import {
  CardError,
  DEMO_CARDS,
  DEMO_ISSUER,
  DEMO_ISSUER_KID,
  DEMO_ISSUER_URL,
  EXTENSIONS,
  GENERIC_CARDS,
  lastCard,
  lastText,
  loadBundle,
  loadRecord,
  loadVerifierWasm,
  resolveAndVerifyShlink,
} from "../src/load.ts";
import {
  registerPlugin,
  registerRenderer,
  renderGenericBundle,
  resolvePlugins,
  resolveRenderer,
  scoreCgmAgp,
  scoreCycleLog,
  scoreDentalChart,
  scoreEcgStrip,
  scoreIps,
  scorePgxCpic,
  scoreVisionRx,
} from "../src/renderers.ts";
import { renderEcgStrip } from "../src/plugins/ecg-strip.ts";
import { renderCgmAgp } from "../src/plugins/cgm-agp.ts";
import { renderVisionRx } from "../src/plugins/vision-rx.ts";
import { renderDentalChart } from "../src/plugins/dental-chart.ts";
import { renderPgxCpic } from "../src/plugins/pgx-cpic.ts";
import { renderIpsSummary } from "../src/plugins/ips-summary.ts";
import { buildDemoIssuer } from "../../site/demo-issuer.ts";
import { sha256Sync } from "../../src/sha256.ts";
import { bytesToDigits, cardBytesFromText, digitsToBytes, toLinkText } from "../../src/transport.ts";
import { packAuthHashCheck, packInnerBody, parseEnvelope } from "../../src/card.ts";
import { computeSaltedCardHash } from "../../src/auth.ts";
import { hex } from "../../src/host.ts";
import { signHashBucketBrowser } from "../../verify/demo-signer.ts";
import { encodeGenericWire } from "../../codecs/fhir-generic/wire.ts";
import { readFileSync } from "node:fs";
import { join } from "node:path";

// Register all 7 clinical plugins using FHIR-native scoring
registerPlugin({ id: "ecg-strip", label: "ECG Rhythm Strip", canRender: scoreEcgStrip, render: renderEcgStrip });
registerPlugin({ id: "cgm-agp", label: "CGM / AGP", canRender: scoreCgmAgp, render: renderCgmAgp });
registerPlugin({ id: "vision-rx", label: "Vision Prescription", canRender: scoreVisionRx, render: renderVisionRx });
registerPlugin({ id: "dental-chart", label: "Dental & Periodontal Chart", canRender: scoreDentalChart, render: renderDentalChart });
registerPlugin({ id: "pgx-cpic", label: "Pharmacogenomics (CPIC)", canRender: scorePgxCpic, render: renderPgxCpic });
registerPlugin({ id: "ips-summary", label: "Patient Summary (IPS)", canRender: scoreIps, render: renderIpsSummary });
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
  "ips-full": (html) => {
    expect(html).toMatch(/International Patient Summary|IPS/i);
    expect(html).toMatch(/Allergies/i);
    expect(html).toMatch(/Medications/i);
    expect(html).toMatch(/Problems/i);
  },
};

function recomputeCheck(bytes: Uint8Array): Uint8Array {
  const out = bytes.slice();
  const body = out.subarray(0, out.length - 2);
  out.set(sha256Sync(body).subarray(0, 2), body.length);
  return out;
}

describe("codec renderer plugin registry & FHIR-native dispatch", () => {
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

  test("FHIR-native canRender(bundle) scores all 7 clinical domains without any codecName hint", () => {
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
      entry: [{ resource: { resourceType: "Observation", meta: { profile: ["http://hl7.org/uv/cgm/StructureDefinition/cgm-summary"] } } }],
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

describe("SHA-256 extension codecs (all 7 domains) and FHIR-native clinical rendering", () => {
  test("manifest contains all 7 extension codecs with valid SHA-256 digests", () => {
    expect(EXTENSIONS.map((e) => e.name).sort()).toEqual([
      "cgm-agp",
      "dental-chart",
      "ecg-strip",
      "ips-full",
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
        test(`${sample.name}: decodes via SHA-256 and dispatches cleanly`, async () => {
          const source = { kind: "shc2" as const, digits: sample.card };
          const rec = await loadRecord(source);

          expect(lastCard).not.toBeNull();
          expect(lastCard!.codecId).toBeNull();
          expect(lastCard!.codecName).toBe(ext.name);
          expect(lastCard!.codecSha256).toBe(ext.sha256);
          expect(lastCard!.cardBytes).toBe(sample.cardBytes);
          expect(lastCard!.bundleBytes).toBe(sample.bundleBytes);
          expect(lastText.length).toBeGreaterThan(0);

          if (["cgm-agp", "ips-full", "pgx-cpic"].includes(ext.name)) {
            expect(lastCard!.codecInfo?.name).toBe(ext.name);
            expect(lastCard!.codecInfo?.abi).toBe("0.2");
          }

          if (sample.name === "shlink-only-compact") {
            expect(rec.bundle).toBeNull();
            expect(rec.shlink).toBeDefined();
            expect(rec.shlink!.url).toMatch(/^https?:\/\//);
            expect(rec.shlink!.key.length).toBeGreaterThan(20);
            expect(lastCard!.shlinkOnly).toBe(true);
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
          const expectedPluginId = ext.name === "ips-full" ? "ips-summary" : ext.name;
          expect(matches[0]!.id).toBe(expectedPluginId);
          expect(matches[0]!.isGeneric).toBe(false);

          const view = matches[0]!.renderer({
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

describe("Post-Quantum ML-DSA-65 Demo Issuer (Modes D, E, F, E+F) via verify/ml-dsa-65.wasm", () => {
  const demoPromise = buildDemoIssuer();
  const wasmPromise = loadVerifierWasm();

  async function makeDemoFetch(): Promise<typeof fetch> {
    const demo = await demoPromise;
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

  test("generated DEMO_CARDS includes Mode D, Mode E, Mode F, and Mode E+F cards", () => {
    expect(DEMO_ISSUER).toBe("lab.smarthealth.cards");
    expect(DEMO_ISSUER_URL).toBe("https://lab.smarthealth.cards");
    expect(DEMO_CARDS.length).toBe(7);
    const modes = new Set(DEMO_CARDS.map((c) => c.mode));
    expect(modes).toEqual(new Set(["D", "E", "F", "E+F"]));
  });

  test("Mode D (inline ML-DSA-65): verifies via verify/ml-dsa-65.wasm and rejects 1-bit tamper BEFORE decode", async () => {
    const fetchFn = await makeDemoFetch();
    const wasmBytes = await wasmPromise;
    const card = DEMO_CARDS.find((c) => c.mode === "D")!;
    expect(card.isLinkForm).toBe(true);

    // 1. Valid verification through policy-pinned 14 KB WASM verifier
    const rec = await loadRecord({ kind: "shc2", digits: card.cardBody }, { fetchFn, wasmBytes, forceWasm: true });
    expect(rec.auth.kind).toBe("inline-verified");
    if (rec.auth.kind === "inline-verified") {
      expect(rec.auth.engine).toBe("Policy-Pinned 14 KB WASM");
      expect(rec.auth.alg).toBe("ML-DSA-65");
      expect(rec.auth.algName).toBe("ML-DSA-65");
      expect(rec.auth.algId).toBe(0x01);
      expect(rec.auth.issuer).toBe(DEMO_ISSUER);
      expect(rec.auth.kid).toBe(DEMO_ISSUER_KID);
      expect(rec.auth.keyRefKind).toBe("iss-kid");
      expect(rec.auth.bindKind).toBe(0x00);
      expect(rec.auth.bindsSha256Hex).toBeUndefined();
      expect(rec.auth.sigBytes).toBe(3309);
      expect(rec.auth.sigHexPreview).toMatch(/^[0-9a-f]{48}…$/);
    }
    expect(rec.bundle?.resourceType).toBe("Bundle");
    expect(resolvePlugins(rec.bundle)[0]!.id).toBe("ips-summary");

    // 2. Flip 1 bit inside the ML-DSA-65 signature + recompute 2-byte outer check -> MUST fail verify-before-decode
    const rawBytes = cardBytesFromText(`shc2:/${card.cardBody}`);
    const tamperedSig = rawBytes.slice();
    const sigPos = tamperedSig.length - 2 - rec.envelope!.inner.rawBody.length - 10;
    tamperedSig[sigPos] ^= 0x01;
    const forgedLink = toLinkText(recomputeCheck(tamperedSig), "#").slice("#shc2:/".length);

    let err: unknown;
    try {
      await loadRecord({ kind: "shc2", digits: forgedLink }, { fetchFn, wasmBytes, forceWasm: true });
    } catch (e) {
      err = e;
    }
    expect(err).toBeInstanceOf(CardError);
    expect((err as Error).message).toMatch(/ML-DSA-65 signature verification failed.*verify-before-decode/);
    expect((err as CardError).auth?.kind).toBe("inline-failed");
    if ((err as CardError).auth?.kind === "inline-failed") {
      const fa = (err as CardError).auth as Extract<typeof rec.auth, { kind: "inline-failed" }>;
      expect(fa.algName).toBe("ML-DSA-65");
      expect(fa.sigBytes).toBe(3309);
      expect(fa.keyRefKind).toBe("iss-kid");
    }

    // 3. Flip 1 bit inside the inner card payload + recompute 2-byte outer check -> MUST also fail verify-before-decode
    const tamperedPayload = rawBytes.slice();
    tamperedPayload[tamperedPayload.length - 5] ^= 0x01;
    const forgedPayloadLink = toLinkText(recomputeCheck(tamperedPayload), "#").slice("#shc2:/".length);

    let err2: unknown;
    try {
      await loadRecord({ kind: "shc2", digits: forgedPayloadLink }, { fetchFn, wasmBytes, forceWasm: true });
    } catch (e) {
      err2 = e;
    }
    expect(err2).toBeInstanceOf(CardError);
    expect((err2 as Error).message).toMatch(/ML-DSA-65 signature verification failed/);
  });

  test("Mode E (k-anonymous hash buckets): verifies via verify/ml-dsa-65.wasm, detects 1-bit tamper, and handles offline gracefully", async () => {
    const fetchFn = await makeDemoFetch();
    const wasmBytes = await wasmPromise;
    const modeECards = DEMO_CARDS.filter((c) => c.mode === "E");
    expect(modeECards.length).toBeGreaterThanOrEqual(2);

    for (const card of modeECards) {
      const rec = await loadRecord({ kind: "shc2", digits: card.cardBody }, { fetchFn, wasmBytes, forceWasm: true });
      expect(rec.auth.kind).toBe("hash-bucket-verified");
      if (rec.auth.kind === "hash-bucket-verified") {
        expect(rec.auth.engine).toBe("Policy-Pinned 14 KB WASM");
        expect(rec.auth.prefix).toBe(card.hashPrefix!);
        expect(rec.auth.issuer).toBe(DEMO_ISSUER_URL);
        expect(rec.auth.saltHex).toMatch(/^[0-9a-f]{32}$/);
        expect(rec.auth.hashHex).toMatch(/^[0-9a-f]{64}$/);
        expect(rec.auth.hashHex.startsWith(rec.auth.prefix)).toBe(true);
        expect(rec.auth.bucketUrl).toBe(`${DEMO_ISSUER_URL}/.well-known/shc2-hashes/${rec.auth.prefix}.json`);
        expect(rec.auth.bucketJwsHeader).toMatchObject({ alg: "ML-DSA-65", kid: DEMO_ISSUER_KID });
        expect(rec.auth.bucketPayload).toBeDefined();
        expect(rec.auth.bucketPayload!.prefix).toBe(rec.auth.prefix);
        expect(rec.auth.bucketPayload!.iss).toBe(DEMO_ISSUER_URL);
        expect(typeof rec.auth.bucketPayload!.iat).toBe("number");
        expect(rec.auth.bucketPayload!.hashes).toContain(rec.auth.hashHex);
        expect(rec.auth.bucketSigBytes).toBe(3309);
      }
      expect(rec.bundle?.resourceType).toBe("Bundle");
      const top = resolvePlugins(rec.bundle)[0]!;
      expect(top.isGeneric).toBe(false);

      // Flip 1 bit in the 16-byte salt + recompute 2-byte check -> MUST fail verification
      const raw = digitsToBytes(card.cardBody);
      const issLen = raw[3]!;
      raw[4 + issLen] ^= 0x01;
      const forgedDigits = bytesToDigits(recomputeCheck(raw));
      const badRec = await loadRecord({ kind: "shc2", digits: forgedDigits }, { fetchFn, wasmBytes, forceWasm: true });
      expect(badRec.auth.kind).toBe("hash-bucket-failed");
      if (badRec.auth.kind === "hash-bucket-failed") {
        expect(badRec.auth.saltHex).toMatch(/^[0-9a-f]{32}$/);
        expect(badRec.auth.hashHex).toMatch(/^[0-9a-f]{64}$/);
        expect(badRec.auth.bucketUrl).toContain("/.well-known/shc2-hashes/");
      }
    }

    // Offline test: unreachable network -> still decodes and badges hash-bucket-offline
    const offlineFetch = (async () => { throw new Error("network offline"); }) as unknown as typeof fetch;
    const offlineRec = await loadRecord({ kind: "shc2", digits: modeECards[0]!.cardBody }, { fetchFn: offlineFetch, wasmBytes, forceWasm: true });
    expect(offlineRec.auth.kind).toBe("hash-bucket-offline");
    expect(offlineRec.bundle?.resourceType).toBe("Bundle");
  });

  test("Mode F (Hybrid 1A + SHLink Mode D application/shc2 + binds_sha256): resolves, verifies via WASM, and handles unbound mismatch", async () => {
    const fetchFn = await makeDemoFetch();
    const wasmBytes = await wasmPromise;
    const modeFCards = DEMO_CARDS.filter((c) => c.mode === "F");
    expect(modeFCards.length).toBe(3);

    const expectedRemoteCodec: Record<string, { name: string; id: number | null }> = {
      "ips-hybrid-full": { name: "fhir-generic", id: 1 },
      "cgm-hybrid-14d": { name: "cgm-agp", id: null },
      "pgx-hybrid-report": { name: "pgx-cpic", id: null },
    };

    for (const card of modeFCards) {
      const rec = await loadRecord({ kind: "shc2", digits: card.cardBody }, { fetchFn, wasmBytes, forceWasm: true });
      expect(rec.auth.kind).toBe("unsigned");
      expect(rec.bundle?.resourceType).toBe("Bundle");
      expect(rec.shlink).toBeDefined();

      // Resolve SHLink + verify self-hosted Mode D application/shc2 + binds_sha256 binding via 14 KB WASM verifier
      const resolved = await resolveAndVerifyShlink(rec.shlink!, {
        fetchFn,
        innerRawBody: rec.envelope!.inner.rawBody,
        wasmBytes,
        forceWasm: true,
      });
      expect(resolved.engine).toBe("Policy-Pinned 14 KB WASM");
      expect(resolved.verifiedShc2).not.toBeNull();
      expect(resolved.verifiedShc2!.valid).toBe(true);
      expect(resolved.verifiedShc2!.sigValid).toBe(true);
      expect(resolved.verifiedShc2!.previewBound).toBe(true);
      expect(resolved.verifiedShc2!.bindKind).toBe(0x01);
      expect(resolved.verifiedShc2!.algId).toBe(0x01);
      expect(resolved.verifiedShc2!.algName).toBe("ML-DSA-65");
      expect(resolved.verifiedShc2!.keyRefKind).toBe("iss-kid");
      expect(resolved.verifiedShc2!.issuer).toBe(DEMO_ISSUER);
      expect(resolved.verifiedShc2!.kid).toBe(DEMO_ISSUER_KID);
      expect(resolved.verifiedShc2!.sigBytes).toBe(3309);
      expect(resolved.verifiedShc2!.bindsSha256Hex).toMatch(/^[0-9a-f]{64}$/);
      expect(resolved.verifiedShc2!.bindsSha256Hex).toBe(resolved.verifiedShc2!.expectedBindsSha256Hex);
      expect(resolved.primaryBundle?.resourceType).toBe("Bundle");
      expect(resolved.primaryText.length).toBeGreaterThan(0);

      // Self-hosted application/shc2 inspection fields + JWE header (omits redundant zip: DEF)
      expect(resolved.shc2RawBytes).toBeInstanceOf(Uint8Array);
      expect(resolved.shc2RawBytes!.length).toBeGreaterThan(3350);
      expect(parseEnvelope(resolved.shc2RawBytes!).auth.kind).toBe("inline-sig");
      expect(resolved.jweHeader).toEqual({
        alg: "dir",
        enc: "A256GCM",
        cty: "application/shc2",
      });
      const wantCodec = expectedRemoteCodec[card.id]!;
      expect(resolved.remoteCodecName).toBe(wantCodec.name);
      expect(resolved.remoteCodecId).toBe(wantCodec.id);
      expect(resolved.remoteCodecSha256).toMatch(/^[0-9a-f]{64}$/);

      // Dispatch resolved Bundle via pure FHIR inspection (no codecName!)
      const matches = resolvePlugins(resolved.primaryBundle);
      expect(matches[0]!.isGeneric).toBe(false);

      // Tamper 1 bit of innerRawBody -> sigValid stays true, previewBound is false, unboundRemote escape hatch populated!
      const badRawBody = rec.envelope!.inner.rawBody.slice();
      badRawBody[badRawBody.length - 1] ^= 0x01;
      const unbound = await resolveAndVerifyShlink(rec.shlink!, {
        fetchFn,
        innerRawBody: badRawBody,
        wasmBytes,
        forceWasm: true,
      });
      expect(unbound.verifiedShc2).toBeNull();
      expect(unbound.primaryBundle).toBeNull();
      expect(unbound.remoteShc2).not.toBeNull();
      expect(unbound.remoteShc2!.valid).toBe(false);
      expect(unbound.remoteShc2!.sigValid).toBe(true);
      expect(unbound.remoteShc2!.previewBound).toBe(false);
      expect(unbound.remoteShc2!.reason).toMatch(/binds_sha256/);
      expect(unbound.remoteShc2!.bindsSha256Hex).not.toBe(unbound.remoteShc2!.expectedBindsSha256Hex);
      expect(unbound.remoteShc2!.sigBytes).toBe(3309);
      expect(unbound.unboundRemote).toBeDefined();
      expect(unbound.unboundRemote!.bundle?.resourceType).toBe("Bundle");
      expect(unbound.unboundRemote!.remoteCodecName).toBe(wantCodec.name);
      expect(unbound.shc2RawBytes).toBeInstanceOf(Uint8Array);
    }
  });

  test("Mode E+F (Authenticated SHLink-Only): authenticates Health Link BEFORE HTTP fetch, then decrypts & verifies Mode D application/shc2 IPS", async () => {
    const fetchFn = await makeDemoFetch();
    const wasmBytes = await wasmPromise;
    const efCard = DEMO_CARDS.find((c) => c.mode === "E+F")!;

    // 1. Mode E verifies Health Link URL + key + label BEFORE any SHL fetch
    const rec = await loadRecord({ kind: "shc2", digits: efCard.cardBody }, { fetchFn, wasmBytes, forceWasm: true });
    expect(rec.auth.kind).toBe("hash-bucket-verified");
    expect(rec.bundle).toBeNull();
    expect(rec.card!.codecId).toBe(1);
    expect(rec.card!.codecName).toBe("fhir-generic");
    expect(rec.card!.shlinkOnly).toBe(true);
    expect(rec.shlink).toBeDefined();

    // 2. Resolve & verify remote Mode D application/shc2 ED Trauma Transfer IPS
    const resolved = await resolveAndVerifyShlink(rec.shlink!, {
      fetchFn,
      innerRawBody: rec.envelope!.inner.rawBody,
      wasmBytes,
      forceWasm: true,
    });
    expect(resolved.verifiedShc2?.valid).toBe(true);
    expect(resolved.verifiedShc2?.sigValid).toBe(true);
    expect(resolved.verifiedShc2?.previewBound).toBe(true);
    expect(resolved.verifiedShc2?.bindsSha256Hex).toBe(resolved.verifiedShc2?.expectedBindsSha256Hex);
    expect(resolved.jweHeader).toEqual({ alg: "dir", enc: "A256GCM", cty: "application/shc2" });
    expect(resolved.remoteCodecName).toBe("ips-full");
    expect(resolved.remoteCodecId).toBeNull();
    expect(resolved.shc2RawBytes).toBeInstanceOf(Uint8Array);
    expect(resolved.primaryBundle?.resourceType).toBe("Bundle");
    expect(resolvePlugins(resolved.primaryBundle)[0]!.id).toBe("ips-summary");

    // 3. 1-bit tamper on Mode E+F salt -> hash-bucket-failed BEFORE any SHLink fetch
    const raw = digitsToBytes(efCard.cardBody);
    const issLen = raw[3]!;
    raw[4 + issLen] ^= 0x01;
    const forged = await loadRecord({ kind: "shc2", digits: bytesToDigits(recomputeCheck(raw)) }, { fetchFn, wasmBytes, forceWasm: true });
    expect(forged.auth.kind).toBe("hash-bucket-failed");
  });

  test("Mode E local browser demo-bucket header tracking & issuer revocation via ml-dsa-65-demo-signer.wasm", async () => {
    const wasmBytes = await wasmPromise;
    const signerWasm = new Uint8Array(readFileSync(join(import.meta.dir, "../../verify/ml-dsa-65-demo-signer.wasm")));
    const keyFile = JSON.parse(readFileSync(join(import.meta.dir, "../../site/demo-key.jwk.json"), "utf8"));
    const demo = await demoPromise;
    const jwks = JSON.parse(demo.jwksJson);

    // Encode a fresh Codec #1 raw uncompressed FHIR Bundle card
    const sampleBundle = {
      resourceType: "Bundle" as const,
      type: "collection",
      entry: [{ fullUrl: "https://example.org/Patient/p1", resource: { resourceType: "Patient", id: "p1", birthDate: "1990-01-01" } }],
    };
    const encoded = encodeGenericWire(sampleBundle, { compress: "none" });
    const innerBody = packInnerBody({ codec: { id: 1 }, input: encoded.payload });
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
    const activeBucketBody = JSON.stringify({ jws: activeJws });
    const localFetch = (async (input: RequestInfo | URL) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      if (url.endsWith(`/.well-known/shc2-hashes/${prefix}.json`)) {
        return new Response(activeBucketBody, {
          status: 200,
          headers: { "Content-Type": "application/json", "X-SHC2-Demo-Bucket": "localStorage" },
        });
      }
      return new Response("Not Found", { status: 404 });
    }) as typeof fetch;

    const okRec = await loadRecord({ kind: "shc2", digits }, { fetchFn: localFetch, jwks, wasmBytes, forceWasm: true });
    expect(okRec.auth.kind).toBe("hash-bucket-verified");
    if (okRec.auth.kind === "hash-bucket-verified") {
      expect(okRec.auth.localDemoBucket).toBe(true);
      expect(okRec.auth.prefix).toBe(prefix);
      expect(okRec.auth.saltHex).toBe(hex(salt));
      expect(okRec.auth.hashHex).toBe(hashHex);
      expect(okRec.auth.bucketJwsHeader).toMatchObject({ alg: "ML-DSA-65", kid: DEMO_ISSUER_KID });
      expect(okRec.auth.bucketPayload?.hashes).toEqual([hashHex]);
    }
    expect(okRec.card!.codecId).toBe(1);
    expect(okRec.card!.codecName).toBe("fhir-generic");
    expect(okRec.bundle?.resourceType).toBe("Bundle");

    // 2. Revoke the SAME card in the bucket without changing a single byte of the QR!
    const revokedJws = await signHashBucketBrowser({
      bucket: { iss: DEMO_ISSUER_URL, prefix, iat: Math.floor(Date.now() / 1000), hashes: [], revoked: [hashHex] },
      privateKey: keyFile.privateJwk,
      kid: DEMO_ISSUER_KID,
      wasmBytes: signerWasm,
    });
    const revokedBucketBody = JSON.stringify({ jws: revokedJws });
    const revokedFetch = (async (input: RequestInfo | URL) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      if (url.endsWith(`/.well-known/shc2-hashes/${prefix}.json`)) {
        return new Response(revokedBucketBody, {
          status: 200,
          headers: { "Content-Type": "application/json", "X-SHC2-Demo-Bucket": "localStorage" },
        });
      }
      return new Response("Not Found", { status: 404 });
    }) as typeof fetch;

    const revRec = await loadRecord({ kind: "shc2", digits }, { fetchFn: revokedFetch, jwks, wasmBytes, forceWasm: true });
    expect(revRec.auth.kind).toBe("hash-bucket-failed");
    if (revRec.auth.kind === "hash-bucket-failed") {
      expect(revRec.auth.revoked).toBe(true);
      expect(revRec.auth.localDemoBucket).toBe(true);
      expect(revRec.auth.saltHex).toBe(hex(salt));
      expect(revRec.auth.hashHex).toBe(hashHex);
      expect(revRec.auth.bucketPayload?.revoked).toEqual([hashHex]);
      expect(revRec.auth.bucketJwsHeader).toMatchObject({ alg: "ML-DSA-65", kid: DEMO_ISSUER_KID });
    }
  });
});

describe("Registered Codec #1 (fhir-generic) offline showcase cards", () => {
  test("exports all 5 fhir-generic examples with valid QR budgets", () => {
    expect(GENERIC_CARDS.map((c) => c.name)).toEqual([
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
    test(`${sample.name}: decodes offline via Codec #1 (fhir-generic) and renders via canRender(bundle)`, async () => {
      const source = { kind: "shc2" as const, digits: sample.card };
      const rec = await loadRecord(source);

      expect(rec.card).not.toBeNull();
      expect(rec.card!.codecId).toBe(1);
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
        label: `QR card of ${rec.card!.cardBytes} bytes, decoded on this device by registered codec 1 (fhir-generic)`,
        hasCard: true,
        cardBytes: rec.card!.cardBytes,
        bundleBytes: rec.card!.bundleBytes,
        qrVersion: sample.qrL,
      });
      expect(view.html).toContain('<header class="top">');
      expect(view.html).toContain("</header>");
      expect(view.downloadName).toMatch(/\.fhir\.json$/);
    });
  }
});
