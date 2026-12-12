import { compileShape, proposeClosure, profiles } from "../../../src/card-shape.ts";
import { parseLex } from "../../../tools/rigidity/json-lex.ts";

self.onmessage = ({ data: { definition, input, draft } }) => {
  try {
    parseLex(definition);
    parseLex(input);
    const model = JSON.parse(definition);
    const bundle = JSON.parse(input);
    if (bundle.resourceType !== "Bundle" || !Array.isArray(bundle.entry))
      throw Error("Provide a bare Bundle with entries.");
    if (draft && model.closure) throw Error("Remove the existing closure before drafting a new one.");
    const shape = draft ? { ...model, closure: proposeClosure([bundle]) } : model;
    if (!shape.closure) throw Error("Draft a closure before testing.");
    const assessment = compileShape(shape)(bundle);
    self.postMessage({ shape, assessment, pair: profiles(shape) });
  } catch (e) {
    self.postMessage({ error: String(e) });
  }
};
