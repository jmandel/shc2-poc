# minimal-teaching.model.json, line by line

Three periods of bleeding days and nothing else: a complete, valid cycle-log model. JSON has no comments, so each line of [`minimal-teaching.model.json`](minimal-teaching.model.json) is explained here.

| line | meaning |
|---|---|
| `{` | The model is one JSON object. Every field is optional and defined in [`model.d.ts`](../model.d.ts) (normative) and [`model.schema.json`](../model.schema.json). |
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

The codec accepts this file as it is (`validateJson` reports no problems, and it satisfies the schema). To say more, add fields from the [field reference](../MODEL.md#2-field-reference). For example:

- `"pain": [{ "date": "2026-01-05", "value": 3 }, { "date": "2026-01-06", "value": 6 }, { "date": "2026-01-07", "value": 2 }]` gives pain scores for three days (`0` = explicit "no pain").
- `"intervals": [{ "kind": "combined-pill", "start": "2026-01-05", "end": "2026-04-04" }]` records a contraception state across a range of dates.
- `"exportedAt": "2026-04-05T09:00-05:00"` records when the card was exported (mapped to FHIR `Bundle.timestamp`).
