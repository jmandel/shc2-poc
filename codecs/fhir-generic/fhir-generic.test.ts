import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { brotliCompressSync, deflateRawSync, gzipSync } from "node:zlib";
import { auditWasm } from "../../src/wasm-audit.ts";
import { callCodecExport, CodecError, encodeCodec, readCodecInfo, runCodec } from "../../src/host.ts";
import { runCodecIsolated } from "../../src/worker-host.ts";
import { pack } from "../../src/card.ts";
import { toQr } from "../../src/transport.ts";
import { prepareBundle } from "./prepare.ts";

const FLAG_HAS_BUNDLE = 0x01;
const FLAG_HAS_SHLINK = 0x02;
const FLAG_RAW_UNCOMPRESSED = 0x04;
const FLAG_COLFHIR = 0x08;

const HERE = dirname(fileURLToPath(import.meta.url));
const wasmBytes = new Uint8Array(readFileSync(join(HERE, "fhir-generic.wasm")));
const wasmMod = new WebAssembly.Module(wasmBytes);
const dictBytes = new Uint8Array(readFileSync(join(HERE, "fhir112k.dict")));
const te = new TextEncoder();

function prepareGenericInput(input: any, preserveIds = false): { value: any; bundleJsonBytes: number } {
  if (input && typeof input === "object" && input.bundle) {
    const prepared = prepareBundle(input.bundle, { preserveIds }).bundle;
    return { value: { ...input, bundle: prepared }, bundleJsonBytes: te.encode(JSON.stringify(prepared)).length };
  }
  return { value: input, bundleJsonBytes: 0 };
}

async function encodeGenericPayload(input: any, opts?: { preserveIds?: boolean }): Promise<Uint8Array> {
  const { value } = prepareGenericInput(input, opts?.preserveIds ?? false);
  return (await encodeCodec(wasmMod, value)).bytes;
}

function encodeRawBundle(bundle: any, opts?: { preserveIds?: boolean }): Uint8Array {
  const prepared = prepareBundle(bundle, { preserveIds: opts?.preserveIds ?? false }).bundle;
  const json = te.encode(JSON.stringify(prepared));
  const out = new Uint8Array(1 + json.length);
  out[0] = FLAG_HAS_BUNDLE | FLAG_RAW_UNCOMPRESSED;
  out.set(json, 1);
  return out;
}

const EXAMPLE_NAMES = [
  "childhood-immunizations-2020",
  "immunization-4doses",
  "lab-bmp-cbc",
  "r5-medication-summary",
  "ips-with-urls",
  "shlink-only",
] as const;

function loadExample(name: string): any {
  return JSON.parse(readFileSync(join(HERE, "examples", `${name}.json`), "utf8"));
}

describe("fhir-generic WASM ABI v0.2 & security audit", () => {
  test("passes auditWasm with 0 violations, 0 imports, 0 SIMD, <= 1024 max memory pages", async () => {
    const audit = auditWasm(wasmBytes, { mode: "codec" });
    expect(audit.violations).toEqual([]);
    expect(audit.memoryMaxPages).toBe(1024);

    const mod = await WebAssembly.compile(wasmBytes);
    expect(WebAssembly.Module.imports(mod)).toEqual([]);
    const exports = WebAssembly.Module.exports(mod)
      .map((e) => e.name)
      .sort();
    expect(exports).toEqual(["memory", "shc_alloc", "shc_decode", "shc_encode", "shc_info"]);

    expect(dictBytes.length).toBe(114_688);
    expect(wasmBytes.length).toBeLessThan(2 * 1024 * 1024);

    const gz = gzipSync(wasmBytes, { level: 9 }).length;
    const br = brotliCompressSync(wasmBytes).length;
    console.log(
      `[fhir-generic.wasm] raw=${wasmBytes.length} B, gzip=${gz} B, brotli=${br} B, functions=${audit.functionCount}, instructions=${audit.instructionCount}`,
    );
  });

  test("exports valid static shc_info() metadata JSON", async () => {
    const info = await readCodecInfo(wasmBytes);
    expect(info).toEqual({
      abi: "0.2",
      name: "fhir-generic",
      version: "2.0.0",
      fhirVersion: "any",
      bundleType: "any",
      canonical: false,
      preserveOriginalIds: true,
      maxMemoryPages: 1024,
      hasEncode: true,
    });
  });
});

describe("deep resource:# reference rewrite engine (prepareBundle)", () => {
  test("rewrites full HTTP URLs, relative Type/id, ./Type/id, /_history/v, nested Composition.section[].entry[], while preserving #contained and external URLs", () => {
    const ips = loadExample("ips-with-urls").bundle;
    const origSnapshot = JSON.stringify(ips);
    const { bundle, stats } = prepareBundle(ips);

    // Original input must not be mutated
    expect(JSON.stringify(ips)).toBe(origSnapshot);

    // All 6 entries mapped to resource:0..5 and ids stripped
    expect(stats.rewrittenEntries).toBe(6);
    expect(stats.strippedIds).toBe(6);
    expect(stats.rewrittenRefs).toBe(9);
    expect(stats.savedBytes).toBeGreaterThan(500);

    for (let i = 0; i < 6; i++) {
      expect(bundle.entry[i].fullUrl).toBe(`resource:${i}`);
      expect(bundle.entry[i].resource.id).toBeUndefined();
    }

    // Composition references rewritten (subject + 4 section entries)
    const comp = bundle.entry[0].resource;
    expect(comp.subject.reference).toBe("resource:1");
    expect(comp.section[0].entry[0].reference).toBe("resource:2");
    expect(comp.section[1].entry[0].reference).toBe("resource:3");
    expect(comp.section[2].entry[0].reference).toBe("resource:4");
    expect(comp.section[3].entry[0].reference).toBe("resource:5");

    // #contained reference, contained[].id, and external URL preserved intact!
    expect(comp.author[0].reference).toBe("#author-prac-1");
    expect(comp.contained[0].id).toBe("author-prac-1");
    expect(comp.author[1].reference).toBe("https://external.directory.example.org/Organization/org-999");

    // Clinical resources' patient/subject refs (full URL, relative Type/id, /_history/3, ./Type/id) -> resource:1
    expect(bundle.entry[2].resource.patient.reference).toBe("resource:1");
    expect(bundle.entry[3].resource.subject.reference).toBe("resource:1");
    expect(bundle.entry[4].resource.subject.reference).toBe("resource:1");
    expect(bundle.entry[5].resource.patient.reference).toBe("resource:1");

    // Bundle-level metadata preserved
    expect(bundle.type).toBe("document");
    expect(bundle.timestamp).toBe("2026-03-18T16:45:00Z");
    expect(bundle.link).toEqual([{ relation: "self", url: "https://ehr.example.org/fhir/Bundle/ips-summary-20260318" }]);

    // Idempotent when applied a second time
    const second = prepareBundle(bundle);
    expect(second.stats).toEqual({ rewrittenEntries: 0, rewrittenRefs: 0, strippedIds: 0, savedBytes: 0 });
    expect(second.bundle).toEqual(bundle);
  });

  test("rewrites urn:uuid:, R5 medication.reference.reference, extension[].valueReference, hasMember[], and Provenance.target[]", () => {
    const r5 = loadExample("r5-medication-summary").bundle;
    const { bundle: r5Prep, stats: r5Stats } = prepareBundle(r5);
    expect(r5Stats.rewrittenEntries).toBe(5);
    expect(r5Stats.strippedIds).toBe(5);
    expect(r5Prep.entry[1].resource.subject.reference).toBe("resource:0");
    // R5 MedicationRequest.reason[].reference.reference
    expect(r5Prep.entry[3].resource.reason[0].reference.reference).toBe("resource:1");
    // R5 MedicationRequest.medication.reference.reference
    expect(r5Prep.entry[4].resource.medication.reference.reference).toBe("resource:2");
    expect(r5Prep.entry[4].resource.subject.reference).toBe("resource:0");

    // Custom deep extension + hasMember + Provenance.target + urn:uuid
    const deep = {
      resourceType: "Bundle",
      type: "collection",
      entry: [
        { fullUrl: "urn:uuid:aaaa-0", resource: { resourceType: "Patient", id: "p0" } },
        {
          fullUrl: "urn:uuid:aaaa-1",
          resource: {
            resourceType: "Observation",
            id: "o1",
            subject: { reference: "urn:uuid:aaaa-0" },
            hasMember: [{ reference: "Observation/o2" }],
            extension: [{ url: "http://example.org/ext", valueReference: { reference: "urn:uuid:aaaa-2" } }],
          },
        },
        {
          fullUrl: "urn:uuid:aaaa-2",
          resource: {
            resourceType: "Observation",
            id: "o2",
            subject: { reference: "Patient/p0" },
          },
        },
        {
          fullUrl: "urn:uuid:aaaa-3",
          resource: {
            resourceType: "Provenance",
            id: "prov1",
            target: [{ reference: "urn:uuid:aaaa-1" }, { reference: "urn:uuid:aaaa-2" }],
          },
        },
      ],
    };
    const res = prepareBundle<Record<string, any>>(deep);
    const entries = res.bundle.entry;
    expect(entries[1].resource.subject.reference).toBe("resource:0");
    expect(entries[1].resource.hasMember[0].reference).toBe("resource:2");
    expect(entries[1].resource.extension[0].valueReference.reference).toBe("resource:2");
    expect(entries[2].resource.subject.reference).toBe("resource:0");
    expect(entries[3].resource.target[0].reference).toBe("resource:1");
    expect(entries[3].resource.target[1].reference).toBe("resource:2");
    expect(res.stats.rewrittenRefs).toBe(6);
  });

  test("preserveIds: true returns exact deep clone with zero mutations", () => {
    const ips = loadExample("ips-with-urls").bundle;
    const { bundle, stats } = prepareBundle(ips, { preserveIds: true });
    expect(stats).toEqual({ rewrittenEntries: 0, rewrittenRefs: 0, strippedIds: 0, savedBytes: 0 });
    expect(bundle).toEqual(ips);
    expect(bundle).not.toBe(ips);
    expect(JSON.stringify(bundle)).toBe(JSON.stringify(ips));
  });

  test("stripGeneratedNarratives strips both status:'generated' and status:'extensions' while preserving 'additional', 'empty', and CodeableConcept.text", () => {
    const rawBundle = {
      resourceType: "Bundle",
      type: "document",
      entry: [
        {
          fullUrl: "https://ehr.example.org/fhir/Composition/c1",
          resource: {
            resourceType: "Composition",
            id: "c1",
            status: "final",
            type: { text: "Patient summary" },
            subject: { reference: "Patient/p1" },
            text: { status: "generated", div: "<div>Generated composition narrative</div>" },
            section: [
              {
                title: "Problems",
                text: { status: "extensions", div: "<div>Generated from structured elements + extensions</div>" },
                section: [
                  {
                    title: "Addendum",
                    text: { status: "additional", div: "<div>Unrepresented clinician addendum</div>" },
                  },
                ],
              },
              {
                title: "Empty",
                text: { status: "empty", div: "<div/>" },
              },
            ],
          },
        },
        {
          fullUrl: "https://ehr.example.org/fhir/Patient/p1",
          resource: {
            resourceType: "Patient",
            id: "p1",
            text: { status: "extensions", div: "<div>Patient narrative with race/ethnicity extensions</div>" },
            contained: [
              {
                resourceType: "Organization",
                id: "org1",
                text: { status: "generated", div: "<div>Generated org</div>" },
                name: "Clinic",
              },
              {
                resourceType: "Organization",
                id: "org2",
                text: { status: "additional", div: "<div>Manual org note</div>" },
                name: "Hospital",
              },
            ],
          },
        },
      ],
    };

    const snapshot = JSON.stringify(rawBundle);

    // 1. Combined with default resource:# rewriting
    const res = prepareBundle<Record<string, any>>(rawBundle, { stripGeneratedNarratives: true });
    expect(JSON.stringify(rawBundle)).toBe(snapshot);
    expect(res.stats.strippedNarratives).toBe(4);
    expect(res.stats.rewrittenEntries).toBe(2);
    expect(res.stats.rewrittenRefs).toBe(1);
    expect(res.stats.savedBytes).toBeGreaterThan(200);

    const comp = res.bundle.entry[0].resource;
    const pat = res.bundle.entry[1].resource;
    expect(comp.text).toBeUndefined();
    expect(comp.section[0].text).toBeUndefined();
    expect(comp.section[0].section[0].text.status).toBe("additional");
    expect(comp.section[1].text.status).toBe("empty");
    expect(comp.type.text).toBe("Patient summary");
    expect(pat.text).toBeUndefined();
    expect(pat.contained[0].text).toBeUndefined();
    expect(pat.contained[1].text.status).toBe("additional");

    // Idempotent on second call
    const second = prepareBundle(res.bundle, { stripGeneratedNarratives: true });
    expect(second.stats.strippedNarratives).toBe(0);
    expect(second.stats.savedBytes).toBe(0);

    // 2. With preserveIds: true, keeps original URLs/IDs while stripping generated + extensions narratives
    const preserved = prepareBundle<Record<string, any>>(rawBundle, {
      preserveIds: true,
      stripGeneratedNarratives: true,
    });
    expect(preserved.stats.strippedNarratives).toBe(4);
    expect(preserved.stats.rewrittenEntries).toBe(0);
    expect(preserved.stats.strippedIds).toBe(0);
    expect(preserved.stats.savedBytes).toBeGreaterThan(150);
    expect(preserved.bundle.entry[0].fullUrl).toBe("https://ehr.example.org/fhir/Composition/c1");
    expect(preserved.bundle.entry[0].resource.id).toBe("c1");
    expect(preserved.bundle.entry[0].resource.text).toBeUndefined();
    expect(preserved.bundle.entry[1].resource.text).toBeUndefined();
    expect(preserved.bundle.entry[0].resource.section[0].section[0].text.status).toBe("additional");
  });
});

describe("fhir-generic 6 showcase examples: Brotli-11+112K dict, ColFHIR-v2, raw_uncompressed, preserveIds, runCodec & runCodecIsolated", () => {
  test("round-trips all 6 examples and prints benchmark comparison", async () => {
    const rows: Array<Record<string, string | number>> = [];

    for (const name of EXAMPLE_NAMES) {
      const example = loadExample(name);
      const isShlinkOnly = !!example.shlink && !example.bundle;

      // 1. Default mode: auto-best(Flat Brotli-11D, ColFHIR-v2 Brotli-11D, Raw) + resource:# rewriting ON
      const prepDefault = prepareGenericInput(example, false);
      const encDefaultPayload = (await encodeCodec(wasmMod, prepDefault.value)).bytes;
      const decDefault = await runCodec(wasmBytes, encDefaultPayload);
      const decIsolated = await runCodecIsolated(wasmBytes, encDefaultPayload);

      expect(decIsolated.text).toBe(decDefault.text);
      expect(decDefault.info?.name).toBe("fhir-generic");
      expect(decDefault.info?.fhirVersion).toBe("any");

      if (isShlinkOnly) {
        expect(encDefaultPayload[0]).toBe(FLAG_HAS_SHLINK);
        expect(decDefault.bundle).toBeUndefined();
        expect(decDefault.shlink).toEqual(example.shlink);
        expect(decDefault.text).toBe(JSON.stringify({ shlink: example.shlink }));
      } else {
        const expectedFlag = name === "childhood-immunizations-2020" ? (FLAG_HAS_BUNDLE | FLAG_COLFHIR) : FLAG_HAS_BUNDLE;
        expect(encDefaultPayload[0]).toBe(expectedFlag);
        expect(decDefault.shlink).toBeUndefined();
        const expectedPrepared = prepareBundle(example.bundle).bundle;
        expect(decDefault.bundle).toEqual(expectedPrepared);
        expect(decDefault.text).toBe(JSON.stringify({ bundle: expectedPrepared }));
      }

      // 2. preserveIds: true (exact original URLs & IDs round-trip losslessly!)
      const encPreservedPayload = await encodeGenericPayload(example, { preserveIds: true });
      const decPreserved = await runCodec(wasmBytes, encPreservedPayload);
      if (isShlinkOnly) {
        expect(decPreserved.shlink).toEqual(example.shlink);
      } else {
        expect(decPreserved.bundle).toEqual(example.bundle);
        expect(decPreserved.text).toBe(JSON.stringify({ bundle: example.bundle }));
      }

      // 3. Raw uncompressed wire mode (FLAG_RAW_UNCOMPRESSED = 0x04)
      if (!isShlinkOnly) {
        const encRaw = encodeRawBundle(example.bundle);
        if (encRaw.length <= 4096) {
          expect(encRaw[0]).toBe(FLAG_HAS_BUNDLE | FLAG_RAW_UNCOMPRESSED);
          const decRaw = await runCodec(wasmBytes, encRaw);
          expect(decRaw.text).toBe(decDefault.text);
        } else {
          // Test raw_uncompressed on a smaller slice when raw JSON exceeds 4 KiB QR ceiling
          const small = { resourceType: "Bundle" as const, type: "collection", entry: example.bundle.entry.slice(0, 2) };
          const encSmallRaw = encodeRawBundle(small);
          expect(encSmallRaw[0]).toBe(FLAG_HAS_BUNDLE | FLAG_RAW_UNCOMPRESSED);
          const decSmallRaw = await runCodec(wasmBytes, encSmallRaw);
          expect(decSmallRaw.bundle).toEqual(prepareBundle(small).bundle);
          expect(decSmallRaw.text).toBe(JSON.stringify({ bundle: prepareBundle(small).bundle }));
        }
      }

      // Compute card size & QR version using registered fhir-generic (id = 1)
      const card = pack({ codec: { id: 1 }, input: encDefaultPayload });
      const qr = toQr(card, { ecLevel: "L" });
      const rawBasis = isShlinkOnly ? example : example.bundle;
      const rawJsonBytes = te.encode(JSON.stringify(rawBasis)).length;
      const deflateBytes = deflateRawSync(te.encode(JSON.stringify(rawBasis)), { level: 9 }).length;

      rows.push({
        sample: name,
        origJsonB: rawJsonBytes,
        prepJsonB: isShlinkOnly ? rawJsonBytes : prepDefault.bundleJsonBytes,
        v2DefaultB: encDefaultPayload.length,
        v2PreserveB: encPreservedPayload.length,
        savedByResRef: encPreservedPayload.length - encDefaultPayload.length,
        deflateOrigB: deflateBytes,
        cardB: card.length,
        qrL: `V${qr.version}-L`,
        decodeMs: Number(decDefault.milliseconds.toFixed(2)),
      });
    }

    console.table(rows);

    // Sanity assertions on compression quality & shlink-only compactness
    const shlRow = rows.find((r) => r.sample === "shlink-only")!;
    expect(Number(shlRow.v2DefaultB)).toBeLessThan(145);
    const immRow = rows.find((r) => r.sample === "immunization-4doses")!;
    expect(Number(immRow.savedByResRef)).toBeGreaterThan(20);
    const ipsRow = rows.find((r) => r.sample === "ips-with-urls")!;
    expect(Number(ipsRow.savedByResRef)).toBeGreaterThan(40);
  });

  test("round-trips hybrid { bundle, shlink } card-contents envelopes in both Brotli and raw_uncompressed modes", async () => {
    const r5Bundle = loadExample("r5-medication-summary").bundle;
    const shl = loadExample("shlink-only").shlink;

    // Zstd + resource:# + shlink
    const encZstd = await encodeGenericPayload({ bundle: r5Bundle, shlink: shl });
    expect(encZstd[0]).toBe(FLAG_HAS_BUNDLE | FLAG_HAS_SHLINK);
    const decZstd = await runCodec(wasmBytes, encZstd);
    expect(decZstd.bundle).toEqual(prepareBundle(r5Bundle).bundle);
    expect(decZstd.shlink).toEqual(shl);
    expect(decZstd.text).toBe(JSON.stringify({ bundle: prepareBundle(r5Bundle).bundle, shlink: shl }));

    // Also via isolated worker
    const decIso = await runCodecIsolated(wasmBytes, encZstd);
    expect(decIso.text).toBe(decZstd.text);

    // Raw uncompressed + shlink (with non-https URL, LP flag, no exp/label)
    const customShl = {
      url: "http://local.clinic.test/shl/42",
      key: "BBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBA",
      flag: "LP",
    };
    const smallBundle = {
      resourceType: "Bundle" as const,
      type: "collection",
      entry: r5Bundle.entry.slice(0, 2),
    };
    const shlOnlyWire = (await encodeCodec(wasmMod, { shlink: customShl })).bytes;
    const rawBundleJson = te.encode(JSON.stringify(prepareBundle(smallBundle).bundle));
    const encRaw = new Uint8Array(shlOnlyWire.length + rawBundleJson.length);
    encRaw[0] = FLAG_HAS_BUNDLE | FLAG_HAS_SHLINK | FLAG_RAW_UNCOMPRESSED;
    encRaw.set(shlOnlyWire.subarray(1), 1);
    encRaw.set(rawBundleJson, shlOnlyWire.length);
    expect(encRaw[0]).toBe(FLAG_HAS_BUNDLE | FLAG_HAS_SHLINK | FLAG_RAW_UNCOMPRESSED);
    const decRaw = await runCodec(wasmBytes, encRaw);
    expect(decRaw.bundle).toEqual(prepareBundle(smallBundle).bundle);
    expect(decRaw.shlink).toEqual(customShl);

    // Custom SHL flag (> 2 chars) + P flag
    for (const flag of ["P", "LP", "CUSTOM"]) {
      const payload = await encodeGenericPayload({
        shlink: {
          url: "https://shl.example.org/x",
          key: "CCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCA",
          flag,
        },
      });
      const out = await runCodec(wasmBytes, payload);
      expect(out.shlink?.flag).toBe(flag);
      expect(out.shlink?.url).toBe("https://shl.example.org/x");
    }
  });
});

describe("fhir-generic malformed, limit, and fuzz resilience (200+ inputs, 0 traps)", () => {
  async function expectCodecError(input: Uint8Array, allowed: Array<"MALFORMED" | "UNSUPPORTED" | "LIMIT">) {
    try {
      await runCodec(wasmBytes, input, { skipAudit: true, readInfo: false });
      throw new Error(`Expected error [${allowed.join("/")}] but decode succeeded`);
    } catch (e) {
      expect(e).toBeInstanceOf(CodecError);
      const ce = e as CodecError;
      expect(allowed).toContain(ce.status as any);
    }
  }

  test("rejects invalid header flags, non-Bundle JSON, invalid UTF-8, trailing bytes, and excessive depth", async () => {
    // Empty input
    await expectCodecError(new Uint8Array(0), ["MALFORMED"]);
    // Zero flags
    await expectCodecError(new Uint8Array([0x00]), ["MALFORMED"]);
    // Reserved flag bits (bits 4..7) -> UNSUPPORTED
    for (const f of [0x10, 0x20, 0x40, 0x80, 0x81, 0xff]) {
      await expectCodecError(new Uint8Array([f, 0x7b, 0x7d]), ["UNSUPPORTED"]);
    }
    // raw_uncompressed or colfhir without has_bundle -> MALFORMED
    await expectCodecError(new Uint8Array([0x04]), ["MALFORMED"]);
    await expectCodecError(new Uint8Array([0x06, 0x00]), ["MALFORMED"]);
    await expectCodecError(new Uint8Array([0x08]), ["MALFORMED"]);
    await expectCodecError(new Uint8Array([0x0a, 0x00]), ["MALFORMED"]);
    // raw_uncompressed + colfhir mutually exclusive -> MALFORMED
    await expectCodecError(new Uint8Array([FLAG_HAS_BUNDLE | FLAG_RAW_UNCOMPRESSED | FLAG_COLFHIR, 0x7b, 0x7d]), ["MALFORMED"]);
    // Empty bundle payload
    await expectCodecError(new Uint8Array([FLAG_HAS_BUNDLE]), ["MALFORMED"]);
    await expectCodecError(new Uint8Array([FLAG_HAS_BUNDLE | FLAG_RAW_UNCOMPRESSED]), ["MALFORMED"]);
    await expectCodecError(new Uint8Array([FLAG_HAS_BUNDLE | FLAG_COLFHIR]), ["MALFORMED"]);

    const encRaw = (s: string) => {
      const b = new TextEncoder().encode(s);
      const out = new Uint8Array(1 + b.length);
      out[0] = FLAG_HAS_BUNDLE | FLAG_RAW_UNCOMPRESSED;
      out.set(b, 1);
      return out;
    };

    // Invalid UTF-8
    await expectCodecError(new Uint8Array([FLAG_HAS_BUNDLE | FLAG_RAW_UNCOMPRESSED, 0x7b, 0xff, 0xfe, 0x7d]), ["MALFORMED"]);
    // Non-JSON / non-object / wrong resourceType / missing entry / trailing tokens
    await expectCodecError(encRaw("not json"), ["MALFORMED"]);
    await expectCodecError(encRaw("[]"), ["MALFORMED"]);
    await expectCodecError(encRaw("{}"), ["MALFORMED"]);
    await expectCodecError(encRaw('{"resourceType":"Patient","id":"1"}'), ["MALFORMED"]);
    await expectCodecError(encRaw('{"resourceType":"Bundle"}'), ["MALFORMED"]);
    await expectCodecError(encRaw('{"resourceType":"Bundle","entry":{}}'), ["MALFORMED"]);
    await expectCodecError(encRaw('{"resourceType":"Bundle","entry":[]} trailing'), ["MALFORMED"]);
    await expectCodecError(encRaw('{"resourceType":"Bundle","entry":[bad]}'), ["MALFORMED"]);

    // Deeply nested JSON -> LIMIT (no stack overflow!)
    const deep = '{"resourceType":"Bundle","entry":' + "[".repeat(150) + "]".repeat(150) + "}";
    await expectCodecError(encRaw(deep), ["LIMIT"]);

    // Trailing bytes after valid Flat Brotli bundle stream
    const validFlat = await encodeGenericPayload(loadExample("r5-medication-summary"));
    const withTrailing = new Uint8Array(validFlat.length + 3);
    withTrailing.set(validFlat);
    withTrailing.set([0xde, 0xad, 0xbe], validFlat.length);
    await expectCodecError(withTrailing, ["MALFORMED"]);

    // Trailing bytes after valid ColFHIR-v2 Brotli bundle stream
    const validCol = await encodeGenericPayload(loadExample("childhood-immunizations-2020"));
    expect(validCol[0]).toBe(FLAG_HAS_BUNDLE | FLAG_COLFHIR);
    const colTrailing = new Uint8Array(validCol.length + 2);
    colTrailing.set(validCol);
    colTrailing.set([0xaa, 0xbb], validCol.length);
    await expectCodecError(colTrailing, ["MALFORMED"]);

    // Trailing bytes after valid SHLink-only payload
    const validShl = await encodeGenericPayload(loadExample("shlink-only"));
    const shlTrailing = new Uint8Array(validShl.length + 1);
    shlTrailing.set(validShl);
    shlTrailing[validShl.length] = 0x00;
    await expectCodecError(shlTrailing, ["MALFORMED"]);

    // Non-zero padding bits in SHLink final byte (flip LSB of last byte if it's a pad bit)
    const shlBadPad = await encodeGenericPayload({
      shlink: { url: "https://a.co/x", key: "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA" },
    });
    // url "a.co/x" = 6 bytes -> 1 + 5 + 48 + 256 + 3 = 313 bits = 39 bytes + 1 bit -> 7 trailing pad bits!
    shlBadPad[shlBadPad.length - 1] ^= 0x01;
    await expectCodecError(shlBadPad, ["MALFORMED"]);
  });

  test("handles 240 truncated, bit-flipped, and random fuzz inputs cleanly with 0 WASM traps", async () => {
    const validPayloads = await Promise.all(EXAMPLE_NAMES.map((n) => encodeGenericPayload(loadExample(n))));
    const cases: Uint8Array[] = [];

    // 1. Truncations of every valid payload (60 cases)
    for (const p of validPayloads) {
      for (let step = 1; step <= 12; step++) {
        const cut = Math.max(1, Math.floor((p.length * step) / 13));
        if (cut < p.length) cases.push(p.slice(0, cut));
      }
    }

    // 2. Deterministic single/multi-byte corruptions of valid payloads (60 cases)
    let seed = 0x12345678;
    const nextU8 = () => {
      seed ^= seed << 13;
      seed ^= seed >>> 17;
      seed ^= seed << 5;
      return seed & 0xff;
    };
    for (let i = 0; i < 60; i++) {
      const base = validPayloads[i % validPayloads.length]!.slice();
      const flips = 1 + (i % 4);
      for (let f = 0; f < flips; f++) {
        const idx = 1 + (nextU8() % Math.max(1, base.length - 1));
        base[idx] ^= 1 << (nextU8() & 7);
      }
      cases.push(base);
    }

    // 3. Pure random fuzz payloads across valid & invalid flag bytes (120 cases)
    for (let i = 0; i < 120; i++) {
      const len = 1 + (nextU8() % 180);
      const buf = new Uint8Array(len);
      // Mix of valid flag combos (0x01, 0x02, 0x03, 0x05, 0x07, 0x09, 0x0b) and arbitrary bytes
      buf[0] = i < 98 ? [0x01, 0x02, 0x03, 0x05, 0x07, 0x09, 0x0b][i % 7]! : nextU8();
      for (let j = 1; j < len; j++) buf[j] = nextU8();
      cases.push(buf);
    }

    expect(cases.length).toBeGreaterThanOrEqual(220);

    let rejected = 0;
    let traps = 0;
    for (const c of cases) {
      try {
        await runCodec(wasmBytes, c, { skipAudit: true, readInfo: false });
        // A rare random 1-bit flip inside a string literal in raw JSON or shlink might stay valid;
        // what matters is zero WASM traps / HOST errors!
      } catch (e) {
        if (e instanceof CodecError) {
          // A bit flip inside raw uncompressed JSON can corrupt a fullUrl/reference while
          // staying valid JSON, which the host's validateBundle() cleanly rejects as HOST.
          expect(["MALFORMED", "UNSUPPORTED", "LIMIT", "HOST"]).toContain(e.status);
          expect(e.message.toLowerCase()).not.toContain("wasm trap");
          rejected++;
        } else {
          traps++;
          throw e;
        }
      }
    }

    expect(traps).toBe(0);
    expect(rejected).toBeGreaterThan(200);
    console.log(`[fuzz] tested=${cases.length}, clean_rejections=${rejected}, traps=${traps}`);
  });
});

describe("WASM shc_encode -> shc_decode (pure-Rust Brotli-11 + fhir112k.dict + ColFHIR-v2)", () => {
  test("round-trips all 6 examples ({ bundle } and { shlink }) deterministically with identical wire bytes", async () => {
    const vectors = JSON.parse(readFileSync(join(HERE, "vectors", "brotli-colfhir-and-errors.json"), "utf8")).vectors;
    const r5Vector = vectors.find((v: any) => v.name === "brotli-r5-medication-summary");
    const childVector = vectors.find((v: any) => v.name === "colfhir-v2-childhood-immunizations");

    for (const name of EXAMPLE_NAMES) {
      const example = loadExample(name);
      if (name === "shlink-only") {
        const enc = await callCodecExport(wasmMod, "shc_encode", JSON.stringify(example, null, 2));
        expect(enc.status).toBe(0);
        expect(enc.bytes[0]).toBe(FLAG_HAS_SHLINK);
        const minEnc = await encodeCodec(wasmMod, example);
        expect(enc.bytes).toEqual(minEnc.bytes);
        const dec = await runCodec(wasmBytes, enc.bytes);
        expect(dec.shlink).toEqual({
          url: example.shlink.url,
          key: example.shlink.key,
          exp: example.shlink.exp,
          flag: example.shlink.flag,
          label: example.shlink.label,
        });
        expect(dec.text).toBe(JSON.stringify({ shlink: example.shlink }));
        continue;
      }

      // Pretty-printed prepared { bundle } produces identical wire bytes to minified JSON
      const prepared = prepareBundle(example.bundle).bundle;
      const env = { bundle: prepared };
      const enc = await callCodecExport(wasmMod, "shc_encode", JSON.stringify(env, null, 2));
      expect(enc.status).toBe(0);
      const expectedFlag = name === "childhood-immunizations-2020" ? (FLAG_HAS_BUNDLE | FLAG_COLFHIR) : FLAG_HAS_BUNDLE;
      expect(enc.bytes[0]).toBe(expectedFlag);

      const minEnc = await encodeCodec(wasmMod, env);
      expect(enc.bytes).toEqual(minEnc.bytes);

      // Confirm 0 wire byte change against checked vectors
      if (name === "r5-medication-summary") {
        expect(Buffer.from(enc.bytes).toString("hex")).toBe(r5Vector.inputHex);
      }
      if (name === "childhood-immunizations-2020") {
        expect(Buffer.from(enc.bytes).toString("hex")).toBe(childVector.inputHex);
      }

      const dec = await runCodec(wasmBytes, enc.bytes);
      expect(dec.text).toBe(JSON.stringify(env));
      expect(dec.bundle).toEqual(prepared);
      expect(dec.shlink).toBeUndefined();
    }
  });

  test("ColFHIR-v2 predictive coding pulls real timeseries & SampledData bundles into usable QR range (<= V33-L) with 100% lossless round-trip", async () => {
    const cases: Array<{ label: string; relPath: string; maxCardBytes: number }> = [
      { label: "cgm-clinic-3d", relPath: "../cgm-agp/examples/clinic-3d-compact.json", maxCardBytes: 1100 },
      { label: "bp-controlled-30d", relPath: "../bp-smbp/examples/controlled-30d.json", maxCardBytes: 2000 },
      { label: "ecg-stemi", relPath: "../ecg-strip/examples/stemi.json", maxCardBytes: 1775 },
    ];
    for (const c of cases) {
      const raw = JSON.parse(readFileSync(join(HERE, c.relPath), "utf8"));
      const prepared = prepareBundle(raw.bundle ?? raw, { stripGeneratedNarratives: true }).bundle;
      const env = { bundle: prepared };
      const enc = await encodeCodec(wasmMod, env);
      expect(enc.bytes[0]).toBe(FLAG_HAS_BUNDLE | FLAG_COLFHIR);
      const card = pack({ codec: { id: 1 }, input: enc.bytes });
      expect(card.length).toBeLessThanOrEqual(c.maxCardBytes);

      const dec = await runCodec(wasmBytes, enc.bytes, { maxInputBytes: 65536 });
      expect(dec.text).toBe(JSON.stringify(env));
    }

    // Hybrid ColFHIR-v2 + embedded SHLink (flags = 0x0B)
    const childBundle = prepareBundle(loadExample("childhood-immunizations-2020").bundle).bundle;
    const shlink = loadExample("shlink-only").shlink;
    const encHybrid = await encodeCodec(wasmMod, { bundle: childBundle, shlink });
    expect(encHybrid.bytes[0]).toBe(FLAG_HAS_BUNDLE | FLAG_HAS_SHLINK | FLAG_COLFHIR);
    const decHybrid = await runCodec(wasmBytes, encHybrid.bytes);
    expect(decHybrid.bundle).toEqual(childBundle);
    expect(decHybrid.shlink).toEqual(shlink);
  });

  test("round-trips { bundle, shlink } envelopes in either key order and handles null optional fields", async () => {
    const bundle = prepareBundle(loadExample("r5-medication-summary").bundle).bundle;
    const shlink = {
      url: "https://shl.example.org/manifest/live-wasm-test.jwe",
      key: "dGVzdC1zaGxpbmtzLTMyLWJ5dGUta2V5LXZhbHVlLTA",
      exp: 1800000000,
      flag: "U",
      label: "Full Longitudinal Record",
    };

    for (const payload of [
      JSON.stringify({ bundle, shlink }, null, 2),
      JSON.stringify({ shlink, bundle }),
    ]) {
      const enc = await callCodecExport(wasmMod, "shc_encode", payload);
      expect(enc.status).toBe(0);
      expect(enc.bytes[0]).toBe(FLAG_HAS_BUNDLE | FLAG_HAS_SHLINK);
      const dec = await runCodec(wasmBytes, enc.bytes);
      expect(dec.bundle).toEqual(bundle);
      expect(dec.shlink).toEqual(shlink);
      expect(dec.text).toBe(JSON.stringify({ bundle, shlink }));
    }

    // { bundle: null, shlink } -> link-only
    const linkOnly = await callCodecExport(wasmMod, "shc_encode", JSON.stringify({ bundle: null, shlink }));
    expect(linkOnly.status).toBe(0);
    expect(linkOnly.bytes[0]).toBe(FLAG_HAS_SHLINK);
    const decLink = await runCodec(wasmBytes, linkOnly.bytes);
    expect(decLink.shlink).toEqual(shlink);
    expect(decLink.text).toBe(JSON.stringify({ shlink }));

    // { bundle, shlink: null } -> bundle-only
    const bundleOnly = await callCodecExport(wasmMod, "shc_encode", JSON.stringify({ bundle, shlink: null }));
    expect(bundleOnly.status).toBe(0);
    expect(bundleOnly.bytes[0]).toBe(FLAG_HAS_BUNDLE);
    const decBundle = await runCodec(wasmBytes, bundleOnly.bytes);
    expect(decBundle.text).toBe(JSON.stringify({ bundle }));
  });

  test("compresses large real-world IPS Bundles (epatient-dave ~60 KB & full 106 KB IPS) >= 10x and round-trips", async () => {
    const { measureExtensions } = await import("../../site/extensions.ts");
    const { buildFullLongitudinalIpsBundle } = await import("../../site/demo-ips-full-bundle.ts");

    const exts = await measureExtensions();
    const ipsExt = exts.find((e) => e.name === "ips-full")!;
    const daveParsed = JSON.parse(ipsExt.samples.find((s) => s.name === "epatient-dave")!.bundleText);
    const polyParsed = JSON.parse(ipsExt.samples.find((s) => s.name === "us-polypharmacy-ips")!.bundleText);
    const daveRaw = daveParsed.bundle ?? daveParsed;
    const polyRaw = polyParsed.bundle ?? polyParsed;
    const fullIpsRaw = buildFullLongitudinalIpsBundle(polyRaw);

    for (const [label, raw] of [
      ["epatient-dave", daveRaw],
      ["full-longitudinal-ips", fullIpsRaw],
    ] as const) {
      const prepared = prepareBundle(raw).bundle;
      const env = { bundle: prepared };
      const pretty = JSON.stringify(env, null, 2);
      const min = JSON.stringify(env);
      const enc = await callCodecExport(wasmMod, "shc_encode", pretty);
      expect(enc.status).toBe(0);
      expect([FLAG_HAS_BUNDLE, FLAG_HAS_BUNDLE | FLAG_COLFHIR]).toContain(enc.bytes[0]!);

      const ratioMin = Buffer.byteLength(min, "utf8") / enc.bytes.length;
      expect(ratioMin).toBeGreaterThanOrEqual(10);

      const dec = await runCodec(wasmBytes, enc.bytes, { maxInputBytes: 65536 });
      expect(dec.text).toBe(min);
      console.log(
        `[shc_encode ${label}] pretty=${Buffer.byteLength(pretty)} B, min=${Buffer.byteLength(min)} B -> ${enc.bytes.length} B (${ratioMin.toFixed(2)}x) in ${enc.milliseconds.toFixed(1)} ms`,
      );
    }
  });

  test("falls back to FLAG_RAW_UNCOMPRESSED only if minified UTF-8 is strictly smaller than Brotli stream", async () => {
    const tiny = { resourceType: "Bundle", entry: [] };
    const minBundle = JSON.stringify(tiny);
    const env = { bundle: tiny };
    const enc = await callCodecExport(wasmMod, "shc_encode", JSON.stringify(env));
    expect(enc.status).toBe(0);
    // Whether Zstd or raw won, payload must not exceed 1 + minBundle.length and must decode cleanly
    expect(enc.bytes.length).toBeLessThanOrEqual(1 + minBundle.length);
    const dec = await runCodec(wasmBytes, enc.bytes);
    expect(dec.text).toBe(JSON.stringify(env));
  });

  test("rejects bare FHIR Bundle, unknown/duplicate keys, malformed, and out-of-limit shc_encode inputs cleanly with 0 WASM traps", async () => {
    // Bare FHIR Bundle MUST be rejected with MALFORMED
    for (const bare of [
      '{"resourceType":"Bundle","entry":[]}',
      JSON.stringify(loadExample("immunization-4doses").bundle),
    ]) {
      const res = await callCodecExport(wasmMod, "shc_encode", bare);
      expect(res.status).toBe(1); // MALFORMED
      expect(res.text).toContain("envelope");
    }

    const badMalformed: (string | Uint8Array)[] = [
      "",
      "not json",
      "[]",
      "{}",
      '{"resourceType":"Patient","id":"1"}',
      '{"resourceType":"Bundle"}',
      '{"resourceType":"Bundle","entry":{}}',
      '{"resourceType":"Bundle","entry":[]} trailing',
      '{"bundle":null,"shlink":null}',
      '{"bundle":{"resourceType":"Patient","id":"1"}}',
      '{"bundle":{"resourceType":"Bundle"}}',
      '{"bundle":{"resourceType":"Bundle","entry":{}}}',
      '{"bundle":{"resourceType":"Bundle","entry":[]},"bundle":null}',
      '{"shlink":{"url":"https://a.co/x","key":"AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA"},"shlink":null}',
      '{"bundle":{"resourceType":"Bundle","entry":[]},"extra":1}',
      '{"entry":[],"shlink":{"url":"https://a.co/x","key":"AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA"}}',
      '{"shlink":{"url":"https://a.co/x","key":"short"}}',
      new Uint8Array([0x7b, 0xff, 0xfe, 0x7d]),
    ];

    for (const inp of badMalformed) {
      const res = await callCodecExport(wasmMod, "shc_encode", inp);
      expect(res.status).toBe(1); // MALFORMED
    }

    const deep = '{"bundle":{"resourceType":"Bundle","entry":' + "[".repeat(150) + "]".repeat(150) + "}}";
    const deepRes = await callCodecExport(wasmMod, "shc_encode", deep);
    expect(deepRes.status).toBe(3); // LIMIT
  });
});
