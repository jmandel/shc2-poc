/**
 * web/components/cards/OncologyMcodeCard.tsx — Declarative React 19 card for
 * Cancer Treatment, Biomarker & Survivorship Passports (mCODE).
 */
import { capFirst, fmtDate, fmtInt, fmtPeriod } from "../../core/viewer/fhir-helpers.ts";
import {
  extractOncologyMcodeViewModel,
  fmtGy,
  scoreOncologyMcode,
} from "../../core/viewer/view-models/oncology-mcode.ts";
import { JumpNav, QrCardKpiTile, RecordHeader } from "./CardPrimitives.tsx";
import type { ReactCardPlugin, ReactCardProps } from "./registry.ts";

export const ONCOLOGY_MCODE_CSS = `
.onc-irae { margin: var(--space-3) 0; padding: var(--space-4); border: 2px solid #B42318; border-left: 7px double #B42318; border-radius: var(--radius-md); background: #FEF2F2; color: var(--fg-1); }
.onc-irae-head { display: flex; flex-wrap: wrap; justify-content: space-between; align-items: center; gap: var(--space-2); margin-bottom: var(--space-2); }
.onc-irae-title { font-size: var(--fs-md); font-weight: 800; color: #8A1710; letter-spacing: -0.01em; }
.onc-irae-body { font-size: var(--fs-sm); line-height: 1.5; margin: 0 0 var(--space-2); }
.onc-irae-meta { display: flex; flex-wrap: wrap; gap: var(--space-2) var(--space-4); font-size: var(--fs-xs); color: var(--fg-2); align-items: center; }
.onc-cardio-warn { margin: var(--space-3) 0; padding: var(--space-3) var(--space-4); border: 1.5px solid #B47B00; border-left: 5px solid #B47B00; border-radius: var(--radius-md); background: #FFFBF0; color: var(--fg-1); font-size: var(--fs-sm); }
.onc-cardio-warn strong { color: #6E4900; }
.onc-hero { display: grid; grid-template-columns: minmax(0, 1fr) auto; gap: var(--space-4); align-items: start; margin: var(--space-4) 0; padding: var(--space-4); border: 1px solid var(--border-strong); border-top: 4px solid var(--brand); border-radius: var(--radius-md); background: var(--surface); }
@media (max-width: 40rem) { .onc-hero { grid-template-columns: minmax(0, 1fr); } }
.onc-hero-k { font-size: var(--fs-xs); font-weight: 700; text-transform: uppercase; letter-spacing: 0.05em; color: var(--fg-3); }
.onc-hero-dx { font-size: var(--fs-xl); font-weight: 750; color: var(--fg-1); line-height: 1.2; margin: 4px 0 6px; overflow-wrap: anywhere; }
.onc-hero-meta { display: flex; flex-wrap: wrap; gap: var(--space-1) var(--space-3); font-size: var(--fs-sm); color: var(--fg-2); }
.onc-stage-box { min-width: 9.5rem; padding: var(--space-3) var(--space-4); border: 2px solid var(--fg-1); border-radius: var(--radius-md); background: var(--bg-alt); text-align: center; }
.onc-stage-k { display: block; font-size: var(--fs-xs); font-weight: 700; text-transform: uppercase; letter-spacing: 0.06em; color: var(--fg-2); }
.onc-stage-v { display: block; font-size: 1.75rem; font-weight: 800; color: var(--fg-1); line-height: 1.15; margin: 2px 0 4px; letter-spacing: -0.02em; }
.onc-stage-tnm { display: inline-block; font-family: var(--font-mono); font-size: var(--fs-xs); font-weight: 700; padding: 2px 8px; border-radius: var(--radius-sm); background: var(--surface); border: 1px solid var(--border-strong); color: var(--fg-1); }
.onc-stage-dt { display: block; font-size: 0.72rem; color: var(--fg-3); margin-top: 4px; }
.onc-mets { margin-top: var(--space-3); padding-top: var(--space-2); border-top: 1px solid var(--border-subtle); display: flex; flex-wrap: wrap; gap: var(--space-2); align-items: center; font-size: var(--fs-xs); }
.onc-met-chip { display: inline-flex; align-items: center; gap: 4px; padding: 2px 9px; border-radius: var(--radius-pill); background: #FDECEB; border: 1px solid #B42318; color: #8A1710; font-weight: 700; }
.onc-ecog-dots { display: inline-flex; gap: 4px; margin-top: 4px; }
.onc-ecog-dot { width: 10px; height: 10px; border-radius: 50%; border: 1.5px solid var(--border-strong); background: var(--surface); }
.onc-ecog-dot.onc-on { background: var(--brand); border-color: var(--brand-ink); }
.onc-bio-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 11.5rem), 1fr)); gap: var(--space-3); margin: var(--space-3) 0; }
.onc-bio-chip { padding: var(--space-3); border: 1px solid var(--border); border-radius: var(--radius-md); background: var(--surface); min-width: 0; overflow-wrap: anywhere; display: flex; flex-direction: column; gap: 4px; }
.onc-bio-chip.onc-bio-pos { border-color: #0E6FB8; border-left: 4px solid #0E6FB8; background: #F4FAFE; }
.onc-bio-chip.onc-bio-caut { border-color: #B47B00; border-left: 4px solid #B47B00; background: #FFFDF5; }
.onc-bio-chip.onc-bio-neg { border-left: 4px solid var(--border-strong); background: var(--surface); }
.onc-bio-top { display: flex; justify-content: space-between; align-items: baseline; gap: var(--space-2); }
.onc-bio-gene { font-size: var(--fs-md); font-weight: 800; color: var(--fg-1); }
.onc-bio-hgnc { font-size: 0.7rem; color: var(--fg-3); font-family: var(--font-mono); }
.onc-bio-detail { font-size: var(--fs-xs); font-family: var(--font-mono); font-weight: 600; color: var(--fg-1); }
.onc-bio-date { font-size: 0.72rem; color: var(--fg-3); margin-top: auto; }
.onc-reg-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 18rem), 1fr)); gap: var(--space-3); margin: var(--space-3) 0; }
.onc-reg-card { padding: var(--space-4); border: 1px solid var(--border); border-radius: var(--radius-md); background: var(--surface); min-width: 0; overflow-wrap: anywhere; display: flex; flex-direction: column; gap: var(--space-2); }
.onc-reg-card.onc-reg-active { border-left: 4px solid var(--brand); }
.onc-reg-card.onc-reg-stopped { border-left: 4px solid #B42318; background: #FFFCFC; }
.onc-reg-card.onc-reg-done { border-left: 4px solid #2A7B4F; }
.onc-reg-head { display: flex; flex-wrap: wrap; justify-content: space-between; align-items: flex-start; gap: var(--space-2); }
.onc-reg-name { font-size: var(--fs-md); font-weight: 700; color: var(--fg-1); line-height: 1.25; }
.onc-reg-tags { display: flex; flex-wrap: wrap; gap: 4px; }
.onc-prog-wrap { margin-top: 2px; }
.onc-prog-lbl { display: flex; justify-content: space-between; font-size: var(--fs-xs); font-weight: 600; color: var(--fg-2); margin-bottom: 4px; font-variant-numeric: tabular-nums; }
.onc-prog-track { height: 10px; border-radius: var(--radius-pill); background: var(--border-subtle); overflow: hidden; border: 1px solid var(--border); }
.onc-prog-fill { height: 100%; background: var(--brand); border-radius: var(--radius-pill); }
.onc-prog-fill.onc-fill-done { background: #2A7B4F; }
.onc-prog-fill.onc-fill-stop { background: #B45309; }
.onc-rad-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 17rem), 1fr)); gap: var(--space-3); margin: var(--space-3) 0; }
.onc-rad-card { padding: var(--space-4); border: 1px solid var(--border); border-top: 3px solid #6E4FA2; border-radius: var(--radius-md); background: var(--surface); min-width: 0; overflow-wrap: anywhere; }
.onc-rad-dose { font-size: var(--fs-xl); font-weight: 800; color: var(--fg-1); font-variant-numeric: tabular-nums; margin: 4px 0; }
.onc-rad-dose span { font-size: var(--fs-sm); font-weight: 600; color: var(--fg-2); }
`;

function OncologyMcodeCard({ ctx, recActions, afterHeader }: ReactCardProps) {
  const m = extractOncologyMcodeViewModel(ctx.bundle);

  const tags = [
    "Oncology Passport (mCODE)",
    ...(m.stage?.group ? [`Stage ${m.stage.group}`] : []),
  ];

  const cs = m.primary?.clinicalStatus ?? "";
  const statusPillCls =
    cs === "remission" || cs === "resolved"
      ? "pill pill-ok"
      : cs === "recurrence"
        ? "pill pill-alert"
        : "pill pill-brand";

  const hasStatusPills = Boolean(cs || m.activeImmunoFlags.length > 0);
  const hasIdent = Boolean(
    m.patient.name ||
      m.patient.birthDate ||
      m.patient.gender ||
      m.oncologist.name ||
      m.center.name,
  );

  const subtitle = (
    <>
      {hasStatusPills && (
        <p className="codec-head-tags">
          {cs && <span className={statusPillCls}>{capFirst(cs)}</span>}
          {m.activeImmunoFlags.length > 0 && (
            <span className="pill pill-alert">⚠ Immunotherapy irAE Alert</span>
          )}
        </p>
      )}
      {hasIdent && (
        <div className="rec-ident">
          {m.patient.name && (
            <span>
              <strong>Patient:</strong> {m.patient.name}
            </span>
          )}
          {m.patient.birthDate && (
            <span>
              <strong>DOB:</strong> <span className="mono">{m.patient.birthDate}</span>
              {m.patient.age != null ? ` (${m.patient.age} yr)` : ""}
            </span>
          )}
          {m.patient.gender && (
            <span>
              <strong>Sex:</strong> {m.patient.gender}
            </span>
          )}
          {m.oncologist.name && (
            <span>
              <strong>Oncologist:</strong> {m.oncologist.name}
            </span>
          )}
          {m.center.name && (
            <span>
              <strong>Center:</strong> {m.center.name}
            </span>
          )}
        </div>
      )}
    </>
  );

  const ecogSummary = m.ecog
    ? m.ecog.description.length > 58
      ? `${m.ecog.description.slice(0, 58)}…`
      : m.ecog.description
    : m.karnofsky
      ? `KPS ${m.karnofsky.score}%`
      : "No performance score";

  return (
    <>
      <RecordHeader
        tags={tags}
        title={m.title}
        subtitle={subtitle}
        meta={ctx.label}
        recActions={recActions}
      />
      {afterHeader}
      <JumpNav items={m.jumpItems} />

      {/* 1. Emergency Immunotherapy irAE Alert Banner */}
      {m.activeImmunoFlags.map((f, idx) => (
        <div key={idx} className="onc-irae" role="alert">
          <div className="onc-irae-head">
            <span className="onc-irae-title">⚠ EMERGENCY IMMUNOTHERAPY ALERT — irAE RISK</span>
            {f.codecDerived && (
              <span className="pill pill-derived">codec-derived safety flag</span>
            )}
          </div>
          <p className="onc-irae-body">{f.text}</p>
          <div className="onc-irae-meta">
            {(f.start || f.end) && (
              <span>
                <strong>Exposure period:</strong>{" "}
                {fmtPeriod({ start: f.start, end: f.end }, "Not recorded")}
              </span>
            )}
            {m.urgentPhone && (
              <span>
                <strong>Urgent Oncology Contact:</strong>{" "}
                {m.urgentTelHref ? (
                  <a href={m.urgentTelHref}>
                    <strong>{m.urgentPhone}</strong>
                  </a>
                ) : (
                  m.urgentPhone
                )}
              </span>
            )}
          </div>
        </div>
      ))}

      {/* Cardiotoxic cumulative dose safety banner */}
      {m.cardioNotes.length > 0 && (
        <div className="onc-cardio-warn" role="status">
          <strong>⚠ Lifetime Cardiotoxic Exposure Recorded:</strong>{" "}
          {m.cardioNotes.map((c) => `${c.note} (${c.reg})`).join(" · ")} — Consider
          baseline/surveillance echocardiography and cumulative anthracycline limits.
        </div>
      )}

      {/* 2. Primary Cancer Hero + Bold TNM Stage Badge */}
      {m.primary && (
        <div className="onc-hero">
          <div style={{ minWidth: 0 }}>
            <span className="onc-hero-k">Primary Cancer Diagnosis</span>
            <div className="onc-hero-dx">{m.primary.display}</div>
            {m.primary.snomedDisplay &&
              m.primary.snomedDisplay.toLowerCase() !== m.primary.display.toLowerCase() && (
                <div className="note" style={{ marginBottom: "6px" }}>
                  {m.primary.snomedDisplay}
                </div>
              )}
            <div className="onc-hero-meta">
              {m.primary.bodySite && (
                <span>
                  <strong>Site:</strong> {m.primary.bodySite}
                </span>
              )}
              {m.primary.diagnosisDate && (
                <span>
                  <strong>Diagnosed:</strong> {fmtDate(m.primary.diagnosisDate)}
                </span>
              )}
              {m.primary.icd10Code && (
                <span className="mono">ICD-10: {m.primary.icd10Code}</span>
              )}
              {m.primary.snomedCode && (
                <span className="mono">SNOMED: {m.primary.snomedCode}</span>
              )}
            </div>
            {m.metastases.length > 0 && (
              <div className="onc-mets">
                <strong>Metastatic sites ({m.metastases.length}):</strong>{" "}
                {m.metastases.map((ms, idx) => (
                  <span key={idx} className="onc-met-chip">
                    ◆ {ms.site}
                    {ms.icd10 && (
                      <>
                        {" "}
                        <span className="mono">({ms.icd10})</span>
                      </>
                    )}
                  </span>
                ))}
              </div>
            )}
          </div>
          {m.stage ? (
            <div
              className="onc-stage-box"
              aria-label={`Cancer Stage ${m.stage.group}${m.tnmParts ? `, ${m.tnmParts}` : ""}`}
            >
              <span className="onc-stage-k">{m.stage.kind} Stage</span>
              <span className="onc-stage-v">{m.stage.group}</span>
              {m.tnmParts && <span className="onc-stage-tnm">{m.tnmParts}</span>}
              {m.stage.date && (
                <span className="onc-stage-dt">{fmtDate(m.stage.date)}</span>
              )}
            </div>
          ) : m.primary.stageSummaryText ? (
            <div className="onc-stage-box">
              <span className="onc-stage-k">Stage</span>
              <span className="onc-stage-v" style={{ fontSize: "1.15rem" }}>
                {m.primary.stageSummaryText}
              </span>
            </div>
          ) : (
            <div className="onc-stage-box">
              <span className="onc-stage-k">Stage</span>
              <span
                className="onc-stage-v"
                style={{ fontSize: "1rem", color: "var(--fg-3)" }}
              >
                Not recorded
              </span>
            </div>
          )}
        </div>
      )}

      {/* 3. KPI Strip */}
      <div className="kpi-strip" id="summary">
        <div className="kpi-tile">
          <span className="k">ECOG Performance</span>
          <span className="v">{m.ecog != null ? `ECOG ${m.ecog.score}` : "Not recorded"}</span>
          {m.ecog != null && (
            <div className="onc-ecog-dots" aria-hidden="true">
              {[0, 1, 2, 3, 4].map((n) => (
                <i
                  key={n}
                  className={`onc-ecog-dot${n <= m.ecog!.score ? " onc-on" : ""}`}
                />
              ))}
            </div>
          )}
          <span className="d">{ecogSummary}</span>
        </div>
        {m.karnofsky != null && (
          <div className="kpi-tile">
            <span className="k">Karnofsky (KPS)</span>
            <span className="v">{m.karnofsky.score}%</span>
            <span className="d">
              {m.karnofsky.date ? fmtDate(m.karnofsky.date) : "Functional score"}
            </span>
          </div>
        )}
        <div className="kpi-tile">
          <span className="k">Biomarkers Tested</span>
          <span className="v">{m.biomarkers.length}</span>
          <span className="d">
            {m.biomarkers.length > 0
              ? `${m.positiveBiomarkerCount} positive / actionable`
              : "None recorded"}
          </span>
        </div>
        <div className="kpi-tile">
          <span className="k">Therapies Recorded</span>
          <span className="v">
            {m.regimens.length + m.radiations.length + m.surgeries.length}
          </span>
          <span className="d">
            {m.regimens.length} systemic · {m.radiations.length} RT · {m.surgeries.length}{" "}
            surgery
          </span>
        </div>
        <QrCardKpiTile
          cardBytes={ctx.cardBytes}
          bundleBytes={ctx.bundleBytes}
          qrVersion={ctx.qrVersion}
          linkedKpi={ctx.linkedKpi}
        />
      </div>

      {/* 4. Somatic Biomarker Chips */}
      {m.biomarkers.length > 0 && (
        <section id="onc-biomarkers">
          <h2>Somatic Biomarkers &amp; Molecular Profile ({m.biomarkers.length})</h2>
          <div className="onc-bio-grid">
            {m.biomarkers.map((b, idx) => {
              const sym =
                b.statusTone === "pos"
                  ? "●"
                  : b.statusTone === "caut"
                    ? "◇"
                    : b.statusTone === "neg"
                      ? "○"
                      : "·";
              const pillCls =
                b.statusTone === "pos"
                  ? "pill pill-brand"
                  : b.statusTone === "caut"
                    ? "pill pill-warn"
                    : "pill";
              const chipCls =
                b.statusTone === "pos"
                  ? "onc-bio-pos"
                  : b.statusTone === "caut"
                    ? "onc-bio-caut"
                    : "onc-bio-neg";
              return (
                <div key={idx} className={`onc-bio-chip ${chipCls}`}>
                  <div className="onc-bio-top">
                    <span className="onc-bio-gene">{b.marker}</span>
                    {b.hgncId && <span className="onc-bio-hgnc">{b.hgncId}</span>}
                  </div>
                  <div>
                    <span className={pillCls}>
                      {sym} {b.statusText.toUpperCase()}
                    </span>
                  </div>
                  {b.detail && <div className="onc-bio-detail">{b.detail}</div>}
                  {b.date && <div className="onc-bio-date">Tested {fmtDate(b.date)}</div>}
                </div>
              );
            })}
          </div>
        </section>
      )}

      {/* 5. Systemic Therapy Regimens & Cycle Progress Bars */}
      {m.regimens.length > 0 && (
        <section id="onc-regimens">
          <h2>Systemic Therapy Regimens ({m.regimens.length})</h2>
          <div className="onc-reg-grid">
            {m.regimens.map((r, idx) => {
              const cardCls =
                r.status === "active"
                  ? "onc-reg-active"
                  : r.status === "stopped"
                    ? "onc-reg-stopped"
                    : "onc-reg-done";
              const stPillCls =
                r.status === "active"
                  ? "pill pill-brand"
                  : r.status === "stopped"
                    ? "pill pill-alert"
                    : r.status === "completed"
                      ? "pill pill-ok"
                      : "pill";
              const reasonPretty = r.statusReason
                ? r.statusReason.replace(/^stopped-/, "Stopped: ")
                : capFirst(r.status);
              const hasCycleBar =
                r.cyclesCompleted != null && r.cyclesPlanned != null && r.cyclesPlanned > 0;
              const pct = hasCycleBar
                ? Math.min(100, Math.round((r.cyclesCompleted! / r.cyclesPlanned!) * 100))
                : 0;
              const fillCls =
                r.status === "completed" || pct >= 100
                  ? "onc-fill-done"
                  : r.status === "stopped"
                    ? "onc-fill-stop"
                    : "";

              return (
                <div key={idx} className={`onc-reg-card ${cardCls}`}>
                  <div className="onc-reg-head">
                    <span className="onc-reg-name">{r.name}</span>
                    <div className="onc-reg-tags">
                      <span className={stPillCls}>{reasonPretty}</span>
                      {r.intent && <span className="pill">{r.intent}</span>}
                    </div>
                  </div>
                  <div className="note">
                    {fmtPeriod({ start: r.start, end: r.end }, "Not recorded")}
                  </div>
                  {hasCycleBar ? (
                    <div className="onc-prog-wrap">
                      <div className="onc-prog-lbl">
                        <span>Cycle progress</span>
                        <span className="mono">
                          {r.cyclesCompleted} / {r.cyclesPlanned} cycles ({pct}%)
                        </span>
                      </div>
                      <div
                        className="onc-prog-track"
                        role="progressbar"
                        aria-valuenow={r.cyclesCompleted!}
                        aria-valuemin={0}
                        aria-valuemax={r.cyclesPlanned!}
                        aria-label={`${r.name}: ${r.cyclesCompleted} of ${r.cyclesPlanned} cycles completed`}
                      >
                        <div
                          className={`onc-prog-fill ${fillCls}`.trim()}
                          style={{ width: `${pct}%` }}
                        />
                      </div>
                    </div>
                  ) : r.cyclesCompleted != null ? (
                    <div className="note">
                      <strong>Cycles completed:</strong>{" "}
                      <span className="mono">{r.cyclesCompleted}</span> (ongoing / maintenance)
                    </div>
                  ) : null}
                  {r.cardiotoxicNote && (
                    <div className="note" style={{ color: "#6E4900", fontWeight: 600 }}>
                      ⚠ {r.cardiotoxicNote}
                    </div>
                  )}
                  {r.otherNotes.length > 0 && (
                    <div className="note">{r.otherNotes.join(" · ")}</div>
                  )}
                </div>
              );
            })}
          </div>
        </section>
      )}

      {/* 6. Radiation Therapy Courses */}
      {m.radiations.length > 0 && (
        <section id="onc-radiation">
          <h2>Radiation Therapy Courses ({m.radiations.length})</h2>
          <div className="onc-rad-grid">
            {m.radiations.map((rad, idx) => {
              const gyStr =
                rad.totalDoseCgy != null
                  ? `${fmtGy(rad.totalDoseCgy)} Gy`
                  : "Dose not recorded";
              const fxStr =
                rad.fractions != null
                  ? `${rad.fractions} fraction${rad.fractions === 1 ? "" : "s"}`
                  : "";
              const perFx =
                rad.totalDoseCgy != null && rad.fractions != null && rad.fractions > 0
                  ? `${(rad.totalDoseCgy / 100 / rad.fractions)
                      .toFixed(2)
                      .replace(/\.?0+$/, "")} Gy/fx`
                  : "";
              return (
                <div key={idx} className="onc-rad-card">
                  <div className="onc-reg-head">
                    <span className="onc-hero-k">{rad.modality}</span>
                    <span
                      className={`pill ${rad.status === "completed" ? "pill-ok" : "pill-brand"}`}
                    >
                      {rad.status}
                    </span>
                  </div>
                  <div className="onc-rad-dose">
                    {gyStr}
                    {fxStr && (
                      <>
                        {" "}
                        <span>/ {fxStr}</span>
                      </>
                    )}
                  </div>
                  <div
                    style={{
                      fontWeight: 650,
                      fontSize: "var(--fs-sm)",
                      marginBottom: "4px",
                    }}
                  >
                    {rad.site}
                  </div>
                  <div className="note">
                    {fmtPeriod({ start: rad.start, end: rad.end }, "Not recorded")}
                    {rad.totalDoseCgy != null && (
                      <>
                        {" · "}
                        <span className="mono">{fmtInt(rad.totalDoseCgy)} cGy</span>
                      </>
                    )}
                    {perFx ? ` (${perFx})` : ""}
                  </div>
                  {rad.note && <div className="note">{rad.note}</div>}
                </div>
              );
            })}
          </div>
        </section>
      )}

      {/* 7. Surgical Procedures Table */}
      {m.surgeries.length > 0 && (
        <section id="onc-surgeries">
          <h2>Cancer Surgical Procedures ({m.surgeries.length})</h2>
          <div className="tablewrap stacks">
            <table>
              <thead>
                <tr>
                  <th>Procedure</th>
                  <th>Date</th>
                  <th>Margin Outcome</th>
                  <th>Status</th>
                </tr>
              </thead>
              <tbody>
                {m.surgeries.map((s, idx) => {
                  const toneCls =
                    s.marginTone === "ok"
                      ? "pill pill-ok"
                      : s.marginTone === "caut"
                        ? "pill pill-warn"
                        : s.marginTone === "alert"
                          ? "pill pill-alert"
                          : "pill";
                  return (
                    <tr key={idx}>
                      <th scope="row">{s.procedure}</th>
                      <td data-label="Date" className="mono">
                        {s.date ? fmtDate(s.date) : "Not recorded"}
                      </td>
                      <td data-label="Margin Outcome">
                        <span className={toneCls}>{s.marginLabel}</span>
                      </td>
                      <td data-label="Status">{s.status}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </section>
      )}

      {/* Extra unmapped findings */}
      {m.extraResources.length > 0 && (
        <details>
          <summary>Additional recorded observations ({m.extraResources.length})</summary>
          <ul className="dense">
            {m.extraResources.map((x, idx) => (
              <li key={idx}>
                <strong>{x.type}:</strong> {x.summary}
              </li>
            ))}
          </ul>
        </details>
      )}

      {/* Care team & provenance */}
      {m.hasProvenanceSection && (
        <section id="onc-provenance">
          <h2>Oncology Care Team &amp; Provenance</h2>
          <dl className="facts">
            {m.oncologist.name && (
              <div>
                <dt>Primary Oncologist</dt>
                <dd>{m.oncologist.name}</dd>
              </div>
            )}
            {m.center.name && (
              <div>
                <dt>Cancer Center</dt>
                <dd>{m.center.name}</dd>
              </div>
            )}
            {m.urgentPhone && (
              <div>
                <dt>Oncology Triage Phone</dt>
                <dd>
                  {m.urgentTelHref ? (
                    <a href={m.urgentTelHref}>{m.urgentPhone}</a>
                  ) : (
                    m.urgentPhone
                  )}
                </dd>
              </div>
            )}
            {m.hasCodecDerivedFlags && (
              <div>
                <dt>Derived Safety Flags</dt>
                <dd>
                  <span className="pill pill-derived">codec-derived</span> Immune checkpoint
                  inhibitor irAE emergency alert synthesized deterministically from
                  active/recent immunotherapy exposure.
                </dd>
              </div>
            )}
          </dl>
        </section>
      )}
    </>
  );
}

export const oncologyMcodeCard: ReactCardPlugin = {
  id: "oncology-mcode",
  label: "Oncology Passport (mCODE)",
  canRender: scoreOncologyMcode,
  handlesFlags: true,
  hasDayPanel: false,
  css: ONCOLOGY_MCODE_CSS,
  downloadName: () => "oncology-mcode.fhir.json",
  shareCaption: (ctx) => {
    const m = extractOncologyMcodeViewModel(ctx.bundle);
    return {
      caption: `${m.title}${m.stage?.group ? ` (Stage ${m.stage.group})` : ""}`,
      filename: "oncology-mcode-qr.png",
    };
  },
  Component: OncologyMcodeCard,
};
