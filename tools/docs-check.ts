#!/usr/bin/env bun
// tools/docs-check.ts — Documentation, Merkle v1 registry/WASM/pack, retired-terms,
// and test-vector gate.
//
// Usage:
//   bun run docs:check
//   bun tools/docs-check.ts [--strict-docs] [--skip-legacy-docs]
//
// Enforces:
//   1. registry.json pins: built-in `raw` (id: 1) + unified `shc2-merkle` (id: 2) whose
//      decoder & encoder WASMs match their pinned SHA-256 digests and pass static WASM audit
//      with 0 violations; 10 Merkle v1 domain manifests match measurements/proposal-bench/current-samples.json and
//      web/generated/packs/manifests.json (when present).
//   2. Normative spec/fhir-codec/ files exist and are linked from README.md & spec/overview.md;
//      measurements/proposal-bench/current-samples.json passes structural & catalog benchmark invariants.
//   3. Every <!-- gen:... -->...<!-- /gen --> block in README.md, spec/*.md, docs/*.md, and
//      codecs/*/{README,FORMAT}.md matches disk byte-for-byte.
//   4. Retired-terms check (checkSpecRetiredTerms) passes with 0 hits across src/, verify/,
//      web/, registry.json, spec/, docs/, and codecs/*/{README,FORMAT}.md.
//   5. All spec/vectors/*.json transport, framing, auth, signature, raw, and FHIR vectors
//      verify cleanly, alongside both independent Python checks.
//   6. Live smoke check: built-in `raw` shlink round-trip + unified `shc2-merkle` encode/decode
//      round-trip against the local content-addressed MKV1 pack store.
//   7. Coding.display gate: every Pack's examples/*.json have 0 clinical Coding objects
//      missing a non-empty `display`.
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { verifyCardInline } from "../src/auth.ts";
import { decodeLocalMerkle, encodeLocalMerkle, getLocalMerkleRuntime } from "../src/merkle-local.ts";
import { sha256Sync } from "../src/sha256.ts";
import { MERKLE_CODEC_ID, parseEnvelope } from "../src/card.ts";
import { asBufferSource } from "../src/encoding.ts";
import {
  canDecodeWithoutWasm,
  CodecError,
  decodeRawBytes,
  encodeRawBytes,
  hex,
  hexToBytes,
} from "../src/host.ts";
import { getMerkleDecoder, getMerkleEncoder } from "../src/merkle-wasm.ts";
import { verifyModuleSha256 } from "../src/registry.ts";
import { cardBytesFromText } from "../src/transport.ts";
import { auditWasm } from "../src/wasm-audit.ts";
import { checkSpecRetiredTerms } from "../web/site/shared/terms.ts";
import { diffLex, parseLex } from "./rigidity/json-lex.ts";
import { ALL_CODECS, REPO_ROOT } from "./codec-catalog.ts";
import { loadRegistryFile, runGenDocs } from "./gen-docs.ts";

const MERKLE_DECODE_EXPORTS = new Set([
  "memory",
  "alloc",
  "dealloc",
  "shc2_decode",
  "shc2_has_object",
  "shc2_inspect_header",
  "shc2_inspect_manifest",
  "shc2_put_object",
  "shc2_result_len",
  "shc2_result_ptr",
  "shc2_set_a0_baseline",
]);

const MERKLE_ENCODE_EXPORTS = new Set([
  ...MERKLE_DECODE_EXPORTS,
  "shc2_encode",
  "shc2_last_breakdown",
]);

/** Audits a unified Merkle v1 WASM binary for zero imports, safe opcodes, valid memory, and exact ABI exports. */
function auditMerkleWasmBinary(bytes: Uint8Array, kind: "decode" | "encode"): string[] {
  const allowed = kind === "encode" ? MERKLE_ENCODE_EXPORTS : MERKLE_DECODE_EXPORTS;
  const audit = auditWasm(bytes, { mode: "any" });
  const violations: string[] = [];
  for (const v of audit.violations) {
    const m = v.match(/^unexpected export (\S+) \(kind (\d+)\)$/);
    if (m) {
      const name = m[1]!;
      const expKind = Number(m[2]);
      if (allowed.has(name) && (name === "memory" ? expKind === 2 : expKind === 0)) {
        continue;
      }
    }
    violations.push(v);
  }
  const mod = new WebAssembly.Module(asBufferSource(bytes));
  const actualExports = new Set(WebAssembly.Module.exports(mod).map((e) => e.name));
  for (const req of allowed) {
    if (!actualExports.has(req)) {
      violations.push(`missing required Merkle ${kind} export: ${req}`);
    }
  }
  return violations;
}

function walkFiles(
  rootPath: string,
  exts: RegExp,
  skipDirs = new Set(["node_modules", "dist", "target", "generated"]),
): string[] {
  if (!existsSync(rootPath)) return [];
  const st = statSync(rootPath);
  if (st.isFile()) return exts.test(rootPath) ? [rootPath] : [];
  const out: string[] = [];
  for (const entry of readdirSync(rootPath).sort()) {
    if (skipDirs.has(entry)) continue;
    const full = join(rootPath, entry);
    const est = statSync(full);
    if (est.isDirectory()) out.push(...walkFiles(full, exts, skipDirs));
    else if (est.isFile() && exts.test(entry)) out.push(full);
  }
  return out;
}

function fromBase64(b64: string): Uint8Array {
  return new Uint8Array(Buffer.from(b64, "base64"));
}

async function verifySingleVector(vec: Record<string, any>, label: string): Promise<void> {
  const expectedError = typeof vec.expectedError === "string" ? vec.expectedError : null;
  const expectedStatus = typeof vec.expectedStatus === "string" ? vec.expectedStatus : null;

  try {
    let cardBytes: Uint8Array | null = null;
    if (typeof vec.qrText === "string") {
      cardBytes = cardBytesFromText(vec.qrText);
    } else if (typeof vec.linkText === "string") {
      cardBytes = cardBytesFromText(vec.linkText);
    } else if (typeof vec.cardHex === "string") {
      cardBytes = hexToBytes(vec.cardHex.replace(/\s+/g, ""));
    } else if (typeof vec.cardBase64 === "string") {
      cardBytes = fromBase64(vec.cardBase64);
    }

    if (cardBytes && typeof vec.cardHex === "string" && (vec.qrText || vec.linkText)) {
      const wantHex = vec.cardHex.replace(/\s+/g, "").toLowerCase();
      if (hex(cardBytes) !== wantHex) {
        throw new Error(`decoded card bytes mismatch: got ${hex(cardBytes)}, want ${wantHex}`);
      }
    }

    let codecInput: Uint8Array | null = null;
    let isFhir = false;
    let isRawCodec = vec.codec === "raw";

    if (cardBytes) {
      const parsed = parseEnvelope(cardBytes);
      if (typeof vec.expectedAuthKind === "string" && parsed.auth.kind !== vec.expectedAuthKind) {
        throw new Error(`auth.kind mismatch: got ${parsed.auth.kind}, want ${vec.expectedAuthKind}`);
      }
      if (typeof vec.expectedAlgId === "number") {
        if (parsed.auth.kind !== "inline-sig") {
          throw new Error(`expectedAlgId requires inline-sig envelope, got ${parsed.auth.kind}`);
        }
        if (parsed.auth.algId !== vec.expectedAlgId) {
          throw new Error(`algId mismatch: got ${parsed.auth.algId}, want ${vec.expectedAlgId}`);
        }
      }
      if (
        parsed.auth.kind === "inline-sig" &&
        (vec.jwks !== undefined || typeof vec.expectedVerifyStatus === "string")
      ) {
        const wantVerifyStatus = typeof vec.expectedVerifyStatus === "string" ? vec.expectedVerifyStatus : "ok";
        if (hex(parsed.auth.sigInput) !== vec.expectedSigningInputHex) {
          throw new Error("signature input mismatch");
        }
        const ver = await verifyCardInline(parsed, {
          jwks: vec.jwks,
          previewInnerBody: vec.previewInnerBodyHex ? hexToBytes(vec.previewInnerBodyHex) : undefined,
          wasmBytes: readFileSync(join(REPO_ROOT, "verify/ml-dsa-65.wasm")),
          forceWasm: true,
        });
        if (ver.status !== wantVerifyStatus) {
          throw new Error(
            `inline signature verify status mismatch: got ${ver.status} (${ver.reason ?? ""}), want ${wantVerifyStatus}`,
          );
        }
        if (wantVerifyStatus === "ok" && !ver.valid) {
          throw new Error("inline signature verification returned valid=false despite status=ok");
        }
      }
      if (typeof vec.expectedInnerBodyHex === "string") {
        const wantInner = vec.expectedInnerBodyHex.replace(/\s+/g, "").toLowerCase();
        if (hex(parsed.inner.rawBody) !== wantInner) {
          throw new Error(`innerBody mismatch: got ${hex(parsed.inner.rawBody)}, want ${wantInner}`);
        }
      }
      if (
        parsed.auth.kind === "hash-bucket" &&
        hex(sha256Sync(parsed.auth.digestInput)) !== vec.expectedDigestHex
      ) {
        throw new Error("hash-list digest mismatch");
      }
      isFhir = "id" in parsed.inner.codec && parsed.inner.codec.id === MERKLE_CODEC_ID;
      codecInput = parsed.inner.input;
      if (canDecodeWithoutWasm(parsed.inner.codec)) {
        isRawCodec = true;
      }
    }

    if (typeof vec.inputHex === "string") {
      codecInput = hexToBytes(vec.inputHex.replace(/\s+/g, ""));
    } else if (typeof vec.inputBase64 === "string") {
      codecInput = fromBase64(vec.inputBase64);
    }

    const wantsDecode =
      vec.expectedJson !== undefined ||
      vec.expectedBundle !== undefined ||
      vec.expectedShlink !== undefined ||
      vec.expectedEntries !== undefined ||
      expectedStatus !== null ||
      vec.decode === true;

    if (wantsDecode) {
      if (!codecInput || !(isRawCodec || isFhir)) throw new Error("missing or unsupported codec input");
      if (vec.baseSha256 && vec.baseSha256 !== (await getLocalMerkleRuntime()).a0BaselineHash) {
        throw new Error("released Base digest mismatch");
      }
      const run = isFhir ? await decodeLocalMerkle(codecInput) : decodeRawBytes(codecInput);
      if (vec.expectedJson !== undefined) {
        if (
          !("text" in run) ||
          typeof run.text !== "string" ||
          diffLex(parseLex(vec.expectedJson), parseLex(run.text)).length
        ) {
          throw new Error("decoded JSON differs, including number spelling");
        }
      }
      if (vec.trace) {
        const input =
          vec.expectedJson ?? JSON.stringify({ bundle: vec.expectedBundle, shlink: vec.expectedShlink });
        const encoded = await encodeLocalMerkle(input);
        if (hex(encoded.bytes) !== hex(codecInput)) throw new Error("released encoder wire mismatch");
      }
      if (vec.expectedBundle !== undefined) {
        if (canonicalJson(run.bundle) !== canonicalJson(vec.expectedBundle)) {
          throw new Error("decoded bundle does not match expectedBundle");
        }
      }
      if (vec.expectedShlink !== undefined) {
        if (canonicalJson(run.shlink) !== canonicalJson(vec.expectedShlink)) {
          throw new Error("decoded shlink does not match expectedShlink");
        }
      }
      if (typeof vec.expectedEntries === "number") {
        const got = Array.isArray(run.bundle?.entry) ? run.bundle.entry.length : 0;
        if (got !== vec.expectedEntries) {
          throw new Error(`expected ${vec.expectedEntries} entries, got ${got}`);
        }
      }
    }
  } catch (e) {
    if (expectedStatus && e instanceof CodecError && e.status === expectedStatus) {
      return;
    }
    if (expectedError && new RegExp(expectedError, "i").test((e as Error).message)) {
      return;
    }
    throw new Error(`${label}: ${(e as Error).message}`);
  }
  // Keep these outside the catch. A diagnostic containing the expected
  // pattern must never stand in for an actual refusal.
  if (expectedError) throw new Error(`${label}: expected /${expectedError}/, but vector succeeded`);
  if (expectedStatus && expectedStatus !== "OK") {
    throw new Error(`${label}: expected ${expectedStatus}, but vector succeeded`);
  }
}

async function checkSpecVectors(root: string): Promise<{ fileCount: number; vectorCount: number; errors: string[] }> {
  const vectorFiles: string[] = [];
  const specVecDir = join(root, "spec", "vectors");
  if (existsSync(specVecDir)) {
    vectorFiles.push(...walkFiles(specVecDir, /\.json$/));
  }

  const errors: string[] = [];
  let vectorCount = 0;

  for (const file of vectorFiles) {
    const rel = relative(root, file);
    let parsed: any;
    try {
      parsed = JSON.parse(readFileSync(file, "utf8"));
    } catch (e) {
      errors.push(`${rel}: invalid JSON (${(e as Error).message})`);
      continue;
    }
    const items: Record<string, any>[] = Array.isArray(parsed)
      ? parsed
      : Array.isArray(parsed?.vectors)
        ? parsed.vectors
        : [parsed];
    for (let i = 0; i < items.length; i++) {
      vectorCount++;
      const vec = items[i]!;
      const label = items.length === 1 ? rel : `${rel}[${vec.name ?? i}]`;
      try {
        await verifySingleVector(vec, label);
      } catch (e) {
        errors.push((e as Error).message);
      }
    }
  }

  // The full Python signature replay uses an optional cryptography dependency.
  // Here the JS/WASM checks above authenticate every signed fixture.
  for (const [file, ...flags] of [["check_vectors.py"], ["test_reader.py", "--without-crypto"]] as const) {
    const pyScript = join(root, "spec", "fhir-codec", file);
    const proc = Bun.spawnSync(["python3", "-B", pyScript, ...flags], {
      cwd: root,
      stdout: "pipe",
      stderr: "pipe",
    });
    if (proc.exitCode !== 0) {
      errors.push(
        `spec/fhir-codec/${file} failed (exit ${proc.exitCode}): ${proc.stderr.toString().trim() || proc.stdout.toString().trim()}`,
      );
    }
  }

  return { fileCount: vectorFiles.length, vectorCount, errors };
}

const SMOKE_SHLINK = {
  url: "https://shl.example/test",
  key: "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA",
  flag: "U",
} as const;

function canonicalJson(val: unknown): string {
  if (val === null || typeof val !== "object") return JSON.stringify(val);
  if (Array.isArray(val)) return `[${val.map(canonicalJson).join(",")}]`;
  const entries = Object.entries(val as Record<string, unknown>).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonicalJson(v)}`).join(",")}}`;
}

async function checkLiveSmoke(
  root: string,
  decoderPath: string,
  encoderPath: string,
  a0Baseline: string,
): Promise<{ checked: string[]; errors: string[] }> {
  const checked: string[] = [];
  const errors: string[] = [];

  // 1. Built-in raw (id: 1) shlink round-trip
  try {
    const enc = encodeRawBytes(JSON.stringify({ shlink: SMOKE_SHLINK }));
    const decoded = decodeRawBytes(enc.bytes, { readInfo: false });
    if (!decoded.shlink || decoded.shlink.url !== SMOKE_SHLINK.url) {
      errors.push("raw: built-in raw shlink smoke check failed");
    } else {
      checked.push("raw(shlink)");
    }
  } catch (e) {
    errors.push(`raw: smoke check threw: ${(e as Error).message}`);
  }

  // 2. Unified shc2-merkle live WASM encode -> decode lossless round-trip
  if (existsSync(decoderPath) && existsSync(encoderPath)) {
    try {
      const encoder = await getMerkleEncoder({
        wasmBytes: new Uint8Array(readFileSync(encoderPath)),
      });
      const decoder = await getMerkleDecoder({
        wasmBytes: new Uint8Array(readFileSync(decoderPath)),
      });
      const objectsDir = join(root, "web", "generated", "packs", "objects");
      if (existsSync(objectsDir) && a0Baseline) {
        const a0Path = join(objectsDir, `${a0Baseline}.bin`);
        if (existsSync(a0Path)) {
          const a0Bytes = new Uint8Array(readFileSync(a0Path));
          encoder.putObject(a0Bytes);
          decoder.putObject(a0Bytes);
          encoder.setA0Baseline(a0Baseline);
          decoder.setA0Baseline(a0Baseline);
          const manifestInfo = await encoder.inspectManifest(a0Bytes);
          for (const h of [
            manifestInfo.schema,
            manifestInfo.dict,
            manifestInfo.text_model,
            ...manifestInfo.vocab,
            ...manifestInfo.prior,
            ...manifestInfo.table,
            ...manifestInfo.view,
          ]) {
            if (!h) continue;
            const objPath = join(objectsDir, `${h}.bin`);
            if (existsSync(objPath)) {
              const b = new Uint8Array(readFileSync(objPath));
              encoder.putObject(b);
              decoder.putObject(b);
            }
          }
        }
      }
      const sampleBundle = {
        resourceType: "Bundle",
        type: "collection",
        entry: [
          {
            fullUrl: "resource:0",
            resource: {
              resourceType: "Patient",
              id: "0",
              name: [{ family: "Smoke", given: ["Test"] }],
              birthDate: "1990-01-01",
            },
          },
        ],
      };
      const encoded = encoder.encodeCard(sampleBundle);
      const decoded = decoder.decodeCard(encoded.bytes);
      if (canonicalJson(decoded.doc) !== canonicalJson(sampleBundle)) {
        errors.push("shc2-merkle: live encode/decode round-trip mismatch");
      } else {
        checked.push("shc2-merkle(encode->decode)");
      }
    } catch (e) {
      errors.push(`shc2-merkle: live smoke check threw: ${(e as Error).message}`);
    }
  }

  return { checked, errors };
}

interface MissingDisplayHit {
  path: string;
  system: string;
  code: string;
}

function findMissingCodingDisplays(node: unknown, path: string, out: MissingDisplayHit[]): void {
  if (!node || typeof node !== "object") return;
  if (Array.isArray(node)) {
    for (let i = 0; i < node.length; i++) {
      findMissingCodingDisplays(node[i], `${path}[${i}]`, out);
    }
    return;
  }
  for (const [k, v] of Object.entries(node as Record<string, unknown>)) {
    if (k === "coding" && Array.isArray(v)) {
      for (let i = 0; i < v.length; i++) {
        const c = v[i] as Record<string, unknown> | null;
        if (c && typeof c === "object" && typeof c.code === "string") {
          if (typeof c.display !== "string" || c.display.trim().length === 0) {
            out.push({
              path: `${path}.coding[${i}]`,
              system: typeof c.system === "string" ? c.system : "(none)",
              code: c.code,
            });
          }
        }
      }
    } else if (k === "valueCoding" && v && typeof v === "object" && !Array.isArray(v)) {
      const c = v as Record<string, unknown>;
      if (typeof c.code === "string" && (typeof c.display !== "string" || c.display.trim().length === 0)) {
        out.push({
          path: `${path}.valueCoding`,
          system: typeof c.system === "string" ? c.system : "(none)",
          code: c.code,
        });
      }
    } else {
      findMissingCodingDisplays(v, `${path}.${k}`, out);
    }
  }
}

function checkDomainCodingDisplays(root: string): {
  checkedCodecs: number;
  checkedExamples: number;
  errors: string[];
} {
  const errors: string[] = [];
  let checkedCodecs = 0;
  let checkedExamples = 0;

  for (const name of ALL_CODECS) {
    const profilesPath = join(root, "codecs", name, "profiles", "profiles.json");
    if (!existsSync(profilesPath)) continue;

    checkedCodecs++;
    const exDir = join(root, "codecs", name, "examples");
    const codecMisses: MissingDisplayHit[] = [];

    if (existsSync(exDir)) {
      for (const file of readdirSync(exDir).filter((f: string) => f.endsWith(".json")).sort()) {
        const parsed = JSON.parse(readFileSync(join(exDir, file), "utf8"));
        if (!parsed || typeof parsed !== "object" || Array.isArray(parsed) || !parsed.bundle) {
          continue;
        }
        checkedExamples++;
        findMissingCodingDisplays(parsed.bundle, `${file}.bundle`, codecMisses);
      }
    }

    if (codecMisses.length > 0) {
      const sample = codecMisses
        .slice(0, 3)
        .map((m) => `${m.path} (${m.system}|${m.code})`)
        .join(", ");
      errors.push(`${name}: ${codecMisses.length} example Coding(s) missing display (e.g. ${sample})`);
    }
  }

  return { checkedCodecs, checkedExamples, errors };
}

async function main() {
  const args = new Set(Bun.argv.slice(2));
  const strictDocs = args.has("--strict-docs");
  const skipLegacyDocs = args.has("--skip-legacy-docs");
  const t0 = performance.now();
  const failures: string[] = [];

  // -------------------------------------------------------------------------
  // 1. Registry pins, unified Merkle v1 WASMs, and 10 domain manifests
  // -------------------------------------------------------------------------
  const registryFile = loadRegistryFile(REPO_ROOT);
  const registry = registryFile.codecs;

  const hasRaw = registry.some((r) => r.name === "raw" && r.id === 1 && r.builtin === true);
  const merkleEntry = registry.find((r) => r.name === "fhir" && r.id === 2 && !r.builtin);
  if (registry.length !== 2 || !hasRaw || !merkleEntry) {
    failures.push(
      `registry.json: expected 2 registered codecs (raw:1 builtin, fhir:2), found ${registry.length} (${registry.map((r) => `${r.name}:${r.id}`).join(", ")})`,
    );
  }

  const decoderRel = merkleEntry?.module ?? "web/generated/wasm/shc2-merkle-decode.wasm";
  const decoderAbs = join(REPO_ROOT, decoderRel);
  const encoderRel = registryFile.merkle?.encoderModule ?? "web/generated/wasm/shc2-merkle-encode.wasm";
  const encoderAbs = join(REPO_ROOT, encoderRel);

  if (!existsSync(decoderAbs)) {
    failures.push(`registry.json: missing Merkle decoder WASM ${decoderRel} (run \`bash tools/build-wasm.sh\`)`);
  } else {
    const decBytes = new Uint8Array(readFileSync(decoderAbs));
    if (merkleEntry?.sha256) {
      try {
        await verifyModuleSha256(decBytes, merkleEntry.sha256, "registry.json codec 2 (shc2-merkle)");
      } catch (e) {
        failures.push((e as Error).message);
      }
    }
    if (registryFile.merkle?.decoderSha256 && registryFile.merkle.decoderSha256 !== merkleEntry?.sha256) {
      failures.push("registry.json: merkle.decoderSha256 does not match codecs[shc2-merkle].sha256");
    }
    for (const v of auditMerkleWasmBinary(decBytes, "decode")) {
      failures.push(`shc2-merkle-decode.wasm: audit failed: ${v}`);
    }
  }

  if (!existsSync(encoderAbs)) {
    failures.push(`registry.json: missing Merkle encoder WASM ${encoderRel} (run \`bash tools/build-wasm.sh\`)`);
  } else {
    const encBytes = new Uint8Array(readFileSync(encoderAbs));
    if (registryFile.merkle?.encoderSha256) {
      try {
        await verifyModuleSha256(encBytes, registryFile.merkle.encoderSha256, "registry.json merkle.encoderSha256");
      } catch (e) {
        failures.push((e as Error).message);
      }
    }
    for (const v of auditMerkleWasmBinary(encBytes, "encode")) {
      failures.push(`shc2-merkle-encode.wasm: audit failed: ${v}`);
    }
  }

  const merkleManifests = registryFile.merkle?.manifests ?? [];
  if (merkleManifests.length !== 10) {
    failures.push(`registry.json: expected 10 Merkle v1 domain manifests, found ${merkleManifests.length}`);
  }

  // Cross-check generated packs/manifests.json when present on disk
  const genManifestsPath = join(REPO_ROOT, "web", "generated", "packs", "manifests.json");
  if (existsSync(genManifestsPath)) {
    const genMan = JSON.parse(readFileSync(genManifestsPath, "utf8")) as {
      manifests: Record<string, string>;
    };
    if (
      registryFile.merkle?.a0Baseline &&
      genMan.manifests.a0_baseline &&
      registryFile.merkle.a0Baseline !== genMan.manifests.a0_baseline
    ) {
      failures.push(
        `registry.json: merkle.a0Baseline (${registryFile.merkle.a0Baseline}) != web/generated/packs/manifests.json (${genMan.manifests.a0_baseline})`,
      );
    }
    for (const entry of merkleManifests) {
      const expectedHash = genMan.manifests[entry.key];
      if (!expectedHash) {
        failures.push(`web/generated/packs/manifests.json missing key "${entry.key}"`);
      } else if (expectedHash !== entry.sha256) {
        failures.push(
          `registry.json vs manifests.json hash mismatch for "${entry.key}": ${entry.sha256} !== ${expectedHash}`,
        );
      }
    }
  }

  // -------------------------------------------------------------------------
  // 2. Normative spec/fhir-codec/ files, links, and measurements/proposal-bench/current-samples.json
  // -------------------------------------------------------------------------
  for (const rel of [
    "spec/fhir-codec/SPEC.md",
    "spec/fhir-codec/EXTENDING.md",
    "spec/fhir-codec/VECTORS.md",
    "spec/fhir-codec/check_vectors.py",
    "measurements/proposal-bench/current-samples.json",
  ]) {
    if (!existsSync(join(REPO_ROOT, rel))) {
      failures.push(`missing required FHIR Codec artifact: ${rel}`);
    }
  }

  for (const [docRel, requiredLinks] of [
    ["README.md", ["spec/fhir-codec/SPEC.md", "spec/fhir-codec/EXTENDING.md", "spec/fhir-codec/VECTORS.md"]],
    ["spec/overview.md", ["fhir-codec/SPEC.md", "fhir-codec/EXTENDING.md", "fhir-codec/VECTORS.md"]],
  ] as const) {
    const txt = readFileSync(join(REPO_ROOT, docRel), "utf8");
    for (const link of requiredLinks) {
      if (!txt.includes(link)) {
        failures.push(`${docRel}: missing link to ${link}`);
      }
    }
  }

  // -------------------------------------------------------------------------
  // 3. Generated markdown markers & measurements/proposal-bench/current-samples.json invariants
  // -------------------------------------------------------------------------
  const genCheck = await runGenDocs("check", REPO_ROOT);
  for (const diff of genCheck.diffs) {
    failures.push(`gen-docs: ${diff}`);
  }

  const mm = genCheck.merkleMeasurements;
  if (mm.domains.length !== 10 || mm.bundlesVerified !== 69)
    failures.push("Expected all 69 benchmark cases across 10 Packs and Base");
  if (mm.metadata.decoder !== registryFile.merkle?.decoderSha256 ||
      mm.metadata.encoder !== registryFile.merkle?.encoderSha256 ||
      mm.metadata.manifests.a0_baseline !== registryFile.merkle?.a0Baseline)
    failures.push("Current measurements use a different encoder, decoder or Base");
  const regByKey = new Map(merkleManifests.map((m) => [m.key, m]));
  for (const d of mm.domains) {
    const rm = regByKey.get(d.manifestKey);
    if (!rm) {
      failures.push(`registry.json: missing merkle manifest entry for "${d.manifestKey}"`);
    } else if (rm.sha256 !== d.manifestHash) {
      failures.push(
        `registry.json vs measurements/proposal-bench/current-samples.json hash mismatch for "${d.manifestKey}": ${rm.sha256} !== ${d.manifestHash}`,
      );
    }
  }

  // -------------------------------------------------------------------------
  // 4. Retired-terms gate (checkSpecRetiredTerms)
  // -------------------------------------------------------------------------
  const codeTargets: string[] = [
    ...walkFiles(join(REPO_ROOT, "src"), /\.ts$/),
    ...walkFiles(join(REPO_ROOT, "verify"), /\.ts$/),
    ...walkFiles(join(REPO_ROOT, "web"), /\.tsx?$/).filter((f) => {
      const rel = relative(REPO_ROOT, f);
      return rel !== "web/site/shared/terms.ts" && !/\.test\.tsx?$/.test(rel);
    }),
    join(REPO_ROOT, "registry.json"),
  ];

  const hasSpecDir = existsSync(join(REPO_ROOT, "spec"));
  const hasDocsDir = existsSync(join(REPO_ROOT, "docs"));
  const docTargets: string[] = [join(REPO_ROOT, "README.md")];
  if (hasSpecDir) docTargets.push(...walkFiles(join(REPO_ROOT, "spec"), /\.md$/));
  if (hasDocsDir) docTargets.push(...walkFiles(join(REPO_ROOT, "docs"), /\.md$/));

  let skippedLegacyCodecDocs = 0;
  for (const name of ALL_CODECS) {
    for (const doc of ["README.md", "FORMAT.md"]) {
      const p = join(REPO_ROOT, "codecs", name, doc);
      if (!existsSync(p)) continue;
      const text = readFileSync(p, "utf8");
      const hasGenMarker = /<!--\s*gen:[a-z0-9:_-]+\s*-->/.test(text);
      const shouldScan = strictDocs || (!skipLegacyDocs && (hasSpecDir || hasGenMarker));
      if (shouldScan) {
        docTargets.push(p);
      } else {
        skippedLegacyCodecDocs++;
      }
    }
  }

  const allTermFiles = [...codeTargets, ...docTargets];
  for (const file of allTermFiles) {
    const text = readFileSync(file, "utf8");
    const hits = checkSpecRetiredTerms(text);
    for (const h of hits) {
      failures.push(
        `retired term in ${relative(REPO_ROOT, file)}:${h.line}: ${JSON.stringify(h.match)} -> use ${h.use} (context: "${h.context}")`,
      );
    }
  }

  // -------------------------------------------------------------------------
  // 5. Test vectors (spec/vectors/*.json + spec/fhir-codec/check_vectors.py)
  // -------------------------------------------------------------------------
  const vecRes = await checkSpecVectors(REPO_ROOT);
  for (const err of vecRes.errors) {
    failures.push(`vector: ${err}`);
  }

  // -------------------------------------------------------------------------
  // 6. Live smoke check (built-in raw + unified shc2-merkle WASM round-trip)
  // -------------------------------------------------------------------------
  const smoke = await checkLiveSmoke(
    REPO_ROOT,
    decoderAbs,
    encoderAbs,
    registryFile.merkle?.a0Baseline ?? "",
  );
  for (const err of smoke.errors) {
    failures.push(`smoke: ${err}`);
  }

  // -------------------------------------------------------------------------
  // 7. Coding.display gate (all Pack examples)
  // -------------------------------------------------------------------------
  const displayCheck = checkDomainCodingDisplays(REPO_ROOT);
  for (const err of displayCheck.errors) {
    failures.push(`coding-display: ${err}`);
  }

  const elapsed = ((performance.now() - t0) / 1000).toFixed(2);
  if (failures.length > 0) {
    console.error(`docs:check FAILED (${failures.length} issue(s)) in ${elapsed}s:`);
    for (const f of failures) console.error(`  - ${f}`);
    process.exit(1);
  }

  console.log(`docs:check OK [${elapsed}s]:`);
  console.log(
    `  - registry.json: ${registry.length} pinned registered codecs (${registry.map((r) => `${r.name}:${r.id}`).join(", ")}) + ${merkleManifests.length} Merkle v1 domain manifests verified`,
  );
  console.log(
    `  - ${mm.domains.length} Packs and Base, ${mm.bundlesVerified} bundles, decode+encode WASMs audited`,
  );
  console.log(`  - markdown markers: ${genCheck.markersChecked} marker block(s) verified`);
  console.log(
    `  - retired terms: 0 hits across ${allTermFiles.length} file(s)` +
      (skippedLegacyCodecDocs > 0 ? ` (${skippedLegacyCodecDocs} skipped)` : ""),
  );
  console.log(
    `  - test vectors: ${vecRes.vectorCount} spec vector(s) across ${vecRes.fileCount} JSON file(s) + two Python checks verified`,
  );
  console.log(`  - live smoke: ${smoke.checked.join(", ")} verified`);
  console.log(
    `  - coding displays: 0 missing across ${displayCheck.checkedCodecs} Pack(s) (${displayCheck.checkedExamples} example(s))`,
  );
}

if (import.meta.main) {
  await main();
}
