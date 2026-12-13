# Recognizing card types

Standing: Guide

Open [home blood pressure](https://lab.smarthealth.cards/view/#bp-smbp). Expand **Profile** beside the record type to see which facts suggested the use case and which requirements passed. Open **Protocol** and choose **Run all profile checks** to compare the same Bundle with every installed definition. The exhaustive report leaves the header and selected view alone.

Three questions have different answers. A coded observation can make a card worth checking. Its missing components can still fail the core. A viewer may be able to show the observations that are present.

## What the reader does

1. Decode the card using the pinned codec and any needed Pack. The reader applies the same content checks to pasted Bundles. A link alone has no inline clinical result. A preview and a subsequently retrieved Bundle each get their own check.
2. Build a transient [index](../src/recognition.ts) in one pass over Bundle entries. Retain the Bundle type, first resource type, profile declarations, resource counts, positions of selected codings and which entries carry sampled data. The index supports recognition. Rendering, patient-scope checks and full validation can still traverse the Bundle separately.
3. Select a definition if **any** signal matches, if the Bundle declares a supported open or strict profile, or if the definition has no usable signals. Evaluate the selected definitions in a local worker. Each check uses the full Bundle, including entries that supplied no signal. The viewer runs checks automatically. Its optional offline installation includes the worker.
4. Keep declarations and results separate. For the lab, the exact canonical is `https://lab.smarthealth.cards/StructureDefinition/card-{id}-{mode}`, with mode `open` or `strict`. Accept an unversioned canonical or one suffixed with `|{installed version}`. Only Bundle.meta.profile makes a Bundle-level claim. Resource profiles do not. Unsupported URLs and version mismatches stay unchecked. No card-supplied URL is fetched to obtain rules.
5. Report **Strict** when core and closure pass, **Open only** when the core passes and closure fails, and **Partial** when a content signal matches but the core fails. A failed supported declaration is a warning, even if another mode passes. Unavailable checks have no verdict. No candidate means no automatic conformance conclusion. These checks assume valid FHIR R4 and do not verify clinical accuracy or issuer trust.

The [clinical reader](../src/clinical.ts) compiles the selected FHIRPath constraints lazily. Passing `all: true` checks every installed definition regardless of recognition. The lab ships nine definitions. Adding new rules or changing the presentation does not change the wire format.

## Every Pack in the lab

The [profile directory](https://lab.smarthealth.cards/profiles/#shapes) publishes each source JSON definition and its two generated StructureDefinitions. This table summarizes the actual signals. The linked JSON gives the exact systems, codes and minimum counts.

| Pack in the release | Candidate evidence | Available presentation |
|---|---|---|
| Base | Any Bundle can be inspected. No specialty signal comes from Base. | Generic FHIR plus eligible views from the content |
| [bp-smbp](../cards/bp-smbp.json) | Observation with LOINC 85354-9, 96607-7 or 55284-4 | Home blood pressure |
| [cgm-agp](../cards/cgm-agp.json) | A listed glucose measurement or summary code | Glucose monitoring |
| [cycle-log](../cards/cycle-log.json) | A cycle system or listed menstrual LOINC or SNOMED CT code on an Observation | Cycle and symptom log |
| [dental-chart](../cards/dental-chart.json) | Dental Observation code or listed tooth designation system in bodySite | Dental chart |
| [ecg-strip](../cards/ecg-strip.json) | Observation code beginning with 131 in the specified ISO 11073 system | ECG when the same entry carries sampled data |
| [eye-exam](../cards/eye-exam.json) | VisionPrescription or a listed eye measurement | Prescription for VisionPrescription, exam for measurement evidence, both when applicable |
| [growth-chart](../cards/growth-chart.json) | A listed growth measurement code | Growth chart |
| [insurance-card](../cards/insurance-card.json) | Coverage or InsurancePlan | Insurance |
| [ips-full](../cards/ips-full.json) | Composition with LOINC 60591-5 | Patient summary |
| [ips-eu](../cards/ips-full.json) (optional) | Same IPS definition and checks as ips-full | Same patient summary |

The Pack column describes compression availability. The lab recommends one default specialty Pack per use. European IPS adds a reader opt-in. Issuers can also use Base. Neither a Pack nor a declaration alone enables a specialized view. A single BP panel can prompt a check. The BP core still requires both pressure components and appropriate units. Cycle and eye care require domain evidence even under exhaustive checking.

## Which view opens

The [view registry](../web/components/cards/index.ts) considers matching signals and any extra eligibility guard from the renderer. It suppresses specialized summaries when the display projection reports a scope or modifier issue. The generic inspector remains available. A user-selected eligible view takes precedence.

For the initial choice, compare the following criteria in order, preferring true at each step.

1. A document Bundle whose first entry is a Composition matching the definition’s document signal.
2. At least one supported Bundle declaration that passed for this definition.
3. Either open or strict conformance.
4. An associated Pack identified by the scanned card. The enclosing card supplies no tie-break for a fetched Bundle.
5. Ascending stable plugin ID.

Before worker results arrive, only content and Pack evidence are available. The default can settle when checks complete. Switching tabs preserves the check, identity and actions. An IPS containing BP readings can offer both views. A standalone VisionPrescription can offer a prescription view without an exam. A waveform lacking an ECG code stays in generic FHIR unless some other use is recognized.

## Publish a recognition rule

The source definition has a human-readable `title`, optional `packs` containing local Pack names, and a `recognize` array. Here is the recognition portion of the BP definition.

```json
{
  "title": "Home blood pressure",
  "packs": ["bp-smbp"],
  "recognize": [
    {"resource": "Observation", "field": "code", "system": "http://loinc.org", "codes": ["85354-9", "96607-7", "55284-4"]}
  ]
}
```

Each rule requires `resource`, an exact entry resource type. A positive integer `minimum` defaults to one. Count distinct Bundle entries per rule. Two matching codings in one entry count once. Counts do not combine across rules. For a coded signal specify both `field` and `system`. Supported direct CodeableConcept fields are code, type, bodySite, vaccineCode and valueCodeableConcept. A coding needs a nonempty code and an exact system. Optionally specify a nonempty `codes` list or a `prefix`. Omitting both accepts any code in that system. Comparisons are case sensitive. Contained resources, narrative, display strings and nested components supply no signals.

If `recognize` is omitted, the draft tool looks for the first non-Patient rule in `requires` whose complete `expression` is written as `entry.resource.ofType(T).exists()`. It reads the expression independently of the rule’s stable `key` and its `human` message, then proposes a resource presence rule. For more complex logic, review the alternatives explicitly or use an empty list to check the definition directly. Never require two doses for recognition if a single dose can meet the core. Rules are author-reviewed hints. Arbitrary FHIRPath implications are not proven. A narrow signal can miss an undeclared match, so test the candidate path against exhaustive results.

Try the [vaccination exercise](../tools/cards/example/README.md). Its four-dose Bundle gives four Immunization entries, including a dose with multiple codings. The draft derives a one-entry signal. The missing-date fixture is recognized and fails the core. A reader can install the published shape using `clinicalReader([shape])` without a plugin. To include it in a custom lab build, add the trusted shape to [the installed definitions](../src/definitions.ts), publish its artifacts and rebuild the worker and viewer together. See [adding a view](visualization-guide.md) for presentation details.

## Reproduce the measurements

Run `bun tools/cards/audit-recognition.ts` to compare every automatic open or strict match with an exhaustive pass. All 69 runs agreed, including five Base runs and 64 specialty runs. These are Pack and example combinations. The European IPS is exercised with both IPS Packs. All specialty runs also opened a view associated with the expected definition.

Run `bun tools/cards/recognition-bench.ts` locally. The table shows one warmed Bun run in milliseconds, excluding network, worker startup, transfer and rendering. Index construction and signal lookup are measured separately. The automatic check includes candidate selection and FHIRPath evaluation using an existing index. Each row selected one definition.

| Example | Definitions | Build index | Match signals | Automatic check | Exhaustive check |
|---|---:|---:|---:|---:|---:|
| BP, 188 entries | 9 | 0.21 | 0.03 | 77 | 158 |
| BP, 188 entries | 500 | 0.21 | 0.13 | 75 | — |
| CGM, 4,021 entries | 9 | 1.74 | 0.17 | 972 | 3,956 |
| CGM, 4,021 entries | 500 | 1.74 | 0.28 | 902 | — |

Medians use 21 index builds, 41 signal passes and three validation runs after warm-up. The larger catalog adds 491 synthetic definitions with nonmatching codes. This measures the cost of unrelated installed definitions. Many overlapping matches would trigger more full checks. Exhaustive validation of the simulated catalog was not measured. Small timing differences between catalogs reflect run variability.
