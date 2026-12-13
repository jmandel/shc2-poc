import { useState, useRef } from "react";
import { createRoot } from "react-dom/client";
import { SiteLayout } from "../../components/SiteLayout.tsx";
import type { Assessment, Shape, profiles } from "../../../src/card-shape.ts";
import { toLinkText, qrVersionForBytes } from "../../../src/transport.ts";
import { packMerkleCard } from "../../../src/card.ts";
import { catalog } from "../../../src/pack-catalog.ts";
import registry from "../../../registry.json";
import { MerkleObjectFetcher } from "../../../src/merkle-store.ts";
import { encodeMerkleCardInWorker } from "../../../src/merkle-worker.ts";
import core from "../../../tools/cards/example/core.json";
import { original, records, sampleText } from "../../../tools/cards/example/records.ts";
const pretty = (obj: unknown) => JSON.stringify(obj, null, 2);
const samples = records.map(([, title, bundle]) => [title, sampleText(bundle)] as const);
type Answer = { evidence: string[]; shape: Shape; pair: ReturnType<typeof profiles>; assessment: Assessment; bytes?: Uint8Array };
const store = new MerkleObjectFetcher({ mirrors: [new URL("../packs", location.href).href] });
function Author() {
  const [definition, define] = useState(pretty(core));
  const [input, edit] = useState(sampleText(original));
  const [result, set] = useState<Answer>();
  const [error, fail] = useState("");
  const [busy, wait] = useState(false);
  const request = useRef(0);
  const worker = useRef<Worker | undefined>(undefined);
  function clear() {
    request.current++;
    worker.current?.terminate();
    set(undefined);
    fail("");
    wait(false);
  }
  function run(draft: boolean) {
    clear();
    const id = request.current;
    const job = (worker.current = new Worker(new URL("./validate.js", import.meta.url), { type: "module" }));
    wait(true);
    function stop(message: string) {
      job.terminate();
      if (request.current === id) {
        wait(false);
        fail(message);
      }
    }
    const timeout = setTimeout(() => stop("Timed out. Simplify the rule or use a smaller example."), 30000);
    job.onerror = () => {
      clearTimeout(timeout);
      stop("Could not run the FHIRPath checks.");
    };
    job.onmessage = async ({ data }) => {
      clearTimeout(timeout);
      job.terminate();
      if (request.current !== id) return;
      if (data.error) return stop(data.error);
      if (draft) define(pretty(data.shape));
      try {
        if (data.assessment.match !== "neither") {
          const encoded = await encodeMerkleCardInWorker('{"bundle":' + input + "}", null, store, {
            a0BaselineHash: catalog.base,
            encoderOpts: { sha256: registry.merkle.encoderSha256 },
          });
          data.bytes = packMerkleCard(encoded.bytes);
        }
        if (request.current === id) {
          set(data);
          wait(false);
        }
      } catch (e) {
        stop(String(e));
      }
    };
    job.postMessage({ definition, input, draft });
  }
  return (
    <SiteLayout current="build" root="../" mainClass="author" app>
      <p className="eyebrow">Author workshop · FHIR R4</p>
      <h1>Define a vaccination card</h1>
      <p className="lede">
        Start with one patient and a dated record of each dose. A vaccine may have several codes. Test what
        the reader needs before asking anyone to install a new Pack.
      </p>
      <p>
        Use fictional data and rules you trust. Work locally with a bare Bundle. These checks assume the input
        is already valid FHIR.
      </p>
      <h2>1. Draft once, then test other records</h2>
      <p>
        Each rule has a stable key, a human message and a FHIRPath expression. Draft from the four doses.
        Review the proposed recognition rule and closure. Switch examples and
        choose “Test definition” to keep the same rules. Try a local code, a missing date and a longer
        history.
      </p>
      <div className="inputs">
        <label>
          Core requirements and reviewed closure
          <textarea
            spellCheck={false}
            value={definition}
            onChange={(e) => {
              clear();
              define(e.target.value);
            }}
          />
        </label>
        <label>
          Test Bundle
          <textarea
            spellCheck={false}
            value={input}
            onChange={(e) => {
              clear();
              edit(e.target.value);
            }}
          />
        </label>
      </div>
      <div className="tools">
        {samples.map(([name, json]) => (
          <button
            key={name}
            aria-pressed={input === json}
            onClick={() => {
              clear();
              edit(json);
            }}
          >
            {name}
          </button>
        ))}
      </div>
      <div className="tools">
        <button className="primary" disabled={busy} onClick={() => run(true)}>
          Draft closure
        </button>
        <button disabled={busy} onClick={() => run(false)}>
          Test definition
        </button>
        <button
          onClick={() => {
            clear();
            define(pretty(core));
            edit(sampleText(original));
          }}
        >
          Reset workshop
        </button>
      </div>
      {busy && <p role="status">Checking the shape and measuring Base…</p>}
      {error && <p role="alert">{error}</p>}
      {result && (
        <div className="verdict" role="status">
          <b>
            {result.assessment.match === "strict"
              ? "Strict and open match"
              : result.assessment.match === "open"
                ? "Open match only"
                : "Neither mode matches"}
          </b>
          <p>
            {result.evidence.length
              ? "Recognized from " + result.evidence.join(" · ")
              : result.shape.recognize?.length
                ? "No content signal matched. Review recognition if this Bundle meets the core."
                : "No recognition rule. Readers check this definition in full."}
            {" "}<a href="../build/recognition/">How recognition works</a>
          </p>
          {result.bytes ? (
            <>
              {" "}
              · Base · {result.bytes.length} bytes unsigned ·{" "}
              {qrVersionForBytes(result.bytes.length)
                ? "V" + qrVersionForBytes(result.bytes.length) + "-L"
                : "larger than one QR"}
              <p>
                <a href={toLinkText(result.bytes, "../view/#")}>Inspect the encoded Bundle</a>
              </p>
            </>
          ) : (
            <p>Stop specialty issuance. Generic FHIR remains a separate choice.</p>
          )}
          {[...result.assessment.coreIssues, ...result.assessment.strictIssues].map((x) => (
            <p key={x}>{x}</p>
          ))}
        </div>
      )}
      <h2>2. Review the published artifacts</h2>
      <p>
        The open profile defines the minimum. The strict profile inherits those requirements and adds limits.
        Review both before sharing. The draft only closes direct fields and selected lists. Add nested limits
        explicitly in <code>closure.rules</code>.
      </p>
      {result &&
        Object.entries({ shape: result.shape, ...result.pair }).map(([name, obj]) => (
          <details key={name}>
            <summary>{name}.json</summary>
            <a
              download={name + ".json"}
              href={"data:application/json;charset=utf-8," + encodeURIComponent(pretty(obj))}
            >
              Download {name}
            </a>
            <pre tabIndex={0}>{pretty(obj)}</pre>
          </details>
        ))}
      <h2>3. Decide whether to propose a Pack</h2>
      <p>
        For the supplied four doses, Base took 185 bytes. The society’s trial Pack took 244. It also lost on
        the longer history. Publish the clinical shape with Base.{" "}
        <a href="../build/vaccination/">Repeat the publication and offline installation exercise</a>.
      </p>
    </SiteLayout>
  );
}
createRoot(document.getElementById("root")!).render(<Author />);
