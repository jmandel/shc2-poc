/**
 * web/components/cards/IpsSummaryCard.tsx — Declarative React 19 card for
 * HL7 FHIR R4 International Patient Summary (IPS) Bundles.
 */
import { Fragment } from "react";
import { capFirst, fmtInt } from "../../core/viewer/fhir-helpers.ts";
import {
  extractIpsSummaryViewModel,
  scoreIps,
  type CodedLabel,
  type IpsSummaryViewModel,
} from "../../core/viewer/view-models/ips-summary.ts";
import { QrCardKpiTile, RecordHeader } from "./CardPrimitives.tsx";
import type { ReactCardPlugin, ReactCardProps } from "./registry.ts";

export const IPS_SUMMARY_CSS = `
.ips-banner { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: var(--space-3); padding: var(--space-3) var(--space-4); border: 1px solid var(--border-strong); border-radius: var(--radius-md); background: var(--bg-alt); margin: var(--space-3) 0; }
.ips-photo { width: 56px; height: 56px; border-radius: 50%; object-fit: cover; border: 2px solid var(--border-strong); flex: 0 0 auto; }
.ips-deny-strip { display: flex; flex-wrap: wrap; align-items: center; gap: var(--space-2); padding: var(--space-2) var(--space-4); border: 1px solid #dc2626; border-left: 5px solid #991b1b; border-radius: var(--radius-md); background: #fef2f2; color: #7f1d1d; font-size: var(--fs-sm); margin: var(--space-2) 0; }
.ips-deny-pill { display: inline-block; padding: 1px 8px; border-radius: var(--radius-pill); background: #991b1b; color: #fff; font-size: var(--fs-xs); font-weight: 800; }
.ips-chip-row { display: flex; flex-wrap: wrap; align-items: center; gap: 4px; margin-bottom: 4px; }
.ips-mini-chip { display: inline-block; padding: 1px 6px; border-radius: 4px; background: var(--bg-alt); border: 1px solid var(--border-strong); font-size: 0.72rem; color: var(--fg-1); }
.ips-banner-id { flex: 1 1 20rem; min-width: 0; }
.ips-id-grid { display: flex; flex-wrap: wrap; gap: var(--space-2) var(--space-4); font-size: var(--fs-sm); color: var(--fg-2); align-items: baseline; }
.ips-id-grid strong { color: var(--fg-1); }
.ips-lbl { font-size: var(--fs-xs); font-weight: 650; text-transform: uppercase; letter-spacing: 0.04em; color: var(--fg-3); margin-right: 4px; }
.ips-id { font-size: var(--fs-xs); font-weight: 700; color: var(--fg-1); }
.ips-blood { display: flex; flex-direction: column; justify-content: center; padding: var(--space-2) var(--space-3); border: 2px solid #991b1b; border-radius: var(--radius-md); background: #fef2f2; min-width: 11rem; }
.ips-blood-k { font-size: 0.68rem; font-weight: 800; letter-spacing: 0.06em; color: #991b1b; }
.ips-blood-v { font-size: var(--fs-sm); font-weight: 700; color: #7f1d1d; margin-top: 2px; }
.ips-allergy-alert { border: 1.5px solid #d97706; border-left: 5px solid #d97706; border-radius: var(--radius-md); background: #fffbeb; padding: var(--space-3) var(--space-4); margin: var(--space-3) 0; }
.ips-allergy-high { border-color: #dc2626; border-left: 6px double #b91c1c; background: #fef2f2; }
.ips-al-head { margin-bottom: var(--space-2); }
.ips-al-badge { display: inline-block; padding: 2px 10px; border-radius: var(--radius-sm); font-size: var(--fs-xs); font-weight: 800; letter-spacing: 0.04em; background: #b45309; color: #ffffff; }
.ips-allergy-high .ips-al-badge { background: #991b1b; }
.ips-al-list { list-style: none; padding: 0; margin: 0; display: flex; flex-wrap: wrap; gap: var(--space-2) var(--space-4); font-size: var(--fs-sm); color: var(--fg-1); }
.ips-al-list li { margin: 0; }
.ips-crit-hi { display: inline-block; padding: 0 6px; border-radius: 3px; background: #991b1b; color: #fff; font-size: 0.68rem; font-weight: 800; vertical-align: middle; }
.ips-allergy-clear { display: flex; flex-wrap: wrap; align-items: center; gap: var(--space-2); padding: var(--space-2) var(--space-4); border: 1.5px solid #0f766e; border-left: 5px solid #0f766e; border-radius: var(--radius-md); background: #f0fdfa; color: #115e59; font-size: var(--fs-sm); margin: var(--space-3) 0; }
.ips-clear-pill { display: inline-block; padding: 1px 8px; border-radius: var(--radius-pill); background: #115e59; color: #fff; font-size: var(--fs-xs); font-weight: 700; }
.ips-allergy-unknown { display: flex; flex-wrap: wrap; align-items: center; gap: var(--space-2); padding: var(--space-2) var(--space-4); border: 1.5px solid #b45309; border-left: 5px solid #b45309; border-radius: var(--radius-md); background: #fffbeb; color: #78350f; font-size: var(--fs-sm); margin: var(--space-3) 0; }
.ips-unknown-pill { display: inline-block; padding: 1px 8px; border-radius: var(--radius-pill); background: #b45309; color: #fff; font-size: var(--fs-xs); font-weight: 700; }
.ips-ref-range { font-size: 0.72rem; color: var(--fg-3); margin-top: 2px; }
.ips-sub-date { font-size: 0.72rem; color: var(--fg-2); }
.ips-jump { margin: var(--space-3) 0 var(--space-2); }
.ips-jump ul { list-style: none; padding: 0; margin: 0; display: flex; flex-wrap: wrap; gap: var(--space-2); }
.ips-jump li { margin: 0; }
.ips-jump a { display: inline-flex; align-items: center; gap: 6px; padding: 5px 11px; border: 1px solid var(--border-strong); border-radius: var(--radius-pill); background: var(--surface); color: var(--fg-1); font-size: var(--fs-xs); font-weight: 600; text-decoration: none; }
.ips-jump a:hover { border-color: var(--brand); color: var(--brand-ink); background: var(--brand-wash); }
.ips-jump-n { display: inline-block; padding: 0 6px; border-radius: var(--radius-pill); background: var(--bg-alt); color: var(--fg-2); font-family: var(--font-mono); font-size: 0.72rem; }
.ips-term { font-weight: 650; color: var(--fg-1); }
.ips-code { display: inline-block; font-size: 0.72rem; color: var(--fg-3); margin-top: 2px; }
.ips-sev-tag { display: inline-block; padding: 0 6px; border-radius: 3px; font-size: 0.72rem; font-weight: 700; margin-left: 4px; }
.ips-sev-severe { background: #991b1b; color: #fff; }
.ips-sev-moderate { background: #fef3c7; color: #78350f; border: 1px solid #d97706; }
.ips-sev-mild { background: var(--bg-alt); color: var(--fg-2); border: 1px solid var(--border-strong); }
.ips-med-note { margin-top: 4px; font-size: var(--fs-xs); color: var(--fg-2); padding-left: 8px; border-left: 2px solid var(--brand); }
.ips-cat { display: inline-block; padding: 0 6px; border-radius: 3px; font-size: 0.68rem; font-weight: 700; text-transform: uppercase; letter-spacing: 0.04em; margin-right: 4px; vertical-align: middle; }
.ips-cat-vital { background: #ede9fe; color: #5b21b6; border: 1px solid #c4b5fd; }
.ips-cat-lab { background: #e0f2fe; color: #075985; border: 1px solid #bae6fd; }
.ips-cat-rep { background: #ecfeff; color: #155e75; border: 1px solid #a5f3fc; margin-left: 6px; }
.ips-cat-plan { background: #eff6ff; color: #1d4ed8; border: 1px solid #bfdbfe; }
.ips-report-list { display: flex; flex-direction: column; gap: var(--space-3); }
.ips-report-card, .ips-careplan-card { border: 1px solid var(--border-strong); border-left: 4px solid var(--brand); border-radius: var(--radius-md); background: var(--surface); padding: var(--space-3) var(--space-4); }
.ips-careplan-card { border-left-color: #0f766e; background: var(--bg-alt); }
.ips-report-head { display: flex; flex-wrap: wrap; align-items: flex-start; justify-content: space-between; gap: var(--space-2) var(--space-4); margin-bottom: var(--space-2); }
.ips-report-title { margin: 0; font-size: var(--fs-md); font-weight: 700; color: var(--fg-1); }
.ips-report-meta { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; margin-top: 2px; }
.ips-report-perf { font-size: var(--fs-xs); color: var(--fg-2); }
.ips-report-right { display: flex; align-items: center; gap: var(--space-2); }
.ips-report-date { font-size: var(--fs-xs); color: var(--fg-2); font-weight: 600; }
.ips-report-conclusion { margin: var(--space-2) 0 0; font-size: var(--fs-sm); line-height: 1.5; color: var(--fg-1); }
.ips-careplan-desc { margin: var(--space-1) 0 var(--space-2); font-size: var(--fs-sm); color: var(--fg-2); }
.ips-careplan-list { margin: 0; padding-left: 1.2rem; display: flex; flex-direction: column; gap: 6px; font-size: var(--fs-sm); color: var(--fg-1); }
.ips-careplan-list li { line-height: 1.45; }
.ips-val { color: var(--fg-1); font-size: var(--fs-sm); }
.ips-nowrap { white-space: nowrap; }
#ips-allergies td.mono, #ips-problems td.mono, #ips-meds td.mono, #ips-procs td.mono, #ips-devices td.mono, #ips-directives td.mono, #ips-alerts td.mono { white-space: nowrap; }
`;

function CodeChip({ cl }: { cl: CodedLabel }) {
  if (!cl.code) return null;
  const prefix = cl.systemShort ? `${cl.systemShort} ` : "";
  return <span className="ips-code mono">{`${prefix}${cl.code}`}</span>;
}

function SafetyStrip({ m }: { m: IpsSummaryViewModel }) {
  return (
    <>
      <div className="ips-banner">
        {m.patient.photoDataUri && (
          <img
            className="ips-photo"
            src={m.patient.photoDataUri}
            alt={m.patient.name ? `Portrait of ${m.patient.name}` : "Patient photo"}
          />
        )}
        <div className="ips-banner-id">
          <div className="ips-id-grid">
            {m.patient.birthDate && (
              <span>
                <span className="ips-lbl">DOB</span> <strong>{m.patient.birthDate}</strong>
              </span>
            )}
            {m.patient.gender && (
              <span>
                <span className="ips-lbl">Sex</span> <strong>{capFirst(m.patient.gender)}</strong>
              </span>
            )}
            {m.patient.identifier && (
              <span>
                <span className="ips-lbl">ID</span>{" "}
                <code className="ips-id">{m.patient.identifier}</code>
              </span>
            )}
            {m.date && (
              <span>
                <span className="ips-lbl">Summary date</span> <strong>{m.date}</strong>
              </span>
            )}
            {m.author && (
              <span>
                <span className="ips-lbl">Author</span> <strong>{m.author}</strong>
              </span>
            )}
            {m.custodian && m.custodian !== m.author && (
              <span>
                <span className="ips-lbl">Custodian</span> {m.custodian}
              </span>
            )}
          </div>
        </div>
        {m.bloodGroup && (
          <div className="ips-blood" role="note" aria-label="Blood group">
            <span className="ips-blood-k">BLOOD GROUP</span>
            <strong className="ips-blood-v">{m.bloodGroup}</strong>
          </div>
        )}
      </div>

      {m.allergyBannerMode === "unknown" && (
        <div className="ips-allergy-unknown" role="status">
          <span className="ips-unknown-pill">? ALLERGIES</span>
          <strong>{m.allergyBannerReasonText}</strong>
        </div>
      )}

      {m.allergyBannerMode === "clear" && (
        <div className="ips-allergy-clear" role="status">
          <span className="ips-clear-pill">✓ ALLERGIES</span>
          <strong>{m.allergyBannerReasonText}</strong>
        </div>
      )}

      {m.allergyBannerMode === "alert" && (
        <div
          className={`ips-allergy-alert${m.hasHighCriticalityAllergy ? " ips-allergy-high" : ""}`}
          role="alert"
        >
          <div className="ips-al-head">
            <span className="ips-al-badge">
              {m.hasHighCriticalityAllergy
                ? "⚠ HIGH-CRITICALITY ALLERGIES"
                : "⚠ RECORDED ALLERGIES"}{" "}
              ({m.activeBannerAllergies.length})
            </span>
          </div>
          <ul className="ips-al-list">
            {m.activeBannerAllergies.map((a, idx) => {
              const rxText = a.reactions
                .map((rx) => (rx.severity ? `${rx.text} (${rx.severity})` : rx.text))
                .filter(Boolean)
                .join(", ");
              const isHigh = a.criticality === "high";
              const unconfTag =
                a.verificationStatus === "unconfirmed" ? " (unconfirmed)" : "";
              return (
                <li key={idx} className={isHigh ? "ips-al-hi" : "ips-al-lo"}>
                  {isHigh && (
                    <>
                      <span className="ips-crit-hi">HIGH</span>{" "}
                    </>
                  )}
                  <strong>{a.substance.display}</strong>
                  {unconfTag}
                  {rxText ? ` — ${rxText}` : ""}
                </li>
              );
            })}
          </ul>
        </div>
      )}

      {m.denyConsents.length > 0 && (
        <div className="ips-deny-strip" role="note">
          <span className="ips-deny-pill">
            ⊘ RESTRICTIONS / DENY ({m.denyConsents.length})
          </span>
          <span>
            {m.denyConsents
              .map((c) => (c.purposes.length ? c.purposes.join(", ") : c.category.display))
              .join(" · ")}{" "}
            — <a href="#ips-directives">see directives</a>
          </span>
        </div>
      )}
    </>
  );
}

function IpsSummaryCard({ ctx, recActions, afterHeader }: ReactCardProps) {
  const m = extractIpsSummaryViewModel(ctx.bundle);
  const tags = [
    ...(ctx.codecName ? [`Codec · ${ctx.codecName}`] : []),
    "HL7 FHIR R4 IPS",
  ];

  const handleJump = (id: string) => (e: React.MouseEvent<HTMLAnchorElement>) => {
    const target = document.getElementById(id);
    if (target) {
      e.preventDefault();
      target.scrollIntoView({ block: "start" });
      const h = target.querySelector<HTMLElement>("h2") ?? target;
      h.setAttribute("tabindex", "-1");
      h.focus({ preventScroll: true });
    }
  };

  return (
    <>
      <RecordHeader tags={tags} title={m.heading} meta={ctx.label} recActions={recActions} />
      {afterHeader}
      <SafetyStrip m={m} />

      <div className="kpi-strip" id="summary">
        <div className="kpi-tile">
          <span className="k">Problems</span>
          <span className="v">{fmtInt(m.problems.length)}</span>
          <span className="d">{m.kpis.problemsDetail}</span>
        </div>
        <div className={`kpi-tile${m.kpis.highAllergies > 0 ? " kpi-alert" : ""}`}>
          <span className="k">Allergies</span>
          <span className="v">{fmtInt(m.allergies.length)}</span>
          <span className="d">{m.kpis.allergiesDetail}</span>
        </div>
        <div className="kpi-tile">
          <span className="k">Medications</span>
          <span className="v">{fmtInt(m.medications.length)}</span>
          <span className="d">{m.kpis.medicationsDetail}</span>
        </div>
        <div className="kpi-tile">
          <span className="k">Clinical history</span>
          <span className="v">{fmtInt(m.kpis.historyTotal)}</span>
          <span className="d">{m.kpis.historySummary}</span>
        </div>
        <QrCardKpiTile
          cardBytes={ctx.cardBytes}
          bundleBytes={ctx.bundleBytes}
          qrVersion={ctx.qrVersion}
          linkedKpi={ctx.linkedKpi}
        />
      </div>

      <nav className="ips-jump" aria-label="IPS clinical sections">
        <ul>
          {m.jumpItems.map((it) => (
            <li key={it.id}>
              <a href={`#${it.id}`} data-jump={it.id} onClick={handleJump(it.id)}>
                {it.label} <span className="ips-jump-n">{it.count}</span>
              </a>
            </li>
          ))}
        </ul>
      </nav>

      {m.alerts.length > 0 && (
        <section id="ips-alerts">
          <h2>Clinical Alerts ({m.alerts.length})</h2>
          <div className="tablewrap stacks">
            <table>
              <thead>
                <tr>
                  <th>Alert</th>
                  <th>Status</th>
                  <th>Period</th>
                </tr>
              </thead>
              <tbody>
                {m.alerts.map((a, idx) => (
                  <tr key={idx}>
                    <th scope="row">
                      <span className="ips-term">{a.code.display}</span>
                      <br />
                      <CodeChip cl={a.code} />
                    </th>
                    <td data-label="Status">
                      <span className="pill pill-warn">{capFirst(a.status)}</span>
                    </td>
                    <td data-label="Period" className="mono ips-nowrap">
                      {a.period || "—"}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}

      <section id="ips-allergies">
        <h2>Allergies &amp; Intolerances ({m.allergies.length})</h2>
        {!m.allergies.length ? (
          <div className="notice">
            <p>
              {m.emptyReasons["48765-2"]?.label ||
                "No known allergies recorded in this summary."}
            </p>
          </div>
        ) : (
          <div className="tablewrap stacks">
            <table>
              <thead>
                <tr>
                  <th>Substance</th>
                  <th>Type &amp; category</th>
                  <th>Criticality</th>
                  <th>Status</th>
                  <th>Reaction &amp; severity</th>
                  <th>Onset</th>
                </tr>
              </thead>
              <tbody>
                {m.allergies.map((a, idx) => {
                  const critCls =
                    a.criticality === "high"
                      ? "pill-alert"
                      : a.criticality === "low"
                        ? "pill-ok"
                        : "pill-muted";
                  const critTxt = a.criticality ? a.criticality.toUpperCase() : "—";
                  const typeCat =
                    [
                      a.type ? capFirst(a.type) : "",
                      a.category ? capFirst(a.category) : "",
                    ]
                      .filter(Boolean)
                      .join(" · ") || "—";
                  const verCls =
                    a.verificationStatus === "refuted"
                      ? "pill-muted"
                      : a.verificationStatus === "unconfirmed"
                        ? "pill-warn"
                        : "pill-ok";
                  return (
                    <tr key={idx}>
                      <th scope="row">
                        <span className="ips-term">{a.substance.display}</span>
                        <br />
                        <CodeChip cl={a.substance} />
                      </th>
                      <td data-label="Type & category">{typeCat}</td>
                      <td data-label="Criticality">
                        <span className={`pill ${critCls}`}>{critTxt}</span>
                      </td>
                      <td data-label="Status">
                        {!a.clinicalStatus && !a.verificationStatus ? (
                          "—"
                        ) : (
                          <>
                            {a.clinicalStatus && capFirst(a.clinicalStatus)}
                            {a.clinicalStatus && a.verificationStatus ? " " : ""}
                            {a.verificationStatus && (
                              <span className={`pill ${verCls}`}>
                                {capFirst(a.verificationStatus)}
                              </span>
                            )}
                          </>
                        )}
                      </td>
                      <td data-label="Reaction & severity">
                        {a.reactions.length > 0
                          ? a.reactions.map((rx, rIdx) => (
                              <Fragment key={rIdx}>
                                {rIdx > 0 && <br />}
                                {rx.text}
                                {rx.severity && (
                                  <>
                                    {" "}
                                    <span className={`ips-sev-tag ips-sev-${rx.severity}`}>
                                      {capFirst(rx.severity)}
                                    </span>
                                  </>
                                )}
                              </Fragment>
                            ))
                          : "—"}
                        {a.note && <div className="ips-med-note">{a.note}</div>}
                      </td>
                      <td data-label="Onset" className="mono">
                        {a.onset || "—"}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <section id="ips-problems">
        <h2>Active &amp; Past Problems ({m.problems.length})</h2>
        {!m.problems.length ? (
          <div className="notice">
            <p>
              {m.emptyReasons["11450-4"]?.label ||
                "No known active or past problems recorded in this summary."}
            </p>
          </div>
        ) : (
          <div className="tablewrap stacks">
            <table>
              <thead>
                <tr>
                  <th>Problem / diagnosis</th>
                  <th>Clinical status</th>
                  <th>Severity</th>
                  <th>Onset / Dates</th>
                </tr>
              </thead>
              <tbody>
                {m.problems.map((p, idx) => {
                  const st = p.clinicalStatus.toLowerCase();
                  const stCls =
                    st === "active"
                      ? "pill-brand"
                      : st === "resolved" || st === "inactive"
                        ? "pill-muted"
                        : "pill-warn";
                  const dateLines: { key: string; node: React.ReactNode }[] = [];
                  if (p.onset) dateLines.push({ key: "onset", node: p.onset });
                  if (p.abatement) {
                    dateLines.push({
                      key: "abatement",
                      node: <span className="ips-sub-date">Resolved {p.abatement}</span>,
                    });
                  }
                  if (p.recordedDate) {
                    dateLines.push({
                      key: "recorded",
                      node: <span className="ips-sub-date">Recorded {p.recordedDate}</span>,
                    });
                  }
                  return (
                    <tr key={idx}>
                      <th scope="row">
                        <span className="ips-term">{p.condition.display}</span>
                        <br />
                        <CodeChip cl={p.condition} />
                        {p.note && <div className="ips-med-note">{p.note}</div>}
                      </th>
                      <td data-label="Clinical status">
                        <span className={`pill ${stCls}`}>
                          {p.clinicalStatus ? capFirst(p.clinicalStatus) : "—"}
                        </span>
                        {p.verificationStatus && p.verificationStatus !== "confirmed" && (
                          <>
                            {" "}
                            <span className="pill pill-muted">
                              {capFirst(p.verificationStatus)}
                            </span>
                          </>
                        )}
                      </td>
                      <td data-label="Severity">{p.severity || "—"}</td>
                      <td data-label="Dates" className="mono">
                        {dateLines.length > 0
                          ? dateLines.map((dl, dIdx) => (
                              <Fragment key={dl.key}>
                                {dIdx > 0 && <br />}
                                {dl.node}
                              </Fragment>
                            ))
                          : "—"}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <section id="ips-meds">
        <h2>Medication Summary ({m.medications.length})</h2>
        {!m.medications.length ? (
          <div className="notice">
            <p>
              {m.emptyReasons["10160-0"]?.label ||
                "No known medications recorded in this summary."}
            </p>
          </div>
        ) : (
          <div className="tablewrap stacks">
            <table>
              <thead>
                <tr>
                  <th>Medication</th>
                  <th>Status</th>
                  <th>Dose &amp; frequency</th>
                  <th>Route &amp; form</th>
                  <th>Start / authored</th>
                </tr>
              </thead>
              <tbody>
                {m.medications.map((med, idx) => {
                  const st = med.status.toLowerCase();
                  const stCls = st === "active" ? "pill-brand" : "pill-muted";
                  const prnTag =
                    med.asNeeded && !/\b(prn|as needed)\b/i.test(med.frequency) ? "PRN" : "";
                  const doseFreq =
                    [med.dose, med.frequency, prnTag].filter(Boolean).join(" · ") || "—";
                  const routeForm =
                    [med.route, med.doseForm].filter(Boolean).join(" · ") || "—";
                  return (
                    <tr key={idx}>
                      <th scope="row">
                        <span className="ips-term">{med.medication.display}</span>
                        {med.resourceType === "MedicationRequest" && (
                          <>
                            {" "}
                            <span className="ips-cat ips-cat-plan">
                              {med.intent ? capFirst(med.intent) : "Order"}
                            </span>
                          </>
                        )}
                        <br />
                        <CodeChip cl={med.medication} />
                      </th>
                      <td data-label="Status">
                        <span className={`pill ${stCls}`}>
                          {med.status ? capFirst(med.status) : "—"}
                        </span>
                      </td>
                      <td data-label="Dose & frequency">
                        <strong>{doseFreq}</strong>
                        {med.note && <div className="ips-med-note">{med.note}</div>}
                      </td>
                      <td data-label="Route & form">{routeForm}</td>
                      <td data-label="Start / authored" className="mono">
                        {med.start || "—"}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {m.reports.length > 0 && (
        <section id="ips-reports">
          <h2>Imaging &amp; Diagnostic Reports ({m.reports.length})</h2>
          <div className="ips-report-list">
            {m.reports.map((rep, idx) => {
              const st = rep.status.toLowerCase();
              const stCls =
                st === "final"
                  ? "pill-ok"
                  : st === "preliminary"
                    ? "pill-warn"
                    : "pill-muted";
              return (
                <article key={idx} className="ips-report-card">
                  <div className="ips-report-head">
                    <div>
                      <h3 className="ips-report-title">{rep.report.display}</h3>
                      <div className="ips-report-meta">
                        <CodeChip cl={rep.report} />
                        {rep.category && (
                          <span className="ips-cat ips-cat-rep">{rep.category}</span>
                        )}
                        {rep.performer && (
                          <span className="ips-report-perf">{rep.performer}</span>
                        )}
                      </div>
                    </div>
                    <div className="ips-report-right">
                      {rep.date && (
                        <span className="mono ips-nowrap ips-report-date">{rep.date}</span>
                      )}
                      <span className={`pill ${stCls}`}>
                        {rep.status ? capFirst(rep.status) : "Final"}
                      </span>
                    </div>
                  </div>
                  {rep.conclusion && (
                    <p className="ips-report-conclusion">{rep.conclusion}</p>
                  )}
                </article>
              );
            })}
          </div>
        </section>
      )}

      {m.results.length > 0 && (
        <section id="ips-results">
          <h2>Recent Results &amp; Vitals ({m.results.length})</h2>
          <div className="tablewrap stacks">
            <table>
              <thead>
                <tr>
                  <th>Test / vital sign</th>
                  <th>Value</th>
                  <th>Interpretation</th>
                  <th>Date</th>
                </tr>
              </thead>
              <tbody>
                {m.results.map((r, idx) => {
                  const catBadge =
                    r.category === "vital-signs" ? (
                      <span className="ips-cat ips-cat-vital">Vital</span>
                    ) : r.category === "laboratory" ? (
                      <span className="ips-cat ips-cat-lab">Lab</span>
                    ) : r.category === "imaging" ? (
                      <span className="ips-cat ips-cat-rep">Imaging</span>
                    ) : r.category === "social-history" ? (
                      <span className="ips-cat ips-cat-plan">Social</span>
                    ) : r.category === "exam" ? (
                      <span className="ips-cat ips-cat-vital">Obstetric</span>
                    ) : null;

                  const c = r.interpCode;
                  const isCrit = c === "HH" || c === "LL" || c === "AA";
                  const isAbn = c === "H" || c === "L" || c === "A";
                  const interpCls = isCrit ? "pill-alert" : isAbn ? "pill-warn" : "pill-ok";
                  const arrow =
                    c === "HH"
                      ? "▲▲ "
                      : c === "H"
                        ? "▲ "
                        : c === "LL"
                          ? "▼▼ "
                          : c === "L"
                            ? "▼ "
                            : c === "A" || c === "AA"
                              ? "● "
                              : c === "N"
                                ? "✓ "
                                : "";

                  return (
                    <tr key={idx}>
                      <th scope="row">
                        {catBadge}
                        {catBadge && " "}
                        <span className="ips-term">{r.test.display}</span>
                        {r.status && r.status !== "final" && (
                          <>
                            {" "}
                            <span className="pill pill-warn">{capFirst(r.status)}</span>
                          </>
                        )}
                        <br />
                        <CodeChip cl={r.test} />
                        {r.note && <div className="ips-med-note">{r.note}</div>}
                      </th>
                      <td data-label="Result value">
                        <strong className="mono ips-val">{r.value}</strong>
                        {r.referenceRange && (
                          <div className="ips-ref-range mono">{r.referenceRange}</div>
                        )}
                      </td>
                      <td data-label="Interpretation">
                        {c ? (
                          <span className={`pill ${interpCls}`}>
                            {arrow}
                            {c} · {r.interpLabel}
                          </span>
                        ) : (
                          "—"
                        )}
                      </td>
                      <td data-label="Date" className="mono ips-nowrap">
                        {r.date || "—"}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </section>
      )}

      {m.immunizations.length > 0 && (
        <section id="ips-imms">
          <h2>Immunizations ({m.immunizations.length})</h2>
          <div className="tablewrap stacks">
            <table>
              <thead>
                <tr>
                  <th>Vaccine</th>
                  <th>Date</th>
                  <th>Status</th>
                  <th className="ips-nowrap">Lot #</th>
                </tr>
              </thead>
              <tbody>
                {m.immunizations.map((im, idx) => (
                  <tr key={idx}>
                    <th scope="row">
                      <span className="ips-term">{im.vaccine.display}</span>
                      <br />
                      <CodeChip cl={im.vaccine} />
                      {im.note && <div className="ips-med-note">{im.note}</div>}
                    </th>
                    <td data-label="Date" className="mono ips-nowrap">
                      {im.date || "—"}
                    </td>
                    <td data-label="Status">
                      <span
                        className={`pill ${im.status === "completed" ? "pill-ok" : "pill-muted"}`}
                      >
                        {im.status ? capFirst(im.status) : "—"}
                      </span>
                    </td>
                    <td data-label="Lot number" className="mono ips-nowrap">
                      {im.lotNumber || "—"}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}

      {m.procedures.length > 0 && (
        <section id="ips-procs">
          <h2>History of Procedures ({m.procedures.length})</h2>
          <div className="tablewrap stacks">
            <table>
              <thead>
                <tr>
                  <th>Procedure</th>
                  <th>Date</th>
                  <th>Status</th>
                </tr>
              </thead>
              <tbody>
                {m.procedures.map((pr, idx) => (
                  <tr key={idx}>
                    <th scope="row">
                      <span className="ips-term">{pr.procedure.display}</span>
                      <br />
                      <CodeChip cl={pr.procedure} />
                      {pr.note && <div className="ips-med-note">{pr.note}</div>}
                    </th>
                    <td data-label="Date" className="mono">
                      {pr.date || "—"}
                    </td>
                    <td data-label="Status">
                      <span
                        className={`pill ${pr.status === "completed" ? "pill-ok" : "pill-brand"}`}
                      >
                        {pr.status ? capFirst(pr.status) : "—"}
                      </span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}

      {m.carePlans.length > 0 && (
        <section id="ips-careplan">
          <h2>Active Care Plan ({m.carePlans.length})</h2>
          <div className="ips-report-list">
            {m.carePlans.map((cp, idx) => {
              const st = cp.status.toLowerCase();
              const stCls =
                st === "active"
                  ? "pill-brand"
                  : st === "completed"
                    ? "pill-ok"
                    : "pill-muted";
              const metaBits = [
                cp.author ? `Author: ${cp.author}` : "",
                cp.start ? `Active since ${cp.start}` : "",
              ].filter(Boolean);
              return (
                <article key={idx} className="ips-careplan-card">
                  <div className="ips-report-head">
                    <div>
                      <h3 className="ips-report-title">{cp.title}</h3>
                      {metaBits.length > 0 && (
                        <div className="ips-report-meta">
                          <span className="ips-report-perf">{metaBits.join(" · ")}</span>
                        </div>
                      )}
                    </div>
                    <span className={`pill ${stCls}`}>
                      {cp.status ? capFirst(cp.status) : "Active"}
                    </span>
                  </div>
                  {cp.description && <p className="ips-careplan-desc">{cp.description}</p>}
                  {cp.activities.length > 0 && (
                    <ul className="ips-careplan-list">
                      {cp.activities.map((act, aIdx) => (
                        <li key={aIdx}>
                          {act.status && (
                            <>
                              <span className="ips-cat ips-cat-plan">
                                {capFirst(act.status)}
                              </span>{" "}
                            </>
                          )}
                          {act.description}
                        </li>
                      ))}
                    </ul>
                  )}
                </article>
              );
            })}
          </div>
        </section>
      )}

      {m.devices.length > 0 && (
        <section id="ips-devices">
          <h2>Medical Devices ({m.devices.length})</h2>
          <div className="tablewrap stacks">
            <table>
              <thead>
                <tr>
                  <th>Device</th>
                  <th>Status</th>
                  <th>Start date</th>
                </tr>
              </thead>
              <tbody>
                {m.devices.map((dv, idx) => (
                  <tr key={idx}>
                    <th scope="row">
                      <span className="ips-term">{dv.device.display}</span>
                      <br />
                      <CodeChip cl={dv.device} />
                      {dv.note && <div className="ips-med-note">{dv.note}</div>}
                    </th>
                    <td data-label="Status">
                      <span
                        className={`pill ${dv.status === "active" ? "pill-brand" : "pill-muted"}`}
                      >
                        {dv.status ? capFirst(dv.status) : "—"}
                      </span>
                    </td>
                    <td data-label="Start / implanted" className="mono">
                      {dv.start || "—"}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}

      {m.consents.length > 0 && (
        <section id="ips-directives">
          <h2>Advance Directives &amp; Consents ({m.consents.length})</h2>
          <div className="tablewrap stacks">
            <table>
              <thead>
                <tr>
                  <th>Directive / category</th>
                  <th>Provision</th>
                  <th>Purposes, actions &amp; policy</th>
                  <th>Status</th>
                  <th>Date</th>
                </tr>
              </thead>
              <tbody>
                {m.consents.map((c, idx) => {
                  const stCls =
                    c.status.toLowerCase() === "active" ? "pill-brand" : "pill-muted";
                  const hasDetails =
                    c.purposes.length > 0 ||
                    c.actions.length > 0 ||
                    Boolean(c.policyRule) ||
                    Boolean(c.policyUri);
                  return (
                    <tr key={idx}>
                      <th scope="row">
                        <span className="ips-term">{c.category.display}</span>
                        <br />
                        <CodeChip cl={c.category} />
                      </th>
                      <td data-label="Provision">
                        {c.provisionType === "deny" ? (
                          <span className="pill pill-alert">⊘ DENY</span>
                        ) : c.provisionType === "permit" ? (
                          <span className="pill pill-ok">✓ PERMIT</span>
                        ) : (
                          <span className="pill pill-muted">—</span>
                        )}
                      </td>
                      <td data-label="Scope & policy">
                        {!hasDetails ? (
                          "—"
                        ) : (
                          <>
                            {c.purposes.length > 0 && (
                              <div className="ips-chip-row">
                                <span className="ips-lbl">Purpose</span>{" "}
                                {c.purposes.map((p, pIdx) => (
                                  <span key={pIdx} className="ips-mini-chip">
                                    {p}
                                  </span>
                                ))}
                              </div>
                            )}
                            {c.actions.length > 0 && (
                              <div className="ips-chip-row">
                                <span className="ips-lbl">Actions</span>{" "}
                                {c.actions.map((a, aIdx) => (
                                  <span key={aIdx} className="ips-mini-chip">
                                    {a}
                                  </span>
                                ))}
                              </div>
                            )}
                            {c.policyRule && (
                              <div className="ips-sub-date">Policy rule: {c.policyRule}</div>
                            )}
                            {c.policyUri && (
                              <div className="ips-sub-date">
                                Policy:{" "}
                                <a
                                  href={c.policyUri}
                                  target="_blank"
                                  rel="noopener noreferrer"
                                >
                                  {c.policyUri}
                                </a>
                              </div>
                            )}
                          </>
                        )}
                      </td>
                      <td data-label="Status">
                        <span className={`pill ${stCls}`}>
                          {c.status ? capFirst(c.status) : "—"}
                        </span>
                      </td>
                      <td data-label="Date" className="mono ips-nowrap">
                        {c.date || "—"}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </section>
      )}
    </>
  );
}

export const ipsSummaryCard: ReactCardPlugin = {
  id: "ips-summary",
  label: "Patient Summary (IPS)",
  canRender: scoreIps,
  handlesFlags: true,
  handlesDenyConsents: true,
  hasDayPanel: false,
  css: IPS_SUMMARY_CSS,
  downloadName: (ctx) => {
    const m = extractIpsSummaryViewModel(ctx.bundle);
    return `ips-summary-${m.slug}.fhir.json`;
  },
  shareCaption: (ctx) => {
    const m = extractIpsSummaryViewModel(ctx.bundle);
    return {
      caption: `International Patient Summary${m.date ? ` (${m.date})` : ""}`,
      filename: `ips-summary-${m.slug}-qr.png`,
    };
  },
  Component: IpsSummaryCard,
};
