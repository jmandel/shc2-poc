// Size-only ablations on fixed public examples. Never emit a modified document.
// The IPS Composition profile requires section.text. Removing those members
// measures the cost of a different contract, not an IPS issuance option.
import { warm } from "../proposal-bench/runtime.ts";
import { corpus } from "../proposal-bench/corpora.ts";
import { diffLex, parseLex, type Lex } from "../rigidity/json-lex.ts";
import { writeLex } from "../../src/bundle-json.ts";
import { packMerkleCard } from "../../src/card.ts";
import { qrVersionForBytes } from "../../src/transport.ts";

function omitGenerated(input: string, includeSections: boolean) {
  const doc = parseLex(input);
  let removed = 0;
  function visit(node: Lex) {
    if (node.k !== "obj") return;
    const text = node.v.get("text");
    if (text?.k === "obj") {
      const status = text.v.get("status");
      if (status?.k === "str" && status.v === "generated" && text.v.has("div")
          && [...text.v.keys()].every(k => ["div", "status"].includes(k))) {
        node.v.delete("text");
        removed++;
      }
    }
    const nested = node.v.get("section");
    if (includeSections && nested?.k === "arr") {
      for (const section of nested.v) {
        if (section.k === "obj" && ["entry","emptyReason","section"].some(k=>section.v.has(k)))
          visit(section);
      }
    }
  }
  const bundle = doc.k === "obj" && doc.v.get("bundle");
  const entries = bundle && bundle.k === "obj" && bundle.v.get("entry");
  if (!entries || entries.k !== "arr") throw Error("Expected a Bundle with entries");
  for (const entry of entries.v) {
    const resource = entry.k === "obj" && entry.v.get("resource");
    if (resource) visit(resource);
  }
  return {text:writeLex(doc), removed};
}

const {rt, metadata} = await warm(process.argv[2] ?? process.cwd());
const manifestHash = rt.manifestHashForDomain("ips-full");
const rows = [];
for (const {family, name, text} of await corpus("independent")) {
  if (family !== "ips-full") continue;
  function measure(source: {text:string; removed:number}) {
    const {bytes} = rt.encoder.encodeCard(source.text, {manifestHash});
    if (diffLex(parseLex(source.text), parseLex(rt.decoder.decodeCardRaw(bytes).text)).length)
      throw Error("Round trip failed " + name);
    const size = packMerkleCard(bytes).length;
    return {removed:source.removed, size, qr40:qrVersionForBytes(size + 40) ?? null};
  }
  rows.push({name, original:measure({text, removed:0}), resource:measure(omitGenerated(text,false)),
    withSections:measure(omitGenerated(text,true))});
}
console.log(JSON.stringify({encoder:metadata.encoder, manifestHash, rows}, null, 2));
