import { SCHEME } from "../../../src/transport.ts";
import {
  countFmt,
  deriveBreakdownSegments,
  deriveSigningBadge,
} from "../../core/compose/format.ts";
import { activeCodecName } from "../../core/compose/state.ts";
import { useComposeStore } from "../../stores/compose-store.ts";
import { QrSvg } from "../QrSvg.tsx";

const SCREEN_BUDGET_BYTES = 1200;
const DENSE_BUDGET_BYTES = 2000;
const DENSE_EXACT_MAX_BYTES = 2005;
const CLASSIC_BUDGET_BYTES = 952;
const QR_MAX_BYTES = 2879;

function gaugeTrackPct(bytes: number): number {
  if (bytes <= 0) return 0;
  if (bytes >= QR_MAX_BYTES) return 100;
  return Math.sqrt(bytes / QR_MAX_BYTES) * 100;
}

export function PreviewPanel() {
  const state = useComposeStore((s) => s);
  const out = state.output;

  if (!out) {
    return (
      <aside className="compose-output" aria-label="Live composed card preview">
        <div className="preview-card" id="preview-panel">
          <div className="preview-head">
            <h2>Live Card Output</h2>
            {state.codecBusy && (
              <span className="sign-badge is-busy" role="status">
                {state.codecBusy}
              </span>
            )}
          </div>
          <p className="note preview-empty-note">
            {state.codecBusy
              ? "Loading and verifying the sandboxed WebAssembly codec…"
              : "Resolve the JSON or codec error on the left to preview the card."}
          </p>
        </div>
      </aside>
    );
  }

  const badge = deriveSigningBadge(state, out);
  const badgeLabel = badge.text === "Unsigned" ? "Unsigned · +0 B" : badge.text;
  const isPqBadge =
    !state.codecBusy &&
    !state.signingBusy &&
    !state.hashListRevoked &&
    (state.authType === "signed" || state.authType === "hash-listed");
  const pillClass = isPqBadge ? `${badge.className} is-pq` : badge.className;

  const segments = deriveBreakdownSegments(out);
  const total = out.cardBytes.length;

  let ratioVal = "—";
  let ratioSub = "No inline FHIR";
  if (out.origFhirBytes > 0) {
    const ratio = out.origFhirBytes / total;
    ratioVal = ratio >= 10 ? `${Math.round(ratio)}×` : `${ratio.toFixed(1)}×`;
    ratioSub = "vs JSON";
  }

  const activeBudget =
    state.budgetTarget === 22
      ? { bytes: CLASSIC_BUDGET_BYTES, label: "CLASSIC V22-L BUDGET" }
      : state.budgetTarget === 33
        ? { bytes: DENSE_BUDGET_BYTES, label: "DENSE PHONE BUDGET" }
        : { bytes: SCREEN_BUDGET_BYTES, label: "SCREEN BUDGET" };

  let headroomTone: "emerald" | "amber" | "crimson";
  let headroomStatus: string;
  if (out.isLinkOnly || total > QR_MAX_BYTES) {
    headroomTone = "crimson";
    headroomStatus = "Exceeds QR Max — Link only";
  } else if (total <= activeBudget.bytes) {
    headroomTone = "emerald";
    const pctRemaining = Math.max(
      0,
      Math.round(((activeBudget.bytes - total) / activeBudget.bytes) * 100),
    );
    headroomStatus = `${pctRemaining}% headroom remaining`;
  } else {
    headroomTone = "amber";
    if (activeBudget.bytes < SCREEN_BUDGET_BYTES && total <= SCREEN_BUDGET_BYTES) {
      headroomStatus = "Over Classic budget — fits Screen";
    } else if (total <= DENSE_EXACT_MAX_BYTES) {
      headroomStatus = "Over Screen budget — fits Dense Phone";
    } else {
      headroomStatus = "Over Dense budget — fits QR Max";
    }
  }

  const fillPct = out.isLinkOnly ? 100 : gaugeTrackPct(total);
  const screenTickPct = gaugeTrackPct(SCREEN_BUDGET_BYTES);

  const linkOnlyBadge =
    state.authType === "signed"
      ? "ML-DSA-65 · Post-Quantum File (3,309 B sig)"
      : state.authType === "signed-es384"
        ? "ES384 · Signed (96 B sig)"
        : "Exceeds 2,879 B QR Max";

  const copyLink = async () => {
    try {
      await navigator.clipboard.writeText(out.linkText);
      state.setCopyFeedback("Copied #shc2 link to clipboard.");
    } catch {
      state.setCopyFeedback("Clipboard unavailable — right-click Open in Viewer to copy link.");
    }
  };

  const copyDigits = async () => {
    if (out.isLinkOnly) return;
    try {
      await navigator.clipboard.writeText(`${SCHEME}${out.digits}`);
      state.setCopyFeedback("Copied shc2:/ QR payload to clipboard.");
    } catch {
      state.setCopyFeedback("Clipboard unavailable.");
    }
  };

  const downloadShc2 = () => {
    const slug = activeCodecName(state);
    const bytesCopy = new Uint8Array(out.cardBytes.byteLength);
    bytesCopy.set(out.cardBytes);
    const blob = new Blob([bytesCopy], { type: "application/octet-stream" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `${slug}.shc2`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    state.setCopyFeedback(`Downloaded ${slug}.shc2 (${countFmt.format(total)} B).`);
  };

  return (
    <aside className="compose-output" aria-label="Live composed card preview">
      <div className="preview-card" id="preview-panel">
        <div className="preview-head">
          <h2>Live Card Output</h2>
          <span className={pillClass} role="status">
            {badgeLabel}
          </span>
        </div>

        <div className="qr-pedestal">
          {out.qr ? (
            <div className="qr-pedestal-card">
              <div
                className="qr"
                role="img"
                aria-label={`QR code Version ${out.qr.version}-L holding ${countFmt.format(total)} bytes`}
              >
                <QrSvg qr={out.qr} border={4} maxCssPx={212} />
              </div>
            </div>
          ) : (
            <div className="qr-link-only">
              <span className="qr-link-only-badge">{linkOnlyBadge}</span>
              <h3>Share via #shc2 Link, .shc2 File, or NFC</h3>
              <p>
                <strong>{countFmt.format(total)} B</strong> ({countFmt.format(out.linkText.length)}{" "}
                link chars) exceeds the 2,879 B Version 40-L single-QR ceiling.{" "}
                {state.authType === "signed" ? (
                  <>
                    Viewer verifies the inline <code>ML-DSA-65</code> post-quantum signature offline
                    before decoding.
                  </>
                ) : state.authType === "signed-es384" ? (
                  <>
                    Viewer verifies <code>ES384</code> offline before decoding.
                  </>
                ) : (
                  "Open directly in Viewer or download as .shc2 below."
                )}
              </p>
            </div>
          )}
        </div>

        <div className="preview-stats" aria-label="Composed card telemetry">
          <div className="preview-stat">
            <span className="preview-stat-val">{countFmt.format(total)}&nbsp;B</span>
            <span className="preview-stat-sub">{out.isLinkOnly ? "File / Link" : "Total"}</span>
          </div>
          <div className="preview-stat">
            <span className="preview-stat-val">
              {out.qr ? `Version ${out.qr.version}-L` : "Link only"}
            </span>
            <span className="preview-stat-sub is-mono">
              {out.qr
                ? `(${out.qr.size}×${out.qr.size})`
                : `${countFmt.format(out.linkText.length)} chars`}
            </span>
          </div>
          <div className="preview-stat">
            <span className="preview-stat-val">{ratioVal}</span>
            <span className="preview-stat-sub">{ratioSub}</span>
          </div>
        </div>

        <div className="headroom-gauge">
          <div className="headroom-title">
            QR Capacity Headroom ({countFmt.format(total)} B /{" "}
            {countFmt.format(activeBudget.bytes)} B {activeBudget.label})
          </div>
          <div
            className="headroom-track-wrap"
            role="meter"
            aria-label="QR capacity headroom"
            aria-valuemin={0}
            aria-valuemax={QR_MAX_BYTES}
            aria-valuenow={Math.min(total, QR_MAX_BYTES)}
            aria-valuetext={`${countFmt.format(total)} bytes — ${headroomStatus}`}
          >
            <div className="headroom-track">
              <div
                className={`headroom-fill is-${headroomTone}`}
                style={{ width: `${fillPct.toFixed(2)}%` }}
              />
            </div>
            <span
              className="headroom-tick"
              style={{ left: `${screenTickPct.toFixed(2)}%` }}
              title="1,200 B Screen target (Version 25-L)"
              aria-hidden="true"
            />
            <span
              className="headroom-tick is-max"
              style={{ left: "100%" }}
              title="2,879 B QR Max ceiling (Version 40-L)"
              aria-hidden="true"
            />
          </div>
          <div className="headroom-meta">
            <span className={`headroom-status is-${headroomTone}`}>{headroomStatus}</span>
            <span className="headroom-thresholds" aria-hidden="true">
              <span>1.2 KB Screen</span>
              <span>2.9 KB QR Max</span>
            </span>
          </div>
        </div>

        <div className="preview-actions">
          <a className="button primary preview-open-btn" id="open-viewer-btn" href={out.viewerHref}>
            Open in Viewer →
          </a>
          <div className="preview-secondary-actions">
            <button
              type="button"
              className="preview-outline-btn"
              id="copy-link-btn"
              onClick={copyLink}
            >
              Copy #shc2 Link
            </button>
            <button
              type="button"
              className="preview-outline-btn"
              id="download-shc2-btn"
              onClick={downloadShc2}
            >
              Download .shc2
            </button>
          </div>

          <div className="preview-utility-row">
            <details className="quiet-disclosure breakdown-disclosure">
              <summary>Byte breakdown ({segments.length} segments)</summary>
              <div className="breakdown-drawer">
                <div
                  className="stacked-bar"
                  role="img"
                  aria-label={segments.map((s) => `${s.label} ${s.bytes} bytes`).join(", ")}
                >
                  {segments.map((s) => (
                    <span
                      key={s.key}
                      className={`stacked-seg ${s.cls}`}
                      style={{ width: `${s.pct.toFixed(2)}%` }}
                      title={`${s.label}: ${countFmt.format(s.bytes)} B (${((s.bytes / total) * 100).toFixed(1)}%)`}
                    />
                  ))}
                </div>
                <ul className="breakdown-legend">
                  {segments.map((s) => (
                    <li key={s.key}>
                      <span className={`legend-swatch ${s.cls}`} aria-hidden="true" />
                      <span>
                        {s.label} <code>{countFmt.format(s.bytes)} B</code>
                      </span>
                    </li>
                  ))}
                </ul>
              </div>
            </details>

            <button
              type="button"
              className="quiet-link-btn"
              id="copy-digits-btn"
              disabled={out.isLinkOnly}
              onClick={copyDigits}
            >
              Copy QR payload
            </button>
          </div>

          <p
            className={`copy-feedback${state.copyFeedback ? " is-visible" : ""}`}
            id="copy-feedback"
            role="status"
            aria-live="polite"
          >
            {state.copyFeedback}
          </p>
        </div>
      </div>
    </aside>
  );
}
