# FHIR-Native Visualization & Viewer Plugin Best Practices Guide

Standing: Guidance

Every clinical viewer plugin in `viewer/src/plugins/` turns a standard FHIR Bundle into an immediate, clinician- and patient-readable view inside the browser Viewer. Because the Viewer opens records from QR cards, decrypted linked records, pasted FHIR JSON, and multi-domain composite Bundles through the same pipeline, every plugin MUST be **FHIR-native, clinically safe, XSS-hardened, and responsive from `320px` to `1280px`**.

Reference exemplars in this repository: [`ips-summary.ts`](../viewer/src/plugins/ips-summary.ts) (emergency banner + safety alerts + stacked tables), [`cgm-agp.ts`](../viewer/src/plugins/cgm-agp.ts) (shared-scale inline SVG charts), [`ecg-strip.ts`](../viewer/src/plugins/ecg-strip.ts) (calibrated medical graph paper + viewer-estimate disclosure), [`dental-chart.ts`](../viewer/src/plugins/dental-chart.ts) (pattern/hatch redundancy + contained horizontal scroll), [`pgx-cpic.ts`](../viewer/src/plugins/pgx-cpic.ts) (severity-grouped CDS alerts + URL allowlist), and [`vision-rx.ts`](../viewer/src/plugins/vision-rx.ts) (signed clinical numeric formatting + side-by-side SVG protractors).

---

## 1. Core Principle — FHIR-Native, Zero Codec Coupling

Plugins inspect and render **only standard FHIR R4 / R4B / R5 / R6 `Bundle` JSON**. Never branch on `ctx.codecId`, `ctx.codecSha256`, `ctx.codecName`, or binary wire internals inside `canRender()` or clinical parsing logic.

- **One view across every transport:** The exact same plugin renders a QR card decoded by a WebAssembly codec, a remote record fetched from an embedded SMART Health Link, a FHIR Bundle pasted directly into the Viewer, or a Bundle produced by a future codec.
- **Transport metadata is decorative only:** A plugin MAY show `ctx.cardBytes`, `ctx.qrVersion`, or `ctx.bundleBytes` in an optional KPI tile (only when `ctx.cardBytes != null`) and `ctx.label` in `<p class="meta">`, but clinical content MUST come exclusively from `ctx.bundle`.

### `canRender(bundle)` Priority Ladder

[`viewer/src/renderers.ts`](../viewer/src/renderers.ts) resolves plugins by running every registered `ViewerPlugin.canRender(bundle)` and sorting positive scores descending:

| Score | Meaning | Examples in `viewer/src/renderers.ts` |
|---|---|---|
| **`100`** | Explicit FHIR IG profile (`meta.profile`) or canonical domain `CodeSystem` URI | `hl7.org/fhir/uv/ips`, `hl7.org/uv/cgm`, `genomics-reporting`, `CodeSystem/dental-chart`, `CodeSystem/cycle-log` |
| **`85`** | Unambiguous domain `resourceType` or signature LOINC / SNOMED / standard coding | `VisionPrescription`, `Observation.valueSampledData`, LOINC `99504-3` / `97507-8` / `97506-0` (CGM), LOINC `51969-4` / `84413-4` / `53040-2` (PGx), ADA/ISO 3950 tooth `bodySite`, `Bundle.type === "document"` + IPS `Composition` (`60591-5`) |
| **`75`** | Broader domain terminology fallback (less specific than a profile or signature resource) | General menstrual LOINC / SNOMED `Observation` codes (`scoreCycleLog`) |
| **`1`** | Universal fallback (`generic-fhir` / `renderGenericBundle`) | Automatically appended by `resolvePlugins()` for every Bundle |
| **`0`** | Cannot render (never match unrelated Bundles) | All other Bundles |

**Multi-domain composite Bundles:** When two or more domain plugins score `> 0` on the same Bundle (for example, an IPS summary that also contains CGM or VisionPrescription entries), `viewer/src/main.ts` automatically activates the highest-scoring plugin and renders a `.plugin-tabs` switcher bar so the user can toggle between every matching clinical view and the Universal FHIR Inspector.

**Shell header contract:** `viewer/src/main.ts` injects the FHIR JSON actions and QR button immediately before the first `</header>`, and places the authentication trust banner, embedded link bar, and `.plugin-tabs` immediately after `</header>`. Always start your rendered HTML with `<header class="top">...</header>` containing `<h1 tabindex="-1">`.

---

## 2. Visual Hierarchy & Clinical Safety First

Design every view so a clinician glancing at a phone screen in 5 seconds sees **who the patient is, what could harm them right now, and the core summary metrics** before scrolling into detail tables.

### Recommended Top-Down Reading Order

1. **Patient & record banner (`<header class="top">`):**
   - Compact `.codec-head-tags` row with 2–3 `.tag` pills (domain, status, key headline metric).
   - `<h1 tabindex="-1">` with record title and patient name when present.
   - Concise identity strip: full name, DOB (compute age **only** when `birthDate` has full `YYYY-MM-DD` precision, anchored to the record's clinical date rather than wall-clock today when available), sex/identifier if present, and exam/recording date or date range.
   - `<p class="meta">${esc(ctx.label)}</p>`.
2. **High-contrast clinical safety callouts (above routine content):**
   - Surface life-safety findings immediately below the header/KPIs using `role="alert"` for active hazards and `role="status"` for explicit all-clear states:
     - MRI-unsafe or conditional CIED / implanted cardiac device warnings
     - DNR / POLST / resuscitation code status directives
     - High-criticality allergies and anaphylaxis reactions (`ips-summary.ts`)
     - High-risk CPIC avoid/contraindicated drug-gene alerts (`pgx-cpic.ts`)
     - Hypertensive crisis / Stage 2 BP, critical lab flags (`HH` / `LL`), or severe hypoglycemia (`<54 mg/dL`)
   - Pair explicit words and symbols (`⚠`, `▲▲`, `✓`) with structural emphasis (e.g., `border-left: 6px double #b91c1c`), never color alone.
3. **Quantitative KPI strip (`.kpi-strip`):**
   - 3–5 `.kpi-tile` cards answering the primary clinical questions (e.g., Mean Glucose / GMI / CV / Sensor Active; Genes Tested / High Alerts / Moderate Alerts; Est. HR / Duration / Amplitude).
4. **Primary visual & structured clinical sections:**
   - Lead with the domain's signature diagram or grouped alert cards, followed by `.tablewrap.stacks` clinical tables and a compact `dl.facts` provenance block.

### Honest Provenance, Escapes & Absence Semantics

| Clinical integrity rule | Required viewer behavior |
|---|---|
| **`codec-derived` provenance** | Check `resource.meta?.tag` for `https://lab.smarthealth.cards/CodeSystem/codec-provenance#codec-derived` (and also recognize `.../CodeSystem/provenance#codec-derived` if encountered). Clearly distinguish codec-synthesized metrics, phenotypes, or CPIC alerts from directly recorded observations (e.g., a muted pill or section note naming the guideline snapshot). |
| **Viewer-computed estimates** | Any statistic computed in the browser (e.g., R-peak heart rate in `ecg-strip.ts`, fallback AGP metrics when summary Observations are absent) MUST be explicitly labeled as viewer-estimated and non-diagnostic. |
| **Unknown & escape codes** | **Never silently drop** unknown codes, unmapped `Observation`s, or escape-encoded values (e.g., rare PGx diplotypes, non-standard units, custom coding systems). Render them visibly with their raw `text` or `system:code` and an explicit neutral indicator (e.g., `Indeterminate`, `.unk` badge, or an "Additional findings" row). |
| **Omitted vs. explicit negative** | An omitted optional field means **"Not recorded"** (`"Not recorded"` / `"—"` / hatched ground cell) — **never** render omission as `"No"` or `"None"`. Reserve `"No known allergies"`, `"No"`, or `"✓ All clear"` strictly for explicit FHIR assertions (`Composition.section.emptyReason`, `valueBoolean: false`, or an evaluated panel with zero triggered alerts). |

---

## 3. Inline SVG & Data-Visualization Standards

The Viewer ships **zero external charting libraries**. All clinical plots, waveforms, odontograms, and protractors are pure inline `<svg>` strings constructed deterministically in TypeScript.

### SVG Construction Rules

- **Responsive viewBox & accessibility:** Always set explicit `viewBox="0 0 W H"`, `role="img"`, and a concise `aria-label="${esc(...)}"` summarizing the clinical takeaway (counts, range, key values). Style SVGs with `display: block; width: 100%; height: auto;`.
- **Unique internal IDs:** Prefix every `<pattern>`, `<clipPath>`, or `<linearGradient>` ID with a plugin namespace and chart index (e.g., `id="ecg-g5-${leadIdx}"`, `id="dc-caries-hatch"`) so multiple charts in the same DOM never clash.
- **Consistent shared scales:** Across side-by-side or small-multiple panels, compute **one shared axis domain** (e.g., `cgm-agp.ts` computes one `globalMax` across all daily sparklines). Never normalize stacked bars or adjacent comparison tracks to different denominators without an explicit percentage axis.
- **Honest gap handling:** Break line paths across missing-data intervals (e.g., CGM sensor dropouts `> 45 min`) rather than drawing misleading straight lines through unrecorded time.
- **Explicit clinical thresholds & reference lines:** Draw named target bands and dashed reference lines right inside the plot — for example:
  - CGM Time in Range `70–180 mg/dL` shaded zone + `54` / `250 mg/dL` lines
  - Calibrated `25 mm/s × 10 mm/mV` ECG grid + `1 mV × 0.2 s` square calibration pulse
  - Periodontal `3 mm` healthy probing threshold line
  - ACC/AHA blood pressure stage bands, target IOP lines, or WHO/CDC pediatric growth centile curves
- **Colorblind-safe palettes + redundant encoding:** Follow [`site/common.css`](../site/common.css): never rely on red vs. green alone, and never repurpose the SMART spectrum stripe colors (`--smart-*`) for clinical status. Pair luminance contrast with hatching/patterns, dash styles, markers (`▲`, `▼`, `●`, `✓`, `×`), and direct inline text labels (`HIGH`, `MOD`, `50%`, `AXIS 090°`).

### Deterministic Formatting & Strict XSS Escaping

- **Deterministic clinical numbers:** Format with `tabular-nums`, explicit precision (`.toFixed(1)` / `.toFixed(2)`), `Intl.NumberFormat("en-US")`, and domain-correct notation (`+2.25` / `-1.50` / `PLANO` / `090°` in `vision-rx.ts`). Guard against `NaN`, `Infinity`, `-0`, and scientific notation (`1e-7`).
- **Escape every FHIR-derived string:** Wrap **every** string extracted from `ctx.bundle` with `esc()` from `../render.ts` — including text nodes, SVG `<text>`, `aria-label`, `title`, and `data-*` attributes. Never render FHIR `Narrative.div` as raw HTML; strip tags and pass through `esc()` if extracting plain text.

---

## 4. Responsive Layout & Design-System Integration (`320px` to `1280px`)

Every plugin runs inside the shared Viewer frame (`site/common.css` + `viewer/static/style.css`), which opts into system font scaling (`<meta name="text-scale" content="scale">`) using `rem` / `em` units.

### Zero Horizontal Overflow (`1280px`, `390px`, `320px`)

- **Fluid grids:** Use `grid-template-columns: repeat(auto-fit, minmax(min(100%, 10rem), 1fr))` (never bare `minmax(16rem, 1fr)`, which overflows `320px` screens or enlarged font scales).
- **Shrinkable flex/grid children:** Add `min-width: 0` on flex/grid containers holding text or code, and `overflow-wrap: anywhere` on long identifiers, URIs, and system codes.
- **Contained scroll for wide medical charts:** Fixed-scale charts (such as 25 mm/s ECG strips or 32-tooth odontograms) MUST sit inside a dedicated horizontal scroll container (`overflow-x: auto; max-width: 100%;` with `tabindex="0"` and a mobile swipe hint under `@media (max-width: 44rem)`) so the **page itself** stays at `scrollWidth <= innerWidth`.

### Reuse Shared Tokens & Components

Use the design tokens defined in [`site/common.css`](../site/common.css) rather than hardcoding mismatched grays or fonts:

| Category | Tokens / Classes to Reuse |
|---|---|
| **Surfaces & ink** | `--bg`, `--bg-alt`, `--surface`, `--surface-alt`, `--fg-1`, `--fg-2`, `--fg-3` |
| **Borders & brand** | `--border`, `--border-strong`, `--border-subtle`, `--brand`, `--brand-ink`, `--brand-wash`, `--on-brand`, `--info-wash`, `--focus` |
| **Scale & radii** | `--space-1`..`--space-8` (8-pt rem scale), `--fs-xs`..`--fs-3xl`, `--radius-sm` / `md` / `lg` / `pill` |
| **Typography** | `--font-sans` (UI/prose), `--font-mono` (`.mono`, codes, dates, tabular numbers), `--font-serif` (`.lede`) |
| **Shared layout primitives** | `.kpi-strip` + `.kpi-tile` (`.k`, `.v`, `.d`), `.tablewrap.stacks`, `.notice`, `.error`, `.tag`, `.codec-head-tags`, `dl.facts`, `.note`, `<details>` |
| **Clinical status palette** | Alert/danger `#B42318` (bg `#FEF2F2`), Caution/warning `#B47B00` (bg `#FFFBEB`), Positive/ok `#2A7B4F` (bg `#F0FDF4`), Colorblind-safe two-series chart pair `#0E6FB8` vs. `#B45309` |

**Mobile-stacking tables (`.tablewrap.stacks`):** Below `40rem`, `site/common.css` automatically turns each table row into a stacked card using `<th scope="row">` as the card heading and `td[data-label]::before` for column captions. **Every `<td>` inside `.tablewrap.stacks` MUST include a matching `data-label="..."` attribute.** For dense longitudinal logs (e.g., 90-day / 180-reading BP logs), show the most recent 20–30 rows directly and fold earlier history into a `<details>` block so mobile scrolling stays crisp without dropping any data.

### Scoped Plugin Styles & Trust-Banner Framing

- **Strict class prefixing:** Put plugin CSS in a `const STYLE = "<style>...</style>"` block where every selector is prefixed with a unique 2–4 letter domain prefix (`.ips-*`, `.cgm-*`, `.ecg-*`, `.dc-*`, `.pgx-*`, `.vrx-*`, `.bp-*`, `.cied-*`, `.adi-*`, `.ins-*`, `.eye-*`, `.onc-*`, `.grw-*`, `.ped-*`). Never write unscoped rules for `h2`, `section`, `table`, or `p`.
- **Respect `.rec-untrusted` framing:** When signature verification, hash-list lookup, or linked-record binding fails, `viewer/src/main.ts` renders a non-dismissible `.trust-banner.trust-loud` alert and wraps the plugin output in `<div class="rec rec-untrusted">` with a red top `.untrusted-bar`. Plugins MUST NOT use fixed overlays or negative horizontal margins that break out of `.rec-untrusted`, and MUST NOT render badges claiming "Verified" or "Authentic".
- **Strict URL allowlisting:** Never turn an arbitrary FHIR string into an `<a href>` without validating the scheme against an explicit allowlist:
  - External references: `^https?:\/\/\S+$` with `target="_blank" rel="noopener noreferrer"` (as in `pgx-cpic.ts`).
  - Emergency / clinician phone links: `^tel:[+\d().\s-]+$` only.
  - Reject `javascript:`, `data:`, `vbscript:`, and malformed schemes; render rejected URLs as plain escaped text or omit the link.

---

## 5. Plugin Registration & Minimal Skeleton

Create new plugins as self-contained modules at `viewer/src/plugins/<domain>.ts` exporting `score<Domain>`, `render<Domain>`, and `export const <domain>Plugin: ViewerPlugin = { id, label, canRender, render }`, then import and pass `<domain>Plugin` to `registerPlugin(...)` in `viewer/src/main.ts`.

> [!WARNING]
> **Watch out for shared LOINC and bare-IPS collisions in `canRender(bundle)`:** Multi-domain summaries like `ips-full` and `cycle-log` routinely contain a single BP vital (`LOINC 85354-9`), adult height/weight observations (`8302-2` / `29463-7`), a bare implantable `Device` (`SNOMED 14106009`), a bare `Consent` (`adr`), or a genetic variant (`69548-6`). Require domain-specific companions or cardinality (for example, `>= 2` BP panels or `LOINC 96607-7` for `bp-smbp`; pediatric age or growth markers for `growth-chart`; MDC/MRI properties or interrogation observations for `cied-implant`; POLST `Composition`/`ServiceRequest`/`HPOWATT` for `adi-polst`) so single-entry IPS items never trigger false positives.

### Minimal Plugin Skeleton (`viewer/src/plugins/bp-log.ts`)

```ts
import { esc } from "../render.ts";
import type { CodecRenderer, RenderContext, RenderedView, ViewerPlugin } from "../renderers.ts";

/** Pure FHIR Bundle scorer — zero codec internals. */
export function scoreBpLog(bundle: any): number {
  const entries: any[] = Array.isArray(bundle?.entry) ? bundle.entry : [];
  let bpCount = 0;
  let hasAvgBp = false;
  for (const e of entries) {
    const r = e?.resource;
    if (r?.resourceType !== "Observation") continue;
    const profiles: string[] = Array.isArray(r.meta?.profile) ? r.meta.profile : [];
    if (profiles.some((p) => p.includes("cardx-htn-mngmt"))) return 100;
    const codings: any[] = Array.isArray(r.code?.coding) ? r.code.coding : [];
    if (codings.some((c) => c?.code === "96607-7")) hasAvgBp = true;
    if (codings.some((c) => c?.code === "85354-9")) bpCount++;
  }
  if (hasAvgBp) return 100;
  return bpCount >= 2 ? 85 : 0; // Require >= 2 readings so a single IPS BP vital stays 0
}

function isCodecDerived(r: any): boolean {
  const tags: any[] = Array.isArray(r?.meta?.tag) ? r.meta.tag : [];
  return tags.some(
    (t) => t?.code === "codec-derived" && String(t?.system ?? "").includes("lab.smarthealth.cards/CodeSystem/"),
  );
}

function isSafeHttpsUrl(url: string): boolean {
  return /^https?:\/\/\S+$/i.test(url);
}

const STYLE = `<style>
.bp-alert { margin: var(--space-3) 0; padding: var(--space-3) var(--space-4); border: 1.5px solid #dc2626;
  border-left: 6px double #b91c1c; border-radius: var(--radius-md); background: #fef2f2; color: var(--fg-1); }
.bp-chart { margin: var(--space-3) 0; padding: var(--space-3); border: 1px solid var(--border);
  border-radius: var(--radius-md); background: var(--surface); }
.bp-chart svg { display: block; width: 100%; height: auto; }
.bp-derived { font-size: var(--fs-xs); color: var(--fg-2); border: 1px dashed var(--border-strong);
  border-radius: var(--radius-pill); padding: 1px 8px; }
</style>`;

export const renderBpLog: CodecRenderer = (ctx: RenderContext): RenderedView => {
  const resources = (Array.isArray(ctx.bundle?.entry) ? ctx.bundle.entry : [])
    .map((e: any) => e?.resource)
    .filter(Boolean);

  // 1. Parse Patient, BP Observations (LOINC 85354-9), and preserve unknown/unmapped entries
  const bpObs = resources.filter(
    (r: any) => r.resourceType === "Observation" && r.code?.coding?.some((c: any) => c?.code === "85354-9"),
  );
  const derivedCount = bpObs.filter(isCodecDerived).length;
  const crisis = bpObs.some((r: any) => {
    const sys = r.component?.find((c: any) => c.code?.coding?.some((x: any) => x.code === "8480-6"))?.valueQuantity?.value;
    return typeof sys === "number" && sys >= 180;
  });

  // 2. Build header (must include </header> for viewer action/trust injection), KPIs, safety alert, SVG, stacked table
  const headerHtml = `<header class="top">
<p class="codec-head-tags"><span class="tag">Blood Pressure Log</span>${derivedCount ? `<span class="bp-derived">${derivedCount} codec-derived</span>` : ""}</p>
<h1 tabindex="-1">Blood Pressure Log</h1>
<p class="meta">${esc(ctx.label)}</p>
</header>`;

  const alertHtml = crisis
    ? `<div class="bp-alert" role="alert"><strong>⚠ HYPERTENSIVE CRISIS READING RECORDED (≥180 mmHg systolic)</strong></div>`
    : "";

  const kpiHtml = `<div class="kpi-strip" id="summary">
<div class="kpi-tile"><span class="k">Readings</span><span class="v">${bpObs.length}</span><span class="d">LOINC 85354-9</span></div>
${ctx.cardBytes != null ? `<div class="kpi-tile"><span class="k">QR card size</span><span class="v">${ctx.cardBytes} B</span><span class="d">${ctx.qrVersion ? `Version ${ctx.qrVersion}-L` : "Card"}</span></div>` : ""}
</div>`;

  const svgHtml = `<div class="bp-chart"><svg viewBox="0 0 640 200" role="img" aria-label="${esc(`Blood pressure trend across ${bpObs.length} readings`)}">
  <rect x="0" y="0" width="640" height="200" fill="#ffffff"/>
</svg></div>`;

  const rows = bpObs.map((r: any) => `<tr>
<th scope="row" class="mono">${esc(r.effectiveDateTime ?? "Not recorded")}</th>
<td data-label="Status">${esc(r.status ?? "Not recorded")}</td>
</tr>`).join("\n");

  const tableHtml = `<section id="bp-readings">
<h2>Recorded readings (${bpObs.length})</h2>
<div class="tablewrap stacks"><table>
<thead><tr><th>Date</th><th>Status</th></tr></thead>
<tbody>${rows || `<tr><th scope="row">Not recorded</th><td data-label="Status">No BP readings in Bundle</td></tr>`}</tbody>
</table></div>
</section>`;

  // Suppress unused helper lint in skeleton: isSafeHttpsUrl used whenever rendering FHIR links
  void isSafeHttpsUrl;

  return {
    html: `${STYLE}\n${headerHtml}\n${alertHtml}\n${kpiHtml}\n${svgHtml}\n${tableHtml}`,
    hasDayPanel: false,
    shareCaption: { caption: `Blood Pressure Log (${bpObs.length} readings)`, filename: "bp-log-qr.png" },
    downloadName: "bp-log.fhir.json",
    // onMount: (app) => { /* optional post-render interactive wiring */ },
  };
};
export const bpLogPlugin: ViewerPlugin = {
  id: "bp-log",
  label: "Blood Pressure Log",
  canRender: scoreBpLog,
  render: renderBpLog,
};
```

### Wiring Into the Viewer (`viewer/src/main.ts`)

```ts
import { registerPlugin } from "./renderers.ts";
import { bpLogPlugin } from "./plugins/bp-log.ts";

registerPlugin(bpLogPlugin);
```

---

## 6. Verification Checklist

Before merging any clinical visualization plugin, verify all three layers (note: when testing directly against a codec's `codec-host.ts` outside `viewer/src/load.ts`, hybrid cards with an embedded SMART Health Link decode to `{ bundle, shlink }` rather than a bare `Bundle`—unwrap `decoded.bundle ?? decoded` before passing to `canRender`):

### Automated Unit Tests (`bun test viewer/test/renderers.test.ts`)

- [ ] **Positive scoring:** `canRender(bundle)` returns `100` for profiled/canonical-CodeSystem Bundles and `85` (or `75`) for unprofiled standard FHIR Bundles with zero `codecNameHint`.
- [ ] **Negative scoring (cross-domain isolation):** `canRender(bundle)` returns `0` on sample Bundles from every other clinical domain (IPS, ECG, CGM, Vision, Dental, PGx, Cycle Log, and empty Bundles).
- [ ] **Composite dispatch:** A multi-domain Bundle containing your domain plus IPS (or another domain) returns all matching plugins sorted by priority plus `generic-fhir`.
- [ ] **XSS & URL hardening:** Inject `<script>alert(1)</script>`, `" onmouseover="x`, and `javascript:alert(1)` into patient names, coded `text`/`display`, notes, and reference URLs; assert zero unescaped tags/attributes and zero unsafe `href` schemes in `view.html`.
- [ ] **Optionality & absence:** Minimal/empty Bundles render cleanly with zero throws, zero `NaN`/`undefined`, and `"Not recorded"`/`"—"` rather than fabricated negative assertions.
- [ ] **Unknown codes & provenance:** Escape/unknown codes remain visible in rendered HTML; `codec-derived` tags and viewer-computed estimates are disclosed honestly.

### Live Chromium Visual & Responsive Check

- [ ] **Desktop (`1280×800`), mobile (`390×844`), and narrow (`320×568`):** Assert `document.documentElement.scrollWidth <= window.innerWidth` (zero page-level horizontal overflow) at both default `16px` and enlarged `20px` root font size.
- [ ] **Tables & SVGs:** Confirm `.tablewrap.stacks` renders `data-label` captions cleanly at `390px`/`320px`, SVGs have crisp non-overlapping labels and accessible `role="img"` + `aria-label`, and wide charts scroll inside their own container.
- [ ] **Trust framing:** Trigger **"Tamper 1 bit"** (or load an untrusted card) and confirm the plugin renders cleanly inside `.rec-untrusted` below the loud red banner with zero layout collisions or console errors.

### Documentation & Terminology Gate

- [ ] **Zero retired terms:** Run `checkSpecRetiredTerms` (via `bun run docs:check`) and confirm `0` hits across plugin code, tests, and docs.
