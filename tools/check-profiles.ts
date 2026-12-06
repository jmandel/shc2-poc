#!/usr/bin/env bun
// tools/check-profiles.ts — Generic design-time closed FHIR profile validation harness.
//
// Discovers codecs with `codecs/<name>/profiles/profiles.json` and runs up to 5 stages:
//   1. SUSHI compile (`--compile`, 0 errors, 0 warnings)
//   2. IG definition self-validation (HL7 Validator >= 7.0 on compiled definitions, -tx n/a)
//   3. Positive & negative fixture corpus validation (closedBundleProfile -tx n/a,
//      plus baseBundleProfile or base FHIR R4 + declared profiles with -tx https://tx.fhir.org when `--tx online`)
//   4. Strict `fromBundle` projection check (clinicalUnmapped.length === 0 under `{ strict: true }`)
//   5. Codec round-trip conformance check (encode -> decode -> CODEC-ABI validateBundle() -> HL7 Validator)
//
// Usage:
//   bun tools/check-profiles.ts [codec-name] [--compile] [--tx offline|online] [--skip-roundtrip]
//   bun run profiles:check
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import type { FromBundleResult } from "../src/from-bundle.ts";
import { callCodecExport, readCodecInfo, validateBundle } from "../src/host.ts";

const TOOLS_DIR = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(TOOLS_DIR, "..");
const CODECS_DIR = join(REPO_ROOT, "codecs");

const FILE_EXT_URL = "http://hl7.org/fhir/StructureDefinition/operationoutcome-file";
const DEFAULT_ONLINE_TX = "https://tx.fhir.org";

export interface CodecProfilesManifest {
  codec: string;
  fhirVersion: string;
  baseIg?: string | string[] | null;
  baseBundleProfile?: string | null;
  closedBundleProfile: string;
  expectedBundleType?: string;
  resourcesDir: string;
  positiveDir: string;
  negativeDir: string;
  validateExamples?: boolean;
  /**
   * When true, the codec accepts closed FHIR R4 card contents `{ "bundle"?: Bundle, "shlink"?: EmbeddedLink }`
   * directly in `shc_encode` (Full FHIR Lockdown). When omitted, Stage 5 auto-detects by probing
   * `shc_encode({ bundle: firstPositiveFixture })`.
   */
  directFhirInput?: boolean;
}

export function baseIgList(manifest: Pick<CodecProfilesManifest, "baseIg">): string[] {
  if (!manifest.baseIg) return [];
  if (typeof manifest.baseIg === "string") {
    const trimmed = manifest.baseIg.trim();
    return trimmed ? [trimmed] : [];
  }
  if (Array.isArray(manifest.baseIg)) {
    return manifest.baseIg.map((ig) => String(ig).trim()).filter(Boolean);
  }
  return [];
}

export function formatBaseIgLabel(manifest: Pick<CodecProfilesManifest, "fhirVersion" | "baseIg">): string {
  const igs = baseIgList(manifest);
  return igs.length > 0 ? igs.join(" + ") : `FHIR ${manifest.fhirVersion} (base)`;
}

interface CliOptions {
  codecFilter: string | null;
  compile: boolean;
  txMode: "offline" | "online";
  skipRoundtrip: boolean;
}

interface ValidationIssue {
  severity: string;
  code: string;
  message: string;
  expression: string[];
}

interface FileValidationResult {
  file: string;
  errors: ValidationIssue[];
  warnings: ValidationIssue[];
  info: ValidationIssue[];
}

interface StageSummary {
  stage: string;
  status: "PASS" | "FAIL" | "SKIP";
  detail: string;
  ms: number;
}

function usageAndExit(code: number, message?: string): never {
  if (message) console.error(`Error: ${message}\n`);
  console.error(
    [
      "Usage: bun tools/check-profiles.ts [codec-name] [--compile] [--tx offline|online] [--skip-roundtrip]",
      "",
      "Options:",
      "  codec-name          Optional codec directory name under codecs/ (default: all codecs with profiles.json)",
      "  --compile           Run `sushi .` before validation and require 0 errors, 0 warnings",
      "  --tx offline|online Terminology mode (default: offline -> -tx n/a; online -> validates against baseBundleProfile or base R4 via tx.fhir.org)",
      "  --skip-roundtrip    Skip Stages 4 & 5 (fromBundle strict check and WASM encode/decode round-trip)",
      "  -h, --help          Show this help",
      "",
      "Environment:",
      "  FHIR_VALIDATOR_JAR  Path to HL7 FHIR Validator JAR (version >= 7.0)",
    ].join("\n"),
  );
  process.exit(code);
}

function parseArgs(argv: string[]): CliOptions {
  let codecFilter: string | null = null;
  let compile = false;
  let txMode: "offline" | "online" = "offline";
  let skipRoundtrip = false;

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;
    if (arg === "-h" || arg === "--help") {
      usageAndExit(0);
    } else if (arg === "--compile") {
      compile = true;
    } else if (arg === "--skip-roundtrip") {
      skipRoundtrip = true;
    } else if (arg === "--tx") {
      const next = argv[++i];
      if (next !== "offline" && next !== "online") {
        usageAndExit(2, `Invalid --tx value: ${next ?? "(missing)"}. Expected 'offline' or 'online'.`);
      }
      txMode = next;
    } else if (arg.startsWith("--tx=")) {
      const val = arg.slice("--tx=".length);
      if (val !== "offline" && val !== "online") {
        usageAndExit(2, `Invalid --tx value: ${val}. Expected 'offline' or 'online'.`);
      }
      txMode = val;
    } else if (arg.startsWith("-")) {
      usageAndExit(2, `Unknown flag: ${arg}`);
    } else if (codecFilter === null) {
      codecFilter = arg;
    } else {
      usageAndExit(2, `Unexpected positional argument: ${arg}`);
    }
  }

  return { codecFilter, compile, txMode, skipRoundtrip };
}

function discoverProfileManifests(codecFilter: string | null): { dir: string; manifest: CodecProfilesManifest }[] {
  if (!existsSync(CODECS_DIR)) return [];
  const entries = readdirSync(CODECS_DIR).sort();
  const found: { dir: string; manifest: CodecProfilesManifest }[] = [];

  for (const name of entries) {
    if (codecFilter && name !== codecFilter) continue;
    const profilesDir = join(CODECS_DIR, name, "profiles");
    const manifestPath = join(profilesDir, "profiles.json");
    if (!existsSync(manifestPath)) continue;
    const raw = JSON.parse(readFileSync(manifestPath, "utf8")) as CodecProfilesManifest;
    if (
      !raw.codec ||
      !raw.fhirVersion ||
      !raw.closedBundleProfile ||
      !raw.resourcesDir ||
      !raw.positiveDir ||
      !raw.negativeDir
    ) {
      throw new Error(`Invalid profiles.json at ${manifestPath}: missing required manifest fields`);
    }
    if (
      raw.baseIg !== undefined &&
      raw.baseIg !== null &&
      typeof raw.baseIg !== "string" &&
      !(Array.isArray(raw.baseIg) && raw.baseIg.every((x) => typeof x === "string"))
    ) {
      throw new Error(`Invalid profiles.json at ${manifestPath}: baseIg must be a string, string[], or null`);
    }
    if (
      raw.baseBundleProfile !== undefined &&
      raw.baseBundleProfile !== null &&
      typeof raw.baseBundleProfile !== "string"
    ) {
      throw new Error(`Invalid profiles.json at ${manifestPath}: baseBundleProfile must be a string or null`);
    }
    if (raw.directFhirInput !== undefined && typeof raw.directFhirInput !== "boolean") {
      throw new Error(`Invalid profiles.json at ${manifestPath}: directFhirInput must be a boolean`);
    }
    found.push({ dir: profilesDir, manifest: raw });
  }
  return found;
}

function listJsonFiles(dir: string): string[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((f) => f.endsWith(".json"))
    .sort()
    .map((f) => join(dir, f));
}

function locateSushi(): { bin: string; extraPath?: string } | null {
  const fromPath = Bun.which("sushi");
  if (fromPath) return { bin: fromPath };

  const nvmDir = process.env.NVM_DIR ?? join(homedir(), ".nvm");
  const versionsDir = join(nvmDir, "versions", "node");
  if (existsSync(versionsDir)) {
    const versions = readdirSync(versionsDir)
      .filter((v) => statSync(join(versionsDir, v)).isDirectory())
      .sort()
      .reverse();
    for (const v of versions) {
      const binDir = join(versionsDir, v, "bin");
      const candidate = join(binDir, "sushi");
      if (existsSync(candidate)) {
        return { bin: candidate, extraPath: binDir };
      }
    }
  }
  return null;
}

function locateValidatorJar(): string {
  const candidates: string[] = [];
  if (process.env.FHIR_VALIDATOR_JAR) {
    candidates.push(resolve(process.env.FHIR_VALIDATOR_JAR));
  }
  const home = homedir();
  candidates.push(join(home, "validator_cli.jar"));
  candidates.push(join(home, ".fhir", "validator_cli.jar"));

  for (const p of candidates) {
    if (existsSync(p)) return p;
  }

  console.error(
    [
      "HL7 FHIR Validator JAR not found.",
      "  Checked: $FHIR_VALIDATOR_JAR, ~/validator_cli.jar, ~/.fhir/validator_cli.jar",
      "  Install HL7 Validator >= 7.0 from https://github.com/hapifhir/org.hl7.fhir.core/releases",
      "  and run with: FHIR_VALIDATOR_JAR=/path/to/validator_cli.jar bun tools/check-profiles.ts",
    ].join("\n"),
  );
  process.exit(1);
}

function checkValidatorVersion(jarPath: string): string {
  const javaBin = Bun.which("java");
  if (!javaBin) {
    console.error("Error: `java` not found in PATH. Install a JRE/JDK (Java 17+) to run HL7 Validator.");
    process.exit(1);
  }
  const proc = Bun.spawnSync([javaBin, "-jar", jarPath, "-help"], {
    stdout: "pipe",
    stderr: "pipe",
  });
  const combined = `${proc.stdout.toString()}\n${proc.stderr.toString()}`;
  const match = combined.match(/FHIR Validation tool Version (\d+)\.(\d+)(?:\.(\d+))?/);
  if (!match) {
    console.error(
      `Error: Could not determine HL7 Validator version from ${jarPath}.\n` +
        "Set FHIR_VALIDATOR_JAR=/path/to/validator_cli.jar (HL7 Validator >= 7.0).",
    );
    process.exit(1);
  }
  const major = Number(match[1]);
  const minor = Number(match[2]);
  const patch = match[3] ? Number(match[3]) : 0;
  const versionStr = `${major}.${minor}.${patch}`;
  if (major < 7) {
    console.error(
      `Error: HL7 Validator ${versionStr} at ${jarPath} is too old (requires >= 7.0 for FHIR R4 profile slicing).\n` +
        "Download the latest validator_cli.jar from https://github.com/hapifhir/org.hl7.fhir.core/releases\n" +
        "and set FHIR_VALIDATOR_JAR=/path/to/validator_cli.jar.",
    );
    process.exit(1);
  }
  return versionStr;
}

function parseOperationOutcome(oo: Record<string, any>, fallbackFile: string): FileValidationResult {
  const exts = Array.isArray(oo.extension) ? (oo.extension as Record<string, any>[]) : [];
  const fileExt = exts.find((e) => e?.url === FILE_EXT_URL);
  const file = typeof fileExt?.valueString === "string" ? fileExt.valueString : fallbackFile;
  const issues = Array.isArray(oo.issue) ? (oo.issue as Record<string, any>[]) : [];

  const errors: ValidationIssue[] = [];
  const warnings: ValidationIssue[] = [];
  const info: ValidationIssue[] = [];

  for (const iss of issues) {
    const severity = String(iss.severity ?? "information");
    const code = String(iss.code ?? "");
    const message = String(iss.details?.text ?? iss.diagnostics ?? "");
    const expression = Array.isArray(iss.expression) ? iss.expression.map(String) : [];
    const item: ValidationIssue = { severity, code, message, expression };
    if (severity === "fatal" || severity === "error") {
      errors.push(item);
    } else if (severity === "warning") {
      warnings.push(item);
    } else {
      info.push(item);
    }
  }

  return { file, errors, warnings, info };
}

function runValidatorBatch(params: {
  jarPath: string;
  fhirVersion: string;
  igs: string[];
  tx: string;
  profile?: string;
  files: string[];
}): { results: FileValidationResult[]; ms: number; stderr: string; stdout: string } {
  const t0 = performance.now();
  if (params.files.length === 0) {
    return { results: [], ms: 0, stderr: "", stdout: "" };
  }

  const workDir = mkdtempSync(join(tmpdir(), "shc2-profile-check-"));
  const outPath = join(workDir, "outcome.json");
  try {
    const args: string[] = [
      "-jar",
      params.jarPath,
      ...params.files,
      "-version",
      params.fhirVersion,
      "-tx",
      params.tx,
      "-output",
      outPath,
    ];
    for (const ig of params.igs) {
      args.push("-ig", ig);
    }
    if (params.profile) {
      args.push("-profile", params.profile);
    }

    const proc = Bun.spawnSync(["java", ...args], {
      stdout: "pipe",
      stderr: "pipe",
    });
    const stdout = proc.stdout.toString();
    const stderr = proc.stderr.toString();

    if (!existsSync(outPath)) {
      throw new Error(
        `HL7 Validator did not produce output file (exit ${proc.exitCode}).\n` +
          `stdout:\n${stdout.slice(-1500)}\nstderr:\n${stderr.slice(-1500)}`,
      );
    }

    const parsed = JSON.parse(readFileSync(outPath, "utf8")) as Record<string, any>;
    const results: FileValidationResult[] = [];
    if (parsed.resourceType === "Bundle" && Array.isArray(parsed.entry)) {
      for (let i = 0; i < parsed.entry.length; i++) {
        const res = parsed.entry[i]?.resource;
        if (res?.resourceType === "OperationOutcome") {
          results.push(parseOperationOutcome(res, params.files[i] ?? `entry[${i}]`));
        }
      }
    } else if (parsed.resourceType === "OperationOutcome") {
      results.push(parseOperationOutcome(parsed, params.files[0] ?? "input"));
    } else {
      throw new Error(`Unexpected HL7 Validator output resourceType: ${String(parsed.resourceType)}`);
    }

    return { results, ms: Math.round(performance.now() - t0), stderr, stdout };
  } finally {
    rmSync(workDir, { recursive: true, force: true });
  }
}

function formatMs(ms: number): string {
  return ms >= 1000 ? `${(ms / 1000).toFixed(2)}s` : `${ms}ms`;
}

function firstErrorLine(res: FileValidationResult): string {
  const specific = res.errors.find(
    (e) =>
      !e.message.startsWith("This element does not match any known slice") &&
      !e.message.startsWith("Slice 'Bundle.entry:"),
  );
  const chosen = specific ?? res.errors[0];
  if (!chosen) return "(no error)";
  const loc = chosen.expression.length > 0 ? ` [${chosen.expression[0]}]` : "";
  const msg = chosen.message.length > 180 ? `${chosen.message.slice(0, 177)}...` : chosen.message;
  return `${msg}${loc}`;
}

function runStage1Sushi(profilesDir: string): StageSummary {
  const t0 = performance.now();
  const sushi = locateSushi();
  if (!sushi) {
    return {
      stage: "Stage 1: SUSHI compile",
      status: "FAIL",
      detail: "sushi not found in PATH or ~/.nvm. Install with `npm install -g fsh-sushi`.",
      ms: Math.round(performance.now() - t0),
    };
  }

  const env = { ...process.env };
  if (sushi.extraPath) {
    env.PATH = `${sushi.extraPath}:${env.PATH ?? ""}`;
  }

  const proc = Bun.spawnSync([sushi.bin, "."], {
    cwd: profilesDir,
    env,
    stdout: "pipe",
    stderr: "pipe",
  });
  const combined = `${proc.stdout.toString()}\n${proc.stderr.toString()}`;
  const ms = Math.round(performance.now() - t0);

  // Clean up non-resource SUSHI metadata directories if generated
  for (const extra of ["data", "fsh-index.txt", "includes"]) {
    const p = join(profilesDir, "fsh-generated", extra);
    if (existsSync(p)) rmSync(p, { recursive: true, force: true });
  }

  const errWarnMatch = combined.match(/(\d+)\s+Errors?\s+(\d+)\s+Warnings?/);
  const errors = errWarnMatch ? Number(errWarnMatch[1]) : proc.exitCode === 0 ? 0 : 1;
  const warnings = errWarnMatch ? Number(errWarnMatch[2]) : 0;

  if (proc.exitCode !== 0 || errors > 0 || warnings > 0) {
    console.error(combined.trim());
    return {
      stage: "Stage 1: SUSHI compile",
      status: "FAIL",
      detail: `exit=${proc.exitCode}, ${errors} errors, ${warnings} warnings (expected 0 errors, 0 warnings)`,
      ms,
    };
  }

  const profMatch = combined.match(/Converted (\d+) FHIR StructureDefinitions/);
  const vsMatch = combined.match(/Converted (\d+) FHIR ValueSets/);
  const counts = [
    profMatch ? `${profMatch[1]} profiles` : null,
    vsMatch ? `${vsMatch[1]} ValueSets` : null,
  ]
    .filter(Boolean)
    .join(", ");

  return {
    stage: "Stage 1: SUSHI compile",
    status: "PASS",
    detail: `0 errors, 0 warnings${counts ? ` (${counts})` : ""}`,
    ms,
  };
}

function runStage2Definitions(
  jarPath: string,
  manifest: CodecProfilesManifest,
  resourcesDir: string,
): StageSummary {
  const defFiles = listJsonFiles(resourcesDir);
  if (defFiles.length === 0) {
    return {
      stage: "Stage 2: IG definitions",
      status: "FAIL",
      detail: `No compiled JSON resources found in ${resourcesDir}. Run with --compile first.`,
      ms: 0,
    };
  }

  const { results, ms } = runValidatorBatch({
    jarPath,
    fhirVersion: manifest.fhirVersion,
    igs: [...baseIgList(manifest), resourcesDir],
    tx: "n/a",
    files: defFiles,
  });

  const failed = results.filter((r) => r.errors.length > 0);
  for (const f of failed) {
    console.error(`  [FAIL] ${basename(f.file)}: ${f.errors.length} error(s)`);
    for (const e of f.errors.slice(0, 5)) {
      console.error(`    - ${e.message}${e.expression.length ? ` @ ${e.expression.join(", ")}` : ""}`);
    }
  }

  return {
    stage: "Stage 2: IG definitions",
    status: failed.length === 0 ? "PASS" : "FAIL",
    detail: `${results.length - failed.length}/${results.length} definitions valid (0 errors, -tx n/a)`,
    ms,
  };
}

function runStage3Fixtures(
  jarPath: string,
  manifest: CodecProfilesManifest,
  resourcesDir: string,
  positiveDir: string,
  negativeDir: string,
  txMode: "offline" | "online",
): StageSummary {
  const posFiles = listJsonFiles(positiveDir);
  const negFiles = listJsonFiles(negativeDir);
  if (posFiles.length === 0 && negFiles.length === 0) {
    return {
      stage: "Stage 3: Fixture corpus",
      status: "FAIL",
      detail: `No fixture JSON files found in ${positiveDir} or ${negativeDir}`,
      ms: 0,
    };
  }

  let totalMs = 0;
  let failures = 0;

  const igs = [...baseIgList(manifest), resourcesDir];

  // 3a. Closed bundle profile offline check for both positive & negative fixtures
  const allFixtureFiles = [...posFiles, ...negFiles];
  const closedRun = runValidatorBatch({
    jarPath,
    fhirVersion: manifest.fhirVersion,
    igs,
    tx: "n/a",
    profile: manifest.closedBundleProfile,
    files: allFixtureFiles,
  });
  totalMs += closedRun.ms;

  const byPath = new Map<string, FileValidationResult>();
  for (const r of closedRun.results) {
    byPath.set(resolve(r.file), r);
  }

  let posPass = 0;
  for (const f of posFiles) {
    const r = byPath.get(resolve(f));
    if (!r || r.errors.length > 0) {
      failures++;
      console.error(`  [FAIL] positive ${basename(f)} (closed, -tx n/a): ${r ? r.errors.length : "missing"} error(s)`);
      for (const e of (r?.errors ?? []).slice(0, 5)) {
        console.error(`    - ${e.message}${e.expression.length ? ` @ ${e.expression.join(", ")}` : ""}`);
      }
    } else {
      posPass++;
      console.log(`  [PASS] positive ${basename(f)} (closed, -tx n/a): 0 errors, ${r.warnings.length} warnings`);
    }
  }

  let negPass = 0;
  for (const f of negFiles) {
    const r = byPath.get(resolve(f));
    if (!r || r.errors.length === 0) {
      failures++;
      console.error(`  [FAIL] negative ${basename(f)} (closed, -tx n/a): unexpectedly passed with 0 errors!`);
    } else {
      negPass++;
      console.log(`  [PASS] negative ${basename(f)} rejected (${r.errors.length} error(s)): ${firstErrorLine(r)}`);
    }
  }

  // 3b. Upstream / base FHIR R4 online terminology check (when --tx online)
  let baseOnlineDetail = "";
  if (txMode === "online" && posFiles.length > 0) {
    const onlineProfile = manifest.baseBundleProfile?.trim() || undefined;
    const onlineLabel = onlineProfile ? `base ${onlineProfile}` : `base ${formatBaseIgLabel(manifest)}`;
    const onlineRun = runValidatorBatch({
      jarPath,
      fhirVersion: manifest.fhirVersion,
      igs,
      tx: DEFAULT_ONLINE_TX,
      profile: onlineProfile,
      files: posFiles,
    });
    totalMs += onlineRun.ms;

    const onlineByPath = new Map<string, FileValidationResult>();
    for (const r of onlineRun.results) {
      onlineByPath.set(resolve(r.file), r);
    }

    let onlinePass = 0;
    for (const f of posFiles) {
      const r = onlineByPath.get(resolve(f));
      if (!r || r.errors.length > 0) {
        failures++;
        console.error(
          `  [FAIL] positive ${basename(f)} (${onlineLabel}, tx.fhir.org): ${r ? r.errors.length : "missing"} error(s)`,
        );
        for (const e of (r?.errors ?? []).slice(0, 8)) {
          console.error(`    - ${e.message}${e.expression.length ? ` @ ${e.expression.join(", ")}` : ""}`);
        }
      } else {
        onlinePass++;
        console.log(`  [PASS] positive ${basename(f)} (${onlineLabel}, tx.fhir.org): 0 errors, ${r.warnings.length} warnings`);
      }
    }
    baseOnlineDetail = `, online ${onlinePass}/${posFiles.length}`;
  }

  return {
    stage: "Stage 3: Fixture corpus",
    status: failures === 0 ? "PASS" : "FAIL",
    detail: `positive ${posPass}/${posFiles.length}, negative ${negPass}/${negFiles.length} (-tx n/a)${baseOnlineDetail}`,
    ms: totalMs,
  };
}

type StrictFromBundleFn = (bundle: unknown, opts?: { strict?: boolean }) => FromBundleResult<unknown>;

async function loadCodecFromBundle(codecDir: string): Promise<StrictFromBundleFn | null> {
  const fromBundlePath = join(codecDir, "from-bundle.ts");
  if (!existsSync(fromBundlePath)) return null;
  const mod = (await import(pathToFileURL(fromBundlePath).href)) as Record<string, unknown>;
  if (typeof mod.fromBundle === "function") {
    return mod.fromBundle as StrictFromBundleFn;
  }
  for (const val of Object.values(mod)) {
    if (val && typeof val === "object" && typeof (val as Record<string, unknown>).fromBundle === "function") {
      const proc = val as { fromBundle: StrictFromBundleFn };
      return (bundle, opts) => proc.fromBundle(bundle, opts);
    }
  }
  return null;
}

async function runStage4FromBundle(
  codecDir: string,
  positiveDir: string,
): Promise<{ summary: StageSummary; projectedModels: { name: string; model: unknown }[] }> {
  const t0 = performance.now();
  const fromBundlePath = join(codecDir, "from-bundle.ts");
  if (!existsSync(fromBundlePath)) {
    return {
      summary: {
        stage: "Stage 4: Strict fromBundle",
        status: "SKIP",
        detail: "codec has no from-bundle.ts",
        ms: Math.round(performance.now() - t0),
      },
      projectedModels: [],
    };
  }
  const fromBundle = await loadCodecFromBundle(codecDir);
  if (!fromBundle) {
    return {
      summary: {
        stage: "Stage 4: Strict fromBundle",
        status: "SKIP",
        detail: "no fromBundle export found in from-bundle.ts",
        ms: Math.round(performance.now() - t0),
      },
      projectedModels: [],
    };
  }

  const posFiles = listJsonFiles(positiveDir);
  const projectedModels: { name: string; model: unknown }[] = [];
  let passed = 0;
  let failed = 0;

  for (const f of posFiles) {
    const label = basename(f, ".json");
    try {
      const bundle = JSON.parse(readFileSync(f, "utf8")) as unknown;
      const res = fromBundle(bundle, { strict: true });
      if (res.clinicalUnmapped.length > 0) {
        failed++;
        console.error(`  [FAIL] fromBundle(${basename(f)}): ${res.clinicalUnmapped.length} clinicalUnmapped item(s)`);
        for (const item of res.clinicalUnmapped.slice(0, 8)) {
          console.error(`    - ${item.resourceType} ${item.path}: ${item.reason}`);
        }
      } else {
        passed++;
        projectedModels.push({ name: `fixture-${label}`, model: res.model });
        console.log(`  [PASS] fromBundle(${basename(f)}): 0 clinicalUnmapped`);
      }
    } catch (err) {
      failed++;
      console.error(`  [FAIL] fromBundle(${basename(f)}) threw: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  return {
    summary: {
      stage: "Stage 4: Strict fromBundle",
      status: failed === 0 ? "PASS" : "FAIL",
      detail: `${passed}/${posFiles.length} positive fixtures projected with 0 clinicalUnmapped`,
      ms: Math.round(performance.now() - t0),
    },
    projectedModels,
  };
}

export function firstByteDiff(a: Uint8Array, b: Uint8Array): string | null {
  if (a.length !== b.length) {
    return `length ${a.length} vs ${b.length}`;
  }
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) {
      return `offset ${i}: 0x${a[i]!.toString(16).padStart(2, "0")} vs 0x${b[i]!.toString(16).padStart(2, "0")}`;
    }
  }
  return null;
}

export function isCanonicalCardEnvelope(val: unknown): val is { bundle?: Record<string, any>; shlink?: Record<string, any> } {
  if (!val || typeof val !== "object" || Array.isArray(val)) return false;
  const keys = Object.keys(val as Record<string, unknown>);
  if (keys.length === 0) return false;
  for (const k of keys) {
    if (k !== "bundle" && k !== "shlink") return false;
  }
  return true;
}

async function detectDirectFhirInput(
  wasmMod: WebAssembly.Module,
  manifest: CodecProfilesManifest,
  positiveDir: string,
): Promise<boolean> {
  if (typeof manifest.directFhirInput === "boolean") {
    return manifest.directFhirInput;
  }
  const posFiles = listJsonFiles(positiveDir);
  if (posFiles.length === 0) return false;
  try {
    const firstBundle = JSON.parse(readFileSync(posFiles[0]!, "utf8")) as unknown;
    const probe = await callCodecExport(wasmMod, "shc_encode", JSON.stringify({ bundle: firstBundle }));
    return probe.status === 0;
  } catch {
    return false;
  }
}

async function runStage5Roundtrip(params: {
  codecDir: string;
  manifest: CodecProfilesManifest;
  resourcesDir: string;
  positiveDir: string;
  negativeDir: string;
  jarPath: string;
  txMode: "offline" | "online";
  projectedModels: { name: string; model: unknown }[];
}): Promise<StageSummary> {
  const t0 = performance.now();
  const wasmPath = join(params.codecDir, `${params.manifest.codec}.wasm`);
  if (!existsSync(wasmPath)) {
    return {
      stage: "Stage 5: Codec round-trip",
      status: "FAIL",
      detail: `WASM module not found at ${wasmPath}`,
      ms: Math.round(performance.now() - t0),
    };
  }

  const wasmMod = await WebAssembly.compile(new Uint8Array(readFileSync(wasmPath)));
  const codecInfo = await readCodecInfo(wasmMod);
  const expectedBundleType = params.manifest.expectedBundleType ?? codecInfo?.bundleType;
  const directFhir = await detectDirectFhirInput(wasmMod, params.manifest, params.positiveDir);
  const igs = [...baseIgList(params.manifest), params.resourcesDir];
  const workDir = mkdtempSync(join(tmpdir(), "shc2-profile-rt-"));

  try {
    const decodedFiles: string[] = [];
    let failures = 0;
    let linkOnlyCount = 0;
    let idempotentPass = 0;
    let idempotentTotal = 0;
    let negRejected = 0;
    let negTotal = 0;

    if (directFhir) {
      console.log(`  [MODE] Full FHIR Lockdown direct shc_encode ({ "bundle"?, "shlink"? } envelope)`);
      const posFiles = listJsonFiles(params.positiveDir);
      const negFiles = listJsonFiles(params.negativeDir);

      const directInputs: { name: string; payloadJson: string; expectBundle: boolean }[] = [];
      for (const f of posFiles) {
        const bundleObj = JSON.parse(readFileSync(f, "utf8")) as unknown;
        directInputs.push({
          name: `fixture-${basename(f, ".json")}`,
          payloadJson: JSON.stringify({ bundle: bundleObj }),
          expectBundle: true,
        });
      }
      if (params.manifest.validateExamples !== false) {
        const examplesDir = join(params.codecDir, "examples");
        for (const f of listJsonFiles(examplesDir)) {
          directInputs.push({
            name: `example-${basename(f, ".json")}`,
            payloadJson: readFileSync(f, "utf8"),
            expectBundle: false,
          });
        }
      }

      if (directInputs.length === 0 && negFiles.length === 0) {
        return {
          stage: "Stage 5: Codec round-trip",
          status: "SKIP",
          detail: "no fixtures or examples to round-trip",
          ms: Math.round(performance.now() - t0),
        };
      }

      // 5a. Direct positive fixtures & showcase examples: encode -> decode -> validateBundle -> bit-for-bit re-encode
      for (const item of directInputs) {
        idempotentTotal++;
        const enc1 = await callCodecExport(wasmMod, "shc_encode", item.payloadJson);
        if (enc1.status !== 0) {
          failures++;
          console.error(`  [FAIL] direct shc_encode(${item.name}): status=${enc1.status} ${enc1.text}`);
          continue;
        }
        const dec1 = await callCodecExport(wasmMod, "shc_decode", enc1.bytes);
        if (dec1.status !== 0) {
          failures++;
          console.error(`  [FAIL] shc_decode(${item.name}): status=${dec1.status} ${dec1.text}`);
          continue;
        }

        let decoded: unknown;
        try {
          decoded = JSON.parse(dec1.text);
        } catch (err) {
          failures++;
          console.error(`  [FAIL] ${item.name}: shc_decode returned invalid JSON: ${String(err)}`);
          continue;
        }

        if (!isCanonicalCardEnvelope(decoded)) {
          failures++;
          console.error(
            `  [FAIL] ${item.name}: decoded output must be { "bundle"?, "shlink"? } envelope (got keys: ${
              decoded && typeof decoded === "object" ? Object.keys(decoded as Record<string, unknown>).join(",") : typeof decoded
            })`,
          );
          continue;
        }

        // Bit-for-bit idempotence check: shc_encode(shc_decode(wire1)) === wire1
        const enc2 = await callCodecExport(wasmMod, "shc_encode", dec1.text);
        if (enc2.status !== 0) {
          failures++;
          console.error(`  [FAIL] re-encode shc_encode(shc_decode(${item.name})): status=${enc2.status} ${enc2.text}`);
          continue;
        }
        const diff = firstByteDiff(enc1.bytes, enc2.bytes);
        if (diff !== null) {
          failures++;
          console.error(`  [FAIL] idempotence ${item.name}: wire2 !== wire1 (${diff})`);
          continue;
        }
        idempotentPass++;

        if (decoded.bundle) {
          if (decoded.bundle.resourceType !== "Bundle") {
            failures++;
            console.error(`  [FAIL] ${item.name}: decoded.bundle.resourceType !== "Bundle"`);
            continue;
          }
          try {
            validateBundle(decoded.bundle, { preserveOriginalIds: codecInfo?.preserveOriginalIds });
          } catch (err) {
            failures++;
            console.error(
              `  [FAIL] CODEC-ABI validateBundle(${item.name}): ${err instanceof Error ? err.message : String(err)}`,
            );
            continue;
          }
          if (expectedBundleType && decoded.bundle.type !== expectedBundleType) {
            failures++;
            console.error(
              `  [FAIL] CODEC-ABI bundleType(${item.name}): expected Bundle.type="${expectedBundleType}", got ${JSON.stringify(decoded.bundle.type)}`,
            );
            continue;
          }
          console.log(`  [PASS] ${item.name}: direct encode -> decode -> re-encode bit-identical (${enc1.bytes.length} B)`);
          const outFile = join(workDir, `${item.name}.bundle.json`);
          writeFileSync(outFile, `${JSON.stringify(decoded.bundle, null, 2)}\n`);
          decodedFiles.push(outFile);
        } else if (decoded.shlink && !item.expectBundle) {
          linkOnlyCount++;
          console.log(`  [PASS] ${item.name}: link-only direct encode -> decode -> re-encode bit-identical (${enc1.bytes.length} B)`);
        } else {
          failures++;
          console.error(`  [FAIL] ${item.name}: expected decoded.bundle to be present`);
        }
      }

      // 5b. Negative fixtures: WASM shc_encode MUST reject EVERY negative fixture!
      for (const f of negFiles) {
        negTotal++;
        const negObj = JSON.parse(readFileSync(f, "utf8")) as unknown;
        const encNeg = await callCodecExport(wasmMod, "shc_encode", JSON.stringify({ bundle: negObj }));
        if (encNeg.status === 0) {
          failures++;
          console.error(`  [FAIL] WASM lockdown negative ${basename(f)}: unexpectedly accepted by shc_encode!`);
        } else {
          negRejected++;
          console.log(`  [PASS] WASM rejected negative ${basename(f)} (status=${encNeg.status}): ${encNeg.text}`);
        }
      }
    } else {
      const inputs: { name: string; model: unknown }[] = [...params.projectedModels];
      if (params.manifest.validateExamples !== false) {
        const examplesDir = join(params.codecDir, "examples");
        for (const f of listJsonFiles(examplesDir)) {
          inputs.push({ name: `example-${basename(f, ".json")}`, model: JSON.parse(readFileSync(f, "utf8")) });
        }
      }

      if (inputs.length === 0) {
        return {
          stage: "Stage 5: Codec round-trip",
          status: "SKIP",
          detail: "no projected fixtures or examples to round-trip",
          ms: Math.round(performance.now() - t0),
        };
      }

      for (const item of inputs) {
        const enc = await callCodecExport(wasmMod, "shc_encode", JSON.stringify(item.model));
        if (enc.status !== 0) {
          failures++;
          console.error(`  [FAIL] shc_encode(${item.name}): status=${enc.status} ${enc.text}`);
          continue;
        }
        const dec = await callCodecExport(wasmMod, "shc_decode", enc.bytes);
        if (dec.status !== 0) {
          failures++;
          console.error(`  [FAIL] shc_decode(${item.name}): status=${dec.status} ${dec.text}`);
          continue;
        }

        const decoded = JSON.parse(dec.text) as Record<string, any>;
        let bundle: Record<string, any> | null = null;
        if (decoded?.resourceType === "Bundle") {
          bundle = decoded;
        } else if (decoded?.bundle?.resourceType === "Bundle") {
          bundle = decoded.bundle as Record<string, any>;
        } else if (decoded?.shlink && !decoded?.bundle) {
          linkOnlyCount++;
          console.log(`  [SKIP] ${item.name}: link-only payload (no FHIR Bundle)`);
          continue;
        } else {
          failures++;
          console.error(`  [FAIL] ${item.name}: decoded output is neither a FHIR Bundle nor { bundle, shlink }`);
          continue;
        }

        try {
          validateBundle(bundle, { preserveOriginalIds: codecInfo?.preserveOriginalIds });
        } catch (err) {
          failures++;
          console.error(
            `  [FAIL] CODEC-ABI validateBundle(${item.name}): ${err instanceof Error ? err.message : String(err)}`,
          );
          continue;
        }

        if (expectedBundleType && bundle.type !== expectedBundleType) {
          failures++;
          console.error(
            `  [FAIL] CODEC-ABI bundleType(${item.name}): expected Bundle.type="${expectedBundleType}", got ${JSON.stringify(bundle.type)}`,
          );
          continue;
        }

        const outFile = join(workDir, `${item.name}.bundle.json`);
        writeFileSync(outFile, `${JSON.stringify(bundle, null, 2)}\n`);
        decodedFiles.push(outFile);
      }
    }

    let closedPass = 0;
    let onlineDetail = "";

    if (decodedFiles.length > 0) {
      const closedRun = runValidatorBatch({
        jarPath: params.jarPath,
        fhirVersion: params.manifest.fhirVersion,
        igs,
        tx: "n/a",
        profile: params.manifest.closedBundleProfile,
        files: decodedFiles,
      });

      const byPath = new Map<string, FileValidationResult>();
      for (const r of closedRun.results) byPath.set(resolve(r.file), r);

      for (const f of decodedFiles) {
        const r = byPath.get(resolve(f));
        if (!r || r.errors.length > 0) {
          failures++;
          console.error(`  [FAIL] decoded ${basename(f)} (closed, -tx n/a): ${r ? r.errors.length : "missing"} error(s)`);
          for (const e of (r?.errors ?? []).slice(0, 5)) {
            console.error(`    - ${e.message}${e.expression.length ? ` @ ${e.expression.join(", ")}` : ""}`);
          }
        } else {
          closedPass++;
          console.log(`  [PASS] decoded ${basename(f)} (closed, -tx n/a): 0 errors`);
        }
      }

      if (params.txMode === "online") {
        const onlineProfile = params.manifest.baseBundleProfile?.trim() || undefined;
        const onlineLabel = onlineProfile ? `base ${onlineProfile}` : `base ${formatBaseIgLabel(params.manifest)}`;
        const onlineRun = runValidatorBatch({
          jarPath: params.jarPath,
          fhirVersion: params.manifest.fhirVersion,
          igs,
          tx: DEFAULT_ONLINE_TX,
          profile: onlineProfile,
          files: decodedFiles,
        });
        const onlineByPath = new Map<string, FileValidationResult>();
        for (const r of onlineRun.results) onlineByPath.set(resolve(r.file), r);

        let onlinePass = 0;
        for (const f of decodedFiles) {
          const r = onlineByPath.get(resolve(f));
          if (!r || r.errors.length > 0) {
            failures++;
            console.error(
              `  [FAIL] decoded ${basename(f)} (${onlineLabel}, tx.fhir.org): ${r ? r.errors.length : "missing"} error(s)`,
            );
            for (const e of (r?.errors ?? []).slice(0, 5)) {
              console.error(`    - ${e.message}${e.expression.length ? ` @ ${e.expression.join(", ")}` : ""}`);
            }
          } else {
            onlinePass++;
            console.log(`  [PASS] decoded ${basename(f)} (${onlineLabel}, tx.fhir.org): 0 errors`);
          }
        }
        onlineDetail = `, online ${onlinePass}/${decodedFiles.length}`;
      }
    }

    const linkNote = linkOnlyCount > 0 ? `, ${linkOnlyCount} link-only` : "";
    const directDetail = directFhir
      ? `, idempotent ${idempotentPass}/${idempotentTotal}, WASM neg rejected ${negRejected}/${negTotal}`
      : "";
    return {
      stage: "Stage 5: Codec round-trip",
      status: failures === 0 ? "PASS" : "FAIL",
      detail: `${closedPass}/${decodedFiles.length} decoded Bundles valid (closed -tx n/a)${onlineDetail}${directDetail}${linkNote}`,
      ms: Math.round(performance.now() - t0),
    };
  } finally {
    rmSync(workDir, { recursive: true, force: true });
  }
}

async function main(): Promise<void> {
  const opts = parseArgs(process.argv.slice(2));
  const targets = discoverProfileManifests(opts.codecFilter);

  if (targets.length === 0) {
    const scope = opts.codecFilter ? `codec '${opts.codecFilter}'` : "any codec under codecs/*/profiles/profiles.json";
    console.error(`No profile manifests found for ${scope}.`);
    process.exit(1);
  }

  const jarPath = locateValidatorJar();
  const validatorVersion = checkValidatorVersion(jarPath);
  console.log(`HL7 FHIR Validator ${validatorVersion} (${jarPath})`);
  console.log(`Mode: tx=${opts.txMode}, compile=${opts.compile}, skipRoundtrip=${opts.skipRoundtrip}\n`);

  let anyFailed = false;

  for (const { dir: profilesDir, manifest } of targets) {
    const codecDir = resolve(profilesDir, "..");
    const resourcesDir = resolve(profilesDir, manifest.resourcesDir);
    const positiveDir = resolve(profilesDir, manifest.positiveDir);
    const negativeDir = resolve(profilesDir, manifest.negativeDir);

    console.log(`=== Codec: ${manifest.codec} (FHIR ${manifest.fhirVersion}, base ${formatBaseIgLabel(manifest)}) ===`);
    const summaries: StageSummary[] = [];

    // Stage 1: SUSHI compile
    if (opts.compile) {
      const s1 = runStage1Sushi(profilesDir);
      summaries.push(s1);
      if (s1.status === "FAIL") {
        anyFailed = true;
        printSummaries(summaries);
        continue;
      }
    } else {
      summaries.push({
        stage: "Stage 1: SUSHI compile",
        status: "SKIP",
        detail: "skipped (pass --compile to run SUSHI)",
        ms: 0,
      });
    }

    // Stage 2: IG definitions self-validation
    const s2 = runStage2Definitions(jarPath, manifest, resourcesDir);
    summaries.push(s2);
    if (s2.status === "FAIL") anyFailed = true;

    // Stage 3: Positive & negative fixture corpus
    const s3 = runStage3Fixtures(jarPath, manifest, resourcesDir, positiveDir, negativeDir, opts.txMode);
    summaries.push(s3);
    if (s3.status === "FAIL") anyFailed = true;

    // Stages 4 & 5: Strict fromBundle + Codec round-trip
    if (opts.skipRoundtrip) {
      summaries.push({
        stage: "Stage 4: Strict fromBundle",
        status: "SKIP",
        detail: "skipped (--skip-roundtrip)",
        ms: 0,
      });
      summaries.push({
        stage: "Stage 5: Codec round-trip",
        status: "SKIP",
        detail: "skipped (--skip-roundtrip)",
        ms: 0,
      });
    } else {
      const { summary: s4, projectedModels } = await runStage4FromBundle(codecDir, positiveDir);
      summaries.push(s4);
      if (s4.status === "FAIL") anyFailed = true;

      const s5 = await runStage5Roundtrip({
        codecDir,
        manifest,
        resourcesDir,
        positiveDir,
        negativeDir,
        jarPath,
        txMode: opts.txMode,
        projectedModels,
      });
      summaries.push(s5);
      if (s5.status === "FAIL") anyFailed = true;
    }

    printSummaries(summaries);
  }

  if (anyFailed) {
    process.exit(1);
  }
}

function printSummaries(summaries: StageSummary[]): void {
  console.log("\nSummary:");
  for (const s of summaries) {
    const timeStr = s.ms > 0 ? ` (${formatMs(s.ms)})` : "";
    console.log(`  [${s.status}] ${s.stage}: ${s.detail}${timeStr}`);
  }
  console.log("");
}

if (import.meta.main) {
  await main();
}
