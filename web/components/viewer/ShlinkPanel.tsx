import { isSyntheticPlaceholderShlink } from "../../core/viewer/shl-resolve.ts";
import {
  activeLinkedFile,
  isViewingLoud,
  shc2DownloadFilename,
  type ActiveRecordState,
} from "../../core/viewer/state.ts";
import { useViewerStore } from "../../stores/viewer-store.ts";
import { Shc2DownloadLink } from "./TrustBanner.tsx";

const count = new Intl.NumberFormat("en-US");

function fmtExpDate(exp?: number): string {
  if (exp == null || !Number.isFinite(exp)) return "";
  try {
    return new Date(exp * 1000).toLocaleDateString("en-US", {
      year: "numeric",
      month: "short",
      day: "numeric",
      timeZone: "UTC",
    });
  } catch {
    return String(exp);
  }
}

export function ShlinkPanel({
  state,
  onPivotCompose,
  onClearHash,
}: {
  state: ActiveRecordState;
  onPivotCompose: () => void;
  onClearHash: () => void;
}) {
  const passcode = useViewerStore((s) => s.passcode);
  const setPasscode = useViewerStore((s) => s.setPasscode);
  const fetchShlink = useViewerStore((s) => s.fetchShlink);
  const setViewMode = useViewerStore((s) => s.setViewMode);
  const setShlFileIndex = useViewerStore((s) => s.setShlFileIndex);

  const { shlink, bundle: offlineBundle, card, auth } = state.record;
  const { resolvedShlink, viewMode, shlLoading, shlError } = state;
  if (!shlink) return null;

  const file = activeLinkedFile(resolvedShlink);
  if (resolvedShlink && file) {
    const isRemote = viewMode === "remote";
    const overallLoud = isViewingLoud(state);
    const remoteBytes = file.text ? new TextEncoder().encode(file.text).length : 0;
    const remoteEntries = Array.isArray(file.bundle?.entry) ? file.bundle.entry.length : 0;

    let viewingLabel: string;
    if (isRemote) {
      if (overallLoud) viewingLabel = "Viewing: Untrusted linked record";
      else if (
        file.trust.kind === "linked-signed-bound" ||
        file.trust.kind === "linked-hash-listed-ok"
      ) {
        viewingLabel = "Viewing: Linked record";
      } else if (file.trust.kind === "linked-unsigned") {
        viewingLabel = "Viewing: Unsigned linked record";
      } else {
        viewingLabel = "Viewing: Linked record (unverified)";
      }
    } else {
      viewingLabel = auth.loud ? "Viewing: Untrusted offline summary" : "Viewing: Offline summary";
    }

    const metaParts = [
      shlink.label ?? "Linked record",
      ...(remoteEntries > 0
        ? [`${count.format(remoteEntries)} resources (${count.format(remoteBytes)} B)`]
        : []),
      ...(resolvedShlink.localDemoShl ? ["local browser demo link"] : []),
    ];

    const filename = shc2DownloadFilename(
      shlink,
      card,
      file.index,
      resolvedShlink.resolvedFiles.length,
    );

    return (
      <div
        className={`shl-toggle-bar${overallLoud ? " shl-toggle-untrusted" : ""}`}
        id="shl-panel"
        role="region"
        aria-label="Linked record switch"
      >
        <div className="shl-toggle-info">
          <span className={overallLoud ? "tag shl-badge shl-badge-untrusted" : "tag shl-badge"}>
            {viewingLabel}
          </span>
          <span className="shl-toggle-meta">{metaParts.join(" · ")}</span>
        </div>

        {(file.shc2RawBytes || offlineBundle) && (
          <div className="shl-toggle-actions">
            {file.shc2RawBytes && (
              <Shc2DownloadLink rawBytes={file.shc2RawBytes} filename={filename} />
            )}
            {offlineBundle &&
              (isRemote ? (
                <button
                  type="button"
                  className="small"
                  data-shl-mode="offline"
                  onClick={() => setViewMode("offline")}
                >
                  Show offline summary
                </button>
              ) : (
                <button
                  type="button"
                  className={`small${overallLoud ? "" : " primary"}`}
                  data-shl-mode="remote"
                  onClick={() => setViewMode("remote")}
                >
                  Show linked record
                </button>
              ))}
          </div>
        )}

        {resolvedShlink.resolvedFiles.length > 1 && (
          <div className="shl-file-switcher" role="tablist" aria-label="Linked records in manifest">
            <span className="shl-switcher-label">
              Linked records ({resolvedShlink.resolvedFiles.length}):
            </span>
            {resolvedShlink.resolvedFiles.map((f, i) => {
              const active = i === resolvedShlink.activeIndex && isRemote;
              const codecHint = f.remoteCodecName
                ? ` · ${f.remoteCodecName}`
                : f.sourceKind === "fhir"
                  ? " · FHIR"
                  : "";
              return (
                <button
                  key={i}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  className={`shl-file-pill${active ? " is-active" : ""}${f.trust.loud ? " is-loud" : ""}`}
                  data-shl-file={i}
                  onClick={() => setShlFileIndex(i)}
                >
                  Record {i + 1} of {resolvedShlink.resolvedFiles.length}
                  {codecHint}
                  {f.trust.loud ? " !" : ""}
                </button>
              );
            })}
          </div>
        )}
      </div>
    );
  }

  const flags = shlink.flag ?? "";
  const needsPasscode = flags.includes("P");
  const modeLabel = flags.includes("U") ? "Direct link" : "Multi-file link";
  const expStr = fmtExpDate(shlink.exp);
  const cardFailed = auth.loud;
  const isSyntheticLink = isSyntheticPlaceholderShlink(shlink.url);

  if (isSyntheticLink) {
    return (
      <section
        className="shl-panel shl-panel-synthetic"
        id="shl-panel"
        aria-labelledby="shl-panel-h"
      >
        <div className="shl-panel-head">
          <div>
            <p className="shl-kicker">Linked Record (SMART Health Link)</p>
            <h2 id="shl-panel-h">{shlink.label ?? "Linked Full Health Record"}</h2>
          </div>
          <div className="shl-badges">
            <span className="tag shl-enc-tag">Encrypted (AES-256)</span>
            <span className="tag">{modeLabel}</span>
            {expStr && <span className="tag">Expires {expStr}</span>}
            <span className="tag">Example URL (not live)</span>
          </div>
        </div>
        <p className="shl-url">
          <code>{shlink.url}</code>
        </p>
        <p className="shl-desc">
          This sample uses an example placeholder URL to show how a card can link to a full online
          record alongside the offline summary below. To try live encrypted fetching and
          verification, open the{" "}
          <a
            href="#pq-demos"
            onClick={(e) => {
              e.preventDefault();
              onClearHash();
            }}
          >
            Featured Trust &amp; Link Demos
          </a>{" "}
          or attach a live link in the Card Composer.
        </p>
        <div className="shl-actions">
          <button type="button" className="small" onClick={onPivotCompose}>
            Attach a live link in Composer →
          </button>
        </div>
      </section>
    );
  }

  const fetchButtonLabel = shlLoading
    ? "Fetching & decrypting…"
    : cardFailed
      ? auth.kind === "hash-listed-revoked"
        ? "Fetch anyway (card revoked)"
        : "Fetch anyway (card unverified)"
      : "Fetch full linked record";

  return (
    <section
      className={`shl-panel${cardFailed ? " shl-panel-warned" : ""}`}
      id="shl-panel"
      aria-labelledby="shl-panel-h"
    >
      <div className="shl-panel-head">
        <div>
          <p className="shl-kicker">Linked Record (SMART Health Link)</p>
          <h2 id="shl-panel-h">{shlink.label ?? "Linked Full Health Record"}</h2>
        </div>
        <div className="shl-badges">
          <span className="tag shl-enc-tag">Encrypted (AES-256)</span>
          <span className="tag">{modeLabel}</span>
          {expStr && <span className="tag">Expires {expStr}</span>}
        </div>
      </div>
      <p className="shl-url">
        <code>{shlink.url}</code>
      </p>
      {cardFailed && (
        <div className="shl-warn-gate" role="alert">
          <p>
            <strong>Warning: {auth.label}</strong>
          </p>
          <p>
            This link was not opened automatically because the scanned card failed verification. You
            can still fetch the linked record manually to inspect it.
          </p>
        </div>
      )}
      <p className="shl-desc">
        {offlineBundle
          ? "The offline summary from this QR card is shown below. Fetch the encrypted linked record to decrypt and verify the complete health record in your browser."
          : "This QR card contains no health data itself — only an encrypted pointer. Fetch the linked record to decrypt and verify it locally in your browser."}
      </p>
      {needsPasscode && (
        <p className="shl-passcode">
          <label htmlFor="shl-passcode">Passcode: </label>
          <input
            id="shl-passcode"
            type="password"
            autoComplete="off"
            placeholder="Enter passcode"
            value={passcode}
            onChange={(e) => setPasscode(e.target.value)}
          />
        </p>
      )}
      <div className="shl-actions">
        <button
          type="button"
          className={cardFailed ? "btn-warn-fetch" : "primary"}
          id="shl-fetch"
          disabled={shlLoading}
          onClick={() => void fetchShlink()}
        >
          {fetchButtonLabel}
        </button>
      </div>
      {shlError && (
        <div className="shl-error" role="alert">
          <p>
            <strong>Could not fetch linked record:</strong> {shlError}
          </p>
        </div>
      )}
    </section>
  );
}
