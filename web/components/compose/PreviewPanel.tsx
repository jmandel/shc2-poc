import { useState } from "react";
import { capacityForPrefix } from "../../site/shared/qrfit.ts";
import { SCHEME } from "../../../src/transport.ts";
import { countFmt, deriveBreakdownSegments, deriveSigningBadge } from "../../core/compose/format.ts";
import { activeCodecName } from "../../core/compose/state.ts";
import { useComposeStore } from "../../stores/compose-store.ts";
import { QrSvg } from "../QrSvg.tsx";

export function PreviewPanel() {
  const state = useComposeStore((s) => s);
  const out = state.output;
  const [target, setTarget] = useState(25);

  if (!out) {
    return (
      <aside className="compose-output" aria-label="Live composed card preview">
        <div className="preview-card" id="preview-panel" tabIndex={-1}>
          <div className="preview-head">
            <h2>Live Card Output</h2>
          </div>
          {/* One line however long the progress message, so each step does not move the panel. */}
          <p
            className={`note preview-empty-note${state.codecBusy ? " is-busy" : ""}`}
            role="status"
            title={state.codecBusy || undefined}
          >
            {state.jsonError || state.signingError || state.codecBusy || "Checking the selected record…"}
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

  const max = capacityForPrefix(40, out.qrPrefix);
  const budget = capacityForPrefix(target, out.qrPrefix);
  const headroomTone = !out.qr ? "crimson" : total <= budget ? "emerald" : "amber";
  const headroomStatus =
    total <= budget
      ? `${countFmt.format(budget - total)} B remaining`
      : `${countFmt.format(total - budget)} B over target`;
  const fillPct = Math.min(100, (total / max) * 100);
  const screenTickPct = (budget / max) * 100;

  const linkOnlyBadge =
    state.authType === "signed"
      ? "ML-DSA-65 · Post-Quantum File (3,309 B sig)"
      : state.authType === "signed-es384"
      ? "ES384 · Signed (96 B sig)"
      : `Exceeds ${countFmt.format(max)} B QR Max`;

  const copyLink = async () => {
    try {
      await navigator.clipboard.writeText(out.linkText);
      state.setCopyFeedback("Copied #shc2 link to clipboard.");
    } catch {
      state.setCopyFeedback("Clipboard unavailable — right-click Open in Viewer to copy link.");
    }
  };

  const copyDigits = async () => {
    if (!out.qr) return;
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
      <div className="preview-card" id="preview-panel" tabIndex={-1}>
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
                <strong>{countFmt.format(total)} B</strong> ({countFmt.format(out.linkText.length)} link
                chars) exceeds the {countFmt.format(max)} B Version 40-L single-QR ceiling.{" "}
                {state.authType === "signed" || state.authType === "signed-es384"
                  ? "Readers with the issuer’s public key can check this inline signature offline."
                  : "Open directly in Viewer or download as .shc2 below."}
              </p>
            </div>
          )}
        </div>

        <div className="preview-stats" aria-label="Composed card telemetry">
          <div className="preview-stat">
            <span className="preview-stat-val">{countFmt.format(total)}&nbsp;B</span>
            <span className="preview-stat-sub">{!out.qr ? "File / Link" : "Total"}</span>
          </div>
          <div className="preview-stat">
            <span className="preview-stat-val">{out.qr ? `V${out.qr.version}-L` : "Over V40"}</span>
            <span className="preview-stat-sub is-mono">
              {out.qr ? `(${out.qr.size}×${out.qr.size})` : `${countFmt.format(out.linkText.length)} chars`}
            </span>
          </div>
          <div className="preview-stat">
            <span className="preview-stat-val">{ratioVal}</span>
            <span className="preview-stat-sub">{ratioSub}</span>
          </div>
        </div>

        <div className="headroom-gauge">
          <div className="headroom-title">
            <label>
              QR target{" "}
              <select value={target} onChange={(e) => setTarget(Number(e.target.value))}>
                {[22, 25, 30, 33, 40].map((v) => (
                  <option key={v} value={v}>
                    V{v}-L
                  </option>
                ))}
              </select>
            </label>{" "}
            · {countFmt.format(total)} B / {countFmt.format(budget)} B
          </div>
          <div
            className="headroom-track-wrap"
            role="meter"
            aria-label="QR capacity headroom"
            aria-valuemin={0}
            aria-valuemax={max}
            aria-valuenow={Math.min(total, max)}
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
              title={`V${target}-L target`}
              aria-hidden="true"
            />
            <span
              className="headroom-tick is-max"
              style={{ left: "100%" }}
              title="V40-L maximum"
              aria-hidden="true"
            />
          </div>
          <div className="headroom-meta" role="status">
            <span className={`headroom-status is-${headroomTone}`}>{headroomStatus}</span>
            <span className="headroom-thresholds" aria-hidden="true">
              <span>{countFmt.format(max)} B max</span>
            </span>
          </div>
        </div>

        {total > budget && (
          <p className="note" id="fit-options">
            The target changes the size check only.{" "}
            {out.qr
              ? "Use the larger QR shown here, or review the source and preparation options."
              : "Keep this complete card as a file, or review the source and preparation options."}
          </p>
        )}

        <div className="preview-actions">
          <a className="button primary preview-open-btn" id="open-viewer-btn" href={out.viewerHref}>
            Open in Viewer →
          </a>
          <div className="preview-secondary-actions">
            <button type="button" className="preview-outline-btn" id="copy-link-btn" onClick={copyLink}>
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
                      title={`${s.label}: ${countFmt.format(s.bytes)} B (${((s.bytes / total) * 100).toFixed(
                        1
                      )}%)`}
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
              disabled={!out.qr}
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
