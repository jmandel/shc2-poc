import shape from "../../cards/ips-full.json";
import { writeLex } from "../../src/bundle-json.ts";
import { compileShape } from "../../src/card-shape.ts";
import { parseLex } from "../rigidity/json-lex.ts";
import { reviewSelection } from "./selection.ts";

import { prepareBundle } from "../../src/preparation.ts";
type Change = { path: string; operation: string };
const policy = { cardUse: shape.id, assess: compileShape(shape), mode: "open" as const };

export function compactIps(input: string, step: string, clearProfiles = false) {
  const root = parseLex(input);
  if (
    root.k !== "obj" ||
    (!root.v.has("resourceType") && [...root.v.keys()].some((k) => k !== "bundle" && k !== "shlink"))
  )
    throw Error("Expected an unsigned Bundle or Bundle with link");
  const before = reviewSelection(input, policy);
  const result = prepareBundle<Change[]>(shape.id, "compact-ips", before.text, { step, clearProfiles });
  const changes = result.receipt;
  const selected = parseLex(result.text);
  if (root.v.has("bundle")) root.v.set("bundle", selected);
  const text = writeLex(root.v.has("bundle") ? root : selected, "");
  const after = reviewSelection(text, policy);
  return {
    text,
    report: {
      step,
      entries: after.entries,
      before: before.assessment,
      after: after.assessment,
      changes,
      warnings: result.warnings,
      review: "Draft only. Review meaning, references, identity, profiles and source access before issuance.",
    },
  };
}
