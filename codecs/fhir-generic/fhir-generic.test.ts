import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { brotliCompressSync, constants as zlibConstants, deflateRawSync, gzipSync } from "node:zlib";
import { auditWasm } from "../../src/wasm-audit.ts";
import { callCodecExport, CodecError, encodeCodec, readCodecInfo, runCodec } from "../../src/host.ts";
import { runCodecIsolated } from "../../src/worker-host.ts";
import { pack } from "../../src/card.ts";
import { toQr } from "../../src/transport.ts";
import { prepareBundle } from "./prepare.ts";

// v3 header flag masks (see FORMAT.md)
const FLAG_SCHEMA_VER_MASK = 0x03;
const FLAG_ENTROPY_MASK = 0x0c;
const FLAG_ENTROPY_RAW = 0x00;
const FLAG_ENTROPY_BR11 = 0x04;
const FLAG_ENTROPY_LZMA1 = 0x08;
const FLAG_ENTROPY_RESERVED = 0x0c;
const FLAG_HAS_TEMPLATES = 0x10;
const FLAG_HAS_NESTED_COL = 0x20;
const FLAG_HAS_ACT6F = 0x40;
const FLAG_HAS_SHLINK = 0x80;

const HERE = dirname(fileURLToPath(import.meta.url));
const wasmBytes = new Uint8Array(readFileSync(join(HERE, "fhir-generic.wasm")));
const wasmMod = new WebAssembly.Module(wasmBytes);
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
  out[0] = FLAG_ENTROPY_RAW; // 0x00: Schemaless + Raw UTF-8 JSON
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

describe("fhir-generic v3 WASM ABI v0.2 & security audit", () => {
  test("passes auditWasm with 0 violations, 0 imports, 0 SIMD, no hardcoded static memory wall", async () => {
    const audit = auditWasm(wasmBytes, { mode: "codec" });
    expect(audit.violations).toEqual([]);
    expect(audit.memoryMaxPages).toBeUndefined();
    expect(auditWasm(wasmBytes, { mode: "codec", maxMemoryPages: 1024 }).violations).toEqual([]);

    const mod = await WebAssembly.compile(wasmBytes);
    expect(WebAssembly.Module.imports(mod)).toEqual([]);
    const exports = WebAssembly.Module.exports(mod)
      .map((e) => e.name)
      .sort();
    expect(exports).toEqual(["memory", "shc_alloc", "shc_decode", "shc_encode", "shc_info"]);

    expect(wasmBytes.length).toBeLessThan(3 * 1024 * 1024);

    const gz = gzipSync(wasmBytes, { level: 9 }).length;
    const br = brotliCompressSync(wasmBytes, { params: { [zlibConstants.BROTLI_PARAM_QUALITY]: 6 } }).length;
    console.log(
      `[fhir-generic.wasm v3] raw=${wasmBytes.length} B, gzip=${gz} B, brotli=${br} B, functions=${audit.functionCount}, instructions=${audit.instructionCount}`,
    );
  }, 180_000);

  test("exports valid static shc_info() metadata JSON (version 3.0.0)", async () => {
    const info = await readCodecInfo(wasmBytes);
    expect(info).toEqual({
      abi: "0.2",
      name: "fhir-generic",
      version: "3.0.0",
      fhirVersion: "any",
      bundleType: "any",
      canonical: false,
      preserveOriginalIds: true,
      hasEncode: true,
    });
  });
});

describe("deep resource:# reference rewrite engine (prepareBundle)", () => {
  test("rewrites full HTTP URLs, relative Type/id, ./Type/id, /_history/v, nested Composition.section[].entry[], while preserving #contained and external URLs", () => {
    const ips = loadExample("ips-with-urls").bundle;
    const origSnapshot = JSON.stringify(ips);
    const { bundle, stats } = prepareBundle(ips);

    expect(JSON.stringify(ips)).toBe(origSnapshot);

    expect(stats.rewrittenEntries).toBe(6);
    expect(stats.strippedIds).toBe(6);
    expect(stats.rewrittenRefs).toBe(9);
    expect(stats.savedBytes).toBeGreaterThan(500);

    for (let i = 0; i < 6; i++) {
      expect(bundle.entry[i].fullUrl).toBe(`resource:${i}`);
      expect(bundle.entry[i].resource.id).toBeUndefined();
    }

    const comp = bundle.entry[0].resource;
    expect(comp.subject.reference).toBe("resource:1");
    expect(comp.section[0].entry[0].reference).toBe("resource:2");
    expect(comp.section[1].entry[0].reference).toBe("resource:3");
    expect(comp.section[2].entry[0].reference).toBe("resource:4");
    expect(comp.section[3].entry[0].reference).toBe("resource:5");

    expect(comp.author[0].reference).toBe("#author-prac-1");
    expect(comp.contained[0].id).toBe("author-prac-1");
    expect(comp.author[1].reference).toBe("https://external.directory.example.org/Organization/org-999");

    expect(bundle.entry[2].resource.patient.reference).toBe("resource:1");
    expect(bundle.entry[3].resource.subject.reference).toBe("resource:1");
    expect(bundle.entry[4].resource.subject.reference).toBe("resource:1");
    expect(bundle.entry[5].resource.patient.reference).toBe("resource:1");

    expect(bundle.type).toBe("document");
    expect(bundle.timestamp).toBe("2026-03-18T16:45:00Z");
    expect(bundle.link).toEqual([{ relation: "self", url: "https://ehr.example.org/fhir/Bundle/ips-summary-20260318" }]);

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
    expect(r5Prep.entry[3].resource.reason[0].reference.reference).toBe("resource:1");
    expect(r5Prep.entry[4].resource.medication.reference.reference).toBe("resource:2");
    expect(r5Prep.entry[4].resource.subject.reference).toBe("resource:0");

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

    const second = prepareBundle(res.bundle, { stripGeneratedNarratives: true });
    expect(second.stats.strippedNarratives).toBe(0);
    expect(second.stats.savedBytes).toBe(0);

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

describe("fhir-generic v3 6 showcase examples: Tier-1 Schema + SpecDict-2M + Brotli-11 / LZMA1(lc=0), raw, preserveIds, runCodec & runCodecIsolated", () => {
  test("round-trips all 6 examples and prints benchmark comparison", async () => {
    const rows: Array<Record<string, string | number>> = [];

    for (const name of EXAMPLE_NAMES) {
      const example = loadExample(name);
      const isShlinkOnly = !!example.shlink && !example.bundle;

      // 1. Default mode: auto-best Tier-1 v3 + resource:# rewriting ON
      const prepDefault = prepareGenericInput(example, false);
      const encDefaultPayload = (await encodeCodec(wasmMod, prepDefault.value)).bytes;
      const decDefault = await runCodec(wasmBytes, encDefaultPayload);
      const decIsolated = await runCodecIsolated(wasmBytes, encDefaultPayload);

      expect(decIsolated.text).toBe(decDefault.text);
      expect(decDefault.info?.name).toBe("fhir-generic");
      expect(decDefault.info?.version).toBe("3.0.0");
      expect(decDefault.info?.fhirVersion).toBe("any");

      if (isShlinkOnly) {
        expect(encDefaultPayload[0]).toBe(FLAG_HAS_SHLINK);
        expect(decDefault.bundle).toBeUndefined();
        expect(decDefault.shlink).toEqual(example.shlink);
        expect(decDefault.text).toBe(JSON.stringify({ shlink: example.shlink }));
      } else {
        const f = encDefaultPayload[0]!;
        expect(f & FLAG_HAS_SHLINK).toBe(0);
        expect([1, 2]).toContain(f & FLAG_SCHEMA_VER_MASK); // R4 or R5 schema selected
        expect([FLAG_ENTROPY_BR11, FLAG_ENTROPY_LZMA1]).toContain(f & FLAG_ENTROPY_MASK);
        expect(decDefault.shlink).toBeUndefined();
        const expectedPrepared = prepareBundle(example.bundle).bundle;
        expect(decDefault.bundle).toEqual(expectedPrepared);
      }

      // 2. preserveIds: true (exact original URLs & IDs round-trip losslessly!)
      const encPreservedPayload = await encodeGenericPayload(example, { preserveIds: true });
      const decPreserved = await runCodec(wasmBytes, encPreservedPayload);
      if (isShlinkOnly) {
        expect(decPreserved.shlink).toEqual(example.shlink);
      } else {
        expect(decPreserved.bundle).toEqual(example.bundle);
      }

      // 3. Raw uncompressed wire mode (flags = 0x00: Schemaless + Raw UTF-8)
      if (!isShlinkOnly) {
        const encRaw = encodeRawBundle(example.bundle);
        if (encRaw.length <= 4096) {
          expect(encRaw[0]).toBe(FLAG_ENTROPY_RAW);
          const decRaw = await runCodec(wasmBytes, encRaw);
          expect(decRaw.bundle).toEqual(prepareBundle(example.bundle).bundle);
        } else {
          const small = { resourceType: "Bundle" as const, type: "collection", entry: example.bundle.entry.slice(0, 2) };
          const encSmallRaw = encodeRawBundle(small);
          expect(encSmallRaw[0]).toBe(FLAG_ENTROPY_RAW);
          const decSmallRaw = await runCodec(wasmBytes, encSmallRaw);
          expect(decSmallRaw.bundle).toEqual(prepareBundle(small).bundle);
        }
      }

      const card = pack({ codec: { id: 2 }, input: encDefaultPayload });
      const qr = toQr(card, { ecLevel: "L" });
      const rawBasis = isShlinkOnly ? example : example.bundle;
      const rawJsonBytes = te.encode(JSON.stringify(rawBasis)).length;
      const deflateBytes = deflateRawSync(te.encode(JSON.stringify(rawBasis)), { level: 9 }).length;

      rows.push({
        sample: name,
        origJsonB: rawJsonBytes,
        prepJsonB: isShlinkOnly ? rawJsonBytes : prepDefault.bundleJsonBytes,
        v3DefaultB: encDefaultPayload.length,
        v3PreserveB: encPreservedPayload.length,
        flags: `0x${encDefaultPayload[0]!.toString(16).padStart(2, "0")}`,
        savedByResRef: encPreservedPayload.length - encDefaultPayload.length,
        deflateOrigB: deflateBytes,
        cardB: card.length,
        qrL: `V${qr.version}-L`,
        decodeMs: Number(decDefault.milliseconds.toFixed(2)),
      });
    }

    console.table(rows);

    const shlRow = rows.find((r) => r.sample === "shlink-only")!;
    expect(Number(shlRow.v3DefaultB)).toBeLessThan(145);
    const childRow = rows.find((r) => r.sample === "childhood-immunizations-2020")!;
    expect(Number(childRow.v3DefaultB)).toBeLessThan(650);
    const immRow = rows.find((r) => r.sample === "immunization-4doses")!;
    expect(Number(immRow.v3DefaultB)).toBeLessThan(260);
    expect(Number(immRow.savedByResRef)).toBeGreaterThan(20);
    const ipsRow = rows.find((r) => r.sample === "ips-with-urls")!;
    expect(Number(ipsRow.v3DefaultB)).toBeLessThan(430);
    expect(Number(ipsRow.savedByResRef)).toBeGreaterThan(40);
  }, 180_000);

  test("round-trips hybrid { bundle, shlink } card-contents envelopes in Schema+Entropy and Raw modes", async () => {
    const r5Bundle = loadExample("r5-medication-summary").bundle;
    const shl = loadExample("shlink-only").shlink;

    const encHybrid = await encodeGenericPayload({ bundle: r5Bundle, shlink: shl });
    expect((encHybrid[0]! & FLAG_HAS_SHLINK) !== 0).toBe(true);
    const decHybrid = await runCodec(wasmBytes, encHybrid);
    expect(decHybrid.bundle).toEqual(prepareBundle(r5Bundle).bundle);
    expect(decHybrid.shlink).toEqual(shl);

    const decIso = await runCodecIsolated(wasmBytes, encHybrid);
    expect(decIso.text).toBe(decHybrid.text);

    // Raw uncompressed + shlink (`flags = 0x80` followed by non-empty raw JSON bundle)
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
    expect(shlOnlyWire[0]).toBe(FLAG_HAS_SHLINK);
    const rawBundleJson = te.encode(JSON.stringify(prepareBundle(smallBundle).bundle));
    const encRaw = new Uint8Array(shlOnlyWire.length + rawBundleJson.length);
    encRaw[0] = FLAG_HAS_SHLINK | FLAG_ENTROPY_RAW;
    encRaw.set(shlOnlyWire.subarray(1), 1);
    encRaw.set(rawBundleJson, shlOnlyWire.length);
    const decRaw = await runCodec(wasmBytes, encRaw);
    expect(decRaw.bundle).toEqual(prepareBundle(smallBundle).bundle);
    expect(decRaw.shlink).toEqual(customShl);

    for (const flag of ["P", "LP", "CUSTOM"]) {
      const payload = await encodeGenericPayload({
        shlink: {
          url: "https://shl.example.org/x",
          key: "CCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCA",
          flag,
        },
      });
      expect(payload[0]).toBe(FLAG_HAS_SHLINK);
      const out = await runCodec(wasmBytes, payload);
      expect(out.shlink?.flag).toBe(flag);
      expect(out.shlink?.url).toBe("https://shl.example.org/x");
    }
  }, 180_000);
});

describe("fhir-generic v3 malformed, limit, and fuzz resilience (260+ inputs, 0 traps)", () => {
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

  test("rejects invalid v3 header flags, R6/reserved bits, non-Bundle JSON, invalid UTF-8, trailing bytes, and excessive depth", async () => {
    // Empty input -> MALFORMED
    await expectCodecError(new Uint8Array(0), ["MALFORMED"]);
    // Schemaless + Raw with empty body -> MALFORMED
    await expectCodecError(new Uint8Array([0x00]), ["MALFORMED"]);
    // Reserved entropy mode (bits 2..3 == 0b11 -> 0x0C) -> UNSUPPORTED
    for (const f of [0x0c, 0x0d, 0x0e, 0x1c, 0x8c, 0xff]) {
      await expectCodecError(new Uint8Array([f, 0x7b, 0x7d]), ["UNSUPPORTED"]);
    }
    // Schema version 3 (R6 slot, bits 0..1 == 0b11) -> UNSUPPORTED
    for (const f of [0x03, 0x07, 0x0b, 0x17, 0x83]) {
      await expectCodecError(new Uint8Array([f, 0x7b, 0x7d]), ["UNSUPPORTED"]);
    }
    // Schemaless with schema-only flags (has_templates / has_nested_col / has_act6f) -> MALFORMED
    for (const f of [0x10, 0x20, 0x40, 0x14, 0x28, 0x44, 0x70]) {
      await expectCodecError(new Uint8Array([f, 0x7b, 0x7d]), ["MALFORMED"]);
    }
    // Empty bundle payload for compressed modes -> MALFORMED
    for (const f of [0x01, 0x02, 0x04, 0x05, 0x08, 0x09, 0x15, 0x19]) {
      await expectCodecError(new Uint8Array([f]), ["MALFORMED"]);
    }

    const encRaw = (s: string) => {
      const b = new TextEncoder().encode(s);
      const out = new Uint8Array(1 + b.length);
      out[0] = FLAG_ENTROPY_RAW;
      out.set(b, 1);
      return out;
    };

    // Invalid UTF-8
    await expectCodecError(new Uint8Array([FLAG_ENTROPY_RAW, 0x7b, 0xff, 0xfe, 0x7d]), ["MALFORMED"]);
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

    // Trailing bytes after valid LZMA1 schema bundle stream
    const validLzma = await encodeGenericPayload(loadExample("r5-medication-summary"));
    expect(validLzma[0]! & FLAG_ENTROPY_MASK).toBe(FLAG_ENTROPY_LZMA1);
    const lzmaTrailing = new Uint8Array(validLzma.length + 3);
    lzmaTrailing.set(validLzma);
    lzmaTrailing.set([0xde, 0xad, 0xbe], validLzma.length);
    await expectCodecError(lzmaTrailing, ["MALFORMED"]);

    // Trailing bytes after valid schema bundle stream (LZMA1 or Brotli-11)
    const validChild = await encodeGenericPayload(loadExample("childhood-immunizations-2020"));
    expect([FLAG_ENTROPY_BR11, FLAG_ENTROPY_LZMA1]).toContain(validChild[0]! & FLAG_ENTROPY_MASK);
    const childTrailing = new Uint8Array(validChild.length + 2);
    childTrailing.set(validChild);
    childTrailing.set([0xaa, 0xbb], validChild.length);
    await expectCodecError(childTrailing, ["MALFORMED"]);

    // Trailing garbage byte after valid SHLink-only payload (`flags = 0x80` treats trailing bytes as raw JSON -> MALFORMED)
    const validShl = await encodeGenericPayload(loadExample("shlink-only"));
    const shlTrailing = new Uint8Array(validShl.length + 1);
    shlTrailing.set(validShl);
    shlTrailing[validShl.length] = 0x00;
    await expectCodecError(shlTrailing, ["MALFORMED"]);

    // Non-zero padding bits in SHLink final byte -> MALFORMED
    const shlBadPad = await encodeGenericPayload({
      shlink: { url: "https://a.co/x", key: "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA" },
    });
    shlBadPad[shlBadPad.length - 1] ^= 0x01;
    await expectCodecError(shlBadPad, ["MALFORMED"]);
  }, 180_000);

  test("handles 260+ truncated, bit-flipped, and random fuzz inputs cleanly with 0 WASM traps", async () => {
    const validPayloads = await Promise.all(EXAMPLE_NAMES.map((n) => encodeGenericPayload(loadExample(n))));
    const cases: Uint8Array[] = [];

    // 1. Truncations of every valid payload (72 cases)
    for (const p of validPayloads) {
      for (let step = 1; step <= 12; step++) {
        const cut = Math.max(1, Math.floor((p.length * step) / 13));
        if (cut < p.length) cases.push(p.slice(0, cut));
      }
    }

    // 2. Deterministic single/multi-byte corruptions of valid payloads (72 cases)
    let seed = 0x12345678;
    const nextU8 = () => {
      seed ^= seed << 13;
      seed ^= seed >>> 17;
      seed ^= seed << 5;
      return seed & 0xff;
    };
    for (let i = 0; i < 72; i++) {
      const base = validPayloads[i % validPayloads.length]!.slice();
      const flips = 1 + (i % 4);
      for (let f = 0; f < flips; f++) {
        const idx = 1 + (nextU8() % Math.max(1, base.length - 1));
        base[idx] ^= 1 << (nextU8() & 7);
      }
      cases.push(base);
    }

    // 3. Pure random fuzz payloads across valid & invalid v3 flag bytes (130 cases)
    const v3Flags = [0x00, 0x01, 0x02, 0x04, 0x05, 0x06, 0x08, 0x09, 0x0a, 0x15, 0x19, 0x25, 0x39, 0x59, 0x79, 0x80, 0x85, 0x89];
    for (let i = 0; i < 130; i++) {
      const len = 1 + (nextU8() % 180);
      const buf = new Uint8Array(len);
      buf[0] = i < 108 ? v3Flags[i % v3Flags.length]! : nextU8();
      for (let j = 1; j < len; j++) buf[j] = nextU8();
      cases.push(buf);
    }

    expect(cases.length).toBeGreaterThanOrEqual(260);

    let rejected = 0;
    let traps = 0;
    for (const c of cases) {
      try {
        await runCodec(wasmBytes, c, { skipAudit: true, readInfo: false });
      } catch (e) {
        if (e instanceof CodecError) {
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
    expect(rejected).toBeGreaterThan(240);
    console.log(`[fuzz] tested=${cases.length}, clean_rejections=${rejected}, traps=${traps}`);
  }, 180_000);
});

describe("WASM shc_encode -> shc_decode (v3 Tier-1 Schema + SpecDict-2M + Brotli-11 / LZMA1(lc=0) + Act6F-Rng)", () => {
  test("round-trips all 6 examples ({ bundle } and { shlink }) deterministically and matches checked vectors", async () => {
    const vectors = JSON.parse(readFileSync(join(HERE, "vectors", "brotli-colfhir-and-errors.json"), "utf8")).vectors;
    const r5Vector = vectors.find((v: any) => v.name === "v3-r5-medication-summary");
    const childVector = vectors.find((v: any) => v.name === "v3-childhood-immunizations-2020");

    for (const name of EXAMPLE_NAMES) {
      const example = loadExample(name);
      if (name === "shlink-only") {
        const enc = await callCodecExport(wasmMod, "shc_encode", JSON.stringify(example, null, 2));
        expect(enc.status).toBe(0);
        expect(enc.bytes[0]).toBe(FLAG_HAS_SHLINK);
        const minEnc = await encodeCodec(wasmMod, example);
        expect(enc.bytes).toEqual(minEnc.bytes);
        const dec = await runCodec(wasmBytes, enc.bytes);
        expect(dec.shlink).toEqual(example.shlink);
        expect(dec.text).toBe(JSON.stringify({ shlink: example.shlink }));
        continue;
      }

      // Pretty-printed prepared { bundle } produces identical wire bytes to minified JSON
      const prepared = prepareBundle(example.bundle).bundle;
      const env = { bundle: prepared };
      const enc = await callCodecExport(wasmMod, "shc_encode", JSON.stringify(env, null, 2));
      expect(enc.status).toBe(0);

      const minEnc = await encodeCodec(wasmMod, env);
      expect(enc.bytes).toEqual(minEnc.bytes);

      if (name === "r5-medication-summary") {
        expect(Buffer.from(enc.bytes).toString("hex")).toBe(r5Vector.inputHex);
      }
      if (name === "childhood-immunizations-2020") {
        expect(Buffer.from(enc.bytes).toString("hex")).toBe(childVector.inputHex);
      }

      const dec = await runCodec(wasmBytes, enc.bytes);
      expect(dec.bundle).toEqual(prepared);
      expect(dec.shlink).toBeUndefined();
    }
  }, 180_000);

  test("v3 Hybrid-B templates + LZMA1(lc=0) + Act6F-Rng pulls real timeseries & SampledData bundles (including 14-day CGM!) into single QR codes with 100% lossless round-trip", async () => {
    const cases: Array<{ label: string; relPath: string; maxCardBytes: number; expectAct6f?: boolean }> = [
      { label: "cgm-clinic-3d", relPath: "../cgm-agp/examples/clinic-3d-compact.json", maxCardBytes: 750, expectAct6f: true },
      { label: "cgm-libre-14d", relPath: "../cgm-agp/examples/libre-14d.json", maxCardBytes: 2200, expectAct6f: true },
      { label: "bp-controlled-30d", relPath: "../bp-smbp/examples/controlled-30d.json", maxCardBytes: 1400 },
      { label: "ecg-stemi", relPath: "../ecg-strip/examples/stemi.json", maxCardBytes: 1500, expectAct6f: true },
      { label: "dental-stage3-periodontitis", relPath: "../dental-chart/examples/stage3-periodontitis.json", maxCardBytes: 1850 },
      { label: "dental-restorative-implants", relPath: "../dental-chart/examples/restorative-implants.json", maxCardBytes: 1800 },
    ];
    for (const c of cases) {
      const raw = JSON.parse(readFileSync(join(HERE, c.relPath), "utf8"));
      const prepared = prepareBundle(raw.bundle ?? raw, { stripGeneratedNarratives: true }).bundle;
      const env = { bundle: prepared };
      const enc = await encodeCodec(wasmMod, env);
      const flags = enc.bytes[0]!;
      expect([1, 2]).toContain(flags & FLAG_SCHEMA_VER_MASK);
      if (c.expectAct6f) {
        expect((flags & FLAG_HAS_ACT6F) !== 0).toBe(true);
      }
      const card = pack({ codec: { id: 2 }, input: enc.bytes });
      expect(card.length).toBeLessThanOrEqual(c.maxCardBytes);

      const dec = await runCodec(wasmBytes, enc.bytes, { maxInputBytes: 65536 });
      expect(dec.bundle).toEqual(prepared);
      console.log(
        `[v3 ${c.label}] wire=${enc.bytes.length} B, card=${card.length} B, flags=0x${flags.toString(16).padStart(2, "0")}`,
      );
    }

    // Hybrid schema-encoded bundle + embedded SHLink
    const childBundle = prepareBundle(loadExample("childhood-immunizations-2020").bundle).bundle;
    const shlink = loadExample("shlink-only").shlink;
    const encHybrid = await encodeCodec(wasmMod, { bundle: childBundle, shlink });
    expect((encHybrid.bytes[0]! & FLAG_HAS_SHLINK) !== 0).toBe(true);
    const decHybrid = await runCodec(wasmBytes, encHybrid.bytes);
    expect(decHybrid.bundle).toEqual(childBundle);
    expect(decHybrid.shlink).toEqual(shlink);
  }, 180_000);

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
      expect((enc.bytes[0]! & FLAG_HAS_SHLINK) !== 0).toBe(true);
      const dec = await runCodec(wasmBytes, enc.bytes);
      expect(dec.bundle).toEqual(bundle);
      expect(dec.shlink).toEqual(shlink);
    }

    const linkOnly = await callCodecExport(wasmMod, "shc_encode", JSON.stringify({ bundle: null, shlink }));
    expect(linkOnly.status).toBe(0);
    expect(linkOnly.bytes[0]).toBe(FLAG_HAS_SHLINK);
    const decLink = await runCodec(wasmBytes, linkOnly.bytes);
    expect(decLink.shlink).toEqual(shlink);
    expect(decLink.text).toBe(JSON.stringify({ shlink }));

    const bundleOnly = await callCodecExport(wasmMod, "shc_encode", JSON.stringify({ bundle, shlink: null }));
    expect(bundleOnly.status).toBe(0);
    expect(bundleOnly.bytes[0]! & FLAG_HAS_SHLINK).toBe(0);
    const decBundle = await runCodec(wasmBytes, bundleOnly.bytes);
    expect(decBundle.bundle).toEqual(bundle);
  }, 180_000);

  test("compresses large real-world IPS Bundles (epatient-dave ~60 KB & full 106 KB IPS) >= 12x and round-trips", async () => {
    const { measureExtensions } = await import("../../web/site/extensions.ts");
    const { buildFullLongitudinalIpsBundle } = await import("../../web/site/demo-ips-full-bundle.ts");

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

      const ratioMin = Buffer.byteLength(min, "utf8") / enc.bytes.length;
      expect(ratioMin).toBeGreaterThanOrEqual(12);

      const dec = await runCodec(wasmBytes, enc.bytes, { maxInputBytes: 65536 });
      expect(dec.bundle).toEqual(prepared);
      console.log(
        `[shc_encode v3 ${label}] pretty=${Buffer.byteLength(pretty)} B, min=${Buffer.byteLength(min)} B -> ${enc.bytes.length} B (${ratioMin.toFixed(2)}x, flags=0x${enc.bytes[0]!.toString(16)}) in ${enc.milliseconds.toFixed(1)} ms`,
      );
    }
  }, 180_000);

  test("handles minimal empty Bundle cleanly and does not exceed Raw size", async () => {
    const tiny = { resourceType: "Bundle", entry: [] };
    const minBundle = JSON.stringify(tiny);
    const env = { bundle: tiny };
    const enc = await callCodecExport(wasmMod, "shc_encode", JSON.stringify(env));
    expect(enc.status).toBe(0);
    expect(enc.bytes.length).toBeLessThanOrEqual(1 + minBundle.length);
    const dec = await runCodec(wasmBytes, enc.bytes);
    expect(dec.bundle).toEqual(tiny);
  });

  test("rejects bare FHIR Bundle, unknown/duplicate keys, malformed, and out-of-limit shc_encode inputs cleanly with 0 WASM traps", async () => {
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

  test("scale stress: encodes and decodes a >5 MB longitudinal FHIR Bundle inside WASM losslessly with 0 traps", async () => {
    const entries: any[] = [
      {
        fullUrl: "resource:0",
        resource: {
          resourceType: "Patient",
          name: [{ family: "Longitudinal", given: ["WasmScale"] }],
          birthDate: "1982-09-14",
        },
      },
    ];
    for (let i = 1; i <= 15_000; i++) {
      entries.push({
        fullUrl: `resource:${i}`,
        resource: {
          resourceType: "Observation",
          status: "final",
          code: {
            coding: [
              {
                system: "http://loinc.org",
                code: "2339-0",
                display: "Glucose [Mass/volume] in Blood",
              },
            ],
          },
          subject: { reference: "resource:0" },
          effectiveDateTime: `2025-01-${String(1 + (i % 28)).padStart(2, "0")}T08:00:00Z`,
          valueQuantity: { value: 80 + (i % 100), unit: "mg/dL", system: "http://unitsofmeasure.org", code: "mg/dL" },
        },
      });
    }
    const envJson = JSON.stringify({ bundle: { resourceType: "Bundle", type: "collection", entry: entries } });
    expect(envJson.length).toBeGreaterThan(5 * 1024 * 1024);

    const enc = await encodeCodec(wasmMod, envJson);
    expect(enc.bytes.length).toBeLessThan(envJson.length / 20);

    const dec = await runCodec(wasmBytes, enc.bytes, {
      maxInputBytes: Infinity,
      maxOutputBytes: Infinity,
      maxMemoryPages: Infinity,
      maxMemoryBytes: Infinity,
    });
    expect(dec.text).toBe(envJson);
    console.log(
      `[fhir-generic >5MB WASM scale] raw=${envJson.length} B -> wire=${enc.bytes.length} B (${(envJson.length / enc.bytes.length).toFixed(1)}x, flags=0x${enc.bytes[0]!.toString(16)}) encMs=${enc.milliseconds.toFixed(0)} decMs=${dec.milliseconds.toFixed(0)}`,
    );
  }, 180_000);
});
