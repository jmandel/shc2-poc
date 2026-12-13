/**
 * web/components/cards/DentalChartCard.tsx — Declarative React 19 + inline SVG
 * 32-Tooth Anatomical Odontogram & 6-Site Periodontal Chart card.
 */
import { useMemo } from "react";
import { fmtBytesShort, fmtInt } from "../../core/viewer/fhir-helpers.ts";
import {
  extractDentalChartViewModel,
  scoreDentalChart,
  type OdontogramLayout,
  type ProbingRibbonLayout,
  type ToothCrownLayout,
  type ToothRootLayout,
} from "../../core/viewer/view-models/dental-chart.ts";
import { JumpNav, QrCardKpiTile, RecordHeader, jumpToSection } from "./CardPrimitives.tsx";
import type { ReactCardPlugin, ReactCardProps } from "./registry.ts";

const CSS = `
@media (min-width:22rem) and (max-width:40rem) {
  #dc-findings .tablewrap.stacks tbody tr { display:grid; grid-template-columns:repeat(2,minmax(0,1fr)); column-gap:12px; }
  #dc-findings .tablewrap.stacks tbody th, #dc-findings .tablewrap.stacks td[data-label*="Note"] { grid-column:1 / -1; }
  #dc-findings .tablewrap.stacks tbody td { min-width:0; overflow-wrap:anywhere; white-space:normal; }
}
.dc-finding-jumps { display:flex; align-items:center; gap:4px; flex-wrap:wrap; margin:8px 0; }
.dc-finding-jumps span { font-size:var(--fs-xs); font-weight:600; margin-right:6px; color:var(--fg-2); }
.dc-finding-jumps button { border:1px solid var(--border); border-radius:5px; min-width:36px; min-height:34px; color:var(--brand-ink); padding:3px 6px; font-size:var(--fs-xs); background:white; font-variant-numeric:tabular-nums; }
.dc-finding-jumps button:is(:hover,:focus-visible) { background:#e6f5f4; border-color:var(--brand); }
#dc-findings tr { scroll-margin-top:6rem; }
#dc-findings tr:focus, #dc-findings tr:focus > * { background:#e6f5f4; }
#dc-findings tr:focus { outline:2px solid var(--brand); outline-offset:-2px; }
.dc-svg { display: block; width: 100%; min-width: 680px; height: auto; }
.dc-nowrap { white-space: nowrap; }
.dc-legend { display: flex; flex-wrap: wrap; gap: var(--space-2) var(--space-4); margin: var(--space-3) 0 0; padding-top: var(--space-3); border-top: 1px solid var(--border-subtle); font-size: var(--fs-xs); color: var(--fg-2); list-style: none; }
.dc-legend li { display: inline-flex; align-items: center; gap: 6px; margin: 0; }
.dc-sw { display: inline-block; width: 13px; height: 13px; border-radius: 3px; flex: none; vertical-align: middle; }
.dc-sw-present { background: #fffdf7; border: 1.5px solid #334155; }
.dc-sw-missing { background: repeating-linear-gradient(-45deg, #f8fafc 0 3px, #cbd5e1 3px 4.5px); border: 1px dashed #94a3b8; }
.dc-sw-implant { background: #e0f2fe; border: 1.5px solid #0369a1; }
.dc-sw-crown { background: #fffdf7; border: 2.5px solid #b45309; }
.dc-sw-comp { background: #3b82f6; border: 1px solid #1d4ed8; }
.dc-sw-amalg { background: #64748b; border: 1px solid #334155; }
.dc-sw-rct { background: #fff; border: 1px solid #94a3b8; position: relative; }
.dc-sw-rct::after { content: ""; position: absolute; left: 5px; top: 1px; bottom: 1px; width: 2.5px; background: #be123c; border-radius: 1px; }
.dc-sw-caries { background: repeating-linear-gradient(45deg, #fecaca 0 3px, #dc2626 3px 5px); border: 1px solid #b91c1c; }
.dc-sw-bop { width: 9px; height: 9px; border-radius: 50%; background: #dc2626; }
.dc-sw-p4 { background: #d97706; }
.dc-sw-p6 { background: #dc2626; }
.dc-tnum { font-weight: 700; color: var(--fg-1); }
.dc-fdi { color: var(--fg-3); font-size: var(--fs-xs); margin-left: 4px; }
.dc-d0 { color: var(--fg-2); }
.dc-d4 { color: #b45309; font-weight: 700; }
.dc-d6 { color: #b91c1c; font-weight: 800; text-decoration: underline; }
`;

function ToothCrownSvg({ crown }: { crown: ToothCrownLayout }) {
  const { x0, y0, x1, y1, cx, cy, size: s, ix0, iy0, ix1, iy1 } = crown;

  if (crown.kind === "pontic") {
    return (
      <g>
        <rect x={x0} y={y0 + 3} width={s} height={s - 6} rx={4} fill="#e0f2fe" stroke="#0369a1" strokeWidth={1.6} />
        <line x1={x0 - 4} y1={cy} x2={x0} y2={cy} stroke="#0369a1" strokeWidth={2.5} />
        <line x1={x1} y1={cy} x2={x1 + 4} y2={cy} stroke="#0369a1" strokeWidth={2.5} />
        <text x={cx} y={cy + 3.5} textAnchor="middle" fontSize={8.5} fontWeight={700} fill="#075985">
          PONTIC
        </text>
      </g>
    );
  }

  if (crown.kind === "missing") {
    return (
      <g>
        <rect
          x={x0 + 2}
          y={y0 + 2}
          width={s - 4}
          height={s - 4}
          rx={5}
          fill="url(#dc-missing-hatch)"
          stroke="#94a3b8"
          strokeWidth={1.2}
          strokeDasharray="3 2.5"
        />
        <line x1={x0 + 8} y1={y0 + 8} x2={x1 - 8} y2={y1 - 8} stroke="#94a3b8" strokeWidth={1.8} strokeLinecap="round" />
        <line x1={x1 - 8} y1={y0 + 8} x2={x0 + 8} y2={y1 - 8} stroke="#94a3b8" strokeWidth={1.8} strokeLinecap="round" />
      </g>
    );
  }

  if (crown.kind === "unerupted") {
    return (
      <g>
        <rect
          x={x0 + 2}
          y={y0 + 2}
          width={s - 4}
          height={s - 4}
          rx={8}
          fill="#f1f5f9"
          stroke="#64748b"
          strokeWidth={1.3}
          strokeDasharray="3 2"
        />
        <text x={cx} y={cy + 3.5} textAnchor="middle" fontSize={8.5} fontWeight={600} fill="#475569">
          UNER
        </text>
      </g>
    );
  }

  if (crown.kind === "root-tip") {
    return (
      <g>
        <rect
          x={x0 + 3}
          y={y0 + 3}
          width={s - 6}
          height={s - 6}
          rx={6}
          fill="#fef2f2"
          stroke="#b91c1c"
          strokeWidth={1.5}
          strokeDasharray="3 2"
        />
        <text x={cx} y={cy + 3.5} textAnchor="middle" fontSize={8.5} fontWeight={700} fill="#b91c1c">
          ROOT
        </text>
      </g>
    );
  }

  return (
    <g>
      <polygon
        points={`${x0},${y0} ${x1},${y0} ${ix1},${iy0} ${ix0},${iy0}`}
        fill={crown.topFill}
        stroke={crown.strokeCol}
        strokeWidth={1}
      />
      <polygon
        points={`${ix0},${iy1} ${ix1},${iy1} ${x1},${y1} ${x0},${y1}`}
        fill={crown.botFill}
        stroke={crown.strokeCol}
        strokeWidth={1}
      />
      <polygon
        points={`${x0},${y0} ${ix0},${iy0} ${ix0},${iy1} ${x0},${y1}`}
        fill={crown.leftFill}
        stroke={crown.strokeCol}
        strokeWidth={1}
      />
      <polygon
        points={`${ix1},${iy0} ${x1},${y0} ${x1},${y1} ${ix1},${iy1}`}
        fill={crown.rightFill}
        stroke={crown.strokeCol}
        strokeWidth={1}
      />
      <rect
        x={ix0}
        y={iy0}
        width={ix1 - ix0}
        height={iy1 - iy0}
        fill={crown.centerFill}
        stroke={crown.strokeCol}
        strokeWidth={1}
      />
      {crown.hasCrown && (
        <>
          <rect x={x0 - 2.5} y={y0 - 2.5} width={s + 5} height={s + 5} rx={5} fill="none" stroke="#b45309" strokeWidth={2.4} />
          <rect x={x0 - 0.5} y={y0 - 0.5} width={s + 1} height={s + 1} rx={3} fill="none" stroke="#f59e0b" strokeWidth={1.2} />
        </>
      )}
      {crown.hasCariesAlert && (
        <circle cx={x1 - 2} cy={y0 + 2} r={4.2} fill="#dc2626" stroke="#ffffff" strokeWidth={1.2} />
      )}
    </g>
  );
}

function ToothRootSvg({ root }: { root: ToothRootLayout }) {
  if (root.kind === "none") return null;

  if (root.kind === "implant") {
    return (
      <g>
        <rect
          x={root.cx - 6}
          y={root.implantTop + 1}
          width={12}
          height={root.implantH}
          rx={2}
          fill="#e2e8f0"
          stroke="#0369a1"
          strokeWidth={1.4}
        />
        {root.implantThreads.map((t, idx) => (
          <line
            key={idx}
            x1={root.cx - 6}
            y1={root.implantTop + 1 + t}
            x2={root.cx + 6}
            y2={root.implantTop + 3 + t}
            stroke="#0284c7"
            strokeWidth={1.3}
          />
        ))}
        <text x={root.cx} y={root.implantBadgeY} textAnchor="middle" fontSize={7.5} fontWeight={700} fill="#0369a1">
          IMP
        </text>
      </g>
    );
  }

  return (
    <g>
      <path d={root.rootPath} fill="#f8fafc" stroke="#94a3b8" strokeWidth={1} />
      {root.hasRct && root.kind === "molar" && (
        <>
          <line
            x1={root.cx - 5}
            y1={root.baseY + root.dir * 2}
            x2={root.cx - 5.5}
            y2={root.tipY - root.dir * 3}
            stroke="#be123c"
            strokeWidth={2.2}
            strokeLinecap="round"
          />
          <line
            x1={root.cx + 5}
            y1={root.baseY + root.dir * 2}
            x2={root.cx + 5.5}
            y2={root.tipY - root.dir * 3}
            stroke="#be123c"
            strokeWidth={2.2}
            strokeLinecap="round"
          />
        </>
      )}
      {root.hasRct && root.kind === "single" && (
        <line
          x1={root.cx}
          y1={root.baseY + root.dir * 2}
          x2={root.cx}
          y2={root.tipY - root.dir * 2}
          stroke="#be123c"
          strokeWidth={2.4}
          strokeLinecap="round"
        />
      )}
    </g>
  );
}

function ProbingRibbonSvg({ ribbon }: { ribbon: ProbingRibbonLayout }) {
  return (
    <g>
      <text x={6} y={ribbon.labelY} fontSize={9} fontWeight={700} fill="#475569">
        {ribbon.labelText}
      </text>
      <text x={6} y={ribbon.labelY + 10} fontSize={7.5} fill="#64748b">
        mm / BOP
      </text>
      <line x1={ribbon.xStart} y1={ribbon.baselineY} x2={ribbon.xEnd} y2={ribbon.baselineY} stroke="#cbd5e1" strokeWidth={1} />
      <line
        x1={ribbon.xStart}
        y1={ribbon.threshY}
        x2={ribbon.xEnd}
        y2={ribbon.threshY}
        stroke="#0e6fb8"
        strokeWidth={1}
        strokeDasharray="3 3"
        opacity={0.65}
      />
      <text x={ribbon.xEnd + 4} y={ribbon.threshY + 3} fontSize={7.5} fontWeight={600} fill="#0e6fb8">
        3mm
      </text>
      {ribbon.sites.map((s) => (
        <g key={s.key}>
          {s.depth != null && (
            <>
              <rect
                x={s.sx - 4.5}
                y={s.barY}
                width={9}
                height={s.barHeight}
                rx={1.5}
                fill={s.barColor}
                opacity={s.barOpacity}
              />
              <text
                x={s.sx}
                y={s.numY}
                textAnchor="middle"
                fontSize={8.5}
                fontFamily="var(--font-mono), monospace"
                fontWeight={s.bold ? 700 : 500}
                fill={s.textColor}
              >
                {s.depth}
              </text>
            </>
          )}
          {s.bop && <circle cx={s.sx} cy={s.bopDotY} r={2.6} fill="#dc2626" />}
        </g>
      ))}
    </g>
  );
}

function OdontogramSvg({ layout }: { layout: OdontogramLayout }) {
  return (
    <svg
      className="dc-svg"
      viewBox={`0 0 ${layout.width} ${layout.height}`}
      role="img"
      aria-label={layout.ariaLabel}
    >
      <defs>
        <pattern id="dc-caries-hatch" width={5} height={5} patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
          <rect width={5} height={5} fill="#fecaca" />
          <line x1={0} y1={0} x2={0} y2={5} stroke="#dc2626" strokeWidth={2.4} />
        </pattern>
        <pattern id="dc-missing-hatch" width={6} height={6} patternUnits="userSpaceOnUse" patternTransform="rotate(-45)">
          <rect width={6} height={6} fill="#f8fafc" />
          <line x1={0} y1={0} x2={0} y2={6} stroke="#cbd5e1" strokeWidth={1.5} />
        </pattern>
      </defs>

      <rect x={0} y={0} width={layout.width} height={layout.height} rx={8} fill="#ffffff" />

      {/* Vertical midline guide */}
      <line
        x1={layout.midlineX}
        y1={14}
        x2={layout.midlineX}
        y2={layout.height - 14}
        stroke="#cbd5e1"
        strokeWidth={1.2}
        strokeDasharray="4 3"
      />

      {/* Arch midline divider band */}
      <rect
        x={layout.leftPad}
        y={256}
        width={layout.archSpanW}
        height={24}
        rx={4}
        fill="#f6f8fa"
        stroke="#e4e7eb"
        strokeWidth={1}
      />
      <text x={layout.leftPad + 12} y={271.5} fontSize={9.5} fontWeight={700} letterSpacing="0.04em" fill="#4b5563">
        RIGHT · Q1 UPPER / Q4 LOWER
      </text>
      <text
        x={layout.midlineX}
        y={271.5}
        textAnchor="middle"
        fontSize={9}
        fontWeight={700}
        letterSpacing="0.08em"
        fill="#094d80"
      >
        MIDLINE
      </text>
      <text
        x={layout.leftPad + layout.archSpanW - 12}
        y={271.5}
        textAnchor="end"
        fontSize={9.5}
        fontWeight={700}
        letterSpacing="0.04em"
        fill="#4b5563"
      >
        LEFT · Q2 UPPER / Q3 LOWER
      </text>

      {/* 4 Probing ribbons */}
      {layout.ribbons.map((ribbon) => (
        <ProbingRibbonSvg key={ribbon.id} ribbon={ribbon} />
      ))}

      {/* All 32 teeth (crowns, roots, labels, mobility/furcation badges) */}
      {layout.teethSlots.map((slot) => (
        <g key={slot.tooth}>
          <text
            x={slot.cx}
            y={slot.numY}
            textAnchor="middle"
            fontSize={10}
            fontWeight={700}
            fill={slot.isMissing ? "#94a3b8" : "#1f2933"}
          >
            #{slot.tooth}
          </text>
          <text
            x={slot.cx}
            y={slot.fdiY}
            textAnchor="middle"
            fontSize={8}
            fontFamily="var(--font-mono), monospace"
            fill="#64748b"
          >
            {slot.fdi}
          </text>
          {slot.badgeText && (
            <>
              <rect
                x={slot.cx - 17}
                y={slot.badgeY}
                width={34}
                height={12}
                rx={3}
                fill="#fef3c7"
                stroke="#d97706"
                strokeWidth={0.9}
              />
              <text
                x={slot.cx}
                y={slot.badgeY + 9}
                textAnchor="middle"
                fontSize={8}
                fontWeight={700}
                fill="#92400e"
              >
                {slot.badgeText}
              </text>
            </>
          )}
          <ToothRootSvg root={slot.root} />
          <ToothCrownSvg crown={slot.crown} />
        </g>
      ))}
    </svg>
  );
}

function ProbingTriplet({ vals }: { vals: { value: number | null; cls: string }[] }) {
  if (vals.every((v) => v.value == null)) return <>—</>;
  return (
    <>
      {vals.map((v, i) => (
        <span key={i}>
          {i > 0 ? "·" : ""}
          {v.value == null ? "–" : <span className={v.cls}>{v.value}</span>}
        </span>
      ))}
    </>
  );
}

export function DentalChartCard({ ctx, recActions, afterHeader }: ReactCardProps) {
  const vm = useMemo(() => extractDentalChartViewModel(ctx.bundle), [ctx.bundle]);
  const { summary } = vm;

  const hasIdent = Boolean(vm.patientBirthDate || summary.examDate || vm.providerName);
  const subtitle = hasIdent ? (
    <div className="rec-ident">
      {vm.patientBirthDate && (
        <span>
          DOB <strong>{vm.patientBirthDate}</strong>
        </span>
      )}
      {summary.examDate && (
        <span>
          Exam date <strong>{summary.examDate}</strong>
        </span>
      )}
      {vm.providerName && (
        <span>
          Clinician <strong>{vm.providerName}</strong>
        </span>
      )}
    </div>
  ) : undefined;

  const jumpItems = [
    { id: "dc-odontogram", label: "Odontogram" },
    { id: "dc-findings", label: "Findings", count: vm.notableFindings.length },
  ];

  return (
    <>
      <RecordHeader
        tags={vm.patientName ? ["Dental & Periodontal Chart"] : []}
        title={vm.patientName || vm.title}
        subtitle={subtitle}
        meta={ctx.label}
        recActions={recActions}
      />

      {afterHeader}
      <JumpNav items={jumpItems} />

      <div className="kpi-strip" id="summary">
        <div className="kpi-tile">
          <span className="k">Teeth charted</span>
          <span className="v">{summary.teethPresent} present</span>
          <span className="d">
            {summary.teethMissing} missing · {summary.teethImplants}{" "}
            {summary.teethImplants === 1 ? "implant" : "implants"}
          </span>
        </div>
        <div className={vm.bopKpiClass}>
          <span className="k">Bleeding on probing</span>
          <span className="v">{summary.sitesProbed || summary.bopPercent ? `${summary.bopPercent.toFixed(1)}%` : "No sites"}</span>
          <span className="d">
            {fmtInt(summary.bopSites)} of {fmtInt(summary.sitesProbed)} probed sites
          </span>
        </div>
        <div className={vm.pocketKpiClass}>
          <span className="k">Pockets ≥4 mm / ≥6 mm</span>
          <span className="v">
            {fmtInt(summary.sitesGe4mm)} / {fmtInt(summary.sitesGe6mm)}
          </span>
          <span className="d">{summary.sitesProbed || summary.maxProbingDepthMm ? `Max depth ${summary.maxProbingDepthMm} mm` : "No probing recorded"}</span>
        </div>
        <div className={vm.cariesKpiClass}>
          <span className="k">Active caries</span>
          <span className="v">
            {summary.activeCariesTeeth} {summary.activeCariesTeeth === 1 ? "tooth" : "teeth"}
          </span>
          <span className="d">
            {vm.totalCariesSurfaces > 0
              ? `${vm.totalCariesSurfaces} affected ${vm.totalCariesSurfaces === 1 ? "surface" : "surfaces"}`
              : "No active lesions"}
          </span>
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
            <span className="k">FHIR bundle</span>
            <span className="v">{fmtBytesShort(ctx.bundleBytes)}</span>
            <span className="d">{fmtInt(vm.resourceCount)} resources</span>
          </div>
        )}
      </div>

      {summary.note && (
        <div className="notice">
          <p>
            <b>Exam summary note:</b> {summary.note}
          </p>
        </div>
      )}

      <section id="dc-odontogram">
        <h2>Odontogram &amp; six-site probing</h2>
        <p className="note">
          Upper arch <code>#1–#16</code> (FDI 18–28) · Lower arch <code>#32–#17</code> (FDI 48–38).
          The dashed blue line marks 3 mm.
        </p>
        <div className="viz-card">
          <p className="viz-scroll-hint">Scroll horizontally to see all 32 teeth.</p>
          <div className="viz-scroll" role="region" aria-label="Dental chart" tabIndex={0}>
            <OdontogramSvg layout={vm.odontogram} />
          </div>
          {vm.notableFindings.length > 0 && (
            <nav className="dc-finding-jumps" aria-label="Jump to a tooth with findings">
              <span>Findings by tooth</span>
              {vm.notableFindings.map((row) => (
                <button
                  key={row.tooth}
                  type="button"
                  aria-controls={`dc-tooth-${row.tooth}`}
                  aria-label={`Tooth #${row.tooth}, FDI ${row.fdi}. Show findings`}
                  onClick={() => jumpToSection(`dc-tooth-${row.tooth}`)}
                >
                  #{row.tooth}
                </button>
              ))}
            </nav>
          )}
          <ul className="dc-legend" aria-label="Odontogram symbol key">
            <li>
              <i className="dc-sw dc-sw-present" aria-hidden="true" />
              Present (5 surfaces)
            </li>
            <li>
              <i className="dc-sw dc-sw-missing" aria-hidden="true" />
              Missing (×)
            </li>
            <li>
              <i className="dc-sw dc-sw-implant" aria-hidden="true" />
              Implant (IMP)
            </li>
            <li>
              <i className="dc-sw dc-sw-crown" aria-hidden="true" />
              Full crown
            </li>
            <li>
              <i className="dc-sw dc-sw-comp" aria-hidden="true" />
              Composite
            </li>
            <li>
              <i className="dc-sw dc-sw-amalg" aria-hidden="true" />
              Amalgam
            </li>
            <li>
              <i className="dc-sw dc-sw-rct" aria-hidden="true" />
              Root canal
            </li>
            <li>
              <i className="dc-sw dc-sw-caries" aria-hidden="true" />
              Active caries
            </li>
            <li>
              <i className="dc-sw dc-sw-bop" aria-hidden="true" />
              BOP site
            </li>
            <li>
              <i className="dc-sw dc-sw-p4" aria-hidden="true" />
              4–5 mm pocket
            </li>
            <li>
              <i className="dc-sw dc-sw-p6" aria-hidden="true" />
              ≥6 mm pocket
            </li>
            <li>
              <b>M# / F#</b> Mobility / Furcation
            </li>
          </ul>
        </div>
      </section>

      <section id="dc-findings">
        {vm.notableFindings.length === 0 ? (
          <>
            <h2>Clinical findings by tooth</h2>
            <div className="notice">
              <p>
                <b>No notable tooth findings recorded.</b> See the chart above for the sites examined.
              </p>
            </div>
          </>
        ) : (
          <>
            <h2>
              Notable clinical findings ({vm.notableFindings.length}{" "}
              {vm.notableFindings.length === 1 ? "tooth" : "teeth"})
            </h2>
            <p className="note">
              Teeth with probing depths ≥ 4 mm, bleeding on probing, mobility or furcation
              involvement, active caries, existing restorations, implants, or missing status.
              Probing triplets are ordered <code>MB·B·DB</code> (buccal) and <code>ML·L·DL</code>{" "}
              (lingual) in mm.
            </p>
            <div className="tablewrap stacks">
              <table>
                <thead>
                  <tr>
                    <th>Tooth</th>
                    <th>Status</th>
                    <th>Probing (mm)</th>
                    <th>BOP &amp; rec.</th>
                    <th>Mob / Furc</th>
                    <th>Caries &amp; restorations</th>
                  </tr>
                </thead>
                <tbody>
                  {vm.notableFindings.map((row) => {
                    const hasBopOrRec = row.bopCount > 0 || (row.minMargin != null && row.minMargin < 0);
                    const hasMf = row.mobility > 0 || row.furcation > 0;
                    const hasCr = row.caries.length > 0 || row.restorations.length > 0;

                    return (
                      <tr key={row.tooth} id={`dc-tooth-${row.tooth}`}>
                        <th scope="row" className="dc-nowrap">
                          <span className="dc-tnum">#{row.tooth}</span>{" "}
                          <span className="mono dc-fdi">FDI {row.fdi}</span>
                        </th>
                        <td data-label="Status">
                          <span className={row.statusPillClass}>{row.statusLabel}</span>
                        </td>
                        <td data-label="Probing (MB·B·DB / ML·L·DL)">
                          {row.hasProbing ? (
                            <>
                              <span className="mono dc-nowrap">
                                B <ProbingTriplet vals={row.buccalProbing} />
                              </span>
                              <br />
                              <span className="mono dc-nowrap">
                                L <ProbingTriplet vals={row.lingualProbing} />
                              </span>
                            </>
                          ) : (
                            "—"
                          )}
                        </td>
                        <td data-label="BOP & recession">
                          {hasBopOrRec ? (
                            <>
                              {row.bopCount > 0 && (
                                <span className="pill pill-alert">{row.bopCount}/6 BOP</span>
                              )}
                              {row.bopCount > 0 && row.minMargin != null && row.minMargin < 0 && " "}
                              {row.minMargin != null && row.minMargin < 0 && (
                                <span className="mono dc-nowrap">Rec {row.minMargin} mm</span>
                              )}
                            </>
                          ) : (
                            "—"
                          )}
                        </td>
                        <td data-label="Mobility / furcation">
                          {hasMf ? (
                            <>
                              {row.mobility > 0 && (
                                <span className="pill pill-warn">Mobility M{row.mobility}</span>
                              )}
                              {row.mobility > 0 && row.furcation > 0 && " "}
                              {row.furcation > 0 && (
                                <span className="pill pill-warn">Furcation F{row.furcation}</span>
                              )}
                            </>
                          ) : (
                            "—"
                          )}
                        </td>
                        <td data-label="Caries & restorations">
                          {hasCr ? (
                            <>
                              {row.caries.length > 0 && (
                                <span className="pill pill-alert">
                                  Caries: {row.caries.join(",")}
                                </span>
                              )}
                              {row.restorations.map((r, ri) => (
                                <span key={`${r.label}-${ri}`}>
                                  {row.caries.length > 0 || ri > 0 ? " " : ""}
                                  <span className="pill">
                                    {r.label}
                                    {r.surfacesText}
                                  </span>
                                </span>
                              ))}
                            </>
                          ) : (
                            "—"
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </>
        )}
      </section>
    </>
  );
}

export const dentalChartCard: ReactCardPlugin = {
  id: "dental-chart",
  label: "Dental & Periodontal Chart",
  canRender: scoreDentalChart,
  handlesFlags: false,
  handlesDenyConsents: false,
  hasDayPanel: false,
  css: CSS,
  downloadName: (ctx) => {
    const vm = extractDentalChartViewModel(ctx.bundle);
    return `dental-chart-${vm.slug}.fhir.json`;
  },
  shareCaption: (ctx) => {
    const vm = extractDentalChartViewModel(ctx.bundle);
    return {
      caption: `Dental & Periodontal Chart${vm.summary.examDate ? ` (${vm.summary.examDate})` : ""}`,
      filename: `dental-chart-${vm.slug}-qr.png`,
    };
  },
  Component: DentalChartCard,
};
