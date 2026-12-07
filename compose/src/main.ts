/**
 * compose/src/main.ts — Thin DOM shell, event wiring, handoff hydration, and boot
 * for the zero-server interactive SMART Health Cards Lab Card Composer (`/compose/`).
 */
import { DOMAIN_PRESETS } from "./generated/presets.ts";
import { SCHEME } from "../../src/transport.ts";
import {
  clearDemoStorage,
  countDemoStorage,
  readComposeHandoff,
} from "../../site/shared/demo-store.ts";
import { getBudgetStepsForCodec, type BudgetTarget } from "./budget-ui.ts";
import {
  applyBudgetFit,
  composeCard,
  ComposePipelineError,
  detectFromBundleMatch,
  FROM_BUNDLE_PROCESSORS,
} from "./pipeline.ts";
import {
  renderBucketSectionHtml,
  renderBudgetPanelHtml,
  renderCompressionTagHtml,
  renderDemoStorageBarHtml,
  renderFromBundleReceiptHtml,
  renderFromBundleSuggestHtml,
  renderHandoffBannerHtml,
  renderPqBudgetHtml,
  renderPrepareMetricsHtml,
  renderPresetDescriptionText,
  renderPreviewPanelHtml,
  renderResetPresetNoteHtml,
  renderShellHtml,
  renderShlCompareHtml,
  renderShlStatusHtml,
} from "./render.ts";
import {
  activeCodecName,
  applyEmbeddedShlinkToState,
  applyHandoffToState,
  applyPresetSelection,
  applyProjectionResult,
  clearBudgetFields,
  computeJsonDirty,
  createInitialState,
  effectiveLinkMode,
  findDomainPreset,
  findGenericPreset,
  findShlTarget,
  isBudgetActive,
  maybeSyncDefaultTargetForPreset,
  prettyDomainModel,
  resetCurrentPreset,
  revertProjectionToFhir,
  type CardAuthType,
  type LinkMode,
} from "./state.ts";

/* ---------- App State & URL Helpers ---------- */

const state = createInitialState();
const app = document.getElementById("app")!;

let budgetSeq = 0;
let recomputeSeq = 0;
let jsonDebounceTimer = 0;

function siteRoot(): string {
  return new URL("../", location.href).href.replace(/#.*$/, "");
}

function viewRoot(): string {
  return new URL("../view/", location.href).href.replace(/#.*$/, "");
}

function syncJsonEditor(): void {
  const ed = document.getElementById("json-editor") as HTMLTextAreaElement | null;
  if (ed && ed.value !== state.jsonText) ed.value = state.jsonText;
}

/* ---------- Async Orchestration ---------- */

function resetBudgetState(restoreJson = false): void {
  budgetSeq++;
  clearBudgetFields(state, restoreJson);
  if (restoreJson) syncJsonEditor();
}

async function applyBudgetAndRecompute(): Promise<void> {
  const bSeq = ++budgetSeq;
  const steps = getBudgetStepsForCodec(activeCodecName(state));
  const linkMode = effectiveLinkMode(state);

  if (
    !steps ||
    linkMode === "link-only" ||
    (state.budgetMode === "auto" && state.budgetTarget === "off")
  ) {
    state.budgetResult = null;
    state.budgetBusy = false;
    state.budgetError = null;
    state.jsonText = state.originalJsonText;
    state.jsonDirty = computeJsonDirty(state.presetId, state.jsonText);
    syncJsonEditor();
    await recompute();
    return;
  }

  state.budgetError = null;
  state.budgetBusy = true;
  renderBudgetPanel();

  try {
    const analysis = await applyBudgetFit({
      state,
      qrPrefix: siteRoot() + "#" + SCHEME,
      baseHref: location.href,
      isStale: () => bSeq !== budgetSeq,
      onCodecBusy: (msg) => {
        state.codecBusy = msg;
        if (msg) renderDynamicRegions();
      },
    });
    if (!analysis || bSeq !== budgetSeq) return;

    state.budgetResult = analysis;
    state.budgetBusy = false;

    if (analysis.appliedSteps.length > 0) {
      state.jsonText = JSON.stringify(analysis.active.model, null, 2);
      state.jsonDirty = true;
      if (state.budgetMode === "auto") state.budgetStepsOpen = true;
    } else {
      state.jsonText = state.originalJsonText;
      state.jsonDirty = computeJsonDirty(state.presetId, state.jsonText);
    }
    syncJsonEditor();
  } catch (e) {
    if (bSeq !== budgetSeq) return;
    state.budgetBusy = false;
    state.codecBusy = null;
    state.budgetError = (e as Error).message;
    renderDynamicRegions();
    return;
  }

  await recompute();
}

async function recompute(): Promise<void> {
  const seq = ++recomputeSeq;
  state.jsonError = null;
  state.signingError = null;
  state.clearMessage = null;

  try {
    const output = await composeCard({
      state,
      siteRootUrl: siteRoot(),
      viewRootUrl: viewRoot(),
      baseHref: location.href,
      isStale: () => seq !== recomputeSeq,
      onCodecBusy: (msg) => {
        state.codecBusy = msg;
        if (msg) renderDynamicRegions();
      },
      onSigningStart: () => {
        state.signingBusy = true;
        renderPreviewOnly();
      },
    });
    if (!output || seq !== recomputeSeq) return;
    state.signingBusy = false;
    state.output = output;
    renderDynamicRegions();
  } catch (e) {
    if (seq !== recomputeSeq) return;
    state.codecBusy = null;
    state.signingBusy = false;
    if (e instanceof ComposePipelineError && e.phase === "signing") {
      state.signingError = e.message;
    } else {
      state.jsonError = (e as Error).message;
    }
    renderDynamicRegions();
  }
}

/* ---------- DOM Mounting & Patching ---------- */

function mountShell(): void {
  app.innerHTML = renderShellHtml(state);
  (document.getElementById("json-editor") as HTMLTextAreaElement).value = state.jsonText;
  (document.getElementById("shl-target-select") as HTMLSelectElement).value = state.shlTargetId;
  (document.getElementById("shl-label-input") as HTMLInputElement).value = state.shlLabel;
  (document.getElementById("bind-local-shl-toggle") as HTMLInputElement).checked = state.bindLocalShl;
  if (state.openJsonOnMount) {
    (document.getElementById("json-details") as HTMLDetailsElement).open = true;
  }
  bindEvents();
}

function renderDemoStorageBar(): void {
  const bar = document.getElementById("demo-storage-bar");
  if (bar) bar.innerHTML = renderDemoStorageBarHtml(countDemoStorage(), state.clearMessage);
}

function renderBudgetPanel(): void {
  const panel = document.getElementById("budget-panel");
  if (!panel) return;
  const view = renderBudgetPanelHtml(state);
  panel.classList.toggle("is-compact", view.compact);
  panel.innerHTML = view.html;
}

function renderPreviewOnly(): void {
  const panel = document.getElementById("preview-panel");
  if (panel) panel.innerHTML = renderPreviewPanelHtml(state);
}

function renderDynamicRegions(): void {
  const gen = findGenericPreset(state.presetId);
  const dom = findDomainPreset(state.presetId);
  const isShlOnlyPreset = Boolean(gen?.shlinkOnly);
  const linkMode = effectiveLinkMode(state);

  // 1. Payload & Codec card dynamic elements
  const handoffBanner = document.getElementById("handoff-banner")!;
  if (state.handoffBanner) {
    handoffBanner.innerHTML = renderHandoffBannerHtml(state.handoffBanner);
    handoffBanner.hidden = false;
  } else {
    handoffBanner.hidden = true;
  }

  document.getElementById("compression-tag")!.innerHTML = renderCompressionTagHtml(state);
  document.getElementById("preset-desc")!.textContent = renderPresetDescriptionText(state);

  const genericOnlyControls = document.getElementById("generic-only-controls")!;
  genericOnlyControls.hidden = Boolean(dom) || isShlOnlyPreset;
  document.getElementById("editor-controls")!.hidden = isShlOnlyPreset;

  const codecBusyNote = document.getElementById("codec-busy-note")!;
  codecBusyNote.textContent = state.codecBusy ?? "";
  codecBusyNote.hidden = !state.codecBusy;

  (document.getElementById("rewrite-toggle") as HTMLInputElement).checked = !state.preserveIds;

  const thinnedCount = state.budgetResult?.appliedSteps.length ?? 0;
  const presetBaseJson = dom ? prettyDomainModel(dom) : gen ? gen.rawJson : "";
  const isPureBudgetThin = thinnedCount > 0 && state.originalJsonText === presetBaseJson;
  const canReset = Boolean(
    ((gen && !gen.shlinkOnly) || dom) && state.jsonDirty && !isPureBudgetThin && !state.projectionResult,
  );
  document.getElementById("reset-preset-wrap")!.hidden = !canReset;
  const resetCopy = renderResetPresetNoteHtml(state);
  document.getElementById("reset-preset-note")!.innerHTML = resetCopy.noteHtml;
  document.getElementById("reset-preset-btn")!.textContent = resetCopy.btnText;

  // IG-aware fromBundle projection suggestion & receipt
  const suggestEl = document.getElementById("from-bundle-suggest")!;
  const detection =
    !dom && !isShlOnlyPreset && !state.jsonError
      ? detectFromBundleMatch(state.originalJsonText || state.jsonText)
      : null;
  const suggest = renderFromBundleSuggestHtml(detection);
  suggestEl.classList.toggle("is-blocked", suggest.blocked);
  if (!suggest.hidden) suggestEl.innerHTML = suggest.html;
  suggestEl.hidden = suggest.hidden;

  const receiptEl = document.getElementById("from-bundle-receipt")!;
  const receipt = renderFromBundleReceiptHtml(state);
  if (!receipt.hidden) receiptEl.innerHTML = receipt.html;
  receiptEl.hidden = receipt.hidden;

  const jsonSummary = document.getElementById("json-summary")!;
  const jsonEditor = document.getElementById("json-editor") as HTMLTextAreaElement;
  jsonSummary.textContent = dom
    ? `Inspect or edit ${dom.codecName} model JSON (live WASM shc_encode)`
    : "Inspect or edit FHIR Bundle JSON";
  jsonEditor.setAttribute("aria-label", dom ? `${dom.codecName} model JSON` : "FHIR Bundle JSON");

  const jsonErrEl = document.getElementById("json-error")!;
  jsonErrEl.textContent = state.jsonError ?? "";
  jsonErrEl.hidden = !state.jsonError;

  document.getElementById("prepare-metrics")!.innerHTML = !genericOnlyControls.hidden
    ? renderPrepareMetricsHtml(state)
    : "";

  // 1b. QR Budget (fitToBudget) section
  renderBudgetPanel();

  // 2. Embedded Link section
  document.querySelectorAll<HTMLButtonElement>("[data-link-mode]").forEach((btn) => {
    const m = btn.dataset.linkMode as LinkMode;
    btn.classList.toggle("is-active", m === linkMode);
    btn.setAttribute("aria-checked", m === linkMode ? "true" : "false");
    btn.disabled = isShlOnlyPreset && m !== "link-only";
  });

  document.getElementById("shl-mode-tag")!.textContent =
    linkMode === "off" ? "All 15 Codecs" : state.bindLocalShl ? "Bound in Browser" : "Static Demo Link";
  document.getElementById("shl-fields")!.hidden = linkMode === "off";
  document.getElementById("shl-off-note")!.hidden = linkMode !== "off";

  const shlTargetSelect = document.getElementById("shl-target-select") as HTMLSelectElement;
  if (shlTargetSelect.value !== state.shlTargetId) shlTargetSelect.value = state.shlTargetId;
  const shlLabelInput = document.getElementById("shl-label-input") as HTMLInputElement;
  if (document.activeElement !== shlLabelInput && shlLabelInput.value !== state.shlLabel) {
    shlLabelInput.value = state.shlLabel;
  }
  (document.getElementById("bind-local-shl-toggle") as HTMLInputElement).checked = state.bindLocalShl;

  const shlCompare = document.getElementById("shl-compare")!;
  const cmp = renderShlCompareHtml(state);
  shlCompare.innerHTML = cmp.html;
  shlCompare.hidden = cmp.hidden;

  const shlStatus = renderShlStatusHtml(state);
  document.getElementById("shl-status-row")!.innerHTML = shlStatus.statusHtml;
  document.getElementById("shl-wire-note")!.textContent = shlStatus.wireNoteText;

  // 3. Authentication wrapper section
  document.querySelectorAll<HTMLElement>("[data-auth-card]").forEach((card) => {
    const kind = card.dataset.authCard as CardAuthType;
    card.classList.toggle("is-selected", kind === state.authType);
    const radio = card.querySelector<HTMLInputElement>('input[type="radio"]');
    if (radio) radio.checked = kind === state.authType;
  });

  const signErrEl = document.getElementById("signing-error")!;
  signErrEl.textContent = state.signingError ?? "";
  signErrEl.hidden = !state.signingError;

  document.getElementById("hash-list-box")!.hidden = state.authType !== "hash-listed";
  (document.getElementById("revoke-toggle") as HTMLInputElement).checked = state.hashListRevoked;
  document.getElementById("revoke-row")!.classList.toggle("is-revoked", state.hashListRevoked);

  const bucketView = renderBucketSectionHtml(state);
  if (bucketView) {
    document.getElementById("bucket-actions")!.innerHTML = bucketView.actionsHtml;
    document.getElementById("bucket-summary")!.textContent = bucketView.summaryText;
    document.getElementById("bucket-content")!.innerHTML = bucketView.contentHtml;
  }

  document.getElementById("pq-budget")!.innerHTML = renderPqBudgetHtml(state, siteRoot() + "#" + SCHEME);

  renderDemoStorageBar();
  renderPreviewOnly();
}

/* ---------- Event Binding ---------- */

function flashCopyFeedback(text: string): void {
  const fb = document.getElementById("copy-feedback");
  if (fb) fb.textContent = text;
  setTimeout(() => {
    const cur = document.getElementById("copy-feedback");
    if (cur) cur.textContent = "";
  }, 2500);
}

function bindEvents(): void {
  const presetSelect = document.getElementById("preset-select") as HTMLSelectElement;
  const rewriteToggle = document.getElementById("rewrite-toggle") as HTMLInputElement;
  const jsonEditor = document.getElementById("json-editor") as HTMLTextAreaElement;
  const jsonDetails = document.getElementById("json-details") as HTMLDetailsElement;
  const resetPresetBtn = document.getElementById("reset-preset-btn") as HTMLButtonElement;
  const shlTargetSelect = document.getElementById("shl-target-select") as HTMLSelectElement;
  const shlLabelInput = document.getElementById("shl-label-input") as HTMLInputElement;
  const bindLocalShlToggle = document.getElementById("bind-local-shl-toggle") as HTMLInputElement;
  const revokeToggle = document.getElementById("revoke-toggle") as HTMLInputElement;

  const triggerRecompute = () => {
    if (isBudgetActive(state)) void applyBudgetAndRecompute();
    else void recompute();
  };

  presetSelect.addEventListener("change", () => {
    budgetSeq++;
    const { openJson } = applyPresetSelection(state, presetSelect.value);
    jsonEditor.value = state.jsonText;
    shlTargetSelect.value = state.shlTargetId;
    if (!state.shlLabelCustomized) shlLabelInput.value = state.shlLabel;
    jsonDetails.open = openJson;
    void recompute();
  });

  rewriteToggle.addEventListener("change", () => {
    state.preserveIds = !rewriteToggle.checked;
    triggerRecompute();
  });

  jsonEditor.addEventListener("input", () => {
    state.jsonText = jsonEditor.value;
    state.originalJsonText = jsonEditor.value;
    resetBudgetState(false);
    state.jsonDirty = computeJsonDirty(state.presetId, state.jsonText);
    clearTimeout(jsonDebounceTimer);
    jsonDebounceTimer = window.setTimeout(() => void recompute(), 180);
  });

  resetPresetBtn.addEventListener("click", () => {
    budgetSeq++;
    if (!resetCurrentPreset(state)) return;
    jsonEditor.value = state.jsonText;
    void recompute();
  });

  shlTargetSelect.addEventListener("change", () => {
    state.shlTargetId = shlTargetSelect.value;
    state.shlTargetCustomized = true;
    const t = findShlTarget(state.shlTargetId);
    if (!state.shlLabelCustomized || !state.shlLabel.trim()) {
      state.shlLabel = t.label;
      state.shlLabelCustomized = false;
      shlLabelInput.value = t.label;
    }
    triggerRecompute();
  });

  shlLabelInput.addEventListener("input", () => {
    state.shlLabel = shlLabelInput.value;
    const curTarget = findShlTarget(state.shlTargetId);
    state.shlLabelCustomized = state.shlLabel.trim() !== "" && state.shlLabel !== curTarget.label;
    clearTimeout(jsonDebounceTimer);
    jsonDebounceTimer = window.setTimeout(triggerRecompute, 120);
  });

  bindLocalShlToggle.addEventListener("change", () => {
    state.bindLocalShl = bindLocalShlToggle.checked;
    triggerRecompute();
  });

  revokeToggle.addEventListener("change", () => {
    state.hashListRevoked = revokeToggle.checked;
    void recompute();
  });

  document.addEventListener(
    "toggle",
    (ev) => {
      const t = ev.target as HTMLElement | null;
      if (t?.id === "budget-steps-details") {
        state.budgetStepsOpen = (t as HTMLDetailsElement).open;
      }
    },
    true,
  );

  document.addEventListener("change", (ev) => {
    const t = ev.target as HTMLInputElement;
    if (t.name === "auth-type") {
      state.authType = t.value as CardAuthType;
      void recompute();
      return;
    }
    const stepId = t.dataset?.budgetStep;
    if (stepId) {
      const selected = new Set<string>(
        state.budgetMode === "manual"
          ? state.budgetManualStepIds
          : (state.budgetResult?.active.appliedStepIds ?? []),
      );
      if (t.checked) selected.add(stepId);
      else selected.delete(stepId);
      state.budgetStepsOpen = true;
      if (selected.size === 0 && state.budgetTarget === "off") {
        resetBudgetState(true);
        void recompute();
      } else {
        state.budgetMode = "manual";
        state.budgetManualStepIds = [...selected];
        void applyBudgetAndRecompute();
      }
    }
  });

  document.addEventListener("click", async (ev) => {
    const el = ev.target as Element;

    if (el.closest("#dismiss-handoff-btn")) {
      state.handoffBanner = null;
      renderDynamicRegions();
      return;
    }

    const projectBtn = el.closest<HTMLButtonElement>("#run-from-bundle-btn");
    if (projectBtn) {
      const targetCodec = projectBtn.dataset.projectCodec;
      const proc = FROM_BUNDLE_PROCESSORS.find((p) => p.codecName === targetCodec);
      const domPreset = DOMAIN_PRESETS.find((d) => d.codecName === targetCodec);
      if (proc && domPreset) {
        try {
          const sourceFhir = state.originalJsonText || state.jsonText;
          const result = proc.fromBundle(JSON.parse(sourceFhir));
          budgetSeq++;
          applyProjectionResult(state, domPreset, result, sourceFhir);
          presetSelect.value = domPreset.id;
          jsonEditor.value = state.jsonText;
          jsonDetails.open = false;
          shlTargetSelect.value = state.shlTargetId;
          if (!state.shlLabelCustomized) shlLabelInput.value = state.shlLabel;
          void recompute();
        } catch (err) {
          state.jsonError = `fromBundle projection failed: ${(err as Error).message}`;
          renderDynamicRegions();
        }
      }
      return;
    }

    if (el.closest("#back-to-fhir-btn")) {
      budgetSeq++;
      if (revertProjectionToFhir(state)) {
        presetSelect.value = state.presetId;
        jsonEditor.value = state.jsonText;
        jsonDetails.open = true;
        void recompute();
      }
      return;
    }

    const budgetTargetBtn = el.closest<HTMLButtonElement>("[data-budget-target]");
    if (budgetTargetBtn) {
      const raw = budgetTargetBtn.dataset.budgetTarget;
      const nextTarget: BudgetTarget = raw === "22" ? 22 : raw === "25" ? 25 : raw === "35" ? 35 : "off";
      if (nextTarget === "off") {
        resetBudgetState(true);
        void recompute();
      } else {
        state.budgetTarget = nextTarget;
        state.budgetMode = "auto";
        state.budgetManualStepIds = [];
        void applyBudgetAndRecompute();
      }
      return;
    }

    if (el.closest("#budget-reset-btn")) {
      resetBudgetState(true);
      void recompute();
      return;
    }

    if (el.closest("#budget-attach-shlink-btn")) {
      const dom = findDomainPreset(state.presetId);
      state.linkMode = "summary-with-link";
      if (dom?.defaultShlTargetId) {
        maybeSyncDefaultTargetForPreset(state, dom, true);
        shlTargetSelect.value = state.shlTargetId;
        shlLabelInput.value = state.shlLabel;
      }
      triggerRecompute();
      return;
    }

    if (el.closest("#budget-link-only-btn")) {
      state.linkMode = "link-only";
      resetBudgetState(true);
      void recompute();
      return;
    }

    const segBtn = el.closest<HTMLButtonElement>("[data-link-mode]");
    if (segBtn && !segBtn.disabled) {
      const mode = segBtn.dataset.linkMode as LinkMode;
      if (state.linkMode !== mode) {
        state.linkMode = mode;
        if (mode === "link-only") {
          resetBudgetState(true);
          void recompute();
        } else {
          triggerRecompute();
        }
      }
      return;
    }

    if (el.closest("#new-salt-btn")) {
      state.hashListSalt = crypto.getRandomValues(new Uint8Array(16));
      void recompute();
      return;
    }

    if (el.closest("#clear-demo-storage-btn")) {
      const cleared = clearDemoStorage();
      if (state.output?.bucket) state.output.bucket.publishedLocal = false;
      if (state.output?.linkedRecord) state.output.linkedRecord.publishedLocal = false;
      state.clearMessage =
        cleared > 0 ? `Cleared ${cleared} local demo ${cleared === 1 ? "entry" : "entries"}.` : "Already empty.";
      renderDynamicRegions();
      return;
    }

    if (el.closest("#download-bucket-btn") && state.output?.bucket) {
      const { prefix, bucketJson } = state.output.bucket;
      const blob = new Blob([bucketJson], { type: "application/json" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `${prefix}.json`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      return;
    }

    if (el.closest("#copy-link-btn") && state.output) {
      try {
        await navigator.clipboard.writeText(state.output.linkText);
        flashCopyFeedback("Copied shc2:/b/ link to clipboard!");
      } catch {
        flashCopyFeedback("Clipboard unavailable — copy the Viewer button link.");
      }
      return;
    }

    if (el.closest("#copy-digits-btn") && state.output && !state.output.isLinkOnly) {
      try {
        await navigator.clipboard.writeText(`${SCHEME}${state.output.digits}`);
        flashCopyFeedback("Copied shc2:/ digits to clipboard!");
      } catch {
        flashCopyFeedback("Clipboard unavailable.");
      }
      return;
    }
  });
}

/* ---------- Handoff & External Sample Hydration ---------- */

function applyInitialHandoff(): void {
  const params = new URLSearchParams(location.search);
  const fromParam = params.get("from");
  const handoff = fromParam === "view" ? readComposeHandoff() : null;
  applyHandoffToState(state, {
    fromParam,
    codecParam: params.get("codec") ?? undefined,
    sampleParam: params.get("sample") ?? undefined,
    handoff,
  });
}

async function hydratePendingExternalSample(): Promise<void> {
  const req = state.pendingExternalSample;
  if (!req) return;
  state.pendingExternalSample = null;
  const dom = findDomainPreset(state.presetId);
  if (!dom || dom.codecName !== req.codec) return;

  try {
    const res = await fetch(
      `../codecs/${encodeURIComponent(req.codec)}/examples/${encodeURIComponent(req.sample)}.model.json`,
    );
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const parsed = await res.json();
    if (findDomainPreset(state.presetId)?.codecName !== req.codec) return;
    const pretty = JSON.stringify(parsed, null, 2);
    state.originalJsonText = pretty;
    state.jsonText = pretty;
    state.jsonDirty = true;
    state.loadedExternalSample = req;
    if (parsed?.shlink?.url) {
      applyEmbeddedShlinkToState(state, parsed.shlink);
    }
    state.handoffBanner = `Loaded from Viewer: ${req.title || req.sample} (${req.codec}) — ready to edit, thin with fitToBudget, attach a link, or sign.`;
    syncJsonEditor();
    resetBudgetState(false);
    await recompute();
  } catch {
    if (findDomainPreset(state.presetId)?.codecName !== req.codec) return;
    state.handoffBanner = `Opened ${dom.codecName} preset (${dom.sampleName}) from Viewer — edit model JSON, attach a linked record, or sign live in browser.`;
    renderDynamicRegions();
  }
}

/* ---------- Boot ---------- */

applyInitialHandoff();
mountShell();
if (state.pendingExternalSample) {
  void hydratePendingExternalSample();
} else {
  void recompute();
}
