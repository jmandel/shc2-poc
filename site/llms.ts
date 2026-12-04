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
    { title: "Card frame & metadata (all optional; `{}` is valid)", keys: ["exportedAt", "reduced", "patient", "source", "labels"] },
    { title: "Whole-record context & history", keys: ["conditions", "intervals", "procedures", "answers"] },
    {
      title: 'Built-in daily series (date-keyed sparse maps: `"YYYY-MM-DD": value`; omitted date = not recorded)',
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
    ["Bleeding", "bleeding"],
    ["ExcludeReason", "bbt/skinTemp excludeReason"],
    ["TemperatureUnit", "bbt/skinTemp unit"],
    ["SkinTempKind", "skinTemp kind"],
    ["Mucus", "mucus"],
    ["OvulationTest", "ovulationTest"],
    ["TestResult", "progesteroneTest / pregnancyTest"],
    ["Sex", "sex"],
    ["Mood", "mood"],
    ["Energy", "energy"],
    ["PillLog", "pill"],
    ["MedStatus", "medications[].status"],
    ["ConditionStatus", "conditions[].status"],
    ["IntervalKind", "intervals[].kind"],
    ["ProcedureKind", "procedures[].kind"],
    ["Question", "answers[].question"],
  ];
  for (const [defName, slot] of enums) {
    const vals = enumValues(defs, defName);
    if (vals) lines.push(`- **${defName}** (${slot}): ${vals}`);
  }
  const symCount = (defs.BuiltinSymptom?.oneOf ?? defs.BuiltinSymptom?.anyOf ?? []).length;
  const medCount = (defs.BuiltinMedication?.oneOf ?? defs.BuiltinMedication?.anyOf ?? []).length;
  const condCount = (defs.BuiltinCondition?.oneOf ?? defs.BuiltinCondition?.anyOf ?? []).length;
  lines.push(
    `- **Built-in SNOMED CT shortcuts:** \`BuiltinSymptom\` (${symCount} codes), \`BuiltinMedication\` (${medCount} codes), \`BuiltinCondition\` (${condCount} codes) — see \`model.d.ts\` for full lists. Any coded slot also accepts arbitrary escape concepts (\`"SNOMED_ID"\` or \`"system|code"\`).`,
  );
  return lines.join("\n");
}

export function buildLlms(opts: { published: PublishedCodec[]; rows?: PersonaRow[] }): { llms: string; llmsFull: string } {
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

> Offline, server-free sharing of date-keyed menstrual-cycle and personal health tracking spanning up to \`10,000\` days (~27 years), bounded naturally by QR byte capacity (~250 KB–1+ MB of FHIR R4 JSON inside a single phone-scannable QR code of 300–1,960 bytes). A sparse bleeding calendar fits 10+ years in one QR code, while a dense multi-series log trims smoothly to fit your chosen QR version. A sending app writes a compact typed JSON object (\`CycleLog\`, with date-keyed sparse maps, natural decimals, and optional \`exportedAt\` → \`Bundle.timestamp\`), runs one zero-import WebAssembly codec (\`codecs/1.wasm\`), frames the bytes with a 2-byte SHA-256 check, and renders a numeric-mode QR code. Any receiving app or the browser viewer decodes the QR completely offline back into a canonical FHIR R4 Bundle.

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
// Example mapping covering bleeding, pain, symptoms, BBT with exclusion,
// medication with exact dose, contraception interval, and BP/fever vitals.
const model = {
  exportedAt: "2026-04-01T09:00-05:00", // optional ISO instant -> FHIR Bundle.timestamp
  source: { name: "MyTracker", version: "2.4" }, // optional Device
  patient: { given: ["Alex"], birthDate: "1994-06" }, // optional; omit for anonymous card
  intervals: [{ kind: "combined-pill", start: "2026-01-01", end: "2026-03-31" }],
  bleeding: {
    "2026-01-01": "heavy",
    "2026-01-02": "moderate",
    "2026-01-03": "light",
    "2026-01-04": "spotting",
    "2026-01-05": "no-bleeding", // explicit negative; omitted dates = not recorded
  },
  pain: {
    "2026-01-01": 6,
    "2026-01-02": 4,
    "2026-01-03": 2,
    "2026-01-04": 0, // 0 = explicit no pain; omitted dates = not recorded
  },
  symptoms: {
    "2026-01-01": ["431416001", "25064002"], // SNOMED CT IDs or "system|code"
    "2026-01-03": ["431416001"],
  },
  bbt: {
    unit: "Cel", // "Cel" or "[degF]" — natural degrees, up to 2 decimal places
    values: {
      "2026-01-01": 36.42,
      "2026-01-02": [{ value: 37.85, excluded: true, excludeReason: "fever" }], // excluded from thermal shift
      "2026-01-03": [{ value: 36.48, time: "06:45-05:00" }],
    },
  },
  medications: {
    "2026-01-01": [{ code: "38268001", status: "taken", dose: { value: 400, unit: "mg" } }],
    "2026-01-02": [{ code: "38268001", status: "not-taken" }],
  },
  custom: [
    // Clinical fever temperature uses LOINC 8310-5 (separate from BBT basal-body-temperature)
    { code: "http://loinc.org|8310-5", shape: "quantity", unit: "Cel", values: { "2026-01-02": 38.4 } },
    // Blood pressure (LOINC 85354-9) with systolic (8480-6) and diastolic (8462-4)
    {
      code: "http://loinc.org|85354-9",
      shape: "components",
      components: [
        { code: "http://loinc.org|8480-6", shape: "quantity", unit: "mm[Hg]" },
        { code: "http://loinc.org|8462-4", shape: "quantity", unit: "mm[Hg]" },
      ],
      values: { "2026-01-01": [122, 78] },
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
1. Drop redundant labels where \`label\` repeats the code (class 0 — does not require \`reduced: true\`).
2. Drop \`time\` fields while keeping calendar dates (class 1).
3. Drop display \`labels\` on human-readable codes (keep labels on opaque UUIDs/numeric IDs and rich multi-word free-text phrases!) and drop \`flow-none\` to \`no-bleeding\` (class 2).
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

1. **Date-keyed sparse maps & omission ≠ "no":** Every daily series is a sparse object keyed by calendar date (\`"YYYY-MM-DD"\`, 2000-01-01 to 2099-12-31) — no \`start\`, no \`days\`, no \`DayIndex\`, and no \`null\`-padded arrays (\`null\` is rejected inside date maps). Across all daily series, intervals and answers, earliest to latest recorded date spans at most 10,000 days. Omitting a date or top-level field always means *not recorded*. Use \`"no-bleeding"\`, \`pain: 0\`, \`"not-taken"\`, \`pill: "missed"\` for explicit negatives.
2. **Natural decimals & integers (no scientific notation, no \`-0\`):** Integer fields (\`pain\`, \`volume\`, \`sleep\`, numeric \`answers\`) use \`-?(0|[1-9][0-9]*)\`. Decimal fields (\`bbt\` and \`skinTemp\` up to 2 decimal places; \`MedDose.value\` and custom quantities up to 6 decimal places) use natural JSON decimals (\`36.42\`, \`-0.31\`, \`12.5\`) — no \`scale\` field, no \`1e2\`, no \`-0\` or \`-0.0\` (the WASM codec remains 100% integer-only internally).
3. **All fields optional; \`exportedAt\` → \`Bundle.timestamp\`:** \`{}\` is a valid \`CycleLog\`. There is no synthetic \`tracking-window\` Observation in the FHIR Bundle; optional \`exportedAt\` (\`IsoInstant\`, e.g. \`"2026-04-01T09:00-05:00"\`) maps to FHIR \`Bundle.timestamp\`.
4. **Unified procedures:** \`procedures[]\` accepts a \`HistoryDate\` (\`YYYY\`, \`YYYY-MM\`, or \`YYYY-MM-DD\`) plus optional \`time\` (allowed only on full \`YYYY-MM-DD\` dates) — there is no before-window vs. in-window split.
5. **No mixing plain and wrapped entries on one date:** On any date in a series, write either the plain value(s) OR wrapped \`[{ value, time? }, ...]\` entries (\`TempEntry[]\` for \`bbt\`/\`skinTemp\`), never mixed in one array.
6. **\`TimeOfDay\` and \`IsoInstant\` format:** Local time with quarter-hour UTC offset (\`"HH:MM±HH:MM"\` or \`"HH:MM:SS±HH:MM"\`, and \`"YYYY-MM-DDTHH:MM[:SS]±HH:MM"\` for \`exportedAt\` — never \`"Z"\`, never \`"-00:00"\`).
7. **BBT vs. fever:** Built-in \`bbt\` emits \`basal-body-temperature\`. Clinical body temperature / fever (\`http://loinc.org|8310-5\`) belongs in \`custom[]\` (automatically gets FHIR \`vital-signs\` category).
8. **Reserved codes:** Built-in series codes (e.g. \`menstrual-bleeding\`, \`72514-3\`, \`basal-body-temperature\`, \`93832-4\`) may not be duplicated in \`custom[]\`; put them in their built-in field.
9. **Labels:** Only attach \`labels\` to non-standard concepts (outside SNOMED CT, LOINC, RxNorm, UCUM, and built-in \`cycle-log\` codes). Labels on built-ins or well-known systems are rejected.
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
---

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
  const { llms, llmsFull } = buildLlms({ published });
  const outDir = join(import.meta.dir, "dist");
  mkdirSync(outDir, { recursive: true });
  writeFileSync(join(outDir, "llms.txt"), llms);
  writeFileSync(join(outDir, "llms-full.txt"), llmsFull);
  console.log(`wrote site/dist/llms.txt (${llms.length} B) and site/dist/llms-full.txt (${llmsFull.length} B)`);
}
