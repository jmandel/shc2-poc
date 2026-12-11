import { Fragment, useMemo, useRef, type KeyboardEvent, type MouseEvent, type PointerEvent } from "react";
import { CHECK_BYTES } from "../../../src/card.ts";
import { shareLines } from "../../site/shared/bytemap.ts";
import { CODEC_SHA256_HEX, num } from "../../site/shared/runtime.ts";
import { fmtBits } from "../../site/shared/trace.ts";
import {
  bits2,
  BYTE_MAP_LABEL_MIN,
  bytesForDay,
  catLabel,
  computeCategoryByteCounts,
  computeSparklineLayout,
  computeStyleMap,
  dateOfSpan,
  daysText,
  glossParts,
  hex2,
  pctText,
  poolModeLabel,
  runDays,
  type ExplainCard,
} from "../../core/explain/model.ts";
import { useExplainStore } from "../../stores/explain-store.ts";

const utf8 = new TextEncoder();

/** Declaratively renders trace text with inline concept glosses (`<span className="gl">`). */
export function GlossText({
  text,
  glossMap,
}: {
  text: string;
  glossMap: ReadonlyMap<string, string>;
}) {
  const parts = useMemo(() => glossParts(text, glossMap), [text, glossMap]);
  return (
    <>
      {parts.map((p, i) => (
        <Fragment key={i}>
          {p.text}
          {p.gloss ? (
            <>
              {" "}
              <span className="gl">({p.gloss})</span>
            </>
          ) : null}
        </Fragment>
      ))}
    </>
  );
}

export function ByteMapView({
  card,
  prefixItems,
  onInspectDay,
}: {
  card: ExplainCard;
  prefixItems: readonly string[];
  onInspectDay: (day: number) => void;
}) {
  const bm = useExplainStore((s) => s.byteMap);
  const hoverByte = useExplainStore((s) => s.hoverByte);
  const focusByte = useExplainStore((s) => s.focusByte);
  const togglePinByte = useExplainStore((s) => s.togglePinByte);
  const unpinByte = useExplainStore((s) => s.unpinByte);
  const toggleCategory = useExplainStore((s) => s.toggleCategory);
  const highlightStringPool = useExplainStore((s) => s.highlightStringPool);
  const hoverDay = useExplainStore((s) => s.hoverDay);
  const togglePinDay = useExplainStore((s) => s.togglePinDay);
  const setPinnedDay = useExplainStore((s) => s.setPinnedDay);

  const mapRef = useRef<HTMLDivElement>(null);
  const sparkRef = useRef<SVGSVGElement>(null);

  const map = card.byteMap;
  const refBytes = map.codecRefBytes;
  const totalBytes = map.bytes.length;
  const inputBytes = card.card.length - refBytes - CHECK_BYTES;
  const poolBytes = map.poolBytes;
  const rcBytes = inputBytes - poolBytes;
  const poolMode = card.trace.poolMode ?? "none";
  const poolStart = refBytes;
  const poolEnd = refBytes + poolBytes - 1;
  const days = card.span?.days ?? 0;

  const styleOf = useMemo(() => computeStyleMap(map), [map]);
  const counts = useMemo(() => computeCategoryByteCounts(map), [map]);
  const sparkLayout = useMemo(
    () => computeSparklineLayout(card.dayCosts, days, card.spans),
    [card.dayCosts, days, card.spans],
  );

  const cycleIndex = (day: number) =>
    card.spans.find((c) => day >= c.from && day <= c.to)?.index ?? null;

  const activeSparkDay = bm.hoveredDay ?? bm.pinnedDay;
  const highlightedDayBytes = useMemo(() => {
    if (activeSparkDay == null) return new Set<number>();
    return new Set(bytesForDay(map, activeSparkDay));
  }, [map, activeSparkDay]);

  const scrollToCell = (offset: number, focus = false, preventScroll = false) => {
    const el = mapRef.current?.querySelector<HTMLButtonElement>(`.bm-b[data-o="${offset}"]`);
    if (!el) return;
    if (focus) {
      el.focus({ preventScroll });
    }
    if (!preventScroll) {
      el.scrollIntoView({ block: "nearest" });
    }
  };

  const scrollToCategoryRun = (cat: string) => {
    const runs = mapRef.current?.querySelectorAll<HTMLElement>(".bm-run");
    if (!runs) return;
    for (const run of runs) {
      if (run.dataset.cat === cat) {
        run.scrollIntoView({ block: "nearest" });
        return;
      }
    }
  };

  const moveFocusToByte = (target: number, scroll = true) => {
    const clamped = Math.max(0, Math.min(totalBytes - 1, target));
    focusByte(clamped);
    const el = mapRef.current?.querySelector<HTMLButtonElement>(`.bm-b[data-o="${clamped}"]`);
    if (el) {
      el.focus({ preventScroll: !scroll });
    }
  };

  const handleUnpin = () => {
    const was = bm.pinnedByte;
    unpinByte();
    if (was != null) {
      const el = mapRef.current?.querySelector<HTMLButtonElement>(`.bm-b[data-o="${was}"]`);
      el?.focus();
    }
  };

  const handleMapKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    const step: Record<string, number> = {
      ArrowRight: 1,
      ArrowLeft: -1,
      ArrowDown: 16,
      ArrowUp: -16,
      PageDown: 128,
      PageUp: -128,
    };
    if (e.key in step) {
      e.preventDefault();
      moveFocusToByte(bm.focusedByte + step[e.key]!);
    } else if (e.key === "Home") {
      e.preventDefault();
      moveFocusToByte(0);
    } else if (e.key === "End") {
      e.preventDefault();
      moveFocusToByte(totalBytes - 1);
    } else if (e.key === "Escape") {
      handleUnpin();
    }
  };

  const dayFromClientX = (clientX: number): number => {
    const svg = sparkRef.current;
    if (!svg || days <= 0) return 0;
    const rect = svg.getBoundingClientRect();
    const frac = Math.max(0, Math.min(0.999999, (clientX - rect.left) / Math.max(1, rect.width)));
    return Math.floor(frac * days);
  };

  const handleSparkPointerMove = (e: PointerEvent<SVGSVGElement>) => {
    hoverDay(dayFromClientX(e.clientX));
  };

  const handleSparkPointerLeave = () => {
    hoverDay(null);
  };

  const handleSparkClick = (e: MouseEvent<SVGSVGElement>) => {
    const d = dayFromClientX(e.clientX);
    const willPin = bm.pinnedDay !== d;
    togglePinDay(d);
    if (willPin) {
      const offs = bytesForDay(map, d);
      if (offs.length > 0) scrollToCell(offs[0]!, false, false);
    }
  };

  const handleSparkKeyDown = (e: KeyboardEvent<SVGSVGElement>) => {
    if (days <= 0) return;
    if (e.key === "ArrowRight" || e.key === "ArrowLeft") {
      e.preventDefault();
      const next =
        bm.pinnedDay == null
          ? 0
          : Math.max(0, Math.min(days - 1, bm.pinnedDay + (e.key === "ArrowRight" ? 1 : -1)));
      setPinnedDay(next, false);
    } else if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      if (bm.pinnedDay != null) {
        setPinnedDay(bm.pinnedDay, true);
        const offs = bytesForDay(map, bm.pinnedDay);
        if (offs.length > 0) scrollToCell(offs[0]!, false, false);
      }
    } else if (e.key === "Escape") {
      setPinnedDay(null, false);
    }
  };

  const handleLegendClick = (cat: string) => {
    const turningOn = bm.activeCategory !== cat;
    toggleCategory(cat);
    if (turningOn) scrollToCategoryRun(cat);
  };

  const handleHighlightPool = () => {
    highlightStringPool();
    scrollToCategoryRun("stringPool");
  };

  // Wire region bar segments
  const wireSegs = [
    { key: "ref", label: "Codec ref", bytes: refBytes },
    ...(poolBytes > 0 ? [{ key: "pool", label: "String pool", bytes: poolBytes }] : []),
    { key: "rc", label: "Range coder", bytes: rcBytes },
    { key: "chk", label: "Check", bytes: CHECK_BYTES },
  ];

  const term = card.trace.terminationBits256;
  const rcSymCount =
    poolBytes > 0 ? Math.max(0, card.trace.symbols.length - 1) : card.trace.symbols.length;
  const rcSymbolBits256 = map.symbolBits256 - poolBytes * 2048;

  const readOffset = bm.hoveredByte ?? bm.focusedByte;
  const readByteInfo = map.bytes[readOffset];
  const readByteVal = card.card[readOffset] ?? 0;

  const pinnedByteInfo = bm.pinnedByte != null ? map.bytes[bm.pinnedByte] : undefined;
  const pinnedByteVal = bm.pinnedByte != null ? (card.card[bm.pinnedByte] ?? 0) : 0;

  // String pool spotlight data
  const poolRaw = card.trace.poolRawBytes ?? 0;
  const poolStrings = card.trace.poolStrings ?? [];
  const poolRangeLabel =
    poolBytes === 1 ? `Byte ${poolStart}` : `Bytes ${poolStart}–${num.format(poolEnd)}`;
  const poolBadge = poolModeLabel(poolMode);
  const poolSaved = poolRaw - poolBytes;
  const poolPctSaved = poolRaw > 0 ? Math.round((100 * poolSaved) / poolRaw) : 0;
  const poolRatioW = Math.max(
    4,
    Math.min(100, Math.round((100 * poolBytes) / Math.max(poolRaw, poolBytes, 1))),
  );

  // Active sparkline readout values
  const sparkOffs = activeSparkDay != null ? bytesForDay(map, activeSparkDay) : [];
  const sparkCost = activeSparkDay != null ? (card.dayCosts[activeSparkDay] ?? 0) : 0;
  const sparkByteDesc =
    sparkOffs.length === 0
      ? "spread inside quiet-run symbols"
      : sparkOffs.length === 1
        ? `byte ${sparkOffs[0]}`
        : `bytes ${sparkOffs[0]}–${sparkOffs[sparkOffs.length - 1]} (${sparkOffs.length} bytes)`;
  const sparkCursorX =
    activeSparkDay != null && days > 0 ? (((activeSparkDay + 0.5) / days) * 720).toFixed(2) : "-10";

  const jumpRuns = useMemo(
    () =>
      map.runs
        .map((r, ri) => ({ r, ri }))
        .filter(
          ({ r }) =>
            r.to - r.from + 1 >= BYTE_MAP_LABEL_MIN ||
            r.cat === "reference" ||
            r.cat === "stringPool" ||
            r.cat === "check",
        ),
    [map.runs],
  );

  return (
    <>
      <h2 tabIndex={-1}>3. The card, byte by byte</h2>
      <p>
        All {num.format(card.card.length)} bytes of the card. Bytes 0–{refBytes - 1} ({refBytes} B)
        are the hash-addressed codec reference: byte 0 (<code>{hex2(card.card[0] ?? 0)}</code>)
        selects hash-addressing, followed by the 32-byte SHA-256 of <code>cycle-log.wasm</code> (
        <code>{CODEC_SHA256_HEX.slice(0, 12)}…</code>).{" "}
        {poolBytes > 0
          ? poolBytes === 1
            ? (
                <>
                  Byte {poolStart}, <code>{hex2(card.card[poolStart] ?? 0)}</code>, is the empty
                  string-pool sentinel.{" "}
                </>
              )
            : (
                <>
                  Bytes {poolStart}–{num.format(poolEnd)} ({num.format(poolBytes)} B) are the
                  leading compressed string pool ({poolBadge}).{" "}
                </>
              )
          : null}
        The next {num.format(rcBytes)} bytes are the adaptive range coder&apos;s stream (coding
        mode: &ldquo;{card.trace.mode}&rdquo;). The last {CHECK_BYTES},{" "}
        <code>{[...card.card.slice(-CHECK_BYTES)].map(hex2).join(" ")}</code>, are the check: the
        first {CHECK_BYTES} bytes of the SHA-256 of everything before them.
      </p>

      {/* Wire region summary bar */}
      <div className="wr-wrap" role="region" aria-label="Wire layout regions">
        <div className="wr-bar" aria-hidden="true">
          {wireSegs.map((s) => {
            const pct = Math.max(1.5, (100 * s.bytes) / Math.max(1, card.card.length));
            return (
              <span
                key={s.key}
                className={`wr-seg wr-seg--${s.key}`}
                style={{ flex: `${pct.toFixed(2)} 1 0%` }}
                title={`${s.label}: ${num.format(s.bytes)} B (${pctText(s.bytes, card.card.length)})`}
              />
            );
          })}
        </div>
        <div className="wr-legend">
          {wireSegs.map((s) => (
            <span key={s.key} className="wr-item">
              <i className={`wr-dot wr-seg--${s.key}`} aria-hidden="true" />
              {s.label} <span className="mono">{num.format(s.bytes)} B</span>
            </span>
          ))}
        </div>
      </div>

      {/* String pool spotlight card */}
      {poolBytes > 0 &&
        (poolRaw === 0 || poolStrings.length === 0 ? (
          <div className="sp-card sp-card--empty" role="region" aria-label="String pool summary">
            <div className="sp-head">
              <div className="sp-title">
                <span className="sp-eyebrow">{poolRangeLabel}</span> <strong>String pool</strong>{" "}
                <span className="sp-badge">{poolBadge}</span>
              </div>
              <button
                type="button"
                className="small sp-hl"
                data-sp-hl=""
                onClick={handleHighlightPool}
              >
                Highlight byte {poolStart}
              </button>
            </div>
            <p className="sp-desc">
              This card carries no free-text names, custom URIs or display labels, so the leading
              string pool is a single <code>0x00</code> sentinel byte (
              {pctText(poolBytes, card.card.length)} of the card). The range coder starts
              immediately at byte {poolStart + 1}.
            </p>
          </div>
        ) : (
          <div className="sp-card" role="region" aria-label="String pool spotlight">
            <div className="sp-head">
              <div className="sp-title">
                <span className="sp-eyebrow">{poolRangeLabel}</span> <strong>String pool</strong>{" "}
                <span className="sp-badge sp-badge--active">{poolBadge}</span>
              </div>
              <button
                type="button"
                className="small sp-hl"
                data-sp-hl=""
                onClick={handleHighlightPool}
              >
                Highlight in byte map
              </button>
            </div>
            <div className="sp-metrics">
              <div className="sp-stat">
                <span className="sp-k">Raw UTF-8</span>
                <span className="sp-v mono">{num.format(poolRaw)} B</span>
              </div>
              <div className="sp-arrow" aria-hidden="true">
                →
              </div>
              <div className="sp-stat">
                <span className="sp-k">On wire</span>
                <span className="sp-v mono">{num.format(poolBytes)} B</span>
              </div>
              <div className="sp-stat">
                <span className="sp-k">Savings</span>
                <span className="sp-v mono">
                  {poolSaved >= 0 ? `−${poolPctSaved}%` : `+${Math.abs(poolPctSaved)}%`}
                </span>
              </div>
              <div className="sp-stat">
                <span className="sp-k">Strings</span>
                <span className="sp-v mono">{num.format(poolStrings.length)}</span>
              </div>
            </div>
            <div className="sp-bar-wrap" aria-hidden="true">
              <div className="sp-bar-raw">
                <span className="sp-bar-comp" style={{ width: `${poolRatioW}%` }} />
              </div>
            </div>
            <p className="sp-desc">
              All distinct free-text values (names, source app, custom URIs, non-numeric codes,
              display labels and units) are packed once up front with{" "}
              the legacy string pool (<code>strpool</code>) before the range coder starts at byte{" "}
              {num.format(poolStart + poolBytes)}.
            </p>
            <details className="sp-list-det">
              <summary>
                Inspect {num.format(poolStrings.length)} string
                {poolStrings.length === 1 ? "" : "s"} in the pool ({num.format(poolRaw)} B raw)
              </summary>
              <ol className="sp-list">
                {poolStrings.map((s, idx) => (
                  <li key={idx}>
                    <span className="sp-idx">#{idx + 1}</span>
                    <code>{s}</code>
                    <span className="sp-len">{num.format(utf8.encode(s).length)} B</span>
                  </li>
                ))}
              </ol>
            </details>
          </div>
        ))}

      {/* Interactive Day Sparkline SVG */}
      {sparkLayout && (
        <div className="spark-card" role="region" aria-label="Per-day bit-cost sparkline">
          <div className="spark-head">
            <strong>Bits per day across {num.format(days)} days</strong>
            <span className="note">
              mean {sparkLayout.meanCost.toFixed(1)} bits/day · peak{" "}
              {sparkLayout.maxCost.toFixed(1)} bits · hover or click a day to highlight its bytes
              below
            </span>
          </div>
          <div className="spark-svg-wrap">
            <svg
              ref={sparkRef}
              className="spark-svg"
              id="bm-spark"
              viewBox={`0 0 ${sparkLayout.width} ${sparkLayout.height}`}
              preserveAspectRatio="none"
              role="img"
              aria-label={`Bar chart of bit cost per day across ${days} days, peak ${sparkLayout.maxCost.toFixed(1)} bits`}
              tabIndex={0}
              onPointerMove={handleSparkPointerMove}
              onPointerLeave={handleSparkPointerLeave}
              onClick={handleSparkClick}
              onKeyDown={handleSparkKeyDown}
            >
              <line
                className="spark-axis"
                x1={0}
                y1={sparkLayout.padTop + sparkLayout.plotHeight}
                x2={sparkLayout.width}
                y2={sparkLayout.padTop + sparkLayout.plotHeight}
              />
              <line
                className="spark-mean"
                x1={0}
                y1={sparkLayout.meanY.toFixed(2)}
                x2={sparkLayout.width}
                y2={sparkLayout.meanY.toFixed(2)}
              />
              {sparkLayout.onsetMarks.map((mark) => (
                <Fragment key={mark.index}>
                  <line
                    className="spark-onset"
                    x1={mark.x.toFixed(2)}
                    y1={sparkLayout.padTop - 3}
                    x2={mark.x.toFixed(2)}
                    y2={sparkLayout.padTop + sparkLayout.plotHeight}
                  />
                  <text className="spark-ctick" x={mark.x.toFixed(2)} y={10}>
                    C{mark.index}
                  </text>
                </Fragment>
              ))}
              {sparkLayout.bars.map((bar, i) => (
                <rect
                  key={i}
                  className={
                    bar.variant === "dense"
                      ? "spark-bar spark-bar--dense"
                      : bar.variant === "quiet"
                        ? "spark-bar spark-bar--quiet"
                        : "spark-bar"
                  }
                  x={bar.x.toFixed(2)}
                  y={bar.y.toFixed(2)}
                  width={bar.width.toFixed(2)}
                  height={bar.height.toFixed(2)}
                  data-day={bar.peakDay}
                />
              ))}
              <line
                className="spark-cursor"
                id="bm-spark-cur"
                x1={sparkCursorX}
                y1={sparkLayout.padTop}
                x2={sparkCursorX}
                y2={sparkLayout.padTop + sparkLayout.plotHeight}
              />
            </svg>
            <div className="spark-axis-labels">
              <span>{dateOfSpan(card.span, 0)} (day 0)</span>
              <span>
                {dateOfSpan(card.span, days - 1)} (day {num.format(days - 1)})
              </span>
            </div>
          </div>
          <p className="spark-read" id="bm-spark-read" aria-live="polite">
            {activeSparkDay == null ? (
              "Hover or use arrow keys on the chart to trace any day's bit cost into the byte map below."
            ) : (
              <>
                <b>
                  Day {activeSparkDay} ({dateOfSpan(card.span, activeSparkDay)})
                </b>
                : <b>{sparkCost.toFixed(1)} bits</b> · {sparkByteDesc}{" "}
                <button
                  type="button"
                  className="small"
                  data-day={activeSparkDay}
                  onClick={() => onInspectDay(activeSparkDay)}
                >
                  Inspect day {activeSparkDay}
                </button>
                {bm.pinnedDay === activeSparkDay && sparkOffs.length > 0 && (
                  <>
                    {" "}
                    <span className="note">(pinned in byte map)</span>
                  </>
                )}
              </>
            )}
          </p>
        </div>
      )}

      <p className="note">
        String-pool bytes have exact boundaries. Inside the range coder, symbols share fractional
        bits: each of the {num.format(rcSymCount)} range-coder symbols is placed at its cumulative
        cost ({fmtBits(rcSymbolBits256)} bits across {num.format(rcBytes * 8)} bits; termination{" "}
        {term <= 0 ? `saves ${fmtBits(-term)}` : `adds ${fmtBits(term)}`}, scale{" "}
        {map.scale.toFixed(4)}), and each byte takes the category holding most of its 8 bits.
      </p>

      {/* Category legend */}
      <ul className="bm-legend" aria-label="Categories: select one to highlight its bytes">
        {[...styleOf.keys()].map((cat) => {
          const cnt = counts.get(cat) ?? 0;
          const regionClass =
            cat === "reference"
              ? " bm-key--ref"
              : cat === "stringPool"
                ? " bm-key--pool"
                : cat === "check"
                  ? " bm-key--chk"
                  : "";
          return (
            <li key={cat}>
              <button
                type="button"
                className={`bm-key s${styleOf.get(cat)}${regionClass}`}
                data-cat={cat}
                aria-pressed={bm.activeCategory === cat}
                onClick={() => handleLegendClick(cat)}
              >
                <i aria-hidden="true" />
                {catLabel(cat)}{" "}
                <span className="n">
                  {num.format(cnt)} B · {pctText(cnt, totalBytes)}
                </span>
              </button>
            </li>
          );
        })}
      </ul>

      <p className="note bm-help">
        Hover or move with the arrow keys for a summary of a byte; click, tap, Enter or Space to
        inspect what lives in it. A dashed left edge marks a byte where a new cycle begins.
      </p>

      {/* Jump selector for long byte maps */}
      {totalBytes > 120 && (
        <label className="bm-jump">
          Jump to{" "}
          <select
            id="bm-jump"
            onChange={(e) => {
              const ri = Number(e.target.value);
              const r = map.runs[ri];
              if (!r) return;
              document.getElementById(`bm-run-${ri}`)?.scrollIntoView({ block: "start" });
              moveFocusToByte(r.from, false);
            }}
          >
            {jumpRuns.map(({ r, ri }) => (
              <option key={ri} value={ri}>
                {catLabel(r.cat)},{" "}
                {r.from === r.to ? `byte ${r.from}` : `bytes ${r.from}–${r.to}`}
              </option>
            ))}
          </select>
        </label>
      )}

      {/* One-line byte readout */}
      <p className="bm-read" id="bm-read" aria-live="polite">
        Byte {readOffset}:{" "}
        {readByteInfo && (
          <>
            <b>0x{hex2(readByteVal)}</b> ={" "}
            <span className="mono">{readByteVal.toString(2).padStart(8, "0")}</span>;{" "}
            {readByteInfo.cat === "reference"
              ? readOffset === 0
                ? "hash-addressed codec tag (0x00 || SHA-256 of cycle-log.wasm)"
                : `hash-addressed codec reference (SHA-256 byte ${readOffset} of 32 for cycle-log.wasm)`
              : readByteInfo.cat === "stringPool"
                ? readOffset - refBytes === 0
                  ? poolBytes === 1
                    ? "empty string pool header (0x00)"
                    : `string pool lead header byte (${poolBadge}, ${num.format(poolBytes)} B total)`
                  : `compressed string pool payload (${poolBadge}, byte ${readOffset - refBytes + 1} of ${poolBytes})`
                : readByteInfo.cat === "check"
                  ? "the check (SHA-256 of the bytes before it)"
                  : `${catLabel(readByteInfo.cat).toLowerCase()}${
                      readByteInfo.days ? `, ${daysText(readByteInfo.days, card.span)}` : ""
                    }; ${num.format(readByteInfo.shares.length)} symbol${
                      readByteInfo.shares.length === 1 ? "" : "s"
                    }`}
          </>
        )}
      </p>

      {/* Byte map grid */}
      <div
        ref={mapRef}
        className={`bm-map${totalBytes > 120 ? " tall" : ""}${bm.activeCategory ? " hl" : ""}`}
        id="bm-map"
        data-align-skip=""
        role="group"
        aria-label="The card's bytes"
        onKeyDown={handleMapKeyDown}
      >
        {map.runs.map((r, ri) => {
          const n = r.to - r.from + 1;
          const rDays = runDays(map, r.from, r.to);
          const extraLabel =
            r.cat === "stringPool"
              ? `, ${poolBadge}`
              : rDays
                ? `, ${daysText(rDays, card.span)}`
                : "";
          const label = `${catLabel(r.cat)}, byte${
            n > 1 ? `s ${r.from}–${r.to}` : ` ${r.from}`
          }${extraLabel}`;
          const regionMod =
            r.cat === "reference"
              ? " bm-run--ref"
              : r.cat === "stringPool"
                ? " bm-run--pool"
                : r.cat === "check"
                  ? " bm-run--chk"
                  : "";
          const isOn = bm.activeCategory === r.cat;

          let prevCycle: number | null = null;
          const cells = [];
          for (let o = r.from; o <= r.to; o++) {
            const b = map.bytes[o]!;
            const cy = b.days ? cycleIndex(b.days[0]) : null;
            const newCycle = cy != null && prevCycle != null && cy !== prevCycle;
            if (cy != null) prevCycle = cy;
            const val = card.card[o] ?? 0;
            const isDayHl = highlightedDayBytes.has(o);
            const isPinned = bm.pinnedByte === o;
            cells.push(
              <button
                key={o}
                type="button"
                className={`bm-b${newCycle ? " cy" : ""}${isDayHl ? " day-hl" : ""}`}
                data-o={o}
                tabIndex={o === bm.focusedByte ? 0 : -1}
                aria-pressed={isPinned ? true : undefined}
                aria-label={`Byte ${o}, ${hex2(val)}, ${catLabel(b.cat)}`}
                onMouseEnter={() => hoverByte(o)}
                onFocus={() => focusByte(o)}
                onClick={() => togglePinByte(o)}
              >
                {hex2(val)}
              </button>,
            );
          }

          return (
            <div
              key={ri}
              className={`bm-run s${styleOf.get(r.cat)}${regionMod}${
                n >= BYTE_MAP_LABEL_MIN ? " wide" : ""
              }${isOn ? " on" : ""}`}
              data-cat={r.cat}
              id={`bm-run-${ri}`}
              role="group"
              aria-label={label}
            >
              {n >= BYTE_MAP_LABEL_MIN ? (
                <span className="bm-rl">{label}</span>
              ) : (
                <span className="bm-rl short" aria-hidden="true">
                  {catLabel(r.cat)}
                </span>
              )}
              <span className="bm-cells">{cells}</span>
            </div>
          );
        })}
      </div>

      {/* Pinned byte inspection panel */}
      <div
        className="bm-panel"
        id="bm-panel"
        tabIndex={-1}
        hidden={bm.pinnedByte == null}
        onKeyDown={(e) => {
          if (e.key === "Escape") handleUnpin();
        }}
      >
        {bm.pinnedByte != null && pinnedByteInfo && (
          <>
            <div className="bm-ph">
              <h3>
                Byte {bm.pinnedByte}: <code>{hex2(pinnedByteVal)}</code>{" "}
                {pinnedByteInfo.cat !== "check" && (
                  <span className="mono note">{pinnedByteVal.toString(2).padStart(8, "0")}</span>
                )}
              </h3>
              <button type="button" className="small" data-bm-close="" onClick={handleUnpin}>
                Close
              </button>
            </div>

            {pinnedByteInfo.cat === "reference" ? (
              <p>
                <strong>
                  Bytes 0–{refBytes - 1}: Hash-addressed codec reference (0x00 || SHA-256 of
                  cycle-log.wasm).
                </strong>{" "}
                {bm.pinnedByte === 0 ? (
                  <>
                    Byte 0 is the <code>0x00</code> hash-addressed tag (LEB128 0), signalling that a
                    32-byte module SHA-256 digest follows instead of a registered integer id.
                  </>
                ) : (
                  <>
                    Byte {bm.pinnedByte} is byte {bm.pinnedByte} of 32 of the SHA-256 digest of{" "}
                    <code>cycle-log.wasm</code> (full digest: <code>{CODEC_SHA256_HEX}</code>).
                  </>
                )}{" "}
                It names the exact module that reads the rest of the card and is not part of the
                range coder&apos;s output.
              </p>
            ) : pinnedByteInfo.cat === "stringPool" ? (
              poolRaw === 0 ? (
                <p>
                  <strong>{poolRangeLabel}: Empty string pool (1 B).</strong> No free-text names,
                  custom URIs, display labels or units appear on this card, so the{" "}
                  string pool (<code>strpool</code>) header is a single <code>0x00</code> byte.
                  The range coder starts immediately at byte {poolStart + 1}.
                </p>
              ) : (
                <>
                  <p>
                    <strong>
                      {poolRangeLabel}: Compressed string pool ({poolBadge}, {num.format(poolBytes)}{" "}
                      B)
                    </strong>{" "}
                    holding {num.format(poolStrings.length)} distinct string
                    {poolStrings.length === 1 ? "" : "s"} ({num.format(poolRaw)} B raw UTF-8,{" "}
                    {poolSaved >= 0 ? `−${poolPctSaved}%` : `+${Math.abs(poolPctSaved)}%`})
                    referenced in walk order by the range coder starting at byte{" "}
                    {num.format(poolStart + poolBytes)}.
                  </p>
                  {bm.pinnedByte === poolStart && (() => {
                    const hdr = card.card[poolStart] ?? 0;
                    const modeBits = hdr >> 6;
                    const low6 = hdr & 0x3f;
                    return (
                      <p className="note">
                        Lead byte <code>0x{hex2(hdr)}</code>: top 2 bits{" "}
                        <code>{modeBits.toString(2).padStart(2, "0")}</code> select {poolBadge}; low
                        6 bits <code>{low6}</code>{" "}
                        {low6 === 63
                          ? "signal a following ULEB128 length extension"
                          : `give the ${low6}-byte pool body length directly`}
                        .
                      </p>
                    );
                  })()}
                  <p className="sp-preview">
                    {poolStrings.slice(0, 10).map((s, idx) => (
                      <Fragment key={idx}>
                        {idx > 0 ? " · " : null}
                        <code>{s}</code>
                      </Fragment>
                    ))}
                    {poolStrings.length > 10 && (
                      <>
                        {" "}
                        <span className="note">
                          … +{num.format(poolStrings.length - 10)} more
                        </span>
                      </>
                    )}
                  </p>
                </>
              )
            ) : pinnedByteInfo.cat === "check" ? (
              <p>
                Part of the check: the last {CHECK_BYTES} bytes are the first {CHECK_BYTES} bytes of
                the SHA-256 of the {num.format(card.card.length - CHECK_BYTES)} bytes before them. A
                reader recomputes it and refuses a card that does not match before any codec runs.
                It is not part of the range coder&apos;s output.
              </p>
            ) : (
              <>
                <p>
                  {catLabel(pinnedByteInfo.cat)}
                  {pinnedByteInfo.days ? `, ${daysText(pinnedByteInfo.days, card.span)}` : ""}. The
                  symbols whose bits fall in this byte, in coding order, with each one&apos;s cost
                  in bits:
                </p>
                <ol className="syms">
                  {shareLines(card.trace, pinnedByteInfo.shares).map((l, idx) => {
                    if (l.kind === "one") {
                      const s = l.s;
                      const notes = [
                        s.cat !== pinnedByteInfo.cat ? catLabel(s.cat) : "",
                        l.inByte256 + 0.5 < s.cost
                          ? `${bits2(l.inByte256)} of its bits in this byte`
                          : "",
                      ].filter(Boolean);
                      return (
                        <li key={idx}>
                          <span className="c">{bits2(s.cost)}</span>
                          <span className="w">
                            {s.day >= 0 && (
                              <>
                                <span className="note">{dateOfSpan(card.span, s.day)}</span>{" "}
                              </>
                            )}
                            <GlossText text={s.what} glossMap={card.gloss} />
                            {notes.length > 0 && (
                              <>
                                {" "}
                                <span className="note">{notes.join("; ")}</span>
                              </>
                            )}
                          </span>
                        </li>
                      );
                    }
                    const range =
                      l.first.day >= 0
                        ? `days ${l.first.day} to ${l.last.day + (l.last.days ?? 1) - 1}`
                        : `${num.format(l.count)} symbols`;
                    const notes = [
                      l.first.cat !== pinnedByteInfo.cat ? catLabel(l.first.cat) : "",
                      Math.abs(l.inByte256 - l.total256) > 0.5
                        ? `${bits2(l.inByte256)} bits in this byte`
                        : "",
                    ].filter(Boolean);
                    return (
                      <li key={idx} className="streak">
                        <span className="c">{bits2(l.total256)}</span>
                        <span className="w">
                          <b>
                            {range}: <GlossText text={l.label} glossMap={card.gloss} />
                          </b>
                          , {num.format(l.count)} symbols, {bits2(l.total256 / l.count)} bit each on
                          average, {bits2(l.total256)} bits in all
                          {notes.length > 0 && (
                            <>
                              {" "}
                              <span className="note">{notes.join("; ")}</span>
                            </>
                          )}
                        </span>
                      </li>
                    );
                  })}
                </ol>
              </>
            )}
          </>
        )}
      </div>

      {/* Why the card ends with a check */}
      <h3 id="check-h">Why the card ends with a check</h3>
      <p>
        Codec inputs are not prefix-free: an input cut short can be the complete input of a
        different record, and the codec has no way to tell. A link pasted into a message can lose
        its tail. The check makes the card refuse that: a card that was cut short or altered fails
        it before any codec runs, except about 1 time in 65,536 (two bytes).
      </p>
      <ul className="dense" id="bm-prefix" aria-live="polite">
        {prefixItems.map((item, idx) => (
          <li key={idx}>{item}</li>
        ))}
      </ul>
    </>
  );
}
