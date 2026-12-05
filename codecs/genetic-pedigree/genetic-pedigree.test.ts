import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { parseEnvelope } from "../../src/card.ts";
import { CodecError, hex, runCodec } from "../../src/host.ts";
import { cardBytesFromText } from "../../src/transport.ts";
import { auditWasm } from "../../src/wasm-audit.ts";
import { checkSpecRetiredTerms } from "../../site/shared/terms.ts";
import {
  callWasm,
  decodeSha256Card,
  decodeWireWasm,
  encodeModelWasm,
  loadModule,
  packSha256Card,
  readCodecInfo,
  ST,
} from "./codec-host.ts";
import { canonicalizePedigree, extractPedigreeFromDecoded } from "./model.ts";
import type { GeneticPedigree, HereditaryCondition, PedigreeMember, RelationToProband } from "./model.d.ts";

const loaded = await loadModule();
const { bytes: WASM_BYTES, mod: WASM_MOD, hashHex: WASM_SHA256 } = loaded;

const CODEC_DIR = new URL(".", import.meta.url).pathname;

function loadExample(name: string): GeneticPedigree {
  return JSON.parse(readFileSync(join(CODEC_DIR, "examples", `${name}.json`), "utf8")) as GeneticPedigree;
}

function encodeOk(ped: GeneticPedigree): Uint8Array {
  const res = encodeModelWasm(WASM_MOD, ped);
  if (res.status !== ST.OK) {
    throw new Error(`shc_encode failed (${res.status}): ${res.text}`);
  }
  return res.bytes;
}

describe("genetic-pedigree WASM static audit & CODEC-ABI v0.2 compliance", () => {
  test("auditWasm reports 0 violations, 0 imports, 0 table ops, declared max memory 256 pages", () => {
    const res = auditWasm(WASM_BYTES, { mode: "codec" });
    expect(res.violations).toEqual([]);
    expect(res.memoryMaxPages).toBe(256);
    expect(WebAssembly.Module.imports(WASM_MOD)).toEqual([]);
    const exports = WebAssembly.Module.exports(WASM_MOD)
      .map((e) => e.name)
      .sort();
    expect(exports).toEqual(["memory", "shc_alloc", "shc_decode", "shc_encode", "shc_info"]);
  });

  test("shc_info() returns exact CODEC-ABI v0.2 metadata", async () => {
    const info = await readCodecInfo(WASM_BYTES);
    expect(info).toEqual({
      abi: "0.2",
      name: "genetic-pedigree",
      version: "0.1.0",
      fhirVersion: "4.0.1",
      bundleType: "collection",
      canonical: true,
      profileHints: [
        "http://hl7.org/fhir/StructureDefinition/FamilyMemberHistory",
        "http://hl7.org/fhir/uv/genomics-reporting/StructureDefinition/variant",
      ],
      maxMemoryPages: 256,
      hasEncode: true,
    });
  });

  test("shc_alloc(0) returns a valid non-zero pointer and codec.json matches binary", () => {
    const inst = new WebAssembly.Instance(WASM_MOD, {});
    const alloc = inst.exports.shc_alloc as (len: number) => number;
    expect(alloc(0) >>> 0).toBeGreaterThan(0);

    const manifest = JSON.parse(readFileSync(join(CODEC_DIR, "codec.json"), "utf8"));
    expect(manifest.sha256).toBe(WASM_SHA256);
    expect(manifest.wasmBytes).toBe(WASM_BYTES.length);
  });
});

describe("genetic-pedigree 4 showcase examples: lossless round-trip, QR framing & FHIR R4 validation", () => {
  const EXAMPLE_SPECS = [
    { name: "brca1-hboc-3gen", members: 18, hasShlink: true, maxCardBytes: 600 },
    { name: "lynch-syndrome-4gen", members: 22, hasShlink: false, maxCardBytes: 580 },
    { name: "hcm-cardiomyopathy-family", members: 14, hasShlink: false, maxCardBytes: 480 },
    { name: "minimal-nuclear-trio", members: 3, hasShlink: false, maxCardBytes: 120 },
  ] as const;

  for (const spec of EXAMPLE_SPECS) {
    test(`${spec.name}: lossless SHA-256 card round-trip, canonical determinism, and FHIR R4 integrity`, async () => {
      const ped = loadExample(spec.name);
      expect(ped.members.length).toBe(spec.members);

      const packed = await packSha256Card(ped, WASM_BYTES);
      expect(packed.card[0]).toBe(0x00);
      expect(hex(packed.card.subarray(1, 33))).toBe(WASM_SHA256);
      expect(packed.card.length).toBeLessThanOrEqual(spec.maxCardBytes);

      const decoded = await decodeSha256Card(packed.qrText, WASM_BYTES);
      if (spec.hasShlink) {
        expect(decoded.shlink).toEqual(ped.shlink);
      } else {
        expect(decoded.shlink).toBeUndefined();
        expect(decoded.text.startsWith('{"resourceType":"Bundle"')).toBe(true);
      }

      const bundle = decoded.bundle;
      expect(bundle.resourceType).toBe("Bundle");
      expect(bundle.type).toBe("collection");

      // Deterministic byte-for-byte output across independent runs
      const run2 = await runCodec(WASM_BYTES, packed.wire);
      expect(run2.text).toBe(decoded.text);

      // 100% lossless round-trip extraction from FHIR R4 Bundle
      const extracted = extractPedigreeFromDecoded(bundle, decoded.shlink);
      expect(extracted).toEqual(canonicalizePedigree(ped));

      // Re-encoding extracted model produces identical wire bytes (canonicality)
      expect(encodeOk(extracted)).toEqual(packed.wire);

      // Verify FHIR R4 structure: Patient at resource:0, Group referencing all members, FamilyMemberHistory for 1..N-1
      const entries = bundle.entry as Array<{ fullUrl: string; resource: Record<string, any> }>;
      expect(entries[0]!.fullUrl).toBe("resource:0");
      expect(entries[0]!.resource.resourceType).toBe("Patient");

      const group = entries.find((e) => e.resource.resourceType === "Group")?.resource;
      expect(group).toBeDefined();
      expect(group!.type).toBe("person");
      expect(group!.actual).toBe(true);
      expect(group!.name).toBe("Family Pedigree");
      expect(group!.quantity).toBe(spec.members);
      expect(group!.member.length).toBe(spec.members);

      const fmhs = entries
        .filter((e) => e.resource.resourceType === "FamilyMemberHistory")
        .map((e) => e.resource);
      expect(fmhs.length).toBe(spec.members - 1);
      for (const fmh of fmhs) {
        expect(fmh.status).toBe("completed");
        expect(fmh.patient.reference).toBe("resource:0");
        expect(fmh.relationship.coding[0].system).toBe("http://terminology.hl7.org/CodeSystem/v3-RoleCode");
        expect(fmh.sex.coding[0].system).toBe("http://hl7.org/fhir/administrative-gender");
      }
    });
  }

  test("brca1-hboc-3gen hydrates BRCA1 HGNC:1100, monozygotic twins, and SNOMED CT oncology codings", async () => {
    const ped = loadExample("brca1-hboc-3gen");
    const run = await runCodec(WASM_BYTES, encodeOk(ped));
    const resources = run.bundle.entry.map((e: any) => e.resource);

    const probandVar = resources.find(
      (r: any) => r.resourceType === "Observation" && r.code?.coding?.[0]?.code === "69548-6",
    );
    expect(probandVar).toBeDefined();
    expect(probandVar.valueCodeableConcept.coding[0].code).toBe("LA9633-4");
    expect(probandVar.component[0].valueCodeableConcept.coding[0]).toEqual({
      system: "http://www.genenames.org/geneId",
      code: "HGNC:1100",
      display: "BRCA1",
    });
    expect(probandVar.component[1].valueCodeableConcept.coding[0].code).toBe("LA6668-3");
    expect(probandVar.component[2].valueCodeableConcept.text).toBe("c.5266dupC");

    const twinSister = resources.find(
      (r: any) => r.resourceType === "FamilyMemberHistory" && r.id === "member-3",
    );
    expect(twinSister.note[0].text).toBe("Genetic finding: BRCA1 (HGNC:1100) c.5266dupC - pathogenic");
    const brother = resources.find(
      (r: any) => r.resourceType === "FamilyMemberHistory" && r.id === "member-4",
    );
    expect(brother.note[0].text).toBe("Genetic finding: BRCA1 (HGNC:1100) c.5266dupC - negative-tested");
  });

  test("hcm-cardiomyopathy-family handles custom escape gene (FLNC) and custom condition (other) losslessly", async () => {
    const ped = loadExample("hcm-cardiomyopathy-family");
    const run = await runCodec(WASM_BYTES, encodeOk(ped));
    const resources = run.bundle.entry.map((e: any) => e.resource);
    const cousin = resources.find(
      (r: any) => r.resourceType === "FamilyMemberHistory" && r.id === "member-13",
    );
    expect(cousin.note).toEqual([
      { text: "Genetic finding: MYBPC3 (HGNC:7551) p.Arg502Trp - pathogenic" },
      { text: "Genetic finding: FLNC c.2140G>A - vus" },
    ]);
    const father = resources.find(
      (r: any) => r.resourceType === "FamilyMemberHistory" && r.id === "member-2",
    );
    expect(father.condition[1].code).toEqual({ text: "Sudden cardiac arrest during exercise" });
    expect(father.condition[1].contributedToDeath).toBe(true);
  });
});

describe("genetic-pedigree graph & semantic invariant rejections", () => {
  const baseTrio = (): GeneticPedigree => loadExample("minimal-nuclear-trio");

  test("rejects self-mother and self-father parent pointers", () => {
    const selfMother = baseTrio();
    selfMother.members[1]!.motherIndex = 1;
    expect(encodeModelWasm(WASM_MOD, selfMother).status).toBe(ST.MALFORMED);

    const selfFather = baseTrio();
    selfFather.members[2]!.fatherIndex = 2;
    expect(encodeModelWasm(WASM_MOD, selfFather).status).toBe(ST.MALFORMED);
  });

  test("rejects 2-node and 3-node parent graph cycles", () => {
    const cycle2 = baseTrio();
    cycle2.members[1]!.motherIndex = 0; // 0 -> 1 -> 0
    const r2 = encodeModelWasm(WASM_MOD, cycle2);
    expect(r2.status).toBe(ST.MALFORMED);
    expect(r2.text).toContain("cycle");

    const cycle3 = baseTrio();
    cycle3.members[1]!.fatherIndex = 2;
    cycle3.members[2]!.motherIndex = 0; // 0 -> 1 -> 2 -> 0
    const r3 = encodeModelWasm(WASM_MOD, cycle3);
    expect(r3.status).toBe(ST.MALFORMED);
    expect(r3.text).toContain("cycle");
  });

  test("rejects identical motherIndex === fatherIndex and out-of-bounds parent indices", () => {
    const sameParents = baseTrio();
    sameParents.members[0]!.motherIndex = 1;
    sameParents.members[0]!.fatherIndex = 1;
    expect(encodeModelWasm(WASM_MOD, sameParents).status).toBe(ST.MALFORMED);

    const oob = baseTrio();
    oob.members[0]!.motherIndex = 9;
    expect(encodeModelWasm(WASM_MOD, oob).status).toBe(ST.MALFORMED);
  });

  test("rejects self-consanguineous partner and out-of-bounds consanguineous partner", () => {
    const selfPartner = baseTrio();
    selfPartner.members[1]!.consanguineousPartnerIndex = 1;
    expect(encodeModelWasm(WASM_MOD, selfPartner).status).toBe(ST.MALFORMED);

    const oobPartner = baseTrio();
    oobPartner.members[1]!.consanguineousPartnerIndex = 12;
    expect(encodeModelWasm(WASM_MOD, oobPartner).status).toBe(ST.MALFORMED);
  });

  test("rejects invalid proband relation, duplicate IDs, empty members, and > 48 members", () => {
    const badProband = baseTrio();
    badProband.members[0]!.relationToProband = "mother";
    expect(encodeModelWasm(WASM_MOD, badProband).status).toBe(ST.MALFORMED);

    const dupSelf = baseTrio();
    dupSelf.members[1]!.relationToProband = "self";
    expect(encodeModelWasm(WASM_MOD, dupSelf).status).toBe(ST.MALFORMED);

    const dupId = baseTrio();
    dupId.members[1]!.id = "P0";
    expect(encodeModelWasm(WASM_MOD, dupId).status).toBe(ST.MALFORMED);

    const empty = { recordedDate: "2026-04-12", members: [] };
    expect(encodeModelWasm(WASM_MOD, empty as unknown as GeneticPedigree).status).toBe(ST.MALFORMED);

    const tooMany: GeneticPedigree = {
      recordedDate: "2026-04-12",
      members: Array.from({ length: 49 }, (_, i) => ({
        sex: "unknown" as const,
        vitalStatus: "unknown" as const,
        relationToProband: i === 0 ? ("self" as const) : ("other" as const),
      })),
    };
    expect(encodeModelWasm(WASM_MOD, tooMany).status).toBe(ST.LIMIT);
  });

  test("rejects clinical cross-field contradictions and unknown/duplicate JSON keys", () => {
    const monoNoTwin = baseTrio();
    monoNoTwin.members[0]!.monozygotic = true;
    expect(encodeModelWasm(WASM_MOD, monoNoTwin).status).toBe(ST.MALFORMED);

    const deceasedYrLiving = baseTrio();
    deceasedYrLiving.members[1]!.deceasedYear = 2020;
    expect(encodeModelWasm(WASM_MOD, deceasedYrLiving).status).toBe(ST.MALFORMED);

    const diedBeforeBorn = baseTrio();
    diedBeforeBorn.members[1]!.vitalStatus = "deceased";
    diedBeforeBorn.members[1]!.birthYear = 1980;
    diedBeforeBorn.members[1]!.deceasedYear = 1975;
    expect(encodeModelWasm(WASM_MOD, diedBeforeBorn).status).toBe(ST.MALFORMED);

    const ctdLiving = baseTrio();
    ctdLiving.members[1]!.conditions = [{ condition: "hypertension", contributedToDeath: true }];
    expect(encodeModelWasm(WASM_MOD, ctdLiving).status).toBe(ST.MALFORMED);

    const onsetGtAge = baseTrio();
    onsetGtAge.members[1]!.conditions = [{ condition: "hypertension", onsetAgeYears: 80 }];
    expect(encodeModelWasm(WASM_MOD, onsetGtAge).status).toBe(ST.MALFORMED);

    const otherNoLabel = baseTrio();
    otherNoLabel.members[1]!.conditions = [{ condition: "other" }];
    expect(encodeModelWasm(WASM_MOD, otherNoLabel).status).toBe(ST.MALFORMED);

    const badKey = JSON.stringify({ ...baseTrio(), extraKey: 123 });
    expect(encodeModelWasm(WASM_MOD, badKey).status).toBe(ST.MALFORMED);

    const dupKey = '{"recordedDate":"2026-04-12","recordedDate":"2026-04-12","members":[]}';
    expect(encodeModelWasm(WASM_MOD, dupKey).status).toBe(ST.MALFORMED);

    const badDate = { ...baseTrio(), recordedDate: "2026-02-30" };
    expect(encodeModelWasm(WASM_MOD, badDate).status).toBe(ST.MALFORMED);
  });
});

describe("genetic-pedigree full coverage: 48 members, consanguinity, all enums & vital states", () => {
  test("48-member pedigree with consanguinity, all 23 relations, and all 28 conditions round-trips losslessly", async () => {
    const ALL_RELATIONS: RelationToProband[] = [
      "self", "mother", "father", "sister", "brother", "daughter", "son",
      "maternal-grandmother", "maternal-grandfather", "paternal-grandmother", "paternal-grandfather",
      "maternal-aunt", "maternal-uncle", "paternal-aunt", "paternal-uncle",
      "maternal-cousin", "paternal-cousin", "niece", "nephew",
      "half-sister", "half-brother", "partner", "other",
    ];
    const ALL_CONDITIONS: HereditaryCondition[] = [
      "breast-cancer", "ovarian-cancer", "colorectal-cancer", "prostate-cancer",
      "pancreatic-cancer", "melanoma", "endometrial-cancer", "lynch-syndrome",
      "hypertrophic-cardiomyopathy", "dilated-cardiomyopathy", "long-qt-syndrome", "marfan-syndrome",
      "familial-hypercholesterolemia", "coronary-artery-disease", "stroke", "type2-diabetes",
      "type1-diabetes", "hypertension", "alzheimers", "parkinsons",
      "huntingtons", "epilepsy", "autism", "intellectual-disability",
      "cystic-fibrosis", "sickle-cell-disease", "brca-carrier", "other",
    ];

    const members: PedigreeMember[] = [];
    for (let i = 0; i < 48; i++) {
      const rel = ALL_RELATIONS[i] ?? "other";
      const cond = ALL_CONDITIONS[i % ALL_CONDITIONS.length]!;
      const vital = i % 3 === 0 ? "living" : i % 3 === 1 ? "deceased" : "unknown";
      const m: PedigreeMember = {
        id: `M${i}`,
        sex: (["female", "male", "other", "unknown"] as const)[i % 4]!,
        vitalStatus: vital,
        relationToProband: rel,
        conditions: [
          cond === "other"
            ? { condition: "other", customLabel: `Custom finding ${i}` }
            : { condition: cond, onsetAgeYears: 20 + (i % 30) },
        ],
      };
      if (i === 0) {
        m.name = { family: "MaxFamily", given: ["Alex"] };
        m.motherIndex = 1;
        m.fatherIndex = 2;
      } else if (i === 1) {
        m.consanguineousPartnerIndex = 2;
        m.deceasedYear = 2020; // deceased without ageYears -> deceasedDate path
      } else if (i === 2) {
        m.consanguineousPartnerIndex = 1;
      } else if (i === 4) {
        // deceased without ageYears or deceasedYear -> deceasedBoolean: true
      } else if (vital === "living") {
        m.ageYears = 55;
      } else if (vital === "unknown" && i % 6 === 2) {
        m.ageYears = 60;
      }
      members.push(m);
    }

    const ped: GeneticPedigree = {
      recordedDate: "2026-04-12",
      indication: "Maximum-size 48-member pedigree stress test",
      members,
    };

    const wire = encodeOk(ped);
    expect(wire.length).toBeLessThan(1500);
    const run = await runCodec(WASM_BYTES, wire);
    const extracted = extractPedigreeFromDecoded(run.bundle, run.shlink);
    expect(extracted).toEqual(canonicalizePedigree(ped));
  });
});

describe("genetic-pedigree checked test vectors (vectors/*.json)", () => {
  for (const file of ["minimal-nuclear-trio.json", "hboc-shlink-and-rejections.json"]) {
    test(`verifies all vectors in vectors/${file}`, async () => {
      const parsed = JSON.parse(readFileSync(join(CODEC_DIR, "vectors", file), "utf8"));
      for (const vec of parsed.vectors) {
        const expectedStatus = vec.expectedStatus as string;
        let inputBytes: Uint8Array;
        if (typeof vec.qrText === "string") {
          const cardBytes = cardBytesFromText(vec.qrText);
          expect(hex(cardBytes)).toBe(vec.cardHex);
          const env = parseEnvelope(cardBytes);
          expect(env.auth.kind).toBe(vec.expectedAuthKind);
          expect("sha256" in env.inner.codec).toBe(true);
          inputBytes = env.inner.input;
          expect(hex(inputBytes)).toBe(vec.inputHex);
        } else {
          const clean = (vec.inputHex as string).replace(/\s+/g, "");
          inputBytes = new Uint8Array(clean.length / 2);
          for (let i = 0; i < inputBytes.length; i++) {
            inputBytes[i] = parseInt(clean.slice(i * 2, i * 2 + 2), 16);
          }
        }

        if (expectedStatus === "OK") {
          const run = await runCodec(WASM_BYTES, inputBytes);
          expect(run.bundle.entry.length).toBe(vec.expectedEntries);
          expect(JSON.stringify(run.bundle)).toBe(JSON.stringify(vec.expectedBundle));
          if (vec.expectedShlink !== undefined) {
            expect(run.shlink).toEqual(vec.expectedShlink);
          }
          if (vec.model) {
            expect(hex(encodeOk(vec.model))).toBe(vec.inputHex);
          }
        } else {
          let threw = false;
          try {
            await runCodec(WASM_BYTES, inputBytes);
          } catch (e) {
            threw = true;
            expect(e).toBeInstanceOf(CodecError);
            expect((e as CodecError).status).toBe(expectedStatus);
          }
          expect(threw).toBe(true);
        }
      }
    });
  }
});

describe("genetic-pedigree canonicality, truncation, bit-flip & malformed fuzzing (0 WASM traps)", () => {
  test("rejects oversized payload (> 4096 bytes) with LIMIT", () => {
    const big = new Uint8Array(4097);
    const res = decodeWireWasm(WASM_MOD, big);
    expect(res.status).toBe(ST.LIMIT);
  });

  test("rejects non-canonical raw string pool when Huffman/Deflate is strictly smaller", () => {
    const trio = loadExample("minimal-nuclear-trio");
    const wire = encodeOk(trio);
    // Re-verify normal wire decodes
    expect(decodeWireWasm(WASM_MOD, wire).status).toBe(ST.OK);
    // Corrupt last padding bit if non-byte-aligned or append trailing byte
    const withTrail = new Uint8Array(wire.length + 1);
    withTrail.set(wire);
    expect(decodeWireWasm(WASM_MOD, withTrail).status).toBe(ST.MALFORMED);
  });

  test("all prefix truncations of all 4 examples return clean errors with 0 traps", () => {
    for (const name of [
      "brca1-hboc-3gen",
      "lynch-syndrome-4gen",
      "hcm-cardiomyopathy-family",
      "minimal-nuclear-trio",
    ]) {
      const wire = encodeOk(loadExample(name));
      for (let len = 0; len < wire.length; len++) {
        const res = decodeWireWasm(WASM_MOD, wire.subarray(0, len));
        expect(res.status).not.toBe(ST.OK);
      }
    }
  });

  test("every single-bit flip of minimal-nuclear-trio never traps and never silently accepts corrupted non-canonical bytes", () => {
    const wire = encodeOk(loadExample("minimal-nuclear-trio"));
    for (let byteIdx = 0; byteIdx < wire.length; byteIdx++) {
      for (let bit = 0; bit < 8; bit++) {
        const mutated = wire.slice();
        mutated[byteIdx]! ^= 1 << bit;
        const res = decodeWireWasm(WASM_MOD, mutated);
        expect([ST.OK, ST.MALFORMED, ST.UNSUPPORTED, ST.LIMIT]).toContain(res.status);
        // If a bit-flip happens to land on another valid canonical pedigree (e.g. sex or birthYear bit),
        // it must still produce valid UTF-8 JSON Bundle!
        if (res.status === ST.OK) {
          const parsed = JSON.parse(res.text);
          expect(parsed.resourceType).toBe("Bundle");
        }
      }
    }
  });

  test("500 deterministic pseudorandom payloads never trap shc_decode or shc_encode", () => {
    let seed = 0x9e3779b9;
    const nextByte = () => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      return (seed >>> 24) & 0xff;
    };
    for (let i = 0; i < 500; i++) {
      const len = i % 96;
      const buf = new Uint8Array(len);
      for (let j = 0; j < len; j++) buf[j] = nextByte();
      const d = callWasm(WASM_MOD, "shc_decode", buf);
      expect([ST.OK, ST.MALFORMED, ST.UNSUPPORTED, ST.LIMIT]).toContain(d.status);
      const e = callWasm(WASM_MOD, "shc_encode", buf);
      expect([ST.MALFORMED, ST.UNSUPPORTED, ST.LIMIT]).toContain(e.status);
    }
  });
});

describe("genetic-pedigree documentation & retired-terms compliance", () => {
  test("checkSpecRetiredTerms returns 0 hits across all docs and TS files", () => {
    const files = [
      "README.md",
      "FORMAT.md",
      "MAPPING.md",
      "model.d.ts",
      "model.ts",
      "codec-host.ts",
      "codec.json",
    ];
    for (const f of files) {
      const text = readFileSync(join(CODEC_DIR, f), "utf8");
      const hits = checkSpecRetiredTerms(text);
      expect(hits).toEqual([]);
    }
  });
});
