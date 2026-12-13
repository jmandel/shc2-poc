/**
 * web/components/cards/BpSmbpCard.tsx — Declarative React 19 Home Blood Pressure (SMBP) Card.
 */
import { fmtDate, fmtDateRange, fmtInt, fmtShortDate } from "../../core/viewer/fhir-helpers.ts";
import {
  classifyAccAha,
  extractBpSmbpViewModel,
  scoreBpSmbp,
  type BpAverage,
  type BpGoal,
  type BpReading,
} from "../../core/viewer/view-models/bp-smbp.ts";
import { JumpNav, QrCardKpiTile, RecordHeader } from "./CardPrimitives.tsx";
import { SourceEntries } from "./SourceEntries.tsx";
import type { ReactCardPlugin, ReactCardProps } from "./registry.ts";

/* ---------- Declarative SVG 90-day BP Trend Chart ---------- */

function BpTrendChart({
  readings,
  goal,
  overall,
}: {
  readings: BpReading[];
  goal: BpGoal | null;
  overall: BpAverage | null;
}) {
  if (readings.length === 0) {
    return (
      <div className="viz-card bp-chart">
        <p className="note">No blood pressure readings recorded in this Bundle.</p>
      </div>
    );
  }

  const W = 760;
  const H = 290;
  const padL = 48;
  const padR = 78;
  const padT = 18;
  const padB = 38;
  const plotW = W - padL - padR;
  const plotH = H - padT - padB;

  const minSys = Math.min(...readings.map((r) => r.sys));
  const maxSys = Math.max(...readings.map((r) => r.sys));
  const minDia = Math.min(...readings.map((r) => r.dia));
  const maxDia = Math.max(...readings.map((r) => r.dia));

  const yMin = Math.max(40, Math.floor((Math.min(minDia, 60) - 8) / 10) * 10);
  const yMax = Math.max(185, Math.ceil((Math.max(maxSys, goal?.sysMax ?? 140) + 12) / 10) * 10);

  const yAt = (v: number) => padT + ((yMax - v) / (yMax - yMin)) * plotH;

  const t0 = readings[0]!.epochMin;
  const t1 = readings[readings.length - 1]!.epochMin;
  const spanMin = Math.max(1, t1 - t0);
  const spanDays = Math.max(1, Math.round(spanMin / 1440) + 1);
  const xAt = (epochMin: number) =>
    readings.length === 1 ? padL + plotW / 2 : padL + ((epochMin - t0) / spanMin) * plotW;

  const bands = [
    { yTop: yMax, yBot: 180, fill: "url(#bp-crisis-hatch)", label: "Crisis ≥180", labelColor: "#991b1b" },
    { yTop: Math.min(180, yMax), yBot: 140, fill: "#fef2f2", label: "Stage 2 ≥140", labelColor: "#991b1b" },
    { yTop: 140, yBot: 130, fill: "#fff7ed", label: "Stage 1 ≥130", labelColor: "#9a3412" },
    { yTop: 130, yBot: 120, fill: "#fefce8", label: "Elev ≥120", labelColor: "#854d0e" },
    { yTop: 120, yBot: yMin, fill: "#f0f9ff", label: "Normal <120", labelColor: "#094D80" },
  ].filter((b) => b.yTop > b.yBot && b.yTop > yMin && b.yBot < yMax);

  const yTicks: number[] = [];
  const step = yMax - yMin > 160 ? 30 : 20;
  for (let v = Math.ceil(yMin / step) * step; v <= yMax; v += step) yTicks.push(v);
  for (const key of [80, 90, 120, 130, 140, 180]) {
    if (key >= yMin && key <= yMax && !yTicks.includes(key)) yTicks.push(key);
  }
  yTicks.sort((a, b) => a - b);

  // Honest gap-aware polyline segments (break across gaps > 4 days, or > 36h for <=14d logs)
  const gapThresholdMin = spanDays <= 14 ? 36 * 60 : 4 * 1440;
  const sysSegs: string[][] = [];
  const diaSegs: string[][] = [];
  let curSys: string[] = [];
  let curDia: string[] = [];

  for (let i = 0; i < readings.length; i++) {
    const r = readings[i]!;
    if (i > 0 && r.epochMin - readings[i - 1]!.epochMin > gapThresholdMin) {
      if (curSys.length > 0) sysSegs.push(curSys);
      if (curDia.length > 0) diaSegs.push(curDia);
      curSys = [];
      curDia = [];
    }
    const x = xAt(r.epochMin).toFixed(1);
    curSys.push(`${x},${yAt(r.sys).toFixed(1)}`);
    curDia.push(`${x},${yAt(r.dia).toFixed(1)}`);
  }
  if (curSys.length > 0) sysSegs.push(curSys);
  if (curDia.length > 0) diaSegs.push(curDia);

  const dense = readings.length > 75;
  const rSys = dense ? 2.4 : 3.4;
  const rDia = dense ? 2.1 : 3.0;

  const tickCount = Math.min(6, Math.max(2, readings.length));
  const xTicks: { x: number; lbl: string; anchor: "start" | "end" | "middle" }[] = [];
  const seenLabels = new Set<string>();
  for (let i = 0; i < tickCount; i++) {
    const frac = tickCount === 1 ? 0.5 : i / (tickCount - 1);
    const tVal = t0 + frac * spanMin;
    const x = padL + frac * plotW;
    const dStr = new Date(Math.floor(tVal / 1440) * 86_400_000).toISOString().slice(0, 10);
    const lbl = fmtShortDate(dStr);
    if (seenLabels.has(lbl)) continue;
    seenLabels.add(lbl);
    xTicks.push({
      x,
      lbl,
      anchor: i === 0 ? "start" : i === tickCount - 1 ? "end" : "middle",
    });
  }

  const ariaSummary = `Blood pressure trend chart across ${readings.length} readings over ${spanDays} days (${fmtDateRange(readings[0]!.dateYmd, readings[readings.length - 1]!.dateYmd)}). Systolic range ${minSys} to ${maxSys} mmHg, diastolic range ${minDia} to ${maxDia} mmHg${overall ? `, overall average ${overall.sys}/${overall.dia} mmHg` : ""}.`;

  return (
    <div className="viz-card bp-chart">
      <div className="viz-head">
        <span className="bp-chart-title">
          Systolic &amp; Diastolic Trend ({readings.length} readings · {spanDays}d)
        </span>
        <span className="bp-chart-range mono">
          Sys {minSys}–{maxSys} · Dia {minDia}–{maxDia} mmHg
        </span>
      </div>
      <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label={ariaSummary}>
        <defs>
          <pattern
            id="bp-crisis-hatch"
            width={8}
            height={8}
            patternUnits="userSpaceOnUse"
            patternTransform="rotate(45)"
          >
            <rect width={8} height={8} fill="#fee2e2" />
            <line x1={0} y1={0} x2={0} y2={8} stroke="#dc2626" strokeWidth={1.5} strokeOpacity={0.35} />
          </pattern>
        </defs>
        <rect x={padL} y={padT} width={plotW} height={plotH} fill="#ffffff" stroke="#cbd5e1" />

        {bands.map((b) => {
          const top = yAt(Math.min(b.yTop, yMax));
          const bot = yAt(Math.max(b.yBot, yMin));
          const h = Math.max(0, bot - top);
          const mid = top + h / 2;
          return (
            <g key={b.label}>
              <rect
                x={padL}
                y={Number(top.toFixed(1))}
                width={plotW}
                height={Number(h.toFixed(1))}
                fill={b.fill}
              />
              {h >= 12 && (
                <text
                  x={Number((padL + plotW + 6).toFixed(1))}
                  y={Number((mid + 3.5).toFixed(1))}
                  fontSize={10}
                  fontWeight={600}
                  fill={b.labelColor}
                  fontFamily="var(--font-sans, sans-serif)"
                >
                  {b.label}
                </text>
              )}
            </g>
          );
        })}

        {yTicks.map((v) => {
          const y = Number(yAt(v).toFixed(1));
          const isThresh = v === 140 || v === 130 || v === 120 || v === 180 || v === 80;
          const stroke =
            v === 180
              ? "#b91c1c"
              : v === 140
                ? "#dc2626"
                : v === 130
                  ? "#d97706"
                  : v === 80
                    ? "#0e7c7b"
                    : "#cbd5e1";
          const showTick = v % 20 === 0 || v === 130;
          return (
            <g key={v}>
              <line
                x1={padL}
                y1={y}
                x2={padL + plotW}
                y2={y}
                stroke={stroke}
                strokeWidth={isThresh ? 1 : 0.75}
                strokeOpacity={isThresh ? 0.75 : 0.45}
                strokeDasharray={isThresh ? "4 3" : undefined}
              />
              {showTick && (
                <text
                  x={padL - 7}
                  y={Number((yAt(v) + 3.5).toFixed(1))}
                  textAnchor="end"
                  fontSize={10.5}
                  fill="#4B5563"
                  fontFamily="var(--font-mono, monospace)"
                >
                  {v}
                </text>
              )}
            </g>
          );
        })}

        {goal?.sysMax != null && goal.sysMax >= yMin && goal.sysMax <= yMax && (
          <line
            x1={padL}
            y1={Number(yAt(goal.sysMax).toFixed(1))}
            x2={padL + plotW}
            y2={Number(yAt(goal.sysMax).toFixed(1))}
            stroke="#094D80"
            strokeWidth={1.6}
            strokeDasharray="6 3"
          />
        )}
        {goal?.diaMax != null && goal.diaMax >= yMin && goal.diaMax <= yMax && (
          <line
            x1={padL}
            y1={Number(yAt(goal.diaMax).toFixed(1))}
            x2={padL + plotW}
            y2={Number(yAt(goal.diaMax).toFixed(1))}
            stroke="#0e7c7b"
            strokeWidth={1.4}
            strokeDasharray="6 3"
          />
        )}

        {sysSegs
          .filter((s) => s.length >= 2)
          .map((s, idx) => (
            <polyline
              key={`sys-${idx}`}
              fill="none"
              stroke="#094D80"
              strokeWidth={1.75}
              points={s.join(" ")}
            />
          ))}
        {diaSegs
          .filter((s) => s.length >= 2)
          .map((s, idx) => (
            <polyline
              key={`dia-${idx}`}
              fill="none"
              stroke="#0E7C7B"
              strokeWidth={1.5}
              strokeDasharray="5 3"
              points={s.join(" ")}
            />
          ))}

        {readings.map((r) => {
          const x = xAt(r.epochMin);
          const ys = yAt(r.sys);
          const yd = yAt(r.dia);
          const isCrisis = r.sys >= 180 || r.dia >= 120;
          const isHigh = r.sys >= 140 || r.dia >= 90;
          const sysStroke = isCrisis ? "#991b1b" : isHigh ? "#b91c1c" : "#094D80";
          const sysFill = r.period === "AM" ? "#ffffff" : sysStroke;
          return (
            <g key={r.id}>
              <line
                x1={Number(x.toFixed(1))}
                y1={Number(ys.toFixed(1))}
                x2={Number(x.toFixed(1))}
                y2={Number(yd.toFixed(1))}
                stroke="#94a3b8"
                strokeWidth={dense ? 0.8 : 1.1}
                strokeOpacity={0.55}
              />
              {r.period === "PM" ? (
                <rect
                  x={Number((x - rSys).toFixed(1))}
                  y={Number((ys - rSys).toFixed(1))}
                  width={Number((rSys * 2).toFixed(1))}
                  height={Number((rSys * 2).toFixed(1))}
                  fill={sysFill}
                  stroke={sysStroke}
                  strokeWidth={1.3}
                />
              ) : (
                <circle
                  cx={Number(x.toFixed(1))}
                  cy={Number(ys.toFixed(1))}
                  r={rSys}
                  fill={sysFill}
                  stroke={sysStroke}
                  strokeWidth={1.4}
                />
              )}
              <polygon
                points={`${x.toFixed(1)},${(yd - rDia).toFixed(1)} ${(x + rDia).toFixed(1)},${(yd + rDia).toFixed(1)} ${(x - rDia).toFixed(1)},${(yd + rDia).toFixed(1)}`}
                fill="#0E7C7B"
              />
              {r.irregularPulse && (
                <circle
                  cx={Number(x.toFixed(1))}
                  cy={Number(ys.toFixed(1))}
                  r={rSys + 3.5}
                  fill="none"
                  stroke="#b91c1c"
                  strokeWidth={1.6}
                  strokeDasharray="2 1.5"
                />
              )}
            </g>
          );
        })}

        <line x1={padL} y1={padT + plotH} x2={padL + plotW} y2={padT + plotH} stroke="#64748b" />
        <text
          x={12}
          y={padT + plotH / 2}
          transform={`rotate(-90 12 ${padT + plotH / 2})`}
          textAnchor="middle"
          fontSize={10.5}
          fontWeight={600}
          fill="#4B5563"
          fontFamily="var(--font-sans, sans-serif)"
        >
          mmHg
        </text>

        {xTicks.map((t) => (
          <g key={t.lbl}>
            <line
              x1={Number(t.x.toFixed(1))}
              y1={padT + plotH}
              x2={Number(t.x.toFixed(1))}
              y2={padT + plotH + 4}
              stroke="#94a3b8"
            />
            <text
              x={Number(t.x.toFixed(1))}
              y={H - 12}
              textAnchor={t.anchor}
              fontSize={10.5}
              fill="#4B5563"
              fontFamily="var(--font-mono, monospace)"
            >
              {t.lbl}
            </text>
          </g>
        ))}
      </svg>
      <div className="viz-legend" aria-label="Chart legend">
        <span className="bp-leg">
          <i className="bp-dot-am" /> Systolic (AM)
        </span>
        <span className="bp-leg">
          <i className="bp-dot-pm" /> Systolic (PM)
        </span>
        <span className="bp-leg">
          <i className="bp-dot-dia" /> Diastolic
        </span>
        <span className="bp-leg">
          <i className="bp-dot-hi" /> Stage 2 / Crisis (≥140/90)
        </span>
        <span className="bp-leg">
          <i className="bp-dot-irreg" /> Irregular pulse
        </span>
        {goal?.sysMax != null && (
          <span className="bp-leg">
            <i className="bp-dot-goal" /> Goal (&lt;{goal.sysMax}/{goal.diaMax ?? "—"})
          </span>
        )}
      </div>
    </div>
  );
}

/* ---------- Helper Subcomponents ---------- */

function AmPmWindowCard({
  avg,
  title,
  windowDesc,
}: {
  avg: BpAverage | null;
  title: string;
  windowDesc: string;
}) {
  if (!avg) {
    return (
      <div className="bp-ampm-card">
        <div className="bp-ampm-head">
          <span className="bp-ampm-k">{title}</span>
        </div>
        <div className="bp-ampm-v">Not recorded</div>
        <p className="bp-ampm-meta">{windowDesc}</p>
      </div>
    );
  }
  const cls = classifyAccAha(avg.sys, avg.dia);
  const cleanNote = avg.note
    ? avg.note
        .replace(/\s*\(\d{2}:\d{2}\s*[–-]\s*\d{2}:\d{2}\)/g, "")
        .replace(/\s{2,}/g, " ")
        .trim()
    : "";

  return (
    <div className="bp-ampm-card">
      <div className="bp-ampm-head">
        <span className="bp-ampm-k">{title}</span>
        {avg.derived ? (
          <span className="pill pill-derived">codec-derived</span>
        ) : avg.viewerEstimated ? (
          <span className="pill pill-derived">viewer est.</span>
        ) : null}
      </div>
      <div className="bp-ampm-v">
        {avg.sys}/{avg.dia}{" "}
        <small style={{ fontSize: "var(--fs-sm)", fontWeight: 500, color: "var(--fg-2)" }}>mmHg</small>{" "}
        <span className={`bp-stage-pill bp-stage-${cls.sev}`}>{cls.short}</span>
      </div>
      <p className="bp-ampm-meta">
        {windowDesc}
        {avg.hr != null ? ` · Mean HR ${avg.hr}/min` : ""}
        {cleanNote ? ` · ${cleanNote}` : ""}
      </p>
    </div>
  );
}

function BpReadingRow({ r }: { r: BpReading }) {
  const cls = classifyAccAha(r.sys, r.dia);
  const contextBits = [r.arm, r.position, r.cuff ? `${r.cuff} cuff` : ""].filter(Boolean).join(" · ");
  return (
    <tr>
      <th scope="row" className="mono">
        {r.dateYmd || "Not recorded"}
        {r.timeHm ? ` ${r.timeHm}` : ""}
        <span className="bp-period-tag">{r.period}</span>
      </th>
      <td data-label="BP (mmHg)">
        <span className="bp-val">
          {r.sys}/{r.dia}
        </span>{" "}
        <span className={`bp-badge bp-stage-${cls.sev}`}>{cls.short}</span>
      </td>
      <td data-label="Pulse">
        {r.hr != null ? (
          <>
            <span className="mono">{r.hr} /min</span>
            {r.irregularPulse && (
              <>
                {" "}
                <span className="bp-irreg">⚠ Irregular</span>
              </>
            )}
          </>
        ) : r.irregularPulse ? (
          <span className="bp-irreg">⚠ Irregular</span>
        ) : (
          "Not recorded"
        )}
      </td>
      <td data-label="Arm & Technique">{contextBits || "Not recorded"}</td>
      <td data-label="Note">{r.note || "—"}</td>
    </tr>
  );
}

/* ---------- Scoped Styles (.bp-*) ---------- */

const CSS = `
@media (min-width:22rem) and (max-width:40rem) {
  #bp-readings .tablewrap.stacks tbody tr { display:grid; grid-template-columns:repeat(2,minmax(0,1fr)); column-gap:12px; }
  #bp-readings .tablewrap.stacks tbody th, #bp-readings .tablewrap.stacks td[data-label*="Note"] { grid-column:1 / -1; }
  #bp-readings .tablewrap.stacks tbody td { min-width:0; overflow-wrap:anywhere; white-space:normal; }
}
.bp-stage-pill { display: inline-flex; align-items: center; gap: 5px; font-size: var(--fs-xs); font-weight: 700; border-radius: var(--radius-pill); padding: 2px 10px; border: 1.5px solid var(--border-strong); }
.bp-stage-crisis { background: #fee2e2; border-color: #b91c1c; color: #7f1d1d; }
.bp-stage-stage2 { background: #fef2f2; border-color: #dc2626; color: #991b1b; }
.bp-stage-stage1 { background: #fff7ed; border-color: #d97706; color: #9a3412; }
.bp-stage-elev { background: #fefce8; border-color: #ca8a04; color: #854d0e; }
.bp-stage-normal { background: #ecfdf5; border-color: #0f766e; color: #115e59; }
.bp-stage-unk { background: var(--bg-alt); border-color: var(--border-strong); color: var(--fg-2); }

.bp-alerts { display: grid; grid-template-columns: repeat(auto-fit,minmax(min(100%,22rem),1fr)); gap: 8px; margin: 8px 0; }
.bp-alerts .callout-banner { margin: 0; border-radius: 6px; padding: 8px 12px; }
.bp-alert-title { margin: 0; font-size: var(--fs-sm); font-weight: 700; color: var(--fg-1); }
.bp-alert-sub { margin: 0.25rem 0 0; font-size: var(--fs-sm); color: var(--fg-2); }

.bp-ampm-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 14rem), 1fr)); gap: var(--space-3); margin: var(--space-3) 0; }
.bp-ampm-card { padding: 8px 12px; border: 1px solid var(--border); border-radius: 6px; background: var(--surface); min-width: 0; }
.bp-ampm-head { display: flex; justify-content: space-between; align-items: baseline; gap: var(--space-2); flex-wrap: wrap; }
.bp-ampm-k { font-size: var(--fs-xs); font-weight: 700; text-transform: uppercase; letter-spacing: 0.04em; color: var(--fg-2); }
.bp-ampm-v { font-size: var(--fs-lg); font-weight: 700; font-family: var(--font-mono); font-variant-numeric: tabular-nums; color: var(--fg-1); margin: 0.2rem 0; }
.bp-ampm-meta { font-size: var(--fs-xs); color: var(--fg-2); margin: 0; }

.bp-chart-title { font-size: var(--fs-sm); font-weight: 700; color: var(--fg-1); }
.bp-chart-range { font-size: var(--fs-xs); color: var(--fg-2); font-variant-numeric: tabular-nums; }
.bp-chart svg { display: block; width: 100%; height: auto; }
.bp-leg { display: inline-flex; align-items: center; gap: 0.35rem; }
.bp-dot-am { width: 9px; height: 9px; border-radius: 50%; border: 2px solid #094D80; background: #fff; display: inline-block; }
.bp-dot-pm { width: 9px; height: 9px; background: #094D80; display: inline-block; }
.bp-dot-dia { width: 0; height: 0; border-left: 5px solid transparent; border-right: 5px solid transparent; border-bottom: 9px solid #0E7C7B; display: inline-block; }
.bp-dot-hi { width: 9px; height: 9px; border-radius: 50%; background: #b91c1c; display: inline-block; }
.bp-dot-irreg { width: 11px; height: 11px; border-radius: 50%; border: 2px dashed #b91c1c; display: inline-block; }
.bp-dot-goal { width: 14px; height: 0; border-top: 2px dashed #094D80; display: inline-block; }

.bp-val { font-family: var(--font-mono); font-weight: 700; font-variant-numeric: tabular-nums; white-space: nowrap; }
.bp-badge { display: inline-block; font-size: 0.72rem; font-weight: 700; padding: 1px 6px; border-radius: var(--radius-sm); margin-left: 4px; vertical-align: middle; }
.bp-irreg { display: inline-block; font-size: 0.72rem; font-weight: 700; padding: 1px 6px; border-radius: var(--radius-sm); background: #fee2e2; color: #7f1d1d; border: 1px solid #dc2626; }
.bp-period-tag { display: inline-block; font-size: 0.7rem; font-weight: 700; padding: 0 5px; border-radius: 3px; background: var(--bg-alt); border: 1px solid var(--border); color: var(--fg-2); margin-left: 4px; }
`;

/* ---------- Main Card Component ---------- */

function BpSmbpCardView({ ctx, recActions, afterHeader }: ReactCardProps) {
  const vm = extractBpSmbpViewModel(ctx.bundle);

  const hasCrisisAlert = vm.crisisReadings.length > 0 || vm.stageCode === "hypertensive-crisis";
  const hasStage2Alert = !hasCrisisAlert && (vm.stageCode === "stage-2-hypertension" || vm.stage2Readings.length > 0);
  const hasIrregAlert = vm.irregReadings.length > 0;
  const hasNormalBanner = !hasCrisisAlert && !hasStage2Alert && !hasIrregAlert && vm.stageCode === "normal" && vm.overall != null;
  const hasAnyAlert = hasCrisisAlert || hasStage2Alert || hasIrregAlert || hasNormalBanner;

  const crisisPeak =
    vm.crisisReadings.length > 0
      ? vm.crisisReadings.reduce((a, b) => (b.sys > a.sys ? b : a), vm.crisisReadings[0]!)
      : undefined;
  const stage2Peak =
    vm.stage2Readings.length > 0
      ? vm.stage2Readings.reduce((a, b) => (b.sys > a.sys ? b : a), vm.stage2Readings[0]!)
      : undefined;
  const isAvgS2 = vm.stageCode === "stage-2-hypertension";

  const hasWho = Boolean(vm.birthDate || vm.gender || vm.spanText);
  const hasAmPm = Boolean(vm.amAvg || vm.pmAvg);

  const jumpItems: { id: string; label: string; count?: number }[] = [];
  jumpItems.push({ id: "bp-trend", label: "Trend" });
  if (hasAmPm) jumpItems.push({ id: "bp-ampm", label: "AM / PM" });
  jumpItems.push({ id: "bp-readings", label: "Readings", count: vm.readings.length });
  if (vm.unmapped.length > 0) jumpItems.push({ id: "bp-other", label: "Other observations", count: vm.unmapped.length });
  jumpItems.push({ id: "bp-provenance", label: "Device & source" });

  const descReadings = [...vm.readings].reverse();
  const recentLimit = 30;
  const primaryRows = descReadings.slice(0, recentLimit);
  const olderRows = descReadings.slice(recentLimit);

  return (
    <>
      <RecordHeader
        tags={vm.patientName ? ["Home Blood Pressure Log · SMBP"] : ["SMBP"]}
        title={vm.patientName || vm.title}
        subtitle={
          <>
            <p className="codec-head-tags">
              <span className={`bp-stage-pill bp-stage-${vm.stage.sev}`}>
                {vm.stage.icon} {vm.stage.label}
              </span>
              {vm.provenanceTag && <span className="pill pill-derived">{vm.provenanceTag}</span>}
            </p>
            {hasWho && (
              <div className="rec-ident">
                {vm.birthDate && (
                  <span>
                    DOB <span className="mono">{vm.birthDate}</span>
                    {vm.age != null ? ` (${vm.age}y)` : ""}
                  </span>
                )}
                {vm.gender && <span>{vm.gender}</span>}
                {vm.spanText && <span>{vm.spanText}</span>}
              </div>
            )}
          </>
        }
        meta={ctx.label}
        recActions={recActions}
      />

      {afterHeader}
      <JumpNav items={jumpItems} />

      {hasAnyAlert && (
        <div className="bp-alerts">
          {hasCrisisAlert && (
            <div className="callout-banner callout-danger" role="alert">
              <p className="bp-alert-title">
                ▲▲ HYPERTENSIVE CRISIS READING RECORDED (≥180/120 mmHg)
              </p>
              <p className="bp-alert-sub">
                {vm.crisisReadings.length} crisis-range reading
                {vm.crisisReadings.length === 1 ? "" : "s"}
                {crisisPeak && (
                  <>
                     · Highest systolic{" "}
                    <strong className="mono">
                      {crisisPeak.sys}/{crisisPeak.dia} mmHg
                    </strong>{" "}
                    on {fmtDate(crisisPeak.dateYmd)}
                  </>
                )}
                . Prompt clinical evaluation warranted.
              </p>
            </div>
          )}

          {hasStage2Alert && (
            <div className={`callout-banner ${isAvgS2 ? "callout-danger" : "callout-warn"}`} role="alert">
              <p className="bp-alert-title">
                ⚠{" "}
                {isAvgS2
                  ? "STAGE 2 HYPERTENSION AVERAGE (≥140/90 mmHg)"
                  : `${vm.stage2Readings.length} STAGE 2-RANGE READING${vm.stage2Readings.length === 1 ? "" : "S"} (≥140/90 mmHg)`}
              </p>
              <p className="bp-alert-sub">
                {vm.overall && (
                  <>
                    Overall mean{" "}
                    <strong className="mono">
                      {vm.overall.sys}/{vm.overall.dia} mmHg
                    </strong>
                  </>
                )}
                {stage2Peak && (
                  <>
                    {" "}
                    · Highest systolic{" "}
                    <strong className="mono">
                      {stage2Peak.sys}/{stage2Peak.dia} mmHg
                    </strong>{" "}
                    ({fmtDate(stage2Peak.dateYmd)})
                  </>
                )}
                {vm.goal?.sysMax != null && (
                  <>
                    {" "}
                    · Goal &lt;{vm.goal.sysMax}/{vm.goal.diaMax ?? "—"} mmHg
                  </>
                )}
                .
              </p>
            </div>
          )}

          {hasIrregAlert && (
            <div className="callout-banner callout-warn" role="alert">
              <p className="bp-alert-title">
                ⚠ IRREGULAR PULSE DETECTED ({vm.irregReadings.length} reading
                {vm.irregReadings.length === 1 ? "" : "s"})
              </p>
              <p className="bp-alert-sub">
                Monitor flagged irregular pulse on{" "}
                {vm.irregReadings
                  .slice(-4)
                  .map((r) => fmtShortDate(r.dateYmd))
                  .join(", ")}
                {vm.irregReadings.length > 4 ? ` (+${vm.irregReadings.length - 4} earlier)` : ""}.
                Consider ECG rhythm evaluation if clinically indicated.
              </p>
            </div>
          )}

          {hasNormalBanner && vm.overall && (
            <div className="callout-banner callout-ok" role="status">
              <p className="bp-alert-title">
                ✓ NORMAL HOME BLOOD PRESSURE AVERAGE (&lt;120/80 mmHg)
              </p>
              <p className="bp-alert-sub">
                Overall mean{" "}
                <strong className="mono">
                  {vm.overall.sys}/{vm.overall.dia} mmHg
                </strong>{" "}
                across {vm.readings.length} readings with no crisis readings or irregular pulse flags.
              </p>
            </div>
          )}
        </div>
      )}

      <div className="kpi-strip" id="bp-summary">
        {vm.overall ? (
          <div className="kpi-tile">
            <span className="k">Overall Average</span>
            <span className="v mono">
              {vm.overall.sys}/{vm.overall.dia}
            </span>
            <span className="d">
              mmHg{vm.overall.hr != null ? ` · HR ${vm.overall.hr}/min` : ""} ·{" "}
              {vm.overall.derived
                ? "ACC/AHA 2017 · codec-derived"
                : vm.overall.viewerEstimated
                  ? "Viewer estimate (non-diagnostic)"
                  : "LOINC 96607-7"}
            </span>
          </div>
        ) : (
          <div className="kpi-tile">
            <span className="k">Overall Average</span>
            <span className="v">Not recorded</span>
            <span className="d">No readings</span>
          </div>
        )}

        {vm.recent7d && (
          <div className="kpi-tile">
            <span className="k">Last 7 days</span>
            <span className="v mono">
              {vm.recent7d.sys}/{vm.recent7d.dia}
            </span>
            <span className="d">
              mmHg
              {vm.overall != null
                ? ` (${vm.recent7d.sys - vm.overall.sys >= 0 ? "+" : ""}${vm.recent7d.sys - vm.overall.sys} sys vs overall)`
                : ""}
            </span>
          </div>
        )}

        {vm.goal && (vm.goal.sysMax != null || vm.goal.diaMax != null) ? (
          <div className="kpi-tile">
            <span className="k">Target Goal</span>
            <span className="v mono">
              &lt;{vm.goal.sysMax ?? "—"}/{vm.goal.diaMax ?? "—"}
            </span>
            <span className="d">
              {vm.atGoalPct != null && vm.atGoalCount != null
                ? `${vm.atGoalPct}% of readings at goal (${vm.atGoalCount}/${vm.readings.length})`
                : "mmHg target"}
            </span>
          </div>
        ) : (
          <div className="kpi-tile">
            <span className="k">Readings</span>
            <span className="v">{fmtInt(vm.readings.length)}</span>
            <span className="d">
              {vm.distinctDays > 0
                ? `Across ${vm.distinctDays} day${vm.distinctDays === 1 ? "" : "s"}`
                : "LOINC 85354-9"}
            </span>
          </div>
        )}

        <QrCardKpiTile
          cardBytes={ctx.cardBytes}
          bundleBytes={ctx.bundleBytes}
          qrVersion={ctx.qrVersion}
          linkedKpi={ctx.linkedKpi}
        />
      </div>

      <section id="bp-trend">
        <h2>Blood Pressure Trend</h2>
        <BpTrendChart readings={vm.readings} goal={vm.goal} overall={vm.overall} />
      </section>

      {hasAmPm && (
        <section id="bp-ampm">
          <h2>Morning (AM) vs. Evening (PM) Averages</h2>
          <div className="bp-ampm-grid">
            <AmPmWindowCard avg={vm.amAvg} title="Morning (AM) Average" windowDesc="04:00–11:59 local" />
            <AmPmWindowCard avg={vm.pmAvg} title="Evening (PM) Average" windowDesc="12:00–23:59 local" />
          </div>
          {vm.morningDiff != null && Math.abs(vm.morningDiff) >= 8 && (
            <p className="note">
              {vm.morningDiff > 0 ? (
                <>
                  Morning systolic averages <strong>+{vm.morningDiff} mmHg higher</strong> than evening
                  (AM–PM difference).
                </>
              ) : (
                <>
                  Evening systolic averages <strong>+{Math.abs(vm.morningDiff)} mmHg higher</strong> than
                  morning.
                </>
              )}
            </p>
          )}
        </section>
      )}

      <section id="bp-readings">
        <h2>Recorded Readings ({fmtInt(vm.readings.length)})</h2>
        <div className="tablewrap stacks">
          <table>
            <thead>
              <tr>
                <th>Date &amp; Time</th>
                <th>BP (mmHg)</th>
                <th>Pulse</th>
                <th>Arm &amp; Technique</th>
                <th>Note</th>
              </tr>
            </thead>
            <tbody>
              {primaryRows.length > 0 ? (
                primaryRows.map((r) => <BpReadingRow key={r.id} r={r} />)
              ) : (
                <tr>
                  <th scope="row">Not recorded</th>
                  <td data-label="BP (mmHg)">—</td>
                  <td data-label="Pulse">—</td>
                  <td data-label="Arm & Technique">—</td>
                  <td data-label="Note">No BP readings in Bundle</td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
        {olderRows.length > 0 && (
          <details>
            <summary>
              Show {fmtInt(descReadings.length - recentLimit)} earlier readings (
              {fmtDateRange(
                descReadings[descReadings.length - 1]!.dateYmd,
                descReadings[recentLimit]!.dateYmd,
              )}
              )
            </summary>
            <div className="tablewrap stacks">
              <table>
                <thead>
                  <tr>
                    <th>Date &amp; Time</th>
                    <th>BP (mmHg)</th>
                    <th>Pulse</th>
                    <th>Arm &amp; Technique</th>
                    <th>Note</th>
                  </tr>
                </thead>
                <tbody>
                  {olderRows.map((r) => (
                    <BpReadingRow key={r.id} r={r} />
                  ))}
                </tbody>
              </table>
            </div>
          </details>
        )}
      </section>

      {vm.unmapped.length > 0 && (
        <section id="bp-other">
          <h2>Additional Observations ({vm.unmapped.length})</h2>
          <div className="tablewrap stacks">
            <table>
              <thead>
                <tr>
                  <th>Observation</th>
                  <th>Code</th>
                  <th>Value</th>
                  <th>Date</th>
                </tr>
              </thead>
              <tbody>
                {vm.unmapped.map((u, idx) => (
                  <tr key={idx}>
                    <th scope="row">{u.label}</th>
                    <td data-label="Code" className="mono">
                      {u.code || "—"}
                    </td>
                    <td data-label="Value">{u.value}</td>
                    <td data-label="Date" className="mono">
                      {u.date || "Not recorded"}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}

      <section id="bp-provenance">
        <h2>Device &amp; Provenance</h2>
        <dl className="facts">
          <div>
            <dt>BP Monitor</dt>
            <dd>{vm.deviceLine}</dd>
          </div>
          {vm.device?.serial && (
            <div>
              <dt>Serial Number</dt>
              <dd className="mono">{vm.device.serial}</dd>
            </div>
          )}
          {vm.device?.udi && (
            <div>
              <dt>UDI</dt>
              <dd className="mono">{vm.device.udi}</dd>
            </div>
          )}
          {vm.overall?.note && (
            <div>
              <dt>Summary Span</dt>
              <dd>{vm.overall.note}</dd>
            </div>
          )}
          <div>
            <dt>Guideline &amp; Provenance</dt>
            <dd>
              {vm.derivedResourceCount > 0 ? (
                <>
                  ACC/AHA 2017 blood pressure staging and window averages tagged{" "}
                  <code className="mono">codec-derived</code> ({vm.derivedResourceCount} summary
                  resources computed deterministically from raw readings).
                </>
              ) : vm.overall?.viewerEstimated || vm.stageViewerEstimated ? (
                "Averages and ACC/AHA 2017 category are viewer-computed estimates from individual readings (non-diagnostic)."
              ) : (
                "Directly recorded FHIR R4 blood pressure Observations."
              )}
            </dd>
          </div>
        </dl>
      </section>
      <SourceEntries groups={vm.sourceGroups} />
    </>
  );
}

export const bpSmbpCard: ReactCardPlugin = {
  id: "bp-smbp",
  label: "Home Blood Pressure (SMBP)",
  canRender: scoreBpSmbp,
  hasDayPanel: false,
  css: CSS,
  downloadName: () => "bp-smbp.fhir.json",
  shareCaption: (ctx) => {
    const vm = extractBpSmbpViewModel(ctx.bundle);
    return {
      caption: `Home BP Log${vm.overall ? ` — Avg ${vm.overall.sys}/${vm.overall.dia} mmHg (${vm.stage.label})` : ""}`,
      filename: "bp-smbp-qr.png",
    };
  },
  Component: BpSmbpCardView,
};
