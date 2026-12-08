#!/usr/bin/env bun
/**
 * Deterministic Pure-Spec FHIR Schema Compiler (`FSHM` v1)
 * ========================================================
 *
 * Compiles official published HL7 FHIR core packages ONLY (strictly ZERO IG scraping,
 * ZERO example resources, ZERO corpus training) into:
 *   - `crates/shc2-fhir-engine/assets/fhir-schema.bin`     (raw binary table)
 *   - `crates/shc2-fhir-engine/assets/fhir-schema.bin.br`  (Brotli-11 compressed copy)
 *
 * Official HL7 inputs (resolved via `--fhir-cache`, `$FHIR_PACKAGE_CACHE`, or `$HOME/.fhir/packages`):
 *   - `hl7.fhir.r4.core#4.0.1/package/`                      (R4 base schema + required/extensible ValueSets)
 *   - `hl7.fhir.xver-extensions*\/package/other/`             (exact R4 -> R5 delta from xver-paths-4.0/5.0.json)
 *
 * ============================================================================
 * BINARY FORMAT SPECIFICATION: `FSHM` v1 (Little-Endian, Unsigned LEB128)
 * ============================================================================
 *
 * Primitives:
 *   - `u8`, `u16le`, `u32le`: fixed-width unsigned little-endian integers
 *   - `uvar`: unsigned LEB128 (7 bits/byte, MSB=1 continues)
 *   - `str`:  `uvar byte_len` followed by `byte_len` raw UTF-8 bytes (no NUL)
 *
 * Header (16 bytes, offsets 0..16):
 *   [0..4]   magic            : [u8; 4] = b"FSHM" (0x46 0x53 0x48 0x4D)
 *   [4]      format_version   : u8      = 1
 *   [5]      flags            : u8      bitmask:
 *                               bit 0 (0x01): boilerplate_last (1 = canonical boilerplate fields
 *                                             [id, meta, implicitRules, language, text, contained,
 *                                              extension, modifierExtension] are placed LAST in every
 *                                             type's element list so clinical fields occupy bits 0..7)
 *                               bit 1 (0x02): has_r5_delta (1 if R5 delta section is present)
 *                               bit 2 (0x04): has_r6_delta (1 if R6 delta section is present)
 *                               bits 3..7:    reserved (0)
 *   [6..8]   reserved         : u16le   = 0
 *   [8..12]  r5_delta_offset  : u32le   byte offset from start of file to R5 delta section (0 if absent)
 *   [12..16] r6_delta_offset  : u32le   byte offset from start of file to R6 delta section (0 if absent)
 *
 * Note on `schema_ver` wire header bits (2 bits in `shc2-fhir-engine` Byte 0):
 *   0 = schemaless (no schema table consulted)
 *   1 = FHIR R4 (parse Header + Universal URLs + R4 Base Section; skip deltas)
 *   2 = FHIR R5 (R4 Base + apply R5 Delta at `r5_delta_offset`)
 *   3 = FHIR R6 (R4 Base + R5 Delta + apply R6 Delta at `r6_delta_offset`, reserved/extensible)
 *
 * Section 1 — Universal Spec URL Table (starts at offset 16; strictly 33 entries, 0 IG URLs):
 *   exact_root_count : uvar (= 18)
 *   exact_roots      : [str; exact_root_count]
 *   prefix_count     : uvar (= 15, ordered longest-first for greedy startsWith match)
 *   prefixes         : [str; prefix_count]
 *
 * Section 2 — FHIR R4 Base Schema:
 *   r4_version       : str ("4.0.1")
 *
 *   -- Primitive types (Type IDs 0 .. P-1, sorted ASCII) --
 *   prim_count       : uvar (P = 20)
 *   primitives       : [str; P]
 *
 *   -- Non-abstract Resource Types (Wire Resource IDs 1 .. R; 0 = unknown/escape) --
 *   resource_count   : uvar (R = 146, sorted ASCII by resource name)
 *   resource_type_ix : [uvar; R]   (each is an index 0 .. T-1 into `types[]` below)
 *
 *   -- All Structured Types: Resources, Complex Types, Backbone Paths (Type IDs P .. P+T-1, sorted ASCII) --
 *   type_count       : uvar (T = 660)
 *   type_headers     : repeated T times:
 *                        kind : u8 (1 = resource, 2 = complex, 3 = backbone)
 *                        name : str
 *
 *   -- Interned Element Field Name Pool --
 *   field_name_count : uvar (F)
 *   field_names      : [str; F]
 *
 *   -- Elements per Type (repeated T times, matching `type_headers` order) --
 *   for each type i in 0..T:
 *     elem_count     : uvar
 *     elements       : repeated elem_count times (ALREADY boilerplate-last ordered!):
 *                        el_flags      : u8 bitmask:
 *                                          bit 0 (0x01): is_array (`max !== "1"`)
 *                                          bit 1 (0x02): is_choice (FHIR `[x]` element; `name` is stem)
 *                                          bit 2 (0x04): has_vs (`vs_id` follows)
 *                                          bit 3 (0x08): multi_type (`types.length > 1`)
 *                                          bit 4 (0x10): is_boilerplate (member of the 8 boilerplate fields)
 *                        field_name_id : uvar (index into `field_names[]`)
 *                        types         : if !multi_type: single `uvar type_id`
 *                                        if  multi_type: `uvar count` then `count * uvar type_id`
 *                                        (type_id < P => primitive; type_id >= P => types[type_id - P])
 *                        vs_id         : [present iff has_vs] `uvar` (index into `value_sets[]`)
 *
 *   -- Required & Extensible ValueSets (V = 286, total codes = 3,230) --
 *   vs_count         : uvar (V)
 *   value_sets       : repeated V times:
 *                        strength   : u8 (1 = required, 2 = extensible)
 *                        code_count : uvar
 *                        codes      : [str; code_count]
 *
 * Section 3 — Version Delta Section (at `r5_delta_offset` and/or `r6_delta_offset` when non-zero):
 *   target_version   : str (e.g. "5.0.0" or "6.0.0")
 *   added_root_count : uvar, followed by [str; added_root_count]   (sorted ASCII)
 *   rem_root_count   : uvar, followed by [str; rem_root_count]     (sorted ASCII)
 *   added_path_count : uvar, followed by repeated added_path_count times (sorted ASCII by path):
 *                        flags      : u8 (bit 0 = is_backbone_elements, bit 1 = is_modifier)
 *                        path       : str (e.g. "Attachment.height" or "Availability.availableTime")
 *                        item_count : uvar, followed by [str; item_count]
 *                                     (normalized type names if !is_backbone, child element names if is_backbone)
 *   chg_path_count   : uvar, followed by repeated chg_path_count times (sorted ASCII by path):
 *                        path       : str (existing R4 path with added/changed R5 types)
 *                        type_count : uvar, followed by [str; type_count] (normalized R5 types)
 *   rem_path_count   : uvar, followed by [str; rem_path_count]     (sorted ASCII)
 *
 * Usage:
 *   bun tools/gen-fhir-schema.ts [--fhir-cache <dir>] [--out <path>]
 */

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import zlib from "node:zlib";

// ---------------------------------------------------------------------------
// Constants (Strictly Pure-Spec — ZERO IG-scraped URLs!)
// ---------------------------------------------------------------------------

export const FSHM_MAGIC = "FSHM";
export const FSHM_FORMAT_VERSION = 1;

export const FSHM_FLAG_BOILERPLATE_LAST = 0x01;
export const FSHM_FLAG_HAS_R5_DELTA = 0x02;
export const FSHM_FLAG_HAS_R6_DELTA = 0x04;

export const ELEM_FLAG_IS_ARRAY = 0x01;
export const ELEM_FLAG_IS_CHOICE = 0x02;
export const ELEM_FLAG_HAS_VS = 0x04;
export const ELEM_FLAG_MULTI_TYPE = 0x08;
export const ELEM_FLAG_IS_BOILERPLATE = 0x10;

export const TYPE_KIND_RESOURCE = 1;
export const TYPE_KIND_COMPLEX = 2;
export const TYPE_KIND_BACKBONE = 3;

export const VS_STRENGTH_REQUIRED = 1;
export const VS_STRENGTH_EXTENSIBLE = 2;

export const DELTA_FLAG_IS_BACKBONE = 0x01;
export const DELTA_FLAG_IS_MODIFIER = 0x02;

/**
 * The 8 canonical FHIR boilerplate fields moved to the tail of every type's element list
 * so clinical elements always occupy bits 0..7 of compact presence bitmasks.
 */
export const BOILERPLATE_FIELD_NAMES: readonly string[] = [
  "id",
  "meta",
  "implicitRules",
  "language",
  "text",
  "contained",
  "extension",
  "modifierExtension",
];
const BOILERPLATE_SET = new Set<string>(BOILERPLATE_FIELD_NAMES);

/**
 * Strictly 18 international standard terminology/identifier roots (0 IG profile/extension URLs).
 */
export const UNIVERSAL_EXACT_ROOTS: readonly string[] = [
  "http://loinc.org",
  "http://snomed.info/sct",
  "http://unitsofmeasure.org",
  "http://www.nlm.nih.gov/research/umls/rxnorm",
  "http://hl7.org/fhir/sid/cvx",
  "http://hl7.org/fhir/sid/icd-10-cm",
  "http://hl7.org/fhir/sid/icd-10",
  "http://www.ama-assn.org/go/cpt",
  "http://hl7.org/fhir/sid/ndc",
  "http://www.whocc.no/atc",
  "http://www.ada.org/cdt",
  "http://www.cms.gov/Medicare/Coding/HCPCSReleaseCodeSets",
  "http://hl7.org/fhir/sid/us-npi",
  "http://hl7.org/fhir/sid/us-ssn",
  "urn:ietf:bcp:47",
  "urn:iso:std:iso:3166",
  "urn:iso:std:iso:11073:10101",
  "http://dicom.nema.org/resources/ontology/DCM",
];

/**
 * Strictly 15 universal spec URL prefixes (ordered longest-first for greedy startsWith).
 * 18 exact roots + 15 prefixes = 33 universal spec entries total.
 */
export const UNIVERSAL_URL_PREFIXES: readonly string[] = [
  "http://hl7.org/fhir/StructureDefinition/",
  "http://terminology.hl7.org/CodeSystem/",
  "http://terminology.hl7.org/ValueSet/",
  "http://terminology.hl7.org/",
  "http://hl7.org/fhir/ValueSet/",
  "http://hl7.org/fhir/CodeSystem/",
  "http://hl7.org/fhir/sid/",
  "http://hl7.org/fhir/us/",
  "http://hl7.org/fhir/uv/",
  "http://hl7.org/fhir/",
  "urn:oid:",
  "urn:uuid:",
  "urn:ietf:rfc:",
  "https://",
  "http://",
];

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export interface CompiledElement {
  /** Field name (for `[x]` choice types, this is the stem e.g. "value") */
  name: string;
  /** True if FHIR max !== "1" */
  isArray: boolean;
  /** True if FHIR path ends with `[x]` */
  isChoice: boolean;
  /** True if field is in BOILERPLATE_FIELD_NAMES */
  isBoilerplate: boolean;
  /** Allowed FHIR type names (primitive, complex, resource, or backbone path) */
  types: string[];
  /** Optional index into `valueSets[]` */
  vsId?: number;
  /** Binding strength when `vsId` is set */
  vsStrength?: "required" | "extensible";
}

export interface CompiledType {
  name: string;
  kind: "resource" | "complex" | "backbone";
  elements: CompiledElement[];
}

export interface CompiledValueSet {
  strength: "required" | "extensible";
  codes: string[];
}

export interface SchemaDeltaAddedPath {
  path: string;
  isBackbone: boolean;
  isModifier: boolean;
  /** Type names (if !isBackbone) or child element names (if isBackbone) */
  items: string[];
}

export interface SchemaDeltaChangedPath {
  path: string;
  types: string[];
}

export interface CompiledSchemaDelta {
  targetVersion: string;
  addedRoots: string[];
  removedRoots: string[];
  addedPaths: SchemaDeltaAddedPath[];
  changedPaths: SchemaDeltaChangedPath[];
  removedPaths: string[];
}

export interface ParsedFhirSchema {
  formatVersion: number;
  flags: number;
  boilerplateLast: boolean;
  r5DeltaOffset: number;
  r6DeltaOffset: number;
  exactRoots: string[];
  prefixes: string[];
  r4Version: string;
  primitiveTypes: string[];
  resourceTypes: string[];
  resourceTypeIndices: number[];
  types: CompiledType[];
  typesByName: Map<string, CompiledType>;
  fieldNames: string[];
  valueSets: CompiledValueSet[];
  r5Delta: CompiledSchemaDelta | null;
  r6Delta: CompiledSchemaDelta | null;
}

export interface GenFhirSchemaResult {
  binPath: string;
  brPath: string;
  rawBytes: number;
  br11Bytes: number;
  resourceCount: number;
  primitiveCount: number;
  typeCount: number;
  elementCount: number;
  valueSetCount: number;
  valueSetCodeCount: number;
  universalUrlCount: number;
  hasR5Delta: boolean;
  r5AddedPaths: number;
  r5ChangedPaths: number;
  r5RemovedPaths: number;
}

// ---------------------------------------------------------------------------
// Deterministic Sorting & Path Helpers
// ---------------------------------------------------------------------------

function cmpAscii(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

export function resolveFhirCacheDir(cliCache?: string): string {
  if (cliCache) return path.resolve(cliCache);
  if (process.env.FHIR_PACKAGE_CACHE) return path.resolve(process.env.FHIR_PACKAGE_CACHE);
  return path.join(os.homedir(), ".fhir", "packages");
}

export const PINNED_R4_CORE_PKG = "hl7.fhir.r4.core#4.0.1";
export const PINNED_XVER_PKG = "hl7.fhir.xver-extensions#0.1.0";

function findXverOtherDir(fhirCache: string, xverPkg = PINNED_XVER_PKG): string | null {
  if (!fs.existsSync(fhirCache)) return null;
  const pinnedDir = path.join(fhirCache, xverPkg, "package", "other");
  if (
    fs.existsSync(path.join(pinnedDir, "xver-paths-4.0.json")) &&
    fs.existsSync(path.join(pinnedDir, "xver-paths-5.0.json"))
  ) {
    return pinnedDir;
  }
  throw new Error(
    `Missing pinned HL7 cross-version package ${xverPkg} at: ${pinnedDir} (install ${xverPkg} or pass --xver-pkg explicitly)`,
  );
}

// ---------------------------------------------------------------------------
// R4 Core Extraction (strictly hl7.fhir.r4.core#4.0.1)
// ---------------------------------------------------------------------------

function normalizeFhirType(code: string): string {
  if (code === "http://hl7.org/fhirpath/System.String") return "string";
  if (code.startsWith("http://hl7.org/fhirpath/System.")) {
    const tail = code.slice("http://hl7.org/fhirpath/System.".length).toLowerCase();
    if (tail === "boolean") return "boolean";
    if (tail === "integer") return "integer";
    if (tail === "decimal") return "decimal";
    if (tail === "date") return "date";
    if (tail === "datetime") return "dateTime";
    if (tail === "time") return "time";
    return "string";
  }
  return code;
}

function extractCodesFromConcept(concepts: unknown, out: string[]): void {
  if (!Array.isArray(concepts)) return;
  for (const c of concepts) {
    if (c && typeof c === "object") {
      const obj = c as Record<string, unknown>;
      if (typeof obj.code === "string") out.push(obj.code);
      if (obj.concept) extractCodesFromConcept(obj.concept, out);
    }
  }
}

function loadR4ValueSetTables(pkgDir: string): Map<string, string[]> {
  const files = fs.readdirSync(pkgDir).sort(cmpAscii);
  const csMap = new Map<string, string[]>();
  for (const f of files) {
    if (!f.startsWith("CodeSystem-") || !f.endsWith(".json")) continue;
    const cs = JSON.parse(fs.readFileSync(path.join(pkgDir, f), "utf8")) as Record<string, unknown>;
    if (typeof cs.url === "string") {
      const codes: string[] = [];
      extractCodesFromConcept(cs.concept, codes);
      if (codes.length > 0) csMap.set(cs.url.split("|")[0]!, codes);
    }
  }

  const vsMap = new Map<string, string[]>();
  for (const f of files) {
    if (!f.startsWith("ValueSet-") || !f.endsWith(".json")) continue;
    const vs = JSON.parse(fs.readFileSync(path.join(pkgDir, f), "utf8")) as {
      url?: string;
      expansion?: { contains?: unknown[] };
      compose?: { include?: Array<{ system?: string; filter?: unknown; concept?: Array<{ code?: string }> }> };
    };
    if (typeof vs.url !== "string") continue;
    const codes = new Set<string>();
    if (Array.isArray(vs.expansion?.contains)) {
      const walk = (arr: unknown[]) => {
        for (const item of arr) {
          if (item && typeof item === "object") {
            const c = item as { code?: unknown; contains?: unknown[] };
            if (typeof c.code === "string") codes.add(c.code);
            if (Array.isArray(c.contains)) walk(c.contains);
          }
        }
      };
      walk(vs.expansion.contains);
    }
    if (Array.isArray(vs.compose?.include)) {
      for (const inc of vs.compose.include) {
        if (Array.isArray(inc.concept)) {
          for (const c of inc.concept) {
            if (typeof c.code === "string") codes.add(c.code);
          }
        } else if (typeof inc.system === "string" && !inc.filter) {
          const sysCodes = csMap.get(inc.system.split("|")[0]!);
          if (sysCodes) {
            for (const c of sysCodes) codes.add(c);
          }
        }
      }
    }
    if (codes.size > 0) {
      vsMap.set(vs.url.split("|")[0]!, [...codes]);
    }
  }
  return vsMap;
}

interface RawR4Schema {
  version: string;
  resourceTypes: string[];
  primitiveTypes: string[];
  types: Map<string, CompiledType>;
  valueSets: CompiledValueSet[];
}

function extractR4BaseSchema(fhirCache: string): RawR4Schema {
  const r4Pkg = path.join(fhirCache, "hl7.fhir.r4.core#4.0.1", "package");
  if (!fs.existsSync(r4Pkg)) {
    throw new Error(`Missing official HL7 R4 core package at: ${r4Pkg}`);
  }

  const vsMap = loadR4ValueSetTables(r4Pkg);
  const files = fs
    .readdirSync(r4Pkg)
    .filter((f) => f.startsWith("StructureDefinition-") && f.endsWith(".json"))
    .sort(cmpAscii);

  const primitiveTypes: string[] = [];
  const resourceTypes: string[] = [];
  const types = new Map<string, CompiledType>();
  const usedVsIndex = new Map<string, number>();
  const valueSets: CompiledValueSet[] = [];

  const getOrAddVs = (url: string, strength: "required" | "extensible"): number | undefined => {
    const clean = url.split("|")[0]!;
    const codes = vsMap.get(clean);
    if (!codes || codes.length === 0 || codes.length > 512) return undefined;
    const existing = usedVsIndex.get(clean);
    if (existing !== undefined) return existing;
    const id = valueSets.length;
    usedVsIndex.set(clean, id);
    valueSets.push({ strength, codes });
    return id;
  };

  for (const f of files) {
    const sd = JSON.parse(fs.readFileSync(path.join(r4Pkg, f), "utf8")) as {
      derivation?: string;
      kind?: string;
      type?: string;
      abstract?: boolean;
      snapshot?: {
        element?: Array<{
          path: string;
          max?: string;
          contentReference?: string;
          type?: Array<{ code: string }>;
          binding?: { strength?: string; valueSet?: string };
        }>;
      };
    };
    if (sd.derivation !== "specialization" || typeof sd.type !== "string") continue;
    if (sd.kind === "primitive-type") {
      primitiveTypes.push(sd.type);
      continue;
    }
    if (sd.kind !== "resource" && sd.kind !== "complex-type") continue;
    if (sd.kind === "resource" && !sd.abstract) {
      resourceTypes.push(sd.type);
    }

    const elements = sd.snapshot?.element ?? [];
    if (elements.length === 0) continue;

    // Group direct children by parent path
    const childrenByParent = new Map<string, typeof elements>();
    for (let i = 1; i < elements.length; i++) {
      const el = elements[i]!;
      const p = el.path;
      const lastDot = p.lastIndexOf(".");
      if (lastDot < 0) continue;
      const parentPath = p.slice(0, lastDot);
      let list = childrenByParent.get(parentPath);
      if (!list) {
        list = [];
        childrenByParent.set(parentPath, list);
      }
      list.push(el);
    }

    for (const [parentPath, childEls] of childrenByParent.entries()) {
      const isRoot = parentPath === sd.type;
      const compiledEls: CompiledElement[] = [];

      for (const el of childEls) {
        const rawName = el.path.slice(parentPath.length + 1);
        const isChoice = rawName.endsWith("[x]");
        const name = isChoice ? rawName.slice(0, -3) : rawName;
        const isArray = el.max !== "1";
        const isBoilerplate = BOILERPLATE_SET.has(name);

        let elTypes: string[] = [];
        if (typeof el.contentReference === "string" && el.contentReference.startsWith("#")) {
          elTypes = [el.contentReference.slice(1)];
        } else if (childrenByParent.has(el.path)) {
          elTypes = [el.path];
        } else {
          const seen = new Set<string>();
          for (const t of el.type ?? []) {
            const norm = normalizeFhirType(t.code);
            if (!seen.has(norm)) {
              seen.add(norm);
              elTypes.push(norm);
            }
          }
          if (elTypes.length === 0) elTypes = ["string"];
        }

        let vsId: number | undefined;
        let vsStrength: "required" | "extensible" | undefined;
        if (
          el.binding &&
          (el.binding.strength === "required" || el.binding.strength === "extensible") &&
          typeof el.binding.valueSet === "string" &&
          (elTypes.includes("code") || elTypes.includes("Coding") || elTypes.includes("CodeableConcept"))
        ) {
          vsId = getOrAddVs(el.binding.valueSet, el.binding.strength);
          if (vsId !== undefined) vsStrength = el.binding.strength;
        }

        const compiled: CompiledElement = {
          name,
          isArray,
          isChoice,
          isBoilerplate,
          types: elTypes,
        };
        if (vsId !== undefined) {
          compiled.vsId = vsId;
          compiled.vsStrength = vsStrength;
        }
        compiledEls.push(compiled);
      }

      // Apply boilerplate-last ordering deterministically:
      // all clinical/non-boilerplate elements first (preserving snapshot order),
      // then boilerplate elements (id..modifierExtension) last (preserving snapshot order).
      const orderedEls = [
        ...compiledEls.filter((e) => !e.isBoilerplate),
        ...compiledEls.filter((e) => e.isBoilerplate),
      ];

      types.set(parentPath, {
        name: parentPath,
        kind: isRoot ? (sd.kind === "resource" ? "resource" : "complex") : "backbone",
        elements: orderedEls,
      });
    }
  }

  resourceTypes.sort(cmpAscii);
  primitiveTypes.sort(cmpAscii);

  return {
    version: "4.0.1",
    resourceTypes,
    primitiveTypes,
    types,
    valueSets,
  };
}

// ---------------------------------------------------------------------------
// R4 -> R5 Delta Extraction (strictly hl7.fhir.xver-extensions*)
// ---------------------------------------------------------------------------

interface XverPathEntry {
  modifier?: boolean;
  types?: string[];
  elements?: string[];
}

function extractR4ToR5Delta(fhirCache: string, xverPkg = PINNED_XVER_PKG): CompiledSchemaDelta | null {
  const otherDir = findXverOtherDir(fhirCache, xverPkg);
  if (!otherDir) return null;

  const p4 = JSON.parse(fs.readFileSync(path.join(otherDir, "xver-paths-4.0.json"), "utf8")) as Record<
    string,
    XverPathEntry
  >;
  const p5 = JSON.parse(fs.readFileSync(path.join(otherDir, "xver-paths-5.0.json"), "utf8")) as Record<
    string,
    XverPathEntry
  >;

  const r4Roots = new Set<string>();
  const r5Roots = new Set<string>();
  for (const k of Object.keys(p4)) {
    if (k !== "doco") r4Roots.add(k.split(".")[0]!);
  }
  for (const k of Object.keys(p5)) {
    if (k !== "doco") r5Roots.add(k.split(".")[0]!);
  }

  const addedRoots = [...r5Roots].filter((r) => !r4Roots.has(r)).sort(cmpAscii);
  const removedRoots = [...r4Roots].filter((r) => !r5Roots.has(r)).sort(cmpAscii);

  const r4Paths = new Set(Object.keys(p4).filter((k) => k !== "doco"));
  const r5Paths = [...Object.keys(p5).filter((k) => k !== "doco")].sort(cmpAscii);

  const addedPaths: SchemaDeltaAddedPath[] = [];
  const changedPaths: SchemaDeltaChangedPath[] = [];
  const removedPaths: string[] = [];

  for (const k of r5Paths) {
    const e5 = p5[k] ?? {};
    if (!r4Paths.has(k)) {
      const isBackbone = Array.isArray(e5.elements) && !Array.isArray(e5.types);
      const rawItems = isBackbone ? (e5.elements ?? []) : (e5.types ?? []);
      const items = rawItems.map((s) => s.replace(/^!/, ""));
      addedPaths.push({
        path: k,
        isBackbone,
        isModifier: e5.modifier === true,
        items,
      });
    } else if (Array.isArray(e5.types)) {
      const hasNewType = e5.types.some((t) => !t.startsWith("!"));
      if (hasNewType) {
        changedPaths.push({
          path: k,
          types: e5.types.map((t) => t.replace(/^!/, "")),
        });
      }
    }
  }

  for (const k of [...r4Paths].sort(cmpAscii)) {
    if (!(k in p5)) removedPaths.push(k);
  }

  return {
    targetVersion: "5.0.0",
    addedRoots,
    removedRoots,
    addedPaths,
    changedPaths,
    removedPaths,
  };
}

// ---------------------------------------------------------------------------
// Low-Level Binary Writer / Reader
// ---------------------------------------------------------------------------

const UTF8_ENC = new TextEncoder();
const UTF8_DEC = new TextDecoder("utf-8", { fatal: true });

class BinWriter {
  private buf: Uint8Array;
  len = 0;

  constructor(initial = 131072) {
    this.buf = new Uint8Array(initial);
  }

  private ensure(extra: number): void {
    if (this.len + extra <= this.buf.length) return;
    let next = this.buf.length * 2;
    while (next < this.len + extra) next *= 2;
    const grown = new Uint8Array(next);
    grown.set(this.buf.subarray(0, this.len));
    this.buf = grown;
  }

  writeU8(v: number): void {
    this.ensure(1);
    this.buf[this.len++] = v & 0xff;
  }

  writeU16LE(v: number): void {
    this.ensure(2);
    this.buf[this.len++] = v & 0xff;
    this.buf[this.len++] = (v >>> 8) & 0xff;
  }

  writeU32LE(v: number): void {
    this.ensure(4);
    this.buf[this.len++] = v & 0xff;
    this.buf[this.len++] = (v >>> 8) & 0xff;
    this.buf[this.len++] = (v >>> 16) & 0xff;
    this.buf[this.len++] = (v >>> 24) & 0xff;
  }

  patchU32LE(offset: number, v: number): void {
    this.buf[offset] = v & 0xff;
    this.buf[offset + 1] = (v >>> 8) & 0xff;
    this.buf[offset + 2] = (v >>> 16) & 0xff;
    this.buf[offset + 3] = (v >>> 24) & 0xff;
  }

  writeBytes(b: Uint8Array): void {
    this.ensure(b.length);
    this.buf.set(b, this.len);
    this.len += b.length;
  }

  writeUvar(n: number): void {
    if (!Number.isSafeInteger(n) || n < 0 || n > 0xffffffff) {
      throw new RangeError(`Invalid uvar value: ${n}`);
    }
    let v = n >>> 0;
    this.ensure(5);
    while (v >= 0x80) {
      this.buf[this.len++] = (v & 0x7f) | 0x80;
      v >>>= 7;
    }
    this.buf[this.len++] = v;
  }

  writeStr(s: string): void {
    const b = UTF8_ENC.encode(s);
    this.writeUvar(b.length);
    this.writeBytes(b);
  }

  finish(): Uint8Array {
    return this.buf.slice(0, this.len);
  }
}

class BinReader {
  pos = 0;
  constructor(private readonly buf: Uint8Array) {}

  readU8(): number {
    if (this.pos >= this.buf.length) throw new Error("Unexpected EOF reading u8");
    return this.buf[this.pos++]!;
  }

  readU16LE(): number {
    if (this.pos + 2 > this.buf.length) throw new Error("Unexpected EOF reading u16le");
    const v = this.buf[this.pos]! | (this.buf[this.pos + 1]! << 8);
    this.pos += 2;
    return v;
  }

  readU32LE(): number {
    if (this.pos + 4 > this.buf.length) throw new Error("Unexpected EOF reading u32le");
    const v =
      (this.buf[this.pos]! |
        (this.buf[this.pos + 1]! << 8) |
        (this.buf[this.pos + 2]! << 16) |
        (this.buf[this.pos + 3]! << 24)) >>>
      0;
    this.pos += 4;
    return v;
  }

  readUvar(): number {
    let v = 0;
    let shift = 0;
    while (true) {
      const b = this.readU8();
      v |= (b & 0x7f) << shift;
      if ((b & 0x80) === 0) return v >>> 0;
      shift += 7;
      if (shift > 35) throw new Error("uvar overflow");
    }
  }

  readStr(): string {
    const len = this.readUvar();
    if (this.pos + len > this.buf.length) throw new Error("Unexpected EOF reading str");
    const s = UTF8_DEC.decode(this.buf.subarray(this.pos, this.pos + len));
    this.pos += len;
    return s;
  }
}

// ---------------------------------------------------------------------------
// FSHM v1 Serializer & Reference Parser
// ---------------------------------------------------------------------------

function writeDeltaSection(w: BinWriter, delta: CompiledSchemaDelta): void {
  w.writeStr(delta.targetVersion);

  w.writeUvar(delta.addedRoots.length);
  for (const r of delta.addedRoots) w.writeStr(r);

  w.writeUvar(delta.removedRoots.length);
  for (const r of delta.removedRoots) w.writeStr(r);

  w.writeUvar(delta.addedPaths.length);
  for (const ap of delta.addedPaths) {
    const flags = (ap.isBackbone ? DELTA_FLAG_IS_BACKBONE : 0) | (ap.isModifier ? DELTA_FLAG_IS_MODIFIER : 0);
    w.writeU8(flags);
    w.writeStr(ap.path);
    w.writeUvar(ap.items.length);
    for (const item of ap.items) w.writeStr(item);
  }

  w.writeUvar(delta.changedPaths.length);
  for (const cp of delta.changedPaths) {
    w.writeStr(cp.path);
    w.writeUvar(cp.types.length);
    for (const t of cp.types) w.writeStr(t);
  }

  w.writeUvar(delta.removedPaths.length);
  for (const rp of delta.removedPaths) w.writeStr(rp);
}

function readDeltaSection(r: BinReader): CompiledSchemaDelta {
  const targetVersion = r.readStr();

  const addedRootCount = r.readUvar();
  const addedRoots: string[] = [];
  for (let i = 0; i < addedRootCount; i++) addedRoots.push(r.readStr());

  const removedRootCount = r.readUvar();
  const removedRoots: string[] = [];
  for (let i = 0; i < removedRootCount; i++) removedRoots.push(r.readStr());

  const addedPathCount = r.readUvar();
  const addedPaths: SchemaDeltaAddedPath[] = [];
  for (let i = 0; i < addedPathCount; i++) {
    const flags = r.readU8();
    const p = r.readStr();
    const itemCount = r.readUvar();
    const items: string[] = [];
    for (let j = 0; j < itemCount; j++) items.push(r.readStr());
    addedPaths.push({
      path: p,
      isBackbone: (flags & DELTA_FLAG_IS_BACKBONE) !== 0,
      isModifier: (flags & DELTA_FLAG_IS_MODIFIER) !== 0,
      items,
    });
  }

  const changedPathCount = r.readUvar();
  const changedPaths: SchemaDeltaChangedPath[] = [];
  for (let i = 0; i < changedPathCount; i++) {
    const p = r.readStr();
    const typeCount = r.readUvar();
    const types: string[] = [];
    for (let j = 0; j < typeCount; j++) types.push(r.readStr());
    changedPaths.push({ path: p, types });
  }

  const removedPathCount = r.readUvar();
  const removedPaths: string[] = [];
  for (let i = 0; i < removedPathCount; i++) removedPaths.push(r.readStr());

  return {
    targetVersion,
    addedRoots,
    removedRoots,
    addedPaths,
    changedPaths,
    removedPaths,
  };
}

export function encodeFhirSchemaBin(
  r4: RawR4Schema,
  r5Delta: CompiledSchemaDelta | null,
  r6Delta: CompiledSchemaDelta | null = null,
): Uint8Array {
  const w = new BinWriter(262144);

  const flags =
    FSHM_FLAG_BOILERPLATE_LAST |
    (r5Delta ? FSHM_FLAG_HAS_R5_DELTA : 0) |
    (r6Delta ? FSHM_FLAG_HAS_R6_DELTA : 0);

  // 16-byte fixed header
  w.writeBytes(UTF8_ENC.encode(FSHM_MAGIC));
  w.writeU8(FSHM_FORMAT_VERSION);
  w.writeU8(flags);
  w.writeU16LE(0); // reserved
  const r5OffPos = w.len;
  w.writeU32LE(0); // patched below
  const r6OffPos = w.len;
  w.writeU32LE(0); // patched below

  // Section 1: 33 Universal Spec URL Roots & Prefixes
  w.writeUvar(UNIVERSAL_EXACT_ROOTS.length);
  for (const root of UNIVERSAL_EXACT_ROOTS) w.writeStr(root);
  w.writeUvar(UNIVERSAL_URL_PREFIXES.length);
  for (const pfx of UNIVERSAL_URL_PREFIXES) w.writeStr(pfx);

  // Section 2: R4 Base Schema
  w.writeStr(r4.version);

  const typeList = [...r4.types.keys()].sort(cmpAscii);
  const typeIndexByName = new Map<string, number>();
  typeList.forEach((name, idx) => typeIndexByName.set(name, idx));

  const typeIdMap = new Map<string, number>();
  r4.primitiveTypes.forEach((p, idx) => typeIdMap.set(p, idx));
  typeList.forEach((t, idx) => typeIdMap.set(t, r4.primitiveTypes.length + idx));

  // Intern field names deterministically in sorted type order
  const fieldNameToId = new Map<string, number>();
  const fieldNames: string[] = [];
  const getFieldNameId = (name: string): number => {
    let id = fieldNameToId.get(name);
    if (id === undefined) {
      id = fieldNames.length;
      fieldNameToId.set(name, id);
      fieldNames.push(name);
    }
    return id;
  };
  for (const tName of typeList) {
    for (const el of r4.types.get(tName)!.elements) {
      getFieldNameId(el.name);
    }
  }

  // Primitives
  w.writeUvar(r4.primitiveTypes.length);
  for (const p of r4.primitiveTypes) w.writeStr(p);

  // Resource types (indices into typeList)
  w.writeUvar(r4.resourceTypes.length);
  for (const resName of r4.resourceTypes) {
    const idx = typeIndexByName.get(resName);
    if (idx === undefined) throw new Error(`Resource type missing from types table: ${resName}`);
    w.writeUvar(idx);
  }

  // Type headers
  w.writeUvar(typeList.length);
  for (const tName of typeList) {
    const ct = r4.types.get(tName)!;
    const kindByte =
      ct.kind === "resource" ? TYPE_KIND_RESOURCE : ct.kind === "complex" ? TYPE_KIND_COMPLEX : TYPE_KIND_BACKBONE;
    w.writeU8(kindByte);
    w.writeStr(tName);
  }

  // Field name pool
  w.writeUvar(fieldNames.length);
  for (const fn of fieldNames) w.writeStr(fn);

  // Elements per type (already boilerplate-last)
  for (const tName of typeList) {
    const els = r4.types.get(tName)!.elements;
    w.writeUvar(els.length);
    for (const el of els) {
      const elFlags =
        (el.isArray ? ELEM_FLAG_IS_ARRAY : 0) |
        (el.isChoice ? ELEM_FLAG_IS_CHOICE : 0) |
        (el.vsId !== undefined ? ELEM_FLAG_HAS_VS : 0) |
        (el.types.length > 1 ? ELEM_FLAG_MULTI_TYPE : 0) |
        (el.isBoilerplate ? ELEM_FLAG_IS_BOILERPLATE : 0);
      w.writeU8(elFlags);
      w.writeUvar(getFieldNameId(el.name));
      if (el.types.length === 1) {
        w.writeUvar(typeIdMap.get(el.types[0]!) ?? 0);
      } else {
        w.writeUvar(el.types.length);
        for (const tn of el.types) w.writeUvar(typeIdMap.get(tn) ?? 0);
      }
      if (el.vsId !== undefined) w.writeUvar(el.vsId);
    }
  }

  // ValueSets
  w.writeUvar(r4.valueSets.length);
  for (const vs of r4.valueSets) {
    w.writeU8(vs.strength === "required" ? VS_STRENGTH_REQUIRED : VS_STRENGTH_EXTENSIBLE);
    w.writeUvar(vs.codes.length);
    for (const c of vs.codes) w.writeStr(c);
  }

  // Section 3: R5 Delta
  if (r5Delta) {
    w.patchU32LE(r5OffPos, w.len);
    writeDeltaSection(w, r5Delta);
  }

  // Section 4: Extensible R6 Delta slot
  if (r6Delta) {
    w.patchU32LE(r6OffPos, w.len);
    writeDeltaSection(w, r6Delta);
  }

  return w.finish();
}

export function parseFhirSchemaBin(bytes: Uint8Array): ParsedFhirSchema {
  if (bytes.length < 16) throw new Error("FSHM buffer too short");
  const magic = UTF8_DEC.decode(bytes.subarray(0, 4));
  if (magic !== FSHM_MAGIC) throw new Error(`Bad FSHM magic: ${magic}`);

  const r = new BinReader(bytes);
  r.pos = 4;
  const formatVersion = r.readU8();
  if (formatVersion !== FSHM_FORMAT_VERSION) {
    throw new Error(`Unsupported FSHM format version: ${formatVersion}`);
  }
  const flags = r.readU8();
  const reserved = r.readU16LE();
  if (reserved !== 0) throw new Error(`Non-zero FSHM reserved field: ${reserved}`);
  const r5DeltaOffset = r.readU32LE();
  const r6DeltaOffset = r.readU32LE();

  // Section 1: Universal URLs
  const exactCount = r.readUvar();
  const exactRoots: string[] = [];
  for (let i = 0; i < exactCount; i++) exactRoots.push(r.readStr());

  const prefixCount = r.readUvar();
  const prefixes: string[] = [];
  for (let i = 0; i < prefixCount; i++) prefixes.push(r.readStr());

  // Section 2: R4 Base
  const r4Version = r.readStr();

  const primCount = r.readUvar();
  const primitiveTypes: string[] = [];
  for (let i = 0; i < primCount; i++) primitiveTypes.push(r.readStr());

  const resourceCount = r.readUvar();
  const resourceTypeIndices: number[] = [];
  for (let i = 0; i < resourceCount; i++) resourceTypeIndices.push(r.readUvar());

  const typeCount = r.readUvar();
  const typeHeaders: Array<{ kind: "resource" | "complex" | "backbone"; name: string }> = [];
  for (let i = 0; i < typeCount; i++) {
    const kb = r.readU8();
    const kind =
      kb === TYPE_KIND_RESOURCE ? "resource" : kb === TYPE_KIND_COMPLEX ? "complex" : "backbone";
    typeHeaders.push({ kind, name: r.readStr() });
  }

  const allTypeNames = [...primitiveTypes, ...typeHeaders.map((h) => h.name)];

  const fieldNameCount = r.readUvar();
  const fieldNames: string[] = [];
  for (let i = 0; i < fieldNameCount; i++) fieldNames.push(r.readStr());

  const types: CompiledType[] = [];
  const typesByName = new Map<string, CompiledType>();
  for (let i = 0; i < typeCount; i++) {
    const hdr = typeHeaders[i]!;
    const elemCount = r.readUvar();
    const elements: CompiledElement[] = [];
    for (let j = 0; j < elemCount; j++) {
      const ef = r.readU8();
      const fieldNameId = r.readUvar();
      const name = fieldNames[fieldNameId];
      if (name === undefined) throw new Error(`Invalid fieldNameId: ${fieldNameId}`);
      const elTypes: string[] = [];
      if ((ef & ELEM_FLAG_MULTI_TYPE) !== 0) {
        const tc = r.readUvar();
        for (let k = 0; k < tc; k++) {
          const tid = r.readUvar();
          elTypes.push(allTypeNames[tid] ?? "string");
        }
      } else {
        const tid = r.readUvar();
        elTypes.push(allTypeNames[tid] ?? "string");
      }
      const el: CompiledElement = {
        name,
        isArray: (ef & ELEM_FLAG_IS_ARRAY) !== 0,
        isChoice: (ef & ELEM_FLAG_IS_CHOICE) !== 0,
        isBoilerplate: (ef & ELEM_FLAG_IS_BOILERPLATE) !== 0,
        types: elTypes,
      };
      if ((ef & ELEM_FLAG_HAS_VS) !== 0) {
        el.vsId = r.readUvar();
      }
      elements.push(el);
    }
    const ct: CompiledType = { name: hdr.name, kind: hdr.kind, elements };
    types.push(ct);
    typesByName.set(ct.name, ct);
  }

  const vsCount = r.readUvar();
  const valueSets: CompiledValueSet[] = [];
  for (let i = 0; i < vsCount; i++) {
    const sb = r.readU8();
    const strength = sb === VS_STRENGTH_REQUIRED ? "required" : "extensible";
    const codeCount = r.readUvar();
    const codes: string[] = [];
    for (let j = 0; j < codeCount; j++) codes.push(r.readStr());
    valueSets.push({ strength, codes });
  }

  // Attach vsStrength back to elements for convenience
  for (const ct of types) {
    for (const el of ct.elements) {
      if (el.vsId !== undefined) {
        el.vsStrength = valueSets[el.vsId]?.strength;
      }
    }
  }

  const resourceTypes = resourceTypeIndices.map((idx) => {
    const hdr = typeHeaders[idx];
    if (!hdr) throw new Error(`Invalid resource type index: ${idx}`);
    return hdr.name;
  });

  let r5Delta: CompiledSchemaDelta | null = null;
  if (r5DeltaOffset > 0) {
    r.pos = r5DeltaOffset;
    r5Delta = readDeltaSection(r);
  }

  let r6Delta: CompiledSchemaDelta | null = null;
  if (r6DeltaOffset > 0) {
    r.pos = r6DeltaOffset;
    r6Delta = readDeltaSection(r);
  }

  return {
    formatVersion,
    flags,
    boilerplateLast: (flags & FSHM_FLAG_BOILERPLATE_LAST) !== 0,
    r5DeltaOffset,
    r6DeltaOffset,
    exactRoots,
    prefixes,
    r4Version,
    primitiveTypes,
    resourceTypes,
    resourceTypeIndices,
    types,
    typesByName,
    fieldNames,
    valueSets,
    r5Delta,
    r6Delta,
  };
}

// ---------------------------------------------------------------------------
// Public Generator API
// ---------------------------------------------------------------------------

export function generateFhirSchemaAssets(options?: {
  fhirCache?: string;
  outBinPath?: string;
  xverPkg?: string;
}): GenFhirSchemaResult {
  const repoRoot = path.resolve(import.meta.dir, "..");
  const fhirCache = resolveFhirCacheDir(options?.fhirCache);
  const binPath = path.resolve(
    options?.outBinPath ?? path.join(repoRoot, "crates", "shc2-fhir-engine", "assets", "fhir-schema.bin"),
  );
  const brPath = `${binPath}.br`;

  const r4 = extractR4BaseSchema(fhirCache);
  const r5Delta = extractR4ToR5Delta(fhirCache, options?.xverPkg ?? PINNED_XVER_PKG);
  const binBuf = encodeFhirSchemaBin(r4, r5Delta, null);
  const brBuf = zlib.brotliCompressSync(binBuf, {
    params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 11 },
  });

  fs.mkdirSync(path.dirname(binPath), { recursive: true });
  fs.writeFileSync(binPath, binBuf);
  fs.writeFileSync(brPath, brBuf);

  let elementCount = 0;
  for (const t of r4.types.values()) elementCount += t.elements.length;
  const valueSetCodeCount = r4.valueSets.reduce((sum, vs) => sum + vs.codes.length, 0);

  return {
    binPath,
    brPath,
    rawBytes: binBuf.length,
    br11Bytes: brBuf.length,
    resourceCount: r4.resourceTypes.length,
    primitiveCount: r4.primitiveTypes.length,
    typeCount: r4.types.size,
    elementCount,
    valueSetCount: r4.valueSets.length,
    valueSetCodeCount,
    universalUrlCount: UNIVERSAL_EXACT_ROOTS.length + UNIVERSAL_URL_PREFIXES.length,
    hasR5Delta: r5Delta !== null,
    r5AddedPaths: r5Delta?.addedPaths.length ?? 0,
    r5ChangedPaths: r5Delta?.changedPaths.length ?? 0,
    r5RemovedPaths: r5Delta?.removedPaths.length ?? 0,
  };
}

// ---------------------------------------------------------------------------
// CLI Entry Point
// ---------------------------------------------------------------------------

function parseCliArgs(argv: string[]): { fhirCache?: string; outBinPath?: string; xverPkg?: string } {
  let fhirCache: string | undefined;
  let outBinPath: string | undefined;
  let xverPkg: string | undefined;
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!;
    if (a === "-h" || a === "--help") {
      console.log(`Usage: bun tools/gen-fhir-schema.ts [--fhir-cache <dir>] [--xver-pkg <pkg>] [--out <path>]`);
      process.exit(0);
    } else if (a === "--fhir-cache") {
      fhirCache = argv[++i];
    } else if (a.startsWith("--fhir-cache=")) {
      fhirCache = a.slice("--fhir-cache=".length);
    } else if (a === "--xver-pkg") {
      xverPkg = argv[++i];
    } else if (a.startsWith("--xver-pkg=")) {
      xverPkg = a.slice("--xver-pkg=".length);
    } else if (a === "--out") {
      outBinPath = argv[++i];
    } else if (a.startsWith("--out=")) {
      outBinPath = a.slice("--out=".length);
    }
  }
  return { fhirCache, outBinPath, xverPkg };
}

if (import.meta.main) {
  const args = parseCliArgs(process.argv.slice(2));
  const res = generateFhirSchemaAssets(args);
  console.log(
    `Generated fhir-schema.bin (${res.rawBytes.toLocaleString()} B raw, ${res.br11Bytes.toLocaleString()} B Br11):\n` +
      `  R4 Base: ${res.resourceCount} resources, ${res.primitiveCount} primitives, ${res.typeCount} types, ${res.elementCount} elements (boilerplate-last)\n` +
      `  ValueSets: ${res.valueSetCount} required+extensible (${res.valueSetCodeCount.toLocaleString()} codes)\n` +
      `  Universal URLs: ${res.universalUrlCount} (${UNIVERSAL_EXACT_ROOTS.length} exact roots + ${UNIVERSAL_URL_PREFIXES.length} prefixes)\n` +
      `  R5 Delta: ${res.hasR5Delta ? `+${res.r5AddedPaths} added, ~${res.r5ChangedPaths} changed, -${res.r5RemovedPaths} removed` : "not present"}`,
  );
}
