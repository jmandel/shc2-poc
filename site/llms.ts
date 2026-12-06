// Generates llms.txt and llms-full.txt for coding agents at build time.
//   bun site/llms.ts                writes site/dist/llms.txt and site/dist/llms-full.txt
//   import { buildLlms } from "./llms.ts"   used by site/build.ts
//
// Everything dynamic (WASM byte sizes, SHA-256 hashes, QR version budgets, live field/enum
// summaries, sample measurements, and spec/doc links) is read directly from codecs/*/codec.json,
// measurements/codecs.json, spec/*.md, and docs/*.md so llms.txt cannot drift.

import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { hex, sha256 } from "../src/host.ts";
import { capacity } from "./shared/qrfit.ts";
import { VIEWER, SCHEME } from "../src/transport.ts";
import { docList } from "./docs.ts";
import { REPO } from "./nav.ts";
import { measureExtensions, type MeasuredExtensionCodec } from "./extensions.ts";
import { buildDemoIssuer, type DemoIssuerBundle } from "./demo-issuer.ts";
import {
  formatWasmSize,
  loadCodecManifest,
  loadMeasurements,
  type HashAddressedCodecEntry,
} from "./codecs-page.ts";
import { ML_DSA_65_WASM_SHA256 } from "../verify/verifier.ts";
import { discoverFshProfileCodecs, type DiscoveredFshProfileCodec } from "./profiles-page.ts";
import type { PersonaRow } from "./home.ts";

const root = join(import.meta.dir, "..");
const SITE = VIEWER.replace(/#$/, ""); // https://lab.smarthealth.cards/

export interface PublishedCodec {
  id: number;
  name: string;
  sha256: string;
  bytes: number;
  summary: string;
  module: string;
  moduleBySha256: string;
}

type SchemaNode = Record<string, any>;

function enumValues(defs: Record<string, SchemaNode>, name: string): string {
  const n = defs[name];
  if (!n) return "";
  const opts = (n.oneOf ?? n.anyOf ?? []) as SchemaNode[];
  return opts
    .filter((o) => o.const !== undefined)
    .map((o) => `\`${o.const}\``)
    .join(", ");
}

function buildFieldCheatSheet(schema: SchemaNode): string {
  const props = (schema.properties ?? {}) as Record<string, SchemaNode>;
  const defs = (schema.$defs ?? {}) as Record<string, SchemaNode>;
  const groups: { title: string; keys: string[] }[] = [
    { title: "Card metadata (all optional; `{}` is valid)", keys: ["exportedAt", "reduced", "patient", "source"] },
    { title: "Whole-record context & history", keys: ["conditions", "intervals", "procedures", "answers"] },
    {
      title: "Built-in daily series (uniform `{ date, ... }[]` entry arrays using FHIR `DateTime`; omitted date = not recorded)",
      keys: [
        "bleeding", "volume", "pain", "symptoms",
        "bbt", "skinTemp", "mucus", "ovulationTest", "progesteroneTest", "pregnancyTest", "sex",
        "mood", "energy", "sleep", "pill", "medications",
      ],
    },
    { title: "Extensibility", keys: ["custom"] },
  ];
  const req = new Set<string>(schema.required ?? []);
  const lines: string[] = [];
  for (const g of groups) {
    lines.push(`### ${g.title}`);
    for (const k of g.keys) {
      const n = props[k];
      if (!n) continue;
      const firstSentence = String(n.description ?? n.title ?? "").split(/(?<=\.)\s/)[0] ?? "";
      lines.push(`- \`${k}\`${req.has(k) ? " **(required)**" : ""}: ${firstSentence}`);
    }
    lines.push("");
  }
  lines.push("### Built-in enum values (quick reference)");
  const enums: [string, string][] = [
    ["Bleeding", "bleeding[].value"],
    ["SymptomKind", "symptoms[].value"],
    ["MedicationKind", "medications[].code"],
    ["ConditionKind", "conditions[].code"],
    ["ExcludeReason", "bbt/skinTemp entries[].excludeReason"],
    ["TemperatureUnit", "bbt/skinTemp unit"],
    ["SkinTempKind", "skinTemp kind"],
    ["Mucus", "mucus[].value"],
    ["OvulationTest", "ovulationTest[].value"],
    ["TestResult", "progesteroneTest[].value / pregnancyTest[].value"],
    ["Sex", "sex[].value"],
    ["Mood", "mood[].value"],
    ["Energy", "energy[].value"],
    ["PillLog", "pill[].value"],
    ["MedStatus", "medications[].status"],
    ["ConditionStatus", "conditions[].status"],
    ["IntervalKind", "intervals[].kind"],
    ["ProcedureKind", "procedures[].code"],
    ["Question", "answers[].question"],
  ];
  for (const [defName, slot] of enums) {
    const vals = enumValues(defs, defName);
    if (vals) lines.push(`- **${defName}** (${slot}): ${vals}`);
  }
  lines.push(
    `- **Escapes & \`CodeableConcept\`:** Every coded slot accepts either its readable built-in keyword or any FHIR R4 \`CodeableConcept\` (\`{ coding: [{ system, code, display? }], text? }\` or text-only \`{ text }\`). Built-in keywords expand on decode to canonical SNOMED CT / LOINC / \`cycle-log\` codings; for non-built-in escape concepts, \`display\` and \`text\` are preserved for offline readability.`,
  );
  lines.push(
    `- **\`CustomSeries.valueType\` & \`CustomComponent.valueType\`:** \`"boolean"\` (\`Observation.valueBoolean\`), \`"coded"\` (\`Observation.valueCodeableConcept\`), \`"quantity"\` (\`Observation.valueQuantity\` decimal in UCUM \`unit\`, ≤ 6 decimals), or \`"components"\` (\`Observation.component[]\`, series-level only).`,
  );
  return lines.join("\n");
}

const fmtBytes = (n: number) =>
  n >= 1_000_000 ? `${(n / 1_000_000).toFixed(2)} MB` : n >= 10_000 ? `${Math.round(n / 1000)} KB` : `${n.toLocaleString("en-US")} B`;

function optionalCodecLlmsUrls(name: string): string {
  const parts: string[] = [];
  if (existsSync(join(root, "codecs", name, "budget.ts"))) {
    parts.push(` · Budget: ${SITE}codecs/${name}/budget.ts.txt`);
  }
  if (existsSync(join(root, "codecs", name, "from-bundle.ts"))) {
    parts.push(` · Projection: ${SITE}codecs/${name}/from-bundle.ts.txt`);
  }
  if (existsSync(join(root, "codecs", name, "profiles", "profiles.json"))) {
    parts.push(` · Profiles: ${SITE}codecs/${name}/profiles/ (${SITE}codecs/${name}/profiles/profiles.json)`);
  }
  return parts.join("");
}

function buildHashAddressedSection(opts: {
  cycleLog: { sha256: string; bytes: number; moduleBySha256: string; minCard: number; maxCard: number; sampleCount: number };
  extensions: MeasuredExtensionCodec[];
}): string {
  const { cycleLog, extensions } = opts;
  const ipsFull = loadCodecManifest("ips-full");
  const ipsSize = ipsFull ? formatWasmSize(ipsFull.wasmBytes) : "multi-MiB";
  const clManifest = loadCodecManifest("cycle-log");
  const clWasmBytes = clManifest?.wasmBytes ?? cycleLog.bytes;
  const totalDomainCount = 1 + extensions.length;

  const rows = [
    `| \`cycle-log\` | ${formatWasmSize(clWasmBytes)} (${clWasmBytes.toLocaleString("en-US")} B) | ${cycleLog.minCard.toLocaleString("en-US")}–${cycleLog.maxCard.toLocaleString("en-US")} B | \`${cycleLog.sha256}\` | ${SITE}codecs/cycle-log/ | ${cycleLog.sampleCount} samples (see below) |`,
    ...extensions.map((ext) => {
      const m = loadCodecManifest(ext.name);
      const wasmBytes = m?.wasmBytes ?? ext.wasmBytes;
      const minCard = Math.min(...ext.samples.map((s) => s.cardBytes));
      const maxCard = Math.max(...ext.samples.map((s) => s.cardBytes));
      const sampleNames = ext.samples.map((s) => `\`${s.name}\``).join(", ");
      return `| \`${ext.name}\` | ${formatWasmSize(wasmBytes)} (${wasmBytes.toLocaleString("en-US")} B) | ${minCard.toLocaleString("en-US")}–${maxCard.toLocaleString("en-US")} B | \`${ext.sha256}\` | ${SITE}codecs/${ext.name}/ | ${sampleNames} |`;
    }),
  ];
  const bullets = [
    `- **\`cycle-log\` (Menstrual Cycle & Health Log)** — Canonical adaptive range coder + dominant grids + \`shc2-codec-kit::strpool\` spanning up to 10,000 days. WASM (${formatWasmSize(clWasmBytes)}, ${clWasmBytes.toLocaleString("en-US")} B): ${SITE}${cycleLog.moduleBySha256} · Hub: ${SITE}codecs/cycle-log/ · Format: ${SITE}codecs/cycle-log/format/ · Mapping: ${SITE}codecs/cycle-log/mapping/ · Model: ${SITE}codecs/cycle-log/model.d.ts.txt · Schema: ${SITE}codecs/cycle-log/model.schema.json${optionalCodecLlmsUrls("cycle-log")}`,
    ...extensions.map((ext) => {
      const m = loadCodecManifest(ext.name);
      const wasmBytes = m?.wasmBytes ?? ext.wasmBytes;
      return `- **\`${ext.name}\` (${ext.title})** — ${ext.paradigm}. WASM (${formatWasmSize(wasmBytes)}, ${wasmBytes.toLocaleString("en-US")} B): ${SITE}${ext.moduleBySha256} · Hub: ${SITE}codecs/${ext.name}/ · Format: ${SITE}codecs/${ext.name}/format/ · Mapping: ${SITE}codecs/${ext.name}/mapping/ · Model: ${SITE}codecs/${ext.name}/model.d.ts.txt · Schema: ${SITE}codecs/${ext.name}/model.schema.json${optionalCodecLlmsUrls(ext.name)}`;
    }),
  ];
  return `---

## Hash-Addressed Domain Codecs (${totalDomainCount} Domains, \`0x00 || sha256(wasm)\`)

All ${totalDomainCount} domain codecs — \`cycle-log\` plus ${extensions.length} clinical domains — deploy without central registration, addressed directly by SHA-256 (\`pack({ codec: { sha256 }, input })\`, 33-byte header + 2-byte SHA-256 check). Readers fetch the module from \`${SITE}codecs/sha256/<hex>.wasm\`, verify its SHA-256 digest, and run it in the same sandbox (including \`ips-full\`, embedding 732,411 active concepts across 10 clinical terminologies in a ${ipsSize} zero-import WASM with optional embedded SMART Health Links):

| Codec | WASM Size | Card Size Range | SHA-256 | Hub URL | Samples |
|---|---:|---:|---|---|---|
${rows.join("\n")}

${bullets.join("\n")}
`;
}

function buildAuthAndDemoSection(opts: {
  demo?: DemoIssuerBundle;
  verifierBytes: number;
}): string {
  const { demo, verifierBytes } = opts;
  const ipsFull = loadCodecManifest("ips-full");
  const ipsSize = ipsFull ? formatWasmSize(ipsFull.wasmBytes) : "6.67 MiB";

  const demoCardTable = demo?.cards.length
    ? [
        "",
        `### Live Demo Issuer Cards (${demo.cards.length} cards, issuer \`${demo.issuer}\`, \`kid\` \`${demo.kid}\`)`,
        "",
        "| ID | Pattern | Codec | Card Size | Transport | Notes |",
        "|---|---|---|---:|---|---|",
        ...demo.cards.map((c) => {
          const transport = c.isLinkForm
            ? `Link (\`${SCHEME}b/\`)`
            : c.qrL != null
              ? `Version ${c.qrL}-L`
              : "QR";
          const notes = [
            c.title,
            c.hashPrefix ? `bucket \`.well-known/shc2-hashes/${c.hashPrefix}.json\`` : "",
            c.shlPath ? `SHL \`${c.shlPath}\`` : "",
          ]
            .filter(Boolean)
            .join(" — ");
          return `| \`${c.id}\` | ${c.modeBadge} | \`${c.codecName}\` | ${c.cardBytes.toLocaleString("en-US")} B | ${transport} | ${notes} |`;
        }),
      ].join("\n")
    : "";

  const bucketPaths = demo?.files
    .filter((f) => f.path.startsWith(".well-known/shc2-hashes/"))
    .map((f) => `\`${f.path}\``)
    .join(", ");
  const shlPaths = demo?.files
    .filter((f) => f.path.startsWith("demo-shl/"))
    .map((f) => `\`${f.path}\``)
    .join(", ");

  return `---

## CODEC-ABI v0.2, Post-Quantum Auth, Linked Records & Reader Rules (D1–D3)

1. **Card contents (\`{ bundle?, shlink? }\`):** \`shc_decode()\` returns either a bare FHIR \`Bundle\` or a card contents object \`{ "bundle"?: Bundle, "shlink"?: EmbeddedLink }\` containing at least one of \`bundle\` (offline FHIR preview/record) or \`shlink\` (\`{ url, key, exp?, flag?, label?, v? }\` for summaries with links or link-only cards).
2. **Mandatory \`shc_info() -> i32\` metadata export:** Returns a 12-byte result record (\`status = 0\`, \`out_len <= 4096\`) with UTF-8 JSON declaring \`abi\`, \`name\`, \`version\`, \`fhirVersion\`, \`bundleType\`, \`canonical\`, \`hasEncode\`, \`maxMemoryPages\`, and optional \`profileHints\` / \`preserveOriginalIds\`.
3. **Worker isolation & configurable host policy limits (\`src/worker-host.ts\`, \`spec/codec-abi.md\`):**
   - Recommended mobile web viewer defaults: \`2,000 ms\` Worker timeout (\`LIMIT\` on timeout, \`MALFORMED\` on trap), \`64 MiB\` (\`1,024\` pages) linear memory ceiling, \`16 MiB\` max module size (accommodating \`ips-full\` at ${ipsSize}), \`4,096 B\` max QR/link input, \`16 MiB\` max linked-record input, \`32 MiB\` max decoded output, and \`32 MiB\` max SHL inflate cap.
   - Static audit (\`src/wasm-audit.ts\`): 0 host imports, 0 floats, 0 SIMD/threads, no start function, no table bulk-memory instructions (\`0xFC 12..14\`), and declared memory max within host policy.
4. **Composable algorithm-agile authentication wrappers (\`0x80 0x00\` sentinel, \`spec/card.md\` & \`spec/auth.md\`):**
   - **Unsigned card:** \`card_body || check(2 B)\`.
   - **Hash-listed card (\`0x80 0x00 0x01\`, \`ENVELOPE_HASH_LISTED\`):** \`0x80 0x00 0x01 || iss_len(1 B) || iss_utf8 || salt(16 B) || card_body || check(2 B)\` (~41 B overhead). Checks \`SHA-256("shc2-hash-v1\\0" || salt || card_body)\` against \`ML-DSA-65\`-signed buckets at \`<iss>/.well-known/shc2-hashes/<4-hex>.json\` (requiring \`typ: "shc2-hash-bucket+jwt"\`, \`iss\`, \`prefix\`, \`iat\`, and \`hashes\`).
   - **Signed card (\`0x80 0x00 0x02\`, \`ENVELOPE_SIGNED\`):** \`0x80 0x00 0x02 || alg_id(1 B) || key_ref || bind_kind(1 B) [|| bound_card_sha256(32 B)] || sig_len(LEB128) || sig || card_body || check(2 B)\`. \`bind_kind = 0x00\` is standalone; \`bind_kind = 0x01\` (\`BIND_TO_CARD\`) commits to \`SHA-256(scanned_card_body)\`. Signed over \`"shc2-sig-v1\\0" || alg_id || key_ref_bytes || bind_bytes || card_body\` and verified **before** any codec runs:
     - \`AUTH_ALG.ML_DSA_65 = 1\` (**post-quantum**, default for links/files/linked records): FIPS 204 \`ML-DSA-65\`, \`3,309 B\` signature (~+3,347 B wrapper), matches \`kty: "AKP"\` / \`alg: "ML-DSA-65"\` JWKS keys.
     - \`AUTH_ALG.ES384 = 4\` (**classical transitional**, offline inline QR option): ECDSA P-384 / SHA-384, \`96 B\` raw IEEE P1363 \`r || s\` signature (~+134 B wrapper), native WebCrypto, matches \`kty: "EC"\` / \`crv: "P-384"\` JWKS keys. Explicitly labeled classical transitional (not quantum-resistant); PQ-only readers restrict \`verifyCardInline(..., { allowedAlgs: [AUTH_ALG.ML_DSA_65] })\` (disallowed algorithms return \`status: "unsupported-alg"\`, D2 caution state #7), and \`InlineVerifyResult.postQuantum\` flags whether the verified signature is post-quantum.
   - **Mixed issuer JWKS (\`/.well-known/jwks.json\`):** May publish both \`kty: "AKP"\` (\`alg: "ML-DSA-65"\`) and \`kty: "EC"\` (\`crv: "P-384"\`, \`alg: "ES384"\`) keys; readers match strictly by \`alg_id\` + \`key_ref\`.
   - **Linked records (\`spec/linked-records.md\`):** AES-256-GCM encrypted SHL JWE containing a raw binary signed \`application/shc2\` card bound to the scanned card via \`BIND_TO_CARD\`. Supports **Direct mode** (\`flag: "U"\`, static \`GET\`, never \`zip: "DEF"\` on \`application/shc2\`) and **Manifest mode** (\`POST\` returning \`{ files: [{ contentType: "application/shc2", location | embedded }, ...] }\`, passcodes \`P\`, multi-file manifests).
5. **Reader check order, D2 trust states & D3 refusals (\`spec/reader.md\`):** Authenticate before running any codec (D1); classify every card into one of 11 exact trust states with non-dismissible loud banners and explicit warned clicks on failed cards (D2); refuse outright only invalid transport, bad 2-byte checks, malformed/reserved tags, failed pin/audit/limits, or broken SHL decryption (D3).
6. **Policy-pinned verifier fallback (\`VERIFY-ABI v0.1\`):** \`verify/ml-dsa-65.wasm\` (${verifierBytes.toLocaleString("en-US")} bytes, zero imports, zero floats, pinned SHA-256 \`${ML_DSA_65_WASM_SHA256}\`), exporting \`memory\`, \`shc_alloc\`, and \`shc_verify\`.

### Live Demo Issuer Endpoints

- **Normative specifications:** ${SITE}spec/auth/ · ${SITE}spec/linked-records/ · ${SITE}spec/reader/
- **Interactive trust demos (including broken cards):** ${SITE}learn/trust/
- **Issuer mixed JWKS (\`kty: "AKP"\` \`ML-DSA-65\` + \`kty: "EC"\` \`P-384\` \`ES384\`):** ${SITE}.well-known/jwks.json${demo ? ` (\`ML-DSA-65 kid\`: \`${demo.kid}\`)` : ""}
- **Policy-pinned \`ML-DSA-65\` WASM verifier:** ${SITE}verify/ml-dsa-65.wasm (${verifierBytes.toLocaleString("en-US")} B, SHA-256 \`${ML_DSA_65_WASM_SHA256}\`)
- **Signed hash buckets:** ${bucketPaths || `\`${SITE}.well-known/shc2-hashes/<4-hex>.json\``}
- **Encrypted \`application/shc2\` linked records:** ${shlPaths || `\`${SITE}demo-shl/<slug>.jwe\``}${demoCardTable}
`;
}

export function buildLlms(opts: {
  published: PublishedCodec[];
  cycleLog?: HashAddressedCodecEntry;
  rows?: PersonaRow[];
  extensions?: MeasuredExtensionCodec[];
  demo?: DemoIssuerBundle;
  fshProfileCodecs?: DiscoveredFshProfileCodec[];
  cycleLogProfiles?: { profileCount: number; valueSetCount: number };
}): { llms: string; llmsFull: string } {
  const fshProfileCodecs = opts.fshProfileCodecs ?? discoverFshProfileCodecs();
  const includeFallbackCycleLog = !fshProfileCodecs.some((c) => c.codec === "cycle-log");
  const clProfileCount = opts.cycleLogProfiles?.profileCount ?? 38;
  const clValueSetCount = opts.cycleLogProfiles?.valueSetCount ?? 22;
  const closedProfilesBullets = [
    ...fshProfileCodecs.map((c) => {
      const vsNote = c.valueSetCount > 0 ? ` + ${c.valueSetCount} ValueSets` : "";
      return `  - \`${c.codec}\` (${c.profileCount} FSH-compiled closed profiles on ${c.baseIgLabel}${vsNote}): ${SITE}codecs/${c.codec}/profiles/ · Manifest: ${SITE}codecs/${c.codec}/profiles/profiles.json · Bundle Profile JSON: ${SITE}StructureDefinition/${c.closedBundleId}.json`;
    }),
    ...(includeFallbackCycleLog
      ? [
          `  - \`cycle-log\` (${clProfileCount} model-generated closed R4 profiles + ${clValueSetCount} ValueSets): ${SITE}codecs/cycle-log/profiles/ · Index: ${SITE}codecs/cycle-log/profiles/index.json`,
        ]
      : []),
  ].join("\n");
  const profileSuiteNamesMd = [
    ...fshProfileCodecs.map((c) => `\`${c.codec}\``),
    ...(includeFallbackCycleLog ? ["`cycle-log`"] : []),
  ].join(", ");
  const totalProfileSuites = fshProfileCodecs.length + (includeFallbackCycleLog ? 1 : 0);
  const fhirGeneric = opts.published.find((c) => c.name === "fhir-generic") ?? opts.published[0]!;
  const fgId = fhirGeneric.id;
  const fgHex = `0x${fgId.toString(16).padStart(2, "0")}`;

  const clWasmRaw = opts.cycleLog ? null : readFileSync(join(root, "codecs/cycle-log/cycle-log.wasm"));
  const clSha256 = opts.cycleLog?.sha256 ?? createHash("sha256").update(clWasmRaw!).digest("hex");
  const clBytes = opts.cycleLog?.bytes ?? clWasmRaw!.length;
  const clModuleBySha256 = opts.cycleLog?.moduleBySha256 ?? `codecs/sha256/${clSha256}.wasm`;

  const measurements = loadMeasurements();
  const cycleSamples = measurements.codecs["cycle-log"]?.samples ?? [];
  const clMinCard = cycleSamples.length ? Math.min(...cycleSamples.map((s) => s.cardBytes)) : 50;
  const clMaxCard = cycleSamples.length ? Math.max(...cycleSamples.map((s) => s.cardBytes)) : 2005;
  const clMinFhir = cycleSamples.length ? Math.min(...cycleSamples.map((s) => s.fhirBytes)) : 3000;
  const clMaxFhir = cycleSamples.length ? Math.max(...cycleSamples.map((s) => s.fhirBytes)) : 1_133_578;
  const extList = opts.extensions ?? [];
  const extCount = extList.length;
  const domainCount = 1 + extCount;
  const totalCodecCount = opts.published.length + domainCount;
  const extNamesMd = extList.map((e) => `\`${e.name}\``);
  const extNamesSentence =
    extNamesMd.length > 1
      ? `${extNamesMd.slice(0, -1).join(", ")}, and ${extNamesMd.at(-1)}`
      : (extNamesMd[0] ?? "domain codecs");

  const fgManifest = loadCodecManifest("fhir-generic");
  const clManifest = loadCodecManifest("cycle-log");
  const verifierBytes = readFileSync(join(root, "verify/ml-dsa-65.wasm")).length;
  const demoSignerBytes = readFileSync(join(root, "verify/ml-dsa-65-demo-signer.wasm")).length;
  const schema = JSON.parse(readFileSync(join(root, "codecs/cycle-log/model.schema.json"), "utf8")) as SchemaNode;
  const modelDts = readFileSync(join(root, "codecs/cycle-log/model.d.ts"), "utf8");
  const docs = docList();

  const cap22Bare = capacity(22, "bare");
  const cap22Viewer = capacity(22, "viewer");
  const cap25Bare = capacity(25, "bare");
  const cap25Viewer = capacity(25, "viewer");
  const cap30Bare = capacity(30, "bare");
  const cap30Viewer = capacity(30, "viewer");
  const cap40Bare = capacity(40, "bare");
  const cap40Viewer = capacity(40, "viewer");

  const sampleTable = opts.rows?.length
    ? [
        "| Sample | Card bytes | QR (viewer link) | FHIR JSON | Model URL |",
        "|---|---:|---|---:|---|",
        ...opts.rows.map(
          (r) =>
            `| \`${r.name}\` | ${r.cardBytes.toLocaleString("en-US")} B | ${r.qrL ? `Version ${r.qrL}-L` : "over Version 40-L"} | ${fmtBytes(r.bundleBytes)} | ${SITE}codecs/cycle-log/examples/${r.name}.model.json |`,
        ),
      ].join("\n")
    : "";

  const fhirGenericArtifactBlock = fhirGeneric
    ? `- **\`fhir-generic\` WASM (registry id \`${fhirGeneric.id}\`, \`${fgHex}\` — universal multi-FHIR-version R4/R4B/R5/R6 + embedded link baseline):** ${SITE}${fhirGeneric.module}
  - Size: **${fhirGeneric.bytes.toLocaleString("en-US")} bytes** (${formatWasmSize(fhirGeneric.bytes)}${fgManifest ? `, ${formatWasmSize(fgManifest.brotliBytes)} brotli` : ""}, zero imports, zero floats, max ${fgManifest?.declaredMaxMemoryPages ?? 512} pages)
  - SHA-256: \`${fhirGeneric.sha256}\`
  - Immutable URL by hash: ${SITE}${fhirGeneric.moduleBySha256}
  - Hub: ${SITE}codecs/fhir-generic/ · Format: ${SITE}codecs/fhir-generic/format/ · Mapping: ${SITE}codecs/fhir-generic/mapping/ · Model: ${SITE}codecs/fhir-generic/model.d.ts.txt · Schema: ${SITE}codecs/fhir-generic/model.schema.json${optionalCodecLlmsUrls("fhir-generic")} · Dictionary: ${SITE}codecs/fhir-generic/fhir112k.dict
  - Interactive browser Compose tool: ${SITE}compose/
`
    : "";

  const specDocLinks = docs
    .filter((d) => d.group === "spec")
    .map((d) => `- [${d.label}](${SITE}${d.out})${d.cap ? ` (${d.cap})` : ""}: ${d.line}`)
    .join("\n");

  const learnDocLinks = docs
    .filter((d) => d.group === "learn" && !d.out.startsWith("build/"))
    .map((d) => `- [${d.label}](${SITE}${d.out}): ${d.line}`)
    .join("\n");

  const llms = `# SMART Health Cards Lab (\`lab.smarthealth.cards\`)

> Offline, server-free sharing of clinical FHIR records in a single phone-scannable QR code. The experimental registry publishes **${opts.published.length} registered baseline codec** (with a mandatory \`sha256\` pin in \`registry.json\`) plus **${domainCount} hash-addressed domain codecs** (\`0x00 || sha256(wasm)\`, needing no central registry — **${totalCodecCount} codecs total**):
> - **\`fhir-generic\` (sole registered codec, registry id \`${fgId}\`, \`${fgHex}\`, \`codecs/${fgId}.wasm\`):** Universal, FHIR-version-agnostic (**R4 / R4B / R5 / R6**) FHIR Bundle + native embedded SMART Health Link baseline using Zstd + a trained 112 KiB multi-version FHIR dictionary (\`fhir112k.dict\`) and default deep \`resource:N\` reference rewriting (\`preserveIds: true\` opt-out). Try it live in [Compose](${SITE}compose/).
> - **${domainCount} hash-addressed canonical domain codecs (\`${SITE}codecs/sha256/<hex>.wasm\`):** Including **\`cycle-log\`** (longitudinal menstrual-cycle and personal health tracking spanning up to \`10,000\` days / ~27 years, measured at ${clMinCard.toLocaleString("en-US")}–${clMaxCard.toLocaleString("en-US")} B cards expanding to ${fmtBytes(clMinFhir)}–${fmtBytes(clMaxFhir)} of FHIR R4 JSON across ${cycleSamples.length} sample records, \`${clModuleBySha256}\`), plus ${extNamesSentence}.

**Full bundled specification & authoring guides (for large-context agents):** ${SITE}llms-full.txt

---

## Building a New Codec & Visualization (Best-Practice Guides)

Read these three guides **before** designing a new clinical codec, writing \`model.d.ts\`, or adding a Viewer plugin (all three are also bundled verbatim in [\`llms-full.txt\`](${SITE}llms-full.txt)):

1. **Making a New Codec: End-to-End Playbook** — Published: ${SITE}build/codec/making-a-codec/ · Repo: \`docs/making-a-codec.md\` · Hub: ${SITE}build/codec/
   - **Benchmark against \`fhir-generic\` (\`id: 1\`) FIRST before writing Rust:** Define the clinical input space in \`model.d.ts\`, author 4 realistic FHIR Bundle samples (minimal, typical, complex/high-density, hybrid with \`shlink\`), and pack them through \`fhir-generic\` (\`id: 1\`, Zstd level 19 + 112 KiB \`fhir112k.dict\` + automatic \`resource:N\` rewriting). **Stop and use \`fhir-generic\` directly** if it already fits your target QR budget (Screen \`<= Version 25-L\` / \`${cap25Viewer.toLocaleString("en-US")} B\`, Paper \`<= Version 35-L\` / \`2,237 B\`, hard QR ceiling \`Version 40-L\` / \`${cap40Viewer.toLocaleString("en-US")} B\`). Build a custom hash-addressed codec (\`0x00 || sha256(wasm)\`) only when \`fhir-generic\` exceeds your budget or you require strict canonicality (\`canonical: true\`) with 5×–100× further byte savings — and always retain the \`fhir-generic\` (\`id: 1\`) baseline alongside raw DEFLATE.
   - **Enumerations & natural escape hatches:** An enumeration is a compression fast-path, never a clinical straitjacket. Promote only bounded, stable FHIR axes (\`N <= ~32–128\`) with high repetition and canonical server-free hydration. Distinguish closed structural enums from open clinical enums; accept genuine FHIR \`CodeableConcept\` (or text-only) escapes via a sentinel index + \`shc2-codec-kit::strpool\` (never invent fake app URIs or force lossy "closest match" mapping), preserve \`display\`/\`text\` for offline readability, canonically fold or reject duplicates of built-in terms, and provide record-level extensibility (\`custom[]\` and/or \`shlink\`).
   - **Implementation & verification:** Reuse \`crates/shc2-codec-kit\` (\`strpool\`, \`bits\`, \`date\`, \`json\`, \`shlink\`, \`export_shc_codec!\`), compile \`#![no_std]\` zero-import zero-float \`wasm32-unknown-unknown\`, pass \`auditWasm\`, and run \`bun run docs:gen && bun run docs:check\`.
2. **TypeScript \`model.d.ts\` Documentation Style Guide** — Published: ${SITE}build/codec/schema-guide/ · Repo: \`docs/model-dts-guide.md\`
   - Required file-top JSDoc metadata banner (addressing, FHIR version/IG & \`Bundle.type\`, canonicality, wire precision, \`codec-derived\` artifacts, root entry type, runnable \`@example\`), top-down section ordering with the root interface first, strict JSDoc tags (\`@minimum\`, \`@maximum\`, \`@minItems\`, \`@maxItems\`, \`@maxLength\`, \`@code\`), exact UCUM units and fixed-step decimals (never raw IEEE-754 floats), explicit absence ("not recorded", never "no") vs. explicit negative semantics, and fencing off non-input helper/derived types at the bottom.
3. **FHIR-Native Visualization & Viewer Plugin Best Practices Guide** — Published: ${SITE}build/codec/visualization-guide/ · Repo: \`docs/visualization-guide.md\`
   - **Zero codec coupling:** Plugins inspect standard FHIR \`Bundle\` JSON only (never branch on \`ctx.codecId\`, \`ctx.codecName\`, or wire internals) using the \`canRender(bundle)\` priority ladder (\`100\` explicit IG profile/CodeSystem, \`85\` unambiguous resourceType/LOINC/SNOMED, \`75\` broader fallback, \`1\` universal fallback).
   - **Clinical safety & honest rendering:** Put life-safety callouts (\`role="alert"\` for MRI-unsafe CIEDs, DNR/POLST, anaphylaxis allergies, CPIC avoid alerts, hypertensive crisis) at the top; explicitly label \`codec-derived\` and viewer-estimated values; never silently drop unknown/escape codes or render omission as \`"No"\`.
   - **Inline SVG & responsive craft:** Pure inline \`<svg>\` plots on shared consistent scales with explicit clinical reference bands and colorblind-safe redundant encoding, strict XSS escaping via \`esc()\`, and zero horizontal overflow from \`320px\` to \`1280px\`.
4. **Closed Derivative FHIR Profiles & FHIR-Aligned \`model.d.ts\` Methodology** — Published: ${SITE}build/codec/#closed-profiles · Profiles Hub: ${SITE}profiles/ · Reference: ${SITE}codecs/ips-full/profiles/
   - **Closed FSH profiles for EVERY domain codec:** Derive via \`Parent: <UpstreamProfile>\` in \`codecs/<name>/profiles/\` from the real pinned upstream HL7 IG when one exists (\`hl7.fhir.uv.ips#2.0.1\`, \`hl7.fhir.us.mcode\`, \`hl7.fhir.uv.cgm\`, \`hl7.fhir.uv.genomics-reporting\`, etc.) — or directly from base FHIR R4 (\`4.0.1\`) when no mature domain IG exists. Never author from memory. Define closed datatype profiles once (\`Coding\`, \`CodeableConcept\`, \`Quantity\`, \`SimpleQuantity\`, \`Period\`), apply a \`CloseDomainResource\` RuleSet, set \`^slicing.rules = #closed\` + \`0..0\` lockouts, exclude \`entered-in-error\` from status ValueSets, hoist supporting resources (\`Medication\`, \`Device\`) to top-level \`Bundle.entry\` slices (\`contained 0..0\`), and add root Bundle FHIRPath invariants (\`no-contained\`, \`no-ext\`, \`unique-fullurl\`, \`refs-resolve\`, single-patient \`entry[patient] 1..1\`).
   - **Four critical FSH & HL7 Validator lessons:**
     1. Require **HL7 FHIR Validator \`>= 7.0\`** (older 6.x JARs crash on FHIR R4 profile-based slicing discriminators).
     2. **Never narrow a sliced parent \`Reference\` element's type across an excluded \`0..0\` slice** (SUSHI accepts it, HL7 Java \`SnapshotGenerator\` throws). Close slicing, mark excluded slices \`0..0\`, and narrow \`only Reference(...)\` on kept slices only.
     3. **Make ValueSet-discriminated slices offline-disjoint:** When an upstream slice discriminates solely via an external ValueSet (e.g., LOINC/SNOMED), add a structural FHIRPath code invariant or closed \`value[x]\` type on your derived slice so offline \`-tx n/a\` validation has zero multi-slice collisions.
     4. **Seal primitive extensions at the Bundle root:** Element-level \`extension 0..0\` misses primitive extensions (\`_status.extension\`). Add a root Bundle invariant \`descendants().modifierExtension.empty() and descendants().extension.where(url != 'http://hl7.org/fhir/StructureDefinition/data-absent-reason').empty()\` whitelisting only explicitly supported extensions.
   - **FHIR-aligned \`model.d.ts\` policy (zero wire or decode tax):**
     - **Golden Principle:** *"Omit from \`model.d.ts\` only what is totally implied and non-variable, or where user-supplied input adds no clarity. Map everything else directly and symmetrically to FHIR unless there is a strong, documented reason not to."*
     - Packed QR wire size has **zero bytes impact** from \`model.d.ts\` shape; \`shc_decode\` speed has **zero impact** (it emits FHIR directly from binary bytes and re-encodes from the decoded in-memory Rust struct); \`shc_encode\` already defaults to \`LIMITS.linkedInputBytes = 16 MiB\` with 64 MiB WASM memory.
     - **Mirror exact FHIR R4 resource boundaries, sub-resources & arrays by default:** One model object equals one FHIR resource. Never nest fields belonging to separate FHIR resources inside \`patient\` (e.g., \`gestationalAge\`, \`midParentalHeight\`, or \`Coverage\` subscriber fields), and never smash \`Practitioner\` and \`Organization\` into bespoke wrappers (\`provider\`, \`oncologist\`, \`clinicianName\`, \`clinicName\`, \`implantingCenter\`). Model \`Patient\`, \`Practitioner\`, \`Organization\`, \`Device\`, \`Observation\`, \`Coverage\`, etc. using exact FHIR R4 field names, reusable datatypes (\`Identifier\`, \`HumanName\`, \`Address\`, \`ContactPoint\`, \`Period\`, \`SimpleQuantity\`, \`Quantity\`, \`Coding\`, \`CodeableConcept\`, \`Dosage\`, \`Annotation\`), symmetric resource wrappers (\`medicationCodeableConcept\` vs \`medication: { code, form? }\`, \`device: { type }\`), optional root \`Bundle.identifier\` / \`Bundle.timestamp\`, and exact FHIR array shapes (\`Patient.name: HumanName[]\`, \`Practitioner.name: HumanName[]\` bounded via \`@minItems 1 @maxItems 1\` — no arbitrary \`0..1\` array unwrapping or single-field flattening).
     - **No arbitrary attachment hacks or implicit unit switching:** Every field must map to one unambiguous FHIR element path — never attach a visit-level \`note\` to "whichever \`Observation\` happens to be emitted first," never silently flip FHIR UCUM units via optional sibling fields, and never emit uncoded \`text\`-only codes where standard LOINC/SNOMED/THO codes apply.
     - **Exact JSON decimals (never scaled integers):** Use natural JSON decimals matching emitted FHIR UCUM units (\`cm\`, \`kg\`, \`mmHg\`, \`Gy\`, USD amounts — parsed without floating-point arithmetic in Rust), never scaled integer fields like \`weightDecagrams\`, \`heightMm\` (when FHIR emits \`cm\`), or \`iopMmHgTenths\` (0 wire byte difference).
     - **Justified deviations:** Only (a) envelope/graph boilerplate omission & fixed profile constants, (b) required-ValueSet single-code \`@code\`-bound string union status enums, and (c) **high-cardinality homogeneous measurement series** (\`readings: [{ time, mgdl }]\`, 512 BP \`readings[]\`, \`leads[].samples: number[]\`, \`teeth[]\` 6-site tuples, 10k-day \`cycle-log\` series, indexed pedigree DAGs) strictly for authoring clarity/ergonomics — while aligning every non-repeated resource (\`Patient\`, \`Practitioner\`, \`Organization\`, \`Device\`, \`Goal\`), sub-object, and decimal 1:1 to FHIR R4 and using FHIR-shaped per-observation arrays directly for medium-cardinality codecs like \`growth-chart\`.
   - **Hybrid \`Bundle.meta.profile\` opt-in & open addressing:** Standard upstream Bundles project best-effort through \`fromBundle()\` with honest \`clinicalUnmapped[]\` receipts; declaring the closed Bundle profile URL in \`Bundle.meta.profile\` (or passing \`{ strict: true }\`) enforces \`clinicalUnmapped.length === 0\`. Leave \`Resource.id\` and \`Bundle.entry.fullUrl\` open in the closed profile so both \`urn:uuid:\` EHR inputs and decoded \`resource:N\` outputs validate identically.
   - **5-stage design-time testing (\`bun run profiles:check <codec> --compile --tx online\`):** Add \`codecs/<name>/profiles/profiles.json\` (\`{ codec, fhirVersion, baseIg, baseBundleProfile, closedBundleProfile, resourcesDir, positiveDir, negativeDir, validateExamples }\`) so \`tools/check-profiles.ts\` verifies: (1) SUSHI compile (\`0 errors, 0 warnings\`), (2) HL7 Validator \`>= 7.0\` IG definition self-check (\`-tx n/a\`), (3) positive & negative fixture corpus (\`-tx n/a\` closed + \`tx.fhir.org\` base IG), (4) strict \`fromBundle({ strict: true })\` 0-\`clinicalUnmapped\` gate, and (5) WASM \`shc_encode -> shc_decode -> validateBundle() -> HL7 Validator >= 7.0\` round-trip proof.

---

## Architecture at a Glance

\`\`\`
Path 1 — Universal Multi-Version FHIR Bundle + Embedded Link (fhir-generic, sole registered codec, id ${fgId}):
[Any FHIR R4/R4B/R5/R6 Bundle &/or EmbeddedLink]
    ──► prepareBundle() (default deep resource:N rewrite; preserveIds opt-out)
    ──► Zstd + 112 KiB FHIR dict (or raw uncompressed flag 0x04 in browser)
    ──► pack({ codec: { id: ${fgId} }, input }) ──► [${fgHex}][payload][2B SHA-256]
    ──► QR / Link ──► codecs/${fgId}.wasm :: shc_decode() ──► FHIR Bundle and/or { shlink }

Path 2 — Hash-Addressed Canonical Domain Codec (cycle-log + ${extCount} other domains, 0x00 || sha256(wasm)):
[Your App State / DB] ──(direct mapping; no FHIR needed)──► Codec Input Model JSON (validate + normalize)
                                                               │
                                                               ▼
                                     codecs/sha256/<sha256>.wasm :: shc_encode()
                                                               │
                                                               ▼
                              pack({ codec: { sha256 }, input }) ──► [0x00 || 32B sha256][payload][2B SHA-256]
                                                               │
                                                               ▼
                              QR Text: "${SITE}#${SCHEME}" + bytesToDigits(card)
                                       (7 bytes -> 17 numeric QR digits, 98.8% binary density)
                                                               │
                                         ══════════ camera scan (100% offline) ══════════
                                                               │
                                                               ▼
                              cardBytesFromText() -> parseEnvelope() -> auth check -> Worker shc_decode()
                                                               │
                                                               ▼
                                          Canonical FHIR R4 Bundle JSON ──► Viewer / EHR
\`\`\`

Key design guarantees:
- **Zero server dependency:** Everything after \`#\` stays on-device; decoding runs locally in zero-import WebAssembly inside an isolated Web Worker.
- **Sole registered baseline (\`fhir-generic\`, id \`${fgId}\`):** Compresses arbitrary FHIR R4/R4B/R5/R6 Bundles and/or embedded links with Zstd + \`fhir112k.dict\` and deep \`resource:N\` reference rewriting (\`canonical: false\`, \`preserveOriginalIds: true\`).
- **${domainCount} hash-addressed canonical domain codecs (\`0x00 || sha256(wasm)\`):** \`cycle-log\` plus ${extCount} clinical domains require no central registry and no FHIR on the sender; deterministic canonical byte sequence per dataset. All ${domainCount} domain codecs share the unified **\`shc2-codec-kit::strpool\`** free-text compression layer: a byte-aligned \`\\0\`-delimited sequential string pool with raw UTF-8, static canonical Huffman, and deterministic preset-dictionary RFC 1951 raw DEFLATE (\`spec/codec-kit.md\`).
- **Unsigned default + composable algorithm-agile auth:** Cards carry no cryptographic signature by default for patient-reported records; optional authentication wrappers (\`0x80 0x00\`) support post-quantum FIPS 204 \`ML-DSA-65\` (\`AUTH_ALG.ML_DSA_65 = 1\`, QR hash lists, inline links/files, and \`BIND_TO_CARD\` linked records) plus classical transitional \`ES384\` (\`AUTH_ALG.ES384 = 4\`, 96 B raw \`r || s\`, ~+134 B offline QR today; rejectable by PQ-only readers via \`allowedAlgs\`), always checked before any codec runs.
- **Explicit subset marking:** When a sender exports a trimmed subset of a record to fit a QR budget, set \`reduced: true\` (emitted as FHIR \`Bundle.meta.tag\` \`SUBSETTED\`) and never alter or round recorded clinical values.

---

## Live Published Artifacts

${fhirGenericArtifactBlock}- **\`cycle-log\` WASM (hash-addressed \`0x00 || sha256\` — canonical longitudinal cycle/health tracking):** ${SITE}${clModuleBySha256}
  - Size: **${clBytes.toLocaleString("en-US")} bytes** (${formatWasmSize(clBytes)}${clManifest ? `, ${formatWasmSize(clManifest.brotliBytes)} brotli, max ${clManifest.declaredMaxMemoryPages} pages` : ""}, zero imports, zero floats)
  - SHA-256: \`${clSha256}\`
  - Hub: ${SITE}codecs/cycle-log/ · Format: ${SITE}codecs/cycle-log/format/ · Mapping: ${SITE}codecs/cycle-log/mapping/
- **Browser / Node / Bun helper library (ES module):** ${SITE}lib/shc2.js
  - Exports: \`bytesToDigits\`, \`digitsToBytes\`, \`cardBytesFromText\`, \`toLinkText\`, \`SCHEME\`, \`pack\`, \`parse\`, \`runCodec\`, \`CodecError\`, \`LIMITS\`, \`encodeQr\`, \`qrToSvg\`, \`fitToBudget\`, \`evaluateBudgetSteps\`, \`measureCardQrVersion\`, \`BUDGET_LOSS_RANK\`
- **Registry JSON (1 pinned baseline codec, \`fhir-generic\` id \`${fgId}\`):** ${SITE}registry.json
- **Normative Input Model for \`cycle-log\` (TypeScript):** ${SITE}codecs/cycle-log/model.d.ts.txt
- **Derived JSON Schemas (2020-12, all ${totalCodecCount} codecs):** ${SITE}codecs/<name>/model.schema.json (e.g., ${SITE}codecs/cycle-log/model.schema.json, ${SITE}codecs/fhir-generic/model.schema.json)
- **FHIR CodeSystem:** ${SITE}CodeSystem/cycle-log.json
- **Closed FHIR R4 Profiles Hub (${totalProfileSuites} suites):** ${SITE}profiles/
${closedProfilesBullets}
- **Policy-Pinned FIPS 204 \`ML-DSA-65\` Verifier WASM (\`VERIFY-ABI v0.1\`):** ${SITE}verify/ml-dsa-65.wasm (${verifierBytes.toLocaleString("en-US")} bytes, zero imports, zero floats, SHA-256 \`${ML_DSA_65_WASM_SHA256}\`)
- **Browser FIPS 204 \`ML-DSA-65\` Demo Signer WASM (for \`/compose/\`):** ${SITE}verify/ml-dsa-65-demo-signer.wasm (${demoSignerBytes.toLocaleString("en-US")} bytes) + ${SITE}verify/demo-key.jwk.json
- **Demo Issuer mixed JWKS (\`ML-DSA-65\` \`kty: "AKP"\` + \`ES384\` \`kty: "EC"\` P-384):** ${SITE}.well-known/jwks.json
- **Source Repository (MIT):** ${REPO}

---

## Implementing Offline Sharing in an Existing App (\`cycle-log\`, hash-addressed \`0x00 || sha256\`)

### Path A: Add "Share via QR" (JS / TypeScript / Web / React Native / Electron)

Bundle \`${clModuleBySha256}\` (or \`cycle-log.wasm\`) and \`lib/shc2.js\` locally with your app so sharing works completely offline.

\`\`\`ts
import { bytesToDigits, encodeQr, pack, qrToSvg, toLinkText } from "./shc2.js";

const VIEWER_PREFIX = "${SITE}#${SCHEME}";
const CYCLE_LOG_SHA256 = "${clSha256}";
const hexToBytes = (h: string) => Uint8Array.from(h.match(/../g)!, (b) => parseInt(b, 16));

export async function encodeCycleLog(wasmModule: WebAssembly.Module, model: unknown) {
  const instance = await WebAssembly.instantiate(wasmModule, {}); // zero imports
  const { memory, shc_alloc, shc_encode } = instance.exports as {
    memory: WebAssembly.Memory;
    shc_alloc: (n: number) => number;
    shc_encode: (ptr: number, len: number) => number;
  };
  const jsonBytes = new TextEncoder().encode(JSON.stringify(model));
  const inPtr = shc_alloc(jsonBytes.length);
  new Uint8Array(memory.buffer, inPtr, jsonBytes.length).set(jsonBytes);

  const recPtr = shc_encode(inPtr, jsonBytes.length);
  const view = new DataView(memory.buffer, recPtr, 12);
  const status = view.getInt32(0, true);
  const outPtr = view.getUint32(4, true);
  const outLen = view.getUint32(8, true);
  const payload = new Uint8Array(memory.buffer, outPtr, outLen).slice();

  if (status !== 0) {
    // 1 = MALFORMED, 2 = UNSUPPORTED, 3 = LIMIT
    throw new Error(\`shc_encode refused (status \${status}): \${new TextDecoder().decode(payload)}\`);
  }

  const card = pack({ codec: { sha256: hexToBytes(CYCLE_LOG_SHA256) }, input: payload }); // [0x00 || 32B sha256][payload][2B SHA-256]
  const digits = bytesToDigits(card);
  const qr = encodeQr(
    [{ mode: "byte", data: VIEWER_PREFIX }, { mode: "numeric", data: digits }],
    { ecLevel: "L", maxVersion: 40 },
  );
  return {
    card,
    digits,
    qrSvg: qrToSvg(qr),
    qrVersion: qr.version,
    shareLink: toLinkText(card, "${SITE}#"), // shorter base64url form for text/messaging only (never QR)
  };
}
\`\`\`

#### Target QR Budgets

| QR Target (EC Level L) | Bare \`shc2:/\` | With Viewer Link (\`${SITE}#shc2:/\`) | Phone Scan Experience |
|---|---:|---:|---|
| **Version 22-L** | ${cap22Bare.toLocaleString("en-US")} B | ${cap22Viewer.toLocaleString("en-US")} B | Comfortable on any phone screen |
| **Version 25-L** | ${cap25Bare.toLocaleString("en-US")} B | ${cap25Viewer.toLocaleString("en-US")} B | Good everyday target |
| **Version 30-L** | ${cap30Bare.toLocaleString("en-US")} B | ${cap30Viewer.toLocaleString("en-US")} B | Stretch limit on modern cameras |
| **Version 40-L** | ${cap40Bare.toLocaleString("en-US")} B | ${cap40Viewer.toLocaleString("en-US")} B | Hard QR ceiling |

If \`card.length\` exceeds your target, omit older dates or optional series and set \`model.reduced = true\` (never round recorded values), or deliver the full record via an embedded SMART Health Link.

### Path B: Receive / Decode a Scanned QR or Link Offline

\`\`\`ts
import { cardBytesFromText, parse, runCodec } from "./shc2.js";

const CYCLE_LOG_SHA256 = "${clSha256}";
const toHex = (b: Uint8Array) => Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");

export async function decodeShc2(scannedText: string, wasmBytes: Uint8Array) {
  const cardBytes = cardBytesFromText(scannedText);
  const { codec, input } = parse(cardBytes); // verifies 2-byte SHA-256 check
  if (!("sha256" in codec) || toHex(codec.sha256) !== CYCLE_LOG_SHA256) {
    throw new Error(\`Unsupported codec: \${JSON.stringify(codec)}\`);
  }
  const { bundle } = await runCodec(wasmBytes, input); // static audit + fresh WASM instance + resource:N check
  const isReduced = bundle?.meta?.tag?.some((t: any) => t.code === "SUBSETTED") ?? false;
  return { bundle, isReduced };
}
\`\`\`

### Path C: Native / Non-JS Hosts (Swift, Kotlin, Rust, Python, Go)

Any WebAssembly MVP+bulk-memory runtime (Wasmtime, Wasmer, WAMR, Wasm3, WebView) can host \`codecs/${fgId}.wasm\` or any hash-addressed codec (\`codecs/sha256/<hex>.wasm\`) directly:
1. Verify mandatory \`sha256\` pin and static audit (\`spec/codec-abi.md\` §8): 0 imports, 0 floats, 0 SIMD/threads, no start function, no table bulk-memory opcodes (\`0xFC 12..14\`), declared memory max \`<= 1,024\` pages (64 MiB).
2. Call \`shc_alloc(len)\` → copy input → \`shc_decode(ptr, len)\` (or \`shc_encode\`, \`shc_info\`) → read 12-byte little-endian result record \`(status: i32, out_ptr: u32, out_len: u32)\`.
3. Card framing: \`[LEB128(codec_id) or 0x00 || sha256(32 B)][payload][SHA256(card_body)[0..2]]\`.
4. QR numeric transport (\`spec/transport.md\`): 7 big-endian bytes ↔ 17 zero-padded decimal digits; final \`1..6\` bytes use \`3, 5, 8, 10, 13, 15\` digits.

---

## \`CycleLog\` Field Cheat Sheet

${buildFieldCheatSheet(schema)}

${sampleTable ? `---

## Measured \`cycle-log\` Sample Records (${opts.rows!.length})

${sampleTable}
` : ""}
${buildHashAddressedSection({
  cycleLog: {
    sha256: clSha256,
    bytes: clBytes,
    moduleBySha256: clModuleBySha256,
    minCard: clMinCard,
    maxCard: clMaxCard,
    sampleCount: cycleSamples.length || (opts.rows?.length ?? 20),
  },
  extensions: opts.extensions ?? [],
})}${buildAuthAndDemoSection({ demo: opts.demo, verifierBytes })}---

## Site Map & Normative Specifications

### Guides & Walkthroughs
- [Learn Hub](${SITE}learn/): Card anatomy (${SITE}learn/anatomy/), trust & verification (${SITE}learn/trust/), how codecs work (${SITE}learn/codecs/).
- [Build Hub](${SITE}build/): Read a card (${SITE}build/read/), make a card (${SITE}build/make/), issue signed cards (${SITE}build/issue/), write a codec (${SITE}build/codec/).
- [Codec & Visualization Authoring Guides](${SITE}build/codec/): Making a new codec (${SITE}build/codec/making-a-codec/ · \`docs/making-a-codec.md\`), TypeScript schema & \`model.d.ts\` guide (${SITE}build/codec/schema-guide/ · \`docs/model-dts-guide.md\`), FHIR-native visualization guide (${SITE}build/codec/visualization-guide/ · \`docs/visualization-guide.md\`).
- [Tools](${SITE}view/): Universal Viewer (${SITE}view/), Card Composer (${SITE}compose/), QR Scan Test (${SITE}scan-test/).
- [Codec Directory](${SITE}codecs/): All ${totalCodecCount} codecs (${opts.published.length} registered baseline + ${domainCount} hash-addressed domain codecs) with uniform Overview / Model / Format / FHIR Mapping / Examples hubs.
- [Closed FHIR Profiles](${SITE}profiles/): Closed FHIR R4 profile suites for ${totalProfileSuites} codecs (${profileSuiteNamesMd}), plus canonical \`StructureDefinition/\` and \`ValueSet/\` JSON endpoints.
- [Evidence & Benchmarks](${SITE}evidence/): Dated research notes, cross-codec measurements (including \`fhir-generic\` \`id: 1\` baseline comparisons), WASM sandbox audit (${totalCodecCount} + 1), and generated sitemap.

### Normative Specifications (Version 0.2)
${specDocLinks}

### Design Explanations
${learnDocLinks}
`;

  const specFiles = [
    "spec/overview.md",
    "spec/transport.md",
    "spec/card.md",
    "spec/codec-abi.md",
    "spec/registry.md",
    "spec/codec-kit.md",
    "spec/auth.md",
    "spec/linked-records.md",
    "spec/reader.md",
  ];
  const docFiles = [
    "docs/making-a-codec.md",
    "docs/model-dts-guide.md",
    "docs/visualization-guide.md",
    "docs/rationale.md",
    "docs/security.md",
    "docs/decisions.md",
  ];

  const appendices: string[] = [];
  for (const relPath of [...specFiles, ...docFiles]) {
    const content = readFileSync(join(root, relPath), "utf8").trimEnd();
    appendices.push(`---
================================================================================
${relPath}
================================================================================

${content}`);
  }

  appendices.push(`---
================================================================================
codecs/cycle-log/model.d.ts
================================================================================

\`\`\`ts
${modelDts.trimEnd()}
\`\`\``);

  const llmsFull = `${llms}\n${appendices.join("\n\n")}\n`;

  return { llms, llmsFull };
}

/* ---------------- standalone CLI: bun site/llms.ts ---------------- */

if (import.meta.main) {
  const registry = JSON.parse(readFileSync(join(root, "registry.json"), "utf8"));
  const published: PublishedCodec[] = [];
  for (const c of registry.codecs) {
    const wasm = new Uint8Array(readFileSync(join(root, c.module)));
    const digest = hex(await sha256(wasm));
    published.push({
      id: c.id,
      name: c.name,
      sha256: digest,
      bytes: wasm.length,
      summary: c.summary,
      module: `codecs/${c.id}.wasm`,
      moduleBySha256: `codecs/sha256/${digest}.wasm`,
    });
  }
  const extensions = await measureExtensions();
  const demo = await buildDemoIssuer(extensions);
  const { llms, llmsFull } = buildLlms({ published, extensions, demo });
  const outDir = join(import.meta.dir, "dist");
  mkdirSync(outDir, { recursive: true });
  writeFileSync(join(outDir, "llms.txt"), llms);
  writeFileSync(join(outDir, "llms-full.txt"), llmsFull);
  console.log(`wrote site/dist/llms.txt (${llms.length} B) and site/dist/llms-full.txt (${llmsFull.length} B)`);
}
