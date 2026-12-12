// Offline study only. The two pilot sorts intentionally reproduce next.md,
// including its synthetic positional-ID mutation. Neither is an issuer step.
import { TARGETS } from "../rigidity/samples.ts";
import { PERTURBATIONS, ctxFor } from "../rigidity/perturbations.ts";
import { reorderEntries } from "../rigidity/fhir-walk.ts";
import { cycleOrder, cycleOrderId } from "../../codecs/cycle-log/order.ts";
import { orderCollection } from "../../src/issuer-order.ts";
import { compileShape, type Bundle } from "../../src/card-shape.ts";
import { encodeLocalMerkle, decodeLocalMerkle, getLocalMerkleRuntime } from "../../src/merkle-local.ts";
import { qrVersionForBytes, VIEWER } from "../../src/transport.ts";
import { diffLex, parseLex } from "../rigidity/json-lex.ts";
import cycle from "../../cards/cycle-log.json";

const group: Record<string, number> = {
  Patient: 0,
  Device: 1,
  Condition: 2,
  Procedure: 3,
  Observation: 4,
  MedicationStatement: 4,
};
function pilot(b: Bundle, useDay: boolean) {
  const keys = b.entry.map(({ resource: r }, i) => {
    const date = r.effectiveDateTime ?? r.effectivePeriod?.start ?? r.performedDateTime ?? "";
    const code = (r.code ?? r.medicationCodeableConcept)?.coding?.[0]?.code ?? "";
    return {
      i,
      k: [group[r.resourceType] ?? 5, useDay ? date.slice(0, 10) : "", r.resourceType, code, date],
    };
  });
  keys.sort((a, b) => {
    for (let i = 0; i < a.k.length; i++) if (a.k[i] !== b.k[i]) return a.k[i] < b.k[i] ? -1 : 1;
    return a.i - b.i;
  });
  return reorderEntries(
    b,
    keys.map((k) => k.i),
  );
}
const pack = "cycle-log";
const runtime = await getLocalMerkleRuntime();
const perturb = PERTURBATIONS.find((p) => p.name === "entries-shuffled")!;
const assess = compileShape(cycle);
async function measure(bundle: Bundle) {
  const text = JSON.stringify({ bundle });
  const { cardRaw } = await encodeLocalMerkle(text, pack);
  const { text: decoded } = await decodeLocalMerkle(cardRaw);
  if (diffLex(parseLex(text), parseLex(decoded), 1).length) throw Error("Round trip failed");
  return { bytes: cardRaw.length, framedV: qrVersionForBytes(cardRaw.length + 40) };
}
const rows = [];
for (const { name, bundle } of await TARGETS.find((t) => t.pack === pack)!.samples()) {
  const shuffled = perturb.apply(bundle, ctxFor(name, "entries-shuffled", "test", 20261211)) as Bundle;
  const { text, receipt } = orderCollection(JSON.stringify(shuffled), cycleOrderId, cycleOrder, {
    incidental: true,
    addresses: "resource-index",
  });
  const ordered = JSON.parse(text);
  for (const b of [shuffled, ordered]) if (assess(b).match !== "strict") throw Error("Not strict: " + name);
  rows.push({
    name,
    entries: bundle.entry.length,
    moves: receipt.moves,
    rewrites: receipt.rewrites.length,
    references: receipt.referencesChecked,
    producer: await measure(bundle),
    shuffled: await measure(shuffled),
    day: await measure(pilot(shuffled, true) as Bundle),
    type: await measure(pilot(shuffled, false) as Bundle),
    ordered: await measure(ordered),
  });
}
console.log(
  JSON.stringify(
    {
      recipe: cycleOrderId,
      encoder: runtime.encodeWasmSha256,
      decoder: runtime.decodeWasmSha256,
      pack: runtime.manifests[pack],
      viewer: VIEWER,
      reserve: 40,
      rows,
    },
    null,
    2,
  ),
);
