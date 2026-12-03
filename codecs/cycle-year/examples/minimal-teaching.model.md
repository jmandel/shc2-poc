# minimal-teaching.model.json, line by line

Three months of bleeding days and nothing else: a complete, valid cycle-year model. JSON has no comments, so each line of [`minimal-teaching.model.json`](minimal-teaching.model.json) is explained here. The bleeding array is written one week per line only for reading; whitespace in JSON carries no meaning.

| line | meaning |
|---|---|
| `{` | The model is one JSON object. Every field below is defined in [`model.d.ts`](../model.d.ts) (normative) and [`model.schema.json`](../model.schema.json). |
| `"start": "2026-01-05",` | Required. Day 0 of the tracking window is Monday 5 January 2026. |
| `"days": 90,` | Required. The window is 90 days, day 0 to day 89 (2026-01-05 to 2026-04-04). Anything not logged inside it is "not recorded", never "nothing happened". |
| `"bleeding": [` | One entry per day, starting at day 0. Every other per-day field (pain, symptoms, mood, ...) is absent, which means not recorded. |
| `"moderate", "heavy", "moderate", "light", "spotting", null, null,` | Days 0–6. A period of five days: each value is the flow that day. `null` means nothing logged that day, *not* "no bleeding". An explicit "I was not bleeding" would be `"no-bleeding"`. |
| `null, null, null, null, null, null, null,` | Days 7–13 (and the same for the next lines up to day 27): nothing logged. |
| `"light", "heavy", "moderate", "light", "spotting", null, null,` | Days 28–34. The second period starts on day 28 (2026-02-02), 28 days after the first. |
| `null, "moderate", "heavy", "moderate", "light", "spotting"` | Days 56–61. The third period starts on day 57 (2026-03-03). |
| `]` | The array ends at day 61. Days 62–89 have no entry, which means exactly what `null` means: not recorded. An array may be shorter than `days` but never longer. |
| `}` | Nothing else is needed. |

The codec accepts this file as it is (`validateJson` reports no problems, and it satisfies the schema). To say more, add fields from the [field reference](../MODEL.md#2-field-reference). For example:

- `"pain": [3, 6, 2]` gives pain scores for days 0–2 (0 = explicit "no pain").
- `"coverage": [{"series": "bleeding", "start": 0, "end": 89, "status": "complete"}]` says every bleeding day in the window was logged, so a viewer may treat the unlogged days as inferred "no bleeding".
