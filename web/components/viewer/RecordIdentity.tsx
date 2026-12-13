import { useMemo, type ReactNode } from "react";
import { displayProjection } from "../../core/viewer/display-projection.ts";
import { extractPatientPhotoDataUri, formatPersonName } from "../../core/viewer/fhir-helpers.ts";

function readIdentity(bundle: unknown) {
  const { patient, issue } = displayProjection(bundle);
  if (issue || !patient) return null;
  const text = (value: unknown) => (typeof value === "string" ? value.trim() : "");
  const id = Array.isArray(patient.identifier)
    ? patient.identifier.find((i: any) => text(i?.value) && i?.use !== "old")
    : undefined;
  return {
    name: formatPersonName(patient, "Patient"),
    birth: text(patient.birthDate),
    gender: text(patient.gender),
    identifier: text(id?.value),
    photo: extractPatientPhotoDataUri(patient),
  };
}

// The selected view never determines the identity, source or actions of the record.
export function RecordIdentity({
  bundle,
  title,
  actions,
  checks,
  linked,
}: {
  bundle: unknown;
  title?: string;
  actions: ReactNode;
  checks: { trigger?: ReactNode; panel?: ReactNode };
  linked: boolean;
}) {
  const person = useMemo(() => readIdentity(bundle), [bundle]);
  const label = title || "FHIR record";
  return (
    <header className="top record-identity">
      <div className="rec-head-main identity-main">
        {person?.photo && <img src={person.photo} alt="" />}
        <div>
          <div className="identity-heading">
            <p className="identity-kind">
              {linked ? "Linked record · " : ""}
              {label}
            </p>
            {checks.trigger}
          </div>
          <h1 tabIndex={-1}>{person?.name ?? "Record overview"}</h1>
          {person && (
            <dl>
              {person.birth && (
                <div>
                  <dt>Born</dt>
                  <dd>{person.birth}</dd>
                </div>
              )}
              {person.gender && (
                <div>
                  <dt>Gender</dt>
                  <dd>{person.gender}</dd>
                </div>
              )}
              {person.identifier && (
                <div>
                  <dt>Patient ID</dt>
                  <dd>{person.identifier}</dd>
                </div>
              )}
            </dl>
          )}
        </div>
      </div>
      <div className="rec-actions">{actions}</div>
      {checks.panel}
    </header>
  );
}
