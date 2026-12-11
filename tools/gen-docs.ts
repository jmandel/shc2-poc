#!/usr/bin/env bun
/**
 * tools/gen-docs.ts — Generates and validates deterministic documentation tables
 * (`<!-- gen:... -->` markers) across repository Markdown documents for the
 * unified Merkle v1 (`shc2-merkle`) architecture and preserved domain metadata.
 *
 * Usage:
 *   bun tools/gen-docs.ts --write   (default: fills markers & regenerates schemas)
 *   bun tools/gen-docs.ts --check   (verifies markers match disk byte-for-byte)
 */
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";
import { brotliCompressSync, constants as zlibConstants } from "node:zlib";
import { hex, sha256 } from "../src/host.ts";
import { validateRegistryEntry, type RegistryEntry } from "../src/registry.ts";
import { qrVersionForBytes } from "../src/transport.ts";
import {
  ALL_CODECS,
  REPO_ROOT,
  type CodecManifest,
  type CodecName,
  type DemoCardMeasurement,
  type DomainSampleMeasurement,
  type FhirGenericSampleMeasurement,
  type MeasurementsFile,
} from "./codec-catalog.ts";
import { qrVersionText } from "../web/site/shared/terms.ts";
import { runGenSchemas } from "./gen-schema.ts";

export {
  ALL_CODECS,
  REPO_ROOT,
  type CodecManifest,
  type CodecName,
  type DemoCardMeasurement,
  type DomainSampleMeasurement,
  type FhirGenericSampleMeasurement,
  type MeasurementsFile,
};

export interface MerkleManifestRegistryEntry {
  alias: number;
  key: string;
  domain: string;
  sha256: string;
  overlayBytes: number;
}

export interface MerkleRegistryMeta {
  spec: string;
  decoderModule: string;
  decoderSha256: string;
  encoderModule: string;
  encoderSha256: string;
  packEndpoints: string[];
  catalogPath: string;
  a0Baseline: string;
  manifests: MerkleManifestRegistryEntry[];
}

export interface RegistryFile {
  note?: string;
  codecs: RegistryEntry[];
  merkle?: MerkleRegistryMeta;
}

export interface MerkleDomainMeasurement {
  alias: number;
  domain: string;
  manifest_key: string;
  manifest_hash: string;
  n: number;
  overlay_bytes: number;
  overlay_kb: number;
  median_a0: number;
  median_a4_32: number;
  median_a4_1: number;
  median_fg_v3_bytes: number;
  median_bespoke_card_bytes: number;
  ratio_a4_32_vs_fg_v3: number;
  ratio_a4_32_vs_bespoke: number;
  enc_ms_median: number;
  dec_ms_median: number;
}

export interface MerkleMeasurementsFile {
  format: string;
  domains_benchmarked: number;
  bundles_verified: number;
  cross_domain_checks: number;
  objects_verified: number;
  objects_total_bytes: number;
  objects_total_kb: number;
  shared_bytes: number;
  shared_kb: number;
  latency_ms: {
    encode_median: number;
    encode_p95: number;
    decode_median: number;
    decode_p95: number;
  };
  eu_overlay_check?: {
    sample: string;
    ips_base_32: number;
    ips_eu_32: number;
    delta_bytes: number;
    overlay_bytes: number;
  };
  domains: MerkleDomainMeasurement[];
}

export interface RegisteredWasmStats {
  wasmBytes: number;
  brotliBytes: number;
  sha256: string;
}

function fmtNum(n: number): string {
  return n.toLocaleString("en-US");
}

function fmtDec(n: number): string {
  return Number.isInteger(n) ? fmtNum(n) : n.toLocaleString("en-US", { minimumFractionDigits: 1, maximumFractionDigits: 1 });
}

/** Exact QR version for viewer-prefixed card bytes at the given EC level (null if > Version 40). */
export const qrVersionViewer = (byteLen: number, ecLevel: "L" | "M"): number | null =>
  qrVersionForBytes(byteLen, { ecLevel });

export function loadRegistryFile(root: string = REPO_ROOT): RegistryFile {
  const raw = JSON.parse(readFileSync(join(root, "registry.json"), "utf8"));
  if (!raw || !Array.isArray(raw.codecs)) {
    throw new Error("registry.json missing codecs array");
  }
  const codecs = raw.codecs.map((entry: unknown) => validateRegistryEntry(entry));
  return {
    note: typeof raw.note === "string" ? raw.note : undefined,
    codecs,
    merkle: raw.merkle as MerkleRegistryMeta | undefined,
  };
}

export function loadRegistryEntries(root: string = REPO_ROOT): RegistryEntry[] {
  return loadRegistryFile(root).codecs;
}

export function loadMerkleMeasurements(root: string = REPO_ROOT): MerkleMeasurementsFile {
  return JSON.parse(readFileSync(join(root, "measurements", "merkle-v1.json"), "utf8")) as MerkleMeasurementsFile;
}

/** Loads historical per-domain `codecs/<name>/codec.json` manifests from disk without requiring deleted legacy WASMs. */
export function loadHistoricalCodecManifests(root: string = REPO_ROOT): Map<CodecName, CodecManifest> {
  const manifests = new Map<CodecName, CodecManifest>();
  for (const name of ALL_CODECS) {
    const p = join(root, "codecs", name, "codec.json");
    if (existsSync(p)) {
      manifests.set(name, JSON.parse(readFileSync(p, "utf8")) as CodecManifest);
    }
  }
  return manifests;
}

/** Loads historical `measurements/codecs.json` baseline if present on disk. */
export function loadHistoricalMeasurements(root: string = REPO_ROOT): MeasurementsFile | null {
  const p = join(root, "measurements", "codecs.json");
  if (!existsSync(p)) return null;
  return JSON.parse(readFileSync(p, "utf8")) as MeasurementsFile;
}

/** Measures active WASM modules referenced in `registry.json` (such as `shc2-merkle-decode.wasm`). */
export async function measureRegisteredWasms(
  registry: RegistryEntry[],
  root: string = REPO_ROOT,
): Promise<Map<string, RegisteredWasmStats>> {
  const out = new Map<string, RegisteredWasmStats>();
  for (const entry of registry) {
    if (entry.builtin || !entry.module) continue;
    const abs = join(root, entry.module);
    if (!existsSync(abs)) {
      throw new Error(`registered codec "${entry.name}" module not found: ${entry.module}`);
    }
    const bytes = new Uint8Array(readFileSync(abs));
    const digest = hex(await sha256(bytes));
    const brPath = `${abs}.br`;
    const brotliBytes = existsSync(brPath)
      ? readFileSync(brPath).length
      : brotliCompressSync(bytes, {
          params: { [zlibConstants.BROTLI_PARAM_QUALITY]: 11 },
        }).length;
    out.set(entry.name, {
      wasmBytes: bytes.length,
      brotliBytes,
      sha256: digest,
    });
  }
  return out;
}

function fmtQrPair(qrL: number | null, qrM: number | null): string {
  const l = qrL != null ? qrVersionText(qrL, "L") : "—";
  const m = qrM != null ? qrVersionText(qrM, "M") : "—";
  return `${l} / ${m}`;
}

export function renderMarkerBlock(
  key: string,
  manifests: Map<CodecName, CodecManifest>,
  measurements: MeasurementsFile | null,
  registryFile: RegistryFile,
  registeredWasms: Map<string, RegisteredWasmStats>,
  merkleMeasurements: MerkleMeasurementsFile,
): string {
  if (key === "registry") {
    const lines = [
      "| ID | Name | Canonical | Module | Size (B) | Brotli (B) | Max memory | SHA-256 |",
      "|---:|---|---|---|---|---:|---|---|",
    ];
    for (const entry of registryFile.codecs) {
      const canonical = Boolean(entry.canonical);
      if (entry.builtin) {
        lines.push(
          `| \`${entry.id}\` | \`${entry.name}\` | \`${canonical}\` | built-in (no WASM) | 0 | 0 | 0 B (built-in) | — |`,
        );
      } else {
        const stats = registeredWasms.get(entry.name);
        if (!stats) throw new Error(`missing measured WASM stats for registered codec "${entry.name}"`);
        lines.push(
          `| \`${entry.id}\` | \`${entry.name}\` | \`${canonical}\` | \`${entry.module}\` | ${fmtNum(stats.wasmBytes)} | ${fmtNum(stats.brotliBytes)} | unbounded | \`${stats.sha256}\` |`,
        );
      }
    }
    return lines.join("\n");
  }

  if (key === "all-codecs" || key === "merkle-manifests") {
    const byKey = new Map(merkleMeasurements.domains.map((d) => [d.manifest_key, d]));
    const regManifests = registryFile.merkle?.manifests ?? [];
    const lines = [
      "| Alias | Domain | Manifest Key | Overlay `.br` (KB) | Median `A4(32B)` | `A4(32)/fg-v3` | Manifest SHA-256 |",
      "|---:|---|---|---:|---:|---:|---|",
    ];
    for (const entry of [...regManifests].sort((a, b) => a.alias - b.alias)) {
      const bench = byKey.get(entry.key);
      const ovKb = (entry.overlayBytes / 1024).toFixed(2);
      const a4Cell = bench
        ? `${fmtDec(bench.median_a4_32)} B`
        : entry.key === "ips_eu" && merkleMeasurements.eu_overlay_check
          ? `${fmtNum(merkleMeasurements.eu_overlay_check.ips_eu_32)} B (EU)`
          : "—";
      const ratioCell = bench
        ? `${bench.ratio_a4_32_vs_fg_v3.toFixed(2)}×`
        : entry.key === "ips_eu" && merkleMeasurements.eu_overlay_check
          ? `${merkleMeasurements.eu_overlay_check.delta_bytes} B vs \`ips\``
          : "—";
      lines.push(
        `| \`${entry.alias}\` | \`${entry.domain}\` | \`${entry.key}\` | ${ovKb} | ${a4Cell} | ${ratioCell} | \`${entry.sha256}\` |`,
      );
    }
    return lines.join("\n");
  }

  if (key === "demo-cards") {
    if (!measurements) throw new Error("measurements/codecs.json required for gen:demo-cards");
    const lines = [
      "| Card | Kind | Codec | Card (B) | QR (viewer) | Linked JWE (B) |",
      "|---|---|---|---:|---|---:|",
    ];
    for (const c of measurements.demoCards) {
      const qr = c.isLinkForm ? "link text (`shc2:/b/`)" : c.qrL != null ? qrVersionText(c.qrL, "L") : "—";
      const jwe = c.shlJweBytes != null ? fmtNum(c.shlJweBytes) : "—";
      lines.push(`| ${c.title} | ${c.modeBadge} | \`${c.codecName}\` | ${fmtNum(c.cardBytes)} | ${qr} | ${jwe} |`);
    }
    return lines.join("\n");
  }

  if (key.startsWith("codec-identity:")) {
    const name = key.slice("codec-identity:".length) as CodecName;
    const m = manifests.get(name);
    if (!m) throw new Error(`unknown codec in marker gen:${key}`);
    const addr = m.builtin
      ? `registered (id \`${m.id}\`, built-in)`
      : m.id != null
        ? `registered (id \`${m.id}\`)`
        : "hash-addressed (`0x00 || sha256`)";
    const maxMem = m.builtin
      ? "0 B (built-in, no WASM)"
      : m.declaredMaxMemoryPages != null
        ? `\`${fmtNum(m.declaredMaxMemoryPages)}\` pages (\`${Math.round((m.declaredMaxMemoryPages * 64) / 1024)}\` MiB)`
        : "unbounded";
    const lines = [
      "| Field | Value |",
      "|---|---|",
      `| Name | \`${m.name}\` |`,
      `| Addressing | ${addr} |`,
      ...(m.builtin
        ? [
            `| Runtime | Built-in envelope identity (\`0\` B WASM, zero framing) |`,
            `| Payload | Arbitrary binary bytes (optional UTF-8 FHIR JSON convention) |`,
          ]
        : [
            `| Module | \`${m.module}\` |`,
            `| SHA-256 | \`${m.sha256}\` |`,
            `| Module size | \`${fmtNum(m.wasmBytes)}\` B (\`${fmtNum(m.brotliBytes)}\` B brotli) |`,
            `| Exports | ${m.exports.map((e) => `\`${e}\``).join(", ")} |`,
          ]),
      `| Declared max memory | ${maxMem} |`,
      `| Canonical | \`${m.canonical}\` |`,
      `| FHIR version / Bundle type | \`${m.fhirVersion}\` / \`${m.bundleType ?? "—"}\` |`,
      `| ABI | \`${m.shcInfo.abi}\` (codec version \`${m.shcInfo.version}\`) |`,
    ];
    if (m.preserveOriginalIds) {
      lines.push("| Preserve original IDs | `true` (baseline opt-out exception) |");
    }
    lines.push(`| Samples | \`${m.sampleCount}\` |`);
    return lines.join("\n");
  }

  if (key.startsWith("sizes:")) {
    if (!measurements) throw new Error(`measurements/codecs.json required for gen:${key}`);
    const name = key.slice("sizes:".length) as CodecName;
    if (name === "fhir-generic") {
      const lines = [
        "| Sample | Orig JSON (B) | Prepared JSON (B) | Payload (`resource:N`, B) | Payload (`preserveIds`, B) | Raw DEFLATE (B) | Card (B) | QR (viewer) L / M | Entries |",
        "|---|---:|---:|---:|---:|---:|---:|---|---:|",
      ];
      for (const s of measurements.codecs["fhir-generic"].samples as FhirGenericSampleMeasurement[]) {
        lines.push(
          `| \`${s.name}\` | ${fmtNum(s.origJsonBytes)} | ${fmtNum(s.preparedJsonBytes)} | ${fmtNum(s.payloadBytes)} | ${fmtNum(s.preserveIdsPayloadBytes)} | ${fmtNum(s.rawDeflateBytes)} | ${fmtNum(s.cardBytes)} | ${fmtQrPair(s.qrL, s.qrM)} | ${fmtNum(s.entries)} |`,
        );
      }
      return lines.join("\n");
    }
    const entry = measurements.codecs[name];
    if (!entry) throw new Error(`unknown codec in marker gen:${key}`);
    const lines = [
      "| Sample | Entries | FHIR JSON (B) | Raw DEFLATE (B) | DEFLATE QR L | Payload (B) | Card (B) | Ratio | QR (viewer) L / M |",
      "|---|---:|---:|---:|---|---:|---:|---:|---|",
    ];
    for (const s of entry.samples as DomainSampleMeasurement[]) {
      const defQr = s.deflateQrL != null ? qrVersionText(s.deflateQrL, "L") : "> Version 40";
      lines.push(
        `| \`${s.name}\` | ${fmtNum(s.entries)} | ${fmtNum(s.fhirBytes)} | ${fmtNum(s.deflateBytes)} | ${defQr} | ${fmtNum(s.payloadBytes)} | ${fmtNum(s.cardBytes)} | ${s.ratio.toFixed(1)}× | ${fmtQrPair(s.qrL, s.qrM)} |`,
      );
    }
    return lines.join("\n");
  }

  throw new Error(`unsupported generated marker: <!-- gen:${key} -->`);
}

const GEN_MARKER_RE = /<!--\s*gen:([a-z0-9:_-]+)\s*-->([\s\S]*?)<!--\s*\/gen\s*-->/g;
const GEN_OPEN_RE = /<!--\s*gen:([a-z0-9:_-]+)\s*-->/g;

/** Fills every `<!-- gen:... -->...<!-- /gen -->` block in a Markdown string. */
export function fillMarkdownMarkers(
  text: string,
  filePath: string,
  manifests: Map<CodecName, CodecManifest>,
  measurements: MeasurementsFile | null,
  registryFile: RegistryFile,
  registeredWasms: Map<string, RegisteredWasmStats>,
  merkleMeasurements: MerkleMeasurementsFile,
): { output: string; markerCount: number } {
  const openCount = [...text.matchAll(GEN_OPEN_RE)].length;
  let matchedCount = 0;
  const output = text.replace(GEN_MARKER_RE, (_full, key: string) => {
    matchedCount++;
    const rendered = renderMarkerBlock(
      key,
      manifests,
      measurements,
      registryFile,
      registeredWasms,
      merkleMeasurements,
    );
    return `<!-- gen:${key} -->\n${rendered}\n<!-- /gen -->`;
  });
  if (openCount !== matchedCount) {
    throw new Error(
      `${filePath}: found ${openCount} opening <!-- gen:... --> tags but only ${matchedCount} matching <!-- /gen --> blocks`,
    );
  }
  return { output, markerCount: matchedCount };
}

/** Lists all repository Markdown files eligible for `<!-- gen:... -->` marker processing. */
export function findMarkerMarkdownFiles(root: string = REPO_ROOT): string[] {
  const files: string[] = [];
  const rootReadme = join(root, "README.md");
  if (existsSync(rootReadme)) files.push(rootReadme);

  for (const dir of ["spec", "docs"]) {
    const abs = join(root, dir);
    if (!existsSync(abs)) continue;
    for (const entry of readdirSync(abs).sort()) {
      if (entry.endsWith(".md")) files.push(join(abs, entry));
    }
  }

  for (const name of ALL_CODECS) {
    for (const doc of ["README.md", "FORMAT.md", "MAPPING.md"]) {
      const p = join(root, "codecs", name, doc);
      if (existsSync(p)) files.push(p);
    }
  }
  return files;
}

export async function runGenDocs(mode: "write" | "check", root: string = REPO_ROOT): Promise<{
  ok: boolean;
  diffs: string[];
  manifests: Map<CodecName, CodecManifest>;
  measurements: MeasurementsFile | null;
  merkleMeasurements: MerkleMeasurementsFile;
  registeredWasms: Map<string, RegisteredWasmStats>;
  markersChecked: number;
}> {
  const registryFile = loadRegistryFile(root);
  const registeredWasms = await measureRegisteredWasms(registryFile.codecs, root);
  const merkleMeasurements = loadMerkleMeasurements(root);
  const manifests = loadHistoricalCodecManifests(root);
  const measurements = loadHistoricalMeasurements(root);
  const diffs: string[] = [];

  // 1. Markdown <!-- gen:... --> markers
  let markersChecked = 0;
  for (const file of findMarkerMarkdownFiles(root)) {
    const original = readFileSync(file, "utf8");
    const { output, markerCount } = fillMarkdownMarkers(
      original,
      relative(root, file),
      manifests,
      measurements,
      registryFile,
      registeredWasms,
      merkleMeasurements,
    );
    markersChecked += markerCount;
    if (markerCount === 0) continue;
    if (mode === "write") {
      if (output !== original) writeFileSync(file, output);
    } else if (output !== original) {
      diffs.push(`stale markers in ${relative(root, file)} (run \`bun run docs:gen\`)`);
    }
  }

  // 2. Derived JSON Schema 2020-12 files (codecs/<name>/model.schema.json)
  if (mode === "write") {
    const schemaRes = await runGenSchemas({ write: true, root });
    for (const s of schemaRes.stale) diffs.push(`schema: ${s}`);
    for (const e of schemaRes.errors) diffs.push(`schema: ${e}`);
  }

  return {
    ok: diffs.length === 0,
    diffs,
    manifests,
    measurements,
    merkleMeasurements,
    registeredWasms,
    markersChecked,
  };
}

if (import.meta.main) {
  const args = new Set(Bun.argv.slice(2));
  const mode = args.has("--check") ? "check" : "write";
  const t0 = performance.now();
  const res = await runGenDocs(mode, REPO_ROOT);
  const elapsed = ((performance.now() - t0) / 1000).toFixed(2);
  if (!res.ok) {
    console.error(`docs:gen --check FAILED (${res.diffs.length} issue(s)) in ${elapsed}s:`);
    for (const d of res.diffs) console.error(`  - ${d}`);
    process.exit(1);
  }
  console.log(
    `docs:gen --${mode} OK: ${res.registeredWasms.size} registered WASM(s), ${res.merkleMeasurements.domains_benchmarked} Merkle v1 domains, ${res.markersChecked} markdown marker(s) [${elapsed}s]`,
  );
}
