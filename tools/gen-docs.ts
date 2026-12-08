#!/usr/bin/env bun
/**
 * tools/gen-docs.ts — Generates deterministic codec manifests (`codecs/<name>/codec.json`),
 * live benchmark measurements (`measurements/codecs.json`), and fills `<!-- gen:... -->`
 * markers across repository Markdown documents.
 *
 * Usage:
 *   bun tools/gen-docs.ts --write   (default: writes generated files & fills markers)
 *   bun tools/gen-docs.ts --check   (verifies generated files & markers match disk)
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { brotliCompressSync, constants as zlibConstants } from "node:zlib";
import { pack } from "../src/card.ts";
import { asBufferSource } from "../src/encoding.ts";
import {
  callCodecExport,
  decodeRawBytes,
  encodeCodec,
  encodeRawBytes,
  hex,
  LIMITS,
  parseDecodedOutput,
  RAW_CODEC_INFO,
  readCodecInfo,
  sha256,
} from "../src/host.ts";
import { validateRegistryEntry, type RegistryEntry } from "../src/registry.ts";
import { qrVersionForBytes } from "../src/transport.ts";
import { auditWasm } from "../src/wasm-audit.ts";
import { prepareBundle } from "../codecs/fhir-generic/prepare.ts";
import { stringify, stringifyCardContents } from "../codecs/cycle-log/to-bundle.ts";
import { SAMPLES as CYCLE_LOG_SAMPLES } from "../codecs/cycle-log/sample.ts";
import {
  ALL_CODECS,
  EXTENSION_SPECS,
  FHIR_GENERIC_EXAMPLES,
  RAW_EXAMPLES,
  REPO_ROOT,
  type CodecManifest,
  type CodecName,
  type DemoCardMeasurement,
  type DomainSampleMeasurement,
  type FhirGenericSampleMeasurement,
  type MeasurementsFile,
} from "./codec-catalog.ts";
import { buildDemoIssuer } from "../web/site/demo-issuer.ts";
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

export const FHIR_GENERIC_SAMPLES = FHIR_GENERIC_EXAMPLES;

const utf8 = new TextEncoder();
const decUtf8 = new TextDecoder("utf-8", { fatal: true });

function fmtNum(n: number): string {
  return n.toLocaleString("en-US");
}

function median(xs: number[]): number {
  const s = [...xs].sort((a, b) => a - b);
  return s[s.length >> 1]!;
}

/** Exact QR version for viewer-prefixed card bytes at the given EC level (null if > Version 40). */
export const qrVersionViewer = (byteLen: number, ecLevel: "L" | "M"): number | null =>
  qrVersionForBytes(byteLen, { ecLevel });

async function benchmarkDecode(
  mod: WebAssembly.Module,
  input: Uint8Array,
  runs = 5,
): Promise<{ bytes: Uint8Array; decodeMs: number }> {
  const times: number[] = [];
  let lastBytes: Uint8Array = new Uint8Array(0);
  for (let i = 0; i < runs; i++) {
    const res = await callCodecExport(mod, "shc_decode", input, { maxInputBytes: LIMITS.linkedInputBytes });
    if (res.status !== 0) {
      throw new Error(`shc_decode failed (${res.status}): ${res.text}`);
    }
    lastBytes = res.bytes;
    times.push(res.milliseconds);
  }
  return { bytes: lastBytes, decodeMs: Number(median(times).toFixed(2)) };
}

export function loadRegistryEntries(root: string = REPO_ROOT): RegistryEntry[] {
  const raw = JSON.parse(readFileSync(join(root, "registry.json"), "utf8"));
  if (!raw || !Array.isArray(raw.codecs)) {
    throw new Error("registry.json missing codecs array");
  }
  return raw.codecs.map((entry: unknown) => validateRegistryEntry(entry));
}

function sampleCountFor(name: CodecName): number {
  if (name === "raw") return RAW_EXAMPLES.length;
  if (name === "fhir-generic") return FHIR_GENERIC_SAMPLES.length;
  if (name === "cycle-log") return CYCLE_LOG_SAMPLES.length;
  const ext = EXTENSION_SPECS.find((e) => e.name === name);
  if (!ext) throw new Error(`unknown codec ${name}`);
  return ext.samples.length;
}

/** Builds deterministic `codec.json` manifests for all 16 codecs (built-in `raw` + 15 WASM codecs). */
export async function buildCodecManifests(root: string = REPO_ROOT): Promise<Map<CodecName, CodecManifest>> {
  const registry = loadRegistryEntries(root);
  const regByName = new Map(registry.map((r) => [r.name, r]));
  const manifests = new Map<CodecName, CodecManifest>();

  for (const name of ALL_CODECS) {
    const regEntry = regByName.get(name);
    if (regEntry?.builtin) {
      manifests.set(name, {
        name,
        addressing: "registered",
        id: regEntry.id,
        builtin: true,
        module: "",
        sha256: "",
        wasmBytes: 0,
        brotliBytes: 0,
        exports: [],
        declaredMaxMemoryPages: null,
        canonical: false,
        fhirVersion: RAW_CODEC_INFO.fhirVersion,
        bundleType: RAW_CODEC_INFO.bundleType ?? null,
        hasEncode: true,
        preserveOriginalIds: true,
        shcInfo: RAW_CODEC_INFO,
        sampleCount: sampleCountFor(name),
      });
      continue;
    }
    const moduleRel = `codecs/${name}/${name}.wasm`;
    const wasmBytes = new Uint8Array(readFileSync(join(root, moduleRel)));
    const audit = auditWasm(wasmBytes, { mode: "codec" });
    if (audit.violations.length > 0) {
      throw new Error(`${name}: static WASM audit failed: ${audit.violations.join("; ")}`);
    }
    const compiled = await WebAssembly.compile(wasmBytes);
    const info = await readCodecInfo(compiled);
    if (!info) {
      throw new Error(`${name}: missing required shc_info() export`);
    }
    const exportsList = WebAssembly.Module.exports(compiled)
      .map((e) => e.name)
      .sort();
    const digest = hex(await sha256(wasmBytes));
    const brotliBytes = brotliCompressSync(wasmBytes, {
      params: { [zlibConstants.BROTLI_PARAM_QUALITY]: 6 },
    }).length;
    const manifest: CodecManifest = {
      name,
      addressing: regEntry ? "registered" : "hash-addressed",
      id: regEntry ? regEntry.id : null,
      module: moduleRel,
      sha256: digest,
      wasmBytes: wasmBytes.length,
      brotliBytes,
      exports: exportsList,
      declaredMaxMemoryPages: audit.memoryMaxPages ?? null,
      canonical: Boolean(info.canonical),
      fhirVersion: info.fhirVersion,
      bundleType: info.bundleType ?? null,
      hasEncode: exportsList.includes("shc_encode"),
      preserveOriginalIds: Boolean(info.preserveOriginalIds),
      shcInfo: info,
      sampleCount: sampleCountFor(name),
    };
    manifests.set(name, manifest);
  }
  return manifests;
}

/** Measures all 15 codecs (all showcase samples) and all demo issuer cards live via WASM. */
export async function buildMeasurements(root: string = REPO_ROOT): Promise<MeasurementsFile> {
  const registry = loadRegistryEntries(root);
  const regByName = new Map(registry.map((r) => [r.name, r]));

  // 1. fhir-generic (6 samples)
  const fgId = regByName.get("fhir-generic")!.id;
  const fgWasm = new Uint8Array(readFileSync(join(root, "codecs/fhir-generic/fhir-generic.wasm")));
  const fgMod = await WebAssembly.compile(fgWasm);
  const measureFhirGenericBaseline = async (parsed: { bundle?: any; shlink?: any }): Promise<{
    fhirGenericBytes: number;
    fhirGenericQrL: number | null;
  }> => {
    const preparedBundle = parsed.bundle ? prepareBundle(parsed.bundle, { preserveIds: false }).bundle : undefined;
    const fgInput =
      preparedBundle && parsed.shlink
        ? { bundle: preparedBundle, shlink: parsed.shlink }
        : preparedBundle
          ? { bundle: preparedBundle }
          : { shlink: parsed.shlink! };
    const fgEnc = await encodeCodec(fgMod, fgInput);
    const fgCard = pack({ codec: { id: fgId }, input: fgEnc.bytes });
    return {
      fhirGenericBytes: fgCard.length,
      fhirGenericQrL: qrVersionForBytes(fgCard.length, { ecLevel: "L" }),
    };
  };
  const fgSamples: FhirGenericSampleMeasurement[] = [];
  for (const s of FHIR_GENERIC_SAMPLES) {
    const inputObj = JSON.parse(readFileSync(join(root, s.file), "utf8"));
    const hasBundle = Boolean(inputObj && typeof inputObj === "object" && inputObj.bundle);
    const origBasis = hasBundle ? inputObj.bundle : inputObj;
    const origMinified = utf8.encode(JSON.stringify(origBasis));
    const preparedBundle = hasBundle ? prepareBundle(inputObj.bundle, { preserveIds: false }).bundle : undefined;
    const preparedObj = hasBundle ? { ...inputObj, bundle: preparedBundle } : inputObj;
    const preparedJsonBytes = hasBundle ? utf8.encode(JSON.stringify(preparedBundle)).length : origMinified.length;
    const encDefault = (await encodeCodec(fgMod, preparedObj)).bytes;
    const encPreserve = (await encodeCodec(fgMod, inputObj)).bytes;
    const cardDefault = pack({ codec: { id: fgId }, input: encDefault });
    const cardPreserve = pack({ codec: { id: fgId }, input: encPreserve });
    const rawDeflateBytes = Bun.deflateSync(origMinified, { level: 9 }).length;

    const { bytes: decBytes, decodeMs } = await benchmarkDecode(fgMod, encDefault, 5);
    const parsed = parseDecodedOutput(decUtf8.decode(decBytes), { preserveOriginalIds: true });
    const entries = Array.isArray(parsed.bundle?.entry) ? parsed.bundle.entry.length : 0;
    const fhirBytes = decBytes.length;

    fgSamples.push({
      name: s.name,
      file: s.file,
      origJsonBytes: origMinified.length,
      preparedJsonBytes,
      payloadBytes: encDefault.length,
      preserveIdsPayloadBytes: encPreserve.length,
      rawDeflateBytes,
      deflateQrL: qrVersionForBytes(rawDeflateBytes, { ecLevel: "L" }),
      cardBytes: cardDefault.length,
      preserveIdsCardBytes: cardPreserve.length,
      qrL: qrVersionForBytes(cardDefault.length, { ecLevel: "L" }),
      qrM: qrVersionForBytes(cardDefault.length, { ecLevel: "M" }),
      fhirBytes,
      entries,
      ratio: Number((fhirBytes / cardDefault.length).toFixed(1)),
      decodeMs,
    });
  }

  // 1a. raw (built-in registered id: 1, zero-WASM arbitrary-bytes identity)
  const rawId = regByName.get("raw")!.id;
  const rawSamples: DomainSampleMeasurement[] = [];
  for (const s of RAW_EXAMPLES) {
    const rawText = readFileSync(join(root, s.file), "utf8");
    const enc = encodeRawBytes(rawText);
    const card = pack({ codec: { id: rawId }, input: enc.bytes });
    const times: number[] = [];
    let lastDec = decodeRawBytes(enc.bytes);
    for (let i = 0; i < 5; i++) {
      lastDec = decodeRawBytes(enc.bytes);
      times.push(lastDec.milliseconds);
    }
    const decBytes = lastDec.rawBytes ?? enc.bytes;
    const parsed = { bundle: lastDec.bundle, shlink: lastDec.shlink };
    const entries = Array.isArray(parsed.bundle?.entry) ? parsed.bundle.entry.length : 0;
    const deflateBytes = Bun.deflateSync(asBufferSource(decBytes), { level: 9 }).length;
    const { fhirGenericBytes, fhirGenericQrL } = await measureFhirGenericBaseline(parsed);
    rawSamples.push({
      name: s.name,
      title: s.title,
      file: s.file,
      payloadBytes: enc.bytes.length,
      cardBytes: card.length,
      qrL: qrVersionForBytes(card.length, { ecLevel: "L" }),
      qrM: qrVersionForBytes(card.length, { ecLevel: "M" }),
      fhirBytes: decBytes.length,
      entries,
      deflateBytes,
      deflateQrL: qrVersionForBytes(deflateBytes, { ecLevel: "L" }),
      fhirGenericBytes,
      fhirGenericQrL,
      ratio: Number((decBytes.length / card.length).toFixed(1)),
      decodeMs: Number(median(times).toFixed(2)),
    });
  }

  // 2. cycle-log (20 samples, hash-addressed: 0x00 || sha256(wasm))
  const clWasm = new Uint8Array(readFileSync(join(root, "codecs/cycle-log/cycle-log.wasm")));
  const clSha256 = await sha256(clWasm);
  const clMod = await WebAssembly.compile(clWasm);
  const clSamples: DomainSampleMeasurement[] = [];
  for (const s of CYCLE_LOG_SAMPLES) {
    const enc = await encodeCodec(clMod, stringifyCardContents(s.model));
    const card = pack({ codec: { sha256: clSha256 }, input: enc.bytes });
    const { bytes: decBytes, decodeMs } = await benchmarkDecode(clMod, enc.bytes, 5);
    const parsed = parseDecodedOutput(decUtf8.decode(decBytes));
    const bundleBytes = new TextEncoder().encode(stringify(parsed.bundle));
    const entries = Array.isArray(parsed.bundle?.entry) ? parsed.bundle.entry.length : 0;
    const deflateBytes = Bun.deflateSync(asBufferSource(bundleBytes), { level: 9 }).length;
    const { fhirGenericBytes, fhirGenericQrL } = await measureFhirGenericBaseline(parsed);
    clSamples.push({
      name: s.name,
      title: s.title,
      payloadBytes: enc.bytes.length,
      cardBytes: card.length,
      qrL: qrVersionForBytes(card.length, { ecLevel: "L" }),
      qrM: qrVersionForBytes(card.length, { ecLevel: "M" }),
      fhirBytes: bundleBytes.length,
      entries,
      deflateBytes,
      deflateQrL: qrVersionForBytes(deflateBytes, { ecLevel: "L" }),
      fhirGenericBytes,
      fhirGenericQrL,
      ratio: Number((bundleBytes.length / card.length).toFixed(1)),
      decodeMs,
    });
  }

  // 3. Remaining 13 hash-addressed domain codecs
  const extResults = {} as Record<
    Exclude<CodecName, "raw" | "fhir-generic" | "cycle-log">,
    { samples: DomainSampleMeasurement[] }
  >;
  for (const spec of EXTENSION_SPECS) {
    const wasmBytes = new Uint8Array(readFileSync(join(root, spec.module)));
    const hashBytes = await sha256(wasmBytes);
    const mod = await WebAssembly.compile(wasmBytes);
    const samples: DomainSampleMeasurement[] = [];
    for (const s of spec.samples) {
      const modelText = readFileSync(join(root, s.file), "utf8");
      const enc = await encodeCodec(mod, modelText);
      const card = pack({ codec: { sha256: hashBytes }, input: enc.bytes });
      const { bytes: decBytes, decodeMs } = await benchmarkDecode(mod, enc.bytes, 5);
      const parsed = parseDecodedOutput(decUtf8.decode(decBytes));
      const entries = Array.isArray(parsed.bundle?.entry) ? parsed.bundle.entry.length : 0;
      const deflateBytes = Bun.deflateSync(asBufferSource(decBytes), { level: 9 }).length;
      const { fhirGenericBytes, fhirGenericQrL } = await measureFhirGenericBaseline(parsed);
      samples.push({
        name: s.name,
        title: s.title,
        file: s.file,
        payloadBytes: enc.bytes.length,
        cardBytes: card.length,
        qrL: qrVersionForBytes(card.length, { ecLevel: "L" }),
        qrM: qrVersionForBytes(card.length, { ecLevel: "M" }),
        fhirBytes: decBytes.length,
        entries,
        deflateBytes,
        deflateQrL: qrVersionForBytes(deflateBytes, { ecLevel: "L" }),
        fhirGenericBytes,
        fhirGenericQrL,
        ratio: Number((decBytes.length / card.length).toFixed(1)),
        decodeMs,
      });
    }
    extResults[spec.name as Exclude<CodecName, "raw" | "fhir-generic" | "cycle-log">] = { samples };
  }

  // 4. All 7 demo issuer cards
  const demo = await buildDemoIssuer();
  const fileLengths = new Map(demo.files.map((f) => [f.path, utf8.encode(f.content).length]));
  const demoCards: DemoCardMeasurement[] = demo.cards.map((c) => ({
    id: c.id,
    kind: c.kind,
    modeBadge: c.modeBadge,
    title: c.title,
    codecName: c.codecName,
    cardBytes: c.cardBytes,
    qrL: c.qrL,
    isLinkForm: c.isLinkForm,
    hashPrefix: c.hashPrefix ?? null,
    shlPath: c.shlPath ?? null,
    shlJweBytes: c.shlPath ? (fileLengths.get(c.shlPath) ?? null) : null,
  }));

  return {
    qrForm: "viewer",
    codecs: {
      "raw": { samples: rawSamples },
      "fhir-generic": { samples: fgSamples },
      "cycle-log": { samples: clSamples },
      ...extResults,
    },
    demoCards,
  };
}

/** Strips non-deterministic `decodeMs` fields for stable equality comparison. */
export function stripDecodeTiming(m: MeasurementsFile): unknown {
  const clone = structuredClone(m) as any;
  for (const codec of Object.values(clone.codecs) as { samples: any[] }[]) {
    for (const sample of codec.samples) {
      delete sample.decodeMs;
    }
  }
  return clone;
}

function fmtQrPair(qrL: number | null, qrM: number | null): string {
  const l = qrL != null ? qrVersionText(qrL, "L") : "—";
  const m = qrM != null ? qrVersionText(qrM, "M") : "—";
  return `${l} / ${m}`;
}

export function renderMarkerBlock(
  key: string,
  manifests: Map<CodecName, CodecManifest>,
  measurements: MeasurementsFile,
  registry: RegistryEntry[],
): string {
  if (key === "registry") {
    const lines = [
      "| ID | Name | Canonical | Module | Size (B) | Brotli (B) | Max memory | SHA-256 |",
      "|---:|---|---|---|---|---:|---|---|",
    ];
    for (const entry of registry) {
      const m = manifests.get(entry.name as CodecName);
      if (!m) throw new Error(`registry entry "${entry.name}" has no manifest`);
      const maxMem = m.builtin
        ? "0 B (built-in)"
        : m.declaredMaxMemoryPages != null
          ? `${fmtNum(m.declaredMaxMemoryPages)} pages (${Math.round((m.declaredMaxMemoryPages * 64) / 1024)} MiB)`
          : "unbounded";
      const modCol = m.builtin ? "built-in (no WASM)" : `\`${m.module}\``;
      const shaCol = m.builtin ? "—" : `\`${m.sha256}\``;
      lines.push(
        `| \`${entry.id}\` | \`${entry.name}\` | \`${m.canonical}\` | ${modCol} | ${fmtNum(m.wasmBytes)} | ${fmtNum(m.brotliBytes)} | ${maxMem} | ${shaCol} |`,
      );
    }
    return lines.join("\n");
  }

  if (key === "all-codecs") {
    const lines = [
      "| Name | Addressing | Canonical | FHIR | Bundle type | Size (B) | Brotli (B) | Max memory | Samples |",
      "|---|---|---|---|---|---:|---:|---|---:|",
    ];
    for (const name of ALL_CODECS) {
      const m = manifests.get(name)!;
      const addr = m.id != null ? `registered (id \`${m.id}\`)` : "hash-addressed";
      const maxMem =
        m.declaredMaxMemoryPages != null
          ? `${fmtNum(m.declaredMaxMemoryPages)} pages (${Math.round((m.declaredMaxMemoryPages * 64) / 1024)} MiB)`
          : "unbounded";
      lines.push(
        `| \`${m.name}\` | ${addr} | \`${m.canonical}\` | \`${m.fhirVersion}\` | \`${m.bundleType ?? "—"}\` | ${fmtNum(m.wasmBytes)} | ${fmtNum(m.brotliBytes)} | ${maxMem} | ${m.sampleCount} |`,
      );
    }
    return lines.join("\n");
  }

  if (key === "demo-cards") {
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
    const name = key.slice("sizes:".length) as CodecName;
    if (name === "fhir-generic") {
      const lines = [
        "| Sample | Orig JSON (B) | Prepared JSON (B) | Payload (`resource:N`, B) | Payload (`preserveIds`, B) | Raw DEFLATE (B) | Card (B) | QR (viewer) L / M | Entries |",
        "|---|---:|---:|---:|---:|---:|---:|---|---:|",
      ];
      for (const s of measurements.codecs["fhir-generic"].samples) {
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
  measurements: MeasurementsFile,
  registry: RegistryEntry[],
): { output: string; markerCount: number } {
  const openCount = [...text.matchAll(GEN_OPEN_RE)].length;
  let matchedCount = 0;
  const output = text.replace(GEN_MARKER_RE, (_full, key: string) => {
    matchedCount++;
    const rendered = renderMarkerBlock(key, manifests, measurements, registry);
    return `<!-- gen:${key} -->\n${rendered}\n<!-- /gen -->`;
  });
  if (openCount !== matchedCount) {
    throw new Error(`${filePath}: found ${openCount} opening <!-- gen:... --> tags but only ${matchedCount} matching <!-- /gen --> blocks`);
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
  measurements: MeasurementsFile;
  markersChecked: number;
}> {
  const registry = loadRegistryEntries(root);
  const manifests = await buildCodecManifests(root);
  const measurements = await buildMeasurements(root);
  const diffs: string[] = [];

  // 1. codecs/<name>/codec.json
  for (const name of ALL_CODECS) {
    const target = join(root, "codecs", name, "codec.json");
    const want = JSON.stringify(manifests.get(name), null, 2) + "\n";
    if (mode === "write") {
      if (!existsSync(target) || readFileSync(target, "utf8") !== want) {
        writeFileSync(target, want);
      }
    } else {
      if (!existsSync(target)) {
        diffs.push(`missing ${relative(root, target)}`);
      } else if (readFileSync(target, "utf8") !== want) {
        diffs.push(`stale ${relative(root, target)}`);
      }
    }
  }

  // 2. measurements/codecs.json
  const measPath = join(root, "measurements", "codecs.json");
  const measJson = JSON.stringify(measurements, null, 2) + "\n";
  if (mode === "write") {
    mkdirSync(dirname(measPath), { recursive: true });
    writeFileSync(measPath, measJson);
  } else {
    if (!existsSync(measPath)) {
      diffs.push(`missing ${relative(root, measPath)}`);
    } else {
      const diskObj = JSON.parse(readFileSync(measPath, "utf8")) as MeasurementsFile;
      // Validate decodeMs values exist and are finite non-negative numbers
      for (const [codecName, entry] of Object.entries(diskObj.codecs ?? {})) {
        for (const s of (entry as { samples: any[] }).samples ?? []) {
          if (typeof s.decodeMs !== "number" || !Number.isFinite(s.decodeMs) || s.decodeMs < 0) {
            diffs.push(`measurements/codecs.json: ${codecName}/${s.name} has invalid decodeMs`);
          }
        }
      }
      const diskStable = JSON.stringify(stripDecodeTiming(diskObj));
      const wantStable = JSON.stringify(stripDecodeTiming(measurements));
      if (diskStable !== wantStable) {
        diffs.push(`stale ${relative(root, measPath)} (run \`bun run docs:gen\`)`);
      }
    }
  }

  // 3. Markdown <!-- gen:... --> markers
  let markersChecked = 0;
  for (const file of findMarkerMarkdownFiles(root)) {
    const original = readFileSync(file, "utf8");
    const { output, markerCount } = fillMarkdownMarkers(original, relative(root, file), manifests, measurements, registry);
    markersChecked += markerCount;
    if (markerCount === 0) continue;
    if (mode === "write") {
      if (output !== original) writeFileSync(file, output);
    } else if (output !== original) {
      diffs.push(`stale markers in ${relative(root, file)} (run \`bun run docs:gen\`)`);
    }
  }

  // 4. Derived JSON Schema 2020-12 files (codecs/<name>/model.schema.json)
  if (mode === "write") {
    const schemaRes = await runGenSchemas({ write: true, root });
    for (const s of schemaRes.stale) diffs.push(`schema: ${s}`);
    for (const e of schemaRes.errors) diffs.push(`schema: ${e}`);
  }

  return { ok: diffs.length === 0, diffs, manifests, measurements, markersChecked };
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
    `docs:gen --${mode} OK: ${ALL_CODECS.length} codec manifests, measurements/codecs.json (${res.measurements.demoCards.length} demo cards), ${res.markersChecked} markdown marker(s) [${elapsed}s]`,
  );
}
