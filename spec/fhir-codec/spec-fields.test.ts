// Drift checks: every path in a view piece is well formed (SPEC §3.7.1), and every structural field name and template/selector operator that occurs in a built
// Pack piece (web/generated/packs/objects/*.bin) must be documented in the matching section of
// spec/fhir-codec/SPEC.md (as a backticked code token). Maps keyed by data (paths, codes, table
// keys, role names, FHIR element names inside templates and defaults) are treated as data.
import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { brotliDecompressSync } from "node:zlib";
import { decodeCbor } from "../../web/site/merkle-packs.ts";

const ROOT = join(import.meta.dir, "../..");
const OBJECTS_DIR = join(ROOT, "web/generated/packs/objects");
const SPEC = readFileSync(join(import.meta.dir, "SPEC.md"), "utf8");

const KIND_NAMES: Record<number, string> = {
  1: "manifest",
  2: "schema",
  3: "vocab",
  4: "prior",
  5: "table",
  6: "view",
};
/** SPEC.md sections whose code tokens document each kind. */
const KIND_SECTIONS: Record<string, string[]> = {
  manifest: ["3.1"],
  schema: ["3.2"],
  vocab: ["3.3"],
  prior: ["3.4"],
  table: ["3.5", "3.7"],
  view: ["3.6", "3.7"],
};

/** Text of `### N ...` up to the next `### ` or `## ` heading. */
function sectionText(num: string): string {
  const start = SPEC.search(new RegExp(`^### ${num.replace(".", "\\.")} `, "m"));
  if (start < 0) throw new Error(`SPEC.md has no section ${num}`);
  const rest = SPEC.slice(start + 4);
  const end = rest.search(/^#{2,3} /m);
  return end < 0 ? rest : rest.slice(0, end);
}

/** Identifier-like tokens (incl. `$operators`) found inside backtick code spans. */
function codeTokens(text: string): Set<string> {
  const out = new Set<string>();
  for (const span of text.matchAll(/`([^`\n]+)`/g)) {
    for (const tok of span[1]!.matchAll(/\$?[A-Za-z_][A-Za-z0-9_]*/g)) out.add(tok[0]);
  }
  return out;
}

// How the value under a field name is walked. Anything not listed: objects are structs, arrays of
// objects are lists of structs, everything else is a leaf.
type How =
  | "leaf" // scalar or list of scalars
  | "struct" // keys are field names
  | "structs" // array of structs
  | "mapOfStructs" // keys are data, values are structs
  | "data" // arbitrary JSON (templates, defaults, rows); `$` keys are operators
  | "when";

const HOW: Record<string, Record<string, How>> = {
  manifest: {},
  schema: { types: "structs", elements: "structs", valuesets: "structs" },
  vocab: { systems: "structs", hot_weights: "data" },
  prior: {
    presence_p0: "data",
    enum_weights: "data",
    series_predictors: "structs",
    terms: "leaf",
    calendar_grid: "struct",
    cohort_priors: "mapOfStructs",
    kt_init: "data",
    neighbor_predictors: "structs",
    cond_col_ge: "struct",
    neighbors: "leaf",
  },
  table: { tables: "data", table_rules: "structs", template: "data" },
  view: {
    predictions: "structs",
    value: "data",
    roles: "mapOfStructs",
    entrySort: "struct",
    rtBuckets: "data",
    indexedTables: "structs",
    sharedFields: "structs",
    layers: "structs",
    keyExtract: "struct",
    columns: "structs",
    selector: "struct",
    sourceSelector: "struct",
    targetSelector: "struct",
    when: "when",
    template: "data",
    defaultValue: "data",
    companionViews: "structs",
    sectionTemplates: "struct",
    sections: "structs",
    emptyTextPrefixByCode: "data",
  },
};

interface Found {
  fields: Map<string, string>; // name -> first location
  operators: Map<string, string>;
  formats: Map<string, string>;
}

const isObj = (v: unknown): v is Record<string, unknown> =>
  !!v && typeof v === "object" && !Array.isArray(v) && !(v instanceof Uint8Array);

function note(m: Map<string, string>, name: string, where: string) {
  if (!m.has(name)) m.set(name, where);
}

function walkData(v: unknown, where: string, found: Found) {
  if (typeof v === "string") {
    for (const m of v.matchAll(/\{\{([^{}]*)\}\}/g)) {
      const fmt = m[1]!.split(":")[1];
      if (fmt !== undefined) note(found.formats, fmt, where);
    }
  } else if (Array.isArray(v)) {
    v.forEach((x, i) => walkData(x, `${where}[${i}]`, found));
  } else if (isObj(v)) {
    for (const [k, x] of Object.entries(v)) {
      if (k.startsWith("$")) note(found.operators, k, where);
      walkData(x, `${where}.${k}`, found);
    }
  }
}

function walkValue(how: How | undefined, v: unknown, where: string, kind: string, found: Found) {
  const resolved: How = how ?? (isObj(v) ? "struct" : Array.isArray(v) && v.some(isObj) ? "structs" : "leaf");
  switch (resolved) {
    case "leaf":
      return;
    case "struct":
      if (isObj(v)) walkStruct(v, where, kind, found);
      return;
    case "structs":
      if (Array.isArray(v)) v.forEach((x, i) => isObj(x) && walkStruct(x, `${where}[${i}]`, kind, found));
      return;
    case "mapOfStructs":
      if (isObj(v))
        for (const [k, x] of Object.entries(v))
          if (isObj(x)) walkStruct(x, `${where}[${JSON.stringify(k)}]`, kind, found);
      return;
    case "data":
      walkData(v, where, found);
      return;
    case "when":
      if (isObj(v)) {
        for (const [k, cond] of Object.entries(v)) {
          if (isObj(cond))
            for (const op of Object.keys(cond))
              if (op.startsWith("$")) note(found.operators, op, `${where}[${JSON.stringify(k)}]`);
        }
      }
      return;
  }
}

function walkStruct(obj: Record<string, unknown>, where: string, kind: string, found: Found) {
  for (const [k, v] of Object.entries(obj)) {
    const at = `${where}.${k}`;
    note(found.fields, k, at);
    walkValue(HOW[kind]![k], v, at, kind, found);
  }
}

function loadPieces(): { file: string; kind: string; value: Record<string, unknown> }[] {
  const out: { file: string; kind: string; value: Record<string, unknown> }[] = [];
  for (const file of readdirSync(OBJECTS_DIR)
    .filter((f) => f.endsWith(".bin"))
    .sort()) {
    const raw = readFileSync(join(OBJECTS_DIR, file));
    if (raw.subarray(0, 4).toString("latin1") !== "MKV1") throw new Error(`${file}: not an MKV1 object`);
    const kind = KIND_NAMES[raw[5]!];
    if (raw[4] !== 1 || (raw[6] !== 0 && raw[6] !== 1))
      throw new Error(file + ": unsupported MKV1 version or encoding");
    if (raw[5] === 7 || raw[5] === 8) continue;
    if (!kind) throw new Error(file + ": undocumented object kind " + raw[5]);
    const payload = raw[6] === 1 ? brotliDecompressSync(raw.subarray(7)) : raw.subarray(7);
    const value = decodeCbor(new Uint8Array(payload));
    if (!isObj(value)) throw new Error(`${file}: ${kind} payload is not a CBOR map`);
    out.push({ file, kind, value });
  }
  return out;
}

/** Every undocumented name, as `kind: field|operator|format 'name' (first seen at file path)`. */
function undocumented(pieces: { file: string; kind: string; value: Record<string, unknown> }[]): string[] {
  const problems: string[] = [];
  const byKind = new Map<string, Found>();
  for (const p of pieces) {
    const found = byKind.get(p.kind) ?? { fields: new Map(), operators: new Map(), formats: new Map() };
    byKind.set(p.kind, found);
    walkStruct(p.value, `${p.file.slice(0, 12)}:${p.kind}`, p.kind, found);
  }
  for (const [kind, found] of byKind) {
    const documented = new Set<string>();
    for (const s of KIND_SECTIONS[kind]!) for (const t of codeTokens(sectionText(s))) documented.add(t);
    for (const [what, m] of [
      ["field", found.fields],
      ["operator", found.operators],
      ["format", found.formats],
    ] as const) {
      for (const [name, where] of m)
        if (!documented.has(name)) problems.push(`${kind}: ${what} '${name}' (first seen at ${where})`);
    }
  }
  return problems.sort();
}

// ---- Paths (§3.7.1): no positional steps; selections `[@rel=token]` ----

const NAME = /^[^.\[\]@=]+$/;
/** Validates a path against the SPEC §3.7.1 grammar; returns an error text or null. */
export function pathError(src: string): string | null {
  if (src === "") return null;
  let i = 0;
  for (;;) {
    let j = i;
    while (j < src.length && src[j] !== "." && src[j] !== "[") j++;
    const name = src.slice(i, j);
    if (!NAME.test(name) || /^\d+$/.test(name)) return `bad step '${name}'`;
    while (src[j] === "[") {
      const close = src.indexOf("]", j);
      if (close < 0) return "unterminated selection";
      const inner = src.slice(j + 1, close);
      const m = /^@([^=]+)=(.+)$/.exec(inner);
      if (!m || m[1]!.split(".").some((r) => !NAME.test(r) || /^\d+$/.test(r))) return `bad selection '[${inner}]'`;
      j = close + 1;
    }
    if (j === src.length) return null;
    if (src[j] !== ".") return `unexpected '${src[j]}'`;
    i = j + 1;
    if (i === src.length) return "trailing '.'";
  }
}

/** Every path-valued string in a view piece, with where it was found. */
function viewPaths(v: unknown, where: string, out: [string, string][]) {
  if (Array.isArray(v)) return v.forEach((x, i) => viewPaths(x, `${where}[${i}]`, out));
  if (!isObj(v)) return;
  for (const [k, x] of Object.entries(v)) {
    const at = `${where}.${k}`;
    if (
      ["member", "joinPath", "keyPath", "path", "field", "$copySelf", "$copySource"].includes(k) &&
      typeof x === "string"
    )
      out.push([x, at]);
    if (k === "datePaths" && Array.isArray(x)) x.forEach((p) => typeof p === "string" && out.push([p, at]));
    if (k === "when" && isObj(x)) for (const p of Object.keys(x)) out.push([p, `${at}[${JSON.stringify(p)}]`]);
    viewPaths(x, at, out);
  }
}

const pieces = loadPieces();

describe("Pack piece paths follow SPEC §3.7.1", () => {
  test("the grammar accepts selections and rejects positions", () => {
    expect(pathError("code.coding[@system=http://loinc.org].code")).toBeNull();
    expect(pathError("component[@code=http://loinc.org|8480-6][@x.y=1].valueQuantity")).toBeNull();
    for (const bad of ["code.coding.0.code", "a..b", "a.", "a[@b=c", "a[b=c]", "target[].detailQuantity"])
      expect(pathError(bad)).not.toBeNull();
  });

  test("every path in every view piece is well formed", () => {
    const problems: string[] = [];
    for (const p of pieces.filter((x) => x.kind === "view")) {
      const out: [string, string][] = [];
      viewPaths(p.value, p.file.slice(0, 12), out);
      for (const [path, at] of out) {
        // Template variable expressions may index arrays the codec builds (`sites.2`); they are not paths.
        if (at.includes(".template.") && !at.endsWith(".$copySource")) continue;
        const err = pathError(path);
        if (err) problems.push(`${at}: '${path}' (${err})`);
      }
    }
    if (problems.length) console.error(problems.join("\n"));
    expect(problems).toEqual([]);
  });
});

describe("SPEC.md documents every field of the built Pack pieces", () => {
  test("pieces of every CBOR kind are present", () => {
    const kinds = new Set(pieces.map((p) => p.kind));
    for (const k of ["manifest", "schema", "vocab", "prior", "table", "view"]) expect(kinds.has(k)).toBe(true);
  });

  test("the check flags names the spec does not document", () => {
    const fake = [
      { file: "synthetic.bin", kind: "prior", value: { markov_2level: {}, hot_ordinals: {}, numeric_hints: {} } },
      { file: "synthetic.bin", kind: "vocab", value: { hot_lists: {} } },
      {
        file: "synthetic.bin",
        kind: "view",
        value: {
          id: "x",
          noSuchSpecial: 1,
          predictions: [{ member: "code", noSuchField: 1, value: { status: { $noSuchOp: 1 } } }],
        },
      },
    ];
    const problems = undocumented(fake);
    for (const old of ["markov_2level", "hot_ordinals", "numeric_hints", "hot_lists"])
      expect(problems.some((p) => p.includes("field '" + old + "'"))).toBe(true);
    expect(problems.some((p) => p.includes("field 'noSuchField'"))).toBe(true);
    expect(problems.some((p) => p.includes("operator '$noSuchOp'"))).toBe(true);
    expect(problems.some((p) => p.includes("field 'noSuchSpecial'"))).toBe(true);
    expect(problems.some((p) => p.includes("'status'") || p.includes("'type'"))).toBe(false);
  });

  test("no undocumented structural field, $operator or template format", () => {
    const problems = undocumented(pieces);
    if (problems.length) console.error(`Undocumented in spec/fhir-codec/SPEC.md:\n  ${problems.join("\n  ")}`);
    expect(problems).toEqual([]);
  });
});

// A catalog need not exercise every optional field. Check the serialized
// declarations too, including explicit serde spellings such as entrySort.
test("SPEC.md covers optional MKV1 fields even when no installed Pack uses them", () => {
  const declarations: Record<string, [string, string[]]> = {
    manifest: ["merkle", ["ManifestObj"]],
    schema: ["schema", ["SchemaObj", "FhirTypeDef", "FhirElemDef", "ValueSetDef"]],
    vocab: ["vocab", ["VocabObj", "VocabSystem"]],
    prior: [
      "merkle",
      ["PriorObj", "SeriesPredictorSpec", "CalendarGridPrior", "CohortCalendarPrior", "CondColGe", "NeighborPredictor"],
    ],
    table: ["merkle", ["TableObj", "TableRule"]],
    view: [
      "view",
      [
        "ViewObj",
        "RoleDef",
        "Prediction",
        "EntrySortDef",
        "Selector",
        "SharedFieldDef",
        "KeyExtractDef",
        "IndexedTableDef",
        "IndexedLayerDef",
        "TableColDef",
        "CompanionViewDef",
      ],
    ],
  };
  const missing: string[] = [];
  for (const [kind, [module, names]] of Object.entries(declarations)) {
    const source = readFileSync(join(ROOT, "crates/shc2-merkle/src", module + ".rs"), "utf8").replace(/\/\/.*$/gm, "");
    const documented = codeTokens(KIND_SECTIONS[kind]!.map(sectionText).join("\n"));
    for (const name of names) {
      const body = source.match(new RegExp("pub struct " + name + "\\s*\\{([^}]*)\\}"))?.[1];
      if (!body) throw Error("No Rust declaration for " + name);
      const fields = [...body.matchAll(/(?:#\[serde\(([^\]]+)\)\]\s*)?pub\s+(\w+)\s*:/g)];
      expect(fields.length).toBeGreaterThan(0);
      for (const [, attrs, key] of fields) {
        const field = attrs?.match(/rename\s*=\s*"([^"]+)"/)?.[1] ?? key!;
        if (!documented.has(field)) missing.push(name + "." + field);
      }
    }
  }
  expect(missing).toEqual([]);
});

test("the documented ABI matches the installed WASM exports and arities", () => {
  const signatures = [...sectionText("4.1").matchAll(/`((?:shc2_\w+|alloc|dealloc))\(([^)]*)\)`/g)];
  const documented = Object.fromEntries(signatures.map(([, name, args]) => [name!, args ? args.split(",").length : 0]));
  for (const build of ["decode", "encode"]) {
    const bytes = readFileSync(join(ROOT, "web/generated/wasm", "shc2-merkle-" + build + ".wasm"));
    const instance = new WebAssembly.Instance(new WebAssembly.Module(bytes));
    const actual = Object.fromEntries(
      Object.entries(instance.exports)
        .filter(([, value]) => typeof value === "function")
        .map(([name, value]) => [name, (value as Function).length])
    );
    const expected = { ...documented };
    if (build === "decode") {
      delete expected.shc2_encode;
      delete expected.shc2_last_breakdown;
    }
    expect(actual).toEqual(expected);
  }
});
