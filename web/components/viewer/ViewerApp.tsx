import { useEffect, useMemo, useRef } from "react";
import { writeComposeHandoff } from "../../site/shared/demo-store.ts";
import { bytesToDigits, digitsToBytes, toLinkText } from "../../../src/transport.ts";
import { SAMPLE_CARDS, sourceFromLocation } from "../../core/viewer/load.ts";
import type { LinkedRecordKpi, RenderContext } from "../../core/viewer/renderers.ts";
import {
  activeLinkedFile,
  buildComposeHandoff,
  computeCardQr,
  createTamperedCardBytes,
  isViewingLoud,
  sampleTitle,
} from "../../core/viewer/state.ts";
import { normalizePasteToSource, useViewerStore, viewerStore } from "../../stores/viewer-store.ts";
import { SiteLayout } from "../SiteLayout.tsx";
import { CardHost, resolveCardHost } from "./CardHost.tsx";
import { CardQrSection, FhirJsonActions, QrDialog } from "./CardQrSection.tsx";
import { LandingView, OpenRecordForm, SampleNav } from "./LandingView.tsx";
import { BundleSafetyBanners, PluginTabs, SubsettedBanner } from "./SafetyBanners.tsx";
import { ShlinkPanel } from "./ShlinkPanel.tsx";
import { CardAuthBanner, TrustBanner } from "./TrustBanner.tsx";

const count = new Intl.NumberFormat("en-US");

function siteRootUrl(): string {
  return typeof location !== "undefined"
    ? new URL("../", location.href).href.replace(/#.*$/, "")
    : "https://lab.smarthealth.cards/";
}

export function fileBytesToOpenPayload(bytes: Uint8Array): string {
  let i = 0;
  while (i < bytes.length && (bytes[i] === 0x20 || bytes[i] === 0x09 || bytes[i] === 0x0a || bytes[i] === 0x0d)) {
    i++;
  }
  const first = bytes[i];
  if (first === 0x7b || first === 0x5b || first === 0x73 || first === 0x68) {
    try {
      const decoded = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
      const trimmed = decoded.trimStart();
      if (trimmed.startsWith("{") || trimmed.includes("shc2:/")) {
        return decoded;
      }
    } catch {
      // Binary .shc2 card whose first byte happened to collide with ASCII
    }
  }
  return toLinkText(bytes, "");
}

export function ViewerApp() {
  const status = useViewerStore((s) => s.status);
  const active = useViewerStore((s) => s.active);
  const error = useViewerStore((s) => s.error);
  const qrDialogOpen = useViewerStore((s) => s.qrDialogOpen);
  const focusNonce = useViewerStore((s) => s.focusNonce);
  const setQrDialogOpen = useViewerStore((s) => s.setQrDialogOpen);
  const setActivePluginId = useViewerStore((s) => s.setActivePluginId);
  /** Switch between the clinical view and the inspector, landing at the top of the new view. */
  const switchView = (id: string) => {
    setActivePluginId(id);
    if (typeof window !== "undefined") window.scrollTo({ top: 0 });
  };

  const appRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const boot = () => void viewerStore.getState().loadSource(sourceFromLocation(location));
    boot();
    window.addEventListener("hashchange", boot);

    const onDragOver = (ev: DragEvent) => ev.preventDefault();
    const onDrop = async (ev: DragEvent) => {
      ev.preventDefault();
      const f = ev.dataTransfer?.files?.[0];
      if (f) {
        const bytes = new Uint8Array(await f.arrayBuffer());
        if (bytes.length > 0) {
          const payload = fileBytesToOpenPayload(bytes);
          const norm = normalizePasteToSource(payload);
          if (norm.kind === "hash") {
            location.hash = norm.hash;
          } else {
            history.replaceState(null, "", location.pathname + location.search);
            void viewerStore.getState().loadSource({ kind: "json", text: norm.text }, true);
          }
        }
        return;
      }
      const text = ev.dataTransfer?.getData("text/plain");
      if (text) {
        const norm = normalizePasteToSource(text);
        if (norm.kind === "hash") {
          location.hash = norm.hash;
        } else {
          history.replaceState(null, "", location.pathname + location.search);
          void viewerStore.getState().loadSource({ kind: "json", text: norm.text }, true);
        }
      }
    };
    document.addEventListener("dragover", onDragOver);
    document.addEventListener("drop", onDrop);
    return () => {
      window.removeEventListener("hashchange", boot);
      document.removeEventListener("dragover", onDragOver);
      document.removeEventListener("drop", onDrop);
    };
  }, []);

  useEffect(() => {
    if (status === "error") {
      window.scrollTo(0, 0);
      document.getElementById("error")?.focus({ preventScroll: true });
    } else if (status === "ready") {
      window.scrollTo(0, 0);
      if (focusNonce > 0) {
        appRef.current?.querySelector<HTMLElement>("header.top h1, h1")?.focus({ preventScroll: true });
      }
    } else if (status === "landing" && focusNonce > 0) {
      appRef.current?.querySelector<HTMLElement>("h1")?.focus({ preventScroll: true });
    }
  }, [status, active?.record, active?.viewMode, focusNonce]);

  const handleOpenText = (raw: string) => {
    const norm = normalizePasteToSource(raw);
    if (norm.kind === "hash") {
      location.hash = norm.hash;
      return;
    }
    history.replaceState(null, "", location.pathname + location.search);
    void viewerStore.getState().loadSource({ kind: "json", text: norm.text }, true);
  };

  const handleTamper = () => {
    if (!active) return;
    const tampered = createTamperedCardBytes(active);
    if (!tampered) return;
    location.hash = toLinkText(tampered, "#").slice(1);
  };

  const handlePivotCompose = () => {
    if (!active) {
      location.href = "../compose/?from=view";
      return;
    }
    const heading = appRef.current?.querySelector<HTMLElement>("header.top h1")?.textContent?.trim() || undefined;
    const { handoff, targetUrl } = buildComposeHandoff(active, heading);
    writeComposeHandoff(handoff);
    location.href = targetUrl;
  };

  const viewModel = useMemo(() => {
    if (status !== "ready" || !active) return null;
    const { source, record, resolvedShlink, viewMode } = active;
    const { card, shlink } = record;
    const file = activeLinkedFile(resolvedShlink);
    const isRemote = viewMode === "remote" && Boolean(file);
    const activeBundle = isRemote ? file!.bundle : record.bundle;
    const activeText = isRemote ? file!.text : record.text;
    const isLoud = isViewingLoud(active);

    const codecName =
      source.kind === "shc2" && card
        ? card.codecName
        : source.kind === "sample"
          ? "cycle-log"
          : undefined;
    const codecId = source.kind === "shc2" && card ? (card.codecId ?? undefined) : undefined;
    const codecSha256 = source.kind === "shc2" && card ? card.codecSha256 : undefined;

    const sampleCard = source.kind === "sample" ? SAMPLE_CARDS.get(source.name) : undefined;
    const cardRawBytes = sampleCard
      ? digitsToBytes(sampleCard.digits)
      : source.kind === "shc2" && card
        ? card.bytes
        : null;
    const cardBundleBytes = sampleCard
      ? sampleCard.bundleBytes
      : source.kind === "shc2" && card
        ? card.bundleBytes
        : 0;
    const opened: "" | "qr" | "link" =
      source.kind === "shc2" ? (source.digits.startsWith("b/") ? "link" : "qr") : "";

    const qr = cardRawBytes ? computeCardQr(cardRawBytes, siteRootUrl()) : null;
    const cardBytes = sampleCard
      ? sampleCard.cardBytes
      : source.kind === "shc2" && card
        ? card.cardBytes
        : undefined;
    const bundleBytes = activeText ? new TextEncoder().encode(activeText).length : 0;
    const activeDigits =
      source.kind === "shc2"
        ? source.digits.startsWith("b/") && card
          ? bytesToDigits(card.bytes)
          : source.digits
        : undefined;

    if (!activeBundle && shlink) {
      return {
        kind: "link-only" as const,
        isRemote,
        file,
        shlink,
        card,
        activeText,
        bundleBytes,
        isLoud,
        codecName,
        cardRawBytes,
        cardBundleBytes,
        opened,
        qr,
        activeDigits,
      };
    }

    const title = source.kind === "sample" ? sampleTitle(source.name) : "";
    let label: string;
    if (isRemote && file) {
      const codecPart = file.remoteCodecName ? ` via ${file.remoteCodecName}` : "";
      label = `Decrypted linked record (${count.format(bundleBytes)} B FHIR${codecPart})`;
    } else if (source.kind === "sample") {
      label = `Sample record "${source.name}"${title ? `: ${title}` : ""}`;
    } else if (source.kind === "shc2" && card) {
      label = `Decoded locally from ${count.format(card.cardBytes)} B card (${card.codecName}, ${Math.max(1, Math.round(card.milliseconds))} ms)`;
    } else {
      label = "Opened from pasted or dropped FHIR JSON in this browser";
    }

    const fmtRemoteSize = (b: number) =>
      b >= 10_000 ? `${(b / 1000).toFixed(1)} KB` : `${count.format(b)} B`;
    const linkedKpi: LinkedRecordKpi | undefined =
      isRemote && file
        ? (() => {
            const codecBit = file.remoteCodecName ? ` · ${file.remoteCodecName}` : "";
            if (file.trust.loud) {
              return {
                sizeLabel: fmtRemoteSize(bundleBytes),
                detail: `✕ Verification failed${codecBit}`,
                tone: "alert",
              };
            }
            if (file.trust.kind === "linked-signed-bound" && file.verifiedShc2) {
              return {
                sizeLabel: fmtRemoteSize(bundleBytes),
                detail: `✓ ${file.verifiedShc2.algName} verified${codecBit}`,
                tone: "ok",
              };
            }
            if (file.trust.kind === "linked-hash-listed-ok") {
              return {
                sizeLabel: fmtRemoteSize(bundleBytes),
                detail: `✓ ${file.hashListAuth?.algName ?? "Hash-list"} verified${codecBit}`,
                tone: "ok",
              };
            }
            return {
              sizeLabel: fmtRemoteSize(bundleBytes),
              detail: `AES-256-GCM decrypted${codecBit}`,
              tone: "accent",
            };
          })()
        : undefined;

    const renderCtx: RenderContext = {
      source,
      bundle: activeBundle,
      text: activeText,
      codecId: isRemote ? (file?.remoteCodecId ?? undefined) : codecId,
      codecName: isRemote ? undefined : codecName,
      codecSha256: isRemote ? file?.remoteCodecSha256 : codecSha256,
      label,
      hasCard: !isRemote && Boolean(cardRawBytes),
      cardBytes: isRemote ? undefined : cardBytes,
      bundleBytes,
      qrVersion: isRemote ? null : (qr?.version ?? null),
      linkedKpi,
    };

    try {
      const resolution = resolveCardHost(
        renderCtx,
        active.activePluginId,
        isRemote ? undefined : codecName,
      );
      return {
        kind: "bundle" as const,
        isRemote,
        file,
        shlink,
        card,
        activeBundle,
        activeText,
        bundleBytes,
        isLoud,
        codecName,
        cardRawBytes,
        cardBundleBytes,
        opened,
        qr,
        activeDigits,
        renderCtx,
        resolution,
      };
    } catch (e) {
      return {
        kind: "render-error" as const,
        message: `Could not display this Bundle: ${(e as Error).message}`,
      };
    }
  }, [status, active]);

  return (
    <SiteLayout current="viewer" root="../">
      <div id="app" ref={appRef} className={status === "loading" ? "opening" : undefined}>
        {status === "loading" && (
          <p className="note" role="status">
            Opening and verifying record locally…
          </p>
        )}

        {status === "landing" && <LandingView onOpenText={handleOpenText} />}

        {status === "error" && error && (
          <>
            <div className="pagehead">
              <h1>Viewer</h1>
            </div>
            <div className="error" role="alert" tabIndex={-1} id="error">
              <p>
                <b>{error.heading}</b>
              </p>
              <p>{error.message}</p>
              {error.advice && <p>{error.advice}</p>}
              {error.auth && error.auth.kind !== "unsigned" && (
                <CardAuthBanner
                  auth={error.auth}
                  offlineBundle={null}
                  sourceKind="shc2"
                />
              )}
            </div>
            <SampleNav />
            <OpenRecordForm onOpenText={handleOpenText} />
          </>
        )}

        {viewModel?.kind === "render-error" && (
          <>
            <div className="pagehead">
              <h1>Viewer</h1>
            </div>
            <div className="error" role="alert" tabIndex={-1} id="error">
              <p>
                <b>This Bundle could not be shown.</b>
              </p>
              <p>{viewModel.message}</p>
            </div>
            <SampleNav />
            <OpenRecordForm onOpenText={handleOpenText} />
          </>
        )}

        {viewModel?.kind === "link-only" && active && (
          <>
            <div className={viewModel.isLoud ? "rec rec-untrusted" : "rec"}>
              {viewModel.isLoud && (
                <div className="untrusted-bar" role="note">
                  Untrusted record — shown for inspection only
                </div>
              )}
              <header className="top">
                <p className="codec-head-tags">
                  <span className="tag">
                    {viewModel.isRemote ? "Linked Record" : "Link-Only Card"}
                  </span>
                  {viewModel.codecName && <span className="tag">{viewModel.codecName}</span>}
                </p>
                <h1 tabIndex={-1}>{viewModel.shlink.label ?? "Embedded SMART Health Link"}</h1>
                <p className="meta">
                  {viewModel.isRemote && viewModel.file?.decodeError
                    ? `Linked record could not be decoded: ${viewModel.file.decodeError}`
                    : viewModel.card
                      ? `Link-only card (${count.format(viewModel.card.cardBytes)} B), decoded locally by ${viewModel.card.codecName} in ${Math.max(1, Math.round(viewModel.card.milliseconds))} ms`
                      : "Linked record"}
                </p>
                <div className="rec-actions">
                  <FhirJsonActions
                    entries={0}
                    bytes={viewModel.bundleBytes}
                    text={viewModel.activeText}
                    downloadName={`${viewModel.codecName ?? "link-card"}.json`}
                  />
                  {viewModel.qr && (
                    <p className="qr-open">
                      <button
                        type="button"
                        className="small"
                        data-qr-open
                        aria-haspopup="dialog"
                        aria-label="Show QR code"
                        onClick={() => setQrDialogOpen(true)}
                      >
                        Show QR
                      </button>
                    </p>
                  )}
                  <button
                    type="button"
                    className="small"
                    data-pivot-compose=""
                    aria-label="Open this record in Card Composer"
                    onClick={handlePivotCompose}
                  >
                    Open in Composer
                  </button>
                </div>
              </header>

              <TrustBanner state={active} onTamper={handleTamper} />
              <ShlinkPanel state={active} />

              {viewModel.isRemote && viewModel.file?.decodeError && (
                <div className="error" role="alert">
                  <p>
                    <strong>Linked record could not be decoded:</strong>{" "}
                    {viewModel.file.decodeError}
                  </p>
                </div>
              )}

              <div className="after">
                {viewModel.cardRawBytes && (
                  <CardQrSection
                    bytes={viewModel.cardRawBytes}
                    bundleBytes={viewModel.cardBundleBytes}
                    opened={viewModel.opened}
                    siteRootUrl={siteRootUrl()}
                    qr={viewModel.qr}
                    shareCaption={{
                      caption: viewModel.shlink.label ?? "SMART Health Cards Lab Link",
                      filename: "shlink-card-qr.png",
                    }}
                  />
                )}
                <section className="explore-bar" aria-label="Explore this record">
                  <p className="note">
                    Want to modify, re-encode, or sign this link card in Composer?
                  </p>
                  <div className="explore-bar-actions">
                    <button
                      type="button"
                      className="button small"
                      id="pivot-compose"
                      aria-label="Edit this record in Card Composer"
                      onClick={handlePivotCompose}
                    >
                      Open in Card Composer →
                    </button>
                  </div>
                </section>
                <SampleNav
                  active={active.source.kind === "sample" ? active.source.name : undefined}
                  codecName={viewModel.codecName}
                  activeDigits={viewModel.activeDigits}
                />
                <OpenRecordForm onOpenText={handleOpenText} />
              </div>
            </div>
            <QrDialog qr={viewModel.qr} open={qrDialogOpen} onClose={() => setQrDialogOpen(false)} />
          </>
        )}

        {viewModel?.kind === "bundle" && active && (() => {
          const { matches, pluginId } = viewModel.resolution;
          const genericMatch = matches.find((m) => m.isGeneric);
          const onGeneric = !genericMatch || pluginId === genericMatch.id;
          const primaryClinical = matches.find((m) => !m.isGeneric);

          const recActions = (
            <>
              {!onGeneric && genericMatch && (
                <button
                  type="button"
                  className="small"
                  data-plugin-tab={genericMatch.id}
                  aria-label="Inspect all FHIR resources"
                  onClick={() => switchView(genericMatch.id)}
                >
                  FHIR Inspector
                </button>
              )}
              {onGeneric && primaryClinical && (
                <button
                  type="button"
                  className="small"
                  data-plugin-tab={primaryClinical.id}
                  onClick={() => switchView(primaryClinical.id)}
                >
                  ← {primaryClinical.label}
                </button>
              )}
              <FhirJsonActions
                entries={(viewModel.activeBundle.entry ?? []).length}
                bytes={viewModel.bundleBytes}
                text={viewModel.activeText}
                downloadName={viewModel.resolution.downloadName}
              />
              {viewModel.qr && (
                <p className="qr-open">
                  <button
                    type="button"
                    className="small"
                    data-qr-open
                    aria-haspopup="dialog"
                    aria-label="Show QR code"
                    onClick={() => setQrDialogOpen(true)}
                  >
                    {viewModel.isRemote ? "Show Card QR" : "Show QR"}
                  </button>
                </p>
              )}
              <button
                type="button"
                className="small"
                data-pivot-compose=""
                aria-label="Open this record in Card Composer"
                onClick={handlePivotCompose}
              >
                Open in Composer
              </button>
            </>
          );

          const afterHeader = (
            <>
              <TrustBanner state={active} onTamper={handleTamper} />
              <ShlinkPanel state={active} />
              <SubsettedBanner
                bundle={viewModel.activeBundle}
                hasLinkedRecord={Boolean(active.record.shlink) && !viewModel.isRemote}
                skip={viewModel.resolution.hasReducedNote}
              />
              <BundleSafetyBanners
                bundle={viewModel.activeBundle}
                skipFlags={viewModel.resolution.handlesFlags}
                skipDenyConsents={viewModel.resolution.handlesDenyConsents}
                directivesHref={viewModel.resolution.hasIpsDirectives ? "#ips-directives" : undefined}
              />
              <PluginTabs
                matches={viewModel.resolution.matches}
                activeId={viewModel.resolution.pluginId}
                onSelect={switchView}
              />
            </>
          );

          const recBody = (
            <div className={viewModel.isLoud ? "rec rec-untrusted" : "rec"}>
              {viewModel.isLoud && (
                <div className="untrusted-bar" role="note">
                  Untrusted record — shown for inspection only
                </div>
              )}
              <CardHost
                ctx={viewModel.renderCtx}
                resolution={viewModel.resolution}
                recActions={recActions}
                afterHeader={afterHeader}
              />
              <div className="after">
                {viewModel.cardRawBytes && (
                  <CardQrSection
                    bytes={viewModel.cardRawBytes}
                    bundleBytes={viewModel.cardBundleBytes}
                    opened={viewModel.opened}
                    siteRootUrl={siteRootUrl()}
                    qr={viewModel.qr}
                    shareCaption={viewModel.resolution.shareCaption}
                  />
                )}
                <section className="explore-bar" aria-label="Explore this record">
                  {(() => {
                    const { matches, pluginId } = viewModel.resolution;
                    const genericMatch = matches.find((m) => m.isGeneric);
                    const onGeneric = !genericMatch || pluginId === genericMatch.id;
                    const clinical = matches.find((m) => !m.isGeneric);
                    return (
                      <>
                        <p className="note">
                          {onGeneric
                            ? "Re-encode, re-sign, or trim this record in Card Composer."
                            : "See every FHIR resource in this record, or re-encode and sign it in Card Composer."}
                        </p>
                        <div className="explore-bar-actions">
                          {!onGeneric && genericMatch && (
                            <button
                              type="button"
                              className="button small"
                              data-plugin-tab={genericMatch.id}
                              onClick={() => switchView(genericMatch.id)}
                            >
                              Inspect all FHIR resources
                            </button>
                          )}
                          {onGeneric && clinical && (
                            <button
                              type="button"
                              className="button small"
                              data-plugin-tab={clinical.id}
                              onClick={() => switchView(clinical.id)}
                            >
                              ← Back to {clinical.label}
                            </button>
                          )}
                        </div>
                      </>
                    );
                  })()}
                  <div className="explore-bar-actions">
                    <button
                      type="button"
                      className="button small"
                      id="pivot-compose"
                      aria-label="Edit this record in Card Composer"
                      onClick={handlePivotCompose}
                    >
                      Open in Card Composer →
                    </button>
                  </div>
                </section>
                <SampleNav
                  active={active.source.kind === "sample" ? active.source.name : undefined}
                  codecName={viewModel.codecName}
                  activeDigits={viewModel.activeDigits}
                />
                <OpenRecordForm onOpenText={handleOpenText} />
              </div>
            </div>
          );

          return (
            <>
              {viewModel.resolution.hasDayPanel ? (
                <div className="vw">
                  {recBody}
                  <aside id="day" className="daypanel" aria-label="One day" hidden />
                </div>
              ) : (
                recBody
              )}
              <QrDialog
                qr={viewModel.qr}
                open={qrDialogOpen}
                onClose={() => setQrDialogOpen(false)}
              />
            </>
          );
        })()}
      </div>
    </SiteLayout>
  );
}
