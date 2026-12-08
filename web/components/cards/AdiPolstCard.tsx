/**
 * web/components/cards/AdiPolstCard.tsx — Declarative React 19 TSX card for
 * Advance Directives & Portable Medical Orders (POLST) Bundles.
 */
import { Fragment, useMemo, type ReactNode } from "react";
import {
  extractAdiPolstViewModel,
  scoreAdiPolst,
} from "../../core/viewer/view-models/adi-polst.ts";
import { JumpNav, QrCardKpiTile, RecordHeader } from "./CardPrimitives.tsx";
import type { ReactCardPlugin, ReactCardProps } from "./registry.ts";

const CSS = `
.adi-code-banner { margin: var(--space-3) 0; padding: var(--space-4); border-radius: var(--radius-md); border: 2px solid var(--border-strong); }
.adi-code-dnr { background: #fdf2f8; border-color: #9d174d; border-left: 8px double #831843; color: #500724; }
.adi-code-selective { background: #fffbeb; border-color: #b45309; border-left: 8px solid #b45309; color: #78350f; }
.adi-code-full { background: #eff6ff; border-color: #0E6FB8; border-left: 8px solid #094D80; color: #0c3356; }
.adi-code-none { background: var(--bg-alt); border-color: var(--border-strong); border-left: 6px dashed var(--fg-2); color: var(--fg-1); }

.adi-code-head { display: flex; flex-wrap: wrap; justify-content: space-between; align-items: center; gap: var(--space-2); }
.adi-code-title { margin: 0; font-size: var(--fs-xl); font-weight: 800; letter-spacing: -0.015em; line-height: 1.15; }
.adi-code-pill { display: inline-flex; align-items: center; gap: 5px; padding: 3px 10px; border-radius: var(--radius-pill); font-size: var(--fs-xs); font-weight: 800; text-transform: uppercase; letter-spacing: 0.05em; }
.adi-code-dnr .adi-code-pill { background: #831843; color: #fff; }
.adi-code-selective .adi-code-pill { background: #b45309; color: #fff; }
.adi-code-full .adi-code-pill { background: #094D80; color: #fff; }
.adi-code-none .adi-code-pill { background: var(--fg-2); color: #fff; }

.adi-code-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 11rem), 1fr)); gap: var(--space-2); margin-top: var(--space-3); }
.adi-code-cell { padding: var(--space-2) var(--space-3); border-radius: var(--radius-sm); background: rgba(255,255,255,0.86); border: 1px solid rgba(0,0,0,0.14); min-width: 0; }
.adi-code-cell .k { display: block; font-size: var(--fs-xs); font-weight: 700; text-transform: uppercase; letter-spacing: 0.04em; color: var(--fg-2); }
.adi-code-cell .v { display: block; font-size: var(--fs-base); font-weight: 800; color: var(--fg-1); margin-top: 2px; }
.adi-code-cell.adi-stop { border-color: #9d174d; background: #fce7f3; }
.adi-code-cell.adi-stop .v { color: #831843; }
.adi-code-note { margin: var(--space-3) 0 0; padding-top: var(--space-2); border-top: 1px solid rgba(0,0,0,0.12); font-size: var(--fs-sm); color: var(--fg-1); }

.adi-proxy-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 15rem), 1fr)); gap: var(--space-3); margin: var(--space-3) 0; }
.adi-proxy-card { padding: var(--space-4); border: 1.5px solid var(--border-strong); border-top: 4px solid var(--brand); border-radius: var(--radius-md); background: var(--surface); display: flex; flex-direction: column; gap: var(--space-2); min-width: 0; }
.adi-proxy-primary { border-top-color: #094D80; background: #f8fbfe; }
.adi-proxy-head { display: flex; flex-wrap: wrap; justify-content: space-between; align-items: baseline; gap: var(--space-2); }
.adi-proxy-rank { font-size: var(--fs-xs); font-weight: 800; text-transform: uppercase; letter-spacing: 0.05em; color: var(--brand-ink); background: var(--brand-wash); padding: 2px 8px; border-radius: var(--radius-pill); }
.adi-proxy-name { margin: 0; font-size: var(--fs-lg); font-weight: 700; color: var(--fg-1); }
.adi-proxy-meta { margin: 0; font-size: var(--fs-sm); color: var(--fg-2); }
.adi-proxy-actions { display: flex; flex-wrap: wrap; gap: var(--space-2); margin-top: auto; padding-top: var(--space-2); }
.adi-call-alt { background: var(--surface); color: var(--brand-ink); border: 1.5px solid var(--brand); }
.adi-call-alt:hover { background: var(--brand-wash); color: var(--brand-ink); }

.adi-quote { margin: var(--space-3) 0; padding: var(--space-4); border-left: 4px solid var(--brand); border-radius: 0 var(--radius-md) var(--radius-md) 0; background: var(--info-wash); font-family: var(--font-serif); font-size: var(--fs-md); line-height: 1.55; color: var(--fg-1); }
.adi-quote-label { display: block; font-family: var(--font-sans); font-size: var(--fs-xs); font-weight: 700; text-transform: uppercase; letter-spacing: 0.05em; color: var(--brand-ink); margin-bottom: var(--space-1); }
`;

export function AdiPolstCard({ ctx, recActions, afterHeader }: ReactCardProps) {
  const vm = useMemo(() => extractAdiPolstViewModel(ctx.bundle), [ctx.bundle]);

  const whoItems: ReactNode[] = [];
  if (vm.patientName) whoItems.push(<strong key="name">{vm.patientName}</strong>);
  if (vm.birthDate) {
    whoItems.push(
      <Fragment key="dob">
        DOB <span className="mono">{vm.birthDate}</span>
        {vm.age != null ? ` (${vm.age}y)` : ""}
      </Fragment>,
    );
  }
  if (vm.gender) whoItems.push(<Fragment key="gender">{vm.gender}</Fragment>);
  if (vm.address) whoItems.push(<Fragment key="addr">{vm.address}</Fragment>);
  if (vm.effectiveDateFormatted) {
    whoItems.push(
      <Fragment key="eff">
        Effective <span className="mono">{vm.effectiveDateFormatted}</span>
      </Fragment>,
    );
  }

  const subtitle =
    whoItems.length > 0 ? (
      <p className="rec-ident">
        {whoItems.map((item, idx) => (
          <Fragment key={idx}>
            {idx > 0 && " · "}
            {item}
          </Fragment>
        ))}
      </p>
    ) : undefined;

  const jumpItems: { id: string; label: string }[] = [
    { id: "adi-proxies", label: `Healthcare Proxies & Decision-Makers (${vm.proxies.length})` },
  ];
  if (vm.orders.length > 0) {
    jumpItems.push({ id: "adi-orders", label: `Portable Medical Orders Detail (${vm.orders.length})` });
  }
  if (vm.whatMattersMost || vm.preferences.length > 0) {
    jumpItems.push({ id: "adi-values", label: "Personal Values, Goals & Care Preferences" });
  }
  jumpItems.push({ id: "adi-attestation", label: "Legal Authority & Attestation" });

  const a = vm.attestation;

  return (
    <>
      <RecordHeader
        tags={vm.headerTags}
        title={vm.fullTitle}
        subtitle={subtitle}
        meta={ctx.label}
        recActions={recActions}
      />
      {afterHeader}
      <JumpNav items={jumpItems} />

      {vm.banner.kind === "none" ? (
        <div className="adi-code-banner adi-code-none" role="status">
          <div className="adi-code-head">
            <p className="adi-code-title">
              Healthcare Proxy Directive — No Portable Medical Orders (POLST) Recorded
            </p>
            <span className="adi-code-pill">Orders Not Recorded</span>
          </div>
          <p className="adi-code-note">
            This record designates healthcare agent(s) below and does <strong>not</strong> contain
            signed DNR or POLST medical orders. Follow standard emergency protocols and contact the
            designated healthcare proxy.
          </p>
        </div>
      ) : (
        <div
          className={`adi-code-banner adi-code-${vm.banner.variant}`}
          role={vm.banner.role}
        >
          <div className="adi-code-head">
            <p className="adi-code-title">{vm.banner.headline}</p>
            <span className="adi-code-pill">{vm.banner.treatText}</span>
          </div>
          <div className="adi-code-grid">
            <div className={`adi-code-cell${vm.banner.isDnr ? " adi-stop" : ""}`}>
              <span className="k">Code Status / CPR</span>
              <span className="v">{vm.banner.cprText}</span>
            </div>
            <div className={`adi-code-cell${vm.banner.isDni ? " adi-stop" : ""}`}>
              <span className="k">Intubation</span>
              <span className="v">{vm.banner.intubText}</span>
            </div>
            <div className={`adi-code-cell${vm.banner.isComfortFocused ? " adi-stop" : ""}`}>
              <span className="k">Medical Interventions</span>
              <span className="v">{vm.banner.treatText}</span>
            </div>
            <div className="adi-code-cell">
              <span className="k">Hospital Transfer</span>
              <span className="v">{vm.banner.transferText}</span>
            </div>
          </div>
          {vm.banner.additionalOrderNote && (
            <p className="adi-code-note">
              <strong>Clinician Order Guidance:</strong> {vm.banner.additionalOrderNote}
            </p>
          )}
        </div>
      )}

      <div className="kpi-strip" id="adi-summary">
        <div className="kpi-tile">
          <span className="k">Healthcare Agents</span>
          <span className="v">{vm.proxies.length}</span>
          <span className="d">
            {vm.proxies[0] ? `Primary: ${vm.proxies[0].name}` : "None recorded"}
          </span>
        </div>
        <div className="kpi-tile">
          <span className="k">Medical Orders</span>
          <span className="v">{vm.orders.length}</span>
          <span className="d">
            {vm.orders.length > 0 ? "LOINC 93037-0 POLST" : "No POLST orders"}
          </span>
        </div>
        <div className="kpi-tile">
          <span className="k">Effective Date</span>
          <span className="v mono">{vm.effectiveDateFormatted || "Not recorded"}</span>
          <span className="d">
            {vm.reviewDateFormatted
              ? `Review by ${vm.reviewDateFormatted}`
              : vm.jurisdiction || "Consent active"}
          </span>
        </div>
        <QrCardKpiTile
          cardBytes={ctx.cardBytes}
          bundleBytes={ctx.bundleBytes}
          qrVersion={ctx.qrVersion}
          linkedKpi={ctx.linkedKpi}
        />
      </div>

      <section id="adi-proxies">
        <h2>Healthcare Proxies &amp; Decision-Makers ({vm.proxies.length})</h2>
        {vm.proxies.length > 0 ? (
          <div className="adi-proxy-grid">
            {vm.proxies.map((p, idx) => (
              <div
                key={`${p.priority}-${p.name}-${idx}`}
                className={`adi-proxy-card${idx === 0 ? " adi-proxy-primary" : ""}`}
              >
                <div className="adi-proxy-head">
                  <span className="adi-proxy-rank">
                    Priority {p.priority}
                    {idx === 0 ? " · Primary Agent" : ""}
                  </span>
                  {p.relationship && <span className="tag">{p.relationship}</span>}
                </div>
                <h3 className="adi-proxy-name">{p.name}</h3>
                {p.scope && (
                  <p className="adi-proxy-meta">
                    <strong>Authority:</strong> {p.scope}
                  </p>
                )}
                {p.email && <p className="adi-proxy-meta mono">{p.email}</p>}
                {p.phone || p.altPhone ? (
                  <div className="adi-proxy-actions">
                    {p.phone &&
                      (p.primaryTelHref ? (
                        <a className="tel-btn mono" href={p.primaryTelHref}>
                          ☎ Call {p.phone}
                        </a>
                      ) : (
                        <span className="mono">{p.phone}</span>
                      ))}
                    {p.altPhone &&
                      (p.altTelHref ? (
                        <a className="tel-btn adi-call-alt mono" href={p.altTelHref}>
                          ☎ Alt {p.altPhone}
                        </a>
                      ) : (
                        <span className="mono">Alt: {p.altPhone}</span>
                      ))}
                  </div>
                ) : (
                  <p className="adi-proxy-meta">Phone: Not recorded</p>
                )}
              </div>
            ))}
          </div>
        ) : (
          <p className="note">No healthcare proxy recorded in this Bundle.</p>
        )}
      </section>

      {vm.orders.length > 0 && (
        <section id="adi-orders">
          <h2>Portable Medical Orders Detail ({vm.orders.length})</h2>
          <div className="tablewrap stacks">
            <table>
              <thead>
                <tr>
                  <th>Order</th>
                  <th>Status</th>
                  <th>Directive</th>
                  <th>Guidance</th>
                </tr>
              </thead>
              <tbody>
                {vm.orders.map((o, idx) => {
                  const pillClass =
                    o.statusKind === "stop"
                      ? "pill pill-alert"
                      : o.statusKind === "limited"
                        ? "pill pill-warn"
                        : "pill pill-brand";
                  return (
                    <tr key={`${o.kind}-${o.title}-${idx}`}>
                      <th scope="row">{o.title}</th>
                      <td data-label="Status">
                        <span className={pillClass}>{o.statusLabel}</span>
                      </td>
                      <td data-label="Directive">{o.detail || o.directive}</td>
                      <td data-label="Guidance">{o.note || "—"}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </section>
      )}

      {(vm.whatMattersMost || vm.preferences.length > 0) && (
        <section id="adi-values">
          <h2>Personal Values, Goals &amp; Care Preferences</h2>
          {vm.whatMattersMost && (
            <blockquote className="adi-quote">
              <span className="adi-quote-label">What Matters Most (Patient-Expressed Goal)</span>
              “{vm.whatMattersMost}”
            </blockquote>
          )}
          {vm.preferences.length > 0 && (
            <div className="tablewrap stacks">
              <table>
                <thead>
                  <tr>
                    <th>Domain</th>
                    <th>Preference</th>
                    <th>LOINC</th>
                  </tr>
                </thead>
                <tbody>
                  {vm.preferences.map((p, idx) => (
                    <tr key={`${p.code}-${p.label}-${idx}`}>
                      <th scope="row">{p.label}</th>
                      <td data-label="Preference">{p.value}</td>
                      <td data-label="LOINC" className="mono">
                        {p.code || "—"}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
      )}

      <section id="adi-attestation">
        <h2>Legal Authority &amp; Attestation</h2>
        <dl className="facts">
          <div>
            <dt>Document Scope &amp; Status</dt>
            <dd>
              {vm.docTypeLabel}
              {vm.consentStatus && (
                <>
                  {" "}
                  · Consent status: <strong>{vm.consentStatus}</strong>
                </>
              )}
            </dd>
          </div>
          <div>
            <dt>Jurisdiction</dt>
            <dd>{vm.jurisdiction || "Not recorded"}</dd>
          </div>
          <div>
            <dt>Patient / Surrogate Signature</dt>
            <dd className="mono">{a.patientSignedFormatted || "Not recorded"}</dd>
          </div>
          <div>
            <dt>Signing Clinician</dt>
            <dd>
              {a.clinicianLine ? (
                <>
                  {a.clinicianLine}
                  {a.clinicianNpi && (
                    <>
                      {" "}
                      · NPI <span className="mono">{a.clinicianNpi}</span>
                    </>
                  )}
                </>
              ) : (
                "Not recorded"
              )}
              {a.clinicianSignedFormatted && (
                <>
                  {" "}
                  · Signed <span className="mono">{a.clinicianSignedFormatted}</span>
                </>
              )}
            </dd>
          </div>
          <div>
            <dt>Clinician Phone</dt>
            <dd>
              {a.clinicianPhone ? (
                a.clinicianTelHref ? (
                  <a className="tel-btn adi-call-alt mono" href={a.clinicianTelHref}>
                    ☎ {a.clinicianPhone}
                  </a>
                ) : (
                  <span className="mono">{a.clinicianPhone}</span>
                )
              ) : (
                "Not recorded"
              )}
            </dd>
          </div>
          <div>
            <dt>Witnesses</dt>
            <dd>{a.witnesses.length > 0 ? a.witnesses.join(" · ") : "Not recorded"}</dd>
          </div>
          <div>
            <dt>Notarization</dt>
            <dd>
              {a.notarized ? (
                <>
                  <strong>✓ Notarized</strong> (v3-DocumentCompletion LA)
                </>
              ) : (
                "Not recorded"
              )}
            </dd>
          </div>
        </dl>
      </section>
    </>
  );
}

export const adiPolstCard: ReactCardPlugin = {
  id: "adi-polst",
  label: "Advance Directives & POLST",
  canRender: scoreAdiPolst,
  hasDayPanel: false,
  css: CSS,
  downloadName: () => "adi-polst.fhir.json",
  shareCaption: (ctx) => {
    const vm = extractAdiPolstViewModel(ctx.bundle);
    return {
      caption: `${vm.docTypeLabel} — ${vm.codeTag}`,
      filename: "adi-polst-qr.png",
    };
  },
  Component: AdiPolstCard,
};
