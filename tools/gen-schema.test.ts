import { describe, expect, test } from "bun:test";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import {
  discoverCodecs,
  generateSchemaForCodec,
  REPO_ROOT,
  runGenSchemas,
} from "./gen-schema.ts";

/* ------------------------------------------------------------------ */
/* Zero-dependency JSON Schema 2020-12 validator                       */
/* ------------------------------------------------------------------ */

type Schema = Record<string, any> | boolean;

export interface ValidationError {
  path: string;
  message: string;
}

const ANNOTATIONS = new Set([
  "$schema",
  "$id",
  "$defs",
  "$comment",
  "title",
  "description",
  "examples",
  "format",
]);

const ASSERTIONS = new Set([
  "$ref",
  "type",
  "const",
  "enum",
  "anyOf",
  "oneOf",
  "allOf",
  "not",
  "properties",
  "required",
  "additionalProperties",
  "propertyNames",
  "maxProperties",
  "items",
  "prefixItems",
  "minItems",
  "maxItems",
  "minimum",
  "maximum",
  "exclusiveMinimum",
  "exclusiveMaximum",
  "minLength",
  "maxLength",
  "pattern",
]);

function jsonTypeOf(v: unknown): string {
  if (v === null) return "null";
  if (Array.isArray(v)) return "array";
  if (typeof v === "number") return Number.isInteger(v) ? "integer" : "number";
  return typeof v;
}

function matchesType(v: unknown, expected: string): boolean {
  const actual = jsonTypeOf(v);
  return actual === expected || (expected === "number" && actual === "integer");
}

function deepEqual(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (typeof a !== "object" || typeof b !== "object" || a === null || b === null) return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  if (Array.isArray(a)) {
    const ba = b as unknown[];
    return a.length === ba.length && a.every((x, i) => deepEqual(x, ba[i]));
  }
  const oa = a as Record<string, unknown>;
  const ob = b as Record<string, unknown>;
  const ka = Object.keys(oa);
  const kb = Object.keys(ob);
  return ka.length === kb.length && ka.every((k) => k in ob && deepEqual(oa[k], ob[k]));
}

/** Walks a schema and checks that every `$ref` resolves cleanly and every keyword is supported. */
export function auditSchemaStructure(root: Record<string, any>): {
  refs: string[];
  danglingRefs: string[];
  unknownKeywords: string[];
} {
  const refs: string[] = [];
  const danglingRefs: string[] = [];
  const unknownKeywords: string[] = [];

  const walk = (node: unknown, path: string, isMapContainer = false) => {
    if (!node || typeof node !== "object") return;
    if (Array.isArray(node)) {
      node.forEach((item, idx) => walk(item, `${path}[${idx}]`, false));
      return;
    }
    const obj = node as Record<string, unknown>;
    if (isMapContainer) {
      for (const [k, v] of Object.entries(obj)) {
        walk(v, `${path}.${k}`, false);
      }
      return;
    }
    for (const [k, v] of Object.entries(obj)) {
      if (!ASSERTIONS.has(k) && !ANNOTATIONS.has(k)) {
        unknownKeywords.push(`${path}.${k}`);
      }
      if (k === "$ref" && typeof v === "string") {
        refs.push(v);
        const m = /^#\/\$defs\/([^/]+)$/.exec(v);
        if (!m || !root.$defs || !(m[1]! in root.$defs)) {
          danglingRefs.push(`${path}: ${v}`);
        }
      }
      if (k === "const" || k === "enum" || k === "examples" || k === "required") continue;
      if (k === "properties" || k === "$defs") {
        walk(v, `${path}.${k}`, true);
      } else if (typeof v === "object" && v !== null) {
        walk(v, `${path}.${k}`, false);
      }
    }
  };

  walk(root, "$", false);
  return { refs, danglingRefs, unknownKeywords };
}

export function compileValidator(root: Record<string, any>) {
  const regexCache = new Map<string, RegExp>();
  const getRegex = (pat: string) => {
    let re = regexCache.get(pat);
    if (!re) {
      re = new RegExp(pat, "u");
      regexCache.set(pat, re);
    }
    return re;
  };

  const resolveRef = (ref: string): Schema => {
    const m = /^#\/\$defs\/([^/]+)$/.exec(ref);
    if (!m || !root.$defs || !(m[1]! in root.$defs)) {
      throw new Error(`Unresolved $ref: ${ref}`);
    }
    return root.$defs[m[1]!];
  };

  const constSets = new WeakMap<object, Set<unknown> | null>();
  const getConstSet = (branches: Schema[]): Set<unknown> | null => {
    if (!constSets.has(branches)) {
      const plain = branches.every(
        (b) =>
          typeof b === "object" &&
          b !== null &&
          "const" in b &&
          typeof b.const !== "object" &&
          Object.keys(b).every((k) => k === "const" || ANNOTATIONS.has(k)),
      );
      const set = plain ? new Set(branches.map((b: any) => b.const)) : null;
      constSets.set(branches, set && set.size === branches.length ? set : null);
    }
    return constSets.get(branches)!;
  };

  function check(s: Schema, v: unknown, path: string, out: ValidationError[] | null): boolean {
    if (s === true) return true;
    let ok = true;
    const fail = (msg: () => string) => {
      ok = false;
      if (out) out.push({ path: path || "$", message: msg() });
      return !out;
    };
    if (s === false) {
      fail(() => "value is not allowed (false schema)");
      return false;
    }

    if (typeof s.$ref === "string") {
      if (!check(resolveRef(s.$ref), v, path, out)) {
        ok = false;
        if (!out) return false;
      }
    }

    if (s.type !== undefined) {
      const allowed = Array.isArray(s.type) ? s.type : [s.type];
      if (!allowed.some((t: string) => matchesType(v, t))) {
        if (fail(() => `expected ${allowed.join(" | ")}, got ${jsonTypeOf(v)}`)) return false;
      }
    }

    if ("const" in s && !deepEqual(v, s.const)) {
      if (fail(() => `expected const ${JSON.stringify(s.const)}, got ${JSON.stringify(v)?.slice(0, 60)}`)) return false;
    }

    if (Array.isArray(s.enum) && !s.enum.some((x: unknown) => deepEqual(x, v))) {
      if (fail(() => `${JSON.stringify(v)?.slice(0, 60)} is not in enum (${s.enum.length} values)`)) return false;
    }

    if (Array.isArray(s.allOf)) {
      for (const sub of s.allOf) {
        if (!check(sub, v, path, out)) {
          ok = false;
          if (!out) return false;
        }
      }
    }

    const passes = (sub: Schema) => check(sub, v, path, null);
    const summarize = (sub: Schema) => {
      const errs: ValidationError[] = [];
      check(sub, v, path, errs);
      return errs[0] ? `${errs[0].path}: ${errs[0].message}` : "failed";
    };

    if (Array.isArray(s.anyOf)) {
      if (!s.anyOf.some(passes)) {
        if (fail(() => `matched none of anyOf (${s.anyOf.map(summarize).join(" | ")})`)) return false;
      }
    }

    if (Array.isArray(s.oneOf)) {
      const fastSet = getConstSet(s.oneOf);
      const count = fastSet ? (fastSet.has(v) ? 1 : 0) : s.oneOf.filter(passes).length;
      if (count !== 1) {
        if (
          fail(() =>
            count > 1
              ? `matched ${count} oneOf branches (expected 1)`
              : `matched none of oneOf (${s.oneOf.map(summarize).join(" | ")})`,
          )
        ) {
          return false;
        }
      }
    }

    if (s.not !== undefined && passes(s.not)) {
      if (fail(() => "matched disallowed `not` schema")) return false;
    }

    if (typeof v === "string") {
      if (s.minLength !== undefined || s.maxLength !== undefined) {
        const len = [...v].length;
        if (s.minLength !== undefined && len < s.minLength) {
          if (fail(() => `string length ${len} < minLength ${s.minLength}`)) return false;
        }
        if (s.maxLength !== undefined && len > s.maxLength) {
          if (fail(() => `string length ${len} > maxLength ${s.maxLength}`)) return false;
        }
      }
      if (typeof s.pattern === "string" && !getRegex(s.pattern).test(v)) {
        if (fail(() => `string does not match pattern ${s.pattern}`)) return false;
      }
    }

    if (typeof v === "number") {
      if (s.minimum !== undefined && v < s.minimum) {
        if (fail(() => `${v} < minimum ${s.minimum}`)) return false;
      }
      if (s.maximum !== undefined && v > s.maximum) {
        if (fail(() => `${v} > maximum ${s.maximum}`)) return false;
      }
      if (s.exclusiveMinimum !== undefined && v <= s.exclusiveMinimum) {
        if (fail(() => `${v} <= exclusiveMinimum ${s.exclusiveMinimum}`)) return false;
      }
      if (s.exclusiveMaximum !== undefined && v >= s.exclusiveMaximum) {
        if (fail(() => `${v} >= exclusiveMaximum ${s.exclusiveMaximum}`)) return false;
      }
    }

    if (Array.isArray(v)) {
      if (s.minItems !== undefined && v.length < s.minItems) {
        if (fail(() => `array length ${v.length} < minItems ${s.minItems}`)) return false;
      }
      if (s.maxItems !== undefined && v.length > s.maxItems) {
        if (fail(() => `array length ${v.length} > maxItems ${s.maxItems}`)) return false;
      }
      let startIdx = 0;
      if (Array.isArray(s.prefixItems)) {
        const limit = Math.min(v.length, s.prefixItems.length);
        for (let i = 0; i < limit; i++) {
          if (!check(s.prefixItems[i], v[i], out ? `${path}[${i}]` : "", out)) {
            ok = false;
            if (!out) return false;
          }
        }
        startIdx = s.prefixItems.length;
      }
      if (s.items !== undefined) {
        for (let i = startIdx; i < v.length; i++) {
          if (!check(s.items, v[i], out ? `${path}[${i}]` : "", out)) {
            ok = false;
            if (!out) return false;
          }
        }
      }
    }

    if (v !== null && typeof v === "object" && !Array.isArray(v)) {
      const obj = v as Record<string, unknown>;
      const keys = Object.keys(obj);
      if (s.maxProperties !== undefined && keys.length > s.maxProperties) {
        if (fail(() => `object has ${keys.length} properties > maxProperties ${s.maxProperties}`)) return false;
      }
      if (Array.isArray(s.required)) {
        for (const reqKey of s.required) {
          if (!(reqKey in obj)) {
            if (fail(() => `missing required property ${JSON.stringify(reqKey)}`)) return false;
          }
        }
      }
      for (const k of keys) {
        const childPath = out ? (path ? `${path}.${k}` : k) : "";
        if (s.propertyNames !== undefined && !check(s.propertyNames, k, childPath, null)) {
          if (fail(() => `invalid property name ${JSON.stringify(k)}`)) return false;
        }
        const propSchema =
          s.properties && Object.prototype.hasOwnProperty.call(s.properties, k)
            ? s.properties[k]
            : s.additionalProperties;
        if (propSchema !== undefined) {
          if (!check(propSchema, obj[k], childPath, out)) {
            ok = false;
            if (!out) return false;
          }
        }
      }
    }

    return ok;
  }

  return (value: unknown, subSchema: Schema = root): ValidationError[] => {
    if (check(subSchema, value, "", null)) return [];
    const errors: ValidationError[] = [];
    check(subSchema, value, "", errors);
    return errors;
  };
}

/* ------------------------------------------------------------------ */
/* Tests across all 16 codecs                                          */
/* ------------------------------------------------------------------ */

const ALL_CODECS = discoverCodecs(REPO_ROOT);

describe("tools/gen-schema.ts drift gate & all 16 codecs", () => {
  test("discovers all 16 codecs and reports zero schema drift", async () => {
    expect(ALL_CODECS.length).toBe(16);
    const res = await runGenSchemas({ write: false, root: REPO_ROOT });
    expect(res.errors).toEqual([]);
    expect(res.stale).toEqual([]);
    expect(res.ok).toBe(true);
  });

  for (const codec of ALL_CODECS) {
    describe(`codec: ${codec}`, () => {
      const schemaPath = join(REPO_ROOT, "codecs", codec, "model.schema.json");
      const schema = JSON.parse(readFileSync(schemaPath, "utf8")) as Record<string, any>;
      const validate = compileValidator(schema);

      test("valid JSON Schema 2020-12 with zero dangling $refs or unknown keywords", () => {
        expect(existsSync(schemaPath)).toBe(true);
        expect(schema.$schema).toBe("https://json-schema.org/draft/2020-12/schema");
        expect(schema.$id).toBe(`https://lab.smarthealth.cards/codecs/${codec}/model.schema.json`);
        expect(schema.$defs && typeof schema.$defs === "object").toBe(true);

        const audit = auditSchemaStructure(schema);
        expect(audit.danglingRefs).toEqual([]);
        expect(audit.unknownKeywords).toEqual([]);
      });

      const exDir = join(REPO_ROOT, "codecs", codec, "examples");
      const exampleFiles = existsSync(exDir)
        ? readdirSync(exDir)
            .filter((f) => f.endsWith(".json"))
            .sort()
        : [];

      test(`validates all ${exampleFiles.length} real example(s) with 0 errors`, async () => {
        expect(exampleFiles.length).toBeGreaterThan(0);
        const cycleToCard =
          codec === "cycle-log"
            ? (await import("../codecs/cycle-log/to-bundle.ts")).toCardContents
            : null;
        for (const file of exampleFiles) {
          const raw = JSON.parse(readFileSync(join(exDir, file), "utf8"));
          const data =
            cycleToCard && raw && typeof raw === "object" && !("bundle" in raw) && !("shlink" in raw)
              ? cycleToCard(raw)
              : raw;
          const errs = validate(data);
          if (errs.length > 0) {
            throw new Error(
              `${codec}/examples/${file} failed schema validation:\n` +
                errs.slice(0, 10).map((e) => `  - ${e.path}: ${e.message}`).join("\n"),
            );
          }
          expect(errs).toEqual([]);
        }
      });

      test("rejects wrong root types, missing required fields, and invalid closed enum values", () => {
        // 1. Wrong root types
        for (const bad of ["not-an-object", 42, true, null, []]) {
          expect(validate(bad).length).toBeGreaterThan(0);
        }

        // 2. Unknown root property (all 16 codecs enforce closed root objects)
        expect(validate({ __definitely_unknown_root_field__: 123 }).length).toBeGreaterThan(0);
        if (codec === "fhir-generic" || codec === "raw") {
          // fhir-generic and the optional raw FHIR JSON schema require { bundle?, shlink? } and reject bare Bundle or {}
          expect(validate({}).length).toBeGreaterThan(0);
          expect(validate({ resourceType: "Bundle", entry: [] }).length).toBeGreaterThan(0);
          expect(validate({ resourceType: "Patient", entry: [] }).length).toBeGreaterThan(0);
        }

        // 3. Missing required field on first real example (if schema requires fields on that branch)
        const firstExample = JSON.parse(readFileSync(join(exDir, exampleFiles[0]!), "utf8")) as Record<string, unknown>;
        const rootDef =
          typeof schema.$ref === "string" && schema.$ref.startsWith("#/$defs/")
            ? schema.$defs[schema.$ref.slice("#/$defs/".length)]
            : schema;
        const requiredKeys: string[] = Array.isArray(rootDef?.required) ? rootDef.required : [];
        if (requiredKeys.length > 0) {
          const missing = { ...firstExample };
          delete missing[requiredKeys[0]!];
          expect(validate(missing).length).toBeGreaterThan(0);
        }

        // 4. Closed enum rejection: find any pure closed string-literal enum in $defs and verify invalid string fails
        const closedEnumEntry = Object.entries(schema.$defs as Record<string, any>).find(
          ([, def]) =>
            def?.type === "string" &&
            (Array.isArray(def.enum) ||
              (Array.isArray(def.oneOf) && def.oneOf.every((b: any) => typeof b?.const === "string"))),
        );
        if (closedEnumEntry) {
          const [, enumSchema] = closedEnumEntry;
          expect(validate("__NOT_A_VALID_ENUM_CODE__", enumSchema).length).toBeGreaterThan(0);
        }
      });
    });
  }
});

describe("generateSchemaForCodec unit tests", () => {
  test("handles extends, intersections, tuples with bounds, Record, index signatures, | null, and safe tag scoping", () => {
    const sampleDts = `
/**
 * synthetic-test model: unit test fixture.
 * - Entry type: \`TestRoot\`
 */

export interface BaseHeader {
  /**
   * Required ID.
   * @minLength 2
   * @maxLength 16
   * @pattern ^[A-Z0-9-]+$
   * @example "ID-1"
   * @example not valid json at all!
   */
  id: string;
}

export interface TestRoot extends BaseHeader {
  /**
   * Open metadata dictionary.
   */
  meta?: Record<string, unknown>;
  /**
   * Bounded integer samples.
   * @minItems 1
   * @maxItems 4
   * @minimum -10
   * @maximum 10
   */
  samples: number[];
  /**
   * Two-element coordinate tuple.
   * @minimum 0
   * @maximum 100
   */
  pair?: [number, number];
  /**
   * Nullable version tag.
   */
  version?: 1 | null;
  /**
   * Open manufacturer union.
   */
  maker?: KnownMaker | (string & {});
  /**
   * Open FHIR-style resource.
   */
  extra?: OpenObj;
  /**
   * Merged intersection payload.
   */
  merged?: SmallA & { b: boolean };
  /**
   * Strict exclusive numeric bounds.
   * @exclusiveMinimum 0
   * @exclusiveMaximum 1
   */
  ratio?: number;
  /**
   * Misplaced numeric tag on string should NOT attach minimum to string.
   * @minimum 5
   * @maxLength 10
   */
  label?: string;
}

export type KnownMaker =
  /** Maker A. @code http://example.org|A */
  | "A"
  /** Maker B. @code http://example.org|B */
  | "B";

export interface OpenObj {
  kind: string;
  [key: string]: unknown;
}

export interface SmallA {
  a: string;
}

/** Unused host helper that should be pruned from $defs. */
export interface UnusedHostHelper {
  cb: (x: Uint8Array) => void;
}
`;
    const schema = generateSchemaForCodec("synthetic-test", sampleDts);
    const audit = auditSchemaStructure(schema);
    expect(audit.danglingRefs).toEqual([]);
    expect(audit.unknownKeywords).toEqual([]);

    // UnusedHostHelper should be pruned
    expect("UnusedHostHelper" in schema.$defs).toBe(false);

    // Misplaced @minimum on string must NOT be attached
    const labelProp = schema.$defs.TestRoot.properties.label;
    expect(labelProp.minimum).toBeUndefined();
    expect(labelProp.maxLength).toBe(10);

    // Invalid JSON @example was ignored gracefully while valid JSON @example kept
    expect(schema.$defs.TestRoot.properties.id.examples).toEqual(["ID-1"]);

    const validate = compileValidator(schema);
    expect(
      validate({
        id: "AB-12",
        meta: { anything: [1, 2, 3] },
        samples: [-10, 0, 10],
        pair: [0, 100],
        version: null,
        maker: "CustomMaker",
        extra: { kind: "foo", extraKey: 99 },
        merged: { a: "hi", b: true },
        ratio: 0.5,
        label: "ok",
      }),
    ).toEqual([]);

    // Reject out-of-bounds array item
    expect(validate({ id: "AB-12", samples: [11] }).length).toBeGreaterThan(0);
    // Reject wrong tuple length
    expect(validate({ id: "AB-12", samples: [0], pair: [1] }).length).toBeGreaterThan(0);
    // Reject exclusiveMinimum violation
    expect(validate({ id: "AB-12", samples: [0], ratio: 0 }).length).toBeGreaterThan(0);
    // Reject unknown property on flattened intersection
    expect(validate({ id: "AB-12", samples: [0], merged: { a: "x", b: true, c: 1 } }).length).toBeGreaterThan(0);
    // Reject pattern violation
    expect(validate({ id: "bad_lower", samples: [0] }).length).toBeGreaterThan(0);
    // Reject null on non-nullable optional field
    expect(validate({ id: "AB-12", samples: [0], label: null }).length).toBeGreaterThan(0);
  });
});
