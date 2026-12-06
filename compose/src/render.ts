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
import { BIND_TO_CARD, ENVELOPE_HASH_LISTED, ENVELOPE_SIGNED } from "../../src/card.ts";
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
  return v !== null ? `V${v}-L` : ">V40";
}

/* ---------- Static Shell & Select Options ---------- */

export function renderPresetOptionsHtml(selectedPresetId: string): string {
  const genericOpts = GENERIC_PRESETS.map(
    (p) =>
      `<option value="${esc(p.id)}"${selectedPresetId === p.id ? " selected" : ""}>${esc(p.name)} — ${esc(p.title)}</option>`,
  ).join("");
  const customOpt = `<option value="${CUSTOM_ID}"${selectedPresetId === CUSTOM_ID ? " selected" : ""}>Custom FHIR R4–R6 JSON (paste any Bundle)</option>`;

  const hashAddressedOpts = DOMAIN_PRESETS.map(
    (d) =>
      `<option value="${esc(d.id)}"${selectedPresetId === d.id ? " selected" : ""}>${esc(d.codecName)}/${esc(d.sampleName)} — ${esc(d.title)}</option>`,
  ).join("");

  return (
    `<optgroup label="Baseline codec (fhir-generic — R4–R6)">${genericOpts}${customOpt}</optgroup>` +
    `<optgroup label="Hash-addressed codecs">${hashAddressedOpts}</optgroup>`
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
  const hashTagHex = fmtHexByte(ENVELOPE_HASH_LISTED);
  const signedTagHex = fmtHexByte(ENVELOPE_SIGNED);
  const bindTagHex = fmtHexByte(BIND_TO_CARD);

  return `<div class="pagehead">
  <h1 tabindex="-1">Card Composer</h1>
  <p class="lede">Zero-server interactive SMART Health Cards Lab composer. Pick any of the 15 codecs (<code>fhir-generic</code> or all ${DOMAIN_CODEC_COUNT} hash-addressed domain codecs)—or paste your own FHIR R4–R6 Bundle—edit JSON live in your browser, fit over-budget cards to a target QR version with <code>fitToBudget</code>, attach an embedded SMART Health Link to a card-bound full record, and sign with FIPS 204 <code>ML-DSA-65</code> or transitional <code>ES384</code>.</p>
</div>

<div class="compose-grid">
  <div class="compose-controls">
    <!-- Card 1: Payload & Codec -->
    <section class="control-card" aria-labelledby="step1-h">
      <div class="control-card-head">
        <h2 id="step1-h"><span class="step-num">1</span>Payload &amp; Codec</h2>
        <span id="compression-tag"></span>
      </div>
      <div id="handoff-banner" class="handoff-banner" hidden></div>
      <label class="field-label" for="preset-select">Preset or custom FHIR Bundle</label>
      <select id="preset-select">${renderPresetOptionsHtml(state.presetId)}</select>
      <p class="preset-desc" id="preset-desc"></p>
      <p class="preset-help-note">Includes the registered baseline <code>fhir-generic</code> codec and all ${DOMAIN_CODEC_COUNT} hash-addressed domain codecs (15 codecs total, including <code>cycle-log</code>) — all supporting live in-browser encoding and embedded links.</p>

      <div id="from-bundle-suggest" class="from-bundle-suggest" hidden></div>
      <div id="from-bundle-receipt" class="from-bundle-receipt" hidden></div>

      <div id="generic-only-controls">
        <label class="check-row" id="rewrite-toggle-wrap">
          <input type="checkbox" id="rewrite-toggle" checked>
          <span class="check-row-text">
            <strong>Rewrite internal URLs &amp; IDs to <code>resource:#</code> (default ON)</strong>
            <small>Unchecking sets <code>preserveIds: true</code> to keep original <code>fullUrl</code>, <code>resource.id</code>, and references.</small>
          </span>
        </label>
        <div class="metrics-pills" id="prepare-metrics"></div>
      </div>

      <div id="editor-controls">
        <div class="codec-busy-note" id="codec-busy-note" role="status" hidden></div>
        <div class="mode-strip" id="reset-preset-wrap" hidden>
          <span class="note" id="reset-preset-note">Edited locally — encoding live in browser via <code>fhir-generic.wasm</code> (<code>shc_encode</code>).</span>
          <button type="button" class="small" id="reset-preset-btn">Reset to preset</button>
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

    <!-- Card 1b: QR Budget (fitToBudget) -->
    <section class="control-card budget-panel" id="budget-panel" aria-labelledby="budget-h"></section>

    <!-- Card 2: Embedded Link -->
    <section class="control-card" aria-labelledby="step2-h">
      <div class="control-card-head">
        <h2 id="step2-h"><span class="step-num">2</span>Embedded Link</h2>
        <span class="tag" id="shl-mode-tag">SMART Health Link</span>
      </div>
      <div id="shl-generic-wrap">
        <div class="seg-group" role="radiogroup" aria-label="Embedded link mode">
          <button type="button" class="seg-btn" data-link-mode="off">No link</button>
          <button type="button" class="seg-btn" data-link-mode="summary-with-link">Summary with link</button>
          <button type="button" class="seg-btn" data-link-mode="link-only">Link-only card</button>
        </div>
        <div class="shl-fields" id="shl-fields" hidden>
          <div>
            <label class="field-label" for="shl-target-select">Linked record target (<code>application/shc2</code>)</label>
            <select id="shl-target-select">${renderShlTargetOptionsHtml(state.shlTargetId)}</select>
          </div>
          <div>
            <label class="field-label" for="shl-label-input">Link label (plain-English clinical title, max 128 bytes)</label>
            <input type="text" id="shl-label-input" maxlength="128" placeholder="Full Historical Health Summary">
          </div>
          <div class="shl-compare" id="shl-compare" hidden></div>
          <label class="check-row shl-bind-row" id="bind-local-shl-wrap">
            <input type="checkbox" id="bind-local-shl-toggle" checked>
            <span class="check-row-text">
              <strong>Sign &amp; bind linked record to this card in browser (demo key)</strong>
              <small>Signs the linked <code>application/shc2</code> card with <code>bind_kind=${bindTagHex}</code> (<code>binds_sha256</code>) over this card's exact body, encrypts it with <code>AES-256-GCM</code>, and saves it locally so the Viewer verifies binding.</small>
            </span>
          </label>
          <div class="shl-status-row" id="shl-status-row"></div>
          <p class="shl-wire-note" id="shl-wire-note"></p>
        </div>
        <p class="note" id="shl-off-note" style="margin:0;">Works across all 15 codecs: attach an encrypted <code>AES-256-GCM</code> embedded link (carrying a signed <code>application/shc2</code> full record) alongside any offline card via live WASM <code>shc_encode</code> (<strong>Summary with link</strong>), or emit a compact link-only card with zero inline health data (<strong>Link-only card</strong>).</p>
      </div>
    </section>

    <!-- Card 3: Authentication Wrapper -->
    <section class="control-card" aria-labelledby="step3-h">
      <div class="control-card-head">
        <h2 id="step3-h"><span class="step-num">3</span>Authentication Wrapper</h2>
        <span class="tag">Live Browser ML-DSA-65 &amp; ES384</span>
      </div>

      <div class="auth-radios" role="radiogroup" aria-label="Card authentication type">
        <label class="auth-card" data-auth-card="unsigned">
          <input type="radio" name="auth-type" value="unsigned" checked>
          <span class="auth-card-body">
            <span class="auth-card-top">
              <span class="auth-card-title">Unsigned card</span>
              <span class="auth-card-cost">+0 B wrapper · 2 B check</span>
            </span>
            <p class="auth-card-desc">No issuer assertion. Carries the standard 2-byte SHA-256 truncation check.</p>
          </span>
        </label>

        <label class="auth-card" data-auth-card="hash-listed">
          <input type="radio" name="auth-type" value="hash-listed">
          <span class="auth-card-body">
            <span class="auth-card-top">
              <span class="auth-card-title">Hash-listed card</span>
              <span class="auth-card-cost">+${countFmt.format(hashListBytes)} B wrapper</span>
            </span>
            <p class="auth-card-desc">Authentication wrapper <code>0x80 0x00 ${hashTagHex}</code>: salted card hash published in a signed <code>.well-known/shc2-hashes/&lt;4-hex&gt;.json</code> list — fits in QR with instant revocation.</p>
          </span>
        </label>

        <label class="auth-card" data-auth-card="signed-es384">
          <input type="radio" name="auth-type" value="signed-es384">
          <span class="auth-card-body">
            <span class="auth-card-top">
              <span class="auth-card-title">Signed QR card (ES384 · transitional)</span>
              <span class="auth-card-cost">+${countFmt.format(signedEs384Bytes)} B wrapper · fits in QR</span>
            </span>
            <p class="auth-card-desc">Authentication wrapper <code>0x80 0x00 ${signedTagHex}</code> (<code>alg_id 4</code>): 96-byte ECDSA P-384 signature inside the QR card. Verifies offline today; classical transitional (not quantum-resistant).</p>
          </span>
        </label>

        <label class="auth-card" data-auth-card="signed">
          <input type="radio" name="auth-type" value="signed">
          <span class="auth-card-body">
            <span class="auth-card-top">
              <span class="auth-card-title">Signed card (ML-DSA-65 link text)</span>
              <span class="auth-card-cost">+${countFmt.format(signedBytes)} B wrapper</span>
            </span>
            <p class="auth-card-desc">Authentication wrapper <code>0x80 0x00 ${signedTagHex}</code> (<code>alg_id 1</code>): air-gapped 3,309-byte FIPS 204 <code>ML-DSA-65</code> post-quantum signature inside the card. Exceeds Version 40 QR — uses <code>shc2:/b/</code> link text and verifies offline before codec decode.</p>
          </span>
        </label>
      </div>

      <div id="signing-error" class="inline-error" role="alert" hidden></div>

      <div class="hash-list-box" id="hash-list-box" hidden>
        <label class="check-row revoke-row" id="revoke-row">
          <input type="checkbox" id="revoke-toggle">
          <span class="check-row-text">
            <strong>Revoke this card on the hash list</strong>
            <small>Moves the salted hash from <code>hashes[]</code> → <code>revoked[]</code> and re-signs the list <strong>without changing a single byte of the QR code</strong>.</small>
          </span>
        </label>
        <div class="bucket-actions" id="bucket-actions"></div>
        <details id="bucket-details">
          <summary id="bucket-summary">Inspect signed static CDN list file</summary>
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
      ? "No local demo data stored in this browser (2 h TTL · max 8 per kind)."
      : `Local browser demo data: ${counts.total} ${counts.total === 1 ? "entry" : "entries"} (${counts.buckets} hash ${counts.buckets === 1 ? "list" : "lists"}, ${counts.shls} linked ${counts.shls === 1 ? "record" : "records"} · 2 h TTL).`;
  const feedback = clearMessage ? ` ${clearMessage}` : "";
  return (
    `<span class="demo-storage-meta">${esc(detail + feedback)}</span>` +
    `<button type="button" class="small" id="clear-demo-storage-btn"${counts.total === 0 ? " disabled" : ""}>Clear local demo data (${counts.total})</button>`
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
          `<h2 id="budget-h" class="budget-inline-h"><span class="step-num">1b</span>QR Budget (<code>fitToBudget</code>)</h2>` +
          `<p class="budget-note-text">Link-only cards carry zero inline health data — no QR budget thinning needed.</p>` +
        `</div>`,
    };
  }

  if (!steps || steps.length === 0) {
    const qrBit = out?.qrL != null ? ` (currently ${countFmt.format(out.cardBytes.length)} B · V${out.qrL}-L)` : "";
    return {
      compact: true,
      html:
        `<div class="budget-note-only">` +
          `<h2 id="budget-h" class="budget-inline-h"><span class="step-num">1b</span>QR Budget (<code>fitToBudget</code>)</h2>` +
          `<p class="budget-note-text"><code>${esc(codecName)}</code> already fits in a compact QR${esc(qrBit)} and defines no lossy thinning steps.</p>` +
        `</div>`,
    };
  }

  const analysis = state.budgetResult;

  // Header status tag (reconciled with actual encoded QR version when a link is attached)
  const hasRealShlink = linkMode === "summary-with-link" && Boolean(out && out.shlinkBytes > 0);
  const displayActiveQr = hasRealShlink && out ? out.qrL : analysis?.active.qrVersion ?? null;
  let tagHtml = `<span class="tag">${steps.length} ${steps.length === 1 ? "step" : "steps"}</span>`;
  if (state.budgetBusy) {
    tagHtml = `<span class="tag tag-raw">Evaluating…</span>`;
  } else if (analysis) {
    if (analysis.appliedSteps.length > 0 && analysis.active.fits) {
      tagHtml = `<span class="tag tag-zstd">Thinned → ${esc(fmtQrVer(displayActiveQr))}</span>`;
    } else if (analysis.appliedSteps.length > 0 && !analysis.active.fits) {
      tagHtml = `<span class="tag tag-raw">Best ${esc(fmtQrVer(displayActiveQr))}</span>`;
    } else if (analysis.targetQrVersion !== null && analysis.active.fits) {
      tagHtml = `<span class="tag tag-zstd">Fits V${analysis.targetQrVersion}-L</span>`;
    } else if (analysis.targetQrVersion !== null && !analysis.active.fits) {
      tagHtml = `<span class="tag tag-raw">Exceeds V${analysis.targetQrVersion}-L</span>`;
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
      ? ` · +${countFmt.format(analysis.reserveShlinkBytes)} B reserved for shlink`
      : "";

  if (state.budgetBusy) {
    summaryClass += " is-busy";
    summaryHtml = `<p class="budget-summary-line">Running <code>fitToBudget</code> for <code>${esc(codecName)}</code>…</p>`;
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
        `<p class="budget-summary-line">Already fits <strong>V${analysis.targetQrVersion}-L</strong> (${esc(activeLabel)}${esc(shlinkReserveNote)}) — no thinning needed.</p>` +
        footerHtml;
    } else if (analysis.appliedSteps.length > 0 && (analysis.targetQrVersion === null || analysis.active.fits)) {
      summaryClass += " is-thinned";
      const savedBit =
        analysis.savedBytes > 0
          ? ` · Saved <strong>${countFmt.format(analysis.savedBytes)} B</strong>`
          : "";
      summaryHtml =
        `<p class="budget-summary-line">Thinned <strong>${esc(origLabel)}</strong> → <strong>${esc(activeLabel)}</strong>${savedBit} (${esc(stepCountLabel + modeNote + shlinkReserveNote)})</p>` +
        footerHtml;
    } else if (analysis.targetQrVersion !== null && !analysis.active.fits) {
      summaryClass += " is-exceeds";
      const headline =
        analysis.appliedSteps.length > 0
          ? `Best achieved <strong>${esc(activeLabel)}</strong> after ${esc(stepCountLabel)} (down from ${esc(origLabel)}${esc(shlinkReserveNote)}) — still exceeds <strong>V${analysis.targetQrVersion}-L</strong>.`
          : `Still exceeds <strong>V${analysis.targetQrVersion}-L</strong> (${esc(origLabel)}${esc(shlinkReserveNote)}) — no thinning step reduced this record further.`;
      summaryHtml =
        `<p class="budget-summary-line">${headline}</p>` +
        footerHtml +
        `<div class="budget-exceeds-advice">` +
          `<span>Recommend pairing with an <strong>Embedded SMART Health Link</strong> (<em>Summary with link</em> or <em>Link-only card</em>) or selecting a larger QR target.</span>` +
          `<button type="button" class="small" id="budget-link-only-btn">Use Link-only card</button>` +
        `</div>`;
    } else {
      summaryHtml =
        `<p class="budget-summary-line">Full record: <strong>${esc(origLabel)}</strong> — toggle any step below or pick a QR target above.</p>` +
        footerHtml;
    }
  } else if (out) {
    const curLabel = `${countFmt.format(out.cardBytes.length)} B · ${fmtQrVer(out.qrL)}`;
    if (out.qrL === null || out.qrL > 25) {
      summaryClass += " is-hint";
      summaryHtml = `<p class="budget-summary-line">Full record: <strong>${esc(curLabel)}</strong> (exceeds V25-L screen-scan target) — click <strong>V25-L</strong> above to run <code>fitToBudget</code> live, or toggle individual steps below.</p>`;
    } else {
      summaryHtml = `<p class="budget-summary-line">Full record: <strong>${esc(curLabel)}</strong> — pick a QR target above or toggle individual thinning steps below to test live.</p>`;
    }
  } else {
    summaryHtml = `<p class="budget-summary-line">Pick a QR target above or toggle individual thinning steps below to evaluate <code>fitToBudget</code> live.</p>`;
  }

  // Automatic shlink recommendation CTA when clinical data was subsetted and linkMode === "off"
  const shlinkCtaHtml =
    analysis?.shlinkRecommended && linkMode === "off"
      ? `<div class="budget-shlink-cta" role="region" aria-label="Recommended SMART Health Link">` +
          `<p class="budget-shlink-cta-text">Clinical data was subsetted to fit this QR target. Attach the full record via an embedded SMART Health Link so receivers can fetch the complete data in 1 tap.</p>` +
          `<button type="button" class="small primary" id="budget-attach-shlink-btn">Attach full record via SMART Health Link →</button>` +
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
        `<h2 id="budget-h"><span class="step-num">1b</span>QR Budget (<code>fitToBudget</code>)</h2>` +
        tagHtml +
      `</div>` +
      `<div class="budget-targets" role="radiogroup" aria-label="Target QR version">${targetsHtml}</div>` +
      (state.budgetError ? `<div class="inline-error" role="alert">${esc(state.budgetError)}</div>` : "") +
      `<div class="${summaryClass}">${summaryHtml}</div>` +
      shlinkCtaHtml +
      `<details class="budget-steps-details" id="budget-steps-details"${state.budgetStepsOpen ? " open" : ""}>` +
        `<summary>Thinning steps for <code>${esc(codecName)}</code> (${steps.length} ${steps.length === 1 ? "step" : "steps"}${esc(appliedBadgeText)})</summary>` +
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
    return `<span class="tag tag-zstd">fhir-generic · Link-only card</span>`;
  }
  if (dom) {
    const liveBit =
      out?.compressionLabel === "domain-wasm"
        ? ` · Live WASM${out.wasmEncodeMs != null ? ` (${out.wasmEncodeMs} ms)` : ""}`
        : "";
    return `<span class="tag tag-domain">${esc(dom.codecLabel + liveBit)}</span>`;
  }
  const msBit =
    out?.compressionLabel === "zstd-wasm" && out.wasmEncodeMs != null ? ` (${out.wasmEncodeMs} ms)` : "";
  return `<span class="tag tag-zstd">fhir-generic · Live WASM Zstd-19 + 112K Dict${esc(msBit)}</span>`;
}

export function renderPresetDescriptionText(state: ComposerState): string {
  const gen = findGenericPreset(state.presetId);
  const dom = findDomainPreset(state.presetId);
  const out = state.output;
  const linkMode = effectiveLinkMode(state);

  if (dom) {
    return state.jsonDirty || linkMode === "summary-with-link"
      ? `Live in-browser ${dom.codecName}.wasm shc_encode (${fmtBytes(out?.origFhirBytes ?? dom.fhirBytes)} FHIR Bundle).`
      : `${dom.subtitle} (${fmtBytes(dom.fhirBytes)} FHIR Bundle · ${countFmt.format(dom.entries)} entries).`;
  }
  if (gen) return gen.subtitle;
  return "Paste or edit any FHIR R4, R4B, R5, or R6 Bundle JSON below. Deep resource:# rewriting and live Zstd-19 + 112 KiB FHIR dictionary encoding run locally via fhir-generic.wasm (shc_encode).";
}

export function renderFromBundleSuggestHtml(
  detection: FromBundleDetection,
): { hidden: boolean; blocked: boolean; html: string } {
  if (detection?.kind === "match") {
    return {
      hidden: false,
      blocked: false,
      html:
        `<div class="from-bundle-suggest-copy">` +
          `<p class="from-bundle-suggest-title">Detected <strong>${esc(detection.processor.igLabel)}</strong> — project to <code>${esc(detection.processor.codecName)}</code>?</p>` +
          `<p class="from-bundle-suggest-desc">Runs <code>codecs/${esc(detection.processor.codecName)}/from-bundle.ts</code> locally to build a compact domain model and explicitly report any unmapped clinical items.</p>` +
        `</div>` +
        `<button type="button" class="small primary" id="run-from-bundle-btn" data-project-codec="${esc(detection.processor.codecName)}">Project to ${esc(detection.processor.codecName)} →</button>`,
    };
  }
  if (detection?.kind === "blocked") {
    return {
      hidden: false,
      blocked: true,
      html:
        `<div class="from-bundle-suggest-copy">` +
          `<p class="from-bundle-suggest-title">Domain projection blocked — keeping <code>fhir-generic</code></p>` +
          `<p class="from-bundle-suggest-desc">Domain projection blocked: ${esc(detection.reason)}. Keeping <code>fhir-generic</code>, which preserves all Patient entries and subject references verbatim.</p>` +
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
      ? `<details class="from-bundle-ignored"><summary>${countFmt.format(ignoredCount)} structural FHIR ${ignoredCount === 1 ? "item" : "items"} ignored (generated narratives, server meta, re-derived summaries)</summary><ul>${pr.structuralIgnored
          .slice(0, 15)
          .map((ig) => `<li><code>${esc(ig.resourceType)}${ig.path ? `.${esc(ig.path)}` : ""}</code> — ${esc(ig.reason)}</li>`)
          .join("")}${ignoredCount > 15 ? `<li class="note">…and ${countFmt.format(ignoredCount - 15)} more structural items.</li>` : ""}</ul></details>`
      : "";
  const backBtn = state.projectedFromFhirJson
    ? `<button type="button" class="small" id="back-to-fhir-btn">Back to Custom FHIR JSON</button>`
    : "";

  return {
    hidden: false,
    html:
      `<div class="from-bundle-receipt-head">` +
        `<div><strong>Projected via <code>${esc(pr.codecName)}/from-bundle.ts</code></strong> <span class="note">(${countFmt.format(pr.mappedEntries)}/${countFmt.format(pr.sourceEntries)} entries mapped)</span></div>` +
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
        ? `Loaded <code>${esc(state.loadedExternalSample.sample)}</code> from Viewer — encoding live in browser via <code>${esc(dom.codecName)}.wasm</code> (<code>shc_encode</code>).`
        : `Edited locally — encoding live in browser via <code>${esc(dom.codecName)}.wasm</code> (<code>shc_encode</code>).`,
      btnText: state.loadedExternalSample ? `Switch to ${dom.sampleName} preset` : "Reset to preset",
    };
  }
  return {
    noteHtml: `Edited locally — encoding live in browser via <code>fhir-generic.wasm</code> (<code>shc_encode</code> · Zstd-19 + 112K dict).`,
    btnText: "Reset to preset",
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
  const qrLabel = out.qrL !== null ? `Version ${out.qrL}-L QR` : `>V40 link text`;
  const offlineTitle =
    linkMode === "link-only"
      ? `Zero inline health data + ${countFmt.format(out.shlinkBytes)} B link`
      : `${out.offlineSummary} + ${countFmt.format(out.shlinkBytes)} B link`;
  const offlineMeta =
    linkMode === "link-only"
      ? `${countFmt.format(out.cardBytes.length)} B total · ${qrLabel}`
      : `${countFmt.format(out.payloadBytes)} B inline payload + ${countFmt.format(out.shlinkBytes)} B link · ${countFmt.format(out.cardBytes.length)} B total (${qrLabel})${out.origFhirBytes > 0 ? ` · expands offline to ${fmtBytes(out.origFhirBytes)} FHIR (${countFmt.format(out.entries)} ${out.entries === 1 ? "entry" : "entries"})` : ""}`;

  const targetDisplayLabel = state.shlLabel.trim() || target.title;
  const onlineBindNote = state.bindLocalShl
    ? `1-tap online fetch bound to this QR via <code>binds_sha256</code>`
    : `Static pre-signed demo link (not bound to this custom QR)`;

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
      ? `Signed & bound to this card · stored locally (shc2-demo-shl:${lr.slug})`
      : `Signed & bound to this card (localStorage unavailable — open Viewer won't find ${lr.slug})`;
    const sizeBit = lr.remoteCardBytes !== null ? ` · ${countFmt.format(lr.remoteCardBytes)} B signed ${lr.remoteCodecName}` : "";
    return {
      statusHtml: `<span class="shl-status-chip${lr.publishedLocal ? "" : " is-static"}">${esc(chipText)}</span>`,
      wireNoteText: `Packed embedded link: ${countFmt.format(out.shlinkBytes)} B · AES-256-GCM · flag "${lr.flag}"${sizeBit} · ${lr.url.replace(/^https:\/\//, "")}`,
    };
  }
  return {
    statusHtml: `<span class="shl-status-chip is-static">Static demo link (bound to its own demo card, not this composed card)</span>`,
    wireNoteText: `Packed embedded link: ${countFmt.format(out.shlinkBytes)} B · AES-256-GCM · flag "${lr.flag}" · ${lr.url.replace(/^https:\/\//, "")}`,
  };
}

export function renderBucketSectionHtml(
  state: ComposerState,
): { actionsHtml: string; summaryText: string; contentHtml: string } | null {
  const b = state.output?.bucket;
  if (state.authType !== "hash-listed" || !b) return null;

  const statusText = state.hashListRevoked
    ? b.publishedLocal
      ? `Revoked in localStorage (shc2-demo-bucket:${b.prefix})`
      : `Revoked bucket signed (not stored locally)`
    : b.publishedLocal
      ? `Published to localStorage (shc2-demo-bucket:${b.prefix})`
      : `Signed hash list ready (.well-known/shc2-hashes/${b.prefix}.json)`;

  return {
    actionsHtml:
      `<span class="bucket-status-chip${state.hashListRevoked ? " is-revoked" : ""}">${esc(statusText)}</span>` +
      `<button type="button" class="small" id="download-bucket-btn">Download ${esc(b.prefix)}.json</button>` +
      `<button type="button" class="small" id="new-salt-btn">New 16 B salt</button>`,
    summaryText: `Inspect static CDN file: .well-known/shc2-hashes/${b.prefix}.json (${countFmt.format(b.bucketJson.length)} B signed JWS)`,
    contentHtml:
      `<p class="note" style="margin:0 0 0.4rem;">Decoded hash-list payload (<code>${b.payload.hashes.length}</code> active hashes${b.payload.revoked?.length ? `, <code>${b.payload.revoked.length}</code> revoked` : ""}, signed by <code>kid=${esc(DEMO_ISSUER_KID.slice(0, 14))}…</code>):</p>` +
      `<pre class="bucket-pre"><code>${esc(JSON.stringify(b.payload, null, 2))}</code></pre>` +
      `<p class="note" style="margin:0.5rem 0 0.4rem;">Exact static CDN JSON file (<code>.well-known/shc2-hashes/${esc(b.prefix)}.json</code>):</p>` +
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
      : `${countFmt.format(totalBytes)} B · >Version 40 (Link)`;
  };

  const rows = [
    { key: "unsigned", name: "Unsigned card", val: fmtBudget(innerLen + 2) },
    { key: "hash-listed", name: `Hash-listed card (+${hashListBytes} B)`, val: fmtBudget(innerLen + hashListBytes + 2) },
    { key: "signed-es384", name: `Signed QR · ES384 (+${signedEs384Bytes} B)`, val: fmtBudget(innerLen + signedEs384Bytes + 2) },
    { key: "signed", name: `Signed · ML-DSA-65 (+${countFmt.format(signedBytes)} B)`, val: fmtBudget(innerLen + signedBytes + 2) },
  ];
  return (
    `<p class="pq-budget-title">Authentication Size Comparison (this card's ${countFmt.format(innerLen)} B card body)</p>` +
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
      return `<div class="preview-head"><h2>Live Card &amp; QR Output</h2><span class="sign-badge is-busy" role="status">${esc(state.codecBusy)}</span></div><p class="note">Downloading and verifying the WebAssembly codec module…</p>`;
    }
    return `<div class="preview-head"><h2>Live Card &amp; QR Output</h2></div><p class="note">Fix any JSON syntax or codec validation error on the left to compose a live card.</p>`;
  }

  // Signing / codec status badge
  let badgeClass = "";
  let badgeText = "Unsigned card · no issuer assertion";
  const hasBoundLink = out.linkedRecord?.mode === "bound-local";
  if (state.codecBusy) {
    badgeClass = " is-busy";
    badgeText = state.codecBusy;
  } else if (state.signingBusy) {
    badgeClass = " is-busy";
    badgeText =
      state.authType === "signed-es384" && !hasBoundLink
        ? "Signing with WebCrypto ES384…"
        : "Signing with ml-dsa-65-demo-signer.wasm…";
  } else if (state.authType === "hash-listed") {
    badgeClass = state.hashListRevoked ? " is-revoked" : " is-signed";
    const msPart = out.signMs !== null ? ` in ${out.signMs} ms` : "";
    badgeText = state.hashListRevoked
      ? `Revoked hash list signed${msPart}`
      : hasBoundLink
        ? `Hash list + bound link signed${msPart}`
        : `Hash list signed with ML-DSA-65${msPart}`;
  } else if (state.authType === "signed-es384") {
    badgeClass = " is-signed";
    const msPart = out.signMs !== null ? ` in ${out.signMs} ms` : "";
    badgeText = hasBoundLink
      ? `ES384 QR + bound link signed${msPart}`
      : `Signed with ES384 (transitional)${msPart}`;
  } else if (state.authType === "signed") {
    badgeClass = " is-signed";
    const msPart = out.signMs !== null ? ` in ${out.signMs} ms` : "";
    badgeText = hasBoundLink
      ? `Card + bound link signed${msPart}`
      : `Signed with ML-DSA-65 WASM${msPart}`;
  } else if (hasBoundLink) {
    badgeClass = " is-signed";
    const msPart = out.linkedRecord?.signMs != null ? ` in ${out.linkedRecord.signMs} ms` : "";
    badgeText = `Unsigned card · bound linked record signed${msPart}`;
  }

  // QR or >Version 40 Link Text Box
  const linkOnlyBadge =
    state.authType === "signed"
      ? "Signed card · Inline ML-DSA-65 (3,309 B sig)"
      : state.authType === "signed-es384"
        ? "Signed card · Inline ES384 (96 B sig · transitional)"
        : "Exceeds QR Capacity";
  const linkOnlyAlgNote =
    state.authType === "signed-es384"
      ? "the Viewer verifies <code>ES384</code> offline via WebCrypto before running the codec."
      : state.authType === "signed"
        ? "the Viewer verifies <code>ML-DSA-65</code> offline before running the codec."
        : state.authType === "hash-listed"
          ? "the Viewer checks the issuer's signed hash list before running the codec."
          : "the Viewer decodes it locally in your browser.";
  const qrHtml = out.qr
    ? `<div class="qr-stage">
        <div class="qr" role="img" aria-label="QR code version ${out.qr.version} holding ${countFmt.format(out.cardBytes.length)} bytes">${qrToSvg(out.qr, { border: 4 }).replace("<svg ", '<svg aria-hidden="true" ')}</div>
        <p class="qr-caption">Version ${out.qr.version}-L · ${out.qr.size}×${out.qr.size} modules · ${countFmt.format(out.digits.length)} digits</p>
      </div>`
    : `<div class="qr-stage">
        <div class="qr-link-only">
          <span class="qr-link-only-badge">${linkOnlyBadge}</span>
          <h3>Exceeds Version 40 QR — uses <code>shc2:/b/</code> link text</h3>
          <p>This card is <strong>${countFmt.format(out.cardBytes.length)} bytes</strong> (${countFmt.format(out.linkText.length)} link chars), above the ~2,910-byte Version 40-L QR limit with a viewer URL prefix. Share via <code>shc2:/b/</code> link text, NFC tap, or messaging—${linkOnlyAlgNote}</p>
        </div>
      </div>`;

  // KPI Tiles
  const qrVal = out.qrL !== null ? `V${out.qrL}-L` : "Link Text";
  const qrSub =
    out.qrL !== null
      ? out.qrM !== null
        ? `V${out.qrM}-M · fits QR`
        : `>V40 at EC-M`
      : `shc2:/b/ (${countFmt.format(out.linkText.length)} ch)`;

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
    { key: "auth", cls: "seg-auth", label: "Auth Wrapper", bytes: out.authBytes },
    { key: "codec", cls: "seg-codec", label: "Codec Ref", bytes: out.codecRefBytes },
    { key: "shlink", cls: "seg-shlink", label: "Embedded Link", bytes: out.shlinkBytes },
    { key: "payload", cls: "seg-payload", label: "Codec Input", bytes: out.payloadBytes },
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
    <span class="v">${countFmt.format(out.cardBytes.length)} B</span>
    <span class="d">${out.isLinkOnly ? "shc2:/b/ link" : `${countFmt.format(out.digits.length)} digits`}</span>
  </div>
  <div class="kpi-tile">
    <span class="k">QR Version</span>
    <span class="v">${esc(qrVal)}</span>
    <span class="d">${esc(qrSub)}</span>
  </div>
  <div class="kpi-tile">
    <span class="k">Compression</span>
    <span class="v">${esc(ratioVal)}</span>
    <span class="d">${esc(ratioSub)}</span>
  </div>
</div>

<div class="breakdown-wrap">
  <p class="breakdown-title">Wire Byte Breakdown (${countFmt.format(total)} B total)</p>
  <div class="stacked-bar" role="img" aria-label="${esc(segments.map((s) => `${s.label} ${s.bytes} bytes`).join(", "))}">${barHtml}</div>
  <ul class="breakdown-legend">${legendHtml}</ul>
</div>

<div class="preview-actions">
  <a class="button primary" id="open-viewer-btn" href="${esc(out.viewerHref)}">Open this card in Viewer →</a>
  <div class="preview-secondary-actions">
    <button type="button" class="small" id="copy-link-btn">Copy shc2:/b/ link</button>
    <button type="button" class="small" id="copy-digits-btn"${out.isLinkOnly ? " disabled" : ""}>Copy shc2:/ digits</button>
  </div>
  <p class="copy-feedback" id="copy-feedback" role="status" aria-live="polite"></p>
</div>`;
}
