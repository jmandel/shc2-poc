/**
 * A vocabulary piece: each code system's codes in their fixed order (a code travels on a card as its
 * position in this list), with paging and search by code or display, plus the piece's URI lists and
 * Tier-0 code weights.
 */
import { useMemo, useState } from "react";
import type { VocabConcept, VocabPiece, VocabSystemReader } from "../../../core/packs/piece-decode.ts";
import { FilterBox, Pager, PieceSection, ShareBar, num } from "./common.tsx";

const PAGE = 50;
const SEARCH_LIMIT = 100;

/** Rows for one system: a page of the list, or the first matches for a search (code prefix first). */
function useRows(sys: VocabSystemReader, query: string, offset: number) {
  return useMemo(() => {
    const q = query.trim();
    if (!q) return { rows: sys.page(offset, PAGE), total: sys.size, searching: false };
    const byCode = sys.searchCode(q, SEARCH_LIMIT);
    const byDisplay = sys.searchDisplay(q, SEARCH_LIMIT);
    const seen = new Set(byCode.rows.map((r) => r.ordinal));
    const rows = [...byCode.rows, ...byDisplay.rows.filter((r) => !seen.has(r.ordinal))].slice(0, SEARCH_LIMIT);
    return { rows, total: byCode.total + byDisplay.total, searching: true, byCode: byCode.total, byDisplay: byDisplay.total };
  }, [sys, query, offset]);
}

function ConceptRows({ rows }: { rows: VocabConcept[] }) {
  return (
    <div className="pi-tablewrap" tabIndex={0} role="region" aria-label="Codes">
      <table className="pi-table pv-codes">
        <thead>
          <tr>
            <th className="num">Position</th>
            <th>Code</th>
            <th>Display</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.ordinal}>
              <td className="num pi-muted">{num.format(r.ordinal)}</td>
              <th scope="row">
                <code className="pi-id">{r.code}</code>
              </th>
              <td>
                {r.display}
                {r.fsn && r.fsn !== r.display && <span className="pi-sub">{r.fsn}</span>}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function SystemBrowser({ sys }: { sys: VocabSystemReader }) {
  const [query, setQuery] = useState("");
  const [offset, setOffset] = useState(0);
  const res = useRows(sys, query, offset);
  return (
    <div className="pv-system">
      <p className="pv-system-head">
        <code>{sys.uri}</code>
        <span className="pi-muted">
          {" "}
          · {num.format(sys.size)} codes
          {sys.edition && <> · {sys.edition}</>}
          {sys.releaseVersion && <> · release {sys.releaseVersion}</>}
        </span>
      </p>
      <FilterBox
        value={query}
        onChange={(v) => {
          setQuery(v);
          setOffset(0);
        }}
        placeholder="Search by code or display"
        label={`Search ${sys.uri}`}
      />
      {res.searching && (
        <p className="pv-note">
          {res.total === 0
            ? "No codes match."
            : `${num.format(res.byCode ?? 0)} ${res.byCode === 1 ? "code starts" : "codes start"} with it and ${num.format(
                res.byDisplay ?? 0,
              )} ${res.byDisplay === 1 ? "display contains" : "displays contain"} it${
                res.total > SEARCH_LIMIT ? `; the first ${SEARCH_LIMIT} are shown` : ""
              }.`}
        </p>
      )}
      {res.rows.length > 0 && <ConceptRows rows={res.rows} />}
      {!res.searching && <Pager offset={offset} limit={PAGE} total={res.total} onChange={setOffset} />}
    </div>
  );
}

export function VocabView({ piece }: { piece: VocabPiece }) {
  const systems = piece.systems.filter((s) => s.declaredCount > 0);
  const [selected, setSelected] = useState(0);
  const sys = systems[Math.min(selected, systems.length - 1)];
  const { exact_uris = [], url_prefixes = [], hot_weights = {} } = piece.obj;
  const hotSystems = Object.entries(hot_weights);

  return (
    <>
      {systems.length > 0 && (
        <PieceSection
          title="Codes"
          count={systems.reduce((a, s) => a + s.declaredCount, 0)}
          note="Sorted by code. A card names a code by its position in this list, so the position, not the code text, is what travels."
        >
          {systems.length > 1 && (
            <div className="pi-picker-items pv-tabs" role="group" aria-label="Code systems">
              {systems.map((s, i) => (
                <button
                  key={`${i}-${s.uri}`}
                  type="button"
                  className={`pi-chip${i === selected ? " is-active" : ""}`}
                  aria-pressed={i === selected}
                  onClick={() => setSelected(i)}
                >
                  {s.uri.replace(/^https?:\/\//, "")} <span className="pi-muted">{num.format(s.declaredCount)}</span>
                </button>
              ))}
            </div>
          )}
          {sys && <SystemBrowser key={`${selected}-${sys.uri}`} sys={sys} />}
        </PieceSection>
      )}

      {hotSystems.length > 0 && (
        <PieceSection
          title="Most likely codes"
          note="Codes given a head start: the higher the weight, the fewer bits the code costs on a card."
        >
          {hotSystems.map(([uri, weights]) => {
            const entries = Object.entries(weights).sort((a, b) => b[1] - a[1]);
            const total = entries.reduce((a, [, w]) => a + w, 0) || 1;
            const reader = piece.systems.find((s) => s.uri === uri);
            return (
              <div key={uri} className="pv-system">
                <p className="pv-system-head">
                  <code>{uri}</code> <span className="pi-muted">· {num.format(entries.length)} codes</span>
                </p>
                <div className="pi-tablewrap" tabIndex={0} role="region" aria-label={`Weights for ${uri}`}>
                  <table className="pi-table">
                    <tbody>
                      {entries.slice(0, 40).map(([code, w]) => (
                        <tr key={code}>
                          <th scope="row">
                            <code className="pi-id">{code}</code>
                            {reader?.lookup(code) && <span className="pi-sub">{reader.lookup(code)!.display}</span>}
                          </th>
                          <td className="pv-bar-cell">
                            <ShareBar value={w / total} />
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            );
          })}
        </PieceSection>
      )}

      {(exact_uris.length > 0 || url_prefixes.length > 0) && (
        <PieceSection
          title="URIs"
          count={exact_uris.length + url_prefixes.length}
          note="Whole URIs (and URI beginnings) a card can name by number instead of spelling out."
        >
          <ul className="pv-list">
            {exact_uris.map((u) => (
              <li key={`e${u}`}>
                <code>{u}</code>
              </li>
            ))}
            {url_prefixes.map((u) => (
              <li key={`p${u}`}>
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
