/**
 * web/components/cards/CiedImplantCard.tsx — Declarative React 19 CIED Implant Wallet Card.
 */
import { fmtDate } from "../../core/viewer/fhir-helpers.ts";
import {
  extractCiedImplantViewModel,
  humanizeSlug,
  scoreCiedImplant,
  type BatteryInfo,
  type SettingsInfo,
} from "../../core/viewer/view-models/cied-implant.ts";
import { JumpNav, QrCardKpiTile, RecordHeader } from "./CardPrimitives.tsx";
import type { ReactCardPlugin, ReactCardProps } from "./registry.ts";

/* ---------- Declarative SVG Gauges ---------- */

function BatteryGauge({ battery }: { battery: BatteryInfo }) {
  const W = 360;
  const H = 104;
  const x0 = 16;
  const barW = W - 32;
  const barY = 34;
  const barH = 22;

  const pct =
    battery.remainingPct != null
      ? Math.max(0, Math.min(100, battery.remainingPct))
      : battery.longevityYears != null
        ? Math.max(0, Math.min(100, Math.round((battery.longevityYears / 10) * 100)))
        : battery.statusCode === "EOL"
          ? 5
          : battery.statusCode === "ERI"
            ? 16
            : 75;

  const markerX = x0 + (pct / 100) * barW;
  const eolW = barW * 0.1;
  const eriW = barW * 0.15;
  const okW = barW * 0.75;

  const headline =
    battery.remainingPct != null
      ? `${battery.remainingPct}%`
      : battery.longevityYears != null
        ? `${battery.longevityYears.toFixed(1)} yrs`
        : battery.statusLabel;

  const aria = `CIED battery longevity gauge: status ${battery.statusLabel}${battery.remainingPct != null ? `, ${battery.remainingPct}% remaining` : ""}${battery.longevityYears != null ? `, estimated ${battery.longevityYears.toFixed(1)} years remaining` : ""}.`;

  const fillColor =
    battery.statusCode === "EOL" ? "#b91c1c" : battery.statusCode === "ERI" ? "#d97706" : "#094D80";

  return (
    <div className="viz-card">
      <div className="viz-head">
        <span className="cied-viz-title">Battery Longevity</span>
        <span className="cied-viz-val mono">
          {battery.statusLabel} · {headline}
        </span>
      </div>
      <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label={aria}>
        <defs>
          <pattern
            id="cied-eol-hatch"
            width={6}
            height={6}
            patternUnits="userSpaceOnUse"
            patternTransform="rotate(45)"
          >
            <rect width={6} height={6} fill="#fee2e2" />
            <line x1={0} y1={0} x2={0} y2={6} stroke="#b91c1c" strokeWidth={1.5} />
          </pattern>
        </defs>
        <rect
          x={x0}
          y={barY}
          width={Number(eolW.toFixed(1))}
          height={barH}
          fill="url(#cied-eol-hatch)"
          stroke="#b91c1c"
          strokeWidth={1}
        />
        <rect
          x={Number((x0 + eolW).toFixed(1))}
          y={barY}
          width={Number(eriW.toFixed(1))}
          height={barH}
          fill="#fef3c7"
          stroke="#b45309"
          strokeWidth={1}
        />
        <rect
          x={Number((x0 + eolW + eriW).toFixed(1))}
          y={barY}
          width={Number(okW.toFixed(1))}
          height={barH}
          fill="#e0f2fe"
          stroke="#0E6FB8"
          strokeWidth={1}
        />
        <rect
          x={x0}
          y={barY}
          width={Number(Math.max(3, markerX - x0).toFixed(1))}
          height={barH}
          fill={fillColor}
          fillOpacity={0.32}
        />
        <polygon
          points={`${markerX.toFixed(1)},${barY - 2} ${(markerX - 6).toFixed(1)},${barY - 12} ${(markerX + 6).toFixed(1)},${barY - 12}`}
          fill="#1F2933"
        />
        <line
          x1={Number(markerX.toFixed(1))}
          y1={barY - 2}
          x2={Number(markerX.toFixed(1))}
          y2={barY + barH + 4}
          stroke="#1F2933"
          strokeWidth={2.2}
        />
        <text
          x={Number((x0 + eolW / 2).toFixed(1))}
          y={barY + barH + 17}
          textAnchor="middle"
          fontSize={10}
          fontWeight={700}
          fill="#991b1b"
          fontFamily="var(--font-sans, sans-serif)"
        >
          EOL
        </text>
        <text
          x={Number((x0 + eolW + eriW / 2).toFixed(1))}
          y={barY + barH + 17}
          textAnchor="middle"
          fontSize={10}
          fontWeight={700}
          fill="#92400e"
          fontFamily="var(--font-sans, sans-serif)"
        >
          ERI
        </text>
        <text
          x={Number((x0 + eolW + eriW + okW / 2).toFixed(1))}
          y={barY + barH + 17}
          textAnchor="middle"
          fontSize={10}
          fontWeight={700}
          fill="#094D80"
          fontFamily="var(--font-sans, sans-serif)"
        >
          BOS / Normal Operating Range
        </text>
        <text x={x0} y={H - 6} fontSize={10} fill="#4B5563" fontFamily="var(--font-mono, monospace)">
          0%
        </text>
        <text
          x={x0 + barW}
          y={H - 6}
          textAnchor="end"
          fontSize={10}
          fill="#4B5563"
          fontFamily="var(--font-mono, monospace)"
        >
          100%
        </text>
      </svg>
      <p className="cied-viz-sub">
        {battery.longevityYears != null ? (
          <>
            Est. <strong>{battery.longevityYears.toFixed(1)} yrs</strong> remaining
          </>
        ) : (
          "Longevity not recorded"
        )}
        {battery.atBurdenPct != null && (
          <>
            {" "}
            · AT/AF burden <strong>{battery.atBurdenPct}%</strong>
          </>
        )}
        {battery.recentShocks != null && (
          <>
            {" "}
            · 12m shocks: <strong>{battery.recentShocks}</strong>
          </>
        )}
      </p>
    </div>
  );
}

function RateZonesGauge({ settings }: { settings: SettingsInfo }) {
  const W = 400;
  const H = 104;
  const x0 = 18;
  const barW = W - 36;
  const barY = 34;
  const barH = 22;
  const minBpm = 30;
  const maxBpm = Math.max(240, (settings.vfZoneBpm ?? 200) + 30);
  const xAt = (bpm: number) =>
    x0 + (Math.max(0, Math.min(maxBpm - minBpm, bpm - minBpm)) / (maxBpm - minBpm)) * barW;

  const upper = settings.upperTrackRate ?? settings.upperSensorRate;
  const lx = settings.lowerRate != null ? xAt(settings.lowerRate) : null;
  const ux = lx != null ? (upper != null ? xAt(upper) : lx + 28) : null;
  const vtx = settings.vtZoneBpm != null ? xAt(settings.vtZoneBpm) : null;
  const vfx = settings.vfZoneBpm != null ? xAt(settings.vfZoneBpm) : null;
  const endX = x0 + barW;

  const ticks = [40, 80, 120, 160, 200, 240].filter((t) => t <= maxBpm);

  const aria = `Programmed pacing and shock zones for mode ${settings.mode || "CIED"}: lower rate ${settings.lowerRate ?? "not recorded"} bpm${upper != null ? `, upper rate ${upper} bpm` : ""}${settings.vtZoneBpm != null ? `, VT zone ${settings.vtZoneBpm} bpm` : ""}${settings.vfZoneBpm != null ? `, VF shock zone ${settings.vfZoneBpm} bpm` : ""}.`;

  return (
    <div className="viz-card">
      <div className="viz-head">
        <span className="cied-viz-title">Programmed Rates &amp; Therapy Zones (bpm)</span>
        <span className="cied-viz-val mono">{settings.mode || "Not recorded"}</span>
      </div>
      <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label={aria}>
        <defs>
          <pattern
            id="cied-vf-hatch"
            width={6}
            height={6}
            patternUnits="userSpaceOnUse"
            patternTransform="rotate(-45)"
          >
            <rect width={6} height={6} fill="#fee2e2" />
            <line x1={0} y1={0} x2={0} y2={6} stroke="#b91c1c" strokeWidth={1.4} />
          </pattern>
        </defs>
        <rect x={x0} y={barY} width={barW} height={barH} fill="#f8fafc" stroke="#cbd5e1" />

        {lx != null && ux != null && settings.lowerRate != null && (
          <>
            <rect
              x={Number(lx.toFixed(1))}
              y={barY}
              width={Number(Math.max(4, ux - lx).toFixed(1))}
              height={barH}
              fill="#d6eaf7"
              stroke="#0E6FB8"
              strokeWidth={1.2}
            />
            <line
              x1={Number(lx.toFixed(1))}
              y1={barY - 6}
              x2={Number(lx.toFixed(1))}
              y2={barY + barH + 4}
              stroke="#094D80"
              strokeWidth={2}
            />
            <text
              x={Number(lx.toFixed(1))}
              y={barY - 10}
              textAnchor="middle"
              fontSize={10}
              fontWeight={700}
              fill="#094D80"
              fontFamily="var(--font-mono, monospace)"
            >
              LRL {settings.lowerRate}
            </text>
            {upper != null && (
              <>
                <line
                  x1={Number(ux.toFixed(1))}
                  y1={barY - 6}
                  x2={Number(ux.toFixed(1))}
                  y2={barY + barH + 4}
                  stroke="#094D80"
                  strokeWidth={1.5}
                  strokeDasharray="3 2"
                />
                <text
                  x={Number(ux.toFixed(1))}
                  y={barY + barH + 17}
                  textAnchor="middle"
                  fontSize={10}
                  fontWeight={600}
                  fill="#094D80"
                  fontFamily="var(--font-mono, monospace)"
                >
                  Max {upper}
                </text>
              </>
            )}
          </>
        )}

        {vtx != null && settings.vtZoneBpm != null && (
          <>
            <rect
              x={Number(vtx.toFixed(1))}
              y={barY}
              width={Number(Math.max(4, (vfx ?? endX) - vtx).toFixed(1))}
              height={barH}
              fill="#fef3c7"
              stroke="#b45309"
              strokeWidth={1.2}
            />
            <text
              x={Number(((vtx + (vfx ?? endX)) / 2).toFixed(1))}
              y={barY - 10}
              textAnchor="middle"
              fontSize={10}
              fontWeight={700}
              fill="#92400e"
              fontFamily="var(--font-mono, monospace)"
            >
              VT {settings.vtZoneBpm}+
            </text>
          </>
        )}

        {vfx != null && settings.vfZoneBpm != null && (
          <>
            <rect
              x={Number(vfx.toFixed(1))}
              y={barY}
              width={Number(Math.max(6, endX - vfx).toFixed(1))}
              height={barH}
              fill="url(#cied-vf-hatch)"
              stroke="#b91c1c"
              strokeWidth={1.3}
            />
            <text
              x={Number(((vfx + endX) / 2).toFixed(1))}
              y={barY + barH + 17}
              textAnchor="middle"
              fontSize={10}
              fontWeight={700}
              fill="#991b1b"
              fontFamily="var(--font-mono, monospace)"
            >
              VF {settings.vfZoneBpm}+
            </text>
          </>
        )}

        {ticks.map((t) => (
          <text
            key={t}
            x={Number(xAt(t).toFixed(1))}
            y={H - 5}
            textAnchor="middle"
            fontSize={9.5}
            fill="#64748b"
            fontFamily="var(--font-mono, monospace)"
          >
            {t}
          </text>
        ))}
      </svg>
      <p className="cied-viz-sub">
        Magnet response: <strong>{settings.magnetResponse || "Not recorded"}</strong>
        {settings.upperTrackRate != null &&
          settings.upperSensorRate != null &&
          settings.upperTrackRate !== settings.upperSensorRate && (
            <>
              {" "}
              · UTR {settings.upperTrackRate} / USR {settings.upperSensorRate} bpm
            </>
          )}
      </p>
    </div>
  );
}

/* ---------- Scoped Styles (.cied-*) ---------- */

const CSS = `
.cied-mri-banner { margin: var(--space-3) 0; padding: var(--space-4); border-radius: var(--radius-md); border: 2px solid var(--border-strong); }
.cied-mri-unsafe { background: #fef2f2; border-color: #b91c1c; border-left: 8px double #991b1b; color: #7f1d1d; }
.cied-mri-conditional { background: #fffbeb; border-color: #d97706; border-left: 8px solid #b45309; color: #78350f; }
.cied-mri-safe { background: #ecfdf5; border-color: #059669; border-left: 8px solid #047857; color: #065f46; }
.cied-mri-unknown { background: #f8fafc; border-color: #475569; border-left: 8px dashed #334155; color: var(--fg-1); }
.cied-mri-head { display: flex; flex-wrap: wrap; justify-content: space-between; align-items: center; gap: var(--space-2); }
.cied-mri-title { margin: 0; font-size: var(--fs-lg); font-weight: 800; letter-spacing: -0.01em; }
.cied-mri-badge { display: inline-flex; align-items: center; gap: 5px; font-size: var(--fs-xs); font-weight: 800; text-transform: uppercase; letter-spacing: 0.05em; padding: 3px 10px; border-radius: var(--radius-pill); }
.cied-mri-unsafe .cied-mri-badge { background: #991b1b; color: #fff; }
.cied-mri-conditional .cied-mri-badge { background: #b45309; color: #fff; }
.cied-mri-safe .cied-mri-badge { background: #047857; color: #fff; }
.cied-mri-unknown .cied-mri-badge { background: #334155; color: #fff; }
.cied-mri-chips { display: flex; flex-wrap: wrap; gap: 0.4rem; margin-top: var(--space-3); }
.cied-chip { display: inline-flex; align-items: center; gap: 4px; font-size: var(--fs-xs); font-weight: 650; padding: 3px 9px; border-radius: var(--radius-sm); background: rgba(255,255,255,0.85); border: 1px solid rgba(0,0,0,0.16); color: var(--fg-1); }
.cied-chip-danger { background: #fee2e2; border-color: #b91c1c; color: #7f1d1d; }
.cied-mri-note { margin: var(--space-2) 0 0; font-size: var(--fs-sm); color: var(--fg-1); }

.cied-flags { display: flex; flex-direction: column; gap: var(--space-2); margin: var(--space-2) 0 var(--space-3); }
.cied-flag { padding: var(--space-2) var(--space-3); border-radius: var(--radius-sm); border: 1.5px solid #dc2626; border-left: 6px solid #b91c1c; background: #fef2f2; color: #7f1d1d; font-size: var(--fs-sm); font-weight: 700; }
.cied-flag-warn { border-color: #d97706; border-left-color: #b45309; background: #fffbeb; color: #78350f; }

.cied-viz-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 16rem), 1fr)); gap: var(--space-3); margin: var(--space-4) 0; }
.cied-viz-grid .viz-card { margin: 0; min-width: 0; }
.cied-viz-title { font-size: var(--fs-sm); font-weight: 700; color: var(--fg-1); }
.cied-viz-val { font-size: var(--fs-sm); font-weight: 700; color: var(--brand-ink); }
.cied-viz-grid svg { display: block; width: 100%; height: auto; }
.cied-viz-sub { margin: var(--space-2) 0 0; font-size: var(--fs-xs); color: var(--fg-2); }

.cied-gen-card { padding: var(--space-4); border: 1.5px solid var(--border-strong); border-top: 4px solid var(--brand); border-radius: var(--radius-md); background: var(--surface); margin: var(--space-3) 0; }
.cied-gen-top { display: flex; flex-wrap: wrap; justify-content: space-between; align-items: baseline; gap: var(--space-2); margin-bottom: var(--space-3); }
.cied-gen-name { margin: 0; font-size: var(--fs-lg); font-weight: 700; color: var(--fg-1); }
.cied-gen-card .k { display: block; font-size: var(--fs-xs); font-weight: 600; text-transform: uppercase; letter-spacing: 0.04em; color: var(--fg-3); }
.cied-gen-card .v { display: block; font-size: var(--fs-sm); font-weight: 600; color: var(--fg-1); overflow-wrap: anywhere; margin-top: 2px; }
`;

/* ---------- Main Card Component ---------- */

function CiedImplantCardView({ ctx, recActions, afterHeader }: ReactCardProps) {
  const vm = extractCiedImplantViewModel(ctx.bundle);

  const hasWho = Boolean(vm.patientName || vm.birthDate || vm.gender || vm.lastDate);
  const hasAbandonedFlag =
    vm.mri?.abandonedLeadsPresent === true || vm.abandonedLeads.length > 0;
  const hasMriChips = Boolean(
    vm.mri?.maxFieldT != null ||
      vm.mri?.maxSarWkg != null ||
      vm.mri?.wholeBodyAllowed != null ||
      vm.mri?.mriModeRequired != null ||
      hasAbandonedFlag ||
      vm.mri?.abandonedLeadsPresent === false,
  );

  const hasPmDepFlag = vm.pacemakerDependent === true;
  const hasBatteryAlert = Boolean(
    vm.battery && (vm.battery.statusCode === "ERI" || vm.battery.statusCode === "EOL"),
  );
  const hasShockAlert = Boolean(vm.battery?.recentShocks != null && vm.battery.recentShocks > 0);
  const hasFlags = hasPmDepFlag || hasBatteryAlert || hasShockAlert;

  const jumpItems: { id: string; label: string }[] = [
    { id: "cied-generator", label: "Implanted Pulse Generator" },
    { id: "cied-leads", label: `Leads & Electrical Measurements (${vm.leads.length})` },
    ...(vm.unmapped.length > 0
      ? [{ id: "cied-extra", label: `Additional Device Measurements (${vm.unmapped.length})` }]
      : []),
    { id: "cied-team", label: "Implanting Center & Electrophysiologist" },
  ];

  const gen = vm.generator;

  return (
    <>
      <RecordHeader
        tags={vm.tags}
        title={vm.title}
        subtitle={
          hasWho ? (
            <div className="rec-ident">
              {vm.patientName && (
                <span>
                  <strong>{vm.patientName}</strong>
                </span>
              )}
              {vm.birthDate && (
                <span>
                  DOB <span className="mono">{vm.birthDate}</span>
                  {vm.age != null ? ` (${vm.age}y)` : ""}
                </span>
              )}
              {vm.gender && <span>{vm.gender}</span>}
              {vm.lastDate && (
                <span>
                  Last interrogation/implant: <span className="mono">{fmtDate(vm.lastDate)}</span>
                </span>
              )}
            </div>
          ) : undefined
        }
        meta={ctx.label}
        recActions={recActions}
      />

      {afterHeader}
      <JumpNav items={jumpItems} />

      {/* 1. BOLD HIGH-CONTRAST MRI SAFETY BANNER (Life safety first!) */}
      <div className={`cied-mri-banner cied-mri-${vm.mriState}`} role="alert">
        <div className="cied-mri-head">
          <p className="cied-mri-title">{vm.mriTitle}</p>
          <span className="cied-mri-badge">{vm.mri?.display || "MRI Safety"}</span>
        </div>
        {hasMriChips && (
          <div className="cied-mri-chips">
            {vm.mri?.maxFieldT != null && (
              <span className="cied-chip">
                Max Static Field: <strong className="mono">{vm.mri.maxFieldT} T</strong>
              </span>
            )}
            {vm.mri?.maxSarWkg != null && (
              <span className="cied-chip">
                Max SAR: <strong className="mono">{vm.mri.maxSarWkg} W/kg</strong>
              </span>
            )}
            {vm.mri?.wholeBodyAllowed != null && (
              <span className="cied-chip">
                Whole-Body Scan: <strong>{vm.mri.wholeBodyAllowed ? "Allowed" : "Restricted"}</strong>
              </span>
            )}
            {vm.mri?.mriModeRequired != null && (
              <span className="cied-chip">
                MRI Mode Required:{" "}
                <strong>{vm.mri.mriModeRequired ? "YES — Reprogram before scan" : "No"}</strong>
              </span>
            )}
            {hasAbandonedFlag ? (
              <span className="cied-chip cied-chip-danger">⛔ Abandoned / Capped Lead Present</span>
            ) : vm.mri?.abandonedLeadsPresent === false ? (
              <span className="cied-chip">✓ No Abandoned Leads</span>
            ) : null}
          </div>
        )}
        {vm.mri?.note && <p className="cied-mri-note">{vm.mri.note}</p>}
      </div>

      {/* Secondary clinical alerts */}
      {hasFlags && (
        <div className="cied-flags">
          {hasPmDepFlag && (
            <div className="cied-flag" role="alert">
              ⚡ PACEMAKER DEPENDENT — Do not inhibit pacing; ensure asynchronous magnet/backup
              pacing readiness during procedures.
            </div>
          )}
          {hasBatteryAlert && vm.battery && (
            <div className="cied-flag" role="alert">
              ⚠ BATTERY {vm.battery.statusLabel} — Generator replacement follow-up required
              {vm.battery.longevityYears != null
                ? ` (est. ${vm.battery.longevityYears.toFixed(1)} yrs)`
                : ""}
              .
            </div>
          )}
          {hasShockAlert && vm.battery?.recentShocks != null && (
            <div className="cied-flag cied-flag-warn" role="alert">
              ⚡ {vm.battery.recentShocks} ICD SHOCK{vm.battery.recentShocks === 1 ? "" : "S"}{" "}
              DELIVERED IN PAST 12 MONTHS — Review device interrogation log.
            </div>
          )}
        </div>
      )}

      {/* KPI strip */}
      <div className="kpi-strip" id="cied-summary">
        <div className="kpi-tile">
          <span className="k">Pacing Mode</span>
          <span className="v mono">{vm.settings?.mode || "Not recorded"}</span>
          <span className="d">
            {vm.settings?.lowerRate != null
              ? `LRL ${vm.settings.lowerRate} bpm`
              : "Rates not recorded"}
            {vm.settings?.vfZoneBpm != null ? ` · VF ${vm.settings.vfZoneBpm}+` : ""}
          </span>
        </div>
        <div className="kpi-tile">
          <span className="k">Pacemaker Dependent</span>
          <span className="v">
            {vm.pacemakerDependent === true
              ? "YES"
              : vm.pacemakerDependent === false
                ? "No"
                : "Not recorded"}
          </span>
          <span className="d">CIED dependency status</span>
        </div>
        <div className="kpi-tile">
          <span className="k">Battery</span>
          <span className="v mono">
            {vm.battery
              ? vm.battery.remainingPct != null
                ? `${vm.battery.remainingPct}%`
                : vm.battery.statusCode
              : "Not recorded"}
          </span>
          <span className="d">
            {vm.battery
              ? `${vm.battery.statusLabel}${vm.battery.longevityYears != null ? ` · ${vm.battery.longevityYears.toFixed(1)} yrs` : ""}`
              : "No interrogation"}
          </span>
        </div>
        <div className="kpi-tile">
          <span className="k">Leads</span>
          <span className="v">
            {vm.leads.length === 0 ? "Leadless" : `${vm.activeLeads.length} active`}
          </span>
          <span className="d">
            {vm.abandonedLeads.length > 0
              ? `⚠ ${vm.abandonedLeads.length} abandoned/capped`
              : vm.leads.length === 0
                ? "0 transvenous leads"
                : `${vm.leads.length} total lead${vm.leads.length === 1 ? "" : "s"}`}
          </span>
        </div>
        <QrCardKpiTile
          cardBytes={ctx.cardBytes}
          bundleBytes={ctx.bundleBytes}
          qrVersion={ctx.qrVersion}
          linkedKpi={ctx.linkedKpi}
        />
      </div>

      {/* Inline SVG gauges */}
      {(vm.battery || vm.settings) && (
        <div className="cied-viz-grid">
          {vm.battery && <BatteryGauge battery={vm.battery} />}
          {vm.settings && <RateZonesGauge settings={vm.settings} />}
        </div>
      )}

      {/* Generator Inventory Card */}
      <section id="cied-generator">
        <h2>Implanted Pulse Generator</h2>
        {gen ? (
          <div className="cied-gen-card">
            <div className="cied-gen-top">
              <h3 className="cied-gen-name">{gen.typeLabel}</h3>
              <span className="pill pill-ok">{gen.status || "active"}</span>
            </div>
            <div className="kv-grid">
              <div className="kv-item">
                <span className="k">Manufacturer</span>
                <span className="v">{gen.manufacturer || "Not recorded"}</span>
              </div>
              <div className="kv-item">
                <span className="k">Model</span>
                <span className="v mono">{gen.model || "Not recorded"}</span>
              </div>
              <div className="kv-item">
                <span className="k">Serial Number</span>
                <span className="v mono">{gen.serial || "Not recorded"}</span>
              </div>
              <div className="kv-item">
                <span className="k">Implant Date</span>
                <span className="v mono">
                  {gen.implantDate ? fmtDate(gen.implantDate) : "Not recorded"}
                </span>
              </div>
              <div className="kv-item">
                <span className="k">Implant Site</span>
                <span className="v">{gen.implantSite || "Not recorded"}</span>
              </div>
              <div className="kv-item">
                <span className="k">UDI-DI</span>
                <span className="v mono">{gen.udiDi || "Not recorded"}</span>
              </div>
              {gen.udiHrf && (
                <div className="kv-item" style={{ gridColumn: "1 / -1" }}>
                  <span className="k">UDI Full Carrier (HRF)</span>
                  <span className="v mono">{gen.udiHrf}</span>
                </div>
              )}
            </div>
          </div>
        ) : (
          <p className="note">No generator Device recorded in this Bundle.</p>
        )}
      </section>

      {/* Lead Inventory & Measurements Table */}
      <section id="cied-leads">
        <h2>Leads &amp; Electrical Measurements ({vm.leads.length})</h2>
        {vm.leads.length > 0 ? (
          <div className="tablewrap stacks">
            <table>
              <thead>
                <tr>
                  <th>Chamber &amp; Status</th>
                  <th>Lead Model &amp; Type</th>
                  <th>Serial</th>
                  <th>Implanted</th>
                  <th>Electrical (Ω / V / mV)</th>
                </tr>
              </thead>
              <tbody>
                {vm.leads.map((l, idx) => {
                  const stCls =
                    l.status === "active"
                      ? "pill pill-ok"
                      : l.status === "abandoned" || l.status === "capped"
                        ? "pill pill-alert"
                        : "pill pill-muted";
                  const stPrefix = l.status === "abandoned" || l.status === "capped" ? "⚠ " : "";
                  const msmtParts: string[] = [];
                  if (l.impedanceOhm != null) msmtParts.push(`${l.impedanceOhm} Ω`);
                  if (l.thresholdV != null) msmtParts.push(`${l.thresholdV.toFixed(2)} V`);
                  if (l.sensingMv != null) msmtParts.push(`${l.sensingMv.toFixed(1)} mV`);
                  return (
                    <tr key={l.ref || l.id || idx}>
                      <th scope="row">
                        {l.chamber}
                        <br />
                        <span className={stCls}>
                          {stPrefix}
                          {humanizeSlug(l.status)}
                        </span>
                      </th>
                      <td data-label="Device">
                        {[l.manufacturer, l.model].filter(Boolean).join(" ") || "Not recorded"}
                        {l.leadType && (
                          <>
                            <br />
                            <small>
                              {l.leadType}
                              {l.polarity ? ` · ${l.polarity}` : ""}
                            </small>
                          </>
                        )}
                      </td>
                      <td data-label="Serial" className="mono">
                        {l.serial || "Not recorded"}
                      </td>
                      <td data-label="Implanted" className="mono">
                        {l.implantDate ? fmtDate(l.implantDate) : "Not recorded"}
                      </td>
                      <td data-label="Electrical (Ω / V / mV)" className="mono">
                        {msmtParts.length ? msmtParts.join(" · ") : "Not recorded"}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        ) : (
          <p className="note">
            No transvenous leads recorded (leadless device or leads not recorded).
          </p>
        )}
      </section>

      {/* Unmapped / extra measurements */}
      {vm.unmapped.length > 0 && (
        <section id="cied-extra">
          <h2>Additional Device Measurements ({vm.unmapped.length})</h2>
          <div className="tablewrap stacks">
            <table>
              <thead>
                <tr>
                  <th>Measurement</th>
                  <th>Code</th>
                  <th>Value</th>
                </tr>
              </thead>
              <tbody>
                {vm.unmapped.map((u, idx) => (
                  <tr key={idx}>
                    <th scope="row">{u.label}</th>
                    <td data-label="Code" className="mono">
                      {u.code || "—"}
                    </td>
                    <td data-label="Value" className="mono">
                      {u.value}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}

      {/* Clinical Care Team & Center */}
      <section id="cied-team">
        <h2>Implanting Center &amp; Electrophysiologist</h2>
        <dl className="facts">
          <div>
            <dt>Implanting Center</dt>
            <dd>{vm.orgName || "Not recorded"}</dd>
          </div>
          <div>
            <dt>Electrophysiologist</dt>
            <dd>{vm.practitionerName || "Not recorded"}</dd>
          </div>
          <div>
            <dt>Clinic Phone</dt>
            <dd>
              {vm.practitionerPhone ? (
                vm.practitionerTelHref ? (
                  <a className="tel-btn" href={vm.practitionerTelHref}>
                    ☎ Call {vm.practitionerPhone}
                  </a>
                ) : (
                  <span className="mono">{vm.practitionerPhone}</span>
                )
              ) : (
                "Not recorded"
              )}
            </dd>
          </div>
          <div>
            <dt>Last Interrogation</dt>
            <dd className="mono">
              {vm.battery?.date ? fmtDate(vm.battery.date) : "Not recorded"}
            </dd>
          </div>
        </dl>
      </section>
    </>
  );
}

export const ciedImplantCard: ReactCardPlugin = {
  id: "cied-implant",
  label: "CIED Implant Wallet Card",
  canRender: scoreCiedImplant,
  hasDayPanel: false,
  css: CSS,
  downloadName: () => "cied-implant.fhir.json",
  shareCaption: (ctx) => {
    const vm = extractCiedImplantViewModel(ctx.bundle);
    return {
      caption: `CIED Wallet Card — ${vm.generator?.typeLabel ?? "Cardiac Implant"} (${vm.mriHeadTag})`,
      filename: "cied-implant-qr.png",
    };
  },
  Component: CiedImplantCardView,
};
