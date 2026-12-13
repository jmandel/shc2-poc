/**
 * web/components/fhir-inspect/Inspector.tsx — The Universal FHIR Inspector body: filter bar,
 * document outline, clinical-category sections, resourceType groups, high-volume code groups
 * with stats, paged rows, and in-page reference navigation.
 *
 * All data shaping comes from web/core/viewer/fhir-inspect (pure TS). This file only holds UI
 * state (expanded rows, open groups, page limits, filter) — it never touches location.hash,
 * which the viewer uses for its payload.
 */
import { useCallback, useEffect, useMemo, useState } from "react";
import { parseLex, type Lex } from "../../../tools/rigidity/json-lex.ts";
import { fmtInt } from "../../core/viewer/fhir-helpers.ts";
import { detailFor, searchText, type InspectorModel } from "../../core/viewer/fhir-inspect/index.ts";
import type { CodeGroupVM, OutlineNodeVM, TypeGroupVM } from "../../core/viewer/fhir-inspect/grouping.ts";
import { NavContext, RefPill } from "./FactViews.tsx";
import { ResourceRow } from "./ResourceCard.tsx";

/** UI paging policy (rows rendered per "Show more" step) — not a data limit. */
export const PAGE_SIZE = 200;
/** Bundles this small open every card by default so the facts are visible immediately. */
export const AUTO_EXPAND_MAX = 6;

interface Loc {
  groupId: string;
  typeId: string;
  codeGroupId: string | null;
}

const typeGroupId = (t: TypeGroupVM) => `t:${t.resourceType}`;
const codeGroupId = (t: TypeGroupVM, c: CodeGroupVM) => `c:${t.resourceType}:${c.key}`;

// Parse once on demand. Keep the decimal tokens from the issuer when inspecting or copying JSON.
export function sourceFor(text: string) {
  let entries: Lex[] | undefined;
  return (position: number) => {
    if (!entries) {
      if (!text) return;
      let root: Lex;
      try {
        root = parseLex(text);
      } catch {
        // Pasted source can be unavailable. Fall back to the parsed resource.
        entries = [];
        return;
      }
      const bundle = root.k === "obj" && root.v.has("bundle") ? root.v.get("bundle") : root;
      const list = bundle?.k === "obj" ? bundle.v.get("entry") : undefined;
      entries = list?.k === "arr" ? list.v : [];
    }
    const entry = entries[position];
    return entry?.k === "obj" ? entry.v.get("resource") : undefined;
  };
}

export function Inspector({
  model,
  text = "",
  transport,
}: {
  model: InspectorModel;
  text?: string;
  transport?: string;
}) {
  const getSource = useMemo(() => sourceFor(text), [text]);
  const allTypes = useMemo(() => model.sections.flatMap((s) => s.types), [model]);

  const locations = useMemo(() => {
    const m = new Map<string, Loc>();
    for (const t of allTypes) {
      if (t.codeGroups) {
        for (const c of t.codeGroups) {
          const id = codeGroupId(t, c);
          // Singleton groups render their one row directly (no disclosure to open).
          for (const k of c.keys)
            m.set(k, { groupId: id, typeId: typeGroupId(t), codeGroupId: c.count > 1 ? id : null });
        }
      } else {
        for (const k of t.keys)
          m.set(k, { groupId: typeGroupId(t), typeId: typeGroupId(t), codeGroupId: null });
      }
    }
    return m;
  }, [allTypes]);

  const [expanded, setExpanded] = useState<Set<string>>(
    () => new Set(model.total <= AUTO_EXPAND_MAX ? model.summaries.map((s) => s.key) : []),
  );
  const [openGroups, setOpenGroups] = useState<Map<string, boolean>>(() => new Map());
  const [limits, setLimits] = useState<Record<string, number>>({});
  const [query, setQuery] = useState("");
  const [activeTypes, setActiveTypes] = useState<Set<string>>(() => new Set());
  const [target, setTarget] = useState<{ key: string; n: number } | null>(null);

  const textIndex = useMemo(() => new Map<string, string>(), [model]);
  const q = query.trim().toLowerCase();
  const matches = useCallback(
    (key: string, q2 = q, types = activeTypes): boolean => {
      const s = model.byKey.get(key);
      if (!s) return false;
      if (types.size && !types.has(s.resourceType)) return false;
      if (!q2) return true;
      if (!textIndex.has(key)) {
        const entry = model.index.get(key)!;
        const coding = entry.resource?.code?.coding;
        const codes = Array.isArray(coding) ? coding.map((c) => c?.code).join(" ") : "";
        const text = [searchText(s), s.group?.key, s.fullUrl, s.date?.iso, codes, `entry[${entry.position}]`];
        textIndex.set(key, text.join(" ").toLowerCase());
      }
      return q2.split(/\s+/).every((w) => textIndex.get(key)!.includes(w));
    },
    [model, q, activeTypes, textIndex],
  );
  const [typesVisible, setTypesVisible] = useState(false);
  const filtering = q !== "" || activeTypes.size > 0;

  const toggle = useCallback((key: string) => {
    setExpanded((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  }, []);

  const navigate = useCallback(
    (key: string) => {
      const loc = locations.get(key);
      if (!loc) return;
      let q2 = q;
      let types = activeTypes;
      if (!matches(key)) {
        q2 = "";
        types = new Set();
        setQuery("");
        setActiveTypes(types);
      }
      const keysOfGroup = (() => {
        const t = allTypes.find((x) => typeGroupId(x) === loc.typeId)!;
        if (t.codeGroups) return t.codeGroups.find((c) => codeGroupId(t, c) === loc.groupId)!.keys;
        return t.keys;
      })();
      const visible = keysOfGroup.filter((k) => matches(k, q2, types));
      const idx = visible.indexOf(key);
      setLimits((prev) => {
        const need = Math.ceil((idx + 1) / PAGE_SIZE) * PAGE_SIZE;
        return (prev[loc.groupId] ?? PAGE_SIZE) >= need ? prev : { ...prev, [loc.groupId]: need };
      });
      if (loc.codeGroupId) setOpenGroups((prev) => new Map(prev).set(loc.codeGroupId!, true));
      setExpanded((prev) => (prev.has(key) ? prev : new Set(prev).add(key)));
      setTarget((prev) => ({ key, n: (prev?.n ?? 0) + 1 }));
    },
    [locations, allTypes, matches, q, activeTypes],
  );

  useEffect(() => {
    if (!target || typeof document === "undefined") return;
    const entry = model.index.get(target.key);
    if (!entry) return;
    const el = document.getElementById(entry.anchorId);
    if (el) {
      el.scrollIntoView({ block: "center", behavior: "smooth" });
      el.querySelector<HTMLElement>(".fi-res-head")?.focus({ preventScroll: true });
    }
    const t = setTimeout(() => setTarget((cur) => (cur === target ? null : cur)), 2200);
    return () => clearTimeout(t);
  }, [target, model]);

  const nav = useMemo(() => ({ navigate }), [navigate]);

  const renderRows = (groupId: string, keys: string[]) => {
    const visible = filtering ? keys.filter((k) => matches(k)) : keys;
    const limit = limits[groupId] ?? PAGE_SIZE;
    const shown = visible.slice(0, limit);
    const remaining = visible.length - shown.length;
    return (
      <>
        <div className="fi-rows">
          {shown.map((key) => {
            const s = model.byKey.get(key)!;
            const entry = model.index.get(key)!;
            const isOpen = expanded.has(key);
            return (
              <ResourceRow
                key={key}
                s={s}
                anchorId={entry.anchorId}
                expanded={isOpen}
                highlighted={target?.key === key}
                onToggle={() => toggle(key)}
                detail={isOpen ? detailFor(model, key) : null}
                resource={entry.resource}
                position={entry.position}
                source={() => getSource(entry.position)}
              />
            );
          })}
        </div>
        {remaining > 0 && (
          <div className="fi-more">
            <button
              type="button"
              className="small fi-btn"
              onClick={() => setLimits((p) => ({ ...p, [groupId]: limit + PAGE_SIZE }))}
            >
              Show next {fmtInt(Math.min(PAGE_SIZE, remaining))}
            </button>
            {remaining > PAGE_SIZE && (
              <button
                type="button"
                className="small fi-btn"
                onClick={() => setLimits((p) => ({ ...p, [groupId]: visible.length }))}
              >
                Show all {fmtInt(visible.length)}
              </button>
            )}
            <span className="fi-more-note">
              {fmtInt(shown.length)} of {fmtInt(visible.length)} shown
            </span>
          </div>
        )}
      </>
    );
  };

  const renderCodeGroup = (t: TypeGroupVM, c: CodeGroupVM) => {
    const id = codeGroupId(t, c);
    const count = filtering ? c.keys.filter((k) => matches(k)).length : c.count;
    if (count === 0) return null;
    if (c.count === 1) return <div key={id}>{renderRows(id, c.keys)}</div>;
    const open = openGroups.get(id) ?? (filtering && count <= PAGE_SIZE && q !== "");
    const bodyId = `fi-cg-${t.resourceType}-${c.key}`.replace(/[^A-Za-z0-9_-]+/g, "-");
    return (
      <div key={id} className={`fi-cg${open ? " is-open" : ""}`}>
        <button
          type="button"
          className="fi-cg-head"
          aria-expanded={open}
          aria-controls={bodyId}
          onClick={() => setOpenGroups((prev) => new Map(prev).set(id, !open))}
        >
          <span className="fi-caret" aria-hidden="true">
            {open ? "▾" : "▸"}
          </span>
          <span className="fi-cg-label">{c.label}</span>
          {c.key.includes("|") && <span className="fi-coding">{c.key.split("|").pop()}</span>}
          <span className="fi-count">×{fmtInt(count)}</span>
          {count === c.count && c.stats && c.stats.n > 1 && (
            <span className="fi-cg-stats">
              {fmtNum(c.stats.min)}–{fmtNum(c.stats.max)} {c.stats.unit} · median {fmtNum(c.stats.median)}
              {c.stats.mixedUnits && ` · ${fmtInt(c.stats.n)} matching-unit values only`}
            </span>
          )}
          {count === c.count && c.dateFrom && (
            <span className="fi-cg-dates">
              {c.dateFrom === c.dateTo ? c.dateFrom : `${c.dateFrom} → ${c.dateTo}`}
            </span>
          )}
        </button>
        {open && <div id={bodyId}>{renderRows(id, c.keys)}</div>}
      </div>
    );
  };

  const renderType = (t: TypeGroupVM) => {
    const count = filtering ? t.keys.filter((k) => matches(k)).length : t.count;
    if (count === 0) return null;
    return (
      <div key={t.resourceType} id={t.anchorId} className="fi-type">
        <h3 className="fi-type-h">
          <i className="fi-swatch" style={{ background: t.color }} aria-hidden="true" />
          {t.resourceType}
          <span className="fi-count">{fmtInt(count)}</span>
        </h3>
        {t.codeGroups ? (
          <div className="fi-cgs">{t.codeGroups.map((c) => renderCodeGroup(t, c))}</div>
        ) : (
          renderRows(typeGroupId(t), t.keys)
        )}
      </div>
    );
  };

  if (model.total === 0) {
    return (
      <section>
        <p className="prose">This Bundle contains no entries.</p>
      </section>
    );
  }

  const visibleTotal = filtering ? model.summaries.filter((s) => matches(s.key)).length : model.total;

  return (
    <NavContext.Provider value={nav}>
      <div className="fi-inspector" id="summary">
        <div className="fi-filter" role="search" aria-label="Filter FHIR resources">
          <div className="fi-filter-heading">
            <strong>Resources</strong>
            <span role="status" title={transport}>
              {filtering ? fmtInt(visibleTotal) + " of " : ""}
              {fmtInt(model.total)}
            </span>
            {filtering && (
              <button
                type="button"
                className="fi-clear"
                onClick={() => {
                  setQuery("");
                  setActiveTypes(new Set());
                }}
              >
                Clear
              </button>
            )}
          </div>
          <label className="fi-search">
            <span className="fi-sr">Filter resources</span>
            <input
              type="search"
              placeholder="Name, code, ID, entry[…]"
              value={query}
              onChange={(e) => {
                setQuery(e.target.value);
                setOpenGroups(new Map());
              }}
            />
          </label>
          <button
            className="fi-choose"
            type="button"
            aria-expanded={typesVisible}
            aria-controls="fi-types"
            onClick={() => setTypesVisible(!typesVisible)}
          >
            {activeTypes.size ? activeTypes.size + " selected" : "Types"} {typesVisible ? "▴" : "▾"}
          </button>
          <div
            id="fi-types"
            className={`fi-chips${typesVisible ? " is-visible" : ""}`}
            aria-label="Filter by resource type"
          >
            <button
              type="button"
              aria-pressed={activeTypes.size === 0}
              className={`fi-chip${activeTypes.size === 0 ? " is-on" : ""}`}
              onClick={() => setActiveTypes(new Set())}
            >
              All types <span className="fi-count">{model.typeCounts.length}</span>
            </button>
            {model.typeCounts.map((tc) => {
              const on = activeTypes.has(tc.resourceType);
              return (
                <button
                  key={tc.resourceType}
                  type="button"
                  className={`fi-chip${on ? " is-on" : ""}`}
                  aria-pressed={on}
                  onClick={() =>
                    setActiveTypes((prev) => {
                      const next = new Set(prev);
                      if (next.has(tc.resourceType)) next.delete(tc.resourceType);
                      else next.add(tc.resourceType);
                      return next;
                    })
                  }
                >
                  <i className="fi-swatch" style={{ background: tc.color }} aria-hidden="true" />
                  {tc.resourceType}
                  <span className="fi-count">{fmtInt(tc.count)}</span>
                </button>
              );
            })}
          </div>
        </div>

        <div className="fi-results">
          {model.outline && !filtering && (
            <details className="fi-outline">
              <summary>Document outline · {model.outline.nodes.length} top-level sections</summary>
              <OutlineNodes nodes={model.outline.nodes} model={model} />
            </details>
          )}

          {model.sections.map((sec) => {
            const rendered = sec.types.map(renderType).filter(Boolean);
            if (rendered.length === 0) return null;
            return (
              <section key={sec.category} id={sec.anchorId} className="fi-cat">
                <h2 className="fi-cat-h">{sec.label}</h2>
                {rendered}
              </section>
            );
          })}
          {filtering && visibleTotal === 0 && <p className="fi-empty">No resources match this filter.</p>}
        </div>
      </div>
    </NavContext.Provider>
  );
}

function OutlineNodes({ nodes, model }: { nodes: OutlineNodeVM[]; model: InspectorModel }) {
  return (
    <ol className="fi-outline-list">
      {nodes.map((n, i) => (
        <li key={i}>
          <span className="fi-outline-title">{n.title}</span>
          {n.keys.length > 0 && (
            <span className="fi-refs">
              {n.keys.map((k) => {
                const s = model.byKey.get(k)!;
                return (
                  <RefPill
                    key={k}
                    refVM={{
                      reference: k,
                      display: "",
                      targetKey: k,
                      targetType: s.resourceType,
                      targetTitle: s.title,
                    }}
                  />
                );
              })}
            </span>
          )}
          {n.unresolved.map((u, j) => (
            <RefPill
              key={`u${j}`}
              refVM={{ reference: u, display: "", targetKey: null, targetType: "", targetTitle: "" }}
            />
          ))}
          {n.keys.length === 0 && n.unresolved.length === 0 && (
            <span className="fi-muted">{n.emptyReason || "No entries"}</span>
          )}
          {n.children.length > 0 && <OutlineNodes nodes={n.children} model={model} />}
        </li>
      ))}
    </ol>
  );
}

function fmtNum(n: number): string {
  return Number.isInteger(n) ? fmtInt(n) : String(Math.round(n * 100) / 100);
}
