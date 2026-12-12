import type { SourceGroup } from "../../core/viewer/display-projection.ts";

function ranges(indices: number[]) {
  const labels: string[] = [];
  for (let i = 0; i < indices.length; i++) {
    const start = indices[i]!;
    while (indices[i + 1] === indices[i]! + 1) i++;
    labels.push(indices[i] === start ? String(start) : start + "–" + indices[i]);
  }
  return labels.join(", ");
}

export function SourceEntries({ groups }: { groups: SourceGroup[] }) {
  return (
    <details className="quiet-disclosure">
      <summary>Source entries in this Bundle</summary>
      <p className="note">
        Indices start at zero. This summary selects fields for display. Open the Universal FHIR Inspector for
        all entries, fields and extensions.
      </p>
      <ul>
        {groups.map(({ type, indices, derived }) => (
          <li key={type}>
            <strong>{type}</strong> · {indices.length} · <code>{ranges(indices)}</code>
            {derived > 0 && <> · {derived} marked as derived</>}
          </li>
        ))}
      </ul>
    </details>
  );
}
