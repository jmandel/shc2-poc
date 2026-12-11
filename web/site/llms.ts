// Generates llms.txt and llms-full.txt for coding agents at build time.
//   bun site/llms.ts                writes web/dist/llms.txt and web/dist/llms-full.txt
//   import { buildLlms } from "./llms.ts"   used by site/build.ts
//
// Everything dynamic (WASM byte sizes, SHA-256 hashes, QR version budgets, live field/enum
// summaries, sample measurements, and spec/doc links) is read directly from codecs/*/codec.json,
// measurements/codecs.json, spec/*.md, and docs/*.md so llms.txt cannot drift.

import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { hex, sha256 } from "../../src/host.ts";
import { domainCodecRank } from "./shared/codec-groups.ts";
import { capacity } from "./shared/qrfit.ts";
import { VIEWER, SCHEME } from "../../src/transport.ts";
import { docList } from "./docs.ts";
import { REPO } from "./nav.ts";
import { measureExtensions, type MeasuredExtensionCodec } from "./extensions.ts";
import { buildDemoIssuer, type DemoIssuerBundle } from "./demo-issuer.ts";
import {
  formatWasmSize,
  loadCodecManifest,
  loadMeasurements,
  type HashAddressedCodecEntry,
} from "../pages/static/CodecsPage.tsx";
import { ML_DSA_65_WASM_SHA256 } from "../../verify/verifier.ts";
import { discoverFshProfileCodecs, type DiscoveredFshProfileCodec } from "../pages/static/ProfilesPage.tsx";
import type { PersonaRow } from "../pages/static/HomePage.tsx";

const root = join(import.meta.dir, "../..");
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
  const firstSentence = (node?: SchemaNode) =>
    String(node?.description ?? node?.title ?? "").split(/(?<=\.)\s/)[0] ?? "";

  const lines: string[] = [];
  lines.push("### Top-level card-contents envelope (`Shc2CycleLogCardContents`, at least one required)");
  for (const k of ["bundle", "shlink"]) {
    const n = props[k];
    if (n) lines.push(`- \`${k}\`: ${firstSentence(n)}`);
  }
  lines.push("");

  const bundleDef = defs.Shc2CycleLogBundle;
  if (bundleDef?.properties) {
    lines.push("### Closed Bundle (`Shc2CycleLogBundle`, `type: \"collection\"`)");
    for (const k of ["resourceType", "id", "meta", "type", "timestamp", "entry"]) {
      const n = bundleDef.properties[k];
      if (n) lines.push(`- \`${k}\`: ${firstSentence(n)}`);
    }
    lines.push("");
  }

  const resourceDefs: [string, string][] = [
    ["Shc2CycleLogPatient", "Patient (`1..1`)"],
    ["Shc2CycleLogDevice", "Device (`0..1`)"],
    ["Shc2CycleLogCondition", "Condition (`0..*`)"],
    ["Shc2CycleLogProcedure", "Procedure (`0..512`)"],
    ["Shc2CycleLogMedicationStatement", "MedicationStatement (`0..*`)"],
    ["Shc2CycleLogObservation", "Observation (`0..*` daily facts, intervals, screening answers, custom series)"],
  ];
  lines.push("### Closed FHIR R4 entry resource profiles (`entry[].resource`)");
  for (const [defName, label] of resourceDefs) {
    const def = defs[defName];
    if (!def) continue;
    const fields = Object.keys(def.properties ?? {})
      .map((f) => `\`${f}\``)
      .join(", ");
    lines.push(`- **${label}** (\`${defName}\`): ${firstSentence(def)}${fields ? ` Allowed keys: ${fields}.` : ""}`);
  }
  lines.push("");

  lines.push("### Closed status enums, concepts & bounds");
  const enums: [string, string][] = [
    ["ConditionClinicalStatus", "Condition.clinicalStatus.coding[0].code"],
    ["MedicationStatementStatus", "MedicationStatement.status"],
  ];
  for (const [defName, slot] of enums) {
    const vals = enumValues(defs, defName);
    if (vals) lines.push(`- **${defName}** (${slot}): ${vals}`);
  }
  lines.push(
    `- **Built-in & escape concepts:** Built-in observations, symptoms, medications, conditions, procedures, intervals, and screening answers use canonical SNOMED CT, LOINC, and \`https://lab.smarthealth.cards/CodeSystem/cycle-log\` codings; non-built-in escape \`CodeableConcept\` entries preserve \`display\` and/or \`text\` (\`<= 512\` distinct labels) for offline readability.`,
  );
  lines.push(
    `- **Span & bounds:** Up to \`10,000\` calendar days and \`20,000\` clinical facts per card; \`SUBSETTED\` cards carry \`Bundle.meta.tag\` \`http://terminology.hl7.org/CodeSystem/v3-ObservationValue#SUBSETTED\`.`,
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

  const domainItems = [
    {
      name: "cycle-log",
      row: `| \`cycle-log\` | ${formatWasmSize(clWasmBytes)} (${clWasmBytes.toLocaleString("en-US")} B) | ${cycleLog.minCard.toLocaleString("en-US")}–${cycleLog.maxCard.toLocaleString("en-US")} B | \`${cycleLog.sha256}\` | ${SITE}codecs/cycle-log/ | ${cycleLog.sampleCount} samples (see below) |`,
      bullet: `- **\`cycle-log\` (Menstrual Cycle & Health Log)** — Canonical adaptive range coder + dominant grids + \`shc2-codec-kit::strpool\` spanning up to 10,000 days. WASM (${formatWasmSize(clWasmBytes)}, ${clWasmBytes.toLocaleString("en-US")} B): ${SITE}${cycleLog.moduleBySha256} · Hub: ${SITE}codecs/cycle-log/ · Format: ${SITE}codecs/cycle-log/format/ · Mapping: ${SITE}codecs/cycle-log/mapping/ · Model: ${SITE}codecs/cycle-log/model.d.ts.txt · Schema: ${SITE}codecs/cycle-log/model.schema.json${optionalCodecLlmsUrls("cycle-log")}`,
    },
    ...extensions.map((ext) => {
      const m = loadCodecManifest(ext.name);
      const wasmBytes = m?.wasmBytes ?? ext.wasmBytes;
      const minCard = Math.min(...ext.samples.map((s) => s.cardBytes));
      const maxCard = Math.max(...ext.samples.map((s) => s.cardBytes));
      const sampleNames = ext.samples.map((s) => `\`${s.name}\``).join(", ");
      return {
        name: ext.name,
        row: `| \`${ext.name}\` | ${formatWasmSize(wasmBytes)} (${wasmBytes.toLocaleString("en-US")} B) | ${minCard.toLocaleString("en-US")}–${maxCard.toLocaleString("en-US")} B | \`${ext.sha256}\` | ${SITE}codecs/${ext.name}/ | ${sampleNames} |`,
        bullet: `- **\`${ext.name}\` (${ext.title})** — ${ext.paradigm}. WASM (${formatWasmSize(wasmBytes)}, ${wasmBytes.toLocaleString("en-US")} B): ${SITE}${ext.moduleBySha256} · Hub: ${SITE}codecs/${ext.name}/ · Format: ${SITE}codecs/${ext.name}/format/ · Mapping: ${SITE}codecs/${ext.name}/mapping/ · Model: ${SITE}codecs/${ext.name}/model.d.ts.txt · Schema: ${SITE}codecs/${ext.name}/model.schema.json${optionalCodecLlmsUrls(ext.name)}`,
      };
    }),
  ].sort((a, b) => domainCodecRank(a.name) - domainCodecRank(b.name));
  const rows = domainItems.map((d) => d.row);
  const bullets = domainItems.map((d) => d.bullet);
  return `---

## Hash-Addressed Domain Codecs (${totalDomainCount} Domains, \`0x00 || sha256(wasm)\`)

All ${totalDomainCount} specialty domain codecs — spanning patient summaries and directives, longitudinal logs and physiological waveforms, and specialty clinical passports — deploy without central registration, addressed directly by SHA-256 (\`pack({ codec: { sha256 }, input })\`, 33-byte header + 2-byte SHA-256 check). Readers fetch the module from \`${SITE}codecs/sha256/<hex>.wasm\`, verify its SHA-256 digest, and run it in the same sandbox (for example \`ips-full\`, embedding 732,411 active concepts across 10 clinical terminologies in a ${ipsSize} zero-import WASM with optional embedded SMART Health Links):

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

## Codec ABI, Post-Quantum Auth, Linked Records & Reader Rules

1. **Universal single card-contents contract (\`{ bundle?, shlink? }\`, all codecs):** Every FHIR-speaking codec (\`fhir-generic\` + all 14 specialty domain codecs, alongside UTF-8 JSON payloads in built-in \`raw\`) accepts and emits ONE exact JSON envelope on both \`shc_encode\` and \`shc_decode\`: \`{ "bundle"?: ClosedFhirBundle, "shlink"?: EmbeddedLink }\` (at least one present; bare top-level \`Bundle\` rejected). Canonical closed-profile domain payloads round-trip bit-for-bit idempotently (\`shc_encode(shc_decode(wire)) === wire\`) at zero extra QR wire bytes.
2. **Mandatory \`shc_info() -> i32\` metadata export:** Returns a 12-byte result record (\`status = 0\`, \`out_len <= 4096\`) with UTF-8 JSON declaring \`abi\`, \`name\`, \`version\`, \`fhirVersion\`, \`bundleType\`, \`canonical\`, \`hasEncode\`, \`maxMemoryPages\`, and optional \`profileHints\` / \`preserveOriginalIds\`.
3. **Worker isolation & configurable host policy limits (\`src/worker-host.ts\`, \`spec/codec-abi.md\`):**
   - Recommended mobile web viewer defaults: \`2,000 ms\` Worker timeout (\`LIMIT\` on timeout, \`MALFORMED\` on trap), \`64 MiB\` (\`1,024\` pages) linear memory ceiling, \`16 MiB\` max module size (accommodating \`ips-full\` at ${ipsSize}), \`4,096 B\` max QR/link input, \`16 MiB\` max linked-record input, \`32 MiB\` max decoded output, and \`32 MiB\` max SHL inflate cap.
   - Static audit (\`src/wasm-audit.ts\`): 0 host imports, 0 floats, 0 SIMD/threads, no start function, no table bulk-memory instructions (\`0xFC 12..14\`), and declared memory max within host policy.
4. **Composable algorithm-agile authentication wrappers (\`0x80 0x00\` sentinel, \`spec/card.md\` & \`spec/auth.md\`):**
   - **Unsigned card:** \`card_body || check(2 B)\`.
   - **Hash-listed card (\`0x80 0x00 0x01\`, \`ENVELOPE_HASH_LISTED\`):** \`0x80 0x00 0x01 || iss_len(1 B) || iss_utf8 || salt(16 B) || card_body || check(2 B)\` (~41 B overhead). Checks \`SHA-256("shc2-hash-v1\\0" || salt || card_body)\` against \`ML-DSA-65\`-signed buckets at \`<iss>/.well-known/shc2-hashes/<4-hex>.json\` (requiring \`typ: "shc2-hash-bucket+jwt"\`, \`iss\`, \`prefix\`, \`iat\`, and \`hashes\`).
   - **Signed card (\`0x80 0x00 0x02\`, \`ENVELOPE_SIGNED\`):** \`0x80 0x00 0x02 || alg_id(1 B) || key_ref || bind_kind(1 B) [|| bound_card_sha256(32 B)] || sig_len(LEB128) || sig || card_body || check(2 B)\`. \`bind_kind = 0x00\` is standalone; \`bind_kind = 0x01\` (\`BIND_TO_CARD\`) commits to \`SHA-256(scanned_card_body)\`. Signed over \`"shc2-sig-v1\\0" || alg_id || key_ref_bytes || bind_bytes || card_body\` and verified **before** any codec runs:
     - \`AUTH_ALG.ML_DSA_65 = 1\` (**post-quantum**, default for links/files/linked records): FIPS 204 \`ML-DSA-65\`, \`3,309 B\` signature (~+3,347 B wrapper), matches \`kty: "AKP"\` / \`alg: "ML-DSA-65"\` JWKS keys.
     - \`AUTH_ALG.ES384 = 4\` (**classical transitional**, offline inline QR option): ECDSA P-384 / SHA-384, \`96 B\` raw IEEE P1363 \`r || s\` signature (~+134 B wrapper), native WebCrypto, matches \`kty: "EC"\` / \`crv: "P-384"\` JWKS keys. Explicitly labeled classical transitional (not quantum-resistant); PQ-only readers restrict \`verifyCardInline(..., { allowedAlgs: [AUTH_ALG.ML_DSA_65] })\` (disallowed algorithms return \`status: "unsupported-alg"\`, caution state #7), and \`InlineVerifyResult.postQuantum\` flags whether the verified signature is post-quantum.
   - **Mixed issuer JWKS (\`/.well-known/jwks.json\`):** May publish both \`kty: "AKP"\` (\`alg: "ML-DSA-65"\`) and \`kty: "EC"\` (\`crv: "P-384"\`, \`alg: "ES384"\`) keys; readers match strictly by \`alg_id\` + \`key_ref\`.
   - **Linked records (\`spec/linked-records.md\`):** AES-256-GCM encrypted SHL JWE containing a raw binary signed \`application/shc2\` card bound to the scanned card via \`BIND_TO_CARD\`. Supports **Direct mode** (\`flag: "U"\`, static \`GET\`, never \`zip: "DEF"\` on \`application/shc2\`) and **Manifest mode** (\`POST\` returning \`{ files: [{ contentType: "application/shc2", location | embedded }, ...] }\`, passcodes \`P\`, multi-file manifests).
5. **Reader check-then-show order, trust states & refusals (\`spec/reader.md\`):** Authenticate before running any codec; classify every card into one of 11 exact trust states with non-dismissible loud banners and explicit warned clicks on failed cards; refuse outright only invalid transport, bad 2-byte checks, malformed/reserved tags, failed pin/audit/limits, or broken SHL decryption.
6. **Policy-pinned verifier fallback (\`VERIFY-ABI\`):** \`verify/ml-dsa-65.wasm\` (${verifierBytes.toLocaleString("en-US")} bytes, zero imports, zero floats, pinned SHA-256 \`${ML_DSA_65_WASM_SHA256}\`), exporting \`memory\`, \`shc_alloc\`, and \`shc_verify\`.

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
}): { llms: string; llmsFull: string } {
  const fshProfileCodecs = opts.fshProfileCodecs ?? discoverFshProfileCodecs();
  const closedProfilesBullets = fshProfileCodecs
    .map((c) => {
      const vsNote = c.valueSetCount > 0 ? ` + ${c.valueSetCount} ValueSets` : "";
      return `  - \`${c.codec}\` (${c.profileCount} FSH-compiled closed profiles on ${c.baseIgLabel}${vsNote}): ${SITE}codecs/${c.codec}/profiles/ · Manifest: ${SITE}codecs/${c.codec}/profiles/profiles.json · Bundle Profile JSON: ${SITE}StructureDefinition/${c.closedBundleId}.json`;
    })
    .join("\n");
  const profileSuiteNamesMd = fshProfileCodecs.map((c) => `\`${c.codec}\``).join(", ");
  const totalProfileSuites = fshProfileCodecs.length;
  const fhirGeneric =
    opts.published.find((c) => c.name === "shc2-merkle") ??
    opts.published.find((c) => c.name === "fhir-generic") ??
    opts.published[0]!;
  const fgId = fhirGeneric.id;
  const fgHex = `0x${fgId.toString(16).padStart(2, "0")}`;

  const regJson = JSON.parse(readFileSync(join(root, "registry.json"), "utf8")) as {
    merkle?: { manifests?: { domain: string; sha256: string; overlayBytes?: number }[] };
  };
  const clReg = regJson.merkle?.manifests?.find((m) => m.domain === "cycle-log");
  const clSha256 = opts.cycleLog?.sha256 ?? clReg?.sha256 ?? "";
  const clBytes = opts.cycleLog?.bytes ?? clReg?.overlayBytes ?? 0;
  const clModuleBySha256 = opts.cycleLog?.moduleBySha256 ?? `packs/${clSha256}.bin`;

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
  const allDomainNamesMd = ["cycle-log", ...extList.map((e) => e.name)]
    .sort((a, b) => domainCodecRank(a) - domainCodecRank(b))
    .map((n) => `\`${n}\``);
  const allDomainNamesSentence =
    allDomainNamesMd.length > 1
      ? `${allDomainNamesMd.slice(0, -1).join(", ")}, and ${allDomainNamesMd.at(-1)}`
      : (allDomainNamesMd[0] ?? "domain codecs");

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
  const cap33Viewer = capacity(33, "viewer");
  const cap40Bare = capacity(40, "bare");
  const cap40Viewer = capacity(40, "viewer");

  const sampleTable = opts.rows?.length
    ? [
        "| Sample | Card bytes | QR (viewer link) | FHIR JSON | Card JSON URL |",
        "|---|---:|---|---:|---|",
        ...opts.rows.map(
          (r) =>
            `| \`${r.name}\` | ${r.cardBytes.toLocaleString("en-US")} B | ${r.qrL ? `Version ${r.qrL}-L` : "over Version 40-L"} | ${fmtBytes(r.bundleBytes)} | ${SITE}codecs/cycle-log/examples/${r.name}.card.json |`,
        ),
      ].join("\n")
    : "";

  const fhirGenericArtifactBlock = fhirGeneric
    ? `- **\`fhir-generic\` WASM (registry id \`${fhirGeneric.id}\`, \`${fgHex}\` — universal multi-FHIR-version R4/R4B/R5/R6 + embedded link baseline):** ${SITE}${fhirGeneric.module}
  - Size: **${fhirGeneric.bytes.toLocaleString("en-US")} bytes** (${formatWasmSize(fhirGeneric.bytes)}${fgManifest ? `, ${formatWasmSize(fgManifest.brotliBytes)} brotli` : ""}, zero imports, max ${fgManifest?.declaredMaxMemoryPages ?? 512} pages)
  - SHA-256: \`${fhirGeneric.sha256}\`
  - Immutable URL by hash: ${SITE}${fhirGeneric.moduleBySha256}
  - Hub: ${SITE}codecs/fhir-generic/ · Format: ${SITE}codecs/fhir-generic/format/ · Mapping: ${SITE}codecs/fhir-generic/mapping/ · Model: ${SITE}codecs/fhir-generic/model.d.ts.txt · Schema: ${SITE}codecs/fhir-generic/model.schema.json${optionalCodecLlmsUrls("fhir-generic")}
  - Interactive browser Compose tool: ${SITE}compose/
`
    : "";

  const specDocLinks = docs
    .filter((d) => d.group === "spec")
    .map((d) => `- [${d.label}](${SITE}${d.out}): ${d.line}`)
    .join("\n");

  const learnDocLinks = docs
    .filter((d) => d.group === "learn" && !d.out.startsWith("build/"))
    .map((d) => `- [${d.label}](${SITE}${d.out}): ${d.line}`)
    .join("\n");

  const llms = `# SMART Health Cards Lab (\`lab.smarthealth.cards\`)

> Offline, server-free sharing of clinical FHIR records in a single phone-scannable QR code. The experimental registry publishes **${opts.published.length} registered baseline ${opts.published.length === 1 ? "codec" : "codecs"}** in \`registry.json\` plus **${domainCount} hash-addressed specialty domain codecs** (\`0x00 || sha256(wasm)\`, needing no central registry — **${totalCodecCount} codecs total**):
> - **Registered baselines (\`raw\` id \`1\`, \`fhir-generic\` id \`${fgId}\` / \`${fgHex}\`, \`codecs/${fgId}.wasm\`):** Built-in \`raw\` (\`0x01\`, 0 B WASM raw-bytes identity pass-through) and \`fhir-generic\` (\`${fgHex}\`), a universal FHIR-version-agnostic (**R4 / R4B / R5 / R6**) FHIR Bundle + embedded SMART Health Link baseline powered by Pure-Spec \`shc2-fhir-engine\` v3 (official HL7 R4/R5 schema + THO 7.5.0 TPK2 + SpecDict-2M + Brotli-11 / LZMA1) and default deep \`resource:N\` reference rewriting (\`preserveIds: true\` opt-out). Try it live in [Compose](${SITE}compose/).
> - **${domainCount} hash-addressed specialty domain codecs (\`${SITE}codecs/sha256/<hex>.wasm\`):** ${allDomainNamesSentence} — spanning patient summaries and directives, longitudinal logs and physiological waveforms (such as \`cycle-log\`, measured at ${clMinCard.toLocaleString("en-US")}–${clMaxCard.toLocaleString("en-US")} B cards expanding to ${fmtBytes(clMinFhir)}–${fmtBytes(clMaxFhir)} of FHIR R4 JSON across ${cycleSamples.length} sample records), and specialty clinical passports.

**Full bundled specification & authoring guides (for large-context agents):** ${SITE}llms-full.txt

---

## Building a New Codec & Visualization (Best-Practice Guides)

Read these three playbooks **before** designing a new clinical codec, writing \`model.d.ts\`, or adding a Viewer plugin (all three are bundled verbatim in [\`llms-full.txt\`](${SITE}llms-full.txt)):

1. **Making a New Codec: End-to-End Playbook** — Published: ${SITE}build/codec/making-a-codec/ · Repo: \`docs/making-a-codec.md\` · Hub: ${SITE}build/codec/
   - **Benchmark against \`fhir-generic\` (\`id: 2\`) first:** Author closed FSH profiles under \`codecs/<name>/profiles/\`, mirror them 1:1 in \`model.d.ts\` inside \`{ "bundle"?: ClosedFhirBundle, "shlink"?: EmbeddedLink }\`, build 4 realistic FHIR Bundle samples (minimal, typical, complex, hybrid with \`shlink\`), and pack them with \`fhir-generic\` (\`id: 2\`). **Stop and use \`fhir-generic\` directly** if it already fits your target QR budget (Screen \`<= Version 25-L\` / \`${cap25Viewer.toLocaleString("en-US")} B\`, Dense phone guideline \`~<= Version 33-L\` / \`${cap33Viewer.toLocaleString("en-US")} B\`, hard QR ceiling \`Version 40-L\` / \`${cap40Viewer.toLocaleString("en-US")} B\`). Build a custom hash-addressed codec (\`0x00 || sha256(wasm)\`) only when \`fhir-generic\` exceeds your budget or you need a canonical closed FHIR profile with 5×–100× further byte savings.
   - **Closed FHIR profiles & escapes:** Keep FHIR R4 \`required\` ValueSets complete (or \`@profile-fixed\` with rationale), route open \`CodeableConcept\` escapes through \`shc2-codec-kit::strpool\` preserving \`display\`/\`text\`, reuse \`crates/shc2-codec-kit\` (\`fhir_bundle\`, \`strpool\`, \`bits\`, \`date\`, \`json\`, \`shlink\`, \`export_shc_codec!\`), compile \`#![no_std]\` zero-import zero-float WASM, and pass \`bun run docs:gen && bun run docs:check\` plus \`bun tools/check-profiles.ts <name> --compile --tx online\` (HL7 FHIR Validator 7.0.5).
2. **TypeScript \`model.d.ts\` Style Guide** — Published: ${SITE}build/codec/schema-guide/ · Repo: \`docs/model-dts-guide.md\`
   - Mirrors closed FSH \`StructureDefinition\`s 1:1 inside \`{ bundle?, shlink? }\`: file-top metadata banner, top-down sections, JSDoc bounds (\`@minimum\`, \`@maximum\`, \`@minItems\`, \`@maxItems\`, \`@maxLength\`, \`@code\`), exact UCUM decimals (zero floats), explicit absence vs. negative semantics, optional mathematically verified \`codec-derived\` summaries, and derived JSON Schema freshness (\`bun run schemas:check\`).
3. **FHIR-Native Visualization & Viewer Plugin Guide** — Published: ${SITE}build/codec/visualization-guide/ · Repo: \`docs/visualization-guide.md\`
   - **Zero codec coupling:** Score and render standard FHIR \`Bundle\` JSON only via \`canRender(bundle)\` (\`100\` explicit IG profile/CodeSystem, \`85\` unambiguous resourceType/LOINC/SNOMED, \`75\` broader fallback, \`1\` universal fallback); place clinical safety alerts (\`role="alert"\`) at top, label \`codec-derived\` and viewer-estimated metrics honestly, escape all strings via \`esc()\`, and keep \`320px–1280px\` layouts overflow-free.
4. **Closed FHIR R4 Profile Suites (All 14/14 Domain Codecs)** — Profiles Hub: ${SITE}profiles/ · Reference: ${SITE}codecs/ips-full/profiles/
   - All 14 domain codecs publish FSH/SUSHI suites under \`codecs/<name>/profiles/\` (8 derived from pinned upstream HL7 IGs — IPS 2.0.1, CardX HTN 1.0.0, HL7 CGM 1.0.0, mCODE 4.0.0, C4DIC 1.1.0, US Core 7.0.0, PACIO ADI 1.0.0, Genomics Reporting 3.0.0 — and 6 on base FHIR R4 \`4.0.1\`). Reference \`from-bundle.ts\` projectors (\`ips-full\`, \`bp-smbp\`, \`cgm-agp\`) project open EHR Bundles into \`{ bundle: ClosedFhirBundle }\` with \`clinicalUnmapped[]\` receipts and hybrid \`Bundle.meta.profile\` strict opt-in.

---

## Architecture at a Glance

\`\`\`
Path 1 — Universal Multi-Version FHIR Bundle + Embedded Link (fhir-generic, registered id ${fgId}):
[{ "bundle"?: AnyFhirBundle (R4/R4B/R5/R6), "shlink"?: EmbeddedLink }]
    ──► prepareBundle() (default deep resource:N rewrite; preserveIds opt-out)
    ──► shc2-fhir-engine v3 (Pure-Spec HL7 schema + TPK2 + SpecDict-2M + Brotli-11 / LZMA1)
    ──► pack({ codec: { id: ${fgId} }, input }) ──► [${fgHex}][payload][2B SHA-256]
    ──► QR / Link ──► codecs/${fgId}.wasm :: shc_decode() ──► { "bundle"?, "shlink"? }

Path 2 — Hash-Addressed Specialty Domain Codec (all 14 domains, 0x00 || sha256(wasm)):
[Closed FHIR R4 Bundle (or Open EHR Bundle via fromBundle())]
    ──► { "bundle"?: ClosedFhirBundle, "shlink"?: EmbeddedLink }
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
                                Identical Closed FHIR R4 { "bundle"?, "shlink"? } ──► Viewer / EHR
                                       (shc_encode(shc_decode(wire)) === wire)
\`\`\`

Key design guarantees:
- **Zero server dependency:** Everything after \`#\` stays on-device; decoding runs locally in zero-import WebAssembly inside an isolated Web Worker.
- **Universal single card-contents contract:** Every FHIR-speaking codec accepts and emits \`{ "bundle"?: Bundle, "shlink"?: EmbeddedLink }\` (bare top-level \`Bundle\` rejected).
- **Registered baselines (\`raw\` id \`1\`, \`fhir-generic\` id \`${fgId}\`):** \`raw\` carries arbitrary binary or verbatim UTF-8 JSON with zero WASM; \`fhir-generic\` compresses arbitrary open FHIR R4/R4B/R5/R6 Bundles and/or embedded links with Pure-Spec \`shc2-fhir-engine\` v3 and deep \`resource:N\` reference rewriting (\`canonical: false\`, \`preserveOriginalIds: true\`).
- **${domainCount} hash-addressed specialty domain codecs (\`0x00 || sha256(wasm)\`):** All ${domainCount} clinical domain codecs deploy without a central registry, enforce closed FSH FHIR R4 profiles inside WASM, and share common \`shc2-codec-kit\` / \`shc2-fhir-engine\` primitives (including \`shc2-codec-kit::strpool\`, a byte-aligned \`\\0\`-delimited string pool with raw UTF-8, static canonical Huffman, and deterministic preset-dictionary RFC 1951 raw DEFLATE, \`spec/codec-kit.md\`).
- **Unsigned default + composable algorithm-agile auth:** Cards carry no cryptographic signature by default for patient-reported records; optional authentication wrappers (\`0x80 0x00\`) support post-quantum FIPS 204 \`ML-DSA-65\` (\`AUTH_ALG.ML_DSA_65 = 1\`, QR hash lists, inline links/files, and \`BIND_TO_CARD\` linked records) plus classical transitional \`ES384\` (\`AUTH_ALG.ES384 = 4\`, 96 B raw \`r || s\`, ~+134 B offline QR today; rejectable by PQ-only readers via \`allowedAlgs\`), always checked before any codec runs.
- **Explicit subset marking:** When a sender exports a trimmed subset of a record to fit a QR budget, tag \`Bundle.meta.tag\` with \`http://terminology.hl7.org/CodeSystem/v3-ObservationValue#SUBSETTED\` and never alter or round recorded clinical values.

---

## Live Published Artifacts

${fhirGenericArtifactBlock}- **\`cycle-log\` WASM (hash-addressed \`0x00 || sha256\` — canonical longitudinal cycle/health tracking):** ${SITE}${clModuleBySha256}
  - Size: **${clBytes.toLocaleString("en-US")} bytes** (${formatWasmSize(clBytes)}${clManifest ? `, ${formatWasmSize(clManifest.brotliBytes)} brotli, max ${clManifest.declaredMaxMemoryPages} pages` : ""}, zero imports, zero floats)
  - SHA-256: \`${clSha256}\`
  - Hub: ${SITE}codecs/cycle-log/ · Format: ${SITE}codecs/cycle-log/format/ · Mapping: ${SITE}codecs/cycle-log/mapping/
- **Browser / Node / Bun helper library (ES module):** ${SITE}lib/shc2.js
  - Exports: \`bytesToDigits\`, \`digitsToBytes\`, \`cardBytesFromText\`, \`toLinkText\`, \`SCHEME\`, \`pack\`, \`parse\`, \`runCodec\`, \`CodecError\`, \`LIMITS\`, \`encodeQr\`, \`qrToSvg\`, \`fitToBudget\`, \`evaluateBudgetSteps\`, \`measureCardQrVersion\`, \`BUDGET_LOSS_RANK\`
- **Registry JSON (registered baseline codecs: \`raw\` id \`1\`, \`fhir-generic\` id \`${fgId}\`):** ${SITE}registry.json
- **Normative Card-Contents Contract for \`cycle-log\` (TypeScript, 1:1 mirror of closed FSH profiles):** ${SITE}codecs/cycle-log/model.d.ts.txt
- **Derived JSON Schemas (2020-12, all ${totalCodecCount} codecs):** ${SITE}codecs/<name>/model.schema.json (e.g., ${SITE}codecs/cycle-log/model.schema.json, ${SITE}codecs/fhir-generic/model.schema.json)
- **FHIR CodeSystem:** ${SITE}CodeSystem/cycle-log.json
- **Closed FHIR R4 Profiles Hub (all ${totalProfileSuites}/${domainCount} domain codecs, FSH-compiled):** ${SITE}profiles/
${closedProfilesBullets}
- **Policy-Pinned FIPS 204 \`ML-DSA-65\` Verifier WASM (\`VERIFY-ABI\`):** ${SITE}verify/ml-dsa-65.wasm (${verifierBytes.toLocaleString("en-US")} bytes, zero imports, zero floats, SHA-256 \`${ML_DSA_65_WASM_SHA256}\`)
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

export async function encodeCycleLog(wasmModule: WebAssembly.Module, cardContents: unknown) {
  // cardContents is { bundle?: Shc2CycleLogBundle, shlink?: ShlInput } (at least one present)
  const instance = await WebAssembly.instantiate(wasmModule, {}); // zero imports
  const { memory, shc_alloc, shc_encode } = instance.exports as {
    memory: WebAssembly.Memory;
    shc_alloc: (n: number) => number;
    shc_encode: (ptr: number, len: number) => number;
  };
  const jsonBytes = new TextEncoder().encode(JSON.stringify(cardContents));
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

If \`card.length\` exceeds your target, omit older entries and tag \`bundle.meta.tag\` with \`http://terminology.hl7.org/CodeSystem/v3-ObservationValue#SUBSETTED\` (never round recorded values), or deliver the full record via an embedded SMART Health Link.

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

## \`cycle-log\` Closed FHIR R4 Card-Contents Cheat Sheet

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
- [Evidence & Benchmarks](${SITE}evidence/): Dated research notes, cross-codec measurements (including \`fhir-generic\` \`id: 2\` baseline comparisons), WASM sandbox audit (${totalCodecCount} + 1), and generated sitemap.

### Normative Specifications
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
    if (c.builtin || !c.module) {
      published.push({
        id: c.id,
        name: c.name,
        sha256: "",
        bytes: 0,
        summary: c.summary,
        module: "",
        moduleBySha256: "",
      });
      continue;
    }
    const wasm = new Uint8Array(readFileSync(join(root, c.module)));
    const digest = hex(await sha256(wasm));
    published.push({
      id: c.id,
      name: c.name,
      sha256: digest,
      bytes: wasm.length,
      summary: c.summary,
      module: c.name === "shc2-merkle" ? "wasm/shc2-merkle-decode.wasm" : `codecs/${c.id}.wasm`,
      moduleBySha256: `codecs/sha256/${digest}.wasm`,
    });
  }
  const extensions = await measureExtensions();
  const demo = await buildDemoIssuer(extensions);
  const { llms, llmsFull } = buildLlms({ published, extensions, demo });
  const outDir = join(import.meta.dir, "../dist");
  mkdirSync(outDir, { recursive: true });
  writeFileSync(join(outDir, "llms.txt"), llms);
  writeFileSync(join(outDir, "llms-full.txt"), llmsFull);
  console.log(`wrote web/dist/llms.txt (${llms.length} B) and web/dist/llms-full.txt (${llmsFull.length} B)`);
}
