// Generates llms.txt and llms-full.txt for coding agents at build time.
//   bun site/llms.ts                writes site/dist/llms.txt and site/dist/llms-full.txt
//   import { buildLlms } from "./llms.ts"   used by site/build.ts
//
// Everything dynamic (WASM byte size, SHA-256, QR version budgets, live field/enum summaries,
// sample measurements, and doc links) is read directly from the repo artifacts so llms.txt
// cannot drift from the published codec or schema.

import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { hex, sha256 } from "../src/host.ts";
import { capacity } from "../codecs/cycle-log/lift/plan.ts";
import { VIEWER, SCHEME } from "../src/transport.ts";
import { docList } from "./docs.ts";
import { REPO } from "./nav.ts";
import { measureExtensions, type MeasuredExtensionCodec } from "./extensions.ts";
import type { PersonaRow } from "./home.ts";

const root = join(import.meta.dir, "..");
const SITE = VIEWER.replace(/#$/, ""); // https://joshuamandel.com/shc2-poc/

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
    { title: "Card frame & metadata (all optional; `{}` is valid)", keys: ["exportedAt", "reduced", "patient", "source"] },
    { title: "Whole-record context & history", keys: ["conditions", "intervals", "procedures", "answers"] },
    {
      title: 'Built-in daily series (uniform `{ date, ... }[]` arrays using FHIR `DateTime`; omitted date = not recorded)',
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
    `- **Escapes & \`CodeableConcept\`:** Every coded slot accepts either its readable built-in keyword or any FHIR R4 \`CodeableConcept\` (\`{ coding: [{ system, code, display? }], text? }\` or text-only \`{ text }\`). Built-in keywords expand on decode to canonical SNOMED CT / LOINC / \`cycle-log\` codings; for any non-built-in escape concept (including SNOMED CT, LOINC, RxNorm, ICD-10-CM, ATC, NDC, or app URIs), \`display\` and \`text\` are preserved for offline readability.`,
  );
  lines.push(
    `- **\`CustomSeries.valueType\` & \`CustomComponent.valueType\`:** \`"boolean"\` (\`Observation.valueBoolean\`), \`"coded"\` (\`Observation.valueCodeableConcept\`), \`"quantity"\` (\`Observation.valueQuantity\` decimal in UCUM \`unit\`, ≤ 6 decimals), or \`"components"\` (\`Observation.component[]\`, series-level only; each component has \`"boolean"\`, \`"coded"\`, or \`"quantity"\`).`,
  );
  return lines.join("\n");
}

function buildExtensionsSection(extensions: MeasuredExtensionCodec[]): string {
  if (!extensions.length) return "";
  const rows = extensions.map((ext) => {
    const minCard = Math.min(...ext.samples.map((s) => s.cardBytes));
    const maxCard = Math.max(...ext.samples.map((s) => s.cardBytes));
    const sampleNames = ext.samples.map((s) => `\`${s.name}\``).join(", ");
    return `| \`${ext.name}\` | ${ext.wasmBytes.toLocaleString("en-US")} B | ${minCard.toLocaleString("en-US")}–${maxCard.toLocaleString("en-US")} B | \`${ext.sha256}\` | ${SITE}codecs/${ext.name}/ | ${sampleNames} |`;
  });
  const bullets = extensions.map(
    (ext) =>
      `- **\`${ext.name}\` (${ext.title})** — ${ext.paradigm}. WASM (${ext.wasmBytes.toLocaleString("en-US")} B): ${SITE}${ext.moduleBySha256} · Hub: ${SITE}codecs/${ext.name}/ · Model: ${SITE}codecs/${ext.name}/model.d.ts.txt`,
  );
  return `---

## SHA-256 Extension Codecs (\`0x00 || sha256(wasm)\`)

Any unregistered clinical domain can ship a zero-import WebAssembly codec addressed directly by SHA-256 (\`pack({ codec: { sha256 }, input })\`, 33-byte header + 2-byte SHA-256 check). Viewers fetch the module from \`${SITE}codecs/sha256/<hex>.wasm\`, verify its SHA-256 digest, and run it in the same sandbox:

| Codec | WASM Size | Card Size Range | SHA-256 | Hub URL | Samples |
|---|---:|---:|---|---|---|
${rows.join("\n")}

${bullets.join("\n")}
`;
}

export function buildLlms(opts: {
  published: PublishedCodec[];
  rows?: PersonaRow[];
  extensions?: MeasuredExtensionCodec[];
}): { llms: string; llmsFull: string } {
  const codec = opts.published.find((c) => c.name === "cycle-log") ?? opts.published[0]!;
  const schema = JSON.parse(readFileSync(join(root, "codecs/cycle-log/model.schema.json"), "utf8")) as SchemaNode;
  const modelDts = readFileSync(join(root, "codecs/cycle-log/model.d.ts"), "utf8");
  const codecAbi = readFileSync(join(root, "CODEC-ABI.md"), "utf8");
  const principles = readFileSync(join(root, "PRINCIPLES.md"), "utf8");
  const liftMd = readFileSync(join(root, "codecs/cycle-log/lift/LIFT.md"), "utf8");
  const docs = docList();

  const cap22Bare = capacity(22, "L", "bare");
  const cap22Viewer = capacity(22, "L", "viewer");
  const cap25Bare = capacity(25, "L", "bare");
  const cap25Viewer = capacity(25, "L", "viewer");
  const cap30Bare = capacity(30, "L", "bare");
  const cap30Viewer = capacity(30, "L", "viewer");
  const cap40Bare = capacity(40, "L", "bare");
  const cap40Viewer = capacity(40, "L", "viewer");

  const sampleTable = opts.rows?.length
    ? [
        "| Sample | Card bytes | QR (viewer link) | FHIR JSON | Model URL |",
        "|---|---:|---|---:|---|",
        ...opts.rows.map(
          (r) =>
            `| \`${r.name}\` | ${r.cardBytes.toLocaleString("en-US")} B | ${r.qrL ? `Version ${r.qrL}-L` : "over Version 40-L"} | ${Math.round(r.bundleBytes / 1024)} KB | ${SITE}codecs/cycle-log/examples/${r.name}.model.json |`,
        ),
      ].join("\n")
    : "";

  const llms = `# SHC vNext QR Proof of Concept (\`cycle-log\` Codec)

> Offline, server-free sharing of menstrual-cycle and personal health tracking spanning up to \`10,000\` days (~27 years), bounded naturally by QR byte capacity (~250 KB–1+ MB of FHIR R4 JSON inside a single phone-scannable QR code of 300–1,960 bytes). A sparse bleeding calendar fits 10+ years in one QR code, while a dense multi-series log trims smoothly to fit your chosen QR version. A sending app writes a compact typed JSON object (\`CycleLog\`, using readable built-in keywords, uniform \`{ date, ... }[]\` arrays, standard FHIR R4 \`CodeableConcept\` escapes, FHIR \`dateTime\`/\`instant\`, and natural decimals), runs one zero-import WebAssembly codec (\`codecs/1.wasm\`), frames the bytes with a 2-byte SHA-256 check, and renders a numeric-mode QR code. Any receiving app or the browser viewer decodes the QR completely offline back into a canonical FHIR R4 Bundle.

**Full bundled specification (for large-context agents):** ${SITE}llms-full.txt

---

## Architecture at a Glance

\`\`\`
[Your App State / DB]  ──(direct mapping; no FHIR needed)──┐
                                                           ▼
[Existing FHIR R4 Bundle] ──(lift.ts, checks isModifier)──► CycleLog JSON (validate + normalize)
                                                               │
                                         (if > QR budget) ◄────┴────► plan.ts (omission-only; sets reduced: true)
                                                               │
                                                               ▼
                                          codecs/1.wasm :: shc_encode()
                                                               │
                                                               ▼
                              pack({ codec: { id: 1 }, input }) ──► [0x01][payload][2B SHA-256]
                                                               │
                                                               ▼
                              QR Code: "${SITE}#${SCHEME}" + bytesToDigits(card)
                                       (7 bytes -> 17 numeric QR digits, 98.8% binary density)
                                                               │
                                         ══════════ camera scan (100% offline) ══════════
                                                               │
                                                               ▼
                              cardBytesFromText() -> parse() -> codecs/1.wasm :: shc_decode()
                                                               │
                                                               ▼
                                          Canonical FHIR R4 Bundle JSON ──► Viewer / EHR
\`\`\`

Key design guarantees:
- **Zero server dependency:** Everything after \`#\` stays on-device; both encoding and decoding run locally in WebAssembly.
- **No FHIR required on the sender:** Native tracking apps populate \`CycleLog\` JSON directly; \`shc_decode()\` synthesizes a standards-compliant FHIR R4 Bundle on the receiver.
- **Deterministic & canonical:** One exact byte sequence per dataset. \`shc_decode()\` verifies canonical form by re-encoding internally.
- **Unsigned, patient-reported data:** Cards carry no cryptographic signature today; receivers must display them as patient-reported records.
- **Strictly omission-only fitting:** When data exceeds a QR budget, never round recorded values (preserve exact \`0.01°\` temperatures, exact sleep minutes, exact BP readings, exact times or drop times whole). Set \`reduced: true\` (emitted as FHIR \`Bundle.meta.tag\` \`SUBSETTED\`).

---

## Live Published Artifacts

- **Codec WASM (registry id \`${codec.id}\`, \`${codec.name}\`):** ${SITE}${codec.module}
  - Size: **${codec.bytes.toLocaleString("en-US")} bytes** (zero imports, zero floats, link-time zero-panic)
  - SHA-256: \`${codec.sha256}\`
  - Immutable URL by hash: ${SITE}${codec.moduleBySha256}
- **Browser / Node / Bun helper library (ES module):** ${SITE}lib/shc2.js
  - Exports: \`bytesToDigits\`, \`digitsToBytes\`, \`cardBytesFromText\`, \`toLinkText\`, \`SCHEME\`, \`pack\`, \`parse\`, \`runCodec\`, \`CodecError\`, \`LIMITS\`, \`encodeQr\`, \`qrToSvg\`
- **Registry JSON:** ${SITE}registry.json
- **Normative Input Model (TypeScript):** ${SITE}codecs/cycle-log/model.d.ts.txt
- **Derived JSON Schema (2020-12):** ${SITE}codecs/cycle-log/model.schema.json
- **FHIR CodeSystem:** ${SITE}CodeSystem/cycle-log.json
- **Closed FHIR R4 Profiles Index:** ${SITE}codecs/cycle-log/profiles/index.json
- **Source Repository (MIT):** ${REPO}

---

## Implementing Offline Sharing in an Existing App

### Path A: Add "Share via QR" to an Existing App (JS / TypeScript / Web / React Native / Electron)

Bundle \`codecs/1.wasm\` and \`lib/shc2.js\` locally with your app so sharing works completely offline (airplane mode).

#### Step 1: Map your app's data into a \`CycleLog\` object

\`\`\`ts
// Example mapping covering readable keywords, text-only tags, offline displays on
// standard escapes, BBT with exclusion, medication doses, contraception, and vitals.
const LOINC = "http://loinc.org";
const RXNORM = "http://www.nlm.nih.gov/research/umls/rxnorm";

const model = {
  exportedAt: "2026-04-01T09:00-05:00", // optional FhirInstant -> FHIR Bundle.timestamp (Z & :00 accepted)
  source: { name: "MyTracker", version: "2.4" }, // optional Device
  patient: { family: "Testperson", given: ["Alex"], birthDate: "1994-06" }, // optional; omit for anonymous card
  conditions: [{ code: "endometriosis", status: "active", onset: "2021" }],
  intervals: [{ kind: "combined-pill", start: "2026-01-01", end: "2026-03-31" }],
  bleeding: [
    { date: "2026-01-01", value: "heavy" },
    { date: "2026-01-02", value: "moderate" },
    { date: "2026-01-03", value: "light" },
    { date: "2026-01-04", value: "spotting" },
    { date: "2026-01-05", value: "no-bleeding" }, // explicit negative; omitted dates = not recorded
  ],
  pain: [
    { date: "2026-01-01", value: 6 },
    { date: "2026-01-02", value: 4 },
    { date: "2026-01-03", value: 2 },
    { date: "2026-01-04", value: 0 }, // 0 = explicit no pain; omitted dates = not recorded
  ],
  symptoms: [
    { date: "2026-01-01", value: "menstrual-cramp" },       // built-in SymptomKind -> SNOMED CT 431416001
    { date: "2026-01-01", value: "headache" },              // built-in SymptomKind -> SNOMED CT 25064002
    { date: "2026-01-02", value: { text: "Brain fog" } },   // text-only CodeableConcept (no fake app URI needed)
    { date: "2026-01-03", value: "menstrual-cramp" },
  ],
  bbt: {
    unit: "Cel", // "Cel" or "[degF]" — natural degrees, up to 2 decimal places
    entries: [
      { date: "2026-01-01", value: 36.42 },
      { date: "2026-01-02", value: 37.85, excluded: true, excludeReason: "fever" }, // excluded from thermal shift
      { date: "2026-01-03T06:45-05:00", value: 36.48 },
    ],
  },
  medications: [
    { date: "2026-01-01", code: "ibuprofen", status: "taken", dose: { value: 400, unit: "mg" } },
    {
      date: "2026-01-01",
      code: {
        coding: [{ system: RXNORM, code: "314076", display: "Lisinopril 10 MG Oral Tablet" }],
        text: "Blood pressure pill", // display & text preserved on any non-built-in escape!
      },
      status: "taken",
    },
    { date: "2026-01-02", code: "ibuprofen", status: "not-taken" },
  ],
  custom: [
    // Clinical fever temperature uses LOINC 8310-5 (separate from BBT basal-body-temperature)
    {
      code: { coding: [{ system: LOINC, code: "8310-5" }] },
      valueType: "quantity", // -> Observation.valueQuantity
      unit: "Cel",
      entries: [{ date: "2026-01-02", value: 38.4 }],
    },
    // Blood pressure (LOINC 85354-9) with systolic (8480-6) and diastolic (8462-4)
    {
      code: { coding: [{ system: LOINC, code: "85354-9" }] },
      valueType: "components", // -> Observation.component[]
      components: [
        { code: { coding: [{ system: LOINC, code: "8480-6" }] }, valueType: "quantity", unit: "mm[Hg]" },
        { code: { coding: [{ system: LOINC, code: "8462-4" }] }, valueType: "quantity", unit: "mm[Hg]" },
      ],
      entries: [
        {
          date: "2026-01-01",
          components: [
            { code: { coding: [{ system: LOINC, code: "8480-6" }] }, value: 122 },
            { code: { coding: [{ system: LOINC, code: "8462-4" }] }, value: 78 },
          ],
        },
      ],
    },
  ],
};
\`\`\`

#### Step 2: Encode with \`codecs/1.wasm\` and render an SVG QR code

\`\`\`ts
import { bytesToDigits, encodeQr, pack, qrToSvg, toLinkText } from "./shc2.js";

const VIEWER_PREFIX = "${SITE}#${SCHEME}";

/** Compile once at startup; instantiate fresh per encode call for bounded memory. */
export async function encodeCycleLog(wasmModule: WebAssembly.Module, model: unknown): Promise<{
  card: Uint8Array;
  digits: string;
  qrSvg: string;
  qrVersion: number;
  shareLink: string;
}> {
  const instance = await WebAssembly.instantiate(wasmModule, {}); // zero imports!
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
    // 1 = MALFORMED (invalid field), 2 = UNSUPPORTED, 3 = LIMIT (>4096 B card)
    const msg = new TextDecoder().decode(payload);
    throw new Error(\`shc_encode refused (status \${status}): \${msg}\`);
  }

  const card = pack({ codec: { id: 1 }, input: payload }); // [0x01][payload][2B SHA-256]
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

#### Step 3: Target QR Budgets & Omission-Only Fitting

| QR Target (EC Level L) | Bare \`shc2:/\` | With Viewer Link (\`${SITE}#shc2:/\`) | Phone Scan Experience |
|---|---:|---:|---|
| **Version 22-L** | ${cap22Bare.toLocaleString("en-US")} B | ${cap22Viewer.toLocaleString("en-US")} B | Comfortable on any phone screen |
| **Version 25-L** | ${cap25Bare.toLocaleString("en-US")} B | ${cap25Viewer.toLocaleString("en-US")} B | Good everyday target |
| **Version 30-L** | ${cap30Bare.toLocaleString("en-US")} B | ${cap30Viewer.toLocaleString("en-US")} B | Stretch limit on modern cameras |
| **Version 40-L** | ${cap40Bare.toLocaleString("en-US")} B | ${cap40Viewer.toLocaleString("en-US")} B | Hard QR ceiling |

If \`card.length\` exceeds your chosen target (recommended default: **Version 22-L = ${cap22Viewer} B** with viewer link, or **Version 25-L = ${cap25Viewer} B**), reduce the model using **omission-only** steps and set \`model.reduced = true\`:
1. Drop redundant \`Coding.display\` text where \`display\` repeats \`code\` (class 0 — does not require \`reduced: true\`).
2. Drop time-of-day parts from FHIR \`DateTime\` values while keeping calendar dates (class 1).
3. Drop \`Coding.display\` on human-readable codes (keep displays on opaque UUIDs/numeric IDs and rich multi-word free-text phrases!) and drop \`flow-none\` to \`no-bleeding\` (class 2).
4. Thin multi-entry days to one entry per day (**never use \`max\` on multi-component panels like BP**), drop explicit negatives, or omit lower-priority series (**keep \`source\` while \`skinTemp\` stays on the card**; never split BP systolic/diastolic) (class 5).
5. Trim oldest days in whole cycles from the earliest recorded date (class 6).
- **NEVER alter recorded values:** do not round \`0.01°\` BBT/skinTemp, sleep minutes, blood pressure, pain scores, or timestamps.
- For an automated planner (and arbitrary FHIR R4 Bundle lifting), see \`codecs/cycle-log/lift/lift.ts\` and \`codecs/cycle-log/lift/plan.ts\` in the repository.

### Path B: Receive / Decode a Scanned QR or Link Offline

\`\`\`ts
import { cardBytesFromText, parse, runCodec } from "./shc2.js";

export async function decodeShc2(scannedText: string, wasmBytes: Uint8Array) {
  // Accepts bare "shc2:/...", viewer URL "https://...#shc2:/...", or link form "shc2:/b/..."
  const cardBytes = cardBytesFromText(scannedText);
  const { codec, input } = parse(cardBytes); // verifies 2-byte SHA-256 check
  if (!("id" in codec) || codec.id !== 1) {
    throw new Error(\`Unsupported codec: \${JSON.stringify(codec)}\`);
  }
  const { bundle } = await runCodec(wasmBytes, input); // static audit + fresh WASM instance + JSON parse
  const isReduced = bundle.meta?.tag?.some((t: any) => t.code === "SUBSETTED") ?? false;
  return { bundle, isReduced };
}
\`\`\`

Receiver checklist:
- Inspect \`bundle.meta.tag\` for \`SUBSETTED\` and show a visible notice that some source data was omitted (everything present is verbatim).
- Respect \`reading-excluded\` (\`valueBoolean: true\`) and \`reading-exclusion-reason\` components on BBT / skinTemp Observations — exclude disturbed days from thermal-shift / coverline calculations and show the reason.
- Read optional medication doses from \`MedicationStatement.dosage[0].doseAndRate[0].doseQuantity\`.
- Distinguish BBT (\`…/CodeSystem/cycle-log|basal-body-temperature\`) from fever / clinical body temperature (\`http://loinc.org|8310-5\`).
- Handle multiple Observations on the same day (including disagreements) without silently collapsing them.

### Path C: Native / Non-JS Hosts (Swift, Kotlin, Rust, Python, Go)

No JS library is required. Any WebAssembly MVP+bulk-memory runtime (Wasmtime, Wasmer, WAMR, Wasm3, WebView) can host \`codecs/1.wasm\` directly:
1. **Instantiate with zero imports** (\`{}\`). Static audit requires: 0 imports, 0 floats, 0 SIMD/threads, no start function, exports \`memory\`, \`shc_alloc\`, \`shc_encode\`, \`shc_decode\`.
2. **Call ABI:**
   - \`ptr = shc_alloc(input.len)\` → copy input bytes into \`memory[ptr..ptr+len]\`.
   - \`rec = shc_encode(ptr, len)\` (JSON → compressed payload) or \`shc_decode(ptr, len)\` (compressed payload → canonical FHIR Bundle JSON).
   - Read 12 little-endian bytes at \`memory[rec..rec+12]\`: \`status: i32\`, \`out_ptr: u32\`, \`out_len: u32\`.
   - \`status == 0\`: success; \`1\`: malformed input; \`2\`: unsupported; \`3\`: size/work limit exceeded. On error, \`out\` is a UTF-8 diagnostic message.
3. **Card framing:** \`[LEB128(codec_id)][payload][SHA256(header + payload)[0..2]]\`. For codec id \`1\`, header is the single byte \`0x01\`.
4. **QR numeric transport (7 bytes ↔ 17 digits):**
   - Split card bytes into 7-byte big-endian unsigned integers; format each full 7-byte block as 17 zero-padded decimal digits.
   - Final partial block of \`n ∈ 1..6\` bytes uses \`TAIL_DIGITS[n]\` digits: \`1→3, 2→5, 3→8, 4→10, 5→13, 6→15\`.
   - Encode QR as two segments: Byte segment \`"${SITE}#${SCHEME}"\` (or bare \`"${SCHEME}"\`) + Numeric segment \`digits\`, Error Correction Level \`L\`.
   - Link form (for messaging/clipboard only, never QR): \`"${SITE}#${SCHEME}b/" + base64url(card)\` (no \`=\` padding).

---

## Critical Data Model Rules (Common Pitfalls)

1. **Uniform \`{ date, ... }[]\` arrays & omission ≠ "no":** Every observation series is a flat array of dated objects (\`{ date, value }\`, \`TempEntry\`, \`MedEntry\`, or \`CustomComponentsEntry\`) — no date-string map keys, no polymorphic \`T | Entry[]\` unions, and no \`start\`, \`days\`, or \`DayIndex\`. Across all daily series, intervals and answers, earliest to latest recorded date spans at most 10,000 days. Omitting an entry or optional field always means *not recorded* (canonical JSON omits absent and empty optional fields). Use \`"no-bleeding"\`, \`pain\` value \`0\`, \`"not-taken"\`, \`pill\` value \`"missed"\` for explicit negatives.
2. **Readable keywords + FHIR R4 \`CodeableConcept\` (no \`ConceptKey\`, no root \`labels\`):** Built-in slots use readable string keywords (\`SymptomKind\` 35, \`MedicationKind\` 7, \`ConditionKind\` 15, plus \`Mucus\`, \`Sex\`, \`Mood\`, \`Energy\`, \`ProcedureKind\`, \`IntervalKind\`, \`ExcludeReason\`, etc.) that expand on decode to canonical SNOMED CT / LOINC / \`cycle-log\` codings. Escapes and \`custom[]\` use standard FHIR R4 \`CodeableConcept\` objects (\`{ coding: [{ system, code, display? }], text? }\` or text-only \`{ text }\`). For built-in concepts, \`coding[0].display\` is optional on input and stripped canonically, and \`text\` is not allowed. For *any* non-built-in escape concept (SNOMED CT, LOINC, RxNorm, ICD-10-CM, ATC, NDC, or app URIs), both \`coding[0].display\` and \`text\` (≤ 128 chars) are preserved and must agree across all occurrences of the same \`(system, code)\`. Text-only \`{ text }\` concepts carry user or app tags without synthetic code-system URIs.
3. **Standard FHIR \`dateTime\` / \`instant\`:** \`DateTime\` (\`YYYY-MM-DD\` or \`YYYY-MM-DDTHH:MM(:SS)?(Z|±HH:MM)\`, 2000–2099), \`FhirDateTime\` (for \`procedures[]\`, year 1900–2150 including \`YYYY\` and \`YYYY-MM\`), and \`FhirInstant\` (for \`exportedAt\`) all accept \`"Z"\` (normalized to \`"+00:00"\`) and \`":00"\` seconds (omitted canonically); \`"-00:00"\` is rejected.
4. **Natural decimals & integers (no scientific notation, no \`-0\`):** Integer fields (\`pain\`, \`volume\`, \`sleep\`, numeric \`answers\`) use \`-?(0|[1-9][0-9]*)\`. Decimal fields (\`bbt\` and \`skinTemp\` up to 2 decimal places; \`MedDose.value\` and custom quantities up to 6 decimal places) use natural JSON decimals (\`36.42\`, \`-0.31\`, \`12.5\`) — no \`scale\` field, no \`1e2\`, no \`-0\` or \`-0.0\` (the WASM codec remains 100% integer-only internally).
5. **All fields optional; \`exportedAt\` → \`Bundle.timestamp\`:** \`{}\` is a valid \`CycleLog\`. There is no synthetic \`tracking-window\` Observation in the FHIR Bundle; optional \`exportedAt\` (\`FhirInstant\`, e.g. \`"2026-04-01T09:00-05:00"\`) maps to FHIR \`Bundle.timestamp\`.
6. **Unified procedures & answers:** \`procedures[]\` holds \`{ date: FhirDateTime, code: ProcedureKind | CodeableConcept }\` and \`answers[]\` holds \`{ date: DateTime, question, value }\` — no separate \`time\` property, and \`intervals[]\` uses \`"breastfeeding"\`.
7. **Multiple entries & disagreements:** Multiple entries on the same date (timed or untimed, identical or disagreeing) are simply additional elements in the array — all carried verbatim, never merged (except overlapping/touching intervals of the same state).
8. **BBT vs. fever & \`custom[].valueType\`:** Built-in \`bbt\` emits \`basal-body-temperature\`. Clinical body temperature / fever (\`{ coding: [{ system: "http://loinc.org", code: "8310-5" }] }\`) belongs in \`custom[]\` with \`valueType: "quantity"\` (automatically gets FHIR \`vital-signs\` category). Every \`CustomSeries\` declares \`valueType\` (\`"boolean"\` → \`valueBoolean\`, \`"coded"\` → \`valueCodeableConcept\`, \`"quantity"\` → \`valueQuantity\`, \`"components"\` → \`component[]\`), and each \`CustomComponent\` declares \`valueType\` (\`"boolean"\`, \`"coded"\`, or \`"quantity"\`).
9. **Reserved codes:** Built-in series codes (e.g. \`menstrual-bleeding\`, LOINC \`72514-3\`, \`basal-body-temperature\`, LOINC \`93832-4\`) may not be duplicated in \`custom[]\`; put them in their built-in field.
10. **R4 vital-sign units:** Profiled LOINC vital signs in \`custom[]\` enforce their R4 UCUM units (e.g., heart rate \`8867-4\` in \`/min\`, BP \`85354-9\` components \`8480-6\`/\`8462-4\` in \`mm[Hg]\`, weight \`29463-7\` in \`kg\`/\`g\`/\`[lb_av]\`).
11. **Unknown fields rejected:** Every object is closed; extra keys return \`status = 1 (MALFORMED)\`.

---

## \`CycleLog\` Field Cheat Sheet

${buildFieldCheatSheet(schema)}

---

## Integration Verification Checklist (For Agents)

After adding offline sharing to an app, verify all of the following:
1. **Offline check:** Disconnect network / block external fetches; confirm \`codecs/1.wasm\` and QR generation work from local app assets.
2. **Round-trip check:** Encode your app's exported \`CycleLog\` JSON → \`pack()\` → \`bytesToDigits()\` → \`digitsToBytes()\` → \`parse()\` → \`shc_decode()\`; verify status \`0\`, expected FHIR resource counts, dates, exact \`0.01°\` temps, doses, and exclusion flags.
3. **Refusal handling:** Confirm your UI gracefully surfaces \`shc_encode\` status \`1\` (invalid field) and status \`3\` (card exceeds budget) without crashing.
4. **QR density check:** Test with a realistic user dataset across your target date span (days, months, or years); verify card bytes fit your target QR version (≤ ${cap22Viewer} B for Version 22-L or ≤ ${cap25Viewer} B for Version 25-L with viewer link) or trigger omission-only reduction with \`reduced: true\`.
5. **Scanner interoperability:** Scan a generated QR code with a standard iOS/Android camera and confirm it opens cleanly in ${SITE}view/ (or your app's own \`${SCHEME}\` handler).

${sampleTable ? `---

## Measured Sample Records (All ${opts.rows!.length})

${sampleTable}
` : ""}
${buildExtensionsSection(opts.extensions ?? [])}---

## Docs

- [Full Bundled Spec for LLMs](${SITE}llms-full.txt): Single-file bundle containing this guide plus verbatim \`model.d.ts\`, \`CODEC-ABI.md\`, \`PRINCIPLES.md\`, and \`LIFT.md\`.
- [Architecture & Data Flow](${SITE}reference/architecture/): Four SVG diagrams covering end-to-end flow, lifting vs. input model vs. omission-only planning, codec internals, and benchmarks.
- [Input Model Reference](${SITE}codecs/cycle-log/input-model/): Visual inventory diagram, grouped field cards, object shapes, built-in vocabularies, and validation rules.
- [For Developers](${SITE}developers/): Runnable browser/Node/Bun end-to-end example (\`developers/example/\`), refusal table, and receiver steps.
- [Codec Directory & Registry](${SITE}codecs/): Registered codec IDs, module SHA-256 hashes, and per-codec hubs.
- [cycle-log Codec Hub](${SITE}codecs/cycle-log/): Interactive tools (\`import/\`, \`lab/\`, \`explain/\`, \`fit/\`), sample records, and \`cycle-log\` CodeSystem.
- [FHIR Profiles (cycle-log)](${SITE}codecs/cycle-log/profiles/): Closed FHIR R4 StructureDefinitions and ValueSets defining the exact Bundle contract.
${docs
  .filter((d) => d.group !== "research")
  .map((d) => `- [${d.label}](${SITE}${d.out}): ${d.line}`)
  .join("\n")}

## Raw Machine-Readable Files

- [codecs/1.wasm](${SITE}codecs/1.wasm): Production \`cycle-log\` WebAssembly codec (${codec.bytes.toLocaleString("en-US")} bytes, SHA-256 \`${codec.sha256}\`).
- [lib/shc2.js](${SITE}lib/shc2.js): Zero-dependency ES module for QR digits, card framing, codec host, and SVG QR rendering.
- [codecs/cycle-log/model.d.ts.txt](${SITE}codecs/cycle-log/model.d.ts.txt): Normative TypeScript type definitions (${modelDts.split("\n").length} lines).
- [codecs/cycle-log/model.schema.json](${SITE}codecs/cycle-log/model.schema.json): Derived JSON Schema 2020-12.
- [CodeSystem/cycle-log.json](${SITE}CodeSystem/cycle-log.json): FHIR R4 CodeSystem for \`cycle-log\` concepts.
- [registry.json](${SITE}registry.json): Machine-readable codec registry.
- [GitHub Repository](${REPO}): Full Rust codec source, TypeScript lifter/planner, profiles generator, and test suites (MIT license).
`;

  const llmsFull = `${llms}
---
================================================================================
APPENDIX A: NORMATIVE TYPE DEFINITIONS (codecs/cycle-log/model.d.ts)
================================================================================

\`\`\`ts
${modelDts.trimEnd()}
\`\`\`

---
================================================================================
APPENDIX B: WEBASSEMBLY CODEC INTERFACE (CODEC-ABI.md)
================================================================================

${codecAbi.trimEnd()}

---
================================================================================
APPENDIX C: DESIGN PRINCIPLES (PRINCIPLES.md)
================================================================================

${principles.trimEnd()}

---
================================================================================
APPENDIX D: LIFTING FHIR BUNDLES & OMISSION-ONLY PLANNING (codecs/cycle-log/lift/LIFT.md)
================================================================================

${liftMd.trimEnd()}
`;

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
  const { llms, llmsFull } = buildLlms({ published, extensions });
  const outDir = join(import.meta.dir, "dist");
  mkdirSync(outDir, { recursive: true });
  writeFileSync(join(outDir, "llms.txt"), llms);
  writeFileSync(join(outDir, "llms-full.txt"), llmsFull);
  console.log(`wrote site/dist/llms.txt (${llms.length} B) and site/dist/llms-full.txt (${llmsFull.length} B)`);
}
