import shape from "../../cards/ips-full.json";
import { writeLex } from "../../src/bundle-json.ts";
import { compileShape } from "../../src/card-shape.ts";
import type { Lex } from "../rigidity/json-lex.ts";
import { parseLex } from "../rigidity/json-lex.ts";
import { reviewSelection } from "./selection.ts";

type Fields = Map<string, Lex>;
function fields(node: Lex | undefined): Fields {
  if (node?.k !== "obj") throw Error("Expected a FHIR object");
  return node.v;
}
function string(node: Lex | undefined) {
  if (node?.k !== "str" || !node.v) throw Error("Expected a nonempty string");
  return node.v;
}
const policy = { cardUse: shape.id, assess: compileShape(shape), mode: "open" as const };
const rest = /^(https?:\/\/[^?#]+\/)([A-Z][A-Za-z0-9]+)\/([A-Za-z0-9.-]+)$/;

// Operate on tokens so that unrelated decimals, even 1.50, survive preparation.
// Return paths for local review without copying the actual patient data to logs.
export function compactIps(input: string, step: string, clearProfiles = false) {
  if (!["generated", "local", "both"].includes(step)) throw Error("Choose generated, local or both");
  const local = step !== "generated";
  const root = parseLex(input);
  const doc = fields(root);
  const bare = doc.has("resourceType");
  if (!bare && [...doc.keys()].some((k) => k !== "bundle" && k !== "shlink"))
    throw Error("Expected an unsigned Bundle or Bundle with link");
  const bundle = bare ? doc : fields(doc.get("bundle"));
  const before = reviewSelection(input, policy);
  const entries = bundle.get("entry");
  if (entries?.k !== "arr") throw Error("Expected entries");
  const addresses = new Map<string, string>();
  const changes: { path: string; operation: string }[] = [];
  const change = (path: string, operation: string) => changes.push({ path, operation });
  const bases = entries.v.map((entry, i) => {
    const e = fields(entry);
    const url = string(e.get("fullUrl"));
    const resource = fields(e.get("resource"));
    const alias = "resource:" + i;
    if (e.has("_fullUrl") || resource.has("_id") || addresses.has(url))
      throw Error("Ambiguous or extended identity at entry " + i);
    // reviewSelection has already checked every resource:N pair. N may
    // differ from the entry index, for example after prior thinning.
    if (!/^(https?:\/\/|urn:)[^\s#]+$/.test(url) && !url.startsWith("resource:"))
      throw Error("Unsupported entry address at entry " + i);
    const parts = url.match(rest);
    if (
      parts &&
      (parts[2] !== string(resource.get("resourceType")) ||
        (resource.has("id") && parts[3] !== string(resource.get("id"))))
    )
      throw Error("Entry identity disagrees with REST address at entry " + i);
    addresses.set(url, alias);
    if (!local) return parts?.[1];
    if (url !== alias) {
      e.set("fullUrl", { k: "str", v: alias });
      change("/entry/" + i + "/fullUrl", "assign local address");
    }
    if (!resource.has("id") || string(resource.get("id")) !== String(i)) {
      resource.set("id", { k: "str", v: String(i) });
      change("/entry/" + i + "/resource/id", "assign local resource ID");
    }
    return parts?.[1];
  });

  function walk(node: Lex, path: string, base?: string) {
    if (node.k === "arr")
      return node.v.forEach((child, i) => walk(child, path + "/" + i, path === "/entry" ? bases[i] : base));
    if (node.k !== "obj") return;
    const obj = node.v;
    if (obj.has("signature") || obj.has("implicitRules") || obj.has("modifierExtension"))
      throw Error("Unsupported signature, modifier or implicit rules at " + path);
    const resource = obj.has("resourceType");
    if (resource && path && string(obj.get("resourceType")) === "Bundle")
      throw Error("Nested Bundle at " + path);
    if (resource && obj.has("meta")) {
      const meta = fields(obj.get("meta"));
      if (meta.has("_profile")) throw Error("Extended profile declaration at " + path);
      if (meta.has("profile")) {
        if (!clearProfiles)
          throw Error("To withdraw source declarations, explicitly select --clear-profiles");
        meta.delete("profile");
        change(path + "/meta/profile", "withdraw source profile claims");
        if (!meta.size) obj.delete("meta");
      }
    }
    const section = /^\/entry\/0\/resource(\/section\/\d+)+$/.test(path);
    const content = ["entry", "section"].some((k) => {
      const items = obj.get(k);
      return items?.k === "arr" && items.v.length > 0;
    });
    const text = obj.get("text");
    if (step !== "local" && (resource || (section && content)) && text?.k === "obj") {
      const status = text.v.get("status");
      if (
        status?.k === "str" &&
        ["generated", "empty"].includes(status.v) &&
        text.v.size === 2 &&
        text.v.get("div")?.k === "str"
      ) {
        obj.delete("text");
        change(path + "/text", "omit " + status.v + " narrative");
      }
    }
    if (local && obj.has("reference")) {
      const ref = string(obj.get("reference"));
      if (!ref.startsWith("#")) {
        const url = base && /^[A-Z][A-Za-z0-9]+\/[A-Za-z0-9.-]+$/.test(ref) ? base + ref : ref;
        const target = addresses.get(url);
        if (!target) throw Error("Unresolved reference at " + path);
        if (target !== ref) {
          obj.set("reference", { k: "str", v: target });
          change(path + "/reference", "point to " + target);
        }
      }
    }
    for (const [key, child] of obj) {
      if (
        local &&
        child.k === "str" &&
        key !== "reference" &&
        key !== "fullUrl" &&
        (addresses.has(child.v) || (key === "div" && /\b(?:href|src)\s*=/i.test(child.v)))
      )
        throw Error("Review embedded links before relabeling at " + path + "/" + key);
      walk(child, path + "/" + key, base);
    }
  }
  // Resolve relative REST references against the *referring* entry's original base.
  walk(bare ? root : doc.get("bundle")!, "");
  const composition = fields(fields(entries.v[0]).get("resource"));
  const subject = string(fields(composition.get("subject")).get("reference"));
  const patients = entries.v.filter(
    (e) => string(fields(fields(e).get("resource")).get("resourceType")) === "Patient"
  );
  const resolved = bases[0] && /^Patient\/[A-Za-z0-9.-]+$/.test(subject) ? bases[0] + subject : subject;
  if (patients.length !== 1 || resolved !== string(fields(patients[0]).get("fullUrl")))
    throw Error("Composition subject must identify the Patient");
  const text = writeLex(root, "");
  const after = reviewSelection(text, policy);
  return {
    text,
    report: {
      step,
      entries: after.entries,
      before: before.assessment,
      after: after.assessment,
      changes,
      review: "Draft only. Review meaning, references, identity, profiles and source access before issuance.",
    },
  };
}
