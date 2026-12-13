import { positions } from "../../../src/recognition.ts";
/**
 * web/components/cards/EcgStripCard.tsx — Declarative React 19 TSX/SVG card for
 * Clinical ECG Rhythm Strip Bundles.
 */
import { useMemo, useState } from "react";
import { fmtBytesShort, fmtDate, fmtDateTime, fmtInt } from "../../core/viewer/fhir-helpers.ts";
import {
  extractEcgStripViewModel,
  type EcgLeadChart,
} from "../../core/viewer/view-models/ecg-strip.ts";
import { JumpNav, QrCardKpiTile, RecordHeader, useInRecordViewer } from "./CardPrimitives.tsx";
import type { ReactCardPlugin, ReactCardProps } from "./registry.ts";

const CSS = `
.ecg-callout {
  display: flex; flex-wrap: wrap; gap: 6px 14px; align-items: baseline;
  margin: 10px 0; padding: 10px 12px; border: 1px solid var(--border);
  border-left: 3px solid var(--brand); border-radius: 6px; background: var(--surface);
}
.ecg-controls { display: flex; align-items: center; flex-wrap: wrap; gap: 6px; }
.ecg-controls button { min-height: 36px; min-width: 44px; padding: 5px 10px; border-radius: 6px; }
.ecg-controls button[aria-pressed=true] { background: #104e5c; color: white; border-color: #104e5c; }
.ecg-controls span { font-size: var(--fs-xs); color: var(--fg-2); }
.ecg-heading { display: flex; align-items: center; flex-wrap: wrap; justify-content: space-between; gap: 8px; margin-bottom: 10px; }
.ecg-heading h2 { margin: 0; }
.ecg-callout-h { display: flex; flex-wrap: wrap; align-items: center; gap: var(--space-2); margin-bottom: var(--space-1); }
.ecg-callout-label { font-size: var(--fs-xs); font-weight: 700; text-transform: uppercase; letter-spacing: 0.05em; color: #104e5c; }
.ecg-callout-text { margin: 0; font-size: var(--fs-md); font-weight: 600; color: var(--fg-1); }
.ecg-multi-grid {
  display: grid; grid-template-columns: minmax(0, 1fr); gap: var(--space-3); margin: var(--space-3) 0;
}
@media (min-width: 56rem) {
  .ecg-multi-grid { grid-template-columns: repeat(2, minmax(0, 1fr)); }
  .ecg-limb-grid { grid-template-rows: repeat(3, auto); grid-auto-flow: column; }
}
.ecg-strip-card {
  min-width: 0; margin: 8px 0; border: 1px solid var(--border); border-radius: 6px;
  background: #fff5f5; overflow: hidden;
}
.ecg-multi-grid .ecg-strip-card { margin: 0; }
.ecg-strip-card.ecg-derived-card { border-color: #bfd6f6; }
.ecg-strip-head {
  display: flex; flex-wrap: wrap; justify-content: space-between; align-items: center; gap: var(--space-1) var(--space-2);
  padding: var(--space-2) var(--space-3); background: #fff; border-bottom: 1px solid var(--border);
  font-size: var(--fs-sm); color: var(--fg-1);
}
.ecg-strip-card.ecg-derived-card .ecg-strip-head { background: #eef7fc; }
.ecg-strip-head-l { display: inline-flex; flex-wrap: wrap; align-items: center; gap: 0.35rem; min-width: 0; }
.ecg-strip-head b { font-family: var(--font-mono); font-size: var(--fs-base); }
.ecg-scroll {
  width: 100%; max-width: 100%; background: #fff5f5; padding: var(--space-2); box-sizing: border-box;
}
.ecg-paper { width: 100%; }
.ecg-expanded .ecg-paper { width: 175%; min-width: 720px; }
.ecg-expanded .ecg-scroll-hint { display: block; }
.ecg-scroll:focus-visible { outline: 2px solid var(--brand); outline-offset: -2px; }
@media print { .ecg-expanded .ecg-paper { width: 100%; min-width: 0; } .ecg-controls, .ecg-expanded .ecg-scroll-hint { display:none; } }
.ecg-svg { display: block; width: 100%; height: auto; }
.ecg-scroll-hint {
  margin: 0; padding: var(--space-1) var(--space-3) var(--space-2); color: #991b1b; background: #fff5f5;
}
.ecg-derived-note {
  margin: 0 0 var(--space-2); font-size: var(--fs-sm); color: var(--fg-2);
}
`;

function EcgLeadSvg({ chart }: { chart: EcgLeadChart }) {
  return (
    <svg
      className="ecg-svg"
      viewBox={`0 0 ${chart.totalWidthMm} ${chart.totalHeightMm}`}
      role="img"
      aria-label={chart.aria}
    >
      <defs>
        <pattern id={chart.pattern1Id} width={1} height={1} patternUnits="userSpaceOnUse">
          <path d="M 1 0 L 0 0 0 1" fill="none" stroke="#f7c8c8" strokeWidth={0.14} />
        </pattern>
        <pattern id={chart.pattern5Id} width={5} height={5} patternUnits="userSpaceOnUse">
          <rect width={5} height={5} fill={`url(#${chart.pattern1Id})`} />
          <path d="M 5 0 L 0 0 0 5" fill="none" stroke="#e58a8a" strokeWidth={0.28} />
        </pattern>
      </defs>

      <rect x={0} y={0} width={chart.totalWidthMm} height={chart.totalHeightMm} fill="#fff5f5" />
      <rect
        x={0}
        y={0}
        width={chart.totalWidthMm}
        height={chart.gridBottom}
        fill={`url(#${chart.pattern5Id})`}
      />

      {chart.rows.map((row) => (
        <g key={row.rowIndex}>
          {row.rowIndex > 0 && (
            <>
              <rect
                x={0}
                y={row.rowTop - chart.rowGapMm}
                width={chart.totalWidthMm}
                height={chart.rowGapMm}
                fill="#fde8e8"
              />
              <line
                x1={0}
                y1={row.rowTop - chart.rowGapMm}
                x2={chart.totalWidthMm}
                y2={row.rowTop - chart.rowGapMm}
                stroke="#d97777"
                strokeWidth={0.32}
              />
              <line
                x1={0}
                y1={row.rowTop}
                x2={chart.totalWidthMm}
                y2={row.rowTop}
                stroke="#d97777"
                strokeWidth={0.32}
              />
            </>
          )}

          <line
            x1={0}
            y1={row.baselineY}
            x2={1.2}
            y2={row.baselineY}
            stroke="#b91c1c"
            strokeWidth={0.35}
          />

          <text
            x={1.5}
            y={row.rowTop + 3.8}
            fontFamily="var(--font-mono), monospace"
            fontSize={2.7}
            fontWeight={700}
            fill="#7f1d1d"
          >
            {chart.lead.leadName}
          </text>
          {row.timeRangeLabel && (
            <text
              x={1.5}
              y={row.rowTop + 6.9}
              fontFamily="var(--font-mono), monospace"
              fontSize={2.0}
              fill="#991b1b"
            >
              {row.timeRangeLabel}
            </text>
          )}

          {row.calPath ? (
            <>
              <path
                d={row.calPath}
                fill="none"
                stroke="#111827"
                strokeWidth={0.48}
                strokeLinejoin="miter"
                strokeLinecap="square"
              />
              <text
                x={5.5}
                y={row.baselineY + 2.8}
                textAnchor="middle"
                fontFamily="var(--font-mono), monospace"
                fontSize={1.8}
                fill="#7f1d1d"
              >
                1 mV
              </text>
            </>
          ) : (
            row.continuationPath && (
              <path
                d={row.continuationPath}
                fill="none"
                stroke="#991b1b"
                strokeWidth={0.28}
                strokeDasharray="1.0 0.8"
              />
            )
          )}

          {row.secTicks.map((tick) => (
            <g key={tick.label}>
              <line
                x1={tick.x}
                y1={tick.tickTop}
                x2={tick.x}
                y2={tick.tickBottom}
                stroke="#991b1b"
                strokeWidth={0.32}
              />
              <text
                x={tick.textX}
                y={tick.textY}
                textAnchor={tick.anchor}
                fontFamily="var(--font-mono), monospace"
                fontSize={2.1}
                fill="#991b1b"
              >
                {tick.label}
              </text>
            </g>
          ))}

          {row.polylinePoints && (
            <polyline
              points={row.polylinePoints}
              fill="none"
              stroke="#111827"
              strokeWidth={0.45}
              strokeLinejoin="round"
              strokeLinecap="round"
            />
          )}
        </g>
      ))}

      <rect
        x={0.18}
        y={0.18}
        width={chart.totalWidthMm - 0.36}
        height={chart.gridBottom - 0.36}
        fill="none"
        stroke="#d46a6a"
        strokeWidth={0.36}
      />
      <rect
        x={0}
        y={chart.gridBottom}
        width={chart.totalWidthMm}
        height={chart.footerMm}
        fill="#fff1f2"
      />
      <line
        x1={0}
        y1={chart.gridBottom}
        x2={chart.totalWidthMm}
        y2={chart.gridBottom}
        stroke="#d46a6a"
        strokeWidth={0.32}
      />
      <text
        x={2.0}
        y={chart.gridBottom + 4.1}
        fontFamily="var(--font-mono), monospace"
        fontSize={2.3}
        fontWeight={600}
        fill="#7f1d1d"
      >
        {chart.leftFooter}
      </text>
      <text
        x={chart.totalWidthMm - 2.0}
        y={chart.gridBottom + 4.1}
        textAnchor="end"
        fontFamily="var(--font-mono), monospace"
        fontSize={2.1}
        fill="#991b1b"
      >
        {chart.rightFooter}
      </text>
    </svg>
  );
}

function EcgLeadCard({ chart, multiLead }: { chart: EcgLeadChart; multiLead: boolean }) {
  const { lead } = chart;
  return (
    <div className={`ecg-strip-card${lead.derived ? " ecg-derived-card" : ""}`}>
      <div className="ecg-strip-head">
        <span className="ecg-strip-head-l">
          <b>Lead {lead.leadName}</b>
          {lead.mdcCode && (
            <>
              {" "}
              <span className="mono">
                ({multiLead ? "MDC" : "IEEE 11073 MDC"} {lead.mdcCode})
              </span>
            </>
          )}
          {lead.derived && <span className="pill pill-derived">codec-derived</span>}
        </span>
        <span className="mono">25 mm/s · 10 mm/mV · {lead.durationSec.toFixed(1)} s</span>
      </div>
      <div
        className="ecg-scroll viz-scroll"
        role="region"
        tabIndex={0}
        aria-label={`Scrollable ECG paper for Lead ${lead.leadName}`}
      >
        <div className="ecg-paper">
          <EcgLeadSvg chart={chart} />
        </div>
      </div>
      <p className="viz-scroll-hint ecg-scroll-hint">
        Use the expanded view to scroll across the trace.
      </p>
    </div>
  );
}

export function EcgStripCard({ ctx, recActions, afterHeader }: ReactCardProps) {
  const hosted = useInRecordViewer();
  const vm = useMemo(() => extractEcgStripViewModel(ctx.bundle), [ctx.bundle]);

  const [expanded, setExpanded] = useState(false);
  const headerTags = [
    "ECG Rhythm Strip",
    ...(vm.leadSummaryTag ? [vm.leadSummaryTag] : []),
    ...(vm.derivedLeads.length ? [`${vm.derivedLeads.length} codec-derived`] : []),
    ...(vm.isSubsetted ? ["Subsetted"] : []),
  ];

  const hasWho = Boolean(vm.patient?.birthDate || vm.primary?.recordedAt);
  const subtitle = hasWho ? (
    <div className="rec-ident">
      {hosted && vm.age != null && <span>Age {vm.age} at recording</span>}
      {!hosted && vm.patient?.birthDate && (
        <span>
          DOB {fmtDate(vm.patient.birthDate)}
          {vm.age != null ? ` (age ${vm.age})` : ""}
        </span>
      )}
      {vm.primary?.recordedAt && <span>Recorded {fmtDateTime(vm.primary.recordedAt)}</span>}
    </div>
  ) : undefined;

  const jumpItems = [
    { id: "waveform", label: "Waveform" },
    { id: "provenance", label: "Acquisition & source" },
  ];

  const derivedCount = vm.derivedLeads.length;

  return (
    <>
      <RecordHeader
        tags={headerTags}
        title={vm.patient?.name || vm.patientTitle}
        subtitle={subtitle}
        meta={ctx.label}
        recActions={recActions}
      />
      {afterHeader}
      <JumpNav items={jumpItems} />

      {vm.primary && (
        <div className="kpi-strip" id="summary">
          <div className="kpi-tile">
            <span className="k">Estimated heart rate</span>
            <span className="v">{vm.hrVal}</span>
            <span className="d">{vm.hrSub}</span>
          </div>
          <div className="kpi-tile">
            <span className="k">Duration &amp; sampling</span>
            <span className="v">{vm.primary.durationSec.toFixed(1)} s</span>
            <span className="d">{vm.rateSub}</span>
          </div>
          <div className="kpi-tile">
            <span className="k">Amplitude swing</span>
            <span className="v">{vm.swingMv.toFixed(2)} mV</span>
            <span className="d">{vm.swingSub}</span>
          </div>
          {ctx.cardBytes != null ? (
            <QrCardKpiTile
              cardBytes={ctx.cardBytes}
              bundleBytes={ctx.bundleBytes}
              qrVersion={ctx.qrVersion}
              linkedKpi={ctx.linkedKpi}
            />
          ) : (
            <div className="kpi-tile">
              <span className="k">FHIR Bundle</span>
              <span className="v">{fmtBytesShort(ctx.bundleBytes)}</span>
              <span className="d">
                {vm.leads.length} {vm.leads.length === 1 ? "lead" : "leads"} ·
                Observation.valueSampledData
              </span>
            </div>
          )}
        </div>
      )}

      {vm.interpLead && (
        <div className="ecg-callout" role="region" aria-label="Recorded clinical interpretation">
          <div className="ecg-callout-h">
            <span className="ecg-callout-label">Recorded interpretation</span>
            {vm.interpCodeBadge && <span className="tag">{vm.interpCodeBadge}</span>}
          </div>
          <p className="ecg-callout-text">
            {vm.interpLead.interpretationText || vm.interpLead.interpretationDisplay || ""}
          </p>
          {vm.interpLead.interpretationText &&
            vm.interpLead.interpretationDisplay &&
            vm.interpLead.interpretationDisplay.toLowerCase() !==
              vm.interpLead.interpretationText.toLowerCase() && (
              <p className="note" style={{ margin: "4px 0 0" }}>
                Coded concept: {vm.interpLead.interpretationDisplay}
              </p>
            )}
        </div>
      )}

      {vm.leadCharts.length > 0 ? (
        <section id="waveform" className={expanded ? "ecg-expanded" : undefined}>
          <div className="ecg-heading">
            <h2>{vm.sectionHeading}</h2>
            <div className="ecg-controls" role="group" aria-label="Waveform display">
              <span>Waveform size</span>
              <button type="button" aria-pressed={!expanded} onClick={() => setExpanded(false)}>Fit</button>
              <button type="button" aria-pressed={expanded} onClick={() => setExpanded(true)}>Expand</button>
            </div>
          </div>
          {derivedCount > 0 && (
            <p className="ecg-derived-note">
              Simultaneous limb acquisition: Leads{" "}
              <b>{vm.wiredLeads.map((l) => l.leadName).join(" & ")}</b> are encoded on the wire;
              Leads <b>{vm.derivedLeads.map((l) => l.leadName).join(", ")}</b> are deterministically
              reconstructed via Einthoven/Goldberger integer equations and tagged{" "}
              <code>codec-derived</code>.
            </p>
          )}
          {vm.leadCharts.length > 1 ? (
            <div className={`ecg-multi-grid${vm.isSixLeadLimb ? " ecg-limb-grid" : ""}`}>
              {vm.leadCharts.map((chart, idx) => (
                <EcgLeadCard key={`${chart.lead.id}-${idx}`} chart={chart} multiLead />
              ))}
            </div>
          ) : (
            vm.leadCharts.map((chart, idx) => (
              <EcgLeadCard key={`${chart.lead.id}-${idx}`} chart={chart} multiLead={false} />
            ))
          )}
          <p className="note">
            Grid spacing represents 0.04 s × 0.1 mV per small box and 0.20 s × 0.5 mV per large box.
            Physical size varies by screen and zoom. The square pulse on the left marks 1.0 mV × 0.20 s. Estimated heart rate is
            viewer-computed from the waveform for orientation and is not a diagnostic reading.
          </p>
        </section>
      ) : (
        <section id="waveform">
          <h2>ECG Rhythm Strip</h2>
          <p className="prose">
            No <code>Observation.valueSampledData</code> waveform entries were found in this FHIR
            Bundle.
          </p>
        </section>
      )}

      <section id="provenance">
        <h2>Waveform fidelity &amp; provenance</h2>
        <div className="info-callout">
          {vm.isSubsetted ? (
            <>
              <b>Subsetted waveform card:</b> carries{" "}
              {fmtInt(derivedCount > 0 ? vm.wiredSamples : vm.totalSamples)} signed integer ADC
              samples in <code>Observation.valueSampledData.data</code> (trimmed or quantized to fit
              the QR budget); open the linked record (if attached) for the original full-resolution
              strip.
            </>
          ) : derivedCount > 0 ? (
            <>
              <b>
                Integer ADC waveform samples ({vm.wiredLeads.length} wired + {derivedCount}{" "}
                codec-derived leads):
              </b>{" "}
              {fmtInt(vm.wiredSamples)} signed integer ADC samples for{" "}
              {vm.wiredLeads.map((l) => `Lead ${l.leadName}`).join(" & ")} are encoded directly in{" "}
              <code>Observation.valueSampledData.data</code>;{" "}
              {vm.derivedLeads.map((l) => l.leadName).join(", ")} are deterministically
              reconstructed via integer Einthoven/Goldberger equations and tagged{" "}
              <code>codec-derived</code>.
            </>
          ) : (
            <>
              <b>Integer ADC waveform samples:</b> {fmtInt(vm.totalSamples)} signed integer ADC
              samples are encoded directly in <code>Observation.valueSampledData.data</code>.
            </>
          )}
        </div>
        {vm.factRows.length > 0 && (
          <dl className="facts">
            {vm.factRows.map(([k, v]) => (
              <div key={k}>
                <dt>{k}</dt>
                <dd>{v}</dd>
              </div>
            ))}
          </dl>
        )}
      </section>
    </>
  );
}

export const ecgStripCard: ReactCardPlugin = {
  id: "ecg-strip",
  label: "ECG Rhythm Strip",
  definitionId: "ecg-strip",
  eligible: (index, signals) => signals.some(s => [...positions(index, s)].some(i => index.sampled.has(i))),
  hasDayPanel: false,
  css: CSS,
  downloadName: (ctx) => `ecg-strip-${extractEcgStripViewModel(ctx.bundle).slug}.fhir.json`,
  shareCaption: (ctx) => {
    const vm = extractEcgStripViewModel(ctx.bundle);
    return {
      caption: `ECG Rhythm Strip (${vm.captionLead}${vm.primary ? `, ${vm.primary.durationSec.toFixed(1)}s` : ""})`,
      filename: `ecg-strip-${vm.slug}-qr.png`,
    };
  },
  Component: EcgStripCard,
};
