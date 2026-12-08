#!/usr/bin/env bun
// tools/docs-check.ts — Documentation, manifest, measurement, retired-terms, and test-vector gate.
//
// Usage:
//   bun run docs:check
//   bun tools/docs-check.ts [--strict-docs] [--skip-legacy-docs]
//
// Enforces:
//   1. registry.json pins: every entry has a valid 64-hex sha256 matching both the .wasm file
//      on disk and codecs/<name>/codec.json.
//   2. All 16 codecs have up-to-date codecs/<name>/codec.json, pass auditWasm with 0 violations,
//      export valid shc_info(), and domain codecs with profiles/profiles.json declare non-empty
//      shc_info().profileHints including their closedBundleProfile.
//   3. measurements/codecs.json is up to date (ignoring non-deterministic decodeMs jitter).
//   4. Every <!-- gen:... -->...<!-- /gen --> block in README.md, spec/*.md, docs/*.md, and
//      codecs/*/{README,FORMAT,MAPPING}.md matches disk byte-for-byte.
//   5. Retired-terms check (checkSpecRetiredTerms) passes with 0 hits across src/, verify/,
//      web/, registry.json, spec/ & docs/ (when present),
//      and migrated/all codecs/*/{README,FORMAT,MAPPING}.md.
//   6. Every *.json test vector in spec/vectors/ and codecs/*/vectors/ decodes and verifies
//      against the real implementation and WASM codecs.
//   7. Automated AST enum, escape-hatch & `shlink` lint gate (tools/enum-lint.ts) passes with
//      0 violations across all codecs' model.d.ts files.
//   8. Live WASM `shlink` smoke check passes for every codec exporting `shc_encode`.
//   9. Derived JSON Schema 2020-12 freshness gate (tools/gen-schema.ts): all 16 codecs'
//      codecs/<name>/model.schema.json files match disk byte-for-byte with zero drift.
//  10. Built-in Coding.display hydration gate: every domain codec's examples/*.json and live
//      WASM decode output have 0 clinical Coding objects missing a non-empty `display`.
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { verifyCardInline } from "../src/auth.ts";
import { parseEnvelope } from "../src/card.ts";
import {
  callCodecExport,
  canDecodeWithoutWasm,
  CodecError,
  decodeRawBytes,
  encodeRawBytes,
  hex,
  hexToBytes,
  readCodecInfo,
  runCodec,
} from "../src/host.ts";
import { verifyModuleSha256 } from "../src/registry.ts";
import { cardBytesFromText } from "../src/transport.ts";
import { auditWasm } from "../src/wasm-audit.ts";
import { checkSpecRetiredTerms } from "../web/site/shared/terms.ts";
import { lintCodecEnums } from "./enum-lint.ts";
import { runGenSchemas } from "./gen-schema.ts";
import {
  ALL_CODECS,
  REPO_ROOT,
  type CodecManifest,
  type CodecName,
} from "./codec-catalog.ts";
import { loadRegistryEntries, runGenDocs } from "./gen-docs.ts";

function walkFiles(rootPath: string, exts: RegExp, skipDirs = new Set(["node_modules", "dist", "target", "generated"])): string[] {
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

async function verifySingleVector(
  vec: Record<string, any>,
  label: string,
  codecWasmByName: Map<string, Uint8Array>,
  codecWasmById: Map<number, Uint8Array>,
  codecWasmByHash: Map<string, Uint8Array>,
): Promise<void> {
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
    let wasm: Uint8Array | undefined;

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
      if (parsed.auth.kind === "inline-sig" && (vec.jwks !== undefined || typeof vec.expectedVerifyStatus === "string")) {
        const wantVerifyStatus = typeof vec.expectedVerifyStatus === "string" ? vec.expectedVerifyStatus : "ok";
        const ver = await verifyCardInline(parsed, { jwks: vec.jwks });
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
      codecInput = parsed.inner.input;
      if (canDecodeWithoutWasm(parsed.inner.codec)) {
        // Built-in id: 1 (`raw`) decodes without WASM
      } else if ("id" in parsed.inner.codec) {
        wasm = codecWasmById.get(parsed.inner.codec.id);
      } else {
        wasm = codecWasmByHash.get(hex(parsed.inner.codec.sha256));
      }
    }

    if (typeof vec.inputHex === "string") {
      codecInput = hexToBytes(vec.inputHex.replace(/\s+/g, ""));
    } else if (typeof vec.inputBase64 === "string") {
      codecInput = fromBase64(vec.inputBase64);
    }

    const isRawCodec =
      vec.codec === "raw" ||
      (cardBytes !== null && canDecodeWithoutWasm(parseEnvelope(cardBytes).inner.codec));

    if (typeof vec.codec === "string" && vec.codec !== "raw") {
      wasm = codecWasmByName.get(vec.codec);
      if (!wasm) throw new Error(`unknown codec "${vec.codec}"`);
    }

    const wantsDecode =
      vec.expectedBundle !== undefined ||
      vec.expectedShlink !== undefined ||
      vec.expectedEntries !== undefined ||
      expectedStatus !== null ||
      vec.decode === true;

    if (wantsDecode && codecInput !== null && !isRawCodec && wasm === undefined && !expectedError) {
      throw new Error("cannot decode vector: no codec WASM matched card codec reference");
    }

    const shouldDecode = codecInput !== null && (isRawCodec || wasm !== undefined) && wantsDecode;

    if (shouldDecode && codecInput && (isRawCodec || wasm)) {
      const run = isRawCodec ? decodeRawBytes(codecInput) : await runCodec(wasm!, codecInput);
      if (expectedStatus && expectedStatus !== "OK") {
        throw new Error(`expected CodecError(${expectedStatus}), but decode succeeded`);
      }
      if (vec.expectedBundle !== undefined) {
        if (JSON.stringify(run.bundle) !== JSON.stringify(vec.expectedBundle)) {
          throw new Error("decoded bundle does not match expectedBundle");
        }
      }
      if (vec.expectedShlink !== undefined) {
        if (JSON.stringify(run.shlink) !== JSON.stringify(vec.expectedShlink)) {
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

    if (expectedError) {
      throw new Error(`expected error matching /${expectedError}/, but vector succeeded`);
    }
    if (expectedStatus && expectedStatus !== "OK") {
      throw new Error(`expected status ${expectedStatus}, but vector succeeded`);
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
}

async function checkVectors(
  root: string,
  manifests: Map<CodecName, CodecManifest>,
): Promise<{ fileCount: number; vectorCount: number; errors: string[] }> {
  const vectorFiles: string[] = [];
  const specVecDir = join(root, "spec", "vectors");
  if (existsSync(specVecDir)) {
    vectorFiles.push(...walkFiles(specVecDir, /\.json$/));
  }
  for (const name of ALL_CODECS) {
    const codecVecDir = join(root, "codecs", name, "vectors");
    if (existsSync(codecVecDir)) {
      vectorFiles.push(...walkFiles(codecVecDir, /\.json$/));
    }
  }

  const codecWasmByName = new Map<string, Uint8Array>();
  const codecWasmById = new Map<number, Uint8Array>();
  const codecWasmByHash = new Map<string, Uint8Array>();
  for (const [name, m] of manifests) {
    if (m.builtin || !m.module) continue;
    const bytes = new Uint8Array(readFileSync(join(root, m.module)));
    codecWasmByName.set(name, bytes);
    codecWasmByHash.set(m.sha256, bytes);
    if (m.id !== null) codecWasmById.set(m.id, bytes);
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
        await verifySingleVector(vec, label, codecWasmByName, codecWasmById, codecWasmByHash);
      } catch (e) {
        errors.push((e as Error).message);
      }
    }
  }

  return { fileCount: vectorFiles.length, vectorCount, errors };
}

const SMOKE_SHLINK = {
  url: "https://shl.example/test",
  key: "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA",
  flag: "U",
} as const;

function loadFirstClinicalExample(root: string, codecName: string): Record<string, unknown> | null {
  const exDir = join(root, "codecs", codecName, "examples");
  if (!existsSync(exDir)) return null;
  for (const file of readdirSync(exDir).filter((f: string) => f.endsWith(".json")).sort()) {
    try {
      const parsed = JSON.parse(readFileSync(join(exDir, file), "utf8"));
      if (
        parsed &&
        typeof parsed === "object" &&
        !Array.isArray(parsed) &&
        parsed.resourceType !== "Bundle"
      ) {
        const keys = Object.keys(parsed);
        if (keys.length === 1 && keys[0] === "shlink") continue;
        return parsed as Record<string, unknown>;
      }
    } catch {
      // ignore non-model JSON files
    }
  }
  return null;
}

async function checkShlinkSmoke(
  root: string,
  manifests: Map<CodecName, CodecManifest>,
): Promise<{ checkedCount: number; errors: string[] }> {
  const shlinkOnlyJson = JSON.stringify({ shlink: SMOKE_SHLINK });
  const errors: string[] = [];
  let checkedCount = 0;

  for (const name of ALL_CODECS) {
    const manifest = manifests.get(name);
    if (!manifest || !manifest.hasEncode) continue;
    if (manifest.builtin) {
      checkedCount++;
      const enc = encodeRawBytes(shlinkOnlyJson);
      const decoded = decodeRawBytes(enc.bytes, { readInfo: false });
      if (!decoded.shlink || decoded.shlink.url !== SMOKE_SHLINK.url) {
        errors.push(`${name}: built-in raw shlink smoke check failed`);
      }
      continue;
    }
    const wasmPath = join(root, manifest.module);
    if (!existsSync(wasmPath)) continue;

    checkedCount++;
    const wasm = new Uint8Array(readFileSync(wasmPath));

    try {
      const mod = await WebAssembly.compile(wasm);
      // 1. Try shlink-only first (`{ shlink }`)
      let enc = await callCodecExport(mod, "shc_encode", shlinkOnlyJson);
      let mode = "shlink-only";

      // 2. If clinical fields are required alongside shlink, test clinical example + `shlink`
      if (enc.status !== 0) {
        const sample = loadFirstClinicalExample(root, name);
        if (!sample) {
          errors.push(
            `${name}: shlink smoke encode failed (${enc.status}: ${enc.text}) and no clinical example JSON found`,
          );
          continue;
        }
        mode = "clinical+shlink";
        enc = await callCodecExport(mod, "shc_encode", JSON.stringify({ ...sample, shlink: SMOKE_SHLINK }));
      }

      if (enc.status !== 0) {
        errors.push(`${name}: shlink smoke encode (${mode}) failed (${enc.status}): ${enc.text}`);
        continue;
      }

      const decoded = await runCodec(mod, enc.bytes, { skipAudit: true, readInfo: false });
      if (!decoded.shlink || decoded.shlink.url !== SMOKE_SHLINK.url) {
        errors.push(
          `${name}: shlink smoke decode (${mode}) expected shlink.url === ${JSON.stringify(SMOKE_SHLINK.url)}, got ${JSON.stringify(decoded.shlink?.url)}`,
        );
      }
    } catch (e) {
      errors.push(`${name}: shlink smoke check threw: ${(e as Error).message}`);
    }
  }

  return { checkedCount, errors };
}

interface MissingDisplayHit {
  path: string;
  system: string;
  code: string;
}

function findMissingCodingDisplays(
  node: unknown,
  path: string,
  out: MissingDisplayHit[],
): void {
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

async function checkDomainCodingDisplays(
  root: string,
  manifests: Map<CodecName, CodecManifest>,
): Promise<{ checkedCodecs: number; checkedExamples: number; errors: string[] }> {
  const errors: string[] = [];
  let checkedCodecs = 0;
  let checkedExamples = 0;

  for (const name of ALL_CODECS) {
    const profilesPath = join(root, "codecs", name, "profiles", "profiles.json");
    if (!existsSync(profilesPath)) continue;
    const manifest = manifests.get(name);
    if (!manifest || manifest.builtin || !manifest.module) continue;

    checkedCodecs++;
    const exDir = join(root, "codecs", name, "examples");
    const codecMisses: MissingDisplayHit[] = [];

    let firstClinicalExample: Record<string, unknown> | null = null;
    if (existsSync(exDir)) {
      for (const file of readdirSync(exDir).filter((f: string) => f.endsWith(".json")).sort()) {
        const parsed = JSON.parse(readFileSync(join(exDir, file), "utf8"));
        // Only scan FHIR Bundle examples (skip non-Bundle shorthand files like cycle-log's *.model.json,
        // whose live decoded FHIR Bundles are checked below via vectors + live WASM round-trip).
        if (!parsed || typeof parsed !== "object" || Array.isArray(parsed) || !parsed.bundle) {
          continue;
        }
        checkedExamples++;
        findMissingCodingDisplays(parsed.bundle, `${file}.bundle`, codecMisses);
        if (!firstClinicalExample) {
          firstClinicalExample = parsed as Record<string, unknown>;
        }
      }
    }

    // Also scan positive vector expectedBundles (covers codecs like cycle-log whose examples/ store *.model.json)
    const vecDir = join(root, "codecs", name, "vectors");
    if (existsSync(vecDir)) {
      for (const file of readdirSync(vecDir).filter((f: string) => f.endsWith(".json")).sort()) {
        const parsed = JSON.parse(readFileSync(join(vecDir, file), "utf8"));
        const items: Record<string, unknown>[] = Array.isArray(parsed)
          ? parsed
          : Array.isArray(parsed?.vectors)
            ? parsed.vectors
            : [parsed];
        for (const vec of items) {
          if (vec && typeof vec === "object" && vec.expectedBundle) {
            checkedExamples++;
            findMissingCodingDisplays(vec.expectedBundle, `vectors/${file}.expectedBundle`, codecMisses);
            if (!firstClinicalExample) {
              firstClinicalExample = { bundle: vec.expectedBundle };
            }
          }
        }
      }
    }

    if (codecMisses.length > 0) {
      const sample = codecMisses
        .slice(0, 3)
        .map((m) => `${m.path} (${m.system}|${m.code})`)
        .join(", ");
      errors.push(`${name}: ${codecMisses.length} example Coding(s) missing display (e.g. ${sample})`);
    }

    // Live WASM round-trip check on first clinical example so decoder hydration cannot drift from examples
    if (firstClinicalExample && manifest.hasEncode) {
      const wasmPath = join(root, manifest.module);
      if (existsSync(wasmPath)) {
        try {
          const mod = await WebAssembly.compile(new Uint8Array(readFileSync(wasmPath)));
          const enc = await callCodecExport(mod, "shc_encode", JSON.stringify(firstClinicalExample));
          if (enc.status !== 0) {
            errors.push(`${name}: live display-hydration encode failed (${enc.status}): ${enc.text}`);
          } else {
            const decoded = await runCodec(mod, enc.bytes, { skipAudit: true, readInfo: false });
            const decodedMisses: MissingDisplayHit[] = [];
            findMissingCodingDisplays(decoded.bundle, "decoded.bundle", decodedMisses);
            if (decodedMisses.length > 0) {
              const sample = decodedMisses
                .slice(0, 3)
                .map((m) => `${m.path} (${m.system}|${m.code})`)
                .join(", ");
              errors.push(
                `${name}: ${decodedMisses.length} live-decoded Coding(s) missing display (e.g. ${sample})`,
              );
            }
          }
        } catch (e) {
          errors.push(`${name}: live display-hydration check threw: ${(e as Error).message}`);
        }
      }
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
  // 1 & 2. Registry pins, static WASM audit, shc_info(), and codec.json parity
  // -------------------------------------------------------------------------
  const registry = loadRegistryEntries(REPO_ROOT);
  const regByName = new Map(registry.map((r) => [r.name, r]));

  const hasRaw = registry.some((r) => r.name === "raw" && r.id === 1 && r.builtin === true);
  const hasFhirGeneric = registry.some((r) => r.name === "fhir-generic" && r.id === 2);
  if (registry.length !== 2 || !hasRaw || !hasFhirGeneric) {
    failures.push(
      `registry.json: expected 2 registered baseline codecs (raw:1 builtin, fhir-generic:2), found ${registry.length} (${registry.map((r) => `${r.name}:${r.id}`).join(", ")})`,
    );
  }

  let hashAddressedCount = 0;

  for (const entry of registry) {
    if (!entry.builtin) {
      const wasmPath = join(REPO_ROOT, entry.module!);
      if (!existsSync(wasmPath)) {
        failures.push(`registry.json: codec ${entry.id} (${entry.name}) module not found: ${entry.module}`);
        continue;
      }
      const wasm = new Uint8Array(readFileSync(wasmPath));
      try {
        await verifyModuleSha256(wasm, entry.sha256!, `registry.json codec ${entry.id} (${entry.name})`);
      } catch (e) {
        failures.push((e as Error).message);
      }
    }
    const manifestPath = join(REPO_ROOT, "codecs", entry.name, "codec.json");
    if (!existsSync(manifestPath)) {
      failures.push(`registry.json: missing codecs/${entry.name}/codec.json`);
    } else {
      const m = JSON.parse(readFileSync(manifestPath, "utf8")) as CodecManifest;
      if (entry.builtin) {
        if (!m.builtin || m.wasmBytes !== 0) {
          failures.push(`registry.json vs codec.json builtin mismatch for ${entry.name}`);
        }
      } else if (m.sha256 !== entry.sha256) {
        failures.push(`registry.json vs codec.json sha256 mismatch for ${entry.name}: ${entry.sha256} !== ${m.sha256}`);
      }
      if (m.id !== entry.id || m.addressing !== "registered") {
        failures.push(`registry.json vs codec.json addressing/id mismatch for ${entry.name}`);
      }
      if (entry.canonical !== undefined && m.canonical !== entry.canonical) {
        failures.push(`registry.json vs codec.json canonical mismatch for ${entry.name}: ${entry.canonical} !== ${m.canonical}`);
      }
    }
  }

  for (const name of ALL_CODECS) {
    const regEntry = regByName.get(name);
    if (regEntry?.builtin) continue;
    const wasmPath = join(REPO_ROOT, "codecs", name, `${name}.wasm`);
    if (!existsSync(wasmPath)) {
      failures.push(`missing codec module ${relative(REPO_ROOT, wasmPath)}`);
      continue;
    }
    const wasm = new Uint8Array(readFileSync(wasmPath));
    const audit = auditWasm(wasm, { mode: "codec" });
    if (audit.violations.length > 0) {
      failures.push(`${name}: auditWasm failed: ${audit.violations.join("; ")}`);
    }
    const info = await readCodecInfo(wasm);
    if (!info) {
      failures.push(`${name}: shc_info() is not exported`);
    } else {
      const profilesPath = join(REPO_ROOT, "codecs", name, "profiles", "profiles.json");
      if (existsSync(profilesPath)) {
        const hints = info.profileHints;
        if (!Array.isArray(hints) || hints.length === 0) {
          failures.push(`${name}: shc_info().profileHints must be a non-empty array when profiles/profiles.json exists`);
        } else {
          for (const h of hints) {
            if (typeof h !== "string" || !/^https?:\/\//.test(h)) {
              failures.push(`${name}: shc_info().profileHints contains invalid URL ${JSON.stringify(h)}`);
            }
          }
          try {
            const profCfg = JSON.parse(readFileSync(profilesPath, "utf8")) as { closedBundleProfile?: string };
            if (profCfg.closedBundleProfile && !hints.includes(profCfg.closedBundleProfile)) {
              failures.push(
                `${name}: shc_info().profileHints must include closedBundleProfile ${JSON.stringify(profCfg.closedBundleProfile)}`,
              );
            }
          } catch (e) {
            failures.push(`${name}: failed to parse profiles/profiles.json: ${(e as Error).message}`);
          }
        }
      }
    }
    if (!regByName.has(name)) {
      const manifestPath = join(REPO_ROOT, "codecs", name, "codec.json");
      if (existsSync(manifestPath)) {
        const m = JSON.parse(readFileSync(manifestPath, "utf8")) as CodecManifest;
        if (m.addressing !== "hash-addressed" || m.id !== null) {
          failures.push(`${name}: unregistered codec must have addressing="hash-addressed" and id=null`);
        } else {
          hashAddressedCount++;
        }
      }
    }
  }

  if (hashAddressedCount !== 14) {
    failures.push(`expected 14 hash-addressed domain codecs (cycle-log + 13 others), verified ${hashAddressedCount}`);
  }

  // -------------------------------------------------------------------------
  // 2, 3, 4. Generated codec.json, measurements/codecs.json, and <!-- gen:... --> markers
  // -------------------------------------------------------------------------
  const genCheck = await runGenDocs("check", REPO_ROOT);
  for (const diff of genCheck.diffs) {
    failures.push(`gen-docs: ${diff}`);
  }

  // -------------------------------------------------------------------------
  // 5. Retired-terms gate (checkSpecRetiredTerms)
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
  const docTargets: string[] = [];
  if (hasSpecDir) docTargets.push(...walkFiles(join(REPO_ROOT, "spec"), /\.md$/));
  if (hasDocsDir) docTargets.push(...walkFiles(join(REPO_ROOT, "docs"), /\.md$/));

  let skippedLegacyCodecDocs = 0;
  for (const name of ALL_CODECS) {
    for (const doc of ["README.md", "FORMAT.md", "MAPPING.md", "model.d.ts"]) {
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
  // 6. Test vectors (spec/vectors/*.json & codecs/*/vectors/*.json)
  // -------------------------------------------------------------------------
  const vecRes = await checkVectors(REPO_ROOT, genCheck.manifests);
  for (const err of vecRes.errors) {
    failures.push(`vector: ${err}`);
  }

  // -------------------------------------------------------------------------
  // 7. Automated AST enum, escape-hatch & `shlink` lint gate
  // -------------------------------------------------------------------------
  const enumLint = lintCodecEnums(REPO_ROOT);
  for (const v of enumLint.violations) {
    failures.push(`enum-lint: ${v}`);
  }

  // -------------------------------------------------------------------------
  // 8. Live WASM `shlink` smoke check (every codec with hasEncode)
  // -------------------------------------------------------------------------
  const shlinkSmoke = await checkShlinkSmoke(REPO_ROOT, genCheck.manifests);
  for (const err of shlinkSmoke.errors) {
    failures.push(`shlink-smoke: ${err}`);
  }

  // -------------------------------------------------------------------------
  // 9. Derived JSON Schema 2020-12 freshness gate (all 16 codecs)
  // -------------------------------------------------------------------------
  const schemaCheck = await runGenSchemas({ write: false, root: REPO_ROOT });
  for (const s of schemaCheck.stale) {
    failures.push(`schema: ${s}`);
  }
  for (const err of schemaCheck.errors) {
    failures.push(`schema: ${err}`);
  }

  // -------------------------------------------------------------------------
  // 10. Built-in Coding.display hydration gate (all domain codecs)
  // -------------------------------------------------------------------------
  const displayCheck = await checkDomainCodingDisplays(REPO_ROOT, genCheck.manifests);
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
    `  - registry.json: ${registry.length} pinned registered codecs (${registry.map((r) => `${r.name}:${r.id}`).join(", ")}) + ${hashAddressedCount} hash-addressed domain codecs verified against .wasm & codec.json`,
  );
  console.log(`  - codecs: ${ALL_CODECS.length}/${ALL_CODECS.length} manifests fresh, auditWasm 0 violations, shc_info() + profileHints valid`);
  console.log(`  - measurements/codecs.json: fresh (${genCheck.measurements.demoCards.length} demo cards)`);
  console.log(`  - markdown markers: ${genCheck.markersChecked} marker block(s) verified`);
  console.log(
    `  - retired terms: 0 hits across ${allTermFiles.length} file(s)` +
      (skippedLegacyCodecDocs > 0 ? ` (${skippedLegacyCodecDocs} pre-Milestone-B codec doc(s) awaiting migration)` : ""),
  );
  console.log(`  - test vectors: ${vecRes.vectorCount} vector(s) across ${vecRes.fileCount} file(s) verified`);
  console.log(
    `  - enum-lint: 0 violations across ${enumLint.checkedCodecs} codec(s) (${enumLint.checkedEnums} enum(s))`,
  );
  console.log(`  - shlink smoke: ${shlinkSmoke.checkedCount} encodable codec(s) verified live`);
  console.log(`  - schemas: ${schemaCheck.codecs.length}/${ALL_CODECS.length} model.schema.json files fresh (zero drift)`);
  console.log(
    `  - coding displays: 0 missing across ${displayCheck.checkedCodecs} domain codec(s) (${displayCheck.checkedExamples} example(s) + live WASM decode)`,
  );
}

if (import.meta.main) {
  await main();
}
