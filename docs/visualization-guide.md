# Build a clinical view for a FHIR Bundle

Standing: Guide

Start with the [blood pressure viewer](https://lab.smarthealth.cards/view/#bp-smbp). Expand **Profile** in the header to see why the reader recognized the record. Switch from **Clinical** to **FHIR** to inspect the underlying entries. Search for a code, expand a reading and open its JSON. Under **Protocol**, compare the bytes and choose **Run all profile checks** to test every installed definition.

## What the header tells a reader

The viewer keeps the record type, patient identity, actions and verification status in place as readers switch views. It selects the record type from the primary view and reads identity from the selected Bundle. Each view presents its own dates and findings below the tabs. Distinguish observation time, date of birth, document creation and upload time. When identity is uncertain, use a neutral heading and explain the ambiguity. Preserve the original date precision. Do not infer coverage status, clinical normality or missing observations.

| Control | Scope |
|---|---|
| Profile | Expand the automatic results for the selected Bundle. The control is absent when there are no results or declarations to report. |
| Clinical and FHIR | Change the presentation of the same selected Bundle. The number beside FHIR counts Bundle entries. |
| Protocol | Run all installed profile checks. For a card, inspect its original body, authentication overhead and two-byte damage check. The Pack inspector describes the compression data. Downloads and decoding time are separate from the size of the QR payload. |
| Crypto details | Inspect available signature or list evidence, including the algorithm and key reference. Open this disclosure to try the tamper demonstration on a verified example. |
| QR & Share and Export & edit | Share the original card when available, inspect or download JSON, or take a separate copy to Composer. |

A pasted Bundle has no corresponding card bytes. A [link-only example](https://lab.smarthealth.cards/view/#fhir-generic/shlink-only) has no inline Bundle or profile result. Keep the choice to fetch a record separate from authentication. Check the fetched file and its binding independently.

## How a view becomes available

The reader [recognizes candidates](recognition.md) from the Bundle. The worker checks these definitions and any exact supported declarations. If an installed definition has no recognition signals, the worker checks it directly. A declaration can prompt a check even if no relevant resource is present. It cannot unlock a view by itself.

- **Strict** means both the core and the stricter limits passed. **Open only** means the core passed but some stricter limits failed.
- **Partial** means a signal matched but required facts are missing or fail the core. A clinical view can still display the available facts with their limitations.
- **Failed declaration** means the content contradicted a recognized declaration. An unknown URL or unsupported version stays unchecked. If a check could not run, report it as unavailable.
- The lab gives precedence to document purpose, then matching declarations with conformant content, other conformant content and partial evidence. Pack preference and stable IDs settle ties between eligible views. Keep the [generic inspector](../web/components/cards/FhirGenericCard.tsx) available throughout.

The [eye exam and prescription example](https://lab.smarthealth.cards/view/#eye-exam/poag-glaucoma-3yr) illustrates why a definition and a view need separate identifiers. Both plugins use the eye care definition. The prescription view requires a VisionPrescription. The exam view needs additional evidence of an exam. Changing the view should leave the Bundle’s check results intact.

## Add a React plugin

1. Put the extraction logic and tests in [view-models](../web/core/viewer/view-models). Use a pure function of the Bundle. Match coding systems, codes, status, units, references and subject scope. Test unfamiliar codings and missing fields. Leave the source unchanged.
2. Implement [ReactCardPlugin](../web/components/cards/registry.ts) in [web/components/cards](../web/components/cards). Set `definitionId` to the installed definition this view uses. Add `eligible(index)` only for extra display requirements. It receives a local Bundle index and returns a boolean. Keep recognition rules in the definition.
3. Import the plugin into [the registry entry point](../web/components/cards/index.ts) and add it to `ALL_REACT_CARDS`. Use a stable unique ID. The host orders eligible views. An [index](../src/recognition.ts) counts matching entries so two codings on one dose cannot masquerade as two doses.
4. Use [RecordHeader](../web/components/cards/CardPrimitives.tsx) with `recActions`, followed immediately by `afterHeader`. These slots support standalone previews. Inside the [viewer](../web/components/viewer/ViewerApp.tsx), the host renders identity and controls once. The first tag and title belong to the standalone header. Additional tags and the subtitle appear below the tabs. Use `useInRecordViewer()` to omit repeated demographics from the subtitle. Keep the navigation, warnings and disclosures accessible on every rendering path. Avoid claiming `handlesFlags` or `handlesDenyConsents` unless the plugin presents those resources prominently itself.

For a local exercise, generate and review `shape.json` using the [vaccination history walkthrough](../tools/cards/example/README.md). Import the reviewed definition into [the local list](../src/definitions.ts), add it to `definitions` and register this component. Keep this experimental installation outside the shared defaults. Rebuild the viewer and worker together. The extra guard limits this particular list to repeated doses. The definition still determines conformance for any number of doses. This view shows entries in source order and makes no claim that a series is complete.

```tsx
import type { ReactCardPlugin } from "./registry.ts";
import { RecordHeader } from "./CardPrimitives.tsx";

export const doseList: ReactCardPlugin = {
  id: "dose-list",
  label: "Immunization entries",
  definitionId: "vaccination-history",
  eligible: (index) => index.count("Immunization") >= 2,
  downloadName: () => "immunizations.json",
  Component({ ctx, recActions, afterHeader }) {
    return <>
      <RecordHeader title="Immunization entries" tags={["Vaccination history", "Source order"]}
        meta={ctx.label} recActions={recActions} />
      {afterHeader}
      <ol>
        {ctx.bundle.entry.map((entry: any, index: number) => {
          const dose = entry?.resource;
          if (dose?.resourceType !== "Immunization") return null;
          return <li key={index}>
            Entry {index} · {String(dose.status ?? "Status missing")} ·{" "}
            {String(dose.vaccineCode?.text ?? dose.vaccineCode?.coding?.[0]?.code ?? "See source")} ·{" "}
            {String(dose.occurrenceDateTime ?? dose.occurrenceString ?? "Time missing")}
          </li>;
        })}
      </ol>
    </>;
  },
};
```

Try a one-dose record, two completed doses and two doses with one missing a required fact. The one-dose record can pass the core without enabling this list. The incomplete two-dose record should show the available facts and the failed requirement. Repeat with the same data compressed using Base.

## Clinical and technical review

- **Keep source entries reachable.** Show source indices for grouped facts. The [display projection](../web/core/viewer/display-projection.ts) sends records with unsupported modifiers or ambiguous patient scope to inspection. Test multiple patients, contained resources, duplicate references and extensions. Preserve number tokens when copying the original JSON.
- **Put consequential findings first.** Keep active warnings, allergies and restrictions visible. Distinguish current, historical, unknown and explicitly absent facts. Never make a failed verification look successful. Follow the [reader rules](../spec/reader.md).
- **Label calculations.** Distinguish recorded values, source-derived fields and viewer estimates. Show the interval, denominator and missingness behind a summary. See [glucose ranges](../web/components/cards/CgmAgpCard.tsx) and [growth measurements](../web/components/cards/GrowthChartCard.tsx).
- **Keep charts interpretable.** Label units and scales. Preserve gaps and irregular sample times. Provide accessible names, text alternatives and cues beyond color. Use a shared scale for comparable plots. [ECG](../web/components/cards/EcgStripCard.tsx) and [dental](../web/components/cards/DentalChartCard.tsx) show how to contain wide graphics.
- **Treat record text as untrusted.** Render it as React text. Never inject XHTML, construct executable styles from record fields, or automatically load external images or references. Scope static styles to the plugin. Use native buttons, visible focus, table headings and mobile cell labels. Keep horizontal scrolling inside the relevant plot or table.

## Check a change

From a [prepared checkout](../CONTRIBUTING.md), run these commands. The browser exercises require Chromium at `/usr/bin/chromium`.

```sh
bun run typecheck
bun test web/test/viewer web/core/viewer web/components/fhir-inspect --timeout 180000
bun run build
bun tools/site-qa/record.ts
bun tools/site-qa/clinical.ts
bun tools/site-qa/evidence.ts
bun tools/site-qa/check-site.ts
```

The [record exercise](../tools/site-qa/record.ts) covers 320 and 1,280 pixel widths, including the clinical-to-FHIR round trip and card byte accounting. Also test keyboard-only navigation, enlarged text, missing data, untrusted examples and actual devices. A successful renderer test says nothing about a patient's clinical status.
