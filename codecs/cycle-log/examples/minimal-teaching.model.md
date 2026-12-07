# minimal-teaching.model.json, line by line

Three periods of bleeding days and nothing else: a complete, valid `cycle-log` authoring draft (`CycleLog` in [`draft-model.d.ts`](../draft-model.d.ts)). JSON has no comments, so each line of [`minimal-teaching.model.json`](minimal-teaching.model.json) is explained here.

> **Encoding contract:** `cycle-log.wasm` (`shc_encode`) does **not** accept this flat authoring draft directly. Convert it to the normative closed FHIR R4 card-contents envelope `{ "bundle": Shc2CycleLogBundle }` (defined in [`model.d.ts`](../model.d.ts) and [`model.schema.json`](../model.schema.json), e.g., via `toCardContents()` in [`to-bundle.ts`](../to-bundle.ts) to produce a `minimal-teaching.card.json` payload) before calling `shc_encode`.

| line | meaning |
|---|---|
| `{` | The authoring draft is one JSON object (`CycleLog`). Every field is optional and defined in [`draft-model.d.ts`](../draft-model.d.ts), mapping to the closed FHIR R4 Bundle in [`model.d.ts`](../model.d.ts) and [`MAPPING.md`](../MAPPING.md). |
| `"bleeding": [` | Array of menstrual bleeding entries (`{ date, value }`), each dated by a FHIR `DateTime` (`YYYY-MM-DD` or with time and UTC offset). Every other field (`pain`, `symptoms`, `mood`, ...) is absent, which means not recorded. |
| `{ "date": "2026-01-05", "value": "moderate" },` | First day of the first period (Monday 5 January 2026): moderate flow. |
| `{ "date": "2026-01-06", "value": "heavy" },` | Day 2 of the first period: heavy flow. |
| `{ "date": "2026-01-07", "value": "moderate" },` | Day 3: moderate flow. |
| `{ "date": "2026-01-08", "value": "light" },` | Day 4: light flow. |
| `{ "date": "2026-01-09", "value": "spotting" },` | Day 5: spotting. Days between 2026-01-10 and 2026-02-01 are omitted, which means nothing was logged — *not* "no bleeding". An explicit "I was not bleeding" would be `"no-bleeding"`. |
| `{ "date": "2026-02-02", "value": "light" },` | First day of the second period (28 days after the first): light flow. |
| `{ "date": "2026-02-03", "value": "heavy" },` | Day 2 of the second period: heavy flow. |
| `{ "date": "2026-02-04", "value": "moderate" },` | Day 3: moderate flow. |
| `{ "date": "2026-02-05", "value": "light" },` | Day 4: light flow. |
| `{ "date": "2026-02-06", "value": "spotting" },` | Day 5: spotting. |
| `{ "date": "2026-03-03", "value": "moderate" },` | First day of the third period (29 days after the second): moderate flow. |
| `{ "date": "2026-03-04", "value": "heavy" },` | Day 2 of the third period: heavy flow. |
| `{ "date": "2026-03-05", "value": "moderate" },` | Day 3: moderate flow. |
| `{ "date": "2026-03-06", "value": "light" },` | Day 4: light flow. |
| `{ "date": "2026-03-07", "value": "spotting" }` | Day 5: spotting. |
| `]` | Closes the `"bleeding"` array. |
| `}` | Closes the root object. Nothing else is needed. |

`validateJson` in [`model-lib.ts`](../model-lib.ts) accepts this authoring draft with no issues, and `toCardContents(draft)` converts it into a closed FHIR R4 `{ "bundle": Shc2CycleLogBundle }` card-contents object that validates against [`model.schema.json`](../model.schema.json) and encodes cleanly with `shc_encode`. To add more clinical facts, see the normative closed FHIR R4 contract in [`model.d.ts`](../model.d.ts), the authoring helper fields in [`draft-model.d.ts`](../draft-model.d.ts), and the FHIR R4 mapping in [`MAPPING.md`](../MAPPING.md). For example:

- `"pain": [{ "date": "2026-01-05", "value": 3 }, { "date": "2026-01-06", "value": 6 }, { "date": "2026-01-07", "value": 2 }]` gives pain scores for three days (`0` = explicit "no pain").
- `"intervals": [{ "kind": "combined-pill", "start": "2026-01-05", "end": "2026-04-04" }]` records a contraception state across a range of dates.
- `"exportedAt": "2026-04-05T09:00-05:00"` records when the card was exported (mapped to FHIR `Bundle.timestamp` with `:00` seconds).
