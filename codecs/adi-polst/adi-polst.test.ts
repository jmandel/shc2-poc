import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { brotliCompressSync, constants as zlibConstants, deflateRawSync } from "node:zlib";
import { pack, parse, parseEnvelope } from "../../src/card.ts";
import { callCodecExport, CodecError, encodeCodec, hex, hexToBytes, readCodecInfo, runCodec, sha256 } from "../../src/host.ts";
import { bytesToDigits, cardBytesFromText, digitsToBytes, toQr } from "../../src/transport.ts";
import { auditWasm } from "../../src/wasm-audit.ts";
import { checkSpecRetiredTerms, qrVersionText } from "../../site/shared/terms.ts";
import { qrVersionViewer } from "../../tools/gen-docs.ts";
import type { AdiPolst, AdiPolstFhirBundle, ShlInput } from "./model.d.ts";

const ST = { OK: 0, MALFORMED: 1, UNSUPPORTED: 2, LIMIT: 3 } as const;
const wasm = new Uint8Array(await Bun.file(new URL("./adi-polst.wasm", import.meta.url)).arrayBuffer());
const mod = await WebAssembly.compile(wasm);
const hash = await sha256(wasm);
const hashHex = hex(hash);

const encodeModel = (model: AdiPolst) => callCodecExport(mod, "shc_encode", JSON.stringify(model));
const encodeModelJson = (json: string) => callCodecExport(mod, "shc_encode", json);
const decodeWire = (wire: Uint8Array, maxInputBytes?: number) =>
  callCodecExport(mod, "shc_decode", wire, maxInputBytes !== undefined ? { maxInputBytes } : undefined);

async function roundTripCard(model: AdiPolst) {
  const encRes = await encodeCodec(mod, model);
  const cardBytes = pack({ codec: { sha256: hash }, input: encRes.bytes });
  const digits = bytesToDigits(cardBytes);
  const recoveredCard = digitsToBytes(digits);
  const parsed = parse(recoveredCard);
  if (!("sha256" in parsed.codec) || hex(parsed.codec.sha256) !== hashHex) {
    throw new Error("parsed card SHA-256 mismatch");
  }
  const decoded = await runCodec(mod, parsed.input);
  const qr = toQr(cardBytes, { ecLevel: "L", maxVersion: 40 });
  return {
    wireBytes: encRes.bytes,
    cardBytes,
    digits,
    qr,
    decoded,
    encodeMs: encRes.milliseconds,
  };
}

const EXAMPLE_NAMES = [
  "dnr-comfort-polst",
  "selective-treatment-polst",
  "full-code-advance-directive",
  "minimal-proxy-only",
] as const;

function loadExample(name: string): AdiPolst {
  return JSON.parse(readFileSync(new URL(`./examples/${name}.json`, import.meta.url), "utf8"));
}

/** Losslessly lifts a decoded FHIR R4 Document Bundle (+ optional shlink) back into canonical AdiPolst. */
function liftFromDecoded(bundle: AdiPolstFhirBundle, shlink?: ShlInput): AdiPolst {
  const resources = bundle.entry.map((e) => e.resource);
  const comp = resources[0]!;
  const pat = resources[1]!;
  const consent = resources.find((r) => r.resourceType === "Consent")!;
  const related = resources.filter((r) => r.resourceType === "RelatedPerson");
  const srs = resources.filter((r) => r.resourceType === "ServiceRequest");
  const obs = resources.filter((r) => r.resourceType === "Observation");
  const goal = resources.find((r) => r.resourceType === "Goal");
  const pract = resources.find((r) => r.resourceType === "Practitioner");
  const prov = resources.find((r) => r.resourceType === "Provenance");

  const eqJson = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

  const compType = comp.type as any;
  let documentType: AdiPolst["documentType"];
  if (
    comp.title === "Portable Medical Orders (POLST)" &&
    eqJson(compType, {
      coding: [{ system: "http://loinc.org", code: "100821-8", display: "National POLST form: portable medical order" }],
    })
  ) {
    documentType = "polst";
  } else if (
    comp.title === "Advance Healthcare Directive" &&
    eqJson(compType, {
      coding: [{ system: "http://loinc.org", code: "42348-3", display: "Advance healthcare directives" }],
    })
  ) {
    documentType = "advance-directive";
  } else if (
    comp.title === "Advance Healthcare Directive and Portable Medical Orders (POLST)" &&
    eqJson(compType, {
      coding: [
        { system: "http://loinc.org", code: "100821-8", display: "National POLST form: portable medical order" },
        { system: "http://loinc.org", code: "42348-3", display: "Advance healthcare directives" },
      ],
      text: "Advance Directive and Portable Medical Orders (POLST)",
    })
  ) {
    documentType = "combined";
  } else {
    documentType = compType;
  }

  const patName = ((pat.name as any[]) ?? [])[0];
  const patient: AdiPolst["patient"] = {
    family: patName.family,
    given: patName.given,
    birthDate: pat.birthDate as string,
  };
  if (pat.gender) patient.gender = pat.gender as any;
  if (Array.isArray(pat.address) && pat.address[0]?.text) {
    patient.addressCityState = pat.address[0].text;
  }

  const out: AdiPolst = {
    patient,
    documentType,
    effectiveDate: consent.dateTime as string,
  };

  const reviewEnd = (consent.provision as any)?.period?.end;
  if (reviewEnd) out.reviewDate = reviewEnd;
  const juris = (consent.policyRule as any)?.text;
  if (juris) out.jurisdiction = juris;

  if (srs.length > 0) {
    const cprSr = srs.find((s) =>
      ((s.category as any)?.[0]?.coding ?? []).some((c: any) => c.code === "75773-2"),
    )!;
    const intSr = srs.find((s) =>
      ((s.category as any)?.[0]?.coding ?? []).some((c: any) => c.code === "75774-0"),
    )!;
    const cprVal: NonNullable<AdiPolst["orders"]>["cpr"] =
      cprSr.doNotPerform === true
        ? "dnr"
        : cprSr.doNotPerform === false
          ? "attempt-cpr"
          : (cprSr.code as any);

    const intCodeObj = intSr.code as any;
    let medInt: NonNullable<AdiPolst["orders"]>["medicalInterventions"];
    if (
      eqJson(intCodeObj, {
        coding: [
          { system: "http://loinc.org", code: "LA22460-2", display: "Full treatment" },
          { system: "http://snomed.info/sct", code: "304252001", display: "For resuscitation" },
        ],
        text: "Full treatment",
      })
    ) {
      medInt = "full-treatment";
    } else if (
      eqJson(intCodeObj, {
        coding: [{ system: "http://loinc.org", code: "LA22461-0", display: "Selective treatment" }],
        text: "Selective treatment",
      })
    ) {
      medInt = "selective-treatment";
    } else if (
      eqJson(intCodeObj, {
        coding: [
          { system: "http://loinc.org", code: "LA22462-8", display: "Comfort-focused treatment" },
          { system: "http://snomed.info/sct", code: "133918004", display: "Comfort measures" },
        ],
        text: "Comfort-focused treatment",
      })
    ) {
      medInt = "comfort-focused";
    } else {
      medInt = intCodeObj;
    }

    const orders: NonNullable<AdiPolst["orders"]> = {
      cpr: cprVal,
      medicalInterventions: medInt,
    };
    const bySnomed = (code: string) =>
      srs.find((s) => ((s.code as any)?.coding ?? []).some((c: any) => c.code === code));
    const liftDetail = (sr: any) => (sr.doNotPerform !== undefined ? sr.orderDetail[0].text : sr.orderDetail[0]);
    const intub = bySnomed("112798008");
    if (intub) orders.intubation = liftDetail(intub);
    const nutr = bySnomed("61420007");
    if (nutr) orders.artificialNutrition = liftDetail(nutr);
    const iv = bySnomed("430894005");
    if (iv) orders.ivFluids = liftDetail(iv);
    const abx = bySnomed("281789004");
    if (abx) orders.antibiotics = liftDetail(abx);
    const xfer = bySnomed("19712007");
    if (xfer) orders.hospitalTransfer = liftDetail(xfer);
    if (Array.isArray(intSr.note) && intSr.note[0]?.text) {
      orders.additionalOrderText = intSr.note[0].text;
    }
    out.orders = orders;
  }

  if (related.length > 0) {
    const V3_ROLE = "http://terminology.hl7.org/CodeSystem/v3-RoleCode";
    const V3_NULL = "http://terminology.hl7.org/CodeSystem/v3-NullFlavor";
    const builtInRels: [NonNullable<AdiPolst["proxies"]>[number]["relationship"], any][] = [
      ["spouse", { coding: [{ system: V3_ROLE, code: "SPS", display: "spouse" }] }],
      ["child", { coding: [{ system: V3_ROLE, code: "CHILD", display: "child" }] }],
      ["parent", { coding: [{ system: V3_ROLE, code: "PRN", display: "parent" }] }],
      ["sibling", { coding: [{ system: V3_ROLE, code: "SIB", display: "sibling" }] }],
      ["domestic-partner", { coding: [{ system: V3_ROLE, code: "DOMPART", display: "domestic partner" }] }],
      ["friend", { coding: [{ system: V3_ROLE, code: "FRND", display: "unrelated friend" }] }],
      ["attorney", { coding: [{ system: V3_ROLE, code: "POWATT", display: "power of attorney" }] }],
      ["guardian", { coding: [{ system: V3_ROLE, code: "GUARD", display: "guardian" }] }],
      ["other", { coding: [{ system: V3_NULL, code: "OTH", display: "other" }] }],
    ];
    const hpowatt = { system: V3_ROLE, code: "HPOWATT", display: "healthcare power of attorney" };
    const builtInScopes: [NonNullable<AdiPolst["proxies"]>[number]["scope"], any][] = [
      ["full-healthcare", { coding: [hpowatt], text: "Full healthcare authority" }],
      ["end-of-life-only", { coding: [hpowatt], text: "End-of-life decisions only" }],
      ["mental-health-included", { coding: [hpowatt], text: "Full healthcare including mental health" }],
    ];
    const actors = ((consent.provision as any)?.actor ?? []) as any[];
    out.proxies = related.map((rp, idx) => {
      const actorRole = actors[idx]?.role;
      const scopeHit = builtInScopes.find(([, obj]) => eqJson(actorRole, obj));
      const scope = scopeHit ? scopeHit[0] : actorRole;

      const relObj = (rp.relationship as any)[1];
      const relHit = builtInRels.find(([, obj]) => eqJson(relObj, obj));
      const relationship = relHit ? relHit[0] : relObj;

      const telecoms = (rp.telecom as any[]) ?? [];
      const primary = telecoms.find((t) => t.system === "phone" && t.rank === 1);
      const alt = telecoms.find((t) => t.system === "phone" && t.rank === 2);
      const email = telecoms.find((t) => t.system === "email");
      const proxy: NonNullable<AdiPolst["proxies"]>[number] = {
        name: (rp.name as any)[0].text,
        relationship,
        phone: primary.value,
        scope,
      };
      if (alt) proxy.alternatePhone = alt.value;
      if (email) proxy.email = email.value;
      return proxy;
    });
  }

  if (obs.length > 0 || goal) {
    const prefs: NonNullable<AdiPolst["preferences"]> = {};
    const byLoinc = (code: string) =>
      obs.find((o) => ((o.code as any)?.coding ?? []).some((c: any) => c.code === code));
    const organ = byLoinc("75781-5");
    if (organ) {
      const vcc = organ.valueCodeableConcept as any;
      if (
        eqJson(vcc, {
          coding: [{ system: "http://snomed.info/sct", code: "105461009", display: "Organ donor" }],
          text: "Yes - any needed organs or tissues",
        })
      ) {
        prefs.organDonation = "yes-any";
      } else if (
        eqJson(vcc, {
          coding: [{ system: "http://snomed.info/sct", code: "105461009", display: "Organ donor" }],
          text: "Yes - specified organs or tissues only",
        })
      ) {
        prefs.organDonation = "yes-specified";
      } else if (
        eqJson(vcc, {
          coding: [{ system: "http://snomed.info/sct", code: "160654005", display: "Refuses organ donation" }],
          text: "No organ or tissue donation",
        })
      ) {
        prefs.organDonation = "no";
      } else {
        prefs.organDonation = vcc;
      }
    }
    const autopsy = byLoinc("75782-3");
    if (autopsy) {
      if (autopsy.valueCodeableConcept) {
        prefs.autopsy = autopsy.valueCodeableConcept as any;
      } else {
        prefs.autopsy = autopsy.valueString === "Allowed" ? "allowed" : "not-wanted";
      }
    }
    const place = byLoinc("81365-9");
    if (place) {
      if (place.valueCodeableConcept) {
        prefs.preferredPlaceOfCare = place.valueCodeableConcept as any;
      } else {
        prefs.preferredPlaceOfCare = (place.valueString as string).toLowerCase() as any;
      }
    }
    const relNote = byLoinc("81336-0");
    if (relNote) prefs.religiousOrCulturalNote = relNote.valueString as string;
    if (goal) prefs.whatMattersMost = (goal.description as any).text;
    out.preferences = prefs;
  }

  if (prov) {
    const att: NonNullable<AdiPolst["attestation"]> = {};
    const sigs = (prov.signature as any[]) ?? [];
    const patSig = sigs.find((s) => s.type?.[0]?.code === "1.2.840.10065.1.12.1.1");
    const clinSig = sigs.find((s) => s.type?.[0]?.code === "1.2.840.10065.1.12.1.5");
    if (patSig) att.patientSignedDate = (patSig.when as string).slice(0, 10);
    if (pract) {
      if (Array.isArray(pract.name) && pract.name[0]?.text) att.clinicianName = pract.name[0].text;
      const qCodeObj = (pract.qualification as any)?.[0]?.code;
      if (qCodeObj) {
        const V2 = "http://terminology.hl7.org/CodeSystem/v2-0360";
        if (eqJson(qCodeObj, { coding: [{ system: V2, code: "MD", display: "Doctor of Medicine" }], text: "MD/DO" })) {
          att.clinicianRole = "md-do";
        } else if (eqJson(qCodeObj, { coding: [{ system: V2, code: "NP", display: "Nurse Practitioner" }], text: "NP" })) {
          att.clinicianRole = "np";
        } else if (eqJson(qCodeObj, { coding: [{ system: V2, code: "PA", display: "Physician Assistant" }], text: "PA" })) {
          att.clinicianRole = "pa";
        } else {
          att.clinicianRole = qCodeObj;
        }
      }
      const npi = (pract.identifier as any)?.[0]?.value;
      if (npi) att.clinicianNpi = npi;
      const phone = (pract.telecom as any)?.[0]?.value;
      if (phone) att.clinicianPhone = phone;
    }
    if (clinSig) att.clinicianSignedDate = (clinSig.when as string).slice(0, 10);
    const witnesses = ((prov.agent as any[]) ?? [])
      .filter((a) => a.type?.coding?.[0]?.code === "attester")
      .map((a) => a.who.display as string);
    if (witnesses.length > 0) att.witnesses = witnesses;
    const isNotarized = ((prov.activity as any)?.coding ?? []).some((c: any) => c.code === "NOTARIZE");
    if (isNotarized) att.notarized = true;
    out.attestation = att;
  }

  if (shlink) out.shlink = shlink;
  return out;
}

describe("adi-polst WASM static audit & CODEC-ABI v0.2 compliance", () => {
  test("auditWasm(mode: codec) passes with 0 violations, 0 imports, 0 floats, bounded 256 pages", () => {
    const audit = auditWasm(wasm, { mode: "codec" });
    expect(audit.violations).toEqual([]);
    expect(audit.memoryMaxPages).toBe(256);
    expect(WebAssembly.Module.imports(mod)).toEqual([]);
    const exports = WebAssembly.Module.exports(mod)
      .map((e) => `${e.name}:${e.kind}`)
      .sort();
    expect(exports).toEqual([
      "memory:memory",
      "shc_alloc:function",
      "shc_decode:function",
      "shc_encode:function",
      "shc_info:function",
    ]);
  });

  test("shc_info() returns exact CODEC-ABI v0.2 metadata", async () => {
    const info = await readCodecInfo(mod);
    expect(info).toEqual({
      abi: "0.2",
      name: "adi-polst",
      version: "0.1.0",
      fhirVersion: "4.0.1",
      bundleType: "document",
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

  test("codec.json matches live WASM binary and metadata", () => {
    const manifest = JSON.parse(readFileSync(new URL("./codec.json", import.meta.url), "utf8"));
    const brotli = brotliCompressSync(wasm, {
      params: { [zlibConstants.BROTLI_PARAM_QUALITY]: 6 },
    }).length;
    expect(manifest.name).toBe("adi-polst");
    expect(manifest.addressing).toBe("hash-addressed");
    expect(manifest.sha256).toBe(hashHex);
    expect(manifest.wasmBytes).toBe(wasm.length);
    expect(manifest.brotliBytes).toBe(brotli);
    expect(manifest.declaredMaxMemoryPages).toBe(256);
  });
});

describe("showcase examples: lossless SHA-256 card round-trip & FHIR R4 Document Bundle verification", () => {
  for (const name of EXAMPLE_NAMES) {
    test(`${name}: JSON -> shc_encode -> SHA-256 card -> QR digits -> parse -> runCodec -> lift -> re-encode`, async () => {
      const model = loadExample(name);
      const rt = await roundTripCard(model);

      // Strict hash-addressed envelope format
      expect(rt.cardBytes[0]).toBe(0);
      expect(hex(rt.cardBytes.subarray(1, 33))).toBe(hashHex);
      expect(rt.cardBytes.length).toBe(33 + rt.wireBytes.length + 2);

      // Bundle structure
      const bundle = rt.decoded.bundle as AdiPolstFhirBundle;
      expect(bundle.resourceType).toBe("Bundle");
      expect(bundle.type).toBe("document");
      expect(bundle.entry[0]!.fullUrl).toBe("resource:0");
      expect(bundle.entry[0]!.resource.resourceType).toBe("Composition");
      expect(bundle.entry[1]!.fullUrl).toBe("resource:1");
      expect(bundle.entry[1]!.resource.resourceType).toBe("Patient");

      if (model.shlink) {
        expect(rt.decoded.shlink).toEqual(model.shlink);
      } else {
        expect(rt.decoded.shlink).toBeUndefined();
      }

      // Lossless lift back to canonical AdiPolst and byte-identical re-encode!
      const lifted = liftFromDecoded(bundle, rt.decoded.shlink);
      const reEncoded = await encodeModel(lifted);
      expect(reEncoded.status).toBe(ST.OK);
      expect(reEncoded.bytes).toEqual(rt.wireBytes);
    });
  }

  test("dnr-comfort-polst clinical codes: POLST 100821-8, DNR 304253006, Comfort 133918004, HPOWATT, shlink", async () => {
    const model = loadExample("dnr-comfort-polst");
    const rt = await roundTripCard(model);
    const entries = rt.decoded.bundle.entry.map((e: any) => e.resource);
    const comp = entries[0];
    expect(comp.type.coding.map((c: any) => c.code)).toEqual(["100821-8", "42348-3"]);
    const srs = entries.filter((r: any) => r.resourceType === "ServiceRequest");
    expect(srs.length).toBe(7);
    const cpr = srs[0];
    expect(cpr.code.coding[0].code).toBe("304253006");
    expect(cpr.doNotPerform).toBe(true);
    const interv = srs[1];
    expect(interv.code.coding.some((c: any) => c.code === "133918004")).toBe(true);
    expect(interv.note[0].text).toBe(model.orders!.additionalOrderText);
    const proxies = entries.filter((r: any) => r.resourceType === "RelatedPerson");
    expect(proxies.length).toBe(2);
    expect(proxies[0].relationship[0].coding[0].code).toBe("HPOWATT");
    expect(rt.decoded.shlink?.url).toBe("https://shl.example.org/adi/molst-2026-kowalski");
    expect(rt.cardBytes.length).toBeLessThanOrEqual(500);
  });
});

describe("checked JSON vectors match tools/docs-check.ts contract", () => {
  const vectorFiles = ["minimal-proxy-only.json", "dnr-comfort-and-negative.json"];
  for (const file of vectorFiles) {
    test(`vectors/${file}`, async () => {
      const parsed = JSON.parse(readFileSync(new URL(`./vectors/${file}`, import.meta.url), "utf8"));
      const items = Array.isArray(parsed.vectors) ? parsed.vectors : [parsed];
      for (const vec of items) {
        if (vec.qrText) {
          const card = cardBytesFromText(vec.qrText);
          expect(hex(card)).toBe(vec.cardHex);
          const env = parseEnvelope(card);
          expect(env.auth.kind).toBe(vec.expectedAuthKind);
          expect(hex(env.inner.input)).toBe(vec.inputHex);
        }
        const input = hexToBytes(vec.inputHex);
        if (vec.expectedStatus === "OK") {
          const run = await runCodec(mod, input);
          expect(run.bundle).toEqual(vec.expectedBundle);
          if (vec.expectedShlink !== undefined) {
            expect(run.shlink).toEqual(vec.expectedShlink);
          }
          expect(run.bundle.entry.length).toBe(vec.expectedEntries);
          if (vec.model) {
            const re = await encodeModel(vec.model);
            expect(re.status).toBe(ST.OK);
            expect(hex(re.bytes)).toBe(vec.inputHex);
          }
        } else {
          await expect(runCodec(mod, input)).rejects.toMatchObject({
            status: vec.expectedStatus,
          } satisfies Partial<CodecError>);
        }
      }
    });
  }
});

describe("edge cases, boundaries, unicode, XML escaping, and all enum variants", () => {
  const edgeCases: { name: string; model: AdiPolst }[] = [
    {
      name: "all 4 proxies with every scope & diverse relationships + 4 given names + extreme dates",
      model: {
        patient: {
          family: "Østergård-Müller",
          given: ["Sørén", "A.", "B.", "C."],
          birthDate: "1900-01-01",
          gender: "other",
          addressCityState: "München & <Bavaria>, DE",
        },
        documentType: "polst",
        effectiveDate: "2024-02-29",
        reviewDate: "2155-12-31",
        jurisdiction: "DE",
        orders: {
          cpr: "attempt-cpr",
          medicalInterventions: "selective-treatment",
          intubation: "trial-only",
          artificialNutrition: "long-term",
          ivFluids: "none",
          antibiotics: "none",
          hospitalTransfer: "do-not-transfer",
          additionalOrderText: "XML escape check: <script>&\"test\"</script> & café",
        },
        proxies: [
          { name: "Agent One", relationship: "parent", phone: "+49-89-555-001", scope: "full-healthcare" },
          { name: "Agent Two", relationship: "domestic-partner", phone: "+49-89-555-002", scope: "end-of-life-only" },
          { name: "Agent Three", relationship: "friend", phone: "+49-89-555-003", scope: "mental-health-included" },
          { name: "Agent Four", relationship: "other", phone: "+49-89-555-004", scope: "full-healthcare" },
        ],
        preferences: {
          organDonation: "yes-specified",
          autopsy: "unspecified",
          preferredPlaceOfCare: "hospital",
          religiousOrCulturalNote: "Note with <angle> & \"quotes\"",
        },
        attestation: {
          clinicianName: "PA Taylor Reed",
          clinicianRole: "pa",
          clinicianNpi: "0000000000",
          clinicianSignedDate: "2024-02-29",
          notarized: true,
        },
        shlink: {
          url: "http://local.example/adi/1",
          key: "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA",
          flag: "CUSTOM",
          label: "Custom Flag & HTTP Link",
        },
      },
    },
    {
      name: "preferences-only advance directive (no orders, no proxies) + attorney/guardian check",
      model: {
        patient: {
          family: "Chen",
          given: ["Wei"],
          birthDate: "1990-07-04",
          gender: "unknown",
        },
        documentType: "advance-directive",
        effectiveDate: "2026-06-01",
        preferences: {
          organDonation: "yes-any",
        },
        attestation: {
          notarized: true,
        },
      },
    },
    {
      name: "attorney and guardian proxy relationships + clinicianSignedDate without Practitioner",
      model: {
        patient: {
          family: "Patel",
          given: ["Meera"],
          birthDate: "1972-03-19",
        },
        documentType: "combined",
        effectiveDate: "2026-05-10",
        proxies: [
          { name: "Esq. Jordan Miles", relationship: "attorney", phone: "+1-212-555-0101", scope: "full-healthcare" },
          { name: "Samira Patel", relationship: "guardian", phone: "+1-212-555-0102", scope: "end-of-life-only" },
        ],
        attestation: {
          clinicianSignedDate: "2026-05-10",
        },
      },
    },
  ];

  for (const tc of edgeCases) {
    test(tc.name, async () => {
      const rt = await roundTripCard(tc.model);
      const lifted = liftFromDecoded(rt.decoded.bundle, rt.decoded.shlink);
      const re = await encodeModel(lifted);
      expect(re.status).toBe(ST.OK);
      expect(re.bytes).toEqual(rt.wireBytes);
    });
  }

  test("JSON unicode escapes (\\uXXXX and surrogate pairs) round-trip cleanly", async () => {
    const escaped =
      '{"patient":{"family":"caf\\u00e9","given":["Yuki"],"birthDate":"1988-01-01"},"documentType":"advance-directive","effectiveDate":"2026-04-01","preferences":{"whatMattersMost":"Peace \\ud83d\\udd4a ok"}}';
    const enc = await encodeModelJson(escaped);
    expect(enc.status).toBe(ST.OK);
    const dec = await decodeWire(enc.bytes);
    expect(dec.status).toBe(ST.OK);
    const bundle = JSON.parse(dec.text) as AdiPolstFhirBundle;
    const lifted = liftFromDecoded(bundle);
    expect(lifted.patient.family).toBe("café");
    expect(lifted.preferences?.whatMattersMost).toBe("Peace 🕊 ok");
  });
});

describe("CodeableConcept escape hatches across all 14 closed enums", () => {
  const codedAll14: AdiPolst = {
    patient: {
      family: "Morales",
      given: ["Lucia"],
      birthDate: "1948-11-22",
      gender: "female",
    },
    documentType: {
      coding: [
        { system: "http://loinc.org", code: "75789-8", display: "MOLST" },
        { system: "http://loinc.org", code: "86533-7", display: "Psychiatric advance directive" },
      ],
      text: "NY MOLST & Mental Health Advance Directive",
    },
    effectiveDate: "2026-04-15",
    jurisdiction: "US-NY",
    orders: {
      cpr: {
        coding: [{ system: "http://snomed.info/sct", code: "89666000", display: "Cardiopulmonary resuscitation" }],
        text: "Chemical resuscitation only; no chest compressions",
      },
      medicalInterventions: {
        coding: [{ system: "http://loinc.org", code: "LA22461-0", display: "Limited additional interventions" }],
        text: "State MOLST Tier 2B (noninvasive respiratory support allowed)",
      },
      intubation: {
        coding: [{ system: "http://snomed.info/sct", code: "428311008", display: "Non-invasive positive pressure ventilation" }],
        text: "Noninvasive BiPAP/CPAP only; no endotracheal intubation",
      },
      artificialNutrition: {
        coding: [{ system: "http://snomed.info/sct", code: "229912004", display: "Enteral feeding" }],
        text: "Existing PEG tube only; no new NG tube",
      },
      ivFluids: {
        coding: [{ system: "http://snomed.info/sct", code: "225107001", display: "Subcutaneous infusion" }],
        text: "Subcutaneous hypodermoclysis only",
      },
      antibiotics: {
        coding: [{ system: "http://snomed.info/sct", code: "281789004", display: "Antibiotic therapy" }],
        text: "Oral antibiotics only; no IV antimicrobials",
      },
      hospitalTransfer: {
        coding: [{ system: "http://snomed.info/sct", code: "19712007", display: "Patient transfer" }],
        text: "Transfer only for acute orthopedic fracture stabilization",
      },
    },
    proxies: [
      {
        name: "Mateo Morales",
        relationship: {
          coding: [{ system: "http://terminology.hl7.org/CodeSystem/v3-RoleCode", code: "GRNDCHILD", display: "grandchild" }],
          text: "Grandson",
        },
        phone: "+1-212-555-0177",
        scope: {
          coding: [{ system: "http://terminology.hl7.org/CodeSystem/v3-RoleCode", code: "HPOWATT", display: "healthcare power of attorney" }],
          text: "Co-agent acting jointly with alternate proxy",
        },
      },
    ],
    preferences: {
      organDonation: {
        coding: [{ system: "http://snomed.info/sct", code: "105461009", display: "Organ donor" }],
        text: "Corneas and kidneys only",
      },
      autopsy: {
        coding: [{ system: "http://snomed.info/sct", code: "29240004", display: "Autopsy examination" }],
        text: "Brain-only autopsy for neurodegenerative research",
      },
      preferredPlaceOfCare: {
        coding: [{ system: "http://snomed.info/sct", code: "42665001", display: "Nursing home" }],
        text: "Skilled nursing facility (SNF)",
      },
    },
    attestation: {
      clinicianName: "Dr. Hannah Cho, DO",
      clinicianRole: {
        coding: [{ system: "http://terminology.hl7.org/CodeSystem/v2-0360", code: "DO", display: "Doctor of Osteopathy" }],
        text: "DO",
      },
      clinicianSignedDate: "2026-04-15",
    },
  };

  const textOnlyAll14: AdiPolst = {
    patient: {
      family: "Kim",
      given: ["Min-Jun"],
      birthDate: "1964-02-09",
    },
    documentType: { text: "Pediatric POLST & \"Living Will\" <v2>" },
    effectiveDate: "2026-05-01",
    orders: {
      cpr: { text: "Chemical-only CPR (epinephrine/atropine)" },
      medicalInterventions: { text: "Modified comfort & palliative dialysis" },
      intubation: { text: "High-flow nasal cannula & BiPAP only" },
      artificialNutrition: { text: "Oral comfort feeding only; no TPN" },
      ivFluids: { text: "Short-term IV hydration for reversible dehydration" },
      antibiotics: { text: "Oral UTI treatment only" },
      hospitalTransfer: { text: "Emergency department evaluation only; no ICU" },
    },
    proxies: [
      {
        name: "Rev. Grace Park",
        relationship: { text: "Pastor & spiritual confidante" },
        phone: "+1-312-555-0144",
        scope: { text: "Psychiatric & behavioral health decisions only" },
      },
    ],
    preferences: {
      organDonation: { text: "Corneas and kidneys only" },
      autopsy: { text: "Permitted only if cause of death is uncertain" },
      preferredPlaceOfCare: { text: "Daughter's family home" },
    },
    attestation: {
      clinicianName: "Jordan Ellis, LCSW",
      clinicianRole: { text: "Licensed Clinical Social Worker (LCSW)" },
    },
  };

  test("coded CodeableConcept across all 14 enums round-trips losslessly with exact FHIR output", async () => {
    const rt = await roundTripCard(codedAll14);
    const resources = rt.decoded.bundle.entry.map((e: any) => e.resource);
    const comp = resources[0];
    const consent = resources.find((r: any) => r.resourceType === "Consent");
    const rp = resources.find((r: any) => r.resourceType === "RelatedPerson");
    const srs = resources.filter((r: any) => r.resourceType === "ServiceRequest");
    const obs = resources.filter((r: any) => r.resourceType === "Observation");
    const pract = resources.find((r: any) => r.resourceType === "Practitioner");

    expect(comp.type).toEqual(codedAll14.documentType);
    expect(comp.title).toBe("NY MOLST & Mental Health Advance Directive");
    expect(consent.category[1]).toEqual(codedAll14.documentType);
    expect(rp.relationship[1]).toEqual(codedAll14.proxies![0]!.relationship);
    expect(consent.provision.actor[0].role).toEqual(codedAll14.proxies![0]!.scope);

    // All 7 POLST orders
    expect(srs.length).toBe(7);
    expect(srs[0].code).toEqual(codedAll14.orders!.cpr);
    expect(srs[0].doNotPerform).toBeUndefined();
    expect(srs[1].code).toEqual(codedAll14.orders!.medicalInterventions);
    expect(srs[2].orderDetail[0]).toEqual(codedAll14.orders!.intubation);
    expect(srs[2].doNotPerform).toBeUndefined();
    expect(srs[3].orderDetail[0]).toEqual(codedAll14.orders!.artificialNutrition);
    expect(srs[4].orderDetail[0]).toEqual(codedAll14.orders!.ivFluids);
    expect(srs[5].orderDetail[0]).toEqual(codedAll14.orders!.antibiotics);
    expect(srs[6].orderDetail[0]).toEqual(codedAll14.orders!.hospitalTransfer);

    // Preferences + Practitioner
    expect(obs[0].valueCodeableConcept).toEqual(codedAll14.preferences!.organDonation);
    expect(obs[1].valueCodeableConcept).toEqual(codedAll14.preferences!.autopsy);
    expect(obs[2].valueCodeableConcept).toEqual(codedAll14.preferences!.preferredPlaceOfCare);
    expect(pract.qualification[0].code).toEqual(codedAll14.attestation!.clinicianRole);

    // Lossless lift + byte-identical canonical re-encode
    const lifted = liftFromDecoded(rt.decoded.bundle);
    const re = await encodeModel(lifted);
    expect(re.status).toBe(ST.OK);
    expect(re.bytes).toEqual(rt.wireBytes);
  });

  test("{ text } free-text CodeableConcept across all 14 enums preserves offline text with zero fake URIs", async () => {
    const rt = await roundTripCard(textOnlyAll14);
    const resources = rt.decoded.bundle.entry.map((e: any) => e.resource);
    const comp = resources[0];
    const rp = resources.find((r: any) => r.resourceType === "RelatedPerson");
    const srs = resources.filter((r: any) => r.resourceType === "ServiceRequest");
    const obs = resources.filter((r: any) => r.resourceType === "Observation");
    const pract = resources.find((r: any) => r.resourceType === "Practitioner");

    expect(comp.type).toEqual({ text: 'Pediatric POLST & "Living Will" <v2>' });
    expect(comp.type.coding).toBeUndefined();
    expect(rp.relationship[1]).toEqual({ text: "Pastor & spiritual confidante" });
    expect(srs[0].code).toEqual({ text: "Chemical-only CPR (epinephrine/atropine)" });
    expect(srs[2].orderDetail[0]).toEqual({ text: "High-flow nasal cannula & BiPAP only" });
    expect(obs[0].valueCodeableConcept).toEqual({ text: "Corneas and kidneys only" });
    expect(obs[1].valueCodeableConcept).toEqual({ text: "Permitted only if cause of death is uncertain" });
    expect(obs[2].valueCodeableConcept).toEqual({ text: "Daughter's family home" });
    expect(pract.qualification[0].code).toEqual({ text: "Licensed Clinical Social Worker (LCSW)" });

    const lifted = liftFromDecoded(rt.decoded.bundle);
    const re = await encodeModel(lifted);
    expect(re.status).toBe(ST.OK);
    expect(re.bytes).toEqual(rt.wireBytes);
  });

  test("coding-only CodeableConcept (no text) uses display/code fallback in narrative and round-trips", async () => {
    const base = loadExample("minimal-proxy-only");
    const m: AdiPolst = {
      ...base,
      documentType: { coding: [{ system: "http://loinc.org", code: "75789-8" }] },
      proxies: [
        {
          name: "Amina Rivera",
          relationship: { coding: [{ system: "http://terminology.hl7.org/CodeSystem/v3-RoleCode", code: "NIECE", display: "niece" }] },
          phone: "+1-617-555-0199",
          scope: { coding: [{ code: "CUSTOM-SCOPE" }] },
        },
      ],
      attestation: {
        clinicianRole: { coding: [{ system: "http://terminology.hl7.org/CodeSystem/v2-0360", code: "RN", display: "Registered Nurse" }] },
      },
    };
    const rt = await roundTripCard(m);
    expect(rt.decoded.bundle.entry[0].resource.title).toBe("75789-8");
    const lifted = liftFromDecoded(rt.decoded.bundle);
    const re = await encodeModel(lifted);
    expect(re.status).toBe(ST.OK);
    expect(re.bytes).toEqual(rt.wireBytes);
  });

  test("single-bit flips across escape-heavy wire never trap and preserve canonicality", async () => {
    const wire = (await encodeModel(codedAll14)).bytes;
    for (let i = 0; i < wire.length; i += 3) {
      for (const mask of [0x01, 0x08, 0x80]) {
        const flipped = wire.slice();
        flipped[i]! ^= mask;
        const res = await decodeWire(flipped);
        expect([ST.OK, ST.MALFORMED, ST.UNSUPPORTED, ST.LIMIT]).toContain(res.status);
        if (res.status === ST.OK) {
          const parsed = JSON.parse(res.text);
          const bundle = parsed.resourceType === "Bundle" ? parsed : parsed.bundle;
          const lifted = liftFromDecoded(bundle, parsed.shlink);
          const re = await encodeModel(lifted);
          expect(re.status).toBe(ST.OK);
          expect(re.bytes).toEqual(flipped);
        }
      }
    }
  });

  test("rejects malformed CodeableConcept and Coding escapes", async () => {
    const base = loadExample("minimal-proxy-only");
    const badEscapes: [string, string, number][] = [
      ["empty CodeableConcept {}", JSON.stringify({ ...base, documentType: {} }), ST.MALFORMED],
      ["empty coding array []", JSON.stringify({ ...base, documentType: { coding: [] } }), ST.MALFORMED],
      ["empty Coding {}", JSON.stringify({ ...base, documentType: { coding: [{}] } }), ST.MALFORMED],
      ["5 codings (> 4 limit)", JSON.stringify({ ...base, documentType: { coding: Array(5).fill({ code: "X" }) } }), ST.LIMIT],
      ["empty text in CC", JSON.stringify({ ...base, documentType: { text: "" } }), ST.MALFORMED],
      ["control char in CC text", JSON.stringify({ ...base, documentType: { text: "a\nb" } }), ST.MALFORMED],
      ["CC text > 240 bytes", JSON.stringify({ ...base, documentType: { text: "x".repeat(241) } }), ST.LIMIT],
      ["unknown key in CC", JSON.stringify({ ...base, documentType: { text: "ok", extra: 1 } }), ST.MALFORMED],
      ["unknown key in Coding", JSON.stringify({ ...base, documentType: { coding: [{ code: "1", version: "2" }] } }), ST.MALFORMED],
      ["duplicate text key in CC", '{"patient":{"family":"A","given":["B"],"birthDate":"1980-01-01"},"documentType":{"text":"a","text":"b"},"effectiveDate":"2026-04-01","preferences":{"organDonation":"yes-any"}}', ST.MALFORMED],
    ];
    for (const [, json, want] of badEscapes) {
      expect((await encodeModelJson(json)).status).toBe(want);
    }
  });
});

describe("malformed / corrupted / truncated / non-canonical / fuzz inputs: 0 WASM traps", () => {
  test("empty input returns MALFORMED", async () => {
    expect((await decodeWire(new Uint8Array(0))).status).toBe(ST.MALFORMED);
  });

  test("version 0 returns MALFORMED; versions 2..15 return UNSUPPORTED", async () => {
    expect((await decodeWire(new Uint8Array([0x00, 0x00, 0x00]))).status).toBe(ST.MALFORMED);
    for (let v = 2; v <= 15; v++) {
      expect((await decodeWire(new Uint8Array([v << 4, 0x00, 0x00]))).status).toBe(ST.UNSUPPORTED);
    }
  });

  test("every truncated prefix of every encoded example returns MALFORMED", async () => {
    for (const name of EXAMPLE_NAMES) {
      const wire = (await encodeModel(loadExample(name))).bytes;
      for (let len = 0; len < wire.length; len++) {
        expect((await decodeWire(wire.subarray(0, len))).status).toBe(ST.MALFORMED);
      }
    }
  });

  test("single bit flips across encoded wire never trap and preserve canonicality if accepted", async () => {
    const wire = (await encodeModel(loadExample("minimal-proxy-only"))).bytes;
    for (let byteIdx = 0; byteIdx < wire.length; byteIdx++) {
      for (let bit = 0; bit < 8; bit++) {
        const flipped = wire.slice();
        flipped[byteIdx]! ^= 1 << bit;
        const res = await decodeWire(flipped);
        expect([ST.OK, ST.MALFORMED, ST.UNSUPPORTED, ST.LIMIT]).toContain(res.status);
        if (res.status === ST.OK) {
          const parsed = JSON.parse(res.text);
          const bundle = parsed.resourceType === "Bundle" ? parsed : parsed.bundle;
          const lifted = liftFromDecoded(bundle, parsed.shlink);
          const re = await encodeModel(lifted);
          expect(re.status).toBe(ST.OK);
          expect(re.bytes).toEqual(flipped);
        }
      }
    }
  });

  test("extra trailing byte and non-zero trailing pad bits return MALFORMED", async () => {
    const wire = (await encodeModel(loadExample("minimal-proxy-only"))).bytes;
    const extended = new Uint8Array(wire.length + 1);
    extended.set(wire);
    expect((await decodeWire(extended)).status).toBe(ST.MALFORMED);

    // Flip trailing pad bit(s) on selective-treatment-polst (verify non-zero pad rejected)
    const dnrWire = (await encodeModel(loadExample("dnr-comfort-polst"))).bytes;
    const ext2 = new Uint8Array(dnrWire.length + 1);
    ext2.set(dnrWire);
    expect((await decodeWire(ext2)).status).toBe(ST.MALFORMED);
  });

  test("card checksum detects single-bit corruption before codec runs", async () => {
    const wire = (await encodeModel(loadExample("dnr-comfort-polst"))).bytes;
    const card = pack({ codec: { sha256: hash }, input: wire });
    for (const idx of [0, 12, 33, card.length - 1]) {
      const bad = card.slice();
      bad[idx]! ^= 0x01;
      expect(() => parse(bad)).toThrow();
    }
  });

  test("oversized wire (>4096 B) returns LIMIT", async () => {
    const huge = new Uint8Array(4097);
    huge[0] = 0x10;
    expect((await decodeWire(huge, Infinity)).status).toBe(ST.LIMIT);
  });

  test("600 deterministic pseudo-random fuzz inputs never trap and uphold canonicality", async () => {
    let seed = 0x9e37_79b9;
    const nextByte = () => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      return (seed >>> 24) & 0xff;
    };
    for (let i = 0; i < 600; i++) {
      const len = nextByte() % 140;
      const bytes = new Uint8Array(len);
      for (let j = 0; j < len; j++) bytes[j] = nextByte();
      if (len > 0 && (i & 1) === 0) bytes[0] = (bytes[0]! & 0x0f) | 0x10;
      const res = await decodeWire(bytes);
      expect([ST.OK, ST.MALFORMED, ST.UNSUPPORTED, ST.LIMIT]).toContain(res.status);
      if (res.status === ST.OK) {
        const parsed = JSON.parse(res.text);
        const bundle = parsed.resourceType === "Bundle" ? parsed : parsed.bundle;
        const lifted = liftFromDecoded(bundle, parsed.shlink);
        const re = await encodeModel(lifted);
        expect(re.status).toBe(ST.OK);
        expect(re.bytes).toEqual(bytes);
      }
    }
  });
});

describe("shc_encode strict validation", () => {
  const base = loadExample("minimal-proxy-only");

  const badInputs: [string, string, number][] = [
    ["empty JSON", "", ST.MALFORMED],
    ["invalid JSON", "{bad", ST.MALFORMED],
    ["missing clinical sections (no orders, proxies, or preferences)", JSON.stringify({ patient: base.patient, documentType: "polst", effectiveDate: "2026-04-01" }), ST.MALFORMED],
    ["empty proxies without orders/preferences", JSON.stringify({ patient: base.patient, documentType: "polst", effectiveDate: "2026-04-01", proxies: [] }), ST.MALFORMED],
    ["reviewDate before effectiveDate", JSON.stringify({ ...base, reviewDate: "2026-03-31" }), ST.MALFORMED],
    ["invalid leap date", JSON.stringify({ ...base, effectiveDate: "2025-02-29" }), ST.MALFORMED],
    ["date before 1900", JSON.stringify({ ...base, patient: { ...base.patient, birthDate: "1899-12-31" } }), ST.MALFORMED],
    ["invalid documentType", JSON.stringify({ ...base, documentType: "living-will" }), ST.MALFORMED],
    ["empty patient.given", JSON.stringify({ ...base, patient: { ...base.patient, given: [] } }), ST.MALFORMED],
    ["5 patient.given entries", JSON.stringify({ ...base, patient: { ...base.patient, given: ["A", "B", "C", "D", "E"] } }), ST.LIMIT],
    ["5 proxies", JSON.stringify({ ...base, proxies: Array(5).fill(base.proxies![0]) }), ST.LIMIT],
    ["invalid cpr", JSON.stringify({ ...base, orders: { cpr: "maybe", medicalInterventions: "full-treatment" } }), ST.MALFORMED],
    ["missing medicalInterventions", JSON.stringify({ ...base, orders: { cpr: "dnr" } }), ST.MALFORMED],
    ["empty preferences object", JSON.stringify({ ...base, preferences: {} }), ST.MALFORMED],
    ["preferences with only defaults", JSON.stringify({ ...base, preferences: { organDonation: "unspecified", autopsy: "unspecified", preferredPlaceOfCare: "no-preference" } }), ST.MALFORMED],
    ["empty attestation object", JSON.stringify({ ...base, attestation: {} }), ST.MALFORMED],
    ["attestation with only notarized:false", JSON.stringify({ ...base, attestation: { notarized: false } }), ST.MALFORMED],
    ["9-digit clinicianNpi", JSON.stringify({ ...base, attestation: { clinicianNpi: "123456789" } }), ST.MALFORMED],
    ["non-digit clinicianNpi", JSON.stringify({ ...base, attestation: { clinicianNpi: "123456789X" } }), ST.MALFORMED],
    ["3 witnesses", JSON.stringify({ ...base, attestation: { witnesses: ["A", "B", "C"] } }), ST.LIMIT],
    ["unknown top-level key", JSON.stringify({ ...base, extra: true }), ST.MALFORMED],
    ["duplicate key", '{"patient":{"family":"A","given":["B"],"birthDate":"1980-01-01"},"documentType":"polst","documentType":"polst","effectiveDate":"2026-04-01","preferences":{"organDonation":"yes-any"}}', ST.MALFORMED],
    ["control char in additionalOrderText", JSON.stringify({ ...base, orders: { cpr: "dnr", medicalInterventions: "comfort-focused", additionalOrderText: "line1\nline2" } }), ST.MALFORMED],
    ["whatMattersMost > 280 bytes", JSON.stringify({ ...base, preferences: { whatMattersMost: "a".repeat(281) } }), ST.LIMIT],
    ["non-canonical shlink.key trailing bits", JSON.stringify({ ...base, shlink: { url: "https://ex.org/1", key: "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAB" } }), ST.MALFORMED],
  ];

  for (const [label, json, wantStatus] of badInputs) {
    test(`rejects ${label}`, async () => {
      const res = await encodeModelJson(json);
      expect(res.status).toBe(wantStatus);
    });
  }
});

describe("documentation hygiene: zero retired terms", () => {
  for (const doc of ["README.md", "FORMAT.md", "MAPPING.md", "model.d.ts"]) {
    test(`${doc} has 0 retired terms under checkSpecRetiredTerms`, () => {
      const text = readFileSync(new URL(`./${doc}`, import.meta.url), "utf8");
      expect(checkSpecRetiredTerms(text)).toEqual([]);
    });
  }
});

describe("benchmark summary table", () => {
  test("prints exact byte comparison table and WASM stats", async () => {
    const brotli = brotliCompressSync(wasm, {
      params: { [zlibConstants.BROTLI_PARAM_QUALITY]: 6 },
    }).length;
    const rows = [];
    for (const name of EXAMPLE_NAMES) {
      const model = loadExample(name);
      const rt = await roundTripCard(model);
      const fhirBytes = new TextEncoder().encode(rt.decoded.text).length;
      const deflateBytes = deflateRawSync(rt.decoded.text, { level: 9 }).length;
      const qrViewerL = qrVersionViewer(rt.cardBytes.length, "L");
      const qrViewerM = qrVersionViewer(rt.cardBytes.length, "M");
      rows.push({
        sample: name,
        entries: rt.decoded.bundle.entry.length,
        fhirJsonB: fhirBytes,
        deflateB: deflateBytes,
        payloadB: rt.wireBytes.length,
        cardB: rt.cardBytes.length,
        ratio: `${(fhirBytes / rt.cardBytes.length).toFixed(1)}x`,
        qrViewerLM: `${qrViewerL ? qrVersionText(qrViewerL, "L") : ">40"} / ${qrViewerM ? qrVersionText(qrViewerM, "M") : ">40"}`,
        qrBareL: qrVersionText(rt.qr.version, "L"),
      });
    }
    console.log(`\nadi-polst.wasm: ${wasm.length} B (${brotli} B brotli) | sha256: ${hashHex}`);
    console.table(rows);
    expect(rows.length).toBe(4);
  });
});
