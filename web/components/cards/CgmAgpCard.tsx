/**
 * web/components/cards/CgmAgpCard.tsx — Declarative React 19 TSX/SVG card for
 * Ambulatory Glucose Profile (AGP) & CGM Summary Bundles.
 */
import { useMemo } from "react";
import { fmtDate, fmtInt } from "../../core/viewer/fhir-helpers.ts";
import {
  extractCgmAgpMeta,
  extractCgmAgpViewModel,
  scoreCgmAgp,
  type AgpChartData,
  type DailyTraceCard,
} from "../../core/viewer/view-models/cgm-agp.ts";
import { JumpNav, QrCardKpiTile, RecordHeader, useInRecordViewer } from "./CardPrimitives.tsx";
import type { ReactCardPlugin, ReactCardProps } from "./registry.ts";

const CSS = `
.cgm-tir-bar { display: flex; height: 12px; border-radius: 4px; overflow: hidden; margin-bottom: 6px; }
.cgm-tir-item {
  display: grid; grid-template-columns: minmax(8rem, 1fr) 1fr 4rem 1fr 2fr; align-items: baseline;
  gap: 2px 10px; padding: 6px 0; font-size: var(--fs-sm); font-variant-numeric: tabular-nums;
}
.cgm-tir-item + .cgm-tir-item { border-top: 1px solid var(--border-subtle); }
.cgm-tir-top { display: flex; align-items: center; gap: 6px; font-weight: 600; color: var(--fg-1); }
.cgm-swatch { width: 10px; height: 10px; border-radius: 2px; flex: none; }
.cgm-tir-val { font-weight: 750; color: var(--fg-1); text-align: right; }
.cgm-tir-meta { font-size: var(--fs-xs); color: var(--fg-2); }
.cgm-agp-svg { display: block; min-width: 610px; width: 100%; height: auto; }
.cgm-day-card .cgm-day-foot { font-size: var(--fs-xs); }
@media (max-width: 48rem) {
  .cgm-tir-item { grid-template-columns: 1fr auto; gap: 3px 8px; }
  .cgm-tir-top { grid-column: 1; }
  .cgm-tir-val { grid-column: 2; grid-row: 1; }
  .cgm-tir-item > :nth-child(4) { text-align: right; }
  .cgm-tir-item > :last-child { grid-column: 1 / -1; }
}
@media print { .cgm-agp-svg { min-width: 0; } }
.cgm-agp-legend { padding-top: var(--space-2); border-top: 1px solid var(--border-subtle); }
.cgm-agp-lg { display: inline-flex; align-items: center; gap: 6px; }
.cgm-lg-line { display: inline-block; width: 16px; height: 3px; background: #1e3a8a; border-radius: 2px; }
.cgm-lg-iqr { display: inline-block; width: 14px; height: 10px; background: rgba(59, 130, 246, 0.35); border: 1px solid #2563eb; border-radius: 2px; }
.cgm-lg-outer { display: inline-block; width: 14px; height: 10px; background: rgba(186, 230, 253, 0.75); border: 1px dashed #38bdf8; border-radius: 2px; }
.cgm-lg-target { display: inline-block; width: 14px; height: 10px; background: rgba(22, 163, 74, 0.16); border: 1px dashed #15803d; border-radius: 2px; }
.cgm-day-grid {
  display: grid; grid-template-columns: repeat(auto-fill, minmax(min(100%, 14rem), 1fr));
  gap: var(--space-3); margin: var(--space-3) 0;
}
.cgm-day-card {
  border: 1px solid var(--border); border-radius: 6px; background: var(--surface);
  padding: var(--space-2) var(--space-3); display: flex; flex-direction: column; gap: var(--space-1);
}
.cgm-day-head { display: flex; justify-content: space-between; align-items: center; gap: var(--space-2); font-size: var(--fs-xs); color: var(--fg-1); }
.cgm-day-svg { display: block; width: 100%; height: auto; }
.cgm-day-foot {
  display: flex; flex-wrap: wrap; justify-content: space-between; align-items: center; gap: 4px;
  font-size: 0.72rem; color: var(--fg-2);
}
.cgm-day-flags { display: inline-flex; gap: 4px; }
.cgm-flag-low { color: #991b1b; font-weight: 600; }
.cgm-flag-high { color: #92400e; font-weight: 600; }
`;

function AgpChartSvg({ chart }: { chart: AgpChartData }) {
  return (
    <svg
      className="cgm-agp-svg"
      viewBox={`0 0 ${chart.width} ${chart.height}`}
      role="img"
      aria-label={chart.aria}
    >
      <rect
        x={chart.padL}
        y={chart.padT}
        width={chart.plotW}
        height={chart.plotH}
        fill="#ffffff"
        stroke="#d5dae0"
        strokeWidth={1}
      />
      <rect
        x={chart.padL}
        y={chart.y70}
        width={chart.plotW}
        height={Number((chart.yBottom - chart.y70).toFixed(1))}
        fill="rgba(220, 38, 38, 0.055)"
      />
      <rect
        x={chart.padL}
        y={chart.y180}
        width={chart.plotW}
        height={Number((chart.y70 - chart.y180).toFixed(1))}
        fill="rgba(22, 163, 74, 0.11)"
      />
      {chart.xTicks.map((t, i) => (
        <g key={`${t.min}-${i}`}>
          <line
            x1={t.x}
            y1={chart.padT}
            x2={t.x}
            y2={chart.yBottom}
            stroke="#e5e7eb"
            strokeWidth={1}
          />
          <text
            x={t.x}
            y={chart.yBottom + 18}
            textAnchor="middle"
            fontFamily="var(--font-mono), monospace"
            fontSize={11}
            fill="#4b5563"
          >
            {t.label}
          </text>
        </g>
      ))}
      {chart.yGuides.map((g) => (
        <g key={g.val}>
          {g.drawLine && (
            <line
              x1={chart.padL}
              y1={g.y}
              x2={chart.padL + chart.plotW}
              y2={g.y}
              stroke={g.color}
              strokeWidth={g.weight}
              strokeDasharray={g.dash || undefined}
            />
          )}
          <text
            x={chart.padL - 8}
            y={Number((g.y + g.dy).toFixed(1))}
            textAnchor="end"
            fontFamily="var(--font-mono), monospace"
            fontSize={10.5}
            fontWeight={g.bold ? 700 : 500}
            fill={g.bold ? "#166534" : "#4b5563"}
          >
            {g.val}
          </text>
        </g>
      ))}
      <text
        x={chart.padL - 8}
        y={12}
        textAnchor="end"
        fontFamily="var(--font-sans), sans-serif"
        fontSize={10}
        fontWeight={600}
        fill="#5b6675"
      >
        mg/dL
      </text>
      <text
        x={chart.padL + chart.plotW - 6}
        y={Number((chart.y180 + 13).toFixed(1))}
        textAnchor="end"
        fontFamily="var(--font-sans), sans-serif"
        fontSize={10}
        fontWeight={600}
        fill="#15803d"
      >
        Target 70–180
      </text>

      <path d={chart.outerRibbonPath} fill="#bae6fd" fillOpacity={0.62} />
      <path d={chart.p95Path} fill="none" stroke="#38bdf8" strokeWidth={1.1} strokeDasharray="3 2" />
      <path d={chart.p5Path} fill="none" stroke="#38bdf8" strokeWidth={1.1} strokeDasharray="3 2" />

      <path d={chart.iqrRibbonPath} fill="#3b82f6" fillOpacity={0.32} />
      <path d={chart.p75Path} fill="none" stroke="#2563eb" strokeWidth={1} strokeOpacity={0.7} />
      <path d={chart.p25Path} fill="none" stroke="#2563eb" strokeWidth={1} strokeOpacity={0.7} />

      <path
        d={chart.p50Path}
        fill="none"
        stroke="#1e3a8a"
        strokeWidth={2.6}
        strokeLinejoin="round"
        strokeLinecap="round"
      />

      <circle cx={chart.lastX} cy={chart.lastP50Y} r={3} fill="#1e3a8a" />
      <text
        x={chart.padL + chart.plotW + 4}
        y={Number((chart.lastP50Y + 3.5).toFixed(1))}
        fontFamily="var(--font-mono), monospace"
        fontSize={9.5}
        fontWeight={700}
        fill="#1e3a8a"
      >
        50%
      </text>
    </svg>
  );
}

function DailyTraceSvg({ day, yMax }: { day: DailyTraceCard; yMax: number }) {
  return (
    <svg
      className="cgm-day-svg"
      viewBox={`0 0 ${day.width} ${day.height}`}
      role="img"
      aria-label={day.aria}
    >
      <rect
        x={day.padL}
        y={day.padT}
        width={day.plotW}
        height={day.plotH}
        fill="#ffffff"
        stroke="#e5e7eb"
        strokeWidth={0.8}
      />
      <rect
        x={day.padL}
        y={day.y180}
        width={day.plotW}
        height={Number((day.y70 - day.y180).toFixed(1))}
        fill="rgba(22, 163, 74, 0.13)"
      />
      <line
        x1={day.padL}
        y1={day.y70}
        x2={day.padL + day.plotW}
        y2={day.y70}
        stroke="#16a34a"
        strokeWidth={0.7}
        strokeDasharray="2 2"
      />
      <line
        x1={day.padL}
        y1={day.y180}
        x2={day.padL + day.plotW}
        y2={day.y180}
        stroke="#16a34a"
        strokeWidth={0.7}
        strokeDasharray="2 2"
      />
      {yMax >= 250 && (
        <line
          x1={day.padL}
          y1={day.y250}
          x2={day.padL + day.plotW}
          y2={day.y250}
          stroke="#f59e0b"
          strokeWidth={0.6}
          strokeDasharray="2 2"
          strokeOpacity={0.7}
        />
      )}
      <line
        x1={day.xNoon}
        y1={day.padT}
        x2={day.xNoon}
        y2={day.yBot}
        stroke="#e5e7eb"
        strokeWidth={0.7}
      />
      {day.singlePoints.map((pt, idx) => (
        <circle key={`pt-${idx}`} cx={pt.cx} cy={pt.cy} r={1.8} fill={pt.color} />
      ))}
      {day.basePaths.map((d, idx) => (
        <path
          key={`seg-${idx}`}
          d={d}
          fill="none"
          stroke="#1e3a8a"
          strokeWidth={1.45}
          strokeLinejoin="round"
          strokeLinecap="round"
        />
      ))}
      {day.excursionRuns.map((run, idx) => (
        <path
          key={`exc-${idx}`}
          d={run.d}
          fill="none"
          stroke={run.color}
          strokeWidth={run.strokeWidth}
          strokeLinejoin="round"
          strokeLinecap="round"
        />
      ))}
      <text
        x={day.padL + 1}
        y={day.height - 2}
        fontFamily="var(--font-mono), monospace"
        fontSize={8}
        fill="#6b7280"
      >
        12a
      </text>
      <text
        x={day.xNoon}
        y={day.height - 2}
        textAnchor="middle"
        fontFamily="var(--font-mono), monospace"
        fontSize={8}
        fill="#6b7280"
      >
        12p
      </text>
      <text
        x={day.padL + day.plotW - 1}
        y={day.height - 2}
        textAnchor="end"
        fontFamily="var(--font-mono), monospace"
        fontSize={8}
        fill="#6b7280"
      >
        12a
      </text>
    </svg>
  );
}

export function CgmAgpCard({ ctx, recActions, afterHeader }: ReactCardProps) {
  const hosted = useInRecordViewer();
  const vm = useMemo(() => extractCgmAgpViewModel(ctx.bundle), [ctx.bundle]);

  const headerTags = ["Ambulatory Glucose Profile", vm.isSubsetted ? "Subsetted CGM" : "CGM"];
  const subtitle = (
    <div className="rec-ident">
      {hosted && vm.age != null && <span>Age {vm.age} at end of monitoring</span>}
      {!hosted && vm.patient?.birthDate && (
        <span>
          DOB {fmtDate(vm.patient.birthDate)}
          {vm.age != null ? ` (age ${vm.age})` : ""}
        </span>
      )}
      {vm.rangeText && <span>{vm.rangeText}</span>}
      {vm.device?.name && <span>{vm.device.name}</span>}
    </div>
  );

  const jumpItems: { id: string; label: string; count?: number }[] = [];
  if (vm.tirBands) jumpItems.push({ id: "tir", label: "Ranges" });
  jumpItems.push({ id: "agp", label: "24-hour profile" });
  if (vm.dailyGrid) {
    jumpItems.push({
      id: "daily",
      label: "Daily traces", count: vm.dailyGrid.days.length,
    });
  }
  jumpItems.push({ id: "details", label: "Sensor & source" });

  return (
    <>
      <RecordHeader
        tags={headerTags}
        title={vm.patient?.name || vm.heading}
        subtitle={subtitle}
        meta={ctx.label}
        recActions={recActions}
      />
      {afterHeader}
      <JumpNav items={jumpItems} />

      <div className="kpi-strip" id="summary">
        <div className="kpi-tile">
          <span className="k">Time in range</span>
          <span className="v">{vm.summary.tir ? vm.summary.tir.target.toFixed(1) + "%" : "—"}</span>
          <span className="d">70–180 mg/dL</span>
        </div>
        <div className="kpi-tile">
          <span className="k">Mean glucose</span>
          <span className="v">
            {vm.summary.meanMgdl != null ? `${vm.summary.meanMgdl.toFixed(1)} mg/dL` : "—"}
          </span>
          <span className="d">
            {vm.readings.length
              ? `${fmtInt(vm.readings.length)} readings${vm.minMgdl != null && vm.maxMgdl != null ? ` · ${vm.minMgdl}–${vm.maxMgdl}` : ""}`
              : "LOINC 97507-8"}
          </span>
        </div>
        <div className="kpi-tile">
          <span className="k">GMI</span>
          <span className="v">
            {vm.summary.gmiPct != null ? `${vm.summary.gmiPct.toFixed(1)}%` : "—"}
          </span>
          <span className="d">{vm.gmiCue}</span>
        </div>
        <div className="kpi-tile">
          <span className="k">Variability (CV)</span>
          <span className="v">
            {vm.summary.cvPct != null ? `${vm.summary.cvPct.toFixed(1)}%` : "—"}
          </span>
          <span className="d">{vm.cvCue}</span>
        </div>
        <div className="kpi-tile">
          <span className="k">{vm.summary.sensorActivePct != null ? "Sensor active" : "Days of wear"}</span>
          <span className="v">{vm.wearVal}</span>
          <span className="d">{vm.wearSub}</span>
        </div>
        <QrCardKpiTile
          cardBytes={ctx.cardBytes}
          bundleBytes={ctx.bundleBytes}
          qrVersion={ctx.qrVersion}
          linkedKpi={ctx.linkedKpi}
        />
      </div>

      {vm.summary.calculated.length > 0 && (
        <p className="note">Calculated from the included readings — {vm.summary.calculated.join(", ")}.</p>
      )}
      {vm.summary.incompleteRanges && (
        <p className="notice">Incomplete or invalid glucose ranges. Inspect the original components in FHIR.</p>
      )}

      {vm.tirBands && (
        <section id="tir">
          <h2>Time in Ranges (ADA / ATTD)</h2>
          <p className="note">Durations are daily equivalents. Reference targets may differ from individual goals.</p>
          <div className="viz-card">
            <div className="cgm-tir-bar" role="img" aria-label={vm.tirBarAria}>
              {vm.tirBands
                .filter((b) => b.pct > 0)
                .map((b) => (
                  <span
                    key={b.label}
                    style={{ width: `${b.pct}%`, background: b.color }}
                    title={`${b.label} (${b.range}) ${b.pct.toFixed(1)}%`}
                  />
                ))}
            </div>
            <div className="cgm-tir-grid">
              {vm.tirBands.map((b) => (
                <div key={b.label} className="cgm-tir-item">
                  <span className="cgm-tir-top">
                    <i className="cgm-swatch" style={{ background: b.color }} />
                    {b.label}
                  </span>
                  <span className="cgm-tir-meta">{b.range}</span>
                  <span className="cgm-tir-val">{b.pct.toFixed(1)}%</span>
                  <span className="cgm-tir-meta">{b.hoursMin}</span>
                  <span className="cgm-tir-meta">
                    {b.target} ({b.status})
                  </span>
                </div>
              ))}
            </div>
          </div>
        </section>
      )}

      <section id="agp">
        <h2>24-Hour Ambulatory Glucose Profile (AGP)</h2>
        <div className="viz-card">
          {vm.agpChart ? (
            <div className="viz-scroll" role="region" aria-label="24-hour profile by sensor time" tabIndex={0}>
              <AgpChartSvg chart={vm.agpChart} />
            </div>
          ) : (
            <p className="prose">{vm.agpEmptyReason}</p>
          )}
          {vm.agpChart && <p className="viz-scroll-hint">Scroll horizontally to see all 24 hours.</p>}
          {vm.agpChart && <div className="viz-legend cgm-agp-legend">
            <span className="cgm-agp-lg">
              <i className="cgm-lg-line" />
              50th percentile (median)
            </span>
            <span className="cgm-agp-lg">
              <i className="cgm-lg-iqr" />
              25th–75th percentile (IQR)
            </span>
            <span className="cgm-agp-lg">
              <i className="cgm-lg-outer" />
              5th–95th percentile
            </span>
            <span className="cgm-agp-lg">
              <i className="cgm-lg-target" />
              Target range (70–180 mg/dL)
            </span>
          </div>}
        </div>
      </section>

      {vm.dailyGrid && (
        <section id="daily">
          <h2>
            Daily glucose traces ({vm.dailyGrid.days.length}{" "}
            {vm.dailyGrid.days.length === 1 ? "day" : "days"})
          </h2>
          <p className="note">
            Each panel spans midnight to midnight (local sensor time) on a shared{" "}
            {vm.dailyGrid.yMin}–{vm.dailyGrid.yMax} mg/dL scale. Shaded green = 70–180 mg/dL target;
            red segments highlight readings &lt;70 mg/dL; amber highlights &gt;180 mg/dL.
          </p>
          <div className="cgm-day-grid">
            {vm.dailyGrid.days.map((day) => (
              <article key={day.date} className="cgm-day-card">
                <div className="cgm-day-head">
                  <strong>
                    {day.weekday}, {day.shortDate}
                  </strong>
                  <span className={`pill ${day.badgeClass} mono`}>TIR {day.tirPct}%</span>
                </div>
                <DailyTraceSvg day={day} yMax={vm.dailyGrid!.yMax} />
                <div className="cgm-day-foot">
                  <span className="mono">
                    Mean <b>{day.mean}</b> · {day.minV}–{day.maxV}
                  </span>
                  <span className="cgm-day-flags">
                    {day.hypoCount > 0 && <span className="cgm-flag-low">Low &lt;70</span>}
                    {day.hyperCount > 0 && <span className="cgm-flag-high">High &gt;180</span>}
                  </span>
                </div>
              </article>
            ))}
          </div>
        </section>
      )}

      <section id="details">
        <h2>Sensor &amp; fidelity details</h2>
        <div className="info-callout">
          {vm.isSubsetted ? (
            <>
              <b>Subsetted CGM card:</b> carries {fmtInt(vm.readings.length)} individual
              interstitial glucose readings (LOINC <code>99504-3</code>) alongside HL7 CGM IG
              summary observations; open the linked record (if attached) for the complete unthinned
              history.
            </>
          ) : (
            <>
              <b>CGM readings included:</b> {fmtInt(vm.readings.length)} individual interstitial
              glucose readings (LOINC <code>99504-3</code>) are encoded as FHIR{" "}
              <code>Observation</code> resources alongside HL7 CGM IG summary observations.
            </>
          )}
        </div>
        <dl className="facts">
          {vm.factRows.map(([k, v]) => (
            <div key={k}>
              <dt>{k}</dt>
              <dd>{v}</dd>
            </div>
          ))}
        </dl>
      </section>
    </>
  );
}

export const cgmAgpCard: ReactCardPlugin = {
  id: "cgm-agp",
  label: "CGM / AGP",
  canRender: scoreCgmAgp,
  hasDayPanel: false,
  css: CSS,
  downloadName: (ctx) => `cgm-agp-${extractCgmAgpMeta(ctx.bundle).slug}.fhir.json`,
  shareCaption: (ctx) => {
    const { slug, rangeText } = extractCgmAgpMeta(ctx.bundle);
    return {
      caption: `CGM Ambulatory Glucose Profile${rangeText ? ` (${rangeText})` : ""}`,
      filename: `cgm-agp-${slug}-qr.png`,
    };
  },
  Component: CgmAgpCard,
};
