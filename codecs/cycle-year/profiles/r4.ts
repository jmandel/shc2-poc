/**
 * r4.ts — the R4 base definitions the profiles are generated against.
 *
 * Reads the StructureDefinitions of the resources and data types from the R4
 * definitions (profiles-resources.json, profiles-types.json) in the directory
 * R4_DEFINITIONS (the same variable ../r4-structure.ts uses), and unrolls the
 * element tree of a resource to any depth: a complex data type's children come
 * from that type's snapshot, a primitive's from its own (id and extension; the
 * value is the JSON value itself). Element.id (type System.String) has no children.
 */
type Json = any;

export interface BaseElement {
  /** Path in the resource, e.g. Observation.code.coding.system (choice elements keep [x]). */
  path: string;
  min: number;
  max: string;
  /** Type codes; "System.String" for Element.id and Resource.id. */
  types: string[];
  /** The element as it appears in the base snapshot it came from (a resource or a data type). */
  def: Json;
  isModifier: boolean;
  contentReference?: string;
}

export interface R4 {
  kind: (type: string) => string | undefined;
  /** The direct children of an element, re-rooted at its path (resource, backbone, data type or primitive). */
  children: (of: BaseElement) => BaseElement[];
  /** The root element of a resource type. */
  root: (type: string) => BaseElement;
  /** Every resource type and data type definition, by type name. */
  sd: Map<string, Json>;
}

const typeCode = (t: Json): string => (t.code.startsWith("http://hl7.org/fhirpath/System.") ? t.code.slice(24) : t.code);

export const R4_DEFINITIONS = Bun.env.R4_DEFINITIONS;

let cached: Promise<R4> | null = null;
export function loadR4(dir = R4_DEFINITIONS): Promise<R4> {
  if (!dir) throw new Error("set R4_DEFINITIONS to a directory holding profiles-resources.json and profiles-types.json");
  cached ??= load(dir);
  return cached;
}

async function load(dir: string): Promise<R4> {
  const sd = new Map<string, Json>();
  for (const f of ["profiles-types.json", "profiles-resources.json"]) {
    const bundle = JSON.parse(await Bun.file(`${dir}/${f}`).text());
    for (const { resource: r } of bundle.entry) {
      if (r.resourceType !== "StructureDefinition" || r.derivation === "constraint") continue;
      sd.set(r.type, { kind: r.kind, type: r.type, url: r.url, element: r.snapshot.element });
    }
  }
  const mk = (e: Json, path: string): BaseElement => ({
    path, min: e.min, max: e.max, types: (e.type ?? []).map(typeCode), def: e, isModifier: !!e.isModifier,
    ...(e.contentReference ? { contentReference: e.contentReference } : {}),
  });
  const kind = (t: string) => sd.get(t)?.kind;
  /** Direct children of `prefix` in one snapshot, re-rooted at `at`. */
  const own = (elements: Json[], prefix: string, at: string) =>
    elements.filter((e: Json) => e.path.startsWith(prefix + ".") && !e.path.slice(prefix.length + 1).includes("."))
      .map((e: Json) => mk(e, at + e.path.slice(prefix.length)));
  const root = (type: string) => mk(sd.get(type).element[0], type);
  const children = (of: BaseElement): BaseElement[] => {
    if (of.contentReference || of.types.length > 1) return [];
    const t = of.types[0];
    if (!t) return own(sd.get(of.def.path.split(".")[0]).element, of.def.path, of.path); // a resource root
    if (t === "BackboneElement" || t === "Element") return own(sd.get(of.def.path.split(".")[0]).element, of.def.path, of.path);
    if (kind(t) === "primitive-type") return own(sd.get(t).element, t, of.path).filter((c) => !c.path.endsWith(".value"));
    if (kind(t) === "complex-type") return own(sd.get(t).element, t, of.path);
    return [];
  };
  return { kind, children, root, sd };
}

/** A primitive (including System.String, which has no children). */
export const isPrimitive = (r4: R4, types: string[]) => types.length === 1 && (types[0] === "System.String" || r4.kind(types[0]) === "primitive-type");
