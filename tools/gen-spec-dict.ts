#!/usr/bin/env bun
/**
 * Deterministic Pure-Spec Hot-Last Dictionary Compiler (`SpecDict-2M` & `SpecDict-112K`)
 * ======================================================================================
 *
 * Generates compressed public text inputs for the Pack compiler.
 *   - `assets/merkle-inputs/spec-dict-2m.br`    (exact 2,097,152 B raw Hot-Last)
 *   - `assets/merkle-inputs/spec-dict-112k.br`  (exact   114,688 B raw Hot-Last)
 *
 * STRICT ZERO-OVERFIT RULE (Track R12):
 *   Sources are STRICTLY limited to official HL7 published core & terminology packages:
 *     - `hl7.fhir.r4.core#4.0.1/package/`   (StructureDefinition, CodeSystem, ValueSet ONLY)
 *     - `hl7.terminology#7.5.0/package/`    (CodeSystem, ValueSet ONLY)
 *   NEVER reads `hl7.fhir.r4.examples`, IG packages, `scratch/bench-corpus/`, `scratch/ig-examples/`,
 *   or any example resource!
 *
 * Hot-Last Layout (matching Track R12's `SpecDict-2M` construction):
 *   In LZ77 / Brotli / LZMA1 preset dictionaries, bytes closest to the END of the dictionary have
 *   the smallest backward distance (cheapest distance symbol). Therefore we rank Pure-Spec content
 *   from HOTTEST (highest priority) to COLDEST, select up to exact `targetBytes`, and REVERSE the
 *   blocks so the hottest FHIR tokens sit at the VERY END of the uncompressed byte buffer:
 *     [COLDEST at offset 0 ... HOTTEST at offset targetBytes - 1]
 *   Priority tiers (from hottest -> coldest):
 *     1. Core FHIR URL roots/prefixes, resource reference prefixes, MIME/XHTML/language/status tokens,
 *        top 600 R4 Core element names, and R4 Core StructureDefinition URL tails (`tok"`)
 *     2. Top 1,500 Pure-Spec clinical & FHIR vocabulary words (`word `)
 *     3. R4 Core LOINC & UCUM `code"display"` pairs
 *     4. R4 Core & THO 7.5.0 HL7 administrative/clinical CodeSystem `code"display"` pairs
 *     5. Top 8,000 R4 Core StructureDefinition short/binding phrases (`phrase"`)
 *     6. R4 Core & THO 7.5.0 CodeSystem & ValueSet canonical URLs (`url"`)
 *     7. THO 7.5.0 SNOMED GPS/ValueSet `code"display"` pairs
 *     8. R4 Core DICOM & THO HIPAA/Tribal taxonomy `code"display"` pairs
 *     9. Remaining top Pure-Spec vocabulary words (1,500..4,000)
 *
 * Usage:
 *   bun tools/gen-spec-dict.ts [--fhir-cache <dir>] [--out-dir <dir>]
 */

import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import { resolveFhirCacheDir } from "./gen-fhir-schema.ts";
import { cmpUtf8Str, extractOfficialPackageTerms } from "./gen-tho-pack.ts";

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

export const SPEC_DICT_2M_BYTES = 2 * 1024 * 1024; // 2,097,152 B exact
export const SPEC_DICT_112K_BYTES = 112 * 1024; // 114,688 B exact

const R4_CORE_PKG = "hl7.fhir.r4.core#4.0.1";
const THO_PKG = "hl7.terminology#7.5.0";

export interface SpecDictOutputStats {
  brPath: string;
  rawBytes: number;
  br11Bytes: number;
  blocksIncluded: number;
}

export interface GenSpecDictResult {
  dict2m: SpecDictOutputStats;
  dict112k: SpecDictOutputStats;
  totalPoolBytes: number;
  conceptCount: number;
}

// ---------------------------------------------------------------------------
// Pure-Spec Token Harvester
// ---------------------------------------------------------------------------

function escQ(s: string): string {
  return s.replace(/\\/g, "").replace(/"/g, "'").replace(/[\r\n\t]+/g, " ").trim();
}

function uniqPreserveOrder(arr: readonly string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const s of arr) {
    if (!seen.has(s)) {
      seen.add(s);
      out.push(s);
    }
  }
  return out;
}

/**
 * Truncate a UTF-8 buffer to at most `maxBytes` without splitting a multi-byte character.
 * If fewer than `maxBytes` remain after backing off a partial codepoint, pads with ASCII spaces (`0x20`).
 */
function sliceExactUtf8Bytes(buf: Buffer, exactBytes: number): Buffer {
  if (buf.length === exactBytes) return buf;
  if (buf.length < exactBytes) {
    const pad = Buffer.alloc(exactBytes - buf.length, 0x20);
    return Buffer.concat([buf, pad]);
  }
  let end = exactBytes;
  // Walk back while at a UTF-8 continuation byte (10xxxxxx)
  while (end > 0 && (buf[end]! & 0xc0) === 0x80) end--;
  // Verify the start byte at `end` is not truncated; if it was, `end` already excludes the partial sequence!
  const trimmed = buf.subarray(0, end);
  if (trimmed.length === exactBytes) return trimmed;
  const pad = Buffer.alloc(exactBytes - trimmed.length, 0x20);
  return Buffer.concat([trimmed, pad]);
}

function buildHotLastDict(
  rankedBlocks: readonly Buffer[],
  targetBytes: number,
): { buf: Buffer; blocksIncluded: number } {
  const selected: Buffer[] = [];
  let used = 0;
  for (const b of rankedBlocks) {
    if (used + b.length > targetBytes) {
      if (used < targetBytes) {
        selected.push(sliceExactUtf8Bytes(b, targetBytes - used));
        used = targetBytes;
      }
      break;
    }
    selected.push(b);
    used += b.length;
  }
  if (used < targetBytes) {
    selected.push(Buffer.alloc(targetBytes - used, 0x20));
  }
  // HOT-LAST: reverse selected blocks so hottest Tier-A tokens sit at the VERY END of the dict!
  selected.reverse();
  const out = Buffer.concat(selected);
  if (out.length !== targetBytes) {
    throw new Error(`Internal dict length mismatch: got ${out.length}, expected ${targetBytes}`);
  }
  return { buf: out, blocksIncluded: selected.length };
}

function buildPureSpecRankedBlocks(fhirCache: string): {
  rankedBlocks: Buffer[];
  totalPoolBytes: number;
  conceptCount: number;
} {
  const r4Dir = path.join(fhirCache, R4_CORE_PKG, "package");
  const thoDir = path.join(fhirCache, THO_PKG, "package");
  if (!fs.existsSync(r4Dir)) throw new Error(`Missing official R4 Core package: ${r4Dir}`);
  if (!fs.existsSync(thoDir)) throw new Error(`Missing official THO 7.5.0 package: ${thoDir}`);

  // 1. Extract strictly R4 Core + THO 7.5.0 terms (ZERO IG packages, ZERO examples!)
  const r4Terms = extractOfficialPackageTerms(fhirCache, [R4_CORE_PKG]);
  const thoTerms = extractOfficialPackageTerms(fhirCache, [THO_PKG]);

  const m3Concepts: Array<{ system: string; code: string; display: string }> = [];
  const m3Seen = new Map<string, number>();
  const addM3 = (system: string, code: string, display: string) => {
    const key = `${system}\x00${code}`;
    const prev = m3Seen.get(key);
    if (prev === undefined) {
      m3Seen.set(key, m3Concepts.length);
      m3Concepts.push({ system, code, display });
    } else if (!m3Concepts[prev]!.display && display) {
      m3Concepts[prev]!.display = display;
    }
  };

  const r4Sorted = [...r4Terms.values()].sort((a, b) =>
    a.system === b.system ? cmpUtf8Str(a.code, b.code) : cmpUtf8Str(a.system, b.system),
  );
  const thoSorted = [...thoTerms.values()].sort((a, b) =>
    a.system === b.system ? cmpUtf8Str(a.code, b.code) : cmpUtf8Str(a.system, b.system),
  );

  for (const e of r4Sorted) {
    if (
      e.system !== "http://dicom.nema.org/resources/ontology/DCM" &&
      e.system !== "http://loinc.org" &&
      e.system !== "http://snomed.info/sct"
    ) {
      addM3(e.system, e.code, e.pt);
    }
  }
  for (const e of thoSorted) {
    if (e.system !== "http://snomed.info/sct") addM3(e.system, e.code, e.pt);
  }
  for (const e of r4Sorted) {
    if (e.system === "http://loinc.org" || e.system === "http://snomed.info/sct") {
      addM3(e.system, e.code, e.pt);
    }
  }
  for (const e of thoSorted) {
    if (e.system === "http://snomed.info/sct") addM3(e.system, e.code, e.pt);
  }
  for (const e of r4Sorted) {
    if (e.system === "http://dicom.nema.org/resources/ontology/DCM") addM3(e.system, e.code, e.pt);
  }

  // 2. Harvest StructureDefinition URLs, element names, short/binding phrases, and CodeSystem/ValueSet URLs
  const sdUrls: string[] = [];
  const csUrls: string[] = [];
  const vsUrls: string[] = [];
  const elemNames = new Map<string, number>();
  const specPhrases = new Map<string, number>();
  const specWords = new Map<string, number>();

  const addWordFreq = (txt: string, weight = 1) => {
    const words = txt.match(/[A-Za-z][A-Za-z0-9'-]{2,30}/g);
    if (!words) return;
    for (const w of words) specWords.set(w, (specWords.get(w) ?? 0) + weight);
  };

  // STRICT filter: ONLY StructureDefinition-*, CodeSystem-*, ValueSet-* JSONs!
  for (const f of fs.readdirSync(r4Dir).sort(cmpUtf8Str)) {
    // Normalize the republished 4.0.1 package to the original dictionary
    // input set. These three serialization extensions were absent there.
    if (/^StructureDefinition-structuredefinition-(json|rdf|xml)-type\.json$/.test(f)) continue;
    if (!f.endsWith(".json")) continue;
    if (
      !f.startsWith("StructureDefinition-") &&
      !f.startsWith("CodeSystem-") &&
      !f.startsWith("ValueSet-")
    ) {
      continue;
    }
    let j: Record<string, unknown>;
    try {
      j = JSON.parse(fs.readFileSync(path.join(r4Dir, f), "utf8")) as Record<string, unknown>;
    } catch {
      continue;
    }
    if (j.resourceType === "StructureDefinition") {
      if (typeof j.url === "string") sdUrls.push(j.url);
      if (typeof j.title === "string") {
        const t = escQ(j.title);
        if (t.length >= 3 && t.length <= 120) specPhrases.set(t, (specPhrases.get(t) ?? 0) + 3);
        addWordFreq(t, 2);
      }
      const snap = j.snapshot as { element?: Array<Record<string, unknown>> } | undefined;
      const diff = j.differential as { element?: Array<Record<string, unknown>> } | undefined;
      const els = snap?.element ?? diff?.element ?? [];
      for (const el of els) {
        if (typeof el.path === "string") {
          const seg = el.path.split(".").pop()!;
          elemNames.set(seg, (elemNames.get(seg) ?? 0) + 1);
        }
        if (typeof el.short === "string") {
          const s = escQ(el.short);
          if (s.length >= 3 && s.length <= 100) specPhrases.set(s, (specPhrases.get(s) ?? 0) + 1);
          addWordFreq(s, 1);
        }
        const binding = el.binding as { description?: unknown } | undefined;
        if (typeof binding?.description === "string") {
          const d = escQ(binding.description);
          if (d.length >= 3 && d.length <= 100) specPhrases.set(d, (specPhrases.get(d) ?? 0) + 1);
          addWordFreq(d, 1);
        }
      }
    } else if (j.resourceType === "CodeSystem" && typeof j.url === "string") {
      csUrls.push(j.url);
    } else if (j.resourceType === "ValueSet" && typeof j.url === "string") {
      vsUrls.push(j.url);
    }
  }

  for (const f of fs.readdirSync(thoDir).sort(cmpUtf8Str)) {
    if (!f.endsWith(".json")) continue;
    if (!f.startsWith("CodeSystem-") && !f.startsWith("ValueSet-")) continue;
    let j: Record<string, unknown>;
    try {
      j = JSON.parse(fs.readFileSync(path.join(thoDir, f), "utf8")) as Record<string, unknown>;
    } catch {
      continue;
    }
    if (j.resourceType === "CodeSystem" && typeof j.url === "string") csUrls.push(j.url);
    else if (j.resourceType === "ValueSet" && typeof j.url === "string") vsUrls.push(j.url);
  }

  for (const c of m3Concepts) {
    if (c.display) addWordFreq(c.display, 1);
  }

  const sortByFreqDesc = (m: Map<string, number>) =>
    [...m.entries()].sort((a, b) => (b[1] !== a[1] ? b[1] - a[1] : cmpUtf8Str(a[0], b[0])));

  // Tier A (HOTTEST -> placed at the very END of the dictionary)
  const tierACoreTokens: string[] = [
    "http://hl7.org/fhir/StructureDefinition/",
    "http://terminology.hl7.org/CodeSystem/",
    "http://hl7.org/fhir/us/",
    "http://hl7.org/fhir/uv/",
    "http://hl7.org/fhir/",
    "http://loinc.org",
    "http://snomed.info/sct",
    "http://unitsofmeasure.org",
    "http://www.nlm.nih.gov/research/umls/rxnorm",
    "urn:oid:",
    "urn:uuid:",
    "urn:ietf:bcp:47",
    "urn:iso:std:iso:3166",
    "StructureDefinition/",
    "CodeSystem/",
    "ValueSet/",
    "Organization/",
    "Practitioner/",
    "PractitionerRole/",
    "Patient/",
    "Encounter/",
    "Location/",
    "Observation/",
    "Condition/",
    "Procedure/",
    "Medication/",
    "MedicationRequest/",
    "DiagnosticReport/",
    "DocumentReference/",
    "ServiceRequest/",
    "Specimen/",
    "Coverage/",
    "InsurancePlan/",
    "HealthcareService/",
    "Endpoint/",
    "Questionnaire/",
    "QuestionnaireResponse/",
    "CarePlan/",
    "CareTeam/",
    "Goal/",
    "AllergyIntolerance/",
    "Immunization/",
    "Device/",
    "ExplanationOfBenefit/",
    "Claim/",
    '<div xmlns="http://www.w3.org/1999/xhtml">',
    "</div>",
    "<p>",
    "</p>",
    "<table>",
    "</table>",
    "<tr>",
    "</tr>",
    "<td>",
    "</td>",
    "<th>",
    "</th>",
    "<ul>",
    "</ul>",
    "<li>",
    "</li>",
    "<span>",
    "</span>",
    "<br/>",
    "<b>",
    "</b>",
    "application/pdf",
    "application/fhir+json",
    "text/plain",
    "text/html",
    "image/png",
    "image/jpeg",
    "en-US",
    "en",
    "US",
    "USA",
    "official",
    "usual",
    "temp",
    "home",
    "work",
    "mobile",
    "phone",
    "email",
    "fax",
    "male",
    "female",
    "other",
    "unknown",
    "active",
    "inactive",
    "final",
    "preliminary",
    "completed",
    "entered-in-error",
    "2020-",
    "2021-",
    "2022-",
    "2023-",
    "2024-",
    "2025-",
    "2026-",
    "2019-",
    "2018-",
    "2017-",
    "2016-",
    "2015-",
    "T00:00:00Z",
    "T00:00:00+00:00",
    ...sortByFreqDesc(elemNames)
      .slice(0, 600)
      .map((x) => x[0]),
    ...uniqPreserveOrder(sdUrls).map((u) => u.replace(/^http:\/\/hl7\.org\/fhir\/StructureDefinition\//, "")),
  ];

  const topSpecWords = sortByFreqDesc(specWords)
    .slice(0, 4000)
    .map((x) => x[0]);

  const coreHl7Entries: string[] = [];
  const clinicalR4Entries: string[] = [];
  const thoSnomedEntries: string[] = [];
  const dicomHipaaEntries: string[] = [];

  const seenPair = new Set<string>();
  for (const c of m3Concepts) {
    const code = escQ(c.code);
    const disp = escQ(c.display);
    if (!code) continue;
    const line = disp && disp !== code ? `${code}"${disp}"` : `${code}"`;
    if (seenPair.has(line)) continue;
    seenPair.add(line);

    if (
      c.system === "http://dicom.nema.org/resources/ontology/DCM" ||
      c.system.includes("HIPAA") ||
      c.system.includes("Tribal")
    ) {
      dicomHipaaEntries.push(line);
    } else if (c.system === "http://snomed.info/sct") {
      thoSnomedEntries.push(line);
    } else if (c.system === "http://loinc.org" || c.system === "http://unitsofmeasure.org") {
      clinicalR4Entries.push(line);
    } else {
      coreHl7Entries.push(line);
    }
  }

  const specUrlEntries = uniqPreserveOrder([...csUrls, ...vsUrls]).map((u) => `${escQ(u)}"`);
  const topPhrases = sortByFreqDesc(specPhrases)
    .slice(0, 8000)
    .map((x) => `${x[0]}"`);

  const rankedBlocks: Buffer[] = [];
  const pushBlock = (items: readonly string[]) => {
    for (const it of items) {
      rankedBlocks.push(Buffer.from(it, "utf8"));
    }
  };

  pushBlock(uniqPreserveOrder(tierACoreTokens).map((t) => `${escQ(t)}"`));
  pushBlock(topSpecWords.slice(0, 1500).map((w) => `${w} `));
  pushBlock(clinicalR4Entries);
  pushBlock(coreHl7Entries);
  pushBlock(topPhrases);
  pushBlock(specUrlEntries);
  pushBlock(thoSnomedEntries);
  pushBlock(dicomHipaaEntries);
  pushBlock(topSpecWords.slice(1500).map((w) => `${w} `));

  const totalPoolBytes = rankedBlocks.reduce((acc, b) => acc + b.length, 0);
  return { rankedBlocks, totalPoolBytes, conceptCount: m3Concepts.length };
}

// ---------------------------------------------------------------------------
// Public Generator API
// ---------------------------------------------------------------------------

export function generateSpecDictAssets(options?: {
  fhirCache?: string;
  outDir?: string;
}): GenSpecDictResult {
  const repoRoot = path.resolve(import.meta.dir, "..");
  const fhirCache = resolveFhirCacheDir(options?.fhirCache);
  const outDir = path.resolve(
    options?.outDir ?? path.join(repoRoot, "assets", "merkle-inputs"),
  );
  fs.mkdirSync(outDir, { recursive: true });

  const { rankedBlocks, totalPoolBytes, conceptCount } = buildPureSpecRankedBlocks(fhirCache);

  const emitOne = (filename: string, targetBytes: number): SpecDictOutputStats => {
    const { buf, blocksIncluded } = buildHotLastDict(rankedBlocks, targetBytes);
    const br = zlib.brotliCompressSync(buf, {
      params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 11 },
    });
    const brPath = path.join(outDir, filename);
    fs.writeFileSync(brPath, br);
    return {
      brPath,
      rawBytes: buf.length,
      br11Bytes: br.length,
      blocksIncluded,
    };
  };

  const dict2m = emitOne("spec-dict-2m.br", SPEC_DICT_2M_BYTES);
  const dict112k = emitOne("spec-dict-112k.br", SPEC_DICT_112K_BYTES);

  return {
    dict2m,
    dict112k,
    totalPoolBytes,
    conceptCount,
  };
}

// ---------------------------------------------------------------------------
// CLI Entry Point
// ---------------------------------------------------------------------------

function parseCliArgs(argv: string[]): { fhirCache?: string; outDir?: string } {
  let fhirCache: string | undefined;
  let outDir: string | undefined;
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!;
    if (a === "-h" || a === "--help") {
      console.log(`Usage: bun tools/gen-spec-dict.ts [--fhir-cache <dir>] [--out-dir <dir>]`);
      process.exit(0);
    } else if (a === "--fhir-cache") {
      fhirCache = argv[++i];
    } else if (a.startsWith("--fhir-cache=")) {
      fhirCache = a.slice("--fhir-cache=".length);
    } else if (a === "--out-dir") {
      outDir = argv[++i];
    } else if (a.startsWith("--out-dir=")) {
      outDir = a.slice("--out-dir=".length);
    }
  }
  return { fhirCache, outDir };
}

if (import.meta.main) {
  const args = parseCliArgs(process.argv.slice(2));
  const res = generateSpecDictAssets(args);
  console.log(
    `Generated Pure-Spec Hot-Last dictionaries (pool=${res.totalPoolBytes.toLocaleString()} B from ${res.conceptCount.toLocaleString()} R4+THO concepts, 0 examples):\n` +
      `  spec-dict-2m.br:   ${res.dict2m.rawBytes.toLocaleString()} B raw -> ${res.dict2m.br11Bytes.toLocaleString()} B Br11 (${res.dict2m.blocksIncluded.toLocaleString()} blocks)\n` +
      `  spec-dict-112k.br: ${res.dict112k.rawBytes.toLocaleString()} B raw -> ${res.dict112k.br11Bytes.toLocaleString()} B Br11 (${res.dict112k.blocksIncluded.toLocaleString()} blocks)`,
  );
}
