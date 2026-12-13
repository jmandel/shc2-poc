import { createContext, useContext, type ReactNode } from "react";
import { fmtInt } from "../../core/viewer/fhir-helpers.ts";
import type { LinkedRecordKpi } from "../../core/viewer/renderers.ts";

/**
 * The shared record header for every clinical card: identity (tags, title, demographics, meta) on
 * the left and the viewer's compact instrument cluster (`recActions`) on the right. On a phone the
 * cluster drops under the identity as one slim row.
 */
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

// Standalone plugin previews include QR metrics. The viewer shows them once in its header.
export const TransportInHeader = createContext(false);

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
  const inHeader = useContext(TransportInHeader);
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

/** Horizontal pill rail of the sections a record has (scrolls sideways on a phone). */
export function JumpNav({
  items,
  className = "jump",
  label = "Jump to section",
}: {
  items: { id: string; label: string; count?: number }[];
  className?: string;
  label?: string;
}) {
  if (items.length < 2) return null;
  return (
    <nav className={className} aria-label={label}>
      <ul>
        {items.map((it) => (
          <li key={it.id}>
            <a href={`#${it.id}`} data-jump={it.id} onClick={(e) => jumpToSection(it.id, e)}>
              {it.label}
              {it.count != null && <span className="jump-n">{fmtInt(it.count)}</span>}
            </a>
          </li>
        ))}
      </ul>
    </nav>
  );
}
