/**
 * main.ts — SHC vNext universal viewer boot & UI orchestration.
 *
 * Coordinates:
 *  - Plugin registration (`cycle-log` + `registerAllDomainPlugins()` from `./plugins/index.ts`)
 *  - Record loading (`loadRecord` -> `LoadedRecord` stored in `activeState`)
 *  - Trust banners, wrapper inspection, and SHL panels (`./trust-ui.ts`)
 *  - Landing page, QR section, and paste/drop form (`./landing-ui.ts`)
 *  - Embedded SMART Health Link resolution, 1-bit tamper demo, and Compose handoff
 */
import { writeComposeHandoff } from "../../site/shared/demo-store.ts";
import { bindFhirJson, fhirJsonActions } from "../../site/shared/fhir-json.ts";
import { esc } from "../../site/shared/html.ts";
import { bindShare } from "../../site/shared/share.ts";
import type { QrCode } from "../../src/qr.ts";
import { sha256Sync } from "../../src/sha256.ts";
import { bytesToDigits, digitsToBytes, SCHEME, toLinkText } from "../../src/transport.ts";
import { NotFromCodec } from "./contract.ts";
import { fmtRange } from "./dates.ts";
import {
  attachDayPanel,
  detachDayPanel,
  endPreview,
  isPinned,
  pin,
  pinnedDay,
  preview,
  remark,
  stepKey,
  unpin,
} from "./daypanel.ts";
import { analyse, type Analysis } from "./derive.ts";
import {
  CardError,
  demoFetch,
  loadRecord,
  NoSource,
  readShlPasscode,
  resolveAndVerifyShlink,
  SAMPLE_CARDS,
  sourceFromLocation,
  UnknownLink,
  type Source,
} from "./load.ts";
import { registerAllDomainPlugins } from "./plugins/index.ts";
import { renderRecord, type Chart } from "./render.ts";
import {
  registerPlugin,
  resolvePlugins,
  scoreCycleLog,
  type RenderContext,
  type RenderedView,
} from "./renderers.ts";
import { transformBundle, type ViewModel } from "./transform.ts";
import {
  buildComposeHandoff,
  landing,
  openForm,
  qrDialogHtml,
  renderCardSection,
  sampleNav,
  sampleTitle,
} from "./landing-ui.ts";
import {
  activeLinkedFile,
  autoSectionJumpNavHtml,
  bundleSafetyBannersHtml,
  cardAuthBannerHtml,
  isViewingLoud,
  pluginTabsHtml,
  shlinkPanelHtml,
  subsettedBannerHtml,
  trustBannerHtml,
  type ActiveRecordState,
} from "./trust-ui.ts";

const app = document.getElementById("app")!;
const count = new Intl.NumberFormat("en-US");
const siteRoot = () => new URL("../", location.href).href.replace(/#.*$/, "");

let current: { vm: ViewModel; a: Analysis; charts: Chart[] } | null = null;
let activeState: ActiveRecordState | null = null;
let activeShc2BlobUrl: string | null = null;
let shownQr: QrCode | null = null;

function revokeShc2BlobUrl(): void {
  if (activeShc2BlobUrl) {
    URL.revokeObjectURL(activeShc2BlobUrl);
    activeShc2BlobUrl = null;
  }
}

/* ---------- Register all 15 FHIR-native clinical visualization plugins ---------- */

registerPlugin({
  id: "cycle-log",
  label: "Cycle & Symptom Log",
  canRender: scoreCycleLog,
  render: (ctx: RenderContext): RenderedView => {
    const vm = transformBundle(ctx.bundle);
    const a = analyse(vm);
    const { html, charts } = renderRecord(vm, a, ctx.label, {
      origin: ctx.source.kind === "sample" ? "sample" : ctx.source.kind === "shc2" ? "card" : "pasted",
      hasCard: ctx.hasCard,
      cardBytes: ctx.cardBytes,
      bundleBytes: ctx.bundleBytes,
      qrVersion: ctx.qrVersion,
    });
    current = { vm, a, charts };
    const cap = vm.window.days > 0 ? `Cycle record, ${fmtRange(vm.window.start, vm.window.end)}` : "Cycle record";
    const file = vm.window.days > 0 ? `cycle-record-${vm.window.start}_${vm.window.end}-qr.png` : "cycle-record-qr.png";
    const downloadName = `cycle-log-${ctx.source.kind === "sample" ? ctx.source.name : ctx.source.kind === "shc2" ? "card" : "pasted"}.fhir.json`;
    return {
      html,
      hasDayPanel: true,
      shareCaption: { caption: cap, filename: file },
      downloadName,
      onMount: () => {
        drawCharts();
        attachDayPanel(vm, a);
      },
    };
  },
});

registerAllDomainPlugins();

/* ---------- Chart Drawing & Error Presentation ---------- */

function drawCharts(): void {
  if (!current) return;
  const fontPx = parseFloat(getComputedStyle(document.documentElement).fontSize) || 16;
  for (const c of current.charts) {
    const el = app.querySelector<HTMLElement>(`[data-chart="${c.id}"]`);
    if (!el) continue;
    const w = Math.floor(el.clientWidth);
    if (w <= 0) continue;
    if (el.dataset.w === String(w)) continue;
    el.dataset.w = String(w);
    el.innerHTML = c.draw(w, fontPx);
  }
  remark();
}

function showError(msg: string, heading: string, advice = "", extraHtml = ""): void {
  app.innerHTML = `<div class="pagehead"><h1>Viewer</h1></div><div class="error" role="alert" tabindex="-1" id="error"><p><b>${esc(heading)}</b></p><p>${esc(msg)}</p>${advice ? `<p>${esc(advice)}</p>` : ""}${extraHtml}</div>${sampleNav()}${openForm()}`;
  const e = document.getElementById("error")!;
  window.scrollTo(0, 0);
  e.focus({ preventScroll: true });
}

const CARD_HEADING = "This code or link could not be opened.";
const CARD_ADVICE = "Ask the person to show the code again, or to send the link again.";
const savedY = () => (history.state && typeof history.state.y === "number" ? (history.state.y as number) : null);

/* ---------- Load & Dispatch ---------- */

async function show(source: Source, focusResult = false): Promise<void> {
  detachDayPanel();
  revokeShc2BlobUrl();
  document.body.classList.remove("has-day");
  const restoreY = savedY();

  let rec;
  try {
    rec = await loadRecord(source);
  } catch (e) {
    current = null;
    activeState = null;
    shownQr = null;
    app.classList.remove("opening");
    if (e instanceof NoSource) {
      app.innerHTML = landing();
      if (focusResult) app.querySelector<HTMLElement>("h1")?.focus();
    } else if (e instanceof UnknownLink) {
      showError(
        e.message,
        "This link was not recognised.",
        "Check that the whole link was copied, or ask the person to send it again.",
      );
    } else if (e instanceof CardError) {
      const authBanner = e.auth && e.auth.kind !== "unsigned" ? cardAuthBannerHtml(e.auth, undefined, null, "shc2") : "";
      const heading = e.auth?.loud ? e.auth.label : CARD_HEADING;
      showError(e.message, heading, CARD_ADVICE, authBanner);
    } else if (source.kind === "shc2") {
      showError(`Something unexpected went wrong while decoding it (${(e as Error).message}).`, CARD_HEADING, CARD_ADVICE);
    } else {
      showError((e as Error).message, "This Bundle could not be read.");
    }
    return;
  }

  // Rewrite scanned/linked numeric QR fragments (#shc2:/<digits>) to the compact
  // base64url link form (#shc2:/b/<base64url>) in-place without adding a history entry.
  if (source.kind === "shc2" && !source.digits.startsWith("b/") && rec.card?.bytes) {
    const compactHash = toLinkText(rec.card.bytes, "#");
    if (location.hash !== compactHash) {
      history.replaceState(history.state, "", compactHash);
    }
  }

  activeState = {
    source,
    record: rec,
    resolvedShlink: null,
    viewMode: "offline",
    activePluginId: null,
    shlLoading: false,
    shlError: null,
  };
  renderActive(focusResult, source.kind === "json" ? null : restoreY);
}

/** Render the currently active record state (offline summary, link-only card, or resolved linked record). */
function renderActive(focusResult: boolean, restoreY: number | null): void {
  if (!activeState) return;
  const state = activeState;
  detachDayPanel();
  document.body.classList.remove("has-day");

  try {
    current = null;
    const { source, record, resolvedShlink, viewMode } = state;
    const { card, shlink, auth } = record;
    const file = activeLinkedFile(resolvedShlink);
    const isRemote = viewMode === "remote" && Boolean(file);
    const activeBundle = isRemote ? file!.bundle : record.bundle;
    const activeText = isRemote ? file!.text : record.text;
    const isLoud = isViewingLoud(state);
    const recClass = isLoud ? "rec rec-untrusted" : "rec";
    const untrustedBar = isLoud ? `<div class="untrusted-bar" role="note">Untrusted record — shown for inspection only</div>` : "";

    const codecName =
      source.kind === "shc2" && card ? card.codecName : source.kind === "sample" ? "cycle-log" : undefined;
    const codecId = source.kind === "shc2" && card ? (card.codecId ?? undefined) : undefined;
    const codecSha256 = source.kind === "shc2" && card ? card.codecSha256 : undefined;

    const sampleCard = source.kind === "sample" ? SAMPLE_CARDS.get(source.name) : undefined;
    const renderedCard = sampleCard
      ? renderCardSection(digitsToBytes(sampleCard.digits), sampleCard.bundleBytes, "", siteRoot())
      : source.kind === "shc2" && card
        ? renderCardSection(card.bytes, card.bundleBytes, source.digits.startsWith("b/") ? "link" : "qr", siteRoot())
        : { html: "", qr: null };
    const cardHtml = renderedCard.html;
    shownQr = renderedCard.qr;

    const cardBytes = sampleCard ? sampleCard.cardBytes : source.kind === "shc2" && card ? card.cardBytes : undefined;
    const bundleBytes = activeText ? new TextEncoder().encode(activeText).length : 0;
    const activeDigits =
      source.kind === "shc2"
        ? source.digits.startsWith("b/") && card
          ? bytesToDigits(card.bytes)
          : source.digits
        : undefined;
    const nav = sampleNav(source.kind === "sample" ? source.name : undefined, codecName, activeDigits);
    const trustHtml = trustBannerHtml(state);
    const shlHtml = shlinkPanelHtml(state);

    // Case 1: Link-only card (no offline Bundle yet) OR a linked file that failed to decode after a loud check
    if (!activeBundle && shlink) {
      const label =
        isRemote && file?.decodeError
          ? `Linked record could not be decoded: ${file.decodeError}`
          : card
            ? `Link-only card of ${count.format(card.cardBytes)} bytes, decoded on this device by ${card.codecName} (${card.codecSha256.slice(0, 12)}…) in ${Math.max(1, Math.round(card.milliseconds))} ms`
            : "Embedded SMART Health Link";
      const json = fhirJsonActions("fhir-json", 0, bundleBytes);
      const qrButton = shownQr
        ? `<p class="qr-open"><button type="button" class="small" data-qr-open aria-haspopup="dialog" aria-label="Show QR code">Show QR</button></p>`
        : "";
      const composeButton = `<button type="button" class="button small" id="pivot-compose" aria-label="Open in Compose (sign or link)">Compose →</button>`;
      const headerHtml = `<header class="top">
<p class="codec-head-tags"><span class="tag">${isRemote ? "Linked Record" : "Link-Only Card"}</span>${codecName ? `<span class="tag">${esc(codecName)}</span>` : ""}</p>
<h1 tabindex="-1">${esc(shlink.label ?? "Embedded SMART Health Link")}</h1>
<p class="meta">${esc(label)}</p>
<div class="rec-actions">${json}${qrButton}${composeButton}</div>
</header>`;
      const decodeNotice =
        isRemote && file?.decodeError
          ? `<div class="error" role="alert"><p><strong>Linked record could not be decoded:</strong> ${esc(file.decodeError)}</p></div>`
          : "";
      app.classList.remove("opening");
      app.innerHTML = `<div class="${recClass}">${untrustedBar}${headerHtml}${trustHtml}${shlHtml}${decodeNotice}<div class="after">${cardHtml}${nav}${openForm()}</div></div>${qrDialogHtml(shownQr)}`;
      if (cardHtml) {
        void bindShare(
          app,
          "copy-link",
          shownQr,
          [shlink.label ?? "SMART Health Cards Lab Link", "Open with a phone camera"],
          "shlink-card-qr.png",
        );
      }
      bindFhirJson(app, "fhir-json", activeText, `${codecName ?? "link-card"}.json`);
      window.scrollTo(0, 0);
      if (restoreY != null) window.scrollTo(0, restoreY);
      else if (focusResult) app.querySelector<HTMLElement>("header.top h1")?.focus({ preventScroll: true });
      return;
    }

    // Case 2: Render active FHIR Bundle via FHIR-native resolvePlugins()
    const title = source.kind === "sample" ? sampleTitle(source.name) : "";
    let label: string;
    if (isRemote && file) {
      const codecPart = file.remoteCodecName
        ? ` via ${file.remoteCodecId != null ? `${file.remoteCodecName} (id ${file.remoteCodecId})` : file.remoteCodecName}`
        : "";
      const trustPart =
        file.trust.trustLevel === "positive" && !auth.loud
          ? ` · ${file.trust.label}`
          : file.trust.loud || auth.loud
            ? ` · untrusted (${file.trust.loud ? file.trust.label : auth.label})`
            : ` · ${file.trust.label}`;
      label = `Linked FHIR Bundle (${count.format(bundleBytes)} bytes) decrypted from embedded SMART Health Link${codecPart}${trustPart}`;
    } else if (source.kind === "sample") {
      label = `synthetic sample "${source.name}"${title ? `: ${title}` : ""}`;
    } else if (source.kind === "shc2" && card) {
      label =
        card.codecId != null
          ? `Card of ${count.format(card.cardBytes)} bytes, decoded on this device by registered codec ${card.codecName} (id ${card.codecId}) in ${Math.max(1, Math.round(card.milliseconds))} ms`
          : `Card of ${count.format(card.cardBytes)} bytes, decoded on this device by hash-addressed codec ${card.codecName} (${card.codecSha256.slice(0, 12)}…) in ${Math.max(1, Math.round(card.milliseconds))} ms`;
    } else {
      label = "pasted or dropped FHIR Bundle, dispatched locally by FHIR-native plugin inspection";
    }

    const matches = resolvePlugins(activeBundle, isRemote ? undefined : codecName);
    let chosen = (state.activePluginId ? matches.find((m) => m.id === state.activePluginId) : undefined) ?? matches[0]!;
    state.activePluginId = chosen.id;

    const renderCtx: RenderContext = {
      source,
      bundle: activeBundle,
      text: activeText,
      codecId: isRemote ? undefined : codecId,
      codecName: isRemote ? undefined : codecName,
      codecSha256: isRemote ? undefined : codecSha256,
      label,
      hasCard: !!cardHtml,
      cardBytes,
      bundleBytes,
      qrVersion: shownQr?.version ?? null,
    };
    let view: RenderedView;
    try {
      view = chosen.renderer(renderCtx);
    } catch (err) {
      const fallback = matches.find((m) => m.id !== chosen.id && m.isGeneric);
      if (err instanceof NotFromCodec && source.kind === "json" && fallback) {
        chosen = fallback;
        state.activePluginId = chosen.id;
        view = chosen.renderer(renderCtx);
      } else {
        throw err;
      }
    }

    const json = fhirJsonActions("fhir-json", (activeBundle.entry ?? []).length, bundleBytes);
    const qrButton = shownQr
      ? `<p class="qr-open"><button type="button" class="small" data-qr-open aria-haspopup="dialog" aria-label="Show QR code">Show QR</button></p>`
      : "";
    const composeButton = `<button type="button" class="button small" id="pivot-compose" aria-label="Open in Compose (sign or link)">Compose →</button>`;
    const tabsHtml = pluginTabsHtml(matches, chosen.id);
    const subsettedHtml = view.html.includes('id="reduced-note"')
      ? ""
      : subsettedBannerHtml(activeBundle, { hasLinkedRecord: Boolean(record.shlink) && !isRemote });
    const safetyHtml = bundleSafetyBannersHtml(activeBundle, {
      skipFlags: Boolean(view.handlesFlags),
      skipDenyConsents: Boolean(view.handlesDenyConsents),
      directivesHref: view.html.includes('id="ips-directives"') ? "#ips-directives" : undefined,
    });
    const jumpHtml = autoSectionJumpNavHtml(view.html);
    const injectedAfterHeader = `${trustHtml}${shlHtml}${subsettedHtml}${safetyHtml}${tabsHtml}${jumpHtml}`;
    const bodyHtml = view.html.includes("</header>")
      ? view.html.replace(
          "</header>",
          () => `<div class="rec-actions">${json}${qrButton}${composeButton}</div></header>${injectedAfterHeader}`,
        )
      : `${injectedAfterHeader}<div class="rec-actions">${json}${qrButton}${composeButton}</div>${view.html}`;

    app.classList.remove("opening");
    if (view.hasDayPanel) {
      app.innerHTML =
        `<div class="vw"><div class="${recClass}">${untrustedBar}${bodyHtml}` +
        `<div class="after">${cardHtml}${nav}${openForm()}</div></div>` +
        `<aside id="day" class="daypanel" aria-label="One day" hidden></aside></div>${qrDialogHtml(shownQr)}`;
      document.body.classList.add("has-day");
    } else {
      app.innerHTML =
        `<div class="${recClass}">${untrustedBar}${bodyHtml}` +
        `<div class="after">${cardHtml}${nav}${openForm()}</div></div>${qrDialogHtml(shownQr)}`;
      document.body.classList.remove("has-day");
    }

    if (cardHtml && view.shareCaption) {
      void bindShare(
        app,
        "copy-link",
        shownQr,
        [view.shareCaption.caption, "Open with a phone camera"],
        view.shareCaption.filename,
      );
    }
    bindFhirJson(app, "fhir-json", activeText, view.downloadName);
    window.scrollTo(0, 0);
    view.onMount?.(app);
    if (restoreY != null) window.scrollTo(0, restoreY);
    else if (focusResult) app.querySelector<HTMLElement>("header.top h1")?.focus({ preventScroll: true });
  } catch (e) {
    current = null;
    console.error(e);
    showError(`Could not display this Bundle: ${(e as Error).message}`, "This Bundle could not be shown.");
  }
}

/* ---------- Live Actions: Embedded Link Resolution, 1-Bit Tamper Demo & Compose Handoff ---------- */

async function handleFetchShlink(): Promise<void> {
  if (!activeState?.record.shlink || activeState.shlLoading) return;
  const state = activeState;
  const passInput = document.getElementById("shl-passcode") as HTMLInputElement | null;
  const passcode = readShlPasscode(passInput);

  state.shlLoading = true;
  state.shlError = null;
  renderActive(false, null);

  try {
    const res = await resolveAndVerifyShlink(state.record.shlink!, {
      fetchFn: demoFetch,
      innerRawBody: state.record.innerRawBody,
      passcode,
    });
    if (res.resolvedFiles.length === 0) {
      state.shlError = "The SMART Health Link decrypted cleanly, but contained no readable FHIR Bundle or SHC2 card.";
      state.shlLoading = false;
      renderActive(false, null);
      return;
    }
    // D1/D2: NEVER hide linked records on signature, binding, or hash-list failure — display with loud/caution/positive treatment!
    state.resolvedShlink = res;
    state.viewMode = "remote";
    state.activePluginId = null; // re-score plugins on the resolved linked Bundle
    state.shlLoading = false;
    state.shlError = null;
    renderActive(true, null);
  } catch (e) {
    state.shlError = (e as Error).message;
    state.shlLoading = false;
    renderActive(false, null);
  }
}

/**
 * Flips 1 bit inside the signed/hashed region AND updates the trailing 2-byte SHA-256 check,
 * demonstrating that cryptographic ML-DSA-65 / hash-list checks detect alteration (not just the 2-byte check).
 */
function handleTamperOneBit(): void {
  const card = activeState?.record.card;
  const envelope = activeState?.record.envelope;
  if (!card || !envelope) return;
  const tampered = card.bytes.slice();
  if (tampered.length < 16) return;

  if (envelope.auth.kind === "inline-sig") {
    // Flip 1 bit inside the inline signature (ML-DSA-65 3,309 B or ES384 96 B, right before inner rawBody)
    const sigPos = Math.max(8, tampered.length - 2 - envelope.inner.rawBody.length - 10);
    tampered[sigPos] ^= 0x01;
  } else if (envelope.auth.kind === "hash-bucket") {
    // Flip 1 bit in the 16-byte salt (at offset 4 + issLen)
    const issLen = tampered[3] ?? 1;
    const saltPos = Math.min(4 + issLen, tampered.length - 3);
    tampered[saltPos] ^= 0x01;
  } else {
    tampered[Math.floor(tampered.length / 2)] ^= 0x01;
  }

  // Recompute trailing 2-byte check so the forged card reaches ML-DSA-65 / hash-list verification
  const body = tampered.subarray(0, tampered.length - 2);
  tampered.set(sha256Sync(body).subarray(0, 2), body.length);

  location.hash = toLinkText(tampered, "#").slice(1);
}

function handlePivotToCompose(): void {
  if (!activeState) {
    location.href = "../compose/?from=view";
    return;
  }
  const heading = app.querySelector<HTMLElement>("header.top h1")?.textContent?.trim() || undefined;
  const { handoff, targetUrl } = buildComposeHandoff(activeState, heading);
  writeComposeHandoff(handoff);
  location.href = targetUrl;
}

/* ---------- Global Events ---------- */

window.addEventListener("hashchange", () => void show(sourceFromLocation(location)));
let resizeTimer = 0;
window.addEventListener("resize", () => {
  clearTimeout(resizeTimer);
  resizeTimer = window.setTimeout(drawCharts, 120);
});
document.addEventListener("toggle", () => drawCharts(), true);

document.addEventListener("click", (ev) => {
  const t = ev.target as Element;

  const shc2Dl = t.closest<HTMLAnchorElement>("[data-shc2-download]");
  if (shc2Dl) {
    const file = activeLinkedFile(activeState?.resolvedShlink ?? null);
    const raw = file?.shc2RawBytes;
    if (raw) {
      revokeShc2BlobUrl();
      activeShc2BlobUrl = URL.createObjectURL(new Blob([new Uint8Array(raw)], { type: "application/shc2" }));
      shc2Dl.href = activeShc2BlobUrl;
    } else {
      ev.preventDefault();
    }
    return;
  }

  if (t.closest("#shl-fetch")) {
    void handleFetchShlink();
    return;
  }

  const fileBtn = t.closest<HTMLElement>("[data-shl-file]");
  if (fileBtn && activeState?.resolvedShlink) {
    const idx = Number(fileBtn.dataset.shlFile);
    if (Number.isInteger(idx) && idx >= 0 && idx < activeState.resolvedShlink.resolvedFiles.length) {
      activeState.resolvedShlink.activeIndex = idx;
      activeState.viewMode = "remote";
      activeState.activePluginId = null;
      renderActive(false, null);
    }
    return;
  }

  const modeBtn = t.closest<HTMLElement>("[data-shl-mode]");
  if (modeBtn && activeState) {
    const nextMode = modeBtn.dataset.shlMode === "remote" ? "remote" : "offline";
    if (activeState.viewMode !== nextMode) {
      activeState.viewMode = nextMode;
      activeState.activePluginId = null;
      renderActive(false, null);
    }
    return;
  }

  const tabBtn = t.closest<HTMLElement>("[data-plugin-tab]");
  if (tabBtn && activeState) {
    const nextId = tabBtn.dataset.pluginTab!;
    if (activeState.activePluginId !== nextId) {
      activeState.activePluginId = nextId;
      renderActive(false, null);
    }
    return;
  }

  if (t.closest("[data-clear-hash]")) {
    ev.preventDefault();
    location.hash = "";
    return;
  }
  if (t.closest("#pivot-compose, [data-pivot-compose]")) {
    handlePivotToCompose();
    return;
  }
  if (t.closest("[data-tamper-card]")) {
    handleTamperOneBit();
    return;
  }
  if (t.closest("[data-history-back]")) {
    history.back();
    return;
  }

  const dp = t.closest<HTMLElement>("[data-dp]");
  if (dp) {
    const k = dp.dataset.dp;
    if (k === "close") unpin();
    else {
      const key = k === "prev" ? "ArrowLeft" : k === "next" ? "ArrowRight" : k === "prevcycle" ? "ArrowUp" : "ArrowDown";
      const n = stepKey(key);
      if (n != null && n !== pinnedDay()) pin(n);
    }
    return;
  }

  const jump = t.closest<HTMLAnchorElement>("a[data-jump]");
  if (jump) {
    const target = document.getElementById(jump.dataset.jump!);
    if (target) {
      ev.preventDefault();
      target.scrollIntoView({ block: "start" });
      const h = target.querySelector<HTMLElement>("h2") ?? target;
      h.setAttribute("tabindex", "-1");
      h.focus({ preventScroll: true });
    }
    return;
  }

  const hashAnchor = t.closest<HTMLAnchorElement>('a[href^="#"]');
  if (hashAnchor) {
    const frag = hashAnchor.getAttribute("href")!.slice(1);
    if (frag && !frag.startsWith(SCHEME) && !frag.startsWith("sample=")) {
      const target = document.getElementById(frag);
      if (target) {
        ev.preventDefault();
        target.scrollIntoView({ block: "start" });
        const h = target.querySelector<HTMLElement>("h2") ?? target;
        h.setAttribute("tabindex", "-1");
        h.focus({ preventScroll: true });
        return;
      }
    }
  }

  if (t.closest("[data-qr-open]")) {
    (document.getElementById("qr-big") as HTMLDialogElement | null)?.showModal();
    return;
  }
  if (t.closest("[data-qr-close]")) {
    (document.getElementById("qr-big") as HTMLDialogElement | null)?.close();
    return;
  }
  if (t instanceof HTMLDialogElement && t.id === "qr-big") {
    t.close();
    return;
  }

  const a = t.closest<HTMLAnchorElement>('a[href^="#"]');
  if (a && current) history.replaceState({ ...(history.state ?? {}), y: Math.round(scrollY) }, "");

  if (t.closest("#show")) {
    const text = (document.getElementById("paste") as HTMLTextAreaElement).value.trim();
    const at = text.indexOf(SCHEME);
    if (at >= 0 && !text.startsWith("{")) {
      location.hash = SCHEME + text.slice(at + SCHEME.length).replace(/\s+/g, "");
      return;
    }
    history.replaceState(null, "", location.pathname + location.search);
    void show({ kind: "json", text }, true);
    return;
  }

  const hit = t.closest<HTMLElement>("[data-i]");
  if (hit && current && !hit.closest("#day")) pin(+hit.getAttribute("data-i")!, hit);
});

const canHover = matchMedia("(hover: hover)").matches;
document.addEventListener("mouseover", (ev) => {
  if (!canHover || !current) return;
  const t = ev.target as Element;
  if (t.closest("#day")) return;
  const hit = t.closest<HTMLElement>("[data-i]");
  if (hit) preview(+hit.getAttribute("data-i")!);
  else endPreview();
});

document.addEventListener("keydown", (ev) => {
  if (!current) return;
  const t = ev.target as HTMLElement;
  const onCell = !!t.closest?.("[data-i]") && !t.closest("#day");
  if (ev.key === "Escape" && isPinned()) {
    ev.preventDefault();
    unpin();
    return;
  }
  if ((ev.key === "Enter" || ev.key === " ") && onCell) {
    ev.preventDefault();
    pin(+t.closest<HTMLElement>("[data-i]")!.getAttribute("data-i")!, t);
    return;
  }
  if (!isPinned() || (!onCell && !t.closest("#day"))) return;
  const n = stepKey(ev.key);
  if (n != null) {
    ev.preventDefault();
    pin(n, onCell ? t : null);
  }
});

document.addEventListener("dragover", (ev) => ev.preventDefault());
document.addEventListener("drop", async (ev) => {
  ev.preventDefault();
  const f = ev.dataTransfer?.files?.[0];
  const text = f ? await f.text() : ev.dataTransfer?.getData("text/plain");
  if (text) {
    history.replaceState(null, "", location.pathname + location.search);
    void show({ kind: "json", text }, true);
  }
});

void show(sourceFromLocation(location));
