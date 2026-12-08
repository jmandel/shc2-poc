/**
 * web/components/fhir-inspect/ResourceCard.tsx — One resource: a compact row that expands
 * inline into the full card (facts, sections, references, residual fields, extensions,
 * narrative, contained resources, inline JSON + copy).
 */
import { useState, type ReactNode } from "react";
import type { ResourceDetail, ResourceSummary } from "../../core/viewer/fhir-inspect/index.ts";
import { FactGrid, NarrativeView, RefPill, SectionView, toneClass } from "./FactViews.tsx";
import { CopyButton, CopyJsonButton, ResourceJsonTree } from "./JsonTree.tsx";

export function SummaryLine({ s }: { s: ResourceSummary }) {
  return (
    <>
      <span className="fi-row-main">
        <span className="fi-row-title">{s.title}</span>
        {s.subtitle && <span className="fi-row-sub">{s.subtitle}</span>}
      </span>
      <span className="fi-row-meta">
        {s.headline && <span className="fi-row-headline">{s.headline}</span>}
        {s.status && <span className={toneClass(s.status.tone)}>{s.status.text}</span>}
        {s.derived && <span className="pill pill-derived">derived</span>}
        {s.date && (
          <time className="fi-row-date" dateTime={s.date.iso} title={s.date.iso}>
            {s.date.text}
          </time>
        )}
      </span>
    </>
  );
}

function Disclosure({
  title,
  count,
  className = "",
  open: initiallyOpen = false,
  children,
}: {
  title: string;
  count?: number;
  className?: string;
  open?: boolean;
  children: ReactNode;
}) {
  return (
    <details className={`fi-disc ${className}`} open={initiallyOpen || undefined}>
      <summary>
        {title}
        {count != null && <span className="fi-count">{count}</span>}
      </summary>
      {children}
    </details>
  );
}

export function ResourceDetailView({ d, resource }: { d: ResourceDetail; resource: any }) {
  const [showJson, setShowJson] = useState(false);
  const s = d.summary;
  const refString = s.resourceType && s.id ? `${s.resourceType}/${s.id}` : s.fullUrl;
  // One pill per target (a payor referenced from two paths is still one link).
  const outResolved = d.refsOut.filter(
    (r, i, all) => all.findIndex((x) => (x.ref.targetKey ?? x.ref.reference) === (r.ref.targetKey ?? r.ref.reference)) === i,
  );
  return (
    <div className="fi-detail">
      {d.modifierExtensions.length > 0 && (
        <div className="fi-modifier" role="note">
          <strong>Modifier extension{d.modifierExtensions.length === 1 ? "" : "s"}</strong> — may change the meaning of
          this resource:
          <FactGrid facts={d.modifierExtensions} />
        </div>
      )}
      <FactGrid facts={d.facts} />
      {d.sections.map((sec, i) => (
        <SectionView key={i} s={sec} />
      ))}
      {(outResolved.length > 0 || d.refsIn.length > 0) && (
        <div className="fi-links">
          {outResolved.length > 0 && (
            <div className="fi-links-row">
              <span className="fi-links-label">References →</span>
              <span className="fi-refs">
                {outResolved.map((r, i) => (
                  <RefPill key={i} refVM={r.ref} />
                ))}
              </span>
            </div>
          )}
          {d.refsIn.length > 0 && (
            <div className="fi-links-row">
              <span className="fi-links-label">Referenced by ←</span>
              <span className="fi-refs">
                {d.refsIn.map((r, i) => (
                  <RefPill key={i} refVM={r} />
                ))}
              </span>
            </div>
          )}
        </div>
      )}
      {d.other.length > 0 && (
        <Disclosure title="Other fields" count={d.other.length}>
          <FactGrid facts={d.other} />
        </Disclosure>
      )}
      {d.extensions.length > 0 && (
        <Disclosure title="Extensions" count={d.extensions.length}>
          <FactGrid facts={d.extensions} />
        </Disclosure>
      )}
      {d.narrative && d.narrative.xhtml && <NarrativeView xhtml={d.narrative.xhtml} status={d.narrative.status} />}
      {d.contained.length > 0 && (
        <Disclosure title="Contained resources" count={d.contained.length}>
          {d.contained.map((c, i) => (
            <div key={i} className="fi-contained">
              <div className="fi-contained-head">
                <span className="fi-type-badge">{c.summary.resourceType}</span>
                <SummaryLine s={c.summary} />
              </div>
              <ResourceDetailView d={c} resource={resource?.contained?.[i]} />
            </div>
          ))}
        </Disclosure>
      )}
      <div className="fi-toolbar">
        <button
          type="button"
          className="small fi-btn"
          aria-expanded={showJson}
          onClick={() => setShowJson(!showJson)}
        >
          {showJson ? "Hide JSON" : "{ } JSON"}
        </button>
        <CopyJsonButton value={resource} />
        {refString && <CopyButton text={refString} label="Copy reference" ariaLabel={`Copy reference ${refString}`} />}
        <span className="fi-ident" title={s.fullUrl || undefined}>
          <code>{refString || "(no id)"}</code>
        </span>
      </div>
      {showJson && <ResourceJsonTree value={resource} label={`${refString || s.resourceType} JSON`} />}
    </div>
  );
}

export function ResourceRow({
  s,
  anchorId,
  color,
  expanded,
  highlighted,
  onToggle,
  detail,
  resource,
}: {
  s: ResourceSummary;
  anchorId: string;
  color: string;
  expanded: boolean;
  highlighted: boolean;
  onToggle: () => void;
  detail: ResourceDetail | null;
  resource: any;
}) {
  const bodyId = `${anchorId}-body`;
  return (
    <article
      id={anchorId}
      className={`fi-res${expanded ? " is-open" : ""}${highlighted ? " is-target" : ""}`}
      style={{ borderLeftColor: color }}
      data-type={s.resourceType}
    >
      <h4 className="fi-res-h">
        <button type="button" className="fi-res-head" aria-expanded={expanded} aria-controls={bodyId} onClick={onToggle}>
          <span className="fi-caret" aria-hidden="true">
            {expanded ? "▾" : "▸"}
          </span>
          <SummaryLine s={s} />
        </button>
      </h4>
      {expanded && detail && (
        <div id={bodyId}>
          <ResourceDetailView d={detail} resource={resource} />
        </div>
      )}
    </article>
  );
}
