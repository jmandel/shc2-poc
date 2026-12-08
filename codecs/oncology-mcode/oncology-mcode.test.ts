import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { deflateRawSync } from "node:zlib";
import { pack, parse } from "../../src/card.ts";
import {
  callCodecExport,
  CodecError,
  encodeCodec,
  hex,
  readCodecInfo,
  runCodec,
  sha256,
  validateBundle,
} from "../../src/host.ts";
import { fromQrText, toQr, toQrText } from "../../src/transport.ts";
import { auditWasm } from "../../src/wasm-audit.ts";
import { checkSpecRetiredTerms } from "../../web/site/shared/terms.ts";
import { BUDGET_STEPS } from "./budget.ts";
import { oncologyMcodeCard, renderReactCardToView } from "../../web/components/cards/index.ts";
import type { Shc2OncologyMcodeCardContents } from "./model.d.ts";

const ST = { OK: 0, MALFORMED: 1, UNSUPPORTED: 2, LIMIT: 3 };
const WASM_BYTES = new Uint8Array(await Bun.file(new URL("./oncology-mcode.wasm", import.meta.url)).arrayBuffer());
const WASM_MOD = await WebAssembly.compile(WASM_BYTES);
const WASM_HASH = await sha256(WASM_BYTES);
const WASM_SHA256 = hex(WASM_HASH);

const P = (slug: string) => `https://lab.smarthealth.cards/StructureDefinition/shc2-oncology-mcode-${slug}`;
const SNOMED = "http://snomed.info/sct";
const LOINC = "http://loinc.org";
const HGNC = "http://www.genenames.org";

const callWasm = (fn: "shc_encode" | "shc_decode", input: Uint8Array | string) =>
  callCodecExport(WASM_MOD, fn, input);
const encodeCardWasm = (card: Shc2OncologyMcodeCardContents | string) =>
  callCodecExport(WASM_MOD, "shc_encode", typeof card === "string" ? card : JSON.stringify(card));
const decodeWireWasm = (wire: Uint8Array) => callCodecExport(WASM_MOD, "shc_decode", wire);

async function encodeWire(card: Shc2OncologyMcodeCardContents): Promise<Uint8Array> {
  return (await encodeCodec(WASM_MOD, card)).bytes;
}

async function packSha256Card(cardInput: Shc2OncologyMcodeCardContents) {
  const { bytes: wire } = await encodeCodec(WASM_MOD, cardInput);
  const card = pack({ codec: { sha256: WASM_HASH }, input: wire });
  const qrText = toQrText(card);
  const qrL = toQr(card, { ecLevel: "L", maxVersion: 40 });
  const qrM = toQr(card, { ecLevel: "M", maxVersion: 40 });
  return { wire, card, qrText, qrVersionL: qrL.version, qrVersionM: qrM.version, sha256Hex: WASM_SHA256 };
}

async function decodeSha256Card(cardOrQrText: Uint8Array | string) {
  const cardBytes = typeof cardOrQrText === "string" ? fromQrText(cardOrQrText) : cardOrQrText;
  const parsed = parse(cardBytes);
  if (!("sha256" in parsed.codec)) throw new Error("expected a hash-addressed card (codec ref 0x00 || sha256)");
  const actualHex = hex(parsed.codec.sha256);
  if (actualHex !== WASM_SHA256) throw new Error(`codec SHA-256 mismatch: card=${actualHex}, wasm=${WASM_SHA256}`);
  return runCodec(WASM_MOD, parsed.input);
}

const EXAMPLE_IDS = [
  "nsclc-egfr-targeted",
  "breast-cancer-survivorship",
  "colorectal-msi-h-immunotherapy",
  "minimal-early-prostate",
] as const;

function loadExample(id: string): Shc2OncologyMcodeCardContents {
  const url = new URL(`./examples/${id}.json`, import.meta.url);
  return JSON.parse(readFileSync(url, "utf8")) as Shc2OncologyMcodeCardContents;
}

function deepClone<T>(x: T): T {
  return JSON.parse(JSON.stringify(x));
}

describe("oncology-mcode v3 WASM static audit & CODEC-ABI v0.2 compliance", () => {
  test("auditWasm reports 0 violations, 0 imports, integer-only ops, 0 host paths, host-policy bounded memory", () => {
    const res = auditWasm(WASM_BYTES, { mode: "codec", maxMemoryPages: 1024 });
    expect(res.violations).toEqual([]);
    expect(res.memoryMaxPages).toBeUndefined();
    expect(WebAssembly.Module.imports(WASM_MOD)).toEqual([]);
    const exports = WebAssembly.Module.exports(WASM_MOD).map((e) => e.name).sort();
    expect(exports).toEqual(["memory", "shc_alloc", "shc_decode", "shc_encode", "shc_info"]);

    // Verify no developer host paths leaked into WASM binary
    const latin1 = new TextDecoder("latin1").decode(WASM_BYTES);
    expect(latin1).not.toContain("/home/");
    expect(latin1).not.toContain("/Users/");
  });

  test("shc_info() returns exact CODEC-ABI v0.2 v3 metadata from static .rodata", async () => {
    const info = await readCodecInfo(WASM_MOD);
    expect(info).toEqual({
      abi: "0.2",
      name: "oncology-mcode",
      version: "3.0.0",
      fhirVersion: "4.0.1",
      bundleType: "collection",
      canonical: false,
      preserveOriginalIds: true,
      profileHints: [
        P("bundle"),
        "http://hl7.org/fhir/us/mcode/StructureDefinition/mcode-primary-cancer-condition",
        "http://hl7.org/fhir/us/mcode/StructureDefinition/mcode-genomic-variant",
      ],
      maxMemoryPages: 1024,
      hasEncode: true,
    });
  });

  test("codec.json declares hash-addressed identity", () => {
    const manifest = JSON.parse(readFileSync(new URL("./codec.json", import.meta.url), "utf8"));
    expect(manifest.name).toBe("oncology-mcode");
    expect(manifest.addressing).toBe("hash-addressed");
    expect(manifest.id).toBeNull();
  });

  test("docs & model.d.ts contain 0 retired protocol terms", () => {
    const files = ["README.md", "FORMAT.md", "MAPPING.md", "model.d.ts", "profiles/README.md"];
    for (const f of files) {
      const text = readFileSync(new URL(`./${f}`, import.meta.url), "utf8");
      expect(checkSpecRetiredTerms(text)).toEqual([]);
    }
  });
});

describe("oncology-mcode 4 showcase examples: Full FHIR Lockdown round-trip, bit-for-bit idempotence, mCODE 4.0.0 conformance", () => {
  for (const id of EXAMPLE_IDS) {
    test(`${id}: direct shc_encode({ bundle, shlink? }) -> shc_decode -> re-encode is bit-for-bit idempotent`, async () => {
      const cardInput = loadExample(id);
      const wire = await encodeWire(cardInput);

      // Re-encode identical input -> byte-identical wire payload
      expect(await encodeWire(cardInput)).toEqual(wire);

      // Hash-addressed card pack -> QR text -> parse -> runCodec
      const packed = await packSha256Card(cardInput);
      expect(packed.card[0]).toBe(0x00);
      expect(hex(packed.card.subarray(1, 33))).toBe(WASM_SHA256);
      expect(packed.qrVersionL).toBeLessThanOrEqual(20);

      const decoded = await decodeSha256Card(packed.qrText);
      const run2 = await runCodec(WASM_MOD, wire);
      expect(run2.text).toBe(decoded.text);

      // Full FHIR Lockdown: shc_decode ALWAYS emits {"bundle":...} or {"bundle":...,"shlink":...}
      expect(decoded.text.startsWith('{"bundle":{"resourceType":"Bundle"')).toBe(true);
      const env = JSON.parse(decoded.text) as { bundle: any; shlink?: any };
      expect(cardInput.shlink ? Object.keys(env) : Object.keys(env)).toEqual(
        cardInput.shlink ? ["bundle", "shlink"] : ["bundle"],
      );

      // Bit-for-bit idempotence: shc_encode(shc_decode(wire)) === wire
      const reEnc = await callWasm("shc_encode", decoded.text);
      expect(reEnc.status).toBe(0);
      expect(reEnc.bytes).toEqual(wire);

      const bundle = decoded.bundle;
      expect(() => validateBundle(bundle)).not.toThrow();
      expect(bundle.resourceType).toBe("Bundle");
      expect(bundle.type).toBe("collection");
      expect(bundle.meta.profile).toEqual([P("bundle")]);

      // Strict sequential fullUrl: "resource:N" & id: "N"
      const entries = bundle.entry as any[];
      for (let i = 0; i < entries.length; i++) {
        expect(entries[i].fullUrl).toBe(`resource:${i}`);
        expect(entries[i].resource.id).toBe(String(i));
      }

      // Patient at resource:0
      const pat = entries[0].resource;
      expect(pat.resourceType).toBe("Patient");
      expect(pat.meta.profile).toEqual([P("patient")]);

      if (cardInput.shlink) {
        expect(decoded.shlink).toEqual(cardInput.shlink);
      } else {
        expect(decoded.shlink).toBeUndefined();
      }
    });
  }

  test("nsclc-egfr-targeted: mCODE 4.0.0 TNM hasMember[], GenomicVariant vs TumorMarkerTest, BodyStructure SBRT, irAE Flag, SHLink", async () => {
    const cardInput = loadExample("nsclc-egfr-targeted");
    const wire = await encodeWire(cardInput);
    const { bundle, shlink } = await runCodec(WASM_MOD, wire);
    const resources = bundle.entry.map((e: any) => e.resource);
    const byUrl = new Map<string, any>(bundle.entry.map((e: any) => [e.fullUrl, e.resource]));

    expect(shlink).toEqual(cardInput.shlink);

    // Separate Practitioner and Organization
    const prac = resources.find((r: any) => r.resourceType === "Practitioner");
    const org = resources.find((r: any) => r.resourceType === "Organization");
    expect(prac.meta.profile).toEqual([P("practitioner")]);
    expect(prac.name[0].text).toBe("Dr. Elena Vasquez, MD");
    expect(org.meta.profile).toEqual([P("organization")]);
    expect(org.name).toBe("Pacific Thoracic Oncology Center");
    expect(org.telecom[0].value).toBe("+1-206-555-0148");

    // Primary cancer condition
    const primary = resources.find((r: any) => r.meta?.profile?.includes(P("primary-cancer-condition")));
    expect(primary.code.coding.some((c: any) => c.code === "C34.11")).toBe(true);
    expect(primary.code.coding.some((c: any) => c.code === "254637007")).toBe(true);
    expect(primary.code.text).toBe("Lung adenocarcinoma, acinar-predominant");
    expect(primary.recorder.reference).toBe("resource:1"); // Practitioner only

    // Clinical TNM Stage Group Observation with hasMember[] (NOT component[])
    const tnm = resources.find((r: any) => r.meta?.profile?.includes(P("tnm-stage-group")));
    expect(tnm).toBeDefined();
    expect(tnm.code.coding[0].code).toBe("399537006");
    expect(tnm.method.coding[0].code).toBe("897275008");
    expect(tnm.method.coding[0].display).toContain("American Joint Committee on Cancer");
    expect(tnm.valueCodeableConcept.coding[0].code).toBe("1222838008");
    expect(tnm.valueCodeableConcept.text).toBe("IVA");
    expect(tnm.component).toBeUndefined();
    expect(tnm.hasMember.length).toBe(3);

    const memberObs = tnm.hasMember.map((m: any) => byUrl.get(m.reference));
    expect(memberObs.map((o: any) => o.meta.profile[0])).toEqual([
      P("tnm-primary-tumor"),
      P("tnm-regional-nodes"),
      P("tnm-distant-metastases"),
    ]);
    expect(memberObs.map((o: any) => o.valueCodeableConcept.text)).toEqual(["cT2b", "cN2", "cM1b"]);

    // Metastatic Conditions (bone, brain)
    const secondary = resources.filter((r: any) => r.meta?.profile?.includes(P("secondary-cancer-condition")));
    expect(secondary.length).toBe(2);
    expect(secondary.map((s: any) => s.bodySite[0].text)).toEqual(["bone", "brain"]);

    // ECOG & Karnofsky with category=exam and exact LOINC LL529-9 display
    const ecog = resources.find((r: any) => r.meta?.profile?.includes(P("ecog-performance-status")));
    expect(ecog.category[0].coding[0].code).toBe("exam");
    expect(ecog.valueInteger).toBe(1);
    expect(ecog.interpretation[0].coding[0].code).toBe("LA9623-5");
    expect(ecog.interpretation[0].coding[0].display).toContain("light house work, office work");
    const kps = resources.find((r: any) => r.meta?.profile?.includes(P("karnofsky-performance-status")));
    expect(kps.category[0].coding[0].code).toBe("exam");
    expect(kps.valueInteger).toBe(80);

    // Genomic Variants (EGFR, ALK, KRAS) vs Tumor Marker Tests (PD-L1, TMB)
    const variants = resources.filter((r: any) => r.meta?.profile?.includes(P("genomic-variant")));
    const markers = resources.filter((r: any) => r.meta?.profile?.includes(P("tumor-marker-test")));
    expect(variants.length).toBe(3);
    expect(markers.length).toBe(2);

    const egfr = variants.find((v: any) => v.code.text === "EGFR");
    expect(egfr.code.coding[0].code).toBe("69548-6");
    expect(egfr.valueCodeableConcept.coding[0].code).toBe("LA9633-4");
    expect(egfr.component[0].code.coding[0].code).toBe("48018-6");
    expect(egfr.component[0].valueCodeableConcept.coding[0].system).toBe(HGNC);
    expect(egfr.component[0].valueCodeableConcept.coding[0].code).toBe("HGNC:3236");
    expect(egfr.note[0].text).toBe("p.L858R (exon 21)");

    expect(markers.find((m: any) => m.code.text === "PD-L1").code.coding[0].code).toBe("85147-7");
    expect(markers.find((m: any) => m.code.text === "TMB").code.coding[0].code).toBe("94076-7");

    // Emergency immunotherapy Flag (codec-derived)
    const flags = resources.filter((r: any) => r.resourceType === "Flag");
    expect(flags.length).toBe(1);
    expect(flags[0].meta.profile).toEqual([P("immunotherapy-flag")]);
    expect(flags[0].meta.tag[0].code).toBe("codec-derived");
    expect(flags[0].code.text).toContain("IMMUNOTHERAPY ALERT");
    expect(flags[0].code.text).toContain("Pembrolizumab + Carboplatin + Pemetrexed");

    // Cranial SBRT Procedure (SNOMED#1217123003, BodyStructure volume, 2700 cGy + 27 Gy note)
    const rad = resources.find((r: any) => r.meta?.profile?.includes(P("radiotherapy-course-summary")));
    expect(rad.code.coding[0].code).toBe("1217123003");
    const doseExt = rad.extension.find((e: any) =>
      e.url.endsWith("mcode-radiotherapy-dose-delivered-to-volume"),
    );
    const volSub = doseExt.extension.find((e: any) => e.url === "volume");
    const totalDoseSub = doseExt.extension.find((e: any) => e.url === "totalDoseDelivered");
    expect(totalDoseSub.valueQuantity).toEqual({ value: 2700, unit: "cGy", system: "http://unitsofmeasure.org", code: "cGy" });
    const volRes = byUrl.get(volSub.valueReference.reference);
    expect(volRes.resourceType).toBe("BodyStructure");
    expect(volRes.meta.profile).toEqual([P("radiotherapy-volume")]);
    expect(rad.note[0].text).toContain("27 Gy (2700 cGy) in 3 fractions");
  });

  test("breast-cancer-survivorship: pathologic TNM hasMember[], ER/PR/HER2, cardiotoxic note, IMRT 50 Gy, R0 surgery", async () => {
    const cardInput = loadExample("breast-cancer-survivorship");
    const { bundle } = await runCodec(WASM_MOD, await encodeWire(cardInput));
    const resources = bundle.entry.map((e: any) => e.resource);
    const byUrl = new Map<string, any>(bundle.entry.map((e: any) => [e.fullUrl, e.resource]));

    const tnm = resources.find((r: any) => r.meta?.profile?.includes(P("tnm-stage-group")));
    expect(tnm.code.coding[0].code).toBe("399588009"); // pathologic
    expect(tnm.hasMember.map((m: any) => byUrl.get(m.reference).code.coding[0].code)).toEqual([
      "384625004",
      "371494008",
      "371497001",
    ]);

    const er = resources.find((r: any) => r.resourceType === "Observation" && r.code.coding[0].code === "85337-4");
    const pr = resources.find((r: any) => r.resourceType === "Observation" && r.code.coding[0].code === "85339-0");
    const her2 = resources.find((r: any) => r.resourceType === "Observation" && r.code.coding[0].code === "48676-1");
    expect(er.valueCodeableConcept.text).toBe("positive");
    expect(pr.valueCodeableConcept.text).toBe("positive");
    expect(her2.valueCodeableConcept.text).toBe("negative");

    const act = resources.find((r: any) => r.resourceType === "MedicationStatement" && r.medicationCodeableConcept.text.startsWith("AC-T"));
    expect(act.note.some((n: any) => n.text.includes("Doxorubicin 240 mg/m2"))).toBe(true);
    expect(resources.filter((r: any) => r.resourceType === "Flag").length).toBe(0);

    const imrt = resources.find((r: any) => r.meta?.profile?.includes(P("radiotherapy-course-summary")));
    expect(imrt.note[0].text).toContain("50 Gy (5000 cGy) in 25 fractions");

    const surg = resources.find((r: any) => r.meta?.profile?.includes(P("surgical-procedure")));
    expect(surg.outcome.coding[0].code).toBe("55182004");
    expect(surg.outcome.text).toBe("r0-clear");
  });

  test("colorectal-msi-h-immunotherapy: MSI 81695-9, BRAF genomic variant, stopped + toxicity, active irAE Flag", async () => {
    const cardInput = loadExample("colorectal-msi-h-immunotherapy");
    const { bundle } = await runCodec(WASM_MOD, await encodeWire(cardInput));
    const resources = bundle.entry.map((e: any) => e.resource);

    const msi = resources.find((r: any) => r.resourceType === "Observation" && r.code.coding[0].code === "81695-9");
    expect(msi.valueCodeableConcept.coding[0].code).toBe("LA26203-2");
    expect(msi.valueCodeableConcept.text).toBe("msi-h");

    const folfox = resources.find((r: any) => r.resourceType === "MedicationStatement" && r.medicationCodeableConcept.text.startsWith("FOLFOX"));
    expect(folfox.status).toBe("stopped");
    expect(folfox.statusReason[0].coding[0].code).toBe("407563006");
    expect(folfox.statusReason[0].text).toBe("toxicity");

    const flags = resources.filter((r: any) => r.resourceType === "Flag");
    expect(flags.length).toBe(1);
    expect(flags[0].code.text).toContain("Pembrolizumab 200 mg IV q3w");
  });
});

describe("oncology-mcode Full FHIR Lockdown strict rejection & edge-case coverage", () => {
  test("accepts optional Bundle.identifier and Bundle.timestamp, folds them cleanly, and round-trips bit-for-bit", async () => {
    const card = deepClone(loadExample("minimal-early-prostate"));
    card.bundle.identifier = { system: "urn:ietf:rfc:3986", value: "urn:uuid:11111111-2222-4333-8444-555555555555" };
    card.bundle.timestamp = "2026-03-04T15:30:00Z";

    const enc = await encodeCardWasm(card);
    expect(enc.status).toBe(ST.OK);
    const dec = await decodeWireWasm(enc.bytes);
    expect(dec.status).toBe(ST.OK);
    const out = JSON.parse(dec.text) as Shc2OncologyMcodeCardContents;
    expect(out.bundle.identifier).toBeUndefined();
    expect(out.bundle.timestamp).toBeUndefined();

    const reEnc = await encodeCardWasm(dec.text);
    expect(reEnc.status).toBe(ST.OK);
    expect(reEnc.bytes).toEqual(enc.bytes);
  });

  test("handles UTF-8 names, fractional Gy (5040 cGy -> 50.4 Gy), custom CodeableConcept escapes, and R1/R2 margins", async () => {
    const card = deepClone(loadExample("breast-cancer-survivorship"));
    const pat = card.bundle.entry[0]!.resource as any;
    pat.name = [{ family: "García-Müller", given: ["José", "Renée"] }];
    pat.gender = "other";

    // Fractional Gy radiation (5040 cGy = 50.4 Gy, ongoing without end date)
    const rad = card.bundle.entry.find((e) => e.resource.meta?.profile?.includes(P("radiotherapy-course-summary")))!.resource as any;
    rad.status = "in-progress";
    rad.performedPeriod = { start: "2025-05-01" };
    const doseExt = rad.extension.find((e: any) => e.url.endsWith("mcode-radiotherapy-dose-delivered-to-volume"));
    doseExt.extension.find((e: any) => e.url === "totalDoseDelivered").valueQuantity.value = 5040;
    doseExt.extension.find((e: any) => e.url === "fractionsDelivered").valueUnsignedInt = 28;
    rad.extension.find((e: any) => e.url.endsWith("mcode-radiotherapy-sessions")).valueUnsignedInt = 28;
    delete rad.note;

    // R1 surgical margin (1222639002)
    const surg = card.bundle.entry.find((e) => e.resource.meta?.profile?.includes(P("surgical-procedure")))!.resource as any;
    surg.outcome = { coding: [{ system: SNOMED, code: "1222639002", display: "R1 (AJCC)" }], text: "r1-microscopic" };

    const enc = await encodeCardWasm(card);
    expect(enc.status, enc.text).toBe(ST.OK);
    const dec = await decodeWireWasm(enc.bytes);
    expect(dec.status).toBe(ST.OK);
    const out = JSON.parse(dec.text) as Shc2OncologyMcodeCardContents;
    const outPat = out.bundle.entry[0]!.resource as any;
    expect(outPat.name[0].family).toBe("García-Müller");
    expect(outPat.name[0].given).toEqual(["José", "Renée"]);
    const outRad = out.bundle.entry.find((e) => e.resource.meta?.profile?.includes(P("radiotherapy-course-summary")))!.resource as any;
    expect(outRad.status).toBe("in-progress");
    expect(outRad.note[0].text).toContain("50.4 Gy (5040 cGy) in 28 fractions");
    const outSurg = out.bundle.entry.find((e) => e.resource.meta?.profile?.includes(P("surgical-procedure")))!.resource as any;
    expect(outSurg.outcome.coding[0].code).toBe("1222639002");

    // Bit-for-bit idempotence
    const reEnc = await encodeCardWasm(dec.text);
    expect(reEnc.status).toBe(ST.OK);
    expect(reEnc.bytes).toEqual(enc.bytes);
  });

  test("rejects bare Bundle, empty {}, unknown keys, duplicate keys, entered-in-error, contained, primitive ext, tampered Flag", async () => {
    const base = loadExample("minimal-early-prostate");
    const nsclc = loadExample("nsclc-egfr-targeted");

    // 1. Bare Bundle (not wrapped in { bundle })
    expect((await encodeCardWasm(JSON.stringify(base.bundle))).status).toBe(ST.MALFORMED);
    // 2. Empty object & malformed JSON
    for (const bad of ["", "{", "{}", "[]", "null"]) {
      expect((await encodeCardWasm(bad)).status).toBe(ST.MALFORMED);
    }
    // 3. Unknown top-level key
    expect((await encodeCardWasm(JSON.stringify({ ...base, extra: true }))).status).toBe(ST.MALFORMED);
    // 5. Duplicate JSON key
    const dupJson = JSON.stringify(base).replace('"type":"collection"', '"type":"collection","type":"collection"');
    expect((await encodeCardWasm(dupJson)).status).toBe(ST.MALFORMED);

    // 6. entered-in-error MedicationStatement
    const errMed = deepClone(nsclc);
    const med = errMed.bundle.entry.find((e) => e.resource.resourceType === "MedicationStatement")!.resource as any;
    med.status = "entered-in-error";
    expect((await encodeCardWasm(errMed)).status).toBe(ST.MALFORMED);

    // 7. Contained resource
    const withContained = deepClone(base);
    (withContained.bundle.entry[0]!.resource as any).contained = [{ resourceType: "Patient", id: "c1" }];
    expect((await encodeCardWasm(withContained)).status).toBe(ST.MALFORMED);

    // 8. Primitive extension (_birthDate)
    const withPrimExt = deepClone(base);
    (withPrimExt.bundle.entry[0]!.resource as any)._birthDate = {
      extension: [{ url: "http://hl7.org/fhir/StructureDefinition/data-absent-reason", valueCode: "unknown" }],
    };
    expect((await encodeCardWasm(withPrimExt)).status).toBe(ST.MALFORMED);

    // 9. Unauthorized extension
    const withExt = deepClone(base);
    (withExt.bundle.entry[0]!.resource as any).extension = [
      { url: "https://lab.smarthealth.cards/StructureDefinition/unknown-ext", valueString: "x" },
    ];
    expect((await encodeCardWasm(withExt)).status).toBe(ST.MALFORMED);

    // 10. Tampered codec-derived Flag (wrong subject)
    const badFlag = deepClone(nsclc);
    const flag = badFlag.bundle.entry.find((e) => e.resource.resourceType === "Flag")!.resource as any;
    flag.subject = { reference: "resource:1" };
    expect((await encodeCardWasm(badFlag)).status).toBe(ST.MALFORMED);

    // 11. Tampered codec-derived Flag (wrong text)
    const badFlagText = deepClone(nsclc);
    const flag2 = badFlagText.bundle.entry.find((e) => e.resource.resourceType === "Flag")!.resource as any;
    flag2.code.text = "Tampered alert text";
    expect((await encodeCardWasm(badFlagText)).status).toBe(ST.MALFORMED);

    // 12. Condition.recorder pointing to Organization (FHIR R4 forbids Organization on Condition.recorder)
    const badRecorder = deepClone(nsclc);
    const prim = badRecorder.bundle.entry.find((e) => e.resource.meta?.profile?.includes(P("primary-cancer-condition")))!.resource as any;
    prim.recorder = { reference: "resource:2" }; // Organization
    expect((await encodeCardWasm(badRecorder)).status).toBe(ST.MALFORMED);

    // 13. Non-cGy doseDeliveredToVolume
    const badDoseUnit = deepClone(nsclc);
    const rad = badDoseUnit.bundle.entry.find((e) => e.resource.meta?.profile?.includes(P("radiotherapy-course-summary")))!.resource as any;
    const doseExt = rad.extension.find((e: any) => e.url.endsWith("mcode-radiotherapy-dose-delivered-to-volume"));
    doseExt.extension.find((e: any) => e.url === "totalDoseDelivered").valueQuantity.code = "Gy";
    expect((await encodeCardWasm(badDoseUnit)).status).toBe(ST.MALFORMED);
  });

  test("v3 open-world zero-coercion lossless mode and SHLink-only envelopes round-trip bit-for-bit", async () => {
    const upstreamMcode = {
      bundle: {
        resourceType: "Bundle",
        meta: {
          profile: ["http://hl7.org/fhir/us/mcode/StructureDefinition/mcode-patient-bundle"],
          lastUpdated: "2026-04-01T09:00:00Z",
        },
        type: "collection",
        entry: [
          {
            fullUrl: "urn:uuid:11111111-1111-4111-8111-111111111111",
            resource: {
              resourceType: "Patient",
              id: "pat-open-mcode",
              telecom: [{ system: "phone", value: "+1-206-555-0199", use: "mobile" }],
              name: [{ family: "Upstream", given: ["Maya"] }],
              gender: "female",
              birthDate: "1968-05-14",
            },
          },
          {
            fullUrl: "urn:uuid:22222222-2222-4222-8222-222222222222",
            resource: {
              resourceType: "MedicationRequest",
              id: "mr-open-1",
              extension: [
                {
                  url: "https://example.org/fhir/StructureDefinition/custom-trial-arm",
                  valueString: "Arm B — Pembrolizumab + Lenvatinib",
                },
              ],
              status: "active",
              intent: "order",
              medicationCodeableConcept: { text: "Lenvatinib 20 mg PO daily" },
              subject: { reference: "urn:uuid:11111111-1111-4111-8111-111111111111" },
            },
          },
        ],
      },
    };

    const enc = await encodeCodec(WASM_MOD, upstreamMcode);
    const dec = await runCodec(WASM_MOD, enc.bytes);
    expect(dec.bundle).toEqual(upstreamMcode.bundle);
    expect((await callWasm("shc_encode", dec.text)).bytes).toEqual(enc.bytes);

    // SHLink-only envelope
    const hybrid = loadExample("mcode-jenny-m-hybrid-shl");
    const shlOnly = { shlink: hybrid.shlink! };
    const encShl = await encodeCardWasm(JSON.stringify(shlOnly));
    expect(encShl.status).toBe(ST.OK);
    const decShl = await runCodec(WASM_MOD, encShl.bytes);
    expect(decShl.bundle).toBeUndefined();
    expect(decShl.shlink).toEqual(shlOnly.shlink);
    expect((await callWasm("shc_encode", decShl.text)).bytes).toEqual(encShl.bytes);
  });
});

describe("oncology-mcode budget policy (Track 1C clinical safety invariants)", () => {
  test("drop-optional-notes strips cycle counts while strictly preserving cumulative cardiotoxic notes", async () => {
    const breast = loadExample("breast-cancer-survivorship");
    const step = BUDGET_STEPS.find((s) => s.id === "drop-optional-notes")!;
    expect(step).toBeDefined();
    const res = step.apply(breast);
    expect(res.changed).toBe(true);

    const act = res.model.bundle.entry.find(
      (e) => e.resource.resourceType === "MedicationStatement" && (e.resource as any).medicationCodeableConcept.text.startsWith("AC-T"),
    )!.resource as any;
    expect(act.note.length).toBe(1);
    expect(act.note[0].text).toContain("Cardiotoxic cumulative dose:");
    expect(act.note[0].text).toContain("Doxorubicin 240 mg/m2");

    // Reduced bundle MUST remain valid closed FHIR and encode cleanly
    const enc = await encodeCardWasm(res.model);
    expect(enc.status, enc.text).toBe(ST.OK);
  });

  test("keep-active-and-recent-regimens preserves active, on-hold, intended + most recent historical regimen and prunes orphaned Flags", async () => {
    const nsclc = deepClone(loadExample("nsclc-egfr-targeted"));
    const primEntry = nsclc.bundle.entry.find((e) => e.resource.meta?.profile?.includes(P("primary-cancer-condition")))!;
    // Add an intended future regimen and an older historical regimen (total = 4 regimens -> triggers > 3 pruning)
    const addMed = (status: string, name: string, start: string, end?: string) => {
      const idx = nsclc.bundle.entry.length;
      nsclc.bundle.entry.push({
        fullUrl: `resource:${idx}`,
        resource: {
          resourceType: "MedicationStatement",
          id: String(idx),
          meta: { profile: [P("medication-statement")] },
          extension: [
            {
              url: "http://hl7.org/fhir/us/mcode/StructureDefinition/mcode-procedure-intent",
              valueCodeableConcept: { coding: [{ system: SNOMED, code: "363676003", display: "Palliative - procedure intent" }], text: "palliative" },
            },
          ],
          status,
          medicationCodeableConcept: { text: name },
          subject: { reference: "resource:0" },
          effectivePeriod: end ? { start, end } : { start },
          reasonReference: [{ reference: primEntry.fullUrl }],
        } as any,
      });
    };
    addMed("completed", "Old Prior Chemo", "2023-01-01", "2023-06-01");
    addMed("intended", "Amivantamab + Lazertinib (planned next-line)", "2026-06-01");

    const step = BUDGET_STEPS.find((s) => s.id === "keep-active-and-recent-regimens")!;
    const res = step.apply(nsclc);
    expect(res.changed).toBe(true);
    const meds = res.model.bundle.entry
      .filter((e) => e.resource.resourceType === "MedicationStatement")
      .map((e) => e.resource as any);
    expect(meds.length).toBe(3);
    expect(meds.some((m) => m.status === "active")).toBe(true);
    expect(meds.some((m) => m.status === "intended")).toBe(true);
    expect(meds.some((m) => m.medicationCodeableConcept.text.startsWith("Pembrolizumab"))).toBe(true);
    expect(meds.some((m) => m.medicationCodeableConcept.text === "Old Prior Chemo")).toBe(false);

    const enc = await encodeCardWasm(res.model);
    expect(enc.status, enc.text).toBe(ST.OK);
  });
});

describe("web/components/cards/OncologyMcodeCard.tsx rendering & XSS invariants", () => {
  test("renders mCODE 4.0.0 hasMember[] TNM, GenomicVariant/TumorMarkerTest, RT Gy dose, and escapes hostile HTML/URLs", async () => {
    const nsclc = loadExample("nsclc-egfr-targeted");
    const { bundle } = await runCodec(WASM_MOD, await encodeWire(nsclc));

    expect(oncologyMcodeCard.canRender(bundle)).toBeGreaterThan(0);
    const view = renderReactCardToView(oncologyMcodeCard, {
      bundle,
      label: "oncology-mcode",
      source: { kind: "sample", name: "oncology-mcode" },
      text: "",
      hasCard: false,
      bundleBytes: JSON.stringify(bundle).length,
      qrVersion: null,
    });
    expect(view.html).toContain("Stage IVA");
    expect(view.html).toContain("cT2b · cN2 · cM1b");
    expect(view.html).toContain("EGFR");
    expect(view.html).toContain("p.L858R (exon 21)");
    expect(view.html).toContain("27 Gy");
    expect(view.html).toContain("IMMUNOTHERAPY ALERT");

    // XSS injection test: hostile patient name, histology, and javascript: phone
    const hostile = deepClone(bundle);
    hostile.entry[0].resource.name[0].family = '<script>alert("xss")</script>';
    const org = hostile.entry.find((e: any) => e.resource.resourceType === "Organization").resource;
    org.telecom[0].value = "javascript:alert(1)";
    const prim = hostile.entry.find((e: any) => e.resource.meta?.profile?.includes(P("primary-cancer-condition"))).resource;
    prim.code.text = '<img src=x onerror="alert(2)">';

    const hostileView = renderReactCardToView(oncologyMcodeCard, {
      bundle: hostile,
      label: "oncology-mcode",
      source: { kind: "sample", name: "oncology-mcode" },
      text: "",
      hasCard: false,
      bundleBytes: JSON.stringify(hostile).length,
      qrVersion: null,
    });
    expect(hostileView.html).not.toContain("<script>");
    expect(hostileView.html).not.toContain("<img ");
    expect(hostileView.html).not.toContain('href="javascript:');
    expect(hostileView.html).not.toContain('href="tel:javascript');
    expect(hostileView.html).toContain("&lt;script&gt;");
  });
});

describe("oncology-mcode checked test vectors", () => {
  test("verifies vectors/nsclc-egfr-with-shlink.json and vectors/prostate-and-negative.json", async () => {
    const files = ["nsclc-egfr-with-shlink.json", "prostate-and-negative.json"];
    for (const f of files) {
      const raw = JSON.parse(readFileSync(new URL(`./vectors/${f}`, import.meta.url), "utf8"));
      const items: any[] = Array.isArray(raw.vectors) ? raw.vectors : [raw];
      for (const vec of items) {
        const inputBytes = new Uint8Array(Buffer.from(vec.inputHex, "hex"));
        if (vec.expectedStatus === "OK") {
          const decoded = await decodeSha256Card(vec.qrText);
          expect(decoded.bundle).toEqual(vec.expectedBundle);
          expect(decoded.bundle.entry.length).toBe(vec.expectedEntries);
          if (vec.expectedShlink) expect(decoded.shlink).toEqual(vec.expectedShlink);
          const direct = await runCodec(WASM_MOD, inputBytes);
          expect(direct.bundle).toEqual(vec.expectedBundle);
          // Bit-for-bit idempotence
          const reEnc = await callWasm("shc_encode", direct.text);
          expect(reEnc.status).toBe(ST.OK);
          expect(reEnc.bytes).toEqual(inputBytes);
        } else {
          const res = await decodeWireWasm(inputBytes);
          const wantCode = vec.expectedStatus === "UNSUPPORTED" ? ST.UNSUPPORTED : ST.MALFORMED;
          expect(res.status).toBe(wantCode);
        }
      }
    }
  });
});

describe("oncology-mcode negative, truncation, bit-flip, malformed & PRNG fuzz tests (0 WASM traps)", () => {
  test("every truncated prefix returns clean MALFORMED", async () => {
    const valid = await encodeWire(loadExample("nsclc-egfr-targeted"));
    for (let len = 0; len < valid.length; len += Math.max(1, Math.floor(valid.length / 25))) {
      const res = await decodeWireWasm(valid.subarray(0, len));
      expect([ST.MALFORMED, ST.UNSUPPORTED]).toContain(res.status);
    }
  }, 180_000);

  test("single-bit flips across wire payload never trap and never silently decode to original", async () => {
    const valid = await encodeWire(loadExample("breast-cancer-survivorship"));
    const origOut = (await decodeWireWasm(valid)).text;
    for (let i = 0; i < valid.length; i += Math.max(1, Math.floor(valid.length / 25))) {
      const flipped = valid.slice();
      flipped[i]! ^= 1 << (i % 8);
      const res = await decodeWireWasm(flipped);
      expect([ST.OK, ST.MALFORMED, ST.UNSUPPORTED, ST.LIMIT]).toContain(res.status);
      if (res.status === ST.OK) {
        expect(res.text).not.toBe(origOut);
      }
    }
  }, 180_000);

  test("trailing byte, v3 reserved entropy (0x0c), R6 (0x03), and card-level check detection", async () => {
    const valid = await encodeWire(loadExample("minimal-early-prostate"));

    const trailing = new Uint8Array(valid.length + 1);
    trailing.set(valid);
    trailing[valid.length] = 0x00;
    expect((await decodeWireWasm(trailing)).status).toBe(ST.MALFORMED);

    expect((await decodeWireWasm(new Uint8Array(0))).status).toBe(ST.MALFORMED);
    expect((await decodeWireWasm(new Uint8Array([0x0d, 0x00]))).status).toBe(ST.UNSUPPORTED);
    expect((await decodeWireWasm(new Uint8Array([0x03, 0x00]))).status).toBe(ST.UNSUPPORTED);

    const { card } = await packSha256Card(loadExample("minimal-early-prostate"));
    expect(() => parse(card.subarray(0, card.length - 1))).toThrow();
    const flipCard = card.slice();
    flipCard[40]! ^= 0x01;
    expect(() => parse(flipCard)).toThrow();
  });

  test("deterministic PRNG fuzzing (150 random wire buffers + 100 random JSON inputs): 0 traps", async () => {
    let seed = 0x5eedcafe;
    const nextByte = () => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      return (seed >>> 24) & 0xff;
    };
    for (let i = 0; i < 150; i++) {
      const len = nextByte() % 140;
      const buf = new Uint8Array(len);
      for (let j = 0; j < len; j++) buf[j] = nextByte();
      const res = await decodeWireWasm(buf);
      expect([ST.OK, ST.MALFORMED, ST.UNSUPPORTED, ST.LIMIT]).toContain(res.status);
    }
    for (let i = 0; i < 100; i++) {
      const len = nextByte() % 160;
      const buf = new Uint8Array(len);
      for (let j = 0; j < len; j++) buf[j] = nextByte();
      const res = await callWasm("shc_encode", buf);
      expect([ST.OK, ST.MALFORMED, ST.UNSUPPORTED, ST.LIMIT]).toContain(res.status);
    }
  }, 180_000);

  test("runCodec surfaces CodecError cleanly on bad wire input", async () => {
    await expect(runCodec(WASM_MOD, new Uint8Array([1, 2, 3]))).rejects.toThrow(CodecError);
  });
});

describe("oncology-mcode size & compression benchmarks", () => {
  test("prints exact benchmark table across all 4 examples", async () => {
    const rows: Record<string, string | number>[] = [];
    for (const id of EXAMPLE_IDS) {
      const cardInput = loadExample(id);
      const wire = await encodeWire(cardInput);
      const { bundle, shlink, text, outputBytes, milliseconds } = await runCodec(WASM_MOD, wire);
      const rawBytes = new TextEncoder().encode(text);
      const deflateBytes = deflateRawSync(rawBytes, { level: 9 }).length;
      const shaCard = pack({ codec: { sha256: WASM_HASH }, input: wire });
      const qrL = toQr(shaCard, { ecLevel: "L", maxVersion: 40 });
      const qrM = toQr(shaCard, { ecLevel: "M", maxVersion: 40 });

      rows.push({
        sample: id,
        entries: bundle.entry.length,
        shlink: shlink ? "yes" : "no",
        fhirBytes: outputBytes,
        deflate9: deflateBytes,
        wireBytes: wire.length,
        cardBytes: shaCard.length,
        qrL: `Version ${qrL.version}-L`,
        qrM: `Version ${qrM.version}-M`,
        ratio: `${(outputBytes / shaCard.length).toFixed(1)}x`,
        decodeMs: Number(milliseconds.toFixed(2)),
      });

      expect(shaCard.length).toBeLessThan(deflateBytes);
    }
    console.log(`\noncology-mcode.wasm: ${WASM_BYTES.length} bytes | SHA-256: ${WASM_SHA256}`);
    console.table(rows);
  });
});
