#!/usr/bin/env bun
// Shared static text training uses the same ordered, reviewed terminology as
// packs/insurance-card.json. Reproduce the original 2b432f5 training bytes
// independently of any privately published Packs or patient examples.
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { brotliCompressSync, constants } from "node:zlib";
import source from "../packs/insurance-card.json";
import { encodeTpk2 } from "./gen-tho-pack.ts";

export function insuranceTerms() {
  const encoded = encodeTpk2({
    packName: "c4dic-domain",
    packVersion: "1.1.0",
    systems: source.concepts.map(({ system, terms }) => ({
      system,
      concepts: terms.map(([code, pt, fsn]) => ({ code, pt, fsn })),
    })),
    blockSize: 128,
    hasPriorityOrder: true,
  });
  return brotliCompressSync(encoded.bytes, {
    params: {
      [constants.BROTLI_PARAM_QUALITY]: 11,
      [constants.BROTLI_PARAM_LGWIN]: 22,
    },
  });
}

if (import.meta.main) {
  const out = process.argv[2] ?? join(import.meta.dir, "../assets/merkle-inputs/domains/c4dic.tpk.br");
  mkdirSync(dirname(out), { recursive: true });
  writeFileSync(out, insuranceTerms());
}
