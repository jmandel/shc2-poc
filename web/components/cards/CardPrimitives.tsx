import { createContext, useContext, useState, type ReactNode } from "react";
import { fmtInt } from "../../core/viewer/fhir-helpers.ts";
import type { LinkedRecordKpi } from "../../core/viewer/renderers.ts";

export const InRecordViewer = createContext(false);
export const useInRecordViewer = () => useContext(InRecordViewer);

// Standalone cards include identity. Hosted cards contribute only view-specific context.
export function RecordHeader({
  tags,
  title,
  subtitle,
  meta,
  recActions,
}: {
  tags: string[];
  title: string;
  subtitle?: ReactNode;
  meta: string;
  recActions?: ReactNode;
}) {
  if (useInRecordViewer()) {
    return (
      <div className="view-context">
        {tags.slice(1).map((tag, i) => <span className="tag" key={i}>{tag}</span>)}
        {subtitle}
      </div>
    );
  }
  return (
    <header className="top">
      <div className="rec-head-main">
        {tags.length > 0 && (
          <p className="codec-head-tags">
            {tags.map((t, i) => (
              <span key={i} className="tag">
                {t}
              </span>
            ))}
          </p>
        )}
        <h1 tabIndex={-1}>{title}</h1>
        {subtitle}
        {meta && <p className="meta">{meta}</p>}
      </div>
      {recActions && <div className="rec-actions">{recActions}</div>}
    </header>
  );
}

export function QrCardKpiTile({
  cardBytes,
  bundleBytes,
  qrVersion,
  linkedKpi,
}: {
  cardBytes?: number;
  bundleBytes: number;
  qrVersion: number | null;
  linkedKpi?: LinkedRecordKpi;
}) {
  const inHeader = useInRecordViewer();
  if (linkedKpi) {
    const toneClass =
      linkedKpi.tone === "ok"
        ? "kpi-ok"
        : linkedKpi.tone === "alert"
          ? "kpi-alert"
          : "kpi-accent";
    return (
      <div className={`kpi-tile kpi-transport ${toneClass}`}>
        <span className="k">Linked record</span>
        <span className="v">{linkedKpi.sizeLabel}</span>
        <span className="d">{linkedKpi.detail}</span>
      </div>
    );
  }
  if (inHeader || cardBytes == null) return null;
  const ratio = cardBytes > 0 ? Math.round(bundleBytes / cardBytes) : null;
  const qrText = qrVersion != null ? `Version ${qrVersion}-L` : "Link form";
  const detail = [qrText, ratio && ratio > 1 ? `${fmtInt(ratio)}× smaller` : ""]
    .filter(Boolean)
    .join(" · ");
  return (
    <div className="kpi-tile kpi-transport">
      <span className="k">QR card size</span>
      <span className="v">{fmtInt(cardBytes)} B</span>
      <span className="d">{detail}</span>
    </div>
  );
}

/** Scroll to a section and move focus to its heading, without touching location.hash. */
export function jumpToSection(id: string, e?: { preventDefault(): void }): void {
  const target = typeof document !== "undefined" ? document.getElementById(id) : null;
  if (!target) return;
  e?.preventDefault();
  target.scrollIntoView({ block: "start" });
  const h = target.querySelector<HTMLElement>("h2") ?? target;
  h.setAttribute("tabindex", "-1");
  h.focus({ preventScroll: true });
}

/** Only offer destinations present in this record. */
export function JumpNav({
  items,
  className = "jump",
  label = "Jump to section",
}: {
  items: { id: string; label: string; count?: number }[];
  className?: string;
  label?: string;
}) {
  const [expanded, setExpanded] = useState(false);
  if (items.length < 2) return null;
  return (
    <nav className={className} aria-label={label}>
      {items.length > 4 && (
        <button type="button" className="section-toggle" aria-expanded={expanded}
          onClick={() => setExpanded(!expanded)}>
          {expanded ? "Hide sections" : `Jump to section (${items.length})`}
        </button>
      )}
      <ul>
        {items.map((it) => (
          <li key={it.id}>
            <a href={`#${it.id}`} data-jump={it.id} onClick={(e) => {
              if (!expanded) return jumpToSection(it.id, e);
              e.preventDefault();
              setExpanded(false);
              requestAnimationFrame(() => jumpToSection(it.id));
            }}>
              {it.label}
              {it.count != null && <span className="jump-n">{fmtInt(it.count)}</span>}
            </a>
          </li>
        ))}
      </ul>
    </nav>
  );
}
