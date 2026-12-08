/**
 * web/components/cards/FhirGenericCard.tsx — Declarative React 19 card for
 * the Universal FHIR R4/R5 Bundle inspector.
 */
import { fmtInt, slugifyId } from "../../core/viewer/fhir-helpers.ts";
import {
  extractFhirGenericViewModel,
  scoreFhirGeneric,
} from "../../core/viewer/view-models/fhir-generic.ts";
import { JumpNav, QrCardKpiTile, RecordHeader } from "./CardPrimitives.tsx";
import type { ReactCardPlugin, ReactCardProps } from "./registry.ts";

function FhirGenericCard({ ctx, recActions, afterHeader }: ReactCardProps) {
  const vm = extractFhirGenericViewModel(ctx.bundle);
  const heading = ctx.codecName ? `FHIR record (${ctx.codecName})` : "FHIR Bundle";
  const tags = ctx.codecName
    ? [
        `${ctx.codecName}${ctx.codecId != null ? ` (id ${ctx.codecId})` : ""}`,
        "Universal FHIR view",
      ]
    : ["Universal FHIR view"];

  const hasPatMeta = Boolean(
    vm.patient && (vm.patient.dob || vm.patient.gender || vm.patient.id),
  );

  return (
    <>
      <RecordHeader tags={tags} title={heading} meta={ctx.label} recActions={recActions} />
      {afterHeader}
      <JumpNav items={vm.jumpItems} />

      {vm.patient && (
        <div className="generic-pat-banner">
          {vm.patient.photoDataUri && (
            <img
              className="pat-photo"
              src={vm.patient.photoDataUri}
              alt={`Portrait of ${vm.patient.name}`}
            />
          )}
          <div className="generic-pat-info">
            <strong>{vm.patient.name}</strong>
            {hasPatMeta && (
              <div className="rec-ident">
                {vm.patient.dob && (
                  <span>
                    <b>DOB:</b> {vm.patient.dob}
                  </span>
                )}
                {vm.patient.gender && (
                  <span>
                    <b>Sex:</b> {vm.patient.gender}
                  </span>
                )}
                {vm.patient.id && (
                  <span>
                    <b>ID:</b> <code>{vm.patient.id}</code>
                  </span>
                )}
              </div>
            )}
          </div>
        </div>
      )}

      {ctx.codecName && (
        <div className="notice">
          <p>
            Decoded locally using the <code>{ctx.codecName}</code> codec. Showing all FHIR
            resources below.
          </p>
        </div>
      )}

      <div className="kpi-strip" id="summary">
        <div className="kpi-tile">
          <span className="k">FHIR resources</span>
          <span className="v">{fmtInt(vm.total)}</span>
          <span className="d">
            {vm.groups.length} resource {vm.groups.length === 1 ? "type" : "types"}
          </span>
        </div>
        <div className="kpi-tile">
          <span className="k">Bundle size</span>
          <span className="v">{fmtInt(ctx.bundleBytes)} B</span>
          <span className="d">{vm.bundleType} Bundle</span>
        </div>
        <QrCardKpiTile
          cardBytes={ctx.cardBytes}
          bundleBytes={ctx.bundleBytes}
          qrVersion={ctx.qrVersion}
        />
        {vm.timestamp && (
          <div className="kpi-tile">
            <span className="k">Timestamp</span>
            <span className="v" style={{ fontSize: "var(--fs-md)" }}>
              {vm.timestampDate}
            </span>
            <span className="d">{vm.timestampDateTime}</span>
          </div>
        )}
      </div>

      {vm.total > 0 && (
        <div style={{ margin: "var(--space-3) 0 var(--space-4)" }}>
          <div
            style={{
              display: "flex",
              height: "10px",
              borderRadius: "4px",
              overflow: "hidden",
              background: "var(--border-subtle)",
            }}
            role="img"
            aria-label={vm.mixAriaLabel}
          >
            {vm.groups.map((g) => (
              <span
                key={g.resourceType}
                style={{ width: `${g.pct.toFixed(2)}%`, background: g.color }}
                title={`${g.resourceType}: ${g.count}`}
              />
            ))}
          </div>
          <div
            style={{
              display: "flex",
              flexWrap: "wrap",
              gap: "var(--space-2) var(--space-4)",
              marginTop: "var(--space-2)",
            }}
          >
            {vm.groups.map((g) => (
              <span
                key={g.resourceType}
                style={{
                  display: "inline-flex",
                  alignItems: "center",
                  gap: "6px",
                  fontSize: "var(--fs-xs)",
                  color: "var(--fg-2)",
                }}
              >
                <i
                  style={{
                    display: "inline-block",
                    width: "10px",
                    height: "10px",
                    borderRadius: "2px",
                    background: g.color,
                  }}
                />
                <b>{g.resourceType}</b> {fmtInt(g.count)}
              </span>
            ))}
          </div>
        </div>
      )}

      {vm.groups.length === 0 ? (
        <section>
          <p className="prose">This Bundle contains no entries.</p>
        </section>
      ) : (
        vm.groups.map((g) => (
          <section key={g.resourceType} id={g.anchorId}>
            <h2>
              {g.resourceType} ({fmtInt(g.count)})
            </h2>
            <div className="tablewrap stacks">
              <table>
                <thead>
                  <tr>
                    <th>ID</th>
                    <th>Code / summary</th>
                    <th>Date</th>
                    <th>Value / status</th>
                  </tr>
                </thead>
                <tbody>
                  {g.rows.map((row, rIdx) => (
                    <tr key={`${row.id}-${rIdx}`}>
                      <th scope="row">
                        <code>{row.id}</code>
                      </th>
                      <td data-label="Summary">
                        {row.summary}
                        {row.derived && (
                          <>
                            {" "}
                            <span className="pill pill-derived">derived</span>
                          </>
                        )}
                        {row.notes.length > 0 && (
                          <div className="note" style={{ marginTop: "2px" }}>
                            {row.notes.join(" · ")}
                          </div>
                        )}
                      </td>
                      <td data-label="Date" className="mono">
                        {row.date}
                      </td>
                      <td data-label="Value / status">{row.value}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>
        ))
      )}
    </>
  );
}

export const fhirGenericCard: ReactCardPlugin = {
  id: "fhir-generic",
  label: "Universal FHIR Inspector",
  canRender: scoreFhirGeneric,
  isGeneric: true,
  hasDayPanel: false,
  downloadName: (ctx) => `${slugifyId(ctx.codecName ?? "fhir-bundle", "fhir-bundle")}.fhir.json`,
  shareCaption: (ctx) => {
    const safeName = slugifyId(ctx.codecName ?? "fhir-bundle", "fhir-bundle");
    return {
      caption: `SMART Health Cards Lab record (${ctx.codecName ?? "FHIR"})`,
      filename: `${safeName}-qr.png`,
    };
  },
  Component: FhirGenericCard,
};
