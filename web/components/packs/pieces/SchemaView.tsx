/**
 * The FHIR schema piece: every resource and data type with its elements in their fixed order, which
 * value set constrains a coded element, and the URL beginnings the text coder starts from. A card
 * never spells out a field name; it says which element of the type comes next.
 */
import { useMemo, useState } from "react";
import type { SchemaPiece, SchemaTypeDef } from "../../../core/packs/piece-decode.ts";
import { FilterBox, PieceSection, num } from "./common.tsx";

const KIND_LABEL: Record<number, string> = { 1: "Resources", 2: "Data types", 3: "Backbone elements" };
const FLAG = { array: 0x01, choice: 0x02, hasVs: 0x04, boilerplate: 0x08 } as const;

function TypeRow({ t, valuesets }: { t: SchemaTypeDef; valuesets: { codes: string[] }[] }) {
  const [open, setOpen] = useState(false);
  return (
    <details className="pv-type" onToggle={(e) => setOpen((e.target as HTMLDetailsElement).open)}>
      <summary>
        <code>{t.name}</code> <span className="pi-muted">· {num.format(t.elements.length)} elements</span>
      </summary>
      {open && (
        <div className="pi-tablewrap" tabIndex={0} role="region" aria-label={`${t.name} elements`}>
          <table className="pi-table">
            <thead>
              <tr>
                <th className="num">#</th>
                <th>Element</th>
                <th>Type</th>
                <th>Notes</th>
              </tr>
            </thead>
            <tbody>
              {t.elements.map((el, i) => {
                const vs = el.vs_idx != null ? valuesets[el.vs_idx] : undefined;
                const notes = [
                  el.flags & FLAG.array ? "repeats" : "",
                  el.flags & FLAG.choice ? "one of several types" : "",
                  el.flags & FLAG.boilerplate ? "standard element" : "",
                ].filter(Boolean);
                return (
                  <tr key={el.name} className={el.flags & FLAG.boilerplate ? "pv-dim" : undefined}>
                    <td className="num pi-muted">{i}</td>
                    <th scope="row">
                      <code className="pi-id">
                        {el.name}
                        {el.flags & FLAG.choice ? "[x]" : ""}
                      </code>
                    </th>
                    <td>{el.types.join(" | ")}</td>
                    <td>
                      {notes.join(" · ")}
                      {vs && (
                        <span className="pi-sub">
                          codes: {vs.codes.slice(0, 8).join(", ")}
                          {vs.codes.length > 8 && ` … ${num.format(vs.codes.length - 8)} more`}
                        </span>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </details>
  );
}

export function SchemaView({ piece }: { piece: SchemaPiece }) {
  const { types = [], valuesets = [], primitives = [], url_prefixes = [], fhir_version } = piece.obj;
  const [filter, setFilter] = useState("");
  const groups = useMemo(() => {
    const q = filter.trim().toLowerCase();
    const shown = q ? types.filter((t) => t.name.toLowerCase().includes(q)) : types;
    return [1, 2, 3].map((k) => ({ kind: k, types: shown.filter((t) => t.kind === k) })).filter((g) => g.types.length);
  }, [types, filter]);

  return (
    <>
      <PieceSection
        title="Types"
        count={types.length}
        note={
          <>
            FHIR {fhir_version ?? "R4"}: {num.format(types.filter((t) => t.kind === 1).length)} resources,{" "}
            {num.format(types.filter((t) => t.kind === 2).length)} data types and{" "}
            {num.format(types.filter((t) => t.kind === 3).length)} backbone elements, {num.format(valuesets.length)} value
            sets and {num.format(primitives.length)} primitive types. Elements are listed in the order a card codes them;
            the standard elements every type shares (id, meta, text, extension…) come last.
          </>
        }
      >
        <FilterBox value={filter} onChange={setFilter} placeholder="Filter types, e.g. Observation" label="Filter types" />
        {groups.map((g) => (
          // Resources open; data types and backbone elements open on request (or while filtering).
          <details key={`${g.kind}-${filter ? "f" : ""}`} className="pv-group" open={g.kind === 1 || Boolean(filter.trim())}>
            <summary>
              {KIND_LABEL[g.kind]} <span className="pi-muted">· {num.format(g.types.length)}</span>
            </summary>
            <div className="pv-type-list">
              {g.types.map((t) => (
                <TypeRow key={t.name} t={t} valuesets={valuesets} />
              ))}
            </div>
          </details>
        ))}
      </PieceSection>
      {url_prefixes.length > 0 && (
        <PieceSection title="URL beginnings" count={url_prefixes.length} note="Common URL starts the text coder knows before it reads a card.">
          <ul className="pv-list">
            {url_prefixes.map((u) => (
              <li key={u}>
                <code>{u}</code>
                <span className="pi-muted">…</span>
              </li>
            ))}
          </ul>
        </PieceSection>
      )}
    </>
  );
}
