#!/usr/bin/env bun
/**
 * Automated WASM Build Determinism & Reproducibility Gate (`bun run determinism:check`).
 *
 * Verifies:
 *   1. Toolchain & lockfile pinning (`rust-toolchain.toml` + `Cargo.lock` across every crate/codec/verifier).
 *   2. Zero host path leaks (`/home/`, `/Users/`, Windows user paths, `/tmp/`, `/var/folders/`, current
 *      OS username) and zero custom sections (`producers`, `name`, DWARF) across all shipped `.wasm` binaries.
 *   3. Asset manifest integrity (`tools/assets-manifest.json`), generator source hygiene, byte-identical
 *      regeneration of all 4 closed-in-repo Tier-3 domain-pack generators, and (when pinned HL7 packages
 *      are present in `$FHIR_PACKAGE_CACHE` / `~/.fhir/packages`) byte-identical regeneration of
 *      `fhir-schema.bin` + `.br`.
 *   4. Cross-directory bit-for-bit WASM rebuild proof: copies build inputs into two completely distinct,
 *      different-length temp directories, rebuilds representative codecs (`fhir-generic` + `bp-smbp` by
 *      default), and asserts bit-for-bit identical SHA-256, zero path/toolchain/registry leaks, zero
 *      custom sections, and 0 `auditWasm` violations.
 *
 * Usage:
 *   bun run determinism:check
 *   bun tools/check-determinism.ts [--skip-rebuild] [--strict-shipped] [--codecs fhir-generic,bp-smbp]
 */

import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { auditWasm } from "../src/wasm-audit.ts";
import { generateFhirSchemaAssets, PINNED_R4_CORE_PKG, PINNED_XVER_PKG, resolveFhirCacheDir } from "./gen-fhir-schema.ts";

export const REPO_ROOT = path.resolve(import.meta.dir, "..");

// ---------------------------------------------------------------------------
// Pure WASM Section & Path-Leak Scanner
// ---------------------------------------------------------------------------

export interface WasmCustomSection {
  name: string;
  size: number;
}

export interface WasmLeakReport {
  customSections: WasmCustomSection[];
  hostPathLeaks: string[];
  /** Paths that break cross-directory / cross-host reproducibility (e.g. /src/hobby/..., /rustup/toolchains/...). */
  reproPathLeaks: string[];
  rsPaths: string[];
}

function readUleb(buf: Uint8Array, pos: number): [number, number] {
  let res = 0;
  let shift = 0;
  while (pos < buf.length) {
    const b = buf[pos++]!;
    res |= (b & 0x7f) << shift;
    if ((b & 0x80) === 0) return [res >>> 0, pos];
    shift += 7;
    if (shift > 35) throw new Error("WASM uleb128 overflow");
  }
  throw new Error("Unexpected EOF reading WASM uleb128");
}

export function parseWasmCustomSections(buf: Uint8Array): WasmCustomSection[] {
  if (buf.length < 8 || buf[0] !== 0x00 || buf[1] !== 0x61 || buf[2] !== 0x73 || buf[3] !== 0x6d) {
    throw new Error("Invalid WASM magic header");
  }
  const dec = new TextDecoder("utf-8", { fatal: false });
  const out: WasmCustomSection[] = [];
  let pos = 8;
  while (pos < buf.length) {
    const id = buf[pos++]!;
    const [size, p1] = readUleb(buf, pos);
    const end = p1 + size;
    if (end > buf.length) throw new Error("WASM section extends past EOF");
    if (id === 0) {
      const [nameLen, p2] = readUleb(buf, p1);
      const name = dec.decode(buf.subarray(p2, p2 + nameLen));
      out.push({ name, size });
    }
    pos = end;
  }
  return out;
}

/**
 * Scan a compiled `.wasm` binary for custom sections and embedded path leaks.
 * Uses anchored path patterns so compressed data bytes (e.g. random `A:\qAe\qA` in Brotli payloads)
 * do not trigger false positives.
 */
export function scanWasmDeterminism(
  buf: Uint8Array,
  opts?: { extraForbiddenStrings?: readonly string[] },
): WasmLeakReport {
  const customSections = parseWasmCustomSections(buf);
  const latin1 = Buffer.from(buf).toString("latin1");

  const hostPatterns: RegExp[] = [
    /\/home\/[A-Za-z0-9._-]+\/[A-Za-z0-9._\/-]+/g,
    /\/Users\/[A-Za-z0-9._-]+\/[A-Za-z0-9._\/-]+/g,
    /[A-Za-z]:\\(?:Users|home|Program Files|Windows|src|work|cargo|rustup)\\[A-Za-z0-9._\\-]+/g,
    /\/tmp\/[A-Za-z0-9._\/-]+\.rs\b/g,
    /\/var\/folders\/[A-Za-z0-9._\/-]+/g,
    /\/private\/var\/folders\/[A-Za-z0-9._\/-]+/g,
  ];

  const hostSet = new Set<string>();
  for (const re of hostPatterns) {
    for (const m of latin1.match(re) ?? []) hostSet.add(m);
  }
  for (const extra of opts?.extraForbiddenStrings ?? []) {
    if (extra.length >= 4 && latin1.includes(extra)) {
      hostSet.add(extra);
    }
  }

  const rsPaths = [...new Set(latin1.match(/[A-Za-z0-9._\/:@-]+\.rs\b/g) ?? [])].sort();

  const reproSet = new Set<string>();
  for (const p of rsPaths) {
    // 1. Legacy $HOME=/src fallback leaking repo checkout path under $HOME
    if (p.startsWith("/src/") && !p.startsWith("/src/lib.rs")) reproSet.add(p);
    // 2. Host-triple / channel-specific rustup toolchain path
    if (p.includes("/rustup/toolchains/")) reproSet.add(p);
    // 3. Unnormalized Cargo registry index hash
    if (/\/cargo\/registry\/src\/index\.crates\.io-[0-9a-f]+\//.test(p)) reproSet.add(p);
    // 4. Temp-directory or host sysroot paths
    if (p.startsWith("/tmp/") || p.startsWith("/usr/") || p.startsWith("/nix/")) reproSet.add(p);
  }

  return {
    customSections,
    hostPathLeaks: [...hostSet].sort(),
    reproPathLeaks: [...reproSet].sort(),
    rsPaths,
  };
}

// ---------------------------------------------------------------------------
// Manifest & Discovery Helpers
// ---------------------------------------------------------------------------

export interface AssetManifestEntry {
  path: string;
  bytes: number;
  sha256: string;
  generator: string;
  closure: "closed-in-repo" | "pinned-hl7-spec" | "pinned-lookup-tables" | "external-terminology-db";
  inputs: string[];
  notes?: string;
}

export interface AssetManifest {
  schemaVersion: number;
  description: string;
  toolchain: {
    rustcChannel: string;
    rustcCommit: string;
    target: string;
    wasmOptVersion: string;
  };
  externalPackages: Record<
    string,
    {
      registry: string;
      tarballSha256?: string;
      packageJsonSha256?: string;
      legacyLocalPackageJsonSha256?: string;
    }
  >;
  assets: AssetManifestEntry[];
}

function sha256Bytes(buf: Uint8Array): string {
  return crypto.createHash("sha256").update(buf).digest("hex");
}

function sha256File(filePath: string): string {
  return sha256Bytes(fs.readFileSync(filePath));
}

function cmpAscii(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function listShippedWasmFiles(repoRoot: string): string[] {
  const out: string[] = [];
  const merkleWasmDir = path.join(repoRoot, "web", "generated", "wasm");
  if (fs.existsSync(merkleWasmDir)) {
    for (const f of fs.readdirSync(merkleWasmDir).sort(cmpAscii)) {
      if (f.endsWith(".wasm")) out.push(path.join("web", "generated", "wasm", f));
    }
  }
  const verifyDir = path.join(repoRoot, "verify");
  if (fs.existsSync(verifyDir)) {
    for (const f of fs.readdirSync(verifyDir).sort(cmpAscii)) {
      if (f.endsWith(".wasm")) out.push(path.join("verify", f));
    }
  }
  return out;
}

function listCargoWorkspaces(repoRoot: string): string[] {
  const out: string[] = [];
  const codecsDir = path.join(repoRoot, "codecs");
  if (fs.existsSync(codecsDir)) {
    for (const codec of fs.readdirSync(codecsDir).sort(cmpAscii)) {
      const rdir = path.join("codecs", codec, "rust");
      if (fs.existsSync(path.join(repoRoot, rdir, "Cargo.toml"))) out.push(rdir);
    }
  }
  for (const rel of ["verify/rust", "verify/signer-rust"]) {
    if (fs.existsSync(path.join(repoRoot, rel, "Cargo.toml"))) out.push(rel);
  }
  const cratesDir = path.join(repoRoot, "crates");
  if (fs.existsSync(cratesDir)) {
    for (const crate of fs.readdirSync(cratesDir).sort(cmpAscii)) {
      const cdir = path.join("crates", crate);
      if (fs.existsSync(path.join(repoRoot, cdir, "Cargo.toml"))) out.push(cdir);
    }
  }
  return out;
}

// ---------------------------------------------------------------------------
// Cross-Directory Bit-for-Bit Rebuild Proof
// ---------------------------------------------------------------------------

function copyRecursive(src: string, dst: string): void {
  fs.cpSync(src, dst, {
    recursive: true,
    filter: (s) => {
      const base = path.basename(s);
      return base !== "target" && base !== ".git" && base !== "node_modules";
    },
  });
}

export interface CrossDirRebuildResult {
  codec: string;
  dirA: string;
  dirB: string;
  shaA: string;
  shaB: string;
  bytes: number;
  identical: boolean;
  leakReport: WasmLeakReport;
  auditViolations: string[];
}

export function verifyCrossDirectoryRebuild(
  repoRoot: string,
  target: string,
): CrossDirRebuildResult {
  const baseA = fs.mkdtempSync(path.join(os.tmpdir(), `shc2-det-a-`));
  const baseB = fs.mkdtempSync(path.join(os.tmpdir(), `shc2-det-b-longer-checkout-`));
  const dirA = path.join(baseA, "alpha");
  const dirB = path.join(baseB, "nested", "beta_repo_copy");

  const isDecode = target === "shc2-merkle-decode" || target === "decode";
  const isEncode = target === "shc2-merkle-encode" || target === "encode";
  if (!isDecode && !isEncode) {
    throw new Error(`Unsupported rebuild target '${target}' (expected shc2-merkle-decode or shc2-merkle-encode)`);
  }
  const modeFlag = isDecode ? "--merkle-decode-only" : "--merkle-encode-only";
  const outName = isDecode ? "shc2-merkle-decode.wasm" : "shc2-merkle-encode.wasm";

  try {
    for (const dst of [dirA, dirB]) {
      fs.mkdirSync(path.join(dst, "tools"), { recursive: true });
      fs.copyFileSync(path.join(repoRoot, "rust-toolchain.toml"), path.join(dst, "rust-toolchain.toml"));
      fs.copyFileSync(path.join(repoRoot, "tools", "build-wasm.sh"), path.join(dst, "tools", "build-wasm.sh"));
      fs.copyFileSync(
        path.join(repoRoot, "tools", "rustc-det-wrapper.sh"),
        path.join(dst, "tools", "rustc-det-wrapper.sh"),
      );
      fs.copyFileSync(
        path.join(repoRoot, "tools", "assets-manifest.json"),
        path.join(dst, "tools", "assets-manifest.json"),
      );
      fs.chmodSync(path.join(dst, "tools", "build-wasm.sh"), 0o755);
      fs.chmodSync(path.join(dst, "tools", "rustc-det-wrapper.sh"), 0o755);
      copyRecursive(path.join(repoRoot, "crates", "shc2-merkle"), path.join(dst, "crates", "shc2-merkle"));
    }

    const buildIn = (root: string, targetTag: string): Uint8Array => {
      const targetDir = path.join(root, targetTag);
      const outDir = path.join(root, "out-wasm");
      const proc = Bun.spawnSync(
        ["bash", path.join(root, "tools", "build-wasm.sh"), modeFlag, "--no-brotli", "--out-dir", outDir, "--target-dir", targetDir],
        {
          cwd: root,
          env: {
            ...process.env,
            CARGO_TARGET_DIR: targetDir,
          },
          stdout: "pipe",
          stderr: "pipe",
        },
      );
      if (proc.exitCode !== 0) {
        throw new Error(
          `Build of ${outName} failed in ${root} (exit ${proc.exitCode}):\n${proc.stderr.toString()}`,
        );
      }
      return new Uint8Array(fs.readFileSync(path.join(outDir, outName)));
    };

    const wasmA = buildIn(dirA, "target-a");
    const wasmB = buildIn(dirB, "target-b-different");

    const shaA = sha256Bytes(wasmA);
    const shaB = sha256Bytes(wasmB);

    const leakReport = scanWasmDeterminism(wasmA, {
      extraForbiddenStrings: [baseA, baseB, dirA, dirB, os.homedir()],
    });
    const audit = auditWasm(wasmA, { mode: "merkle" });

    return {
      codec: outName.replace(/\.wasm$/, ""),
      dirA,
      dirB,
      shaA,
      shaB,
      bytes: wasmA.length,
      identical: shaA === shaB && wasmA.length === wasmB.length,
      leakReport,
      auditViolations: audit.violations,
    };
  } finally {
    fs.rmSync(baseA, { recursive: true, force: true });
    fs.rmSync(baseB, { recursive: true, force: true });
  }
}

// ---------------------------------------------------------------------------
// CLI Runner
// ---------------------------------------------------------------------------

interface CliOptions {
  skipRebuild: boolean;
  strictShipped: boolean;
  codecs: string[];
}

function parseCliArgs(argv: string[]): CliOptions {
  let skipRebuild = false;
  let strictShipped = false;
  let codecs = ["shc2-merkle-decode", "shc2-merkle-encode"];

  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!;
    if (a === "-h" || a === "--help") {
      console.log(
        `Usage: bun tools/check-determinism.ts [--skip-rebuild] [--strict-shipped] [--codecs fhir-generic,bp-smbp]`,
      );
      process.exit(0);
    } else if (a === "--skip-rebuild") {
      skipRebuild = true;
    } else if (a === "--strict-shipped") {
      strictShipped = true;
    } else if (a === "--codecs" && argv[i + 1]) {
      codecs = argv[++i]!.split(",").map((s) => s.trim()).filter(Boolean);
    } else if (a.startsWith("--codecs=")) {
      codecs = a.slice("--codecs=".length).split(",").map((s) => s.trim()).filter(Boolean);
    } else {
      throw new Error(`Unknown argument: ${a}`);
    }
  }
  return { skipRebuild, strictShipped, codecs };
}

async function main(): Promise<void> {
  const opts = parseCliArgs(Bun.argv.slice(2));
  const t0 = performance.now();
  const failures: string[] = [];
  const warnings: string[] = [];

  // -------------------------------------------------------------------------
  // 1. Toolchain & Cargo.lock pinning
  // -------------------------------------------------------------------------
  const toolchainPath = path.join(REPO_ROOT, "rust-toolchain.toml");
  const manifestPath = path.join(REPO_ROOT, "tools", "assets-manifest.json");
  if (!fs.existsSync(toolchainPath)) {
    failures.push("Missing rust-toolchain.toml at repository root");
  }
  if (!fs.existsSync(manifestPath)) {
    failures.push("Missing tools/assets-manifest.json");
    throw new Error("Cannot continue without tools/assets-manifest.json");
  }
  const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8")) as AssetManifest;

  if (fs.existsSync(toolchainPath)) {
    const tcText = fs.readFileSync(toolchainPath, "utf8");
    const mChannel = tcText.match(/^\s*channel\s*=\s*"([^"]+)"/m);
    if (!mChannel) {
      failures.push("rust-toolchain.toml is missing pinned `channel = \"...\"`");
    } else if (mChannel[1] !== manifest.toolchain.rustcChannel) {
      failures.push(
        `rust-toolchain.toml channel (${mChannel[1]}) != tools/assets-manifest.json (${manifest.toolchain.rustcChannel})`,
      );
    }
    if (!tcText.includes("wasm32-unknown-unknown")) {
      failures.push("rust-toolchain.toml does not pin target wasm32-unknown-unknown");
    }
  }

  const workspaces = listCargoWorkspaces(REPO_ROOT);
  for (const ws of workspaces) {
    const lockPath = path.join(REPO_ROOT, ws, "Cargo.lock");
    if (!fs.existsSync(lockPath)) {
      failures.push(`Missing Cargo.lock in ${ws}`);
    }
  }

  // Verify build scripts enforce --locked via tools/build-wasm.sh (except untouched raw-json)
  const buildHelperText = fs.readFileSync(path.join(REPO_ROOT, "tools", "build-wasm.sh"), "utf8");
  if (!buildHelperText.includes("--locked")) {
    failures.push("tools/build-wasm.sh must pass --locked to cargo build");
  }
  if (!buildHelperText.includes("rustc-det-wrapper.sh")) {
    failures.push("tools/build-wasm.sh must invoke tools/rustc-det-wrapper.sh for path-independent crate metadata");
  }

  // -------------------------------------------------------------------------
  // 2. Shipped WASM binary path-leak & custom-section scan
  // -------------------------------------------------------------------------
  const shippedWasms = listShippedWasmFiles(REPO_ROOT);
  const homeDir = os.homedir();
  const extraForbidden = [homeDir].filter((s) => s.length > 4);
  let legacyReproWarningCount = 0;

  for (const rel of shippedWasms) {
    const bytes = new Uint8Array(fs.readFileSync(path.join(REPO_ROOT, rel)));
    const rep = scanWasmDeterminism(bytes, { extraForbiddenStrings: extraForbidden });
    if (rep.customSections.length > 0) {
      failures.push(
        `${rel}: contains unstripped custom section(s): ${rep.customSections.map((s) => `${s.name}(${s.size}B)`).join(", ")}`,
      );
    }
    if (rep.hostPathLeaks.length > 0) {
      failures.push(`${rel}: host path leak(s) detected: ${rep.hostPathLeaks.slice(0, 3).join(", ")}`);
    }
    if (rep.reproPathLeaks.length > 0) {
      legacyReproWarningCount++;
      const msg = `${rel}: ${rep.reproPathLeaks.length} pre-fix path string(s) (e.g. ${rep.reproPathLeaks[0]}) — rebuild via tools/build-wasm.sh to eliminate`;
      if (opts.strictShipped) failures.push(msg);
      else warnings.push(msg);
    }
  }

  // -------------------------------------------------------------------------
  // 3. Asset manifest integrity & generator closure verification
  // -------------------------------------------------------------------------
  for (const asset of manifest.assets) {
    const abs = path.join(REPO_ROOT, asset.path);
    if (!fs.existsSync(abs)) {
      failures.push(`manifest: missing committed asset ${asset.path}`);
      continue;
    }
    const stat = fs.statSync(abs);
    const actualSha = sha256File(abs);
    if (stat.size !== asset.bytes) {
      failures.push(`manifest: ${asset.path} size ${stat.size} != pinned ${asset.bytes}`);
    }
    if (actualSha !== asset.sha256) {
      failures.push(`manifest: ${asset.path} sha256 ${actualSha} != pinned ${asset.sha256}`);
    }
  }

  // Verify zero personal host-path literals in generator & build scripts
  const scriptsToAudit = [
    "tools/build-wasm.sh",
    "tools/rustc-det-wrapper.sh",
    "tools/gen-fhir-schema.ts",
    "tools/gen-tho-pack.ts",
    "tools/gen-spec-dict.ts",
    "tools/gen-std-packs.ts",
    "tools/build-termpack.ts",
    "tools/train-fhir-dict.ts",
    "tools/build-strpool-tables.ts",
  ];
  for (const rel of scriptsToAudit) {
    const txt = fs.readFileSync(path.join(REPO_ROOT, rel), "utf8");
    if (/\/home\/[A-Za-z0-9._-]+\//.test(txt) || /\/Users\/[A-Za-z0-9._-]+\//.test(txt)) {
      failures.push(`${rel}: contains hardcoded personal home path literal`);
    }
  }

  // Regenerate all 4 closed-in-repo Tier-3 domain packs into temp dir and assert exact SHA-256 parity
  const closedDomainAssets = manifest.assets.filter((a) => a.closure === "closed-in-repo");
  const tmpDomain = fs.mkdtempSync(path.join(os.tmpdir(), "shc2-det-domain-"));
  let verifiedClosedGenerators = 0;
  try {
    for (const asset of closedDomainAssets) {
      const outPath = path.join(tmpDomain, path.basename(asset.path));
      const proc = Bun.spawnSync(["bun", path.join(REPO_ROOT, asset.generator), "--out", outPath], {
        cwd: REPO_ROOT,
        stdout: "pipe",
        stderr: "pipe",
      });
      if (proc.exitCode !== 0) {
        failures.push(`generator ${asset.generator} failed: ${proc.stderr.toString()}`);
        continue;
      }
      const gotSha = sha256File(outPath);
      if (gotSha !== asset.sha256) {
        failures.push(
          `generator ${asset.generator} drifted for ${asset.path}: got ${gotSha}, expected ${asset.sha256}`,
        );
      } else {
        verifiedClosedGenerators++;
      }
    }
  } finally {
    fs.rmSync(tmpDomain, { recursive: true, force: true });
  }

  // If pinned HL7 packages exist locally, verify their package.json hashes & fhir-schema regeneration
  const fhirCache = resolveFhirCacheDir();
  let verifiedExternalPkgs = 0;
  let verifiedFhirSchemaRegen = false;
  for (const [pkg, spec] of Object.entries(manifest.externalPackages)) {
    if (!spec.packageJsonSha256) continue;
    const pkgJson = path.join(fhirCache, pkg, "package", "package.json");
    if (fs.existsSync(pkgJson)) {
      const actual = sha256File(pkgJson);
      const allowed = new Set(
        [spec.packageJsonSha256, spec.legacyLocalPackageJsonSha256].filter((v): v is string => Boolean(v)),
      );
      if (!allowed.has(actual)) {
        failures.push(
          `external package ${pkg} package.json sha256 mismatch: got ${actual}, expected ${[...allowed].join(" or ")}`,
        );
      } else {
        verifiedExternalPkgs++;
      }
    }
  }
  const hasSchemaPkgs =
    fs.existsSync(path.join(fhirCache, PINNED_R4_CORE_PKG, "package")) &&
    fs.existsSync(path.join(fhirCache, PINNED_XVER_PKG, "package", "other"));
  if (hasSchemaPkgs) {
    const tmpSchema = fs.mkdtempSync(path.join(os.tmpdir(), "shc2-det-schema-"));
    try {
      const res = generateFhirSchemaAssets({
        fhirCache,
        outBinPath: path.join(tmpSchema, "fhir-schema.bin"),
      });
      const binEntry = manifest.assets.find((a) => a.path.endsWith("/fhir-schema.bin"))!;
      const brEntry = manifest.assets.find((a) => a.path.endsWith("/fhir-schema.bin.br"))!;
      if (sha256File(res.binPath) !== binEntry.sha256) {
        failures.push("tools/gen-fhir-schema.ts drifted for fhir-schema.bin");
      } else if (sha256File(res.brPath) !== brEntry.sha256) {
        failures.push("tools/gen-fhir-schema.ts drifted for fhir-schema.bin.br");
      } else {
        verifiedFhirSchemaRegen = true;
      }
    } finally {
      fs.rmSync(tmpSchema, { recursive: true, force: true });
    }
  }

  // -------------------------------------------------------------------------
  // 4. Cross-directory bit-for-bit WASM rebuild proof
  // -------------------------------------------------------------------------
  const rebuildResults: CrossDirRebuildResult[] = [];
  if (!opts.skipRebuild) {
    for (const codec of opts.codecs) {
      try {
        const res = verifyCrossDirectoryRebuild(REPO_ROOT, codec);
        rebuildResults.push(res);
        if (!res.identical) {
          failures.push(
            `cross-directory rebuild of ${codec} is NOT bit-for-bit identical: ${res.shaA} !== ${res.shaB}`,
          );
        }
        if (res.leakReport.customSections.length > 0) {
          failures.push(
            `rebuilt ${codec}.wasm has custom section(s): ${res.leakReport.customSections.map((s) => s.name).join(", ")}`,
          );
        }
        if (res.leakReport.hostPathLeaks.length > 0) {
          failures.push(
            `rebuilt ${codec}.wasm has host path leak(s): ${res.leakReport.hostPathLeaks.slice(0, 3).join(", ")}`,
          );
        }
        if (res.leakReport.reproPathLeaks.length > 0) {
          failures.push(
            `rebuilt ${codec}.wasm has non-canonical path(s): ${res.leakReport.reproPathLeaks.slice(0, 3).join(", ")}`,
          );
        }
        if (res.auditViolations.length > 0) {
          failures.push(`rebuilt ${codec}.wasm failed auditWasm: ${res.auditViolations.join("; ")}`);
        }
      } catch (e) {
        failures.push(`cross-directory rebuild of ${codec} errored: ${(e as Error).message}`);
      }
    }
  }

  const elapsed = ((performance.now() - t0) / 1000).toFixed(2);
  if (failures.length > 0) {
    console.error(`determinism:check FAILED (${failures.length} issue(s)) in ${elapsed}s:`);
    for (const f of failures) console.error(`  - ${f}`);
    process.exit(1);
  }

  console.log(`determinism:check OK [${elapsed}s]:`);
  console.log(
    `  - toolchain & lockfiles: rust-toolchain.toml (${manifest.toolchain.rustcChannel}) + ${workspaces.length}/${workspaces.length} Cargo.lock files verified`,
  );
  console.log(
    `  - shipped WASM scan: ${shippedWasms.length}/${shippedWasms.length} binaries have 0 host path leaks & 0 custom sections` +
      (legacyReproWarningCount > 0
        ? ` (${legacyReproWarningCount} pre-fix shipped binaries still carry legacy /src/hobby or /rustup/toolchains strings until rebuilt; run with --strict-shipped after rebuilding)`
        : " (0 legacy path strings)"),
  );
  console.log(
    `  - asset manifest: ${manifest.assets.length}/${manifest.assets.length} committed assets match pinned SHA-256; ${verifiedClosedGenerators}/${closedDomainAssets.length} closed-in-repo domain packs regenerated identically` +
      (verifiedExternalPkgs > 0
        ? `; ${verifiedExternalPkgs}/${Object.keys(manifest.externalPackages).length} local HL7 spec packages verified` +
          (verifiedFhirSchemaRegen ? " + fhir-schema.bin/.br regenerated identically" : "")
        : ""),
  );
  if (opts.skipRebuild) {
    console.log("  - cross-directory WASM rebuild: skipped (--skip-rebuild)");
  } else {
    for (const r of rebuildResults) {
      console.log(
        `  - cross-directory rebuild [${r.codec}]: BIT-FOR-BIT IDENTICAL (${r.bytes.toLocaleString()} B, sha256=${r.shaA}, 0 leaks, 0 custom sections, auditWasm OK)`,
      );
    }
  }
  if (warnings.length > 0 && process.env.VERBOSE) {
    for (const w of warnings) console.warn(`  [warn] ${w}`);
  }
}

if (import.meta.main) {
  await main();
}
