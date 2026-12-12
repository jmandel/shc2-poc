// Keeps the rigidity harness working: a tiny sweep through the real WASMs and local Pack store.
// Skips when the generated WASMs / Pack store are absent (they are gitignored build outputs).

import { describe, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { REPO_ROOT } from "../../src/merkle-local.ts";
import { sweep } from "./harness.ts";
import { diffLex, parseLex } from "./json-lex.ts";
import { ctxFor, findPerturbations, PERTURBATIONS } from "./perturbations.ts";
import { aggregate } from "./run.ts";
import { TARGETS } from "./samples.ts";

const haveStore =
  existsSync(join(REPO_ROOT, "web/generated/packs/manifests.json")) &&
  existsSync(join(REPO_ROOT, "web/generated/wasm"));

describe("rigidity harness", () => {
  test("lexeme comparison sees number spelling but not member order", () => {
    expect(diffLex(parseLex('{"a":1,"b":[2,3]}'), parseLex('{"b":[2,3],"a":1}'))).toEqual([]);
    const d = diffLex(parseLex('{"v":1.50}'), parseLex('{"v":1.5}'));
    expect(d).toHaveLength(1);
    expect(d[0]!.numberForm).toBe(true);
    expect(diffLex(parseLex("[1,2]"), parseLex("[2,1]"))).toHaveLength(2);
  });

  test("perturbations are deterministic and do not mutate their input", async () => {
    const s = (await TARGETS.find((t) => t.pack === "ips-full")!.samples())[0]!;
    const before = JSON.stringify(s.bundle);
    for (const p of PERTURBATIONS) {
      const a = p.apply(s.bundle, ctxFor(s.name, p.name, "test", 1));
      const b = p.apply(s.bundle, ctxFor(s.name, p.name, "test", 1));
      expect(JSON.stringify(a)).toBe(JSON.stringify(b));
    }
    expect(JSON.stringify(s.bundle)).toBe(before);
  });

  test.skipIf(!haveStore)(
    "tiny sweep round-trips losslessly and measures a control",
    async () => {
      const samples = (await TARGETS.find((t) => t.pack === "insurance-card")!.samples()).filter((s) => s.name === "minimal-pharmacy-card");
      const rows = await sweep({
        pack: "insurance-card", label: "insurance-card", samples,
        perturbations: findPerturbations(["coding-local-first", "display-uppercase", "tz-z-to-plus00", "keys-reversed"]),
        modes: ["verbatim", "compact"], seed: 1,
      });
      expect(rows.length).toBeGreaterThan(8);
      expect(rows.filter((r) => !["ok", "n/a", "skipped"].includes(r.status))).toEqual([]);
      const cell = aggregate(rows).find((c) => c.perturbation === "coding-local-first" && c.mode === "verbatim")!;
      expect(cell.vsControl).toBe(true);
      expect(cell.n).toBe(1);
    },
    60_000,
  );
});
