#!/usr/bin/env bun
// Minimal repros of round-trip failures found by the rigidity harness, run through the public
// `roundTripLocalMerkle` API (not the harness), so a fix can be checked directly:
//
//   bun tools/rigidity/repros.ts            -> one line per repro: FIXED or still FAILS (and how)

import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { roundTripLocalMerkle } from "../../src/merkle-local.ts";
import { resetWasm } from "./harness.ts";
import { diffLex, parseLex } from "./json-lex.ts";

const dir = join(import.meta.dir, "repros");
let failing = 0;
for (const f of readdirSync(dir).filter((x) => x.endsWith(".json")).sort()) {
  const r = JSON.parse(readFileSync(join(dir, f), "utf8"));
  const input: string = r.text ?? JSON.stringify(r.doc);
  const prepare = { mode: r.prepare as "verbatim" | "compact" };
  let verdict: string;
  try {
    // Compact mode rewrites the input; the repros' compact inputs are already in prepared form,
    // so the expected output is the input itself either way.
    const rt = await roundTripLocalMerkle(r.text ? input : r.doc, r.pack, r.text ? {} : { prepare });
    const d = diffLex(parseLex(input), parseLex(rt.decText));
    verdict = d.length ? `FAILS mismatch: ${d.slice(0, 2).map((x) => `${x.path}: ${x.expected} -> ${x.actual}`).join("; ")}` : "FIXED";
  } catch (e) {
    verdict = `FAILS error: ${(e as Error).message.slice(0, 120)}`;
    await resetWasm(); // a trapped WASM instance stays broken
  }
  if (verdict !== "FIXED") failing++;
  console.log(`${f.replace(/\.json$/, "")}: ${verdict}`);
}
process.exitCode = failing ? 1 : 0;
