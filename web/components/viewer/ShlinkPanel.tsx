import { isSyntheticPlaceholderShlink } from "../../core/viewer/shl-resolve.ts";
import {
  activeLinkedFile,
  isSubsettedBundle,
  isViewingLoud,
  shc2DownloadFilename,
  type ActiveRecordState,
} from "../../core/viewer/state.ts";
import { useViewerStore } from "../../stores/viewer-store.ts";
import { Shc2DownloadLink, TrustBanner } from "./TrustBanner.tsx";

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

function SubsettedPill() {
  return (
    <span
      className="prov-pill prov-pill-amber"
      title="Some entries or details from the original record may be omitted or summarized (SUBSETTED)."
    >
      <span className="pill-long">Offline summary · </span>Subsetted
    </span>
  );
}

/** Row 2 when there is no linked record: the card's summary is partial (FHIR `SUBSETTED` tag). */
export function SubsettedRow() {
  return (
    <div className="prov-row subset-row" role="status">
      <div className="prov-line">
        <SubsettedPill />
        <span className="prov-text">
          Some entries or details from the original record may be omitted or summarized (
          <code>SUBSETTED</code>). Check the source EHR for the complete record.
        </span>
      </div>
    </div>
  );
}

/**
 * The unified provenance & linked-chart bar: one calm white card holding the verification row and,
 * when the card links a fuller record or is a partial summary, the linked-chart row. Any failure
 * turns the whole card loud. An unsigned card with nothing linked is just the quiet unsigned chip.
 */
export function ProvenanceBar({
  state,
  onTamper,
  bundle,
  skipSubsetted,
}: {
  state: ActiveRecordState;
  onTamper: () => void;
  /** The Bundle on screen (offline summary or fetched linked record), checked for SUBSETTED. */
  bundle: any;
  /** The card states its own reduction (cycle-log), so the generic notice is not repeated. */
  skipSubsetted?: boolean;
}) {
  const { auth, shlink } = state.record;
  const subsetted = !skipSubsetted && isSubsettedBundle(bundle);
  const loud = isViewingLoud(state);
  const quietUnsigned = auth.kind === "unsigned" && !shlink && !subsetted && !loud;

  if (quietUnsigned) return <TrustBanner state={state} onTamper={onTamper} />;

  return (
    <div className={`prov-card${loud ? " prov-loud" : ""}`} data-prov="">
      <TrustBanner state={state} onTamper={onTamper} />
      {shlink ? <ShlinkPanel state={state} subsetted={subsetted} /> : subsetted && <SubsettedRow />}
    </div>
  );
}

export function ShlinkPanel({
  state,
  subsetted = false,
}: {
  state: ActiveRecordState;
  subsetted?: boolean;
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
      ...(remoteEntries > 0
        ? [`${count.format(remoteEntries)} resources · ${count.format(remoteBytes)} B`]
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
        className={`shl-toggle-bar prov-row${overallLoud ? " shl-toggle-untrusted" : ""}`}
        id="shl-panel"
        role="region"
        aria-label="Linked record switch"
      >
        <div className="shl-toggle-info prov-line">
          {subsetted && !isRemote && <SubsettedPill />}
          <span
            className={
              overallLoud
                ? "prov-pill prov-pill-fail shl-badge shl-badge-untrusted"
                : `prov-pill ${isRemote ? "prov-pill-info" : "prov-pill-neutral"} shl-badge`
            }
          >
            {viewingLabel}
          </span>
          <span className="prov-title" title={shlink.label ?? "Linked record"}>
            {shlink.label ?? "Linked record"}
          </span>
          {metaParts.length > 0 && (
            <span className="prov-mono shl-toggle-meta">{metaParts.join(" · ")}</span>
          )}
        </div>

        {(file.shc2RawBytes || offlineBundle) && (
          <div className="shl-toggle-actions prov-actions">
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
                  Show full chart →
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
  const modeLabel = flags.includes("U") ? "Direct SMART Health Link" : "Multi-file SMART Health Link";
  const expStr = fmtExpDate(shlink.exp);
  const cardFailed = auth.loud;
  const isSyntheticLink = isSyntheticPlaceholderShlink(shlink.url);
  const monoMeta = ["AES-256", modeLabel, ...(expStr ? [`exp ${expStr}`] : [])].join(" · ");

  const lead = subsetted ? (
    <SubsettedPill />
  ) : (
    <span className="prov-pill prov-pill-info">
      {offlineBundle ? "Linked full record" : "Link-only card"}
    </span>
  );

  const title = shlink.label ?? "Linked Full Health Record";
  const linkDetails = (desc: string) => (
    <details className="prov-details">
      <summary>Link details</summary>
      <p className="shl-desc">
        <strong>{title}</strong>
        <br />
        <span className="prov-mono">{monoMeta}</span>
      </p>
      <p className="shl-url">
        <code>{shlink.url}</code>
      </p>
      <p className="shl-desc">{desc}</p>
    </details>
  );

  if (isSyntheticLink) {
    return (
      <section
        className="shl-panel shl-panel-synthetic prov-row"
        id="shl-panel"
        aria-labelledby="shl-panel-h"
      >
        <div className="prov-line">
          {lead}
          <h2 id="shl-panel-h" className="prov-title" title={title}>
            {title}
          </h2>
          <span className="prov-mono">{monoMeta}</span>
          <span className="tag">Non-live example URL</span>
          {linkDetails(
            "This embedded SMART Health Link points to an illustrative non-live example URL and cannot be fetched.",
          )}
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
      : offlineBundle
        ? "Fetch full chart →"
        : "Fetch linked record →";

  return (
    <section
      className={`shl-panel prov-row${cardFailed ? " shl-panel-warned" : ""}`}
      id="shl-panel"
      aria-labelledby="shl-panel-h"
    >
      <div className="prov-line">
        {lead}
        <h2 id="shl-panel-h" className="prov-title" title={title}>
          {title}
        </h2>
        <span className="prov-mono">{monoMeta}</span>
        {linkDetails(
          offlineBundle
            ? "The offline summary from this QR card is shown below. Fetch the encrypted linked record to decrypt and verify the complete health record in your browser."
            : "This QR card contains no health data itself — only an encrypted pointer. Fetch the linked record to decrypt and verify it locally in your browser.",
        )}
        <div className="prov-actions shl-actions">
          {needsPasscode && (
            <span className="shl-passcode">
              <label htmlFor="shl-passcode">Passcode</label>
              <input
                id="shl-passcode"
                type="password"
                autoComplete="off"
                placeholder="Enter passcode"
                value={passcode}
                onChange={(e) => setPasscode(e.target.value)}
              />
            </span>
          )}
          <button
            type="button"
            className={cardFailed ? "small btn-warn-fetch" : "small primary"}
            id="shl-fetch"
            disabled={shlLoading}
            onClick={() => void fetchShlink()}
          >
            {fetchButtonLabel}
          </button>
        </div>
      </div>
      {cardFailed && (
        <div className="shl-warn-gate" role="alert">
          <p>
            <strong>Not opened automatically: {auth.label}</strong> You can still fetch the linked
            record manually to inspect it.
          </p>
        </div>
      )}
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
