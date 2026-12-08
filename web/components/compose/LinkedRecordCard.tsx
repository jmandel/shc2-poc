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
  { value: "summary-with-link", label: "Summary with link" },
  { value: "link-only", label: "Link-only card" },
];

export function LinkedRecordCard() {
  const state = useComposeStore((s) => s);
  const gen = findGenericPreset(state.presetId);
  const isShlOnlyPreset = Boolean(gen?.shlinkOnly);
  const linkMode = effectiveLinkMode(state);
  const out = state.output;
  const target = findShlTarget(state.shlTargetId);

  const qrLabel = out?.qrL !== null && out?.qrL !== undefined ? `Version ${out.qrL}-L QR` : ">Version 40 link";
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

  return (
    <section className="control-card" aria-labelledby="step2-h">
      <div className="control-card-head">
        <h2 id="step2-h">
          <span className="step-num">2</span>Linked Record
        </h2>
        <span className="tag" id="shl-mode-tag">
          {linkMode === "off"
            ? "Optional"
            : state.bindLocalShl
              ? "Bound in browser"
              : "Static demo link"}
        </span>
      </div>

      <div id="shl-generic-wrap">
        <div className="seg-group" role="radiogroup" aria-label="Linked record mode">
          {LINK_MODES.map((m) => {
            const active = m.value === linkMode;
            const disabled = isShlOnlyPreset && m.value !== "link-only";
            return (
              <button
                key={m.value}
                type="button"
                className={`seg-btn${active ? " is-active" : ""}`}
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
            <div>
              <label className="field-label" htmlFor="shl-target-select">
                Linked record
              </label>
              <select
                id="shl-target-select"
                value={state.shlTargetId}
                onChange={(e) => state.setShlTargetId(e.target.value)}
              >
                {SHL_TARGETS.map((t) => (
                  <option key={t.id} value={t.id}>
                    {t.title} ({countFmt.format(t.targetEntries)} entries ·{" "}
                    {fmtBytes(t.targetFhirBytes)} FHIR)
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label className="field-label" htmlFor="shl-label-input">
                Link label (shown to recipients, max 128 bytes)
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

            {out && (
              <div className="shl-compare" id="shl-compare">
                <div className="shl-compare-col is-offline">
                  <span className="shl-compare-k">Offline QR carries</span>
                  <strong className="shl-compare-v">{offlineTitle}</strong>
                  <span className="shl-compare-d">{offlineMeta}</span>
                </div>
                <div className="shl-compare-col is-online">
                  <span className="shl-compare-k">Linked record adds online</span>
                  <strong className="shl-compare-v">{state.shlLabel.trim() || target.title}</strong>
                  <span className="shl-compare-d">
                    {countFmt.format(target.targetEntries)} FHIR entries ·{" "}
                    {fmtBytes(target.targetFhirBytes)} FHIR —{" "}
                    {state.bindLocalShl
                      ? "1-tap online fetch cryptographically bound to this card"
                      : "Static demo link (not bound to this custom card)"}
                  </span>
                </div>
              </div>
            )}

            <label className="check-row shl-bind-row" id="bind-local-shl-wrap">
              <input
                type="checkbox"
                id="bind-local-shl-toggle"
                checked={state.bindLocalShl}
                onChange={(e) => state.setBindLocalShl(e.target.checked)}
              />
              <span className="check-row-text">
                <strong>Sign &amp; bind linked record to this card (demo key)</strong>
                <small>
                  Cryptographically ties the encrypted full record to this card&apos;s exact
                  contents and saves it in your browser so the Viewer can verify they match.
                </small>
              </span>
            </label>

            {lr && out && (
              <>
                <div className="shl-status-row" id="shl-status-row">
                  {lr.mode === "bound-local" ? (
                    <span className={`shl-status-chip${lr.publishedLocal ? "" : " is-static"}`}>
                      {lr.publishedLocal
                        ? "Signed & bound to this card · saved in this browser for Viewer testing"
                        : "Signed & bound to this card (browser storage unavailable — Viewer won't find this local demo record)"}
                    </span>
                  ) : (
                    <span className="shl-status-chip is-static">
                      Static demo link (bound to its own sample card, not this card)
                    </span>
                  )}
                </div>
                <p className="shl-wire-note" id="shl-wire-note">
                  Linked record overhead: {countFmt.format(out.shlinkBytes)} B · Encrypted (AES-256)
                  {lr.mode === "bound-local" && lr.remoteCardBytes !== null
                    ? ` · ${countFmt.format(lr.remoteCardBytes)} B signed ${lr.remoteCodecName}`
                    : ""}
                </p>
              </>
            )}
          </div>
        ) : (
          <p className="note" id="shl-off-note" style={{ margin: 0 }}>
            Optional SMART Health Link (works with all codecs): pair an encrypted full online
            record with this offline QR summary (<strong>Summary with link</strong>), or create a
            compact card with no inline health data (<strong>Link-only card</strong>).
          </p>
        )}
      </div>
    </section>
  );
}
