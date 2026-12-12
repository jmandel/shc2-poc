/**
 * A prior piece (SPEC §3.4): what this kind of record usually holds. A prior sets the coder's starting
 * state, so encoder and decoder must use the same one; given that, it only changes how many bits a
 * card spends: an expected value is cheap, a surprising one still fits.
 */
import { useState } from "react";
import type { PriorPiece } from "../../../core/packs/piece-decode.ts";
import { FilterBox, PieceSection, ShareBar, compact } from "./common.tsx";
import { PRIOR_TEXT } from "./spec-text.ts";

function PresenceSection({ presence }: { presence: Record<string, number> }) {
  const [filter, setFilter] = useState("");
  const keys = Object.keys(presence).sort();
  const q = filter.trim().toLowerCase();
  const shown = q ? keys.filter((k) => k.toLowerCase().includes(q)) : keys;
  return (
    <PieceSection title={PRIOR_TEXT.presence.title} count={keys.length} note={PRIOR_TEXT.presence.note}>
      {keys.length > 12 && <FilterBox value={filter} onChange={setFilter} placeholder="Filter, e.g. Observation" label="Filter fields" />}
      <div className="pi-tablewrap pv-scroll" tabIndex={0} role="region" aria-label={PRIOR_TEXT.presence.title}>
        <table className="pi-table">
          <tbody>
            {shown.map((k) => {
              const { field, scope } = PRIOR_TEXT.presence.key(k);
              return (
                <tr key={k}>
                  <th scope="row">
                    <code className="pi-id">{field}</code>
                    {scope && <span className="pi-sub">{scope}</span>}
                  </th>
                  <td className="pv-bar-cell">
                    <ShareBar value={PRIOR_TEXT.presence.share(presence[k]!)} label={PRIOR_TEXT.presence.label(presence[k]!)} />
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </PieceSection>
  );
}

function EnumSection({ weights }: { weights: Record<string, Record<string, number>> }) {
  const paths = Object.keys(weights).sort();
  return (
    <PieceSection title={PRIOR_TEXT.enums.title} count={paths.length} note={PRIOR_TEXT.enums.note}>
      <div className="pv-enum-grid">
        {paths.map((p) => {
          const vals = Object.entries(weights[p]!).sort((a, b) => b[1] - a[1]);
          const total = vals.reduce((a, [, w]) => a + w, 0) || 1;
          return (
            <div key={p} className="pv-enum">
              <p className="pv-system-head">
                <code>{p}</code>
              </p>
              <table className="pi-table">
                <tbody>
                  {vals.map(([v, w]) => (
                    <tr key={v}>
                      <th scope="row">
                        <code className="pi-id">{v}</code>
                      </th>
                      <td className="pv-bar-cell">
                        <ShareBar value={w / total} />
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          );
        })}
      </div>
    </PieceSection>
  );
}

export function PriorView({ piece }: { piece: PriorPiece }) {
  const o = piece.obj;
  const cal = o.calendar_grid as (Record<string, unknown> & { cohort_priors?: Record<string, Record<string, unknown>> }) | undefined;
  return (
    <>
      {o.enum_weights && Object.keys(o.enum_weights).length > 0 && <EnumSection weights={o.enum_weights} />}
      {o.presence_p0 && Object.keys(o.presence_p0).length > 0 && <PresenceSection presence={o.presence_p0} />}
      {cal && (
        <PieceSection title={PRIOR_TEXT.calendar.title} note={PRIOR_TEXT.calendar.note}>
          <p className="pv-note">
            {Object.entries(cal)
              .filter(([k]) => k !== "cohort_priors")
              .map(([k, v]) => `${PRIOR_TEXT.calendar.setting(k)}: ${compact(v)}`)
              .join(" · ")}
          </p>
          {cal.cohort_priors && (
            <div className="pi-tablewrap" tabIndex={0} role="region" aria-label="Series">
              <table className="pi-table">
                <thead>
                  <tr>
                    <th>Series</th>
                    <th>Settings</th>
                  </tr>
                </thead>
                <tbody>
                  {Object.entries(cal.cohort_priors).map(([k, v]) => (
                    <tr key={k}>
                      <th scope="row">
                        <code className="pi-id">{k}</code>
                      </th>
                      <td>
                        {Object.entries(v)
                          .filter(([sk]) => sk !== "kt_init")
                          .map(([sk, sv]) => `${PRIOR_TEXT.calendar.setting(sk)}: ${compact(sv)}`)
                          .join(" · ")}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </PieceSection>
      )}
      {o.series_predictors && o.series_predictors.length > 0 && (
        <PieceSection title={PRIOR_TEXT.series.title} count={o.series_predictors.length} note={PRIOR_TEXT.series.note}>
          <ul className="pv-list">
            {o.series_predictors.map((sp) => (
              <li key={sp.name}>
                <code>{sp.name}</code> = {PRIOR_TEXT.series.formula(sp)}
              </li>
            ))}
          </ul>
        </PieceSection>
      )}
      {o.neighbor_predictors && o.neighbor_predictors.length > 0 && (
        <PieceSection title={PRIOR_TEXT.neighbors.title} count={o.neighbor_predictors.length} note={PRIOR_TEXT.neighbors.note}>
          <ul className="pv-list">
            {o.neighbor_predictors.map((n) => (
              <li key={n.id}>
                <code>{n.id}</code> <span className="pi-muted">{compact(n, 300)}</span>
              </li>
            ))}
          </ul>
        </PieceSection>
      )}
      {o.text_dict_chunks && o.text_dict_chunks.length > 0 && (
        <PieceSection
          title={PRIOR_TEXT.phrases.title}
          count={o.text_dict_chunks.join("\n").split("\n").filter(Boolean).length}
          note={PRIOR_TEXT.phrases.note}
        >
          <pre className="pv-phrases">{o.text_dict_chunks.join("\n").trim()}</pre>
        </PieceSection>
      )}
    </>
  );
}
