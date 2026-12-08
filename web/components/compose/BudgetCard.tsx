import {
  BUDGET_TARGETS,
  classifyStepLossBadge,
  getBudgetStepsForCodec,
} from "../../core/compose/budget.ts";
import { countFmt, fmtQrVer } from "../../core/compose/format.ts";
import { activeCodecName, effectiveLinkMode } from "../../core/compose/state.ts";
import { useComposeStore } from "../../stores/compose-store.ts";

export function BudgetCard() {
  const state = useComposeStore((s) => s);
  const out = state.output;
  const linkMode = effectiveLinkMode(state);
  const codecName = activeCodecName(state);
  const steps = getBudgetStepsForCodec(codecName);

  if (linkMode === "link-only") {
    return (
      <section className="control-card budget-panel is-compact" id="budget-panel" aria-labelledby="budget-h">
        <div className="budget-note-only">
          <h2 id="budget-h" className="budget-inline-h">
            <span className="step-num">1b</span>QR Size Budget
          </h2>
          <p className="budget-note-text">
            Link-only cards carry no inline health data — no trimming needed.
          </p>
        </div>
      </section>
    );
  }

  if (!steps || steps.length === 0) {
    const qrBit =
      out?.qrL != null
        ? ` (currently ${countFmt.format(out.cardBytes.length)} B · Version ${out.qrL}-L)`
        : "";
    return (
      <section className="control-card budget-panel is-compact" id="budget-panel" aria-labelledby="budget-h">
        <div className="budget-note-only">
          <h2 id="budget-h" className="budget-inline-h">
            <span className="step-num">1b</span>QR Size Budget
          </h2>
          <p className="budget-note-text">
            <code>{codecName}</code> already fits in a compact QR code{qrBit} and has no trimming
            steps.
          </p>
        </div>
      </section>
    );
  }

  const analysis = state.budgetResult;
  const hasRealShlink = linkMode === "summary-with-link" && Boolean(out && out.shlinkBytes > 0);
  const displayActiveQr = hasRealShlink && out ? out.qrL : analysis?.active.qrVersion ?? null;

  const headerTag = (() => {
    if (state.budgetBusy) return <span className="tag tag-raw">Checking…</span>;
    if (analysis) {
      if (analysis.appliedSteps.length > 0 && analysis.active.fits) {
        return <span className="tag tag-zstd">Trimmed → {fmtQrVer(displayActiveQr)}</span>;
      }
      if (analysis.appliedSteps.length > 0 && !analysis.active.fits) {
        return <span className="tag tag-raw">Best {fmtQrVer(displayActiveQr)}</span>;
      }
      if (analysis.targetQrVersion !== null && analysis.active.fits) {
        return <span className="tag tag-zstd">Fits Version {analysis.targetQrVersion}-L</span>;
      }
      if (analysis.targetQrVersion !== null && !analysis.active.fits) {
        return <span className="tag tag-raw">Exceeds Version {analysis.targetQrVersion}-L</span>;
      }
    } else if (out?.qrL != null && out.qrL > 25) {
      return <span className="tag tag-raw">Full {fmtQrVer(out.qrL)}</span>;
    }
    return (
      <span className="tag">
        {steps.length} {steps.length === 1 ? "step" : "steps"}
      </span>
    );
  })();

  const shlinkReserveNote =
    analysis && analysis.reserveShlinkBytes > 0 && !hasRealShlink
      ? ` · +${countFmt.format(analysis.reserveShlinkBytes)} B reserved for linked record`
      : "";

  let summaryClass = "budget-summary";
  if (state.budgetBusy) summaryClass += " is-busy";
  else if (analysis) {
    if (analysis.appliedSteps.length === 0 && analysis.targetQrVersion !== null && analysis.active.fits) {
      summaryClass += " is-fits";
    } else if (analysis.appliedSteps.length > 0 && (analysis.targetQrVersion === null || analysis.active.fits)) {
      summaryClass += " is-thinned";
    } else if (analysis.targetQrVersion !== null && !analysis.active.fits) {
      summaryClass += " is-exceeds";
    }
  } else if (out && (out.qrL === null || out.qrL > 25)) {
    summaryClass += " is-hint";
  }

  const origLabel = analysis
    ? hasRealShlink
      ? `${countFmt.format(analysis.original.cardBytes)} B`
      : `${countFmt.format(analysis.original.cardBytes)} B (${fmtQrVer(analysis.original.qrVersion)})`
    : "";
  const activeLabel = analysis
    ? hasRealShlink && out
      ? `${countFmt.format(analysis.active.cardBytes)} B + ${countFmt.format(out.shlinkBytes)} B link = ${countFmt.format(out.cardBytes.length)} B (${fmtQrVer(out.qrL)})`
      : `${countFmt.format(analysis.active.cardBytes)} B (${fmtQrVer(analysis.active.qrVersion)})`
    : "";
  const stepCountLabel = analysis
    ? `${analysis.appliedSteps.length} ${analysis.appliedSteps.length === 1 ? "step" : "steps"} applied`
    : "";
  const modeNote = analysis?.mode === "manual" ? " · manual override" : "";
  const showResetBtn =
    Boolean(analysis) &&
    (analysis!.appliedSteps.length > 0 || state.budgetTarget !== "off" || state.budgetMode === "manual");

  return (
    <section className="control-card budget-panel" id="budget-panel" aria-labelledby="budget-h">
      <div className="control-card-head">
        <h2 id="budget-h">
          <span className="step-num">1b</span>QR Size Budget
        </h2>
        {headerTag}
      </div>

      <div className="budget-targets" role="radiogroup" aria-label="Target QR size">
        {BUDGET_TARGETS.map((opt) => {
          const isActive =
            opt.value === "off"
              ? state.budgetTarget === "off" && state.budgetMode === "auto"
              : state.budgetTarget === opt.value;
          return (
            <button
              key={String(opt.value)}
              type="button"
              className={`seg-btn budget-target-btn${isActive ? " is-active" : ""}`}
              data-budget-target={String(opt.value)}
              aria-checked={isActive}
              onClick={() => state.setBudgetTarget(opt.value)}
            >
              <span className="budget-target-main">{opt.label}</span>
              <span className="budget-target-sub">{opt.sublabel}</span>
            </button>
          );
        })}
      </div>

      {state.budgetError && (
        <div className="inline-error" role="alert">
          {state.budgetError}
        </div>
      )}

      <div className={summaryClass}>
        {state.budgetBusy ? (
          <p className="budget-summary-line">
            Calculating trim steps for <code>{codecName}</code>…
          </p>
        ) : analysis ? (
          <>
            {analysis.appliedSteps.length === 0 && analysis.targetQrVersion !== null && analysis.active.fits ? (
              <p className="budget-summary-line">
                Already fits <strong>Version {analysis.targetQrVersion}-L</strong> ({activeLabel}
                {shlinkReserveNote}) — no trimming needed.
              </p>
            ) : analysis.appliedSteps.length > 0 && (analysis.targetQrVersion === null || analysis.active.fits) ? (
              <p className="budget-summary-line">
                Trimmed <strong>{origLabel}</strong> → <strong>{activeLabel}</strong>
                {analysis.savedBytes > 0 && (
                  <>
                    {" "}
                    · Saved <strong>{countFmt.format(analysis.savedBytes)} B</strong>
                  </>
                )}{" "}
                ({stepCountLabel + modeNote + shlinkReserveNote})
              </p>
            ) : analysis.targetQrVersion !== null && !analysis.active.fits ? (
              <p className="budget-summary-line">
                {analysis.appliedSteps.length > 0 ? (
                  <>
                    Best size <strong>{activeLabel}</strong> after {stepCountLabel} (down from{" "}
                    {origLabel}
                    {shlinkReserveNote}) — still exceeds{" "}
                    <strong>Version {analysis.targetQrVersion}-L</strong>.
                  </>
                ) : (
                  <>
                    Still exceeds <strong>Version {analysis.targetQrVersion}-L</strong> ({origLabel}
                    {shlinkReserveNote}) — no trim step reduced this record further.
                  </>
                )}
              </p>
            ) : (
              <p className="budget-summary-line">
                Full record: <strong>{origLabel}</strong> — pick a QR size above or toggle
                individual trim steps below.
              </p>
            )}

            {(analysis.appliedLossBadges.length > 0 || showResetBtn) && (
              <div className="budget-summary-foot">
                <div className="budget-loss-pills">
                  {analysis.appliedLossBadges.map((b) => (
                    <span key={b.kind} className={`loss-badge ${b.cssClass}`}>
                      {b.label}
                    </span>
                  ))}
                </div>
                {showResetBtn && (
                  <button
                    type="button"
                    className="small"
                    id="budget-reset-btn"
                    onClick={() => state.resetBudget()}
                  >
                    Reset to full record
                  </button>
                )}
              </div>
            )}

            {analysis.targetQrVersion !== null && !analysis.active.fits && (
              <div className="budget-exceeds-advice">
                <span>
                  Pair with a <strong>Linked Record</strong> (<em>Summary with link</em> or{" "}
                  <em>Link-only card</em>), or choose a larger QR size.
                </span>
                <button
                  type="button"
                  className="small"
                  id="budget-link-only-btn"
                  onClick={() => state.setLinkMode("link-only")}
                >
                  Use Link-only card
                </button>
              </div>
            )}
          </>
        ) : out ? (
          out.qrL === null || out.qrL > 25 ? (
            <p className="budget-summary-line">
              Full record:{" "}
              <strong>
                {countFmt.format(out.cardBytes.length)} B · {fmtQrVer(out.qrL)}
              </strong>{" "}
              (exceeds Version 25-L phone-screen target) — pick <strong>Version 25-L</strong> above
              to trim automatically, or toggle individual steps below.
            </p>
          ) : (
            <p className="budget-summary-line">
              Full record:{" "}
              <strong>
                {countFmt.format(out.cardBytes.length)} B · {fmtQrVer(out.qrL)}
              </strong>{" "}
              — pick a QR size above or toggle individual trim steps below.
            </p>
          )
        ) : (
          <p className="budget-summary-line">
            Pick a QR size above or toggle individual trim steps below to test trimming live.
          </p>
        )}
      </div>

      {analysis?.shlinkRecommended && linkMode === "off" && (
        <div className="budget-shlink-cta" role="region" aria-label="Recommended linked record">
          <p className="budget-shlink-cta-text">
            This card was trimmed to fit the QR code (marked <code>SUBSETTED</code>). Attach the
            full record as a linked record so recipients can open everything in one tap.
          </p>
          <button
            type="button"
            className="small primary"
            id="budget-attach-shlink-btn"
            onClick={() => state.attachShlinkForBudget()}
          >
            Attach full linked record →
          </button>
        </div>
      )}

      <details
        className="budget-steps-details"
        id="budget-steps-details"
        open={state.budgetStepsOpen}
        onToggle={(e) => state.setBudgetStepsOpen(e.currentTarget.open)}
      >
        <summary>
          Trim steps for <code>{codecName}</code> ({steps.length}{" "}
          {steps.length === 1 ? "step" : "steps"}
          {analysis && analysis.appliedSteps.length > 0
            ? ` · ${analysis.appliedSteps.length} applied`
            : ""}
          )
        </summary>
        <div className="budget-steps">
          {steps.map((step, idx) => {
            const row = analysis?.rows[idx];
            const badge = row ? row.badge : classifyStepLossBadge(step);
            const checked = row
              ? row.applied
              : state.budgetMode === "manual" && state.budgetManualStepIds.includes(step.id);
            const disabled = row ? !row.changed : false;
            const receiptText = row ? (row.changed ? row.receipt : "") : step.description;

            return (
              <label
                key={step.id}
                className={`budget-step-row${checked ? " is-applied" : ""}${disabled ? " is-noop" : ""}`}
              >
                <input
                  type="checkbox"
                  data-budget-step={step.id}
                  checked={checked}
                  disabled={disabled}
                  onChange={(e) => state.toggleBudgetStep(step.id, e.target.checked)}
                />
                <span className="budget-step-body">
                  <span className="budget-step-top">
                    <span className="budget-step-title">{step.label}</span>
                    <span className={`loss-badge ${badge.cssClass}`}>{badge.label}</span>
                    {!row ? (
                      <span className="budget-step-metric is-idle">Click to test</span>
                    ) : row.changed ? (
                      <span className={`budget-step-metric${row.savedBytes > 0 ? " is-saved" : ""}`}>
                        {countFmt.format(row.cardBytes)} B · {fmtQrVer(row.qrVersion)}
                        {row.savedBytes > 0 ? ` (−${countFmt.format(row.savedBytes)} B)` : ""}
                      </span>
                    ) : (
                      <span className="budget-step-metric is-noop">No change</span>
                    )}
                  </span>
                  {receiptText && <span className="budget-step-receipt">{receiptText}</span>}
                </span>
              </label>
            );
          })}
        </div>
      </details>
    </section>
  );
}
