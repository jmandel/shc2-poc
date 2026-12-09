import { countFmt, fmtBytes } from "../../core/compose/format.ts";
import { SHL_TARGETS } from "../../core/compose/presets.ts";
import {
  effectiveLinkMode,
  findGenericPreset,
  findShlTarget,
  type LinkMode,
} from "../../core/compose/state.ts";
import { useComposeStore } from "../../stores/compose-store.ts";

const LINK_MODES: { value: LinkMode; label: string }[] = [
  { value: "off", label: "No link" },
  { value: "summary-with-link", label: "Summary + SMART Health Link" },
  { value: "link-only", label: "Link-only card" },
];

export function LinkedRecordCard() {
  const state = useComposeStore((s) => s);
  const gen = findGenericPreset(state.presetId);
  const isShlOnlyPreset = Boolean(gen?.shlinkOnly);
  const linkMode = effectiveLinkMode(state);
  const out = state.output;
  const target = findShlTarget(state.shlTargetId);

  const qrLabel =
    out?.qrL !== null && out?.qrL !== undefined ? `Version ${out.qrL}-L QR` : ">Version 40 link";
  const offlineTitle = out
    ? linkMode === "link-only"
      ? `No inline health data + ${countFmt.format(out.shlinkBytes)} B link`
      : `${out.offlineSummary} + ${countFmt.format(out.shlinkBytes)} B link`
    : "";
  const offlineMeta = out
    ? linkMode === "link-only"
      ? `${countFmt.format(out.cardBytes.length)} B total · ${qrLabel}`
      : `${countFmt.format(out.payloadBytes)} B inline payload + ${countFmt.format(out.shlinkBytes)} B link · ${countFmt.format(out.cardBytes.length)} B total (${qrLabel})${
          out.origFhirBytes > 0
            ? ` · expands offline to ${fmtBytes(out.origFhirBytes)} FHIR (${countFmt.format(out.entries)} ${out.entries === 1 ? "entry" : "entries"})`
            : ""
        }`
    : "";
  const lr = out?.linkedRecord;

  const shlTagText =
    linkMode === "off"
      ? "Optional · +0 B"
      : state.bindLocalShl
        ? `AES-256 · Bound${out && out.shlinkBytes > 0 ? ` · +${countFmt.format(out.shlinkBytes)} B` : ""}`
        : `Static demo${out && out.shlinkBytes > 0 ? ` · +${countFmt.format(out.shlinkBytes)} B` : ""}`;

  return (
    <div className="step3-shl" aria-labelledby="step2-h">
      <div className="substep-head">
        <h3 id="step2-h" className="substep-title">
          SMART Health Link (Full Online Chart)
        </h3>
        <span
          className={`mono-chip${linkMode !== "off" ? " is-emerald" : " is-neutral"}`}
          id="shl-mode-tag"
        >
          {shlTagText}
        </span>
      </div>

      <div id="shl-generic-wrap">
        <div className="seg-track shl-seg-track" role="radiogroup" aria-label="Linked record mode">
          {LINK_MODES.map((m) => {
            const active = m.value === linkMode;
            const disabled = isShlOnlyPreset && m.value !== "link-only";
            return (
              <button
                key={m.value}
                type="button"
                role="radio"
                className={`seg-pill${active ? " is-active" : ""}`}
                data-link-mode={m.value}
                aria-checked={active}
                disabled={disabled}
                onClick={() => state.setLinkMode(m.value)}
              >
                {m.label}
              </button>
            );
          })}
        </div>

        {linkMode !== "off" ? (
          <div className="shl-fields" id="shl-fields">
            <div className="shl-form-grid">
              <div>
                <label className="field-label" htmlFor="shl-target-select">
                  Encrypted online chart
                </label>
                <select
                  id="shl-target-select"
                  value={state.shlTargetId}
                  onChange={(e) => state.setShlTargetId(e.target.value)}
                >
                  {SHL_TARGETS.map((t) => (
                    <option key={t.id} value={t.id}>
                      {t.title} ({countFmt.format(t.targetEntries)} entries ·{" "}
                      {fmtBytes(t.targetFhirBytes)})
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label className="field-label" htmlFor="shl-label-input">
                  Recipient label (≤128 B)
                </label>
                <input
                  type="text"
                  id="shl-label-input"
                  maxLength={128}
                  placeholder="Full Historical Health Summary"
                  value={state.shlLabel}
                  onChange={(e) => state.setShlLabel(e.target.value)}
                />
              </div>
            </div>

            {out && (
              <div className="shl-compare" id="shl-compare">
                <div className="shl-compare-col is-offline">
                  <span className="shl-compare-k">Offline QR Summary</span>
                  <strong className="shl-compare-v">{offlineTitle}</strong>
                  <span className="shl-compare-d">{offlineMeta}</span>
                </div>
                <div className="shl-compare-col is-online">
                  <span className="shl-compare-k">Linked Online Chart</span>
                  <strong className="shl-compare-v">{state.shlLabel.trim() || target.title}</strong>
                  <span className="shl-compare-d">
                    {countFmt.format(target.targetEntries)} FHIR entries ·{" "}
                    {fmtBytes(target.targetFhirBytes)} —{" "}
                    {state.bindLocalShl
                      ? "AES-256 encrypted & cryptographically bound to this card"
                      : "Static demo link (not bound to custom edits)"}
                  </span>
                </div>
              </div>
            )}

            <div className="tonal-well toggle-well" id="bind-local-shl-wrap">
              <label className="toggle-row">
                <input
                  type="checkbox"
                  id="bind-local-shl-toggle"
                  className="toggle-switch"
                  checked={state.bindLocalShl}
                  onChange={(e) => state.setBindLocalShl(e.target.checked)}
                />
                <span className="toggle-copy">
                  <strong className="toggle-title">
                    Cryptographically bind linked record to this card (demo key)
                  </strong>
                  <span className="toggle-telemetry is-muted">
                    {lr && out ? (
                      <span id="shl-wire-note">
                        +{countFmt.format(out.shlinkBytes)} B wire overhead · AES-256-GCM
                        {lr.mode === "bound-local" && lr.remoteCardBytes !== null
                          ? ` · ${countFmt.format(lr.remoteCardBytes)} B signed ${lr.remoteCodecName}`
                          : ""}
                      </span>
                    ) : (
                      <span>Ties the encrypted full chart to this card&apos;s exact digest</span>
                    )}
                  </span>
                </span>
              </label>
            </div>

            {lr && out && (
              <div className="shl-status-row" id="shl-status-row">
                {lr.mode === "bound-local" ? (
                  <span className={`shl-status-chip${lr.publishedLocal ? "" : " is-static"}`}>
                    {lr.publishedLocal
                      ? "✓ Signed & bound · cached in this browser for Viewer testing"
                      : "Signed & bound (browser storage unavailable)"}
                  </span>
                ) : (
                  <span className="shl-status-chip is-static">
                    Static demo link (bound to original sample card)
                  </span>
                )}
              </div>
            )}
          </div>
        ) : (
          <p className="shl-off-note" id="shl-off-note">
            Optionally pair an encrypted AES-256 full online FHIR chart with your offline QR summary.
          </p>
        )}
      </div>
    </div>
  );
}
