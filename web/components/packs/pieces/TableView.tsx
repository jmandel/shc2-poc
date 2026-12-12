/**
 * A table piece: lookup tables (key → row) and the rules that let a card send a row's key in place of
 * a whole coded value that matches the row.
 */
import { useState } from "react";
import type { TablePiece } from "../../../core/packs/piece-decode.ts";
import { FilterBox, PieceSection, compact, num } from "./common.tsx";

function LookupTable({ name, rows }: { name: string; rows: Record<string, unknown> }) {
  const [filter, setFilter] = useState("");
  const keys = Object.keys(rows);
  const objectRows = keys.every((k) => rows[k] && typeof rows[k] === "object" && !Array.isArray(rows[k]));
  const columns = objectRows ? [...new Set(keys.flatMap((k) => Object.keys(rows[k] as object)))] : [];
  const q = filter.trim().toLowerCase();
  const shown = q ? keys.filter((k) => k.toLowerCase().includes(q) || compact(rows[k], 10_000).toLowerCase().includes(q)) : keys;
  return (
    <div className="pv-system">
      <p className="pv-system-head">
        <code>{name}</code> <span className="pi-muted">· {num.format(keys.length)} rows</span>
      </p>
      {keys.length > 12 && <FilterBox value={filter} onChange={setFilter} placeholder="Filter rows" label={`Filter ${name}`} />}
      <div className="pi-tablewrap" tabIndex={0} role="region" aria-label={`Table ${name}`}>
        <table className="pi-table">
          <thead>
            <tr>
              <th>Key</th>
              {objectRows ? columns.map((c) => <th key={c}>{c}</th>) : <th>Value</th>}
            </tr>
          </thead>
          <tbody>
            {shown.map((k) => (
              <tr key={k}>
                <th scope="row">
                  <code className="pi-id">{k}</code>
                </th>
                {objectRows ? (
                  columns.map((c) => <td key={c}>{(rows[k] as Record<string, unknown>)[c] === undefined ? "" : compact((rows[k] as Record<string, unknown>)[c])}</td>)
                ) : (
                  <td>{compact(rows[k])}</td>
                )}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

export function TableView({ piece }: { piece: TablePiece }) {
  const { tables = {}, table_rules = [] } = piece.obj;
  const names = Object.keys(tables);
  return (
    <>
      {names.length > 0 && (
        <PieceSection
          title="Lookup tables"
          count={names.length}
          note="Rows the decoder can fill in from a short key, so a card carries the key instead of the whole value."
        >
          {names.map((n) => (
            <LookupTable key={n} name={n} rows={tables[n]!} />
          ))}
        </PieceSection>
      )}
      {table_rules.length > 0 && (
        <PieceSection
          title="Rules"
          count={table_rules.length}
          note="Where the tables apply: a value of the target type that matches a row's template is sent as that row's key."
        >
          <div className="pi-tablewrap" tabIndex={0} role="region" aria-label="Table rules">
            <table className="pi-table">
              <thead>
                <tr>
                  <th>Rule</th>
                  <th>Applies to</th>
                  <th>Table</th>
                  <th>Template</th>
                </tr>
              </thead>
              <tbody>
                {table_rules.map((r) => (
                  <tr key={r.id}>
                    <th scope="row">
                      <code className="pi-id">{r.id}</code>
                    </th>
                    <td>{r.target_type}</td>
                    <td>
                      <code>{r.table}</code>
                      <span className="pi-sub">{num.format(r.key_order?.length ?? 0)} keys in order</span>
                    </td>
                    <td>
                      <code className="pv-json">{compact(r.template, 400)}</code>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </PieceSection>
      )}
    </>
  );
}
