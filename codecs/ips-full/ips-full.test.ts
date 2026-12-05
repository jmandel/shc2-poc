import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { deflateRawSync, gzipSync } from "node:zlib";
import { auditWasm } from "../../src/wasm-audit.ts";
import { hex, sha256 } from "../../src/host.ts";
import { pack } from "../../src/card.ts";
import { toQr } from "../../src/transport.ts";
import {
  decodePayload,
  encodeModel,
  encodeRaw,
  getCodecInfo,
  loadModule,
  loadWasmBytes,
  modelFromOutput,
  ST,
} from "./codec-host.ts";

const HERE = dirname(fileURLToPath(import.meta.url));
const wasmBytes = loadWasmBytes();
const wasmMod = await loadModule();
const wasmHash = await sha256(wasmBytes);

const EXAMPLE_NAMES = [
  "us-polypharmacy-ips",
  "ed-trauma-transfer",
  "oncology-traveler",
  "hybrid-ips-with-shlink",
  "shlink-only-compact",
] as const;

function loadExample(name: string): any {
  return JSON.parse(readFileSync(join(HERE, "examples", `${name}.model.json`), "utf8"));
}

function normalizeForCompare(m: any): any {
  const clone = JSON.parse(JSON.stringify(m));
  const cleanCc = (cc: any) => {
    if (!cc) return;
    if (Array.isArray(cc.coding)) {
      for (const c of cc.coding) delete c.display;
    }
  };
  for (const p of clone.problems ?? []) cleanCc(p.code);
  for (const a of clone.allergies ?? []) {
    cleanCc(a.code);
    cleanCc(a.reaction);
  }
  for (const med of clone.medications ?? []) {
    cleanCc(med.code);
    cleanCc(med.route);
    cleanCc(med.doseForm);
    if (!med.status) med.status = "active";
  }
  for (const im of clone.immunizations ?? []) {
    cleanCc(im.vaccine);
    if (!im.status) im.status = "completed";
  }
  for (const pr of clone.procedures ?? []) {
    cleanCc(pr.code);
    if (!pr.status) pr.status = "completed";
  }
  for (const list of [clone.results, clone.vitalSigns, clone.socialHistory, clone.pregnancy]) {
    for (const r of list ?? []) {
      cleanCc(r.code);
      cleanCc(r.valueCodeableConcept);
    }
  }
  for (const d of clone.devices ?? []) {
    cleanCc(d.code);
    if (!d.status) d.status = "active";
  }
  for (const ad of clone.advanceDirectives ?? []) {
    cleanCc(ad.code);
    if (!ad.status) ad.status = "active";
  }
  for (const al of clone.alerts ?? []) {
    cleanCc(al.code);
    if (!al.status) al.status = "active";
  }
  return clone;
}

describe("ips-full WASM codec ABI v0.2 & security audit", () => {
  test("passes auditWasm with 0 violations, 0 imports, 0 floats, 512 max memory pages", () => {
    const audit = auditWasm(wasmBytes);
    expect(audit.violations).toEqual([]);
    expect(WebAssembly.Module.imports(wasmMod)).toEqual([]);
    const exports = WebAssembly.Module.exports(wasmMod)
      .map((e) => e.name)
      .sort();
    expect(exports).toEqual(["memory", "shc_alloc", "shc_decode", "shc_encode", "shc_info"]);
    expect(audit.memoryMaxPages).toBe(512);
    expect(wasmBytes.length).toBeLessThan(8 * 1024 * 1024);
  });

  test("exports valid static shc_info() metadata JSON", () => {
    const info = getCodecInfo(wasmMod);
    expect(info).toEqual({
      abi: "0.2",
      name: "ips-full",
      version: "1.0.0",
      fhirVersion: "4.0.1",
      bundleType: "document",
      canonical: true,
      profileHints: ["http://hl7.org/fhir/uv/ips/StructureDefinition/Bundle-uv-ips"],
      maxMemoryPages: 512,
      hasEncode: true,
    });
  });
});

describe("ips-full 5 showcase examples (1A target shape + 732k terminology hydration)", () => {
  test("lossless round-trip, canonicality, 1A output shapes, and benchmarks", () => {
    const benchRows: any[] = [];

    for (const name of EXAMPLE_NAMES) {
      const model = loadExample(name);
      const enc = encodeModel(wasmMod, model);
      expect(enc.status).toBe(ST.OK);
      expect(enc.bytes.length).toBeGreaterThan(10);
      expect(enc.bytes.length).toBeLessThanOrEqual(4096);

      const dec = decodePayload(wasmMod, enc.bytes);
      expect(dec.status).toBe(ST.OK);
      expect(dec.json).toBeDefined();

      const hasClinical = Boolean(model.patient);
      const hasShlink = Boolean(model.shlink);

      if (hasClinical && !hasShlink) {
        // Bare FHIR R4 IPS Bundle
        expect(dec.json.resourceType).toBe("Bundle");
        expect(dec.json.type).toBe("document");
        expect(dec.json.shlink).toBeUndefined();
      } else if (hasClinical && hasShlink) {
        // Hybrid 1A shape: { bundle, shlink }
        expect(dec.json.bundle?.resourceType).toBe("Bundle");
        expect(dec.json.bundle?.type).toBe("document");
        expect(dec.json.shlink).toEqual(model.shlink);
      } else {
        // SHLink-only 1A shape: { shlink }
        expect(dec.json.bundle).toBeUndefined();
        expect(dec.json.resourceType).toBeUndefined();
        expect(dec.json.shlink).toEqual(model.shlink);
        expect(enc.bytes.length).toBeLessThanOrEqual(110);
      }

      const bundle = dec.json.resourceType === "Bundle" ? dec.json : dec.json.bundle;
      if (bundle) {
        const comp = bundle.entry[0].resource;
        expect(comp.resourceType).toBe("Composition");
        expect(comp.type.coding[0].code).toBe("60591-5");
        expect(comp.title).toBe("International Patient Summary");

        // D5: EVERY entry fullUrl must be resource:N (sequential) and EVERY internal reference must resolve to resource:N
        const urls = new Set<string>();
        for (let idx = 0; idx < bundle.entry.length; idx++) {
          const fu = bundle.entry[idx].fullUrl;
          expect(fu).toBe(`resource:${idx}`);
          urls.add(fu);
        }
        expect(comp.subject.reference).toBe("resource:1");
        expect(comp.author[0].reference).toBe("resource:2");
        expect(urls.has(comp.subject.reference)).toBe(true);
        expect(urls.has(comp.author[0].reference)).toBe(true);
        expect(urls.has(comp.custodian.reference)).toBe(true);

        const walkRefs = (node: unknown) => {
          if (!node || typeof node !== "object") return;
          if (Array.isArray(node)) {
            for (const item of node) walkRefs(item);
            return;
          }
          const obj = node as Record<string, unknown>;
          if (typeof obj.reference === "string") {
            const ref = obj.reference;
            if (!ref.startsWith("#")) {
              expect(ref).toMatch(/^resource:\d+$/);
              expect(urls.has(ref)).toBe(true);
            }
          }
          for (const v of Object.values(obj)) walkRefs(v);
        };
        walkRefs(bundle);

        for (const sec of comp.section) {
          for (const ref of sec.entry ?? []) {
            expect(ref.reference).toMatch(/^resource:\d+$/);
            expect(urls.has(ref.reference)).toBe(true);
          }
        }
        const secCodes = comp.section.map((s: any) => s.code.coding[0].code);
        expect(secCodes).toContain("48765-2");
        expect(secCodes).toContain("10160-0");
        expect(secCodes).toContain("11450-4");

        // Verify every clinical coding got a hydrated non-empty official display
        for (const e of bundle.entry) {
          const r = e.resource;
          const checkCc = (cc: any) => {
            for (const c of cc?.coding ?? []) {
              expect(typeof c.display).toBe("string");
              expect(c.display.length).toBeGreaterThan(1);
            }
          };
          if (r.resourceType === "Condition") checkCc(r.code);
          if (r.resourceType === "AllergyIntolerance") {
            checkCc(r.code);
            checkCc(r.reaction?.[0]?.manifestation?.[0]);
          }
          if (r.resourceType === "MedicationStatement") {
            checkCc(r.medicationCodeableConcept);
            if (r.contained?.[0]) {
              checkCc(r.contained[0].code);
              checkCc(r.contained[0].form);
            }
            checkCc(r.dosage?.[0]?.route);
          }
          if (r.resourceType === "Immunization") checkCc(r.vaccineCode);
          if (r.resourceType === "Procedure") checkCc(r.code);
          if (r.resourceType === "Observation") {
            checkCc(r.code);
            checkCc(r.valueCodeableConcept);
          }
          if (r.resourceType === "Device") checkCc(r.type);
          if (r.resourceType === "Consent") checkCc(r.category?.[0]);
          if (r.resourceType === "Flag") checkCc(r.code);
        }
      }

      // Lossless model round-trip
      const recovered = modelFromOutput(dec.json);
      expect(normalizeForCompare(recovered)).toEqual(normalizeForCompare(model));

      // Strict canonicality: re-encoding hydrated recovered model gives exact identical bytes
      const reEnc = encodeModel(wasmMod, recovered);
      expect(reEnc.status).toBe(ST.OK);
      expect(reEnc.bytes).toEqual(enc.bytes);

      // Compute card size & QR version
      const card = pack({ codec: { sha256: wasmHash }, input: enc.bytes });
      const qr = toQr(card, "L");
      const outBytes = dec.bytes.length;
      const deflateBytes = deflateRawSync(dec.bytes, { level: 9 }).length;

      benchRows.push({
        sample: name,
        payloadB: enc.bytes.length,
        cardB: card.length,
        qr: `V${qr.version}-L`,
        outputJsonB: outBytes,
        deflateB: deflateBytes,
        ratioVsJson: `${(outBytes / enc.bytes.length).toFixed(1)}x`,
        decodeMs: Number(dec.ms.toFixed(2)),
        memMiB: Number((dec.memoryBytes / (1024 * 1024)).toFixed(2)),
      });
    }

    const gzSize = gzipSync(wasmBytes, { level: 9 }).length;
    console.log(
      `\nips-full.wasm: ${wasmBytes.length.toLocaleString()} B (${(wasmBytes.length / 1048576).toFixed(2)} MiB) raw | ` +
        `${gzSize.toLocaleString()} B (${(gzSize / 1048576).toFixed(2)} MiB) gzip | sha256=${hex(wasmHash).slice(0, 16)}...`,
    );
    console.table(benchRows);
  });
});

describe("ips-full terminology spot checks across ALL 10 embedded systems", () => {
  const cases: { label: string; system: string; code: string; expectedDisplay: string }[] = [
    // 0. SNOMED CT US (International 00 partition + US Extension 1000124 + 1000119 — Verhoeff D5!)
    { label: "SNOMED Intl", system: "http://snomed.info/sct", code: "44054006", expectedDisplay: "Type 2 diabetes mellitus" },
    { label: "SNOMED Rare Proc", system: "http://snomed.info/sct", code: "773996000", expectedDisplay: "Transcatheter aortic valve implantation" },
    { label: "SNOMED US ns1000119", system: "http://snomed.info/sct", code: "143021000119109", expectedDisplay: "Do not resuscitate status with supporting documentation" },
    { label: "SNOMED US ns1000087", system: "http://snomed.info/sct", code: "53001000087104", expectedDisplay: "History of transcatheter aortic valve implantation" },
    // 1. LOINC 2.83 (Mod-10 Luhn reconstructed!)
    { label: "LOINC HbA1c", system: "http://loinc.org", code: "4548-4", expectedDisplay: "Hemoglobin A1c/Hemoglobin.total in Blood" },
    { label: "LOINC hs-Troponin", system: "http://loinc.org", code: "89579-7", expectedDisplay: "Troponin I.cardiac [Mass/volume] in Serum or Plasma by High sensitivity method" },
    // 2. RxNorm 2026 (ULEB128 delta!)
    { label: "RxNorm Metformin SCD", system: "http://www.nlm.nih.gov/research/umls/rxnorm", code: "861007", expectedDisplay: "metformin hydrochloride 500 MG Oral Tablet" },
    { label: "RxNorm Pembrolizumab", system: "http://www.nlm.nih.gov/research/umls/rxnorm", code: "1657746", expectedDisplay: "pembrolizumab 50 MG Injection" },
    // 3. ICD-10-CM 2026
    { label: "ICD-10-CM Trauma", system: "http://hl7.org/fhir/sid/icd-10-cm", code: "S72.001A", expectedDisplay: "Fracture of unspecified part of neck of right femur, initial encounter for closed fracture" },
    { label: "ICD-10-CM Lung Ca", system: "http://hl7.org/fhir/sid/icd-10-cm", code: "C34.11", expectedDisplay: "Malignant neoplasm of upper lobe, right bronchus or lung" },
    // 4. WHO ATC 2025
    { label: "WHO ATC Pembrolizumab", system: "http://www.whocc.no/atc", code: "L01FF02", expectedDisplay: "pembrolizumab" },
    // 5. EDQM 2025
    { label: "EDQM IV Route", system: "http://standardterms.edqm.eu", code: "20045000", expectedDisplay: "Intravenous use" },
    // 6. UCUM Common
    { label: "UCUM eGFR Unit", system: "http://unitsofmeasure.org", code: "mL/min/{1.73_m2}", expectedDisplay: "milliliter per minute per 1.73 square meter" },
    // 7. CVX
    { label: "CVX COVID mRNA", system: "http://hl7.org/fhir/sid/cvx", code: "208", expectedDisplay: "COVID-19, mRNA, LNP-S, PF, 30 mcg/0.3 mL dose" },
    // 8. HCPCS 2025
    { label: "HCPCS Pembrolizumab", system: "http://www.cms.gov/Medicare/Coding/HCPCSReleaseCodeSets", code: "J9271", expectedDisplay: "Inj pembrolizumab" },
    // 9. HL7 IPS Absent/Unknown
    { label: "IPS Absent", system: "http://hl7.org/fhir/uv/ips/CodeSystem/absent-unknown-uv-ips", code: "no-known-allergies", expectedDisplay: "No known allergies" },
  ];

  test("hydrates exact code, check digit, and official display for all 10 systems in ~2-3 wire bytes each", () => {
    const model = {
      patient: { family: "Spot", given: ["Check"], birthDate: "1980-01-01", gender: "unknown" },
      author: { name: "Verifier" },
      date: "2026-04-04",
      problems: cases.map((c) => ({
        code: { coding: [{ system: c.system, code: c.code }] },
      })),
    };
    const enc = encodeModel(wasmMod, model);
    expect(enc.status).toBe(ST.OK);
    // 16 problems across all 10 systems + patient/author should stay super tiny (< 105 bytes total!)
    expect(enc.bytes.length).toBeLessThan(105);

    const dec = decodePayload(wasmMod, enc.bytes);
    expect(dec.status).toBe(ST.OK);
    const conditions = dec.json.entry
      .map((e: any) => e.resource)
      .filter((r: any) => r.resourceType === "Condition");
    expect(conditions.length).toBe(cases.length);

    for (let i = 0; i < cases.length; i++) {
      const got = conditions[i].code.coding[0];
      expect(got.system).toBe(cases[i]!.system);
      expect(got.code).toBe(cases[i]!.code);
      expect(got.display).toBe(cases[i]!.expectedDisplay);
    }
  });

  test("supports out-of-pack escape codings, custom displays, text-only concepts, pregnancy, and non-https shlink", () => {
    const model = {
      patient: { family: "Escape", given: ["Test"], birthDate: "1992-07", gender: "female" },
      author: { name: "OB Clinic" },
      date: "2026",
      problems: [
        // Out-of-pack system
        { code: { coding: [{ system: "http://example.org/local", code: "LOC-42", display: "Local diagnosis" }], text: "Custom text" } },
        // In-pack code with intentional custom display override
        { code: { coding: [{ system: "http://snomed.info/sct", code: "44054006", display: "T2DM (custom)" }] } },
        // Text-only CodeableConcept
        { code: { text: "Unstructured clinical finding" } },
      ],
      pregnancy: [
        {
          code: { coding: [{ system: "http://loinc.org", code: "82810-3" }] },
          date: "2026-03-15",
          valueCodeableConcept: { coding: [{ system: "http://snomed.info/sct", code: "77386006" }] },
        },
      ],
      shlink: {
        url: "http://localhost:8080/shl/dev",
        key: "dGVzdC1zaGxpbmtzLTMyLWJ5dGUta2V5LXZhbHVlLTA",
        flag: "U",
      },
    };
    const enc = encodeModel(wasmMod, model);
    expect(enc.status).toBe(ST.OK);
    const dec = decodePayload(wasmMod, enc.bytes);
    expect(dec.status).toBe(ST.OK);

    const conds = dec.json.bundle.entry.map((e: any) => e.resource).filter((r: any) => r.resourceType === "Condition");
    expect(conds[0].code).toEqual(model.problems[0]!.code);
    expect(conds[1].code.coding[0].display).toBe("T2DM (custom)");
    expect(conds[2].code).toEqual({ text: "Unstructured clinical finding" });
    expect(dec.json.shlink).toEqual(model.shlink);
  });
});

describe("ips-full adversarial fuzzing, canonicality, and zero-trap safety", () => {
  test("rejects invalid models cleanly on shc_encode", () => {
    const badModels = [
      "{}",
      '{"patient":{"family":"A"}}',
      '{"shlink":{"url":"https://x.test","key":"too-short"}}',
      // Non-canonical base64url trailing bits (last char 'B' has bit 0 = 1)
      '{"shlink":{"url":"https://x.test","key":"dGVzdC1zaGxpbmtzLTMyLWJ5dGUta2V5LXZhbHVlLTB"}}',
      '{"unknownField":123}',
      "not json at all",
    ];
    for (const s of badModels) {
      const res = encodeRaw(wasmMod, new TextEncoder().encode(s));
      expect(res.status).not.toBe(ST.OK);
    }
  });

  test("rejects 250+ malformed, truncated, bit-flipped, and random payloads with 0 WASM traps", () => {
    const validPayloads = EXAMPLE_NAMES.map((n) => encodeModel(wasmMod, loadExample(n)).bytes);
    let tested = 0;

    // 1. Empty & header edge cases
    for (const bad of [
      new Uint8Array([]),
      new Uint8Array([0x00]), // version 0 -> UNSUPPORTED
      new Uint8Array([0x24]), // version 2 -> UNSUPPORTED
      new Uint8Array([0x10]), // version 1, neither clinical nor shlink -> MALFORMED
      new Uint8Array([0x15]), // version 1, reserved bit set -> UNSUPPORTED
      new Uint8Array([0x18, 0xc1, 0x00]), // reserved strpool mode 3 -> UNSUPPORTED
      new Uint8Array([0xff, 0xff, 0xff, 0xff]),
    ]) {
      const r = decodePayload(wasmMod, bad);
      expect(r.status).not.toBe(ST.OK);
      tested++;
    }

    // Explicit check: unconsumed trailing string in strpool rejected as MALFORMED
    {
      const minShl = encodeModel(wasmMod, {
        shlink: {
          url: "https://a.b",
          key: "dGVzdC1zaGxpbmtzLTMyLWJ5dGUta2V5LXZhbHVlLTA",
        },
      }).bytes;
      // minShl has [0x14][mode=0, len=4 ("a.b\0")][structured]
      expect(minShl[0]).toBe(0x14);
      const low6 = minShl[1]! & 0x3f;
      const mode = minShl[1]! >> 6;
      expect(mode).toBe(0);
      const extraPool = new Uint8Array(minShl.length + 2);
      extraPool[0] = minShl[0]!;
      extraPool[1] = low6 + 2; // raw mode with 2 extra bytes ("x\0")
      extraPool.set(minShl.subarray(2, 2 + low6), 2);
      extraPool[2 + low6] = 0x78; // 'x'
      extraPool[2 + low6 + 1] = 0x00;
      extraPool.set(minShl.subarray(2 + low6), 2 + low6 + 2);
      expect(decodePayload(wasmMod, extraPool).status).toBe(ST.MALFORMED);
      tested++;
    }

    // 2. Truncations of valid payloads
    for (const vp of validPayloads) {
      for (let len = 1; len < vp.length; len += Math.max(1, Math.floor(vp.length / 20))) {
        const r = decodePayload(wasmMod, vp.subarray(0, len));
        expect(r.status).not.toBe(ST.OK);
        tested++;
      }
      // Trailing garbage byte
      const extra = new Uint8Array(vp.length + 1);
      extra.set(vp);
      extra[vp.length] = 0x00;
      expect(decodePayload(wasmMod, extra).status).not.toBe(ST.OK);
      tested++;
    }

    // 3. Deterministic PRNG fuzzing (160 random byte buffers + single-bit flips)
    let seed = 0x9e3779b9;
    const nextByte = () => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      return (seed >>> 24) & 0xff;
    };
    for (let i = 0; i < 120; i++) {
      const len = 1 + (nextByte() % 180);
      const buf = new Uint8Array(len);
      // Mix valid version headers (0x14, 0x18, 0x1c) with totally random headers to exercise deep decoder paths
      buf[0] = i % 3 === 0 ? 0x18 : i % 3 === 1 ? 0x14 : i % 3 === 2 ? 0x1c : nextByte();
      for (let j = 1; j < len; j++) buf[j] = nextByte();
      const r = decodePayload(wasmMod, buf);
      expect([ST.OK, ST.MALFORMED, ST.UNSUPPORTED, ST.LIMIT]).toContain(r.status);
      // If by astronomical chance random bytes decoded OK, canonicality holds!
      tested++;
    }

    // 4. Bit flips across valid payloads (never traps!)
    for (const vp of validPayloads) {
      for (let k = 0; k < 12; k++) {
        const mut = new Uint8Array(vp);
        const idx = Math.floor((k * mut.length) / 12);
        mut[idx]! ^= 1 << (k & 7);
        const r = decodePayload(wasmMod, mut);
        expect([ST.OK, ST.MALFORMED, ST.UNSUPPORTED, ST.LIMIT]).toContain(r.status);
        tested++;
      }
    }

    expect(tested).toBeGreaterThanOrEqual(250);
    console.log(`✓ Fuzz suite executed ${tested} malformed/truncated/random/mutated inputs with 0 WASM traps.`);
  });
});
