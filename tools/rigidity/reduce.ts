#!/usr/bin/env bun
// Shrinks a failing card-contents input to a small one that still fails the same way.
//
//   bun tools/rigidity/reduce.ts <input.json> <pack> [verbatim|compact] [--out reduced.json]
//
// Greedy: repeatedly tries deleting Bundle entries, then array elements and object members
// anywhere, keeping each deletion while the round trip still fails with the same status and the
// same first-difference path (array indices ignored). `failures/*.input.json` files from a run are
// valid inputs (for compact failures they are already the prepared form, so reduce them verbatim).

import { readFileSync, writeFileSync } from "node:fs";
import { measure, type Mode } from "./harness.ts";

const [inPath, pack, modeArg] = process.argv.slice(2);
if (!inPath || !pack) throw new Error("usage: reduce.ts <input.json> <pack> [verbatim|compact] [--out file]");
const mode = (modeArg === "compact" ? "compact" : "verbatim") as Mode;
const outIx = process.argv.indexOf("--out");
const outPath = outIx > 0 ? process.argv[outIx + 1]! : inPath.replace(/(\.input)?\.json$/, ".reduced.json");

const doc = JSON.parse(readFileSync(inPath, "utf8"));
const sig = (m: Awaited<ReturnType<typeof measure>>) =>
  m.status === "ok" ? "ok" : `${m.status}:${(m.diffs[0]?.path ?? m.error.slice(0, 60)).replace(/\[\d+\]/g, "[]")}`;

async function check(d: any): Promise<string> {
  try {
    return sig(await measure(d.bundle, d.shlink, pack, mode));
  } catch (e) {
    return `throw:${(e as Error).message.slice(0, 60)}`;
  }
}

const target = await check(doc);
if (target === "ok") throw new Error("input does not fail");
console.error(`target failure: ${target}`);
let trials = 0;

async function keep(d: any): Promise<boolean> {
  trials++;
  return (await check(d)) === target;
}

// Pass 0: the embedded link, if any.
if (doc.shlink !== undefined) {
  const saved = doc.shlink;
  delete doc.shlink;
  if (!(await keep(doc))) doc.shlink = saved;
}

// Pass 1: whole entries.
for (let i = doc.bundle.entry.length - 1; i >= 0; i--) {
  const saved = doc.bundle.entry.splice(i, 1);
  if (!(await keep(doc))) doc.bundle.entry.splice(i, 0, ...saved);
}
console.error(`entries left: ${doc.bundle.entry.length} (${trials} trials)`);

// Pass 2: members and elements, to a fixed point.
async function shrink(node: any): Promise<boolean> {
  let changed = false;
  if (Array.isArray(node)) {
    for (let i = node.length - 1; i >= 0; i--) {
      const saved = node.splice(i, 1);
      if (await keep(doc)) changed = true;
      else node.splice(i, 0, ...saved);
    }
    for (const x of node) if (x && typeof x === "object") changed = (await shrink(x)) || changed;
  } else if (node && typeof node === "object") {
    for (const k of Object.keys(node)) {
      if (k === "resourceType") continue; // keep resources well-formed
      const saved = node[k];
      delete node[k];
      if (await keep(doc)) changed = true;
      else node[k] = saved;
    }
    for (const v of Object.values(node)) if (v && typeof v === "object") changed = (await shrink(v)) || changed;
  }
  return changed;
}
while (await shrink(doc.bundle)) console.error(`pass done (${trials} trials, ${JSON.stringify(doc).length} B)`);

writeFileSync(outPath, JSON.stringify(doc, null, 1) + "\n");
console.error(`wrote ${outPath} (${JSON.stringify(doc).length} B, ${trials} trials)`);
