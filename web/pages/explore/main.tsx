import { useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import registry from "../../../registry.json";
import { catalog } from "../../../src/pack-catalog.ts";
import { MerkleObjectFetcher } from "../../../src/merkle-store.ts";
import { encodeMerkleCardInWorker } from "../../../src/merkle-worker.ts";
import { packMerkleCard } from "../../../src/card.ts";
import { toLinkText } from "../../../src/transport.ts";
import { capacity, qrFor } from "../../site/shared/qrfit.ts";
import { QrSvg } from "../../components/QrSvg.tsx";
import { addCodings, examples, pressureSeries, sourceUrl } from "./data.ts";

const fetcher = new MerkleObjectFetcher({ mirrors: [new URL("../packs", location.href).href] });
const number = (n: number) => n.toLocaleString("en-US");
async function measure(text: string, type: string) {
  const hash = catalog.packs.find((p) => p.name === type)?.hash;
  if (!hash) throw Error("No installed recommendation");
  const encode = (manifest: string | null) =>
    encodeMerkleCardInWorker(text, manifest, fetcher, {
      a0BaselineHash: catalog.base,
      encoderOpts: { sha256: registry.merkle.encoderSha256 },
    });
  const result = await encode(hash);
  const bytes = packMerkleCard(result.bytes);
  const base = packMerkleCard((await encode(null)).bytes).length;
  return { bytes, base, qr: qrFor(bytes, "viewer"), details: result.breakdown! };
}

type Result = Awaited<ReturnType<typeof measure>> & { text: string; changed: number; original: number };
function PressurePlot({ text }: { text: string }) {
  const rows = JSON.parse(text).bundle.entry.flatMap(({ resource }: any) => {
    if (resource.resourceType !== "Observation" || !resource.effectiveDateTime) return [];
    const values = ["8480-6", "8462-4"].map(
      (id) =>
        resource.component?.find((c: any) =>
          c.code?.coding?.some((item: any) => item.system === "http://loinc.org" && item.code === id)
        )?.valueQuantity?.value
    );
    return values.every(Number.isFinite) ? [values] : [];
  });
  if (!rows.length) return null;
  const last = rows[rows.length - 1];
  return (
    <div className="bp-plot">
      <b>{rows.length} readings</b> · Last {last[0]}/{last[1]} mmHg
      <svg viewBox="0 0 320 68" role="img" aria-label="Systolic and diastolic values in record order">
        {[0, 1].map((j) => (
          <polyline
            key={j}
            stroke={j ? "#147d75" : "#243e6f"}
            fill="none"
            strokeWidth="1.8"
            points={rows
              .map(
                (r: number[], i: number) =>
                  (i * 318) / Math.max(1, rows.length - 1) + 1 + "," + (65 - (r[j] - 40) * 0.35)
              )
              .join(" ")}
          />
        ))}
      </svg>
    </div>
  );
}

function Output({ result, budget }: { result: Result; budget: number }) {
  const { bytes, qr, details, base, original, text, changed } = result;
  const remaining = budget - bytes.length;
  const delta = bytes.length - original;
  const parts = [
    ["Card and Pack reference", details.headerBytes + bytes.length - details.totalBytes],
    ["Structure and values", details.arithBytes],
    ["Literal text", details.textBytes],
    ["Other values", details.rawBytes],
  ] as const;
  const costs = new Map<string, number>();
  for (const c of details.costs ?? []) costs.set(c.path, (costs.get(c.path) ?? 0) + c.bits);
  return (
    <>
      <div className="size-readout">
        <div>
          <strong>{number(bytes.length)} B</strong> unsigned card
        </div>
        <div>
          <strong>{qr ? "V" + qr.version + "-L" : "Over V40"}</strong> smallest viewer QR
        </div>
      </div>
      <div className="fit-meter">
        <span style={{ width: Math.min(100, (bytes.length / budget) * 100) + "%" }} />
      </div>
      <p aria-live="polite" aria-atomic="true">
        {number(Math.abs(remaining))} bytes {remaining >= 0 ? "left" : "over budget"} out of {number(budget)}.
        {remaining < 0 && " The complete record is still encoded."}
      </p>
      <p>
        {changed ? "Edited " + number(changed) + " coding arrays. " : ""}
        {delta
          ? (delta > 0 ? "+" : "−") + number(Math.abs(delta)) + " bytes from the original."
          : "Same size as the original."}
      </p>
      <PressurePlot text={text} />
      <aside className="record-qr">
        {qr ? (
          <a href={toLinkText(bytes, "../view/#")} aria-label="Open this unsigned card in the reader">
            <QrSvg qr={qr} />
            Open in reader →
          </a>
        ) : (
          <p>This complete card exceeds one QR. Inspect its source below.</p>
        )}
      </aside>
      <details className="record-details" open>
        <summary>Where the bytes went</summary>
        <div className="byte-bar">
          {parts.map(([name, size]) => (
            <span key={name} style={{ width: (size / bytes.length) * 100 + "%" }} />
          ))}
        </div>
        <dl>
          {parts.map(([name, size]) => (
            <div key={name}>
              <dt>{name}</dt>
              <dd>{number(size)} B</dd>
            </div>
          ))}
        </dl>
        <p>
          Base alone takes {number(base)} bytes. The shared Pack {base >= bytes.length ? "saves" : "adds"}{" "}
          {number(Math.abs(base - bytes.length))} bytes, including its digest.
        </p>
        <p>
          Common structure and repeated values can be predicted. The encoder sends exceptions and reuses text
          across the record. These figures divide one compressed stream.
        </p>
        {costs.size > 0 && (
          <details>
            <summary>Largest estimated field costs</summary>
            <ol>
              {Array.from(costs)
                .sort((a, b) => b[1] - a[1])
                .slice(0, 6)
                .map(([path, bits]) => (
                  <li key={path}>
                    <code>{path || "Shared overhead"}</code> · {(bits / 8).toFixed(1)} B
                  </li>
                ))}
            </ol>
            <p>Estimates share context. Only re-encoding measures the effect of a change.</p>
          </details>
        )}
      </details>
      <details className="record-details">
        <summary>View FHIR · {number(JSON.parse(text).bundle.entry.length)} entries</summary>
        <pre tabIndex={0}>{text}</pre>
      </details>
    </>
  );
}

function Explore() {
  const request = new URLSearchParams(location.search);
  const [index, choose] = useState(Math.max(0,examples.findIndex(([type])=>type===request.get("type"))));
  const [type, title, first, description, ...others] = examples[index];
  const [sample, change] = useState<string>(others.find(s => s === request.get("sample")) ?? first);
  const [readings, setReadings] = useState(180);
  const [count, edit] = useState(0);
  const [version, target] = useState(25);
  const [reserve, setReserve] = useState(0);
  const [attempt, retry] = useState(0);
  const [result, show] = useState<Result>();
  const [error, fail] = useState("");
  const budget = capacity(version, "viewer") - reserve;
  const remaining = result ? budget - result.bytes.length : 0;
  const generated = sample === "series";
  useEffect(() => {
    let live = true;
    const timer = setTimeout(async () => {
      try {
        let source: string;
        if (generated) source = pressureSeries(readings);
        else {
          const response = await fetch("../" + sourceUrl(type, sample));
          if (!response.ok) throw Error("Example unavailable");
          source = await response.text();
        }
        const { json, changed } = addCodings(source, count);
        if (!live) return;
        const measurement = await measure(json, type);
        if (!live) return;
        const original = changed ? (await measure(source, type)).bytes.length : measurement.bytes.length;
        if (live) show({ ...measurement, text: json, changed, original });
      } catch (e) {
        if (live) fail(String(e));
      }
    }, 160);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [sample, type, count, attempt, readings]);
  function reset() {
    show(undefined);
    fail("");
  }
  return (
    <>
      <div className="choose-record" role="group" aria-label="Example card type">
        {examples.map(([id, label, initial], i) => (
          <button
            key={id}
            aria-pressed={index === i}
            onClick={() => {
              if (i === index) return;
              reset();
              choose(i);
              change(initial);
              edit(0);
            }}
          >
            {label}
          </button>
        ))}
      </div>
      <div className="record-workspace">
        <div className="record-input">
          <h2>{title}</h2>
          <div className="mobile-fit">
            {result && !error ? (
              <a href="#measurement">
                <strong>{number(result.bytes.length)} B</strong>
                <span>{result.qr ? `V${result.qr.version}-L` : "Over V40"}</span>
                <span className={remaining < 0 ? "over" : ""}>
                  {number(Math.abs(remaining))} B {remaining < 0 ? "over" : "left"} ↓
                </span>
              </a>
            ) : error ? "Measurement unavailable" : "Measuring…"}
          </div>
          <label>
            Example
            <select
              value={sample}
              onChange={(e) => {
                reset();
                change(e.target.value);
              }}
            >
              <option value={first}>{description}</option>
              {type === "bp-smbp" && <option value="series">Build a series · twice daily</option>}
              {others.map((name) => (
                <option key={name} value={name}>
                  {name.replaceAll("-", " ")}
                </option>
              ))}
            </select>
          </label>
          {generated && (
            <label htmlFor="readings">
              Generated readings <output htmlFor="readings">{readings}</output>
              <input
                id="readings"
                type="range"
                min={1}
                max={730}
                value={readings}
                onChange={(e) => {
                  reset();
                  setReadings(+e.target.value);
                }}
              />
              New example with two readings per day and no device or averages.
            </label>
          )}
          <label htmlFor="extras">
            Extra codings per existing list <output htmlFor="extras">{count}</output>
            <input
              id="extras"
              type="range"
              min={0}
              max={10}
              value={count}
              onChange={(e) => {
                reset();
                edit(+e.target.value);
              }}
            />
          </label>
          <div className="record-options">
            <label>
              QR target
              <select value={version} onChange={(e) => target(+e.target.value)}>
                {[15, 20, 25, 30, 35, 40].map((v) => (
                  <option key={v} value={v}>
                    V{v}-L
                  </option>
                ))}
              </select>
            </label>
            <label>
              Reserve
              <select value={reserve} onChange={(e) => setReserve(+e.target.value)}>
                <option value={0}>None</option>
                <option value={40}>40 B · listed</option>
                <option value={130}>130 B · signature</option>
              </select>
            </label>
          </div>
          <p>
            Reservations change the target only. The QR stays unsigned. Added codes are synthetic and carry no
            clinical meaning.
          </p>
        </div>
        <div className="record-output" id="measurement">
          {error ? (
            <p role="alert">
              {error}{" "}
              <button
                onClick={() => {
                  reset();
                  retry(attempt + 1);
                }}
              >
                Retry
              </button>
            </p>
          ) : result ? (
            <Output result={result} budget={budget} />
          ) : (
            <p role="status">Loading the example and measuring both encodings locally…</p>
          )}
        </div>
      </div>
    </>
  );
}
createRoot(document.getElementById("explorer")!).render(<Explore />);
