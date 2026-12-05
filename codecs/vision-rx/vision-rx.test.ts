import { describe, expect, test } from "bun:test";
import { deflateRawSync } from "node:zlib";
import { pack, parse } from "../../src/card.ts";
import { CodecError, hex, runCodec } from "../../src/host.ts";
import { bytesToDigits, digitsToBytes, toQr } from "../../src/transport.ts";
import { auditWasm } from "../../src/wasm-audit.ts";
import {
  decodeWire,
  encodeModel,
  encodeModelJson,
  loadCodec,
  readCodecInfo,
  roundTripCard,
  ST,
} from "./codec-host.ts";
import { fromBundle, toBundle } from "./model.ts";
import type { VisionRx } from "./model.d.ts";
import { SAMPLES } from "./samples.ts";

const { wasm, module: mod, hash, hashHex } = await loadCodec();

describe("vision-rx WASM static audit & ABI v0.2 compliance", () => {
  test("auditWasm passes with 0 violations, 0 imports, no floats, bounded max memory (256 pages)", () => {
    const audit = auditWasm(wasm);
    expect(audit.violations).toEqual([]);
    expect(audit.memoryMaxPages).toBe(256);
    expect(WebAssembly.Module.imports(mod)).toEqual([]);
    const exports = WebAssembly.Module.exports(mod).map((e) => `${e.name}:${e.kind}`).sort();
    expect(exports).toEqual([
      "memory:memory",
      "shc_alloc:function",
      "shc_decode:function",
      "shc_encode:function",
      "shc_info:function",
    ]);
  });

  test("shc_info() returns exact CODEC-ABI v0.2 metadata from static .rodata", async () => {
    const info = await readCodecInfo(wasm);
    expect(info).toEqual({
      abi: "0.2",
      name: "vision-rx",
      version: "0.2.0",
      fhirVersion: "4.0.1",
      bundleType: "collection",
      canonical: true,
      hasEncode: true,
      maxMemoryPages: 256,
    });
  });

  test("shc_alloc(0) returns a valid non-zero pointer", () => {
    const inst = new WebAssembly.Instance(mod, {});
    const alloc = inst.exports.shc_alloc as (len: number) => number;
    expect(alloc(0) >>> 0).toBeGreaterThan(0);
  });
});

describe("showcase samples: lossless SHA-256 card round-trip & byte-for-byte Bundle parity", () => {
  for (const sample of SAMPLES) {
    test(`${sample.id}: JSON -> shc_encode -> SHA-256 card -> QR digits -> parse -> runCodec`, async () => {
      // Also check that examples/<id>.model.json matches samples.ts exactly.
      const diskModel = await Bun.file(
        new URL(`./examples/${sample.id}.model.json`, import.meta.url),
      ).json();
      expect(diskModel).toEqual(sample.model);

      const rt = await roundTripCard(wasm, mod, sample.model);

      // Byte-for-byte match between Rust WASM shc_decode and TS toBundle().
      const rawDecode = decodeWire(mod, rt.wireBytes);
      expect(rawDecode.status).toBe(ST.OK);
      const expectedJson = JSON.stringify(toBundle(sample.model));
      expect(rawDecode.text).toBe(expectedJson);
      expect(rt.decoded.bundle).toEqual(toBundle(sample.model));

      // Lossless lifting from FHIR R4 Bundle back to VisionRx.
      const lifted = fromBundle(rt.decoded.bundle);
      expect(lifted).toEqual(sample.model);

      // Canonical re-encode: encoding the lifted model yields byte-identical wire bytes.
      const reEncoded = encodeModel(mod, lifted);
      expect(reEncoded.status).toBe(ST.OK);
      expect(reEncoded.bytes).toEqual(rt.wireBytes);

      // Check card prefix is 0x00 || sha256(wasm) (33 bytes) + wire + 2-byte check.
      expect(rt.cardBytes[0]).toBe(0);
      expect(hex(rt.cardBytes.subarray(1, 33))).toBe(hashHex);
      expect(rt.cardBytes.length).toBe(33 + rt.wireBytes.length + 2);
    });
  }

  test("simple-myopia SHA-256 card is ultra-compact (~60-75 bytes total)", async () => {
    const simple = SAMPLES.find((s) => s.id === "simple-myopia")!;
    const rt = await roundTripCard(wasm, mod, simple.model);
    expect(rt.cardBytes.length).toBeGreaterThanOrEqual(55);
    expect(rt.cardBytes.length).toBeLessThanOrEqual(75);
  });
});

describe("edge cases, boundaries, and canonical deduplication", () => {
  const edgeCases: { name: string; model: VisionRx }[] = [
    {
      name: "minimal anonymous patient, no prescriber, no PD, single lens",
      model: {
        patient: {},
        dateWritten: "2026-01-01",
        lensSpecifications: [{ product: "lens", eye: "right", sphere: 0 }],
      },
    },
    {
      name: "extreme optical bounds + 2 prisms + binocular & monocular PD + custom qualification",
      model: {
        patient: {
          family: "Østergård-Müller",
          given: ["Sørén", "A.", "B.", "C."],
          birthDate: "1900-01-01",
        },
        prescriber: {
          family: "O'Brien",
          given: ["Claire"],
          qualification: "DO",
          npi: "0000000000",
        },
        dateWritten: "2024-02-29",
        expires: "2035-05-16", // 4094 days after 2024-02-29
        pdMm: 80,
        pdRightMm: 20,
        pdLeftMm: 45,
        lensSpecifications: [
          {
            product: "lens",
            eye: "right",
            sphere: -25,
            cylinder: -12,
            axis: 1,
            add: 0.25,
            prism: [
              { amount: 0.25, base: "in" },
              { amount: 20, base: "out" },
            ],
            power: -0.25,
            backCurve: 6,
            diameter: 8,
            duration: { value: 365, unit: "d" },
            color: "Amber \"15%\"",
            brand: "Zeiss\\SmartLife",
            note: "Boundary test: -0.25, -0.5, -0.75 & unicode Δ ± °",
          },
          {
            product: "contact",
            eye: "left",
            sphere: 25,
            cylinder: 12,
            axis: 180,
            add: 5,
            prism: [
              { amount: 0.75, base: "up" },
              { amount: 1.25, base: "down" },
            ],
            power: 25,
            backCurve: 11,
            diameter: 18,
            duration: { value: 2, unit: "wk" },
            color: "Clear",
            brand: "Different Brand",
            note: "Different note",
          },
        ],
      },
    },
    {
      name: "negative fractional diopters (-0.25, -0.5, -0.75) format with sign",
      model: {
        patient: { family: "Test" },
        dateWritten: "2026-05-01",
        lensSpecifications: [
          {
            product: "lens",
            eye: "right",
            sphere: -0.25,
            cylinder: -0.5,
            axis: 45,
            power: -0.75,
            backCurve: 8.05,
            diameter: 14.0,
          },
        ],
      },
    },
    {
      name: "JSON unicode escapes (including surrogate pair) round-trip",
      model: {
        patient: { family: "Tanaka", given: ["Yuki"] },
        dateWritten: "2155-12-31",
        lensSpecifications: [
          {
            product: "lens",
            eye: "left",
            sphere: 1.5,
            note: "Frame: café 👓",
          },
        ],
      },
    },
  ];

  for (const tc of edgeCases) {
    test(tc.name, async () => {
      const rt = await roundTripCard(wasm, mod, tc.model);
      const raw = decodeWire(mod, rt.wireBytes);
      expect(raw.status).toBe(ST.OK);
      expect(raw.text).toBe(JSON.stringify(toBundle(tc.model)));
      expect(fromBundle(rt.decoded.bundle)).toEqual(tc.model);
    });
  }

  test("JSON escape sequences (\\uXXXX and surrogate pairs) parse identically", () => {
    const escaped =
      '{"patient":{"family":"caf\\u00e9"},"dateWritten":"2026-04-10","lensSpecifications":[{"product":"lens","eye":"right","sphere":-1.50,"note":"\\ud83d\\udc53 ok"}]}';
    const enc = encodeModelJson(mod, escaped);
    expect(enc.status).toBe(ST.OK);
    const dec = decodeWire(mod, enc.bytes);
    expect(dec.status).toBe(ST.OK);
    const bundle = JSON.parse(dec.text);
    const lifted = fromBundle(bundle);
    expect(lifted.patient.family).toBe("café");
    expect(lifted.lensSpecifications[0]!.note).toBe("👓 ok");
  });
});

describe("malformed / corrupted / truncated / fuzz inputs return clean status with 0 WASM traps", () => {
  test("empty input returns MALFORMED", () => {
    const res = decodeWire(mod, new Uint8Array(0));
    expect(res.status).toBe(ST.MALFORMED);
  });

  test("version 0 returns MALFORMED; version 2..15 returns UNSUPPORTED", () => {
    expect(decodeWire(mod, new Uint8Array([0x00, 0x00, 0x00, 0x00])).status).toBe(ST.MALFORMED);
    for (let v = 2; v <= 15; v++) {
      expect(decodeWire(mod, new Uint8Array([v << 4, 0, 0, 0])).status).toBe(ST.UNSUPPORTED);
    }
  });

  test("every truncated prefix of every encoded showcase sample returns MALFORMED", () => {
    for (const sample of SAMPLES) {
      const wire = encodeModel(mod, sample.model).bytes;
      for (let len = 0; len < wire.length; len++) {
        const res = decodeWire(mod, wire.subarray(0, len));
        expect(res.status).toBe(ST.MALFORMED);
      }
    }
  });

  test("extra trailing byte returns MALFORMED", () => {
    const wire = encodeModel(mod, SAMPLES[2]!.model).bytes;
    const extended = new Uint8Array(wire.length + 1);
    extended.set(wire);
    expect(decodeWire(mod, extended).status).toBe(ST.MALFORMED);
  });

  test("non-zero trailing padding bits, extra pool string, and reserved pool mode", () => {
    // Minimal model: header(1B) + empty_pool(1B) + date(17b) + nspecs(2b) + spec(15b + 8b sphere) = 42 bits -> 6 pad bits.
    const minimal: VisionRx = {
      patient: {},
      dateWritten: "2026-01-01",
      lensSpecifications: [{ product: "lens", eye: "right", sphere: -1 }],
    };
    const wire = encodeModel(mod, minimal).bytes;
    const tampered = wire.slice();
    tampered[tampered.length - 1] |= 0x01; // flip lowest pad bit
    expect(decodeWire(mod, tampered).status).toBe(ST.MALFORMED);

    // Extra unconsumed string in pool -> MALFORMED
    const extraPool = new Uint8Array([wire[0]!, 6, 0x65, 0x78, 0x74, 0x72, 0x61, 0x00, ...wire.subarray(2)]);
    expect(decodeWire(mod, extraPool).status).toBe(ST.MALFORMED);

    // Reserved pool mode 3 -> UNSUPPORTED
    const badPoolMode = new Uint8Array([wire[0]!, (3 << 6) | 2, 0x61, 0x00, ...wire.subarray(2)]);
    expect(decodeWire(mod, badPoolMode).status).toBe(ST.UNSUPPORTED);
  });

  test("card checksum detects single-bit corruption before codec runs", () => {
    const wire = encodeModel(mod, SAMPLES[0]!.model).bytes;
    const card = pack({ codec: { sha256: hash }, input: wire });
    for (const idx of [0, 10, 33, card.length - 1]) {
      const bad = card.slice();
      bad[idx] ^= 0x01;
      expect(() => parse(bad)).toThrow();
    }
  });

  test("runCodec throws CodecError(MALFORMED/UNSUPPORTED) on bad wire inputs without trapping", async () => {
    await expect(runCodec(wasm, new Uint8Array([0x20, 0x00]))).rejects.toMatchObject({
      status: "UNSUPPORTED",
    } satisfies Partial<CodecError>);
    await expect(runCodec(wasm, new Uint8Array([0x10]))).rejects.toMatchObject({
      status: "MALFORMED",
    } satisfies Partial<CodecError>);
  });

  test("500 deterministic pseudo-random fuzz inputs never trap and maintain canonicality if accepted", () => {
    let seed = 0x51a7_9f3d;
    const nextByte = () => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      return (seed >>> 24) & 0xff;
    };
    for (let i = 0; i < 500; i++) {
      const len = nextByte() % 96;
      const bytes = new Uint8Array(len);
      // Bias half of inputs toward version 1 so decoder exercises deep branches.
      for (let j = 0; j < len; j++) bytes[j] = nextByte();
      if (len > 0 && (i & 1) === 0) bytes[0] = (bytes[0]! & 0x0f) | 0x10;
      const res = decodeWire(mod, bytes);
      expect([ST.OK, ST.MALFORMED, ST.UNSUPPORTED, ST.LIMIT]).toContain(res.status);
      if (res.status === ST.OK) {
        // Any accepted byte string MUST re-encode to the exact same bytes (canonical!).
        const lifted = fromBundle(JSON.parse(res.text));
        const re = encodeModel(mod, lifted);
        expect(re.status).toBe(ST.OK);
        expect(re.bytes).toEqual(bytes);
      }
    }
  });
});

describe("shc_encode strict validation (never drops or approximates)", () => {
  const base: VisionRx = {
    patient: { family: "Doe" },
    dateWritten: "2026-04-10",
    lensSpecifications: [{ product: "lens", eye: "right", sphere: -2.25 }],
  };

  const badJsons: [string, string][] = [
    ["inexact sphere (-2.30)", JSON.stringify({ ...base, lensSpecifications: [{ product: "lens", eye: "right", sphere: -2.3 }] })],
    ["out-of-range sphere (-25.25)", JSON.stringify({ ...base, lensSpecifications: [{ product: "lens", eye: "right", sphere: -25.25 }] })],
    ["out-of-range cylinder (+12.25)", JSON.stringify({ ...base, lensSpecifications: [{ product: "lens", eye: "right", cylinder: 12.25 }] })],
    ["axis 0", JSON.stringify({ ...base, lensSpecifications: [{ product: "lens", eye: "right", axis: 0 }] })],
    ["axis 181", JSON.stringify({ ...base, lensSpecifications: [{ product: "lens", eye: "right", axis: 181 }] })],
    ["axis non-integer", JSON.stringify({ ...base, lensSpecifications: [{ product: "lens", eye: "right", axis: 90.5 }] })],
    ["add 0", JSON.stringify({ ...base, lensSpecifications: [{ product: "lens", eye: "right", add: 0 }] })],
    ["add 5.25", JSON.stringify({ ...base, lensSpecifications: [{ product: "lens", eye: "right", add: 5.25 }] })],
    ["empty prism array", JSON.stringify({ ...base, lensSpecifications: [{ product: "lens", eye: "right", prism: [] }] })],
    ["3 prisms", JSON.stringify({ ...base, lensSpecifications: [{ product: "lens", eye: "right", prism: [{ amount: 1, base: "up" }, { amount: 1, base: "in" }, { amount: 1, base: "out" }] }] })],
    ["backCurve 5.99", JSON.stringify({ ...base, lensSpecifications: [{ product: "contact", eye: "right", backCurve: 5.99 }] })],
    ["diameter 14.25 (not 0.1 step)", JSON.stringify({ ...base, lensSpecifications: [{ product: "contact", eye: "right", diameter: 14.25 }] })],
    ["duration value 0", JSON.stringify({ ...base, lensSpecifications: [{ product: "contact", eye: "right", duration: { value: 0, unit: "d" } }] })],
    ["duration unit yr", JSON.stringify({ ...base, lensSpecifications: [{ product: "contact", eye: "right", duration: { value: 1, unit: "yr" } }] })],
    ["pdMm 63.25 (not 0.5 step)", JSON.stringify({ ...base, pdMm: 63.25 })],
    ["pdRightMm 19.5", JSON.stringify({ ...base, pdRightMm: 19.5 })],
    ["invalid leap date", JSON.stringify({ ...base, dateWritten: "2025-02-29" })],
    ["expires == dateWritten", JSON.stringify({ ...base, expires: "2026-04-10" })],
    ["expires > 4095 days", JSON.stringify({ ...base, expires: "2040-04-10" })],
    ["empty lensSpecifications", JSON.stringify({ ...base, lensSpecifications: [] })],
    ["5 lensSpecifications", JSON.stringify({ ...base, lensSpecifications: Array(5).fill({ product: "lens", eye: "right" }) })],
    ["9-digit NPI", JSON.stringify({ ...base, prescriber: { npi: "123456789" } })],
    ["non-numeric NPI", JSON.stringify({ ...base, prescriber: { npi: "123456789X" } })],
    ["empty prescriber object", JSON.stringify({ ...base, prescriber: {} })],
    ["unknown top-level key", JSON.stringify({ ...base, extra: 1 })],
    ["duplicate JSON key", '{"patient":{},"patient":{},"dateWritten":"2026-04-10","lensSpecifications":[{"product":"lens","eye":"right"}]}'],
    ["control char in note", JSON.stringify({ ...base, lensSpecifications: [{ product: "lens", eye: "right", note: "line1\nline2" }] })],
    ["note > 128 bytes", JSON.stringify({ ...base, lensSpecifications: [{ product: "lens", eye: "right", note: "a".repeat(129) }] })],
    ["scientific notation", '{"patient":{},"dateWritten":"2026-04-10","lensSpecifications":[{"product":"lens","eye":"right","sphere":1e0}]}'],
    ["invalid JSON", "{not json"],
  ];

  for (const [label, json] of badJsons) {
    test(`rejects ${label}`, () => {
      const res = encodeModelJson(mod, json);
      expect(res.status).toBe(ST.MALFORMED);
    });
  }
});

describe("benchmark summary table", () => {
  test("prints exact byte comparison table and WASM stats", async () => {
    const rows = [];
    for (const s of SAMPLES) {
      const bundleJson = JSON.stringify(toBundle(s.model));
      const fhirBytes = new TextEncoder().encode(bundleJson).length;
      const deflateBytes = deflateRawSync(bundleJson, { level: 9 }).length;
      const rt = await roundTripCard(wasm, mod, s.model);
      rows.push({
        sample: s.id,
        fhirJsonBytes: fhirBytes,
        deflateBytes,
        wireBytes: rt.wireBytes.length,
        sha256CardBytes: rt.cardBytes.length,
        qrDigits: rt.digits.length,
        qrVersionL: `V${rt.qr.version}-L (${rt.qr.size}x${rt.qr.size})`,
        vsFhirRatio: `${(fhirBytes / rt.cardBytes.length).toFixed(1)}x`,
        vsDeflateRatio: `${(deflateBytes / rt.cardBytes.length).toFixed(1)}x`,
      });
    }
    console.log(`\nvision-rx.wasm: ${wasm.length} bytes | sha256: ${hashHex}`);
    console.table(rows);
    expect(rows.length).toBe(4);
  });
});
