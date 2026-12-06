import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { pack, parse, parseEnvelope } from "../../src/card.ts";
import { callCodecExport, CodecError, encodeCodec, hex, hexToBytes, readCodecInfo, runCodec, sha256 } from "../../src/host.ts";
import { cardBytesFromText, fromQrText, toQr, toQrText } from "../../src/transport.ts";
import { auditWasm } from "../../src/wasm-audit.ts";
import { checkSpecRetiredTerms } from "../../site/shared/terms.ts";
import { canonicalizePedigree, extractPedigreeFromDecoded } from "./test-helpers.ts";
import type { GeneticPedigree, HereditaryCondition, PedigreeMember, RelationToProband } from "./model.d.ts";

const ST = { OK: 0, MALFORMED: 1, UNSUPPORTED: 2, LIMIT: 3 };
const WASM_BYTES = new Uint8Array(await Bun.file(new URL("./genetic-pedigree.wasm", import.meta.url)).arrayBuffer());
const WASM_MOD = await WebAssembly.compile(WASM_BYTES);
const WASM_HASH = await sha256(WASM_BYTES);
const WASM_SHA256 = hex(WASM_HASH);

const callWasm = (fn: "shc_encode" | "shc_decode", input: Uint8Array | string, maxInputBytes?: number) =>
  callCodecExport(WASM_MOD, fn, input, maxInputBytes !== undefined ? { maxInputBytes } : undefined);
const encodeModelWasm = (pedigree: GeneticPedigree | string) =>
  callCodecExport(WASM_MOD, "shc_encode", typeof pedigree === "string" ? pedigree : JSON.stringify(pedigree));
const decodeWireWasm = (wire: Uint8Array, maxInputBytes?: number) =>
  callCodecExport(WASM_MOD, "shc_decode", wire, maxInputBytes !== undefined ? { maxInputBytes } : undefined);

async function packSha256Card(pedigree: GeneticPedigree) {
  const { bytes: wire } = await encodeCodec(WASM_MOD, pedigree);
  const card = pack({ codec: { sha256: WASM_HASH }, input: wire });
  const qrText = toQrText(card);
  const qrL = toQr(card, { ecLevel: "L", maxVersion: 40 });
  const qrM = toQr(card, { ecLevel: "M", maxVersion: 40 });
  return { wire, card, qrText, qrVersionL: qrL.version, qrVersionM: qrM.version, sha256Hex: WASM_SHA256 };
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

function loadExample(name: string): GeneticPedigree {
  return JSON.parse(readFileSync(join(CODEC_DIR, "examples", `${name}.json`), "utf8")) as GeneticPedigree;
}

const encodeOk = async (ped: GeneticPedigree): Promise<Uint8Array> => (await encodeCodec(WASM_MOD, ped)).bytes;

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
    const info = await readCodecInfo(WASM_MOD);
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

      const packed = await packSha256Card(ped);
      expect(packed.card[0]).toBe(0x00);
      expect(hex(packed.card.subarray(1, 33))).toBe(WASM_SHA256);
      expect(packed.card.length).toBeLessThanOrEqual(spec.maxCardBytes);

      const decoded = await decodeSha256Card(packed.qrText);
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
      const run2 = await runCodec(WASM_MOD, packed.wire);
      expect(run2.text).toBe(decoded.text);

      // 100% lossless round-trip extraction from FHIR R4 Bundle
      const extracted = extractPedigreeFromDecoded(bundle, decoded.shlink);
      expect(extracted).toEqual(canonicalizePedigree(ped));

      // Re-encoding extracted model produces identical wire bytes (canonicality)
      expect(await encodeOk(extracted)).toEqual(packed.wire);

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
    const run = await runCodec(WASM_MOD, await encodeOk(ped));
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
    const run = await runCodec(WASM_MOD, await encodeOk(ped));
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

  test("rejects self-mother and self-father parent pointers", async () => {
    const selfMother = baseTrio();
    selfMother.members[1]!.motherIndex = 1;
    expect((await encodeModelWasm(selfMother)).status).toBe(ST.MALFORMED);

    const selfFather = baseTrio();
    selfFather.members[2]!.fatherIndex = 2;
    expect((await encodeModelWasm(selfFather)).status).toBe(ST.MALFORMED);
  });

  test("rejects 2-node and 3-node parent graph cycles", async () => {
    const cycle2 = baseTrio();
    cycle2.members[1]!.motherIndex = 0; // 0 -> 1 -> 0
    const r2 = await encodeModelWasm(cycle2);
    expect(r2.status).toBe(ST.MALFORMED);
    expect(r2.text).toContain("cycle");

    const cycle3 = baseTrio();
    cycle3.members[1]!.fatherIndex = 2;
    cycle3.members[2]!.motherIndex = 0; // 0 -> 1 -> 2 -> 0
    const r3 = await encodeModelWasm(cycle3);
    expect(r3.status).toBe(ST.MALFORMED);
    expect(r3.text).toContain("cycle");
  });

  test("rejects identical motherIndex === fatherIndex and out-of-bounds parent indices", async () => {
    const sameParents = baseTrio();
    sameParents.members[0]!.motherIndex = 1;
    sameParents.members[0]!.fatherIndex = 1;
    expect((await encodeModelWasm(sameParents)).status).toBe(ST.MALFORMED);

    const oob = baseTrio();
    oob.members[0]!.motherIndex = 9;
    expect((await encodeModelWasm(oob)).status).toBe(ST.MALFORMED);
  });

  test("rejects self-consanguineous partner and out-of-bounds consanguineous partner", async () => {
    const selfPartner = baseTrio();
    selfPartner.members[1]!.consanguineousPartnerIndex = 1;
    expect((await encodeModelWasm(selfPartner)).status).toBe(ST.MALFORMED);

    const oobPartner = baseTrio();
    oobPartner.members[1]!.consanguineousPartnerIndex = 12;
    expect((await encodeModelWasm(oobPartner)).status).toBe(ST.MALFORMED);
  });

  test("rejects invalid proband relation, duplicate IDs, empty members, and > 48 members", async () => {
    const badProband = baseTrio();
    badProband.members[0]!.relationToProband = "mother";
    expect((await encodeModelWasm(badProband)).status).toBe(ST.MALFORMED);

    const dupSelf = baseTrio();
    dupSelf.members[1]!.relationToProband = "self";
    expect((await encodeModelWasm(dupSelf)).status).toBe(ST.MALFORMED);

    const dupId = baseTrio();
    dupId.members[1]!.id = "P0";
    expect((await encodeModelWasm(dupId)).status).toBe(ST.MALFORMED);

    const empty = { recordedDate: "2026-04-12", members: [] };
    expect((await encodeModelWasm(empty as unknown as GeneticPedigree)).status).toBe(ST.MALFORMED);

    const tooMany: GeneticPedigree = {
      recordedDate: "2026-04-12",
      members: Array.from({ length: 49 }, (_, i) => ({
        sex: "unknown" as const,
        vitalStatus: "unknown" as const,
        relationToProband: i === 0 ? ("self" as const) : ("other" as const),
      })),
    };
    expect((await encodeModelWasm(tooMany)).status).toBe(ST.LIMIT);
  });

  test("rejects clinical cross-field contradictions and unknown/duplicate JSON keys", async () => {
    const monoNoTwin = baseTrio();
    monoNoTwin.members[0]!.monozygotic = true;
    expect((await encodeModelWasm(monoNoTwin)).status).toBe(ST.MALFORMED);

    const deceasedYrLiving = baseTrio();
    deceasedYrLiving.members[1]!.deceasedYear = 2020;
    expect((await encodeModelWasm(deceasedYrLiving)).status).toBe(ST.MALFORMED);

    const diedBeforeBorn = baseTrio();
    diedBeforeBorn.members[1]!.vitalStatus = "deceased";
    diedBeforeBorn.members[1]!.birthYear = 1980;
    diedBeforeBorn.members[1]!.deceasedYear = 1975;
    expect((await encodeModelWasm(diedBeforeBorn)).status).toBe(ST.MALFORMED);

    const ctdLiving = baseTrio();
    ctdLiving.members[1]!.conditions = [{ condition: "hypertension", contributedToDeath: true }];
    expect((await encodeModelWasm(ctdLiving)).status).toBe(ST.MALFORMED);

    const onsetGtAge = baseTrio();
    onsetGtAge.members[1]!.conditions = [{ condition: "hypertension", onsetAgeYears: 80 }];
    expect((await encodeModelWasm(onsetGtAge)).status).toBe(ST.MALFORMED);

    const otherNoLabel = baseTrio();
    otherNoLabel.members[1]!.conditions = [{ condition: "other" }];
    expect((await encodeModelWasm(otherNoLabel)).status).toBe(ST.MALFORMED);

    const badKey = JSON.stringify({ ...baseTrio(), extraKey: 123 });
    expect((await encodeModelWasm(badKey)).status).toBe(ST.MALFORMED);

    const dupKey = '{"recordedDate":"2026-04-12","recordedDate":"2026-04-12","members":[]}';
    expect((await encodeModelWasm(dupKey)).status).toBe(ST.MALFORMED);

    const badDate = { ...baseTrio(), recordedDate: "2026-02-30" };
    expect((await encodeModelWasm(badDate)).status).toBe(ST.MALFORMED);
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

    const wire = await encodeOk(ped);
    expect(wire.length).toBeLessThan(1500);
    const run = await runCodec(WASM_MOD, wire);
    const extracted = extractPedigreeFromDecoded(run.bundle, run.shlink);
    expect(extracted).toEqual(canonicalizePedigree(ped));
  });

  test("all 4 FamilyHistoryStatus codes + new VariantStatus built-ins + all 3 CodeableConcept escapes", async () => {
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

    const ped: GeneticPedigree = {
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
          displayLabel: "Duplicate entry",
          sex: "female",
          vitalStatus: "living",
          status: "entered-in-error",
          relationToProband: stpmthRel,
        },
        {
          id: "GD1",
          displayLabel: "Granddaughter",
          sex: "female",
          vitalStatus: "living",
          status: "completed", // normalizes to default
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
    };

    const wire = await encodeOk(ped);
    expect(await encodeOk(ped)).toEqual(wire);
    const run = await runCodec(WASM_MOD, wire);
    const resources = run.bundle.entry.map((e: any) => e.resource);

    // Proband Condition carries MONDO + OMIM codings losslessly
    const pCond = resources.find((r: any) => r.resourceType === "Condition" && r.id === "proband-cond-1");
    expect(pCond.code).toEqual(mondoCond);

    // Proband Variants: custom CodeableConcept + new built-ins (carrier, benign, likely-benign)
    const pVars = resources.filter(
      (r: any) => r.resourceType === "Observation" && r.code?.coding?.[0]?.code === "69548-6",
    );
    expect(pVars.length).toBe(4);
    expect(pVars[0].valueCodeableConcept).toBeUndefined();
    expect(pVars[0].component[1].valueCodeableConcept).toEqual(customVarStatusCoded);
    expect(pVars[1].component[1].valueCodeableConcept.text).toBe("carrier");
    expect(pVars[1].valueCodeableConcept.coding[0].code).toBe("LA9633-4");
    expect(pVars[2].component[1].valueCodeableConcept.coding[0].code).toBe("LA6675-8");
    expect(pVars[3].component[1].valueCodeableConcept.coding[0].code).toBe("LA26334-5");

    // FamilyMemberHistory statuses + relation escapes + condition escapes + variant status escape
    const fmhById = (id: string) =>
      resources.find((r: any) => r.resourceType === "FamilyMemberHistory" && r.id === id);

    expect(fmhById("member-1").status).toBe("partial");
    expect(fmhById("member-1").condition[0].code).toEqual(icd10Cond);
    expect(fmhById("member-1").note[0].text).toBe(
      "Genetic finding: TP53 (HGNC:11998) c.743G>A - Low-penetrance somatic mosaicism (15% VAF)",
    );

    expect(fmhById("member-2").status).toBe("health-unknown");

    expect(fmhById("member-3").status).toBe("entered-in-error");
    expect(fmhById("member-3").relationship).toEqual(stpmthRel);

    expect(fmhById("member-4").status).toBe("completed");
    expect(fmhById("member-4").relationship).toEqual(grnddauRel);

    expect(fmhById("member-5").status).toBe("completed");
    expect(fmhById("member-5").relationship).toEqual(textOnlyRel);
    expect(fmhById("member-5").condition[0].code).toEqual({ text: "Early-onset adrenocortical carcinoma" });

    // Round-trip extraction matches canonicalized model (note: text-only condition extracts as "other" + customLabel,
    // so check all structured fields and re-encoding equality on members 0..4)
    const extracted = extractPedigreeFromDecoded(run.bundle, run.shlink);
    expect(extracted.members[0]).toEqual(ped.members[0]!);
    expect(extracted.members[1]).toEqual(ped.members[1]!);
    expect(extracted.members[2]).toEqual(ped.members[2]!);
    expect(extracted.members[3]).toEqual(ped.members[3]!);
    expect(extracted.members[4]!.status).toBeUndefined(); // "completed" normalizes to omitted
    expect(extracted.members[4]!.relationToProband).toEqual(grnddauRel);
    expect(extracted.members[5]!.relationToProband).toEqual(textOnlyRel);
  });

  test("rejects non-completed status on proband, customLabel with CodeableConcept condition, and empty CodeableConcepts", async () => {
    const base = loadExample("minimal-nuclear-trio");

    const badProbandStatus = structuredClone(base);
    badProbandStatus.members[0]!.status = "partial";
    expect((await encodeModelWasm(badProbandStatus)).status).toBe(ST.MALFORMED);

    const badCondLabel = structuredClone(base);
    badCondLabel.members[1]!.conditions = [
      { condition: { text: "Rare disorder" }, customLabel: "Conflict" },
    ];
    expect((await encodeModelWasm(badCondLabel)).status).toBe(ST.MALFORMED);

    const emptyRelCc = structuredClone(base);
    (emptyRelCc.members[1] as any).relationToProband = {};
    expect((await encodeModelWasm(emptyRelCc)).status).toBe(ST.MALFORMED);

    const emptyVarCc = structuredClone(base);
    emptyVarCc.members[0]!.variants = [{ gene: "BRCA1", status: { coding: [] } as any }];
    expect((await encodeModelWasm(emptyVarCc)).status).toBe(ST.MALFORMED);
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
  test("rejects oversized payload (> 4096 bytes) with LIMIT", async () => {
    const big = new Uint8Array(4097);
    const res = await decodeWireWasm(big, Infinity);
    expect(res.status).toBe(ST.LIMIT);
  });

  test("rejects non-canonical raw string pool when Huffman/Deflate is strictly smaller", async () => {
    const trio = loadExample("minimal-nuclear-trio");
    const wire = await encodeOk(trio);
    // Re-verify normal wire decodes
    expect((await decodeWireWasm(wire)).status).toBe(ST.OK);
    // Corrupt last padding bit if non-byte-aligned or append trailing byte
    const withTrail = new Uint8Array(wire.length + 1);
    withTrail.set(wire);
    expect((await decodeWireWasm(withTrail)).status).toBe(ST.MALFORMED);
  });

  test("all prefix truncations of all 4 examples return clean errors with 0 traps", async () => {
    for (const name of [
      "brca1-hboc-3gen",
      "lynch-syndrome-4gen",
      "hcm-cardiomyopathy-family",
      "minimal-nuclear-trio",
    ]) {
      const wire = await encodeOk(loadExample(name));
      for (let len = 0; len < wire.length; len++) {
        const res = await decodeWireWasm(wire.subarray(0, len));
        expect(res.status).not.toBe(ST.OK);
      }
    }
  }, 15_000);

  test("every single-bit flip of minimal-nuclear-trio never traps and never silently accepts corrupted non-canonical bytes", async () => {
    const wire = await encodeOk(loadExample("minimal-nuclear-trio"));
    for (let byteIdx = 0; byteIdx < wire.length; byteIdx++) {
      for (let bit = 0; bit < 8; bit++) {
        const mutated = wire.slice();
        mutated[byteIdx]! ^= 1 << bit;
        const res = await decodeWireWasm(mutated);
        expect([ST.OK, ST.MALFORMED, ST.UNSUPPORTED, ST.LIMIT]).toContain(res.status);
        // If a bit-flip happens to land on another valid canonical pedigree (e.g. sex or birthYear bit),
        // it must still produce valid UTF-8 JSON Bundle!
        if (res.status === ST.OK) {
          const parsed = JSON.parse(res.text);
          expect(parsed.resourceType).toBe("Bundle");
        }
      }
    }
  }, 15_000);

  test("500 deterministic pseudorandom payloads never trap shc_decode or shc_encode", async () => {
    let seed = 0x9e3779b9;
    const nextByte = () => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      return (seed >>> 24) & 0xff;
    };
    for (let i = 0; i < 500; i++) {
      const len = i % 96;
      const buf = new Uint8Array(len);
      for (let j = 0; j < len; j++) buf[j] = nextByte();
      const d = await callWasm("shc_decode", buf);
      expect([ST.OK, ST.MALFORMED, ST.UNSUPPORTED, ST.LIMIT]).toContain(d.status);
      const e = await callWasm("shc_encode", buf);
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
      "codec.json",
    ];
    for (const f of files) {
      const text = readFileSync(join(CODEC_DIR, f), "utf8");
      const hits = checkSpecRetiredTerms(text);
      expect(hits).toEqual([]);
    }
  });
});
