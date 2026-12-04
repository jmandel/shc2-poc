/**
 * The squeeze lab. Every change re-encodes the edited model with the real codec (shc_encode in
 * cycle-year.wasm), draws the QR code from the card, decodes the card back (shc_decode) and checks
 * it against the Bundle built independently by to-bundle.ts, compresses that Bundle with raw
 * DEFLATE for comparison, and breaks the card down by category with cy_trace.
 *
 * Settings live in the URL fragment, so a configuration can be linked:
 *   #p=<persona>&span=<3m|all>&off=bbt,sleep&sleep=30&mood=5&temp=5&skin=5&vol=5&qr=bare
 */
import { validate, type CycleYear } from "../../codecs/cycle-year/model.ts";
import { stringify, toBundle } from "../../codecs/cycle-year/to-bundle.ts";
import { CHECK_BYTES, pack } from "../../src/card.ts";

/** Whole-card bytes for a codec input: the reference, the input and the check, as pack() writes them. */
const cardLength = (input: Uint8Array) => pack({ codec: { id: CODEC_ID }, input }).length;
import { bytesToDigits, SCHEME, toLinkText } from "../../src/transport.ts";
import { bindCopyLink, copyLinkHtml } from "../../site/shared/copy-link.ts";
import { qrToSvg } from "../../src/qr.ts";
import { decodeInput, encodeModelJson, traceInput } from "../../site/shared/codec.ts";
import { editModel, FULL_RESOLUTION, hasData, hasTimes, multiEntryDays, spans, TOGGLES, type LabSettings, type Resolution, type TimesSetting, type ToggleId } from "../../site/shared/model-edit.ts";
import { capacity, modulesFor, prefixFor, QR_LINES, qrFor, versionFor, type QrForm } from "../../site/shared/qrfit.ts";
import { categoryName, categoryRows, fmtBytes, parseTrace, reconcile, type Trace } from "../../site/shared/trace.ts";
import { bindFhirJson, fhirJsonActions } from "../../site/shared/fhir-json.ts";
import { PAGE_NAMES, TERMS } from "../../site/shared/terms.ts";
import { CODEC_ID, deflateRaw, esc, loadModules, missingFeatures, num, PERSONA_LIST, personaModel, type Modules } from "../../site/shared/runtime.ts";

const app = document.getElementById("app")!;
const utf8 = new TextEncoder();

interface State { persona: string; span: string; off: Set<ToggleId>; res: Resolution; form: QrForm; times: TimesSetting; oneEntry: boolean }
const TIMES_OPTIONS: [TimesSetting, string][] = [["keep", "as recorded"], [5, "rounded to 5 minutes"], [15, "rounded to 15 minutes"], [60, "rounded to the hour"], ["drop", "dropped (each entry keeps its day)"]];
const DEFAULT_PERSONA = "power-tracker";

function readHash(): State {
  const q = new URLSearchParams(location.hash.replace(/^#/, ""));
  const persona = PERSONA_LIST.some((p) => p.name === q.get("p")) ? q.get("p")! : DEFAULT_PERSONA;
  const pick = <T extends number>(v: string | null, allowed: readonly T[], d: T): T => (allowed.includes(Number(v) as T) ? (Number(v) as T) : d);
  const ids = new Set<string>(TOGGLES.map((t) => t.id));
  return {
    persona,
    span: q.get("span") ?? "all",
    off: new Set((q.get("off") ?? "").split(",").filter((x) => ids.has(x)) as ToggleId[]),
    res: {
      sleepStep: pick(q.get("sleep"), [1, 15, 30, 60] as const, 1), moodPoints: pick(q.get("mood"), [7, 5, 3] as const, 7), bbtStep: pick(q.get("temp"), [1, 5, 10] as const, 1),
      skinTempStep: pick(q.get("skin"), [1, 5, 10] as const, 1), volumeStep: pick(q.get("vol"), [1, 5, 10] as const, 1),
    },
    form: q.get("qr") === "bare" ? "bare" : "viewer",
    times: (TIMES_OPTIONS.map(([v]) => v).find((v) => String(v) === q.get("times")) ?? "keep") as TimesSetting,
    oneEntry: q.get("one") === "1",
  };
}
function writeHash(s: State) {
  const q = new URLSearchParams({ p: s.persona });
  if (s.span !== "all") q.set("span", s.span);
  if (s.off.size) q.set("off", [...s.off].join(","));
  if (s.res.sleepStep !== 1) q.set("sleep", String(s.res.sleepStep));
  if (s.res.moodPoints !== 7) q.set("mood", String(s.res.moodPoints));
  if (s.res.bbtStep !== 1) q.set("temp", String(s.res.bbtStep));
  if (s.res.skinTempStep !== 1) q.set("skin", String(s.res.skinTempStep));
  if (s.res.volumeStep !== 1) q.set("vol", String(s.res.volumeStep));
  if (s.form === "bare") q.set("qr", "bare");
  if (s.times !== "keep") q.set("times", String(s.times));
  if (s.oneEntry) q.set("one", "1");
  history.replaceState(null, "", "#" + q.toString());
}

let mods: Modules;
let state: State;
let base: CycleYear;
let generation = 0;
/** Per persona, the card of the unedited model, for "was" figures and the persona table. */
const reference = new Map<string, { input: Uint8Array; cats: Map<string, number>; declarations: number; declSymbols: number }>();

function settings(): LabSettings {
  const span = spans(base).find((s) => s.key === state.span) ?? spans(base).at(-1)!;
  return { spanDays: span.days, off: [...state.off], resolution: state.res, times: state.times, oneEntry: state.oneEntry };
}

/* ------------------------------------------------------------------ */
/* Persona table                                                       */
/* ------------------------------------------------------------------ */

async function referenceCard(name: string) {
  const hit = reference.get(name);
  if (hit) return hit;
  const m = await personaModel(name);
  const enc = await encodeModelJson(mods.codec, JSON.stringify(m));
  if (enc.status !== 0) throw new Error(`${name}: the codec refused the unedited ${TERMS.sample}: ${enc.text}`);
  const t = parseTrace((await traceInput(mods.tools, enc.bytes)).text);
  const cats = new Map(categoryRows(t).map((r) => [r.cat, r.cost]));
  const declSymbols = t.symbols.filter((s) => s.cat === "declarations").length;
  const r = { input: enc.bytes, cats, declarations: cats.get("declarations") ?? 0, declSymbols };
  reference.set(name, r);
  return r;
}

function personaTable(): string {
  const rows = PERSONA_LIST.map((p) => {
    const r = reference.get(p.name)!;
    const n = cardLength(r.input);
    const v = versionFor(n, state.form);
    const tag = p.outOfVocabulary ? ` <span class="tag">own vocabulary</span>` : "";
    const name = p.name === state.persona ? `<b>${esc(p.name)}</b>` : `<a href="#p=${p.name}" data-persona="${p.name}">${esc(p.name)}</a>`;
    return `<li${p.outOfVocabulary ? ' class="oov"' : ""}>${name}${tag}: <b>${num.format(n)} B</b>, ${v ? `Version ${v}` : "no QR fits"}, declared ${fmtBytes(r.declarations)} B<div class="note">${esc(p.title)}</div></li>`;
  }).join("");
  const oov = PERSONA_LIST.filter((p) => p.outOfVocabulary).map((p) => {
    const r = reference.get(p.name)!;
    const n = cardLength(r.input);
    return `${esc(p.name)} spends ${fmtBytes(r.declarations)} of its ${num.format(n)} bytes (${Math.round((100 * r.declarations) / 2048 / n)}%) on ${num.format(r.declSymbols)} declarations, and needs Version ${versionFor(n, state.form) ?? "–"}`;
  });
  return `<h2>The ${PERSONA_LIST.length} ${TERMS.samples}, unedited</h2>
<p>All synthetic. Card bytes (B) include the 1-byte codec reference and the ${CHECK_BYTES}-byte check; the QR version is at error correction L with ${state.form === "viewer" ? "the viewer link" : "the bare <code>shc2:/</code> prefix"} in front. “Declared” is the bytes spent spelling out concepts, code systems and labels that are not built into the codec.</p>
<ul class="personas">${rows}</ul>
<p><b>Outside the built-in vocabulary.</b> ${oov.join("; ")}. Their apps use their own scales, codes and labels, which a card can carry but must declare once.${PERSONA_LIST.filter((p) => p.outOfVocabulary).every((p) => (versionFor(cardLength(reference.get(p.name)!.input), state.form) ?? 41) > 22) ? " With their custom daily series, neither fits Version 22." : ""}</p>`;
}

/* ------------------------------------------------------------------ */
/* Controls                                                            */
/* ------------------------------------------------------------------ */

function controls(): string {
  const persona = `<label class="row"><span>Sample record</span> <select id="persona">${PERSONA_LIST.map((p) => `<option value="${p.name}"${p.name === state.persona ? " selected" : ""}>${esc(p.name)}${p.outOfVocabulary ? " (own vocabulary)" : ""}</option>`).join("")}</select></label>`;
  const sp = spans(base).map((s) => `<label class="opt"><input type="radio" name="span" value="${s.key}"${s.key === state.span ? " checked" : ""}> <span>${esc(s.label)}</span></label>`).join("");
  const present = TOGGLES.filter((t) => hasData(base, t.id));
  const absent = TOGGLES.filter((t) => !hasData(base, t.id));
  const cats = present.map((t) => `<label class="opt"><input type="checkbox" name="cat" value="${t.id}"${state.off.has(t.id) ? "" : " checked"}> <span>${esc(t.label)}</span></label>`).join("")
    + (absent.length ? `<p class="note">Nothing recorded: ${absent.map((t) => esc(t.label.toLowerCase())).join(", ")}.</p>` : "");
  const sel = (id: string, label: string, enabled: boolean, opts: [number, string][], cur: number) =>
    `<label class="row"${enabled ? "" : " hidden"}><span>${label}</span> <select id="${id}">${opts.map(([v, l]) => `<option value="${v}"${v === cur ? " selected" : ""}>${l}</option>`).join("")}</select></label>`;
  const unit = base.bbt?.unit === "[degF]" ? "°F" : "°C";
  const skinUnit = base.skinTemp?.unit === "[degF]" ? "°F" : "°C";
  const res = sel("sleep", "Sleep", hasData(base, "sleep"), [[1, "as recorded"], [15, "15 minutes"], [30, "30 minutes"], [60, "60 minutes"]], state.res.sleepStep)
    + sel("mood", "Mood", hasData(base, "mood"), [[7, "7-point"], [5, "5-point"], [3, "3-point"]], state.res.moodPoints)
    + sel("temp", "Temperature grid", hasData(base, "bbt"), [[1, `0.01 ${unit}`], [5, `0.05 ${unit}`], [10, `0.1 ${unit}`]], state.res.bbtStep)
    + sel("skin", "Skin temperature grid", hasData(base, "skinTemp"), [[1, `0.01 ${skinUnit}`], [5, `0.05 ${skinUnit}`], [10, `0.1 ${skinUnit}`]], state.res.skinTempStep)
    + sel("vol", "Volume grid", hasData(base, "volume"), [[1, "1 mL"], [5, "5 mL"], [10, "10 mL"]], state.res.volumeStep);
  const form = (["viewer", "bare"] as const).map((f) => `<label class="opt"><input type="radio" name="form" value="${f}"${f === state.form ? " checked" : ""}> <span>${f === "viewer" ? `Viewer link in front: <code>${esc(prefixFor("viewer"))}</code>…` : `Bare: <code>${SCHEME}</code>…`}</span></label>`).join("");
  return `<h2>Change the data</h2>${persona}
<fieldset><legend>Time span, ending on the window's last day</legend><div class="opts">${sp}</div></fieldset>
<fieldset><legend>Categories</legend><div class="opts cols">${cats}</div></fieldset>
<fieldset><legend>Resolution</legend>${res}${(["sleep", "mood", "bbt", "skinTemp", "volume"] as const).some((k) => hasData(base, k)) ? "" : '<p class="note">This record has no sleep, mood, temperature or measured volume.</p>'}</fieldset>
${timesControls()}
<fieldset><legend>QR text</legend><div class="opts">${form}</div></fieldset>
<p><button type="button" id="reset">Back to the unedited ${TERMS.sample}</button></p>`;
}

/** Times of day and several entries a day: the mildest reductions, each with what it saves on this card. */
function timesControls(): string {
  const timed = hasTimes(base), multi = multiEntryDays(base);
  if (!timed && !multi) return "";
  const times = timed ? `<label class="row"><span>Times of day</span> <select id="times">${TIMES_OPTIONS.map(([v, l]) => `<option value="${v}"${v === state.times ? " selected" : ""}>${l}</option>`).join("")}</select></label>
<p class="note" id="times-effect" aria-live="polite"></p>` : "";
  const one = multi ? `<label class="opt"><input type="checkbox" id="one-entry"${state.oneEntry ? " checked" : ""}> <span>Keep one entry a day for every series (bleeding: the heaviest; anything else: the latest). This record has ${num.format(multi)} series-days with more than one entry. <span class="note" id="one-effect"></span></span></label>` : "";
  return `<fieldset><legend>Times of day and entries a day</legend>${times}${one}</fieldset>`;
}
/** What each times setting and "one entry a day" would save, with everything else as set: encoded, not estimated. */
async function showEffects(gen: number, current: number) {
  const timed = hasTimes(base), multi = multiEntryDays(base);
  if (!timed && !multi) return;
  const size = async (s: LabSettings) => { const e = await encodeModelJson(mods.codec, JSON.stringify(editModel(base, s))); return e.status === 0 ? cardLength(e.bytes) : null; };
  const delta = (n: number | null) => (n == null ? "refused" : `${n - current > 0 ? "+" : n - current < 0 ? "−" : "±"}${num.format(Math.abs(n - current))} B`);
  if (timed) {
    const parts: string[] = [];
    for (const [v, l] of TIMES_OPTIONS) {
      if (v === state.times) continue;
      const n = await size({ ...settings(), times: v });
      if (gen !== generation) return;
      parts.push(`${l.replace(/ \(.*\)$/, "")} ${delta(n)}`);
    }
    const el = document.getElementById("times-effect");
    if (el) el.textContent = `Against this card: ${parts.join("; ")}.`;
  }
  if (multi) {
    const n = await size({ ...settings(), oneEntry: !state.oneEntry });
    if (gen !== generation) return;
    const el = document.getElementById("one-effect");
    if (el) el.textContent = state.oneEntry ? `Keeping every entry: ${delta(n)}.` : `Saves: ${delta(n)}.`;
  }
}

/* ------------------------------------------------------------------ */
/* Results                                                             */
/* ------------------------------------------------------------------ */

function linesTable(n: number): string {
  const rows = QR_LINES.map((l) => {
    const cap = capacity(l.version, state.form);
    const verdict = n <= cap ? `fits, ${num.format(cap - n)} bytes spare` : `<b>does not fit</b>, ${num.format(n - cap)} bytes over`;
    return `<tr><td>Version ${l.version}: ${esc(l.label)}</td><td class="n">${num.format(cap)}</td><td>${verdict}</td></tr>`;
  }).join("");
  return `<div class="tablewrap"><table class="lines"><thead><tr><th>Line (level L)</th><th class="n">Holds, B</th><th>This card</th></tr></thead><tbody>${rows}</tbody></table></div>`;
}

function renderCard(model: CycleYear, input: Uint8Array, encodeMs: number): void {
  const card = pack({ codec: { id: CODEC_ID }, input });
  const digits = bytesToDigits(card);
  const qr = qrFor(card, state.form);
  const prefix = prefixFor(state.form);
  const fit = qr ? `QR Version ${qr.version}, ${qr.size} modules a side, error correction L` : "does not fit any QR code";
  const qrHtml = qr
    ? `<div class="qr" id="qr" role="img" aria-label="QR code for this card, Version ${qr.version}">${qrToSvg(qr, { border: 4 })}</div>`
    : `<p class="error">This card does not fit any QR code: Version 40 holds ${num.format(capacity(40, state.form))} bytes in this form.</p>`;
  document.getElementById("card")!.innerHTML = `<h2>The card</h2>
<p class="big"><b id="card-bytes">${num.format(card.length)}</b> bytes: 1 codec-reference byte, ${num.format(input.length)} bytes of codec input and a ${CHECK_BYTES}-byte check, from ${num.format(utf8.encode(JSON.stringify(model)).length)} bytes of model JSON. Encoded in ${encodeMs.toFixed(1)} ms.</p>
<p id="roundtrip" class="note">Decoding the card back…</p>${warnings(model)}
${qrHtml}
<p id="qr-fit">${fit}. The text is ${esc(state.form === "viewer" ? "a viewer link" : "the bare scheme")} (${prefix.length} characters) and ${num.format(digits.length)} digits.</p>
${linesTable(card.length)}
<p><a id="open-viewer" href="../view/#${SCHEME}${digits}">Open this record in the viewer</a></p>
${copyLinkHtml("copy-link", toLinkText(card, new URL("../", location.href).href.replace(/#.*$/, "") + "#"), prefix.length + digits.length)}`;
  bindCopyLink(document.getElementById("card")!, "copy-link");
  setStatus(`${num.format(card.length)} bytes · ${qr ? `QR Version ${qr.version}` : "no QR fits"}`);
}

/** The model's own validation warnings: representable, but worth knowing (for example, no bleeding fact at all). */
function warnings(model: CycleYear): string {
  const w = validate(model).filter((p) => p.level === "warning");
  return w.length ? `<ul class="dense warnings">${w.map((p) => `<li>Model warning (${esc(p.path)}): ${esc(p.message)}</li>`).join("")}</ul>` : "";
}

function setStatus(text: string) {
  document.getElementById("status")!.textContent = text;
}

function renderRefusal(statusName: string, message: string) {
  document.getElementById("card")!.innerHTML = `<h2>The card</h2><p class="error" role="alert">The encoder refused this model (${esc(statusName)}): ${esc(message)}</p>`;
  document.getElementById("fhir")!.innerHTML = "";
  document.getElementById("breakdown")!.innerHTML = "";
  setStatus(`refused: ${statusName}`);
}

async function renderFhir(gen: number, model: CycleYear, input: Uint8Array, decoded: string, decodeMs: number) {
  const expected = stringify(toBundle(model));
  const same = decoded === expected;
  const rt = document.getElementById("roundtrip")!;
  rt.className = same ? "note" : "error";
  rt.textContent = same
    ? `Read back in ${decodeMs.toFixed(1)} ms: the card turns into exactly the FHIR Bundle, byte for byte, that this page builds directly from the edited data.`
    : "The decoded Bundle differs from the Bundle built from the model. This is a bug; please report it.";
  const bundleBytes = utf8.encode(decoded);
  const entries = (JSON.parse(decoded).entry as unknown[]).length;
  const deflated = await deflateRaw(bundleBytes);
  if (gen !== generation) return;
  const n = cardLength(input);
  const dv = versionFor(deflated.length, state.form);
  const dqr = dv ? `needs QR Version ${dv}` : `does not fit any QR code (Version 40 holds ${num.format(capacity(40, state.form))} bytes)`;
  const ratio = (a: number, b: number) => num.format(Math.round(a / b));
  document.getElementById("fhir")!.innerHTML = `<h2>The same data as FHIR</h2>
<ul class="dense compare">
<li>Card: <b>${num.format(n)}</b> bytes; ${versionFor(n, state.form) ? `QR Version ${versionFor(n, state.form)}` : "no QR code holds it"}.</li>
<li>Raw DEFLATE of the Bundle JSON: <b id="deflate-bytes">${num.format(deflated.length)}</b> bytes, ${ratio(deflated.length, n)} times the card; ${dqr}.</li>
<li>FHIR Bundle JSON: <b id="bundle-bytes">${num.format(bundleBytes.length)}</b> bytes, ${ratio(bundleBytes.length, n)} times the card, <span id="bundle-entries">${num.format(entries)}</span> entries.</li>
</ul>
${fhirJsonActions("fhir-json", entries, bundleBytes.length)}
<p class="note">The JSON is the codec's own output for this card. DEFLATE is this browser's <code>CompressionStream("deflate-raw")</code> at its default level, written into the QR the same way as the card: ${state.form === "viewer" ? "the viewer link, then" : "the scheme, then"} 17 digits per 7 bytes.</p>`;
  const file = `cycle-year-${state.persona}${editedNow() ? "-edited" : ""}.fhir.json`;
  bindFhirJson(document.getElementById("fhir")!, "fhir-json", decoded, file);
}

const editedNow = () => !(state.span === "all" && state.off.size === 0 && state.times === "keep" && !state.oneEntry && state.res.sleepStep === 1 && state.res.moodPoints === 7 && state.res.bbtStep === 1 && state.res.skinTempStep === 1 && state.res.volumeStep === 1);


function renderBreakdown(t: Trace, input: Uint8Array) {
  const rec = reconcile(t, input.length);
  const rows = categoryRows(t);
  const ref = reference.get(state.persona)!;
  const edited = editedNow();
  const before = (cat: string) => (edited ? ref.cats.get(cat) ?? 0 : 0);
  // Categories the reference card spent bytes on stay listed, so switching one off shows its old cost.
  for (const [cat, cost] of ref.cats) if (edited && cost >= 2048 && !rows.some((r) => r.cat === cat)) rows.push({ cat, name: categoryName(cat), cost: 0, symbols: 0 });
  const big = rows.filter((r) => r.cost >= 2048 || before(r.cat) >= 2048);
  const small = rows.filter((r) => !big.includes(r));
  const max = Math.max(2048, ...big.map((r) => r.cost));
  const was = (cat: string, cost: number) => {
    if (!edited) return "";
    const before = ref.cats.get(cat) ?? 0;
    return Math.abs(before - cost) >= 205 ? ` <span class="was">was ${fmtBytes(before)}</span>` : "";
  };
  const bar = (label: string, cost: number, extra = "", cls = "") =>
    `<li class="${cls}"><div class="bar-h"><span>${label}</span><span class="v">${fmtBytes(cost)} B${extra}</span></div><div class="bar-t" aria-hidden="true"><span${cls === "muted" ? ' class="light"' : ""} style="width:${Math.max(0, (100 * cost) / max).toFixed(2)}%"></span></div></li>`;
  const smallList = small.length ? `<li class="muted"><div class="bar-h"><span>Under 1 byte each: ${small.map((r) => esc(r.name.toLowerCase())).join(", ")}</span><span class="v">${fmtBytes(small.reduce((a, r) => a + r.cost, 0))} B</span></div></li>` : "";
  const term = rec.terminationBits256;
  const decl = rows.find((r) => r.cat === "declarations");
  const declNote = decl && decl.cost >= 0.05 * 2048 * rec.cardBytes
    ? `<p><b>Declarations: ${fmtBytes(decl.cost)} bytes</b> for ${num.format(decl.symbols)} concepts, code systems and labels that are not built into the codec, each spelled out once on the card (${Math.round((100 * decl.cost) / 2048 / rec.cardBytes)}% of it). Every later use refers back to the declaration.</p>` : "";
  document.getElementById("breakdown")!.innerHTML = `<h2>Where the card's bytes go</h2>
<p class="note">From the codec's trace of this card: the cost of every coded symbol, summed by category. ${edited ? `“was” is the unedited ${TERMS.sample}.` : ""}</p>
${declNote}
<ol class="bars" id="bars">${big.map((r) => bar(esc(r.name), r.cost, was(r.cat, r.cost))).join("")}${smallList}
<li class="muted"><div class="bar-h"><span>Codec reference (registry id, outside the codec input)</span><span class="v">1.0 B</span></div></li>
<li class="muted"><div class="bar-h"><span>Check (first ${rec.checkBytes} bytes of the SHA-256 of the rest)</span><span class="v">${rec.checkBytes.toFixed(1)} B</span></div></li>
<li class="muted"><div class="bar-h"><span>Range-coder termination</span><span class="v">${term <= 0 ? "−" : "+"}${fmtBytes(Math.abs(term))} B</span></div></li></ol>
<p id="sum">Total: <b>${num.format(rec.cardBytes)} bytes</b> (${fmtBytes(rec.symbolBits256)} B of symbols ${term <= 0 ? "−" : "+"} ${fmtBytes(Math.abs(term))} B termination + 1 B reference + ${rec.checkBytes} B check). ${rec.ok ? "" : `<span class="error">Accounting mismatch: ${esc(rec.problems.join("; "))}</span>`}</p>
<p><a href="../explain/#p=${encodeURIComponent(state.persona)}">${PAGE_NAMES.explain}</a> walks through one card symbol by symbol.</p>`;
}

async function update() {
  const gen = ++generation;
  writeHash(state);
  const model = editModel(base, settings());
  const enc = await encodeModelJson(mods.codec, JSON.stringify(model));
  if (gen !== generation) return;
  if (enc.status !== 0) { renderRefusal(enc.statusName, enc.text); return; }
  renderCard(model, enc.bytes, enc.ms);
  await new Promise((r) => requestAnimationFrame(() => setTimeout(r, 0)));
  if (gen !== generation) return;
  const t = parseTrace((await traceInput(mods.tools, enc.bytes)).text);
  if (gen !== generation) return;
  renderBreakdown(t, enc.bytes);
  const dec = await decodeInput(mods.codec, enc.bytes);
  if (gen !== generation) return;
  if (dec.status !== 0) {
    document.getElementById("roundtrip")!.outerHTML = `<p class="error" id="roundtrip">The codec could not decode its own card (${esc(dec.statusName)}): ${esc(dec.text)}</p>`;
    return;
  }
  await renderFhir(gen, model, enc.bytes, dec.text, dec.ms);
  await showEffects(gen, cardLength(enc.bytes));
  if (gen === generation) document.body.dataset.ready = String(gen);
}

async function selectPersona(name: string, keepSettings = false) {
  state.persona = name;
  base = await personaModel(name);
  if (!keepSettings) state = { ...state, span: "all", off: new Set(), res: { ...FULL_RESOLUTION }, times: "keep", oneEntry: false };
  if (!spans(base).some((s) => s.key === state.span)) state.span = "all";
  document.getElementById("personas")!.innerHTML = personaTable();
  document.getElementById("controls")!.innerHTML = controls();
  await update();
}

function readControls() {
  const form = document.getElementById("controls")!;
  state.span = (form.querySelector<HTMLInputElement>('input[name="span"]:checked')?.value) ?? "all";
  state.off = new Set([...form.querySelectorAll<HTMLInputElement>('input[name="cat"]:not(:disabled)')].filter((i) => !i.checked).map((i) => i.value as ToggleId));
  const v = (id: string) => Number((document.getElementById(id) as HTMLSelectElement).value);
  state.res = {
    sleepStep: v("sleep") as Resolution["sleepStep"], moodPoints: v("mood") as Resolution["moodPoints"], bbtStep: v("temp") as Resolution["bbtStep"],
    skinTempStep: v("skin") as Resolution["skinTempStep"], volumeStep: v("vol") as Resolution["volumeStep"],
  };
  const tv = (document.getElementById("times") as HTMLSelectElement | null)?.value;
  state.times = (TIMES_OPTIONS.map(([x]) => x).find((x) => String(x) === tv) ?? "keep") as TimesSetting;
  state.oneEntry = !!(document.getElementById("one-entry") as HTMLInputElement | null)?.checked;
  const f = (form.querySelector<HTMLInputElement>('input[name="form"]:checked')?.value ?? "viewer") as QrForm;
  const formChanged = f !== state.form;
  state.form = f;
  if (formChanged) document.getElementById("personas")!.innerHTML = personaTable();
}

async function boot() {
  const missing = missingFeatures();
  if (missing) { app.innerHTML = `<div class="pagehead"><h1>${PAGE_NAMES.lab}</h1></div><p class="error" role="alert">${esc(missing)}</p>`; return; }
  state = readHash();
  app.innerHTML = `<div class="pagehead"><h1>${PAGE_NAMES.lab}</h1>
<p class="lede">Edit a synthetic year of cycle tracking and see what the real codec makes of it: the card's size, the QR code it needs, where its bytes go, and the same data as FHIR.</p>
<p>Everything runs in this page; nothing is sent anywhere. <a href="#personas">All ${PERSONA_LIST.length} ${TERMS.samples}</a>, with their sizes, are listed at the end of the page.</p></div>
<div class="lab"><div class="col-controls"><section id="controls"></section></div>
<div class="col-results"><section id="card"><p>Loading the codec…</p></section><section id="breakdown"></section><section id="fhir"></section></div></div>
<section id="personas"></section>
<div class="status" aria-live="polite"><span id="status"></span></div>`;
  mods = await loadModules();
  for (const p of PERSONA_LIST) await referenceCard(p.name);
  // The link to the list is a jump within the page, not a route: keep the settings in the address.
  app.querySelector<HTMLAnchorElement>('.pagehead a[href="#personas"]')!.addEventListener("click", (ev) => {
    ev.preventDefault();
    document.getElementById("personas")!.scrollIntoView();
  });
  await selectPersona(state.persona, true);
  const controlsEl = document.getElementById("controls")!;
  controlsEl.addEventListener("change", (ev) => {
    const t = ev.target as HTMLElement;
    if (t.id === "persona") { void selectPersona((t as HTMLSelectElement).value); return; }
    readControls();
    void update();
  });
  controlsEl.addEventListener("click", (ev) => {
    if ((ev.target as HTMLElement).id === "reset") void selectPersona(state.persona);
  });
  document.getElementById("personas")!.addEventListener("click", (ev) => {
    const a = (ev.target as HTMLElement).closest<HTMLElement>("[data-persona]");
    if (!a) return;
    ev.preventDefault();
    void selectPersona(a.dataset.persona!).then(() => document.getElementById("controls")!.scrollIntoView());
  });
}

boot().catch((e) => {
  console.error(e);
  app.insertAdjacentHTML("beforeend", `<p class="error" role="alert">The lab could not start: ${esc((e as Error).message)}</p>`);
});
