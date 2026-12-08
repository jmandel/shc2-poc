import type { ReactNode } from "react";
import { fmtInt } from "../../core/viewer/fhir-helpers.ts";
import type { LinkedRecordKpi } from "../../core/viewer/renderers.ts";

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
      <p className="meta">{meta}</p>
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
  if (linkedKpi) {
    const toneClass =
      linkedKpi.tone === "ok"
        ? "kpi-ok"
        : linkedKpi.tone === "alert"
          ? "kpi-alert"
          : "kpi-accent";
    return (
      <div className={`kpi-tile ${toneClass}`}>
        <span className="k">Linked record</span>
        <span className="v">{linkedKpi.sizeLabel}</span>
        <span className="d">{linkedKpi.detail}</span>
      </div>
    );
  }
  if (cardBytes == null) return null;
  const ratio = cardBytes > 0 ? Math.round(bundleBytes / cardBytes) : null;
  const qrText = qrVersion != null ? `Version ${qrVersion}-L` : "Link form";
  const detail = [qrText, ratio && ratio > 1 ? `${fmtInt(ratio)}× smaller` : ""]
    .filter(Boolean)
    .join(" · ");
  return (
    <div className="kpi-tile kpi-accent">
      <span className="k">QR card size</span>
      <span className="v">{fmtInt(cardBytes)} B</span>
      <span className="d">{detail}</span>
    </div>
  );
}

export function JumpNav({ items }: { items: { id: string; label: string }[] }) {
  if (items.length < 2) return null;
  return (
    <nav className="jump" aria-label="Jump to section">
      <ul>
        {items.map((it) => (
          <li key={it.id}>
            <a
              href={`#${it.id}`}
              data-jump={it.id}
              onClick={(e) => {
                const target = document.getElementById(it.id);
                if (target) {
                  e.preventDefault();
                  target.scrollIntoView({ block: "start" });
                  const h = target.querySelector<HTMLElement>("h2") ?? target;
                  h.setAttribute("tabindex", "-1");
                  h.focus({ preventScroll: true });
                }
              }}
            >
              {it.label}
            </a>
          </li>
        ))}
      </ul>
    </nav>
  );
}
