/**
 * web/components/cards/IpsSummaryCard.tsx — Declarative React 19 card for
 * HL7 FHIR R4 International Patient Summary (IPS) Bundles.
 *
 * Point-of-care order: identity and demographics in the header, then (after the viewer's
 * provenance bar) a two-up safety strip (allergies · consent restrictions), the section pill rail,
 * and compact tables with optional terminology codes.
 */
import { Fragment } from "react";
import { capFirst } from "../../core/viewer/fhir-helpers.ts";
import {
  extractIpsSummaryViewModel,
  scoreIps,
  type CodedLabel,
  type IpsSummaryViewModel,
} from "../../core/viewer/view-models/ips-summary.ts";
import { JumpNav, QrCardKpiTile, RecordHeader, useInRecordViewer } from "./CardPrimitives.tsx";
import { SourceEntries } from "./SourceEntries.tsx";
import type { ReactCardPlugin, ReactCardProps } from "./registry.ts";

export const IPS_SUMMARY_CSS = `
/* identity line under the patient's name */
.ips-banner { display: flex; flex-wrap: wrap; align-items: center; gap: 2px 14px; margin: 0 0 6px; font-size: var(--fs-sm); color: var(--fg-2); }
.ips-banner strong { color: var(--fg-1); font-weight: 600; }
.ips-photo { width: 40px; height: 40px; border-radius: 50%; object-fit: cover; border: 1px solid var(--border-strong, #CBD5E1); flex: 0 0 auto; }
.ips-lbl { font-size: 0.6875rem; font-weight: 650; text-transform: uppercase; letter-spacing: 0.06em; color: var(--fg-3, #64748B); margin-right: 4px; }
.ips-id { font-size: 0.78rem; font-weight: 600; color: var(--fg-1); }
.ips-blood { display: inline-flex; align-items: center; gap: 6px; padding: 1px 9px; border: 1px solid #FECACA; border-radius: 9999px; background: #FEF2F2; color: #991B1B; font-size: var(--fs-xs); font-weight: 700; }
.ips-blood-k { font-size: 0.65rem; letter-spacing: 0.06em; text-transform: uppercase; }

/* two-up safety strip: allergies beside consent restrictions, stacked on a phone */
.ips-safety { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 22rem), 1fr)); gap: 10px; margin: 0 0 12px; }
.ips-safety > * { min-width: 0; margin: 0; display: flex; flex-wrap: wrap; align-items: center; gap: 4px 10px; padding: 9px 14px; border-radius: 6px; font-size: var(--fs-sm); line-height: 1.4; }
.ips-allergy-alert { border: 1px solid #FDE68A; background: #FFFBEB; color: #78350F; }
.ips-allergy-high { border: 1.5px solid #DC2626; background: #FEF2F2; color: #7F1D1D; }
.ips-al-badge, .ips-unknown-pill, .ips-clear-pill, .ips-deny-pill { display: inline-flex; align-items: center; gap: 4px; flex: none; padding: 1px 9px; border-radius: 6px; font-size: var(--fs-xs); font-weight: 700; white-space: nowrap; }
.ips-al-badge { background: #FEF3C7; color: #92400E; }
.ips-allergy-high .ips-al-badge { background: #991B1B; color: #FFFFFF; }
.ips-al-list { list-style: none; padding: 0; margin: 0; display: flex; flex-wrap: wrap; gap: 2px 0; min-width: 0; color: var(--fg-1); }
.ips-al-list li { margin: 0; }
.ips-al-list li:not(:last-child)::after { content: "·"; margin: 0 7px; color: var(--fg-3, #64748B); }
.ips-al-list .ips-al-rx { color: var(--fg-2); }
.ips-crit-hi { display: inline-block; padding: 0 6px; border-radius: 4px; background: #991B1B; color: #fff; font-size: 0.66rem; font-weight: 800; vertical-align: 1px; }
.ips-allergy-clear { border: 1px solid #A7F3D0; background: #ECFDF5; color: #065F46; }
.ips-clear-pill { background: #D1FAE5; color: #065F46; }
.ips-allergy-unknown { border: 1px solid #FDE68A; background: #FFFBEB; color: #78350F; }
.ips-unknown-pill { background: #FEF3C7; color: #92400E; }
.ips-deny-strip { border: 1px solid #FECACA; background: #FEF2F2; color: #7F1D1D; }
.ips-deny-pill { background: #FEE2E2; color: #991B1B; }
.ips-deny-strip a { color: #991B1B; }

/* Show terminology on demand. A missing or code-only label is never suppressed. */
.ips-settings { display:flex; align-items:center; flex-wrap:wrap; gap:6px 14px; font-size:var(--fs-xs); color:var(--fg-2); }
.ips-settings label { display:inline-flex; align-items:center; min-height:32px; margin-left:auto; gap:6px; cursor:pointer; font-weight:600; color:var(--brand-ink); }
.ips-settings input { accent-color:var(--brand); width:1rem; height:1rem; margin:0; }
.rec:has(.ips-settings input:not(:checked)) .ips-code-detail { display:none; }
.ips-sec th .ips-code { display:block; overflow-wrap:anywhere; }
.ips-settings strong { color:var(--fg-1); font-variant-numeric:tabular-nums; }
.ips-settings .ips-flagged { color:#991b1b; }

#app .rec > section.ips-sec { margin: 0 0 10px; padding: 0; border: 1px solid var(--border, #E2E8F0); border-radius: 6px; background: #FFFFFF; overflow: hidden; scroll-margin-top: 64px; }
.ips-sec > h2 { display: flex; align-items: center; gap: 8px; margin: 0; padding: 10px 12px; font-size: 1.0625rem; font-weight: 650; letter-spacing: -0.015em; }
.ips-count { display: inline-flex; align-items: center; padding: 0 7px; min-height: 1.35rem; border-radius: 6px; background: #F1F5F9; color: #475569; font-family: var(--font-mono); font-size: 0.75rem; font-weight: 600; }
.ips-sec-sub { margin: -5px 12px 8px; font-size: var(--fs-xs); color: var(--fg-3, #64748B); }
.ips-sec > .notice { margin: 0 18px 14px; }
.ips-sec > .tablewrap { --table-bg: #FFFFFF; margin: 0; }
.ips-sec table { width: 100%; }
.ips-sec thead th { padding: 6px 12px; background: #f1f6f7; border-top: 1px solid #E2E8F0; border-bottom: 1px solid #E2E8F0; font-size: 0.6875rem; font-weight: 650; letter-spacing: 0.04em; text-transform: uppercase; color: #405766; }
.ips-sec tbody th, .ips-sec tbody td { padding: 7px 12px; border-bottom: 1px solid #e2e8f0; vertical-align: baseline; }
.ips-sec tbody tr:last-child > * { border-bottom: 0; }
.ips-sec th:first-child, .ips-sec td:first-child { padding-left: 12px; }
.ips-sec th:last-child, .ips-sec td:last-child { padding-right: 12px; }
.ips-sec .ips-report-list { padding: 0 18px 16px; }
@media (max-width: 40rem) {
  .ips-sec .tablewrap.stacks tr { padding: 10px 16px 6px; border-bottom: 1px solid #F1F5F9; }
  .ips-sec .tablewrap.stacks tr:last-child { border-bottom: 0; }
  .ips-sec .tablewrap.stacks th, .ips-sec .tablewrap.stacks td { padding: 0 0 6px !important; border: 0; }
  .ips-sec .tablewrap.stacks td[data-label] { display: inline-block; margin-right: 14px; vertical-align: top; }
  .ips-sec > h2 { padding: 12px 16px 8px; font-size: 1.0625rem; }
}

.ips-term { font-weight: 600; color: var(--fg-1); }
.ips-code { display: inline-block; font-size: 0.72rem; color: var(--fg-3, #64748B); margin-top: 2px; }
.ips-ref-range { font-size: 0.72rem; color: var(--fg-3); margin-top: 2px; }
.ips-sub-date { font-size: 0.72rem; color: var(--fg-2); }
.ips-sev-tag { display: inline-block; padding: 0 7px; border-radius: 9999px; font-size: 0.72rem; font-weight: 600; margin-left: 4px; }
.ips-sev-severe { background: #FEF2F2; color: #991B1B; border: 1px solid #FECACA; }
.ips-sev-moderate { background: #FFFBEB; color: #92400E; border: 1px solid #FDE68A; }
.ips-sev-mild { background: #F1F5F9; color: #475569; border: 1px solid #E2E8F0; }
.ips-med-note { margin-top: 4px; font-size: var(--fs-xs); color: var(--fg-2); padding-left: 8px; border-left: 2px solid #CBD5E1; }
.ips-cat { display: inline-block; padding: 0 6px; border-radius: 4px; font-size: 0.66rem; font-weight: 700; text-transform: uppercase; letter-spacing: 0.04em; margin-right: 4px; vertical-align: middle; }
.ips-cat-vital { background: #F5F3FF; color: #5B21B6; }
.ips-cat-lab { background: #EFF6FF; color: #084B9E; }
.ips-cat-rep { background: #ECFEFF; color: #155E75; margin-left: 6px; }
.ips-cat-plan { background: #F1F5F9; color: #334155; }
.ips-chip-row { display: flex; flex-wrap: wrap; align-items: center; gap: 4px; margin-bottom: 4px; }
.ips-mini-chip { display: inline-block; padding: 1px 6px; border-radius: 6px; background: #F1F5F9; font-size: 0.72rem; color: var(--fg-1); }
.ips-report-list { display: flex; flex-direction: column; gap: 10px; }
.ips-report-card, .ips-careplan-card { border: 0; border-radius: 8px; background: #F8FAFC; padding: 12px 14px; }
.ips-report-head { display: flex; flex-wrap: wrap; align-items: flex-start; justify-content: space-between; gap: 6px 16px; margin-bottom: 6px; }
.ips-report-title { margin: 0; font-size: var(--fs-base); font-weight: 650; color: var(--fg-1); }
.ips-report-meta { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; margin-top: 2px; }
.ips-report-perf { font-size: var(--fs-xs); color: var(--fg-2); }
.ips-report-right { display: flex; align-items: center; gap: 8px; }
.ips-report-date { font-size: var(--fs-xs); color: var(--fg-2); font-weight: 600; }
.ips-report-conclusion { margin: 6px 0 0; font-size: var(--fs-sm); line-height: 1.5; color: var(--fg-1); }
.ips-careplan-desc { margin: 4px 0 8px; font-size: var(--fs-sm); color: var(--fg-2); }
.ips-careplan-list { margin: 0; padding-left: 1.2rem; display: flex; flex-direction: column; gap: 6px; font-size: var(--fs-sm); color: var(--fg-1); }
.ips-careplan-list li { line-height: 1.45; }
.ips-val { color: var(--fg-1); font-size: var(--fs-sm); }
.ips-nowrap { white-space: nowrap; }
.ips-transport { display: flex; justify-content: flex-end; margin: 4px 0 0; }
.ips-transport .kpi-tile { padding: 6px 12px; }
.ips-transport .kpi-tile .k, .ips-transport .kpi-tile .v, .ips-transport .kpi-tile .d { display: inline; margin: 0 6px 0 0; font-size: var(--fs-xs); }
#ips-allergies td.mono, #ips-problems td.mono, #ips-meds td.mono, #ips-procs td.mono, #ips-devices td.mono, #ips-directives td.mono, #ips-alerts td.mono { white-space: nowrap; }
`;

function CodeChip({ cl }: { cl: CodedLabel }) {
  if (!cl.code) return null;
  const prefix = cl.systemShort ? `${cl.systemShort} ` : "";
  const optional = cl.display && !cl.display.includes(cl.code);
  return <span className={optional ? "ips-code mono ips-code-detail" : "ips-code mono"}>{`${prefix}${cl.code}`}</span>;
}

/** DOB · Sex · ID · Summary date · Author, directly under the patient's name. */
function IdentityLine({ m }: { m: IpsSummaryViewModel }) {
  const hosted = useInRecordViewer();
  return (
    <p className="ips-banner">
      {!hosted && m.patient.photoDataUri && (
        <img
          className="ips-photo"
          src={m.patient.photoDataUri}
          alt={m.patient.name ? `Portrait of ${m.patient.name}` : "Patient photo"}
        />
      )}
      {!hosted && m.patient.birthDate && (
        <span>
          <span className="ips-lbl">DOB</span> <strong>{m.patient.birthDate}</strong>
        </span>
      )}
      {!hosted && m.patient.gender && (
        <span>
          <span className="ips-lbl">Gender</span> <strong>{capFirst(m.patient.gender)}</strong>
        </span>
      )}
      {!hosted && m.patient.identifier && (
        <span>
          <span className="ips-lbl">ID</span> <code className="ips-id">{m.patient.identifier}</code>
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
      {m.bloodGroup && (
        <span className="ips-blood" role="note" aria-label="Blood group">
          <span className="ips-blood-k">Blood group</span>
          <strong className="ips-blood-v">{m.bloodGroup}</strong>
        </span>
      )}
    </p>
  );
}

/** Allergies beside consent restrictions in one compact row (stacked on a phone). */
function SafetyStrip({ m }: { m: IpsSummaryViewModel }) {
  return (
    <div className="ips-safety" id="summary">
      {m.allergyBannerMode === "unknown" && (
        <div className="ips-allergy-unknown" role="status">
          <span className="ips-unknown-pill">? Allergies</span>
          <strong>{m.allergyBannerReasonText}</strong>
        </div>
      )}

      {m.allergyBannerMode === "clear" && (
        <div className="ips-allergy-clear" role="status">
          <span className="ips-clear-pill">✓ Allergies</span>
          <strong>{m.allergyBannerReasonText}</strong>
        </div>
      )}

      {m.allergyBannerMode === "alert" && (
        <div
          className={`ips-allergy-alert${m.hasHighCriticalityAllergy ? " ips-allergy-high" : ""}`}
          role="alert"
        >
          <span className="ips-al-badge">
            ⚠ {m.activeBannerAllergies.length}{" "}
            {m.hasHighCriticalityAllergy ? "High-criticality allergies" : "Recorded allergies"}
          </span>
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
                  {rxText && <span className="ips-al-rx"> — {rxText}</span>}
                </li>
              );
            })}
          </ul>
        </div>
      )}

      {m.denyConsents.length > 0 && (
        <div className="ips-deny-strip" role="note">
          <span className="ips-deny-pill">⊘ {m.denyConsents.length} Consent restrictions (deny)</span>
          <span>
            {m.denyConsents
              .map((c) => (c.purposes.length ? c.purposes.join(", ") : c.category.display))
              .join(" · ")}{" "}
            — <a href="#ips-directives">see directives</a>
          </span>
        </div>
      )}
    </div>
  );
}

function IpsSummaryCard({ ctx, recActions, afterHeader }: ReactCardProps) {
  const m = extractIpsSummaryViewModel(ctx.bundle);

  return (
    <>
      <RecordHeader
        tags={m.patient.name ? [m.title] : []}
        title={m.patient.name || m.title}
        subtitle={<IdentityLine m={m} />}
        meta={ctx.label}
        recActions={recActions}
      />
      {afterHeader}
      <SafetyStrip m={m} />
      <div className="ips-settings">
        {m.problems.length > 0 && <span><strong>{m.kpis.activeProblems}</strong> active {m.kpis.activeProblems === 1 ? "problem" : "problems"}</span>}
        {m.medications.length > 0 && <span><strong>{m.kpis.activeMeds}</strong> active {m.kpis.activeMeds === 1 ? "medication" : "medications"}</span>}
        {m.kpis.abnormalResults > 0 && <strong className="ips-flagged">
          {m.kpis.abnormalResults} flagged {m.kpis.abnormalResults === 1 ? "result" : "results"}
        </strong>}
        <label><input type="checkbox" /> Show clinical codes</label>
      </div>
      <JumpNav items={m.jumpItems} className="ips-jump" label="IPS clinical sections" />

      {m.alerts.length > 0 && (
        <section id="ips-alerts" className="ips-sec">
          <h2>Clinical Alerts <span className="ips-count">{m.alerts.length}</span></h2>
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

      <section id="ips-allergies" className="ips-sec">
        <h2>Allergies &amp; Intolerances <span className="ips-count">{m.allergies.length}</span></h2>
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

      <section id="ips-problems" className="ips-sec">
        <h2>Active &amp; Past Problems <span className="ips-count">{m.problems.length}</span></h2>
        {m.problems.length > 0 && m.kpis.problemsDetail && (
          <p className="ips-sec-sub">{m.kpis.problemsDetail}</p>
        )}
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

      <section id="ips-meds" className="ips-sec">
        <h2>Medication Summary <span className="ips-count">{m.medications.length}</span></h2>
        {m.medications.length > 0 && m.kpis.medicationsDetail && (
          <p className="ips-sec-sub">{m.kpis.medicationsDetail}</p>
        )}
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
        <section id="ips-reports" className="ips-sec">
          <h2>Imaging &amp; Diagnostic Reports <span className="ips-count">{m.reports.length}</span></h2>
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
        <section id="ips-results" className="ips-sec">
          <h2>Recent Results &amp; Vitals <span className="ips-count">{m.results.length}</span></h2>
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
        <section id="ips-imms" className="ips-sec">
          <h2>Immunizations <span className="ips-count">{m.immunizations.length}</span></h2>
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
        <section id="ips-procs" className="ips-sec">
          <h2>History of Procedures <span className="ips-count">{m.procedures.length}</span></h2>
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
        <section id="ips-careplan" className="ips-sec">
          <h2>Active Care Plan <span className="ips-count">{m.carePlans.length}</span></h2>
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
        <section id="ips-devices" className="ips-sec">
          <h2>Medical Devices <span className="ips-count">{m.devices.length}</span></h2>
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
        <section id="ips-directives" className="ips-sec">
          <h2>Advance Directives &amp; Consents <span className="ips-count">{m.consents.length}</span></h2>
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

      {/* Transport telemetry stays below the clinical content, quiet and out of the way. */}
      {(ctx.cardBytes != null || ctx.linkedKpi) && (
        <div className="ips-transport" aria-label="Card transport">
          <QrCardKpiTile
            cardBytes={ctx.cardBytes}
            bundleBytes={ctx.bundleBytes}
            qrVersion={ctx.qrVersion}
            linkedKpi={ctx.linkedKpi}
          />
        </div>
      )}
      <SourceEntries groups={m.sourceGroups} />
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
