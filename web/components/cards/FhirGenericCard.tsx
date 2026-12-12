/**
 * web/components/cards/FhirGenericCard.tsx — Universal FHIR Inspector card: the fallback view
 * for any FHIR Bundle (and an optional escape hatch from specialised cards).
 */
import { displayProjection } from "../../core/viewer/display-projection.ts";
import { fmtInt, slugifyId } from "../../core/viewer/fhir-helpers.ts";
import { extractFhirGenericViewModel, scoreFhirGeneric } from "../../core/viewer/view-models/fhir-generic.ts";
import { Inspector } from "../fhir-inspect/Inspector.tsx";
import { QrCardKpiTile, RecordHeader } from "./CardPrimitives.tsx";
import type { ReactCardPlugin, ReactCardProps } from "./registry.ts";

function FhirGenericCard({ ctx, recActions, afterHeader }: ReactCardProps) {
  const vm = extractFhirGenericViewModel(ctx.bundle);
  const heading = ctx.codecName ? `FHIR record (${ctx.codecName})` : "FHIR Bundle";
  const tags = ctx.codecName
    ? [`${ctx.codecName}${ctx.codecId != null ? ` (id ${ctx.codecId})` : ""}`, "Universal FHIR view"]
    : ["Universal FHIR view"];
  const { issue } = displayProjection(ctx.bundle);
  const p = issue ? null : vm.patient;

  return (
    <>
      <RecordHeader tags={tags} title={heading} meta={ctx.label} recActions={recActions} />
      {afterHeader}
      {issue && (
        <div role="alert" className="notice">
          <strong>Review the source entries.</strong> {issue} A combined patient summary could be misleading.
        </div>
      )}

      {p && (
        <div className="generic-pat-banner">
          {p.photoDataUri && <img className="pat-photo" src={p.photoDataUri} alt={`Portrait of ${p.name}`} />}
          <div className="generic-pat-info">
            <strong>{p.name}</strong>
            {(p.dob || p.gender || p.id) && (
              <div className="rec-ident">
                {p.dob && (
                  <span>
                    <b>DOB:</b> {p.dob}
                  </span>
                )}
                {p.gender && (
                  <span>
                    <b>Sex:</b> {p.gender}
                  </span>
                )}
                {p.id && (
                  <span>
                    <b>ID:</b> <code>{p.id}</code>
                  </span>
                )}
              </div>
            )}
          </div>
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
          linkedKpi={ctx.linkedKpi}
        />
        {vm.timestamp && (
          <div className="kpi-tile">
            <span className="k">Timestamp</span>
            <span className="v fi-kpi-date">{vm.timestampDate}</span>
            <span className="d">{vm.timestampDateTime}</span>
          </div>
        )}
      </div>

      <Inspector model={vm.model} />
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
