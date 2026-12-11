import {
  BUDGET_TARGETS,
  classifyStepLossBadge,
  getBudgetStepsForCodec,
  type BudgetTarget,
} from "../../core/compose/budget.ts";
import { countFmt, fmtQrVer } from "../../core/compose/format.ts";
import { activeCodecName, effectiveLinkMode } from "../../core/compose/state.ts";
import { useComposeStore } from "../../stores/compose-store.ts";

const TARGET_META: Record<
  Exclude<BudgetTarget, "off">,
  { short: string; activeCap: string; capBytes: number; name: string }
> = {
  22: { short: "Classic · V22-L", activeCap: "(≤952 B)", capBytes: 952, name: "Classic V22-L" },
  25: { short: "Screen · V25-L", activeCap: "(≤1.2 KB)", capBytes: 1200, name: "Screen V25-L" },
  33: { short: "Dense · V33-L", activeCap: "(≤2.0 KB)", capBytes: 2000, name: "Dense V33-L" },
};

function formatSegmentLabel(value: BudgetTarget, isActive: boolean): string {
  if (value === "off") return "Full Record";
  const meta = TARGET_META[value];
  return isActive ? `${meta.short} ${meta.activeCap}` : meta.short;
}

export function BudgetCard() {
  const state = useComposeStore((s) => s);
  const out = state.output;
  const linkMode = effectiveLinkMode(state);
  const codecName = activeCodecName(state);
  const steps = getBudgetStepsForCodec(codecName);

  if (linkMode === "link-only") {
    return (
      <section
        className="control-card budget-panel is-compact"
        id="budget-panel"
        aria-labelledby="budget-h"
      >
        <div className="budget-note-only">
          <h2 id="budget-h" className="budget-inline-h">
            <span className="step-kicker">2 ·</span> QR Scan Budget &amp; Clinical Trimming
          </h2>
          <p className="budget-note-text">
            Link-only cards carry no inline health data — no clinical trimming needed.
          </p>
        </div>
      </section>
    );
  }

  if (!steps || steps.length === 0) {
    const headroomNote =
      out?.qrL != null && out.cardBytes.length <= 1200
        ? `${countFmt.format(out.cardBytes.length)} B fits Screen V25-L (${fmtQrVer(out.qrL)}) with ${countFmt.format(1200 - out.cardBytes.length)} B headroom — fixed compact schema, 0 trim steps needed.`
        : out?.qrL != null
          ? `${countFmt.format(out.cardBytes.length)} B (${fmtQrVer(out.qrL)}) — fixed compact schema with no optional trim steps.`
          : `Fixed compact schema — no optional trim steps.`;
    return (
      <section
        className="control-card budget-panel is-compact"
        id="budget-panel"
        aria-labelledby="budget-h"
      >
        <div className="control-card-head is-borderless">
          <h2 id="budget-h">
            <span className="step-kicker">2 ·</span> QR Scan Budget &amp; Clinical Trimming
          </h2>
          {out?.qrL != null && (
            <span className="mono-chip is-emerald">V{out.qrL}-L · Fits</span>
          )}
        </div>
        <p className="budget-note-text">
          <code>{codecName}</code>: {headroomNote}
        </p>
      </section>
    );
  }

  const analysis = state.budgetResult;
  const hasRealShlink = linkMode === "summary-with-link" && Boolean(out && out.shlinkBytes > 0);
  const displayActiveQr = hasRealShlink && out ? out.qrL : analysis?.active.qrVersion ?? null;

  const headerTag = (() => {
    if (state.budgetBusy) return <span className="mono-chip is-amber">Checking…</span>;
    if (analysis) {
      if (analysis.appliedSteps.length > 0 && analysis.active.fits) {
        return <span className="mono-chip is-emerald">Trimmed → {fmtQrVer(displayActiveQr)}</span>;
      }
      if (analysis.appliedSteps.length > 0 && !analysis.active.fits) {
        return <span className="mono-chip is-amber">Best {fmtQrVer(displayActiveQr)}</span>;
      }
      if (analysis.targetQrVersion !== null && !analysis.active.fits) {
        return (
          <span className="mono-chip is-amber">Exceeds V{analysis.targetQrVersion}-L</span>
        );
      }
    } else if (out?.qrL != null && out.qrL > 25) {
      return <span className="mono-chip is-amber">Full · V{out.qrL}-L</span>;
    }
    return null;
  })();

  const shlinkReserveNote =
    analysis && analysis.reserveShlinkBytes > 0 && !hasRealShlink
      ? ` · +${countFmt.format(analysis.reserveShlinkBytes)} B reserved for link`
      : "";

  const isExceeds = Boolean(analysis && analysis.targetQrVersion !== null && !analysis.active.fits);
  let summaryClass = "budget-summary";
  if (state.budgetBusy) summaryClass += " is-busy";
  else if (isExceeds) summaryClass += " is-exceeds";
  else if (analysis && analysis.appliedSteps.length > 0) summaryClass += " is-thinned";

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
          <span className="step-kicker">2 ·</span> QR Scan Budget &amp; Clinical Trimming
        </h2>
        {headerTag}
      </div>

      <div className="seg-track budget-targets" role="radiogroup" aria-label="Target QR size">
        {BUDGET_TARGETS.map((opt) => {
          const isActive =
            opt.value === "off"
              ? state.budgetTarget === "off" && state.budgetMode === "auto"
              : state.budgetTarget === opt.value;
          return (
            <button
              key={String(opt.value)}
              type="button"
              role="radio"
              className={`seg-pill budget-target-btn${isActive ? " is-active" : ""}`}
              data-budget-target={String(opt.value)}
              aria-checked={isActive}
              onClick={() => state.setBudgetTarget(opt.value)}
            >
              {formatSegmentLabel(opt.value, isActive)}
            </button>
          );
        })}
      </div>

      {state.budgetError && (
        <div className="inline-error" role="alert">
          {state.budgetError}
        </div>
      )}

      <div className={summaryClass} aria-busy={state.budgetBusy}>
        {state.budgetBusy && !analysis ? (
          <p className="budget-summary-line">
            Evaluating clinical trim steps for <code>{codecName}</code>…
          </p>
        ) : analysis ? (
          <>
            {analysis.appliedSteps.length === 0 &&
            analysis.targetQrVersion !== null &&
            analysis.active.fits ? (
              (() => {
                const tMeta = TARGET_META[analysis.targetQrVersion as 22 | 25 | 33];
                const curBytes = out ? out.cardBytes.length : analysis.active.cardBytes;
                const headroom = tMeta ? Math.max(0, tMeta.capBytes - curBytes) : 0;
                return (
                  <p className="budget-summary-line">
                    <strong className="mono">{countFmt.format(curBytes)} B</strong> fits{" "}
                    {tMeta ? tMeta.name : `Version ${analysis.targetQrVersion}-L`}
                    {headroom > 0 && (
                      <>
                        {" "}
                        with <strong className="mono">{countFmt.format(headroom)} B</strong> headroom
                      </>
                    )}
                    {shlinkReserveNote} — 0 trim steps needed
                  </p>
                );
              })()
            ) : analysis.appliedSteps.length > 0 &&
              (analysis.targetQrVersion === null || analysis.active.fits) ? (
              <p className="budget-summary-line">
                Trimmed <strong className="mono">{origLabel}</strong> →{" "}
                <strong className="mono">{activeLabel}</strong>
                {analysis.savedBytes > 0 && (
                  <>
                    {" "}
                    · <span className="telemetry-saved">saved {countFmt.format(analysis.savedBytes)} B</span>
                  </>
                )}{" "}
                ({stepCountLabel + modeNote + shlinkReserveNote})
              </p>
            ) : analysis.targetQrVersion !== null && !analysis.active.fits ? (
              <p className="budget-summary-line">
                {analysis.appliedSteps.length > 0 ? (
                  <>
                    Best size <strong className="mono">{activeLabel}</strong> after {stepCountLabel}{" "}
                    (down from {origLabel}
                    {shlinkReserveNote}) — still exceeds{" "}
                    <strong>Version {analysis.targetQrVersion}-L</strong>.
                  </>
                ) : (
                  <>
                    Exceeds <strong>Version {analysis.targetQrVersion}-L</strong> ({origLabel}
                    {shlinkReserveNote}) — no trim step reduced this record further.
                  </>
                )}
              </p>
            ) : (
              <p className="budget-summary-line">
                Full record: <strong className="mono">{origLabel}</strong> — pick a QR target above
                or toggle individual trim steps below.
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
                    className="small quiet-btn"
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
                  Pair with a <strong>SMART Health Link</strong> below, or select a larger QR budget.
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
          out.qrL !== null && out.cardBytes.length <= 1200 ? (
            <p className="budget-summary-line">
              <strong className="mono">{countFmt.format(out.cardBytes.length)} B</strong> fits Screen
              V25-L with{" "}
              <strong className="mono">{countFmt.format(1200 - out.cardBytes.length)} B</strong>{" "}
              headroom — 0 trim steps needed
            </p>
          ) : out.qrL === null || out.qrL > 25 ? (
            <p className="budget-summary-line">
              Full record:{" "}
              <strong className="mono">
                {countFmt.format(out.cardBytes.length)} B · {fmtQrVer(out.qrL)}
              </strong>{" "}
              (exceeds 1.2 KB Screen target) — select <strong>Screen · V25-L</strong> above to trim
              automatically
            </p>
          ) : (
            <p className="budget-summary-line">
              Full record:{" "}
              <strong className="mono">
                {countFmt.format(out.cardBytes.length)} B · {fmtQrVer(out.qrL)}
              </strong>{" "}
              — select a QR budget above or preview optional trim steps
            </p>
          )
        ) : (
          <p className="budget-summary-line">
            Select a QR scan budget above or preview individual clinical trim steps below.
          </p>
        )}
      </div>

      {analysis?.shlinkRecommended && linkMode === "off" && (
        <div className="budget-shlink-cta" role="region" aria-label="Recommended linked record">
          <p className="budget-shlink-cta-text">
            Marked <code>SUBSETTED</code> after trimming — attach the full encrypted record via SMART
            Health Link so clinicians can fetch everything in one tap.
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
        className="quiet-disclosure budget-steps-details"
        id="budget-steps-details"
        open={state.budgetStepsOpen}
        onToggle={(e) => state.setBudgetStepsOpen(e.currentTarget.open)}
      >
        <summary>
          {analysis && analysis.appliedSteps.length > 0
            ? `Review ${steps.length} clinical trim ${steps.length === 1 ? "step" : "steps"} (${analysis.appliedSteps.length} applied)`
            : `Preview ${steps.length} optional trim ${steps.length === 1 ? "step" : "steps"}`}
        </summary>
        <div className="budget-steps">
          {steps.map((step, idx) => {
            const row = analysis?.rows[idx];
            const badge = row ? row.badge : classifyStepLossBadge(step);
            const checked =
              state.budgetMode === "manual"
                ? state.budgetManualStepIds.includes(step.id)
                : Boolean(row?.applied);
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
                      <span
                        className={`budget-step-metric${row.savedBytes > 0 ? " is-saved" : ""}`}
                      >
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

      {analysis && analysis.appliedSteps.length > 0 && (
        <div className="thinning-report-card" role="region" aria-label="Transparent thinning report">
          <div className="thinning-report-head">
            <span className="thinning-report-title">Thinning Report</span>
            <span className="mono-chip is-amber">
              {analysis.appliedSteps.length} {analysis.appliedSteps.length === 1 ? "trim" : "trims"} · −
              {countFmt.format(analysis.savedBytes)} B
            </span>
          </div>
          <ul className="thinning-report-list">
            {analysis.appliedSteps.map((step) => {
              const row = analysis.rows.find((r) => r.step.id === step.id);
              return (
                <li key={step.id}>
                  <strong>{step.label}</strong> — {row?.receipt || step.description}
                </li>
              );
            })}
          </ul>
        </div>
      )}
    </section>
  );
}
