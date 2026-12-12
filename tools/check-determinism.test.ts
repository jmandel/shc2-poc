import { describe, expect, test } from "bun:test";
import { insuranceTerms } from "./gen-insurance-terms.ts";
import fs from "node:fs";
import path from "node:path";
import {
  parseWasmCustomSections,
  REPO_ROOT,
  scanWasmDeterminism,
  type AssetManifest,
} from "./check-determinism.ts";

function makeMinimalWasm(extraSections: Uint8Array[] = []): Uint8Array {
  const header = new Uint8Array([0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00]);
  const total = header.length + extraSections.reduce((s, x) => s + x.length, 0);
  const out = new Uint8Array(total);
  out.set(header, 0);
  let off = header.length;
  for (const s of extraSections) {
    out.set(s, off);
    off += s.length;
  }
  return out;
}

function makeCustomSection(name: string, payload: string): Uint8Array {
  const nb = new TextEncoder().encode(name);
  const pb = new TextEncoder().encode(payload);
  const bodyLen = 1 + nb.length + pb.length;
  const out = new Uint8Array(2 + bodyLen);
  out[0] = 0; // custom section id
  out[1] = bodyLen;
  out[2] = nb.length;
  out.set(nb, 3);
  out.set(pb, 3 + nb.length);
  return out;
}

function makeDataSection(payload: string): Uint8Array {
  const pb = new TextEncoder().encode(payload);
  // Minimal valid section framing (id=11, size=pb.length, raw bytes)
  const sizeBytes: number[] = [];
  let v = pb.length;
  while (v >= 0x80) {
    sizeBytes.push((v & 0x7f) | 0x80);
    v >>>= 7;
  }
  sizeBytes.push(v);
  const out = new Uint8Array(1 + sizeBytes.length + pb.length);
  out[0] = 11;
  out.set(sizeBytes, 1);
  out.set(pb, 1 + sizeBytes.length);
  return out;
}

describe("check-determinism WASM scanner", () => {
  test("detects unstripped custom sections (producers, name)", () => {
    const wasm = makeMinimalWasm([
      makeCustomSection("producers", "rustc 1.99.1"),
      makeCustomSection("name", "fn0"),
    ]);
    const secs = parseWasmCustomSections(wasm);
    expect(secs.map((s) => s.name)).toEqual(["producers", "name"]);
  });

  test("detects host path leaks without false-positiving on compressed binary noise", () => {
    const cleanWasm = makeMinimalWasm([
      makeDataSection("A:\\qAe\\qA /repo/crates/shc2-fhir-engine/src/codec.rs /cargo/registry/src/brotli-8.0.4/src/lib.rs /rustc/58cf8f9c35b355199727627d07ae34a4e2846d67/library/core/src/str/mod.rs"),
    ]);
    const cleanRep = scanWasmDeterminism(cleanWasm);
    expect(cleanRep.customSections).toEqual([]);
    expect(cleanRep.hostPathLeaks).toEqual([]);
    expect(cleanRep.reproPathLeaks).toEqual([]);

    const leakyWasm = makeMinimalWasm([
      makeDataSection(
        "/home/alice/code/dense-qr/crates/foo.rs /Users/bob/src/bar.rs C:\\Users\\carol\\proj\\baz.rs /tmp/build-123/a.rs",
      ),
    ]);
    const leakyRep = scanWasmDeterminism(leakyWasm);
    expect(leakyRep.hostPathLeaks.length).toBeGreaterThanOrEqual(4);
  });

  test("flags non-canonical repo/toolchain/registry-hash paths as reproPathLeaks", () => {
    const wasm = makeMinimalWasm([
      makeDataSection(
        [
          "/src/hobby/dense-qr/crates/shc2-fhir-engine/src/codec.rs",
          "/rustup/toolchains/stable-x86_64-unknown-linux-gnu/lib/rustlib/src/rust/library/core/src/slice/mod.rs",
          "/cargo/registry/src/index.crates.io-1949cf8c6b5b557f/brotli-8.0.4/src/enc/encode.rs",
        ].join(" "),
      ),
    ]);
    const rep = scanWasmDeterminism(wasm);
    expect(rep.reproPathLeaks.length).toBe(3);
  });

  test("assets-manifest.json is well-formed and pins every generator asset", () => {
    const manifest = JSON.parse(
      fs.readFileSync(path.join(REPO_ROOT, "tools", "assets-manifest.json"), "utf8"),
    ) as AssetManifest;
    expect(manifest.schemaVersion).toBe(1);
    const root = "assets/merkle-inputs";
    const inputs = fs.readdirSync(path.join(REPO_ROOT, root), { recursive: true, withFileTypes: true })
      .filter((entry) => entry.isFile())
      .map((entry) => path.relative(REPO_ROOT, path.join(entry.parentPath, entry.name)).split(path.sep).join("/"));
    expect(manifest.assets.map((a) => a.path).sort()).toEqual(inputs.sort());
    for (const a of manifest.assets) {
      expect(a.sha256).toMatch(/^[0-9a-f]{64}$/);
      expect(fs.existsSync(path.join(REPO_ROOT, a.path))).toBe(true);
      expect(a.generator).toBeString();
      expect(fs.existsSync(path.join(REPO_ROOT, a.generator!))).toBe(true);
      if (a.closure === "closed-in-repo") {
        for (const input of a.inputs) expect(fs.existsSync(path.join(REPO_ROOT, input))).toBe(true);
      }
    }
  });

  test("the insurance Pack terminology reproduces the public text training input", () => {
    const bytes = fs.readFileSync(path.join(REPO_ROOT, "assets/merkle-inputs/domains/c4dic.tpk.br"));
    expect(insuranceTerms().equals(bytes)).toBe(true);
  });
});
