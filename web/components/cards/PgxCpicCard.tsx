/**
 * web/components/cards/PgxCpicCard.tsx — Declarative React 19 card for
 * CPIC Pharmacogenomics reports.
 */
import { Fragment } from "react";
import { capFirst, fmtInt } from "../../core/viewer/fhir-helpers.ts";
import {
  extractPgxCpicViewModel,
  scorePgxCpic,
  type PgxAlertItem,
  type PgxSeverity,
} from "../../core/viewer/view-models/pgx-cpic.ts";
import { JumpNav, QrCardKpiTile, RecordHeader } from "./CardPrimitives.tsx";
import type { ReactCardPlugin, ReactCardProps } from "./registry.ts";

export const PGX_CPIC_CSS = `
.pgx-calm { display: flex; flex-wrap: wrap; align-items: flex-start; gap: var(--space-2) var(--space-3); }
.pgx-calm p { margin: 0; max-width: 60ch; }
.pgx-calm-badge { display: inline-block; padding: 2px 10px; border-radius: 12px; background: #115e59; color: #fff; font-size: var(--fs-xs); font-weight: 700; letter-spacing: 0.04em; line-height: 1.35; white-space: normal; overflow-wrap: anywhere; max-width: 100%; }
.pgx-group { margin: var(--space-4) 0 var(--space-5); }
.pgx-group h3 { margin: 0 0 var(--space-1); }
.pgx-group-high h3 { color: #991b1b; }
.pgx-group-mod h3 { color: #92400e; }
.pgx-group-low h3 { color: var(--brand-ink); }
.pgx-group-cnt { font-size: var(--fs-sm); font-weight: 600; color: var(--fg-3); margin-left: 0.25rem; white-space: nowrap; }
.pgx-alert-list { display: grid; gap: var(--space-3); margin-top: var(--space-3); }
.pgx-alert { border: 1px solid var(--border); border-radius: var(--radius-md); padding: var(--space-3) var(--space-4); background: var(--surface); }
.pgx-alert-high { border-color: #fca5a5; border-left: 6px double #b91c1c; background: #fffafa; }
.pgx-alert-moderate { border-color: #fcd34d; border-left: 4px solid #b45309; background: #fffdf5; }
.pgx-alert-low { border-color: #bfdbfe; border-left: 4px solid var(--brand); background: #f8fbff; }
.pgx-alert-head { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: var(--space-2); margin-bottom: var(--space-2); }
.pgx-alert-title { display: flex; flex-wrap: wrap; align-items: center; gap: var(--space-2); }
.pgx-sev { display: inline-block; padding: 2px 9px; border-radius: var(--radius-sm); font-size: 0.72rem; font-weight: 800; letter-spacing: 0.04em; white-space: nowrap; }
.pgx-sev-high { background: #991b1b; color: #ffffff; }
.pgx-sev-mod { background: #fef3c7; color: #78350f; border: 1px solid #d97706; }
.pgx-sev-low { background: #e0f2fe; color: #075985; border: 1px solid #0284c7; }
.pgx-drugs { display: inline-flex; flex-wrap: wrap; align-items: baseline; gap: 6px; }
.pgx-drug-name { font-size: var(--fs-md); font-weight: 700; color: var(--fg-1); }
.pgx-rx { font-size: var(--fs-xs); color: var(--fg-2); background: var(--bg-alt); border: 1px solid var(--border); padding: 1px 6px; border-radius: var(--radius-sm); }
.pgx-gene-chip { display: inline-block; padding: 2px 9px; border-radius: var(--radius-pill); background: var(--bg-alt); border: 1px solid var(--border-strong); font-size: var(--fs-xs); font-weight: 650; color: var(--fg-1); }
.pgx-imp { margin: 0 0 var(--space-2); font-size: var(--fs-sm); color: var(--fg-2); }
.pgx-rec { padding: var(--space-2) var(--space-3); border-radius: var(--radius-sm); background: var(--surface); border: 1px solid var(--border); font-size: var(--fs-sm); color: var(--fg-1); line-height: 1.45; }
.pgx-alert-high .pgx-rec { border-color: #fecaca; background: #ffffff; }
.pgx-ref { margin: var(--space-2) 0 0; font-size: var(--fs-xs); }
.pgx-gname { font-weight: 700; color: var(--fg-1); font-size: var(--fs-sm); white-space: nowrap; }
.pgx-hgnc { font-size: var(--fs-xs); color: var(--fg-3); white-space: nowrap; }
.pgx-dip { font-weight: 700; font-size: var(--fs-sm); padding: 2px 8px; background: var(--bg-alt); border: 1px solid var(--border-strong); border-radius: var(--radius-sm); color: var(--fg-1); white-space: nowrap; }
.pgx-none { font-size: var(--fs-xs); color: var(--fg-3); }
.pgx-dtag { display: inline-flex; align-items: center; gap: 4px; padding: 2px 7px; border-radius: var(--radius-sm); font-size: var(--fs-xs); line-height: 1.35; margin: 1px 3px 1px 0; white-space: normal; overflow-wrap: anywhere; max-width: 100%; }
.pgx-dtag b { font-size: 0.68rem; letter-spacing: 0.03em; }
.pgx-dtag-high { background: #fef2f2; border: 1px solid #dc2626; color: #991b1b; }
.pgx-dtag-mod { background: #fffbeb; border: 1px solid #d97706; color: #92400e; }
.pgx-dtag-low { background: #eff6ff; border: 1px solid #2563eb; color: #1e40af; }
`;

const SEVERITY_RANK: Record<PgxSeverity, number> = { high: 0, moderate: 1, low: 2 };

function AlertCard({ alert }: { alert: PgxAlertItem }) {
  const sevClass =
    alert.severity === "high"
      ? "pgx-sev pgx-sev-high"
      : alert.severity === "moderate"
        ? "pgx-sev pgx-sev-mod"
        : "pgx-sev pgx-sev-low";
  const sevLabel =
    alert.severity === "high"
      ? "HIGH · AVOID / CONTRAINDICATED"
      : alert.severity === "moderate"
        ? "MODERATE · DOSE ADJUST"
        : "LOW · MONITOR";

  return (
    <article className={`pgx-alert pgx-alert-${alert.severity}`}>
      <div className="pgx-alert-head">
        <div className="pgx-alert-title">
          <span className={sevClass}>{sevLabel}</span>{" "}
          <span className="pgx-drugs">
            {alert.drugs.length > 0 ? (
              alert.drugs.map((d, dIdx) => (
                <Fragment key={`${d.name}-${dIdx}`}>
                  {dIdx > 0 && " · "}
                  <span className="pgx-drug-name">{capFirst(d.name)}</span>
                  {d.rxnorm && (
                    <>
                      {" "}
                      <code className="pgx-rx">RxNorm:{d.rxnorm}</code>
                    </>
                  )}
                </Fragment>
              ))
            ) : (
              <span className="pgx-drug-name">Affected medication</span>
            )}
          </span>
        </div>
        <span className="pgx-gene-chip">{alert.geneContext || alert.geneLabel}</span>
      </div>
      {alert.implication && <p className="pgx-imp">{alert.implication}</p>}
      {alert.recommendation && (
        <div className="pgx-rec">
          <strong>CPIC Recommendation:</strong> {alert.recommendation}
        </div>
      )}
      {alert.guidelineUrl && (
        <p className="pgx-ref">
          <a href={alert.guidelineUrl} target="_blank" rel="noopener noreferrer">
            CPIC Guideline reference ↗
          </a>
        </p>
      )}
    </article>
  );
}

function AlertGroup({
  title,
  subtitle,
  list,
  cls,
}: {
  title: string;
  subtitle: string;
  list: PgxAlertItem[];
  cls: string;
}) {
  if (!list.length) return null;
  return (
    <div className={`pgx-group ${cls}`}>
      <h3>
        {title} <span className="pgx-group-cnt">({list.length})</span>
      </h3>
      <p className="note">{subtitle}</p>
      <div className="pgx-alert-list">
        {list.map((a, idx) => (
          <AlertCard key={`${a.id}-${idx}`} alert={a} />
        ))}
      </div>
    </div>
  );
}

function PgxCpicCard({ ctx, recActions, afterHeader }: ReactCardProps) {
  const vm = extractPgxCpicViewModel(ctx.bundle);

  const hasMeta = Boolean(vm.patientBirthDate || vm.testDate || vm.labName);
  const subtitle = hasMeta ? (
    <div className="rec-ident">
      {vm.patientBirthDate && (
        <span>
          DOB <strong>{vm.patientBirthDate}</strong>
        </span>
      )}
      {vm.testDate && (
        <span>
          Test date <strong>{vm.testDate}</strong>
        </span>
      )}
      {vm.labName && (
        <span>
          Laboratory <strong>{vm.labName}</strong>
        </span>
      )}
    </div>
  ) : undefined;

  return (
    <>
      <RecordHeader
        tags={[`Codec · ${ctx.codecName ?? "pgx-cpic"}`, "CPIC Drug-Gene Safety"]}
        title={vm.heading}
        subtitle={subtitle}
        meta={ctx.label}
        recActions={recActions}
      />
      {afterHeader}
      <JumpNav items={vm.jumpItems} />

      <div className="kpi-strip" id="summary">
        <div className="kpi-tile">
          <span className="k">Genes tested</span>
          <span className="v">{fmtInt(vm.genes.length)}</span>
          <span className="d">
            {vm.abnormalGenes > 0
              ? `${vm.abnormalGenes} actionable · ${vm.genes.length - vm.abnormalGenes} baseline`
              : "All normal / baseline"}
          </span>
        </div>
        <div className={`kpi-tile${vm.highCount > 0 ? " kpi-alert" : " kpi-ok"}`}>
          <span className="k">High-risk alerts</span>
          <span className="v">{fmtInt(vm.highCount)}</span>
          <span className="d">
            {vm.highCount > 0 ? "Avoid / contraindicated" : "None detected"}
          </span>
        </div>
        <div className={`kpi-tile${vm.modCount > 0 ? " kpi-warn" : ""}`}>
          <span className="k">Moderate alerts</span>
          <span className="v">{fmtInt(vm.modCount)}</span>
          <span className="d">
            {vm.modCount > 0 ? "Dose adjust / alternative" : "None detected"}
            {vm.lowCount > 0 ? ` · ${vm.lowCount} low` : ""}
          </span>
        </div>
        <div className="kpi-tile">
          <span className="k">Lab &amp; test date</span>
          <span className="v" style={{ fontSize: "var(--fs-md)" }}>
            {vm.testDate || "—"}
          </span>
          <span className="d">{vm.labName || "Clinical Genomics Lab"}</span>
        </div>
        <QrCardKpiTile
          cardBytes={ctx.cardBytes}
          bundleBytes={ctx.bundleBytes}
          qrVersion={ctx.qrVersion}
          linkedKpi={ctx.linkedKpi}
        />
      </div>

      <section id="pgx-alerts">
        {!vm.alerts.length ? (
          <>
            <h2>Actionable CPIC Drug-Gene Safety Alerts</h2>
            <div className="callout-banner callout-ok pgx-calm" role="status">
              <span className="pgx-calm-badge">✓ ALL CLEAR</span>
              <p>
                <b>
                  No high- or moderate-risk CPIC drug-gene interactions detected across all{" "}
                  {fmtInt(vm.genes.length)} tested{" "}
                  {vm.genes.length === 1 ? "pharmacogene" : "pharmacogenes"}.
                </b>{" "}
                Standard guideline-based drug selection and dosing apply for all evaluated
                CPIC drug-gene pairs.
              </p>
            </div>
          </>
        ) : (
          <>
            <h2>Actionable CPIC Drug-Gene Safety Alerts ({vm.alerts.length})</h2>
            <AlertGroup
              title="HIGH — Avoid / Contraindicated"
              subtitle="Strong CPIC safety warnings: avoid agent or select a non-interacting alternative."
              list={vm.highAlerts}
              cls="pgx-group-high"
            />
            <AlertGroup
              title="MODERATE — Dose Adjustment / Alternative"
              subtitle="Consider dose modification, alternative therapy, or therapeutic drug monitoring."
              list={vm.moderateAlerts}
              cls="pgx-group-mod"
            />
            <AlertGroup
              title="LOW — Monitor / Clinical Awareness"
              subtitle="Optional monitoring or minor dosing considerations."
              list={vm.lowAlerts}
              cls="pgx-group-low"
            />
          </>
        )}
      </section>

      <section id="pgx-genes">
        {!vm.genes.length ? (
          <>
            <h2>Pharmacogene Panel</h2>
            <p className="prose">No pharmacogene observations found in this Bundle.</p>
          </>
        ) : (
          <>
            <h2>
              Pharmacogene Matrix ({vm.genes.length}{" "}
              {vm.genes.length === 1 ? "gene" : "genes"} tested)
            </h2>
            <div className="tablewrap stacks">
              <table>
                <thead>
                  <tr>
                    <th>Gene</th>
                    <th>Diplotype / genotype</th>
                    <th>Predicted phenotype</th>
                    <th>Affected CPIC drugs</th>
                  </tr>
                </thead>
                <tbody>
                  {vm.genes.map((g, gIdx) => {
                    const sortedAlerts = [...g.alerts].sort(
                      (a, b) => SEVERITY_RANK[a.severity] - SEVERITY_RANK[b.severity],
                    );
                    const drugTags = sortedAlerts.flatMap((a) =>
                      a.drugs.map((d) => ({
                        severity: a.severity,
                        name: d.name,
                      })),
                    );
                    return (
                      <tr key={`${g.gene}-${gIdx}`}>
                        <th scope="row">
                          <span className="pgx-gname">{g.gene}</span>
                          {g.hgncId && (
                            <>
                              <br />
                              <span className="mono pgx-hgnc">{g.hgncId}</span>
                            </>
                          )}
                        </th>
                        <td data-label="Diplotype / genotype">
                          <code className="pgx-dip">{g.diplotype}</code>
                        </td>
                        <td data-label="Predicted phenotype">
                          {g.interpretation === "abnormal" ? (
                            <span className="pill pill-alert">▲ {g.phenotype}</span>
                          ) : g.interpretation === "normal" ? (
                            <span className="pill pill-ok">✓ {g.phenotype}</span>
                          ) : (
                            <span className="pill pill-derived">? {g.phenotype}</span>
                          )}
                        </td>
                        <td data-label="Affected CPIC drugs">
                          {drugTags.length > 0 ? (
                            drugTags.map((dt, dIdx) => {
                              const tagCls =
                                dt.severity === "high"
                                  ? "pgx-dtag-high"
                                  : dt.severity === "moderate"
                                    ? "pgx-dtag-mod"
                                    : "pgx-dtag-low";
                              const prefix =
                                dt.severity === "high"
                                  ? "HIGH"
                                  : dt.severity === "moderate"
                                    ? "MOD"
                                    : "LOW";
                              return (
                                <Fragment key={`${dt.name}-${dIdx}`}>
                                  {dIdx > 0 && " "}
                                  <span className={`pgx-dtag ${tagCls}`}>
                                    <b>{prefix}</b> {capFirst(dt.name)}
                                  </span>
                                </Fragment>
                              );
                            })
                          ) : (
                            <span className="pgx-none">None — standard dosing</span>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </>
        )}
      </section>

      {vm.conclusion && (
        <div className="notice">
          <p>
            <b>Diagnostic report summary:</b> {vm.conclusion}
          </p>
        </div>
      )}
    </>
  );
}

export const pgxCpicCard: ReactCardPlugin = {
  id: "pgx-cpic",
  label: "Pharmacogenomics (CPIC)",
  canRender: scorePgxCpic,
  hasDayPanel: false,
  css: PGX_CPIC_CSS,
  downloadName: (ctx) => {
    const vm = extractPgxCpicViewModel(ctx.bundle);
    return `pgx-cpic-${vm.slug}.fhir.json`;
  },
  shareCaption: (ctx) => {
    const vm = extractPgxCpicViewModel(ctx.bundle);
    return {
      caption: `CPIC Pharmacogenomics Panel (${vm.genes.length} genes${vm.alerts.length ? `, ${vm.alerts.length} alerts` : ", all normal"})`,
      filename: `pgx-cpic-${vm.slug}-qr.png`,
    };
  },
  Component: PgxCpicCard,
};
