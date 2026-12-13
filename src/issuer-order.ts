import { parseLex, type Lex } from "../tools/rigidity/json-lex.ts";
import { writeLex } from "./bundle-json.ts";
import type { Bundle } from "./card-shape.ts";

// This consent is a statement by the issuer about semantics that cannot be
// determined by inspecting a collection. Never infer it from address spelling.
export interface OrderConsent {
  incidental: true;
  addresses: "resource-index" | "stable";
}
export interface OrderReceipt {
  recipe: string;
  addresses: OrderConsent["addresses"];
  /** For each new position, the exact old position of that occurrence. */
  sourceIndices: number[];
  moves: number;
  referencesChecked: number;
  rewrites: { path: string; from: string; to: string }[];
}
type Indices = (entries: Bundle["entry"]) => number[];

function inverse(order: number[], n: number) {
  if (order.length !== n) throw Error("Incomplete permutation");
  const dest = new Array<number>(n);
  for (const [i, old] of order.entries()) {
    if (!Number.isInteger(old) || old < 0 || old >= n || dest[old] !== undefined)
      throw Error("Invalid entry permutation");
    dest[old] = i;
  }
  return dest;
}

const positional = /^resource:(0|[1-9]\d*)$/;
const absolute = /^(?:https?:\/\/[^\s#]+|urn:[^\s#]+)$/;
const rest = /^(https?:\/\/.+\/)[A-Z][A-Za-z0-9]+\/[A-Za-z0-9.-]+$/;
const denied = new Set([
  "signature",
  "modifierExtension",
  "extension",
  "implicitRules",
  "request",
  "response",
  "search",
]);

// Keys bind a reference to its originating entry *occurrence* and path. Values
// bind the target to its original position, never a resource id or content hash.
function graph(bundle: Bundle, ids: number[], mode: OrderConsent["addresses"]) {
  const entries = new Map<string, number>();
  for (const [i, entry] of bundle.entry.entries()) {
    if (Object.keys(entry).some((k) => k !== "fullUrl" && k !== "resource"))
      throw Error("Unsupported entry metadata");
    const url = entry.fullUrl;
    if (!url || entries.has(url)) throw Error("Missing or ambiguous entry address");
    if (mode === "resource-index" ? url !== "resource:" + i : !absolute.test(url))
      throw Error("Addresses do not match the issuer declaration");
    if (mode === "resource-index" && (entry.resource.id !== String(i) || "_id" in entry.resource))
      throw Error("Resource-index ordering requires a matching, unextended resource.id");
    entries.set(url, ids[i]!);
  }
  const edges = new Map<string, string>();
  bundle.entry.forEach(({ resource, fullUrl }, i) => {
    const id = ids[i]!;
    const base = fullUrl!.match(rest)?.[1];
    const contained = new Set<string>();
    for (const item of resource.contained ?? []) {
      if (!item.id || contained.has(item.id) || item.contained) throw Error("Ambiguous contained scope");
      contained.add(item.id);
    }
    function inspect(obj: any, path: string) {
      if (!obj || typeof obj !== "object") return;
      for (const [key, value] of Object.entries(obj)) {
        if (denied.has(key)) throw Error("Unsafe ordering field " + key);
        const child = path + "/" + key;
        if (key === "reference") {
          if (typeof value !== "string") throw Error("Non-literal reference");
          if (value.startsWith("#")) {
            if (value === "#" ? !path.startsWith("/contained/") : !contained.has(value.slice(1)))
              throw Error("Unresolved contained reference");
            edges.set(id + child, "scope:" + id + value);
          } else {
            const target = base && /^[A-Z][A-Za-z0-9]+\/[A-Za-z0-9.-]+$/.test(value) ? base + value : value;
            if (!entries.has(target) && !absolute.test(target))
              throw Error("Unresolved or ambiguous reference");
            edges.set(
              id + child,
              entries.has(target) ? "entry:" + entries.get(target) : "external:" + target,
            );
          }
        } else if (typeof value === "string" && /resource:/i.test(value)) {
          throw Error("Unrecognized positional address outside Reference");
        } else inspect(value, child);
      }
    }
    inspect(resource, "");
  });
  return edges;
}

function applyOrder(root: Lex, order: number[], mode: OrderConsent["addresses"]) {
  const entries = root.k === "obj" ? root.v.get("entry") : undefined;
  if (entries?.k !== "arr") throw Error("Expected Bundle entries");
  const dest = inverse(order, entries.v.length);
  const rewrites: OrderReceipt["rewrites"] = [];
  entries.v = order.map((old) => entries.v[old]!);
  if (mode === "stable") return rewrites;
  function visit(node: Lex, path: string) {
    if (node.k === "arr") node.v.forEach((val, i) => visit(val, path + "/" + i));
    if (node.k !== "obj") return;
    for (const [key, val] of node.v) {
      const child = path + "/" + key;
      const id = /^\/entry\/\d+\/resource\/id$/.test(child);
      const address = key === "reference" || /^\/entry\/\d+\/fullUrl$/.test(child);
      if (val.k === "str" && (id || (address && positional.test(val.v)))) {
        // graph() has proved each address and ID equal to its source index.
        const target = dest[Number(id ? val.v : val.v.slice(9))];
        if (target === undefined) throw Error("Missing positional target");
        const to = id ? String(target) : "resource:" + target;
        if (val.v !== to) {
          rewrites.push({ path: child, from: val.v, to });
          val.v = to;
        }
      } else visit(val, child);
    }
  }
  visit(entries, "/entry");
  return rewrites;
}

/** Only for a separately validated, explicitly eligible collection. On any
 * doubt the caller retains the exact source and gets no transformed output. */
export function orderCollection(text: string, recipe: string, indices: Indices, consent: OrderConsent) {
  if (consent?.incidental !== true || !["stable", "resource-index"].includes(consent.addresses))
    throw Error("Confirm incidental order and addressing first");
  const source: Bundle = JSON.parse(text);
  if (source.resourceType !== "Bundle" || source.type !== "collection" || !Array.isArray(source.entry))
    throw Error("Ordering requires a collection Bundle");
  if (
    Object.keys(source).some(
      (k) => !["resourceType", "id", "type", "entry", "timestamp", "meta"].includes(k),
    ) ||
    (source.meta &&
      /"(?:modifierExtension|extension|signature)"\s*:|resource:/i.test(JSON.stringify(source.meta)))
  )
    throw Error("Unsupported or signed Bundle metadata");
  const order = indices(structuredClone(source.entry));
  const dest = inverse(order, source.entry.length);
  const mode = consent.addresses;
  const before = graph(
    source,
    source.entry.map((_, i) => i),
    mode,
  );
  const root = parseLex(text);
  const original = writeLex(root);
  const rewrites = applyOrder(root, order, mode);
  const selected = writeLex(root);
  const after: Bundle = JSON.parse(selected);
  const edges = graph(after, order, mode);
  if (edges.size !== before.size || [...before].some(([key, id]) => edges.get(key) !== id))
    throw Error("Ordering would change a reference target");
  const again = indices(after.entry);
  if (again.length !== order.length || again.some((i, j) => i !== j))
    throw Error("Ordering is not idempotent");
  applyOrder(root, dest, mode);
  if (writeLex(root) !== original) throw Error("Ordering changed non-address data");
  const receipt: OrderReceipt = {
    recipe,
    addresses: mode,
    sourceIndices: order,
    moves: order.filter((v, i) => i !== v).length,
    referencesChecked: before.size,
    rewrites,
  };
  return { text: selected, receipt };
}
