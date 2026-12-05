import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { MODEL_FIELDS, normalize, validateJson } from "./model.ts";
import { SAMPLES } from "./sample.ts";
import { CROSS_FIELD_RULES, SCHEMA_ID, TYPES_PATH, buildSchema, outputs, readTypes } from "./make-schema.ts";
import { KEYWORDS, compile, keywordsUsed } from "./json-schema-lite.ts";

const dir = import.meta.dir;
const typesSrc = readFileSync(TYPES_PATH, "utf8");

describe("published model definition", () => {
  test("model.schema.json, examples/*.model.json and the generated sections of MODEL.md are current (bun make-schema.ts --write)", async () => {
    for (const [path, text] of Object.entries(await outputs())) expect({ path, current: readFileSync(`${dir}/${path}`, "utf8") === text }).toEqual({ path, current: true });
  });

  test("model.d.ts holds only documented types: no imports, no implementation", () => {
    expect(typesSrc).not.toMatch(/^\s*(import|const|let|function|class|enum)\b/m);
    const exported = [...typesSrc.matchAll(/^export (type|interface) (\w+)/gm)].map((m) => m[2]);
    const read = readTypes(typesSrc);
    expect([...read.keys()].sort()).toEqual([...exported].sort()); // every declaration has a TSDoc comment the reader found
    for (const d of read.values()) {
      expect({ name: d.name, documented: d.doc.text.length > 0 }).toEqual({ name: d.name, documented: true });
      for (const f of d.fields ?? []) expect({ field: `${d.name}.${f.name}`, documented: f.doc.text.length > 0 }).toEqual({ field: `${d.name}.${f.name}`, documented: true });
    }
    expect(read.get("CycleLog")!.fields!.map((f) => f.name)).toEqual([...MODEL_FIELDS]);
  });

  test("the schema says what it is derived from and lists the cross-field rules", () => {
    const s = buildSchema();
    expect(s.$id).toBe(SCHEMA_ID);
    expect(s.$schema).toBe("https://json-schema.org/draft/2020-12/schema");
    expect(s.description).toContain("model.d.ts");
    for (const r of CROSS_FIELD_RULES) expect(s.description).toContain(r.id);
  });

  test("a disagreement between model.d.ts and model.ts stops the schema build", () => {
    const breaks: [string, string, RegExp][] = [
      ["a member removed", typesSrc.replace('  /** Bleeding, flow category heavy. */\n  | "heavy";', '  /** Bleeding, flow category moderate (medium). */\n  | "heavier";'), /Bleeding is/],
      ["a limit tag changed", typesSrc.replace("   * @maximum 500\n", "   * @maximum 400\n"), /volume has @maximum 400/],
      ["a field added", typesSrc.replace("  /** The source app: its name and optional version.", "  /** A note. */\n  note?: string;\n  /** The source app: its name and optional version."), /without a schema: \[note\]/],
      ["a field made optional", typesSrc.replace("  name: string;", "  name?: string;"), /^$|./],
      ["a code changed", typesSrc.replace("@code 65200003", "@code 65200004"), /iud-insertion/],
      ["a table label changed", typesSrc.replace("/** Headache. @code 25064002 */", "/** Head pain. @code 25064002 */"), /SymptomKind "headache"/],
    ];
    for (const [name, src, msg] of breaks) {
      expect(src).not.toBe(typesSrc);
      if (name === "a field made optional") { expect(buildSchema(src).$defs.Source.required).toEqual([]); continue; } // optionality flows from the types
      expect(() => buildSchema(src)).toThrow(msg);
    }
    buildSchema(); // restore the module's state
  });

  test("the schema uses only the keywords json-schema-lite.ts implements", () => {
    const used = [...keywordsUsed(buildSchema())].sort();
    expect(used.filter((k) => !KEYWORDS.includes(k))).toEqual([]);
  });

  test("published examples are the normalized samples, valid for validateJson and the schema", () => {
    const check = compile(buildSchema());
    for (const s of SAMPLES) {
      const text = readFileSync(`${dir}/examples/${s.name}.model.json`, "utf8");
      expect(JSON.parse(text)).toEqual(normalize(s.model));
      expect(validateJson(text).filter((p) => p.level === "error")).toEqual([]);
      expect(check(JSON.parse(text))).toEqual([]);
    }
  });

  test("the teaching example is valid, minimal, and explained line by line", () => {
    const text = readFileSync(`${dir}/examples/minimal-teaching.model.json`, "utf8");
    const md = readFileSync(`${dir}/examples/minimal-teaching.model.md`, "utf8");
    expect(validateJson(text)).toEqual([]);
    expect(compile(buildSchema())(JSON.parse(text))).toEqual([]);
    expect(Object.keys(JSON.parse(text))).toEqual(["bleeding"]);
    for (const line of new Set(text.split("\n").map((l) => l.trim()).filter(Boolean))) expect(md).toContain("`" + line + "`");
  });
});
