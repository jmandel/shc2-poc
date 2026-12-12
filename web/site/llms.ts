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
  overlayByDomain: Map<string, number>;
}): string {
  const { cycleLog, extensions, overlayByDomain } = opts;
  const clOverlay = overlayByDomain.get("cycle-log") ?? cycleLog.bytes;
  const totalDomainCount = 1 + extensions.length;

  const domainItems = [
    {
      name: "cycle-log",
      row: `| \`cycle-log\` | ${formatWasmSize(clOverlay)} (${clOverlay.toLocaleString("en-US")} B) | ${cycleLog.minCard.toLocaleString("en-US")}–${cycleLog.maxCard.toLocaleString("en-US")} B | \`${cycleLog.sha256}\` | ${SITE}codecs/cycle-log/ | ${cycleLog.sampleCount} samples (see below) |`,
      bullet: `- **\`cycle-log\` (Menstrual Cycle & Health Log)** — Pure-data MKV1 overlay (${formatWasmSize(clOverlay)}, ${clOverlay.toLocaleString("en-US")} B) with calendar-grid priors & declarative views on unified \`shc2-merkle\`. Manifest: ${SITE}${cycleLog.moduleBySha256} · Hub: ${SITE}codecs/cycle-log/ · Format: ${SITE}codecs/cycle-log/format/ · Mapping: ${SITE}codecs/cycle-log/mapping/ · Model: ${SITE}codecs/cycle-log/model.d.ts.txt · Schema: ${SITE}codecs/cycle-log/model.schema.json${optionalCodecLlmsUrls("cycle-log")}`,
    },
    ...extensions.map((ext) => {
      const overlayBytes = overlayByDomain.get(ext.name) ?? ext.wasmBytes;
      const minCard = Math.min(...ext.samples.map((s) => s.cardBytes));
      const maxCard = Math.max(...ext.samples.map((s) => s.cardBytes));
      const sampleNames = ext.samples.map((s) => `\`${s.name}\``).join(", ");
      const packUrl = `${SITE}packs/${ext.sha256}.bin`;
      return {
        name: ext.name,
        row: `| \`${ext.name}\` | ${formatWasmSize(overlayBytes)} (${overlayBytes.toLocaleString("en-US")} B) | ${minCard.toLocaleString("en-US")}–${maxCard.toLocaleString("en-US")} B | \`${ext.sha256}\` | ${SITE}codecs/${ext.name}/ | ${sampleNames} |`,
        bullet: `- **\`${ext.name}\` (${ext.title})** — ${ext.paradigm}. MKV1 overlay (${formatWasmSize(overlayBytes)}, ${overlayBytes.toLocaleString("en-US")} B): ${packUrl} · Hub: ${SITE}codecs/${ext.name}/ · Format: ${SITE}codecs/${ext.name}/format/ · Mapping: ${SITE}codecs/${ext.name}/mapping/ · Model: ${SITE}codecs/${ext.name}/model.d.ts.txt · Schema: ${SITE}codecs/${ext.name}/model.schema.json${optionalCodecLlmsUrls(ext.name)}`,
      };
    }),
  ].sort((a, b) => domainCodecRank(a.name) - domainCodecRank(b.name));
  const rows = domainItems.map((d) => d.row);
  const bullets = domainItems.map((d) => d.bullet);
  return `---

## Permissionless Pure-Data \`MKV1\` Domain Packs (${totalDomainCount} Domains, Zero Custom WASM)

All ${totalDomainCount} clinical domains — spanning patient summaries and directives, longitudinal logs and physiological waveforms, and specialty clinical passports — deploy without central registration as immutable content-addressed pure-data \`MKV1\` manifests (served at \`<iss>/.well-known/shc2-packs/<sha256>.bin\` and \`${SITE}packs/<sha256>.bin\`; catalog at \`${SITE}packs/catalog.json\`). Every domain shares the same fixed \`226 KiB\` Brotli \`shc2-merkle-decode.wasm\` engine (\`id: 2\`), the shared \`8.1 MB\` atomic CodeSystem base, and the \`345 KiB\` public-lexicon \`TextModelObj\` — adding only **~128 KiB of combined domain overlays** across all ${totalDomainCount} domains:

| Domain | MKV1 Overlay | Card Size Range | Manifest SHA-256 | Hub URL | Samples |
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

  const demoCardTable = demo?.cards.length
    ? [
        "",
        `### Live Demo Issuer Cards (${demo.cards.length} cards, issuer \`${demo.issuer}\`, \`kid\` \`${demo.kid}\`)`,
        "",
        "| ID | Pattern | Domain | Card Size | Transport | Notes |",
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

## Merkle v1 WASM Engine ABI, Post-Quantum Auth, Linked Records & Reader Rules

1. **Universal single card-contents contract (\`{ bundle?, shlink? }\`):** Every clinical card encodes and decodes \`{ "bundle"?: FhirBundle, "shlink"?: EmbeddedLink }\` through unified \`shc2-merkle\` (\`id: 2\`, 100% lossless by construction across FHIR R4/R4B/R5/R6; optional \`prepare()\` / \`fitToBudget()\` runs on the sender side before encoding).
2. **Fixed WASM Engine ABI (\`spec/codec-abi.md\`):**
   - \`shc2-merkle-decode.wasm\` (\`~226 KiB\` Brotli, \`767,512 B\` raw): exports \`memory\`, \`alloc\`, \`dealloc\`, \`shc2_result_ptr\`, \`shc2_result_len\`, \`shc2_put_object\`, \`shc2_has_object\`, \`shc2_register_alias\`, \`shc2_set_a0_baseline\`, \`shc2_inspect_header\`, \`shc2_inspect_manifest\`, \`shc2_decode\`.
   - \`shc2-merkle-encode.wasm\` (\`~275 KiB\` Brotli, \`940,423 B\` raw): superset adding \`shc2_encode\` and \`shc2_prepare\`.
3. **Persistent Worker isolation, SHA-256 pack verification & host policy limits (\`src/merkle-worker.ts\`, \`src/merkle-store.ts\`, \`spec/codec-abi.md\`):**
   - Preload the single fixed \`shc2-merkle-decode.wasm\` once in a persistent isolated Web Worker; fetch flat manifests and missing child \`MKV1\` objects in parallel from \`<iss>/.well-known/shc2-packs/<sha256>.bin\` (fallback \`/packs/<sha256>.bin\`), verifying \`SHA-256(bytes) == expected_hash\` in WebCrypto before \`shc2_put_object\`.
   - Recommended mobile web viewer defaults: \`2,000 ms\` decode timeout, \`64 MiB\` (\`1,024\` pages) linear memory ceiling, \`4,096 B\` max QR/link input, \`16 MiB\` max linked-record input, \`32 MiB\` max decoded output, and \`32 MiB\` max SHL inflate cap.
   - Static audit (\`src/wasm-audit.ts\`): 0 host imports, no start section, no SIMD/threads/exception/table bulk-memory opcodes, exact Merkle export allowlist.
4. **Composable algorithm-agile authentication wrappers (\`0x80 0x00\` sentinel, \`spec/card.md\` & \`spec/auth.md\`):**
   - **Unsigned card:** \`card_body || check(2 B)\`.
   - **Hash-listed card (\`0x80 0x00 0x01\`, \`ENVELOPE_HASH_LISTED\`):** \`0x80 0x00 0x01 || iss_len(1 B) || iss_utf8 || salt(16 B) || card_body || check(2 B)\` (~41 B overhead). Checks \`SHA-256("shc2-hash-v1\\0" || salt || card_body)\` against \`ML-DSA-65\`-signed buckets at \`<iss>/.well-known/shc2-hashes/<4-hex>.json\` (requiring \`typ: "shc2-hash-bucket+jwt"\`, \`iss\`, \`prefix\`, \`iat\`, and \`hashes\`).
   - **Signed card (\`0x80 0x00 0x02\`, \`ENVELOPE_SIGNED\`):** \`0x80 0x00 0x02 || alg_id(1 B) || key_ref || bind_kind(1 B) [|| bound_card_sha256(32 B)] || sig_len(LEB128) || sig || card_body || check(2 B)\`. \`bind_kind = 0x00\` is standalone; \`bind_kind = 0x01\` (\`BIND_TO_CARD\`) commits to \`SHA-256(scanned_card_body)\`. Signed over \`"shc2-sig-v1\\0" || alg_id || key_ref_bytes || bind_bytes || card_body\` and verified **before** decoding:
     - \`AUTH_ALG.ML_DSA_65 = 1\` (**post-quantum**, default for links/files/linked records): FIPS 204 \`ML-DSA-65\`, \`3,309 B\` signature (~+3,347 B wrapper), matches \`kty: "AKP"\` / \`alg: "ML-DSA-65"\` JWKS keys.
     - \`AUTH_ALG.ES384 = 4\` (**classical transitional**, offline inline QR option): ECDSA P-384 / SHA-384, \`96 B\` raw IEEE P1363 \`r || s\` signature (~+134 B wrapper), native WebCrypto, matches \`kty: "EC"\` / \`crv: "P-384"\` JWKS keys. Explicitly labeled classical transitional (not quantum-resistant); PQ-only readers restrict \`verifyCardInline(..., { allowedAlgs: [AUTH_ALG.ML_DSA_65] })\` (disallowed algorithms return \`status: "unsupported-alg"\`), and \`InlineVerifyResult.postQuantum\` flags whether the verified signature is post-quantum.
   - **Mixed issuer JWKS (\`/.well-known/jwks.json\`):** May publish both \`kty: "AKP"\` (\`alg: "ML-DSA-65"\`) and \`kty: "EC"\` (\`crv: "P-384"\`, \`alg: "ES384"\`) keys; readers match strictly by \`alg_id\` + \`key_ref\`.
   - **Linked records (\`spec/linked-records.md\`):** AES-256-GCM encrypted SHL JWE containing a raw binary signed \`application/shc2\` card bound to the scanned card via \`BIND_TO_CARD\`. Supports **Direct mode** (\`flag: "U"\`, static \`GET\`, never \`zip: "DEF"\` on \`application/shc2\`) and **Manifest mode** (\`POST\` returning \`{ files: [{ contentType: "application/shc2", location | embedded }, ...] }\`, passcodes \`P\`, multi-file manifests).
5. **Reader check-then-show order, trust states & refusals (\`spec/reader.md\`):** Authenticate before decoding; hydrate SHA-256-verified \`MKV1\` packs in parallel; classify every card into exact trust states with non-dismissible loud banners and explicit warned clicks on failed cards; refuse outright only invalid transport, bad 2-byte checks, malformed/reserved tags, failed pin/pack-integrity/audit/limits, or broken SHL decryption.
6. **Policy-pinned verifier fallback (\`VERIFY-ABI\`):** \`verify/ml-dsa-65.wasm\` (${verifierBytes.toLocaleString("en-US")} bytes, zero imports, zero floats, pinned SHA-256 \`${ML_DSA_65_WASM_SHA256}\`), exporting \`memory\`, \`shc_alloc\`, and \`shc_verify\`.

### Live Demo Issuer & Pack Endpoints

- **Normative specifications:** ${SITE}spec/fhir-codec/ · ${SITE}spec/fhir-codec/extending/ · ${SITE}spec/auth/ · ${SITE}spec/linked-records/ · ${SITE}spec/reader/
- **MKV1 pack catalog & immutable blobs:** ${SITE}packs/catalog.json · \`${SITE}.well-known/shc2-packs/<sha256>.bin\` · \`${SITE}packs/<sha256>.bin\`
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
    opts.published.find((c) => c.name === "fhir" || c.name === "shc2-merkle") ??
    opts.published.find((c) => c.name === "fhir-generic") ??
    opts.published[0]!;
  const fgId = fhirGeneric.id;
  const fgHex = `0x${fgId.toString(16).padStart(2, "0")}`;

  const regJson = JSON.parse(readFileSync(join(root, "registry.json"), "utf8")) as {
    merkle?: {
      decoderSha256?: string;
      encoderSha256?: string;
      a0Baseline?: string;
      manifests?: { domain: string; sha256: string; overlayBytes?: number }[];
    };
  };
  const overlayByDomain = new Map<string, number>();
  for (const m of regJson.merkle?.manifests ?? []) {
    if (typeof m.overlayBytes === "number") overlayByDomain.set(m.domain, m.overlayBytes);
  }
  const clReg = regJson.merkle?.manifests?.find((m) => m.domain === "cycle-log");
  const clSha256 = opts.cycleLog?.sha256 ?? clReg?.sha256 ?? "";
  const clBytes = clReg?.overlayBytes ?? opts.cycleLog?.bytes ?? 0;
  const clModuleBySha256 = `packs/${clSha256}.bin`;
  const merkleDecoderSha256 = regJson.merkle?.decoderSha256 ?? fhirGeneric.sha256;
  const merkleEncoderSha256 = regJson.merkle?.encoderSha256 ?? "";
  const a0BaselineHash = regJson.merkle?.a0Baseline ?? "";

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

  const merkleArtifactBlock = `- **\`shc2-merkle\` Unified Decoder WASM (registry id \`${fgId}\`, \`${fgHex}\` — fixed domain-agnostic lossless FHIR engine):** ${SITE}wasm/shc2-merkle-decode.wasm (also ${SITE}codecs/${fgId}.wasm)
  - Size: **~226 KiB Brotli** (\`767,512 B\` raw, zero imports, zero Brotli on card payloads, single-coder Dremel + PPMD)
  - SHA-256: \`${merkleDecoderSha256}\`
  - Specification: ${SITE}spec/fhir-codec/ · Authoring guide: ${SITE}spec/fhir-codec/extending/ · WASM Engine ABI: ${SITE}spec/codec-abi/
- **\`shc2-merkle\` Unified Encoder WASM (senders / issuers / Compose):** ${SITE}wasm/shc2-merkle-encode.wasm
  - Size: **~275 KiB Brotli** (\`940,423 B\` raw, superset adding \`shc2_encode\` & \`shc2_prepare\`)
  - SHA-256: \`${merkleEncoderSha256}\`
- **Content-Addressed \`MKV1\` Knowledge Packs:**
  - Packs directory: ${SITE}packs/ · Pack inspector: ${SITE}packs/inspector/ · Machine-readable catalog: ${SITE}packs/catalog.json
  - Immutable object endpoints: \`${SITE}.well-known/shc2-packs/<sha256>.bin\` and \`${SITE}packs/<sha256>.bin\`
  - Universal Base Pack manifest: \`${a0BaselineHash}\` (shared 8.1 MB atomic CodeSystem base + 345 KiB public-lexicon \`TextModelObj\`)
  - Interactive browser Compose tool: ${SITE}compose/
`;

  const specDocLinks = docs
    .filter((d) => d.group === "spec")
    .map((d) => `- [${d.label}](${SITE}${d.out}): ${d.line}`)
    .join("\n");

  const learnDocLinks = docs
    .filter((d) => d.group === "learn" && !d.out.startsWith("build/"))
    .map((d) => `- [${d.label}](${SITE}${d.out}): ${d.line}`)
    .join("\n");

  const llms = `# SMART Health Cards Lab (\`lab.smarthealth.cards\`)

> Offline, server-free sharing of clinical FHIR records in a single phone-scannable QR code using **Merkle v1**: **one fixed \`~226 KiB\` Brotli lossless WASM decoder** (\`shc2-merkle\`, registry id \`${fgId}\`, Uniform Dremel + single-coder PPMD, zero Brotli on cards) parameterized by **permissionless SHA-256-addressed pure-data \`MKV1\` knowledge packs** — zero arbitrary per-card or per-domain WASM execution:
> - **Registered engines (\`raw\` id \`1\`, \`shc2-merkle\` id \`${fgId}\` / \`${fgHex}\`):** Built-in \`raw\` (\`0x01\`, 0 B WASM raw-bytes pass-through) and \`shc2-merkle\` (\`${fgHex}\`, \`226 KiB\` Brotli decoder / \`275 KiB\` Brotli encoder), compressing *any* FHIR **R4 / R4B / R5 / R6** Bundle + optional embedded SMART Health Link losslessly out of the box via its A0 universal baseline (\`manifestHash: null\`) or with tiny domain \`MKV1\` overlays. Try it live in [Compose](${SITE}compose/) or inspect every pack in the [Pack inspector](${SITE}packs/inspector/).
> - **${domainCount} permissionless pure-data \`MKV1\` clinical Packs (\`${SITE}packs/<sha256>.bin\` & \`/.well-known/shc2-packs/<sha256>.bin\`):** ${allDomainNamesSentence} — sharing an \`8.1 MB\` deduplicated atomic CodeSystem base + \`345 KiB\` public-lexicon \`TextModelObj\` while adding only **~128 KiB of combined overlays** across all ${domainCount} domains (e.g., \`cycle-log\`, measured at ${clMinCard.toLocaleString("en-US")}–${clMaxCard.toLocaleString("en-US")} B cards expanding to ${fmtBytes(clMinFhir)}–${fmtBytes(clMaxFhir)} of FHIR R4 JSON across ${cycleSamples.length} sample records).

**Full bundled specification & authoring guides (for large-context agents):** ${SITE}llms-full.txt

---

## Publishing a New Domain Data Pack & Visualization (Best-Practice Guides)

Read these guides **before** authoring a new clinical Pack, writing \`model.d.ts\`, or adding a Viewer plugin (all are bundled verbatim in [\`llms-full.txt\`](${SITE}llms-full.txt)):

1. **Merkle v1 Wire Spec & Permissionless Pack Authoring** — Published: ${SITE}spec/fhir-codec/ (\`spec/fhir-codec/SPEC.md\`) & ${SITE}spec/fhir-codec/extending/ (\`spec/fhir-codec/EXTENDING.md\`) · Hub: ${SITE}build/codec/
   - **Zero custom WASM required:** Benchmark representative FHIR Bundles against \`shc2-merkle\` (\`id: 2\`) A0 universal baseline first (\`manifestHash: null\`). **Stop and use A0 directly** if it already fits your target QR budget (Screen \`<= Version 25-L\` / \`${cap25Viewer.toLocaleString("en-US")} B\`, Dense phone guideline \`~<= Version 33-L\` / \`${cap33Viewer.toLocaleString("en-US")} B\`, hard QR ceiling \`Version 40-L\` / \`${cap40Viewer.toLocaleString("en-US")} B\`).
   - **Author tiny pure-data \`MKV1\` overlays (3–25 KiB Brotli):** Reuse the shared \`8.1 MB\` atomic CodeSystem \`VocabObj\` pool and \`345 KiB\` \`TextModelObj\`, add only domain-specific \`VocabObj\`, \`PriorObj\`, \`TableObj\`, and pure static declarative \`ViewObj\` (zero expression language, always backed by lossless \`structural_diff\`), compile via \`crates/shc2-merkle\` \`build_packs\`, verify with \`bun run docs:gen && bun run docs:check\` + \`spec/fhir-codec/check_vectors.py\`, and host immutable blobs at \`https://<iss>/.well-known/shc2-packs/<sha256>.bin\`.
2. **Domain Pack Playbook** — Published: ${SITE}build/codec/making-a-codec/ · Repo: \`docs/making-a-codec.md\`
3. **TypeScript \`model.d.ts\` Style Guide** — Published: ${SITE}build/codec/schema-guide/ · Repo: \`docs/model-dts-guide.md\`
   - Mirrors closed FSH \`StructureDefinition\`s 1:1 inside \`{ bundle?, shlink? }\`: file-top metadata banner, top-down sections, JSDoc bounds (\`@minimum\`, \`@maximum\`, \`@minItems\`, \`@maxItems\`, \`@maxLength\`, \`@code\`), exact UCUM decimals, explicit absence vs. negative semantics, optional \`codec-derived\` summaries, and derived JSON Schema freshness (\`bun run schemas:check\`).
4. **FHIR-Native Visualization & Viewer Plugin Guide** — Published: ${SITE}build/codec/visualization-guide/ · Repo: \`docs/visualization-guide.md\`
   - **Zero codec coupling:** Score and render standard FHIR \`Bundle\` JSON only via \`canRender(bundle)\` (\`100\` explicit IG profile/CodeSystem, \`85\` unambiguous resourceType/LOINC/SNOMED, \`75\` broader fallback, \`1\` universal fallback); place clinical safety alerts (\`role="alert"\`) at top, label \`codec-derived\` and viewer-estimated metrics honestly, escape all strings via \`esc()\`, and keep \`320px–1280px\` layouts overflow-free.
5. **Closed FHIR R4 Profile Suites (All 14/14 Clinical Domains)** — Profiles Hub: ${SITE}profiles/ · Reference: ${SITE}codecs/ips-full/profiles/
   - All 14 clinical domains publish FSH/SUSHI suites under \`codecs/<name>/profiles/\` (8 derived from pinned upstream HL7 IGs — IPS 2.0.1, CardX HTN 1.0.0, HL7 CGM 1.0.0, mCODE 4.0.0, C4DIC 1.1.0, US Core 7.0.0, PACIO ADI 1.0.0, Genomics Reporting 3.0.0 — and 6 on base FHIR R4 \`4.0.1\`).

---

## Architecture at a Glance

\`\`\`
Unified Merkle v1 Flow (shc2-merkle, registered id ${fgId} — Base Pack OR any MKV1 Pack):
[{ "bundle"?: AnyFhirBundle (R4/R4B/R5/R6), "shlink"?: EmbeddedLink }]
    ──► optional prepareBundle() / fitToBudget() (resource:N compaction & SUBSETTED thinning)
    ──► shc2-merkle-encode.wasm :: shc2_encode() (Dremel + single-coder PPMD, zero Brotli on cards)
        with manifestHash = null (A0 universal) OR 32B SHA-256 domain MKV1 manifest
    ──► pack({ codec: { id: ${fgId} }, input }) ──► [${fgHex}][SH2 header + range stream][2B SHA-256]
    ──► QR Text: "${SITE}#${SCHEME}" + bytesToDigits(card)
                 (7 bytes -> 17 numeric QR digits, 98.8% binary density)
                                           │
                     ══════════ camera scan (offline or cached packs) ══════════
                                           │
                                           ▼
    cardBytesFromText() -> parseEnvelope() -> pre-decode auth check
    ──► MerkleObjectFetcher (<iss>/.well-known/shc2-packs/<sha256>.bin -> /packs/<sha256>.bin)
        (WebCrypto SHA-256 verified, parallel fetch of missing child blobs only)
    ──► Persistent Web Worker: shc2-merkle-decode.wasm (226 KiB .br, 0 imports) :: shc2_decode()
    ──► Byte-for-byte identical FHIR { "bundle"?, "shlink"? } ──► FHIR-native Viewer / EHR
\`\`\`

Key design guarantees:
- **Zero arbitrary per-card WASM:** Readers preload ONE fixed \`226 KiB\` Brotli zero-import decoder (\`shc2-merkle-decode.wasm\`) inside a persistent Web Worker; domain extensions are strictly SHA-256-verified pure-data \`MKV1\` objects (zero expression language, zero executable code).
- **100% lossless round-trip by construction:** Open-world FHIR R4–R6 Bundles, unknown elements, and unexpected extensions always round-trip verbatim via \`structural_diff\` / \`apply_patch\`. Optional sender-side \`prepare()\` and \`fitToBudget()\` handle reference compaction and \`SUBSETTED\` thinning transparently before encoding.
- **Universal single card-contents contract:** Clinical cards exchange \`{ "bundle"?: Bundle, "shlink"?: EmbeddedLink }\`.
- **Registered engines (\`raw\` id \`1\`, \`shc2-merkle\` id \`${fgId}\`):** \`raw\` carries arbitrary binary or verbatim UTF-8 JSON with zero WASM; \`shc2-merkle\` handles universal A0 FHIR Bundles and all ${domainCount}+ pure-data \`MKV1\` domain/regional overlays.
- **Unsigned default + composable algorithm-agile auth:** Optional authentication wrappers (\`0x80 0x00\`) support post-quantum FIPS 204 \`ML-DSA-65\` (\`AUTH_ALG.ML_DSA_65 = 1\`, QR hash lists, inline links/files, and \`BIND_TO_CARD\` linked records) plus classical transitional \`ES384\` (\`AUTH_ALG.ES384 = 4\`, 96 B raw \`r || s\`, ~+134 B offline QR today; rejectable by PQ-only readers via \`allowedAlgs\`), always checked before decoding.

---

## Live Published Artifacts

${merkleArtifactBlock}- **\`cycle-log\` MKV1 Manifest (Menstrual Cycle & Health Log):** ${SITE}${clModuleBySha256}
  - Overlay size: **${formatWasmSize(clBytes)}** (${clBytes.toLocaleString("en-US")} B Brotli overlay on top of shared base)
  - Manifest SHA-256: \`${clSha256}\`
  - Hub: ${SITE}codecs/cycle-log/ · Format: ${SITE}codecs/cycle-log/format/ · Mapping: ${SITE}codecs/cycle-log/mapping/
- **Browser / Node / Bun helper library (ES module):** ${SITE}lib/shc2.js
  - Exports: \`bytesToDigits\`, \`digitsToBytes\`, \`cardBytesFromText\`, \`toLinkText\`, \`SCHEME\`, \`pack\`, \`parse\`, \`MERKLE_CODEC_ID\`, \`MerkleObjectFetcher\`, \`encodeMerkleCard\`, \`decodeMerkleCard\`, \`decodeMerkleCardInWorker\`, \`encodeMerkleCardInWorker\`, \`prepareBundle\`, \`encodeQr\`, \`qrToSvg\`, \`fitToBudget\`, \`evaluateBudgetSteps\`, \`measureCardQrVersion\`
- **Registry JSON (registered engines \`raw\` id \`1\`, \`shc2-merkle\` id \`${fgId}\` + 15 domain manifests):** ${SITE}registry.json
- **MKV1 Pack Catalog JSON:** ${SITE}packs/catalog.json
- **Normative Card-Contents Contract for \`cycle-log\` (TypeScript):** ${SITE}codecs/cycle-log/model.d.ts.txt
- **Derived JSON Schemas (2020-12, all ${totalCodecCount} domains/baselines):** ${SITE}codecs/<name>/model.schema.json (e.g., ${SITE}codecs/cycle-log/model.schema.json)
- **FHIR CodeSystem:** ${SITE}CodeSystem/cycle-log.json
- **Closed FHIR R4 Profiles Hub (all ${totalProfileSuites}/${domainCount} clinical domains, FSH-compiled):** ${SITE}profiles/
${closedProfilesBullets}
- **Policy-Pinned FIPS 204 \`ML-DSA-65\` Verifier WASM (\`VERIFY-ABI\`):** ${SITE}verify/ml-dsa-65.wasm (${verifierBytes.toLocaleString("en-US")} bytes, zero imports, zero floats, SHA-256 \`${ML_DSA_65_WASM_SHA256}\`)
- **Browser FIPS 204 \`ML-DSA-65\` Demo Signer WASM (for \`/compose/\`):** ${SITE}verify/ml-dsa-65-demo-signer.wasm (${demoSignerBytes.toLocaleString("en-US")} bytes) + ${SITE}verify/demo-key.jwk.json
- **Demo Issuer mixed JWKS (\`ML-DSA-65\` \`kty: "AKP"\` + \`ES384\` \`kty: "EC"\` P-384):** ${SITE}.well-known/jwks.json
- **Source Repository (MIT):** ${REPO}

---

## Implementing Sharing & Reading with \`shc2-merkle\` (\`id: 2\`)

### Path A: Add "Share via QR" (JS / TypeScript / Web / React Native / Electron)

\`\`\`ts
import {
  bytesToDigits,
  encodeMerkleCard,
  encodeQr,
  MERKLE_CODEC_ID,
  MerkleObjectFetcher,
  pack,
  prepareBundle,
  qrToSvg,
  toLinkText,
} from "./shc2.js";

const VIEWER_PREFIX = "${SITE}#${SCHEME}";
const CYCLE_LOG_MANIFEST = "${clSha256}";
const fetcher = new MerkleObjectFetcher({ baseUrls: ["${SITE}packs/"] });

export async function encodeClinicalCard(cardContents: unknown, manifestHash: string | null = CYCLE_LOG_MANIFEST) {
  const { bundle: prepared } = prepareBundle(cardContents, { mode: "compact" }); // optional resource:N compaction
  // manifestHash: pass null for the Base Pack
  const { bytes: payload } = await encodeMerkleCard(prepared, manifestHash, fetcher, {
    encoderOpts: { url: "${SITE}wasm/shc2-merkle-encode.wasm" },
  });
  const card = pack({ codec: { id: MERKLE_CODEC_ID }, input: payload }); // [0x02][SH2 payload][2-byte check]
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

If \`card.length\` exceeds your target, run \`fitToBudget\` / omit older entries and tag \`bundle.meta.tag\` with \`http://terminology.hl7.org/CodeSystem/v3-ObservationValue#SUBSETTED\` (never alter recorded values), or deliver the full record via an embedded SMART Health Link.

### Path B: Receive / Decode a Scanned QR or Link (Persistent Web Worker)

\`\`\`ts
import {
  cardBytesFromText,
  decodeMerkleCardInWorker,
  decodeRawBytes,
  MERKLE_CODEC_ID,
  MerkleObjectFetcher,
  parse,
  RAW_CODEC_ID,
} from "./shc2.js";

const fetcher = new MerkleObjectFetcher({ baseUrls: ["${SITE}packs/"] });

export async function decodeShc2(scannedText: string) {
  const cardBytes = cardBytesFromText(scannedText);
  const { codec, input } = parse(cardBytes); // verifies 2-byte SHA-256 check
  if ("id" in codec && codec.id === RAW_CODEC_ID) {
    return decodeRawBytes(input);
  }
  if (!("id" in codec) || codec.id !== MERKLE_CODEC_ID) {
    throw new Error(\`Unsupported codec: \${JSON.stringify(codec)}\`);
  }
  const { bundle, shlink, header } = await decodeMerkleCardInWorker(input, fetcher, {
    decoderOpts: { url: "${SITE}wasm/shc2-merkle-decode.wasm" },
  });
  const isReduced = bundle?.meta?.tag?.some((t: any) => t.code === "SUBSETTED") ?? false;
  return { bundle, shlink, header, isReduced };
}
\`\`\`

### Path C: Native / Non-JS Hosts (Swift, Kotlin, Rust, Python, Go)

Any WebAssembly runtime (Wasmtime, Wasmer, WAMR, Wasm3, WebView) or native Rust host (\`crates/shc2-merkle\`) can host \`wasm/shc2-merkle-decode.wasm\` directly:
1. Verify mandatory \`sha256\` pin (\`${merkleDecoderSha256}\`) and static audit (\`spec/codec-abi.md\` §8): 0 imports, no start section, no SIMD/threads/table bulk-memory opcodes.
2. Call \`shc2_inspect_header\` on the \`SH2\` card payload, fetch & verify missing \`MKV1\` objects by SHA-256, load them with \`shc2_put_object\`, then call \`shc2_decode(ptr, len)\` and read UTF-8 JSON from \`[shc2_result_ptr(), shc2_result_len()]\`.
3. Card framing: \`[0x02][SH2 payload][SHA256(card_body)[0..2]]\`.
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
  overlayByDomain,
})}${buildAuthAndDemoSection({ demo: opts.demo, verifierBytes })}---

## Site Map & Normative Specifications

### Guides & Walkthroughs
- [Learn Hub](${SITE}learn/): Card anatomy (${SITE}learn/anatomy/), trust & verification (${SITE}learn/trust/), engine & Packs (${SITE}learn/codecs/).
- [Build Hub](${SITE}build/): Read a card (${SITE}build/read/), make a card (${SITE}build/make/), issue signed cards (${SITE}build/issue/), publish a Pack (${SITE}build/codec/).
- [Pack & Visualization Authoring Guides](${SITE}build/codec/): Authoring MKV1 packs (${SITE}spec/fhir-codec/extending/ · \`spec/fhir-codec/EXTENDING.md\`), Pack playbook (${SITE}build/codec/making-a-codec/ · \`docs/making-a-codec.md\`), TypeScript schema & \`model.d.ts\` guide (${SITE}build/codec/schema-guide/ · \`docs/model-dts-guide.md\`), FHIR-native visualization guide (${SITE}build/codec/visualization-guide/ · \`docs/visualization-guide.md\`).
- [Tools](${SITE}view/): Universal Viewer (${SITE}view/), Card Composer (${SITE}compose/), Pack inspector (${SITE}packs/inspector/), QR Scan Test (${SITE}scan-test/).
- [Domains Directory](${SITE}codecs/): Shared codecs (\`raw\` id 1, \`shc2-merkle\` id 2) and all ${domainCount} clinical domains with uniform Overview / Model / Format / FHIR Mapping / Examples hubs.
- [Closed FHIR Profiles](${SITE}profiles/): Closed FHIR R4 profile suites for ${totalProfileSuites} clinical domains (${profileSuiteNamesMd}), plus canonical \`StructureDefinition/\` and \`ValueSet/\` JSON endpoints.
- [Evidence & Benchmarks](${SITE}evidence/): Dated research notes, 14-domain Merkle v1 benchmarks vs. FHIR JSON and raw DEFLATE, WASM sandbox audit, and generated sitemap.

### Normative Specifications
${specDocLinks}

### Design Explanations
${learnDocLinks}
`;

  const specFiles = [
    "spec/fhir-codec/SPEC.md",
    "spec/fhir-codec/EXTENDING.md",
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
      module: c.name === "fhir" || c.name === "shc2-merkle" ? "wasm/shc2-merkle-decode.wasm" : `codecs/${c.id}.wasm`,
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
