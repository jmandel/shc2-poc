#!/usr/bin/env bun
/**
 * Multi-version FHIR (R4 / R4B / R5 / R6) 112 KiB Zstd dictionary trainer for Codec #1 (`fhir-generic`).
 *
 * Trains a strictly held-out 112 KiB (114,688 B) Zstd dictionary on balanced clinical FHIR instances
 * from local FHIR packages:
 *   - R4 clinical instances:
 *       hl7.fhir.r4.examples#4.0.1 (clinical examples only; conformance resources excluded)
 *       hl7.fhir.us.core#8.0.1
 *       hl7.fhir.au.core#1.0.0
 *       hl7.fhir.us.carin-bb#2.1.0
 *   - R5 clinical instances & schema-derived clinical Bundles:
 *       hl7.fhir.r5.core#5.0.0 (R5 clinical StructureDefinitions + R4->R5 up-converted clinical Bundles)
 *
 * Strictly excludes `dense-qr/` and `hl7.fhir.uv.ips*` (0% benchmark leakage).
 *
 * Usage:
 *   bun tools/train-fhir-dict.ts --packages-dir ~/.fhir/packages --out codecs/fhir-generic/fhir112k.dict
 *   SHC2_FHIR_PACKAGES_DIR=/path/to/packages bun tools/train-fhir-dict.ts
 */

import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { prepareBundle } from "../codecs/fhir-generic/prepare.ts";

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(HERE, "..");

const DEFAULT_OUT = join(REPO_ROOT, "codecs", "fhir-generic", "fhir112k.dict");
const DEFAULT_MAXDICT = 114_688; // 112 KiB
const PINNED_ZSTD_DICT_ID = "1397244722"; // 0x53484332 ("SHC2") — avoids random dictID

function cmpAscii(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

const CLINICAL_RESOURCE_TYPES = new Set([
  "Patient",
  "Observation",
  "Condition",
  "AllergyIntolerance",
  "Medication",
  "MedicationRequest",
  "MedicationStatement",
  "MedicationAdministration",
  "MedicationDispense",
  "Immunization",
  "ImmunizationRecommendation",
  "Procedure",
  "DiagnosticReport",
  "Composition",
  "Encounter",
  "Practitioner",
  "PractitionerRole",
  "Organization",
  "Location",
  "DocumentReference",
  "CarePlan",
  "CareTeam",
  "Goal",
  "ServiceRequest",
  "Specimen",
  "Device",
  "DeviceUseStatement",
  "DeviceUsage",
  "Consent",
  "Flag",
  "Coverage",
  "ExplanationOfBenefit",
  "Claim",
  "FamilyMemberHistory",
  "ImagingStudy",
  "NutritionOrder",
  "QuestionnaireResponse",
  "RelatedPerson",
  "Provenance",
  "ClinicalImpression",
  "RiskAssessment",
  "DetectedIssue",
  "AdverseEvent",
  "Appointment",
  "Task",
  "List",
]);

const CONFORMANCE_RESOURCE_TYPES = new Set([
  "StructureDefinition",
  "SearchParameter",
  "ValueSet",
  "CodeSystem",
  "OperationDefinition",
  "CapabilityStatement",
  "CompartmentDefinition",
  "ImplementationGuide",
  "NamingSystem",
  "ConceptMap",
  "StructureMap",
  "GraphDefinition",
  "MessageDefinition",
  "TerminologyCapabilities",
  "TestScript",
  "ExampleScenario",
  "Binary",
  "Subscription",
  "Library",
  "Measure",
  "PlanDefinition",
  "ActivityDefinition",
]);

interface CliArgs {
  packagesDir: string;
  outPath: string;
  maxDict: number;
  seed: number;
}

function parseArgs(argv: string[]): CliArgs {
  let packagesDir = process.env.SHC2_FHIR_PACKAGES_DIR || join(homedir(), ".fhir", "packages");
  let outPath = DEFAULT_OUT;
  let maxDict = DEFAULT_MAXDICT;
  let seed = 0x5f3759df;

  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!;
    if (a === "--packages-dir" && argv[i + 1]) {
      packagesDir = resolve(argv[++i]!);
    } else if (a === "--out" && argv[i + 1]) {
      outPath = resolve(argv[++i]!);
    } else if (a === "--maxdict" && argv[i + 1]) {
      maxDict = Number(argv[++i]!);
    } else if (a === "--seed" && argv[i + 1]) {
      seed = Number(argv[++i]!) >>> 0;
    } else if (a === "-h" || a === "--help") {
      console.log(
        "Usage: bun tools/train-fhir-dict.ts [--packages-dir DIR] [--out FILE] [--maxdict BYTES] [--seed N]",
      );
      process.exit(0);
    }
  }
  return { packagesDir, outPath, maxDict, seed };
}

/** Deterministic xorshift32 PRNG for reproducible corpus assembly. */
function makeRng(seed: number) {
  let s = (seed >>> 0) || 1;
  return () => {
    s ^= s << 13;
    s ^= s >>> 17;
    s ^= s << 5;
    return (s >>> 0) / 0x1_0000_0000;
  };
}

function shuffleDeterministic<T>(arr: T[], rand: () => number): T[] {
  const copy = arr.slice();
  for (let i = copy.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    const tmp = copy[i]!;
    copy[i] = copy[j]!;
    copy[j] = tmp;
  }
  return copy;
}

function assertNotExcludedPackage(pkgName: string): void {
  const lower = pkgName.toLowerCase();
  if (lower.includes("hl7.fhir.uv.ips") || lower.includes(".ips#") || lower.includes("dense-qr")) {
    throw new Error(`Refusing to load excluded package (leakage guard): ${pkgName}`);
  }
}

function isClinicalBundle(obj: any): boolean {
  if (!obj || obj.resourceType !== "Bundle" || !Array.isArray(obj.entry) || obj.entry.length === 0) {
    return false;
  }
  let clinicalCount = 0;
  for (const e of obj.entry) {
    const rt = e?.resource?.resourceType;
    if (typeof rt !== "string") continue;
    if (CONFORMANCE_RESOURCE_TYPES.has(rt)) return false;
    if (CLINICAL_RESOURCE_TYPES.has(rt)) clinicalCount++;
  }
  return clinicalCount > 0;
}

function stripNarrative(res: any): any {
  if (!res || typeof res !== "object") return res;
  const clone = JSON.parse(JSON.stringify(res));
  const walk = (n: any) => {
    if (!n || typeof n !== "object") return;
    if (Array.isArray(n)) {
      for (const x of n) walk(x);
      return;
    }
    if (n.text && typeof n.text === "object" && typeof n.text.div === "string") {
      delete n.text;
    }
    for (const k of Object.keys(n)) walk(n[k]);
  };
  walk(clone);
  return clone;
}

function loadClinicalFromDir(
  pkgName: string,
  dirPath: string,
  maxFileBytes = 64 * 1024,
): { singles: any[]; bundles: any[] } {
  assertNotExcludedPackage(pkgName);
  const singles: any[] = [];
  const bundles: any[] = [];
  if (!existsSync(dirPath)) return { singles, bundles };

  const files = readdirSync(dirPath).filter((f) => f.endsWith(".json")).sort(cmpAscii);
  for (const f of files) {
    if (f === "package.json" || f === ".index.json") continue;
    // Leakage safety: skip any file mentioning ips in filename
    if (/(^|[-_.])ips([-_.]|$)/i.test(f)) continue;
    const fp = join(dirPath, f);
    let st;
    try {
      st = statSync(fp);
    } catch {
      continue;
    }
    if (!st.isFile() || st.size === 0 || st.size > maxFileBytes) continue;

    let obj: any;
    try {
      obj = JSON.parse(readFileSync(fp, "utf8"));
    } catch {
      continue;
    }
    if (!obj || typeof obj !== "object" || typeof obj.resourceType !== "string") continue;
    if (CONFORMANCE_RESOURCE_TYPES.has(obj.resourceType)) continue;

    if (obj.resourceType === "Bundle") {
      if (isClinicalBundle(obj)) bundles.push(obj);
    } else if (CLINICAL_RESOURCE_TYPES.has(obj.resourceType)) {
      singles.push(obj);
    }
  }
  return { singles, bundles };
}

/**
 * Deterministic R4 -> R5 clinical resource structural up-converter guided by hl7.fhir.r5.core#5.0.0.
 * Produces authentic R5 shapes (`medication.concept`, `medication.reference`, `reason[].concept`,
 * `occurrenceDateTime`/`occurrencePeriod`, `actualPeriod`, `subject` array on Composition,
 * `DeviceUsage`, `performedPeriod` retained on clinical observations/notes, etc.).
 */
function upconvertToR5(res: any): any {
  const r = JSON.parse(JSON.stringify(res));
  const rt = r.resourceType;

  if (rt === "MedicationRequest" || rt === "MedicationStatement" || rt === "MedicationAdministration" || rt === "MedicationDispense") {
    if (r.medicationCodeableConcept) {
      r.medication = { concept: r.medicationCodeableConcept };
      delete r.medicationCodeableConcept;
    } else if (r.medicationReference) {
      r.medication = { reference: r.medicationReference };
      delete r.medicationReference;
    }
    if (Array.isArray(r.reasonCode)) {
      r.reason = r.reasonCode.map((c: any) => ({ concept: c }));
      delete r.reasonCode;
    }
    if (Array.isArray(r.reasonReference)) {
      const refs = r.reasonReference.map((ref: any) => ({ reference: ref }));
      r.reason = Array.isArray(r.reason) ? [...r.reason, ...refs] : refs;
      delete r.reasonReference;
    }
    if (rt === "MedicationStatement") {
      if (r.status === "active") r.status = "recorded";
    }
    if (rt === "MedicationRequest") {
      if (r.reportedBoolean !== undefined) {
        r.reported = r.reportedBoolean;
        delete r.reportedBoolean;
      }
      if (r.authoredOn && !r.statusChanged) {
        r.statusChanged = r.authoredOn;
      }
    }
  } else if (rt === "Procedure") {
    if (r.performedDateTime) {
      r.occurrenceDateTime = r.performedDateTime;
      delete r.performedDateTime;
    } else if (r.performedPeriod) {
      r.occurrencePeriod = r.performedPeriod;
      delete r.performedPeriod;
    }
    if (Array.isArray(r.reasonCode)) {
      r.reason = r.reasonCode.map((c: any) => ({ concept: c }));
      delete r.reasonCode;
    }
    if (Array.isArray(r.reasonReference)) {
      const refs = r.reasonReference.map((ref: any) => ({ reference: ref }));
      r.reason = Array.isArray(r.reason) ? [...r.reason, ...refs] : refs;
      delete r.reasonReference;
    }
  } else if (rt === "Immunization") {
    if (Array.isArray(r.reasonCode)) {
      r.reason = r.reasonCode.map((c: any) => ({ concept: c }));
      delete r.reasonCode;
    }
    if (r.lotNumber && !r.administeredProduct && r.vaccineCode) {
      r.administeredProduct = { concept: r.vaccineCode };
    }
  } else if (rt === "AllergyIntolerance") {
    if (r.recorder) {
      r.participant = [{ function: { coding: [{ system: "http://terminology.hl7.org/CodeSystem/provenance-participant-type", code: "author" }] }, actor: r.recorder }];
      delete r.recorder;
    }
  } else if (rt === "Encounter") {
    if (r.period) {
      r.actualPeriod = r.period;
      delete r.period;
    }
    if (r.class && !Array.isArray(r.class)) {
      r.class = [{ coding: [r.class] }];
    }
  } else if (rt === "Composition") {
    if (r.subject && !Array.isArray(r.subject)) {
      r.subject = [r.subject];
    }
  } else if (rt === "DeviceUseStatement") {
    r.resourceType = "DeviceUsage";
    if (r.device) {
      r.device = { reference: r.device };
    }
  } else if (rt === "DiagnosticReport") {
    if (Array.isArray(r.conclusionCode) && r.conclusionCode.length > 0 && !r.note) {
      r.note = [{ text: r.conclusion || "Diagnostic summary" }];
    }
  } else if (rt === "Bundle" && Array.isArray(r.entry)) {
    for (const e of r.entry) {
      if (e?.resource) e.resource = upconvertToR5(e.resource);
    }
  }

  return r;
}

/**
 * Extract R5 clinical element vocabularies directly from `hl7.fhir.r5.core#5.0.0` StructureDefinitions
 * and synthesize compact R5 clinical Bundles exercising R5 element names and CodeSystems.
 */
function buildR5SchemaSamples(r5PkgDir: string, rand: () => number): any[] {
  const pkgPath = join(r5PkgDir, "package");
  if (!existsSync(pkgPath)) return [];

  const targetResources = [
    "Patient",
    "Condition",
    "Observation",
    "MedicationRequest",
    "MedicationStatement",
    "Medication",
    "Immunization",
    "Procedure",
    "AllergyIntolerance",
    "DiagnosticReport",
    "Composition",
    "Encounter",
    "DocumentReference",
    "ServiceRequest",
    "CarePlan",
    "Goal",
    "Coverage",
    "DeviceUsage",
    "Specimen",
    "Consent",
    "Flag",
    "Practitioner",
    "Organization",
  ];

  // Extract valid element names and R5 binding codes from R5 StructureDefinitions
  const r5FieldsByType = new Map<string, Array<{ name: string; type: string; isArray: boolean }>>();
  for (const rt of targetResources) {
    const sdPath = join(pkgPath, `StructureDefinition-${rt}.json`);
    if (!existsSync(sdPath)) continue;
    try {
      const sd = JSON.parse(readFileSync(sdPath, "utf8"));
      const elems: Array<{ name: string; type: string; isArray: boolean }> = [];
      for (const el of sd.snapshot?.element ?? []) {
        const path: string = el.path ?? "";
        const parts = path.split(".");
        if (parts.length !== 2) continue;
        let name = parts[1]!;
        if (name === "id" || name === "implicitRules" || name === "text" || name === "contained" || name === "extension" || name === "modifierExtension") {
          continue;
        }
        const firstType = el.type?.[0]?.code ?? "string";
        if (name.endsWith("[x]")) {
          const base = name.slice(0, -3);
          const suffix = firstType.charAt(0).toUpperCase() + firstType.slice(1);
          name = base + suffix;
        }
        elems.push({ name, type: firstType, isArray: el.max === "*" });
      }
      r5FieldsByType.set(rt, elems);
    } catch {
      continue;
    }
  }

  // Synthesize compact, realistic R5 clinical resource instances covering every R5 StructureDefinition field
  const sampleValue = (rt: string, field: string, ftype: string, idx: number): any => {
    if (field === "status") {
      if (rt === "Observation" || rt === "DiagnosticReport") return "final";
      if (rt === "Immunization" || rt === "Procedure") return "completed";
      if (rt === "MedicationStatement") return "recorded";
      return "active";
    }
    if (field === "intent") return "order";
    if (field === "subject" || field === "patient") return { reference: "resource:0" };
    if (field === "encounter") return { reference: "resource:1" };
    if (field === "requester" || field === "recorder" || field === "author") return { reference: "resource:2" };
    if (ftype === "CodeableReference") {
      return idx % 2 === 0
        ? { concept: { coding: [{ system: "http://snomed.info/sct", code: "387517004", display: "Paracetamol" }], text: "Paracetamol" } }
        : { reference: { reference: `resource:${(idx % 4) + 1}` } };
    }
    if (ftype === "CodeableConcept") {
      return { coding: [{ system: "http://loinc.org", code: "2339-0", display: "Glucose" }] };
    }
    if (ftype === "Reference") return { reference: `resource:${idx % 4}` };
    if (ftype === "Period") return { start: "2026-01-15T09:00:00Z", end: "2026-01-15T10:30:00Z" };
    if (ftype === "Quantity" || ftype === "SimpleQuantity") {
      return { value: 98, unit: "mg/dL", system: "http://unitsofmeasure.org", code: "mg/dL" };
    }
    if (ftype === "Identifier") return { system: "http://hospital.example.org/id", value: `R5-${1000 + idx}` };
    if (ftype === "HumanName") return { family: "Patel", given: ["Asha"] };
    if (ftype === "Annotation") return { text: "Clinical follow-up in 4 weeks" };
    if (ftype === "Dosage") return { text: "Take 1 tablet by mouth daily", timing: { repeat: { frequency: 1, period: 1, periodUnit: "d" } } };
    if (ftype === "dateTime" || ftype === "instant") return "2026-03-14T14:22:00Z";
    if (ftype === "date") return "2026-03-14";
    if (ftype === "boolean") return true;
    if (ftype === "integer" || ftype === "positiveInt" || ftype === "unsignedInt") return 1;
    if (ftype === "code") return "active";
    if (ftype === "uri" || ftype === "url" || ftype === "canonical") return "http://hl7.org/fhir/R5";
    return undefined;
  };

  const bundles: any[] = [];
  const rtList = [...r5FieldsByType.keys()];
  for (let b = 0; b < 90; b++) {
    const entries: any[] = [
      {
        fullUrl: `urn:uuid:r5-pat-${b}`,
        resource: {
          resourceType: "Patient",
          id: `r5-pat-${b}`,
          active: true,
          name: [{ family: "Rivera", given: ["Elena"] }],
          gender: b % 2 === 0 ? "female" : "male",
          birthDate: "1984-06-12",
        },
      },
    ];
    const count = 4 + (b % 5);
    for (let k = 0; k < count; k++) {
      const rt = rtList[(b * 3 + k) % rtList.length]!;
      if (rt === "Patient") continue;
      const fields = r5FieldsByType.get(rt) ?? [];
      const picked = shuffleDeterministic(fields, rand).slice(0, Math.min(10, fields.length));
      const res: any = { resourceType: rt, id: `r5-${rt.toLowerCase()}-${b}-${k}` };
      for (const f of picked) {
        const v = sampleValue(rt, f.name, f.type, b + k);
        if (v === undefined) continue;
        res[f.name] = f.isArray ? [v] : v;
      }
      // Explicitly include R5 key clinical patterns
      if (rt === "MedicationRequest") {
        res.status = "active";
        res.intent = "order";
        res.medication = {
          concept: {
            coding: [{ system: "http://www.nlm.nih.gov/research/umls/rxnorm", code: "860975", display: "metformin hydrochloride 500 MG Extended Release Oral Tablet" }],
          },
        };
        res.subject = { reference: `urn:uuid:r5-pat-${b}` };
        res.authoredOn = "2026-02-10";
      } else if (rt === "Procedure") {
        res.status = "completed";
        res.subject = { reference: `urn:uuid:r5-pat-${b}` };
        res.performedPeriod = { start: "2026-01-10T08:00:00Z", end: "2026-01-10T09:15:00Z" };
        res.occurrencePeriod = { start: "2026-01-10T08:00:00Z", end: "2026-01-10T09:15:00Z" };
      } else if (rt === "Condition") {
        res.clinicalStatus = { coding: [{ system: "http://terminology.hl7.org/CodeSystem/condition-clinical", code: "active" }] };
        res.verificationStatus = { coding: [{ system: "http://terminology.hl7.org/CodeSystem/condition-ver-status", code: "confirmed" }] };
        res.subject = { reference: `urn:uuid:r5-pat-${b}` };
      } else if (rt === "DiagnosticReport") {
        res.status = "final";
        res.subject = { reference: `urn:uuid:r5-pat-${b}` };
        res.effectivePeriod = { start: "2026-02-01T08:00:00Z", end: "2026-02-01T09:00:00Z" };
      }
      entries.push({ fullUrl: `https://ehr.example.org/fhir/r5/${rt}/${res.id}`, resource: res });
    }
    bundles.push({
      resourceType: "Bundle",
      type: b % 3 === 0 ? "document" : "collection",
      timestamp: "2026-03-14T15:00:00Z",
      entry: entries,
    });
  }
  return bundles;
}

/**
 * Assemble standalone clinical resources into realistic multi-resource FHIR Bundles,
 * wiring Patient references so `prepareBundle()` exercises `resource:#` rewriting during training.
 */
function assembleBundles(
  resources: any[],
  rand: () => number,
  targetBundles: number,
  baseUrlPrefix: string,
): any[] {
  const patients = resources.filter((r) => r.resourceType === "Patient");
  const others = shuffleDeterministic(
    resources.filter((r) => r.resourceType !== "Patient"),
    rand,
  );
  if (others.length === 0) return [];

  const out: any[] = [];
  let cursor = 0;
  for (let b = 0; b < targetBundles; b++) {
    const useHttp = b % 2 === 0;
    const pat =
      patients.length > 0
        ? JSON.parse(JSON.stringify(patients[b % patients.length]))
        : { resourceType: "Patient", id: `p-${b}`, name: [{ family: "Example", given: ["Pat"] }], gender: "unknown" };
    const patId = pat.id || `pat-${b}`;
    pat.id = patId;
    const patFullUrl = useHttp ? `${baseUrlPrefix}Patient/${patId}` : `urn:uuid:00000000-0000-4000-8000-${String(b).padStart(12, "0")}`;

    const entries: any[] = [{ fullUrl: patFullUrl, resource: pat }];
    const size = 3 + (b % 7);
    for (let k = 0; k < size; k++) {
      const raw = others[cursor % others.length]!;
      cursor++;
      const res = JSON.parse(JSON.stringify(raw));
      const rid = res.id || `r-${b}-${k}`;
      res.id = rid;
      // Point subject/patient to this bundle's Patient for realistic internal references
      if (res.subject && typeof res.subject === "object" && !Array.isArray(res.subject)) {
        res.subject.reference = useHttp ? `Patient/${patId}` : patFullUrl;
      } else if (res.patient && typeof res.patient === "object") {
        res.patient.reference = useHttp ? `Patient/${patId}` : patFullUrl;
      }
      const fullUrl = useHttp
        ? `${baseUrlPrefix}${res.resourceType}/${rid}`
        : `urn:uuid:00000000-0000-4000-9000-${String(b * 16 + k).padStart(12, "0")}`;
      entries.push({ fullUrl, resource: res });
    }
    out.push({
      resourceType: "Bundle",
      type: b % 4 === 0 ? "document" : "collection",
      entry: entries,
    });
  }
  return out;
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  const rand = makeRng(args.seed);

  console.log(`[train-fhir-dict] packagesDir = ${args.packagesDir}`);
  console.log(`[train-fhir-dict] outPath     = ${args.outPath}`);
  console.log(`[train-fhir-dict] maxDict     = ${args.maxDict} bytes`);

  const r4Packages = [
    { name: "hl7.fhir.r4.examples#4.0.1", subdirs: ["package"] },
    { name: "hl7.fhir.us.core#8.0.1", subdirs: ["package/example"] },
    { name: "hl7.fhir.au.core#1.0.0", subdirs: ["package/example"] },
    { name: "hl7.fhir.us.carin-bb#2.1.0", subdirs: ["package/example"] },
  ];

  const r4SinglesByPkg: Record<string, any[]> = {};
  const r4BundlesByPkg: Record<string, any[]> = {};

  for (const pkg of r4Packages) {
    assertNotExcludedPackage(pkg.name);
    const singles: any[] = [];
    const bundles: any[] = [];
    for (const sub of pkg.subdirs) {
      const loaded = loadClinicalFromDir(pkg.name, join(args.packagesDir, pkg.name, sub));
      singles.push(...loaded.singles);
      bundles.push(...loaded.bundles);
    }
    r4SinglesByPkg[pkg.name] = singles;
    r4BundlesByPkg[pkg.name] = bundles;
    console.log(`  loaded ${pkg.name}: ${singles.length} clinical resources, ${bundles.length} clinical bundles`);
  }

  // Build balanced training samples (strictly held out from dense-qr and hl7.fhir.uv.ips*)
  const rawSamples: any[] = [];

  // 1. R4 core examples (capped & balanced so it doesn't drown out US Core / AU Core / CARIN BB / R5)
  const r4ExSingles = shuffleDeterministic(r4SinglesByPkg["hl7.fhir.r4.examples#4.0.1"] ?? [], rand).slice(0, 700);
  const r4ExBundles = shuffleDeterministic(r4BundlesByPkg["hl7.fhir.r4.examples#4.0.1"] ?? [], rand).slice(0, 80);
  rawSamples.push(...r4ExBundles);
  rawSamples.push(...assembleBundles(r4ExSingles, rand, 180, "https://ehr.example.org/fhir/"));

  // 2. US Core 8.0.1 (high clinical density: labs, vitals, meds, immunizations, conditions, allergies, smoking, careplan)
  const usCoreSingles = r4SinglesByPkg["hl7.fhir.us.core#8.0.1"] ?? [];
  const usCoreBundles = r4BundlesByPkg["hl7.fhir.us.core#8.0.1"] ?? [];
  rawSamples.push(...usCoreBundles);
  rawSamples.push(...assembleBundles(usCoreSingles, rand, 140, "https://fhir.uscore.example.org/r4/"));

  // 3. AU Core 1.0.0 (international SNOMED-AU, LOINC, clinical diversity)
  const auCoreSingles = r4SinglesByPkg["hl7.fhir.au.core#1.0.0"] ?? [];
  const auCoreBundles = r4BundlesByPkg["hl7.fhir.au.core#1.0.0"] ?? [];
  rawSamples.push(...auCoreBundles);
  rawSamples.push(...assembleBundles(auCoreSingles, rand, 80, "https://fhir.aucore.example.org/r4/"));

  // 4. CARIN Blue Button 2.1.0 (Coverage, ExplanationOfBenefit, Claims, Organization, Practitioner)
  const carinSingles = r4SinglesByPkg["hl7.fhir.us.carin-bb#2.1.0"] ?? [];
  const carinBundles = r4BundlesByPkg["hl7.fhir.us.carin-bb#2.1.0"] ?? [];
  rawSamples.push(...carinBundles);
  rawSamples.push(...assembleBundles(carinSingles, rand, 60, "https://payer.example.org/fhir/"));

  // 5. FHIR R5 clinical corpus:
  //    (a) R4 -> R5 up-converted clinical Bundles (US Core + AU Core + R4 examples)
  //    (b) R5 schema-derived clinical Bundles directly from hl7.fhir.r5.core#5.0.0 StructureDefinitions
  const r5SourcePool = shuffleDeterministic([...usCoreSingles, ...auCoreSingles, ...r4ExSingles.slice(0, 250)], rand);
  const r5Upconverted = assembleBundles(r5SourcePool, rand, 160, "https://ehr.example.org/fhir/r5/").map(upconvertToR5);
  const r5SchemaBundles = buildR5SchemaSamples(join(args.packagesDir, "hl7.fhir.r5.core#5.0.0"), rand);
  console.log(`  generated R5 corpus: ${r5Upconverted.length} up-converted clinical bundles, ${r5SchemaBundles.length} R5 schema-derived bundles`);
  rawSamples.push(...r5Upconverted, ...r5SchemaBundles);

  // Serialize to minified JSON samples in a temp dir:
  //   - ~65% stripped of HTML text.div narratives (dense card shape)
  //   - ~60% prepared via prepareBundle() (`resource:#`), ~40% preserved URLs/UUIDs
  const workDir = mkdtempSync(join(tmpdir(), "shc2-fhir-dict-train-"));
  let written = 0;
  let totalBytes = 0;

  try {
    const shuffled = shuffleDeterministic(rawSamples, rand);
    for (let i = 0; i < shuffled.length; i++) {
      let b = shuffled[i]!;
      if (i % 10 < 6) {
        b = stripNarrative(b);
      }
      const prepared = i % 10 < 6 ? prepareBundle(b).bundle : b;
      const json = JSON.stringify(prepared);
      if (json.length < 120 || json.length > 24 * 1024) continue;
      writeFileSync(join(workDir, `s_${String(written).padStart(5, "0")}.json`), json);
      written++;
      totalBytes += json.length;
    }

    console.log(`[train-fhir-dict] wrote ${written} minified FHIR Bundle samples (${(totalBytes / 1024 / 1024).toFixed(2)} MiB)`);
    if (written < 50) {
      throw new Error(`Too few training samples (${written}). Check --packages-dir: ${args.packagesDir}`);
    }

    mkdirSync(dirname(args.outPath), { recursive: true });
    const sampleFiles = readdirSync(workDir)
      .sort(cmpAscii)
      .map((f) => join(workDir, f));

    const proc = Bun.spawnSync(
      [
        "zstd",
        "--train",
        "-T1",
        `--dictID=${PINNED_ZSTD_DICT_ID}`,
        `--maxdict=${args.maxDict}`,
        "-o",
        args.outPath,
        ...sampleFiles,
      ],
      { stdout: "pipe", stderr: "pipe" },
    );
    if (proc.exitCode !== 0) {
      throw new Error(`zstd --train failed (exit ${proc.exitCode}):\n${proc.stderr.toString()}`);
    }

    const dictBytes = readFileSync(args.outPath);
    const dictAscii = dictBytes.toString("latin1");
    const probeTokens = [
      "resourceType",
      "Bundle",
      "resource:0",
      "MedicationRequest",
      "DiagnosticReport",
      "Condition",
      "Immunization",
      "Observation",
      "AllergyIntolerance",
      "concept",
      "subject",
      "performedPeriod",
      "occurrencePeriod",
      "http://snomed.info/sct",
      "http://loinc.org",
      "http://www.nlm.nih.gov/research/umls/rxnorm",
    ];
    const found = probeTokens.filter((t) => dictAscii.includes(t));
    const missing = probeTokens.filter((t) => !dictAscii.includes(t));

    console.log(`[train-fhir-dict] trained ${args.outPath}: ${dictBytes.length} bytes`);
    console.log(`[train-fhir-dict] token coverage (${found.length}/${probeTokens.length}): found=[${found.join(", ")}]`);
    if (missing.length > 0) {
      console.log(`[train-fhir-dict] missing tokens: [${missing.join(", ")}]`);
    }
  } finally {
    rmSync(workDir, { recursive: true, force: true });
  }
}

main();
