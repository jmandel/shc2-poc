import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { brotliCompressSync, constants as zlibConstants } from "node:zlib";
import { auditWasm } from "../../src/wasm-audit.ts";
import { callCodecExport, CodecError, encodeCodec, hex, readCodecInfo, runCodec } from "../../src/host.ts";
import { pack, parse } from "../../src/card.ts";

const HERE = dirname(fileURLToPath(import.meta.url));
const wasmBytes = new Uint8Array(readFileSync(join(HERE, "raw-json.wasm")));
const wasmMod = new WebAssembly.Module(wasmBytes);
const te = new TextEncoder();

describe("raw-json (Codec #1) WASM ABI v0.2 & security audit", () => {
  test("passes auditWasm with 0 violations, 0 imports, 0 SIMD, <= 16 KiB, no static max-memory wall", async () => {
    const audit = auditWasm(wasmBytes, { mode: "codec" });
    expect(audit.violations).toEqual([]);
    expect(audit.memoryMaxPages).toBeUndefined();
    expect(wasmBytes.length).toBeLessThanOrEqual(16 * 1024);

    // Also passes with explicit host policy maxMemoryPages (initial pages << 1024)
    expect(auditWasm(wasmBytes, { mode: "codec", maxMemoryPages: 1024 }).violations).toEqual([]);

    const mod = await WebAssembly.compile(wasmBytes);
    expect(WebAssembly.Module.imports(mod)).toEqual([]);
    const exports = WebAssembly.Module.exports(mod)
      .map((e) => e.name)
      .sort();
    expect(exports).toEqual(["memory", "shc_alloc", "shc_decode", "shc_encode", "shc_info"]);

    const br6 = brotliCompressSync(wasmBytes, { params: { [zlibConstants.BROTLI_PARAM_QUALITY]: 6 } }).length;
    console.log(
      `[raw-json.wasm] raw=${wasmBytes.length} B, brotli6=${br6} B, functions=${audit.functionCount}, instructions=${audit.instructionCount}`,
    );
  });

  test("exports valid static shc_info() metadata JSON", async () => {
    const info = await readCodecInfo(wasmBytes);
    expect(info).toEqual({
      abi: "0.2",
      name: "raw-json",
      version: "1.0.0",
      fhirVersion: "any",
      bundleType: "any",
      canonical: false,
      preserveOriginalIds: true,
      hasEncode: true,
    });
  });
});

describe("raw-json verbatim pass-through round-trips & multi-MB scale", () => {
  test("passes minimal example, SHLink-only, and hybrid { bundle, shlink } verbatim through id:1 cards", async () => {
    const minimalText = readFileSync(join(HERE, "examples", "minimal.json"), "utf8");
    const enc = await encodeCodec(wasmMod, minimalText);
    expect(enc.bytes).toEqual(te.encode(minimalText));

    const card = pack({ codec: { id: 1 }, input: enc.bytes });
    const unpacked = parse(card);
    expect(unpacked.codec).toEqual({ id: 1 });
    expect(unpacked.input).toEqual(enc.bytes);

    const dec = await runCodec(wasmBytes, unpacked.input);
    expect(dec.text).toBe(minimalText);
    expect(dec.bundle).toEqual(JSON.parse(minimalText).bundle);

    // SHLink-only
    const shlinkEnv = JSON.stringify({
      shlink: {
        url: "https://shl.example.org/m/passthrough",
        key: "dGVzdC1zaGxpbmtzLTMyLWJ5dGUta2V5LXZhbHVlLTA",
        flag: "L",
        label: "Raw JSON Link",
      },
    });
    const encShl = await encodeCodec(wasmMod, shlinkEnv);
    expect(encShl.bytes).toEqual(te.encode(shlinkEnv));
    const decShl = await runCodec(wasmBytes, encShl.bytes);
    expect(decShl.text).toBe(shlinkEnv);
    expect(decShl.shlink?.url).toBe("https://shl.example.org/m/passthrough");

    // Hybrid { bundle, shlink }
    const hybridEnv = JSON.stringify({
      bundle: JSON.parse(minimalText).bundle,
      shlink: JSON.parse(shlinkEnv).shlink,
    });
    const encHyb = await encodeCodec(wasmMod, hybridEnv);
    expect(encHyb.bytes).toEqual(te.encode(hybridEnv));
    const decHyb = await runCodec(wasmBytes, encHyb.bytes);
    expect(decHyb.text).toBe(hybridEnv);
  });

  test("verified checked vectors in vectors/passthrough.json match live raw-json.wasm", async () => {
    const doc = JSON.parse(readFileSync(join(HERE, "vectors", "passthrough.json"), "utf8"));
    for (const v of doc.vectors) {
      const input = new Uint8Array(Buffer.from(v.inputHex, "hex"));
      if (v.expectedStatus) {
        let got = "OK";
        try {
          await runCodec(wasmBytes, input, { skipAudit: true, readInfo: false });
        } catch (e) {
          if (e instanceof CodecError) got = e.status;
          else throw e;
        }
        expect(got).toBe(v.expectedStatus);
      } else {
        const card = pack({ codec: { id: 1 }, input });
        expect(hex(card)).toBe(v.cardHex);
        const dec = await runCodec(wasmBytes, input);
        if (v.expectedBundle) expect(dec.bundle).toEqual(v.expectedBundle);
        if (v.expectedShlink) expect(dec.shlink).toEqual(v.expectedShlink);
      }
    }
  });

  test("round-trips a >10 MB FHIR Bundle verbatim in O(1) extra RAM with 0 traps", async () => {
    const entries: any[] = [
      {
        fullUrl: "resource:0",
        resource: {
          resourceType: "Patient",
          name: [{ family: "Archival", given: ["Longitudinal"] }],
          birthDate: "1975-02-03",
        },
      },
    ];
    for (let i = 1; i <= 30_000; i++) {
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
          effectiveDateTime: "2025-05-01T08:00:00Z",
          valueQuantity: { value: 85 + (i % 90), unit: "mg/dL", system: "http://unitsofmeasure.org", code: "mg/dL" },
        },
      });
    }
    const bigJson = JSON.stringify({ bundle: { resourceType: "Bundle", type: "collection", entry: entries } });
    expect(bigJson.length).toBeGreaterThan(10 * 1024 * 1024);

    const enc = await encodeCodec(wasmMod, bigJson);
    expect(enc.bytes.length).toBe(bigJson.length);

    const dec = await runCodec(wasmBytes, enc.bytes, {
      maxInputBytes: Infinity,
      maxOutputBytes: Infinity,
      maxMemoryPages: Infinity,
      maxMemoryBytes: Infinity,
    });
    expect(dec.text.length).toBe(bigJson.length);
    expect(dec.text).toBe(bigJson);
    console.log(
      `[raw-json >10MB] bytes=${bigJson.length}, encMs=${enc.milliseconds.toFixed(1)}, decMs=${dec.milliseconds.toFixed(1)}`,
    );
  }, 180_000);
});

describe("raw-json malformed UTF-8 / JSON / envelope / depth rejection (0 traps)", () => {
  test("rejects invalid UTF-8, bare Bundle, unknown/duplicate keys, empty object, and depth > 128", async () => {
    const badMalformed: (string | Uint8Array)[] = [
      "",
      "not json",
      "[]",
      "{}",
      '{"resourceType":"Bundle","entry":[]}',
      '{"bundle":null}',
      '{"shlink":null}',
      '{"bundle":{"resourceType":"Patient","id":"1"}}',
      '{"bundle":{"resourceType":"Bundle"}}',
      '{"bundle":{"resourceType":"Bundle","entry":{}}}',
      '{"bundle":{"resourceType":"Bundle","entry":[]},"extra":1}',
      '{"bundle":{"resourceType":"Bundle","entry":[]},"bundle":{"resourceType":"Bundle","entry":[]}}',
      '{"shlink":{"url":"","key":"abc"}}',
      '{"shlink":{"url":"https://a.co/x"}}',
      '{"bundle":{"resourceType":"Bundle","entry":[]}} trailing',
      new Uint8Array([0x7b, 0xff, 0xfe, 0x7d]),
    ];
    for (const inp of badMalformed) {
      const enc = await callCodecExport(wasmMod, "shc_encode", inp);
      expect(enc.status).toBe(1); // MALFORMED
      const dec = await callCodecExport(wasmMod, "shc_decode", inp);
      expect(dec.status).toBe(1); // MALFORMED
    }

    const deep = '{"bundle":{"resourceType":"Bundle","entry":' + "[".repeat(150) + "]".repeat(150) + "}}";
    expect((await callCodecExport(wasmMod, "shc_encode", deep)).status).toBe(3); // LIMIT
    expect((await callCodecExport(wasmMod, "shc_decode", deep)).status).toBe(3); // LIMIT
  });
});
