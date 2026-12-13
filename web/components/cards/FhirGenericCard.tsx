/**
 * web/components/cards/FhirGenericCard.tsx — Universal FHIR Inspector card: the fallback view
 * for any FHIR Bundle (and an optional escape hatch from specialised cards).
 */
import { displayProjection } from "../../core/viewer/display-projection.ts";
import { slugifyId } from "../../core/viewer/fhir-helpers.ts";
import { extractFhirGenericViewModel, scoreFhirGeneric } from "../../core/viewer/view-models/fhir-generic.ts";
import { Inspector } from "../fhir-inspect/Inspector.tsx";
import { QrCardKpiTile, RecordHeader, useInRecordViewer } from "./CardPrimitives.tsx";
import type { ReactCardPlugin, ReactCardProps } from "./registry.ts";

function FhirGenericCard({ ctx, recActions, afterHeader }: ReactCardProps) {
  const hosted = useInRecordViewer();
  const vm = extractFhirGenericViewModel(ctx.bundle);
  const { issue } = displayProjection(ctx.bundle);
  const p = issue ? null : vm.patient;
  const tags = ["FHIR Inspector", vm.model.outline?.title || vm.bundleType + " Bundle"];
  const transport = [
    ctx.codecName && `${ctx.codecName}${ctx.codecId != null ? ` (id ${ctx.codecId})` : ""}`,
    ctx.qrVersion != null && `QR Version ${ctx.qrVersion}-L`,
  ]
    .filter(Boolean)
    .join(" · ");
  const identity = p && (
    <div className="generic-pat-banner">
      {p.photoDataUri && <img className="pat-photo" src={p.photoDataUri} alt={`Portrait of ${p.name}`} />}
      <div className="rec-ident">
        {p.dob && (
          <span>
            <b>Born</b> {p.dob}
          </span>
        )}
        {p.gender && (
          <span>
            <b>Gender</b> {p.gender}
          </span>
        )}
        {p.id && (
          <span>
            <b>ID</b> <code>{p.id}</code>
          </span>
        )}
      </div>
    </div>
  );

  return (
    <>
      {!hosted && <RecordHeader
        tags={tags}
        title={p?.name || "FHIR Bundle"}
        subtitle={identity}
        meta={vm.timestampDateTime ? "Bundle timestamp · " + vm.timestampDateTime : ctx.label}
        recActions={recActions}
      />}
      {afterHeader}
      {hosted && vm.timestampDateTime && <p className="note">Bundle timestamp · {vm.timestampDateTime}</p>}
      {issue && (
        <div role="alert" className="notice">
          <strong>Review the source entries.</strong> {issue} A combined patient summary could be misleading.
        </div>
      )}
      {ctx.linkedKpi && (
        <div className="kpi-strip">
          <QrCardKpiTile bundleBytes={ctx.bundleBytes} qrVersion={ctx.qrVersion} linkedKpi={ctx.linkedKpi} />
        </div>
      )}
      <Inspector model={vm.model} text={ctx.text} transport={transport} />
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
