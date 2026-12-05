import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { brotliCompressSync, deflateRawSync, gzipSync } from "node:zlib";
import { auditWasm } from "../../src/wasm-audit.ts";
import { CodecError, readCodecInfo, runCodec } from "../../src/host.ts";
import { runCodecIsolated } from "../../src/worker-host.ts";
import { pack } from "../../src/card.ts";
import { toQr } from "../../src/transport.ts";
import { prepareBundle } from "./prepare.ts";
import { encodeGenericCard, encodeGenericPayload, loadFhirDict } from "./encode.ts";
import { encodeGenericWire, FLAG_HAS_BUNDLE, FLAG_HAS_SHLINK, FLAG_RAW_UNCOMPRESSED } from "./wire.ts";

const HERE = dirname(fileURLToPath(import.meta.url));
const wasmBytes = new Uint8Array(readFileSync(join(HERE, "fhir-generic.wasm")));
const dictBytes = loadFhirDict();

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

describe("fhir-generic (Codec #1) WASM ABI v0.2 & security audit", () => {
  test("passes auditWasm with 0 violations, 0 imports, 0 floats, 0 SIMD, <= 512 max memory pages", async () => {
    const audit = auditWasm(wasmBytes, { mode: "codec" });
    expect(audit.violations).toEqual([]);
    expect(audit.memoryMaxPages).toBe(512);

    const mod = await WebAssembly.compile(wasmBytes);
    expect(WebAssembly.Module.imports(mod)).toEqual([]);
    const exports = WebAssembly.Module.exports(mod)
      .map((e) => e.name)
      .sort();
    expect(exports).toEqual(["memory", "shc_alloc", "shc_decode", "shc_info"]);

    expect(dictBytes.length).toBe(114_688);
    expect(wasmBytes.length).toBeLessThan(256 * 1024);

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
      version: "1.0.0",
      fhirVersion: "any",
      bundleType: "any",
      canonical: false,
      preserveOriginalIds: true,
      maxMemoryPages: 512,
      hasEncode: false,
    });
  });
});

describe("deep resource:# reference rewrite engine (prepareBundle)", () => {
  test("rewrites full HTTP URLs, relative Type/id, ./Type/id, /_history/v, nested Composition.section[].entry[], while preserving #contained and external URLs", () => {
    const ips = loadExample("ips-with-urls");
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
    const r5 = loadExample("r5-medication-summary");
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
    const res = prepareBundle(deep);
    expect(res.bundle.entry[1].resource.subject.reference).toBe("resource:0");
    expect(res.bundle.entry[1].resource.hasMember[0].reference).toBe("resource:2");
    expect(res.bundle.entry[1].resource.extension[0].valueReference.reference).toBe("resource:2");
    expect(res.bundle.entry[2].resource.subject.reference).toBe("resource:0");
    expect(res.bundle.entry[3].resource.target[0].reference).toBe("resource:1");
    expect(res.bundle.entry[3].resource.target[1].reference).toBe("resource:2");
    expect(res.stats.rewrittenRefs).toBe(6);
  });

  test("preserveIds: true returns exact deep clone with zero mutations", () => {
    const ips = loadExample("ips-with-urls");
    const { bundle, stats } = prepareBundle(ips, { preserveIds: true });
    expect(stats).toEqual({ rewrittenEntries: 0, rewrittenRefs: 0, strippedIds: 0, savedBytes: 0 });
    expect(bundle).toEqual(ips);
    expect(bundle).not.toBe(ips);
    expect(JSON.stringify(bundle)).toBe(JSON.stringify(ips));
  });
});

describe("fhir-generic 6 showcase examples: Zstd+112K dict, raw_uncompressed, preserveIds, runCodec & runCodecIsolated", () => {
  test("round-trips all 6 examples and prints benchmark comparison", async () => {
    const rows: Array<Record<string, string | number>> = [];

    for (const name of EXAMPLE_NAMES) {
      const example = loadExample(name);
      const isShlinkOnly = !example.resourceType && !!example.shlink && !example.bundle;

      // 1. Default mode: Zstd + 112K dict + resource:# rewriting ON
      const encDefault = encodeGenericCard(example);
      const decDefault = await runCodec(wasmBytes, encDefault.payload);
      const decIsolated = await runCodecIsolated(wasmBytes, encDefault.payload);

      expect(decIsolated.text).toBe(decDefault.text);
      expect(decDefault.info?.name).toBe("fhir-generic");
      expect(decDefault.info?.fhirVersion).toBe("any");

      if (isShlinkOnly) {
        expect(encDefault.flags).toBe(FLAG_HAS_SHLINK);
        expect(decDefault.bundle).toBeUndefined();
        expect(decDefault.shlink).toEqual(example.shlink);
      } else {
        expect(encDefault.flags).toBe(FLAG_HAS_BUNDLE);
        expect(decDefault.shlink).toBeUndefined();
        const expectedPrepared = prepareBundle(example).bundle;
        expect(decDefault.bundle).toEqual(expectedPrepared);
        expect(decDefault.text).toBe(JSON.stringify(expectedPrepared));
      }

      // 2. preserveIds: true (exact original URLs & IDs round-trip losslessly!)
      const encPreserved = encodeGenericCard(example, { preserveIds: true });
      const decPreserved = await runCodec(wasmBytes, encPreserved.payload);
      if (isShlinkOnly) {
        expect(decPreserved.shlink).toEqual(example.shlink);
      } else {
        expect(decPreserved.bundle).toEqual(example);
        expect(decPreserved.text).toBe(JSON.stringify(example));
      }

      // 3. Browser raw_uncompressed mode (compress: "none", zero Node dependencies via wire.ts)
      const encRaw = encodeGenericWire(example, { compress: "none" });
      if (encRaw.payload.length <= 4096) {
        if (!isShlinkOnly) {
          expect(encRaw.flags).toBe(FLAG_HAS_BUNDLE | FLAG_RAW_UNCOMPRESSED);
        }
        const decRaw = await runCodec(wasmBytes, encRaw.payload);
        expect(decRaw.text).toBe(decDefault.text);
      } else {
        // Test raw_uncompressed on a smaller slice when raw JSON exceeds 4 KiB QR ceiling
        const small = { resourceType: "Bundle" as const, type: "collection", entry: example.entry.slice(0, 2) };
        const encSmallRaw = encodeGenericWire(small, { compress: "none" });
        expect(encSmallRaw.flags).toBe(FLAG_HAS_BUNDLE | FLAG_RAW_UNCOMPRESSED);
        const decSmallRaw = await runCodec(wasmBytes, encSmallRaw.payload);
        expect(decSmallRaw.bundle).toEqual(prepareBundle(small).bundle);
      }

      // Compute card size & QR version using Codec #1 (id = 1)
      const card = await pack({ codec: { id: 1 }, input: encDefault.payload });
      const qr = toQr(card, "L");
      const rawJsonBytes = new TextEncoder().encode(JSON.stringify(example)).length;
      const deflateBytes = deflateRawSync(new TextEncoder().encode(JSON.stringify(example)), { level: 9 }).length;

      rows.push({
        sample: name,
        origJsonB: rawJsonBytes,
        prepJsonB: isShlinkOnly ? rawJsonBytes : encDefault.bundleJsonBytes,
        zstdDefaultB: encDefault.payload.length,
        zstdPreserveB: encPreserved.payload.length,
        savedByResRef: encPreserved.payload.length - encDefault.payload.length,
        deflateOrigB: deflateBytes,
        cardB: card.length,
        qrL: `V${qr.version}-L`,
        decodeMs: Number(decDefault.milliseconds.toFixed(2)),
      });
    }

    console.table(rows);

    // Sanity assertions on compression quality & shlink-only compactness
    const shlRow = rows.find((r) => r.sample === "shlink-only")!;
    expect(Number(shlRow.zstdDefaultB)).toBeLessThan(110);
    const immRow = rows.find((r) => r.sample === "immunization-4doses")!;
    expect(Number(immRow.savedByResRef)).toBeGreaterThan(20);
    const ipsRow = rows.find((r) => r.sample === "ips-with-urls")!;
    expect(Number(ipsRow.savedByResRef)).toBeGreaterThan(40);
  });

  test("round-trips hybrid { bundle, shlink } 1A envelopes in both Zstd and raw_uncompressed modes", async () => {
    const r5Bundle = loadExample("r5-medication-summary");
    const shl = loadExample("shlink-only").shlink;

    // Zstd + resource:# + shlink
    const encZstd = encodeGenericCard({ bundle: r5Bundle, shlink: shl });
    expect(encZstd.flags).toBe(FLAG_HAS_BUNDLE | FLAG_HAS_SHLINK);
    const decZstd = await runCodec(wasmBytes, encZstd.payload);
    expect(decZstd.bundle).toEqual(prepareBundle(r5Bundle).bundle);
    expect(decZstd.shlink).toEqual(shl);

    // Also via isolated worker
    const decIso = await runCodecIsolated(wasmBytes, encZstd.payload);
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
    const encRaw = encodeGenericWire({ bundle: smallBundle, shlink: customShl }, { compress: "none" });
    expect(encRaw.flags).toBe(FLAG_HAS_BUNDLE | FLAG_HAS_SHLINK | FLAG_RAW_UNCOMPRESSED);
    const decRaw = await runCodec(wasmBytes, encRaw.payload);
    expect(decRaw.bundle).toEqual(prepareBundle(smallBundle).bundle);
    expect(decRaw.shlink).toEqual(customShl);

    // Custom SHL flag (> 2 chars) + P flag
    for (const flag of ["P", "LP", "CUSTOM"]) {
      const payload = encodeGenericPayload({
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
    // Reserved flag bits -> UNSUPPORTED
    for (const f of [0x08, 0x10, 0x20, 0x40, 0x80, 0x81, 0xff]) {
      await expectCodecError(new Uint8Array([f, 0x7b, 0x7d]), ["UNSUPPORTED"]);
    }
    // raw_uncompressed without has_bundle
    await expectCodecError(new Uint8Array([0x04]), ["MALFORMED"]);
    await expectCodecError(new Uint8Array([0x06, 0x00]), ["MALFORMED"]);
    // Empty bundle payload
    await expectCodecError(new Uint8Array([FLAG_HAS_BUNDLE]), ["MALFORMED"]);
    await expectCodecError(new Uint8Array([FLAG_HAS_BUNDLE | FLAG_RAW_UNCOMPRESSED]), ["MALFORMED"]);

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

    // Trailing bytes after valid Zstd bundle frame
    const validZstd = encodeGenericPayload(loadExample("r5-medication-summary"));
    const withTrailing = new Uint8Array(validZstd.length + 3);
    withTrailing.set(validZstd);
    withTrailing.set([0xde, 0xad, 0xbe], validZstd.length);
    await expectCodecError(withTrailing, ["MALFORMED"]);

    // Trailing bytes after valid SHLink-only payload
    const validShl = encodeGenericPayload(loadExample("shlink-only"));
    const shlTrailing = new Uint8Array(validShl.length + 1);
    shlTrailing.set(validShl);
    shlTrailing[validShl.length] = 0x00;
    await expectCodecError(shlTrailing, ["MALFORMED"]);

    // Non-zero padding bits in SHLink final byte (flip LSB of last byte if it's a pad bit)
    const shlBadPad = encodeGenericPayload({
      shlink: { url: "https://a.co/x", key: "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA" },
    });
    // url "a.co/x" = 6 bytes -> 1 + 5 + 48 + 256 + 3 = 313 bits = 39 bytes + 1 bit -> 7 trailing pad bits!
    shlBadPad[shlBadPad.length - 1] ^= 0x01;
    await expectCodecError(shlBadPad, ["MALFORMED"]);
  });

  test("handles 240 truncated, bit-flipped, and random fuzz inputs cleanly with 0 WASM traps", async () => {
    const validPayloads = EXAMPLE_NAMES.map((n) => encodeGenericPayload(loadExample(n)));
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
      // Mix of valid flag combos (0x01, 0x02, 0x03, 0x05, 0x07) and arbitrary bytes
      buf[0] = i < 90 ? [0x01, 0x02, 0x03, 0x05, 0x07][i % 5]! : nextU8();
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
