import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { writeComposeHandoff } from "../../site/shared/demo-store.ts";
import type { QrCode } from "../../../src/qr.ts";
import { bytesToDigits, toLinkText } from "../../../src/transport.ts";
import {
  formatTransferBytes,
  formatTransferRatio,
  sourceFromLocation,
  type LegacyUpgradeInfo,
  type LoadProgress,
  type LoadStage,
  type MerkleDecodeTelemetry,
} from "../../core/viewer/load.ts";
import type { LinkedRecordKpi, RenderContext } from "../../core/viewer/renderers.ts";
import {
  activeLinkedFile,
  buildComposeHandoff,
  computeCardQr,
  createTamperedCardBytes,
  isViewingLoud,
} from "../../core/viewer/state.ts";
import { normalizePasteToSource, useViewerStore, viewerStore } from "../../stores/viewer-store.ts";
import { SiteLayout } from "../SiteLayout.tsx";
import { CardHost, resolveCardHost } from "./CardHost.tsx";
import { CardQrSection, FhirJsonActions, QrDialog } from "./CardQrSection.tsx";
import { LandingView, OpenRecordForm, SampleNav } from "./LandingView.tsx";
import { BundleSafetyBanners, PluginTabs } from "./SafetyBanners.tsx";
import { ProvenanceBar } from "./ShlinkPanel.tsx";
import { CardAuthBanner, Shc2DownloadLink } from "./TrustBanner.tsx";

const count = new Intl.NumberFormat("en-US");

function siteRootUrl(): string {
  return typeof location !== "undefined"
    ? new URL("../", location.href).href.replace(/#.*$/, "")
    : "https://lab.smarthealth.cards/";
}

const fmtSize = (b: number) => (b >= 10_000 ? `${(b / 1000).toFixed(1)} KB` : `${count.format(b)} B`);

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

/* ---------- The record's instrument cluster: telemetry chip, QR & Share, Inspect FHIR ▾ ---------- */

/** Transport telemetry, e.g. `ips-full · 1,496 B · V29-L (62×)`; the tail hides on a phone. */
function TelemetryChip({ head, size, tail }: { head: string; size: string; tail?: string }) {
  return (
    <span className="tele-chip" title={[head, size, tail].filter(Boolean).join(" · ")}>
      <span className="tele-head">{head}</span>
      <span aria-hidden="true"> · </span>
      <span>{size}</span>
      {tail && <span className="tele-tail"> · {tail}</span>}
    </span>
  );
}

/** A `<details>` popover that closes on an outside click or Escape. */
function InspectMenu({ children }: { children: ReactNode }) {
  const ref = useRef<HTMLDetailsElement>(null);
  useEffect(() => {
    const onDoc = (e: MouseEvent) => {
      const d = ref.current;
      if (d?.open && !d.contains(e.target as Node)) d.open = false;
    };
    const onKey = (e: KeyboardEvent) => {
      const d = ref.current;
      if (e.key === "Escape" && d?.open) {
        d.open = false;
        d.querySelector<HTMLElement>("summary")?.focus();
      }
    };
    document.addEventListener("click", onDoc);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("click", onDoc);
      document.removeEventListener("keydown", onKey);
    };
  }, []);
  return (
    <details className="inspect-menu" ref={ref}>
      <summary aria-label="Inspect FHIR: inspector, JSON, downloads and Composer">
        Inspect<span className="lbl-wide">FHIR</span>
        <svg width="10" height="10" viewBox="0 0 10 10" aria-hidden="true">
          <path d="M2 3.5 5 6.5 8 3.5" fill="none" stroke="currentColor" strokeWidth="1.6" />
        </svg>
      </summary>
      <div className="inspect-menu-panel" role="group" aria-label="Inspect FHIR">
        {children}
      </div>
    </details>
  );
}

function QrIcon() {
  return (
    <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true">
      <rect x="2" y="2" width="4.5" height="4.5" rx="0.8" />
      <rect x="9.5" y="2" width="4.5" height="4.5" rx="0.8" />
      <rect x="2" y="9.5" width="4.5" height="4.5" rx="0.8" />
      <path d="M9.5 9.5h2v2M14 9.5v4.5h-4.5" />
    </svg>
  );
}

function InstrumentCluster({
  telemetry,
  qr,
  hasCard,
  qrLabel = "QR & Share",
  onOpenQr,
  extra,
  menu,
}: {
  telemetry: ReactNode;
  qr: QrCode | null;
  hasCard: boolean;
  qrLabel?: string;
  onOpenQr: () => void;
  extra?: ReactNode;
  menu: ReactNode;
}) {
  return (
    <>
      <div className="tele-row">
        {telemetry}
        {extra}
      </div>
      <div className="tool-row">
        {qr ? (
          <button
            type="button"
            className="small tool-btn"
            data-qr-open
            aria-haspopup="dialog"
            aria-label="Show QR code"
            onClick={onOpenQr}
          >
            <QrIcon />
            <span>{qrLabel}</span>
          </button>
        ) : hasCard ? (
          <button
            type="button"
            className="small tool-btn"
            onClick={() => document.getElementById("card")?.scrollIntoView({ block: "start" })}
          >
            Share link
          </button>
        ) : null}
        <InspectMenu>{menu}</InspectMenu>
      </div>
    </>
  );
}

function ComposeButton({ onClick }: { onClick: () => void }) {
  return (
    <button
      type="button"
      className="small"
      data-pivot-compose=""
      aria-label="Open this record in Card Composer"
      onClick={onClick}
    >
      Open in Composer
    </button>
  );
}

const STAGE_ORDER: Record<LoadStage, number> = {
  parsing: 0,
  "verifying-auth": 1,
  "downloading-codec": 2,
  "verifying-codec": 2,
  "compiling-codec": 3,
  "hydrating-packs": 3,
  decoding: 3,
};

function LoadingProgressCard({ progress }: { progress: LoadProgress | null }) {
  const p: LoadProgress = progress ?? {
    stage: "parsing",
    label: "Opening and verifying record locally",
    detail: "Preparing card envelope…",
    percent: null,
  };
  const activeRank = p.isMerkle && p.stage === "decoding" ? 4 : STAGE_ORDER[p.stage];
  const pct = p.percent !== null ? Math.max(0, Math.min(100, Math.round(p.percent))) : null;

  const transferLabel =
    p.loadedBytes !== undefined && (p.loadedBytes > 0 || (p.totalBytes !== undefined && p.totalBytes !== null && p.totalBytes > 0))
      ? formatTransferRatio(p.loadedBytes, p.totalBytes ?? null)
      : p.totalBytes && p.totalBytes > 0
        ? formatTransferBytes(p.totalBytes)
        : undefined;

  const badgeParts: string[] = [];
  if (p.codecName) badgeParts.push(p.codecName);
  if (transferLabel) {
    badgeParts.push(transferLabel);
  } else if (p.cardBytes) {
    badgeParts.push(`${count.format(p.cardBytes)} B card`);
  }

  const steps: { rank: number; label: string; sub?: string }[] = p.isMerkle
    ? [
        { rank: 0, label: "Parse envelope" },
        ...(p.hasAuth ? [{ rank: 1, label: "Verify signature" }] : []),
        {
          rank: 2,
          label: p.fromCache && p.stage === "downloading-codec" ? "MKV1 packs cached & verified" : "Fetch & verify MKV1 packs",
          sub:
            p.stage === "downloading-codec"
              ? transferLabel ?? p.stepSub
              : undefined,
        },
        {
          rank: 3,
          label: p.stage === "compiling-codec" ? "Initialize decoder Worker" : "Load packs in Worker",
          sub:
            p.stage === "hydrating-packs" || p.stage === "compiling-codec"
              ? p.stepSub
              : undefined,
        },
        {
          rank: 4,
          label: "Decode card in Worker",
        },
      ]
    : [
        { rank: 0, label: "Parse envelope" },
        ...(p.hasAuth ? [{ rank: 1, label: "Verify signature" }] : []),
        {
          rank: 2,
          label: p.fromCache ? "Codec cached & verified" : "Fetch & verify codec",
          sub:
            p.stage === "downloading-codec" && transferLabel
              ? transferLabel
              : p.stage === "verifying-codec"
                ? "SHA-256 + audit"
                : undefined,
        },
        {
          rank: 3,
          label: p.stage === "compiling-codec" ? "Compile WebAssembly" : "Decode locally in Worker",
        },
      ];

  return (
    <section className="load-card" role="status" aria-live="polite" aria-busy="true">
      <div className="load-head">
        <div className="load-title-row">
          <span className="load-pulse" aria-hidden="true" />
          <h2 className="load-title">{p.label}</h2>
        </div>
        {badgeParts.length > 0 && <span className="load-chip">{badgeParts.join(" · ")}</span>}
      </div>

      <div
        className={pct === null ? "load-track is-indeterminate" : "load-track"}
        role="progressbar"
        aria-label={p.label}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={pct ?? undefined}
      >
        <div
          className="load-fill"
          style={pct !== null ? { width: `${pct}%` } : undefined}
        />
      </div>

      <div className="load-meta">
        <span className="load-detail">{p.detail ?? "Working locally in your browser…"}</span>
        {pct !== null && <span className="load-pct">{pct}%</span>}
      </div>

      <ol className="load-steps" aria-label="Decoding stages">
        {steps.map((s) => {
          const state = activeRank > s.rank ? "done" : activeRank === s.rank ? "active" : "pending";
          return (
            <li key={s.rank} className={`load-step is-${state}`}>
              <span className="load-step-icon" aria-hidden="true">
                {state === "done" ? "✓" : state === "active" ? "●" : "○"}
              </span>
              <span className="load-step-label">{s.label}</span>
              {s.sub && <span className="load-step-sub">{s.sub}</span>}
            </li>
          );
        })}
      </ol>

      <p className="load-foot">
        100% local in your browser — sandboxed WebAssembly, zero server uploads.
      </p>
    </section>
  );
}

function LegacyUpgradeBanner({ upgrade }: { upgrade: LegacyUpgradeInfo }) {
  return (
    <section
      className="legacy-upgrade-bar"
      role="note"
      aria-label="Legacy v0 demo QR compatibility notice"
      data-legacy-upgrade=""
    >
      <span className="legacy-upgrade-badge">Legacy v0 Demo QR</span>
      <span className="legacy-upgrade-text">
        Legacy v0 demo QR recognized (<code>{upgrade.legacyCodec}</code> / <code>{upgrade.sampleName}</code>) →
        decoded via equivalent FHIR Codec card · old{" "}
        <strong>{count.format(upgrade.legacyBytes)} B</strong> → new{" "}
        <strong>{count.format(upgrade.merkleBytes)} B</strong>
      </span>
    </section>
  );
}

function MerkleTelemetryBar({ telemetry }: { telemetry: MerkleDecodeTelemetry }) {
  const [open, setOpen] = useState(false);
  const rawLabel = telemetry.manifestId ?? "Base";
  const packSlug = rawLabel.replace(/-v\d+$/i, "");
  const isBase = !telemetry.manifestId || packSlug === "a0-baseline" || packSlug === "shc2-a0-baseline";
  const packPageHref = isBase
    ? "../packs/"
    : `../codecs/${packSlug === "ips-eu" ? "ips-full" : packSlug}/`;
  const inspectorHref = telemetry.manifestHash
    ? `../packs/inspector/#${telemetry.manifestHash}`
    : "../packs/inspector/";
  const decodeMs = Math.max(1, Math.round(telemetry.milliseconds));
  return (
    <section className="merkle-tele-bar" aria-label="FHIR Codec decode details">
      <div className="merkle-tele-main">
        <span>
          Decoded locally with{" "}
          <a className="merkle-manifest-link" href={packPageHref}>
            {isBase ? "Base Pack" : `${packSlug} Pack`}
          </a>
        </span>
        <span className="merkle-tele-sep" aria-hidden="true">·</span>
        <span>
          {telemetry.bytesFetched > 0
            ? `${formatTransferBytes(telemetry.bytesFetched)} fetched`
            : "Cached locally"}
        </span>
        <span className="merkle-tele-sep" aria-hidden="true">·</span>
        <span className="merkle-tele-ms">{decodeMs} ms</span>
        <span className="merkle-tele-sep" aria-hidden="true">·</span>
        <button
          type="button"
          className="merkle-tele-toggle"
          aria-expanded={open}
          onClick={() => setOpen((v) => !v)}
        >
          Details
          <svg className="merkle-tele-caret" viewBox="0 0 12 12" aria-hidden="true" focusable="false">
            <path d="M3 4.5 6 7.5 9 4.5" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
        </button>
      </div>
      {open && (
        <div className="merkle-tele-drawer">
          <span>
            {isBase || !telemetry.manifestHash ? (
              <>This card names the Base Pack with a single <code>0x00</code> byte in its header.</>
            ) : (
              <>
                This card names its Pack in its header by the SHA-256 of the Pack manifest:{" "}
                <code className="merkle-tele-hash">{telemetry.manifestHash}</code>
              </>
            )}
          </span>
          <span>
            The manifest lists {telemetry.objectCount} {telemetry.objectCount === 1 ? "piece" : "pieces"}; each was
            checked against its SHA-256 ({telemetry.cacheHits} already cached).{" "}
            <a className="merkle-manifest-link" href={isBase ? inspectorHref : `${packPageHref}#contents`}>
              What&apos;s in this Pack →
            </a>
          </span>
        </div>
      )}
    </section>
  );
}

export function ViewerApp() {
  const status = useViewerStore((s) => s.status);
  const progress = useViewerStore((s) => s.progress);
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
    // Preload the single fixed shc2-merkle-decode.wasm once (zero per-card arbitrary WASM loading)
    void viewerStore.getState().preloadMerkleDecoder();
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

    const codecName = card?.codecName;
    const codecId = card ? (card.codecId ?? undefined) : undefined;
    const codecSha256 = card?.codecSha256;

    const cardRawBytes = card?.bytes ?? null;
    const cardBundleBytes = card?.bundleBytes ?? 0;
    const opened: "" | "qr" | "link" =
      source.kind === "shc2"
        ? source.digits.startsWith("b/")
          ? "link"
          : "qr"
        : source.kind === "alias" || source.kind === "sample"
          ? "link"
          : "";

    const qr = cardRawBytes ? computeCardQr(cardRawBytes, siteRootUrl()) : null;
    const cardBytes = card?.cardBytes;
    const bundleBytes = activeText ? new TextEncoder().encode(activeText).length : 0;
    const activeDigits = card ? bytesToDigits(card.bytes) : undefined;

    // Transport telemetry for the instrument cluster: codec · bytes · QR version (compression)
    const telemetry = (() => {
      if (isRemote && file) {
        return (
          <TelemetryChip
            head={file.remoteCodecName ?? "linked record"}
            size={fmtSize(bundleBytes)}
            tail="decrypted SMART Health Link"
          />
        );
      }
      if (card) {
        const ratio = card.cardBytes > 0 ? Math.round(cardBundleBytes / card.cardBytes) : 0;
        const tail = [qr ? `V${qr.version}-L` : "link form", ratio > 1 ? `(${count.format(ratio)}×)` : ""]
          .filter(Boolean)
          .join(" ");
        return <TelemetryChip head={card.codecName} size={`${count.format(card.cardBytes)} B`} tail={tail} />;
      }
      return <TelemetryChip head="pasted FHIR" size={fmtSize(bundleBytes)} tail="JSON" />;
    })();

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
        telemetry,
      };
    }

    let label: string;
    if (isRemote && file) {
      const codecPart = file.remoteCodecName ? ` via ${file.remoteCodecName}` : "";
      label = `Decrypted linked record (${count.format(bundleBytes)} B FHIR${codecPart})`;
    } else if (card) {
      label = `Decoded locally from ${count.format(card.cardBytes)} B card (${card.codecName}, ${Math.max(1, Math.round(card.milliseconds))} ms)`;
    } else {
      label = "Opened from pasted or dropped FHIR JSON in this browser";
    }

    const linkedKpi: LinkedRecordKpi | undefined =
      isRemote && file
        ? (() => {
            const codecBit = file.remoteCodecName ? ` · ${file.remoteCodecName}` : "";
            if (file.trust.loud) {
              return {
                sizeLabel: fmtSize(bundleBytes),
                detail: `✕ Verification failed${codecBit}`,
                tone: "alert",
              };
            }
            if (file.trust.kind === "linked-signed-bound" && file.verifiedShc2) {
              return {
                sizeLabel: fmtSize(bundleBytes),
                detail: `✓ ${file.verifiedShc2.algName} verified${codecBit}`,
                tone: "ok",
              };
            }
            if (file.trust.kind === "linked-hash-listed-ok") {
              return {
                sizeLabel: fmtSize(bundleBytes),
                detail: `✓ ${file.hashListAuth?.algName ?? "Hash-list"} verified${codecBit}`,
                tone: "ok",
              };
            }
            return {
              sizeLabel: fmtSize(bundleBytes),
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
        telemetry,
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

  const shc2Name = (base: string) => `${base.replace(/(\.fhir)?\.json$/, "")}.shc2`;

  return (
    <SiteLayout app current="viewer" root="../">
      <div id="app" ref={appRef} className={status === "loading" ? "opening" : undefined}>
        {status === "loading" && <LoadingProgressCard progress={progress} />}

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
                <div className="rec-head-main">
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
                </div>
                <div className="rec-actions">
                  <InstrumentCluster
                    telemetry={viewModel.telemetry}
                    qr={viewModel.qr}
                    hasCard={Boolean(viewModel.cardRawBytes)}
                    onOpenQr={() => setQrDialogOpen(true)}
                    menu={
                      <>
                        <FhirJsonActions
                          entries={0}
                          bytes={viewModel.bundleBytes}
                          text={viewModel.activeText}
                          downloadName={`${viewModel.codecName ?? "link-card"}.json`}
                        />
                        {viewModel.cardRawBytes && (
                          <Shc2DownloadLink
                            rawBytes={viewModel.cardRawBytes}
                            filename={shc2Name(viewModel.codecName ?? "link-card")}
                          />
                        )}
                        <ComposeButton onClick={handlePivotCompose} />
                      </>
                    }
                  />
                </div>
              </header>

              <ProvenanceBar state={active} onTamper={handleTamper} bundle={null} />
              {!viewModel.isRemote && active.record.legacyUpgrade && (
                <LegacyUpgradeBanner upgrade={active.record.legacyUpgrade} />
              )}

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

          const pluginTabs = (
            <PluginTabs
              matches={viewModel.resolution.matches}
              activeId={viewModel.resolution.pluginId}
              onSelect={switchView}
            />
          );

          const recActions = (
            <InstrumentCluster
              telemetry={viewModel.telemetry}
              qr={viewModel.qr}
              hasCard={Boolean(viewModel.cardRawBytes)}
              qrLabel={viewModel.isRemote ? "Card QR" : "QR & Share"}
              onOpenQr={() => setQrDialogOpen(true)}
              extra={onGeneric ? undefined : pluginTabs}
              menu={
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
                  {viewModel.cardRawBytes && (
                    <Shc2DownloadLink
                      rawBytes={viewModel.cardRawBytes}
                      filename={shc2Name(viewModel.resolution.downloadName)}
                    />
                  )}
                  <ComposeButton onClick={handlePivotCompose} />
                </>
              }
            />
          );

          const afterHeader = (
            <>
              <ProvenanceBar
                state={active}
                onTamper={handleTamper}
                bundle={viewModel.activeBundle}
                skipSubsetted={viewModel.resolution.hasReducedNote}
              />
              {!viewModel.isRemote && active.record.legacyUpgrade && (
                <LegacyUpgradeBanner upgrade={active.record.legacyUpgrade} />
              )}
              {!viewModel.isRemote && viewModel.card?.merkle && (
                <MerkleTelemetryBar telemetry={viewModel.card.merkle} />
              )}
              <BundleSafetyBanners
                bundle={viewModel.activeBundle}
                skipFlags={viewModel.resolution.handlesFlags}
                skipDenyConsents={viewModel.resolution.handlesDenyConsents}
                directivesHref={viewModel.resolution.hasIpsDirectives ? "#ips-directives" : undefined}
              />
              {onGeneric && pluginTabs}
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
                    {onGeneric && primaryClinical && (
                      <button
                        type="button"
                        className="button small"
                        data-plugin-tab={primaryClinical.id}
                        onClick={() => switchView(primaryClinical.id)}
                      >
                        ← Back to {primaryClinical.label}
                      </button>
                    )}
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
