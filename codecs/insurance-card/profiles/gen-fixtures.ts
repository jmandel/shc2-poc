#!/usr/bin/env bun
/**
 * Generates the 4 showcase examples (`examples/*.json`) and the positive/negative FHIR R4 Bundle
 * test fixtures (`profiles/fixtures/{positive,negative}/*.json`) for `insurance-card`.
 *
 * Run with: `bun codecs/insurance-card/profiles/gen-fixtures.ts`
 */
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { callCodecExport } from "../../../src/host.ts";
import {
  buildInsuranceCardContents,
  C4DIC_PATIENT_PROFILE,
  SHC2_BUNDLE_PROFILE,
  SHC2_PATIENT_PROFILE,
  type CardSpec,
} from "../test-helpers.ts";

const HERE = dirname(fileURLToPath(import.meta.url));
const CODEC_DIR = dirname(HERE);
const EXAMPLES_DIR = join(CODEC_DIR, "examples");
const POS_DIR = join(HERE, "fixtures", "positive");
const NEG_DIR = join(HERE, "fixtures", "negative");

const wasmBytes = new Uint8Array(readFileSync(join(CODEC_DIR, "insurance-card.wasm")));
const wasmMod = await WebAssembly.compile(wasmBytes);

function writeJson(path: string, value: unknown): void {
  writeFileSync(path, `${JSON.stringify(value, null, 2)}\n`);
}

function clone<T>(v: T): T {
  return structuredClone(v);
}

export const SHOWCASE_SPECS: Record<string, CardSpec> = {
  "family-ppo-full": {
    member: {
      family: "Rivera",
      given: ["Sofia", "Elena"],
      birthDate: "1991-08-19",
      gender: "female",
      memberId: "BPK-90218442-02",
      subscriberId: "BPK-90218442-01",
      relationship: "spouse",
      subscriberName: "Carlos Rivera",
    },
    payerName: "BluePeak Health Plans",
    payerId: "60054",
    planName: "BluePeak Choice PPO 1500",
    planType: "ppo",
    groupNumber: "GRP-884120",
    groupName: "Northwind Robotics Inc.",
    effectiveStart: "2026-01-01",
    effectiveEnd: "2026-12-31",
    status: "active",
    pharmacy: {
      rxBin: "610014",
      rxPcn: "ADV",
      rxGroup: "RX884120",
      rxId: "RXM90218442",
      pbmName: "OptumRx",
    },
    contacts: {
      memberServicesPhone: "1-800-555-0140",
      providerServicesPhone: "1-800-555-0141",
      pharmacyHelpPhone: "1-800-555-0142",
      behavioralHealthPhone: "1-800-555-0143",
      nurseLinePhone: "1-800-555-0144",
      claimsAddress: "PO Box 981106, El Paso, TX 79998-1106",
      payerWebsite: "https://members.bluepeak.example.org",
    },
    costSharing: [
      { benefit: "pcp", network: "in-network", kind: "copay", value: 25 },
      { benefit: "specialist", network: "in-network", kind: "copay", value: 50 },
      { benefit: "urgent-care", network: "in-network", kind: "copay", value: 60 },
      {
        benefit: "er",
        network: "in-network",
        kind: "copay",
        value: 250,
        note: "Waived if admitted",
      },
      {
        benefit: "inpatient",
        network: "in-network",
        kind: "deductible-then-coinsurance",
        value: 20,
      },
      { benefit: "generic-rx", network: "in-network", kind: "copay", value: 10 },
      { benefit: "preferred-rx", network: "in-network", kind: "copay", value: 35 },
      {
        benefit: "specialty-rx",
        network: "in-network",
        kind: "coinsurance",
        value: 25,
        note: "Max $250/fill",
      },
      { benefit: "preventive", network: "in-network", kind: "no-charge", value: 0 },
      { benefit: "mental-health", network: "in-network", kind: "copay", value: 25 },
      { benefit: "deductible-ind", network: "in-network", kind: "amount", value: 1500 },
      { benefit: "deductible-ind", network: "out-of-network", kind: "amount", value: 3000 },
      { benefit: "deductible-fam", network: "in-network", kind: "amount", value: 3000 },
      { benefit: "oop-max-ind", network: "in-network", kind: "amount", value: 5000 },
      { benefit: "oop-max-fam", network: "in-network", kind: "amount", value: 10000 },
    ],
    cardNote: "Prior authorization required for non-emergency inpatient admissions.",
    shlink: {
      url: "https://sbc.bluepeak.example.org/shl/ppo-2026-884120",
      key: "k7vM2pQ9rT4xW8yZ1aB3cD5eF6gH7iJ8kL9mN0oP1qQ",
      exp: 1798761599,
      flag: "L",
      label: "2026 Summary of Benefits & Coverage (SBC)",
    },
  },

  "hdhp-hsa-individual": {
    member: {
      family: "Okafor",
      given: ["Devon"],
      birthDate: "1986-03-27",
      gender: "male",
      memberId: "CSH-44109822",
      subscriberId: "CSH-44109822",
      relationship: "self",
    },
    payerName: "Cascadia Select Health",
    payerId: "79413",
    planName: "Cascadia HSA Saver HDHP 3300",
    planType: "hdhp",
    groupNumber: "HSA-30914",
    groupName: "Cascade BioLabs LLC",
    effectiveStart: "2026-01-01",
    effectiveEnd: "2026-12-31",
    status: "active",
    pharmacy: {
      rxBin: "003858",
      rxPcn: "A4",
      rxGroup: "RXHSA309",
      pbmName: "Express Scripts",
    },
    contacts: {
      memberServicesPhone: "1-888-555-0190",
      pharmacyHelpPhone: "1-888-555-0191",
      payerWebsite: "https://hsa.cascadiaselect.example.org",
    },
    costSharing: [
      { benefit: "pcp", network: "in-network", kind: "deductible-then-coinsurance", value: 20 },
      {
        benefit: "specialist",
        network: "in-network",
        kind: "deductible-then-coinsurance",
        value: 20,
      },
      { benefit: "er", network: "in-network", kind: "deductible-then-coinsurance", value: 20 },
      {
        benefit: "generic-rx",
        network: "in-network",
        kind: "deductible-then-coinsurance",
        value: 15,
      },
      {
        benefit: "preventive",
        network: "in-network",
        kind: "no-charge",
        value: 0,
        note: "Deductible waived for ACA preventive services",
      },
      { benefit: "deductible-ind", network: "in-network", kind: "amount", value: 3300 },
      { benefit: "deductible-ind", network: "out-of-network", kind: "amount", value: 6600 },
      { benefit: "oop-max-ind", network: "in-network", kind: "amount", value: 6500 },
    ],
    cardNote: "IRS HSA-qualified high-deductible health plan.",
  },

  "medicare-advantage-hmo": {
    member: {
      family: "Kowalski",
      given: ["Arthur", "J."],
      birthDate: "1954-11-04",
      gender: "male",
      memberId: "H5521-084-771209",
      subscriberId: "H5521-084-771209",
      relationship: "self",
    },
    payerName: "Heartland Senior Care",
    payerId: "H5521",
    planName: "Heartland Gold Plus HMO (Part C + D)",
    planType: "medicare-advantage",
    groupNumber: "MA-2026-084",
    effectiveStart: "2026-01-01",
    effectiveEnd: "2026-12-31",
    status: "active",
    pharmacy: {
      rxBin: "610591",
      rxPcn: "MEDDADV",
      rxGroup: "RXH5521",
      pbmName: "CVS Caremark",
    },
    contacts: {
      memberServicesPhone: "1-800-555-0170",
      nurseLinePhone: "1-800-555-0171",
      claimsAddress: "PO Box 42010, Des Moines, IA 50306",
    },
    costSharing: [
      { benefit: "pcp", network: "in-network", kind: "no-charge", value: 0 },
      { benefit: "specialist", network: "in-network", kind: "copay", value: 30 },
      { benefit: "urgent-care", network: "in-network", kind: "copay", value: 35 },
      { benefit: "er", network: "in-network", kind: "copay", value: 95 },
      { benefit: "generic-rx", network: "in-network", kind: "no-charge", value: 0 },
      { benefit: "preferred-rx", network: "in-network", kind: "copay", value: 42 },
      { benefit: "oop-max-ind", network: "in-network", kind: "amount", value: 3900 },
    ],
    pcpName: "Dr. Hannah Lin, MD",
    pcpPhone: "1-515-555-0128",
    cardNote: "PCP referral required for non-emergency specialist visits.",
  },

  "minimal-pharmacy-card": {
    member: {
      family: "Tanaka",
      given: ["Kenji"],
      birthDate: "1995-05-15",
      memberId: "PRN-772104",
      subscriberId: "PRN-772104",
      relationship: "self",
    },
    payerName: "Pacific Rim Health",
    planName: "Pacific EPO Basic",
    planType: "epo",
    groupNumber: "G-10492",
    effectiveStart: "2026-01-01",
    status: "active",
    pharmacy: {
      rxBin: "015581",
      rxPcn: "PRX01",
      rxGroup: "GRP10492",
    },
  },
};

async function main(): Promise<void> {
  mkdirSync(EXAMPLES_DIR, { recursive: true });
  rmSync(POS_DIR, { recursive: true, force: true });
  rmSync(NEG_DIR, { recursive: true, force: true });
  mkdirSync(POS_DIR, { recursive: true });
  mkdirSync(NEG_DIR, { recursive: true });

  // 1. Write & verify all 4 showcase examples
  for (const [name, spec] of Object.entries(SHOWCASE_SPECS)) {
    const contents = buildInsuranceCardContents(spec);
    const enc = await callCodecExport(wasmMod, "shc_encode", JSON.stringify(contents));
    if (enc.status !== 0) {
      throw new Error(`Showcase ${name} failed shc_encode: ${enc.text}`);
    }
    const dec = await callCodecExport(wasmMod, "shc_decode", enc.bytes);
    if (dec.status !== 0) {
      throw new Error(`Showcase ${name} failed shc_decode: ${dec.text}`);
    }
    const decoded = JSON.parse(dec.text);
    const enc2 = await callCodecExport(wasmMod, "shc_encode", dec.text);
    if (enc2.status !== 0 || Buffer.compare(enc.bytes, enc2.bytes) !== 0) {
      throw new Error(`Showcase ${name} failed bit-for-bit idempotence`);
    }
    writeJson(join(EXAMPLES_DIR, `${name}.json`), decoded);
    console.log(`example ${name}.json -> ${enc.bytes.length} B wire`);
  }

  // 2. Positive Fixture 1: Comprehensive resource:N (all 6 resource profiles: Patient, Organization, Coverage, RelatedPerson, Practitioner, InsurancePlan)
  const comprehensiveSpec: CardSpec = {
    ...SHOWCASE_SPECS["family-ppo-full"]!,
    bundleIdentifier: {
      system: "urn:ietf:rfc:3986",
      value: "urn:uuid:6b2a9b10-5c11-4d89-9a0b-3e4a1f8c2d01",
    },
    bundleTimestamp: "2026-01-15T14:30:00Z",
    lastUpdated: "2026-01-15T14:30:00Z",
    memberIdSystem: "urn:oid:2.16.840.1.113883.3.9999.1",
    pcpName: "Dr. Marcus Patel, MD",
    pcpPhone: "1-512-555-0199",
    shlink: undefined,
  };
  const posComprehensive = buildInsuranceCardContents(comprehensiveSpec).bundle;
  writeJson(join(POS_DIR, "pos-comprehensive-resource-n.json"), posComprehensive);

  // 3. Positive Fixture 2: Minimal urn:uuid: references (3 resources, reordered entries)
  const minRaw = buildInsuranceCardContents(SHOWCASE_SPECS["minimal-pharmacy-card"]!).bundle;
  const uPat = "urn:uuid:11111111-2222-4333-8444-555555555551";
  const uOrg = "urn:uuid:11111111-2222-4333-8444-555555555552";
  const uCov = "urn:uuid:11111111-2222-4333-8444-555555555553";
  const posMinimalUuid = clone(minRaw);
  posMinimalUuid.entry[0]!.fullUrl = uPat;
  posMinimalUuid.entry[0]!.resource.id = "pat-min";
  posMinimalUuid.entry[1]!.fullUrl = uOrg;
  posMinimalUuid.entry[1]!.resource.id = "org-min";
  posMinimalUuid.entry[2]!.fullUrl = uCov;
  posMinimalUuid.entry[2]!.resource.id = "cov-min";
  const covMin = posMinimalUuid.entry[2]!.resource as any;
  covMin.identifier[0].assigner.reference = uOrg;
  covMin.subscriber.reference = uPat;
  covMin.beneficiary.reference = uPat;
  covMin.payor[0].reference = uOrg;
  // Reverse entry order to prove order-independent resolution
  posMinimalUuid.entry = [posMinimalUuid.entry[2]!, posMinimalUuid.entry[1]!, posMinimalUuid.entry[0]!];
  writeJson(join(POS_DIR, "pos-minimal-uuid.json"), posMinimalUuid);

  // 4. Positive Fixture 3: Medicare Advantage with PCP + exact decimal cents copay
  const posMedicareSpec: CardSpec = {
    ...SHOWCASE_SPECS["medicare-advantage-hmo"]!,
    costSharing: [
      { benefit: "pcp", network: "in-network", kind: "no-charge", value: 0 },
      { benefit: "specialist", network: "in-network", kind: "copay", value: 32.5 },
      { benefit: "oop-max-ind", network: "in-network", kind: "amount", value: 3900 },
    ],
  };
  const posMedicare = buildInsuranceCardContents(posMedicareSpec).bundle;
  writeJson(join(POS_DIR, "pos-medicare-pcp-cents.json"), posMedicare);

  // 4b. Positive Fixture 4: Optional rxgroup (rxbin + rxpcn only), pharmacy deductibles/OOP-max
  // (FamRxInDed, FamRxOutMax, rx via custom escape), and free-text C4DIC-BeneficiaryCostString-extension
  const posRxTextSpec: CardSpec = {
    ...SHOWCASE_SPECS["minimal-pharmacy-card"]!,
    pharmacy: {
      rxBin: "100045",
      rxPcn: "1234000",
    },
    costSharing: [
      { benefit: "pcp", network: "in-network", kind: "text", value: 0, note: "N/A" },
      { benefit: "deductible-fam", network: "in-network", kind: "amount", value: 8000 },
      {
        benefit: {
          coding: [
            {
              system: "http://hl7.org/fhir/us/insurance-card/CodeSystem/C4DICExtendedCopayTypeCS",
              code: "FamRxInDed",
              display: "Family Pharmacy In Network Deductible",
            },
          ],
        },
        network: "in-network",
        kind: "amount",
        value: 1500,
      },
      {
        benefit: {
          coding: [
            {
              system: "http://hl7.org/fhir/us/insurance-card/CodeSystem/C4DICExtendedCopayTypeCS",
              code: "FamRxOutMax",
              display: "Family Pharmacy Out of Network Out of Pocket Maximum",
            },
          ],
        },
        network: "out-of-network",
        kind: "amount",
        value: 3000,
      },
      {
        benefit: {
          coding: [
            {
              system: "http://hl7.org/fhir/us/insurance-card/CodeSystem/C4DICExtendedCopayTypeCS",
              code: "rx",
              display: "Prescription",
            },
          ],
        },
        network: "in-network",
        kind: "text",
        value: 0,
        note: "DED THEN $10/$40/$70/25%",
      },
    ],
  };
  const posRxText = buildInsuranceCardContents(posRxTextSpec).bundle;
  writeJson(join(POS_DIR, "pos-rx-no-group-and-text-cost.json"), posRxText);

  // 5. Negative Fixtures (10 targeted mutations)
  const negBase = clone(posComprehensive);

  // neg-01: Two Patient entries
  {
    const b = clone(posMinimalUuid);
    b.entry.push({
      fullUrl: "urn:uuid:11111111-2222-4333-8444-555555555599",
      resource: {
        resourceType: "Patient",
        id: "pat-2",
        meta: {
          lastUpdated: "2026-01-01T00:00:00Z",
          profile: [SHC2_PATIENT_PROFILE, C4DIC_PATIENT_PROFILE],
        },
        identifier: [
          {
            type: {
              coding: [
                {
                  system: "http://terminology.hl7.org/CodeSystem/v2-0203",
                  code: "MB",
                  display: "Member Number",
                },
              ],
            },
            value: "EXTRA-002",
          },
        ],
        name: [{ family: "Extra", given: ["Second"] }],
        birthDate: "1990-01-01",
      },
    });
    writeJson(join(NEG_DIR, "neg-01-two-patients.json"), b);
  }

  // neg-02: entered-in-error Coverage.status
  {
    const b = clone(posMinimalUuid);
    const cov = b.entry.find((e) => e.resource.resourceType === "Coverage")!.resource as any;
    cov.status = "entered-in-error";
    writeJson(join(NEG_DIR, "neg-02-coverage-entered-in-error.json"), b);
  }

  // neg-03: Patient.telecom (unsupported closed field)
  {
    const b = clone(posMinimalUuid);
    const pat = b.entry.find((e) => e.resource.resourceType === "Patient")!.resource as any;
    pat.telecom = [{ system: "phone", value: "555-0100" }];
    writeJson(join(NEG_DIR, "neg-03-patient-telecom.json"), b);
  }

  // neg-04: Contained resource
  {
    const b = clone(posMinimalUuid);
    const cov = b.entry.find((e) => e.resource.resourceType === "Coverage")!.resource as any;
    cov.contained = [{ resourceType: "Organization", id: "c1", active: true, name: "Hidden" }];
    writeJson(join(NEG_DIR, "neg-04-contained-resource.json"), b);
  }

  // neg-05: Unsupported Observation entry resource
  {
    const b = clone(posMinimalUuid);
    b.entry.push({
      fullUrl: "urn:uuid:11111111-2222-4333-8444-555555555588",
      resource: {
        resourceType: "Observation",
        id: "obs-1",
        status: "final",
        code: { text: "Unexpected observation" },
      } as any,
    });
    writeJson(join(NEG_DIR, "neg-05-unsupported-entry-resource.json"), b);
  }

  // neg-06: Primitive extension (_birthDate)
  {
    const b = clone(posMinimalUuid);
    const pat = b.entry.find((e) => e.resource.resourceType === "Patient")!.resource as any;
    pat._birthDate = {
      extension: [
        {
          url: "http://hl7.org/fhir/StructureDefinition/data-absent-reason",
          valueCode: "masked",
        },
      ],
    };
    writeJson(join(NEG_DIR, "neg-06-primitive-extension.json"), b);
  }

  // neg-07: Dangling reference (Coverage.payor -> non-existent resource:99)
  {
    const b = clone(posMinimalUuid);
    const cov = b.entry.find((e) => e.resource.resourceType === "Coverage")!.resource as any;
    cov.payor = [{ reference: "resource:99" }];
    writeJson(join(NEG_DIR, "neg-07-dangling-reference.json"), b);
  }

  // neg-08: Unauthorized custom extension on Coverage
  {
    const b = clone(posMinimalUuid);
    const cov = b.entry.find((e) => e.resource.resourceType === "Coverage")!.resource as any;
    cov.extension = [
      {
        url: "https://lab.smarthealth.cards/StructureDefinition/insurance-pbm-name",
        valueString: "Unauthorized Custom Ext",
      },
    ];
    writeJson(join(NEG_DIR, "neg-08-unauthorized-extension.json"), b);
  }

  // neg-09: Missing InsurancePlan when Coverage.costToBeneficiary is present
  {
    const b = clone(negBase);
    b.entry = b.entry.filter((e) => e.resource.resourceType !== "InsurancePlan");
    writeJson(join(NEG_DIR, "neg-09-cost-without-plan.json"), b);
  }

  // neg-10: Missing required C4DIC meta.lastUpdated on Coverage
  {
    const b = clone(posMinimalUuid);
    const cov = b.entry.find((e) => e.resource.resourceType === "Coverage")!.resource as any;
    delete cov.meta.lastUpdated;
    writeJson(join(NEG_DIR, "neg-10-missing-last-updated.json"), b);
  }

  console.log("Generated 4 showcase examples, 3 positive fixtures, and 10 negative fixtures.");
}

if (import.meta.main) {
  await main();
}
