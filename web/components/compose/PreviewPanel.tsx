import { SCHEME } from "../../../src/transport.ts";
import {
  countFmt,
  deriveBreakdownSegments,
  deriveSigningBadge,
  fmtBytes,
} from "../../core/compose/format.ts";
import { useComposeStore } from "../../stores/compose-store.ts";
import { QrSvg } from "../QrSvg.tsx";

export function PreviewPanel() {
  const state = useComposeStore((s) => s);
  const out = state.output;

  if (!out) {
    return (
      <aside className="compose-output" aria-label="Live composed card preview">
        <div className="preview-card" id="preview-panel">
          <div className="preview-head">
            <h2>Live Card &amp; QR Output</h2>
            {state.codecBusy && (
              <span className="sign-badge is-busy" role="status">
                {state.codecBusy}
              </span>
            )}
          </div>
          <p className="note">
            {state.codecBusy
              ? "Loading and verifying the WebAssembly codec…"
              : "Fix the JSON or codec error on the left to preview the card."}
          </p>
        </div>
      </aside>
    );
  }

  const badge = deriveSigningBadge(state, out);
  const segments = deriveBreakdownSegments(out);
  const total = out.cardBytes.length;

  const qrVal = out.qrL !== null ? `Version ${out.qrL}-L` : "Link only";
  const qrSub =
    out.qrL !== null
      ? out.qrM !== null
        ? `Version ${out.qrM}-M · fits QR`
        : ">Version 40 at EC-M"
      : `${countFmt.format(out.linkText.length)} link chars`;

  let ratioVal = "Link only";
  let ratioSub = "No inline health data";
  if (out.origFhirBytes > 0) {
    const ratio = out.origFhirBytes / out.cardBytes.length;
    ratioVal = ratio >= 10 ? `${ratio.toFixed(0)}×` : `${ratio.toFixed(1)}×`;
    ratioSub = `vs ${fmtBytes(out.origFhirBytes)} FHIR`;
  }

  const linkOnlyBadge =
    state.authType === "signed"
      ? "Signed · ML-DSA-65 (3,309 B signature)"
      : state.authType === "signed-es384"
        ? "Signed · ES384 (96 B signature)"
        : "Exceeds QR limit";

  const copyLink = async () => {
    try {
      await navigator.clipboard.writeText(out.linkText);
      state.setCopyFeedback("Copied shareable link to clipboard.");
    } catch {
      state.setCopyFeedback("Clipboard unavailable — copy the Open in Viewer link instead.");
    }
  };

  const copyDigits = async () => {
    if (out.isLinkOnly) return;
    try {
      await navigator.clipboard.writeText(`${SCHEME}${out.digits}`);
      state.setCopyFeedback("Copied QR payload to clipboard.");
    } catch {
      state.setCopyFeedback("Clipboard unavailable.");
    }
  };

  return (
    <aside className="compose-output" aria-label="Live composed card preview">
      <div className="preview-card" id="preview-panel">
        <div className="preview-head">
          <h2>Live Card &amp; QR Output</h2>
          <span className={badge.className} role="status">
            {badge.text}
          </span>
        </div>

        <div className="qr-stage">
          {out.qr ? (
            <>
              <div
                className="qr"
                role="img"
                aria-label={`QR code Version ${out.qr.version}-L holding ${countFmt.format(out.cardBytes.length)} bytes`}
              >
                <QrSvg qr={out.qr} border={4} />
              </div>
              <p className="qr-caption">
                Version {out.qr.version}-L · {out.qr.size}×{out.qr.size} modules ·{" "}
                {countFmt.format(out.digits.length)} digits
              </p>
            </>
          ) : (
            <div className="qr-link-only">
              <span className="qr-link-only-badge">{linkOnlyBadge}</span>
              <h3>Too large for a QR code — share as a link</h3>
              <p>
                This card is <strong>{countFmt.format(out.cardBytes.length)} bytes</strong> (
                {countFmt.format(out.linkText.length)} link chars), above the ~2,910-byte Version
                40-L QR limit. Share it as a link, via NFC, or in a message —{" "}
                {state.authType === "signed-es384" ? (
                  <>
                    the Viewer verifies <code>ES384</code> offline before decoding the card.
                  </>
                ) : state.authType === "signed" ? (
                  <>
                    the Viewer verifies <code>ML-DSA-65</code> offline before decoding the card.
                  </>
                ) : state.authType === "hash-listed" ? (
                  "the Viewer checks the issuer's signed hash list before decoding the card."
                ) : (
                  "the Viewer decodes it locally in your browser."
                )}
              </p>
            </div>
          )}
        </div>

        <div className="preview-kpis">
          <div className="kpi-tile">
            <span className="k">Total Card</span>
            <span className="v">{countFmt.format(out.cardBytes.length)}&nbsp;B</span>
            <span className="d">
              {out.isLinkOnly ? "Shareable link" : `${countFmt.format(out.digits.length)} QR digits`}
            </span>
          </div>
          <div className="kpi-tile">
            <span className="k">QR Version</span>
            <span className="v">{qrVal}</span>
            <span className="d">{qrSub}</span>
          </div>
          <div className="kpi-tile">
            <span className="k">Ratio</span>
            <span className="v">{ratioVal}</span>
            <span className="d">{ratioSub}</span>
          </div>
        </div>

        <div className="breakdown-wrap">
          <p className="breakdown-title">Card Byte Breakdown ({countFmt.format(total)} B total)</p>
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

        <div className="preview-actions">
          <a className="button primary" id="open-viewer-btn" href={out.viewerHref}>
            Open in Viewer →
          </a>
          <div className="preview-secondary-actions">
            <button type="button" className="small" id="copy-link-btn" onClick={copyLink}>
              Copy shareable link
            </button>
            <button
              type="button"
              className="small"
              id="copy-digits-btn"
              disabled={out.isLinkOnly}
              onClick={copyDigits}
            >
              Copy QR payload
            </button>
          </div>
          <p className="copy-feedback" id="copy-feedback" role="status" aria-live="polite">
            {state.copyFeedback}
          </p>
        </div>
      </div>
    </aside>
  );
}
