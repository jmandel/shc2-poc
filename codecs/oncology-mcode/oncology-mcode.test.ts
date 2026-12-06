import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { deflateRawSync } from "node:zlib";
import { pack, parse } from "../../src/card.ts";
import { callCodecExport, CodecError, encodeCodec, hex, readCodecInfo, runCodec, sha256 } from "../../src/host.ts";
import { fromQrText, toQr, toQrText } from "../../src/transport.ts";
import { auditWasm } from "../../src/wasm-audit.ts";
import { checkSpecRetiredTerms } from "../../site/shared/terms.ts";
import type {
  BiomarkerStatus,
  CancerClinicalStatus,
  CancerSite,
  OncologySummary,
  StageGroup,
  TherapyStatus,
  TherapyStopReason,
} from "./model.d.ts";

const ST = { OK: 0, MALFORMED: 1, UNSUPPORTED: 2, LIMIT: 3 } as const;
const WASM_BYTES = new Uint8Array(await Bun.file(new URL("./oncology-mcode.wasm", import.meta.url)).arrayBuffer());
const WASM_MOD = await WebAssembly.compile(WASM_BYTES);
const WASM_HASH = await sha256(WASM_BYTES);
const WASM_SHA256 = hex(WASM_HASH);

const callWasm = (fn: "shc_encode" | "shc_decode", input: Uint8Array | string) =>
  callCodecExport(WASM_MOD, fn, input);
const encodeModelWasm = (summary: OncologySummary | string) =>
  callCodecExport(WASM_MOD, "shc_encode", typeof summary === "string" ? summary : JSON.stringify(summary));
const decodeWireWasm = (wire: Uint8Array) => callCodecExport(WASM_MOD, "shc_decode", wire);

async function packSha256Card(summary: OncologySummary) {
  const { bytes: wire } = await encodeCodec(WASM_MOD, summary);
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

function loadExample(id: string): OncologySummary {
  const url = new URL(`./examples/${id}.json`, import.meta.url);
  return JSON.parse(readFileSync(url, "utf8")) as OncologySummary;
}

const encodeSummaryWasm = async (summary: OncologySummary): Promise<Uint8Array> =>
  (await encodeCodec(WASM_MOD, summary)).bytes;

describe("oncology-mcode WASM static audit & CODEC-ABI v0.2 compliance", () => {
  test("auditWasm reports 0 violations, 0 imports, integer-only ops, declared max memory 256 pages", () => {
    const res = auditWasm(WASM_BYTES, { mode: "codec" });
    expect(res.violations).toEqual([]);
    expect(res.memoryMaxPages).toBe(256);
    expect(WebAssembly.Module.imports(WASM_MOD)).toEqual([]);
    const exports = WebAssembly.Module.exports(WASM_MOD).map((e) => e.name).sort();
    expect(exports).toEqual(["memory", "shc_alloc", "shc_decode", "shc_encode", "shc_info"]);
  });

  test("shc_info() returns exact CODEC-ABI v0.2 metadata from static .rodata", async () => {
    const info = await readCodecInfo(WASM_MOD);
    expect(info).toEqual({
      abi: "0.2",
      name: "oncology-mcode",
      version: "0.1.0",
      fhirVersion: "4.0.1",
      bundleType: "collection",
      canonical: true,
      profileHints: [
        "http://hl7.org/fhir/us/mcode/StructureDefinition/mcode-primary-cancer-condition",
        "http://hl7.org/fhir/uv/genomics-reporting/StructureDefinition/genomics-report",
      ],
      maxMemoryPages: 256,
      hasEncode: true,
    });
  });

  test("codec.json matches compiled WASM SHA-256 and size", async () => {
    const manifest = JSON.parse(readFileSync(new URL("./codec.json", import.meta.url), "utf8"));
    expect(manifest.name).toBe("oncology-mcode");
    expect(manifest.addressing).toBe("hash-addressed");
    expect(manifest.id).toBeNull();
    expect(manifest.sha256).toBe(WASM_SHA256);
    expect(manifest.wasmBytes).toBe(WASM_BYTES.length);
    expect(manifest.declaredMaxMemoryPages).toBe(256);
    expect(manifest.canonical).toBe(true);
  });

  test("docs & model.d.ts contain 0 retired protocol terms", () => {
    const files = ["README.md", "FORMAT.md", "MAPPING.md", "model.d.ts"];
    for (const f of files) {
      const text = readFileSync(new URL(`./${f}`, import.meta.url), "utf8");
      expect(checkSpecRetiredTerms(text)).toEqual([]);
    }
  });
});

describe("oncology-mcode 4 showcase examples: round-trip, determinism, FHIR mCODE mapping", () => {
  for (const id of EXAMPLE_IDS) {
    test(`${id}: hash-addressed card round-trips deterministically through runCodec`, async () => {
      const model = loadExample(id);
      const wire = await encodeSummaryWasm(model);

      // Re-encode identical model -> byte-identical wire payload (canonical determinism)
      expect(await encodeSummaryWasm(model)).toEqual(wire);

      // Hash-addressed card pack -> QR text -> parse -> runCodec
      const packed = await packSha256Card(model);
      expect(packed.card[0]).toBe(0x00);
      expect(hex(packed.card.subarray(1, 33))).toBe(WASM_SHA256);
      expect(packed.qrVersionL).toBeLessThanOrEqual(20);

      const decoded = await decodeSha256Card(packed.qrText);
      const run2 = await runCodec(WASM_MOD, wire);
      expect(run2.text).toBe(decoded.text);

      const bundle = decoded.bundle;
      expect(bundle.resourceType).toBe("Bundle");
      expect(bundle.type).toBe("collection");

      // Strict sequential fullUrl: "resource:N" & id: "N"
      const entries = bundle.entry as any[];
      for (let i = 0; i < entries.length; i++) {
        expect(entries[i].fullUrl).toBe(`resource:${i}`);
        expect(entries[i].resource.id).toBe(String(i));
      }

      // Patient at resource:0
      const pat = entries[0].resource;
      expect(pat.resourceType).toBe("Patient");
      expect(pat.name[0].family).toBe(model.patient.family);
      expect(pat.name[0].given).toEqual(model.patient.given);
      expect(pat.birthDate).toBe(model.patient.birthDate);
      if (model.patient.gender) expect(pat.gender).toBe(model.patient.gender);

      // SHLink presence matches model
      if (model.shlink) {
        expect(decoded.shlink).toEqual(model.shlink);
        expect(decoded.text.startsWith('{"bundle":{"resourceType":"Bundle"')).toBe(true);
      } else {
        expect(decoded.shlink).toBeUndefined();
        expect(decoded.text.startsWith('{"resourceType":"Bundle"')).toBe(true);
      }
    });
  }

  test("nsclc-egfr-targeted: verifies mCODE NSCLC, clinical TNM, metastases, EGFR/PD-L1/TMB, irAE Flag, SBRT, and SHLink", async () => {
    const model = loadExample("nsclc-egfr-targeted");
    const wire = await encodeSummaryWasm(model);
    const { bundle, shlink } = await runCodec(WASM_MOD, wire);
    const resources = bundle.entry.map((e: any) => e.resource);

    expect(shlink).toEqual(model.shlink);

    // Practitioner & Organization
    expect(resources.find((r: any) => r.resourceType === "Practitioner").name[0].text).toBe("Dr. Elena Vasquez, MD");
    const org = resources.find((r: any) => r.resourceType === "Organization");
    expect(org.name).toBe("Pacific Thoracic Oncology Center");
    expect(org.telecom[0].value).toBe("+1-206-555-0148");

    // Primary cancer condition
    const primary = resources.find((r: any) =>
      r.resourceType === "Condition" &&
      r.meta?.profile?.includes("http://hl7.org/fhir/us/mcode/StructureDefinition/mcode-primary-cancer-condition"),
    );
    expect(primary.code.coding.some((c: any) => c.code === "C34.11")).toBe(true);
    expect(primary.code.coding.some((c: any) => c.code === "254637007")).toBe(true);
    expect(primary.code.text).toBe("Lung adenocarcinoma, acinar-predominant");
    expect(primary.stage[0].summary.text).toBe("Stage IVA (cT2b cN2 cM1b)");

    // Clinical TNM Stage Group Observation (LOINC 21908-9 + 21905-5 / 21906-3 / 21907-1)
    const tnm = resources.find((r: any) => r.resourceType === "Observation" && r.code.coding[0].code === "21908-9");
    expect(tnm).toBeDefined();
    expect(tnm.valueCodeableConcept.text).toBe("IVA");
    expect(tnm.component.map((c: any) => c.code.coding[0].code)).toEqual(["21905-5", "21906-3", "21907-1"]);
    expect(tnm.component.map((c: any) => c.valueCodeableConcept.text)).toEqual(["cT2b", "cN2", "cM1b"]);

    // Metastatic Conditions (bone, brain)
    const secondary = resources.filter((r: any) =>
      r.resourceType === "Condition" &&
      r.meta?.profile?.includes("http://hl7.org/fhir/us/mcode/StructureDefinition/mcode-secondary-cancer-condition"),
    );
    expect(secondary.length).toBe(2);
    expect(secondary.map((s: any) => s.bodySite[0].text)).toEqual(["bone", "brain"]);

    // ECOG & Karnofsky
    const ecog = resources.find((r: any) => r.resourceType === "Observation" && r.code.coding[0].code === "89247-1");
    expect(ecog.valueInteger).toBe(1);
    const kps = resources.find((r: any) => r.resourceType === "Observation" && r.code.coding[0].code === "89243-0");
    expect(kps.valueInteger).toBe(80);

    // Biomarkers (EGFR 69548-6, PD-L1 85147-7, TMB 94076-7, ALK, KRAS)
    const markers = resources.filter((r: any) =>
      r.resourceType === "Observation" &&
      r.meta?.profile?.includes("http://hl7.org/fhir/us/mcode/StructureDefinition/mcode-tumor-marker-test"),
    );
    expect(markers.length).toBe(5);
    const egfr = markers.find((m: any) => m.code.text === "EGFR");
    expect(egfr.code.coding[0].code).toBe("69548-6");
    expect(egfr.component[0].valueCodeableConcept.coding[0].code).toBe("HGNC:3236");
    expect(egfr.component[1].valueString).toBe("p.L858R (exon 21)");
    expect(markers.find((m: any) => m.code.text === "PD-L1").code.coding[0].code).toBe("85147-7");
    expect(markers.find((m: any) => m.code.text === "TMB").code.coding[0].code).toBe("94076-7");

    // Emergency immunotherapy Flag (codec-derived)
    const flags = resources.filter((r: any) => r.resourceType === "Flag");
    expect(flags.length).toBe(1);
    expect(flags[0].meta.tag[0].code).toBe("codec-derived");
    expect(flags[0].code.text).toContain("IMMUNOTHERAPY ALERT");
    expect(flags[0].code.text).toContain("Pembrolizumab + Carboplatin + Pemetrexed");

    // Cranial SBRT Procedure (2700 cGy = 27 Gy in 3 fractions)
    const rad = resources.find((r: any) =>
      r.resourceType === "Procedure" && r.code.coding?.[0]?.code === "1287742003",
    );
    expect(rad.note[0].text).toContain("27 Gy (2700 cGy) in 3 fractions (sbrt)");
  });

  test("breast-cancer-survivorship: verifies pathologic staging (21902-2), ER/PR/HER2, cardiotoxic note, IMRT 50 Gy, R0 surgery", async () => {
    const model = loadExample("breast-cancer-survivorship");
    const { bundle } = await runCodec(WASM_MOD, await encodeSummaryWasm(model));
    const resources = bundle.entry.map((e: any) => e.resource);

    const tnm = resources.find((r: any) => r.resourceType === "Observation" && r.code.coding[0].code === "21902-2");
    expect(tnm).toBeDefined();
    expect(tnm.component.map((c: any) => c.code.coding[0].code)).toEqual(["21899-0", "21900-6", "21901-4"]);

    const er = resources.find((r: any) => r.resourceType === "Observation" && r.code.coding[0].code === "85337-4");
    const pr = resources.find((r: any) => r.resourceType === "Observation" && r.code.coding[0].code === "85339-0");
    const her2 = resources.find((r: any) => r.resourceType === "Observation" && r.code.coding[0].code === "48676-1");
    expect(er.valueCodeableConcept.text).toBe("positive");
    expect(pr.valueCodeableConcept.text).toBe("positive");
    expect(her2.valueCodeableConcept.text).toBe("negative");

    const act = resources.find((r: any) => r.resourceType === "MedicationStatement" && r.medicationCodeableConcept.text.startsWith("AC-T"));
    expect(act.note.some((n: any) => n.text.includes("Doxorubicin 240 mg/m2"))).toBe(true);
    expect(resources.filter((r: any) => r.resourceType === "Flag").length).toBe(0);

    const imrt = resources.find((r: any) => r.resourceType === "Procedure" && r.code.coding?.[0]?.code === "1287742003");
    expect(imrt.note[0].text).toContain("50 Gy (5000 cGy) in 25 fractions (external-beam-imrt)");

    const surg = resources.find((r: any) => r.resourceType === "Procedure" && r.category?.coding?.[0]?.code === "387713003");
    expect(surg.outcome.coding[0].code).toBe("55182004");
    expect(surg.outcome.text).toBe("r0-clear");
  });

  test("colorectal-msi-h-immunotherapy: verifies MSI 81695-9, BRAF V600E, stopped + toxicity statusReason, active irAE Flag", async () => {
    const model = loadExample("colorectal-msi-h-immunotherapy");
    const { bundle } = await runCodec(WASM_MOD, await encodeSummaryWasm(model));
    const resources = bundle.entry.map((e: any) => e.resource);

    const msi = resources.find((r: any) => r.resourceType === "Observation" && r.code.coding[0].code === "81695-9");
    expect(msi.valueCodeableConcept.text).toBe("high");

    const folfox = resources.find((r: any) => r.resourceType === "MedicationStatement" && r.medicationCodeableConcept.text.startsWith("FOLFOX"));
    expect(folfox.status).toBe("stopped");
    expect(folfox.statusReason[0].coding[0].code).toBe("281647001");
    expect(folfox.statusReason[0].text).toBe("toxicity");

    const flags = resources.filter((r: any) => r.resourceType === "Flag");
    expect(flags.length).toBe(1);
    expect(flags[0].code.text).toContain("Pembrolizumab 200 mg IV q3w");
  });
});

describe("oncology-mcode edge cases: all sites, custom escapes, fractional Gy, partial dates, UTF-8", () => {
  test("all 24 cancer sites and all 15 stage groups encode and decode cleanly", async () => {
    const sites: CancerSite[] = [
      "breast", "lung-nsclc", "lung-sclc", "colorectal", "prostate", "melanoma",
      "pancreatic", "ovarian", "endometrial", "bladder", "renal", "thyroid",
      "lymphoma-dlbcl", "lymphoma-hodgkin", "leukemia-aml", "leukemia-cll",
      "myeloma", "glioblastoma", "head-neck", "gastric", "esophageal",
      "hepatocellular", "sarcoma", "other",
    ];
    const stages: StageGroup[] = [
      "0", "I", "IA", "IB", "II", "IIA", "IIB", "III", "IIIA", "IIIB", "IIIC",
      "IV", "IVA", "IVB", "unknown",
    ];
    for (let i = 0; i < sites.length; i++) {
      const summary: OncologySummary = {
        patient: { family: "Test", given: ["Alex"], birthDate: "1980" },
        primaryCancer: {
          site: sites[i]!,
          diagnosisDate: i % 2 === 0 ? "2025-06" : "2025-06-15",
          clinicalStatus: "active",
          staging: {
            stageGroup: stages[i % stages.length]!,
            stagingKind: i % 2 === 0 ? "clinical" : "pathologic",
          },
        },
      };
      const wire = await encodeSummaryWasm(summary);
      const { bundle } = await runCodec(WASM_MOD, wire);
      expect(bundle.entry.length).toBe(3);
    }
  });

  test("custom escapes (other site + custom biomarker + custom metastatic site), fractional Gy, and UTF-8 names", async () => {
    const summary: OncologySummary = {
      patient: { family: "García-Müller", given: ["José", "Renée"], birthDate: "1974-02-28", gender: "other" },
      oncologist: { phone: "+41-44-555-0199" },
      primaryCancer: {
        site: "other",
        icd10Code: "C45.0",
        snomedCode: "62064005",
        histology: "Epithelioid pleural mesothelioma",
        laterality: "bilateral",
        diagnosisDate: "2024-09",
        clinicalStatus: "recurrence",
        metastaticSites: ["pleura", "chest wall (custom)"],
      },
      biomarkers: [
        { geneOrMarker: "BAP1", status: "mutated", variantOrValue: "loss of nuclear expression" },
        { geneOrMarker: "NTRK", status: "fusion", variantOrValue: "ETV6-NTRK3" },
      ],
      regimens: [
        {
          name: "Nivolumab + Ipilimumab",
          intent: "palliative",
          status: "stopped",
          statusReason: "progression",
          startDate: "2024-10",
          endDate: "2025-04",
          immunotherapyAlert: true,
        },
      ],
      radiation: [
        {
          targetSite: "Right hemithorax",
          modality: "proton",
          totalDoseCgy: 5040,
          fractions: 28,
          startDate: "2025-05-01",
        },
      ],
      surgeries: [
        { procedure: "Pleurectomy/decortication", date: "2024-09-20", margins: "r1-microscopic" },
      ],
    };
    const wire = await encodeSummaryWasm(summary);
    const { bundle } = await runCodec(WASM_MOD, wire);
    const resources = bundle.entry.map((e: any) => e.resource);

    expect(resources[0].name[0].family).toBe("García-Müller");
    const rad = resources.find((r: any) => r.resourceType === "Procedure" && r.code.coding?.[0]?.code === "1287742003");
    expect(rad.status).toBe("in-progress");
    expect(rad.note[0].text).toContain("50.4 Gy (5040 cGy) in 28 fractions (proton)");

    const bap1 = resources.find((r: any) => r.resourceType === "Observation" && r.code.text === "BAP1");
    expect(bap1.code.coding[0].code).toBe("69548-6");

    const reg = resources.find((r: any) => r.resourceType === "MedicationStatement");
    expect(reg.status).toBe("stopped");
    expect(reg.statusReason[0].coding[0].code).toBe("271299001");
    expect(reg.statusReason[0].text).toBe("progression");
  });

  test("Bucket A: complete FHIR R4 condition-clinical (6 codes), medication-statement-status (8 codes), statusReason (5 built-in + CC), and 15 BiomarkerStatus codes", async () => {
    const clinicalStatuses: CancerClinicalStatus[] = [
      "active", "recurrence", "relapse", "inactive", "remission", "resolved",
    ];
    for (const cs of clinicalStatuses) {
      const summary: OncologySummary = {
        patient: { family: "StatusTest", given: ["Pat"], birthDate: "1970-01-01" },
        primaryCancer: { site: "breast", diagnosisDate: "2024-01-01", clinicalStatus: cs },
      };
      const wire = await encodeSummaryWasm(summary);
      expect(await encodeSummaryWasm(summary)).toEqual(wire);
      const { bundle } = await runCodec(WASM_MOD, wire);
      const cond = bundle.entry[1].resource;
      expect(cond.clinicalStatus.coding[0].system).toBe("http://terminology.hl7.org/CodeSystem/condition-clinical");
      expect(cond.clinicalStatus.coding[0].code).toBe(cs);
    }

    const therapyStatuses: TherapyStatus[] = [
      "active", "completed", "entered-in-error", "intended", "stopped", "on-hold", "unknown", "not-taken",
    ];
    const stopReasons: TherapyStopReason[] = [
      "toxicity", "progression", "patient-preference", "completed-protocol", "surgical-pause",
    ];
    const expectedReasonCodes = ["281647001", "271299001", "182895007", "182992009", "385655000"];

    const bioStatuses: BiomarkerStatus[] = [
      "positive", "negative", "amplified", "mutated", "fusion", "high", "low", "equivocal", "not-detected",
      "wild-type", "methylated", "unmethylated", "mss", "dmmr", "pmmr",
    ];

    const summary: OncologySummary = {
      patient: { family: "CompleteR4", given: ["Jordan"], birthDate: "1968-05-12" },
      primaryCancer: { site: "glioblastoma", diagnosisDate: "2025-01-10", clinicalStatus: "relapse" },
      biomarkers: bioStatuses.map((status, idx) => ({
        geneOrMarker: idx === 10 ? "MGMT" : idx === 12 ? "MSI" : idx === 9 ? "KRAS" : `M${idx}`,
        status,
      })),
      regimens: [
        ...therapyStatuses.map((status, idx) => ({
          name: `Drug-${status}`,
          intent: "palliative" as const,
          status,
          statusReason: idx < stopReasons.length ? stopReasons[idx] : undefined,
          startDate: "2025-02-01",
        })),
        {
          name: "Drug-CC-Reason-Coded",
          intent: "adjuvant",
          status: "on-hold",
          statusReason: {
            coding: [{ system: "http://snomed.info/sct", code: "407563006", display: "Treatment not tolerated" }],
            text: "Grade 3 neutropenia",
          },
          startDate: "2025-03-01",
        },
        {
          name: "Drug-CC-Reason-TextOnly",
          intent: "maintenance",
          status: "not-taken",
          statusReason: { text: "Deferred pending dental clearance" },
          startDate: "2025-04-01",
        },
      ],
    };

    const wire = await encodeSummaryWasm(summary);
    expect(await encodeSummaryWasm(summary)).toEqual(wire);
    const { bundle } = await runCodec(WASM_MOD, wire);
    const resources = bundle.entry.map((e: any) => e.resource);

    const cond = resources.find((r: any) => r.resourceType === "Condition");
    expect(cond.clinicalStatus.coding[0].code).toBe("relapse");

    const markers = resources.filter((r: any) => r.resourceType === "Observation");
    expect(markers.length).toBe(15);
    expect(markers.map((m: any) => m.valueCodeableConcept.text)).toEqual(bioStatuses);
    expect(markers[9].valueCodeableConcept.coding[0].code).toBe("C62195"); // wild-type
    expect(markers[10].valueCodeableConcept.coding[0].code).toBe("LA6576-8"); // methylated
    expect(markers[11].valueCodeableConcept.coding[0].code).toBe("LA6577-6"); // unmethylated
    expect(markers[12].valueCodeableConcept.coding[0].code).toBe("LA14122-8"); // mss
    expect(markers[13].valueCodeableConcept.coding[0].code).toBe("C136712"); // dmmr
    expect(markers[14].valueCodeableConcept.coding[0].code).toBe("17621005"); // pmmr

    const meds = resources.filter((r: any) => r.resourceType === "MedicationStatement");
    expect(meds.length).toBe(10);
    expect(meds.slice(0, 8).map((m: any) => m.status)).toEqual(therapyStatuses);
    for (let i = 0; i < stopReasons.length; i++) {
      expect(meds[i].statusReason[0].coding[0].code).toBe(expectedReasonCodes[i]);
      expect(meds[i].statusReason[0].text).toBe(stopReasons[i]);
    }
    expect(meds[5].statusReason).toBeUndefined();
    // Coded statusReason escape
    expect(meds[8].status).toBe("on-hold");
    expect(meds[8].statusReason[0]).toEqual({
      coding: [{ system: "http://snomed.info/sct", code: "407563006", display: "Treatment not tolerated" }],
      text: "Grade 3 neutropenia",
    });
    // Text-only statusReason escape (zero fake URIs, no coding array)
    expect(meds[9].status).toBe("not-taken");
    expect(meds[9].statusReason[0]).toEqual({ text: "Deferred pending dental clearance" });
    expect(meds[9].statusReason[0].coding).toBeUndefined();
  });

  test("Bucket B: coded AND text-only CodeableConcept escapes across ALL 7 fields (+ bodySite) with zero fake URIs", async () => {
    // 1. Coded CodeableConcept escapes on all 7 fields + bodySite
    const codedSummary: OncologySummary = {
      patient: { family: "EscapeCoded", given: ["Maya"], birthDate: "1979-10-03", gender: "female" },
      primaryCancer: {
        site: {
          coding: [
            { system: "http://snomed.info/sct", code: "253001006", display: "Merkel cell carcinoma" },
            { system: "http://hl7.org/fhir/sid/icd-10-cm", code: "C4A.39", display: "Merkel cell carcinoma of other parts of face" },
            { system: "http://hl7.org/fhir/sid/icd-o-3", code: "8247/3", display: "Merkel cell carcinoma" },
            { system: "https://example.org/local-registry", code: "MCC-01" },
          ],
          text: "Merkel cell carcinoma",
        },
        bodySite: {
          coding: [
            { system: "http://snomed.info/sct", code: "73897004", display: "Skin structure of face" },
            { system: "http://hl7.org/fhir/sid/icd-o-3", code: "C44.3", display: "Skin of other and unspecified parts of face" },
          ],
          text: "Left malar cheek skin",
        },
        laterality: {
          coding: [{ system: "http://snomed.info/sct", code: "66459002", display: "Unilateral" }],
          text: "Unilateral (left cheek)",
        },
        diagnosisDate: "2025-07-01",
        clinicalStatus: "inactive",
        staging: {
          stageGroup: {
            coding: [{ system: "http://snomed.info/sct", code: "1222749003", display: "Stage IA1" }],
            text: "IA1",
          },
          tCategory: "pT1a1",
          nCategory: "pN0",
          mCategory: "cM0",
          stagingKind: "pathologic",
        },
      },
      biomarkers: [
        {
          geneOrMarker: "MCPyV",
          status: {
            coding: [{ system: "http://loinc.org", code: "LA26203-2", display: "MSI-H" }],
            text: "Strongly positive (IHC 3+)",
          },
        },
      ],
      regimens: [
        {
          name: "Avelumab 800 mg IV q2w",
          intent: {
            coding: [{ system: "http://ncicb.nci.nih.gov/xml/owl/EVS/Thesaurus.owl", code: "C15675", display: "Consolidation Therapy" }],
            text: "Consolidation",
          },
          status: "active",
          startDate: "2025-08-01",
          immunotherapyAlert: true,
        },
      ],
      radiation: [
        {
          targetSite: "Left cheek surgical bed",
          modality: {
            coding: [{ system: "http://snomed.info/sct", code: "1156505006", display: "External beam radiation therapy using electrons" }],
            text: "Electron beam therapy",
          },
          totalDoseCgy: 5400,
          fractions: 27,
          startDate: "2025-08-15",
          endDate: "2025-09-22",
        },
      ],
      surgeries: [
        {
          procedure: "Wide local excision of left cheek lesion",
          date: "2025-07-14",
          margins: {
            coding: [{ system: "http://snomed.info/sct", code: "395707006", display: "Surgical margin close to tumor" }],
            text: "Close (< 1 mm)",
          },
        },
      ],
    };

    const wire1 = await encodeSummaryWasm(codedSummary);
    expect(await encodeSummaryWasm(codedSummary)).toEqual(wire1);
    const { bundle: b1 } = await runCodec(WASM_MOD, wire1);
    const r1 = b1.entry.map((e: any) => e.resource);

    const cond1 = r1.find((r: any) => r.resourceType === "Condition");
    expect(cond1.clinicalStatus.coding[0].code).toBe("inactive");
    expect(cond1.code).toEqual({
      coding: [
        { system: "http://snomed.info/sct", code: "253001006", display: "Merkel cell carcinoma" },
        { system: "http://hl7.org/fhir/sid/icd-10-cm", code: "C4A.39", display: "Merkel cell carcinoma of other parts of face" },
        { system: "http://hl7.org/fhir/sid/icd-o-3", code: "8247/3", display: "Merkel cell carcinoma" },
        { system: "https://example.org/local-registry", code: "MCC-01" },
      ],
      text: "Merkel cell carcinoma",
    });
    expect(cond1.bodySite[0]).toEqual({
      extension: [{
        url: "http://hl7.org/fhir/us/mcode/StructureDefinition/mcode-laterality-qualifier",
        valueCodeableConcept: {
          coding: [{ system: "http://snomed.info/sct", code: "66459002", display: "Unilateral" }],
          text: "Unilateral (left cheek)",
        },
      }],
      coding: [
        { system: "http://snomed.info/sct", code: "73897004", display: "Skin structure of face" },
        { system: "http://hl7.org/fhir/sid/icd-o-3", code: "C44.3", display: "Skin of other and unspecified parts of face" },
      ],
      text: "Left malar cheek skin",
    });
    expect(cond1.stage[0].summary).toEqual({
      coding: [{ system: "http://snomed.info/sct", code: "1222749003", display: "Stage IA1" }],
      text: "IA1 (pT1a1 pN0 cM0)",
    });

    const tnm1 = r1.find((r: any) => r.resourceType === "Observation" && r.code.coding[0].code === "21902-2");
    expect(tnm1.valueCodeableConcept).toEqual({
      coding: [{ system: "http://snomed.info/sct", code: "1222749003", display: "Stage IA1" }],
      text: "IA1",
    });

    const bio1 = r1.find((r: any) => r.resourceType === "Observation" && r.code.text === "MCPyV");
    expect(bio1.valueCodeableConcept).toEqual({
      coding: [{ system: "http://loinc.org", code: "LA26203-2", display: "MSI-H" }],
      text: "Strongly positive (IHC 3+)",
    });

    const med1 = r1.find((r: any) => r.resourceType === "MedicationStatement");
    expect(med1.extension[0].valueCodeableConcept).toEqual({
      coding: [{ system: "http://ncicb.nci.nih.gov/xml/owl/EVS/Thesaurus.owl", code: "C15675", display: "Consolidation Therapy" }],
      text: "Consolidation",
    });

    const rad1 = r1.find((r: any) => r.resourceType === "Procedure" && r.code.coding?.[0]?.code === "1287742003");
    expect(rad1.extension[2].extension[0].valueCodeableConcept).toEqual({
      coding: [{ system: "http://snomed.info/sct", code: "1156505006", display: "External beam radiation therapy using electrons" }],
      text: "Electron beam therapy",
    });
    expect(rad1.note[0].text).toContain("54 Gy (5400 cGy) in 27 fractions (Electron beam therapy).");

    const surg1 = r1.find((r: any) => r.resourceType === "Procedure" && r.category?.coding?.[0]?.code === "387713003");
    expect(surg1.outcome).toEqual({
      coding: [{ system: "http://snomed.info/sct", code: "395707006", display: "Surgical margin close to tumor" }],
      text: "Close (< 1 mm)",
    });

    // 2. Text-only { text } CodeableConcept escapes on all 7 fields + bodySite (zero fake URIs!)
    const textOnlySummary: OncologySummary = {
      patient: { family: "EscapeTextOnly", given: ["Sam"], birthDate: "1985-03-15" },
      primaryCancer: {
        site: { text: "Primary mediastinal large B-cell lymphoma" },
        bodySite: { text: "Anterior mediastinum" },
        laterality: { text: "Central mediastinal" },
        diagnosisDate: "2025-05-01",
        clinicalStatus: "active",
        staging: {
          stageGroup: { text: "Lugano Stage IIE" },
          stagingKind: "clinical",
        },
      },
      biomarkers: [
        { geneOrMarker: "MYC/BCL2", status: { text: "Double-expressor (IHC)" } },
      ],
      regimens: [
        {
          name: "DA-EPOCH-R",
          intent: { text: "Curative induction" },
          status: "completed",
          statusReason: { text: "Completed 6 cycles per protocol" },
          startDate: "2025-05-10",
          endDate: "2025-09-15",
        },
      ],
      radiation: [
        {
          targetSite: "Anterior mediastinum",
          modality: { text: "MR-Linac adaptive photons" },
          totalDoseCgy: 3600,
          fractions: 18,
          startDate: "2025-10-01",
        },
      ],
      surgeries: [
        { procedure: "Mediastinoscopy excisional biopsy", date: "2025-04-25", margins: { text: "Biopsy only (not applicable)" } },
      ],
    };

    const wire2 = await encodeSummaryWasm(textOnlySummary);
    expect(await encodeSummaryWasm(textOnlySummary)).toEqual(wire2);
    const { bundle: b2 } = await runCodec(WASM_MOD, wire2);
    const r2 = b2.entry.map((e: any) => e.resource);

    const cond2 = r2.find((r: any) => r.resourceType === "Condition");
    expect(cond2.code).toEqual({ text: "Primary mediastinal large B-cell lymphoma" });
    expect(cond2.code.coding).toBeUndefined();
    expect(cond2.bodySite[0]).toEqual({
      extension: [{
        url: "http://hl7.org/fhir/us/mcode/StructureDefinition/mcode-laterality-qualifier",
        valueCodeableConcept: { text: "Central mediastinal" },
      }],
      text: "Anterior mediastinum",
    });
    expect(cond2.bodySite[0].coding).toBeUndefined();
    expect(cond2.stage[0].summary).toEqual({ text: "Lugano Stage IIE" });
    expect(cond2.stage[0].summary.coding).toBeUndefined();

    const tnm2 = r2.find((r: any) => r.resourceType === "Observation" && r.code.coding[0].code === "21908-9");
    expect(tnm2.valueCodeableConcept).toEqual({ text: "Lugano Stage IIE" });
    expect(tnm2.valueCodeableConcept.coding).toBeUndefined();

    const bio2 = r2.find((r: any) => r.resourceType === "Observation" && r.code.text === "MYC/BCL2");
    expect(bio2.valueCodeableConcept).toEqual({ text: "Double-expressor (IHC)" });
    expect(bio2.valueCodeableConcept.coding).toBeUndefined();

    const med2 = r2.find((r: any) => r.resourceType === "MedicationStatement");
    expect(med2.extension[0].valueCodeableConcept).toEqual({ text: "Curative induction" });
    expect(med2.statusReason[0]).toEqual({ text: "Completed 6 cycles per protocol" });

    const rad2 = r2.find((r: any) => r.resourceType === "Procedure" && r.code.coding?.[0]?.code === "1287742003");
    expect(rad2.extension[2].extension[0].valueCodeableConcept).toEqual({ text: "MR-Linac adaptive photons" });

    const surg2 = r2.find((r: any) => r.resourceType === "Procedure" && r.category?.coding?.[0]?.code === "387713003");
    expect(surg2.outcome).toEqual({ text: "Biopsy only (not applicable)" });

    // Truncation & bit-flip safety on CodeableConcept-heavy wire payload
    for (let len = 0; len < wire1.length; len += 5) {
      const res = await decodeWireWasm(wire1.subarray(0, len));
      expect([ST.MALFORMED, ST.UNSUPPORTED]).toContain(res.status);
    }
    for (let i = 0; i < wire1.length; i += 7) {
      const flipped = wire1.slice();
      flipped[i]! ^= 1 << (i % 8);
      const res = await decodeWireWasm(flipped);
      expect([ST.OK, ST.MALFORMED, ST.UNSUPPORTED, ST.LIMIT]).toContain(res.status);
    }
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
    const valid = await encodeSummaryWasm(loadExample("nsclc-egfr-targeted"));
    for (let len = 0; len < valid.length; len++) {
      const res = await decodeWireWasm(valid.subarray(0, len));
      expect([ST.MALFORMED, ST.UNSUPPORTED]).toContain(res.status);
    }
  });

  test("single-bit flips across wire payload never trap and never silently decode to original", async () => {
    const valid = await encodeSummaryWasm(loadExample("breast-cancer-survivorship"));
    const origOut = (await decodeWireWasm(valid)).text;
    for (let i = 0; i < valid.length; i += 3) {
      const flipped = valid.slice();
      flipped[i]! ^= 1 << (i % 8);
      const res = await decodeWireWasm(flipped);
      expect([ST.OK, ST.MALFORMED, ST.UNSUPPORTED, ST.LIMIT]).toContain(res.status);
      if (res.status === ST.OK) {
        expect(res.text).not.toBe(origOut);
      }
    }
  });

  test("trailing byte, bad version, reserved pool mode, and card-level check detection", async () => {
    const valid = await encodeSummaryWasm(loadExample("minimal-early-prostate"));

    const trailing = new Uint8Array(valid.length + 1);
    trailing.set(valid);
    trailing[valid.length] = 0x00;
    expect((await decodeWireWasm(trailing)).status).toBe(ST.MALFORMED);

    const badVer = valid.slice();
    badVer[0] = 0x02;
    expect((await decodeWireWasm(badVer)).status).toBe(ST.UNSUPPORTED);

    const badPoolMode = new Uint8Array([0x01, (3 << 6) | 2, 0x61, 0x00, ...valid.subarray(2)]);
    expect((await decodeWireWasm(badPoolMode)).status).toBe(ST.UNSUPPORTED);

    const { card } = await packSha256Card(loadExample("minimal-early-prostate"));
    expect(() => parse(card.subarray(0, card.length - 1))).toThrow();
    const flipCard = card.slice();
    flipCard[40]! ^= 0x01;
    expect(() => parse(flipCard)).toThrow();
  });

  test("shc_encode rejects malformed JSON, duplicate keys, unknown keys, and invalid clinical bounds", async () => {
    const base = loadExample("minimal-early-prostate");
    const badInputs = [
      "",
      "{",
      "{}",
      JSON.stringify({ ...base, extra: true }),
      JSON.stringify({ ...base, ecog: 5 }),
      JSON.stringify({ ...base, karnofsky: 75 }),
      JSON.stringify({ ...base, ecog: undefined, ecogDate: "2026-01-01" }),
      JSON.stringify({ ...base, oncologist: {} }),
      JSON.stringify({ ...base, patient: { ...base.patient, given: [] } }),
      JSON.stringify({ ...base, patient: { ...base.patient, birthDate: "2025-02-29" } }),
      JSON.stringify({ ...base, primaryCancer: { ...base.primaryCancer, site: "unknown-site" } }),
      JSON.stringify({ ...base, primaryCancer: { ...base.primaryCancer, snomedCode: "ABC123" } }),
      JSON.stringify({ ...base, primaryCancer: { ...base.primaryCancer, metastaticSites: ["bone", "bone"] } }),
      JSON.stringify({ ...base, radiation: [{ targetSite: "Chest", modality: "sbrt", totalDoseCgy: 0, fractions: 3, startDate: "2025-01-01" }] }),
      JSON.stringify({ ...base, shlink: { url: "https://example.org/a", key: "too-short" } }),
      // Removed legacy compound statuses
      JSON.stringify({ ...base, regimens: [{ name: "Drug", intent: "adjuvant", status: "stopped-toxicity", startDate: "2025-01-01" }] }),
      JSON.stringify({ ...base, regimens: [{ name: "Drug", intent: "adjuvant", status: "stopped-progression", startDate: "2025-01-01" }] }),
      // Invalid CodeableConcept escapes
      JSON.stringify({ ...base, primaryCancer: { ...base.primaryCancer, site: {} } }),
      JSON.stringify({ ...base, primaryCancer: { ...base.primaryCancer, site: { coding: [] } } }),
      JSON.stringify({ ...base, primaryCancer: { ...base.primaryCancer, site: { coding: [], text: "Empty coding" } } }),
      JSON.stringify({ ...base, primaryCancer: { ...base.primaryCancer, site: { coding: [{ system: "http://snomed.info/sct" }] } } }),
      JSON.stringify({ ...base, primaryCancer: { ...base.primaryCancer, site: { coding: [{ code: "123" }] } } }),
      JSON.stringify({ ...base, primaryCancer: { ...base.primaryCancer, site: { coding: [{ system: "http://example.org/bad uri", code: "1" }] } } }),
      JSON.stringify({ ...base, primaryCancer: { ...base.primaryCancer, bodySite: {} } }),
      JSON.stringify({ ...base, primaryCancer: { ...base.primaryCancer, laterality: { extra: "nope", text: "left" } } }),
      // Duplicate key
      '{"patient":{"family":"A","family":"B","given":["C"],"birthDate":"1980-01-01"},"primaryCancer":{"site":"breast","diagnosisDate":"2025-01-01","clinicalStatus":"active"}}',
    ];
    for (const s of badInputs) {
      expect((await encodeModelWasm(s)).status).toBe(ST.MALFORMED);
    }
    // > 4 codings in CodeableConcept returns LIMIT
    const tooManyCodings = JSON.stringify({
      ...base,
      primaryCancer: {
        ...base.primaryCancer,
        site: {
          coding: [
            { system: "http://snomed.info/sct", code: "1" },
            { system: "http://loinc.org", code: "2" },
            { system: "http://hl7.org/fhir/sid/icd-10-cm", code: "3" },
            { system: "http://hl7.org/fhir/sid/icd-o-3", code: "4" },
            { system: "https://example.org/5", code: "5" },
          ],
        },
      },
    });
    expect((await encodeModelWasm(tooManyCodings)).status).toBe(ST.LIMIT);
  });

  test("deterministic PRNG fuzzing (600 random wire buffers + 200 random JSON inputs): 0 traps", async () => {
    let seed = 0x5eedcafe;
    const nextByte = () => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      return (seed >>> 24) & 0xff;
    };
    for (let i = 0; i < 600; i++) {
      const len = nextByte() % 140;
      const buf = new Uint8Array(len);
      for (let j = 0; j < len; j++) buf[j] = nextByte();
      if (i % 3 === 0 && len > 0) buf[0] = 1; // force version 1 to exercise strpool & bitreader deeply
      const res = await decodeWireWasm(buf);
      expect([ST.OK, ST.MALFORMED, ST.UNSUPPORTED, ST.LIMIT]).toContain(res.status);
    }
    for (let i = 0; i < 200; i++) {
      const len = nextByte() % 160;
      const buf = new Uint8Array(len);
      for (let j = 0; j < len; j++) buf[j] = nextByte();
      const res = await callWasm("shc_encode", buf);
      expect([ST.OK, ST.MALFORMED, ST.UNSUPPORTED, ST.LIMIT]).toContain(res.status);
    }
  });

  test("runCodec surfaces CodecError cleanly on bad wire input", async () => {
    await expect(runCodec(WASM_MOD, new Uint8Array([1, 2, 3]))).rejects.toThrow(CodecError);
  });
});

describe("oncology-mcode size & compression benchmarks", () => {
  test("prints exact benchmark table across all 4 examples", async () => {
    const rows: Record<string, string | number>[] = [];
    for (const id of EXAMPLE_IDS) {
      const model = loadExample(id);
      const wire = await encodeSummaryWasm(model);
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
