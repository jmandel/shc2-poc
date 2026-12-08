import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { pack, parse, parseEnvelope } from "../../src/card.ts";
import {
  callCodecExport,
  CodecError,
  encodeCodec,
  hex,
  hexToBytes,
  readCodecInfo,
  runCodec,
  sha256,
} from "../../src/host.ts";
import { cardBytesFromText, fromQrText, toQr, toQrText } from "../../src/transport.ts";
import { auditWasm } from "../../src/wasm-audit.ts";
import { checkSpecRetiredTerms } from "../../web/site/shared/terms.ts";
import { BUDGET_STEPS } from "./budget.ts";
import {
  ageQty,
  buildPedigreeCard,
  EXT_BASE,
  P_BUNDLE,
  P_FMH,
  P_GROUP,
  P_PATIENT,
  type PedigreeMemberDraft,
} from "./test-helpers.ts";
import type { Shc2GeneticPedigreeCardContents } from "./model.d.ts";

const ST = { OK: 0, MALFORMED: 1, UNSUPPORTED: 2, LIMIT: 3 };
const WASM_BYTES = new Uint8Array(await Bun.file(new URL("./genetic-pedigree.wasm", import.meta.url)).arrayBuffer());
const WASM_MOD = await WebAssembly.compile(WASM_BYTES);
const WASM_HASH = await sha256(WASM_BYTES);
const WASM_SHA256 = hex(WASM_HASH);

const callWasm = (fn: "shc_encode" | "shc_decode", input: Uint8Array | string, maxInputBytes?: number) =>
  callCodecExport(WASM_MOD, fn, input, maxInputBytes !== undefined ? { maxInputBytes } : undefined);
const encodeCardWasm = (card: Shc2GeneticPedigreeCardContents | unknown | string) =>
  callCodecExport(WASM_MOD, "shc_encode", typeof card === "string" ? card : JSON.stringify(card));
const decodeWireWasm = (wire: Uint8Array, maxInputBytes?: number) =>
  callCodecExport(WASM_MOD, "shc_decode", wire, maxInputBytes !== undefined ? { maxInputBytes } : undefined);

async function packSha256Card(card: Shc2GeneticPedigreeCardContents) {
  const { bytes: wire } = await encodeCodec(WASM_MOD, card);
  const packed = pack({ codec: { sha256: WASM_HASH }, input: wire });
  const qrText = toQrText(packed);
  const qrL = toQr(packed, { ecLevel: "L", maxVersion: 40 });
  const qrM = toQr(packed, { ecLevel: "M", maxVersion: 40 });
  return { wire, card: packed, qrText, qrVersionL: qrL.version, qrVersionM: qrM.version, sha256Hex: WASM_SHA256 };
}

async function decodeSha256Card(cardOrQrText: Uint8Array | string) {
  const cardBytes = typeof cardOrQrText === "string" ? fromQrText(cardOrQrText) : cardOrQrText;
  const parsed = parse(cardBytes);
  if (!("sha256" in parsed.codec)) {
    throw new Error("expected a hash-addressed card (codec ref 0x00 || sha256)");
  }
  const actualHex = hex(parsed.codec.sha256);
  if (actualHex !== WASM_SHA256) {
    throw new Error(`codec SHA-256 mismatch: card=${actualHex}, wasm=${WASM_SHA256}`);
  }
  return runCodec(WASM_MOD, parsed.input);
}

const CODEC_DIR = new URL(".", import.meta.url).pathname;

function loadExample(name: string): Shc2GeneticPedigreeCardContents {
  return JSON.parse(
    readFileSync(join(CODEC_DIR, "examples", `${name}.json`), "utf8"),
  ) as Shc2GeneticPedigreeCardContents;
}

const encodeOk = async (card: Shc2GeneticPedigreeCardContents): Promise<Uint8Array> =>
  (await encodeCodec(WASM_MOD, card)).bytes;

describe("genetic-pedigree WASM static audit & CODEC-ABI v0.2 compliance", () => {
  test("auditWasm reports 0 violations, 0 imports, 0 table ops, host-policy bounded memory", () => {
    const res = auditWasm(WASM_BYTES, { mode: "codec" });
    expect(res.violations).toEqual([]);
    expect(res.memoryMaxPages).toBeUndefined();
    expect(WebAssembly.Module.imports(WASM_MOD)).toEqual([]);
    const exports = WebAssembly.Module.exports(WASM_MOD)
      .map((e) => e.name)
      .sort();
    expect(exports).toEqual(["memory", "shc_alloc", "shc_decode", "shc_encode", "shc_info"]);
  });

  test("shc_info() returns exact CODEC-ABI v0.2 v3 metadata", async () => {
    const info = await readCodecInfo(WASM_MOD);
    expect(info).toEqual({
      abi: "0.2",
      name: "genetic-pedigree",
      version: "3.0.0",
      fhirVersion: "4.0.1",
      bundleType: "collection",
      canonical: false,
      preserveOriginalIds: true,
      profileHints: [
        "https://lab.smarthealth.cards/StructureDefinition/shc2-genetic-pedigree-bundle",
        "https://lab.smarthealth.cards/StructureDefinition/shc2-genetic-pedigree-family-member-history",
        "https://lab.smarthealth.cards/StructureDefinition/shc2-genetic-pedigree-variant",
      ],
      hasEncode: true,
    });
  });

  test("shc_alloc(0) returns a valid non-zero pointer and binary contains no host paths", () => {
    const inst = new WebAssembly.Instance(WASM_MOD, {});
    const alloc = inst.exports.shc_alloc as (len: number) => number;
    expect(alloc(0) >>> 0).toBeGreaterThan(0);

    const latin1 = new TextDecoder("latin1").decode(WASM_BYTES);
    expect(latin1).not.toContain("/Users/");
    expect(latin1).not.toContain("/home/");

    const manifest = JSON.parse(readFileSync(join(CODEC_DIR, "codec.json"), "utf8"));
    expect(manifest.name).toBe("genetic-pedigree");
  });
});

describe("genetic-pedigree 4 showcase examples: Full FHIR Lockdown round-trip, QR framing & R4 conformance", () => {
  const EXAMPLE_SPECS = [
    { name: "brca1-hboc-3gen", members: 18, hasShlink: false, maxCardBytes: 700 },
    { name: "lynch-syndrome-4gen", members: 22, hasShlink: false, maxCardBytes: 680 },
    { name: "hcm-cardiomyopathy-family", members: 14, hasShlink: false, maxCardBytes: 580 },
    { name: "minimal-nuclear-trio", members: 3, hasShlink: false, maxCardBytes: 250 },
  ] as const;

  for (const spec of EXAMPLE_SPECS) {
    test(`${spec.name}: Full FHIR Lockdown SHA-256 card round-trip, bit-for-bit idempotence, and FHIR R4 integrity`, async () => {
      const card = loadExample(spec.name);
      const packed = await packSha256Card(card);
      expect(packed.card[0]).toBe(0x00);
      expect(hex(packed.card.subarray(1, 33))).toBe(WASM_SHA256);
      expect(packed.card.length).toBeLessThanOrEqual(spec.maxCardBytes);
      expect(packed.qrVersionL).toBeLessThanOrEqual(25);

      const decoded = await decodeSha256Card(packed.qrText);
      const env = JSON.parse(decoded.text) as { bundle?: any; shlink?: any };
      expect(env.bundle?.resourceType).toBe("Bundle");
      expect(env.bundle?.meta?.profile).toEqual([P_BUNDLE]);
      if (spec.hasShlink) {
        expect(Object.keys(env)).toEqual(["bundle", "shlink"]);
        expect(decoded.shlink).toEqual(card.shlink);
      } else {
        expect(Object.keys(env)).toEqual(["bundle"]);
        expect(decoded.shlink).toBeUndefined();
      }

      // Deterministic byte-for-byte output across independent runs
      const run2 = await runCodec(WASM_MOD, packed.wire);
      expect(run2.text).toBe(decoded.text);

      // Strict bit-for-bit idempotence: shc_encode(shc_decode(wire)) === wire
      const reEnc = await encodeCardWasm(decoded.text);
      expect(reEnc.status).toBe(ST.OK);
      expect(reEnc.bytes).toEqual(packed.wire);
      expect(JSON.parse(decoded.text)).toEqual(card);

      // Verify FHIR R4 conformance fixes
      const entries = decoded.bundle.entry as Array<{ fullUrl: string; resource: Record<string, any> }>;
      expect(entries[0]!.fullUrl).toBe("resource:0");
      expect(entries[0]!.resource.resourceType).toBe("Patient");
      expect(entries[0]!.resource.meta?.profile).toEqual([P_PATIENT]);

      const group = entries.find((e) => e.resource.resourceType === "Group")?.resource;
      expect(group).toBeDefined();
      expect(group!.meta?.profile).toEqual([P_GROUP]);
      expect(group!.type).toBe("person");
      expect(group!.actual).toBe(true);
      expect(group!.name).toBe("Family Pedigree");
      expect(group!.quantity).toBe(spec.members);
      // Group.member MUST contain ONLY proband Patient (NO illegal FamilyMemberHistory target!)
      expect(group!.member).toEqual([{ entity: { reference: "resource:0" } }]);

      const fmhs = entries
        .filter((e) => e.resource.resourceType === "FamilyMemberHistory")
        .map((e) => e.resource);
      expect(fmhs.length).toBe(spec.members - 1);
      for (const fmh of fmhs) {
        expect(fmh.meta?.profile).toEqual([P_FMH]);
        expect(["completed", "partial", "health-unknown"]).toContain(fmh.status);
        expect(fmh.patient.reference).toBe("resource:0");
        // Obeys FHIR R4 fhs-1: NEVER both bornString and ageAge simultaneously!
        expect(Boolean(fmh.bornString && fmh.ageAge)).toBe(false);
        expect(fmh.relationship.coding[0].system).toBe("http://terminology.hl7.org/CodeSystem/v3-RoleCode");
        expect(fmh.sex.coding[0].system).toBe("http://hl7.org/fhir/administrative-gender");
      }
    });
  }

  test("brca1-hboc-3gen hydrates BRCA1 HGNC:1100, monozygotic twins, and verified SNOMED CT displays", async () => {
    const card = loadExample("brca1-hboc-3gen");
    const run = await runCodec(WASM_MOD, await encodeOk(card));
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

    const hbocCond = resources.find(
      (r: any) => r.resourceType === "Condition" && r.code?.coding?.[0]?.code === "718220008",
    );
    expect(hbocCond.code.coding[0].display).toBe("Hereditary breast and ovarian cancer syndrome");

    const twinSister = resources.find(
      (r: any) => r.resourceType === "FamilyMemberHistory" && r.id === "member-3",
    );
    expect(twinSister.note[0].text).toBe("Genetic finding: BRCA1 (HGNC:1100) c.5266dupC - pathogenic");
    // Living with bornString carries age via pedigree-age-years extension (fhs-1 compliant)
    expect(twinSister.bornString).toBe("1989");
    expect(twinSister.ageAge).toBeUndefined();
    expect(
      twinSister.extension.find((x: any) => x.url === `${EXT_BASE}pedigree-age-years`)?.valueQuantity,
    ).toEqual(ageQty(37));

    const brother = resources.find(
      (r: any) => r.resourceType === "FamilyMemberHistory" && r.id === "member-4",
    );
    expect(brother.note[0].text).toBe("Genetic finding: BRCA1 (HGNC:1100) c.5266dupC - negative-tested");
  });

  test("hcm-cardiomyopathy-family handles custom escape gene (FLNC) and custom condition (other) losslessly", async () => {
    const card = loadExample("hcm-cardiomyopathy-family");
    const run = await runCodec(WASM_MOD, await encodeOk(card));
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

describe("genetic-pedigree v3 open-world zero-coercion lossless mode & link-only SHLink", () => {
  test("passes upstream HL7 Genomics Reporting / FamilyMemberHistory bundles 100% losslessly with zero coercion", async () => {
    const openWorld = {
      bundle: {
        resourceType: "Bundle",
        meta: {
          profile: [
            "http://hl7.org/fhir/uv/genomics-reporting/StructureDefinition/genomics-bundle",
          ],
          tag: [{ system: "https://example.org/tags", code: "upstream-lab" }],
        },
        type: "collection",
        entry: [
          {
            fullUrl: "urn:uuid:11111111-1111-4111-8111-111111111111",
            resource: {
              resourceType: "Patient",
              id: "pat-open-1",
              name: [{ family: "Kowalski", given: ["Maya"] }],
              gender: "female",
              birthDate: "1986-04-12",
            },
          },
          {
            fullUrl: "urn:uuid:22222222-2222-4222-8222-222222222222",
            resource: {
              resourceType: "FamilyMemberHistory",
              id: "fmh-open-1",
              status: "entered-in-error",
              patient: { reference: "Patient/pat-open-1" },
              relationship: {
                coding: [
                  {
                    system: "http://terminology.hl7.org/CodeSystem/v3-RoleCode",
                    code: "NMTH",
                    display: "natural mother",
                  },
                ],
              },
              bornDate: "1958-11-02",
              ageAge: { value: 67, unit: "yr", system: "http://unitsofmeasure.org", code: "a" },
              modifierExtension: [
                { url: "https://example.org/StructureDefinition/negated", valueBoolean: true },
              ],
              extension: [
                { url: "https://example.org/StructureDefinition/custom-pedigree", valueString: "preserved" },
              ],
            },
          },
          {
            fullUrl: "urn:uuid:33333333-3333-4333-8333-333333333333",
            resource: {
              resourceType: "DiagnosticReport",
              id: "dr-genomics-1",
              status: "final",
              code: {
                coding: [
                  {
                    system: "http://loinc.org",
                    code: "81247-9",
                    display: "Master HL7 genetic variant reporting panel",
                  },
                ],
              },
              subject: { reference: "Patient/pat-open-1" },
              conclusion: "Pathogenic BRCA1 variant identified",
            },
          },
        ],
      },
    };

    const enc = await encodeCardWasm(openWorld);
    expect(enc.status, `open-world encode failed: ${enc.text}`).toBe(ST.OK);
    const dec = await decodeWireWasm(enc.bytes);
    expect(dec.status, `open-world decode failed: ${dec.text}`).toBe(ST.OK);
    expect(JSON.parse(dec.text)).toEqual(openWorld);

    // Bit-for-bit idempotence
    const reEnc = await encodeCardWasm(dec.text);
    expect(reEnc.status).toBe(ST.OK);
    expect(reEnc.bytes).toEqual(enc.bytes);

    // Also test open-world bundle with NO Bundle.meta at all!
    const noMeta = {
      bundle: {
        resourceType: "Bundle",
        type: "collection",
        entry: [
          {
            fullUrl: "resource:0",
            resource: {
              resourceType: "Patient",
              name: [{ family: "NoMetaOpenWorld", given: ["Test"] }],
            },
          },
        ],
      },
    };
    const enc2 = await encodeCardWasm(noMeta);
    expect(enc2.status).toBe(ST.OK);
    const dec2 = await decodeWireWasm(enc2.bytes);
    expect(dec2.status).toBe(ST.OK);
    expect(JSON.parse(dec2.text)).toEqual(noMeta);
  });

  test("supports link-only { shlink } envelope cleanly via encode_card_envelope / decode_card_envelope", async () => {
    const shlOnly = {
      shlink: {
        url: "https://lab.smarthealth.cards/demo-shl/x.jwe",
        key: "AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8",
      },
    };
    const enc = await encodeCardWasm(shlOnly);
    expect(enc.status).toBe(ST.OK);
    const dec = await decodeWireWasm(enc.bytes);
    expect(dec.status).toBe(ST.OK);
    expect(JSON.parse(dec.text)).toEqual(shlOnly);
  });
});

describe("genetic-pedigree Full FHIR Lockdown, R4 conformance & graph invariant rejections", () => {
  const baseTrio = (): Shc2GeneticPedigreeCardContents => loadExample("minimal-nuclear-trio");

  test("rejects bare Bundle, empty {}, unknown envelope keys, and duplicate keys", async () => {
    const trio = baseTrio();
    expect((await encodeCardWasm(trio.bundle)).status).toBe(ST.MALFORMED);
    expect((await encodeCardWasm({})).status).toBe(ST.MALFORMED);
    expect((await encodeCardWasm({ ...trio, extraKey: 123 })).status).toBe(ST.MALFORMED);
    expect((await encodeCardWasm('{"bundle":{},"bundle":{}}')).status).toBe(ST.MALFORMED);
  });

  test("rejects FHIR R4 fhs-1 violation, entered-in-error status, Group.member -> FMH, and age=0 (age-1)", async () => {
    // fhs-1: bornString + ageAge simultaneously
    const fhs1 = baseTrio();
    const fmh1 = fhs1.bundle.entry.find((e) => e.resource.resourceType === "FamilyMemberHistory")!
      .resource as any;
    fmh1.extension = fmh1.extension.filter((x: any) => x.url !== `${EXT_BASE}pedigree-age-years`);
    fmh1.ageAge = ageQty(63);
    expect((await encodeCardWasm(fhs1)).status).toBe(ST.MALFORMED);

    // entered-in-error
    const eie = baseTrio();
    const fmh2 = eie.bundle.entry.find((e) => e.resource.resourceType === "FamilyMemberHistory")!
      .resource as any;
    fmh2.status = "entered-in-error";
    expect((await encodeCardWasm(eie)).status).toBe(ST.MALFORMED);

    // Group.member -> FamilyMemberHistory
    const badGrp = baseTrio();
    const grp = badGrp.bundle.entry.find((e) => e.resource.resourceType === "Group")!.resource as any;
    const fmhEntry = badGrp.bundle.entry.find((e) => e.resource.resourceType === "FamilyMemberHistory")!;
    grp.member.push({ entity: { reference: fmhEntry.fullUrl } });
    expect((await encodeCardWasm(badGrp)).status).toBe(ST.MALFORMED);

    // age-1: value = 0 rejected
    const zeroAge = baseTrio();
    const pat = zeroAge.bundle.entry[0]!.resource as any;
    const ageExt = pat.extension.find((x: any) => x.url === `${EXT_BASE}pedigree-age-years`);
    ageExt.valueQuantity.value = 0;
    expect((await encodeCardWasm(zeroAge)).status).toBe(ST.MALFORMED);
  });

  test("rejects contained, primitive extensions, meta.tag, unauthorized extensions, 2nd Patient, dangling refs, and unsupported entries", async () => {
    const withContained = baseTrio();
    (withContained.bundle.entry[0]!.resource as any).contained = [{ resourceType: "Organization", id: "c1" }];
    expect((await encodeCardWasm(withContained)).status).toBe(ST.MALFORMED);

    const withPrimExt = baseTrio();
    (withPrimExt.bundle.entry[0]!.resource as any)._gender = {
      extension: [{ url: "http://hl7.org/fhir/StructureDefinition/data-absent-reason", valueCode: "unknown" }],
    };
    expect((await encodeCardWasm(withPrimExt)).status).toBe(ST.MALFORMED);

    const withMetaTag = baseTrio();
    (withMetaTag.bundle as any).meta = {
      profile: [P_BUNDLE],
      tag: [{ system: "https://example.org/cs", code: "x" }],
    };
    expect((await encodeCardWasm(withMetaTag)).status).toBe(ST.MALFORMED);

    const withBadExt = baseTrio();
    (withBadExt.bundle.entry[0]!.resource as any).extension.push({
      url: "https://example.org/StructureDefinition/bad",
      valueString: "x",
    });
    expect((await encodeCardWasm(withBadExt)).status).toBe(ST.MALFORMED);

    const twoPats = baseTrio();
    twoPats.bundle.entry.push({
      fullUrl: "resource:99",
      resource: structuredClone(twoPats.bundle.entry[0]!.resource),
    });
    expect((await encodeCardWasm(twoPats)).status).toBe(ST.MALFORMED);

    const dangling = baseTrio();
    const fmh = dangling.bundle.entry.find((e) => e.resource.resourceType === "FamilyMemberHistory")!
      .resource as any;
    fmh.patient = { reference: "resource:999" };
    expect((await encodeCardWasm(dangling)).status).toBe(ST.MALFORMED);

    const unsupported = baseTrio();
    unsupported.bundle.entry.push({
      fullUrl: "resource:98",
      resource: { resourceType: "MedicationRequest", status: "active", intent: "order" } as any,
    });
    expect((await encodeCardWasm(unsupported)).status).toBe(ST.MALFORMED);
  });

  test("rejects self-parent, 2-node and 3-node parent graph cycles, duplicate member IDs, and > 48 members", async () => {
    const selfMother = baseTrio();
    const m1 = selfMother.bundle.entry.find((e) => e.resource.id === "member-1")!.resource as any;
    m1.extension.push({ url: `${EXT_BASE}pedigree-mother-index`, valueInteger: 1 });
    expect((await encodeCardWasm(selfMother)).status).toBe(ST.MALFORMED);

    const cycle2 = baseTrio();
    const m1c = cycle2.bundle.entry.find((e) => e.resource.id === "member-1")!.resource as any;
    m1c.extension.push({ url: `${EXT_BASE}pedigree-mother-index`, valueInteger: 0 }); // 0 -> 1 -> 0
    const r2 = await encodeCardWasm(cycle2);
    expect(r2.status).toBe(ST.MALFORMED);
    expect(r2.text).toContain("cycle");

    const cycle3 = baseTrio();
    const m1c3 = cycle3.bundle.entry.find((e) => e.resource.id === "member-1")!.resource as any;
    const f1c3 = cycle3.bundle.entry.find((e) => e.resource.id === "member-2")!.resource as any;
    m1c3.extension.push({ url: `${EXT_BASE}pedigree-father-index`, valueInteger: 2 });
    f1c3.extension.push({ url: `${EXT_BASE}pedigree-mother-index`, valueInteger: 0 }); // 0 -> 1 -> 2 -> 0
    const r3 = await encodeCardWasm(cycle3);
    expect(r3.status).toBe(ST.MALFORMED);
    expect(r3.text).toContain("cycle");

    const dupId = baseTrio();
    const fmhDup = dupId.bundle.entry.find((e) => e.resource.id === "member-1")!.resource as any;
    const idExt = fmhDup.extension.find((x: any) => x.url === `${EXT_BASE}pedigree-member-id`);
    idExt.valueString = "P0";
    expect((await encodeCardWasm(dupId)).status).toBe(ST.MALFORMED);

    const tooMany = buildPedigreeCard({
      recordedDate: "2026-04-12",
      members: Array.from({ length: 49 }, (_, i) => ({
        sex: "unknown" as const,
        vitalStatus: "unknown" as const,
        relationToProband: i === 0 ? "self" : "other",
      })),
    });
    expect((await encodeCardWasm(tooMany)).status).toBe(ST.LIMIT);
  });
});

describe("genetic-pedigree full coverage: 48 members, consanguinity, all enums, escapes & FHIR-native budget", () => {
  test("48-member pedigree with consanguinity, all 23 relations, and all 28 conditions round-trips bit-for-bit", async () => {
    const ALL_RELATIONS = [
      "self", "mother", "father", "sister", "brother", "daughter", "son",
      "maternal-grandmother", "maternal-grandfather", "paternal-grandmother", "paternal-grandfather",
      "maternal-aunt", "maternal-uncle", "paternal-aunt", "paternal-uncle",
      "maternal-cousin", "paternal-cousin", "niece", "nephew",
      "half-sister", "half-brother", "partner", "other",
    ];
    const ALL_CONDITIONS = [
      "breast-cancer", "ovarian-cancer", "colorectal-cancer", "prostate-cancer",
      "pancreatic-cancer", "melanoma", "endometrial-cancer", "lynch-syndrome",
      "hypertrophic-cardiomyopathy", "dilated-cardiomyopathy", "long-qt-syndrome", "marfan-syndrome",
      "familial-hypercholesterolemia", "coronary-artery-disease", "stroke", "type2-diabetes",
      "type1-diabetes", "hypertension", "alzheimers", "parkinsons",
      "huntingtons", "epilepsy", "autism", "intellectual-disability",
      "cystic-fibrosis", "sickle-cell-disease", "brca-carrier", "other",
    ];

    const members: PedigreeMemberDraft[] = [];
    for (let i = 0; i < 48; i++) {
      const rel = ALL_RELATIONS[i] ?? "other";
      const cond = ALL_CONDITIONS[i % ALL_CONDITIONS.length]!;
      const vital = i % 3 === 0 ? "living" : i % 3 === 1 ? "deceased" : "unknown";
      const m: PedigreeMemberDraft = {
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
        m.deceasedYear = 2020; // deceased without ageYears -> deceasedDate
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

    const card = buildPedigreeCard({
      recordedDate: "2026-04-12",
      indication: "Maximum-size 48-member pedigree stress test",
      members,
    });

    const wire = await encodeOk(card);
    expect(wire.length).toBeLessThan(1500);
    const dec = await decodeWireWasm(wire);
    expect(dec.status).toBe(ST.OK);
    const reEnc = await encodeCardWasm(dec.text);
    expect(reEnc.status).toBe(ST.OK);
    expect(reEnc.bytes).toEqual(wire);
    expect(JSON.parse(dec.text)).toEqual(card);
  });

  test("all 3 allowed FamilyHistoryStatus codes + VariantStatus built-ins + all 3 CodeableConcept escapes round-trip bit-for-bit", async () => {
    const grnddauRel = {
      coding: [
        {
          system: "http://terminology.hl7.org/CodeSystem/v3-RoleCode",
          code: "GRNDDAU",
          display: "granddaughter",
        },
      ],
      text: "Maternal granddaughter",
    };
    const stpmthRel = {
      coding: [
        {
          system: "http://terminology.hl7.org/CodeSystem/v3-RoleCode",
          code: "STPMTH",
          display: "stepmother",
        },
      ],
    };
    const textOnlyRel = { text: "Paternal great-aunt" };

    const mondoCond = {
      coding: [
        { system: "http://purl.obolibrary.org/obo/mondo.owl", code: "MONDO:0007906", display: "Li-Fraumeni syndrome" },
        { system: "https://www.omim.org", code: "151623", display: "LI-FRAUMENI SYNDROME; LFS" },
      ],
      text: "Li-Fraumeni syndrome (classic)",
    };
    const icd10Cond = {
      coding: [
        { system: "http://hl7.org/fhir/sid/icd-10-cm", code: "Q85.01", display: "Neurofibromatosis, type 1" },
      ],
    };
    const customVarStatusCoded = {
      coding: [
        { system: "http://loinc.org", code: "LA26331-1", display: "Conflicting interpretations of pathogenicity" },
      ],
      text: "Conflicting interpretations",
    };
    const customVarStatusText = { text: "Low-penetrance somatic mosaicism (15% VAF)" };

    const card = buildPedigreeCard({
      recordedDate: "2026-06-20",
      indication: "Comprehensive hereditary syndrome evaluation",
      members: [
        {
          id: "P0",
          name: { family: "Rivera", given: ["Sofia"] },
          sex: "female",
          vitalStatus: "living",
          ageYears: 38,
          relationToProband: "self",
          conditions: [{ condition: mondoCond, onsetAgeYears: 32 }],
          variants: [
            { gene: "TP53", variant: "c.743G>A", status: customVarStatusCoded },
            { gene: "CFTR", variant: "p.Phe508del", status: "carrier" },
            { gene: "BRCA2", variant: "c.1114A>C", status: "benign" },
            { gene: "ATM", variant: "c.5557G>A", status: "likely-benign" },
          ],
        },
        {
          id: "M1",
          displayLabel: "Mother (partial history)",
          sex: "female",
          vitalStatus: "living",
          status: "partial",
          relationToProband: "mother",
          conditions: [{ condition: icd10Cond, onsetAgeYears: 14 }],
          variants: [{ gene: "TP53", variant: "c.743G>A", status: customVarStatusText }],
        },
        {
          id: "F1",
          displayLabel: "Biological Father (adopted out)",
          sex: "male",
          vitalStatus: "unknown",
          status: "health-unknown",
          relationToProband: "father",
        },
        {
          id: "S1",
          displayLabel: "Stepmother",
          sex: "female",
          vitalStatus: "living",
          relationToProband: stpmthRel,
        },
        {
          id: "GD1",
          displayLabel: "Granddaughter",
          sex: "female",
          vitalStatus: "living",
          status: "completed",
          relationToProband: grnddauRel,
          variants: [{ gene: "CFTR", variant: "p.Phe508del", status: "carrier" }],
        },
        {
          id: "GA1",
          displayLabel: "Great-Aunt",
          sex: "female",
          vitalStatus: "deceased",
          deceasedYear: 2015,
          relationToProband: textOnlyRel,
          conditions: [{ condition: { text: "Early-onset adrenocortical carcinoma" }, contributedToDeath: true }],
        },
      ],
    });

    const wire = await encodeOk(card);
    const dec = await decodeWireWasm(wire);
    expect(dec.status).toBe(ST.OK);
    const reEnc = await encodeCardWasm(dec.text);
    expect(reEnc.status).toBe(ST.OK);
    expect(reEnc.bytes).toEqual(wire);
    expect(JSON.parse(dec.text)).toEqual(card);
  });

  test("FHIR-native BUDGET_STEPS prune ancestry notes and unaffected leaf relatives while preserving customLabel and re-indexing graph", async () => {
    const synth = buildPedigreeCard({
      recordedDate: "2026-04-12",
      ancestryNotes: "Mixed European",
      members: [
        {
          id: "P0",
          sex: "female",
          vitalStatus: "living",
          relationToProband: "self",
          motherIndex: 1,
          fatherIndex: 2,
          conditions: [{ condition: "other", customLabel: "Rare connective tissue disorder" }],
        },
        { id: "M1", sex: "female", vitalStatus: "living", relationToProband: "mother", consanguineousPartnerIndex: 2 },
        { id: "F1", sex: "male", vitalStatus: "living", relationToProband: "father", consanguineousPartnerIndex: 1 },
        {
          id: "S1",
          sex: "female",
          vitalStatus: "living",
          relationToProband: "sister",
          motherIndex: 1,
          fatherIndex: 2,
          twinGroup: 1,
          monozygotic: true,
          conditions: [{ condition: "breast-cancer", customLabel: "ER+ invasive ductal" }],
        },
        {
          id: "S2",
          sex: "female",
          vitalStatus: "living",
          relationToProband: "sister",
          motherIndex: 1,
          fatherIndex: 2,
          twinGroup: 1,
          monozygotic: true,
        },
        {
          id: "C1",
          sex: "male",
          vitalStatus: "living",
          relationToProband: "nephew",
          motherIndex: 4, // child of unaffected S2 -> both C1 and S2 prune in fixed-point
        },
      ],
    });

    const step0 = BUDGET_STEPS[0]!.apply(synth);
    expect(step0.changed).toBe(true);
    // Preserves customLabel text on proband & sister
    const pCond = step0.model.bundle.entry.find((e) => e.resource.resourceType === "Condition")!
      .resource as any;
    expect(pCond.code.text).toBe("Rare connective tissue disorder");
    // Idempotent
    expect(BUDGET_STEPS[0]!.apply(step0.model).changed).toBe(false);

    const step1 = BUDGET_STEPS[1]!.apply(step0.model);
    expect(step1.changed).toBe(true);
    const grp = step1.model.bundle.entry.find((e) => e.resource.resourceType === "Group")!.resource as any;
    expect(grp.quantity).toBe(4);
    // Pruned bundle encodes cleanly via WASM!
    const prunedWire = await encodeOk(step1.model);
    const origWire = await encodeOk(synth);
    expect(prunedWire.length).toBeLessThan(origWire.length);
    // Idempotent
    expect(BUDGET_STEPS[1]!.apply(step1.model).changed).toBe(false);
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
          inputBytes = hexToBytes((vec.inputHex as string).replace(/\s+/g, ""));
        }

        if (expectedStatus === "OK") {
          const run = await runCodec(WASM_MOD, inputBytes);
          expect(run.bundle.entry.length).toBe(vec.expectedEntries);
          expect(JSON.stringify(run.bundle)).toBe(JSON.stringify(vec.expectedBundle));
          if (vec.expectedShlink !== undefined) {
            expect(run.shlink).toEqual(vec.expectedShlink);
          }
          if (vec.model) {
            expect(hex(await encodeOk(vec.model))).toBe(vec.inputHex);
          }
        } else {
          let threw = false;
          try {
            await runCodec(WASM_MOD, inputBytes);
          } catch (e) {
            threw = true;
            expect(e).toBeInstanceOf(CodecError);
            expect((e as CodecError).status as string).toBe(expectedStatus);
          }
          expect(threw).toBe(true);
        }
      }
    });
  }
});

describe("genetic-pedigree canonicality, truncation, bit-flip & malformed fuzzing (0 WASM traps)", () => {
  test("empty input returns MALFORMED; reserved entropy (0x0d) and R6 (0x03) return UNSUPPORTED", async () => {
    expect((await decodeWireWasm(new Uint8Array(0))).status).toBe(ST.MALFORMED);
    expect((await decodeWireWasm(new Uint8Array([0x0d, 0x00]))).status).toBe(ST.UNSUPPORTED);
    expect((await decodeWireWasm(new Uint8Array([0x03, 0x00]))).status).toBe(ST.UNSUPPORTED);
  });

  test("rejects trailing byte on valid canonical payload", async () => {
    const trio = loadExample("minimal-nuclear-trio");
    const wire = await encodeOk(trio);
    expect((await decodeWireWasm(wire)).status).toBe(ST.OK);
    const withTrail = new Uint8Array(wire.length + 1);
    withTrail.set(wire);
    expect((await decodeWireWasm(withTrail)).status).toBe(ST.MALFORMED);
  });

  const makeReusableCaller = () => {
    const inst = new WebAssembly.Instance(WASM_MOD, {});
    const mem = inst.exports.memory as WebAssembly.Memory;
    const shcAlloc = inst.exports.shc_alloc as (len: number) => number;
    const shcDecode = inst.exports.shc_decode as (ptr: number, len: number) => number;
    const shcEncode = inst.exports.shc_encode as (ptr: number, len: number) => number;
    const td = new TextDecoder();
    return (fn: "shc_decode" | "shc_encode", data: Uint8Array) => {
      const ptr = shcAlloc(data.length) >>> 0;
      new Uint8Array(mem.buffer, ptr, data.length).set(data);
      const rec = (fn === "shc_decode" ? shcDecode(ptr, data.length) : shcEncode(ptr, data.length)) >>> 0;
      const dv = new DataView(mem.buffer, rec, 12);
      const status = dv.getUint32(0, true);
      const outPtr = dv.getUint32(4, true);
      const outLen = dv.getUint32(8, true);
      const bytes = new Uint8Array(mem.buffer, outPtr, outLen).slice();
      return { status, bytes, text: td.decode(bytes) };
    };
  };

  test("all prefix truncations of all 4 examples return clean errors with 0 traps", async () => {
    const call = makeReusableCaller();
    for (const name of [
      "brca1-hboc-3gen",
      "lynch-syndrome-4gen",
      "hcm-cardiomyopathy-family",
      "minimal-nuclear-trio",
    ]) {
      const wire = await encodeOk(loadExample(name));
      for (let len = 0; len < wire.length; len++) {
        const res = call("shc_decode", wire.subarray(0, len));
        expect(res.status).not.toBe(ST.OK);
      }
    }
  }, 180_000);

  test("every single-bit flip of minimal-nuclear-trio never traps and always decodes to canonical envelope when OK", async () => {
    const call = makeReusableCaller();
    const wire = await encodeOk(loadExample("minimal-nuclear-trio"));
    for (let byteIdx = 0; byteIdx < wire.length; byteIdx++) {
      for (let bit = 0; bit < 8; bit++) {
        const mutated = wire.slice();
        mutated[byteIdx]! ^= 1 << bit;
        const res = call("shc_decode", mutated);
        expect([ST.OK, ST.MALFORMED, ST.UNSUPPORTED, ST.LIMIT]).toContain(res.status);
        if (res.status === ST.OK) {
          const parsed = JSON.parse(res.text);
          expect(parsed.bundle?.resourceType).toBe("Bundle");
        }
      }
    }
  }, 180_000);

  test("500 deterministic pseudorandom payloads never trap shc_decode or shc_encode", () => {
    const call = makeReusableCaller();
    let seed = 0x9e3779b9;
    const nextByte = () => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      return (seed >>> 24) & 0xff;
    };
    for (let i = 0; i < 500; i++) {
      const len = i % 96;
      const buf = new Uint8Array(len);
      for (let j = 0; j < len; j++) buf[j] = nextByte();
      const d = call("shc_decode", buf);
      expect([ST.OK, ST.MALFORMED, ST.UNSUPPORTED, ST.LIMIT]).toContain(d.status);
      const e = call("shc_encode", buf);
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
      "test-helpers.ts",
      "budget.ts",
      "codec.json",
      "profiles/README.md",
    ];
    for (const f of files) {
      const text = readFileSync(join(CODEC_DIR, f), "utf8");
      const hits = checkSpecRetiredTerms(text);
      expect(hits).toEqual([]);
    }
  });
});
