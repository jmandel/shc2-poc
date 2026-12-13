/**
 * web/components/cards/CycleLogCard.tsx — Declarative React 19 + inline SVG
 * Menstrual Cycle & Symptom Log card with interactive Day Panel (`#day`).
 */
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
} from "react";
import { fmtDate, fmtRange, fmtShort, median } from "../../core/viewer/dates.ts";
import { analyse, PARAMS, type Analysis, type Cycle } from "../../core/viewer/derive.ts";
import { CRITERIA, SOURCES } from "../../core/viewer/figo.ts";
import { scoreCycleLog } from "../../core/viewer/renderers.ts";
import { transformBundle, type DayRec, type OtherSeries, type ViewModel } from "../../core/viewer/transform.ts";
import { numericParts, partStats, partsText, readingsText } from "../../core/viewer/vitals.ts";
import { BP_SYSTOLIC, ENERGY_NAMES, MOOD_NAMES, MUCUS_ORDER, TEST_NAMES } from "../../core/viewer/vocab.ts";
import {
  ageOn,
  analyseRises,
  bleedClass,
  buildDayCellMeta,
  buildDayPanelRows,
  computeCycleHeatMatrix,
  computeMonthTicks,
  CYCLE_INK,
  CYCLE_LINE,
  CYCLE_MUTED,
  extractCycleSnapshot,
  extractDayPanelView,
  extractEndContext,
  extractMonthCalendar,
  extractReportedContext,
  FLOW_FILL,
  fmtBirth,
  fmtCount,
  fmtCycleBytesShort,
  formatDayAnnouncement,
  hm,
  isVitalPair,
  niceStep,
  plural,
  recWord,
  reducedLine,
  stepDayByKey,
  unitLabel,
  wrapSvgLines,
  type HeatMatrixData,
  type HeatRowInput,
} from "../../core/viewer/view-models/cycle-log.ts";
import { JumpNav, useInRecordViewer } from "./CardPrimitives.tsx";
import type { ReactCardPlugin, ReactCardProps } from "./registry.ts";

const CSS = `
.vw > .cycle-main > section { max-width: 52rem; }
.cycle-main { min-width: 0; }
.cycle-main .comp-wrap { margin: 8px 0; padding: 8px 12px; border-radius: 6px; box-shadow: none; }
.cycle-main .comp-head { display: list-item; cursor: pointer; margin: 0; }
.cycle-main .comp-tot { margin-inline-start: 8px; }
.cycle-main .comp-bar { margin-top: 8px; }
.cycle-main .cycle-source { display: flex; flex-wrap: wrap; gap: 4px 14px; margin: 8px 0; font-size: var(--fs-xs); color: var(--fg-2); }
.cycle-main .kpi-tile .kpi-of { font-size: .8em; }
.cycle-main .kpi-tile .kpi-bar { margin: 2px 0; }
`;

/* ---------- Responsive SVG Container ---------- */

function ResponsiveChart({
  chartId,
  render,
}: {
  chartId: string;
  render: (width: number, fontPx: number) => ReactNode;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [dims, setDims] = useState<{ w: number; fs: number }>({ w: 720, fs: 16 });

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const measure = () => {
      const w = Math.floor(el.clientWidth);
      if (w <= 0) return;
      const fs = parseFloat(getComputedStyle(document.documentElement).fontSize) || 16;
      setDims((prev) => (prev.w === w && prev.fs === fs ? prev : { w, fs }));
    };
    measure();
    if (typeof ResizeObserver !== "undefined") {
      const ro = new ResizeObserver(measure);
      ro.observe(el);
      return () => ro.disconnect();
    }
    window.addEventListener("resize", measure);
    return () => window.removeEventListener("resize", measure);
  }, []);

  return (
    <div ref={ref} className="chart" data-chart={chartId}>
      {render(dims.w, dims.fs)}
    </div>
  );
}

/* ---------- Shared SVG Primitives ---------- */

function SvgWrappedText({
  text,
  x,
  y,
  fs,
  maxW,
  fill = CYCLE_INK,
  fontWeight,
}: {
  text: string;
  x: number;
  y: number;
  fs: number;
  maxW: number;
  fill?: string;
  fontWeight?: number | string;
}) {
  const { lines, lh } = wrapSvgLines(text, fs, maxW);
  return (
    <>
      {lines.map((l, i) => (
        <text key={i} x={x} y={y + fs + i * lh} fontSize={fs} fill={fill} fontWeight={fontWeight}>
          {l}
        </text>
      ))}
    </>
  );
}

function BleedPatterns({ sfx }: { sfx: string }) {
  return (
    <>
      <pattern
        id={`bl-fb-${sfx}`}
        width={5}
        height={5}
        patternUnits="userSpaceOnUse"
        patternTransform="rotate(45)"
      >
        <rect width={5} height={5} fill="#fff" />
        <rect width={3} height={5} fill={FLOW_FILL[3]} />
      </pattern>
      <pattern
        id={`bl-nr-${sfx}`}
        width={4}
        height={4}
        patternUnits="userSpaceOnUse"
        patternTransform="rotate(45)"
      >
        <rect width={4} height={4} fill="#f7f8f9" />
        <rect width={1.5} height={4} fill="#c3cad2" />
      </pattern>
    </>
  );
}

function bleedRectProps(cls: string, sfx: string): { fill: string; stroke?: string } {
  switch (cls) {
    case "f4":
      return { fill: FLOW_FILL[4] };
    case "f3":
      return { fill: FLOW_FILL[3] };
    case "f2":
      return { fill: FLOW_FILL[2] };
    case "f1":
      return { fill: FLOW_FILL[1], stroke: FLOW_FILL[3] };
    case "fb":
      return { fill: `url(#bl-fb-${sfx})` };
    case "f0":
      return { fill: "#fff", stroke: "#9ea8b3" };
    default:
      return { fill: `url(#bl-nr-${sfx})` };
  }
}

function MonthTicksSvg({
  vm,
  px,
  fs,
  y0,
  y1,
  labelY,
  w,
}: {
  vm: ViewModel;
  px: number;
  fs: number;
  y0: number;
  y1: number;
  labelY: number;
  w: number;
}) {
  const { lines, labels } = computeMonthTicks(vm, px, fs, w);
  return (
    <>
      {lines.map((x, i) => (
        <line key={`ml-${i}`} x1={x} x2={x} y1={y0} y2={y1} stroke="#d5dae0" strokeWidth={1} />
      ))}
      {labels.map((l, i) => (
        <text key={`mt-${i}`} x={l.x} y={labelY} fontSize={fs} fill={CYCLE_MUTED}>
          {l.text}
        </text>
      ))}
    </>
  );
}

/* ---------- Chart 1: Overview Timeline SVG ---------- */

interface DayInteractionProps {
  selectedDay: number | null;
  onSelectDay: (i: number, el?: HTMLElement | null) => void;
  onPreviewDay: (i: number | null) => void;
}

function OverviewChartSvg({
  vm,
  a,
  width: w,
  fontPx: rootPx,
  selectedDay,
  onSelectDay,
  onPreviewDay,
}: {
  vm: ViewModel;
  a: Analysis;
  width: number;
  fontPx: number;
} & DayInteractionProps) {
  const fs = Math.round(rootPx * 0.8);
  const n = vm.days.length;
  if (!n) return null;
  const px = w / n;

  // Deterministic vertical layout calculation
  let y = fs * 1.5;
  const bleedLabel = a.allWithdrawal ? "Bleeding (withdrawal bleeds)" : "Bleeding";
  const bleedLabelY = y;
  y += wrapSvgLines(bleedLabel, fs, w).h + fs * 0.1;

  const bh = fs * 1.1;
  const bleedRowY = y;
  y += bh + fs * 0.5;

  const procTextRows: { text: string; x: number; y: number; maxW: number }[] = [];
  for (const p of vm.procedures) {
    const text = `▼ ${p.label} ${fmtShort(p.date)}`;
    const x = Math.max(0, Math.min(vm.index(p.date) * px - fs * 0.3, w - fs * 0.58 * (text.length + 1)));
    const wInfo = wrapSvgLines(text, fs, w - x);
    procTextRows.push({ text, x, y, maxW: w - x });
    y += wInfo.h + fs * 0.1;
  }

  interface IntervalRowLayout {
    key: string;
    x: number;
    wd: number;
    barY: number;
    barH: number;
    fill: string;
    inlineLabel: boolean;
    text: string;
    textX: number;
    textY: number;
    textMaxW: number;
  }
  const intervalRows: IntervalRowLayout[] = [];
  const ivBarH = fs * 0.7;
  vm.intervals.forEach((iv, idx) => {
    const s = vm.index(iv.start);
    const e = vm.index(iv.end);
    const x = s * px;
    const wd = Math.max(2, (e - s + 1) * px);
    const text = `${iv.label} ${iv.start === vm.window.start ? "" : "from " + fmtShort(iv.start)}${
      iv.end === vm.window.end
        ? ""
        : (iv.start === vm.window.start ? "until " : " to ") + fmtShort(iv.end)
    }`.trim();
    const textW = fs * 0.58 * (text.length + 1);
    const fill =
      iv.group === "pregnancy" ? "#34495e" : iv.group === "lactation" ? "url(#dots)" : "url(#hatch)";
    if (x + textW > w && x - fs * 0.4 >= textW) {
      intervalRows.push({
        key: `iv-${idx}`,
        x,
        wd,
        barY: y,
        barH: ivBarH,
        fill,
        inlineLabel: true,
        text,
        textX: x - fs * 0.4,
        textY: y + ivBarH / 2 + fs * 0.35,
        textMaxW: w,
      });
      y += Math.max(ivBarH, fs) + fs * 0.6;
    } else {
      const tx = Math.max(0, Math.min(x, w - textW));
      const wInfo = wrapSvgLines(text, fs, w - tx);
      const textY = y;
      y += wInfo.h + fs * 0.05;
      const barY = y;
      y += fs * 1.2;
      intervalRows.push({
        key: `iv-${idx}`,
        x,
        wd,
        barY,
        barH: ivBarH,
        fill,
        inlineLabel: false,
        text,
        textX: tx,
        textY,
        textMaxW: w - tx,
      });
    }
  });

  const densityLabelY = y;
  y += wrapSvgLines("Days with any entry", fs, w).h + fs * 0.1;
  const densityBarY = y;
  const densityRuns: { x: number; wd: number }[] = [];
  let run = -1;
  for (let i = 0; i <= n; i++) {
    const has = i < n && vm.days[i]!.n > 0;
    if (has && run < 0) run = i;
    if (!has && run >= 0) {
      densityRuns.push({ x: run * px, wd: Math.max(1, (i - run) * px) });
      run = -1;
    }
  }
  y += fs * 1.2;
  const totalH = Math.ceil(y);

  return (
    <svg
      width={w}
      height={totalH}
      viewBox={`0 0 ${w} ${totalH}`}
      role="img"
      aria-label="Timeline overview"
      onMouseLeave={() => onPreviewDay(null)}
    >
      <defs>
        <pattern
          id="hatch"
          width={6}
          height={6}
          patternUnits="userSpaceOnUse"
          patternTransform="rotate(45)"
        >
          <rect width={6} height={6} fill="#e9edf1" />
          <line x1={0} y1={0} x2={0} y2={6} stroke="#34495e" strokeWidth={2} />
        </pattern>
        <pattern id="dots" width={5} height={5} patternUnits="userSpaceOnUse">
          <rect width={5} height={5} fill="#e9edf1" />
          <circle cx={2.5} cy={2.5} r={1.2} fill="#34495e" />
        </pattern>
      </defs>

      <MonthTicksSvg vm={vm} px={px} fs={fs} y0={fs * 1.2} y1={totalH} labelY={fs} w={w} />

      <SvgWrappedText text={bleedLabel} x={0} y={bleedLabelY} fs={fs} maxW={w} fontWeight={600} />

      {a.episodes.map((e, idx) => {
        const x = e.s * px;
        const wd = Math.max(2, e.span * px);
        const isSel = selectedDay === e.s;
        if (e.kind === "period") {
          return (
            <rect
              key={`ep-${idx}`}
              x={x}
              y={bleedRowY}
              width={wd}
              height={bh}
              fill={FLOW_FILL[Math.max(2, e.peakFlow ?? 3)]}
              className={isSel ? "sel-day" : undefined}
              data-i={e.s}
              onClick={() => onSelectDay(e.s)}
              onMouseEnter={() => onPreviewDay(e.s)}
            />
          );
        }
        return (
          <rect
            key={`ep-${idx}`}
            x={x}
            y={bleedRowY + bh * 0.55}
            width={wd}
            height={bh * 0.45}
            fill={FLOW_FILL[1]}
            stroke={FLOW_FILL[3]}
            strokeWidth={0.75}
            className={isSel ? "sel-day" : undefined}
            data-i={e.s}
            onClick={() => onSelectDay(e.s)}
            onMouseEnter={() => onPreviewDay(e.s)}
          />
        );
      })}

      {vm.procedures.map((p, idx) => {
        const x = vm.index(p.date) * px;
        return (
          <path
            key={`pm-${idx}`}
            d={`M${x - fs * 0.45},${bleedRowY - fs * 0.35} L${x + fs * 0.45},${bleedRowY - fs * 0.35} L${x},${bleedRowY + fs * 0.35} Z`}
            fill={CYCLE_INK}
          />
        );
      })}

      {procTextRows.map((p, idx) => (
        <SvgWrappedText key={`pt-${idx}`} text={p.text} x={p.x} y={p.y} fs={fs} maxW={p.maxW} />
      ))}

      {intervalRows.map((iv) => (
        <g key={iv.key}>
          {iv.inlineLabel ? (
            <text x={iv.textX} y={iv.textY} fontSize={fs} fill={CYCLE_INK} textAnchor="end">
              {iv.text}
            </text>
          ) : (
            <SvgWrappedText text={iv.text} x={iv.textX} y={iv.textY} fs={fs} maxW={iv.textMaxW} />
          )}
          <rect
            x={iv.x}
            y={iv.barY}
            width={iv.wd}
            height={iv.barH}
            fill={iv.fill}
            stroke="#34495e"
            strokeWidth={0.75}
          />
        </g>
      ))}

      <SvgWrappedText text="Days with any entry" x={0} y={densityLabelY} fs={fs} maxW={w} fontWeight={600} />
      {densityRuns.map((r, idx) => (
        <rect key={`dr-${idx}`} x={r.x} y={densityBarY} width={r.wd} height={fs * 0.7} fill="#7d8894" />
      ))}
    </svg>
  );
}

/* ---------- Chart 2: Fertility / Temperature SVG ---------- */

interface TempPanelLayout {
  key: string;
  title: string;
  titleY: number;
  topY: number;
  H: number;
  signed: boolean;
  gridLines: { y: number; label: string | null }[];
  zeroY: number | null;
  coverY: number | null;
  shiftX: number | null;
  pathD: string;
  r: number;
  points: { cx: number; cy: number; excluded: boolean }[];
  extraPoints: { cx: number; cy: number }[];
}

function FertilityChartSvg({
  vm,
  cycle: c,
  width: w,
  fontPx: rootPx,
  wholeWindow = false,
  selectedDay,
  onSelectDay,
  onPreviewDay,
}: {
  vm: ViewModel;
  cycle: Cycle;
  width: number;
  fontPx: number;
  wholeWindow?: boolean;
} & DayInteractionProps) {
  const fs = Math.round(rootPx * 0.75);
  const L = c.length ?? c.daysSoFar;
  if (L <= 0) return null;
  const days = vm.days.slice(c.s, c.s + L);
  const G = fs * 3.4;
  const dx = (w - G - 2) / L;
  const X = (k: number) => G + k * dx + dx / 2;
  const unit = vm.bbtUnit === "[degF]" ? "°F" : "°C";
  let y = fs * 0.4;

  const rises = wholeWindow ? analyseRises(vm) : [];
  const riseY = y;
  if (wholeWindow) y += fs * 0.9;

  const others = (key: "bbt" | "skinTemp") => (k: number) =>
    (days[k]!.entries[key] ?? []).slice(1).map((e) => e.num!);

  const panels: TempPanelLayout[] = [];
  const buildPanel = (
    key: string,
    vals: (number | null)[],
    title: string,
    u: string,
    opts: {
      cover?: number | null;
      shift?: number | null;
      signed?: boolean;
      more?: (k: number) => number[];
      excl?: boolean[];
    },
  ) => {
    const temps = [
      ...vals.filter((v): v is number => v != null),
      ...vals.flatMap((_, k) => opts.more?.(k) ?? []),
    ];
    if (!temps.length) return;
    const titleY = y;
    y += wrapSvgLines(title, fs, w).h + fs * 0.2;
    const topY = y;
    const H = Math.max(fs * 7, Math.min(fs * 10, w * 0.35));
    let lo = Math.min(...temps);
    let hi = Math.max(...temps);
    const F = u === "°F";
    const pad = F ? 0.2 : 0.1;
    lo -= pad;
    hi += pad;
    const Y = (v: number) => topY + H - ((v - lo) / (hi - lo)) * H;
    const step = hi - lo > (F ? 2 : 1) ? (F ? 0.5 : 0.25) : F ? 0.2 : 0.1;

    const gridLines: { y: number; label: string | null }[] = [];
    let labelledLast = -1e9;
    for (let v = Math.ceil(lo / step) * step; v <= hi; v += step) {
      const yy = Y(v);
      let label: string | null = null;
      if (Math.abs(yy - labelledLast) >= fs * 1.4) {
        label = `${opts.signed && v > 0.0001 ? "+" : ""}${(Math.abs(v) < 0.0001 ? 0 : v).toFixed(F ? 1 : 2)}`;
        labelledLast = yy;
      }
      gridLines.push({ y: yy, label });
    }

    let pathD = "";
    let prev = -2;
    vals.forEach((v, k) => {
      if (v == null || opts.excl?.[k]) return;
      pathD += `${k === prev + 1 ? "L" : "M"}${X(k).toFixed(1)},${Y(v).toFixed(1)}`;
      prev = k;
    });

    const r = Math.max(1.5, Math.min(dx * 0.32, 3.5));
    const points: { cx: number; cy: number; excluded: boolean }[] = [];
    vals.forEach((v, k) => {
      if (v == null) return;
      points.push({ cx: X(k), cy: Y(v), excluded: Boolean(opts.excl?.[k]) });
    });

    const extraPoints: { cx: number; cy: number }[] = [];
    vals.forEach((_, k) =>
      (opts.more?.(k) ?? []).forEach((v, j) => {
        const xx = X(k) + Math.min(dx * 0.3, r * 1.5) * (j % 2 ? -1 : 1);
        extraPoints.push({ cx: xx, cy: Y(v) });
      }),
    );

    panels.push({
      key,
      title,
      titleY,
      topY,
      H,
      signed: Boolean(opts.signed),
      gridLines,
      zeroY: opts.signed && lo < 0 && hi > 0 ? Y(0) : null,
      coverY: opts.cover != null ? Y(opts.cover) : null,
      shiftX: opts.shift != null ? X(opts.shift - 1) - dx / 2 : null,
      pathD,
      r,
      points,
      extraPoints,
    });
    y += H + fs * 0.6;
  };

  buildPanel(
    "bbt",
    days.map((d) => d.bbt),
    `Basal temperature, ${unit}`,
    unit,
    {
      cover: c.fert.coverline,
      shift: c.fert.shiftDay,
      more: others("bbt"),
      excl: days.map((d) => d.bbtExcluded),
    },
  );
  if (vm.skinTemp) {
    const su = vm.skinTemp.unit === "[degF]" ? "°F" : "°C";
    buildPanel(
      "skin",
      days.map((d) => d.skinTemp),
      vm.skinTemp.kind === "deviation"
        ? `Skin temperature at night, difference from the device's baseline, ${su}`
        : `Skin temperature at night, ${su}`,
      su,
      {
        signed: vm.skinTemp.kind === "deviation",
        more: others("skinTemp"),
        excl: days.map((d) => d.skinTempExcluded),
      },
    );
  }

  const rowH = Math.max(fs * 1.3, Math.min(dx, fs * 1.6));
  const g = Math.min(dx * 0.42, fs * 0.55);
  const sfx = `c${c.idx}`;

  type SignRowKind = "flow" | "mucus" | "lh" | "sex" | "pdg" | "hcg";
  const signRows: { kind: SignRowKind; label: string; y: number; cy: number }[] = [];
  const pushRow = (kind: SignRowKind, label: string) => {
    signRows.push({ kind, label, y, cy: y + rowH / 2 });
    y += rowH;
  };
  pushRow("flow", "Flow");
  if (days.some((d) => d.mucus)) pushRow("mucus", "Mucus");
  if (days.some((d) => d.ovTest)) pushRow("lh", "LH");
  if (days.some((d) => d.sex)) pushRow("sex", "Sex");
  if (days.some((d) => d.pdgTest)) pushRow("pdg", "PdG");
  if (days.some((d) => d.pregTest)) pushRow("hcg", "hCG");

  y += fs * 0.2;
  const axisY = y;
  y += fs * 1.5;
  const totalH = Math.ceil(y);
  const every = dx >= fs * 1.6 ? 1 : dx * 7 >= fs * 2 ? 7 : 14;

  return (
    <svg
      width={w}
      height={totalH}
      viewBox={`0 0 ${w} ${totalH}`}
      role="img"
      aria-label={
        wholeWindow
          ? "Temperatures over the whole window"
          : `Fertility chart for the cycle starting ${fmtDate(c.start)}`
      }
      onMouseLeave={() => onPreviewDay(null)}
    >
      <defs>
        <BleedPatterns sfx={sfx} />
      </defs>

      {wholeWindow &&
        rises.map((k) => (
          <path
            key={`rise-${k}`}
            d={`M${X(k) - fs * 0.35},${riseY} L${X(k) + fs * 0.35},${riseY} L${X(k)},${riseY + fs * 0.6}Z`}
            fill={CYCLE_INK}
          />
        ))}

      {panels.map((p) => (
        <g key={p.key}>
          <SvgWrappedText text={p.title} x={0} y={p.titleY} fs={fs} maxW={w} fontWeight={600} />
          {p.gridLines.map((gl, i) => (
            <g key={`gl-${i}`}>
              <line x1={G} x2={w} y1={gl.y} y2={gl.y} stroke="#e3e7ec" />
              {gl.label != null && (
                <text x={G - 3} y={gl.y + fs * 0.35} fontSize={fs * 0.9} textAnchor="end" fill={CYCLE_MUTED}>
                  {gl.label}
                </text>
              )}
            </g>
          ))}
          {p.zeroY != null && <line x1={G} x2={w} y1={p.zeroY} y2={p.zeroY} stroke={CYCLE_MUTED} strokeWidth={1} />}
          {p.coverY != null && (
            <line
              x1={G}
              x2={w}
              y1={p.coverY}
              y2={p.coverY}
              stroke={CYCLE_INK}
              strokeDasharray="4 3"
              strokeWidth={1}
            />
          )}
          {p.shiftX != null && (
            <>
              <line
                x1={p.shiftX}
                x2={p.shiftX}
                y1={p.topY}
                y2={p.topY + p.H}
                stroke={CYCLE_INK}
                strokeDasharray="2 3"
              />
              <text x={p.shiftX + 3} y={p.topY + fs} fontSize={fs * 0.9} fill={CYCLE_INK}>
                rise
              </text>
            </>
          )}
          {p.pathD && <path d={p.pathD} fill="none" stroke={CYCLE_LINE} strokeWidth={1.5} />}
          {p.points.map((pt, idx) =>
            pt.excluded ? (
              <g key={`pt-${idx}`}>
                {p.signed ? (
                  <rect
                    x={pt.cx - p.r}
                    y={pt.cy - p.r}
                    width={2 * p.r}
                    height={2 * p.r}
                    fill="#fff"
                    stroke="#b93815"
                    strokeWidth={1.3}
                  />
                ) : (
                  <circle
                    cx={pt.cx}
                    cy={pt.cy}
                    r={p.r + 0.4}
                    fill="#fff"
                    stroke="#b93815"
                    strokeWidth={1.3}
                  />
                )}
                <line
                  x1={pt.cx - p.r * 0.7}
                  y1={pt.cy - p.r * 0.7}
                  x2={pt.cx + p.r * 0.7}
                  y2={pt.cy + p.r * 0.7}
                  stroke="#b93815"
                  strokeWidth={1.1}
                />
                <line
                  x1={pt.cx + p.r * 0.7}
                  y1={pt.cy - p.r * 0.7}
                  x2={pt.cx - p.r * 0.7}
                  y2={pt.cy + p.r * 0.7}
                  stroke="#b93815"
                  strokeWidth={1.1}
                />
              </g>
            ) : p.signed ? (
              <rect
                key={`pt-${idx}`}
                x={pt.cx - p.r}
                y={pt.cy - p.r}
                width={2 * p.r}
                height={2 * p.r}
                fill={CYCLE_LINE}
              />
            ) : (
              <circle key={`pt-${idx}`} cx={pt.cx} cy={pt.cy} r={p.r} fill={CYCLE_LINE} />
            ),
          )}
          {p.extraPoints.map((pt, idx) =>
            p.signed ? (
              <rect
                key={`ep-${idx}`}
                x={pt.cx - p.r}
                y={pt.cy - p.r}
                width={2 * p.r}
                height={2 * p.r}
                fill="#fff"
                stroke={CYCLE_LINE}
                strokeWidth={1.2}
              />
            ) : (
              <circle
                key={`ep-${idx}`}
                cx={pt.cx}
                cy={pt.cy}
                r={p.r}
                fill="#fff"
                stroke={CYCLE_LINE}
                strokeWidth={1.2}
              />
            ),
          )}
        </g>
      ))}

      {signRows.map((sr) => (
        <g key={sr.kind}>
          <text x={0} y={sr.cy + fs * 0.35} fontSize={fs} fill={CYCLE_INK}>
            {sr.label}
          </text>
          <line x1={G} x2={w} y1={sr.y + rowH} y2={sr.y + rowH} stroke="#eef1f4" />
          {days.map((d, k) => {
            const x = X(k);
            if (sr.kind === "flow") {
              const rp = bleedRectProps(bleedClass(d), sfx);
              return (
                <rect
                  key={k}
                  x={G + k * dx + 0.5}
                  y={sr.cy - g}
                  width={Math.max(1, dx - 1)}
                  height={2 * g}
                  fill={rp.fill}
                  stroke={rp.stroke}
                  strokeWidth={rp.stroke ? 1 : undefined}
                />
              );
            }
            if (sr.kind === "mucus" && d.mucus) {
              const q = MUCUS_ORDER.indexOf(d.mucus);
              const r = q <= 0 ? g * 0.35 : q <= 2 ? g * 0.65 : g;
              const fill = q <= 0 ? "#c7ced6" : q <= 2 ? "#9aa6b2" : CYCLE_INK;
              return <circle key={k} cx={x} cy={sr.cy} r={Math.max(1, r)} fill={fill} />;
            }
            if (sr.kind === "lh" && d.ovTest) {
              if (d.ovTest === "lh-surge") {
                return <path key={k} d={`M${x},${sr.cy - g} L${x + g},${sr.cy + g} L${x - g},${sr.cy + g}Z`} fill={CYCLE_INK} />;
              }
              if (d.ovTest === "estrogen-surge") {
                return (
                  <path
                    key={k}
                    d={`M${x},${sr.cy - g * 0.8} L${x + g * 0.85},${sr.cy + g * 0.8} L${x - g * 0.85},${sr.cy + g * 0.8}Z`}
                    fill="none"
                    stroke={CYCLE_INK}
                    strokeWidth={1.2}
                  />
                );
              }
              if (d.ovTest === "negative") {
                return <line key={k} x1={x - g * 0.7} x2={x + g * 0.7} y1={sr.cy} y2={sr.cy} stroke={CYCLE_INK} strokeWidth={1.5} />;
              }
              if (d.ovTest === "indeterminate") {
                return (
                  <text key={k} x={x} y={sr.cy + fs * 0.35} fontSize={fs * 0.9} textAnchor="middle" fill={CYCLE_INK}>
                    ?
                  </text>
                );
              }
            }
            if (sr.kind === "sex" && d.sex) {
              if (d.sex === "unprotected") return <circle key={k} cx={x} cy={sr.cy} r={g * 0.85} fill={CYCLE_INK} />;
              if (d.sex === "protected") {
                return <circle key={k} cx={x} cy={sr.cy} r={g * 0.75} fill="none" stroke={CYCLE_INK} strokeWidth={1.3} />;
              }
              if (d.sex === "unspecified") {
                return (
                  <rect
                    key={k}
                    x={x - g * 0.6}
                    y={sr.cy - g * 0.6}
                    width={g * 1.2}
                    height={g * 1.2}
                    transform={`rotate(45 ${x} ${sr.cy})`}
                    fill="#6b7682"
                  />
                );
              }
              if (d.sex === "none") {
                return <line key={k} x1={x - g * 0.5} x2={x + g * 0.5} y1={sr.cy} y2={sr.cy} stroke="#8a94a0" strokeWidth={1} />;
              }
            }
            if (sr.kind === "pdg" && d.pdgTest) {
              const tx = Math.min(x, w - fs * 0.45);
              return (
                <text key={k} x={tx} y={sr.cy + fs * 0.35} fontSize={fs} fontWeight={700} textAnchor="middle" fill={CYCLE_INK}>
                  {d.pdgTest === "positive" ? "+" : d.pdgTest === "negative" ? "−" : "?"}
                </text>
              );
            }
            if (sr.kind === "hcg" && d.pregTest) {
              const tx = Math.min(x, w - fs * 0.45);
              return (
                <text key={k} x={tx} y={sr.cy + fs * 0.35} fontSize={fs} fontWeight={700} textAnchor="middle" fill={CYCLE_INK}>
                  {d.pregTest === "positive" ? "+" : d.pregTest === "negative" ? "−" : "?"}
                </text>
              );
            }
            return null;
          })}
        </g>
      ))}

      {wholeWindow ? (
        <g transform={`translate(${G},0)`}>
          <MonthTicksSvg
            vm={vm}
            px={dx}
            fs={fs * 0.9}
            y0={axisY - fs * 0.3}
            y1={axisY}
            labelY={axisY + fs}
            w={w - G}
          />
        </g>
      ) : (
        <>
          {days.map((_, k) => {
            const cd = k + 1;
            if (cd !== 1 && cd % every !== 0) return null;
            const edge = X(k) + fs * 0.9 > w;
            return (
              <text
                key={`cd-${k}`}
                x={edge ? w : X(k)}
                y={axisY + fs}
                fontSize={fs * 0.9}
                textAnchor={edge ? "end" : "middle"}
                fill={CYCLE_MUTED}
              >
                {cd}
              </text>
            );
          })}
          <text x={0} y={axisY + fs} fontSize={fs * 0.9} fill={CYCLE_MUTED}>
            day
          </text>
        </>
      )}

      {/* Interactive click targets */}
      {days.map((_, k) => {
        const dayIdx = wholeWindow ? k : c.s + k;
        return (
          <rect
            key={`hit-${k}`}
            x={G + k * dx}
            y={0}
            width={dx}
            height={totalH}
            fill="transparent"
            className={selectedDay === dayIdx ? "sel-day" : undefined}
            data-i={dayIdx}
            onClick={() => onSelectDay(dayIdx)}
            onMouseEnter={() => onPreviewDay(dayIdx)}
          />
        );
      })}
    </svg>
  );
}

/* ---------- Chart 3: Weekly Bars SVG ---------- */

interface WeeklySeriesInput {
  id: string;
  name: string;
  get: (d: DayRec) => number[];
  lo: number;
  hi: number;
}

function WeeklyBarsChartSvg({
  vm,
  a,
  series,
  width: w,
  fontPx: rootPx,
  ariaLabel,
  selectedDay,
  onSelectDay,
  onPreviewDay,
}: {
  vm: ViewModel;
  a: Analysis;
  series: WeeklySeriesInput[];
  width: number;
  fontPx: number;
  ariaLabel: string;
} & DayInteractionProps) {
  const fs = Math.round(rootPx * 0.75);
  const n = vm.days.length;
  if (!n || !series.length) return null;
  const weeks = Math.ceil(n / 7);
  const bw = w / weeks;
  const rowH = fs * 2.6;

  let y = 0;
  const blocks = series.map((s) => {
    const vals: (number | null)[] = [];
    for (let k = 0; k < weeks; k++) {
      const xs = vm.days.slice(k * 7, k * 7 + 7).flatMap((d) => s.get(d));
      vals.push(median(xs));
    }
    let lo = s.lo;
    let hi = s.hi;
    if (lo === hi) {
      const v = vals.filter((x): x is number => x != null);
      if (v.length) {
        const span = Math.max(...v) - Math.min(...v) || 1;
        lo = Math.min(...v) - span * 0.15;
        hi = Math.max(...v);
      } else {
        lo = 0;
        hi = 1;
      }
    }
    const titleY = y;
    y += wrapSvgLines(s.name, fs, w).h + fs * 0.1;
    const baseY = y + rowH;
    const bars = vals
      .map((v, k) => {
        if (v == null) return null;
        const h = Math.max(1, ((v - lo) / (hi - lo || 1)) * rowH);
        return { k, x: k * bw + 0.5, y: baseY - h, width: Math.max(1, bw - 1), height: h, dayIdx: k * 7 };
      })
      .filter((b): b is NonNullable<typeof b> => b != null);
    y += rowH + fs * 0.5;
    return { id: s.id, name: s.name, titleY, baseY, bars };
  });

  const periodY = y;
  y += fs * 0.9;
  const totalH = Math.ceil(y);

  return (
    <svg
      width={w}
      height={totalH}
      viewBox={`0 0 ${w} ${totalH}`}
      role="img"
      aria-label={ariaLabel}
      onMouseLeave={() => onPreviewDay(null)}
    >
      {blocks.map((b) => (
        <g key={b.id}>
          <SvgWrappedText text={b.name} x={0} y={b.titleY} fs={fs} maxW={w} fontWeight={600} />
          <line x1={0} x2={w} y1={b.baseY} y2={b.baseY} stroke="#c9d0d7" />
          {b.bars.map((bar) => (
            <rect
              key={bar.k}
              x={bar.x}
              y={bar.y}
              width={bar.width}
              height={bar.height}
              fill="#5b7088"
              className={selectedDay === bar.dayIdx ? "sel-day" : undefined}
              data-i={bar.dayIdx}
              onClick={() => onSelectDay(bar.dayIdx)}
              onMouseEnter={() => onPreviewDay(bar.dayIdx)}
            />
          ))}
        </g>
      ))}
      {a.periods.map((p, idx) => (
        <rect
          key={`pw-${idx}`}
          x={Math.floor(p.s / 7) * bw}
          y={periodY}
          width={Math.max(2, bw)}
          height={fs * 0.6}
          fill={FLOW_FILL[3]}
        />
      ))}
    </svg>
  );
}

/* ---------- Chart 4: Timeline Strip SVG (Sex / Medications) ---------- */

interface StripRowInput {
  id: string;
  label: string;
  mark: (d: DayRec) => "full" | "half" | "low" | "x" | "both" | null;
}

function StripChartSvg({
  vm,
  rows,
  width: w,
  fontPx: rootPx,
  selectedDay,
  onSelectDay,
  onPreviewDay,
}: {
  vm: ViewModel;
  rows: StripRowInput[];
  width: number;
  fontPx: number;
} & DayInteractionProps) {
  const fs = Math.round(rootPx * 0.75);
  const n = vm.days.length;
  if (!n || !rows.length) return null;
  const px = w / n;
  const h = fs * 1.4;

  let y = 0;
  const computed = rows.map((r) => {
    const titleY = y;
    y += wrapSvgLines(r.label, fs, w).h + fs * 0.05;
    const barY = y;
    y += h + fs * 0.8;
    const marks: { i: number; m: "full" | "half" | "low" | "x" | "both" }[] = [];
    vm.days.forEach((d, i) => {
      const m = r.mark(d);
      if (m) marks.push({ i, m });
    });
    return { id: r.id, label: r.label, titleY, barY, marks };
  });

  const tickBaseY = y;
  y += fs * 1.3;
  const totalH = Math.ceil(y);

  return (
    <svg
      width={w}
      height={totalH}
      viewBox={`0 0 ${w} ${totalH}`}
      onMouseLeave={() => onPreviewDay(null)}
    >
      {computed.map((row) => (
        <g key={row.id}>
          <SvgWrappedText text={row.label} x={0} y={row.titleY} fs={fs} maxW={w} />
          <rect x={0} y={row.barY} width={w} height={h} fill="#f3f5f7" />
          {row.marks.map(({ i, m }) => {
            const x = i * px;
            const cx = x + px / 2;
            const r = fs * 0.28;
            const cy = row.barY + h + fs * 0.35;
            const isSel = selectedDay === i;
            return (
              <g key={i}>
                {(m === "full" || m === "both") && (
                  <rect
                    x={x}
                    y={row.barY}
                    width={Math.max(1, px)}
                    height={h}
                    fill="#3d4b5a"
                    className={isSel ? "sel-day" : undefined}
                    data-i={i}
                    onClick={() => onSelectDay(i)}
                    onMouseEnter={() => onPreviewDay(i)}
                  />
                )}
                {m === "half" && (
                  <rect
                    x={x}
                    y={row.barY + h * 0.4}
                    width={Math.max(1, px)}
                    height={h * 0.6}
                    fill="#8796a5"
                    className={isSel ? "sel-day" : undefined}
                    data-i={i}
                    onClick={() => onSelectDay(i)}
                    onMouseEnter={() => onPreviewDay(i)}
                  />
                )}
                {m === "low" && (
                  <rect
                    x={x}
                    y={row.barY + h * 0.8}
                    width={Math.max(1, px)}
                    height={h * 0.2}
                    fill="#8796a5"
                    className={isSel ? "sel-day" : undefined}
                    data-i={i}
                    onClick={() => onSelectDay(i)}
                    onMouseEnter={() => onPreviewDay(i)}
                  />
                )}
                {(m === "x" || m === "both") && (
                  <path
                    d={`M${cx - r},${cy - r} L${cx + r},${cy + r} M${cx + r},${cy - r} L${cx - r},${cy + r}`}
                    stroke={CYCLE_INK}
                    strokeWidth={1.5}
                    className={isSel ? "sel-day" : undefined}
                    data-i={i}
                    onClick={() => onSelectDay(i)}
                    onMouseEnter={() => onPreviewDay(i)}
                  />
                )}
              </g>
            );
          })}
        </g>
      ))}
      <MonthTicksSvg
        vm={vm}
        px={px}
        fs={fs * 0.9}
        y0={tickBaseY - fs * 0.5}
        y1={tickBaseY}
        labelY={tickBaseY + fs}
        w={w}
      />
    </svg>
  );
}

/* ---------- Chart 5: Vital Signs SVG ---------- */

function VitalChartSvg({
  vm,
  a,
  series: s,
  width: w,
  fontPx: rootPx,
  selectedDay,
  onSelectDay,
  onPreviewDay,
}: {
  vm: ViewModel;
  a: Analysis;
  series: OtherSeries;
  width: number;
  fontPx: number;
} & DayInteractionProps) {
  const fs = Math.round(rootPx * 0.75);
  const n = vm.days.length;
  if (!n) return null;
  const left = fs * 3.2;
  const pw = w - left;
  const px = pw / n;
  const parts = numericParts(s);
  const pair = isVitalPair(s);

  const pts: { i: number; f: number; c: number; vals: (number | null)[] }[] = s.values
    .map((v) => ({ i: vm.index(v.date), f: 0.5, c: 1, vals: parts.map((p) => p.get(v)) }))
    .filter((o) => o.i >= 0 && o.i < n);

  const perDay = new Map<number, typeof pts>();
  for (const o of pts) perDay.set(o.i, [...(perDay.get(o.i) ?? []), o]);
  for (const grp of perDay.values()) {
    grp.forEach((o, j) => {
      o.c = grp.length;
      o.f = (j + 1) / (grp.length + 1);
    });
  }

  const all = pts.flatMap((o) => o.vals).filter((x): x is number => x != null);
  if (!all.length) return null;
  let lo = Math.min(...all);
  let hi = Math.max(...all);
  const pad = (hi - lo || Math.abs(hi) || 1) * 0.08;
  lo -= pad;
  hi += pad;
  const h = fs * 8;
  const top = fs * 1.6;
  const Y = (v: number) => top + (1 - (v - lo) / (hi - lo)) * h;

  const step = niceStep((hi - lo) / 4);
  const gridTicks: { val: number; y: number }[] = [];
  for (let v = Math.ceil(lo / step) * step; v <= hi; v += step) {
    gridTicks.push({ val: Number(v.toFixed(6)), y: Y(v) });
  }

  const SHAPES = ["circle", "square", "triangle"] as const;
  const periodY = top + h + fs * 0.4;
  const tickY = periodY + fs * 0.6;
  const totalH = Math.ceil(tickY + fs * 1.5);
  const unit = unitLabel(parts[0]?.unit);
  const legend =
    !pair && parts.length > 1
      ? ` (${parts.map((p, j) => `${SHAPES[j % 3]}: ${p.label}`).join(", ")})`
      : "";

  return (
    <svg
      width={w}
      height={totalH}
      viewBox={`0 0 ${w} ${totalH}`}
      role="img"
      aria-label={`${s.label} by day, in ${unit}${legend}`}
      onMouseLeave={() => onPreviewDay(null)}
    >
      <text x={0} y={fs} fontSize={fs} fill={CYCLE_MUTED}>
        {unit}
      </text>
      {gridTicks.map((gt, idx) => (
        <g key={`vg-${idx}`}>
          <line x1={left} x2={w} y1={gt.y} y2={gt.y} stroke="#e3e7eb" />
          <text x={left - 4} y={gt.y + fs * 0.35} fontSize={fs} fill={CYCLE_MUTED} textAnchor="end">
            {gt.val}
          </text>
        </g>
      ))}
      {pts.map((o, idx) => {
        const x = left + (o.i + o.f) * px;
        const isSel = selectedDay === o.i;
        if (pair) {
          const [a1, b1] = o.vals;
          if (a1 == null || b1 == null) return null;
          const yt = Y(Math.max(a1, b1));
          const yb = Y(Math.min(a1, b1));
          const cw = Math.max(1.5, Math.min((px * 0.8) / o.c, fs * 0.5));
          return (
            <g
              key={`bp-${idx}`}
              data-i={o.i}
              stroke={CYCLE_LINE}
              strokeWidth={1.4}
              className={isSel ? "sel-day" : undefined}
              onClick={() => onSelectDay(o.i)}
              onMouseEnter={() => onPreviewDay(o.i)}
            >
              <line x1={x} x2={x} y1={yt} y2={yb} />
              <line x1={x - cw / 2} x2={x + cw / 2} y1={yt} y2={yt} />
              <line x1={x - cw / 2} x2={x + cw / 2} y1={yb} y2={yb} />
            </g>
          );
        }
        return (
          <g key={`vp-${idx}`}>
            {o.vals.map((v, j) => {
              if (v == null) return null;
              const cy = Y(v);
              const r = Math.max(1.6, Math.min((px * 0.6) / o.c, fs * 0.28));
              const shape = SHAPES[j % 3];
              const common = {
                "data-i": o.i,
                className: isSel ? "sel-day" : undefined,
                onClick: () => onSelectDay(o.i),
                onMouseEnter: () => onPreviewDay(o.i),
              };
              if (shape === "circle") {
                return <circle key={j} cx={x} cy={cy} r={r} fill={CYCLE_LINE} {...common} />;
              }
              if (shape === "square") {
                return (
                  <rect
                    key={j}
                    x={x - r}
                    y={cy - r}
                    width={2 * r}
                    height={2 * r}
                    fill="none"
                    stroke={CYCLE_LINE}
                    strokeWidth={1.2}
                    {...common}
                  />
                );
              }
              return (
                <path
                  key={j}
                  d={`M${x},${cy - r * 1.2} L${x + r * 1.1},${cy + r} L${x - r * 1.1},${cy + r}Z`}
                  fill="none"
                  stroke={CYCLE_LINE}
                  strokeWidth={1.2}
                  {...common}
                />
              );
            })}
          </g>
        );
      })}
      {a.periods.map((p, idx) => (
        <rect
          key={`vp-p-${idx}`}
          x={left + p.s * px}
          y={periodY}
          width={Math.max(1.5, (p.e - p.s + 1) * px)}
          height={fs * 0.5}
          fill={FLOW_FILL[3]}
        />
      ))}
      <g transform={`translate(${left},0)`}>
        <MonthTicksSvg vm={vm} px={px} fs={fs * 0.9} y0={tickY} y1={tickY + fs * 0.3} labelY={tickY + fs * 1.1} w={pw} />
      </g>
    </svg>
  );
}

/* ---------- Reusable Legend & Heatmap Sub-Components ---------- */

function BleedLegend({ vm, lead }: { vm: ViewModel; lead?: string }) {
  return (
    <p className="legend">
      {lead && <span className="lg-lead">{lead}</span>}
      <span className="lg"><i className="c f4" />Heavy</span>
      <span className="lg"><i className="c f3" />Moderate</span>
      <span className="lg"><i className="c f2" />Light</span>
      <span className="lg"><i className="c f1" />Spotting</span>
      <span className="lg"><i className="c fb" />Bleeding, amount not given</span>
      <span className="lg"><i className="c f0" />No bleeding, recorded</span>
      <span className="lg">
        <i className="c nr" />
        {vm.reduced ? "Nothing on this card" : "Nothing recorded"}
      </span>
    </p>
  );
}

function CycleHeatGrid({ matrix, caption = true }: { matrix: HeatMatrixData; caption?: boolean }) {
  const gridStyle = { gridTemplateColumns: matrix.colsTemplate };
  return (
    <div className="hm">
      <div className="hm-row hm-head">
        {caption && (
          <div className="hm-l">
            Cycle day from the start of each {matrix.bleedWord}
            {matrix.B > 0 ? `, then days before the next ${matrix.bleedWord}` : ""}
          </div>
        )}
        <div className="hm-cells hm-axis" style={gridStyle}>
          {matrix.onsetTicks.map((t) => (
            <span key={`ot-${t}`} style={{ gridColumn: t }}>
              {t}
            </span>
          ))}
          {matrix.B > 0 && (
            <>
              <span style={{ gridColumn: matrix.K + 2 + 3 }}>−7</span>
              <span style={{ gridColumn: matrix.K + 2 + 9 }}>−1</span>
            </>
          )}
        </div>
      </div>
      {matrix.rows.map((r) => (
        <div key={r.id} className="hm-row">
          <div className="hm-l">
            {r.labelBold && <b>{r.labelBold}</b>}
            {r.unknownCode && (
              <>
                {" "}
                <span className="unk">code not recognised</span>
              </>
            )}
            {r.labelRest}
          </div>
          <div className="hm-cells" style={gridStyle}>
            {r.fromOnset.map((cls, ci) => (
              <i key={`o-${ci}`} className={cls} />
            ))}
            {matrix.B > 0 && <span />}
            {r.beforeNext.map((cls, ci) => (
              <i key={`b-${ci}`} className={cls} />
            ))}
          </div>
        </div>
      ))}
    </div>
  );
}

function HeatLegend({ a, mean = false }: { a: Analysis; mean?: boolean }) {
  const n = plural(a.cycles.length, a.allWithdrawal ? "interval" : "cycle");
  return (
    <>
      <p className="legend">
        <span className="lg-lead">Share of the {n} with an entry that day:</span>
        <span className="lg"><i className="h" />none</span>
        <span className="lg"><i className="h h1" />up to 20%</span>
        <span className="lg"><i className="h h2" />21–40%</span>
        <span className="lg"><i className="h h3" />41–60%</span>
        <span className="lg"><i className="h h4" />61–80%</span>
        <span className="lg"><i className="h h5" />over 80%</span>
        <span className="lg">
          <i className="h hx" />
          {mean ? "no cycle reaches this day, or no pain score on it" : "no cycle reaches this day"}
        </span>
      </p>
      {mean && (
        <p className="legend">
          <span className="lg-lead">Pain row, the mean score that day (0–10):</span>
          <span className="lg"><i className="h" />0</span>
          <span className="lg"><i className="h h1" />up to 2</span>
          <span className="lg"><i className="h h2" />2–4</span>
          <span className="lg"><i className="h h3" />4–6</span>
          <span className="lg"><i className="h h4" />6–8</span>
          <span className="lg"><i className="h h5" />over 8</span>
        </p>
      )}
    </>
  );
}

/* ---------- Main CycleLogCard Component ---------- */

export function CycleLogCard({ ctx, recActions, afterHeader }: ReactCardProps) {
  const hosted = useInRecordViewer();
  const { vm, a } = useMemo(() => {
    const parsed = transformBundle(ctx.bundle);
    const analysed = analyse(parsed);
    return { vm: parsed, a: analysed };
  }, [ctx.bundle]);

  const rowDefs = useMemo(() => buildDayPanelRows(vm, a), [vm, a]);
  const snapshot = useMemo(() => extractCycleSnapshot(vm, a), [vm, a]);
  const endCtx = useMemo(() => extractEndContext(vm, a), [vm, a]);
  const reportedCtx = useMemo(() => extractReportedContext(vm), [vm]);
  const calRows = useMemo(() => extractMonthCalendar(vm), [vm]);

  const [pinnedDay, setPinnedDay] = useState<number | null>(null);
  const [previewDay, setPreviewDay] = useState<number | null>(null);
  const [announcement, setAnnouncement] = useState("");
  const lastCellRef = useRef<HTMLElement | null>(null);
  const dayAsideRef = useRef<HTMLElement | null>(null);
  const mainRef = useRef<HTMLDivElement | null>(null);

  // Reset day panel selection when record changes
  useEffect(() => {
    setPinnedDay(null);
    setPreviewDay(null);
    setAnnouncement("");
    lastCellRef.current = null;
  }, [vm]);

  // Toggle body.has-day for mobile bottom-sheet footer clearance
  useEffect(() => {
    document.body.classList.add("has-day");
    return () => {
      document.body.classList.remove("has-day");
    };
  }, []);

  const isDocked = useCallback(() => {
    const el = dayAsideRef.current;
    if (!el || typeof getComputedStyle === "undefined") return false;
    return getComputedStyle(el).position !== "fixed";
  }, []);

  const handlePreviewDay = useCallback(
    (i: number | null) => {
      if (pinnedDay != null) return;
      if (i != null) {
        if (typeof matchMedia !== "undefined" && !matchMedia("(hover: hover)").matches) return;
        if (!isDocked()) return;
      }
      setPreviewDay(i);
    },
    [pinnedDay, isDocked],
  );

  const handleSelectDay = useCallback(
    (i: number, sourceEl?: HTMLElement | null) => {
      if (vm.days.length === 0) return;
      const clamped = Math.max(0, Math.min(vm.days.length - 1, i));
      setPinnedDay(clamped);
      setPreviewDay(null);
      setAnnouncement(formatDayAnnouncement(vm, a, rowDefs, clamped));

      if (sourceEl) lastCellRef.current = sourceEl;
      if (typeof document !== "undefined" && mainRef.current) {
        const scope =
          sourceEl?.closest(".cal, ol.cycles, .chart") ??
          lastCellRef.current?.closest(".cal, ol.cycles, .chart") ??
          mainRef.current.querySelector(".cal");
        const target =
          scope?.querySelector<HTMLElement>(`[data-i="${clamped}"]`) ??
          mainRef.current.querySelector<HTMLElement>(`.cal [data-i="${clamped}"]`);
        if (target) {
          if (target.matches(".cal [data-i], .strip [data-i]")) {
            target.focus({ preventScroll: true });
          }
          lastCellRef.current = target;
        }
      }
    },
    [vm, a, rowDefs],
  );

  const handleCloseDay = useCallback(() => {
    setPinnedDay(null);
    setPreviewDay(null);
    setAnnouncement("Day closed");
    lastCellRef.current?.focus({ preventScroll: true });
  }, []);

  // Keyboard navigation for Escape, ArrowLeft/Right/Up/Down, Home, End
  useEffect(() => {
    const onKeyDown = (ev: KeyboardEvent) => {
      const t = ev.target as HTMLElement | null;
      if (!t) return;
      const onCell = Boolean(t.closest?.("[data-i]")) && !t.closest("#day");
      const inDay = Boolean(t.closest?.("#day"));

      if (ev.key === "Escape" && pinnedDay != null) {
        ev.preventDefault();
        handleCloseDay();
        return;
      }
      if ((ev.key === "Enter" || ev.key === " ") && onCell) {
        const hit = t.closest<HTMLElement>("[data-i]");
        if (hit) {
          ev.preventDefault();
          handleSelectDay(Number(hit.getAttribute("data-i")), hit);
        }
        return;
      }
      if (pinnedDay == null || (!onCell && !inDay)) return;
      const next = stepDayByKey(vm, a, pinnedDay, ev.key);
      if (next != null) {
        ev.preventDefault();
        handleSelectDay(next, onCell ? t : null);
      }
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [vm, a, pinnedDay, handleCloseDay, handleSelectDay]);

  /* On a wide screen, where the Day Inspector is docked beside the record, open it on a
     high-signal anchor day (the latest procedure in the window, else the latest period start)
     instead of an empty panel. On narrow screens the panel is a bottom sheet and stays closed. */
  const anchorIndex = useMemo(() => {
    const n = vm.days.length;
    if (!n) return null;
    const procs = vm.procedures.map((p) => vm.index(p.date)).filter((i) => i >= 0 && i < n);
    if (procs.length) return procs[procs.length - 1]!;
    const lastPeriod = a.periods.at(-1);
    return lastPeriod && lastPeriod.s >= 0 && lastPeriod.s < n ? lastPeriod.s : null;
  }, [vm, a]);
  const [anchorDay, setAnchorDay] = useState<number | null>(null);
  useEffect(() => {
    if (typeof matchMedia === "undefined") return;
    const mq = matchMedia("(min-width: 68rem)");
    const apply = () => setAnchorDay(mq.matches ? anchorIndex : null);
    apply();
    mq.addEventListener("change", apply);
    return () => mq.removeEventListener("change", apply);
  }, [anchorIndex]);

  const shownDay = pinnedDay ?? previewDay ?? anchorDay;
  const showingAnchor = pinnedDay == null && previewDay == null && anchorDay != null;
  const dayPanelData = useMemo(
    () => (shownDay != null && vm.days[shownDay] ? extractDayPanelView(vm, a, rowDefs, shownDay) : null),
    [vm, a, rowDefs, shownDay],
  );

  /* ---------- Derived Section Data ---------- */

  const hasCycles = a.cycles.some((c) => c.length != null);
  const hasFertility = Boolean(a.present.bbt || a.present.mucus || a.present.ovTest || a.present.skinTemp);
  const skinIn = useCallback(
    (c: Cycle) => vm.days.slice(c.s, c.s + (c.length ?? c.daysSoFar)).filter((d) => d.skinTemp != null).length,
    [vm],
  );
  const fertCycles = useMemo(
    () =>
      a.cycles.filter(
        (c) => c.fert.bbtCount + c.fert.mucusCount + c.fert.ovCount + skinIn(c) > 0,
      ),
    [a, skinIn],
  );
  const fertOpenIdx = useMemo(() => {
    const withT = fertCycles.filter((c) => (c.fert.bbtCount >= 10 || skinIn(c) >= 10) && c.next);
    return (withT[withT.length - 1] ?? fertCycles[fertCycles.length - 1])?.idx;
  }, [fertCycles, skinIn]);

  const hasSymptoms = Boolean(a.present.symptoms || a.present.pain);
  const wellbeingSeries = useMemo(
    () =>
      [
        { id: "mood", name: "Mood", lo: 1, hi: 7, fmt: (v: number) => MOOD_NAMES[Math.round(v)]! },
        { id: "energy", name: "Energy", lo: 1, hi: 4, fmt: (v: number) => ENERGY_NAMES[Math.round(v)]! },
        { id: "sleep", name: "Sleep", lo: 0, hi: 0, fmt: (v: number) => hm(v) },
      ]
        .filter((s) => a.present[s.id])
        .map((s) => ({
          ...s,
          get: (d: DayRec): number[] =>
            (d.entries[s.id] ?? []).map((e) => (s.id === "sleep" ? e.num! : (e.value as number))),
        })),
    [a],
  );

  const pregTests = useMemo(() => vm.days.filter((d) => d.pregTest), [vm]);
  const pdgTests = useMemo(() => vm.days.filter((d) => d.pdgTest), [vm]);
  const hasTests = pregTests.length > 0 || pdgTests.length > 0;

  const medsData = useMemo(() => {
    const meds = new Map<
      string,
      { label: string; known: boolean; taken: DayRec[]; missed: DayRec[]; doses: number }
    >();
    for (const d of vm.days) {
      for (const m of d.meds) {
        const e = meds.get(m.key) ?? { label: m.label, known: m.known, taken: [], missed: [], doses: 0 };
        const list = m.taken ? e.taken : e.missed;
        if (list.at(-1) !== d) list.push(d);
        if (m.taken) e.doses++;
        meds.set(m.key, e);
      }
    }
    const pill = vm.days.filter((d) => d.pill != null);
    return { meds, pill };
  }, [vm]);
  const hasMeds = medsData.meds.size > 0 || medsData.pill.length > 0;

  const vitalSeries = useMemo(() => vm.otherSeries.filter((s) => s.vital), [vm]);
  const nonVitalOther = useMemo(() => vm.otherSeries.filter((s) => !s.vital), [vm]);
  const hasOther = vm.otherEntries.length > 0 || vm.issues.length > 0 || nonVitalOther.length > 0;

  // Jump navigation items matching present sections
  const jumpItems = useMemo(() => {
    const items: { id: string; label: string }[] = [{ id: "summary", label: "Summary" }];
    if (a.answers.length) items.push({ id: "answers", label: "Screening answers" });
    if (vm.days.length) items.push({ id: "overview", label: "At a glance" });
    if (hasCycles) items.push({ id: "cycles", label: a.allWithdrawal ? "Withdrawal bleeds" : "Cycles" });
    if (a.volume.length) items.push({ id: "volume", label: "Measured menstrual fluid" });
    if (hasFertility) {
      items.push({
        id: "fertility",
        label: fertCycles.length > 0 ? "Fertility signs" : "Temperature",
      });
    }
    if (hasSymptoms) items.push({ id: "symptoms", label: "Symptoms and pain" });
    if (wellbeingSeries.length) items.push({ id: "wellbeing", label: "Mood, energy and sleep" });
    if (a.present.sex) items.push({ id: "sex", label: "Sexual activity" });
    if (hasTests) items.push({ id: "tests", label: "Home tests" });
    if (hasMeds) items.push({ id: "meds", label: "Medications" });
    if (vitalSeries.length) items.push({ id: "vitals", label: "Vital signs" });
    if (hasOther) items.push({ id: "other", label: "Other entries" });
    items.push({ id: "recorded", label: vm.reduced ? "What this card holds" : "What was recorded" });
    if (ctx.hasCard) items.push({ id: "card", label: "QR code" });
    return items;
  }, [
    a,
    vm,
    hasCycles,
    hasFertility,
    fertCycles.length,
    hasSymptoms,
    wellbeingSeries.length,
    hasTests,
    hasMeds,
    vitalSeries.length,
    hasOther,
    ctx.hasCard,
  ]);

  /* ---------- Symptom & Pain Section Prep ---------- */
  const symptomData = useMemo(() => {
    if (!hasSymptoms) return null;
    const { days } = vm;
    const counts = new Map<string, { total: number; period: number; pre: number }>();
    days.forEach((d, i) => {
      for (const s of d.symptoms) {
        const c = counts.get(s) ?? { total: 0, period: 0, pre: 0 };
        c.total++;
        if (a.phase[i] === "period") c.period++;
        if (a.phase[i] === "pre") c.pre++;
        counts.set(s, c);
      }
    });
    const sorted = [...counts.entries()].sort((x, y) => y[1].total - x[1].total);
    const label = (k: string) => vm.labels.get(k)?.label ?? k;
    const isUnknown = (k: string) =>
      vm.labels.get(k)?.known === false && !/^Unrecognised code/.test(label(k));
    const bleed = a.allWithdrawal ? "bleed" : "period";
    const desc = (c: { total: number; period: number; pre: number }) =>
      `${plural(c.total, "day")}${
        a.cycles.length
          ? ` (${c.period} during ${bleed}s, ${c.pre} in the ${PARAMS.premenstrualDays} days before)`
          : ""
      }`;

    const pd = days.filter((d) => d.pain != null);
    const readings = (ds: DayRec[]) => ds.flatMap((d) => (d.entries.pain ?? []).map((e) => e.num!));
    let painSummary: { rest: string } | null = null;
    if (pd.length) {
      const all = readings(pd);
      const onPeriod = readings(pd.filter((d) => a.phase[vm.index(d.date)] === "period"));
      const other = readings(pd.filter((d) => a.phase[vm.index(d.date)] !== "period"));
      const zero = all.filter((v) => v === 0).length;
      const per = all.length > pd.length ? " per reading" : "";
      painSummary = {
        rest: ` · ${
          all.length > pd.length ? `${all.length} readings on ${plural(pd.length, "day")}` : plural(pd.length, "day")
        }${zero ? ` (${zero} explicit 0)` : ""}; ${
          a.cycles.length
            ? `during ${bleed}s median ${median(onPeriod) ?? "–"}${per}, other days median ${median(other) ?? "–"}${per}, `
            : ""
        }highest ${Math.max(...all)}`,
      };
    }

    const rows: HeatRowInput[] = [];
    const dayMean = (i: number) => {
      const xs = readings([days[i]!]);
      return xs.length ? xs.reduce((x, y) => x + y, 0) / xs.length : null;
    };
    if (pd.length && painSummary) {
      rows.push({ id: "pain", labelBold: "Pain score 0–10", labelRest: painSummary.rest, f: dayMean, agg: "mean" });
    }
    for (const [k, c] of sorted.slice(0, 12)) {
      rows.push({
        id: `sym-${k}`,
        labelBold: label(k),
        unknownCode: isUnknown(k),
        labelRest: ` · ${desc(c)}`,
        f: (i) => (days[i]!.symptoms.includes(k) ? 1 : 0),
        agg: "share",
      });
    }
    const heat = computeCycleHeatMatrix(a, rows);
    const rest = heat ? sorted.slice(12) : sorted;
    return {
      heat,
      hasPain: pd.length > 0,
      painSummary,
      rest: rest.map(([k, c]) => ({
        key: k,
        label: label(k),
        unknownCode: isUnknown(k),
        desc: desc(c),
      })),
    };
  }, [hasSymptoms, vm, a]);

  /* ---------- Header Identity ---------- */
  const w = vm.window;
  const pat = vm.patient;
  const asGiven = ctx.source.kind === "json" ? "As given in the Bundle" : "As entered in the app";
  const birthAge = pat.birthDate && w.end ? ageOn(pat.birthDate, w.end) : null;
  const spanText =
    w.days > 0
      ? `${fmtRange(w.start, w.end)} (${fmtCount(w.days)} ${w.days === 1 ? "day" : "days"})`
      : "No dated entries";
  const exportedText = vm.exportedAt ? ` · exported ${fmtDate(vm.exportedAt.slice(0, 10))}` : "";

  const bleedWord = a.allWithdrawal ? "bleed" : "period";
  const firstDayTabIndex = vm.days.length > 0 ? 0 : -1;

  // Helper to render a day cell button in calendar or cycle strip
  const renderDayCell = (
    dayIndex: number,
    key: string,
    isProc = false,
    isFirstCalCell = false,
  ) => {
    const meta = buildDayCellMeta(vm, dayIndex, isProc);
    const isSel = shownDay === dayIndex;
    const isTabStop = pinnedDay != null ? pinnedDay === dayIndex : isFirstCalCell;
    return (
      <i
        key={key}
        className={`${meta.className}${isSel ? " sel-day" : ""}`}
        data-i={dayIndex}
        role="button"
        tabIndex={isTabStop ? 0 : -1}
        aria-label={meta.ariaLabel}
        onClick={(e) => handleSelectDay(dayIndex, e.currentTarget)}
        onMouseEnter={() => handlePreviewDay(dayIndex)}
      />
    );
  };

  /* ---------- Cycle Strips Prep ---------- */
  const maxCycleLen = a.cycles.length
    ? Math.max(...a.cycles.map((c) => c.length ?? c.daysSoFar))
    : 35;
  const cycleCap = Math.max(35, Math.min(maxCycleLen, 60));
  const cycleTicks = [1, 7, 14, 21, 28, 35, 42, 49, 56].filter((t) => t <= cycleCap);

  /* ---------- Multi / Disagree flags for overview legend ---------- */
  const hasMultiBleed = vm.days.some((d) => (d.entries.bleeding?.length ?? 0) > 1);
  const hasDisagreeBleed = vm.days.some((d) => d.bleedDisagree);

  /* ---------- Fertility Pre-Cycle & Exclusion Notes ---------- */
  const preFertCount = vm.days.filter(
    (d, i) => (d.bbt != null || d.mucus || d.ovTest) && (!a.cycles.length || i < a.cycles[0]!.s),
  ).length;
  const hasExclTemp = vm.days.some(
    (d) =>
      d.bbtExcluded ||
      d.skinTempExcluded ||
      (d.entries.bbt ?? []).some((e) => e.excluded) ||
      (d.entries.skinTemp ?? []).some((e) => e.excluded),
  );
  const hasMultiTemp = vm.days.some(
    (d) => (d.entries.bbt?.length ?? 0) > 1 || (d.entries.skinTemp?.length ?? 0) > 1,
  );
  const tempUnitLabel = vm.bbtUnit === "[degF]" ? "°F" : "°C";

  /* ---------- Medications Strip Prep ---------- */
  const medsStripRows: StripRowInput[] = [];
  if (medsData.pill.length) {
    const pv = (d: DayRec) => (d.entries.pill ?? []).map((e) => e.value);
    medsStripRows.push({
      id: "pill",
      label: "Contraceptive pill",
      mark: (d) => {
        const v = pv(d);
        return v.includes(true) && v.includes(false)
          ? "both"
          : v.includes(true)
            ? "full"
            : v.includes(false)
              ? "x"
              : null;
      },
    });
  }
  const sortedMeds = [...medsData.meds.entries()].sort((x, y) => y[1].taken.length - x[1].taken.length);
  for (const [k, m] of sortedMeds) {
    medsStripRows.push({
      id: `med-${k}`,
      label: m.label,
      mark: (d) => {
        const fs = d.meds.filter((x) => x.key === k);
        const t = fs.some((x) => x.taken);
        const n = fs.some((x) => !x.taken);
        return t && n ? "both" : t ? "full" : n ? "x" : null;
      },
    });
  }

  /* ---------- Other Section Prep ---------- */
  const otherSectionData = useMemo(() => {
    if (!hasOther) return null;
    const quantities: WeeklySeriesInput[] = [];
    let heatShown = false;

    const seriesBlocks = nonVitalOther.map((s) => {
      const byIdx = new Map<number, typeof s.values>();
      for (const v of s.values) {
        const i = vm.index(v.date);
        byIdx.set(i, [...(byIdx.get(i) ?? []), v]);
      }
      const dates = s.values.map((v) => v.date).sort();
      const span = fmtRange(dates[0]!, dates[dates.length - 1]!);
      const nDays = byIdx.size;
      const unknownCode = !s.labelled && !/^Unrecognised code/.test(s.label);
      const inPhase = (pred: (i: number) => boolean) => {
        let all = 0;
        let period = 0;
        let pre = 0;
        for (const [i] of byIdx) {
          if (pred(i)) {
            all++;
            if (a.phase[i] === "period") period++;
            if (a.phase[i] === "pre") pre++;
          }
        }
        return a.cycles.length
          ? ` (${period} during ${bleedWord}s, ${pre} in the ${PARAMS.premenstrualDays} days before)`
          : "";
      };

      const nums = s.values.filter((v) => v.kind === "quantity" && v.num != null);
      if (nums.length === s.values.length && nums.length) {
        const unit = unitLabel(s.values[0]!.unit);
        const xs = nums.map((v) => v.num!);
        const r3 = (v: number) => String(Math.round(v * 1000) / 1000);
        quantities.push({
          id: s.key,
          name: s.label,
          get: (d) =>
            (byIdx.get(vm.index(d.date)) ?? [])
              .map((v) => v.num)
              .filter((num): num is number => num != null),
          lo: 0,
          hi: 0,
        });
        return {
          key: s.key,
          label: s.label,
          unknownCode,
          summary: ` · ${plural(nDays, "day")}, ${span} · median ${r3(median(xs)!)} ${unit}, range ${r3(Math.min(...xs))} to ${r3(Math.max(...xs))} ${unit}`,
          heat: null as HeatMatrixData | null,
          heatCaption: false,
        };
      }

      if (s.values.every((v) => v.kind === "boolean")) {
        const yes = s.values.filter((v) => v.bool).length;
        const no = s.values.length - yes;
        const heat = computeCycleHeatMatrix(a, [
          {
            id: `${s.key}-yes`,
            labelRest: '"Yes" by cycle day',
            f: (i) => (byIdx.get(i)?.some((v) => v.bool) ? 1 : 0),
            agg: "share",
          },
        ]);
        const heatCaption = !heatShown;
        heatShown ||= Boolean(heat);
        return {
          key: s.key,
          label: s.label,
          unknownCode,
          summary: ` · ${plural(nDays, "day")}, ${span} · yes on ${yes}${inPhase((i) => Boolean(byIdx.get(i)?.some((v) => v.bool)))}, no on ${no}`,
          heat,
          heatCaption,
        };
      }

      const c = new Map<string, number>();
      for (const v of s.values) c.set(v.text, (c.get(v.text) ?? 0) + 1);
      const top = [...c.entries()].sort((x, y) => y[1] - x[1]);
      const counts =
        top
          .slice(0, 8)
          .map(([t, n]) => `${t} ${n}`)
          .join(", ") + (top.length > 8 ? ", …" : "");
      const heat = computeCycleHeatMatrix(
        a,
        top.slice(0, 3).map(([t], ti) => ({
          id: `${s.key}-${ti}`,
          labelRest: t,
          f: (i) => (byIdx.get(i)?.some((v) => v.text === t) ? 1 : 0),
          agg: "share",
        })),
      );
      const heatCaption = !heatShown;
      heatShown ||= Boolean(heat);
      return {
        key: s.key,
        label: s.label,
        unknownCode,
        summary: ` · ${plural(nDays, "day")}, ${span} · ${counts}`,
        heat,
        heatCaption,
      };
    });

    const groups = new Map<string, (string | null)[]>();
    for (const u of vm.otherEntries) groups.set(u.text, [...(groups.get(u.text) ?? []), u.date]);
    const otherList = [...groups.entries()].slice(0, 100).map(([text, ds]) => {
      const dated = ds.filter((d): d is string => Boolean(d));
      const when = dated.length
        ? ` · ${plural(dated.length, "day")}: ${dated
            .slice(0, 8)
            .map(
              (d) =>
                fmtShort(d) +
                (d.slice(0, 4) !== vm.window.start.slice(0, 4) ||
                dated.some((x) => x.slice(0, 4) !== d.slice(0, 4))
                  ? ` ${d.slice(0, 4)}`
                  : ""),
            )
            .join(", ")}${dated.length > 8 ? ", …" : ""}`
        : "";
      return `${text}${when}`;
    });

    return {
      seriesBlocks,
      anyHeat: seriesBlocks.some((b) => b.heat != null),
      quantities,
      otherList,
      moreCount: Math.max(0, groups.size - 100),
    };
  }, [hasOther, nonVitalOther, vm, a, bleedWord]);

  let seenFirstCalDay = false;

  return (
    <div className="vw">
      <div className="cycle-main" ref={mainRef}>
        {hosted ? (
          <div className="view-context">
            <span className="tag">Patient-reported</span>
            <span>{spanText}</span>
            {birthAge != null && <span>Age {birthAge} at the end of the record</span>}
            <span>{asGiven}. Confirm identity before importing.</span>
          </div>
        ) : (
          <header className="top">
            <div className="rec-head-main">
              <p className="codec-head-tags">
                <span className="tag">Menstrual cycle record</span>
                <span className="tag">Patient-reported</span>
              </p>
              <h1 tabIndex={-1}>{pat.name || "Menstrual cycle record"}</h1>
              <div className="rec-ident"><span>{spanText}</span></div>
              <p className="who">
                {pat.name || pat.birthDate ? (
                  <>
                    {pat.name ? "" : "Name not given · "}
                    {pat.birthDate
                      ? `Born ${fmtBirth(pat.birthDate)}${birthAge != null ? ` (age ${birthAge} at the end of the record)` : ""}`
                      : "Birth date not given"}
                    {`. ${asGiven}; confirm identity before importing.`}
                  </>
                ) : (
                  "No name or birth date in this record. Confirm identity before importing."
                )}
              </p>
              <p className="meta">{ctx.label}</p>
            </div>
            {recActions && <div className="rec-actions">{recActions}</div>}
          </header>
        )}
        {vm.reduced && (
            <p className="reduced-note" id="reduced-note">
              <b>This record was reduced to fit:</b> some series, entries, times of day or labels
              may have been omitted; everything present is verbatim as recorded.
            </p>
          )}
        {afterHeader}
        <JumpNav items={jumpItems} />

        <div className="kpi-strip" aria-label="Record quantitative overview">
          <div className="kpi-tile">
            <span className="k">Logged days</span>
            <strong className="v">
              {fmtCount(snapshot.loggedDays)}{" "}
              <span className="kpi-of">/ {fmtCount(snapshot.windowDays)}</span>
            </strong>
            <span className="kpi-bar" aria-hidden="true">
              <i style={{ width: `${snapshot.dayPct}%` }} />
            </span>
            <span className="d">
              {snapshot.dayPct}% of window
            </span>
          </div>
          {snapshot.hasEpisodes ? (
            <div className="kpi-tile">
              <span className="k">{snapshot.episodeLabel}</span>
              <strong className="v">{fmtCount(snapshot.episodeCount)}</strong>
              <span className="d">{snapshot.episodeSub}</span>
            </div>
          ) : (
            <div className="kpi-tile">
              <span className="k">Recording window</span>
              <strong className="v">{plural(snapshot.windowDays, "day")}</strong>
              <span className="d">{spanText}</span>
            </div>
          )}
          <div className="kpi-tile">
            <span className="k">Recorded entries</span>
            <strong className="v">{fmtCount(snapshot.totalDataEntries)}</strong>
            <span className="d">{plural(snapshot.categories.length, "category", "categories")}</span>
          </div>
        </div>

        <details className="comp-wrap">
          <summary className="comp-head">
            Data mix &amp; source
            <span className="comp-tot">{fmtCount(snapshot.entryCount)} FHIR R4 resources</span>
          </summary>
          <div className="cycle-source">
            <span>{snapshot.rcDetail}
              {ctx.bundleBytes > 0 ? ` · ${fmtCycleBytesShort(ctx.bundleBytes)}` : ""}
            </span>
            <span>{vm.source ? `Source app: ${vm.source.name}${vm.source.version ? ` ${vm.source.version}` : ""}` : "Cycle record"}{exportedText}</span>
          </div>
          {snapshot.totalDataEntries > 0 && (
            <>
              <div
                className="comp-bar"
                role="img"
                aria-label={snapshot.categories.map((c) => `${c.label}: ${c.count}`).join(", ")}
              >
                {snapshot.categories.map((c) => (
                  <span
                    key={c.label}
                    className="comp-seg"
                    style={{ flexGrow: c.count, background: c.color }}
                    title={`${c.label}: ${fmtCount(c.count)} (${c.pct}%)`}
                  />
                ))}
              </div>
              <ul className="comp-legend">
                {snapshot.categories.map((c) => (
                  <li key={c.label}>
                    <i style={{ background: c.color }} />
                    {c.label} <b>{fmtCount(c.count)}</b>
                  </li>
                ))}
              </ul>
            </>
          )}
        </details>

        {/* Summary Section */}
        <section id="summary">
          <h2>Summary</h2>

          {endCtx && (
            <>
              <h3>
                Context at the end of the record
                {endCtx.endDate ? ` (${fmtDate(endCtx.endDate)})` : ""}
              </h3>
              <dl className="facts context end-context">
                {endCtx.rows.map((r) => (
                  <div key={r.label}>
                    <dt>{r.label}</dt>
                    <dd>{r.value}</dd>
                  </div>
                ))}
              </dl>
              {endCtx.pauseNote && <p className="note">{endCtx.pauseNote}</p>}
            </>
          )}

          {reportedCtx.length > 0 && (
            <>
              <h3>Reported by the person</h3>
              <dl className="facts context">
                {reportedCtx.map((r) => (
                  <div key={r.label}>
                    <dt>{r.label}</dt>
                    <dd>{r.value}</dd>
                  </div>
                ))}
              </dl>
            </>
          )}

          {a.figo.applicable ? (
            <>
              <h3>Bleeding pattern in FIGO terms</h3>
              {(() => {
                const scope = [
                  a.figo.scope,
                  vm.reduced
                    ? 'This record was reduced to fit: flow amounts, explicit "no bleeding" days or whole series may have been removed, which can change which bleeds count as periods and which cycles can be counted.'
                    : null,
                ].filter(Boolean);
                return scope.length > 0 ? (
                  <p className="note figo-scope">{scope.join(" ")}</p>
                ) : null;
              })()}
              <dl className="facts figo">
                {a.figo.findings.map((x) => (
                  <div key={x.parameter}>
                    <dt>{x.parameter}</dt>
                    <dd>
                      <span className="finding">{x.value}</span>{" "}
                      <span className="rests">Rests on {x.evidence}.</span>
                      {x.caveat && <span className="caveat">{x.caveat}</span>}
                      {x.note && <span className="finding-note">{x.note}</span>}
                    </dd>
                  </div>
                ))}
              </dl>
              {a.figo.pcos ? (
                <p className="pcos">
                  <b>Consistent with irregular cycles</b> as the 2023 international PCOS guideline
                  defines them (Teede 2023): {a.figo.pcos.met.join("; ")} ({a.figo.pcos.evidence}).
                  The guideline&apos;s diagnostic criteria, which build on the 2003 Rotterdam
                  criteria, include ovulatory dysfunction. This describes the log; it is not a
                  diagnosis.
                </p>
              ) : a.figo.pcosNote ? (
                <p className="note">{a.figo.pcosNote}</p>
              ) : null}
              <details className="sources">
                <summary>Thresholds and sources</summary>
                <ul className="dense">
                  <li>
                    FIGO System 1: frequency {CRITERIA.figo.frequencyLow}–
                    {CRITERIA.figo.frequencyHigh} days normal; duration {CRITERIA.figo.durationMax}{" "}
                    days or fewer; regularity, shortest to longest cycle,{" "}
                    {CRITERIA.figo.variationByAge
                      .map((b) => `${b.max} days or less at ${b.from}–${b.to}`)
                      .join(", ")}
                    ; intermenstrual bleeding random, or early, mid or late in the cycle. FIGO calls
                    absent bleeding amenorrhoea; this viewer reports it after{" "}
                    {CRITERIA.figo.absentDays} days without a period. {SOURCES.figo} Restated in{" "}
                    {SOURCES.figo2023}
                  </li>
                  <li>
                    Irregular cycles, from 3 years after the first period to perimenopause: under{" "}
                    {CRITERIA.pcosGuideline.shortCycle} or over {CRITERIA.pcosGuideline.longCycle}{" "}
                    days, or fewer than {CRITERIA.pcosGuideline.cyclesPerYear} cycles a year; from 1
                    year after the first period, any cycle over{" "}
                    {CRITERIA.pcosGuideline.veryLongCycle} days. {SOURCES.pcos} Its diagnostic
                    criteria build on {SOURCES.rotterdam}
                  </li>
                  <li>
                    A day counts as a bleeding day when any of its bleeding entries says bleeding,
                    even if another entry that day says no bleeding (such days are marked and
                    counted under &quot;What was recorded&quot;), and its flow is the heaviest flow
                    entered that day; a day with several entries (spotting in the morning, flow in
                    the evening) is one day in every count. Basal temperature uses one reading a day
                    for the 3-over-6 rule: the reading without a time, or else the earliest.
                  </li>
                  <li>
                    With fewer than {CRITERIA.minCycles} cycles or periods a parameter is not
                    assessed; with fewer than {CRITERIA.minCyclesIrregular} when cycles are
                    irregular, the finding is marked. Only cycles the viewer counts are used:
                    complete, with a known start, and not doubted by the log.
                  </li>
                </ul>
              </details>
            </>
          ) : a.figo.why ? (
            <>
              <h3>Bleeding pattern</h3>
              <p>{a.figo.why}</p>
            </>
          ) : null}

          {a.statements.length > 0 && (
            <details className="log-notes">
              <summary>Computed log notes ({a.statements.length})</summary>
              <p className="note">
                Computed by this viewer from the entries; not part of the record.{" "}
                {vm.reduced
                  ? 'Days without an entry on this card are treated as unknown, never as "no".'
                  : 'Days without an entry are treated as not recorded, never as "no".'}
              </p>
              <ul className="statements">
                {a.statements.map((s, idx) => (
                  <li key={idx} className={s.caution ? "caution" : undefined}>
                    {s.text}
                  </li>
                ))}
              </ul>
            </details>
          )}
        </section>

        {/* Screening Answers */}
        {a.answers.length > 0 && (
          <section id="answers">
            <h2>Screening answers</h2>
            <p className="note">
              Questions the person answered about their own cycles, shown as answered. They are not
              computed from the log; where the log speaks to the same question, it is shown beside
              the answer.
            </p>
            <ul className="answers">
              {a.answers.map((x, idx) => (
                <li key={idx}>
                  <b>{x.label}:</b> {x.text}{" "}
                  <span className="note">
                    (answered {fmtDate(x.date)}; LOINC {x.code})
                  </span>
                  {x.log && (
                    <span className={`logside${x.differs ? " differs" : ""}`}>
                      {x.differs ? "Differs from the log: " : "The log: "}
                      {x.log}
                      {x.differs ? ". Neither is taken to be wrong." : ""}
                    </span>
                  )}
                </li>
              ))}
            </ul>
          </section>
        )}

        {/* Overview & Bleeding Calendar */}
        {vm.days.length > 0 && (
          <section id="overview">
            <h2>At a glance</h2>
            <ResponsiveChart
              chartId="overview"
              render={(width, fontPx) => (
                <OverviewChartSvg
                  vm={vm}
                  a={a}
                  width={width}
                  fontPx={fontPx}
                  selectedDay={shownDay}
                  onSelectDay={handleSelectDay}
                  onPreviewDay={handlePreviewDay}
                />
              )}
            />
            <h3>Bleeding by day</h3>
            <div
              className="cal"
              role="group"
              aria-label="Bleeding by day, one row per month. Arrow keys move between days; Enter opens a day."
              onMouseLeave={() => handlePreviewDay(null)}
            >
              <div className="cal-row cal-head" aria-hidden="true">
                <span className="cal-m" />
                <div className="cal-days">
                  <span style={{ gridColumn: 1 }}>1</span>
                  <span style={{ gridColumn: 10 }}>10</span>
                  <span style={{ gridColumn: 20 }}>20</span>
                  <span style={{ gridColumn: 30 }}>30</span>
                </div>
              </div>
              {calRows.map((row) => (
                <div key={row.ym} className="cal-row">
                  <span className="cal-m">{row.label}</span>
                  <div className="cal-days">
                    {row.cells.map((cell) => {
                      if (cell.kind === "out") {
                        return <i key={cell.key} className="c out" />;
                      }
                      const isFirst = !seenFirstCalDay;
                      seenFirstCalDay = true;
                      return renderDayCell(
                        cell.dayIndex,
                        cell.key,
                        cell.className.includes("proc"),
                        isFirst && firstDayTabIndex === 0,
                      );
                    })}
                  </div>
                </div>
              ))}
            </div>
            <BleedLegend vm={vm} />
            {(vm.procedures.length > 0 || hasMultiBleed) && (
              <p className="legend">
                {vm.procedures.length > 0 && (
                  <span className="lg">
                    <i className="c f0 proc" />
                    Procedure day (outlined)
                  </span>
                )}
                {hasMultiBleed && (
                  <span className="lg">
                    <i className="c f2 multi" />
                    More than one bleeding entry that day: the cell shows the heaviest (corner mark)
                  </span>
                )}
                {hasDisagreeBleed && (
                  <span className="lg">
                    <i className="c f1 disagree" />
                    Entries for the day disagree, bleeding and no bleeding: counted as a bleeding
                    day (diagonal stripe)
                  </span>
                )}
              </p>
            )}
            <p className="note">Tap a day to see everything recorded on it.</p>
          </section>
        )}

        {/* Cycles Section */}
        {hasCycles && (
          <section id="cycles">
            <h2>{a.allWithdrawal ? "Withdrawal bleeds" : "Cycles"}</h2>
            <p className="note">
              One row per {a.allWithdrawal ? "withdrawal bleed" : "period"}, from its first day to
              the day before the next. Rows marked &quot;not counted&quot; are left out of the
              length range.
            </p>
            <div className="strip strip-axis" style={{ "--cols": cycleCap } as CSSProperties}>
              {cycleTicks.map((t) => (
                <span key={t} style={{ gridColumn: t }}>
                  {t}
                </span>
              ))}
            </div>
            <ol className="cycles" onMouseLeave={() => handlePreviewDay(null)}>
              {a.cycles.map((c) => {
                const len = c.length ?? c.daysSoFar;
                const shown = Math.min(len, cycleCap);
                const p = c.period;
                const notes: string[] = [];
                if (c.startUncertain) {
                  notes.push("began on the first day of the window; may have started earlier; not counted");
                }
                if (c.suspectWhy === "gap" && c.gap) {
                  notes.push(
                    `no entries for ${c.gap.len} days (${fmtRange(vm.days[c.gap.s]!.date, vm.days[c.gap.e]!.date)}); a period may be unlogged; not counted`,
                  );
                }
                if (c.suspectWhy === "no-negatives" && c.typical) {
                  notes.push(
                    `about ${(len / c.typical).toFixed(1)} times the usual length with no "no bleeding" entries; a period may be unlogged; not counted`,
                  );
                }
                if (c.suspectWhy === "pregnancy" && c.pregnancy) {
                  notes.push(
                    `a pregnancy is recorded in it (${fmtRange(c.pregnancy.start, c.pregnancy.end)}); not a cycle length; not counted`,
                  );
                }
                if (c.length == null && c.pregnancy) {
                  notes.push(
                    `${c.pregnancy.label.toLowerCase()} from ${fmtDate(c.pregnancy.start)}; the days since this period are not a cycle length`,
                  );
                } else if (c.length == null && a.endPause && a.endPause.start >= c.start) {
                  notes.push(
                    `${a.endPause.label.toLowerCase()} from ${fmtDate(a.endPause.start)}; the days since this period are not a cycle length`,
                  );
                }
                if (len > cycleCap) notes.push(`strip shows the first ${cycleCap} days`);
                if (p.withdrawal && !a.allWithdrawal) notes.push(`during ${p.withdrawal.toLowerCase()}`);

                return (
                  <li key={c.idx} className={`cyc${c.used ? "" : " unused"}`}>
                    <div className="cyc-h">
                      <span className="cyc-d">{fmtDate(c.start)}</span>{" "}
                      {c.length != null ? (
                        <b>{c.length} days</b>
                      ) : (
                        <>
                          <b>day {c.daysSoFar}</b> at window end
                        </>
                      )}
                      {` · bled ${p.span} d${p.flowKnown ? `, heavy ${p.heavyDays}` : ""}`}
                      {c.peakPain != null ? ` · peak pain ${c.peakPain}` : ""}
                      {c.spotting.length > 0 ? ` · ${plural(c.spotting.length, "spotting episode")}` : ""}
                      {notes.length > 0 && <span className="cyc-n">{notes.join("; ")}</span>}
                    </div>
                    <div className="strip" style={{ "--cols": cycleCap } as CSSProperties}>
                      {Array.from({ length: shown }, (_, k) =>
                        renderDayCell(c.s + k, `${c.idx}-${k}`),
                      )}
                    </div>
                  </li>
                );
              })}
            </ol>
            <BleedLegend vm={vm} />
          </section>
        )}

        {/* Measured Menstrual Fluid */}
        {a.volume.length > 0 && (
          <section id="volume">
            <h2>Measured menstrual fluid</h2>
            <p className="note">
              Collected with a cup and measured, in mL per day; the flow category recorded for the
              day is under each value (&quot;–&quot;: no measurement that day). Per-{bleedWord}{" "}
              totals add the measured days.
            </p>
            <ul className="volumes">
              {a.volume.map((r, idx) => (
                <li key={idx}>
                  <div className="vol-h">
                    <b>{fmtDate(r.period.start)}</b>{" "}
                    <span className="vol-t">{r.total.toLocaleString("en-US")} mL</span>{" "}
                    <span className="note">
                      {r.measuredDays === r.perDay.length
                        ? `all ${r.perDay.length} days measured`
                        : `${r.measuredDays} of ${r.perDay.length} bleeding days measured`}
                    </span>
                  </div>
                  <div className="perday">
                    {r.perDay.map((x, xi) => (
                      <span key={xi}>
                        {x.ml == null ? "–" : x.ml}
                        <small>
                          {x.flow == null
                            ? ""
                            : ["none", "spotting", "light", "moderate", "heavy"][x.flow]}
                        </small>
                      </span>
                    ))}
                  </div>
                </li>
              ))}
            </ul>
            <div className="notice">
              <p>
                <b>Fluid is not blood.</b> Heavy menstrual bleeding is defined in trials as more
                than {CRITERIA.heavyBloodLossMl} mL of <i>blood</i> per period, measured by chemical
                extraction (for example Creinin 2023). A cup collects menstrual fluid, of which
                blood is only part: on average 36% in one study, varying from 2% to 82% between
                people (Fraser 1985), and about half in heavy losses (Fraser 2001). How much of
                these totals is blood was not measured, so the record does not say whether{" "}
                {CRITERIA.heavyBloodLossMl} mL of blood was exceeded.
              </p>
            </div>
            <details className="sources">
              <summary>Sources</summary>
              <ul className="dense">
                <li>{SOURCES.creinin}</li>
                <li>{SOURCES.fraser1985}</li>
                <li>{SOURCES.fraser2001}</li>
                <li>{SOURCES.hallberg}: the population study of measured menstrual blood loss.</li>
              </ul>
            </details>
          </section>
        )}

        {/* Fertility / Temperature Section */}
        {hasFertility &&
          (fertCycles.length > 0 ? (
            <section id="fertility">
              <h2>Fertility signs</h2>
              <p className="note">
                One chart per cycle: {a.present.bbt ? `basal temperature (${tempUnitLabel})` : ""}
                {a.present.bbt && a.present.skinTemp ? " and, in its own panel, " : ""}
                {a.present.skinTemp
                  ? `the wearable's nightly skin temperature${vm.skinTemp?.kind === "deviation" ? " (difference from its own baseline, square marks)" : ""}`
                  : ""}{" "}
                with ovulation tests, cervical mucus, flow and intercourse aligned by cycle day.
                {a.present.bbt
                  ? ` The rise day, coverline and high phase are computed here from basal temperature (three readings above the previous six, the third at least ${vm.bbtUnit === "[degF]" ? "0.4 °F" : "0.2 °C"} higher).`
                  : ""}
                {hasExclTemp
                  ? " Readings marked disturbed/excluded are drawn as hollow crossed marks and left out of the line and rise calculation."
                  : ""}
                {hasMultiTemp
                  ? " On a day with more than one temperature reading, the line and the rise use one reading (the one without a time, else the earliest); the day's other readings are hollow marks."
                  : ""}{" "}
                {a.present.mucus
                  ? '"Peak mucus" is the last day of the most fertile type seen in that cycle.'
                  : ""}
                {reducedLine(vm)}
              </p>
              {fertCycles.map((c) => {
                const f = c.fert;
                const bits: string[] = [];
                const pause =
                  c.length == null
                    ? (c.pregnancy ?? (a.endPause && a.endPause.start >= c.start ? a.endPause : null))
                    : null;
                bits.push(
                  c.length != null
                    ? `${c.length} d`
                    : `day ${c.daysSoFar}, open${pause ? `; ${pause.label.toLowerCase()} from ${fmtShort(pause.start)}` : ""}`,
                );
                if (f.ovCount) {
                  bits.push(
                    f.lhDay != null
                      ? `LH positive day ${f.lhDay}`
                      : `${plural(f.ovCount, "LH test")}, none positive`,
                  );
                }
                if (f.mucusCount) {
                  bits.push(
                    f.peakMucusDay != null
                      ? `peak mucus day ${f.peakMucusDay}`
                      : `mucus ${f.mucusCount} d, no watery or egg white`,
                  );
                }
                if (f.bbtCount) {
                  bits.push(
                    f.shiftDay != null
                      ? `temperature rise day ${f.shiftDay}${f.highPhase != null ? `, high phase ${f.highPhase} d` : ""}`
                      : `${plural(f.bbtCount, "temperature")}, no sustained rise`,
                  );
                }
                if (!f.bbtCount && skinIn(c)) {
                  bits.push(`skin temperature ${plural(skinIn(c), "night")}`);
                }
                return (
                  <details key={c.idx} open={c.idx === fertOpenIdx}>
                    <summary>
                      <b>{fmtDate(c.start)}</b> · {bits.join(" · ")}
                    </summary>
                    <ResponsiveChart
                      chartId={`fc${c.idx}`}
                      render={(width, fontPx) => (
                        <FertilityChartSvg
                          vm={vm}
                          cycle={c}
                          width={width}
                          fontPx={fontPx}
                          selectedDay={shownDay}
                          onSelectDay={handleSelectDay}
                          onPreviewDay={handlePreviewDay}
                        />
                      )}
                    />
                  </details>
                );
              })}
              {preFertCount > 0 && (
                <p className="note">
                  {plural(preFertCount, "day")} with fertility signs before the first recorded
                  period{" "}
                  {a.cycles.length ? "are not charted here; they appear in the day view" : ""}.
                </p>
              )}
              <BleedLegend vm={vm} lead="Flow row:" />
              {a.present.mucus > 0 && (
                <p className="legend">
                  <span className="lg-lead">Mucus row:</span>
                  <span className="lg">
                    <svg width={14} height={14} aria-hidden="true">
                      <circle cx={7} cy={7} r={2} fill="#c7ced6" />
                    </svg>
                    Dry
                  </span>
                  <span className="lg">
                    <svg width={14} height={14} aria-hidden="true">
                      <circle cx={7} cy={7} r={3.5} fill="#9aa6b2" />
                    </svg>
                    Sticky / creamy
                  </span>
                  <span className="lg">
                    <svg width={14} height={14} aria-hidden="true">
                      <circle cx={7} cy={7} r={6} fill={CYCLE_INK} />
                    </svg>
                    Watery / egg white
                  </span>
                </p>
              )}
              {a.present.ovTest > 0 && (
                <p className="legend">
                  <span className="lg-lead">LH row:</span>
                  <span className="lg">
                    <svg width={14} height={14} aria-hidden="true">
                      <path d="M7,1 L13,13 L1,13Z" fill={CYCLE_INK} />
                    </svg>
                    LH positive
                  </span>
                  <span className="lg">
                    <svg width={14} height={14} aria-hidden="true">
                      <path d="M7,2 L12.5,12.5 L1.5,12.5Z" fill="none" stroke={CYCLE_INK} strokeWidth={1.5} />
                    </svg>
                    Estrogen rise
                  </span>
                  <span className="lg">
                    <svg width={14} height={14} aria-hidden="true">
                      <line x1={3} x2={11} y1={7} y2={7} stroke={CYCLE_INK} strokeWidth={2} />
                    </svg>
                    Negative
                  </span>
                  <span className="lg">
                    <svg width={14} height={14} aria-hidden="true">
                      <text x={7} y={11} fontSize={11} textAnchor="middle" fill={CYCLE_INK}>
                        ?
                      </text>
                    </svg>
                    Indeterminate
                  </span>
                </p>
              )}
              {a.present.sex > 0 && (
                <p className="legend">
                  <span className="lg-lead">Sex row:</span>
                  <span className="lg">
                    <svg width={14} height={14} aria-hidden="true">
                      <circle cx={7} cy={7} r={5} fill={CYCLE_INK} />
                    </svg>
                    Unprotected
                  </span>
                  <span className="lg">
                    <svg width={14} height={14} aria-hidden="true">
                      <circle cx={7} cy={7} r={4.5} fill="none" stroke={CYCLE_INK} strokeWidth={1.5} />
                    </svg>
                    Protected
                  </span>
                  <span className="lg">
                    <svg width={14} height={14} aria-hidden="true">
                      <rect x={3} y={3} width={8} height={8} transform="rotate(45 7 7)" fill="#6b7682" />
                    </svg>
                    Not stated
                  </span>
                  <span className="lg">
                    <svg width={14} height={14} aria-hidden="true">
                      <line x1={4} x2={10} y1={7} y2={7} stroke="#8a94a0" strokeWidth={1} />
                    </svg>
                    None
                  </span>
                </p>
              )}
              {(a.present.pdgTest > 0 || a.present.pregTest > 0) && (
                <p className="legend">
                  <span className="lg-lead">
                    {[a.present.pdgTest ? "PdG" : "", a.present.pregTest ? "hCG" : ""]
                      .filter(Boolean)
                      .join(" and ")}{" "}
                    row{a.present.pdgTest && a.present.pregTest ? "s" : ""}:
                  </span>
                  <span className="lg">+ positive</span>
                  <span className="lg">− negative</span>
                  <span className="lg">? indeterminate</span>
                </p>
              )}
            </section>
          ) : a.present.bbt || a.present.skinTemp ? (
            <section id="fertility">
              <h2>Temperature</h2>
              <p className="note">
                No periods divide this record into cycles, so the whole window is shown.
                {(() => {
                  const rises = a.tempRises.bbt.length ? a.tempRises.bbt : a.tempRises.skin;
                  return rises.length > 0
                    ? ` Marks along the top are the ${rises.length} sustained rises found (three readings above the previous six, the third at least ${vm.bbtUnit === "[degF]" ? "0.4 °F" : "0.2 °C"} higher).`
                    : "";
                })()}
              </p>
              <ResponsiveChart
                chartId="temp-window"
                render={(width, fontPx) => (
                  <FertilityChartSvg
                    vm={vm}
                    cycle={
                      {
                        idx: 0,
                        s: 0,
                        length: vm.days.length,
                        daysSoFar: vm.days.length,
                        start: vm.window.start,
                        fert: { coverline: null, shiftDay: null },
                      } as unknown as Cycle
                    }
                    width={width}
                    fontPx={fontPx}
                    wholeWindow
                    selectedDay={shownDay}
                    onSelectDay={handleSelectDay}
                    onPreviewDay={handlePreviewDay}
                  />
                )}
              />
            </section>
          ) : null)}

        {/* Symptoms & Pain */}
        {symptomData && (
          <section id="symptoms">
            <h2>Symptoms and pain</h2>
            <p className="note">
              {vm.reduced
                ? "A symptom missing on a day means unknown, not absent."
                : "A symptom not logged on a day means not recorded, not absent."}
              {reducedLine(vm)}
            </p>
            {symptomData.heat ? (
              <>
                <CycleHeatGrid matrix={symptomData.heat} />
                <HeatLegend a={a} mean={symptomData.hasPain} />
              </>
            ) : symptomData.painSummary ? (
              <p>
                <b>Pain score 0–10</b>
                {symptomData.painSummary.rest}
              </p>
            ) : null}
            {symptomData.rest.length > 0 && (
              <>
                {symptomData.heat && <h3>Also recorded</h3>}
                <ul className="dense">
                  {symptomData.rest.map((item) => (
                    <li key={item.key}>
                      <b>{item.label}</b>
                      {item.unknownCode && (
                        <>
                          {" "}
                          <span className="unk">code not recognised</span>
                        </>
                      )}{" "}
                      · {item.desc}
                    </li>
                  ))}
                </ul>
              </>
            )}
          </section>
        )}

        {/* Wellbeing */}
        {wellbeingSeries.length > 0 && (
          <section id="wellbeing">
            <h2>Mood, energy and sleep</h2>
            <ul className="dense">
              {wellbeingSeries.map((s) => {
                const all = vm.days.flatMap((d, i) => s.get(d).map((v) => ({ v, p: a.phase[i] })));
                const nDays = vm.days.filter((d) => s.get(d).length > 0).length;
                const med = (xs: number[]) => (xs.length ? s.fmt(median(xs)!) : "–");
                const by = (p: string) => all.filter((x) => x.p === p).map((x) => x.v);
                const phases = a.cycles.length
                  ? `; during ${bleedWord}s ${med(by("period"))}, ${PARAMS.premenstrualDays} days before ${med(by("pre"))}, other days ${med(by("other"))}`
                  : "";
                const unitWord = s.id === "sleep" ? "night" : "day";
                return (
                  <li key={s.id}>
                    <b>{s.name}</b> ·{" "}
                    {all.length > nDays
                      ? `${all.length} entries on ${plural(nDays, unitWord)}`
                      : plural(nDays, unitWord)}
                    : median {med(all.map((x) => x.v))}
                    {all.length > nDays ? " per entry" : ""}
                    {phases}
                  </li>
                );
              })}
            </ul>
            <ResponsiveChart
              chartId="wellbeing"
              render={(width, fontPx) => (
                <WeeklyBarsChartSvg
                  vm={vm}
                  a={a}
                  series={wellbeingSeries}
                  width={width}
                  fontPx={fontPx}
                  ariaLabel="Weekly mood, energy and sleep"
                  selectedDay={shownDay}
                  onSelectDay={handleSelectDay}
                  onPreviewDay={handlePreviewDay}
                />
              )}
            />
            <p className="note">
              Weekly medians of every entry; taller bar = better mood, more energy, longer sleep.
              Marks along the bottom are {bleedWord} weeks.{reducedLine(vm)}
            </p>
          </section>
        )}

        {/* Sexual Activity */}
        {a.present.sex > 0 && (
          <section id="sex">
            <h2>Sexual activity</h2>
            {(() => {
              const ds = vm.days.filter((d) => d.sex);
              const c = (k: string) => ds.filter((d) => d.sex === k).length;
              const parts = [
                ["unprotected", "unprotected"],
                ["protected", "protected"],
                ["unspecified", "protection not stated"],
              ]
                .filter(([k]) => c(k!) > 0)
                .map(([k, l]) => `${l} ${c(k!)}`);
              const none = c("none");
              return (
                <p>
                  Intercourse on {plural(ds.length - none, "day")}
                  {parts.length ? ` (${parts.join(", ")})` : ""}
                  {none ? `; explicitly "none" on ${plural(none, "day")}` : ""}
                  {vm.reduced ? " on this card" : ""}.
                </p>
              );
            })()}
            <ResponsiveChart
              chartId="sex"
              render={(width, fontPx) => (
                <StripChartSvg
                  vm={vm}
                  rows={[
                    {
                      id: "sex",
                      label: "Intercourse by day",
                      mark: (d) =>
                        d.sex === "unprotected"
                          ? "full"
                          : d.sex === "protected" || d.sex === "unspecified"
                            ? "half"
                            : d.sex === "none"
                              ? "low"
                              : null,
                    },
                  ]}
                  width={width}
                  fontPx={fontPx}
                  selectedDay={shownDay}
                  onSelectDay={handleSelectDay}
                  onPreviewDay={handlePreviewDay}
                />
              )}
            />
            <p className="note">
              Full bar: unprotected. Shorter bar: protected or not stated. Low mark: explicitly
              none.
              {a.present.bbt || a.present.mucus
                ? " Intercourse is also marked on the fertility charts."
                : ""}
              {reducedLine(vm)}
            </p>
          </section>
        )}

        {/* Home Tests */}
        {hasTests && (
          <section id="tests">
            <h2>Home tests</h2>
            <ul className="dense">
              {pregTests.length > 0 && (
                <li>
                  <b>Pregnancy (urine hCG)</b> · {plural(pregTests.length, "test")}:{" "}
                  {pregTests.length <= 14
                    ? pregTests.map((d) => `${fmtShort(d.date)} ${TEST_NAMES[d.pregTest!].toLowerCase()}`).join(", ")
                    : `${pregTests.filter((d) => d.pregTest === "positive").length} positive, ${pregTests.filter((d) => d.pregTest === "negative").length} negative, ${pregTests.filter((d) => d.pregTest === "indeterminate").length} indeterminate, ${fmtRange(pregTests[0]!.date, pregTests[pregTests.length - 1]!.date)}`}
                </li>
              )}
              {pdgTests.length > 0 && (
                <li>
                  <b>Progesterone metabolite (PdG)</b> · {plural(pdgTests.length, "test")}:{" "}
                  {pdgTests.length <= 14
                    ? pdgTests.map((d) => `${fmtShort(d.date)} ${TEST_NAMES[d.pdgTest!].toLowerCase()}`).join(", ")
                    : `${pdgTests.filter((d) => d.pdgTest === "positive").length} positive, ${pdgTests.filter((d) => d.pdgTest === "negative").length} negative, ${pdgTests.filter((d) => d.pdgTest === "indeterminate").length} indeterminate, ${fmtRange(pdgTests[0]!.date, pdgTests[pdgTests.length - 1]!.date)}`}
                </li>
              )}
            </ul>
            <p className="note">Ovulation (LH) tests are on the fertility charts.</p>
          </section>
        )}

        {/* Medications */}
        {hasMeds && (
          <section id="meds">
            <h2>Medications</h2>
            <ul className="dense">
              {medsData.pill.length > 0 &&
                (() => {
                  const pv = (d: DayRec) => (d.entries.pill ?? []).map((e) => e.value);
                  const missed = medsData.pill.filter((d) => pv(d).includes(false));
                  const takenDays = medsData.pill.filter((d) => pv(d).includes(true));
                  const bothPill = takenDays.filter((d) => missed.includes(d)).length;
                  const method = vm.intervals.find(
                    (iv) => iv.kind === "combined-pill" || iv.kind === "progestin-pill",
                  );
                  return (
                    <li>
                      <b>
                        Contraceptive pill
                        {method ? ` (${method.label.toLowerCase()})` : ""}
                      </b>{" "}
                      · taken {takenDays.length} days, missed {missed.length}
                      {missed.length
                        ? ` (${missed.map((d) => fmtShort(d.date)).join(", ")})`
                        : ""}
                      {bothPill ? `; ${bothPill} recorded both ways, counted in both` : ""},{" "}
                      {fmtRange(medsData.pill[0]!.date, medsData.pill[medsData.pill.length - 1]!.date)}
                    </li>
                  );
                })()}
              {sortedMeds.map(([k, m]) => {
                const all = [...m.taken, ...m.missed].sort((x, y) => (x.date < y.date ? -1 : 1));
                const onPeriod = m.taken.filter((d) => a.phase[vm.index(d.date)] === "period").length;
                const both = m.taken.filter((d) => m.missed.includes(d)).length;
                const showUnk = !m.known && !/^Unrecognised code/.test(m.label);
                return (
                  <li key={k}>
                    <b>{m.label}</b>
                    {showUnk && (
                      <>
                        {" "}
                        <span className="unk">code not recognised</span>
                      </>
                    )}{" "}
                    · taken{" "}
                    {m.doses > m.taken.length
                      ? `${m.doses} times on ${plural(m.taken.length, "day")}`
                      : plural(m.taken.length, "day")}
                    {a.cycles.length ? ` (${onPeriod} of them during ${bleedWord}s)` : ""}
                    {m.missed.length ? `; recorded as not taken ${plural(m.missed.length, "day")}` : ""}
                    {both
                      ? `; ${plural(both, "day")} recorded both ways, taken and not taken, counted in both`
                      : ""}
                    ; {fmtRange(all[0]!.date, all[all.length - 1]!.date)}
                  </li>
                );
              })}
            </ul>
            <ResponsiveChart
              chartId="meds"
              render={(width, fontPx) => (
                <StripChartSvg
                  vm={vm}
                  rows={medsStripRows}
                  width={width}
                  fontPx={fontPx}
                  selectedDay={shownDay}
                  onSelectDay={handleSelectDay}
                  onPreviewDay={handlePreviewDay}
                />
              )}
            />
            <p className="note">
              Bar: taken. Cross: recorded as missed or not taken. Bar and cross: recorded both ways
              that day. Blank: nothing {recWord(vm)}.{reducedLine(vm)}
            </p>
          </section>
        )}

        {/* Vital Signs */}
        {vitalSeries.length > 0 && (
          <section id="vitals">
            <h2>Vital signs</h2>
            <p className="note">
              {vm.reduced
                ? "As on this card (readings may have been rounded or removed to fit)"
                : "As recorded"}
              , numbers only: medians, ranges, and the medians of the first and last four weeks with
              readings, each over readings (a day with two readings counts twice). Blood pressure is
              written systolic/diastolic. Each reading also appears in the day view.
            </p>
            <ul className="series vitals">
              {vitalSeries.map((s, k) => {
                const dates = [...new Set(s.values.map((v) => v.date))].sort();
                const st = partStats(s);
                const nums = st.length
                  ? ` · median ${partsText(st, (p) => p.median)}; ${st
                      .map(
                        (p) =>
                          `${st.length > 1 ? p.label.replace(/ blood pressure$/, "").toLowerCase() : "range"}${st.length > 1 ? " range" : ""} ${p.min.toFixed(p.decimals)} to ${p.max.toFixed(p.decimals)}`,
                      )
                      .join(", ")} ${st[0]!.unit} · first four weeks ${partsText(st, (p) => p.first)}, last four weeks ${partsText(st, (p) => p.last)}`
                  : ` · ${s.values.slice(0, 3).map((v) => v.text).join(", ")}`;
                return (
                  <li key={s.key}>
                    <b>{s.label}</b> · {readingsText(s).replace(/^on /, "")},{" "}
                    {fmtRange(dates[0]!, dates[dates.length - 1]!)}
                    {nums}
                    {st.length > 0 && (
                      <ResponsiveChart
                        chartId={`vital-${k}`}
                        render={(width, fontPx) => (
                          <VitalChartSvg
                            vm={vm}
                            a={a}
                            series={s}
                            width={width}
                            fontPx={fontPx}
                            selectedDay={shownDay}
                            onSelectDay={handleSelectDay}
                            onPreviewDay={handlePreviewDay}
                          />
                        )}
                      />
                    )}
                  </li>
                );
              })}
            </ul>
            <p className="note">
              Each mark is one reading
              {vitalSeries.some(
                (s) => s.values.length > new Set(s.values.map((v) => v.date)).size,
              )
                ? "; readings on the same day sit side by side within the day, in time order"
                : ""}
              {vitalSeries.some((s) => isVitalPair(s))
                ? "; a blood pressure reading is a vertical bar from diastolic (bottom end) to systolic (top end)"
                : ""}
              . Marks along the bottom are periods.
            </p>
          </section>
        )}

        {/* Other Entries */}
        {otherSectionData && (
          <section id="other">
            <h2>Other entries</h2>
            <p className="note">
              Recorded series and values outside the categories above, shown with the labels the
              record gives them. Each also appears in the day view.{reducedLine(vm)}
            </p>
            {otherSectionData.seriesBlocks.length > 0 && (
              <>
                <ul className="series">
                  {otherSectionData.seriesBlocks.map((b) => (
                    <li key={b.key}>
                      <b>{b.label}</b>
                      {b.unknownCode && (
                        <>
                          {" "}
                          <span className="unk">code not recognised</span>
                        </>
                      )}
                      {b.summary}
                      {b.heat && <CycleHeatGrid matrix={b.heat} caption={b.heatCaption} />}
                    </li>
                  ))}
                </ul>
                {otherSectionData.anyHeat && <HeatLegend a={a} />}
              </>
            )}
            {otherSectionData.quantities.length > 0 && (
              <>
                <ResponsiveChart
                  chartId="other-q"
                  render={(width, fontPx) => (
                    <WeeklyBarsChartSvg
                      vm={vm}
                      a={a}
                      series={otherSectionData.quantities}
                      width={width}
                      fontPx={fontPx}
                      ariaLabel="Weekly medians of other measured series"
                      selectedDay={shownDay}
                      onSelectDay={handleSelectDay}
                      onPreviewDay={handlePreviewDay}
                    />
                  )}
                />
                <p className="note">
                  Weekly medians of the measured series above. Marks along the bottom are{" "}
                  {bleedWord} weeks.
                </p>
              </>
            )}
            {otherSectionData.otherList.length > 0 && (
              <>
                <h3>Values outside this viewer&apos;s lists</h3>
                <ul className="dense">
                  {otherSectionData.otherList.map((txt, idx) => (
                    <li key={idx}>{txt}</li>
                  ))}
                  {otherSectionData.moreCount > 0 && (
                    <li>… and {otherSectionData.moreCount} more kinds</li>
                  )}
                </ul>
              </>
            )}
            {vm.issues.length > 0 && (
              <>
                <h3>Inconsistencies</h3>
                <ul className="dense">
                  {vm.issues.map((t, idx) => (
                    <li key={idx}>{t}</li>
                  ))}
                </ul>
              </>
            )}
          </section>
        )}

        {/* What was recorded */}
        <section id="recorded">
          <h2>{vm.reduced ? "What this card holds" : "What was recorded"}</h2>
          {vm.reduced && (
            <p className="note">
              The record was reduced to fit: some things that were recorded may not be on this card,
              and temperatures, sleep durations and times of day may be rounded (to at most 0.1 °C
              and 5 minutes).
            </p>
          )}
          <ul className="dense">
            {a.tracking.map((t) => (
              <li key={t.label}>
                <b>{t.label}</b> ·{" "}
                {t.entries > t.days
                  ? `${t.entries.toLocaleString("en-US")} entries on ${plural(t.days, "day")}`
                  : plural(t.days, "day")}
                , {t.first === t.last ? fmtDate(t.first!) : fmtRange(t.first!, t.last!)}
                {t.note ? ` · ${t.note}` : ""}
                {t.multiDays ? ` · ${plural(t.multiDays, "day")} with more than one entry` : ""}
                {t.timed
                  ? ` · ${t.timed === t.entries ? "every entry" : `${t.timed.toLocaleString("en-US")} entries`} with a time of day`
                  : ""}
              </li>
            ))}
            {vm.intervals.length > 0 && (
              <li>
                <b>Contraception, pregnancy, breastfeeding</b> · {plural(vm.intervals.length, "period")} of time
              </li>
            )}
            {vm.procedures.length > 0 && (
              <li>
                <b>Procedures</b> · {vm.procedures.length}
              </li>
            )}
            {vm.surgicalHistory.length > 0 && (
              <li>
                <b>Surgery before the window</b> · {vm.surgicalHistory.length}
              </li>
            )}
            {vm.conditions.length > 0 && (
              <li>
                <b>Reported conditions</b> · {vm.conditions.length}
              </li>
            )}
            {vm.answers.length > 0 && (
              <li>
                <b>Screening answers</b> · {vm.answers.length}
              </li>
            )}
            {vm.otherSeries.map((s) => {
              const dates = [...new Set(s.values.map((v) => v.date))].sort();
              const kind = s.vital ? "vital sign" : "series outside this viewer's categories";
              const comps = s.components?.length
                ? `; readings of ${[...s.components]
                    .sort((x, y) => +(y.key === BP_SYSTOLIC) - +(x.key === BP_SYSTOLIC))
                    .map((c) => c.label.replace(/ blood pressure$/, "").toLowerCase())
                    .join(" and ")}`
                : "";
              const timed = s.values.filter((v) => v.time).length;
              return (
                <li key={s.key}>
                  <b>{s.label}</b> · {readingsText(s).replace(/^on /, "")},{" "}
                  {dates.length === 1 ? fmtDate(dates[0]!) : fmtRange(dates[0]!, dates[dates.length - 1]!)} ·{" "}
                  {kind}
                  {comps}
                  {timed
                    ? ` · ${timed === s.values.length ? "every reading" : `${timed.toLocaleString("en-US")} readings`} with a time of day`
                    : ""}
                </li>
              );
            })}
          </ul>
          {a.notTracked.length > 0 &&
            (vm.reduced ? (
              <p>
                Not on this card: {a.notTracked.join(", ")}. The record was reduced to fit, so these
                may have been tracked and removed.
              </p>
            ) : (
              <p>
                No entries at all for: {a.notTracked.join(", ")}. These were not tracked; that is
                not the same as &quot;none&quot;.
              </p>
            ))}
        </section>
      </div>

      {/* Interactive Day Panel */}
      <aside
        id="day"
        ref={dayAsideRef}
        className="daypanel"
        aria-label="One day"
        data-state={dayPanelData ? "day" : "idle"}
      >
        <div className="dp-body">
          {dayPanelData ? (
            <>
              <div className="dp-top">
                <p className="dp-kicker">
                  Day Inspector{showingAnchor ? " · highlighted day" : ""}
                </p>
                <div className="dp-day">
                  <button
                    type="button"
                    className="small"
                    data-dp="prev"
                    aria-label="Previous day"
                    disabled={!dayPanelData.canPrevDay}
                    onClick={() => handleSelectDay(dayPanelData.index - 1)}
                  >
                    ◀
                  </button>
                  <h2 id="dp-title">{dayPanelData.dateLabel}</h2>
                  <button
                    type="button"
                    className="small"
                    data-dp="next"
                    aria-label="Next day"
                    disabled={!dayPanelData.canNextDay}
                    onClick={() => handleSelectDay(dayPanelData.index + 1)}
                  >
                    ▶
                  </button>
                </div>
                <p className="dp-info">
                  <span className="dp-wd">{dayPanelData.weekday}</span>
                  {dayPanelData.cycText}
                  {dayPanelData.offText}
                </p>
                <div className="dp-actions">
                  {dayPanelData.hasCycleButtons ? (
                    <span className="dp-nav">
                      <button
                        type="button"
                        className="small"
                        data-dp="prevcycle"
                        aria-label="Same cycle day, previous cycle"
                        disabled={dayPanelData.prevCycle == null}
                        onClick={() =>
                          dayPanelData.prevCycle != null && handleSelectDay(dayPanelData.prevCycle)
                        }
                      >
                        ◀ Cycle
                      </button>
                      <button
                        type="button"
                        className="small"
                        data-dp="nextcycle"
                        aria-label="Same cycle day, next cycle"
                        disabled={dayPanelData.nextCycle == null}
                        onClick={() =>
                          dayPanelData.nextCycle != null && handleSelectDay(dayPanelData.nextCycle)
                        }
                      >
                        Cycle ▶
                      </button>
                    </span>
                  ) : (
                    <span />
                  )}
                  {!showingAnchor && (
                    <button type="button" className="small" data-dp="close" onClick={handleCloseDay}>
                      Close
                    </button>
                  )}
                </div>
              </div>
              <dl className="dp-rows">
                {dayPanelData.rows.map((r) => (
                  <div key={r.label}>
                    <dt>{r.label}</dt>
                    {r.kind === "nr" ? (
                      <dd className="nr">{r.nrText}</dd>
                    ) : r.kind === "single" ? (
                      <dd>
                        {r.text}
                        {r.timeText && (
                          <>
                            {" "}
                            <span className="dp-time">at {r.timeText}</span>
                          </>
                        )}
                      </dd>
                    ) : (
                      <dd>
                        {r.disagree && (
                          <>
                            <span className="dp-disagree">Entries for this day disagree:</span>{" "}
                          </>
                        )}
                        <span className="sr">{r.items?.length ?? 0} entries: </span>
                        <ul className="dp-entries">
                          {r.items?.map((item, idx) => (
                            <li key={idx}>
                              {item.text}
                              {item.timeText ? (
                                <>
                                  {" "}
                                  <span className="dp-time">at {item.timeText}</span>
                                </>
                              ) : item.noTime ? (
                                <>
                                  {" "}
                                  <span className="dp-time">(no time)</span>
                                </>
                              ) : null}
                            </li>
                          ))}
                        </ul>
                      </dd>
                    )}
                  </div>
                ))}
              </dl>
            </>
          ) : (
            <>
              <p className="dp-bar">Tap a day to see its entries.</p>
              <div className="dp-top">
                <p className="dp-kicker">Day Inspector</p>
                <h2 id="dp-title">One day</h2>
              </div>
              <div className="dp-idle-full">
                <p>
                  Select a day in the calendar, the cycles or a chart to see everything recorded on
                  it. Then step with the buttons or the arrow keys: ◀ ▶ (Left, Right) move a day; ◀
                  Cycle and Cycle ▶ (Up, Down) go to the same cycle day in the cycle before or
                  after.
                </p>
                {vm.window.days > 0 && (
                  <p className="note">
                    {fmtRange(vm.window.start, vm.window.end)}: {a.periods.length}{" "}
                    {a.allWithdrawal ? "withdrawal bleed" : "period"}
                    {a.periods.length === 1 ? "" : "s"},{" "}
                    {vm.days.filter((d) => d.n > 0).length} days with entries.
                  </p>
                )}
              </div>
            </>
          )}
        </div>
        <p className="sr" id="dp-live" aria-live="polite">
          {announcement}
        </p>
      </aside>
    </div>
  );
}

export const cycleLogCard: ReactCardPlugin = {
  id: "cycle-log",
  label: "Cycle & Symptom Log",
  canRender: scoreCycleLog,
  handlesFlags: false,
  handlesDenyConsents: false,
  hasDayPanel: false,
  css: CSS,
  downloadName: (ctx) =>
    `cycle-log-${
      ctx.source.kind === "sample"
        ? ctx.source.name
        : ctx.source.kind === "alias" || ctx.source.kind === "shc2"
          ? "card"
          : "pasted"
    }.fhir.json`,
  shareCaption: (ctx) => {
    const vm = transformBundle(ctx.bundle);
    const cap =
      vm.window.days > 0
        ? `Cycle record, ${fmtRange(vm.window.start, vm.window.end)}`
        : "Cycle record";
    const file =
      vm.window.days > 0
        ? `cycle-record-${vm.window.start}_${vm.window.end}-qr.png`
        : "cycle-record-qr.png";
    return { caption: cap, filename: file };
  },
  Component: CycleLogCard,
};
