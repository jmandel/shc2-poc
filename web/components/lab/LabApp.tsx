import { useEffect, useMemo } from "react";
import { validate, type CycleLog } from "../../../codecs/cycle-log/model-lib.ts";
import { CHECK_BYTES } from "../../../src/card.ts";
import { SCHEME, toLinkText } from "../../../src/transport.ts";
import { HASH_CODEC_REF_BYTES } from "../../site/shared/bytemap.ts";
import {
  hasData,
  hasTimes,
  multiEntryDays,
  spans,
  TOGGLES,
  type TimesSetting,
  type ToggleId,
} from "../../site/shared/model-edit.ts";
import { PERSONA_LIST } from "../../site/shared/personas.ts";
import {
  capacity,
  prefixFor,
  QR_LINES,
  versionFor,
  type QrForm,
} from "../../site/shared/qrfit.ts";
import { loadModules, missingFeatures, num } from "../../site/shared/runtime.ts";
import { PAGE_NAMES, TERMS } from "../../site/shared/terms.ts";
import { categoryName, categoryRows, fmtBytes, reconcile } from "../../site/shared/trace.ts";
import {
  formatLabHash,
  isEditedState,
  labStore,
  TIMES_OPTIONS,
  useLabStore,
  type LabResult,
  type PersonaReference,
} from "../../stores/lab-store.ts";
import { FhirJsonActions } from "../FhirJsonActions.tsx";
import { QrSvg } from "../QrSvg.tsx";
import { CopyLinkBox } from "../ShareCardActions.tsx";
import { SiteLayout } from "../SiteLayout.tsx";
import { CycleLogToolNav } from "../explain/CycleLogToolNav.tsx";

function LabControls({
  baseModel,
  persona,
  span,
  off,
  times,
  oneEntry,
  form,
  result,
}: {
  baseModel: CycleLog;
  persona: string;
  span: string;
  off: ToggleId[];
  times: TimesSetting;
  oneEntry: boolean;
  form: QrForm;
  result: LabResult | null;
}) {
  const selectPersona = useLabStore((s) => s.selectPersona);
  const setSpan = useLabStore((s) => s.setSpan);
  const toggleCategory = useLabStore((s) => s.toggleCategory);
  const setTimes = useLabStore((s) => s.setTimes);
  const setOneEntry = useLabStore((s) => s.setOneEntry);
  const setForm = useLabStore((s) => s.setForm);
  const reset = useLabStore((s) => s.reset);

  const offSet = useMemo(() => new Set(off), [off]);
  const spanList = useMemo(() => spans(baseModel), [baseModel]);
  const present = useMemo(() => TOGGLES.filter((t) => hasData(baseModel, t.id)), [baseModel]);
  const absent = useMemo(() => TOGGLES.filter((t) => !hasData(baseModel, t.id)), [baseModel]);
  const timed = useMemo(() => hasTimes(baseModel), [baseModel]);
  const multi = useMemo(() => multiEntryDays(baseModel), [baseModel]);

  return (
    <>
      <h2>Change the data</h2>
      <label className="row">
        <span>Sample record</span>{" "}
        <select
          id="persona"
          value={persona}
          onChange={(e) => void selectPersona(e.target.value)}
        >
          {PERSONA_LIST.map((p) => (
            <option key={p.name} value={p.name}>
              {p.name}
              {p.outOfVocabulary ? " (own vocabulary)" : ""}
            </option>
          ))}
        </select>
      </label>

      <fieldset>
        <legend>Time span, ending on the window's last day</legend>
        <div className="opts">
          {spanList.map((s) => (
            <label key={s.key} className="opt">
              <input
                type="radio"
                name="span"
                value={s.key}
                checked={s.key === span}
                onChange={() => void setSpan(s.key)}
              />{" "}
              <span>{s.label}</span>
            </label>
          ))}
        </div>
      </fieldset>

      <fieldset>
        <legend>Categories</legend>
        <div className="opts cols">
          {present.map((t) => (
            <label key={t.id} className="opt">
              <input
                type="checkbox"
                name="cat"
                value={t.id}
                checked={!offSet.has(t.id)}
                onChange={() => void toggleCategory(t.id)}
              />{" "}
              <span>{t.label}</span>
            </label>
          ))}
          {absent.length > 0 && (
            <p className="note">
              Nothing recorded: {absent.map((t) => t.label.toLowerCase()).join(", ")}.
            </p>
          )}
        </div>
      </fieldset>

      {(timed || multi > 0) && (
        <fieldset>
          <legend>Times of day and entries a day</legend>
          {timed && (
            <>
              <label className="row">
                <span>Times of day</span>{" "}
                <select
                  id="times"
                  value={times}
                  onChange={(e) => void setTimes(e.target.value === "drop" ? "drop" : "keep")}
                >
                  {TIMES_OPTIONS.map(([v, label]) => (
                    <option key={v} value={v}>
                      {label}
                    </option>
                  ))}
                </select>
              </label>
              <p className="note" id="times-effect" aria-live="polite">
                {result?.timesEffectText ?? ""}
              </p>
            </>
          )}
          {multi > 0 && (
            <label className="opt">
              <input
                type="checkbox"
                id="one-entry"
                checked={oneEntry}
                onChange={(e) => void setOneEntry(e.target.checked)}
              />{" "}
              <span>
                Keep one entry a day for every series (bleeding: the heaviest; anything else: the
                latest). This record has {num.format(multi)} series-days with more than one entry.{" "}
                <span className="note" id="one-effect">
                  {result?.oneEffectText ?? ""}
                </span>
              </span>
            </label>
          )}
        </fieldset>
      )}

      <fieldset>
        <legend>QR text</legend>
        <div className="opts">
          {(["viewer", "bare"] as const).map((f) => (
            <label key={f} className="opt">
              <input
                type="radio"
                name="form"
                value={f}
                checked={f === form}
                onChange={() => void setForm(f)}
              />{" "}
              <span>
                {f === "viewer" ? (
                  <>
                    Viewer link in front: <code>{prefixFor("viewer")}</code>…
                  </>
                ) : (
                  <>
                    Bare: <code>{SCHEME}</code>…
                  </>
                )}
              </span>
            </label>
          ))}
        </div>
      </fieldset>

      <p className="note">
        Reductions here are strictly omission-only: recorded temperatures (0.01 °C / °F), sleep
        durations, and times are never rounded.
      </p>
      <p>
        <button type="button" id="reset" onClick={() => void reset()}>
          Back to the unedited {TERMS.sample}
        </button>
      </p>
    </>
  );
}

function LabCardSection({ result, form }: { result: LabResult; form: QrForm }) {
  const modelWarnings = useMemo(
    () =>
      result.refusal ? [] : validate(result.editedModel).filter((p) => p.level === "warning"),
    [result],
  );

  if (result.refusal) {
    return (
      <>
        <h2>The card</h2>
        <p className="error" role="alert">
          The encoder refused this model ({result.refusal.statusName}): {result.refusal.message}
        </p>
      </>
    );
  }

  const prefix = prefixFor(form);
  const fit = result.qr
    ? `QR Version ${result.qr.version}, ${result.qr.size} modules a side, error correction L`
    : "does not fit any QR code";
  const linkBase =
    typeof location !== "undefined"
      ? new URL("../../../", location.href).href.replace(/#.*$/, "") + "#"
      : "https://lab.smarthealth.cards/#";
  const shareLink = toLinkText(result.cardBytes, linkBase);

  return (
    <>
      <h2>The card</h2>
      <p className="big">
        <b id="card-bytes">{num.format(result.cardBytes.length)}</b> bytes: {HASH_CODEC_REF_BYTES}{" "}
        hash-addressed codec-reference bytes, {num.format(result.inputBytes.length)} bytes of codec
        input and a {CHECK_BYTES}-byte check, from {num.format(result.modelJsonBytes)} bytes of
        model JSON. Encoded in {result.encodeMs.toFixed(1)} ms.
      </p>

      {result.decodeError ? (
        <p className="error" id="roundtrip">
          The codec could not decode its own card ({result.decodeError.statusName}):{" "}
          {result.decodeError.message}
        </p>
      ) : result.roundTripSame === null ? (
        <p id="roundtrip" className="note">
          Decoding the card back…
        </p>
      ) : result.roundTripSame ? (
        <p id="roundtrip" className="note">
          Read back in {(result.decodeMs ?? 0).toFixed(1)} ms: the card turns into exactly the FHIR
          Bundle, byte for byte, that this page builds directly from the edited data.
        </p>
      ) : (
        <p id="roundtrip" className="error">
          The decoded Bundle differs from the Bundle built from the model. This is a bug; please
          report it.
        </p>
      )}

      {modelWarnings.length > 0 && (
        <ul className="dense warnings">
          {modelWarnings.map((w, idx) => (
            <li key={`${w.path}-${idx}`}>
              Model warning ({w.path}): {w.message}
            </li>
          ))}
        </ul>
      )}

      {result.qr ? (
        <div
          className="qr"
          id="qr"
          role="img"
          aria-label={`QR code for this card, Version ${result.qr.version}`}
        >
          <QrSvg qr={result.qr} border={4} />
        </div>
      ) : (
        <p className="error">
          This card does not fit any QR code: Version 40 holds {num.format(capacity(40, form))}{" "}
          bytes in this form.
        </p>
      )}

      <p id="qr-fit">
        {fit}. The text is {form === "viewer" ? "a viewer link" : "the bare scheme"} (
        {prefix.length} characters) and {num.format(result.digits.length)} digits.
      </p>

      <div className="tablewrap">
        <table className="lines">
          <thead>
            <tr>
              <th>Line (level L)</th>
              <th className="n">Holds, B</th>
              <th>This card</th>
            </tr>
          </thead>
          <tbody>
            {QR_LINES.map((l) => {
              const cap = capacity(l.version, form);
              const fits = result.cardBytes.length <= cap;
              return (
                <tr key={l.version}>
                  <td>
                    Version {l.version}: {l.label}
                  </td>
                  <td className="n">{num.format(cap)}</td>
                  <td>
                    {fits ? (
                      <>fits, {num.format(cap - result.cardBytes.length)} bytes spare</>
                    ) : (
                      <>
                        <b>does not fit</b>, {num.format(result.cardBytes.length - cap)} bytes over
                      </>
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>

      <p>
        <a id="open-viewer" href={`../../../view/#${SCHEME}${result.digits}`}>
          Open this record in the viewer
        </a>
      </p>

      <CopyLinkBox
        id="copy-link"
        link={shareLink}
        digitsLength={prefix.length + result.digits.length}
      />
    </>
  );
}

function LabBreakdownSection({
  result,
  persona,
  reference,
  edited,
}: {
  result: LabResult;
  persona: string;
  reference: PersonaReference | undefined;
  edited: boolean;
}) {
  const trace = result.trace;
  if (!trace) return null;

  const rec = reconcile(trace, result.inputBytes.length, HASH_CODEC_REF_BYTES);
  const rows = categoryRows(trace);
  const before = (cat: string) => (edited && reference ? reference.cats[cat] ?? 0 : 0);

  if (edited && reference) {
    for (const [cat, cost] of Object.entries(reference.cats)) {
      if (cost >= 2048 && !rows.some((r) => r.cat === cat)) {
        rows.push({ cat, name: categoryName(cat), cost: 0, symbols: 0 });
      }
    }
  }

  const big = rows.filter((r) => r.cost >= 2048 || before(r.cat) >= 2048);
  const bigSet = new Set(big);
  const small = rows.filter((r) => !bigSet.has(r));
  const max = Math.max(2048, ...big.map((r) => r.cost));
  const decl = rows.find((r) => r.cat === "declarations");
  const showDeclNote = decl && decl.cost >= 0.05 * 2048 * rec.cardBytes;
  const term = rec.terminationBits256;

  return (
    <>
      <h2>Where the card's bytes go</h2>
      <p className="note">
        From the codec's trace of this card: the cost of every coded symbol, summed by category.
        {edited ? ` “was” is the unedited ${TERMS.sample}.` : ""}
      </p>
      {showDeclNote && (
        <p>
          <b>Declarations: {fmtBytes(decl.cost)} bytes</b> for {num.format(decl.symbols)} concepts,
          code systems and labels that are not built into the codec, each spelled out once on the
          card ({Math.round((100 * decl.cost) / 2048 / rec.cardBytes)}% of it). Every later use
          refers back to the declaration.
        </p>
      )}
      <ol className="bars" id="bars">
        {big.map((r) => {
          const prev = before(r.cat);
          const showWas = edited && Math.abs(prev - r.cost) >= 205;
          const pct = Math.max(0, (100 * r.cost) / max).toFixed(2);
          return (
            <li key={r.cat}>
              <div className="bar-h">
                <span>{r.name}</span>
                <span className="v">
                  {fmtBytes(r.cost)} B
                  {showWas && (
                    <>
                      {" "}
                      <span className="was">was {fmtBytes(prev)}</span>
                    </>
                  )}
                </span>
              </div>
              <div className="bar-t" aria-hidden="true">
                <span style={{ width: `${pct}%` }} />
              </div>
            </li>
          );
        })}
        {small.length > 0 && (
          <li className="muted">
            <div className="bar-h">
              <span>Under 1 byte each: {small.map((r) => r.name.toLowerCase()).join(", ")}</span>
              <span className="v">
                {fmtBytes(small.reduce((a, r) => a + r.cost, 0))} B
              </span>
            </div>
          </li>
        )}
        <li className="muted">
          <div className="bar-h">
            <span>Codec reference (hash-addressed: 0x00 + SHA-256, outside the codec input)</span>
            <span className="v">{HASH_CODEC_REF_BYTES.toFixed(1)} B</span>
          </div>
        </li>
        <li className="muted">
          <div className="bar-h">
            <span>Check (first {rec.checkBytes} bytes of the SHA-256 of the rest)</span>
            <span className="v">{rec.checkBytes.toFixed(1)} B</span>
          </div>
        </li>
        <li className="muted">
          <div className="bar-h">
            <span>Range-coder termination</span>
            <span className="v">
              {term <= 0 ? "−" : "+"}
              {fmtBytes(Math.abs(term))} B
            </span>
          </div>
        </li>
      </ol>
      <p id="sum">
        Total: <b>{num.format(rec.cardBytes)} bytes</b> ({fmtBytes(rec.symbolBits256)} B of symbols{" "}
        {term <= 0 ? "−" : "+"} {fmtBytes(Math.abs(term))} B termination + {HASH_CODEC_REF_BYTES} B
        reference + {rec.checkBytes} B check).{" "}
        {!rec.ok && <span className="error">Accounting mismatch: {rec.problems.join("; ")}</span>}
      </p>
      <p>
        <a href={`../explain/#p=${encodeURIComponent(persona)}`}>{PAGE_NAMES.explain}</a> walks
        through one card symbol by symbol.
      </p>
    </>
  );
}

function LabFhirSection({
  result,
  persona,
  form,
  edited,
}: {
  result: LabResult;
  persona: string;
  form: QrForm;
  edited: boolean;
}) {
  if (
    result.bundleText == null ||
    result.bundleBytes == null ||
    result.entries == null ||
    result.deflatedBytes == null
  ) {
    return null;
  }

  const n = result.cardBytes.length;
  const cardVer = versionFor(n, form);
  const dv = versionFor(result.deflatedBytes, form);
  const dqr = dv
    ? `needs QR Version ${dv}`
    : `does not fit any QR code (Version 40 holds ${num.format(capacity(40, form))} bytes)`;
  const ratio = (a: number, b: number) => num.format(Math.round(a / b));
  const file = `cycle-log-${persona}${edited ? "-edited" : ""}.fhir.json`;

  return (
    <>
      <h2>The same data as FHIR</h2>
      <ul className="dense compare">
        <li>
          Card: <b>{num.format(n)}</b> bytes;{" "}
          {cardVer ? `QR Version ${cardVer}` : "no QR code holds it"}.
        </li>
        <li>
          Raw DEFLATE of the Bundle JSON:{" "}
          <b id="deflate-bytes">{num.format(result.deflatedBytes)}</b> bytes,{" "}
          {ratio(result.deflatedBytes, n)} times the card; {dqr}.
        </li>
        <li>
          FHIR Bundle JSON: <b id="bundle-bytes">{num.format(result.bundleBytes)}</b> bytes,{" "}
          {ratio(result.bundleBytes, n)} times the card,{" "}
          <span id="bundle-entries">{num.format(result.entries)}</span> entries.
        </li>
      </ul>
      <FhirJsonActions
        id="fhir-json"
        entries={result.entries}
        bytes={result.bundleBytes}
        text={result.bundleText}
        downloadName={file}
      />
      <p className="note">
        The JSON is the codec's own output for this card. DEFLATE is this browser's{" "}
        <code>CompressionStream("deflate-raw")</code> at its default level, written into the QR the
        same way as the card: {form === "viewer" ? "the viewer link, then" : "the scheme, then"} 17
        digits per 7 bytes.
      </p>
    </>
  );
}

function LabPersonasSection({
  references,
  persona,
  form,
}: {
  references: Record<string, PersonaReference>;
  persona: string;
  form: QrForm;
}) {
  const selectPersona = useLabStore((s) => s.selectPersona);
  const loadedPersonas = PERSONA_LIST.filter((p) => references[p.name] !== undefined);
  if (loadedPersonas.length === 0) return null;

  const oovList = loadedPersonas.filter((p) => p.outOfVocabulary);
  const oovSummary = oovList.map((p) => {
    const r = references[p.name]!;
    const n = r.cardBytes;
    return `${p.name} spends ${fmtBytes(r.declarations)} of its ${num.format(n)} bytes (${Math.round((100 * r.declarations) / 2048 / n)}%) on ${num.format(r.declSymbols)} declarations, and needs Version ${versionFor(n, form) ?? "–"}`;
  });
  const noneFits22 =
    oovList.length > 0 &&
    oovList.every((p) => (versionFor(references[p.name]!.cardBytes, form) ?? 41) > 22);

  return (
    <>
      <h2>
        The {PERSONA_LIST.length} {TERMS.samples}, unedited
      </h2>
      <p>
        All synthetic. Card bytes (B) include the {HASH_CODEC_REF_BYTES}-byte hash-addressed codec
        reference and the {CHECK_BYTES}-byte check; the QR version is at error correction L with{" "}
        {form === "viewer" ? (
          "the viewer link"
        ) : (
          <>
            the bare <code>shc2:/</code> prefix
          </>
        )}{" "}
        in front. “Declared” is the bytes spent spelling out concepts, code systems and labels that
        are not built into the codec.
      </p>
      <ul className="personas">
        {loadedPersonas.map((p) => {
          const r = references[p.name]!;
          const n = r.cardBytes;
          const v = versionFor(n, form);
          return (
            <li key={p.name} className={p.outOfVocabulary ? "oov" : undefined}>
              {p.name === persona ? (
                <b>{p.name}</b>
              ) : (
                <a
                  href={`#p=${p.name}`}
                  data-persona={p.name}
                  onClick={(e) => {
                    e.preventDefault();
                    void selectPersona(p.name).then(() => {
                      document.getElementById("controls")?.scrollIntoView();
                    });
                  }}
                >
                  {p.name}
                </a>
              )}
              {p.outOfVocabulary && (
                <>
                  {" "}
                  <span className="tag">own vocabulary</span>
                </>
              )}
              : <b>{num.format(n)} B</b>, {v ? `Version ${v}` : "no QR fits"}, declared{" "}
              {fmtBytes(r.declarations)} B<div className="note">{p.title}</div>
            </li>
          );
        })}
      </ul>
      {oovList.length > 0 && (
        <p>
          <b>Outside the built-in vocabulary.</b> {oovSummary.join("; ")}. Their apps use their own
          scales, codes and labels, which a card can carry but must declare once.
          {noneFits22
            ? ` With their custom daily series, ${oovSummary.length === 2 ? "neither" : "none"} fits Version 22.`
            : ""}
        </p>
      )}
    </>
  );
}

export function LabApp() {
  const persona = useLabStore((s) => s.persona);
  const span = useLabStore((s) => s.span);
  const off = useLabStore((s) => s.off);
  const form = useLabStore((s) => s.form);
  const times = useLabStore((s) => s.times);
  const oneEntry = useLabStore((s) => s.oneEntry);
  const loading = useLabStore((s) => s.loading);
  const error = useLabStore((s) => s.error);
  const baseModel = useLabStore((s) => s.baseModel);
  const references = useLabStore((s) => s.references);
  const result = useLabStore((s) => s.result);

  useEffect(() => {
    const missing = missingFeatures();
    if (missing) {
      labStore.getState().setError(missing);
      return;
    }
    let cancelled = false;
    const initialHash = location.hash;
    loadModules()
      .then((mods) => {
        if (!cancelled) {
          return labStore.getState().setModulesAndCompute(mods, initialHash);
        }
      })
      .catch((e) => {
        if (!cancelled) {
          console.error(e);
          labStore.getState().setError(`The lab could not start: ${(e as Error).message}`);
        }
      });
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    if (loading || !baseModel) return;
    const nextHash = formatLabHash({ persona, span, off, form, times, oneEntry });
    if (location.hash !== nextHash) {
      history.replaceState(null, "", nextHash);
    }
  }, [loading, baseModel, persona, span, off, form, times, oneEntry]);

  const readyCount = result?.readyCount ?? 0;
  useEffect(() => {
    if (readyCount > 0) {
      document.body.dataset.ready = String(readyCount);
    }
  }, [readyCount]);

  const edited = isEditedState({ span, off, times, oneEntry });

  const statusText = result?.refusal
    ? `refused: ${result.refusal.statusName}`
    : result
      ? `${num.format(result.cardBytes.length)} bytes · ${result.qr ? `QR Version ${result.qr.version}` : "no QR fits"}`
      : "";

  const isFatalBootError = error !== null && !baseModel;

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
          <li aria-current="page">Squeeze lab</li>
        </ol>
      </nav>
      <CycleLogToolNav active="lab" />

      <div id="app">
        {isFatalBootError ? (
          <>
            <div className="pagehead">
              <h1>{PAGE_NAMES.lab}</h1>
            </div>
            <p className="error" role="alert">
              {error}
            </p>
          </>
        ) : (
          <>
            <div className="pagehead">
              <h1>{PAGE_NAMES.lab}</h1>
              <p className="lede">
                Edit a synthetic cycle-tracking record and see what the real codec makes of it: the
                card's size, the QR code it needs, where its bytes go, and the same data as FHIR.
              </p>
              <p>
                Everything runs in this page; nothing is sent anywhere.{" "}
                <a
                  href="#personas"
                  onClick={(e) => {
                    e.preventDefault();
                    document.getElementById("personas")?.scrollIntoView();
                  }}
                >
                  All {PERSONA_LIST.length} {TERMS.samples}
                </a>
                , with their sizes, are listed at the end of the page.
              </p>
            </div>

            <div className="lab">
              <div className="col-controls">
                <section id="controls">
                  {baseModel && (
                    <LabControls
                      baseModel={baseModel}
                      persona={persona}
                      span={span}
                      off={off}
                      times={times}
                      oneEntry={oneEntry}
                      form={form}
                      result={result}
                    />
                  )}
                </section>
              </div>
              <div className="col-results">
                <section id="card">
                  {result ? <LabCardSection result={result} form={form} /> : <p>Loading the codec…</p>}
                </section>
                <section id="breakdown">
                  {result && !result.refusal && result.trace && (
                    <LabBreakdownSection
                      result={result}
                      persona={persona}
                      reference={references[persona]}
                      edited={edited}
                    />
                  )}
                </section>
                <section id="fhir">
                  {result && !result.refusal && (
                    <LabFhirSection result={result} persona={persona} form={form} edited={edited} />
                  )}
                </section>
              </div>
            </div>

            <section id="personas">
              <LabPersonasSection references={references} persona={persona} form={form} />
            </section>

            <div className="status" aria-live="polite">
              <span id="status">{statusText}</span>
            </div>

            {error && (
              <p className="error" role="alert">
                {error}
              </p>
            )}
          </>
        )}
      </div>
    </SiteLayout>
  );
}
