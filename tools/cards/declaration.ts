import { compileShape, profiles, type Mode, type Shape } from "../../src/card-shape.ts";
import { writeLex } from "../../src/bundle-json.ts";
import { parseLex } from "../rigidity/json-lex.ts";
import { reviewSelection } from "./selection.ts";

// Explicit issuer operation. Keep existing declarations and exact numeric spellings.
// Never modify a signed document or silently change the content of a bound preview.
export function declareProfile(text: string, shape: Shape, mode: Mode) {
  const input = parseLex(text);
  const bundle = input.k === "obj" && input.v.has("bundle") ? input.v.get("bundle") : input;
  if (
    input.k !== "obj" ||
    bundle?.k !== "obj" ||
    input.v.has("signature") ||
    bundle.v.has("signature") ||
    input.v.has("shlink") ||
    (bundle !== input && input.v.size !== 1)
  )
    throw Error("Declare the profile on an unsigned Bundle before linking or signing.");
  const policy = { cardUse: shape.id, mode, assess: compileShape(shape) };
  reviewSelection(text, policy);
  const meta = bundle.v.get("meta") ?? parseLex("{}");
  if (meta.k !== "obj") throw Error("Invalid Bundle.meta");
  const list = meta.v.get("profile") ?? parseLex("[]");
  if (list.k !== "arr" || list.v.some((v) => v.k !== "str")) throw Error("Invalid Bundle.meta.profile");
  const uri = profiles(shape)[mode].url + "|" + shape.version;
  if (!list.v.some((v) => v.k === "str" && v.v === uri)) list.v.push({ k: "str", v: uri });
  meta.v.set("profile", list);
  bundle.v.set("meta", meta);
  const output = writeLex(input, "");
  reviewSelection(output, policy);
  return output;
}
