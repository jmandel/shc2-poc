/**
 * compose/src/render.ts — Pure HTML template renderers for the interactive Card Composer.
 *
 * 100% DOM-free; uses canonical `esc` from `site/shared/html.ts`.
 */
import {
  DEMO_ISSUER_KID,
  DOMAIN_PRESETS,
  GENERIC_PRESETS,
  SHL_TARGETS,
} from "./generated/presets.ts";
import { qrToSvg } from "../../src/qr.ts";
import { qrVersionForBytes } from "../../src/transport.ts";
import { esc } from "../../site/shared/html.ts";
import {
  BUDGET_TARGETS,
  classifyStepLossBadge,
  getBudgetStepsForCodec,
} from "./budget-ui.ts";
import { computeWrapperOverheads, type FromBundleDetection } from "./pipeline.ts";
import {
  activeCodecName,
  CUSTOM_ID,
  DOMAIN_CODEC_COUNT,
  effectiveLinkMode,
  findDomainPreset,
  findGenericPreset,
  findShlTarget,
  type ComposerState,
} from "./state.ts";

export const countFmt = new Intl.NumberFormat("en-US");

export function fmtBytes(bytes: number): string {
  if (bytes < 1024) return `${countFmt.format(bytes)} B`;
  if (bytes < 1024 * 1024) {
    const kb = bytes / 1024;
    return `${kb >= 100 ? kb.toFixed(0) : kb.toFixed(1)} KB`;
  }
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export function fmtHexByte(b: number): string {
  return `0x${b.toString(16).padStart(2, "0")}`;
}

export function fmtQrVer(v: number | null): string {
  return v !== null ? `Version ${v}-L` : ">Version 40";
}

/* ---------- Static Shell & Select Options ---------- */

export function renderPresetOptionsHtml(selectedPresetId: string): string {
  const genericOpts = GENERIC_PRESETS.map(
    (p) =>
      `<option value="${esc(p.id)}"${selectedPresetId === p.id ? " selected" : ""}>${esc(p.name)} — ${esc(p.title)}</option>`,
  ).join("");
  const customOpt = `<option value="${CUSTOM_ID}"${selectedPresetId === CUSTOM_ID ? " selected" : ""}>Custom FHIR Bundle (paste R4–R6 JSON)</option>`;

  const hashAddressedOpts = DOMAIN_PRESETS.map(
    (d) =>
      `<option value="${esc(d.id)}"${selectedPresetId === d.id ? " selected" : ""}>${esc(d.codecName)}/${esc(d.sampleName)} — ${esc(d.title)}</option>`,
  ).join("");

  return (
    `<optgroup label="General FHIR (fhir-generic · R4–R6)">${genericOpts}${customOpt}</optgroup>` +
    `<optgroup label="Specialty codecs (hash-addressed)">${hashAddressedOpts}</optgroup>`
  );
}

export function renderShlTargetOptionsHtml(selectedTargetId: string): string {
  return SHL_TARGETS.map(
    (t) =>
      `<option value="${esc(t.id)}"${selectedTargetId === t.id ? " selected" : ""}>${esc(t.title)} (${countFmt.format(t.targetEntries)} entries · ${fmtBytes(t.targetFhirBytes)} FHIR)</option>`,
  ).join("");
}

export function renderShellHtml(state: ComposerState): string {
  const { hashListBytes, signedEs384Bytes, signedBytes } = computeWrapperOverheads();

  return `<div class="pagehead">
  <h1 tabindex="-1">Card Composer</h1>
  <p class="lede">Build, trim, link, and sign a SMART Health Card right in your browser — nothing leaves your device. Start with a sample record or paste any FHIR R4–R6 Bundle, fit it to a target QR size, optionally link a full online record, and sign with <code>ML-DSA-65</code> or <code>ES384</code>.</p>
</div>

<div class="compose-grid">
  <div class="compose-controls">
    <!-- Card 1: Record & Codec -->
    <section class="control-card" aria-labelledby="step1-h">
      <div class="control-card-head">
        <h2 id="step1-h"><span class="step-num">1</span>Record &amp; Codec</h2>
        <span id="compression-tag"></span>
      </div>
      <div id="handoff-banner" class="handoff-banner" hidden></div>
      <label class="field-label" for="preset-select">Sample record or custom FHIR Bundle</label>
      <select id="preset-select">${renderPresetOptionsHtml(state.presetId)}</select>
      <p class="preset-desc" id="preset-desc"></p>
      <p class="preset-help-note">Includes universal <code>fhir-generic</code> plus ${DOMAIN_CODEC_COUNT} specialty clinical codecs — all encode locally and support linked records.</p>

      <div id="from-bundle-suggest" class="from-bundle-suggest" hidden></div>
      <div id="from-bundle-receipt" class="from-bundle-receipt" hidden></div>

      <div id="generic-only-controls">
        <label class="check-row" id="rewrite-toggle-wrap">
          <input type="checkbox" id="rewrite-toggle" checked>
          <span class="check-row-text">
            <strong>Shorten internal URLs and IDs (<code>resource:#</code>)</strong>
            <small>Shrinks Bundle size without changing clinical data. Uncheck to keep original <code>fullUrl</code>, <code>resource.id</code>, and references.</small>
          </span>
        </label>
        <div class="metrics-pills" id="prepare-metrics"></div>
      </div>

      <div id="editor-controls">
        <div class="codec-busy-note" id="codec-busy-note" role="status" hidden></div>
        <div class="mode-strip" id="reset-preset-wrap" hidden>
          <span class="note" id="reset-preset-note">Edited locally — encoding live with <code>fhir-generic</code>.</span>
          <button type="button" class="small" id="reset-preset-btn">Reset to sample</button>
        </div>
        <details class="json-details" id="json-details">
          <summary id="json-summary">Inspect or edit FHIR Bundle JSON</summary>
          <div>
            <textarea id="json-editor" class="json-editor" spellcheck="false" aria-label="FHIR Bundle JSON"></textarea>
            <div id="json-error" class="inline-error" role="alert" hidden></div>
          </div>
        </details>
      </div>
    </section>

    <!-- Card 1b: QR Size Budget -->
    <section class="control-card budget-panel" id="budget-panel" aria-labelledby="budget-h"></section>

    <!-- Card 2: Linked Record -->
    <section class="control-card" aria-labelledby="step2-h">
      <div class="control-card-head">
        <h2 id="step2-h"><span class="step-num">2</span>Linked Record</h2>
        <span class="tag" id="shl-mode-tag">Optional</span>
      </div>
      <div id="shl-generic-wrap">
        <div class="seg-group" role="radiogroup" aria-label="Linked record mode">
          <button type="button" class="seg-btn" data-link-mode="off">No link</button>
          <button type="button" class="seg-btn" data-link-mode="summary-with-link">Summary with link</button>
          <button type="button" class="seg-btn" data-link-mode="link-only">Link-only card</button>
        </div>
        <div class="shl-fields" id="shl-fields" hidden>
          <div>
            <label class="field-label" for="shl-target-select">Linked record</label>
            <select id="shl-target-select">${renderShlTargetOptionsHtml(state.shlTargetId)}</select>
          </div>
          <div>
            <label class="field-label" for="shl-label-input">Link label (shown to recipients, max 128 bytes)</label>
            <input type="text" id="shl-label-input" maxlength="128" placeholder="Full Historical Health Summary">
          </div>
          <div class="shl-compare" id="shl-compare" hidden></div>
          <label class="check-row shl-bind-row" id="bind-local-shl-wrap">
            <input type="checkbox" id="bind-local-shl-toggle" checked>
            <span class="check-row-text">
              <strong>Sign &amp; bind linked record to this card (demo key)</strong>
              <small>Cryptographically ties the encrypted full record to this card's exact contents and saves it in your browser so the Viewer can verify they match.</small>
            </span>
          </label>
          <div class="shl-status-row" id="shl-status-row"></div>
          <p class="shl-wire-note" id="shl-wire-note"></p>
        </div>
        <p class="note" id="shl-off-note" style="margin:0;">Optional SMART Health Link (works with all 15 codecs): pair an encrypted full online record with this offline QR summary (<strong>Summary with link</strong>), or create a compact card with no inline health data (<strong>Link-only card</strong>).</p>
      </div>
    </section>

    <!-- Card 3: Signing & Trust -->
    <section class="control-card" aria-labelledby="step3-h">
      <div class="control-card-head">
        <h2 id="step3-h"><span class="step-num">3</span>Signing &amp; Trust</h2>
        <span class="tag">Signed locally in browser</span>
      </div>

      <div class="auth-radios" role="radiogroup" aria-label="Signing option">
        <label class="auth-card" data-auth-card="unsigned">
          <input type="radio" name="auth-type" value="unsigned" checked>
          <span class="auth-card-body">
            <span class="auth-card-top">
              <span class="auth-card-title">Unsigned card</span>
              <span class="auth-card-cost">+0 B · fits in QR</span>
            </span>
            <p class="auth-card-desc">No issuer signature. Keeps the QR code as small as possible with a 2-byte integrity check.</p>
          </span>
        </label>

        <label class="auth-card" data-auth-card="hash-listed">
          <input type="radio" name="auth-type" value="hash-listed">
          <span class="auth-card-body">
            <span class="auth-card-top">
              <span class="auth-card-title">Hash-listed card (post-quantum)</span>
              <span class="auth-card-cost">+${countFmt.format(hashListBytes)} B · fits in QR</span>
            </span>
            <p class="auth-card-desc">Fits in a QR code and supports instant revocation. Verifies online against the issuer's post-quantum signed hash list.</p>
          </span>
        </label>

        <label class="auth-card" data-auth-card="signed-es384">
          <input type="radio" name="auth-type" value="signed-es384">
          <span class="auth-card-body">
            <span class="auth-card-top">
              <span class="auth-card-title">Signed QR card (ES384)</span>
              <span class="auth-card-cost">+${countFmt.format(signedEs384Bytes)} B · fits in QR</span>
            </span>
            <p class="auth-card-desc">Verifies completely offline from a scanned QR code using a 96-byte classical (not quantum-safe) signature.</p>
          </span>
        </label>

        <label class="auth-card" data-auth-card="signed">
          <input type="radio" name="auth-type" value="signed">
          <span class="auth-card-body">
            <span class="auth-card-top">
              <span class="auth-card-title">Signed card (ML-DSA-65)</span>
              <span class="auth-card-cost">+${countFmt.format(signedBytes)} B · link / NFC only</span>
            </span>
            <p class="auth-card-desc">Verifies completely offline with a 3,309-byte post-quantum signature. Too large for a QR code — share as a link or via NFC.</p>
          </span>
        </label>
      </div>

      <div id="signing-error" class="inline-error" role="alert" hidden></div>

      <div class="hash-list-box" id="hash-list-box" hidden>
        <label class="check-row revoke-row" id="revoke-row">
          <input type="checkbox" id="revoke-toggle">
          <span class="check-row-text">
            <strong>Revoke this card on the issuer's hash list</strong>
            <small>Marks the card revoked and re-signs the list <strong>without changing the QR code</strong>.</small>
          </span>
        </label>
        <div class="bucket-actions" id="bucket-actions"></div>
        <details id="bucket-details">
          <summary id="bucket-summary">Inspect signed hash-list file</summary>
          <div id="bucket-content"></div>
        </details>
      </div>

      <div class="pq-budget" id="pq-budget"></div>

      <div class="demo-storage-bar" id="demo-storage-bar"></div>
    </section>
  </div>

  <!-- Right Column (Sticky): Live Card & QR Output -->
  <aside class="compose-output" aria-label="Live composed card preview">
    <div class="preview-card" id="preview-panel"></div>
  </aside>
</div>`;
}

/* ---------- Dynamic Region Renderers ---------- */

export function renderDemoStorageBarHtml(
  counts: { buckets: number; shls: number; total: number },
  clearMessage: string | null,
): string {
  const detail =
    counts.total === 0
      ? "No local demo data stored in this browser (clears after 2 hours)."
      : `Saved in this browser for Viewer testing: ${counts.total} ${counts.total === 1 ? "entry" : "entries"} (${counts.buckets} hash ${counts.buckets === 1 ? "list" : "lists"}, ${counts.shls} linked ${counts.shls === 1 ? "record" : "records"} · 2 h expiry).`;
  const feedback = clearMessage ? ` ${clearMessage}` : "";
  return (
    `<span class="demo-storage-meta">${esc(detail + feedback)}</span>` +
    `<button type="button" class="small" id="clear-demo-storage-btn"${counts.total === 0 ? " disabled" : ""}>Clear demo data (${counts.total})</button>`
  );
}

export function renderBudgetPanelHtml(state: ComposerState): { compact: boolean; html: string } {
  const out = state.output;
  const linkMode = effectiveLinkMode(state);
  const codecName = activeCodecName(state);
  const steps = getBudgetStepsForCodec(codecName);

  if (linkMode === "link-only") {
    return {
      compact: true,
      html:
        `<div class="budget-note-only">` +
          `<h2 id="budget-h" class="budget-inline-h"><span class="step-num">1b</span>QR Size Budget</h2>` +
          `<p class="budget-note-text">Link-only cards carry no inline health data — no trimming needed.</p>` +
        `</div>`,
    };
  }

  if (!steps || steps.length === 0) {
    const qrBit = out?.qrL != null ? ` (currently ${countFmt.format(out.cardBytes.length)} B · Version ${out.qrL}-L)` : "";
    return {
      compact: true,
      html:
        `<div class="budget-note-only">` +
          `<h2 id="budget-h" class="budget-inline-h"><span class="step-num">1b</span>QR Size Budget</h2>` +
          `<p class="budget-note-text"><code>${esc(codecName)}</code> already fits in a compact QR code${esc(qrBit)} and has no trimming steps.</p>` +
        `</div>`,
    };
  }

  const analysis = state.budgetResult;

  // Header status tag (reconciled with actual encoded QR version when a link is attached)
  const hasRealShlink = linkMode === "summary-with-link" && Boolean(out && out.shlinkBytes > 0);
  const displayActiveQr = hasRealShlink && out ? out.qrL : analysis?.active.qrVersion ?? null;
  let tagHtml = `<span class="tag">${steps.length} ${steps.length === 1 ? "step" : "steps"}</span>`;
  if (state.budgetBusy) {
    tagHtml = `<span class="tag tag-raw">Checking…</span>`;
  } else if (analysis) {
    if (analysis.appliedSteps.length > 0 && analysis.active.fits) {
      tagHtml = `<span class="tag tag-zstd">Trimmed → ${esc(fmtQrVer(displayActiveQr))}</span>`;
    } else if (analysis.appliedSteps.length > 0 && !analysis.active.fits) {
      tagHtml = `<span class="tag tag-raw">Best ${esc(fmtQrVer(displayActiveQr))}</span>`;
    } else if (analysis.targetQrVersion !== null && analysis.active.fits) {
      tagHtml = `<span class="tag tag-zstd">Fits Version ${analysis.targetQrVersion}-L</span>`;
    } else if (analysis.targetQrVersion !== null && !analysis.active.fits) {
      tagHtml = `<span class="tag tag-raw">Exceeds Version ${analysis.targetQrVersion}-L</span>`;
    }
  } else if (out?.qrL != null && out.qrL > 25) {
    tagHtml = `<span class="tag tag-raw">Full ${esc(fmtQrVer(out.qrL))}</span>`;
  }

  // Target QR Version segmented picker
  const targetsHtml = BUDGET_TARGETS.map((opt) => {
    const isActive =
      opt.value === "off"
        ? state.budgetTarget === "off" && state.budgetMode === "auto"
        : state.budgetTarget === opt.value;
    return (
      `<button type="button" class="seg-btn budget-target-btn${isActive ? " is-active" : ""}" ` +
        `data-budget-target="${String(opt.value)}" aria-checked="${isActive ? "true" : "false"}">` +
        `<span class="budget-target-main">${esc(opt.label)}</span>` +
        `<span class="budget-target-sub">${esc(opt.sublabel)}</span>` +
      `</button>`
    );
  }).join("");

  // Summary box
  let summaryClass = "budget-summary";
  let summaryHtml = "";
  const shlinkReserveNote =
    analysis && analysis.reserveShlinkBytes > 0 && !hasRealShlink
      ? ` · +${countFmt.format(analysis.reserveShlinkBytes)} B reserved for linked record`
      : "";

  if (state.budgetBusy) {
    summaryClass += " is-busy";
    summaryHtml = `<p class="budget-summary-line">Calculating trim steps for <code>${esc(codecName)}</code>…</p>`;
  } else if (analysis) {
    const origLabel = hasRealShlink
      ? `${countFmt.format(analysis.original.cardBytes)} B`
      : `${countFmt.format(analysis.original.cardBytes)} B (${fmtQrVer(analysis.original.qrVersion)})`;
    const activeLabel =
      hasRealShlink && out
        ? `${countFmt.format(analysis.active.cardBytes)} B + ${countFmt.format(out.shlinkBytes)} B link = ${countFmt.format(out.cardBytes.length)} B (${fmtQrVer(out.qrL)})`
        : `${countFmt.format(analysis.active.cardBytes)} B (${fmtQrVer(analysis.active.qrVersion)})`;
    const stepCountLabel = `${analysis.appliedSteps.length} ${analysis.appliedSteps.length === 1 ? "step" : "steps"} applied`;
    const modeNote = analysis.mode === "manual" ? " · manual override" : "";

    const lossPillsHtml = analysis.appliedLossBadges
      .map((b) => `<span class="loss-badge ${b.cssClass}">${esc(b.label)}</span>`)
      .join("");
    const resetBtnHtml =
      analysis.appliedSteps.length > 0 || state.budgetTarget !== "off" || state.budgetMode === "manual"
        ? `<button type="button" class="small" id="budget-reset-btn">Reset to full record</button>`
        : "";
    const footerHtml =
      lossPillsHtml || resetBtnHtml
        ? `<div class="budget-summary-foot"><div class="budget-loss-pills">${lossPillsHtml}</div>${resetBtnHtml}</div>`
        : "";

    if (analysis.appliedSteps.length === 0 && analysis.targetQrVersion !== null && analysis.active.fits) {
      summaryClass += " is-fits";
      summaryHtml =
        `<p class="budget-summary-line">Already fits <strong>Version ${analysis.targetQrVersion}-L</strong> (${esc(activeLabel)}${esc(shlinkReserveNote)}) — no trimming needed.</p>` +
        footerHtml;
    } else if (analysis.appliedSteps.length > 0 && (analysis.targetQrVersion === null || analysis.active.fits)) {
      summaryClass += " is-thinned";
      const savedBit =
        analysis.savedBytes > 0
          ? ` · Saved <strong>${countFmt.format(analysis.savedBytes)} B</strong>`
          : "";
      summaryHtml =
        `<p class="budget-summary-line">Trimmed <strong>${esc(origLabel)}</strong> → <strong>${esc(activeLabel)}</strong>${savedBit} (${esc(stepCountLabel + modeNote + shlinkReserveNote)})</p>` +
        footerHtml;
    } else if (analysis.targetQrVersion !== null && !analysis.active.fits) {
      summaryClass += " is-exceeds";
      const headline =
        analysis.appliedSteps.length > 0
          ? `Best size <strong>${esc(activeLabel)}</strong> after ${esc(stepCountLabel)} (down from ${esc(origLabel)}${esc(shlinkReserveNote)}) — still exceeds <strong>Version ${analysis.targetQrVersion}-L</strong>.`
          : `Still exceeds <strong>Version ${analysis.targetQrVersion}-L</strong> (${esc(origLabel)}${esc(shlinkReserveNote)}) — no trim step reduced this record further.`;
      summaryHtml =
        `<p class="budget-summary-line">${headline}</p>` +
        footerHtml +
        `<div class="budget-exceeds-advice">` +
          `<span>Pair with a <strong>Linked Record</strong> (<em>Summary with link</em> or <em>Link-only card</em>), or choose a larger QR size.</span>` +
          `<button type="button" class="small" id="budget-link-only-btn">Use Link-only card</button>` +
        `</div>`;
    } else {
      summaryHtml =
        `<p class="budget-summary-line">Full record: <strong>${esc(origLabel)}</strong> — pick a QR size above or toggle individual trim steps below.</p>` +
        footerHtml;
    }
  } else if (out) {
    const curLabel = `${countFmt.format(out.cardBytes.length)} B · ${fmtQrVer(out.qrL)}`;
    if (out.qrL === null || out.qrL > 25) {
      summaryClass += " is-hint";
      summaryHtml = `<p class="budget-summary-line">Full record: <strong>${esc(curLabel)}</strong> (exceeds Version 25-L phone-screen target) — pick <strong>Version 25-L</strong> above to trim automatically, or toggle individual steps below.</p>`;
    } else {
      summaryHtml = `<p class="budget-summary-line">Full record: <strong>${esc(curLabel)}</strong> — pick a QR size above or toggle individual trim steps below.</p>`;
    }
  } else {
    summaryHtml = `<p class="budget-summary-line">Pick a QR size above or toggle individual trim steps below to test trimming live.</p>`;
  }

  // Automatic linked-record recommendation CTA when clinical data was trimmed and linkMode === "off"
  const shlinkCtaHtml =
    analysis?.shlinkRecommended && linkMode === "off"
      ? `<div class="budget-shlink-cta" role="region" aria-label="Recommended linked record">` +
          `<p class="budget-shlink-cta-text">This card was trimmed to fit the QR code (marked <code>SUBSETTED</code>). Attach the full record as a linked record so recipients can open everything in one tap.</p>` +
          `<button type="button" class="small primary" id="budget-attach-shlink-btn">Attach full linked record →</button>` +
        `</div>`
      : "";

  // Step-by-step interactive rows
  const stepRowsHtml = steps
    .map((step, idx) => {
      const row = analysis?.rows[idx];
      const badge = row ? row.badge : classifyStepLossBadge(step);
      const checked = row ? row.applied : state.budgetMode === "manual" && state.budgetManualStepIds.includes(step.id);
      const disabled = row ? !row.changed : false;
      const receiptText = row ? (row.changed ? row.receipt : "") : step.description;

      let metricHtml = `<span class="budget-step-metric is-idle">Click to test</span>`;
      if (row) {
        if (row.changed) {
          const savedStr = row.savedBytes > 0 ? ` (−${countFmt.format(row.savedBytes)} B)` : "";
          metricHtml = `<span class="budget-step-metric${row.savedBytes > 0 ? " is-saved" : ""}">${countFmt.format(row.cardBytes)} B · ${esc(fmtQrVer(row.qrVersion))}${esc(savedStr)}</span>`;
        } else {
          metricHtml = `<span class="budget-step-metric is-noop">No change</span>`;
        }
      }

      return (
        `<label class="budget-step-row${checked ? " is-applied" : ""}${disabled ? " is-noop" : ""}">` +
          `<input type="checkbox" data-budget-step="${esc(step.id)}"${checked ? " checked" : ""}${disabled ? " disabled" : ""}>` +
          `<span class="budget-step-body">` +
            `<span class="budget-step-top">` +
              `<span class="budget-step-title">${esc(step.label)}</span>` +
              `<span class="loss-badge ${badge.cssClass}">${esc(badge.label)}</span>` +
              metricHtml +
            `</span>` +
            (receiptText ? `<span class="budget-step-receipt">${esc(receiptText)}</span>` : "") +
          `</span>` +
        `</label>`
      );
    })
    .join("");

  const appliedBadgeText =
    analysis && analysis.appliedSteps.length > 0 ? ` · ${analysis.appliedSteps.length} applied` : "";

  return {
    compact: false,
    html:
      `<div class="control-card-head">` +
        `<h2 id="budget-h"><span class="step-num">1b</span>QR Size Budget</h2>` +
        tagHtml +
      `</div>` +
      `<div class="budget-targets" role="radiogroup" aria-label="Target QR size">${targetsHtml}</div>` +
      (state.budgetError ? `<div class="inline-error" role="alert">${esc(state.budgetError)}</div>` : "") +
      `<div class="${summaryClass}">${summaryHtml}</div>` +
      shlinkCtaHtml +
      `<details class="budget-steps-details" id="budget-steps-details"${state.budgetStepsOpen ? " open" : ""}>` +
        `<summary>Trim steps for <code>${esc(codecName)}</code> (${steps.length} ${steps.length === 1 ? "step" : "steps"}${esc(appliedBadgeText)})</summary>` +
        `<div class="budget-steps">${stepRowsHtml}</div>` +
      `</details>`,
  };
}

export function renderHandoffBannerHtml(banner: string): string {
  return (
    `<span>${esc(banner)}</span>` +
    `<button type="button" class="small handoff-dismiss" id="dismiss-handoff-btn" aria-label="Dismiss handoff notice">×</button>`
  );
}

export function renderCompressionTagHtml(state: ComposerState): string {
  const dom = findDomainPreset(state.presetId);
  const out = state.output;
  const linkMode = effectiveLinkMode(state);

  if (linkMode === "link-only") {
    return `<span class="tag tag-zstd">fhir-generic · Link-only</span>`;
  }
  if (dom) {
    const liveBit =
      out?.compressionLabel === "domain-wasm"
        ? ` · WASM${out.wasmEncodeMs != null ? ` (${out.wasmEncodeMs} ms)` : ""}`
        : "";
    return `<span class="tag tag-domain">${esc(dom.codecName + liveBit)}</span>`;
  }
  const msBit =
    out?.compressionLabel === "zstd-wasm" && out.wasmEncodeMs != null ? ` (${out.wasmEncodeMs} ms)` : "";
  return `<span class="tag tag-zstd">fhir-generic · Zstd${esc(msBit)}</span>`;
}

export function renderPresetDescriptionText(state: ComposerState): string {
  const gen = findGenericPreset(state.presetId);
  const dom = findDomainPreset(state.presetId);
  const out = state.output;
  const linkMode = effectiveLinkMode(state);

  if (dom) {
    return state.jsonDirty || linkMode === "summary-with-link"
      ? `Encoding live in your browser with ${dom.codecName} (${fmtBytes(out?.origFhirBytes ?? dom.fhirBytes)} FHIR Bundle).`
      : `${dom.subtitle} (${fmtBytes(dom.fhirBytes)} FHIR Bundle · ${countFmt.format(dom.entries)} entries).`;
  }
  if (gen) return gen.subtitle;
  return "Paste or edit any FHIR R4, R4B, R5, or R6 Bundle JSON below. Internal reference shortening and Zstd compression run locally in your browser.";
}

export function renderFromBundleSuggestHtml(
  detection: FromBundleDetection,
): { hidden: boolean; blocked: boolean; html: string } {
  if (detection?.kind === "match") {
    const isV3OpenWorld =
      detection.processor.codecName === "ips-full" ||
      detection.processor.codecName === "cgm-agp" ||
      detection.processor.codecName === "ecg-strip" ||
      detection.processor.codecName === "adi-polst" ||
      detection.processor.codecName === "insurance-card";
    const desc = isV3OpenWorld
      ? "Supports zero-coercion open-world lossless encoding when it fits your QR budget, or explicit closed-profile projection with risk-ordered trimming and a bound linked record."
      : "Converts this FHIR Bundle into a much smaller card locally and flags any clinical items that couldn't be mapped.";
    return {
      hidden: false,
      blocked: false,
      html:
        `<div class="from-bundle-suggest-copy">` +
          `<p class="from-bundle-suggest-title">Detected <strong>${esc(detection.processor.igLabel)}</strong> — switch to the <code>${esc(detection.processor.codecName)}</code> codec?</p>` +
          `<p class="from-bundle-suggest-desc">${desc}</p>` +
        `</div>` +
        `<button type="button" class="small primary" id="run-from-bundle-btn" data-project-codec="${esc(detection.processor.codecName)}">Convert to ${esc(detection.processor.codecName)} →</button>`,
    };
  }
  if (detection?.kind === "blocked") {
    return {
      hidden: false,
      blocked: true,
      html:
        `<div class="from-bundle-suggest-copy">` +
          `<p class="from-bundle-suggest-title">Keeping <code>fhir-generic</code></p>` +
          `<p class="from-bundle-suggest-desc">Cannot convert to a single-patient specialty codec: ${esc(detection.reason)}. Keeping <code>fhir-generic</code>, which preserves all Patient entries and references as-is.</p>` +
        `</div>`,
    };
  }
  return { hidden: true, blocked: false, html: "" };
}

export function renderFromBundleReceiptHtml(state: ComposerState): { hidden: boolean; html: string } {
  const dom = findDomainPreset(state.presetId);
  const pr = state.projectionResult;
  if (!pr || !dom || dom.codecName !== pr.codecName) {
    return { hidden: true, html: "" };
  }

  const unmappedCount = pr.clinicalUnmapped.length;
  const ignoredCount = pr.structuralIgnored.length;
  const statusPill =
    unmappedCount === 0
      ? `<span class="tag tag-zstd">✓ 0 clinical items unmapped</span>`
      : `<span class="tag tag-raw">! ${countFmt.format(unmappedCount)} clinical ${unmappedCount === 1 ? "item" : "items"} unmapped</span>`;
  const unmappedHtml =
    unmappedCount > 0
      ? `<ul class="from-bundle-unmapped-list">${pr.clinicalUnmapped
          .slice(0, 12)
          .map(
            (u) =>
              `<li><code>${esc(u.resourceType)}${u.path ? `.${esc(u.path)}` : ""}</code> — ${esc(u.reason)}${u.summary ? ` <span class="note">(${esc(u.summary)})</span>` : ""}</li>`,
          )
          .join("")}${unmappedCount > 12 ? `<li class="note">…and ${countFmt.format(unmappedCount - 12)} more unmapped items.</li>` : ""}</ul>`
      : "";
  const ignoredHtml =
    ignoredCount > 0
      ? `<details class="from-bundle-ignored"><summary>${countFmt.format(ignoredCount)} structural FHIR ${ignoredCount === 1 ? "item" : "items"} skipped (generated narratives, server metadata, derived summaries)</summary><ul>${pr.structuralIgnored
          .slice(0, 15)
          .map((ig) => `<li><code>${esc(ig.resourceType)}${ig.path ? `.${esc(ig.path)}` : ""}</code> — ${esc(ig.reason)}</li>`)
          .join("")}${ignoredCount > 15 ? `<li class="note">…and ${countFmt.format(ignoredCount - 15)} more structural items.</li>` : ""}</ul></details>`
      : "";
  const backBtn = state.projectedFromFhirJson
    ? `<button type="button" class="small" id="back-to-fhir-btn">Back to custom FHIR JSON</button>`
    : "";

  return {
    hidden: false,
    html:
      `<div class="from-bundle-receipt-head">` +
        `<div><strong>Converted for <code>${esc(pr.codecName)}</code></strong> <span class="note">(${countFmt.format(pr.mappedEntries)}/${countFmt.format(pr.sourceEntries)} entries mapped)</span></div>` +
        backBtn +
      `</div>` +
      `<div class="from-bundle-receipt-badges">${statusPill}</div>` +
      unmappedHtml +
      ignoredHtml,
  };
}

export function renderResetPresetNoteHtml(state: ComposerState): { noteHtml: string; btnText: string } {
  const dom = findDomainPreset(state.presetId);
  if (dom) {
    return {
      noteHtml: state.loadedExternalSample
        ? `Loaded <code>${esc(state.loadedExternalSample.sample)}</code> from Viewer — encoding live with <code>${esc(dom.codecName)}</code>.`
        : `Edited locally — encoding live with <code>${esc(dom.codecName)}</code>.`,
      btnText: state.loadedExternalSample ? `Switch to ${dom.sampleName} sample` : "Reset to sample",
    };
  }
  return {
    noteHtml: `Edited locally — encoding live with <code>fhir-generic</code>.`,
    btnText: "Reset to sample",
  };
}

export function renderPrepareMetricsHtml(state: ComposerState): string {
  const out = state.output;
  if (!out || state.jsonError) return "";
  const st = out.prepareStats;
  const pills: string[] = [];
  if (out.preparedJsonBytes > 0) {
    pills.push(`<span class="metric-pill">Prepared JSON <strong>${countFmt.format(out.preparedJsonBytes)} B</strong></span>`);
  }
  pills.push(`<span class="metric-pill">Rewritten refs <strong>${countFmt.format(st.rewrittenRefs)}</strong></span>`);
  pills.push(`<span class="metric-pill">Stripped IDs <strong>${countFmt.format(st.strippedIds)}</strong></span>`);
  const savedClass = st.savedBytes > 0 ? " is-saved" : "";
  pills.push(
    `<span class="metric-pill${savedClass}">Rewrite saved <strong>${st.savedBytes > 0 ? `${countFmt.format(st.savedBytes)} B` : "0 B"}</strong></span>`,
  );
  return pills.join("");
}

export function renderShlCompareHtml(state: ComposerState): { hidden: boolean; html: string } {
  const out = state.output;
  const linkMode = effectiveLinkMode(state);
  if (linkMode === "off" || !out) return { hidden: true, html: "" };

  const target = findShlTarget(state.shlTargetId);
  const qrLabel = out.qrL !== null ? `Version ${out.qrL}-L QR` : `>Version 40 link`;
  const offlineTitle =
    linkMode === "link-only"
      ? `No inline health data + ${countFmt.format(out.shlinkBytes)} B link`
      : `${out.offlineSummary} + ${countFmt.format(out.shlinkBytes)} B link`;
  const offlineMeta =
    linkMode === "link-only"
      ? `${countFmt.format(out.cardBytes.length)} B total · ${qrLabel}`
      : `${countFmt.format(out.payloadBytes)} B inline payload + ${countFmt.format(out.shlinkBytes)} B link · ${countFmt.format(out.cardBytes.length)} B total (${qrLabel})${out.origFhirBytes > 0 ? ` · expands offline to ${fmtBytes(out.origFhirBytes)} FHIR (${countFmt.format(out.entries)} ${out.entries === 1 ? "entry" : "entries"})` : ""}`;

  const targetDisplayLabel = state.shlLabel.trim() || target.title;
  const onlineBindNote = state.bindLocalShl
    ? `1-tap online fetch cryptographically bound to this card`
    : `Static demo link (not bound to this custom card)`;

  return {
    hidden: false,
    html:
      `<div class="shl-compare-col is-offline">` +
        `<span class="shl-compare-k">Offline QR carries</span>` +
        `<strong class="shl-compare-v">${esc(offlineTitle)}</strong>` +
        `<span class="shl-compare-d">${esc(offlineMeta)}</span>` +
      `</div>` +
      `<div class="shl-compare-col is-online">` +
        `<span class="shl-compare-k">Linked record adds online</span>` +
        `<strong class="shl-compare-v">${esc(targetDisplayLabel)}</strong>` +
        `<span class="shl-compare-d">${countFmt.format(target.targetEntries)} FHIR entries · ${fmtBytes(target.targetFhirBytes)} FHIR — ${onlineBindNote}</span>` +
      `</div>`,
  };
}

export function renderShlStatusHtml(state: ComposerState): { statusHtml: string; wireNoteText: string } {
  const out = state.output;
  const linkMode = effectiveLinkMode(state);
  if (linkMode === "off" || !out?.linkedRecord) {
    return { statusHtml: "", wireNoteText: "" };
  }
  const lr = out.linkedRecord;
  if (lr.mode === "bound-local") {
    const chipText = lr.publishedLocal
      ? "Signed & bound to this card · saved in this browser for Viewer testing"
      : "Signed & bound to this card (browser storage unavailable — Viewer won't find this local demo record)";
    const sizeBit = lr.remoteCardBytes !== null ? ` · ${countFmt.format(lr.remoteCardBytes)} B signed ${lr.remoteCodecName}` : "";
    return {
      statusHtml: `<span class="shl-status-chip${lr.publishedLocal ? "" : " is-static"}">${esc(chipText)}</span>`,
      wireNoteText: `Linked record overhead: ${countFmt.format(out.shlinkBytes)} B · Encrypted (AES-256)${sizeBit}`,
    };
  }
  return {
    statusHtml: `<span class="shl-status-chip is-static">Static demo link (bound to its own sample card, not this card)</span>`,
    wireNoteText: `Linked record overhead: ${countFmt.format(out.shlinkBytes)} B · Encrypted (AES-256)`,
  };
}

export function renderBucketSectionHtml(
  state: ComposerState,
): { actionsHtml: string; summaryText: string; contentHtml: string } | null {
  const b = state.output?.bucket;
  if (state.authType !== "hash-listed" || !b) return null;

  const statusText = state.hashListRevoked
    ? b.publishedLocal
      ? "Revoked · saved in this browser for Viewer testing"
      : "Revoked hash list signed (browser storage unavailable)"
    : b.publishedLocal
      ? "Signed hash list · saved in this browser for Viewer testing"
      : `Signed hash list ready (${b.prefix}.json)`;

  return {
    actionsHtml:
      `<span class="bucket-status-chip${state.hashListRevoked ? " is-revoked" : ""}">${esc(statusText)}</span>` +
      `<button type="button" class="small" id="download-bucket-btn">Download ${esc(b.prefix)}.json</button>` +
      `<button type="button" class="small" id="new-salt-btn">Rotate salt</button>`,
    summaryText: `Inspect signed hash-list file: ${b.prefix}.json (${countFmt.format(b.bucketJson.length)} B)`,
    contentHtml:
      `<p class="note" style="margin:0 0 0.4rem;">Hash-list payload (<code>${b.payload.hashes.length}</code> active${b.payload.revoked?.length ? `, <code>${b.payload.revoked.length}</code> revoked` : ""}, key <code>${esc(DEMO_ISSUER_KID.slice(0, 14))}…</code>):</p>` +
      `<pre class="bucket-pre"><code>${esc(JSON.stringify(b.payload, null, 2))}</code></pre>` +
      `<p class="note" style="margin:0.5rem 0 0.4rem;">Signed hash-list file (<code>.well-known/shc2-hashes/${esc(b.prefix)}.json</code>):</p>` +
      `<pre class="bucket-pre"><code>${esc(b.bucketJson)}</code></pre>`,
  };
}

export function renderPqBudgetHtml(state: ComposerState, qrPrefix: string): string {
  const out = state.output;
  if (!out) return "";
  const { hashListBytes, signedEs384Bytes, signedBytes } = computeWrapperOverheads();
  const innerLen = out.innerBody.length;

  const fmtBudget = (totalBytes: number): string => {
    const v = qrVersionForBytes(totalBytes, { prefix: qrPrefix, ecLevel: "L" });
    return v !== null
      ? `${countFmt.format(totalBytes)} B · Version ${v}-L`
      : `${countFmt.format(totalBytes)} B · Link / NFC only`;
  };

  const rows = [
    { key: "unsigned", name: "Unsigned card", val: fmtBudget(innerLen + 2) },
    { key: "hash-listed", name: `Hash-listed (+${hashListBytes} B)`, val: fmtBudget(innerLen + hashListBytes + 2) },
    { key: "signed-es384", name: `Signed QR · ES384 (+${signedEs384Bytes} B)`, val: fmtBudget(innerLen + signedEs384Bytes + 2) },
    { key: "signed", name: `Signed · ML-DSA-65 (+${countFmt.format(signedBytes)} B)`, val: fmtBudget(innerLen + signedBytes + 2) },
  ];
  return (
    `<p class="pq-budget-title">Size by signing option (${countFmt.format(innerLen)} B card body)</p>` +
    `<div class="pq-budget-grid">${rows
      .map(
        (r) =>
          `<div class="pq-row${r.key === state.authType ? " is-current" : ""}"><span class="pq-row-name">${esc(r.name)}</span><span class="pq-row-val">${esc(r.val)}</span></div>`,
      )
      .join("")}</div>`
  );
}

export function renderPreviewPanelHtml(state: ComposerState): string {
  const out = state.output;

  if (!out) {
    if (state.codecBusy) {
      return `<div class="preview-head"><h2>Live Card &amp; QR Output</h2><span class="sign-badge is-busy" role="status">${esc(state.codecBusy)}</span></div><p class="note">Loading and verifying the WebAssembly codec…</p>`;
    }
    return `<div class="preview-head"><h2>Live Card &amp; QR Output</h2></div><p class="note">Fix the JSON or codec error on the left to preview the card.</p>`;
  }

  // Signing / codec status badge
  let badgeClass = "";
  let badgeText = "Unsigned";
  const hasBoundLink = out.linkedRecord?.mode === "bound-local";
  if (state.codecBusy) {
    badgeClass = " is-busy";
    badgeText = state.codecBusy;
  } else if (state.signingBusy) {
    badgeClass = " is-busy";
    badgeText =
      state.authType === "signed-es384" && !hasBoundLink
        ? "Signing with ES384…"
        : "Signing with ML-DSA-65…";
  } else if (state.authType === "hash-listed") {
    badgeClass = state.hashListRevoked ? " is-revoked" : " is-signed";
    const msPart = out.signMs !== null ? ` (${out.signMs} ms)` : "";
    badgeText = state.hashListRevoked
      ? `Revoked · Hash list${msPart}`
      : hasBoundLink
        ? `Signed · Hash list + link${msPart}`
        : `Signed · Hash list${msPart}`;
  } else if (state.authType === "signed-es384") {
    badgeClass = " is-signed";
    const msPart = out.signMs !== null ? ` (${out.signMs} ms)` : "";
    badgeText = hasBoundLink
      ? `Signed · ES384 + link${msPart}`
      : `Signed · ES384${msPart}`;
  } else if (state.authType === "signed") {
    badgeClass = " is-signed";
    const msPart = out.signMs !== null ? ` (${out.signMs} ms)` : "";
    badgeText = hasBoundLink
      ? `Signed · ML-DSA-65 + link${msPart}`
      : `Signed · ML-DSA-65${msPart}`;
  } else if (hasBoundLink) {
    badgeClass = " is-signed";
    const msPart = out.linkedRecord?.signMs != null ? ` (${out.linkedRecord.signMs} ms)` : "";
    badgeText = `Unsigned · Link signed${msPart}`;
  }

  // QR or >Version 40 Link Text Box
  const linkOnlyBadge =
    state.authType === "signed"
      ? "Signed · ML-DSA-65 (3,309 B signature)"
      : state.authType === "signed-es384"
        ? "Signed · ES384 (96 B signature)"
        : "Exceeds QR limit";
  const linkOnlyAlgNote =
    state.authType === "signed-es384"
      ? "the Viewer verifies <code>ES384</code> offline before decoding the card."
      : state.authType === "signed"
        ? "the Viewer verifies <code>ML-DSA-65</code> offline before decoding the card."
        : state.authType === "hash-listed"
          ? "the Viewer checks the issuer's signed hash list before decoding the card."
          : "the Viewer decodes it locally in your browser.";
  const qrHtml = out.qr
    ? `<div class="qr-stage">
        <div class="qr" role="img" aria-label="QR code Version ${out.qr.version}-L holding ${countFmt.format(out.cardBytes.length)} bytes">${qrToSvg(out.qr, { border: 4 }).replace("<svg ", '<svg aria-hidden="true" ')}</div>
        <p class="qr-caption">Version ${out.qr.version}-L · ${out.qr.size}×${out.qr.size} modules · ${countFmt.format(out.digits.length)} digits</p>
      </div>`
    : `<div class="qr-stage">
        <div class="qr-link-only">
          <span class="qr-link-only-badge">${linkOnlyBadge}</span>
          <h3>Too large for a QR code — share as a link</h3>
          <p>This card is <strong>${countFmt.format(out.cardBytes.length)} bytes</strong> (${countFmt.format(out.linkText.length)} link chars), above the ~2,910-byte Version 40-L QR limit. Share it as a link, via NFC, or in a message — ${linkOnlyAlgNote}</p>
        </div>
      </div>`;

  // KPI Tiles
  const qrVal = out.qrL !== null ? `Version ${out.qrL}-L` : "Link only";
  const qrSub =
    out.qrL !== null
      ? out.qrM !== null
        ? `Version ${out.qrM}-M · fits QR`
        : `>Version 40 at EC-M`
      : `${countFmt.format(out.linkText.length)} link chars`;

  let ratioVal = "Link only";
  let ratioSub = "No inline health data";
  if (out.origFhirBytes > 0) {
    const ratio = out.origFhirBytes / out.cardBytes.length;
    ratioVal = ratio >= 10 ? `${ratio.toFixed(0)}×` : `${ratio.toFixed(1)}×`;
    ratioSub = `vs ${fmtBytes(out.origFhirBytes)} FHIR`;
  }

  // Stacked Horizontal Byte Breakdown Bar
  const total = out.cardBytes.length;
  const segments = [
    { key: "auth", cls: "seg-auth", label: "Signature / Trust", bytes: out.authBytes },
    { key: "codec", cls: "seg-codec", label: "Codec Ref", bytes: out.codecRefBytes },
    { key: "shlink", cls: "seg-shlink", label: "Linked Record", bytes: out.shlinkBytes },
    { key: "payload", cls: "seg-payload", label: "Card Payload", bytes: out.payloadBytes },
    { key: "check", cls: "seg-check", label: "2 B Check", bytes: out.checkBytes },
  ].filter((s) => s.bytes > 0);

  const barHtml = segments
    .map((s) => {
      const pct = Math.max(0.5, (s.bytes / total) * 100);
      return `<span class="stacked-seg ${s.cls}" style="width:${pct.toFixed(2)}%" title="${esc(s.label)}: ${countFmt.format(s.bytes)} B (${((s.bytes / total) * 100).toFixed(1)}%)"></span>`;
    })
    .join("");

  const legendHtml = segments
    .map(
      (s) =>
        `<li><span class="legend-swatch ${s.cls}" aria-hidden="true"></span><span>${esc(s.label)} <code>${countFmt.format(s.bytes)} B</code></span></li>`,
    )
    .join("");

  return `<div class="preview-head">
  <h2>Live Card &amp; QR Output</h2>
  <span class="sign-badge${badgeClass}" role="status">${esc(badgeText)}</span>
</div>
${qrHtml}
<div class="preview-kpis">
  <div class="kpi-tile">
    <span class="k">Total Card</span>
    <span class="v">${countFmt.format(out.cardBytes.length)}&nbsp;B</span>
    <span class="d">${out.isLinkOnly ? "Shareable link" : `${countFmt.format(out.digits.length)} QR digits`}</span>
  </div>
  <div class="kpi-tile">
    <span class="k">QR Version</span>
    <span class="v">${esc(qrVal)}</span>
    <span class="d">${esc(qrSub)}</span>
  </div>
  <div class="kpi-tile">
    <span class="k">Ratio</span>
    <span class="v">${esc(ratioVal)}</span>
    <span class="d">${esc(ratioSub)}</span>
  </div>
</div>

<div class="breakdown-wrap">
  <p class="breakdown-title">Card Byte Breakdown (${countFmt.format(total)} B total)</p>
  <div class="stacked-bar" role="img" aria-label="${esc(segments.map((s) => `${s.label} ${s.bytes} bytes`).join(", "))}">${barHtml}</div>
  <ul class="breakdown-legend">${legendHtml}</ul>
</div>

<div class="preview-actions">
  <a class="button primary" id="open-viewer-btn" href="${esc(out.viewerHref)}">Open in Viewer →</a>
  <div class="preview-secondary-actions">
    <button type="button" class="small" id="copy-link-btn">Copy shareable link</button>
    <button type="button" class="small" id="copy-digits-btn"${out.isLinkOnly ? " disabled" : ""}>Copy QR payload</button>
  </div>
  <p class="copy-feedback" id="copy-feedback" role="status" aria-live="polite"></p>
</div>`;
}
