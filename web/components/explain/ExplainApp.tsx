import { Fragment, useCallback, useEffect, useMemo, useState, type ReactNode } from "react";
import { SCHEME, VIEWER } from "../../../src/transport.ts";
import { HASH_CODEC_REF_BYTES } from "../../site/shared/bytemap.ts";
import { PERSONA_LIST } from "../../site/shared/personas.ts";
import { capacity, qrFor } from "../../site/shared/qrfit.ts";
import { missingFeatures, num } from "../../site/shared/runtime.ts";
import { PAGE_NAMES, TERMS } from "../../site/shared/terms.ts";
import {
  categoryName,
  categoryRows,
  cycleRows,
  fmtBits,
  fmtBytes,
  moments,
  reconcile,
  symbolsForDay,
  type CategoryRow,
  type CycleSpan,
  type TraceSymbol,
} from "../../site/shared/trace.ts";
import {
  ALL_SYMBOLS_PAGE,
  bestLearningSummary,
  blocksForDay,
  cycleComparisonSentence,
  dateOfSpan,
  dayFacts,
  digitBlockRows,
  groupCategorySymbols,
  inputModelCounts,
  numericSeriesStats,
  parseExplainHash,
  type ExplainCard,
} from "../../core/explain/model.ts";
import { useExplainStore } from "../../stores/explain-store.ts";
import { FhirJsonActions } from "../FhirJsonActions.tsx";
import { QrSvg } from "../QrSvg.tsx";
import { SiteLayout } from "../SiteLayout.tsx";
import { ByteMapView, GlossText } from "./ByteMapView.tsx";
import { CycleLogToolNav } from "./CycleLogToolNav.tsx";

function PipeArrow() {
  return (
    <span className="pipe-arrow" aria-hidden="true">
      <svg
        viewBox="0 0 24 24"
        width="18"
        height="18"
        fill="none"
        stroke="currentColor"
        strokeWidth="2"
        strokeLinecap="round"
        strokeLinejoin="round"
      >
        <path d="M5 12h14" />
        <path d="m13 6 6 6-6 6" />
      </svg>
    </span>
  );
}

function SymbolList({
  syms,
  glossMap,
  withRunning = false,
}: {
  syms: readonly TraceSymbol[];
  glossMap: ReadonlyMap<string, string>;
  withRunning?: boolean;
}) {
  let running = 0;
  return (
    <ol className="syms">
      {syms.map((s, idx) => {
        running += s.cost;
        const runVal = running;
        return (
          <li key={idx}>
            <span className="c">{fmtBits(s.cost)}</span>
            <span className="w">
              <GlossText text={s.what} glossMap={glossMap} />
              {withRunning && (
                <>
                  {" "}
                  <span className="run">{fmtBits(runVal)} so far</span>
                </>
              )}
            </span>
          </li>
        );
      })}
    </ol>
  );
}

function CategoryDetails({
  row,
  maxCost,
  card,
  selected,
  onSelectCategory,
}: {
  row: CategoryRow;
  maxCost: number;
  card: ExplainCard;
  selected: boolean;
  onSelectCategory: (cat: string) => void;
}) {
  const [opened, setOpened] = useState(false);
  const groups = useMemo(
    () => (opened ? groupCategorySymbols(card.trace, card.spans, row.cat) : []),
    [opened, card.trace, card.spans, row.cat],
  );
  const widthPct = ((100 * row.cost) / Math.max(1, maxCost)).toFixed(2);

  return (
    <details
      className={selected ? "cat sel" : "cat"}
      data-cat={row.cat}
      onToggle={(e) => {
        if ((e.currentTarget as HTMLDetailsElement).open) {
          setOpened(true);
          onSelectCategory(row.cat);
        }
      }}
    >
      <summary>
        <div className="bar-h">
          <span>{row.name}</span>
          <span className="v">
            {fmtBytes(row.cost)} B · {num.format(row.symbols)} symbol{row.symbols > 1 ? "s" : ""}
          </span>
        </div>
        <div className="bar-t" aria-hidden="true">
          <span style={{ width: `${widthPct}%` }} />
        </div>
      </summary>
      <div>
        {opened &&
          groups.map((g, gi) => (
            <Fragment key={gi}>
              <h4>
                {g.key}: {fmtBits(g.subtotalCost)} bits
              </h4>
              <ol className="syms">
                {g.items.map((item, ii) => (
                  <li key={ii}>
                    <span className="c">{fmtBits(item.symbol.cost)}</span>
                    <span className="w">
                      <GlossText text={item.symbol.what} glossMap={card.gloss} />{" "}
                      <span className="run">{fmtBits(item.runningCost)} so far</span>
                    </span>
                  </li>
                ))}
              </ol>
            </Fragment>
          ))}
      </div>
    </details>
  );
}

function PipelineStrip({ card, qr }: { card: ExplainCard; qr: ReturnType<typeof qrFor> }) {
  const poolBytes = card.trace.poolBytes ?? 0;
  const rcBytes = Math.max(0, card.input.length - poolBytes);
  const multBundle = card.card.length > 0 ? Math.round(card.bundleBytes / card.card.length) : 0;
  const multModel =
    card.modelJsonBytes > 0 ? (card.bundleBytes / card.modelJsonBytes).toFixed(1) : "1.0";
  const modelPct = Math.max(
    2,
    Math.min(100, (100 * card.modelJsonBytes) / Math.max(1, card.bundleBytes)),
  );
  const cardPct = Math.max(
    1.5,
    Math.min(100, (100 * card.card.length) / Math.max(1, card.bundleBytes)),
  );
  const poolW = Math.max(3, Math.round((100 * poolBytes) / Math.max(1, card.card.length)));
  const rcW = Math.max(3, Math.round((100 * rcBytes) / Math.max(1, card.card.length)));

  return (
    <div className="pipe-strip" role="region" aria-label="Compression pipeline summary">
      <div className="pipe-stage">
        <span className="pipe-step">Stage 1</span>
        <strong className="pipe-name">FHIR Bundle JSON</strong>
        <div className="pipe-val mono">{num.format(card.bundleBytes)} B</div>
        <div className="pipe-sub">{num.format(card.entries)} resources</div>
        <div className="pipe-bar" aria-hidden="true">
          <span style={{ width: "100%" }} />
        </div>
      </div>
      <PipeArrow />
      <div className="pipe-stage">
        <span className="pipe-step">Stage 2</span>
        <strong className="pipe-name">{TERMS.inputModel}</strong>
        <div className="pipe-val mono">{num.format(card.modelJsonBytes)} B</div>
        <div className="pipe-sub">{multModel}× smaller · normalized daily series</div>
        <div className="pipe-bar" aria-hidden="true">
          <span style={{ width: `${modelPct.toFixed(1)}%` }} />
        </div>
      </div>
      <PipeArrow />
      <div className="pipe-stage pipe-stage--accent">
        <span className="pipe-step">Stage 3</span>
        <strong className="pipe-name">String pool + Range coder</strong>
        <div className="pipe-val mono">{num.format(card.card.length)} B</div>
        <div className="pipe-sub">
          <b>{num.format(multBundle)}× smaller</b> · {num.format(poolBytes)} B pool +{" "}
          {num.format(rcBytes)} B coded
        </div>
        <div className="pipe-bar pipe-bar--split" aria-hidden="true">
          <span className="p-pool" style={{ width: `${poolW}%` }} />
          <span className="p-rc" style={{ width: `${rcW}%` }} />
        </div>
      </div>
      <PipeArrow />
      <div className="pipe-stage">
        <span className="pipe-step">Stage 4</span>
        <strong className="pipe-name">QR digits</strong>
        <div className="pipe-val mono">{num.format(card.digits.length)} digits</div>
        <div className="pipe-sub">
          {qr
            ? `Version ${qr.version}-L (${qr.size}×${qr.size} modules, viewer link)`
            : "Over Version 40-L"}
        </div>
        <div className="pipe-bar" aria-hidden="true">
          <span style={{ width: `${cardPct.toFixed(1)}%` }} />
        </div>
      </div>
    </div>
  );
}

interface SectionEntry {
  key: string;
  tocTitle: string;
  body: ReactNode;
}

function ExplainBody({
  card,
  day,
  prefixItems,
  ownVocabSummary,
  allShownCount,
  activeCategory,
  onSetDay,
  onStepDay,
  onInspectDay,
  onSelectCategory,
  onEnsureAllOpened,
  onShowMoreSymbols,
}: {
  card: ExplainCard;
  day: number;
  prefixItems: readonly string[];
  ownVocabSummary: string | null;
  allShownCount: number;
  activeCategory: string | null;
  onSetDay: (d: number) => void;
  onStepDay: (delta: number) => void;
  onInspectDay: (d: number) => void;
  onSelectCategory: (cat: string) => void;
  onEnsureAllOpened: () => void;
  onShowMoreSymbols: () => void;
}) {
  const [modelJsonOpen, setModelJsonOpen] = useState(false);

  const qr = useMemo(() => qrFor(card.card, "viewer"), [card.card]);
  const qrBare = useMemo(() => qrFor(card.card, "bare"), [card.card]);
  const blocks = useMemo(() => digitBlockRows(card.card, card.digits), [card.card, card.digits]);
  const counts = useMemo(() => inputModelCounts(card.model), [card.model]);
  const rec = useMemo(
    () => reconcile(card.trace, card.input.length, HASH_CODEC_REF_BYTES),
    [card.trace, card.input.length],
  );
  const catRows = useMemo(() => categoryRows(card.trace), [card.trace]);
  const learn = useMemo(() => bestLearningSummary(card.trace), [card.trace]);
  const cycles = useMemo(() => cycleRows(card.trace, card.spans), [card.trace, card.spans]);
  const cycleLengths = useMemo(
    () =>
      card.trace.symbols.filter((s) =>
        /^cycle \d+ length|first period starts|no further period onset/.test(s.what),
      ),
    [card.trace],
  );
  const cycleCompare = useMemo(() => cycleComparisonSentence(cycles.rows), [cycles.rows]);
  const momentsList = useMemo(() => moments(card.trace), [card.trace]);
  const numStats = useMemo(() => numericSeriesStats(card.trace), [card.trace]);
  const declSymbols = useMemo(
    () => card.trace.symbols.filter((s) => s.cat === "declarations"),
    [card.trace],
  );
  const declCost = useMemo(
    () => declSymbols.reduce((a, s) => a + s.cost, 0),
    [declSymbols],
  );
  const modelJsonText = useMemo(
    () => (modelJsonOpen ? JSON.stringify(card.model) : ""),
    [modelJsonOpen, card.model],
  );

  // Day section computed values
  const facts = useMemo(
    () => dayFacts(card.model, card.span, card.gloss, day),
    [card.model, card.span, card.gloss, day],
  );
  const daySyms = useMemo(() => symbolsForDay(card.trace, day), [card.trace, day]);
  const dayOwnSyms = useMemo(() => daySyms.filter((x) => !x.run), [daySyms]);
  const dayRunSyms = useMemo(() => daySyms.filter((x) => x.run), [daySyms]);
  const dayOwnCost = useMemo(
    () => dayOwnSyms.reduce((a, x) => a + x.s.cost, 0),
    [dayOwnSyms],
  );
  const dayCycleSpan = useMemo(
    () => card.spans.find((c) => day >= c.from && day <= c.to),
    [card.spans, day],
  );
  const dayBlocks = useMemo(
    () => blocksForDay(card.model, card.trace, card.span, card.gloss, day),
    [card.model, card.trace, card.span, card.gloss, day],
  );

  // Section 2 summary
  const fullGroups = Math.floor(card.card.length / 7);
  const tailBytes = card.card.length % 7;

  // Section 4 summary
  const spanDesc = card.span
    ? `covering ${num.format(card.span.days)} days from ${card.span.start} to ${card.span.end}`
    : "with no dated entries";

  // Section 5 splits
  const maxCatCost = catRows[0]?.cost ?? 1;
  const largeCats = catRows.filter((r) => r.cost >= 2048);
  const smallCats = catRows.filter((r) => r.cost < 2048);
  const term = rec.terminationBits256;

  // Section 6 max cycle cost
  const maxCycleCost = Math.max(1, ...cycles.rows.map((r) => r.cost));
  const spanLen = (c: CycleSpan) => c.to - c.from + 1;

  // Section 9 custom quantity count
  const customQtyCount = (card.model.custom ?? []).filter(
    (c) =>
      c.valueType === "quantity" ||
      (c.valueType === "components" && c.components.some((k) => k.valueType === "quantity")),
  ).length;

  // Section 11 visible symbols with category dividers and running bytes
  const allSymbolItems = useMemo(() => {
    const out: ({ kind: "sep"; label: string } | { kind: "sym"; symbol: TraceSymbol; running: number })[] = [];
    let running = 0;
    let prevCat = "";
    const slice = card.trace.symbols.slice(0, allShownCount);
    for (const s of slice) {
      running += s.cost;
      if (s.cat !== prevCat) {
        out.push({ kind: "sep", label: categoryName(s.cat) });
        prevCat = s.cat;
      }
      out.push({ kind: "sym", symbol: s, running });
    }
    return out;
  }, [card.trace.symbols, allShownCount]);

  const maxDayInput = Math.max(0, (card.span?.days ?? 1) - 1);

  const sections: SectionEntry[] = [
    {
      key: "qr",
      tocTitle: "The text in the QR code",
      body: (
        <>
          <h2 tabIndex={-1}>1. The text in the QR code</h2>
          <p className="mono qrtext">
            <span className="scheme">{VIEWER}</span>
            {card.digits}
          </p>
          <p>
            {num.format(VIEWER.length + card.digits.length)} characters: the {VIEWER.length}
            -character viewer link prefix <code>{VIEWER}</code> and {num.format(card.digits.length)}{" "}
            decimal digits. A QR code stores the URL prefix in byte mode and the digits in numeric
            mode (3 digits in 10 bits), so a phone camera opens the viewer directly while keeping
            everything after <code>#</code> strictly inside the browser (never sent to a server).
            {qr
              ? ` This viewer-linked QR code is Version ${qr.version}-L (${qr.size} modules a side) at error correction L.`
              : ""}
          </p>
          {qr && (
            <div className="qr small" role="img" aria-label={`QR code, Version ${qr.version}`}>
              <QrSvg qr={qr} border={4} />
            </div>
          )}
          <p className="note">
            Without the viewer URL in front, the bare scheme <code>{SCHEME}</code> plus{" "}
            {num.format(card.digits.length)} digits ({num.format(SCHEME.length + card.digits.length)}{" "}
            characters) is{" "}
            {qrBare
              ? `Version ${qrBare.version}-L (${qrBare.size}×${qrBare.size} modules)`
              : "larger than Version 40-L"}
            .
          </p>
        </>
      ),
    },
    {
      key: "digits",
      tocTitle: "Digits to bytes",
      body: (
        <>
          <h2 tabIndex={-1}>2. Digits to bytes</h2>
          <p>
            Every 17 digits are one decimal number below 10<sup>17</sup>, which is just above 2
            <sup>56</sup>, so they hold exactly 7 bytes. The arithmetic fits in 64-bit integers and
            leading zero bytes survive. A shorter last group carries the remaining 1–6 bytes.
          </p>
          <p>
            Here: {num.format(fullGroups)} groups of 17 digits
            {tailBytes
              ? ` and a last group of ${card.digits.length - fullGroups * 17} digits for ${tailBytes} byte${
                  tailBytes > 1 ? "s" : ""
                }`
              : ""}
            , {num.format(card.card.length)} bytes in all.
          </p>
          <div className="tablewrap">
            <table className="blocks">
              <thead>
                <tr>
                  <th className="n">#</th>
                  <th>Digits</th>
                  <th>Bytes (hex)</th>
                </tr>
              </thead>
              <tbody>
                {blocks.map((row, idx) =>
                  row.kind === "ellipsis" ? (
                    <tr key={`el-${idx}`}>
                      <td colSpan={3} className="note">
                        … {num.format(row.omittedCount ?? 0)} more blocks …
                      </td>
                    </tr>
                  ) : (
                    <tr key={`blk-${row.index}`}>
                      <td className="n">{row.index}</td>
                      <td className="mono">{row.digits}</td>
                      <td className="mono">{row.hex}</td>
                    </tr>
                  ),
                )}
              </tbody>
            </table>
          </div>
        </>
      ),
    },
    {
      key: "bytes",
      tocTitle: "The card, byte by byte",
      body: (
        <ByteMapView card={card} prefixItems={prefixItems} onInspectDay={onInspectDay} />
      ),
    },
    {
      key: "input",
      tocTitle: "What the codec input says",
      body: (
        <>
          <h2 tabIndex={-1}>4. What the codec input says</h2>
          <p>
            Developers never build wire bytes by hand. <code>cycle-log.wasm</code> accepts the
            standard closed FHIR R4 <code>{"{ bundle }"}</code> envelope directly and normalizes it
            into a daily series representation (one value per day per series) before running the
            encoder. For this record that normalized representation is{" "}
            {num.format(card.modelJsonBytes)} bytes of JSON {spanDesc}:
          </p>
          <ul className="dense">
            {counts.map((c, idx) => (
              <li key={idx}>{c}</li>
            ))}
          </ul>
          <p>
            The encoder turned it into {num.format(card.input.length)} bytes in{" "}
            {card.encodeMs.toFixed(1)} ms. The decoder turned those bytes back into a FHIR Bundle of{" "}
            {num.format(card.entries)} entries and {num.format(card.bundleBytes)} bytes of JSON in{" "}
            {card.decodeMs.toFixed(1)} ms, {num.format(Math.round(card.bundleBytes / card.card.length))}{" "}
            times the size of the card.
          </p>
          <FhirJsonActions
            id="fhir-json"
            entries={card.entries}
            bytes={card.bundleBytes}
            text={card.bundleText}
            downloadName={`cycle-log-${card.persona}.fhir.json`}
          />
          <p>
            The decoder is a WebAssembly module of {num.format(card.codecBytes)} bytes with{" "}
            {card.codecImports} imports. With nothing imported it cannot reach the network, the
            clock, storage or the page: it can only compute, and the page gives it bytes and takes a
            Bundle back.
          </p>
          <details
            onToggle={(e) => {
              if ((e.currentTarget as HTMLDetailsElement).open) setModelJsonOpen(true);
            }}
          >
            <summary>The model as JSON ({num.format(card.modelJsonBytes)} bytes)</summary>
            <pre className="json">{modelJsonText}</pre>
          </details>
        </>
      ),
    },
    {
      key: "bits",
      tocTitle: "Where the bits go",
      body: (
        <>
          <h2 tabIndex={-1}>5. Where the bits go</h2>
          <p>
            The codec input starts with a byte-aligned string pool (carrying distinct names, custom
            URIs, display labels and units) followed by one stream from an adaptive range coder.
            Every range-coder decision gets a probability from a model of what usually comes next,
            and costs −log<sub>2</sub> of that probability: a decision the model expected at 99%
            costs 0.01 bits, one it gave 1% costs 6.6 bits. The trace below is the codec&apos;s own
            record of all {num.format(card.trace.symbols.length)} entries (runs of unrecorded days
            are merged into one), with their cost in bits.
          </p>
          {rec.ok ? (
            <p id="reconcile">
              The sum: the {num.format(card.trace.symbols.length)} symbols cost{" "}
              {fmtBits(rec.symbolBits256)} bits; the per-category totals sum to the same. The range
              coder&apos;s termination{" "}
              {term <= 0 ? `saves ${fmtBits(-term)}` : `adds ${fmtBits(term)}`} bits, giving{" "}
              {num.format(rec.inputBytes * 8)} bits = {num.format(rec.inputBytes)} bytes of input; +{" "}
              {HASH_CODEC_REF_BYTES}-byte hash-addressed codec reference + {rec.checkBytes}-byte
              check = <b>{num.format(rec.cardBytes)} bytes</b>, the card above.
            </p>
          ) : (
            <p className="error" id="reconcile">
              The trace does not add up: {rec.problems.join("; ")}
            </p>
          )}
          <p>Open a category for its symbols, grouped by cycle, with running totals.</p>
          <div id="cats">
            {largeCats.map((r) => (
              <CategoryDetails
                key={r.cat}
                row={r}
                maxCost={maxCatCost}
                card={card}
                selected={activeCategory === r.cat}
                onSelectCategory={onSelectCategory}
              />
            ))}
            {smallCats.length > 0 && (
              <details className="cat small">
                <summary>
                  <div className="bar-h">
                    <span>
                      {smallCats.length} categories under 1 byte each:{" "}
                      {smallCats.map((r) => r.name.toLowerCase()).join(", ")}
                    </span>
                    <span className="v">
                      {fmtBytes(smallCats.reduce((a, r) => a + r.cost, 0))} B
                    </span>
                  </div>
                </summary>
                {smallCats.map((r) => (
                  <CategoryDetails
                    key={r.cat}
                    row={r}
                    maxCost={maxCatCost}
                    card={card}
                    selected={activeCategory === r.cat}
                    onSelectCategory={onSelectCategory}
                  />
                ))}
              </details>
            )}
          </div>
          {learn && (
            <p>
              <b>The coder learns this person&apos;s pattern as it goes.</b> Nothing about this
              person is in the codec in advance: probabilities start even and follow the counts of
              what has been seen, in contexts such as the day of the period, yesterday&apos;s value
              and how far away the next period is. {learn}
            </p>
          )}
        </>
      ),
    },
    {
      key: "cycles",
      tocTitle: "Cycle by cycle",
      body: (
        <>
          <h2 tabIndex={-1}>6. Cycle by cycle</h2>
          <p>
            Bits spent on each cycle&apos;s days, all categories together. A cycle runs from one
            period onset to the day before the next; {num.format(cycles.wholeCardSymbols)} symbols
            that describe the whole card (window, identity, contraception, pregnancy and
            breastfeeding, period onsets and cycle lengths, series headers, declarations) are not in
            any cycle and cost {fmtBits(cycles.wholeCard)} bits.
          </p>
          <ol className="bars">
            {cycles.rows.map((r, idx) => {
              const l = spanLen(r.span);
              const pct = ((100 * r.cost) / maxCycleCost).toFixed(2);
              return (
                <li key={idx}>
                  <div className="bar-h">
                    <span>
                      {r.span.label}{" "}
                      <span className="note">
                        {dateOfSpan(card.span, r.span.from)}, {l} days
                        {r.span.complete ? "" : " (open)"}
                      </span>
                    </span>
                    <span className="v">
                      {fmtBits(r.cost)} bits{" "}
                      <span className="note">{(r.cost / 256 / l).toFixed(1)}/day</span>
                    </span>
                  </div>
                  <div className="bar-t" aria-hidden="true">
                    <span style={{ width: `${pct}%` }} />
                  </div>
                </li>
              );
            })}
          </ol>
          {cycleCompare && <p>{cycleCompare}</p>}
          <h3>Predicting each period from the previous cycles</h3>
          <p>
            Period onsets are coded first, before any day. The first cycle length is a plain number.
            After that the coder predicts the next length as the median of the last three and codes
            only the difference, so a regular cycle costs a bit or two and a surprise costs more.
            Bleeding on each period day is then predicted from yesterday and from the same day of
            the previous period.
          </p>
          {cycleLengths.length > 0 ? (
            <SymbolList syms={cycleLengths} glossMap={card.gloss} />
          ) : (
            <p>No period onset is recorded, so nothing is predicted.</p>
          )}
        </>
      ),
    },
    ...(momentsList.length > 0
      ? [
          {
            key: "moments",
            tocTitle: "Moments worth a look",
            body: (
              <>
                <h2 tabIndex={-1}>7. Moments worth a look</h2>
                <p>Picked from this card&apos;s trace automatically.</p>
                <ul className="moments">
                  {momentsList.map((m, idx) => (
                    <li key={idx}>
                      <b>{m.title}:</b> <GlossText text={m.symbol.what} glossMap={card.gloss} /> —{" "}
                      <b>{fmtBits(m.symbol.cost)} bits</b> <span className="note">({m.note})</span>
                      {m.symbol.day >= 0 && (
                        <>
                          {" "}
                          <button
                            type="button"
                            className="small"
                            data-day={m.symbol.day}
                            onClick={() => onInspectDay(m.symbol.day)}
                          >
                            Show day {m.symbol.day}
                          </button>
                        </>
                      )}
                    </li>
                  ))}
                </ul>
              </>
            ),
          },
        ]
      : []),
    {
      key: "day",
      tocTitle: "One day",
      body: (
        <>
          <h2 id="day-h" tabIndex={-1}>
            8. One day
          </h2>
          <p>A day&apos;s facts next to the symbols that carried them.</p>
          <div className="daynav">
            <button
              type="button"
              id="prev"
              aria-label="Previous day"
              onClick={() => onStepDay(-1)}
            >
              ◀ Previous
            </button>
            <label>
              Day{" "}
              <input
                id="daynum"
                type="number"
                min={0}
                max={maxDayInput}
                value={day}
                inputMode="numeric"
                onChange={(e) => onSetDay(Number(e.target.value))}
              />
            </label>
            <button type="button" id="next" aria-label="Next day" onClick={() => onStepDay(1)}>
              Next ▶
            </button>
          </div>
          <div id="dayview" aria-live="polite">
            <p>
              <b>
                Day {day}, {dateOfSpan(card.span, day)}
              </b>
              {dayCycleSpan && (
                <>
                  {" "}
                  <span className="note">
                    ({dayCycleSpan.label}
                    {dayCycleSpan.index >= 1 ? `, day ${day - dayCycleSpan.from + 1}` : ""})
                  </span>
                </>
              )}
            </p>
            <div className="day2">
              <div>
                <h3>Recorded</h3>
                {facts.length > 0 ? (
                  <dl>
                    {facts.map(([k, v], idx) => (
                      <Fragment key={idx}>
                        <dt>{k}</dt>
                        <dd>{v}</dd>
                      </Fragment>
                    ))}
                  </dl>
                ) : (
                  <p>Nothing recorded on this day.</p>
                )}
              </div>
              <div>
                <h3>Bits that carry it: {fmtBits(dayOwnCost)}</h3>
                <SymbolList syms={dayOwnSyms.map((x) => x.s)} glossMap={card.gloss} />
                {dayRunSyms.length > 0 && (
                  <>
                    <p className="note">
                      Also covered by {dayRunSyms.length} run{dayRunSyms.length > 1 ? "s" : ""} of
                      unrecorded days, each coded once for the whole run:
                    </p>
                    <SymbolList syms={dayRunSyms.map((x) => x.s)} glossMap={card.gloss} />
                  </>
                )}
                {(dayBlocks.multiLabels.length > 0 || dayBlocks.hasTimed) && (
                  <>
                    <p className="note">
                      {dayBlocks.multiLabels.length > 0
                        ? `This day holds more than one entry of ${dayBlocks.multiLabels.join(", ")}. `
                        : ""}
                      {dayBlocks.hasTimed ? "Its entries carry times of day. " : ""}
                      Further entries and times of day are coded in blocks for the whole card,
                      series by series, not with the day; the blocks this day draws on:
                    </p>
                    <SymbolList syms={dayBlocks.symbols} glossMap={card.gloss} />
                  </>
                )}
              </div>
            </div>
          </div>
        </>
      ),
    },
    {
      key: "numbers",
      tocTitle: "Daily numbers",
      body: (
        <>
          <h2 tabIndex={-1}>9. Daily numbers</h2>
          <p>
            Temperature, sleep and other daily measurements are where most of a heavy tracker&apos;s
            bytes go. Each value is coded as its difference from a prediction (yesterday&apos;s
            value, a running level, the level for this part of the cycle, or for this weekday,
            whichever has been closest lately), on the coarsest grid all the values share. The
            prediction removes the trend, but not the day-to-day noise: a thermometer that reads to
            0.01 °C with noise of several hundredths needs a few bits for every reading, however
            good the model.
          </p>
          {numStats.length > 0 ? (
            <ul className="dense">
              {numStats.map((r) => (
                <li key={r.cat}>
                  {r.name}: {num.format(r.count)} values, {fmtBytes(r.totalCost)} bytes, {r.avgBits}{" "}
                  bits per value on average.
                </li>
              ))}
            </ul>
          ) : (
            <p>
              This card has no basal temperature or sleep series
              {customQtyCount
                ? "; its custom quantity series are coded the same way, in the custom category"
                : ""}
              . The power-tracker {TERMS.sample} has both.
            </p>
          )}
        </>
      ),
    },
    {
      key: "declarations",
      tocTitle: "What leaving the built-ins costs",
      body: (
        <>
          <h2 tabIndex={-1}>10. What leaving the built-ins costs</h2>
          <p>
            The codec has short codes for the concepts a cycle tracker usually needs: 35 symptoms, 7
            medications, the levels of each series, contraception kinds. Anything else is still
            allowed (any code from any code system, with a display label for an app&apos;s own
            codes), but the first use spells it out: the code system, the code and the label, as
            text. Later uses refer back to it cheaply.
          </p>
          <p>
            {declSymbols.length > 0
              ? `This card declares ${num.format(declSymbols.length)} concept${
                  declSymbols.length > 1 ? "s" : ""
                } for ${fmtBits(declCost)} bits (${fmtBytes(declCost)} bytes).`
              : "This card declares nothing."}{" "}
            <span id="ownvocab">{ownVocabSummary ?? ""}</span>
          </p>
          {declSymbols.length > 0 && (
            <details>
              <summary>The declarations</summary>
              <SymbolList syms={declSymbols} glossMap={card.gloss} withRunning />
            </details>
          )}
        </>
      ),
    },
    {
      key: "all",
      tocTitle: "Every symbol, in coding order",
      body: (
        <>
          <h2 tabIndex={-1}>11. Every symbol, in coding order</h2>
          <details
            id="all"
            onToggle={(e) => {
              if ((e.currentTarget as HTMLDetailsElement).open) onEnsureAllOpened();
            }}
          >
            <summary>
              All {num.format(card.trace.symbols.length)} symbols with running totals
            </summary>
            <ol className="syms" id="all-list">
              {allSymbolItems.map((item, idx) =>
                item.kind === "sep" ? (
                  <li key={`sep-${idx}`} className="sep">
                    {item.label}
                  </li>
                ) : (
                  <li key={`sym-${idx}`}>
                    <span className="c">{fmtBits(item.symbol.cost)}</span>
                    <span className="w">
                      <GlossText text={item.symbol.what} glossMap={card.gloss} />{" "}
                      <span className="run">{fmtBytes(item.running)} B so far</span>
                    </span>
                  </li>
                ),
              )}
            </ol>
            <p>
              <button
                type="button"
                id="more"
                hidden={allShownCount >= card.trace.symbols.length}
                onClick={onShowMoreSymbols}
              >
                Show {ALL_SYMBOLS_PAGE} more
              </button>
            </p>
          </details>
        </>
      ),
    },
    {
      key: "limits",
      tocTitle: "Limits",
      body: (
        <>
          <h2 tabIndex={-1}>12. Limits</h2>
          <ul className="dense">
            <li>
              <b>Days and entries.</b> Facts belong to calendar days. A day can hold several entries
              of a series, each with an optional time of day and its UTC offset; repeated entries
              are each carried. Sub-daily streams from a wearable do not fit.
            </li>
            <li>
              <b>No ceiling on work.</b> The format sets no budget for time, memory or output. A
              decode always finishes, because every loop is bounded by a limit of the model itself
              (days, series, facts). The only refusal for size is a card over 4,096 bytes, which is
              more than any QR code holds. The worst cards that can be constructed take about half a
              second to decode on a desktop; real records take milliseconds.
            </li>
            <li>
              <b>Size.</b> A card is at most what a Version 40 QR code holds:{" "}
              {num.format(capacity(40, "bare"))} bytes with the bare scheme,{" "}
              {num.format(capacity(40, "viewer"))} with the viewer link. Free text, per-reading
              device or exclusion flags, predictions and the order of an app&apos;s own ordinal
              levels are not carried.
            </li>
          </ul>
          <p>
            The field-by-field audit against what Apple Health, Clue, Flo, Natural Cycles, Fitbit,
            Samsung and drip store, with everything that does not fit and why:{" "}
            <a href="../notes/">Design notes &amp; expressiveness</a>. The wire format:{" "}
            <a href="../format/">Wire format</a>.
          </p>
        </>
      ),
    },
  ];

  return (
    <>
      <PipelineStrip card={card} qr={qr} />
      {sections.map((sec, idx) => (
        <section key={sec.key} id={`sec-${idx + 1}`}>
          {sec.body}
        </section>
      ))}
    </>
  );
}

export function ExplainApp() {
  const persona = useExplainStore((s) => s.persona);
  const day = useExplainStore((s) => s.day);
  const card = useExplainStore((s) => s.card);
  const loading = useExplainStore((s) => s.loading);
  const error = useExplainStore((s) => s.error);
  const prefixItems = useExplainStore((s) => s.prefixItems);
  const ownVocabSummary = useExplainStore((s) => s.ownVocabSummary);
  const quickExampleData = useExplainStore((s) => s.quickExampleData);
  const allShownCount = useExplainStore((s) => s.allShownCount);
  const activeCategory = useExplainStore((s) => s.byteMap.activeCategory);
  const readyCount = useExplainStore((s) => s.readyCount);

  const loadPersona = useExplainStore((s) => s.loadPersona);
  const setDay = useExplainStore((s) => s.setDay);
  const stepDay = useExplainStore((s) => s.stepDay);
  const setActiveCategory = useExplainStore((s) => s.setActiveCategory);
  const ensureAllSymbolsOpened = useExplainStore((s) => s.ensureAllSymbolsOpened);
  const showMoreSymbols = useExplainStore((s) => s.showMoreSymbols);

  const missing = useMemo(() => (typeof window !== "undefined" ? missingFeatures() : null), []);

  const [tocOpen, setTocOpen] = useState<boolean>(() =>
    typeof matchMedia === "function" ? !matchMedia("(max-width: 47.99rem)").matches : true,
  );

  useEffect(() => {
    if (missing) return;
    const valid = PERSONA_LIST.map((p) => p.name);
    const initial = parseExplainHash(typeof location !== "undefined" ? location.hash : "", valid);
    void loadPersona(initial.persona, initial.day);
  }, [missing, loadPersona]);

  useEffect(() => {
    if (readyCount > 0 && typeof document !== "undefined") {
      document.body.dataset.ready = String(readyCount);
    }
  }, [readyCount]);

  const handleInspectDay = useCallback(
    (d: number) => {
      setDay(d);
      document.getElementById("day-h")?.scrollIntoView();
    },
    [setDay],
  );

  const personaTitle = PERSONA_LIST.find((p) => p.name === persona)?.title ?? "";

  const tocItems = useMemo(() => {
    if (!card) return [];
    const hasMoments = moments(card.trace).length > 0;
    const titles = [
      "The text in the QR code",
      "Digits to bytes",
      "The card, byte by byte",
      "What the codec input says",
      "Where the bits go",
      "Cycle by cycle",
      ...(hasMoments ? ["Moments worth a look"] : []),
      "One day",
      "Daily numbers",
      "What leaving the built-ins costs",
      "Every symbol, in coding order",
      "Limits",
    ];
    return titles.map((title, idx) => ({ id: `sec-${idx + 1}`, title }));
  }, [card]);

  return (
    <SiteLayout current="codecs" root="../../../">
      <nav className="crumbs" aria-label="Breadcrumb">
        <ol>
          <li>
            <a href="../../">Codecs</a>
          </li>
          <li>
            <a href="../">cycle-log</a>
          </li>
          <li aria-current="page">How a card is packed</li>
        </ol>
      </nav>
      <CycleLogToolNav active="explain" />

      <div id="app">
        {missing ? (
          <>
            <div className="pagehead">
              <h1>{PAGE_NAMES.explain}</h1>
            </div>
            <p className="error" role="alert">
              {missing}
            </p>
          </>
        ) : (
          <>
            <div className="pagehead">
              <h1>{PAGE_NAMES.explain}</h1>
              <p className="lede">
                One real card taken apart, from the text in the QR code down to the bits of each
                day.
              </p>
              <p>
                Every number on this page is computed in this page from the card and from the
                codec&apos;s own trace of it.
              </p>
              <p className="persona-pick">
                <label>
                  Sample record{" "}
                  <select
                    id="persona"
                    value={persona}
                    onChange={(e) => void loadPersona(e.target.value, null)}
                  >
                    {PERSONA_LIST.map((p) => (
                      <option key={p.name} value={p.name}>
                        {p.name}
                      </option>
                    ))}
                  </select>
                </label>{" "}
                <span className="note" id="ptitle">
                  {card ? personaTitle : ""}
                </span>
              </p>
              <p className="note" id="quick">
                {quickExampleData && (
                  <>
                    The smallest useful record:{" "}
                    <a
                      href={`#p=${quickExampleData.persona}`}
                      data-persona={quickExampleData.persona}
                      onClick={(e) => {
                        e.preventDefault();
                        void loadPersona(quickExampleData.persona, null);
                      }}
                    >
                      {quickExampleData.persona}
                    </a>
                    , {num.format(quickExampleData.bleedDays)} bleeding days from a calendar, is a
                    card of {num.format(quickExampleData.cardBytes)} bytes.
                  </>
                )}
              </p>
              <nav className="contents" aria-labelledby="contents-h" id="contents" hidden={!card}>
                {card && (
                  <details
                    open={tocOpen}
                    onToggle={(e) => setTocOpen((e.currentTarget as HTMLDetailsElement).open)}
                  >
                    <summary id="contents-h">Contents</summary>
                    <ol>
                      {tocItems.map((item) => (
                        <li key={item.id}>
                          <a
                            href={`#${item.id}`}
                            onClick={(e) => {
                              e.preventDefault();
                              const sec = document.getElementById(item.id);
                              sec?.scrollIntoView();
                              sec
                                ?.querySelector<HTMLElement>("h2")
                                ?.focus({ preventScroll: true });
                            }}
                          >
                            {item.title}
                          </a>
                        </li>
                      ))}
                    </ol>
                  </details>
                )}
              </nav>
            </div>

            <div id="body">
              {!card && loading && <p>Loading the codec…</p>}
              {error && (
                <p className="error" role="alert">
                  This page could not start: {error}
                </p>
              )}
              {card && (
                <ExplainBody
                  key={`${card.persona}-${readyCount}`}
                  card={card}
                  day={day}
                  prefixItems={prefixItems}
                  ownVocabSummary={ownVocabSummary}
                  allShownCount={allShownCount}
                  activeCategory={activeCategory}
                  onSetDay={setDay}
                  onStepDay={stepDay}
                  onInspectDay={handleInspectDay}
                  onSelectCategory={(cat) => setActiveCategory(cat)}
                  onEnsureAllOpened={ensureAllSymbolsOpened}
                  onShowMoreSymbols={() => showMoreSymbols()}
                />
              )}
            </div>
          </>
        )}
      </div>
    </SiteLayout>
  );
}
