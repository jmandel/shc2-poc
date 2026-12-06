import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { normalize, validateJson } from "./model-lib.ts";
import { SAMPLES } from "./sample.ts";
import { toCardContents } from "./to-bundle.ts";
import { CROSS_FIELD_RULES, SCHEMA_ID, TYPES_PATH, buildSchema, outputs, readTypes } from "./make-schema.ts";
import { KEYWORDS, compile, keywordsUsed } from "./json-schema-lite.ts";

const dir = import.meta.dir;
const typesSrc = readFileSync(TYPES_PATH, "utf8");

describe("published closed FHIR R4 card-contents schema", () => {
  test("model.schema.json and examples/*.model.json are current (bun make-schema.ts --write)", async () => {
    for (const [path, text] of Object.entries(await outputs())) {
      expect({ path, current: readFileSync(`${dir}/${path}`, "utf8") === text }).toEqual({ path, current: true });
    }
  });

  test("model.d.ts holds only documented types: no imports, no implementation", () => {
    expect(typesSrc).not.toMatch(/^\s*(import|const|let|function|class|enum)\b/m);
    const exported = [...typesSrc.matchAll(/^export (type|interface) (\w+)/gm)].map((m) => m[2]);
    const read = readTypes(typesSrc);
    expect([...read.keys()].sort()).toEqual([...exported].sort());
    for (const d of read.values()) {
      expect({ name: d.name, documented: d.doc.text.length > 0 }).toEqual({ name: d.name, documented: true });
      for (const f of d.fields ?? []) {
        expect({ field: `${d.name}.${f.name}`, documented: f.doc.text.length > 0 }).toEqual({
          field: `${d.name}.${f.name}`,
          documented: true,
        });
      }
    }
    expect(read.get("Shc2CycleLogCardContents")!.fields!.map((f) => f.name)).toEqual(["bundle", "shlink"]);
  });

  test("the schema says what it is derived from and lists the cross-field rules", () => {
    const s = buildSchema();
    expect(s.$id).toBe(SCHEMA_ID);
    expect(s.$schema).toBe("https://json-schema.org/draft/2020-12/schema");
    expect(s.description).toContain("model.d.ts");
    for (const r of CROSS_FIELD_RULES) expect(s.description).toContain(r.id);
  });

  test("a disagreement between model.d.ts and make-schema.ts stops the schema build", () => {
    const breaks: [string, string, RegExp][] = [
      [
        "a status member removed",
        typesSrc.replace('  /** The subject is no longer experiencing the condition and there is a negligible risk of recurrence. */\n  | "resolved";', ""),
        /ConditionClinicalStatus is/,
      ],
      [
        "a limit tag changed",
        typesSrc.replace("   * @maxLength 32\n", "   * @maxLength 48\n"),
        /Shc2CycleLogDeviceVersion\.value has @maxLength 48/,
      ],
      [
        "a field added",
        typesSrc.replace('  /** Always `"Bundle"`. */', '  /** Extra note. */\n  note?: string;\n  /** Always `"Bundle"`. */'),
        /without a schema: \[note\]/,
      ],
    ];
    for (const [, src, msg] of breaks) {
      expect(src).not.toBe(typesSrc);
      expect(() => buildSchema(src)).toThrow(msg);
    }
    buildSchema();
  });

  test("the schema uses only the keywords json-schema-lite.ts implements", () => {
    const used = [...keywordsUsed(buildSchema())].sort();
    expect(used.filter((k) => !KEYWORDS.includes(k))).toEqual([]);
  });

  test("all 20 sample card-contents envelopes, positive fixtures, and shlink envelopes validate against model.schema.json", () => {
    const check = compile(buildSchema());
    for (const s of SAMPLES) {
      const text = readFileSync(`${dir}/examples/${s.name}.model.json`, "utf8");
      expect(JSON.parse(text)).toEqual(normalize(s.model));
      expect(validateJson(text).filter((p) => p.level === "error")).toEqual([]);
      expect(check(toCardContents(s.model))).toEqual([]);
    }

    const posDir = join(dir, "profiles", "fixtures", "positive");
    for (const f of readdirSync(posDir).filter((x) => x.endsWith(".json")).sort()) {
      const bundle = JSON.parse(readFileSync(join(posDir, f), "utf8"));
      expect(check({ bundle })).toEqual([]);
    }

    const shlink = {
      url: "https://shl.example.org/m/k9x2v4p8q1r7n5m3",
      key: "dGVzdC1zaGxpbmtzLTMyLWJ5dGUta2V5LXZhbHVlLTA",
      exp: 1798761600,
      flag: "LP",
      label: "Full Chart",
    };
    expect(check({ shlink })).toEqual([]);
    expect(check({ ...toCardContents(SAMPLES[0]!.model), shlink })).toEqual([]);

    // Non-conforming shapes must be rejected
    expect(check({}).length).toBeGreaterThan(0);
    expect(check(toCardContents(SAMPLES[0]!.model).bundle).length).toBeGreaterThan(0); // bare Bundle
    expect(check(SAMPLES[0]!.model).length).toBeGreaterThan(0); // draft model
  });

  test("the teaching example is valid, minimal, and explained line by line", () => {
    const text = readFileSync(`${dir}/examples/minimal-teaching.model.json`, "utf8");
    const md = readFileSync(`${dir}/examples/minimal-teaching.model.md`, "utf8");
    expect(validateJson(text)).toEqual([]);
    expect(compile(buildSchema())(toCardContents(JSON.parse(text)))).toEqual([]);
    expect(Object.keys(JSON.parse(text))).toEqual(["bleeding"]);
    for (const line of new Set(text.split("\n").map((l) => l.trim()).filter(Boolean))) expect(md).toContain("`" + line + "`");
  });
});
