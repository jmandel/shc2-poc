// Generates llms.txt and llms-full.txt for coding agents at build time.
//   bun web/site/llms.ts                writes web/dist/llms.txt and web/dist/llms-full.txt
//   import { buildLlms } from "./llms.ts"   used by web/build.ts
//
import { catalog, release } from "../../src/pack-catalog.ts";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { hex, sha256 } from "../../src/host.ts";
import { domainCodecRank } from "./shared/codec-groups.ts";
import { capacity } from "./shared/qrfit.ts";
import { VIEWER, SCHEME } from "../../src/transport.ts";
import { docList } from "./docs.ts";
import { measureExtensions, type MeasuredExtensionCodec } from "../../tools/codec-catalog.ts";
import { buildDemoIssuer, type DemoIssuerBundle } from "./demo-issuer.ts";
import {
  formatWasmSize,
  type HashAddressedCodecEntry,
} from "../pages/static/CodecsPage.tsx";
import { ML_DSA_65_WASM_SHA256 } from "../../verify/verifier.ts";
import { discoverFshProfileCodecs, type DiscoveredFshProfileCodec } from "../pages/static/ProfilesPage.tsx";
import { measure, type PersonaRow } from "../pages/static/HomePage.tsx";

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

const fmtBytes = (n: number) =>
  n >= 1_000_000 ? `${(n / 1_000_000).toFixed(2)} MB` : n >= 10_000 ? `${Math.round(n / 1000)} KB` : `${n.toLocaleString("en-US")} B`;

function optionalCodecLlmsUrls(name: string): string {
  const parts: string[] = [];
  if (existsSync(join(root, "cards", name + ".json"))) {
    parts.push(` · [Shape](${SITE}cards/${name}.json) · [Open and strict profiles](${SITE}profiles/#${name})`);
  }
  if (existsSync(join(root, "codecs", name, "profiles", "profiles.json"))) {
    parts.push(` · Reference fixtures: ${SITE}codecs/${name}/profiles/ (${SITE}codecs/${name}/profiles/profiles.json)`);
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
      bullet: `- **\`cycle-log\` (Menstrual Cycle & Health Log)** — Pure-data MKV1 overlay (${formatWasmSize(clOverlay)}, ${clOverlay.toLocaleString("en-US")} B) with calendar-grid priors & declarative views on unified \`shc2-merkle\`. Manifest: ${SITE}${cycleLog.moduleBySha256} · Page (README under "About this Pack"): ${SITE}codecs/cycle-log/ · Pieces: ${SITE}packs/inspector/#cycle-log${optionalCodecLlmsUrls("cycle-log")}`,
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
        bullet: `- **\`${ext.name}\` (${ext.title})** — MKV1 overlay (${formatWasmSize(overlayBytes)}, ${overlayBytes.toLocaleString("en-US")} B): ${packUrl} · Page (README under "About this Pack"): ${SITE}codecs/${ext.name}/ · Pieces: ${SITE}packs/inspector/#${ext.name}${optionalCodecLlmsUrls(ext.name)}`,
      };
    }),
  ].sort((a, b) => domainCodecRank(a.name) - domainCodecRank(b.name));
  const rows = domainItems.map((d) => d.row);
  const bullets = domainItems.map((d) => d.bullet);
  return `---

## Shared Packs for ${totalDomainCount} card types

The [catalog release](${SITE}packs/releases/${release}.json) pins the decoder and shared Packs. This table lists the clinical families. European IPS is an optional extra. Card sizes below are unsigned and exclude the viewer prefix.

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

1. Use the FHIR codec (ID 2) for an envelope containing a Bundle, a SMART Health Link or both.
2. Feed the encoder JSON text when preserving written decimal precision. It emits a lossless SH2 payload. The optional shc2_last_breakdown export reports stream sizes and prediction costs for the preceding encode.
3. Preload the catalog decoder, Base and required shared Packs. Verify all objects by SHA-256. Additional private Packs require prior reader support.
4. **Composable algorithm-agile authentication wrappers (\`0x80 0x00\` sentinel, \`spec/card.md\` & \`spec/auth.md\`):**
   - **Unsigned card:** \`card_body || check(2 B)\`.
   - **Hash-listed card (\`0x80 0x00 0x01\`, \`ENVELOPE_HASH_LISTED\`):** \`0x80 0x00 0x01 || iss_len(1 B) || iss_utf8 || salt(16 B) || card_body || check(2 B)\` (20 B plus the issuer name in UTF-8). Checks \`SHA-256("shc2-hash-v1\\0" || salt || card_body)\` against \`ML-DSA-65\`-signed evidence. Preload a binary snapshot on a schedule (see spec/evidence.md) or use an agreed JSON partition. The demo uses buckets at \`<iss>/.well-known/shc2-hashes/<4-hex>.json\` (requiring \`typ: "shc2-hash-bucket+jwt"\`, \`iss\`, \`prefix\`, \`iat\`, and \`hashes\`).
   - **Signed card (\`0x80 0x00 0x02\`, \`ENVELOPE_SIGNED\`):** \`0x80 0x00 0x02 || alg_id(1 B) || key_ref || bind_kind(1 B) [|| bound_card_sha256(32 B)] || sig_len(LEB128) || sig || card_body || check(2 B)\`. \`bind_kind = 0x00\` is standalone; \`bind_kind = 0x01\` (\`BIND_TO_CARD\`) commits to \`SHA-256(scanned_card_body)\`. Signed over \`"shc2-sig-v1\\0" || alg_id || key_ref_bytes || bind_bytes || card_body\` and verified **before** decoding:
     - \`AUTH_ALG.ML_DSA_65 = 1\` (**post-quantum**, default for links/files/linked records): FIPS 204 \`ML-DSA-65\`, \`3,309 B\` signature (+3,346 B with a 20-byte issuer and eight-byte key ID prefix), matches \`kty: "AKP"\` / \`alg: "ML-DSA-65"\` JWKS keys.
     - \`AUTH_ALG.ES384 = 4\` (**classical transitional**, offline inline QR option): ECDSA P-384 / SHA-384, \`96 B\` raw IEEE P1363 \`r || s\` signature (+132 B with the same issuer and key reference), native WebCrypto, matches \`kty: "EC"\` / \`crv: "P-384"\` JWKS keys. Explicitly labeled classical transitional (not quantum-resistant); PQ-only readers restrict \`verifyCardInline(..., { allowedAlgs: [AUTH_ALG.ML_DSA_65] })\` (disallowed algorithms return \`status: "unsupported-alg"\`), and \`InlineVerifyResult.postQuantum\` flags whether the verified signature is post-quantum.
   - **Mixed issuer JWKS (\`/.well-known/jwks.json\`):** May publish both \`kty: "AKP"\` (\`alg: "ML-DSA-65"\`) and \`kty: "EC"\` (\`crv: "P-384"\`, \`alg: "ES384"\`) keys; readers match strictly by \`alg_id\` + \`key_ref\`.
   - **Linked records (\`spec/linked-records.md\`):** AES-256-GCM encrypted SHL JWE containing a raw binary signed \`application/shc2\` card bound to the scanned card via \`BIND_TO_CARD\`. Supports **Direct mode** (\`flag: "U"\`, static \`GET\`, never \`zip: "DEF"\` on \`application/shc2\`) and **Manifest mode** (\`POST\` returning \`{ files: [{ contentType: "application/shc2", location | embedded }, ...] }\`, passcodes \`P\`, multi-file manifests).
5. **Reader check-then-show order, trust states & refusals (\`spec/reader.md\`):** Check authentication evidence before decoding. Use local keys and lists first. Ask before contacting a new issuer. A hash prefix may identify a card. Hydrate SHA-256-verified \`MKV1\` packs in parallel; classify every card into exact trust states with non-dismissible loud banners and explicit warned clicks on failed cards; refuse outright only invalid transport, bad 2-byte checks, malformed/reserved tags, failed pin/pack-integrity/audit/limits, or broken SHL decryption.
6. **Policy-pinned verifier fallback (\`VERIFY-ABI\`):** \`verify/ml-dsa-65.wasm\` (${verifierBytes.toLocaleString("en-US")} bytes, zero imports, zero floats, pinned SHA-256 \`${ML_DSA_65_WASM_SHA256}\`), exporting \`memory\`, \`shc_alloc\`, and \`shc_verify\`.

### Live Demo Issuer & Pack Endpoints

- **Specifications and guides:** ${SITE}spec/fhir-codec/ · ${SITE}spec/fhir-codec/extending/ · ${SITE}spec/auth/ · ${SITE}spec/linked-records/ · ${SITE}spec/reader/
- **MKV1 pack catalog & immutable blobs:** ${SITE}packs/catalog.json · ${SITE}.well-known/shc2-packs/catalog.json · append the manifest SHA-256 and .bin to either catalog directory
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
  rows: PersonaRow[];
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
  const fhirGeneric =
    opts.published.find((c) => c.name === "fhir") ??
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

  // cycle-log card and FHIR JSON ranges, measured at build time from the current sample cards.
  const cycleSamples = opts.rows;
  const clMinCard = Math.min(...cycleSamples.map((s) => s.cardBytes));
  const clMaxCard = Math.max(...cycleSamples.map((s) => s.cardBytes));
  const extList = opts.extensions ?? [];
  const verifierBytes = readFileSync(join(root, "verify/ml-dsa-65.wasm")).length;
  const docs = docList();

  const cap25Viewer = capacity(25, "viewer");
  const cap40Viewer = capacity(40, "viewer");

  const sampleTable = opts.rows.length
    ? [
        "| Sample | Card bytes | QR (viewer link) | FHIR JSON | Card JSON URL |",
        "|---|---:|---|---:|---|",
        ...opts.rows.map(
          (r) =>
            `| \`${r.name}\` | ${r.cardBytes.toLocaleString("en-US")} B | ${r.qrL ? `Version ${r.qrL}-L` : "over Version 40-L"} | ${fmtBytes(r.bundleBytes)} | ${SITE}codecs/cycle-log/examples/${r.name}.card.json |`,
        ),
      ].join("\n")
    : "";

  const specDocLinks = docs
    .filter((d) => d.group === "spec")
    .map((d) => `- [${d.label}](${SITE}${d.out}): ${d.line}`)
    .join("\n");

  const llms = `# SMART Health Cards Lab

One shared FHIR codec (ID ${fgId}, ${fgHex}) serves every clinical family. Compression Packs contain data. The raw codec (ID 1) carries arbitrary bytes.

## Start here

- [Compose and explain a card](${SITE}compose/?codec=bp-smbp)
- [Configure an offline reader](${SITE}view/?offline=bp-smbp)
- [Author a card type](${SITE}build/codec/)
- [Recognize a Bundle](${SITE}build/recognition/) and [add a clinical view](${SITE}build/codec/visualization-guide/)
- [Review the benchmarks](${SITE}evidence/)
- [Full specification and guides](${SITE}llms-full.txt)

## Issuance

Define one R4 core shape. Open mode keeps additional data. Strict mode adds closure constraints. Both require the core. Generic FHIR encoding makes no clinical claim. A Bundle profile declaration is optional. See the [independent vaccination exercise](https://github.com/jmandel/shc2-poc/tree/main/tools/cards/example).

For local addresses in the outer Bundle, pair \`fullUrl: "resource:7"\` with \`resource.id: "7"\`. The FHIR codec requires matching string IDs for the resource scheme in Base and all Packs. Use lowercase resource: and 1–64 decimal digits without leading zeros. Assign after ordering. Gaps are fine. The decoder recovers the ID from the URL. Other schemes and omitted URLs remain independent.

[Bundle preparation](${SITE}spec/preparation/) is optional and issuer-controlled. The [WASM index](${SITE}wasm/prepare/index.json) pins issuer modules separately from compression Packs. Apply an approved operation to unsigned Bundle text, check the draft and references, and retain the receipt privately. A reader never loads a preparation module.

Use the catalog's recommended Pack for the card type, or Base for unlisted types. Encode once. Keep the original JSON text through encoding for written decimal precision. The decoder preserves FHIR values and array order, with potentially different object key order and whitespace.

The viewer link fits ${cap25Viewer} B at V25-L and ${cap40Viewer} B at V40-L. Size does not determine conformance. An issuer can keep the content and deliver a file, or explicitly apply a Bundle-level recipe before reassessing and signing. Review the resulting Bundle and receipt. The [compact IPS process](${SITE}spec/compact-ips/) produces a draft for review. Generated narrative removal and local reference changes may invalidate external profiles.

## Reader recognition

For each available Bundle, use the installed definitions to find candidates from its content. The lab worker automatically checks candidates and known top-level profile declarations, including claims whose expected content is missing. Definitions without signals get a direct check. Unknown canonical URLs and unsupported versions remain unchecked. Never fetch rules from the card. A bare Health Link has no inline clinical result. Assess a retrieved Bundle separately.

A specialized view can show relevant entries from a partial record. The presence of that view, a Pack digest or a valid signature cannot establish conformance. Expand Profile in the header for local checks. Open Protocol and select Run all profile checks to compare all installed definitions. Use FHIR to inspect source entries.

## Optional authentication

Use unsigned cards where allowed. ES384 is transitional. For post-quantum QR verification, [preload issuer evidence](${SITE}spec/evidence/) independently of scans. A binary ML-DSA-65 snapshot with a 20-byte issuer name and 10,000 active digests costs 323,362 bytes. Adding 1,000 digests costs 35,394 bytes. Reconstruct the snapshot and verify the issuer signature before installing. Check expiry, maximum age, rollback and revocation.

The separate JSON lookup API defaults to all.json. Two or four hexadecimal digits require explicit configuration. The [demo and privacy calculator](${SITE}learn/trust/#list-privacy) show how a four-digit request can identify a card. Never probe other prefixes on failure or automatically open a Health Link.

## Release ${release}

- [Catalog](${SITE}packs/releases/${release}.json)
- [Decoder](${SITE}wasm/shc2-merkle-decode.wasm) SHA-256 ${merkleDecoderSha256}
- [Encoder](${SITE}wasm/shc2-merkle-encode.wasm) SHA-256 ${merkleEncoderSha256}
- [Base Pack](${SITE}packs/${a0BaselineHash}.bin)
- [Inspector](${SITE}packs/inspector/) with downloadable Pack sources
- [Issuer profiles](${SITE}profiles/) with open and strict StructureDefinitions generated from one source per card type, such as [blood pressure](${SITE}cards/bp-smbp.json)

| Pack | Also installed |
|---|---|
${catalog.packs.map((p) => "| " + p.name + " | " + (p.variantOf ?? "") + " |").join("\n")}

${buildHashAddressedSection({
    cycleLog: {sha256: clSha256, bytes: clBytes, moduleBySha256: clModuleBySha256, minCard: clMinCard, maxCard: clMaxCard, sampleCount: cycleSamples.length},
    extensions: extList,
    overlayByDomain,
  })}

## Cycle log examples

${sampleTable}

## Example FSH profiles

These example suites have different canonicals from the card shapes under cards/.

${closedProfilesBullets}

${buildAuthAndDemoSection({ demo: opts.demo, verifierBytes })}

## Specifications

${specDocLinks}
`;

  // Keep the full text aligned with the public spec index, including the worked guides.
  const specFiles = docs.filter((d) => d.group === "spec").map((d) => d.src);
  specFiles.push("spec/fhir-codec/VECTORS.md");
  const docFiles = [
    "cards/README.md",
    "docs/review/quickstart.md",
    "docs/review/journey.md",
    "docs/making-a-codec.md",
    "docs/recognition.md",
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

  const llmsFull = `${llms}\n${appendices.join("\n\n")}\n`;

  return { llms, llmsFull };
}

/* ---------------- standalone CLI: bun web/site/llms.ts ---------------- */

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
      module: c.name === "fhir" ? "wasm/shc2-merkle-decode.wasm" : `codecs/${c.id}.wasm`,
      moduleBySha256: `codecs/sha256/${digest}.wasm`,
    });
  }
  const extensions = await measureExtensions();
  const demo = await buildDemoIssuer(extensions);
  const { rows } = await measure();
  const { llms, llmsFull } = buildLlms({ published, rows, extensions, demo });
  const outDir = join(import.meta.dir, "../dist");
  mkdirSync(outDir, { recursive: true });
  writeFileSync(join(outDir, "llms.txt"), llms);
  writeFileSync(join(outDir, "llms-full.txt"), llmsFull);
  console.log(`wrote web/dist/llms.txt (${llms.length} B) and web/dist/llms-full.txt (${llmsFull.length} B)`);
}
