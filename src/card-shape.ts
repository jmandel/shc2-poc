import { signalsOf, type Signal } from "./recognition.ts";
// Issuer-side FHIR R4 card constraints. These run on an already valid FHIR Bundle.
// No codec, Pack, profile declaration or network access is needed.
import { compile } from "fhirpath";
import * as r4 from "fhirpath/fhir-context/r4";

export type Bundle = {
  resourceType: "Bundle";
  type: string;
  entry: { fullUrl?: string; resource: any }[];
  [key: string]: any;
};
// Mirrors the authored fields of ElementDefinition.constraint.
export interface Rule {
  key: string;
  human: string;
  expression: string;
}
export interface Shape {
  id: string;
  title?: string;
  packs?: string[];
  recognize?: Signal[];
  requires: Rule[];
  canonical: string;
  version: string;
  type: string;
  // Optional issuer convention. Excluded from both validation profiles.
  ordering?: string;
  // Optional additional restrictions applied during closure.
  closure: {
    fields: Record<string, string[]>;
    systems: string[];
    extensions: string[];
    rules?: Rule[];
  };
}
export type Mode = "strict" | "open";
export type Match = Mode | "neither";
export interface Assessment {
  match: Match;
  coreIssues: string[];
  strictIssues: string[];
}
export function accepts(result: Assessment, mode: Mode) {
  return result.match === "strict" || (mode === "open" && result.match === "open");
}

export function draftShape(core: Omit<Shape, "closure">, examples: Bundle[]): Shape {
  validateRules(core.requires);
  return { ...core, recognize: signalsOf(core), closure: proposeClosure(examples) };
}

// Draft only. Authors review and freeze these lists; unseen inputs never retrain a shape.
export function proposeClosure(examples: Bundle[]): Shape["closure"] {
  const fields = new Map<string, Set<string>>();
  const systems = new Set<string>(),
    extensions = new Set<string>();
  function visit(obj: any) {
    if (!obj || typeof obj !== "object") return;
    if (obj.resourceType) {
      const keys = fields.get(obj.resourceType) ?? new Set<string>();
      for (const key of Object.keys(obj)) keys.add(key);
      fields.set(obj.resourceType, keys);
    }
    for (const coding of obj.coding ?? []) if (coding.system) systems.add(coding.system);
    for (const ext of obj.extension ?? []) extensions.add(ext.url);
    for (const v of Object.values(obj)) visit(v);
  }
  examples.forEach(visit);
  // A publisher or external validator may explicitly declare a profile later.
  // Permit Bundle.meta even if the example has none. Authors can narrow it at review.
  fields.get("Bundle")?.add("meta");
  return {
    fields: Object.fromEntries([...fields.keys()].sort().map((k) => [k, [...fields.get(k)!].sort()])),
    systems: [...systems].sort(),
    extensions: [...extensions].sort(),
  };
}

function quote(text: string) {
  return "'" + text.replaceAll("\\", "\\\\").replaceAll("'", "\\'") + "'";
}
function allowed(path: string, values: string[]) {
  return values.length ? path + ".all($this in (" + values.map(quote).join(" | ") + "))" : path + ".empty()";
}

function close(shape: Shape) {
  const { fields, extensions, systems, rules } = shape.closure;
  const types = Object.keys(fields).filter((t) => t !== "Bundle");
  if (!types.length || !fields.Bundle) throw new Error("Closure requires Bundle and entry resource types");
  const constraints: Rule[] = [...(rules ?? [])];
  for (const [type, keys] of Object.entries(fields)) {
    if (!/^[A-Z][A-Za-z0-9]+$/.test(type) || !(type in r4.type2Parent))
      throw Error("Unknown R4 type " + type);
    // FHIRPath selects a choice via its base name, e.g. Observation.value.
    const choices = new Map<string, string>();
    for (const [path, variants] of Object.entries(r4.choiceTypePaths)) {
      if (path.split(".")[0] !== type) continue;
      for (const v of variants) choices.set(path + v, path);
    }
    const names = Object.keys(r4.path2Type).filter(
      (p) => p.startsWith(type + ".") && p.split(".").length === 2,
    );
    const name = (p: string) => (choices.get(p) ?? p).split(".")[1]!;
    const permitted = new Set(keys.map((k) => name(type + "." + k)));
    const absent = [...new Set(names.map(name))].filter((k) => !permitted.has(k));
    const base = type === "Bundle" ? "" : "entry.resource.ofType(" + type + ").";
    for (const choice of new Set(choices.values())) {
      if (choice.split(".").length !== 2 || !permitted.has(name(choice))) continue;
      const variants = r4.choiceTypePaths[choice]!;
      const used = variants.filter((v) => keys.includes(name(choice) + v));
      if (used.length && used.length !== variants.length) {
        const alternatives = used.map(
          (v) => "$this is " + (v in r4.type2Parent ? v : v[0]!.toLowerCase() + v.slice(1)),
        );
        constraints.push({
          key: "auto-types-" + choice.replace(".", "-"),
          human: "Allowed types for " + choice,
          expression: base + name(choice) + ".all(" + alternatives.join(" or ") + ")",
        });
      }
    }
    if (absent.length)
      constraints.push({
        key: "auto-fields-" + type,
        human: "Closed " + type + " fields",
        expression: absent.map((k) => base + "`" + k + "`.empty()").join(" and "),
      });
  }
  constraints.push(
    {
      key: "auto-entry-types",
      human: "Only declared entry types",
      expression: "entry.resource.all(" + types.map((t) => "$this is " + t).join(" or ") + ")",
    },
    {
      key: "auto-extensions",
      human: "Only declared extensions",
      expression: allowed("descendants().extension.url", extensions),
    },
    {
      key: "auto-systems",
      human: "Only declared coding systems",
      expression: allowed("descendants().coding.system", systems),
    },
  );
  return constraints;
}

function validateRules(core: Rule[], extra: Rule[] = []) {
  if (!Array.isArray(core) || !core.length) throw Error("requires must be a nonempty array of rules");
  if (!Array.isArray(extra)) throw Error("closure.rules must be an array of rules");
  const seen = new Set<string>();
  for (const rule of [...core, ...extra]) {
    if (
      typeof rule?.key !== "string" ||
      !/^[a-z][a-z0-9]*(-[a-z0-9]+)*$/.test(rule.key) ||
      rule.key.startsWith("auto-")
    )
      throw Error("Expected a lowercase rule key without the reserved auto- prefix");
    if (seen.has(rule.key)) throw Error("Duplicate rule key: " + rule.key);
    seen.add(rule.key);
    for (const field of ["human", "expression"] as const) {
      if (typeof rule[field] !== "string" || !rule[field].trim())
        throw Error("Missing " + field + " for rule " + rule.key);
    }
  }
}

export function profileUrl(shape: Shape, mode: Mode) {
  return shape.canonical + "/StructureDefinition/card-" + shape.id + "-" + mode;
}

export function profiles(shape: Shape) {
  validateRules(shape.requires, shape.closure.rules);
  signalsOf(shape);
  if (!/^[a-z][a-z0-9-]{0,47}$/.test(shape.id)) throw Error("Invalid shape id");
  if (!shape.canonical || !shape.version || !shape.type)
    throw Error("A canonical base, version, Bundle type and core requirements are required");
  function profile(mode: Mode, rules: Rule[]) {
    const id = "card-" + shape.id + "-" + mode;
    const url = profileUrl(shape, mode);
    const summary = rules
      .map(
        ({ human }) =>
          "<li>" + human.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;") + "</li>",
      )
      .join("");
    return {
      text: {
        status: "generated",
        div: '<div xmlns="http://www.w3.org/1999/xhtml"><p>' + id + "</p><ul>" + summary + "</ul></div>",
      },
      resourceType: "StructureDefinition",
      id,
      url,
      version: shape.version,
      name: id
        .split("-")
        .map((p) => p[0]!.toUpperCase() + p.slice(1))
        .join(""),
      status: "draft",
      fhirVersion: "4.0.1",
      kind: "resource",
      abstract: false,
      type: "Bundle",
      baseDefinition:
        mode === "open" ? "http://hl7.org/fhir/StructureDefinition/Bundle" : profileUrl(shape, "open"),
      derivation: "constraint",
      differential: {
        element: [
          {
            id: "Bundle",
            path: "Bundle",
            constraint: rules.map(({ key, human, expression }) => ({
              key: "card-" + shape.id + "-" + key,
              severity: "error",
              human,
              expression,
              source: url,
            })),
          },
        ],
      },
    };
  }
  const open = profile("open", [
    ...shape.requires,
    { key: "auto-bundle-type", human: "Expected Bundle type", expression: "type = " + quote(shape.type) },
    {
      key: "auto-entries",
      human: "Every entry has a resource",
      expression: "entry.exists() and entry.all(resource.exists())",
    },
  ]);
  return { open, strict: profile("strict", close(shape)) };
}

export function compileShape(shape: Shape) {
  const pair = profiles(shape);
  function checks(profile: typeof pair.open) {
    return profile.differential.element[0]!.constraint.map((c) => ({
      human: c.human,
      run: compile(c.expression, r4, { async: false }),
    }));
  }
  const core = checks(pair.open),
    strict = checks(pair.strict);
  return (bundle: Bundle): Assessment => {
    if (bundle?.resourceType !== "Bundle" || !Array.isArray(bundle.entry))
      return { match: "neither", coreIssues: ["Expected a FHIR Bundle with entries"], strictIssues: [] };
    // FHIRPath may attach type metadata. Never give it the issuer's source object.
    const input = structuredClone(bundle);
    function failures(rules: typeof core) {
      return rules
        .filter((rule) => {
          const result = rule.run(input, { resource: input, rootResource: input });
          return result.length !== 1 || result[0] !== true;
        })
        .map((r) => r.human);
    }
    const coreIssues = failures(core);
    const strictIssues = coreIssues.length ? [] : failures(strict);
    return {
      match: coreIssues.length ? "neither" : strictIssues.length ? "open" : "strict",
      coreIssues,
      strictIssues,
    };
  };
}
