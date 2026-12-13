# Build a clinical view for a FHIR Bundle

Standing: Guide

Start with the [blood pressure viewer](https://lab.smarthealth.cards/view/#bp-smbp). Switch from **Clinical** to **FHIR** to inspect the underlying entries. Search for a code, expand a reading and open its JSON. Select **Protocol** to see where the bytes went. **Profiles** runs the installed clinical checks locally. The same Bundle can support several views, as in the [eye exam and prescription example](https://lab.smarthealth.cards/view/#vision-rx).

## What the header tells a reader

The viewer keeps the record type, patient identity, actions and verification status in place as readers switch views. It selects the record type from the primary match and reads identity from the selected Bundle. Each view presents its own dates and findings below the tabs. Distinguish observation time, date of birth, document creation and upload time. When identity is uncertain, use a neutral heading and explain the ambiguity. Preserve the original date precision. Do not infer coverage status, clinical normality or missing observations.

The viewer owns the following controls.

| Control | Scope |
|---|---|
| Clinical and FHIR | Change the presentation of the same selected Bundle. The number beside FHIR counts Bundle entries. |
| Protocol | Show the original card's body, authentication overhead and two-byte damage check. The Pack inspector describes the compression data. Downloads and decoding time are separate from the size of the QR payload. |
| Profiles | Check the selected Bundle against locally installed definitions. A declaration can be absent, unchecked or contradicted by the content. |
| Crypto details | Inspect available signature or list evidence, including the algorithm and key reference. Open this disclosure to try the tamper demonstration on a verified example. |
| QR & Share and Export & edit | Share the original card when available, inspect or download JSON, or take a separate copy to Composer. |

A pasted Bundle has no corresponding card bytes. A [link-only example](https://lab.smarthealth.cards/view/#fhir-generic/shlink-only) has no inline Bundle. Keep the choice to fetch a record separate from authentication. Check the fetched file and its binding independently. Only show measures and provenance that apply to the content on screen.

## Add a React plugin

1. Put the extraction logic and tests in [view-models](../web/core/viewer/view-models). Use a pure function of the Bundle. Match coding systems, codes, status, units, references and subject scope. Test unfamiliar codings and missing fields. Leave the source unchanged.
2. Implement [ReactCardPlugin](../web/components/cards/registry.ts) in [web/components/cards](../web/components/cards). Return zero from `canRender` for an unsupported record. A positive score makes a view available. Higher scores take priority. The Pack name can break ties, but cannot establish clinical meaning. Use the [generic inspector](../web/components/cards/FhirGenericCard.tsx) as the fallback.
3. Import the plugin into [the registry entry point](../web/components/cards/index.ts) and add it to `ALL_REACT_CARDS`. Use a stable unique ID. Add a tie preference only where needed. The generic fallback remains available for inspection.
4. Use [RecordHeader](../web/components/cards/CardPrimitives.tsx) with `recActions`, followed immediately by `afterHeader`. These slots support standalone previews. Inside the [viewer](../web/components/viewer/ViewerApp.tsx), the host renders identity and controls once. The first tag and title belong to the standalone header. Additional tags and the subtitle appear below the tabs. Use `useInRecordViewer()` to omit repeated demographics from the subtitle. Keep the navigation, warnings and disclosures accessible on every rendering path. Avoid claiming `handlesFlags` or `handlesDenyConsents` unless the plugin presents those resources prominently itself.

For a minimal example, this component lists recorded immunizations without inferring whether a series is complete. It deliberately leaves identification and cross-resource summaries out. Register it only in a local exercise.

```tsx
import type { ReactCardPlugin } from "./registry.ts";
import { RecordHeader } from "./CardPrimitives.tsx";

export const doseList: ReactCardPlugin = {
  id: "dose-list",
  label: "Immunization entries",
  canRender(bundle) {
    return Array.isArray(bundle?.entry) && bundle.entry.some(
      (e: any) => e?.resource?.resourceType === "Immunization"
    ) ? 20 : 0;
  },
  downloadName: () => "immunizations.json",
  Component({ ctx, recActions, afterHeader }) {
    return <>
      <RecordHeader title="Immunization entries" tags={["Source order"]}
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

## Clinical and technical review

- **Keep source entries reachable.** Show source indices for grouped facts. The [BP and IPS projection](../web/core/viewer/display-projection.ts) sends records with unsupported modifiers or ambiguous scope to inspection. Test multiple patients, contained resources, duplicate references and extensions. Preserve number tokens when copying the original JSON.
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
