import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  analyzeTimestampOffsets,
  AUTO_GENERATED_NARRATIVE_STATUSES,
  buildBundleRefMap,
  checkExactStatus,
  checkResourceNarrative,
  checkResourceSubject,
  checkSafetyExtensions,
  DEFAULT_SAFETY_CRITICAL_EXTENSION_URLS,
  FromBundleSafetyError,
  parseFhirTimestamp,
  recordStructuralMeta,
  validateQuantity,
  validateSinglePatientScope,
  verifyDerivedSummary,
  type FromBundleIgnoredItem,
  type FromBundleUnmappedItem,
} from "./from-bundle.ts";
import {
  fromBundle as ipsFromBundle,
  FromBundleStrictError,
  IPS_FROM_BUNDLE,
  SHC2_IPS_BUNDLE_PROFILE,
} from "../codecs/ips-full/from-bundle.ts";
import { BP_SMBP_FROM_BUNDLE } from "../codecs/bp-smbp/from-bundle.ts";
import { CGM_AGP_FROM_BUNDLE } from "../codecs/cgm-agp/from-bundle.ts";
import { encodeCodec, runCodec } from "./host.ts";
import type {
  IpsFullModel,
  Shc2IpsAllergyIntolerance,
  Shc2IpsBundle,
  Shc2IpsComposition,
  Shc2IpsCondition,
  Shc2IpsConsent,
  Shc2IpsDevice,
  Shc2IpsDeviceUseStatement,
  Shc2IpsFlag,
  Shc2IpsImmunization,
  Shc2IpsMedication,
  Shc2IpsMedicationRequest,
  Shc2IpsMedicationStatement,
  Shc2IpsObservation,
  Shc2IpsOrganization,
  Shc2IpsPatient,
  Shc2IpsProcedure,
  Shc2IpsResource,
} from "../codecs/ips-full/model.d.ts";
import type {
  Shc2BpSmbpCardContents,
  Shc2BpSmbpGoal,
  Shc2BpSmbpReading,
} from "../codecs/bp-smbp/model.d.ts";
import {
  extractReadings as extractCgmReadings,
  inferPrecisionAndInterval as inferCgmPrecisionAndInterval,
} from "../codecs/cgm-agp/test-helpers.ts";

/* ── Closed-FHIR Bundle inspection helpers for Wave 1 codecs ── */

function getIpsBundle(model: IpsFullModel): Shc2IpsBundle {
  if (!("bundle" in model) || !model.bundle) throw new Error("Expected IPS card contents with bundle");
  return model.bundle;
}

function resolveIpsRef<T extends Shc2IpsResource>(bundle: Shc2IpsBundle, ref: string | undefined): T | undefined {
  if (!ref) return undefined;
  const byUrl = bundle.entry.find((e) => e.fullUrl === ref);
  if (byUrl) return byUrl.resource as T;
  const slash = ref.indexOf("/");
  if (slash > 0 && !ref.includes(":")) {
    const rt = ref.slice(0, slash);
    const id = ref.slice(slash + 1);
    const byId = bundle.entry.find((e) => e.resource.resourceType === rt && e.resource.id === id);
    if (byId) return byId.resource as T;
  }
  return undefined;
}

function getIpsComposition(bundle: Shc2IpsBundle): Shc2IpsComposition {
  const comp = bundle.entry.find((e) => e.resource.resourceType === "Composition")?.resource;
  if (!comp || comp.resourceType !== "Composition") throw new Error("Missing Composition in IPS bundle");
  return comp;
}

function getIpsPatient(bundle: Shc2IpsBundle): Shc2IpsPatient {
  const pat = bundle.entry.find((e) => e.resource.resourceType === "Patient")?.resource;
  if (!pat || pat.resourceType !== "Patient") throw new Error("Missing Patient in IPS bundle");
  return pat;
}

function getIpsAuthor(bundle: Shc2IpsBundle): Shc2IpsOrganization {
  const comp = getIpsComposition(bundle);
  const org = resolveIpsRef<Shc2IpsOrganization>(bundle, comp.author[0]?.reference);
  if (!org || org.resourceType !== "Organization") throw new Error("Missing author Organization");
  return org;
}

function getIpsCustodian(bundle: Shc2IpsBundle): Shc2IpsOrganization {
  const comp = getIpsComposition(bundle);
  const org = resolveIpsRef<Shc2IpsOrganization>(bundle, comp.custodian.reference);
  if (!org || org.resourceType !== "Organization") throw new Error("Missing custodian Organization");
  return org;
}

function getIpsSection(bundle: Shc2IpsBundle, loincCode: string) {
  return getIpsComposition(bundle).section.find((s) => s.code.coding?.some((c) => c.code === loincCode));
}

function getIpsSectionResources<T extends Shc2IpsResource>(bundle: Shc2IpsBundle, loincCode: string): T[] {
  const sec = getIpsSection(bundle, loincCode);
  if (!sec?.entry) return [];
  const out: T[] = [];
  for (const ref of sec.entry) {
    const res = resolveIpsRef<T>(bundle, ref.reference);
    if (res) out.push(res);
  }
  return out;
}

function getIpsAllergies(bundle: Shc2IpsBundle): Shc2IpsAllergyIntolerance[] {
  return getIpsSectionResources<Shc2IpsAllergyIntolerance>(bundle, "48765-2");
}

function getIpsMedications(bundle: Shc2IpsBundle): Array<Shc2IpsMedicationStatement | Shc2IpsMedicationRequest> {
  return getIpsSectionResources<Shc2IpsMedicationStatement | Shc2IpsMedicationRequest>(bundle, "10160-0");
}

function resolveIpsMedication(
  bundle: Shc2IpsBundle,
  med: Shc2IpsMedicationStatement | Shc2IpsMedicationRequest | undefined,
): Shc2IpsMedication | undefined {
  return med?.medicationReference ? resolveIpsRef<Shc2IpsMedication>(bundle, med.medicationReference.reference) : undefined;
}

function getIpsProblems(bundle: Shc2IpsBundle): Shc2IpsCondition[] {
  return getIpsSectionResources<Shc2IpsCondition>(bundle, "11450-4");
}

function getIpsImmunizations(bundle: Shc2IpsBundle): Shc2IpsImmunization[] {
  return getIpsSectionResources<Shc2IpsImmunization>(bundle, "11369-6");
}

function getIpsProcedures(bundle: Shc2IpsBundle): Shc2IpsProcedure[] {
  return getIpsSectionResources<Shc2IpsProcedure>(bundle, "47519-4");
}

function getIpsResults(bundle: Shc2IpsBundle): Shc2IpsObservation[] {
  return getIpsSectionResources<Shc2IpsObservation>(bundle, "30954-2");
}

function getIpsVitalSigns(bundle: Shc2IpsBundle): Shc2IpsObservation[] {
  return getIpsSectionResources<Shc2IpsObservation>(bundle, "8716-3");
}

function getIpsDevices(bundle: Shc2IpsBundle): Array<{ statement: Shc2IpsDeviceUseStatement; device?: Shc2IpsDevice }> {
  return getIpsSectionResources<Shc2IpsDeviceUseStatement>(bundle, "46264-8").map((statement) => ({
    statement,
    device: resolveIpsRef<Shc2IpsDevice>(bundle, statement.device.reference),
  }));
}

function getIpsSocialHistory(bundle: Shc2IpsBundle): Shc2IpsObservation[] {
  return getIpsSectionResources<Shc2IpsObservation>(bundle, "29762-2");
}

function getIpsPregnancy(bundle: Shc2IpsBundle): Shc2IpsObservation[] {
  const direct = getIpsSectionResources<Shc2IpsObservation>(bundle, "10162-6");
  const out: Shc2IpsObservation[] = [];
  for (const obs of direct) {
    out.push(obs);
    for (const m of obs.hasMember ?? []) {
      const child = resolveIpsRef<Shc2IpsObservation>(bundle, m.reference);
      if (child) out.push(child);
    }
  }
  return out;
}

function getIpsAdvanceDirectives(bundle: Shc2IpsBundle): Shc2IpsConsent[] {
  return getIpsSectionResources<Shc2IpsConsent>(bundle, "42348-3");
}

function getIpsAlerts(bundle: Shc2IpsBundle): Shc2IpsFlag[] {
  return getIpsSectionResources<Shc2IpsFlag>(bundle, "104605-1");
}

function getBpReadings(card: Shc2BpSmbpCardContents): Shc2BpSmbpReading[] {
  return card.bundle.entry
    .filter(
      (e): e is { fullUrl: string; resource: Shc2BpSmbpReading } =>
        e.resource.resourceType === "Observation" &&
        e.resource.code.coding?.some((c) => c.system === "http://loinc.org" && c.code === "85354-9") === true,
    )
    .map((e) => e.resource);
}

function getBpReadingFields(r: Shc2BpSmbpReading): {
  time: string;
  systolicMmHg: number;
  diastolicMmHg: number;
  heartRateBpm?: number;
  postureCode?: string;
  bodySiteCode?: string;
} {
  let systolicMmHg = 0;
  let diastolicMmHg = 0;
  let heartRateBpm: number | undefined;
  let postureCode: string | undefined;
  for (const c of r.component) {
    if ("valueQuantity" in c) {
      if (c.code.coding?.some((x) => x.code === "8480-6")) systolicMmHg = c.valueQuantity.value;
      else if (c.code.coding?.some((x) => x.code === "8462-4")) diastolicMmHg = c.valueQuantity.value;
      else if (c.code.coding?.some((x) => x.code === "8867-4")) heartRateBpm = c.valueQuantity.value;
    } else if ("valueCodeableConcept" in c && c.code.coding?.some((x) => x.code === "8361-8")) {
      postureCode = c.valueCodeableConcept.coding?.[0]?.code;
    }
  }
  return {
    time: r.effectiveDateTime,
    systolicMmHg,
    diastolicMmHg,
    ...(heartRateBpm !== undefined ? { heartRateBpm } : {}),
    ...(postureCode !== undefined ? { postureCode } : {}),
    ...(r.bodySite?.coding?.[0]?.code ? { bodySiteCode: r.bodySite.coding[0].code } : {}),
  };
}

function getBpTargetValues(card: Shc2BpSmbpCardContents): { systolicMmHg: number; diastolicMmHg: number } | undefined {
  const goal = card.bundle.entry.find((e) => e.resource.resourceType === "Goal")?.resource as Shc2BpSmbpGoal | undefined;
  if (!goal) return undefined;
  const sys = goal.target.find((t) => t.measure.coding?.some((c) => c.code === "8480-6"))?.detailQuantity.value;
  const dia = goal.target.find((t) => t.measure.coding?.some((c) => c.code === "8462-4"))?.detailQuantity.value;
  if (sys === undefined || dia === undefined) return undefined;
  return { systolicMmHg: sys, diastolicMmHg: dia };
}

const REPO_ROOT = join(import.meta.dir, "..");
const wasmModCache = new Map<string, Promise<WebAssembly.Module>>();

function loadCodecModule(codecName: string): Promise<WebAssembly.Module> {
  let mod = wasmModCache.get(codecName);
  if (!mod) {
    const wasm = new Uint8Array(readFileSync(join(REPO_ROOT, "codecs", codecName, `${codecName}.wasm`)));
    mod = WebAssembly.compile(wasm);
    wasmModCache.set(codecName, mod);
  }
  return mod;
}

function loadJson(relPath: string): any {
  return JSON.parse(readFileSync(join(REPO_ROOT, relPath), "utf8"));
}

describe("shared from-bundle helpers", () => {
  test("buildBundleRefMap resolves fullUrl, ResourceType/id, absolute URLs, and contained #id", () => {
    const bundle = {
      resourceType: "Bundle",
      type: "document",
      entry: [
        {
          fullUrl: "urn:uuid:pat-1",
          resource: { resourceType: "Patient", id: "p1" },
        },
        {
          fullUrl: "https://ehr.example/fhir/Medication/med-42",
          resource: { resourceType: "Medication", id: "med-42", code: { text: "Lisinopril" } },
        },
        {
          fullUrl: "resource:2",
          resource: {
            resourceType: "MedicationStatement",
            id: "ms1",
            contained: [{ resourceType: "Medication", id: "inner-med", code: { text: "Aspirin" } }],
          },
        },
      ],
    };

    const refMap = buildBundleRefMap(bundle);
    expect(refMap.entries.length).toBe(3);
    expect(refMap.resolve("urn:uuid:pat-1")?.entryIndex).toBe(0);
    expect(refMap.resolve({ reference: "Patient/p1" })?.entryIndex).toBe(0);
    expect(refMap.resolve("Medication/med-42")?.entryIndex).toBe(1);
    expect(refMap.resolve("https://other.example/fhir/Medication/med-42/_history/3")?.entryIndex).toBe(1);
    expect(refMap.resolve("resource:2")?.entryIndex).toBe(2);

    const contained = refMap.resolve("#inner-med", bundle.entry[2]!.resource as Record<string, unknown>);
    expect(contained?.entryIndex).toBe(-1);
    expect(contained?.resourceType).toBe("Medication");
    expect((contained?.resource.code as { text?: string })?.text).toBe("Aspirin");
  });

  test("checkResourceNarrative routes generated/extensions/empty to structuralIgnored and additional/unknown to clinicalUnmapped", () => {
    const unmapped: FromBundleUnmappedItem[] = [];
    const ignored: FromBundleIgnoredItem[] = [];

    expect(AUTO_GENERATED_NARRATIVE_STATUSES.has("generated")).toBe(true);
    expect(AUTO_GENERATED_NARRATIVE_STATUSES.has("extensions")).toBe(true);
    expect(AUTO_GENERATED_NARRATIVE_STATUSES.has("additional")).toBe(false);

    checkResourceNarrative(
      {
        resourceType: "Patient",
        text: { status: "generated", div: "<div>Auto-generated summary</div>" },
      },
      0,
      unmapped,
      ignored,
    );
    checkResourceNarrative(
      {
        resourceType: "Condition",
        text: { status: "empty", div: "<div/>" },
      },
      1,
      unmapped,
      ignored,
    );
    checkResourceNarrative(
      {
        resourceType: "Condition",
        text: {
          status: "additional",
          div: "<div xmlns='http://www.w3.org/1999/xhtml'><p>Clinician addendum: monitor closely after travel.</p></div>",
        },
      },
      2,
      unmapped,
      ignored,
    );
    checkResourceNarrative(
      {
        resourceType: "AllergyIntolerance",
        text: { status: "extensions", div: "<div>Auto-generated from elements and extensions</div>" },
      },
      3,
      unmapped,
      ignored,
    );
    checkResourceNarrative(
      {
        resourceType: "Observation",
        text: { status: "custom-unknown", div: "<div>Custom vendor narrative prose</div>" },
      },
      4,
      unmapped,
      ignored,
    );

    expect(ignored.length).toBe(3);
    expect(ignored[0]!.reason).toContain("Generated narrative ignored");
    expect(ignored[1]!.reason).toContain("Empty narrative ignored");
    expect(ignored[2]!.entryIndex).toBe(3);
    expect(ignored[2]!.reason).toContain("status: extensions");

    expect(unmapped.length).toBe(2);
    expect(unmapped[0]!.entryIndex).toBe(2);
    expect(unmapped[0]!.reason).toContain("status: additional");
    expect(unmapped[0]!.summary).toContain("Clinician addendum: monitor closely after travel.");
    expect(unmapped[1]!.entryIndex).toBe(4);
    expect(unmapped[1]!.reason).toContain("status: custom-unknown");
  });

  test("checkSafetyExtensions fails closed on root/nested modifierExtension and default safety-critical extensions, and honors supportedExtensionUrls", () => {
    expect(
      DEFAULT_SAFETY_CRITICAL_EXTENSION_URLS.has(
        "http://hl7.org/fhir/us/pacio-adi/StructureDefinition/adi-document-revoke-status",
      ),
    ).toBe(true);
    expect(
      DEFAULT_SAFETY_CRITICAL_EXTENSION_URLS.has(
        "http://hl7.org/fhir/us/pacio-adi/StructureDefinition/adi-enclosedPrecondition-extension",
      ),
    ).toBe(true);
    expect(
      DEFAULT_SAFETY_CRITICAL_EXTENSION_URLS.has(
        "http://hl7.org/fhir/StructureDefinition/allergyintolerance-certainty",
      ),
    ).toBe(true);

    // 1. Safe resource with benign standard extensions passes
    const benign = {
      resourceType: "Patient",
      extension: [
        { url: "http://hl7.org/fhir/StructureDefinition/narrativeLink", valueUrl: "urn:uuid:1#p" },
        { url: "http://hl7.org/fhir/StructureDefinition/data-absent-reason", valueCode: "unknown" },
      ],
    };
    const benignSnap = JSON.stringify(benign);
    const benignRes = checkSafetyExtensions(benign, { codecName: "test-codec", entryIndex: 0 });
    expect(benignRes).toEqual({ safe: true, safetyBlocked: false, findings: [] });
    expect(JSON.stringify(benign)).toBe(benignSnap);

    // 2. Root modifierExtension throws FromBundleSafetyError by default
    const withRootMod = {
      resourceType: "ServiceRequest",
      status: "active",
      modifierExtension: [
        { url: "http://example.org/fhir/StructureDefinition/negated-order", valueBoolean: true },
      ],
    };
    let caught: unknown;
    try {
      checkSafetyExtensions(withRootMod, { codecName: "adi-polst", entryIndex: 2 });
    } catch (err) {
      caught = err;
    }
    expect(caught).toBeInstanceOf(FromBundleSafetyError);
    const safetyErr = caught as FromBundleSafetyError;
    expect(safetyErr.codecName).toBe("adi-polst");
    expect(safetyErr.findings).toHaveLength(1);
    expect(safetyErr.findings[0]).toMatchObject({
      kind: "modifierExtension",
      resourceType: "ServiceRequest",
      entryIndex: 2,
      path: "modifierExtension[0]",
      url: "http://example.org/fhir/StructureDefinition/negated-order",
    });

    // 3. Nested modifierExtension (BackboneElement, primitive _field, contained, sub-extension) + safety-critical extensions
    const nestedBundle = {
      resourceType: "Bundle",
      type: "document",
      entry: [
        {
          fullUrl: "urn:uuid:comp-1",
          modifierExtension: [{ url: "http://example.org/entry-mod", valueBoolean: true }],
          resource: {
            resourceType: "Composition",
            status: "final",
            extension: [
              {
                url: "http://hl7.org/fhir/us/pacio-adi/StructureDefinition/adi-document-revoke-status",
                valueCodeableConcept: { text: "Revoked" },
              },
            ],
            section: [
              {
                modifierExtension: [{ url: "http://example.org/section-mod", valueBoolean: true }],
              },
            ],
          },
        },
        {
          fullUrl: "urn:uuid:allergy-1",
          resource: {
            resourceType: "AllergyIntolerance",
            _clinicalStatus: {
              modifierExtension: [{ url: "http://example.org/prim-mod", valueBoolean: true }],
            },
            reaction: [
              {
                extension: [
                  {
                    url: "http://hl7.org/fhir/StructureDefinition/allergyintolerance-certainty",
                    valueCode: "unlikely",
                  },
                ],
              },
            ],
            contained: [
              {
                resourceType: "Consent",
                id: "c1",
                provision: {
                  extension: [
                    {
                      url: "http://hl7.org/fhir/us/pacio-adi/StructureDefinition/adi-enclosedPrecondition-extension",
                      valueString: "Only if terminal",
                    },
                  ],
                },
              },
            ],
          },
        },
      ],
    };

    const unmapped: FromBundleUnmappedItem[] = [];
    const nonThrow = checkSafetyExtensions(nestedBundle, {
      throwOnBlock: false,
      clinicalUnmapped: unmapped,
    });
    expect(nonThrow.safe).toBe(false);
    expect(nonThrow.safetyBlocked).toBe(true);
    expect(nonThrow.findings).toHaveLength(6);
    expect(unmapped).toHaveLength(6);
    expect(nonThrow.findings.some((f) => f.resourceType === "Bundle" && f.path === "entry[0].modifierExtension[0]")).toBe(true);
    expect(nonThrow.findings.some((f) => f.resourceType === "Composition" && f.entryIndex === 0 && f.kind === "safety-extension")).toBe(true);
    expect(nonThrow.findings.some((f) => f.resourceType === "Composition" && f.path === "section[0].modifierExtension[0]")).toBe(true);
    expect(nonThrow.findings.some((f) => f.resourceType === "AllergyIntolerance" && f.path === "_clinicalStatus.modifierExtension[0]")).toBe(true);
    expect(nonThrow.findings.some((f) => f.resourceType === "AllergyIntolerance" && f.path === "reaction[0].extension[0]")).toBe(true);
    expect(nonThrow.findings.some((f) => f.resourceType === "Consent" && f.path === "contained[0].provision.extension[0]")).toBe(true);

    // 4. supportedExtensionUrls explicitly permits handled modifier/safety extensions
    const handledRevoke = {
      resourceType: "Composition",
      extension: [
        {
          url: "http://hl7.org/fhir/us/pacio-adi/StructureDefinition/adi-document-revoke-status",
          valueCode: "active",
        },
      ],
      modifierExtension: [
        { url: "http://example.org/supported-mod", valueBoolean: false },
      ],
    };
    const allowed = checkSafetyExtensions(handledRevoke, {
      supportedExtensionUrls: [
        "http://hl7.org/fhir/us/pacio-adi/StructureDefinition/adi-document-revoke-status",
        "http://example.org/supported-mod",
      ],
    });
    expect(allowed.safe).toBe(true);
    expect(allowed.safetyBlocked).toBe(false);

    // 5. additionalSafetyExtensionUrls and cyclic-object safety
    const customExtRes: Record<string, unknown> = {
      resourceType: "Observation",
      extension: [{ url: "http://example.org/custom-safety", valueBoolean: true }],
    };
    customExtRes.self = customExtRes;
    const customCheck = checkSafetyExtensions(customExtRes, {
      additionalSafetyExtensionUrls: ["http://example.org/custom-safety"],
      throwOnBlock: false,
    });
    expect(customCheck.safetyBlocked).toBe(true);
    expect(customCheck.findings).toHaveLength(1);
    expect(customCheck.findings[0]!.url).toBe("http://example.org/custom-safety");

    // 6. Malformed modifierExtension (missing URL) fails closed
    const urlLessMod = { resourceType: "Observation", modifierExtension: [{ valueBoolean: true }] };
    expect(() => checkSafetyExtensions(urlLessMod)).toThrow(FromBundleSafetyError);
  });

  test("verifyDerivedSummary passes within tolerance and records discrepancies or missing computed stats in clinicalUnmapped", () => {
    // 1. Consistent within tolerance (including IEEE-754 boundary |6.9 - 6.7| with tol 0.2)
    const okUnmapped: FromBundleUnmappedItem[] = [];
    const okRes = verifyDerivedSummary({
      sourceMetrics: { meanGlucoseMgDl: 143, gmiPct: 6.9, cvPct: 32.0, unusedMetric: undefined },
      computedMetrics: { meanGlucoseMgDl: 142, gmiPct: 6.7, cvPct: 31.4 },
      tolerance: { meanGlucoseMgDl: 2, gmiPct: 0.2, cvPct: 1.0 },
      resourceType: "Observation",
      entryIndex: 5,
      clinicalUnmapped: okUnmapped,
    });
    expect(okRes.consistent).toBe(true);
    expect(okRes.checkedMetrics).toEqual(["meanGlucoseMgDl", "gmiPct", "cvPct"]);
    expect(okRes.discrepancies).toEqual([]);
    expect(okUnmapped).toEqual([]);

    // 2. Detects both numeric drift beyond tolerance and missing re-synthesized metric
    const diffUnmapped: FromBundleUnmappedItem[] = [];
    const diffRes = verifyDerivedSummary({
      sourceMetrics: { meanSystolicMmHg: 148, meanDiastolicMmHg: 84, pulsePressureMmHg: 64 },
      computedMetrics: { meanSystolicMmHg: 132, meanDiastolicMmHg: 83, pulsePressureMmHg: undefined },
      tolerance: { meanSystolicMmHg: 2, default: 1.5 },
      labels: { meanSystolicMmHg: "Average Systolic BP", pulsePressureMmHg: "Average Pulse Pressure" },
      units: { meanSystolicMmHg: "mmHg", meanDiastolicMmHg: "mmHg", pulsePressureMmHg: "mmHg" },
      resourceType: "Observation",
      entryIndex: 1,
      entryIndices: { pulsePressureMmHg: 9 },
      clinicalUnmapped: diffUnmapped,
    });
    expect(diffRes.consistent).toBe(false);
    expect(diffRes.checkedMetrics).toEqual(["meanSystolicMmHg", "meanDiastolicMmHg", "pulsePressureMmHg"]);
    expect(diffRes.discrepancies).toHaveLength(2);
    expect(diffRes.discrepancies[0]).toMatchObject({
      metric: "meanSystolicMmHg",
      sourceValue: 148,
      computedValue: 132,
      delta: 16,
      tolerance: 2,
    });
    expect(diffRes.discrepancies[1]).toMatchObject({
      metric: "pulsePressureMmHg",
      sourceValue: 64,
      tolerance: 1.5,
    });
    expect(diffRes.discrepancies[1]!.computedValue).toBeUndefined();

    expect(diffUnmapped).toHaveLength(2);
    expect(diffUnmapped[0]).toMatchObject({
      entryIndex: 1,
      resourceType: "Observation",
      path: "derivedSummary.meanSystolicMmHg",
    });
    expect(diffUnmapped[0]!.reason).toContain("Average Systolic BP");
    expect(diffUnmapped[0]!.summary).toContain("148 mmHg");
    expect(diffUnmapped[0]!.summary).toContain("132 mmHg");
    expect(diffUnmapped[1]).toMatchObject({
      entryIndex: 9,
      resourceType: "Observation",
      path: "derivedSummary.pulsePressureMmHg",
    });
    expect(diffUnmapped[1]!.reason).toContain("could not be re-synthesized");

    // 3. Rejects negative tolerance
    expect(() =>
      verifyDerivedSummary({
        sourceMetrics: { a: 1 },
        computedMetrics: { a: 1 },
        tolerance: -1,
        resourceType: "Observation",
        clinicalUnmapped: [],
      }),
    ).toThrow(RangeError);
  });

  test("recordStructuralMeta records meta fields and narrativeLink extension", () => {
    const ignored: FromBundleIgnoredItem[] = [];
    recordStructuralMeta(
      {
        resourceType: "Condition",
        meta: {
          versionId: "2",
          lastUpdated: "2026-04-01T12:00:00Z",
          source: "#srv",
          profile: ["http://hl7.org/fhir/uv/ips/StructureDefinition/Condition-uv-ips"],
        },
        extension: [
          {
            url: "http://hl7.org/fhir/StructureDefinition/narrativeLink",
            valueUrl: "urn:uuid:comp#cond-1",
          },
        ],
      },
      4,
      ignored,
    );

    expect(ignored.length).toBe(2);
    expect(ignored[0]!.path).toBe("meta");
    expect(ignored[0]!.reason).toContain("versionId");
    expect(ignored[0]!.reason).toContain("lastUpdated");
    expect(ignored[0]!.reason).toContain("source");
    expect(ignored[0]!.reason).toContain("profile");
    expect(ignored[1]!.path).toBe("extension");
  });
});

describe("ips-full fromBundle processor", () => {
  test("round-trips decoded FHIR Bundles from real ips-full examples through ips-full.wasm", async () => {
    const mod = await loadCodecModule("ips-full");
    const examples = [
      "codecs/ips-full/examples/ed-trauma-transfer.json",
      "codecs/ips-full/examples/epatient-dave.json",
      "codecs/ips-full/examples/oncology-traveler.json",
      "codecs/ips-full/examples/us-polypharmacy-ips.json",
    ];

    for (const relPath of examples) {
      const origModel = loadJson(relPath);
      const enc1 = await encodeCodec(mod, origModel);

      const dec1 = await runCodec(mod, enc1.bytes, { readInfo: false });
      const bundle = dec1.bundle!;
      const snapshot = JSON.stringify(bundle);

      expect(IPS_FROM_BUNDLE.canProject(bundle)).toBeGreaterThanOrEqual(90);
      const projected = IPS_FROM_BUNDLE.fromBundle(bundle);
      expect(JSON.stringify(bundle)).toBe(snapshot); // zero mutation

      expect(projected.codecName).toBe("ips-full");
      expect(projected.clinicalUnmapped).toEqual([]);
      expect(projected.mappedEntries).toBe(projected.sourceEntries);

      const enc2 = await encodeCodec(mod, projected.model);

      const dec2 = await runCodec(mod, enc2.bytes, { readInfo: false });
      expect(dec2.bundle!.entry.length).toBe(bundle.entry.length);
    }
  }, 180_000);

  test("does not misclassify bare single-domain collections (childhood-immunizations-2020) or FHIR R5 summaries as IPS", () => {
    const childhoodVaccines = loadJson("codecs/fhir-generic/examples/childhood-immunizations-2020.json").bundle;
    const covidVaccines = loadJson("codecs/fhir-generic/examples/immunization-4doses.json").bundle;
    const labPanel = loadJson("codecs/fhir-generic/examples/lab-bmp-cbc.json").bundle;
    const r5Meds = loadJson("codecs/fhir-generic/examples/r5-medication-summary.json").bundle;
    const ipsWithUrls = loadJson("codecs/fhir-generic/examples/ips-with-urls.json").bundle;

    expect(IPS_FROM_BUNDLE.canProject(childhoodVaccines)).toBe(0);
    expect(IPS_FROM_BUNDLE.canProject(covidVaccines)).toBe(0);
    expect(IPS_FROM_BUNDLE.canProject(labPanel)).toBe(0);
    expect(IPS_FROM_BUNDLE.canProject(r5Meds)).toBe(0);
    expect(IPS_FROM_BUNDLE.canProject(ipsWithUrls)).toBe(95);
  });

  test("handles messy real-world IPS Bundle: on-hold meds, medicationReference, absent-unknown allergy, narratives, and unmapped resources", async () => {
    const mod = await loadCodecModule("ips-full");
    const messyIpsBundle = {
      resourceType: "Bundle",
      type: "document",
      timestamp: "2026-04-10T09:15:00Z",
      entry: [
        {
          fullUrl: "urn:uuid:comp-1",
          resource: {
            resourceType: "Composition",
            text: { status: "generated", div: "<div>Generated composition narrative</div>" },
            status: "final",
            type: { coding: [{ system: "http://loinc.org", code: "60591-5", display: "Patient summary Document" }] },
            subject: { reference: "urn:uuid:pat-1" },
            date: "2026-04-10T09:15:00Z",
            author: [{ reference: "urn:uuid:org-1" }],
            title: "Patient Summary",
            section: [
              {
                code: { coding: [{ system: "http://loinc.org", code: "48765-2" }] },
                text: { status: "generated", div: "<div>No info about allergies</div>" },
                entry: [{ reference: "urn:uuid:allergy-1" }],
              },
              {
                code: { coding: [{ system: "http://loinc.org", code: "10160-0" }] },
                text: { status: "additional", div: "<div>Patient pauses propranolol before marathon runs.</div>" },
                entry: [{ reference: "urn:uuid:ms-1" }, { reference: "urn:uuid:mr-1" }],
              },
              {
                code: { coding: [{ system: "http://loinc.org", code: "11450-4" }] },
                entry: [{ reference: "urn:uuid:cond-1" }],
              },
            ],
          },
        },
        {
          fullUrl: "urn:uuid:pat-1",
          resource: {
            resourceType: "Patient",
            meta: { versionId: "3", lastUpdated: "2026-04-10T09:00:00Z" },
            text: { status: "generated", div: "<div>Jordan Rivera</div>" },
            identifier: [{ value: "MRN-44901" }],
            name: [{ use: "official", family: "Rivera", given: ["Jordan", "M"] }],
            gender: "female",
            birthDate: "1978-11-04",
          },
        },
        {
          fullUrl: "urn:uuid:org-1",
          resource: {
            resourceType: "Organization",
            name: "Harborview Primary Care",
            address: [{ country: "US" }],
          },
        },
        {
          fullUrl: "urn:uuid:med-1",
          resource: {
            resourceType: "Medication",
            code: {
              coding: [{ system: "http://www.whocc.no/atc", code: "C07AA05", display: "propranolol" }],
              text: "Propranolol 20 mg tablet",
            },
            form: {
              coding: [{ system: "http://standardterms.edqm.eu", code: "10219000", display: "Tablet" }],
            },
          },
        },
        {
          fullUrl: "urn:uuid:ms-1",
          resource: {
            resourceType: "MedicationStatement",
            status: "on-hold",
            medicationReference: { reference: "urn:uuid:med-1" },
            subject: { reference: "urn:uuid:pat-1" },
            effectivePeriod: { start: "2025-08" },
            dosage: [
              {
                text: "20 mg PO BID",
                route: { coding: [{ system: "http://standardterms.edqm.eu", code: "20053000", display: "Oral use" }] },
                doseAndRate: [{ doseQuantity: { value: 20, unit: "mg", system: "http://unitsofmeasure.org", code: "mg" } }],
              },
            ],
          },
        },
        {
          fullUrl: "urn:uuid:mr-1",
          resource: {
            resourceType: "MedicationRequest",
            status: "on-hold",
            intent: "order",
            medicationCodeableConcept: {
              coding: [{ system: "http://www.whocc.no/atc", code: "C08CA01", display: "amlodipine" }],
              text: "amlodipine",
            },
            subject: { reference: "urn:uuid:pat-1" },
            authoredOn: "2025-09",
            reasonCode: [{ text: "Raynaud episodes" }],
            dosageInstruction: [{ asNeededBoolean: true }],
          },
        },
        {
          fullUrl: "urn:uuid:allergy-1",
          resource: {
            resourceType: "AllergyIntolerance",
            clinicalStatus: {
              coding: [{ system: "http://terminology.hl7.org/CodeSystem/allergyintolerance-clinical", code: "active" }],
            },
            code: {
              coding: [
                {
                  system: "http://hl7.org/fhir/uv/ips/CodeSystem/absent-unknown-uv-ips",
                  code: "no-allergy-info",
                  display: "No information about allergies",
                },
              ],
            },
            patient: { reference: "urn:uuid:pat-1" },
          },
        },
        {
          fullUrl: "urn:uuid:cond-1",
          resource: {
            resourceType: "Condition",
            text: {
              status: "additional",
              div: "<div>Confirmed essential hypertension; patient tracks home BP twice daily.</div>",
            },
            clinicalStatus: {
              coding: [{ system: "http://terminology.hl7.org/CodeSystem/condition-clinical", code: "active" }],
            },
            verificationStatus: {
              coding: [{ system: "http://terminology.hl7.org/CodeSystem/condition-ver-status", code: "confirmed" }],
            },
            severity: {
              coding: [{ system: "http://snomed.info/sct", code: "6736007", display: "Moderate" }],
            },
            code: {
              coding: [{ system: "http://snomed.info/sct", code: "38341003", display: "Hypertension" }],
            },
            subject: { reference: "urn:uuid:pat-1" },
            onsetDateTime: "2021-03-15",
          },
        },
        {
          fullUrl: "urn:uuid:docref-1",
          resource: {
            resourceType: "DocumentReference",
            status: "current",
            type: { text: "Cardiology Consult PDF" },
            subject: { reference: "urn:uuid:pat-1" },
          },
        },
      ],
    };

    const snapshot = JSON.stringify(messyIpsBundle);
    expect(IPS_FROM_BUNDLE.canProject(messyIpsBundle)).toBe(95);

    const res = IPS_FROM_BUNDLE.fromBundle(messyIpsBundle);
    expect(JSON.stringify(messyIpsBundle)).toBe(snapshot);

    // 8 mapped (Composition, Patient, Organization, Medication, MedicationStatement, MedicationRequest, AllergyIntolerance, Condition); 1 unmapped (DocumentReference)
    expect(res.sourceEntries).toBe(9);
    expect(res.mappedEntries).toBe(8);

    // Referenced Medication & Organization MUST NOT appear in clinicalUnmapped
    expect(res.clinicalUnmapped.some((u) => u.resourceType === "Medication")).toBe(false);
    expect(res.clinicalUnmapped.some((u) => u.resourceType === "Organization")).toBe(false);

    // DocumentReference and both `additional` narratives MUST appear in clinicalUnmapped
    expect(res.clinicalUnmapped.some((u) => u.resourceType === "DocumentReference")).toBe(true);
    expect(
      res.clinicalUnmapped.some(
        (u) => u.resourceType === "Composition" && u.path === "section[1].text" && u.summary?.includes("marathon"),
      ),
    ).toBe(true);
    expect(
      res.clinicalUnmapped.some(
        (u) => u.resourceType === "Condition" && u.path === "text" && u.summary?.includes("home BP"),
      ),
    ).toBe(true);

    // Generated narratives and meta MUST appear in structuralIgnored
    expect(res.structuralIgnored.some((i) => i.resourceType === "Composition" && i.path === "text")).toBe(true);
    expect(res.structuralIgnored.some((i) => i.resourceType === "Patient" && i.path === "meta")).toBe(true);

    // Medications preserve native `on-hold` status, MedicationRequest vs MedicationStatement, and resolved Medication details
    const bundle = getIpsBundle(res.model);
    const medications = getIpsMedications(bundle);
    expect(medications.length).toBe(2);
    const m0 = medications[0];
    const m1 = medications[1];
    expect(m0?.status).toBe("on-hold");
    expect(resolveIpsMedication(bundle, m0)?.form?.coding?.[0]?.code).toBe("10219000");
    if (m0 && m0.resourceType === "MedicationStatement") {
      expect(m0.dosage?.[0]?.doseAndRate?.[0]?.doseQuantity).toEqual({
        value: 20,
        unit: "mg",
        system: "http://unitsofmeasure.org",
        code: "mg",
      });
    } else {
      throw new Error("Expected MedicationStatement");
    }
    expect(m1?.resourceType).toBe("MedicationRequest");
    expect(m1?.status).toBe("on-hold");
    if (m1 && m1.resourceType === "MedicationRequest") {
      expect(m1.intent).toBe("order");
      expect(m1.authoredOn).toBe("2025-09");
      expect(m1.dosageInstruction?.[0]?.asNeededBoolean).toBe(true);
    } else {
      throw new Error("Expected MedicationRequest");
    }
    expect(res.clinicalUnmapped.some((u) => u.resourceType === "MedicationRequest" && u.path === "reasonCode")).toBe(true);

    // Allergy preserves absent-unknown-uv-ips code
    expect(getIpsAllergies(bundle)[0]?.code.coding?.[0]?.code).toBe("no-allergy-info");

    // WASM shc_encode MUST succeed with status 0
    const enc = await encodeCodec(mod, res.model);
    const dec = await runCodec(mod, enc.bytes, { readInfo: false });
    expect(dec.bundle?.resourceType).toBe("Bundle");
  });

  test("stress test 1 (HL7 Official IPS IG style): urn:uuid, Practitioner+Organization author & custodian, multi-coding Medication, hasMember panel + BP component[], valueCodeableConcept, AllergyIntolerance without clinicalStatus", async () => {
    const mod = await loadCodecModule("ips-full");
    const hl7IpsBundle = {
      resourceType: "Bundle",
      id: "IPS-examples-Bundle-01-stress",
      type: "document",
      timestamp: "2026-04-12T10:30:00Z",
      entry: [
        {
          fullUrl: "urn:uuid:30551ce1-5a28-4356-b684-2e639094ad48",
          resource: {
            resourceType: "Composition",
            status: "final",
            type: { coding: [{ system: "http://loinc.org", code: "60591-5", display: "Patient summary Document" }] },
            subject: { reference: "urn:uuid:2b90dd2b-2dab-4c75-9bb9-a355e07401e8" },
            date: "2026-04-12T10:30:00Z",
            author: [
              { reference: "urn:uuid:1c616b24-3895-48c4-9a02-9a64110351ef" },
              { reference: "urn:uuid:890751f4-2924-4636-bab7-efffc7f3cf15" },
            ],
            custodian: { reference: "urn:uuid:9f12a871-98a4-456d-8d2e-4f1b05b98e11" },
            title: "Patient Summary as of April 12, 2026",
            section: [
              {
                title: "Allergies and Intolerances",
                code: { coding: [{ system: "http://loinc.org", code: "48765-2" }] },
                entry: [{ reference: "urn:uuid:72884cad-ebe6-4f43-a51a-2f978275f132" }],
              },
              {
                title: "Medication Summary",
                code: { coding: [{ system: "http://loinc.org", code: "10160-0" }] },
                entry: [{ reference: "urn:uuid:c220e36c-eb67-4fc4-9ba1-2fabc52acec6" }],
              },
              {
                title: "Results",
                code: { coding: [{ system: "http://loinc.org", code: "30954-2" }] },
                entry: [{ reference: "urn:uuid:aa114f01-9c2a-4c3b-b3ef-111111111111" }],
              },
              {
                title: "Vital Signs",
                code: { coding: [{ system: "http://loinc.org", code: "8716-3" }] },
                entry: [{ reference: "urn:uuid:bb224f01-9c2a-4c3b-b3ef-222222222222" }],
              },
              {
                title: "Social History",
                code: { coding: [{ system: "http://loinc.org", code: "29762-2" }] },
                entry: [{ reference: "urn:uuid:cc334f01-9c2a-4c3b-b3ef-333333333333" }],
              },
              {
                title: "History of Pregnancies",
                code: { coding: [{ system: "http://loinc.org", code: "10162-6" }] },
                entry: [
                  { reference: "urn:uuid:dd444f01-9c2a-4c3b-b3ef-444444444444" },
                  { reference: "urn:uuid:dd444f01-9c2a-4c3b-b3ef-444444444445" },
                ],
              },
            ],
          },
        },
        {
          fullUrl: "urn:uuid:2b90dd2b-2dab-4c75-9bb9-a355e07401e8",
          resource: {
            resourceType: "Patient",
            name: [{ family: "DeCarlo", given: ["Martha", "Maria"] }],
            gender: "female",
            birthDate: "1977-05-01",
            identifier: [{ value: "574687583" }],
          },
        },
        {
          fullUrl: "urn:uuid:1c616b24-3895-48c4-9a02-9a64110351ef",
          resource: {
            resourceType: "Practitioner",
            name: [{ family: "Beetle", given: ["Beetle", "MD"] }],
            address: [{ country: "NL" }],
          },
        },
        {
          fullUrl: "urn:uuid:890751f4-2924-4636-bab7-efffc7f3cf15",
          resource: {
            resourceType: "Organization",
            name: "Anorg Clinic",
            address: [{ country: "NL" }],
          },
        },
        {
          fullUrl: "urn:uuid:9f12a871-98a4-456d-8d2e-4f1b05b98e11",
          resource: {
            resourceType: "Organization",
            name: "National IPS Health Exchange",
            address: [{ country: "NL" }],
          },
        },
        {
          fullUrl: "urn:uuid:976d0804-cae0-45ae-afe3-a19f3ceba6bc",
          resource: {
            resourceType: "Medication",
            code: {
              coding: [
                { system: "http://www.whocc.no/atc", code: "L02BG04", display: "letrozole" },
                { system: "http://snomed.info/sct", code: "329569000", display: "Letrozole 2.5 mg oral tablet" },
                { system: "http://www.nlm.nih.gov/research/umls/rxnorm", code: "199224", display: "letrozole 2.5 MG Oral Tablet" },
              ],
              text: "Letrozole 2.5 mg oral tablet",
            },
            form: {
              coding: [{ system: "http://standardterms.edqm.eu", code: "10219000", display: "Tablet" }],
            },
          },
        },
        {
          fullUrl: "urn:uuid:c220e36c-eb67-4fc4-9ba1-2fabc52acec6",
          resource: {
            resourceType: "MedicationStatement",
            status: "active",
            medicationReference: { reference: "urn:uuid:976d0804-cae0-45ae-afe3-a19f3ceba6bc" },
            subject: { reference: "urn:uuid:2b90dd2b-2dab-4c75-9bb9-a355e07401e8" },
            effectivePeriod: { start: "2023-03" },
            dosage: [
              {
                text: "1 tablet daily",
                route: { coding: [{ system: "http://standardterms.edqm.eu", code: "20053000", display: "Oral use" }] },
              },
            ],
          },
        },
        {
          fullUrl: "urn:uuid:72884cad-ebe6-4f43-a51a-2f978275f132",
          resource: {
            resourceType: "AllergyIntolerance",
            // clinicalStatus intentionally omitted!
            type: "allergy",
            category: ["medication"],
            criticality: "high",
            code: {
              coding: [{ system: "http://snomed.info/sct", code: "373270004", display: "Substance with penicillin structure" }],
            },
            patient: { reference: "urn:uuid:2b90dd2b-2dab-4c75-9bb9-a355e07401e8" },
            reaction: [
              {
                manifestation: [
                  { coding: [{ system: "http://snomed.info/sct", code: "39579001", display: "Anaphylaxis" }] },
                  { coding: [{ system: "http://snomed.info/sct", code: "247472004", display: "Wheal" }] },
                ],
                severity: "severe",
              },
            ],
          },
        },
        {
          fullUrl: "urn:uuid:aa114f01-9c2a-4c3b-b3ef-111111111111",
          resource: {
            resourceType: "Observation",
            status: "final",
            category: [{ coding: [{ system: "http://terminology.hl7.org/CodeSystem/observation-category", code: "laboratory" }] }],
            code: { coding: [{ system: "http://loinc.org", code: "24357-6", display: "Hematology & Blood Group Panel" }] },
            subject: { reference: "urn:uuid:2b90dd2b-2dab-4c75-9bb9-a355e07401e8" },
            effectiveDateTime: "2026-04-01",
            hasMember: [
              { reference: "urn:uuid:aa114f01-9c2a-4c3b-b3ef-111111111112" },
              { reference: "urn:uuid:aa114f01-9c2a-4c3b-b3ef-111111111113" },
            ],
          },
        },
        {
          fullUrl: "urn:uuid:aa114f01-9c2a-4c3b-b3ef-111111111112",
          resource: {
            resourceType: "Observation",
            status: "final",
            code: { coding: [{ system: "http://loinc.org", code: "718-7", display: "Hemoglobin [Mass/volume] in Blood" }] },
            subject: { reference: "urn:uuid:2b90dd2b-2dab-4c75-9bb9-a355e07401e8" },
            effectiveDateTime: "2026-04-01",
            valueQuantity: { value: 13.4, unit: "g/dL", system: "http://unitsofmeasure.org", code: "g/dL" },
          },
        },
        {
          fullUrl: "urn:uuid:aa114f01-9c2a-4c3b-b3ef-111111111113",
          resource: {
            resourceType: "Observation",
            status: "final",
            code: { coding: [{ system: "http://loinc.org", code: "882-1", display: "ABO and Rh group [Type] in Blood" }] },
            subject: { reference: "urn:uuid:2b90dd2b-2dab-4c75-9bb9-a355e07401e8" },
            effectiveDateTime: "2026-04-01",
            valueCodeableConcept: {
              coding: [{ system: "http://snomed.info/sct", code: "278149003", display: "Blood group A Rh(D) positive" }],
            },
          },
        },
        {
          fullUrl: "urn:uuid:bb224f01-9c2a-4c3b-b3ef-222222222222",
          resource: {
            resourceType: "Observation",
            status: "final",
            category: [{ coding: [{ system: "http://terminology.hl7.org/CodeSystem/observation-category", code: "vital-signs" }] }],
            code: { coding: [{ system: "http://loinc.org", code: "85354-9", display: "Blood pressure panel" }] },
            subject: { reference: "urn:uuid:2b90dd2b-2dab-4c75-9bb9-a355e07401e8" },
            effectiveDateTime: "2026-04-12T09:00:00Z",
            component: [
              {
                code: { coding: [{ system: "http://loinc.org", code: "8480-6", display: "Systolic blood pressure" }] },
                valueQuantity: { value: 124, unit: "mmHg", system: "http://unitsofmeasure.org", code: "mm[Hg]" },
              },
              {
                code: { coding: [{ system: "http://loinc.org", code: "8462-4", display: "Diastolic blood pressure" }] },
                valueQuantity: { value: 78, unit: "mmHg", system: "http://unitsofmeasure.org", code: "mm[Hg]" },
              },
            ],
          },
        },
        {
          fullUrl: "urn:uuid:cc334f01-9c2a-4c3b-b3ef-333333333333",
          resource: {
            resourceType: "Observation",
            status: "final",
            code: { coding: [{ system: "http://loinc.org", code: "72166-2", display: "Tobacco smoking status" }] },
            subject: { reference: "urn:uuid:2b90dd2b-2dab-4c75-9bb9-a355e07401e8" },
            effectiveDateTime: "2026-04-12",
            valueCodeableConcept: {
              coding: [{ system: "http://snomed.info/sct", code: "266919005", display: "Never smoked tobacco" }],
            },
          },
        },
        {
          fullUrl: "urn:uuid:dd444f01-9c2a-4c3b-b3ef-444444444444",
          resource: {
            resourceType: "Observation",
            status: "final",
            code: { coding: [{ system: "http://loinc.org", code: "82810-3", display: "Pregnancy status" }] },
            subject: { reference: "urn:uuid:2b90dd2b-2dab-4c75-9bb9-a355e07401e8" },
            effectiveDateTime: "2026-04-12",
            valueCodeableConcept: {
              coding: [{ system: "http://loinc.org", code: "LA15173-0", display: "Pregnant" }],
            },
          },
        },
        {
          fullUrl: "urn:uuid:dd444f01-9c2a-4c3b-b3ef-444444444445",
          resource: {
            resourceType: "Observation",
            status: "final",
            code: { coding: [{ system: "http://loinc.org", code: "11778-8", display: "Delivery date Estimated" }] },
            subject: { reference: "urn:uuid:2b90dd2b-2dab-4c75-9bb9-a355e07401e8" },
            effectiveDateTime: "2026-04-12",
            valueDateTime: "2026-10-20",
          },
        },
      ],
    };

    const snapshot = JSON.stringify(hl7IpsBundle);
    expect(IPS_FROM_BUNDLE.canProject(hl7IpsBundle)).toBe(95);
    const res = IPS_FROM_BUNDLE.fromBundle(hl7IpsBundle);
    expect(JSON.stringify(hl7IpsBundle)).toBe(snapshot);

    const bundle = getIpsBundle(res.model);
    expect(res.mappedEntries).toBe(res.sourceEntries);
    expect(getIpsAuthor(bundle).name).toBe("Beetle MD Beetle");
    expect(getIpsCustodian(bundle).name).toBe("National IPS Health Exchange");
    const med0 = getIpsMedications(bundle)[0];
    const med0Res = resolveIpsMedication(bundle, med0);
    expect(med0Res?.code.coding?.length).toBe(3);
    expect(med0Res?.form?.coding?.[0]?.code).toBe("10219000");

    // Allergy without clinicalStatus still projects reaction + severity, and logs 2nd manifestation
    const allergies = getIpsAllergies(bundle);
    expect(allergies[0]?.clinicalStatus?.coding?.[0]?.code).toBe("active");
    expect(allergies[0]?.type).toBe("allergy");
    expect(allergies[0]?.reaction?.[0]?.manifestation?.[0]?.coding?.[0]?.code).toBe("39579001");
    expect(allergies[0]?.reaction?.[0]?.severity).toBe("severe");
    expect(res.clinicalUnmapped.some((u) => u.path === "reaction[0].manifestation")).toBe(true);

    // Pure hasMember panel grouper flattened into structuralIgnored; both member Observations emitted in results
    expect(res.structuralIgnored.some((i) => i.path === "hasMember")).toBe(true);
    const results = getIpsResults(bundle);
    expect(results.length).toBe(2);
    expect(results[0]?.valueQuantity).toEqual({
      value: 13.4,
      unit: "g/dL",
      system: "http://unitsofmeasure.org",
      code: "g/dL",
    });
    expect(results[1]?.valueCodeableConcept?.coding?.[0]?.code).toBe("278149003");

    // BP panel component[] preserved natively with 2 components (no flattening, 0 component unmapped!)
    const vitalSigns = getIpsVitalSigns(bundle);
    expect(vitalSigns.length).toBe(1);
    expect(vitalSigns[0]?.component?.length).toBe(2);
    expect(vitalSigns[0]?.component?.[0]?.valueQuantity).toEqual({
      value: 124,
      unit: "mm[Hg]",
      system: "http://unitsofmeasure.org",
      code: "mm[Hg]",
    });
    expect(vitalSigns[0]?.component?.[1]?.valueQuantity).toEqual({
      value: 78,
      unit: "mm[Hg]",
      system: "http://unitsofmeasure.org",
      code: "mm[Hg]",
    });
    expect(res.clinicalUnmapped.some((u) => u.resourceType === "Observation" && u.path === "component")).toBe(false);

    // Social history & pregnancy valueCodeableConcept + native valueDateTime preserved
    expect(getIpsSocialHistory(bundle)[0]?.valueCodeableConcept?.coding?.[0]?.code).toBe("266919005");
    const pregnancy = getIpsPregnancy(bundle);
    expect(pregnancy.length).toBe(2);
    expect(pregnancy[0]?.valueCodeableConcept?.coding?.[0]?.code).toBe("LA15173-0");
    expect(pregnancy[1]?.valueDateTime).toBe("2026-10-20");

    // Real ips-full.wasm round-trip
    const enc = await encodeCodec(mod, res.model);
    const dec = await runCodec(mod, enc.bytes, { readInfo: false });
    expect(dec.bundle!.resourceType).toBe("Bundle");
    expect(dec.bundle!.type).toBe("document");
  });

  test("stress test 2 (EU eHDSI / MyHealth@EU IPS style): diacritics, ATC, ICD-10 WHO, Device+UDI, Procedure performedPeriod, Condition onsetAge/onsetString, MedicationStatement missing status, comparator lab", async () => {
    const mod = await loadCodecModule("ips-full");
    const euIpsBundle = {
      resourceType: "Bundle",
      type: "document",
      timestamp: "2026-04-14T14:00:00+02:00",
      entry: [
        {
          fullUrl: "urn:uuid:eu-comp",
          resource: {
            resourceType: "Composition",
            status: "final",
            type: { coding: [{ system: "http://loinc.org", code: "60591-5" }] },
            subject: { reference: "urn:uuid:eu-pat" },
            date: "2026-04-14T14:00:00+02:00",
            author: [{ reference: "urn:uuid:eu-org" }],
            title: "Resumen del Paciente (eHDSI)",
            section: [
              {
                code: { coding: [{ system: "http://loinc.org", code: "11450-4" }] },
                entry: [{ reference: "urn:uuid:eu-cond-1" }, { reference: "urn:uuid:eu-cond-2" }, { reference: "urn:uuid:eu-cond-3" }],
              },
              {
                code: { coding: [{ system: "http://loinc.org", code: "10160-0" }] },
                entry: [{ reference: "urn:uuid:eu-medstmt" }],
              },
              {
                code: { coding: [{ system: "http://loinc.org", code: "47519-4" }] },
                entry: [{ reference: "urn:uuid:eu-proc" }],
              },
              {
                code: { coding: [{ system: "http://loinc.org", code: "46264-8" }] },
                entry: [{ reference: "urn:uuid:eu-devuse" }],
              },
              {
                code: { coding: [{ system: "http://loinc.org", code: "30954-2" }] },
                entry: [{ reference: "urn:uuid:eu-lab-cmp" }],
              },
            ],
          },
        },
        {
          fullUrl: "urn:uuid:eu-pat",
          resource: {
            resourceType: "Patient",
            name: [{ use: "official", family: "García-López", given: ["José", "María"] }],
            gender: "male",
            birthDate: "1964-09-23",
            identifier: [{ value: "ES-SNS-9928471" }],
          },
        },
        {
          fullUrl: "urn:uuid:eu-org",
          resource: {
            resourceType: "Organization",
            name: "Hospital Universitario Clínico San Carlos",
            address: [{ country: "ES" }],
          },
        },
        {
          fullUrl: "urn:uuid:eu-cond-1",
          resource: {
            resourceType: "Condition",
            clinicalStatus: { coding: [{ system: "http://terminology.hl7.org/CodeSystem/condition-clinical", code: "active" }] },
            code: {
              coding: [{ system: "http://hl7.org/fhir/sid/icd-10", code: "E11.9", display: "Type 2 diabetes mellitus without complications" }],
            },
            subject: { reference: "urn:uuid:eu-pat" },
            onsetAge: { value: 52, unit: "yr", system: "http://unitsofmeasure.org", code: "a" },
          },
        },
        {
          fullUrl: "urn:uuid:eu-cond-2",
          resource: {
            resourceType: "Condition",
            clinicalStatus: { coding: [{ system: "http://terminology.hl7.org/CodeSystem/condition-clinical", code: "active" }] },
            code: {
              coding: [{ system: "http://hl7.org/fhir/sid/icd-10", code: "J45.9", display: "Asthma, unspecified" }],
            },
            subject: { reference: "urn:uuid:eu-pat" },
            onsetString: "Since early childhood",
          },
        },
        {
          fullUrl: "urn:uuid:eu-cond-3",
          resource: {
            resourceType: "Condition",
            clinicalStatus: { coding: [{ system: "http://terminology.hl7.org/CodeSystem/condition-clinical", code: "active" }] },
            code: {
              coding: [{ system: "http://hl7.org/fhir/sid/icd-10", code: "I10", display: "Essential (primary) hypertension" }],
            },
            subject: { reference: "urn:uuid:eu-pat" },
            onsetString: "2019-06",
          },
        },
        {
          fullUrl: "urn:uuid:eu-medstmt",
          resource: {
            resourceType: "MedicationStatement",
            // status intentionally omitted!
            medicationCodeableConcept: {
              coding: [{ system: "http://www.whocc.no/atc", code: "A10BA02", display: "metformin" }],
            },
            subject: { reference: "urn:uuid:eu-pat" },
            effectivePeriod: { start: "2018-02-01", end: "2026-12-31" },
            dosage: [{ text: "850 mg con desayuno y cena" }],
          },
        },
        {
          fullUrl: "urn:uuid:eu-proc",
          resource: {
            resourceType: "Procedure",
            status: "completed",
            code: {
              coding: [{ system: "http://snomed.info/sct", code: "232717009", display: "Coronary artery bypass graft" }],
            },
            subject: { reference: "urn:uuid:eu-pat" },
            performedPeriod: { start: "2022-05-14T08:00:00+02:00", end: "2022-05-14T12:30:00+02:00" },
          },
        },
        {
          fullUrl: "urn:uuid:eu-dev",
          resource: {
            resourceType: "Device",
            udiCarrier: [
              {
                deviceIdentifier: "00844588003288",
                carrierHRF: "(01)00844588003288(17)280501(21)SN99210",
              },
            ],
            serialNumber: "SN99210",
            type: {
              coding: [{ system: "http://snomed.info/sct", code: "704707009", display: "Cardiac pacemaker" }],
            },
            patient: { reference: "urn:uuid:eu-pat" },
          },
        },
        {
          fullUrl: "urn:uuid:eu-devuse",
          resource: {
            resourceType: "DeviceUseStatement",
            status: "active",
            subject: { reference: "urn:uuid:eu-pat" },
            device: { reference: "urn:uuid:eu-dev" },
            timingPeriod: { start: "2022-05-15" },
          },
        },
        {
          fullUrl: "urn:uuid:eu-lab-cmp",
          resource: {
            resourceType: "Observation",
            status: "final",
            code: { coding: [{ system: "http://loinc.org", code: "1988-5", display: "C reactive protein" }] },
            subject: { reference: "urn:uuid:eu-pat" },
            effectiveDateTime: "2026-04-10",
            valueQuantity: { comparator: "<", value: 0.5, unit: "mg/L", system: "http://unitsofmeasure.org", code: "mg/L" },
          },
        },
      ],
    };

    const snapshot = JSON.stringify(euIpsBundle);
    expect(IPS_FROM_BUNDLE.canProject(euIpsBundle)).toBe(95);
    const res = IPS_FROM_BUNDLE.fromBundle(euIpsBundle);
    expect(JSON.stringify(euIpsBundle)).toBe(snapshot);

    const bundle = getIpsBundle(res.model);
    const patient = getIpsPatient(bundle);
    expect(patient.name[0]?.family).toBe("García-López");
    expect(patient.name[0]?.given).toEqual(["José", "María"]);
    expect(getIpsAuthor(bundle).address?.[0]?.country).toBe("ES");

    // Conditions: ICD-10 WHO preserved, onsetAge & non-date onsetString logged, date-formatted onsetString mapped
    const problems = getIpsProblems(bundle);
    expect(problems.length).toBe(3);
    expect(problems[0]?.code.coding?.[0]?.system).toBe("http://hl7.org/fhir/sid/icd-10");
    expect(problems[0]?.onsetDateTime).toBeUndefined();
    expect(res.clinicalUnmapped.some((u) => u.resourceType === "Condition" && u.path === "onsetAge" && u.summary?.includes("52"))).toBe(true);
    expect(res.clinicalUnmapped.some((u) => u.resourceType === "Condition" && u.path === "onsetString" && u.summary?.includes("childhood"))).toBe(true);
    expect(problems[2]?.onsetDateTime).toBe("2019-06");

    // MedicationStatement with missing status maps safely to "unknown" (never falsely "active") + effectivePeriod preserved
    const euMed0 = getIpsMedications(bundle)[0];
    expect(euMed0?.status).toBe("unknown");
    if (euMed0 && euMed0.resourceType === "MedicationStatement") {
      expect(euMed0.effectivePeriod).toEqual({ start: "2018-02-01", end: "2026-12-31" });
    } else {
      throw new Error("Expected MedicationStatement");
    }

    // Procedure performedPeriod.start mapped cleanly
    const procedures = getIpsProcedures(bundle);
    expect(procedures.length).toBe(1);
    expect(procedures[0]?.performedDateTime).toBe("2022-05-14T08:00:00+02:00");

    // Device + UDI: mapped device with timingPeriod, UDI & serial logged explicitly
    const devices = getIpsDevices(bundle);
    expect(devices.length).toBe(1);
    expect(devices[0]?.statement.timingPeriod).toEqual({ start: "2022-05-15" });
    expect(res.clinicalUnmapped.some((u) => u.resourceType === "Device" && u.path === "udiCarrier")).toBe(true);
    expect(res.clinicalUnmapped.some((u) => u.resourceType === "Device" && u.path === "serialNumber")).toBe(true);

    // Comparator lab value preserved natively on valueQuantity.comparator (0 unmapped!)
    expect(getIpsResults(bundle)[0]?.valueQuantity).toEqual({
      value: 0.5,
      comparator: "<",
      unit: "mg/L",
      system: "http://unitsofmeasure.org",
      code: "mg/L",
    });
    expect(res.clinicalUnmapped.some((u) => u.path === "valueQuantity.comparator")).toBe(false);

    // Real ips-full.wasm round-trip preserves UTF-8 diacritics verbatim
    const enc = await encodeCodec(mod, res.model);
    const dec = await runCodec(mod, enc.bytes, { readInfo: false });
    const patDec = dec.bundle!.entry.find((e: any) => e.resource?.resourceType === "Patient")?.resource;
    expect(patDec.name[0].family).toBe("García-López");
    expect(patDec.name[0].given).toEqual(["José", "María"]);
  });

  test("stress test 3 (Canadian PS-CA / US Core messy EHR style): RESTful fullUrls, MedicationRequest PRN + oversized note truncation, Immunization CVX+lot, Consent+Flag, additional/extensions narratives, and unsupported Goal/Encounter/DocumentReference/CarePlan", async () => {
    const mod = await loadCodecModule("ips-full");
    const longNote = "Patient instructed to hold dose 48 hours prior to contrast CT; ".repeat(12).trim(); // > 512 UTF-8 bytes
    const caUsIpsBundle = {
      resourceType: "Bundle",
      type: "document",
      timestamp: "2026-04-15T16:20:00-04:00",
      entry: [
        {
          fullUrl: "https://ehr.clinic.example.org/fhir/Composition/ips-901",
          resource: {
            resourceType: "Composition",
            id: "ips-901",
            status: "final",
            text: { status: "extensions", div: "<div>Extension narrative: provincial health summary addendum.</div>" },
            type: { coding: [{ system: "http://loinc.org", code: "60591-5" }] },
            subject: { reference: "https://ehr.clinic.example.org/fhir/Patient/12345" },
            date: "2026-04-15T16:20:00-04:00",
            author: [{ reference: "Organization/org-ca-1" }],
            title: "Patient Summary — Canada (PS-CA)",
            section: [
              {
                code: { coding: [{ system: "http://loinc.org", code: "10160-0" }] },
                entry: [{ reference: "https://ehr.clinic.example.org/fhir/MedicationRequest/mr-77/_history/2" }],
              },
              {
                code: { coding: [{ system: "http://loinc.org", code: "11369-6" }] },
                entry: [{ reference: "Immunization/imm-33" }],
              },
              {
                code: { coding: [{ system: "http://loinc.org", code: "42348-3" }] },
                entry: [{ reference: "Consent/consent-1" }],
              },
              {
                code: { coding: [{ system: "http://loinc.org", code: "104605-1" }] },
                entry: [{ reference: "Flag/flag-1" }],
              },
            ],
          },
        },
        {
          fullUrl: "https://ehr.clinic.example.org/fhir/Patient/12345",
          resource: {
            resourceType: "Patient",
            id: "12345",
            identifier: [
              {
                type: { coding: [{ system: "http://terminology.hl7.org/CodeSystem/v2-0203", code: "MR" }] },
                value: "ON-MRN-12345",
              },
            ],
            name: [{ use: "official", family: "Tremblay", given: ["Chloé"] }],
            gender: "female",
            birthDate: "1985-02-14",
          },
        },
        {
          fullUrl: "https://ehr.clinic.example.org/fhir/Organization/org-ca-1",
          resource: {
            resourceType: "Organization",
            id: "org-ca-1",
            name: "Ottawa Civic Family Health Team",
            address: [{ country: "CA" }],
          },
        },
        {
          fullUrl: "https://ehr.clinic.example.org/fhir/MedicationRequest/mr-77",
          resource: {
            resourceType: "MedicationRequest",
            id: "mr-77",
            status: "active",
            intent: "order",
            text: { status: "additional", div: "<div>Clinical caveat: use inhaler before cold-air exercise.</div>" },
            medicationCodeableConcept: {
              coding: [{ system: "http://www.nlm.nih.gov/research/umls/rxnorm", code: "2103164", display: "albuterol 90 MCG/ACTUAT Metered Dose Inhaler" }],
            },
            subject: { reference: "Patient/12345" },
            authoredOn: "2026-01-10",
            dosageInstruction: [
              {
                text: "2 puffs every 4-6 hours",
                route: { coding: [{ system: "http://snomed.info/sct", code: "447694001", display: "Respiratory tract route" }] },
                asNeededBoolean: true,
              },
            ],
            note: [{ text: longNote }],
          },
        },
        {
          fullUrl: "https://ehr.clinic.example.org/fhir/Immunization/imm-33",
          resource: {
            resourceType: "Immunization",
            id: "imm-33",
            status: "completed",
            vaccineCode: {
              coding: [{ system: "http://hl7.org/fhir/sid/cvx", code: "208", display: "COVID-19, mRNA, LNP-S, PF, 30 mcg/0.3 mL dose" }],
            },
            patient: { reference: "Patient/12345" },
            occurrenceDateTime: "2025-10-18",
            lotNumber: "CVX-LOT-9041B",
          },
        },
        {
          fullUrl: "https://ehr.clinic.example.org/fhir/Consent/consent-1",
          resource: {
            resourceType: "Consent",
            id: "consent-1",
            status: "active",
            scope: { coding: [{ system: "http://terminology.hl7.org/CodeSystem/consentscope", code: "adr" }] },
            category: [{ coding: [{ system: "http://loinc.org", code: "42348-3", display: "Advance directives" }] }],
            patient: { reference: "Patient/12345" },
            dateTime: "2025-03-01",
            policyRule: { text: "Full code; spouse designated as substitute decision maker" },
          },
        },
        {
          fullUrl: "https://ehr.clinic.example.org/fhir/Flag/flag-1",
          resource: {
            resourceType: "Flag",
            id: "flag-1",
            status: "active",
            code: { coding: [{ system: "http://snomed.info/sct", code: "718530001", display: "Difficult airway" }] },
            subject: { reference: "Patient/12345" },
            period: { start: "2024-06-12" },
          },
        },
        {
          fullUrl: "https://ehr.clinic.example.org/fhir/Goal/goal-1",
          resource: {
            resourceType: "Goal",
            id: "goal-1",
            lifecycleStatus: "active",
            description: { text: "Maintain peak flow > 450 L/min" },
            subject: { reference: "Patient/12345" },
          },
        },
        {
          fullUrl: "https://ehr.clinic.example.org/fhir/Encounter/enc-1",
          resource: {
            resourceType: "Encounter",
            id: "enc-1",
            status: "finished",
            class: { code: "AMB" },
            subject: { reference: "Patient/12345" },
          },
        },
        {
          fullUrl: "https://ehr.clinic.example.org/fhir/DocumentReference/doc-1",
          resource: {
            resourceType: "DocumentReference",
            id: "doc-1",
            status: "current",
            type: { text: "Pulmonology Discharge Summary" },
            subject: { reference: "Patient/12345" },
          },
        },
        {
          fullUrl: "https://ehr.clinic.example.org/fhir/CarePlan/cp-1",
          resource: {
            resourceType: "CarePlan",
            id: "cp-1",
            status: "active",
            intent: "plan",
            title: "Asthma Action Plan",
            subject: { reference: "Patient/12345" },
          },
        },
      ],
    };

    const snapshot = JSON.stringify(caUsIpsBundle);
    expect(IPS_FROM_BUNDLE.canProject(caUsIpsBundle)).toBe(95);
    const res = IPS_FROM_BUNDLE.fromBundle(caUsIpsBundle);
    expect(JSON.stringify(caUsIpsBundle)).toBe(snapshot);

    const bundle = getIpsBundle(res.model);
    expect(res.sourceEntries).toBe(11);
    expect(res.mappedEntries).toBe(7); // Composition, Patient, Organization, MedicationRequest, Immunization, Consent, Flag
    expect(getIpsPatient(bundle).identifier?.[0]?.value).toBe("ON-MRN-12345");
    expect(getIpsAuthor(bundle).name).toBe("Ottawa Civic Family Health Team");
    expect(getIpsAuthor(bundle).address?.[0]?.country).toBe("CA");

    // MedicationRequest: PRN asNeededBoolean + clinical note (up to 1024 B) preserved natively alongside dosageInstruction.text
    const caMed0 = getIpsMedications(bundle)[0];
    expect(caMed0?.resourceType).toBe("MedicationRequest");
    if (caMed0 && caMed0.resourceType === "MedicationRequest") {
      expect(caMed0.dosageInstruction?.[0]?.text).toBe("2 puffs every 4-6 hours");
      expect(caMed0.dosageInstruction?.[0]?.asNeededBoolean).toBe(true);
      expect(caMed0.dosageInstruction?.[0]?.route?.coding?.[0]?.code).toBe("447694001");
      expect(caMed0.note?.[0]?.text).toBe(longNote);
    } else {
      throw new Error("Expected MedicationRequest");
    }

    // Immunization, Consent, Flag projected cleanly
    const immunizations = getIpsImmunizations(bundle);
    expect(immunizations[0]?.vaccineCode.coding?.[0]?.code).toBe("208");
    expect(immunizations[0]?.lotNumber).toBe("CVX-LOT-9041B");
    expect(getIpsAdvanceDirectives(bundle)[0]?.policyRule?.text).toContain("substitute decision maker");
    const alerts = getIpsAlerts(bundle);
    expect(alerts[0]?.code.coding?.[0]?.code).toBe("718530001");
    expect(alerts[0]?.period).toEqual({ start: "2024-06-12" });

    // `extensions` narrative routes to structuralIgnored (auto-generated per FHIR narrative-status); `additional` narrative flagged in clinicalUnmapped
    expect(res.structuralIgnored.some((i) => i.resourceType === "Composition" && i.reason.includes("status: extensions"))).toBe(true);
    expect(res.clinicalUnmapped.some((u) => u.resourceType === "Composition" && u.path === "text")).toBe(false);
    expect(res.clinicalUnmapped.some((u) => u.resourceType === "MedicationRequest" && u.reason.includes("status: additional"))).toBe(true);

    // All 4 unsupported resources caught cleanly in clinicalUnmapped
    for (const unsupportedType of ["Goal", "Encounter", "DocumentReference", "CarePlan"]) {
      expect(res.clinicalUnmapped.some((u) => u.resourceType === unsupportedType)).toBe(true);
    }

    // Real ips-full.wasm round-trip succeeds without rejecting anything
    const enc = await encodeCodec(mod, res.model);
    const dec = await runCodec(mod, enc.bytes, { readInfo: false });
    expect(dec.bundle?.resourceType).toBe("Bundle");
  });

  test("stress test 4 (Minimal / Edge-case IPS Bundle): missing Patient.gender, missing Composition.author, empty sections with emptyReason, no-known-allergies, duplicate codings, valueString lab + referenceRange", async () => {
    const mod = await loadCodecModule("ips-full");
    const oversizedVal = "Moderate polymorphonuclear leukocytes seen; ".repeat(15).trim(); // > 512 UTF-8 bytes
    const minimalEdgeBundle = {
      resourceType: "Bundle",
      type: "document",
      timestamp: "2026-04-16",
      entry: [
        {
          fullUrl: "urn:uuid:min-comp",
          resource: {
            resourceType: "Composition",
            status: "final",
            type: { coding: [{ system: "http://loinc.org", code: "60591-5" }] },
            subject: { reference: "urn:uuid:min-pat" },
            date: "2026-04-16",
            // author intentionally omitted!
            title: "Minimal Patient Summary",
            section: [
              {
                title: "Allergies",
                code: { coding: [{ system: "http://loinc.org", code: "48765-2" }] },
                entry: [{ reference: "urn:uuid:min-nka" }],
              },
              {
                title: "Problems",
                code: { coding: [{ system: "http://loinc.org", code: "11450-4" }] },
                emptyReason: {
                  coding: [{ system: "http://terminology.hl7.org/CodeSystem/list-empty-reason", code: "nilknown", display: "Nil Known" }],
                },
              },
              {
                title: "Medications",
                code: { coding: [{ system: "http://loinc.org", code: "10160-0" }] },
                emptyReason: {
                  coding: [{ system: "http://terminology.hl7.org/CodeSystem/list-empty-reason", code: "unavailable", display: "Unavailable" }],
                },
              },
              {
                title: "Results",
                code: { coding: [{ system: "http://loinc.org", code: "30954-2" }] },
                entry: [{ reference: "urn:uuid:min-lab-str" }],
              },
            ],
          },
        },
        {
          fullUrl: "urn:uuid:min-pat",
          resource: {
            resourceType: "Patient",
            name: [{ family: "Nguyen", given: ["Minh"] }],
            // gender intentionally omitted!
            birthDate: "1990-07-08",
          },
        },
        {
          fullUrl: "urn:uuid:min-nka",
          resource: {
            resourceType: "AllergyIntolerance",
            code: {
              coding: [
                {
                  system: "http://hl7.org/fhir/uv/ips/CodeSystem/absent-unknown-uv-ips",
                  code: "no-known-allergies",
                },
                // Intentional duplicate coding (same system+code, with display)
                {
                  system: "http://hl7.org/fhir/uv/ips/CodeSystem/absent-unknown-uv-ips",
                  code: "no-known-allergies",
                  display: "No known allergies",
                },
              ],
            },
            patient: { reference: "urn:uuid:min-pat" },
          },
        },
        {
          fullUrl: "urn:uuid:min-lab-str",
          resource: {
            resourceType: "Observation",
            status: "final",
            code: {
              coding: [
                { system: "http://loinc.org", code: "664-3", display: "Microscopic observation in Specimen by Gram stain" },
                { system: "http://loinc.org", code: "664-3", display: "Microscopic observation in Specimen by Gram stain" },
              ],
            },
            subject: { reference: "urn:uuid:min-pat" },
            effectiveDateTime: "2026-04-15",
            valueString: oversizedVal,
            referenceRange: [{ text: "No organisms seen" }],
          },
        },
      ],
    };

    const snapshot = JSON.stringify(minimalEdgeBundle);
    expect(IPS_FROM_BUNDLE.canProject(minimalEdgeBundle)).toBe(95);
    const res = IPS_FROM_BUNDLE.fromBundle(minimalEdgeBundle);
    expect(JSON.stringify(minimalEdgeBundle)).toBe(snapshot);

    const bundle = getIpsBundle(res.model);
    expect(getIpsPatient(bundle).gender).toBe("unknown");
    expect(getIpsAuthor(bundle).name).toBe("Unknown Author");

    // Empty sections: nilknown -> structuralIgnored; unavailable -> natively captured on Medication List emptyReason (0 unmapped!)
    expect(res.structuralIgnored.some((i) => i.path === "section[1].emptyReason")).toBe(true);
    expect(getIpsSection(bundle, "10160-0")?.emptyReason?.coding?.[0]?.code).toBe("unavailable");
    expect(getIpsSection(bundle, "11450-4")?.emptyReason?.coding?.[0]?.code).toBe("nilknown");
    expect(res.clinicalUnmapped.some((u) => u.path === "section[2].emptyReason")).toBe(false);

    // Duplicate codings deduplicated cleanly to length 1 while retaining display
    const allergies = getIpsAllergies(bundle);
    const results = getIpsResults(bundle);
    expect(allergies[0]?.code.coding?.length).toBe(1);
    expect(allergies[0]?.code.coding?.[0]?.code).toBe("no-known-allergies");
    expect(results[0]?.code.coding?.length).toBe(1);

    // Oversized valueString truncated cleanly + logged; referenceRange natively preserved!
    expect(new TextEncoder().encode(results[0]?.valueString ?? "").length).toBeLessThanOrEqual(512);
    expect(res.clinicalUnmapped.some((u) => u.resourceType === "Observation" && u.path === "valueString" && u.reason.includes("512"))).toBe(true);
    expect(results[0]?.referenceRange).toEqual([{ text: "No organisms seen" }]);
    expect(res.clinicalUnmapped.some((u) => u.resourceType === "Observation" && u.path === "referenceRange")).toBe(false);

    // Real ips-full.wasm round-trip succeeds
    const enc = await encodeCodec(mod, res.model);
    const dec = await runCodec(mod, enc.bytes, { readInfo: false });
    expect(dec.bundle!.resourceType).toBe("Bundle");
  });

  test("Hybrid strict opt-in: standard IPS Bundle best-effort vs shc2-ips-bundle profile & explicit { strict: true } refusal", async () => {
    const mod = await loadCodecModule("ips-full");

    // 1. Standard IPS Bundle (no shc2-ips-bundle profile) with extra Patient.telecom & unmapped DocumentReference -> best-effort succeeds
    const standardIps = {
      resourceType: "Bundle",
      meta: { profile: ["http://hl7.org/fhir/uv/ips/StructureDefinition/Bundle-uv-ips"] },
      type: "document",
      timestamp: "2026-04-16T00:00:00Z",
      entry: [
        {
          fullUrl: "urn:uuid:c1",
          resource: {
            resourceType: "Composition",
            status: "final",
            type: { coding: [{ system: "http://loinc.org", code: "60591-5" }] },
            subject: { reference: "urn:uuid:p1" },
            date: "2026-04-16",
            author: [{ reference: "urn:uuid:o1" }],
            title: "IPS",
          },
        },
        {
          fullUrl: "urn:uuid:p1",
          resource: {
            resourceType: "Patient",
            name: [{ family: "Lee", given: ["Hana"] }],
            gender: "female",
            birthDate: "1988-03-22",
            telecom: [{ system: "phone", value: "555-0100" }],
          },
        },
        {
          fullUrl: "urn:uuid:o1",
          resource: { resourceType: "Organization", name: "Clinic" },
        },
        {
          fullUrl: "urn:uuid:doc1",
          resource: {
            resourceType: "DocumentReference",
            status: "current",
            type: { text: "Consult PDF" },
            subject: { reference: "urn:uuid:p1" },
          },
        },
      ],
    };

    const bestEffort = ipsFromBundle(standardIps);
    expect(bestEffort.clinicalUnmapped.some((u) => u.resourceType === "DocumentReference")).toBe(true);

    // 2. Explicit { strict: true } on standard IPS refuses with FromBundleStrictError
    expect(() => ipsFromBundle(standardIps, { strict: true })).toThrow(FromBundleStrictError);

    // 3. Adding SHC2_IPS_BUNDLE_PROFILE (unversioned OR versioned) auto-activates strict mode even without opts!
    const taggedUnversioned = structuredClone(standardIps);
    taggedUnversioned.meta.profile = [SHC2_IPS_BUNDLE_PROFILE];
    expect(() => ipsFromBundle(taggedUnversioned)).toThrow(FromBundleStrictError);

    const taggedVersioned = structuredClone(standardIps);
    taggedVersioned.meta.profile = [`${SHC2_IPS_BUNDLE_PROFILE}|0.1.0`];
    expect(() => ipsFromBundle(taggedVersioned)).toThrow(FromBundleStrictError);

    // 4. Positive closed-profile fixtures & all 5 clinical showcase decoded Bundles pass strict with 0 clinicalUnmapped
    for (const fixturePath of [
      "codecs/ips-full/profiles/fixtures/positive/pos-comprehensive-resource-n.json",
      "codecs/ips-full/profiles/fixtures/positive/pos-minimal-empty-urn-uuid.json",
    ]) {
      const b = loadJson(fixturePath);
      const r = ipsFromBundle(b, { strict: true });
      expect(r.clinicalUnmapped).toEqual([]);
      const enc = await encodeCodec(mod, r.model);
      const dec = await runCodec(mod, enc.bytes, { readInfo: false });
      expect(ipsFromBundle(dec.bundle!, { strict: true }).clinicalUnmapped).toEqual([]);
    }

    for (const examplePath of [
      "codecs/ips-full/examples/us-polypharmacy-ips.json",
      "codecs/ips-full/examples/ed-trauma-transfer.json",
      "codecs/ips-full/examples/oncology-traveler.json",
      "codecs/ips-full/examples/hybrid-ips-with-shlink.json",
      "codecs/ips-full/examples/epatient-dave.json",
    ]) {
      const m = loadJson(examplePath);
      const enc = await encodeCodec(mod, m);
      const dec = await runCodec(mod, enc.bytes, { readInfo: false });
      const proj = ipsFromBundle(dec.bundle!, { strict: true });
      expect(proj.clinicalUnmapped).toEqual([]);
    }
  }, 180_000);
});

describe("bp-smbp fromBundle processor", () => {
  test("round-trips decoded FHIR Bundles from real bp-smbp examples through bp-smbp.wasm", async () => {
    const mod = await loadCodecModule("bp-smbp");
    const examples = [
      "codecs/bp-smbp/examples/minimal-7d.json",
      "codecs/bp-smbp/examples/controlled-30d.json",
      "codecs/bp-smbp/examples/pregnancy-preeclampsia-watch.json",
    ];

    for (const relPath of examples) {
      const origModel = loadJson(relPath);
      const { shlink: _shlink, ...clinicalOnly } = origModel;
      const enc1 = await encodeCodec(mod, origModel);
      const encClinical = await encodeCodec(mod, clinicalOnly);

      const dec1 = await runCodec(mod, enc1.bytes, { readInfo: false });
      const bundle = dec1.bundle!;
      const snapshot = JSON.stringify(bundle);

      expect(BP_SMBP_FROM_BUNDLE.canProject(bundle)).toBeGreaterThanOrEqual(90);
      expect(IPS_FROM_BUNDLE.canProject(bundle)).toBe(0);
      expect(CGM_AGP_FROM_BUNDLE.canProject(bundle)).toBe(0);

      const projected = BP_SMBP_FROM_BUNDLE.fromBundle(bundle);
      expect(JSON.stringify(bundle)).toBe(snapshot);
      expect(projected.clinicalUnmapped).toEqual([]);
      expect(projected.structuralIgnored.some((i) => i.reason.includes("Derived BP summary"))).toBe(true);
      expect(getBpReadings(projected.model).length).toBe(getBpReadings(origModel).length);

      const enc2 = await encodeCodec(mod, projected.model);
      expect(enc2.bytes.length).toBe(encClinical.bytes.length);
    }
  }, 180_000);

  test("handles messy US Core BP Bundle with standing posture, standalone HR, Goal, additional narrative, and unmapped Condition", async () => {
    const mod = await loadCodecModule("bp-smbp");
    const messyBpBundle = {
      resourceType: "Bundle",
      type: "collection",
      entry: [
        {
          fullUrl: "urn:uuid:pat-bp",
          resource: {
            resourceType: "Patient",
            name: [{ family: "Chen", given: ["Maya"] }],
            birthDate: "1982-07-19",
            gender: "female",
          },
        },
        {
          fullUrl: "urn:uuid:dev-bp",
          resource: {
            resourceType: "Device",
            manufacturer: "OMRON",
            modelNumber: "BP7450",
            deviceName: [{ name: "Omron 10 Series", type: "user-friendly-name" }],
          },
        },
        {
          fullUrl: "urn:uuid:goal-bp",
          resource: {
            resourceType: "Goal",
            lifecycleStatus: "active",
            description: { text: "Home BP target" },
            subject: { reference: "urn:uuid:pat-bp" },
            target: [
              {
                measure: { coding: [{ system: "http://loinc.org", code: "8480-6" }] },
                detailQuantity: { value: 130, unit: "mmHg" },
              },
              {
                measure: { coding: [{ system: "http://loinc.org", code: "8462-4" }] },
                detailQuantity: { value: 80, unit: "mmHg" },
              },
            ],
          },
        },
        {
          fullUrl: "urn:uuid:bp-avg",
          resource: {
            resourceType: "Observation",
            status: "final",
            code: { coding: [{ system: "http://loinc.org", code: "96607-7", display: "Mean BP" }] },
            effectivePeriod: { start: "2026-04-01T08:00:00-05:00", end: "2026-04-02T08:00:00-05:00" },
            component: [
              { code: { coding: [{ system: "http://loinc.org", code: "96608-5" }] }, valueQuantity: { value: 124 } },
              { code: { coding: [{ system: "http://loinc.org", code: "96609-3" }] }, valueQuantity: { value: 78 } },
            ],
          },
        },
        {
          fullUrl: "urn:uuid:bp-2",
          resource: {
            resourceType: "Observation",
            status: "final",
            text: { status: "additional", div: "<div>Felt lightheaded upon standing.</div>" },
            code: { coding: [{ system: "http://loinc.org", code: "85354-9" }] },
            subject: { reference: "urn:uuid:pat-bp" },
            effectiveDateTime: "2026-04-02T08:05:00-05:00",
            device: { reference: "urn:uuid:dev-bp" },
            bodySite: { coding: [{ system: "http://snomed.info/sct", code: "368208006", display: "Left upper arm" }] },
            component: [
              { code: { coding: [{ system: "http://loinc.org", code: "8480-6" }] }, valueQuantity: { value: 118, unit: "mmHg" } },
              { code: { coding: [{ system: "http://loinc.org", code: "8462-4" }] }, valueQuantity: { value: 74, unit: "mmHg" } },
              {
                code: { coding: [{ system: "http://loinc.org", code: "8361-8" }] },
                valueCodeableConcept: { coding: [{ system: "http://snomed.info/sct", code: "10904000", display: "Standing" }] },
              },
            ],
          },
        },
        {
          fullUrl: "urn:uuid:bp-1",
          resource: {
            resourceType: "Observation",
            status: "final",
            code: { coding: [{ system: "http://loinc.org", code: "55284-4" }] },
            subject: { reference: "urn:uuid:pat-bp" },
            effectiveDateTime: "2026-04-01T08:00:00-05:00",
            bodySite: { coding: [{ system: "http://snomed.info/sct", code: "368208006" }] },
            component: [
              { code: { coding: [{ system: "http://loinc.org", code: "8480-6" }] }, valueQuantity: { value: 130, unit: "mmHg" } },
              { code: { coding: [{ system: "http://loinc.org", code: "8462-4" }] }, valueQuantity: { value: 82, unit: "mmHg" } },
            ],
            note: [{ text: "Rested 5 min" }],
          },
        },
        {
          fullUrl: "urn:uuid:hr-1",
          resource: {
            resourceType: "Observation",
            status: "final",
            code: { coding: [{ system: "http://loinc.org", code: "8867-4", display: "Heart rate" }] },
            subject: { reference: "urn:uuid:pat-bp" },
            effectiveDateTime: "2026-04-01T08:00:00-05:00",
            valueQuantity: { value: 66, unit: "/min" },
          },
        },
        {
          fullUrl: "urn:uuid:cond-extra",
          resource: {
            resourceType: "Condition",
            subject: { reference: "urn:uuid:pat-bp" },
            code: { text: "Essential hypertension" },
          },
        },
      ],
    };

    const snapshot = JSON.stringify(messyBpBundle);
    expect(BP_SMBP_FROM_BUNDLE.canProject(messyBpBundle)).toBeGreaterThanOrEqual(70);

    const res = BP_SMBP_FROM_BUNDLE.fromBundle(messyBpBundle);
    expect(JSON.stringify(messyBpBundle)).toBe(snapshot);

    const readings = getBpReadings(res.model).map(getBpReadingFields);
    expect(readings.length).toBe(2);
    expect(readings[0]!.time.endsWith("-05:00")).toBe(true);
    expect(getBpTargetValues(res.model)).toEqual({ systolicMmHg: 130, diastolicMmHg: 80 });
    expect(readings[0]!.bodySiteCode).toBe("368208006");
    expect(readings[1]!.bodySiteCode).toBe("368208006");
    // Chronologically sorted: 2026-04-01 first, 2026-04-02 second
    expect(readings[0]!.time).toBe("2026-04-01T08:00:00-05:00");
    expect(readings[0]!.heartRateBpm).toBe(66);
    expect(readings[1]!.time).toBe("2026-04-02T08:05:00-05:00");
    expect(readings[1]!.postureCode).toBe("10904000");

    // Derived average BP has mismatched effectivePeriod (08:00 vs 08:05), so verifyDerivedSummary flags it in clinicalUnmapped instead of silently ignoring it
    expect(res.structuralIgnored.some((i) => i.entryIndex === 3)).toBe(false);
    expect(
      res.clinicalUnmapped.some((u) => u.entryIndex === 3 && u.resourceType === "Observation" && u.path === "effectivePeriod"),
    ).toBe(true);
    expect(res.clinicalUnmapped.some((u) => u.resourceType === "Condition")).toBe(true);
    expect(
      res.clinicalUnmapped.some(
        (u) => u.resourceType === "Observation" && u.path === "text" && u.summary?.includes("lightheaded"),
      ),
    ).toBe(true);

    const enc = await encodeCodec(mod, res.model);
    expect(enc.bytes.length).toBeGreaterThan(0);
  });
});

describe("cgm-agp fromBundle processor", () => {
  test("round-trips decoded FHIR Bundles from real cgm-agp examples through cgm-agp.wasm", async () => {
    const mod = await loadCodecModule("cgm-agp");
    const examples = [
      "codecs/cgm-agp/examples/clinic-3d-compact.json",
      "codecs/cgm-agp/examples/libre-7d-exact.json",
    ];

    for (const relPath of examples) {
      const origModel = loadJson(relPath);
      const enc1 = await encodeCodec(mod, origModel);

      const dec1 = await runCodec(mod, enc1.bytes, { readInfo: false });
      const bundle = dec1.bundle!;
      const snapshot = JSON.stringify(bundle);

      expect(CGM_AGP_FROM_BUNDLE.canProject(bundle)).toBeGreaterThanOrEqual(90);
      expect(IPS_FROM_BUNDLE.canProject(bundle)).toBe(0);
      expect(BP_SMBP_FROM_BUNDLE.canProject(bundle)).toBe(0);

      const projected = CGM_AGP_FROM_BUNDLE.fromBundle(bundle);
      expect(JSON.stringify(bundle)).toBe(snapshot);
      expect(projected.clinicalUnmapped).toEqual([]);
      // All 7 codec-derived AGP summary Observations go into structuralIgnored
      const ignoredSummaries = projected.structuralIgnored.filter((i) =>
        i.reason.includes("Derived CGM/AGP summary"),
      );
      expect(ignoredSummaries.length).toBe(7);
      const projReadings = extractCgmReadings(projected.model);
      const origReadings = extractCgmReadings(origModel);
      expect(projReadings.length).toBe(origReadings.length);
      expect(inferCgmPrecisionAndInterval(projReadings.map((r) => r.time)).nominalIntervalMin).toBe(
        inferCgmPrecisionAndInterval(origReadings.map((r) => r.time)).nominalIntervalMin,
      );

      const enc2 = await encodeCodec(mod, projected.model);
      expect(Buffer.from(enc2.bytes).equals(Buffer.from(enc1.bytes))).toBe(true);
    }
  }, 180_000);

  test("handles messy HL7 CGM IG Bundle: mg/dL + mmol/L conversion, AGP summaries, additional narrative, and unmapped MedicationRequest", async () => {
    const mod = await loadCodecModule("cgm-agp");
    const messyCgmBundle = {
      resourceType: "Bundle",
      type: "collection",
      entry: [
        {
          fullUrl: "urn:uuid:pat-cgm",
          resource: {
            resourceType: "Patient",
            name: [{ family: "Alvarez", given: ["Luis"] }],
            birthDate: "1991-03-22",
            gender: "male", // intentionally ignored by CgmPatient schema (no extra key!)
          },
        },
        {
          fullUrl: "urn:uuid:dev-cgm",
          resource: {
            resourceType: "Device",
            deviceName: [{ name: "Dexcom G7", type: "user-friendly-name" }],
            serialNumber: "DX7-88120",
          },
        },
        {
          fullUrl: "urn:uuid:agp-mean",
          resource: {
            resourceType: "Observation",
            status: "final",
            code: { coding: [{ system: "http://loinc.org", code: "97507-8", display: "Mean glucose" }] },
            effectivePeriod: { start: "2026-04-01T08:00:00Z", end: "2026-04-01T08:15:00Z" },
            valueQuantity: { value: 118, unit: "mg/dL" },
          },
        },
        {
          fullUrl: "urn:uuid:agp-gmi",
          resource: {
            resourceType: "Observation",
            status: "final",
            code: { coding: [{ system: "http://loinc.org", code: "97506-0", display: "GMI" }] },
            valueQuantity: { value: 6.1, unit: "%" },
          },
        },
        {
          fullUrl: "urn:uuid:g-3",
          resource: {
            resourceType: "Observation",
            status: "final",
            code: { coding: [{ system: "http://loinc.org", code: "14745-4" }] },
            subject: { reference: "urn:uuid:pat-cgm" },
            effectiveDateTime: "2026-04-01T08:15:00Z",
            valueQuantity: { value: 7.0, unit: "mmol/L", code: "mmol/L" }, // 7.0 * 18.0182 = 126
          },
        },
        {
          fullUrl: "urn:uuid:g-1",
          resource: {
            resourceType: "Observation",
            status: "final",
            text: { status: "additional", div: "<div>Post-breakfast rise noted by patient.</div>" },
            code: { coding: [{ system: "http://loinc.org", code: "99504-3" }] },
            subject: { reference: "urn:uuid:pat-cgm" },
            effectiveDateTime: "2026-04-01T08:00:00Z",
            device: { reference: "urn:uuid:dev-cgm" },
            valueQuantity: { value: 108, unit: "mg/dL", code: "mg/dL" },
          },
        },
        {
          fullUrl: "urn:uuid:g-2",
          resource: {
            resourceType: "Observation",
            status: "final",
            code: { coding: [{ system: "http://loinc.org", code: "105272-9" }] },
            subject: { reference: "urn:uuid:pat-cgm" },
            effectiveDateTime: "2026-04-01T08:05:00Z",
            valueQuantity: { value: 6.2, unit: "mmol/L", code: "mmol/L" }, // 6.2 * 18.0182 = 112
          },
        },
        {
          fullUrl: "urn:uuid:g-4",
          resource: {
            resourceType: "Observation",
            status: "final",
            code: { coding: [{ system: "http://loinc.org", code: "99504-3" }] },
            subject: { reference: "urn:uuid:pat-cgm" },
            effectiveDateTime: "2026-04-01T08:10:00Z",
            valueQuantity: { value: 119, unit: "mg/dL", code: "mg/dL" },
          },
        },
        {
          fullUrl: "urn:uuid:medreq-extra",
          resource: {
            resourceType: "MedicationRequest",
            status: "active",
            subject: { reference: "urn:uuid:pat-cgm" },
            medicationCodeableConcept: { text: "Insulin lispro" },
          },
        },
      ],
    };

    const snapshot = JSON.stringify(messyCgmBundle);
    expect(CGM_AGP_FROM_BUNDLE.canProject(messyCgmBundle)).toBeGreaterThanOrEqual(80);

    const res = CGM_AGP_FROM_BUNDLE.fromBundle(messyCgmBundle);
    expect(JSON.stringify(messyCgmBundle)).toBe(snapshot);

    const cgmReadings = extractCgmReadings(res.model);
    const inferred = inferCgmPrecisionAndInterval(cgmReadings.map((r) => r.time));
    expect(inferred.utcOffset).toBe("+00:00");
    expect(inferred.timePrecision).toBe("minute");
    expect(inferred.nominalIntervalMin).toBe(5);
    expect(cgmReadings).toEqual([
      { time: "2026-04-01T08:00:00+00:00", mgdl: 108 },
      { time: "2026-04-01T08:05:00+00:00", mgdl: 112 },
      { time: "2026-04-01T08:10:00+00:00", mgdl: 119 },
      { time: "2026-04-01T08:15:00+00:00", mgdl: 126 },
    ]);

    // Both AGP summaries lack a patient subject (and agp-mean diverges from 116.3 mg/dL), so they are flagged in clinicalUnmapped instead of silently ignored
    expect(res.structuralIgnored.filter((i) => i.reason.includes("Derived CGM/AGP summary")).length).toBe(0);
    expect(
      res.clinicalUnmapped.filter((u) => u.resourceType === "Observation" && u.path === "subject").length,
    ).toBe(2);
    // Additional narrative + MedicationRequest flagged in clinicalUnmapped
    expect(res.clinicalUnmapped.some((u) => u.resourceType === "MedicationRequest")).toBe(true);
    expect(
      res.clinicalUnmapped.some(
        (u) => u.resourceType === "Observation" && u.path === "text" && u.summary?.includes("Post-breakfast"),
      ),
    ).toBe(true);

    const enc = await encodeCodec(mod, res.model);
    expect(enc.bytes.length).toBeGreaterThan(0);
  });
});

describe("clinical-safety guardrails: single-patient scope & exact-match status", () => {
  const makePatient = (id: string, family: string, given: string, mrn?: string) => ({
    fullUrl: `urn:uuid:${id}`,
    resource: {
      resourceType: "Patient",
      id,
      ...(mrn ? { identifier: [{ system: "https://hosp.example/mrn", value: mrn }] } : {}),
      name: [{ family, given: [given] }],
      birthDate: "1980-01-01",
      gender: "female",
    },
  });

  const makeBpObs = (opts: {
    id: string;
    sys: number;
    dia: number;
    time: string;
    status?: string;
    subject?: Record<string, unknown>;
  }) => ({
    fullUrl: `urn:uuid:${opts.id}`,
    resource: {
      resourceType: "Observation",
      id: opts.id,
      ...(opts.status !== undefined ? { status: opts.status } : {}),
      code: { coding: [{ system: "http://loinc.org", code: "85354-9", display: "Blood pressure panel" }] },
      ...(opts.subject !== undefined ? { subject: opts.subject } : {}),
      effectiveDateTime: opts.time,
      component: [
        { code: { coding: [{ system: "http://loinc.org", code: "8480-6" }] }, valueQuantity: { value: opts.sys, unit: "mmHg", code: "mm[Hg]" } },
        { code: { coding: [{ system: "http://loinc.org", code: "8462-4" }] }, valueQuantity: { value: opts.dia, unit: "mmHg", code: "mm[Hg]" } },
      ],
    },
  });

  const makeHrObs = (opts: {
    id: string;
    bpm: number;
    time: string;
    status?: string;
    subject?: Record<string, unknown>;
  }) => ({
    fullUrl: `urn:uuid:${opts.id}`,
    resource: {
      resourceType: "Observation",
      id: opts.id,
      ...(opts.status !== undefined ? { status: opts.status } : {}),
      code: { coding: [{ system: "http://loinc.org", code: "8867-4", display: "Heart rate" }] },
      ...(opts.subject !== undefined ? { subject: opts.subject } : {}),
      effectiveDateTime: opts.time,
      valueQuantity: { value: opts.bpm, unit: "/min", code: "/min" },
    },
  });

  const makeGlucoseObs = (opts: {
    id: string;
    mgdl: number;
    time: string;
    status?: string;
    subject?: Record<string, unknown>;
  }) => ({
    fullUrl: `urn:uuid:${opts.id}`,
    resource: {
      resourceType: "Observation",
      id: opts.id,
      ...(opts.status !== undefined ? { status: opts.status } : {}),
      code: { coding: [{ system: "http://loinc.org", code: "99504-3", display: "Glucose [Mass/volume] in Interstitial fluid" }] },
      ...(opts.subject !== undefined ? { subject: opts.subject } : {}),
      effectiveDateTime: opts.time,
      valueQuantity: { value: opts.mgdl, unit: "mg/dL", code: "mg/dL" },
    },
  });

  test("1. Multi-patient BP Bundle (both Patient entry orders) is hard-refused by canProject and fromBundle", () => {
    const patAlpha = makePatient("alpha", "Alpha", "Alice");
    const patBeta = makePatient("beta", "Beta", "Bob");
    const obsAlpha = makeBpObs({
      id: "bp-alpha",
      sys: 120,
      dia: 80,
      time: "2026-04-01T08:00:00Z",
      status: "final",
      subject: { reference: "Patient/alpha" },
    });
    const obsBeta = makeBpObs({
      id: "bp-beta",
      sys: 190,
      dia: 110,
      time: "2026-04-01T09:00:00Z",
      status: "final",
      subject: { reference: "Patient/beta" },
    });

    const bundleAlphaFirst = {
      resourceType: "Bundle",
      type: "collection",
      entry: [patAlpha, patBeta, obsAlpha, obsBeta],
    };
    const bundleBetaFirst = {
      resourceType: "Bundle",
      type: "collection",
      entry: [patBeta, patAlpha, obsAlpha, obsBeta],
    };

    for (const b of [bundleAlphaFirst, bundleBetaFirst]) {
      expect(BP_SMBP_FROM_BUNDLE.canProject(b)).toBe(0);
      expect(() => BP_SMBP_FROM_BUNDLE.fromBundle(b)).toThrow(/Multi-patient/i);
    }
  });

  test("2. Multi-patient CGM Bundle (both Patient entry orders) is hard-refused by canProject and fromBundle", () => {
    const patAlpha = makePatient("alpha", "Alpha", "Alice");
    const patBeta = makePatient("beta", "Beta", "Bob");
    const gAlpha = makeGlucoseObs({
      id: "g-alpha",
      mgdl: 120,
      time: "2026-04-01T08:00:00Z",
      status: "final",
      subject: { reference: "Patient/alpha" },
    });
    const gBeta = makeGlucoseObs({
      id: "g-beta",
      mgdl: 190,
      time: "2026-04-01T08:05:00Z",
      status: "final",
      subject: { reference: "Patient/beta" },
    });

    const bundleAlphaFirst = {
      resourceType: "Bundle",
      type: "collection",
      entry: [patAlpha, patBeta, gAlpha, gBeta],
    };
    const bundleBetaFirst = {
      resourceType: "Bundle",
      type: "collection",
      entry: [patBeta, patAlpha, gAlpha, gBeta],
    };

    for (const b of [bundleAlphaFirst, bundleBetaFirst]) {
      expect(CGM_AGP_FROM_BUNDLE.canProject(b)).toBe(0);
      expect(() => CGM_AGP_FROM_BUNDLE.fromBundle(b)).toThrow(/Multi-patient/i);
    }
  });

  test("3. Multi-patient IPS Bundle (2 Patients OR 1 Patient + mismatched Condition/Observation ref) is hard-refused", () => {
    const patAlpha = makePatient("alpha", "Alpha", "Alice");
    const patBeta = makePatient("beta", "Beta", "Bob");
    const comp = {
      fullUrl: "urn:uuid:comp-alpha",
      resource: {
        resourceType: "Composition",
        status: "final",
        type: { coding: [{ system: "http://loinc.org", code: "60591-5" }] },
        subject: { reference: "Patient/alpha" },
        date: "2026-04-10",
        title: "Patient Summary",
      },
    };
    const condBeta = {
      fullUrl: "urn:uuid:cond-beta",
      resource: {
        resourceType: "Condition",
        code: { text: "Hypertension" },
        subject: { reference: "Patient/beta" },
      },
    };

    const twoPatientsBundle = {
      resourceType: "Bundle",
      type: "document",
      entry: [comp, patAlpha, patBeta],
    };
    expect(IPS_FROM_BUNDLE.canProject(twoPatientsBundle)).toBe(0);
    expect(() => IPS_FROM_BUNDLE.fromBundle(twoPatientsBundle)).toThrow(/Multi-patient/i);

    const mismatchedRefBundle = {
      resourceType: "Bundle",
      type: "document",
      entry: [comp, patAlpha, condBeta],
    };
    expect(IPS_FROM_BUNDLE.canProject(mismatchedRefBundle)).toBe(0);
    expect(() => IPS_FROM_BUNDLE.fromBundle(mismatchedRefBundle)).toThrow(/Multi-patient|mismatched subject/i);
  });

  test("4. Unbundled external multi-patient refs, non-Patient subjects (Group/Location/RelatedPerson), and identifier mismatch are refused", () => {
    // 0 Patients, 2 distinct external Patient refs -> refused
    const externalMultiBp = {
      resourceType: "Bundle",
      type: "collection",
      entry: [
        makeBpObs({ id: "bp-1", sys: 120, dia: 80, time: "2026-04-01T08:00:00Z", status: "final", subject: { reference: "Patient/alpha" } }),
        makeBpObs({ id: "bp-2", sys: 185, dia: 105, time: "2026-04-01T09:00:00Z", status: "final", subject: { reference: "Patient/beta" } }),
      ],
    };
    expect(BP_SMBP_FROM_BUNDLE.canProject(externalMultiBp)).toBe(0);
    expect(() => BP_SMBP_FROM_BUNDLE.fromBundle(externalMultiBp)).toThrow(/multiple distinct subjects/i);

    // 1 Patient + external ref to Patient/beta -> refused
    const onePatMismatchedCgm = {
      resourceType: "Bundle",
      type: "collection",
      entry: [
        makePatient("alpha", "Alpha", "Alice"),
        makeGlucoseObs({ id: "g-1", mgdl: 120, time: "2026-04-01T08:00:00Z", status: "final", subject: { reference: "Patient/alpha" } }),
        makeGlucoseObs({ id: "g-2", mgdl: 190, time: "2026-04-01T08:05:00Z", status: "final", subject: { reference: "Patient/beta" } }),
      ],
    };
    expect(CGM_AGP_FROM_BUNDLE.canProject(onePatMismatchedCgm)).toBe(0);
    expect(() => CGM_AGP_FROM_BUNDLE.fromBundle(onePatMismatchedCgm)).toThrow(/mismatched subject/i);

    // Non-Patient subject reference (Group/1, Location/1, RelatedPerson/1) -> refused
    for (const nonPatRef of ["Group/1", "Location/1", "RelatedPerson/1"]) {
      const nonPatBundle = {
        resourceType: "Bundle",
        type: "collection",
        entry: [
          makeBpObs({ id: "bp-1", sys: 120, dia: 80, time: "2026-04-01T08:00:00Z", status: "final", subject: { reference: nonPatRef } }),
        ],
      };
      expect(BP_SMBP_FROM_BUNDLE.canProject(nonPatBundle)).toBe(0);
      expect(() => BP_SMBP_FROM_BUNDLE.fromBundle(nonPatBundle)).toThrow(/non-Patient/i);
    }

    // Mismatched Reference.identifier against bundled Patient -> refused
    const mismatchedIdentBundle = {
      resourceType: "Bundle",
      type: "collection",
      entry: [
        makePatient("alpha", "Alpha", "Alice", "MRN-111"),
        makeBpObs({
          id: "bp-1",
          sys: 120,
          dia: 80,
          time: "2026-04-01T08:00:00Z",
          status: "final",
          subject: { identifier: { system: "https://hosp.example/mrn", value: "MRN-999" } },
        }),
      ],
    };
    expect(BP_SMBP_FROM_BUNDLE.canProject(mismatchedIdentBundle)).toBe(0);
    expect(() => BP_SMBP_FROM_BUNDLE.fromBundle(mismatchedIdentBundle)).toThrow(/identifier/i);

    // Positive control: completely anonymous Bundle (0 Patients, 0 subject refs) is STILL allowed
    const anonymousBp = {
      resourceType: "Bundle",
      type: "collection",
      entry: [
        makeBpObs({ id: "bp-1", sys: 120, dia: 80, time: "2026-04-01T08:00:00Z", status: "final" }),
      ],
    };
    expect(BP_SMBP_FROM_BUNDLE.canProject(anonymousBp)).toBeGreaterThanOrEqual(90);
    expect(getBpReadings(BP_SMBP_FROM_BUNDLE.fromBundle(anonymousBp).model).length).toBe(1);

    // Positive control: 0 Patients, all observations share the same external subject ref -> allowed
    const singleExternalBp = {
      resourceType: "Bundle",
      type: "collection",
      entry: [
        makeBpObs({ id: "bp-1", sys: 120, dia: 80, time: "2026-04-01T08:00:00Z", status: "final", subject: { reference: "Patient/alpha" } }),
        makeBpObs({ id: "bp-2", sys: 126, dia: 82, time: "2026-04-01T09:00:00Z", status: "final", subject: { reference: "Patient/alpha" } }),
      ],
    };
    expect(BP_SMBP_FROM_BUNDLE.canProject(singleExternalBp)).toBeGreaterThanOrEqual(90);
    expect(getBpReadings(BP_SMBP_FROM_BUNDLE.fromBundle(singleExternalBp).model).length).toBe(2);
  });

  test("5. Missing or display-only subject in single-Patient Bundle is excluded and logged in clinicalUnmapped", async () => {
    const bpMod = await loadCodecModule("bp-smbp");
    const bundle = {
      resourceType: "Bundle",
      type: "collection",
      entry: [
        makePatient("alpha", "Alpha", "Alice"),
        makeBpObs({ id: "bp-good", sys: 120, dia: 80, time: "2026-04-01T08:00:00Z", status: "final", subject: { reference: "Patient/alpha" } }),
        makeBpObs({ id: "bp-missing-subj", sys: 190, dia: 110, time: "2026-04-01T09:00:00Z", status: "final" }),
        makeBpObs({ id: "bp-display-only", sys: 200, dia: 115, time: "2026-04-01T10:00:00Z", status: "final", subject: { display: "Beta" } }),
      ],
    };

    expect(BP_SMBP_FROM_BUNDLE.canProject(bundle)).toBeGreaterThanOrEqual(75);
    const res = BP_SMBP_FROM_BUNDLE.fromBundle(bundle);
    const bpReadings = getBpReadings(res.model).map(getBpReadingFields);
    expect(bpReadings.length).toBe(1);
    expect(bpReadings[0]!.systolicMmHg).toBe(120);
    const subjUnmapped = res.clinicalUnmapped.filter((u) => u.path === "subject");
    expect(subjUnmapped.length).toBe(2);
    expect(subjUnmapped.map((u) => u.entryIndex).sort()).toEqual([2, 3]);

    // Encode/decode through bp-smbp.wasm and confirm derived mean systolic is 120 (never contaminated)
    const enc = await encodeCodec(bpMod, res.model);
    const dec = await runCodec(bpMod, enc.bytes, { readInfo: false });
    const meanObs = dec.bundle!.entry.find(
      (e: any) => e.resource?.resourceType === "Observation" && e.resource.code?.coding?.some((c: any) => c.code === "96607-7"),
    )?.resource;
    const meanSys = meanObs.component.find((c: any) => c.code?.coding?.some((x: any) => x.code === "96608-5")).valueQuantity.value;
    expect(meanSys).toBe(120);

    // IPS: missing patient on AllergyIntolerance & missing subject on Condition / Observation are excluded & logged
    const ipsBundle = {
      resourceType: "Bundle",
      type: "document",
      entry: [
        {
          fullUrl: "urn:uuid:comp-1",
          resource: {
            resourceType: "Composition",
            status: "final",
            type: { coding: [{ system: "http://loinc.org", code: "60591-5" }] },
            subject: { reference: "Patient/alpha" },
            date: "2026-04-10",
            title: "Patient Summary",
          },
        },
        makePatient("alpha", "Alpha", "Alice"),
        {
          fullUrl: "urn:uuid:allergy-nosubj",
          resource: {
            resourceType: "AllergyIntolerance",
            code: { text: "Penicillin" },
          },
        },
        {
          fullUrl: "urn:uuid:cond-display",
          resource: {
            resourceType: "Condition",
            code: { text: "Asthma" },
            subject: { display: "Someone Else" },
          },
        },
        {
          fullUrl: "urn:uuid:lab-good",
          resource: {
            resourceType: "Observation",
            status: "final",
            code: { coding: [{ system: "http://loinc.org", code: "718-7", display: "Hemoglobin" }] },
            subject: { reference: "Patient/alpha" },
            effectiveDateTime: "2026-04-10",
            valueQuantity: { value: 13.5, unit: "g/dL", code: "g/dL" },
          },
        },
      ],
    };
    const ipsRes = IPS_FROM_BUNDLE.fromBundle(ipsBundle);
    const ipsOut = getIpsBundle(ipsRes.model);
    expect(getIpsAllergies(ipsOut)).toEqual([]);
    expect(getIpsProblems(ipsOut)).toEqual([]);
    expect(getIpsResults(ipsOut).length).toBe(1);
    expect(ipsRes.clinicalUnmapped.some((u) => u.resourceType === "AllergyIntolerance" && u.path === "patient")).toBe(true);
    expect(ipsRes.clinicalUnmapped.some((u) => u.resourceType === "Condition" && u.path === "subject")).toBe(true);
  });

  test("6. Standalone HR join safety (bp-smbp): non-final or missing-subject HR is NOT joined & logged; mismatched-patient HR refuses Bundle", () => {
    for (const badHr of [
      makeHrObs({ id: "hr-err", bpm: 99, time: "2026-04-01T08:00:00Z", status: "entered-in-error", subject: { reference: "Patient/alpha" } }),
      makeHrObs({ id: "hr-prelim", bpm: 99, time: "2026-04-01T08:00:00Z", status: "preliminary", subject: { reference: "Patient/alpha" } }),
      makeHrObs({ id: "hr-amended", bpm: 99, time: "2026-04-01T08:00:00Z", status: "amended", subject: { reference: "Patient/alpha" } }),
      makeHrObs({ id: "hr-nosubj", bpm: 99, time: "2026-04-01T08:00:00Z", status: "final" }),
    ]) {
      const b = {
        resourceType: "Bundle",
        type: "collection",
        entry: [
          makePatient("alpha", "Alpha", "Alice"),
          makeBpObs({ id: "bp-1", sys: 120, dia: 80, time: "2026-04-01T08:00:00Z", status: "final", subject: { reference: "Patient/alpha" } }),
          badHr,
        ],
      };
      const res = BP_SMBP_FROM_BUNDLE.fromBundle(b);
      const bpReadings = getBpReadings(res.model).map(getBpReadingFields);
      expect(bpReadings.length).toBe(1);
      expect(bpReadings[0]!.heartRateBpm).toBeUndefined();
      expect(res.clinicalUnmapped.some((u) => u.entryIndex === 2 && (u.path === "status" || u.path === "subject"))).toBe(true);
    }

    // Standalone HR referencing Patient/beta -> whole Bundle hard-refused
    const crossPatientHrBundle = {
      resourceType: "Bundle",
      type: "collection",
      entry: [
        makePatient("alpha", "Alpha", "Alice"),
        makeBpObs({ id: "bp-1", sys: 120, dia: 80, time: "2026-04-01T08:00:00Z", status: "final", subject: { reference: "Patient/alpha" } }),
        makeHrObs({ id: "hr-beta", bpm: 88, time: "2026-04-01T08:00:00Z", status: "final", subject: { reference: "Patient/beta" } }),
      ],
    };
    expect(BP_SMBP_FROM_BUNDLE.canProject(crossPatientHrBundle)).toBe(0);
    expect(() => BP_SMBP_FROM_BUNDLE.fromBundle(crossPatientHrBundle)).toThrow(/mismatched subject|Multi-patient/i);
  });

  test("7a. BP exact-match status safety: 120/80 (final) + 210/130 (entered-in-error) + other non-final statuses yields mean systolic 120 via bp-smbp.wasm", async () => {
    const bpMod = await loadCodecModule("bp-smbp");
    const bundle = {
      resourceType: "Bundle",
      type: "collection",
      entry: [
        makePatient("alpha", "Alpha", "Alice"),
        makeBpObs({ id: "bp-final", sys: 120, dia: 80, time: "2026-04-01T08:00:00Z", status: "final", subject: { reference: "Patient/alpha" } }),
        makeBpObs({ id: "bp-eie", sys: 210, dia: 130, time: "2026-04-01T09:00:00Z", status: "entered-in-error", subject: { reference: "Patient/alpha" } }),
        makeBpObs({ id: "bp-cancelled", sys: 200, dia: 120, time: "2026-04-01T10:00:00Z", status: "cancelled", subject: { reference: "Patient/alpha" } }),
        makeBpObs({ id: "bp-prelim", sys: 185, dia: 110, time: "2026-04-01T11:00:00Z", status: "preliminary", subject: { reference: "Patient/alpha" } }),
        makeBpObs({ id: "bp-amended", sys: 175, dia: 105, time: "2026-04-01T12:00:00Z", status: "amended", subject: { reference: "Patient/alpha" } }),
        makeBpObs({ id: "bp-corrected", sys: 170, dia: 100, time: "2026-04-01T13:00:00Z", status: "corrected", subject: { reference: "Patient/alpha" } }),
        makeBpObs({ id: "bp-missing", sys: 165, dia: 95, time: "2026-04-01T14:00:00Z", subject: { reference: "Patient/alpha" } }),
      ],
    };

    const res = BP_SMBP_FROM_BUNDLE.fromBundle(bundle);
    const bpReadings = getBpReadings(res.model).map(getBpReadingFields);
    expect(bpReadings.length).toBe(1);
    expect(bpReadings[0]!.systolicMmHg).toBe(120);
    expect(bpReadings[0]!.diastolicMmHg).toBe(80);
    const statusExclusions = res.clinicalUnmapped.filter((u) => u.path === "status");
    expect(statusExclusions.length).toBe(6);

    const enc = await encodeCodec(bpMod, res.model);
    const dec = await runCodec(bpMod, enc.bytes, { readInfo: false });
    const meanObs = dec.bundle!.entry.find(
      (e: any) => e.resource?.resourceType === "Observation" && e.resource.code?.coding?.some((c: any) => c.code === "96607-7"),
    )?.resource;
    const meanSys = meanObs.component.find((c: any) => c.code?.coding?.some((x: any) => x.code === "96608-5")).valueQuantity.value;
    expect(meanSys).toBe(120);

    // All readings non-final -> canProject returns 0 and fromBundle throws clear error
    const allBadBp = {
      resourceType: "Bundle",
      type: "collection",
      entry: [
        makePatient("alpha", "Alpha", "Alice"),
        makeBpObs({ id: "bp-eie", sys: 210, dia: 130, time: "2026-04-01T09:00:00Z", status: "entered-in-error", subject: { reference: "Patient/alpha" } }),
      ],
    };
    expect(BP_SMBP_FROM_BUNDLE.canProject(allBadBp)).toBe(0);
    expect(() => BP_SMBP_FROM_BUNDLE.fromBundle(allBadBp)).toThrow(/no valid finalized blood pressure readings/i);
  });

  test("7b. CGM exact-match status safety: 120 (final) + entered-in-error/amended/corrected/preliminary yields mean 120 via cgm-agp.wasm", async () => {
    const cgmMod = await loadCodecModule("cgm-agp");
    const bundle = {
      resourceType: "Bundle",
      type: "collection",
      entry: [
        makePatient("alpha", "Alpha", "Alice"),
        makeGlucoseObs({ id: "g-final", mgdl: 120, time: "2026-04-01T08:00:00Z", status: "final", subject: { reference: "Patient/alpha" } }),
        makeGlucoseObs({ id: "g-eie", mgdl: 210, time: "2026-04-01T08:05:00Z", status: "entered-in-error", subject: { reference: "Patient/alpha" } }),
        makeGlucoseObs({ id: "g-amended", mgdl: 180, time: "2026-04-01T08:10:00Z", status: "amended", subject: { reference: "Patient/alpha" } }),
        makeGlucoseObs({ id: "g-corrected", mgdl: 150, time: "2026-04-01T08:15:00Z", status: "corrected", subject: { reference: "Patient/alpha" } }),
        makeGlucoseObs({ id: "g-prelim", mgdl: 95, time: "2026-04-01T08:20:00Z", status: "preliminary", subject: { reference: "Patient/alpha" } }),
      ],
    };

    const res = CGM_AGP_FROM_BUNDLE.fromBundle(bundle);
    expect(extractCgmReadings(res.model)).toEqual([{ time: "2026-04-01T08:00:00+00:00", mgdl: 120 }]);
    const statusExclusions = res.clinicalUnmapped.filter((u) => u.path === "status");
    expect(statusExclusions.length).toBe(4);

    const enc = await encodeCodec(cgmMod, res.model);
    const dec = await runCodec(cgmMod, enc.bytes, { readInfo: false });
    const meanObs = dec.bundle!.entry.find(
      (e: any) =>
        e.resource?.resourceType === "Observation" &&
        e.resource.code?.coding?.some((c: any) => c.code === "mean-glucose-mass-per-volume" || c.code === "97507-8"),
    )?.resource;
    expect(meanObs.valueQuantity.value).toBe(120);

    // All readings non-final -> canProject returns 0 and fromBundle throws clear error
    const allBadCgm = {
      resourceType: "Bundle",
      type: "collection",
      entry: [
        makePatient("alpha", "Alpha", "Alice"),
        makeGlucoseObs({ id: "g-eie", mgdl: 210, time: "2026-04-01T08:05:00Z", status: "entered-in-error", subject: { reference: "Patient/alpha" } }),
      ],
    };
    expect(CGM_AGP_FROM_BUNDLE.canProject(allBadCgm)).toBe(0);
    expect(() => CGM_AGP_FROM_BUNDLE.fromBundle(allBadCgm)).toThrow(/no valid finalized glucose readings/i);
  });

  test("7c. IPS exact-match status safety: non-final Observations & non-final hasMember grouper panels excluded; non-final Composition hard-refused", () => {
    const makeLab = (id: string, value: number, status?: string) => ({
      fullUrl: `urn:uuid:${id}`,
      resource: {
        resourceType: "Observation",
        id,
        ...(status !== undefined ? { status } : {}),
        code: { coding: [{ system: "http://loinc.org", code: "718-7", display: "Hemoglobin" }] },
        subject: { reference: "Patient/alpha" },
        effectiveDateTime: "2026-04-10",
        valueQuantity: { value, unit: "g/dL", code: "g/dL" },
      },
    });

    const ipsWithStatuses = {
      resourceType: "Bundle",
      type: "document",
      entry: [
        {
          fullUrl: "urn:uuid:comp-1",
          resource: {
            resourceType: "Composition",
            status: "final",
            type: { coding: [{ system: "http://loinc.org", code: "60591-5" }] },
            subject: { reference: "Patient/alpha" },
            date: "2026-04-10",
            title: "Patient Summary",
          },
        },
        makePatient("alpha", "Alpha", "Alice"),
        makeLab("lab-final", 13.4, "final"),
        makeLab("lab-eie", 5.0, "entered-in-error"),
        makeLab("lab-prelim", 11.2, "preliminary"),
        makeLab("lab-amended", 12.1, "amended"),
        makeLab("lab-corrected", 12.8, "corrected"),
        makeLab("lab-missing", 9.9),
        // Cancelled grouper panel whose member has status: "final" -> NEITHER panel nor member may be emitted!
        {
          fullUrl: "urn:uuid:panel-cancelled",
          resource: {
            resourceType: "Observation",
            id: "panel-cancelled",
            status: "cancelled",
            code: { coding: [{ system: "http://loinc.org", code: "24357-6", display: "Hematology panel" }] },
            subject: { reference: "Patient/alpha" },
            effectiveDateTime: "2026-04-10",
            hasMember: [{ reference: "urn:uuid:panel-member-1" }],
          },
        },
        makeLab("panel-member-1", 16.2, "final"),
      ],
    };

    const res = IPS_FROM_BUNDLE.fromBundle(ipsWithStatuses);
    const ipsOut = getIpsBundle(res.model);
    const results = getIpsResults(ipsOut);
    // ResultObservation now preserves final | preliminary | amended | corrected natively (IPS 2.0.1 results-status-uv-ips),
    // while entered-in-error, missing status, cancelled grouper panel, and its member remain strictly excluded!
    expect(results.length).toBe(4);
    expect(results.map((r) => [r.valueQuantity?.value, r.status])).toEqual([
      [13.4, "final"],
      [11.2, "preliminary"],
      [12.1, "amended"],
      [12.8, "corrected"],
    ]);
    const statusUnmapped = res.clinicalUnmapped.filter((u) => u.resourceType === "Observation" && u.path === "status");
    // entered-in-error + missing + cancelled grouper panel + suppressed member of cancelled panel = 4
    expect(statusUnmapped.length).toBe(4);

    // Non-final Composition (preliminary / entered-in-error / amended / missing) -> canProject === 0 & throws
    for (const compStatus of ["preliminary", "entered-in-error", "amended", undefined]) {
      const badCompBundle = {
        resourceType: "Bundle",
        type: "document",
        entry: [
          {
            fullUrl: "urn:uuid:comp-bad",
            resource: {
              resourceType: "Composition",
              ...(compStatus !== undefined ? { status: compStatus } : {}),
              type: { coding: [{ system: "http://loinc.org", code: "60591-5" }] },
              subject: { reference: "Patient/alpha" },
              date: "2026-04-10",
              title: "Draft Summary",
            },
          },
          makePatient("alpha", "Alpha", "Alice"),
        ],
      };
      expect(IPS_FROM_BUNDLE.canProject(badCompBundle)).toBe(0);
      expect(() => IPS_FROM_BUNDLE.fromBundle(badCompBundle)).toThrow(/Composition\.status/i);
    }
  });

  test("7d. BP Goal.lifecycleStatus exact-match safety: active accepted; entered-in-error/cancelled/completed/proposed/missing excluded & logged", () => {
    const makeGoal = (lifecycleStatus?: string) => ({
      fullUrl: "urn:uuid:goal-1",
      resource: {
        resourceType: "Goal",
        ...(lifecycleStatus !== undefined ? { lifecycleStatus } : {}),
        description: { text: "Home BP target" },
        subject: { reference: "Patient/alpha" },
        target: [
          { measure: { coding: [{ system: "http://loinc.org", code: "8480-6" }] }, detailQuantity: { value: 130, unit: "mmHg" } },
          { measure: { coding: [{ system: "http://loinc.org", code: "8462-4" }] }, detailQuantity: { value: 80, unit: "mmHg" } },
        ],
      },
    });

    const activeRes = BP_SMBP_FROM_BUNDLE.fromBundle({
      resourceType: "Bundle",
      type: "collection",
      entry: [
        makePatient("alpha", "Alpha", "Alice"),
        makeBpObs({ id: "bp-1", sys: 120, dia: 80, time: "2026-04-01T08:00:00Z", status: "final", subject: { reference: "Patient/alpha" } }),
        makeGoal("active"),
      ],
    });
    expect(getBpTargetValues(activeRes.model)).toEqual({ systolicMmHg: 130, diastolicMmHg: 80 });
    expect(activeRes.clinicalUnmapped).toEqual([]);

    for (const badStatus of ["entered-in-error", "cancelled", "completed", "proposed", undefined]) {
      const res = BP_SMBP_FROM_BUNDLE.fromBundle({
        resourceType: "Bundle",
        type: "collection",
        entry: [
          makePatient("alpha", "Alpha", "Alice"),
          makeBpObs({ id: "bp-1", sys: 120, dia: 80, time: "2026-04-01T08:00:00Z", status: "final", subject: { reference: "Patient/alpha" } }),
          makeGoal(badStatus),
        ],
      });
      expect(getBpTargetValues(res.model)).toBeUndefined();
      expect(res.clinicalUnmapped.some((u) => u.resourceType === "Goal" && u.path === "lifecycleStatus")).toBe(true);
    }
  });

  test("shared helpers unit check: validateSinglePatientScope, checkResourceSubject, checkExactStatus", () => {
    const bundle = {
      resourceType: "Bundle",
      type: "collection",
      entry: [makePatient("p1", "Doe", "Jane")],
    };
    const refMap = buildBundleRefMap(bundle);
    const scope = validateSinglePatientScope(refMap);
    expect(scope.ok).toBe(true);
    if (!scope.ok) throw new Error("unreachable");

    const unmapped: FromBundleUnmappedItem[] = [];
    expect(
      checkResourceSubject({ resourceType: "Observation", subject: { reference: "Patient/p1" } }, 1, refMap, scope, unmapped),
    ).toBe(true);
    expect(
      checkResourceSubject({ resourceType: "Observation", subject: { display: "Other" } }, 2, refMap, scope, unmapped),
    ).toBe(false);
    expect(
      checkExactStatus({ resourceType: "Observation", status: "final" }, 1, "status", "final", "bp-smbp", unmapped),
    ).toBe(true);
    expect(
      checkExactStatus({ resourceType: "Observation", status: "amended" }, 3, "status", "final", "bp-smbp", unmapped),
    ).toBe(false);
    expect(unmapped.length).toBe(2);
    expect(unmapped[0]!.path).toBe("subject");
    expect(unmapped[1]!.path).toBe("status");
  });
});


describe("clinical-safety hardening (Track 1B): C2/C3/C4/C5/H4/H5/H6/M1/M5", () => {
  const makePatient = (id: string, family: string, given: string, extra?: Record<string, unknown>) => ({
    fullUrl: `urn:uuid:${id}`,
    resource: {
      resourceType: "Patient",
      id,
      name: [{ family, given: [given] }],
      birthDate: "1980-01-01",
      gender: "female",
      ...(extra ?? {}),
    },
  });

  const makeIpsComp = (patRef: string) => ({
    fullUrl: "urn:uuid:comp-1b",
    resource: {
      resourceType: "Composition",
      status: "final",
      type: { coding: [{ system: "http://loinc.org", code: "60591-5" }] },
      subject: { reference: patRef },
      date: "2026-04-15",
      title: "Patient Summary",
    },
  });

  test("[H4] contained-Patient #p ID collision across distinct entries is detected as multi-patient and hard-refused", () => {
    const bpObsAlice = {
      fullUrl: "urn:uuid:bp-alice",
      resource: {
        resourceType: "Observation",
        id: "bp-alice",
        status: "final",
        contained: [{ resourceType: "Patient", id: "p", name: [{ family: "Alpha", given: ["Alice"] }] }],
        code: { coding: [{ system: "http://loinc.org", code: "85354-9" }] },
        subject: { reference: "#p" },
        effectiveDateTime: "2026-04-01T08:00:00Z",
        component: [
          { code: { coding: [{ system: "http://loinc.org", code: "8480-6" }] }, valueQuantity: { value: 120, unit: "mmHg", code: "mm[Hg]" } },
          { code: { coding: [{ system: "http://loinc.org", code: "8462-4" }] }, valueQuantity: { value: 80, unit: "mmHg", code: "mm[Hg]" } },
        ],
      },
    };
    const bpObsBob = {
      fullUrl: "urn:uuid:bp-bob",
      resource: {
        resourceType: "Observation",
        id: "bp-bob",
        status: "final",
        contained: [{ resourceType: "Patient", id: "p", name: [{ family: "Beta", given: ["Bob"] }] }],
        code: { coding: [{ system: "http://loinc.org", code: "85354-9" }] },
        subject: { reference: "#p" },
        effectiveDateTime: "2026-04-01T09:00:00Z",
        component: [
          { code: { coding: [{ system: "http://loinc.org", code: "8480-6" }] }, valueQuantity: { value: 180, unit: "mmHg", code: "mm[Hg]" } },
          { code: { coding: [{ system: "http://loinc.org", code: "8462-4" }] }, valueQuantity: { value: 110, unit: "mmHg", code: "mm[Hg]" } },
        ],
      },
    };

    const collidingBpBundle = {
      resourceType: "Bundle",
      type: "collection",
      entry: [bpObsAlice, bpObsBob],
    };
    expect(BP_SMBP_FROM_BUNDLE.canProject(collidingBpBundle)).toBe(0);
    expect(() => BP_SMBP_FROM_BUNDLE.fromBundle(collidingBpBundle)).toThrow(/Multi-patient/i);

    const collidingCgmBundle = {
      resourceType: "Bundle",
      type: "collection",
      entry: [
        {
          fullUrl: "urn:uuid:g-alice",
          resource: {
            resourceType: "Observation",
            status: "final",
            contained: [{ resourceType: "Patient", id: "p", name: [{ given: ["Alice"] }] }],
            code: { coding: [{ system: "http://loinc.org", code: "99504-3" }] },
            subject: { reference: "#p" },
            effectiveDateTime: "2026-04-01T08:00:00Z",
            valueQuantity: { value: 110, unit: "mg/dL", code: "mg/dL" },
          },
        },
        {
          fullUrl: "urn:uuid:g-bob",
          resource: {
            resourceType: "Observation",
            status: "final",
            contained: [{ resourceType: "Patient", id: "p", name: [{ given: ["Bob"] }] }],
            code: { coding: [{ system: "http://loinc.org", code: "99504-3" }] },
            subject: { reference: "#p" },
            effectiveDateTime: "2026-04-01T08:05:00Z",
            valueQuantity: { value: 220, unit: "mg/dL", code: "mg/dL" },
          },
        },
      ],
    };
    expect(CGM_AGP_FROM_BUNDLE.canProject(collidingCgmBundle)).toBe(0);
    expect(() => CGM_AGP_FROM_BUNDLE.fromBundle(collidingCgmBundle)).toThrow(/Multi-patient/i);

    // Positive control: single entry with contained #p is allowed
    const singleContainedBp = {
      resourceType: "Bundle",
      type: "collection",
      entry: [bpObsAlice],
    };
    expect(BP_SMBP_FROM_BUNDLE.canProject(singleContainedBp)).toBeGreaterThanOrEqual(90);
    expect(getBpReadings(BP_SMBP_FROM_BUNDLE.fromBundle(singleContainedBp).model).length).toBe(1);
  });

  test("[C4] bp-smbp rejects 160/106 hPa, missing units, BP/HR comparators, bad HR units, Goal >= 110/70, Goal detailRange.low, and converts kPa accurately", () => {
    const bpBundle = {
      resourceType: "Bundle",
      type: "collection",
      entry: [
        makePatient("p1", "Doe", "Jane"),
        // Valid mmHg reading + valid bpm HR component
        {
          fullUrl: "urn:uuid:bp-valid",
          resource: {
            resourceType: "Observation",
            status: "final",
            code: { coding: [{ system: "http://loinc.org", code: "85354-9" }] },
            subject: { reference: "Patient/p1" },
            effectiveDateTime: "2026-04-01T08:00:00Z",
            component: [
              { code: { coding: [{ system: "http://loinc.org", code: "8480-6" }] }, valueQuantity: { value: 122, unit: "mmHg", code: "mm[Hg]" } },
              { code: { coding: [{ system: "http://loinc.org", code: "8462-4" }] }, valueQuantity: { value: 78, unit: "mmHg", code: "mm[Hg]" } },
              { code: { coding: [{ system: "http://loinc.org", code: "8867-4" }] }, valueQuantity: { value: 70, unit: "bpm" } },
            ],
          },
        },
        // Valid kPa reading: 16.0 kPa = 120 mmHg, 10.67 kPa = 80 mmHg
        {
          fullUrl: "urn:uuid:bp-kpa",
          resource: {
            resourceType: "Observation",
            status: "final",
            code: { coding: [{ system: "http://loinc.org", code: "85354-9" }] },
            subject: { reference: "Patient/p1" },
            effectiveDateTime: "2026-04-01T08:30:00Z",
            component: [
              { code: { coding: [{ system: "http://loinc.org", code: "8480-6" }] }, valueQuantity: { value: 16.0, unit: "kPa", code: "kPa" } },
              { code: { coding: [{ system: "http://loinc.org", code: "8462-4" }] }, valueQuantity: { value: 10.67, unit: "kPa", code: "kPa" } },
              // Bad HR component with comparator -> HR omitted & logged, BP kept
              { code: { coding: [{ system: "http://loinc.org", code: "8867-4" }] }, valueQuantity: { comparator: "<", value: 45, unit: "/min" } },
            ],
          },
        },
        // Exact reproducer: 160/106 hPa -> MUST be excluded & logged!
        {
          fullUrl: "urn:uuid:bp-hpa",
          resource: {
            resourceType: "Observation",
            status: "final",
            code: { coding: [{ system: "http://loinc.org", code: "85354-9" }] },
            subject: { reference: "Patient/p1" },
            effectiveDateTime: "2026-04-01T09:00:00Z",
            component: [
              { code: { coding: [{ system: "http://loinc.org", code: "8480-6" }] }, valueQuantity: { value: 160, unit: "hPa", code: "hPa" } },
              { code: { coding: [{ system: "http://loinc.org", code: "8462-4" }] }, valueQuantity: { value: 106, unit: "hPa", code: "hPa" } },
            ],
          },
        },
        // Comparator on BP systolic (> 220 mmHg) -> excluded & logged!
        {
          fullUrl: "urn:uuid:bp-cmp",
          resource: {
            resourceType: "Observation",
            status: "final",
            code: { coding: [{ system: "http://loinc.org", code: "85354-9" }] },
            subject: { reference: "Patient/p1" },
            effectiveDateTime: "2026-04-01T10:00:00Z",
            component: [
              { code: { coding: [{ system: "http://loinc.org", code: "8480-6" }] }, valueQuantity: { comparator: ">", value: 220, unit: "mmHg", code: "mm[Hg]" } },
              { code: { coding: [{ system: "http://loinc.org", code: "8462-4" }] }, valueQuantity: { value: 115, unit: "mmHg", code: "mm[Hg]" } },
            ],
          },
        },
        // Missing unit on BP -> excluded & logged!
        {
          fullUrl: "urn:uuid:bp-nounit",
          resource: {
            resourceType: "Observation",
            status: "final",
            code: { coding: [{ system: "http://loinc.org", code: "85354-9" }] },
            subject: { reference: "Patient/p1" },
            effectiveDateTime: "2026-04-01T11:00:00Z",
            component: [
              { code: { coding: [{ system: "http://loinc.org", code: "8480-6" }] }, valueQuantity: { value: 135 } },
              { code: { coding: [{ system: "http://loinc.org", code: "8462-4" }] }, valueQuantity: { value: 85 } },
            ],
          },
        },
        // Standalone HR with unsupported unit Hz -> excluded & logged
        {
          fullUrl: "urn:uuid:hr-badunit",
          resource: {
            resourceType: "Observation",
            status: "final",
            code: { coding: [{ system: "http://loinc.org", code: "8867-4" }] },
            subject: { reference: "Patient/p1" },
            effectiveDateTime: "2026-04-01T08:30:00Z",
            valueQuantity: { value: 72, unit: "Hz", code: "Hz" },
          },
        },
        // Exact reproducer: floor Goal >= 110/70 mmHg -> MUST NOT invert to < 110/70!
        {
          fullUrl: "urn:uuid:goal-floor",
          resource: {
            resourceType: "Goal",
            lifecycleStatus: "active",
            subject: { reference: "Patient/p1" },
            target: [
              { measure: { coding: [{ system: "http://loinc.org", code: "8480-6" }] }, detailQuantity: { comparator: ">=", value: 110, unit: "mmHg" } },
              { measure: { coding: [{ system: "http://loinc.org", code: "8462-4" }] }, detailQuantity: { comparator: ">=", value: 70, unit: "mmHg" } },
            ],
          },
        },
        // Goal with detailRange.low -> rejected & logged
        {
          fullUrl: "urn:uuid:goal-range-low",
          resource: {
            resourceType: "Goal",
            lifecycleStatus: "active",
            subject: { reference: "Patient/p1" },
            target: [
              {
                measure: { coding: [{ system: "http://loinc.org", code: "8480-6" }] },
                detailRange: { low: { value: 90, unit: "mmHg" }, high: { value: 130, unit: "mmHg" } },
              },
              {
                measure: { coding: [{ system: "http://loinc.org", code: "8462-4" }] },
                detailRange: { high: { value: 80, unit: "mmHg" } },
              },
            ],
          },
        },
      ],
    };

    const res = BP_SMBP_FROM_BUNDLE.fromBundle(bpBundle);
    const bpReadings = getBpReadings(res.model).map(getBpReadingFields);
    expect(bpReadings.length).toBe(2);
    expect(bpReadings[0]).toMatchObject({ systolicMmHg: 122, diastolicMmHg: 78, heartRateBpm: 70 });
    expect(bpReadings[1]).toMatchObject({ systolicMmHg: 120, diastolicMmHg: 80 });
    expect(bpReadings[1]!.heartRateBpm).toBeUndefined();
    expect(getBpTargetValues(res.model)).toBeUndefined();

    // Check explicit clinicalUnmapped entries
    expect(res.clinicalUnmapped.some((u) => u.entryIndex === 3 && u.path === "component" && u.reason.includes("hPa"))).toBe(true);
    expect(res.clinicalUnmapped.some((u) => u.entryIndex === 4 && u.path === "component" && u.reason.includes("comparator"))).toBe(true);
    expect(res.clinicalUnmapped.some((u) => u.entryIndex === 5 && u.path === "component" && u.reason.includes("unit"))).toBe(true);
    expect(res.clinicalUnmapped.some((u) => u.entryIndex === 2 && u.path === "component[8867-4]" && u.reason.includes("comparator"))).toBe(true);
    expect(res.clinicalUnmapped.some((u) => u.entryIndex === 6 && u.path === "valueQuantity" && u.reason.includes("Hz"))).toBe(true);
    expect(res.clinicalUnmapped.some((u) => u.entryIndex === 7 && u.path === "target" && u.reason.includes(">="))).toBe(true);
    expect(res.clinicalUnmapped.some((u) => u.entryIndex === 8 && u.path === "target" && u.reason.includes("detailRange.low"))).toBe(true);

    // Bundle containing ONLY 160/106 hPa -> canProject === 0 and fromBundle throws
    const onlyHpa = {
      resourceType: "Bundle",
      type: "collection",
      entry: [bpBundle.entry[0], bpBundle.entry[3]],
    };
    expect(BP_SMBP_FROM_BUNDLE.canProject(onlyHpa)).toBe(0);
    expect(() => BP_SMBP_FROM_BUNDLE.fromBundle(onlyHpa)).toThrow(/no valid finalized blood pressure readings/i);
  });

  test("[C4] cgm-agp rejects <40/>400 comparators, unitless 22, contradictory molar/mass LOINC+unit, and logs non-interstitial LOINC", () => {
    const cgmBundle = {
      resourceType: "Bundle",
      type: "collection",
      entry: [
        makePatient("p1", "Doe", "Jane"),
        // Valid interstitial mg/dL
        {
          fullUrl: "urn:uuid:g-ok",
          resource: {
            resourceType: "Observation",
            status: "final",
            code: { coding: [{ system: "http://loinc.org", code: "99504-3" }] },
            subject: { reference: "Patient/p1" },
            effectiveDateTime: "2026-04-01T08:00:00Z",
            valueQuantity: { value: 115, unit: "mg/dL", code: "mg/dL" },
          },
        },
        // Non-interstitial blood glucose (2339-0) -> MUST NOT be coerced into 99504-3; logged in clinicalUnmapped
        {
          fullUrl: "urn:uuid:g-blood",
          resource: {
            resourceType: "Observation",
            status: "final",
            code: { coding: [{ system: "http://loinc.org", code: "2339-0" }] },
            subject: { reference: "Patient/p1" },
            effectiveDateTime: "2026-04-01T08:05:00Z",
            valueQuantity: { value: 128, unit: "mg/dL", code: "mg/dL" },
          },
        },
        // Capillary fingerstick glucose (41653-7) -> MUST NOT be coerced into 99504-3; logged in clinicalUnmapped
        {
          fullUrl: "urn:uuid:g-fingerstick",
          resource: {
            resourceType: "Observation",
            status: "final",
            code: { coding: [{ system: "http://loinc.org", code: "41653-7" }] },
            subject: { reference: "Patient/p1" },
            effectiveDateTime: "2026-04-01T08:07:00Z",
            valueQuantity: { value: 250, unit: "mg/dL", code: "mg/dL" },
          },
        },
        // Exact reproducer: < 40 mg/dL -> MUST be excluded & logged!
        {
          fullUrl: "urn:uuid:g-lt40",
          resource: {
            resourceType: "Observation",
            status: "final",
            code: { coding: [{ system: "http://loinc.org", code: "99504-3" }] },
            subject: { reference: "Patient/p1" },
            effectiveDateTime: "2026-04-01T08:10:00Z",
            valueQuantity: { comparator: "<", value: 40, unit: "mg/dL", code: "mg/dL" },
          },
        },
        // Exact reproducer: > 400 mg/dL -> MUST be excluded & logged!
        {
          fullUrl: "urn:uuid:g-gt400",
          resource: {
            resourceType: "Observation",
            status: "final",
            code: { coding: [{ system: "http://loinc.org", code: "99504-3" }] },
            subject: { reference: "Patient/p1" },
            effectiveDateTime: "2026-04-01T08:15:00Z",
            valueQuantity: { comparator: ">", value: 400, unit: "mg/dL", code: "mg/dL" },
          },
        },
        // Exact reproducer: unitless 22 -> MUST NOT default to 22 mg/dL!
        {
          fullUrl: "urn:uuid:g-unitless",
          resource: {
            resourceType: "Observation",
            status: "final",
            code: { coding: [{ system: "http://loinc.org", code: "105272-9" }] },
            subject: { reference: "Patient/p1" },
            effectiveDateTime: "2026-04-01T08:20:00Z",
            valueQuantity: { value: 22 },
          },
        },
        // Contradictory molar interstitial LOINC 105272-9 with mg/dL -> excluded & logged!
        {
          fullUrl: "urn:uuid:g-contradict-molar",
          resource: {
            resourceType: "Observation",
            status: "final",
            code: { coding: [{ system: "http://loinc.org", code: "105272-9" }] },
            subject: { reference: "Patient/p1" },
            effectiveDateTime: "2026-04-01T08:25:00Z",
            valueQuantity: { value: 110, unit: "mg/dL", code: "mg/dL" },
          },
        },
        // Contradictory mass LOINC 99504-3 with mmol/L -> excluded & logged!
        {
          fullUrl: "urn:uuid:g-contradict-mass",
          resource: {
            resourceType: "Observation",
            status: "final",
            code: { coding: [{ system: "http://loinc.org", code: "99504-3" }] },
            subject: { reference: "Patient/p1" },
            effectiveDateTime: "2026-04-01T08:30:00Z",
            valueQuantity: { value: 6.5, unit: "mmol/L", code: "mmol/L" },
          },
        },
      ],
    };

    const res = CGM_AGP_FROM_BUNDLE.fromBundle(cgmBundle);
    // Zero-coercion rule: ONLY true interstitial 99504-3 reading (115 mg/dL) is projected;
    // blood (2339-0) and capillary fingerstick (41653-7) are NEVER coerced into 99504-3!
    expect(extractCgmReadings(res.model)).toEqual([
      { time: "2026-04-01T08:00:00+00:00", mgdl: 115 },
    ]);
    expect(res.clinicalUnmapped.some((u) => u.entryIndex === 2 && u.path === "code" && u.reason.includes("2339-0"))).toBe(true);
    expect(res.clinicalUnmapped.some((u) => u.entryIndex === 3 && u.path === "code" && u.reason.includes("41653-7"))).toBe(true);
    expect(res.clinicalUnmapped.some((u) => u.entryIndex === 4 && u.path === "valueQuantity" && u.reason.includes("<"))).toBe(true);
    expect(res.clinicalUnmapped.some((u) => u.entryIndex === 5 && u.path === "valueQuantity" && u.reason.includes(">"))).toBe(true);
    expect(res.clinicalUnmapped.some((u) => u.entryIndex === 6 && u.path === "valueQuantity" && u.reason.includes("unit"))).toBe(true);
    expect(res.clinicalUnmapped.some((u) => u.entryIndex === 7 && u.path === "valueQuantity" && u.reason.includes("Contradictory"))).toBe(true);
    expect(res.clinicalUnmapped.some((u) => u.entryIndex === 8 && u.path === "valueQuantity" && u.reason.includes("Contradictory"))).toBe(true);

    // Bundle with ONLY unitless 22 or <40 -> canProject === 0 and fromBundle throws
    const onlyBadCgm = {
      resourceType: "Bundle",
      type: "collection",
      entry: [cgmBundle.entry[0], cgmBundle.entry[4], cgmBundle.entry[6]],
    };
    expect(CGM_AGP_FROM_BUNDLE.canProject(onlyBadCgm)).toBe(0);
    expect(() => CGM_AGP_FROM_BUNDLE.fromBundle(onlyBadCgm)).toThrow(/no valid finalized/i);

    // Fingerstick-only bundle (41653-7 / 2339-0, no interstitial CGM) -> canProject === 0 and fromBundle throws
    const fingerstickOnly = {
      resourceType: "Bundle",
      type: "collection",
      entry: [cgmBundle.entry[0], cgmBundle.entry[2], cgmBundle.entry[3]],
    };
    expect(CGM_AGP_FROM_BUNDLE.canProject(fingerstickOnly)).toBe(0);
    expect(() => CGM_AGP_FROM_BUNDLE.fromBundle(fingerstickOnly)).toThrow(/no valid finalized/i);
  });

  test("[C2/C3/C5/H5] ips-full clinical-safety checks: Allergy verificationStatus, MedicationRequest doNotPerform/cancelled, strict statuses, standalone Device, Condition recordedDate, Observation dataAbsentReason/SampledData/Attachment, Immunization isSubpotent/statusReason, Consent provision deny/permit, Patient deceased/inactive", () => {
    const bundle = {
      resourceType: "Bundle",
      type: "document",
      entry: [
        makeIpsComp("Patient/p1"),
        makePatient("p1", "Safety", "Sam", { deceasedDateTime: "2026-04-01", active: false }),
        // [C2] Allergies: confirmed kept, refuted/entered-in-error/unconfirmed excluded
        {
          fullUrl: "urn:uuid:alg-confirmed",
          resource: {
            resourceType: "AllergyIntolerance",
            verificationStatus: { coding: [{ system: "http://terminology.hl7.org/CodeSystem/allergyintolerance-verification", code: "confirmed" }] },
            code: { text: "Penicillin" },
            patient: { reference: "Patient/p1" },
          },
        },
        {
          fullUrl: "urn:uuid:alg-refuted",
          resource: {
            resourceType: "AllergyIntolerance",
            verificationStatus: { coding: [{ system: "http://terminology.hl7.org/CodeSystem/allergyintolerance-verification", code: "refuted" }] },
            code: { text: "Shellfish" },
            patient: { reference: "Patient/p1" },
          },
        },
        {
          fullUrl: "urn:uuid:alg-eie",
          resource: {
            resourceType: "AllergyIntolerance",
            verificationStatus: { coding: [{ system: "http://terminology.hl7.org/CodeSystem/allergyintolerance-verification", code: "entered-in-error" }] },
            code: { text: "Latex" },
            patient: { reference: "Patient/p1" },
          },
        },
        {
          fullUrl: "urn:uuid:alg-unconfirmed",
          resource: {
            resourceType: "AllergyIntolerance",
            verificationStatus: { coding: [{ system: "http://terminology.hl7.org/CodeSystem/allergyintolerance-verification", code: "unconfirmed" }] },
            code: { text: "Peanuts" },
            patient: { reference: "Patient/p1" },
          },
        },
        // [C3] MedicationRequest.doNotPerform: true -> excluded
        {
          fullUrl: "urn:uuid:mr-dnp",
          resource: {
            resourceType: "MedicationRequest",
            status: "active",
            intent: "order",
            doNotPerform: true,
            medicationCodeableConcept: { text: "Warfarin" },
            subject: { reference: "Patient/p1" },
          },
        },
        // [H5] MedicationRequest.status: "cancelled" -> excluded (NOT mapped to "stopped")
        {
          fullUrl: "urn:uuid:mr-cancelled",
          resource: {
            resourceType: "MedicationRequest",
            status: "cancelled",
            intent: "order",
            medicationCodeableConcept: { text: "Digoxin" },
            subject: { reference: "Patient/p1" },
          },
        },
        // [H5] Active Medication with ingredient.strength, dosage[1+], doseRange, rateQuantity -> mapped + all unmapped parts logged
        {
          fullUrl: "urn:uuid:med-ing",
          resource: {
            resourceType: "Medication",
            code: { text: "Heparin infusion" },
            ingredient: [
              {
                itemCodeableConcept: { text: "Heparin" },
                strength: { numerator: { value: 25000, unit: "U" }, denominator: { value: 250, unit: "mL" } },
              },
            ],
          },
        },
        {
          fullUrl: "urn:uuid:ms-rich",
          resource: {
            resourceType: "MedicationStatement",
            status: "active",
            medicationReference: { reference: "urn:uuid:med-ing" },
            subject: { reference: "Patient/p1" },
            dosage: [
              {
                text: "Infuse continuously",
                doseAndRate: [
                  {
                    doseRange: { low: { value: 500, unit: "U" }, high: { value: 1000, unit: "U" } },
                    rateQuantity: { value: 12, unit: "mL/h" },
                  },
                ],
              },
              { text: "Hold if aPTT > 100" },
            ],
          },
        },
        // [H5] Condition.recordedDate without onset[x] -> onset omitted, recordedDate logged
        {
          fullUrl: "urn:uuid:cond-rec",
          resource: {
            resourceType: "Condition",
            code: { text: "Migraine" },
            subject: { reference: "Patient/p1" },
            recordedDate: "2024-02-10",
          },
        },
        // [H5] Observation with dataAbsentReason -> excluded (NOT emitted as valueCodeableConcept)
        {
          fullUrl: "urn:uuid:obs-dar",
          resource: {
            resourceType: "Observation",
            status: "final",
            code: { coding: [{ system: "http://loinc.org", code: "10839-9", display: "Troponin I" }] },
            subject: { reference: "Patient/p1" },
            effectiveDateTime: "2026-04-10",
            dataAbsentReason: { coding: [{ system: "http://terminology.hl7.org/CodeSystem/data-absent-reason", code: "not-performed", display: "Not Performed" }] },
          },
        },
        // [H5] Observation with valueSampledData & valueAttachment -> excluded & logged
        {
          fullUrl: "urn:uuid:obs-sampled",
          resource: {
            resourceType: "Observation",
            status: "final",
            code: { text: "ECG lead II" },
            subject: { reference: "Patient/p1" },
            effectiveDateTime: "2026-04-10",
            valueSampledData: { origin: { value: 0 }, period: 2, dimensions: 1, data: "0 1 2" },
          },
        },
        {
          fullUrl: "urn:uuid:obs-attach",
          resource: {
            resourceType: "Observation",
            status: "final",
            code: { text: "Skin lesion photo" },
            subject: { reference: "Patient/p1" },
            effectiveDateTime: "2026-04-10",
            valueAttachment: { contentType: "image/jpeg", title: "lesion.jpg" },
          },
        },
        // [C5/H5] Immunizations: missing status excluded, isSubpotent: true excluded, valid completed with statusReason mapped + statusReason logged
        {
          fullUrl: "urn:uuid:imm-nostatus",
          resource: {
            resourceType: "Immunization",
            vaccineCode: { text: "Tetanus" },
            patient: { reference: "Patient/p1" },
            occurrenceDateTime: "2025-05-01",
          },
        },
        {
          fullUrl: "urn:uuid:imm-subpotent",
          resource: {
            resourceType: "Immunization",
            status: "completed",
            isSubpotent: true,
            vaccineCode: { text: "Influenza (cold-chain breach)" },
            patient: { reference: "Patient/p1" },
            occurrenceDateTime: "2025-10-01",
          },
        },
        {
          fullUrl: "urn:uuid:imm-notdone",
          resource: {
            resourceType: "Immunization",
            status: "not-done",
            statusReason: { text: "Patient declined" },
            vaccineCode: { text: "Pneumococcal" },
            patient: { reference: "Patient/p1" },
            occurrenceDateTime: "2025-11-01",
          },
        },
        // [C5] Procedure, DeviceUseStatement, Consent, Flag with missing/invalid status -> excluded
        {
          fullUrl: "urn:uuid:proc-badstatus",
          resource: {
            resourceType: "Procedure",
            status: "bogus-status",
            code: { text: "Appendectomy" },
            subject: { reference: "Patient/p1" },
            performedDateTime: "2020-01-01",
          },
        },
        {
          fullUrl: "urn:uuid:dus-nostatus",
          resource: {
            resourceType: "DeviceUseStatement",
            subject: { reference: "Patient/p1" },
            device: { display: "Insulin pump" },
          },
        },
        {
          fullUrl: "urn:uuid:flag-nostatus",
          resource: {
            resourceType: "Flag",
            code: { text: "Fall risk" },
            subject: { reference: "Patient/p1" },
          },
        },
        // [C5] Standalone Devices: entered-in-error excluded, inactive excluded, unattributed excluded, active+attributed kept
        {
          fullUrl: "urn:uuid:dev-eie",
          resource: {
            resourceType: "Device",
            status: "entered-in-error",
            type: { text: "Entered-in-error stent" },
            patient: { reference: "Patient/p1" },
          },
        },
        {
          fullUrl: "urn:uuid:dev-inactive",
          resource: {
            resourceType: "Device",
            status: "inactive",
            type: { text: "Explanted port" },
            patient: { reference: "Patient/p1" },
          },
        },
        {
          fullUrl: "urn:uuid:dev-unattributed",
          resource: {
            resourceType: "Device",
            status: "active",
            type: { text: "Clinic scale" },
          },
        },
        {
          fullUrl: "urn:uuid:dev-active",
          resource: {
            resourceType: "Device",
            status: "active",
            type: { text: "Active pacemaker" },
            patient: { reference: "Patient/p1" },
          },
        },
        // [C5/H5] Consents: missing status excluded, provision.type: "deny" excluded, provision.type: "permit" + code + action kept & logged
        {
          fullUrl: "urn:uuid:consent-nostatus",
          resource: {
            resourceType: "Consent",
            patient: { reference: "Patient/p1" },
            category: [{ text: "Living Will" }],
          },
        },
        {
          fullUrl: "urn:uuid:consent-deny",
          resource: {
            resourceType: "Consent",
            status: "active",
            patient: { reference: "Patient/p1" },
            category: [{ text: "Blood Transfusion Directive" }],
            provision: { type: "deny", code: [{ text: "Blood transfusion" }] },
          },
        },
        {
          fullUrl: "urn:uuid:consent-permit",
          resource: {
            resourceType: "Consent",
            status: "active",
            patient: { reference: "Patient/p1" },
            category: [{ text: "Organ Donation" }],
            provision: {
              type: "permit",
              code: [{ text: "Organ harvest" }],
              action: [{ text: "Collect" }],
            },
          },
        },
      ],
    };

    const res = IPS_FROM_BUNDLE.fromBundle(bundle);
    const ipsOut = getIpsBundle(res.model);

    // Patient deceasedDateTime & active: false logged
    expect(res.clinicalUnmapped.some((u) => u.resourceType === "Patient" && u.path === "deceasedDateTime")).toBe(true);
    expect(res.clinicalUnmapped.some((u) => u.resourceType === "Patient" && u.path === "active")).toBe(true);

    // [C2] Allergies: confirmed, refuted, and unconfirmed now natively preserved with verificationStatus; entered-in-error STILL excluded!
    const allergies = getIpsAllergies(ipsOut);
    expect(allergies.length).toBe(3);
    expect(allergies.map((a) => [a.code.text, a.verificationStatus?.coding?.[0]?.code])).toEqual([
      ["Penicillin", "confirmed"],
      ["Shellfish", "refuted"],
      ["Peanuts", "unconfirmed"],
    ]);
    expect(res.clinicalUnmapped.filter((u) => u.resourceType === "AllergyIntolerance" && u.path === "verificationStatus").length).toBe(1);

    // [C3/H5] Only active Heparin MedicationStatement kept; doNotPerform & cancelled MedicationRequests excluded
    const medications = getIpsMedications(ipsOut);
    expect(medications.length).toBe(1);
    const med0 = medications[0];
    const med0Text = med0?.medicationCodeableConcept?.text ?? resolveIpsMedication(ipsOut, med0)?.code.text;
    expect(med0Text).toBe("Heparin infusion");
    expect(res.clinicalUnmapped.some((u) => u.resourceType === "MedicationRequest" && u.path === "doNotPerform")).toBe(true);
    expect(res.clinicalUnmapped.some((u) => u.resourceType === "MedicationRequest" && u.path === "status" && u.reason.includes("cancelled"))).toBe(true);
    expect(res.clinicalUnmapped.some((u) => u.resourceType === "Medication" && u.path === "ingredient[0].strength")).toBe(true);
    expect(res.clinicalUnmapped.some((u) => u.resourceType === "MedicationStatement" && u.path === "dosage")).toBe(true);
    expect(res.clinicalUnmapped.some((u) => u.resourceType === "MedicationStatement" && u.path === "dosage[0].doseAndRate[0].doseRange")).toBe(true);
    expect(res.clinicalUnmapped.some((u) => u.resourceType === "MedicationStatement" && u.path === "dosage[0].doseAndRate[0].rateQuantity")).toBe(true);

    // [H5] Condition.recordedDate natively preserved and NOT promoted to onsetDateTime!
    const problems = getIpsProblems(ipsOut);
    expect(problems.length).toBe(1);
    expect(problems[0]?.onsetDateTime).toBeUndefined();
    expect(problems[0]?.recordedDate).toBe("2024-02-10");
    expect(res.clinicalUnmapped.some((u) => u.resourceType === "Condition" && u.path === "recordedDate")).toBe(false);

    // [H5] Observation dataAbsentReason / valueSampledData / valueAttachment excluded & logged
    expect(getIpsResults(ipsOut)).toEqual([]);
    expect(res.clinicalUnmapped.some((u) => u.resourceType === "Observation" && u.path === "dataAbsentReason")).toBe(true);
    expect(res.clinicalUnmapped.some((u) => u.resourceType === "Observation" && u.path === "valueSampledData")).toBe(true);
    expect(res.clinicalUnmapped.some((u) => u.resourceType === "Observation" && u.path === "valueAttachment")).toBe(true);

    // [C5/H5] Immunizations: only valid not-done kept; missing status & isSubpotent excluded; statusReason logged
    const immunizations = getIpsImmunizations(ipsOut);
    expect(immunizations.length).toBe(1);
    expect(immunizations[0]?.status).toBe("not-done");
    expect(res.clinicalUnmapped.some((u) => u.resourceType === "Immunization" && u.path === "status")).toBe(true);
    expect(res.clinicalUnmapped.some((u) => u.resourceType === "Immunization" && u.path === "isSubpotent")).toBe(true);
    expect(res.clinicalUnmapped.some((u) => u.resourceType === "Immunization" && u.path === "statusReason")).toBe(true);

    // [C5] Procedure, DeviceUseStatement, Flag with missing/invalid status excluded & logged
    expect(getIpsProcedures(ipsOut)).toEqual([]);
    expect(getIpsAlerts(ipsOut)).toEqual([]);
    expect(res.clinicalUnmapped.some((u) => u.resourceType === "Procedure" && u.path === "status")).toBe(true);
    expect(res.clinicalUnmapped.some((u) => u.resourceType === "DeviceUseStatement" && u.path === "status")).toBe(true);
    expect(res.clinicalUnmapped.some((u) => u.resourceType === "Flag" && u.path === "status")).toBe(true);

    // [C5] Standalone Devices: ONLY active + patient-attributed Device kept
    const devices = getIpsDevices(ipsOut);
    expect(devices.length).toBe(1);
    expect(devices[0]?.device?.type.text).toBe("Active pacemaker");
    expect(res.clinicalUnmapped.filter((u) => u.resourceType === "Device" && u.path === "status").length).toBe(2);
    expect(res.clinicalUnmapped.some((u) => u.resourceType === "Device" && u.path === "patient")).toBe(true);

    // [C5/H5] Consents: missing status excluded; BOTH deny and permit provisions (+ code & action) preserved natively
    const advanceDirectives = getIpsAdvanceDirectives(ipsOut);
    expect(advanceDirectives.length).toBe(2);
    expect(
      advanceDirectives.some(
        (ad) =>
          ad.provision?.type === "deny" &&
          ad.provision?.code?.some((c: { text?: string }) => c.text === "Blood transfusion"),
      ),
    ).toBe(true);
    expect(
      advanceDirectives.some(
        (ad) =>
          ad.provision?.type === "permit" &&
          ad.category[0]?.text === "Organ Donation" &&
          ad.provision?.code?.some((c: { text?: string }) => c.text === "Organ harvest"),
      ),
    ).toBe(true);
    expect(res.clinicalUnmapped.some((u) => u.resourceType === "Consent" && u.path === "status")).toBe(true);
    expect(res.clinicalUnmapped.some((u) => u.resourceType === "Consent" && u.path === "provision.code")).toBe(false);
  });

  test("[H6] unrelated lab summaries with derivedFrom/hasMember + effectivePeriod are NOT swallowed into structuralIgnored", () => {
    const bpBundleWithUnrelatedDerivedLab = {
      resourceType: "Bundle",
      type: "collection",
      entry: [
        makePatient("p1", "Doe", "Jane"),
        {
          fullUrl: "urn:uuid:bp-1",
          resource: {
            resourceType: "Observation",
            status: "final",
            code: { coding: [{ system: "http://loinc.org", code: "85354-9" }] },
            subject: { reference: "Patient/p1" },
            effectiveDateTime: "2026-04-01T08:00:00Z",
            component: [
              { code: { coding: [{ system: "http://loinc.org", code: "8480-6" }] }, valueQuantity: { value: 120, unit: "mmHg" } },
              { code: { coding: [{ system: "http://loinc.org", code: "8462-4" }] }, valueQuantity: { value: 80, unit: "mmHg" } },
            ],
          },
        },
        {
          fullUrl: "urn:uuid:creatinine-raw",
          resource: {
            resourceType: "Observation",
            status: "final",
            code: { coding: [{ system: "http://loinc.org", code: "2160-0", display: "Creatinine" }] },
            subject: { reference: "Patient/p1" },
            effectiveDateTime: "2026-04-01T08:00:00Z",
            valueQuantity: { value: 1.1, unit: "mg/dL" },
          },
        },
        // Unrelated derived lab summary (derivedFrom + effectivePeriod, NOT BP-related)
        {
          fullUrl: "urn:uuid:egfr-summary",
          resource: {
            resourceType: "Observation",
            status: "final",
            code: { coding: [{ system: "http://loinc.org", code: "62238-1", display: "eGFR" }] },
            subject: { reference: "Patient/p1" },
            effectivePeriod: { start: "2026-04-01T00:00:00Z", end: "2026-04-01T23:59:00Z" },
            derivedFrom: [{ reference: "urn:uuid:creatinine-raw" }],
            valueQuantity: { value: 78, unit: "mL/min" },
          },
        },
      ],
    };

    const bpRes = BP_SMBP_FROM_BUNDLE.fromBundle(bpBundleWithUnrelatedDerivedLab);
    expect(bpRes.structuralIgnored.some((i) => i.entryIndex === 3)).toBe(false);
    expect(bpRes.clinicalUnmapped.some((u) => u.entryIndex === 3 && u.resourceType === "Observation")).toBe(true);

    const cgmBundleWithUnrelatedPanel = {
      resourceType: "Bundle",
      type: "collection",
      entry: [
        makePatient("p1", "Doe", "Jane"),
        {
          fullUrl: "urn:uuid:g-1",
          resource: {
            resourceType: "Observation",
            status: "final",
            code: { coding: [{ system: "http://loinc.org", code: "99504-3" }] },
            subject: { reference: "Patient/p1" },
            effectiveDateTime: "2026-04-01T08:00:00Z",
            valueQuantity: { value: 112, unit: "mg/dL", code: "mg/dL" },
          },
        },
        {
          fullUrl: "urn:uuid:lipid-ldl",
          resource: {
            resourceType: "Observation",
            status: "final",
            code: { coding: [{ system: "http://loinc.org", code: "2089-1", display: "LDL Cholesterol" }] },
            subject: { reference: "Patient/p1" },
            effectiveDateTime: "2026-04-01T08:00:00Z",
            valueQuantity: { value: 135, unit: "mg/dL" },
          },
        },
        // Unrelated lipid panel grouper (hasMember + effectivePeriod, NOT CGM-related)
        {
          fullUrl: "urn:uuid:lipid-panel",
          resource: {
            resourceType: "Observation",
            status: "final",
            code: { coding: [{ system: "http://loinc.org", code: "24331-1", display: "Lipid panel" }] },
            subject: { reference: "Patient/p1" },
            effectivePeriod: { start: "2026-04-01T00:00:00Z", end: "2026-04-01T23:59:00Z" },
            hasMember: [{ reference: "urn:uuid:lipid-ldl" }],
          },
        },
      ],
    };

    const cgmRes = CGM_AGP_FROM_BUNDLE.fromBundle(cgmBundleWithUnrelatedPanel);
    expect(cgmRes.structuralIgnored.some((i) => i.entryIndex === 3)).toBe(false);
    expect(cgmRes.clinicalUnmapped.some((u) => u.entryIndex === 3 && u.resourceType === "Observation")).toBe(true);
  });

  test("[M1] paired HR dropped on BP duplicate-minute dedupe is NOT counted in mappedEntries and IS logged; BP/CGM extra fields & multi-device & Patient deceased/inactive are logged", () => {
    const longBpNote = "Patient reported mild headache and took 5mg amlodipine thirty minutes before reading; ".repeat(3).trim();
    const bpBundle = {
      resourceType: "Bundle",
      type: "collection",
      entry: [
        makePatient("p1", "Doe", "Jane", { deceasedBoolean: true, active: false }),
        { fullUrl: "urn:uuid:dev-a", resource: { resourceType: "Device", deviceName: [{ name: "Omron A" }] } },
        { fullUrl: "urn:uuid:dev-b", resource: { resourceType: "Device", deviceName: [{ name: "Withings B" }] } },
        // First BP at 08:00 (kept, has extra MAP component, long note + 2nd note, interpretation, method, device A)
        {
          fullUrl: "urn:uuid:bp-keep",
          resource: {
            resourceType: "Observation",
            status: "final",
            code: { coding: [{ system: "http://loinc.org", code: "85354-9" }] },
            subject: { reference: "Patient/p1" },
            effectiveDateTime: "2026-04-01T08:00:00Z",
            device: { reference: "urn:uuid:dev-a" },
            interpretation: [{ coding: [{ system: "http://terminology.hl7.org/CodeSystem/v3-ObservationInterpretation", code: "H", display: "High" }] }],
            method: { text: "Oscillometric automatic cuff" },
            note: [{ text: longBpNote }, { text: "Second clinician note" }],
            component: [
              { code: { coding: [{ system: "http://loinc.org", code: "8480-6" }] }, valueQuantity: { value: 142, unit: "mmHg" } },
              { code: { coding: [{ system: "http://loinc.org", code: "8462-4" }] }, valueQuantity: { value: 90, unit: "mmHg" } },
              { code: { coding: [{ system: "http://loinc.org", code: "8478-0", display: "Mean blood pressure" }] }, valueQuantity: { value: 107, unit: "mmHg" } },
            ],
          },
        },
        // Duplicate-minute BP at 08:00 (dropped on dedupe; will be paired with hr-2!)
        {
          fullUrl: "urn:uuid:bp-dup",
          resource: {
            resourceType: "Observation",
            status: "final",
            code: { coding: [{ system: "http://loinc.org", code: "85354-9" }] },
            subject: { reference: "Patient/p1" },
            effectiveDateTime: "2026-04-01T08:00:30Z",
            component: [
              { code: { coding: [{ system: "http://loinc.org", code: "8480-6" }] }, valueQuantity: { value: 138, unit: "mmHg" } },
              { code: { coding: [{ system: "http://loinc.org", code: "8462-4" }] }, valueQuantity: { value: 86, unit: "mmHg" } },
            ],
          },
        },
        // Second kept BP at 09:00 referencing Device B (triggers multi-device re-attribution log)
        {
          fullUrl: "urn:uuid:bp-2",
          resource: {
            resourceType: "Observation",
            status: "final",
            code: { coding: [{ system: "http://loinc.org", code: "85354-9" }] },
            subject: { reference: "Patient/p1" },
            effectiveDateTime: "2026-04-01T09:00:00Z",
            device: { reference: "urn:uuid:dev-b" },
            component: [
              { code: { coding: [{ system: "http://loinc.org", code: "8480-6" }] }, valueQuantity: { value: 126, unit: "mmHg" } },
              { code: { coding: [{ system: "http://loinc.org", code: "8462-4" }] }, valueQuantity: { value: 82, unit: "mmHg" } },
            ],
          },
        },
        // Paired HR #1 at 08:00 -> attaches to bp-keep (KEPT)
        {
          fullUrl: "urn:uuid:hr-1",
          resource: {
            resourceType: "Observation",
            status: "final",
            code: { coding: [{ system: "http://loinc.org", code: "8867-4" }] },
            subject: { reference: "Patient/p1" },
            effectiveDateTime: "2026-04-01T08:00:00Z",
            valueQuantity: { value: 74, unit: "{beats}/min" },
          },
        },
        // Paired HR #2 at 08:00 -> attaches to bp-dup, which is DROPPED on dedupe!
        {
          fullUrl: "urn:uuid:hr-2",
          resource: {
            resourceType: "Observation",
            status: "final",
            code: { coding: [{ system: "http://loinc.org", code: "8867-4" }] },
            subject: { reference: "Patient/p1" },
            effectiveDateTime: "2026-04-01T08:00:30Z",
            valueQuantity: { value: 79, unit: "/min" },
          },
        },
      ],
    };

    const res = BP_SMBP_FROM_BUNDLE.fromBundle(bpBundle);
    const bpReadings = getBpReadings(res.model).map(getBpReadingFields);
    expect(bpReadings.length).toBe(2);
    expect(bpReadings[0]!.heartRateBpm).toBe(74);
    // Mapped entries: Patient (0), Device A (1), bp-keep (3), bp-2 (5), hr-1 (6) = 5 (NOT bp-dup, hr-2, or Device B!)
    expect(res.mappedEntries).toBe(5);
    expect(res.clinicalUnmapped.some((u) => u.entryIndex === 7 && u.reason.includes("Paired standalone heart rate"))).toBe(true);
    expect(res.clinicalUnmapped.some((u) => u.entryIndex === 3 && u.path === "component" && u.summary?.includes("Mean blood pressure"))).toBe(true);
    expect(res.clinicalUnmapped.some((u) => u.entryIndex === 3 && u.path === "note" && u.reason.includes("160 UTF-8 bytes"))).toBe(true);
    expect(res.clinicalUnmapped.some((u) => u.entryIndex === 3 && u.path === "note" && u.reason.includes("first note only"))).toBe(true);
    expect(res.clinicalUnmapped.some((u) => u.entryIndex === 3 && u.path === "interpretation")).toBe(true);
    expect(res.clinicalUnmapped.some((u) => u.entryIndex === 3 && u.path === "method")).toBe(true);
    expect(res.clinicalUnmapped.some((u) => u.path === "device" && u.reason.includes("Multiple distinct devices"))).toBe(true);
    expect(res.clinicalUnmapped.some((u) => u.resourceType === "Patient" && u.path === "deceasedBoolean")).toBe(true);
    expect(res.clinicalUnmapped.some((u) => u.resourceType === "Patient" && u.path === "active")).toBe(true);
  });

  test("[M5] effectiveInstant support and mixed naive vs explicit-offset timestamp detection (bp-smbp & cgm-agp)", () => {
    const tExplicit = parseFhirTimestamp("2026-04-01T08:00:00-05:00")!;
    const tNaive = parseFhirTimestamp("2026-04-01T08:30:00")!;
    const summary = analyzeTimestampOffsets([tExplicit, tNaive]);
    expect(summary.hasMixedNaiveAndExplicit).toBe(true);
    expect(summary.dominantOffsetMinutes).toBe(-300);
    expect(summary.explicitCount).toBe(1);
    expect(summary.naiveCount).toBe(1);

    // BP: effectiveInstant works, and naive timestamp mixed with -05:00 is excluded rather than silently shifted to 03:30-05:00
    const bpMixed = {
      resourceType: "Bundle",
      type: "collection",
      entry: [
        makePatient("p1", "Doe", "Jane"),
        {
          fullUrl: "urn:uuid:bp-inst",
          resource: {
            resourceType: "Observation",
            status: "final",
            code: { coding: [{ system: "http://loinc.org", code: "85354-9" }] },
            subject: { reference: "Patient/p1" },
            effectiveInstant: "2026-04-01T08:00:00-05:00",
            component: [
              { code: { coding: [{ system: "http://loinc.org", code: "8480-6" }] }, valueQuantity: { value: 120, unit: "mmHg" } },
              { code: { coding: [{ system: "http://loinc.org", code: "8462-4" }] }, valueQuantity: { value: 80, unit: "mmHg" } },
            ],
          },
        },
        {
          fullUrl: "urn:uuid:bp-naive",
          resource: {
            resourceType: "Observation",
            status: "final",
            code: { coding: [{ system: "http://loinc.org", code: "85354-9" }] },
            subject: { reference: "Patient/p1" },
            effectiveDateTime: "2026-04-01T08:30:00",
            component: [
              { code: { coding: [{ system: "http://loinc.org", code: "8480-6" }] }, valueQuantity: { value: 140, unit: "mmHg" } },
              { code: { coding: [{ system: "http://loinc.org", code: "8462-4" }] }, valueQuantity: { value: 90, unit: "mmHg" } },
            ],
          },
        },
      ],
    };
    const bpRes = BP_SMBP_FROM_BUNDLE.fromBundle(bpMixed);
    expect(getBpReadings(bpRes.model).map(getBpReadingFields)).toEqual([
      { time: "2026-04-01T08:00:00-05:00", systolicMmHg: 120, diastolicMmHg: 80 },
    ]);
    expect(bpRes.clinicalUnmapped.some((u) => u.entryIndex === 2 && u.path === "effectiveDateTime" && u.reason.includes("Naive"))).toBe(true);

    // CGM: effectiveInstant + multi-device + Patient deceasedBoolean + mixed naive/offset timestamp
    const cgmMixed = {
      resourceType: "Bundle",
      type: "collection",
      entry: [
        makePatient("p1", "Doe", "Jane", { deceasedBoolean: true, active: false }),
        { fullUrl: "urn:uuid:dev-1", resource: { resourceType: "Device", deviceName: [{ name: "Dexcom G7" }] } },
        { fullUrl: "urn:uuid:dev-2", resource: { resourceType: "Device", deviceName: [{ name: "Libre 3" }] } },
        {
          fullUrl: "urn:uuid:g-inst-1",
          resource: {
            resourceType: "Observation",
            status: "final",
            code: { coding: [{ system: "http://loinc.org", code: "99504-3" }] },
            subject: { reference: "Patient/p1" },
            effectiveInstant: "2026-04-01T08:00:00-05:00",
            device: { reference: "urn:uuid:dev-1" },
            valueQuantity: { value: 105, unit: "mg/dL", code: "mg/dL" },
          },
        },
        {
          fullUrl: "urn:uuid:g-inst-2",
          resource: {
            resourceType: "Observation",
            status: "final",
            code: { coding: [{ system: "http://loinc.org", code: "99504-3" }] },
            subject: { reference: "Patient/p1" },
            effectiveInstant: "2026-04-01T08:05:00-05:00",
            device: { reference: "urn:uuid:dev-2" },
            valueQuantity: { value: 112, unit: "mg/dL", code: "mg/dL" },
          },
        },
        {
          fullUrl: "urn:uuid:g-naive",
          resource: {
            resourceType: "Observation",
            status: "final",
            code: { coding: [{ system: "http://loinc.org", code: "99504-3" }] },
            subject: { reference: "Patient/p1" },
            effectiveDateTime: "2026-04-01T08:10:00",
            valueQuantity: { value: 199, unit: "mg/dL", code: "mg/dL" },
          },
        },
      ],
    };
    const cgmRes = CGM_AGP_FROM_BUNDLE.fromBundle(cgmMixed);
    expect(extractCgmReadings(cgmRes.model)).toEqual([
      { time: "2026-04-01T08:00:00-05:00", mgdl: 105 },
      { time: "2026-04-01T08:05:00-05:00", mgdl: 112 },
    ]);
    expect(cgmRes.clinicalUnmapped.some((u) => u.entryIndex === 5 && u.path === "effectiveDateTime" && u.reason.includes("Naive"))).toBe(true);
    expect(cgmRes.clinicalUnmapped.some((u) => u.path === "device" && u.reason.includes("Multiple distinct devices"))).toBe(true);
    expect(cgmRes.clinicalUnmapped.some((u) => u.resourceType === "Patient" && u.path === "deceasedBoolean")).toBe(true);
    expect(cgmRes.clinicalUnmapped.some((u) => u.resourceType === "Patient" && u.path === "active")).toBe(true);

    // Direct validateQuantity helper unit checks
    expect(validateQuantity({ value: 120, unit: "mmHg", code: "mm[Hg]" }, { label: "BP", allowedUnits: new Set(["mm[hg]", "mmhg"]) }).ok).toBe(true);
    expect(validateQuantity({ value: 160, unit: "hPa" }, { label: "BP", allowedUnits: new Set(["mm[hg]", "mmhg"]) }).ok).toBe(false);
    expect(validateQuantity({ value: 40, comparator: "<", unit: "mg/dL" }, { label: "Glucose", allowedUnits: new Set(["mg/dl"]) }).ok).toBe(false);
  });
});
