import { useEffect, useState } from "react";
import type { ClinicalCheck, ClinicalReport } from "../../../src/clinical.ts";
import type { BundleIndex } from "../../../src/recognition.ts";

let source: Promise<Blob> | undefined;
// Keep the definitions in memory for offline presentations and new workers.
export function preloadChecks() {
  return (source ??= fetch("/clinical/checks.js")
    .then(async (response) => {
      if (!response.ok) throw Error("Cannot load local clinical definitions");
      return new Blob([await response.arrayBuffer()], { type: "text/javascript" });
    })
    .catch((e) => {
      source = undefined;
      throw e;
    }));
}

type State = { report?: ClinicalReport; error: string; loading: boolean };
type Result = { bundle: unknown; all: boolean; state: State };

// The selected plugin is deliberately absent from the job identity. A reader
// switching between a clinical view and the inspector is looking at one Bundle.
export function useClinicalChecks(bundle: unknown, all = false, index?: BundleIndex): State {
  const [result, setResult] = useState<Result>();
  useEffect(() => {
    if (bundle == null) return;
    let current = true;
    let worker: Worker | undefined;
    let url: string | undefined;
    function close() {
      if (!current) return;
      current = false;
      clearTimeout(timer);
      worker?.terminate();
      if (url) URL.revokeObjectURL(url);
    }
    function finish(state: State) {
      if (!current) return;
      setResult({ bundle, all, state });
      close();
    }
    function fail() {
      finish({
        error: "The local checks could not finish. No conformance result is available.",
        loading: false,
      });
    }
    const timer = setTimeout(fail, 60000);
    preloadChecks()
      .then((blob) => {
        if (!current) return;
        url = URL.createObjectURL(blob);
        worker = new Worker(url);
        worker.onerror = worker.onmessageerror = fail;
        worker.onmessage = ({ data }) => {
          if (data?.kind !== "link" && !(Array.isArray(data?.checks) && Array.isArray(data?.unchecked))) {
            fail();
            return;
          }
          finish({ report: data, error: "", loading: false });
        };
        worker.postMessage({ bundle, all, index });
      })
      .catch(fail);
    return close;
  }, [bundle, all, index]);

  // Never paint the previous document's results, even on the render before cleanup.
  return result && result.bundle === bundle && result.all === all
    ? result.state
    : { error: "", loading: bundle != null };
}

type Report = Exclude<ClinicalReport, { kind: "link" }>;

function status(check: ClinicalCheck) {
  if (!check.assessment) return "Unavailable";
  if (check.assessment.match === "strict") return "Strict";
  if (check.assessment.match === "open") return "Open only";
  return check.evidence.length ? "Partial" : "No match";
}

function ProfileResult({ check }: { check: ClinicalCheck }) {
  const { id, version, title, evidence, assessment, declared, failed } = check;
  return (
    <li>
      <div className="cc-result-title">
        <a href={"../profiles/#" + id}>{title}</a>
        <strong data-match={assessment?.match ?? "unknown"}>{status(check)}</strong>
      </div>
      <p className="cc-reference">
        {id} v{version} ·{" "}
        {assessment?.match === "strict"
          ? "strict and open match"
          : assessment?.match === "open"
            ? "open match only"
            : assessment
              ? "core requirements not met"
              : "check unavailable"}
      </p>
      {!!declared.length && <p>Declared {declared.join(", ")}</p>}
      {!!failed.length && <p className="cc-warning">Failed declaration ({failed.join(", ")})</p>}
      {!!evidence.length && (
        <p>
          <b>Recognized from</b> {evidence.join(" · ")}
        </p>
      )}
      {!!assessment?.coreIssues.length && (
        <p>
          <b>Unmet core requirements</b> {assessment.coreIssues.join(" · ")}
        </p>
      )}
      {!!assessment?.strictIssues.length && (
        <p>
          <b>Outside strict limits</b> {assessment.strictIssues.join(" · ")}
        </p>
      )}
    </li>
  );
}

function Results({ state, primaryId }: { state: State; primaryId?: string }) {
  const { loading, report, error } = state;
  if (loading) return <p role="status">Checking this Bundle on this device…</p>;
  if (error)
    return (
      <p role="status" className="cc-warning">
        {error}
      </p>
    );
  if (!report || report.kind === "link") return null;
  return (
    <div className="cc-results">
      {!report.checks.length && <p>No supported card type was recognized in this Bundle.</p>}
      {!!report.checks.length && (
        <ul>
          {[...report.checks]
            .sort((a, b) => Number(b.id === primaryId) - Number(a.id === primaryId))
            .map((check) => (
              <ProfileResult key={check.id} check={check} />
            ))}
        </ul>
      )}
      {!!report.unchecked.length && (
        <details className="cc-unchecked">
          <summary>Other declarations left unchecked ({report.unchecked.length})</summary>
          {report.unchecked.map((url) => (
            <code key={url}>{url}</code>
          ))}
        </details>
      )}
      <p>
        Open and strict both require the core. Strict adds limits on extra data. These checks assume valid
        FHIR R4 and do not establish issuer trust or clinical accuracy.
      </p>
    </div>
  );
}

function summary(report: Report, primaryId?: string) {
  const { checks } = report;
  if (checks.some((c) => c.failed.length)) return "Failed declaration";
  if (checks.some((c) => !c.assessment)) return "Check unavailable";
  const main = checks.find((c) => c.id === primaryId) ?? checks[0];
  if (!main) return "Unchecked declaration";
  const additional = checks.length > 1 ? " +" + (checks.length - 1) : "";
  return status(main) + additional;
}

// The trigger sits beside the record type. The panel spans the width below the patient and actions.
export function useProfileDisclosure(bundle: unknown, state: State, primaryId?: string) {
  const [expanded, setExpanded] = useState<unknown>();
  const open = expanded === bundle;
  const { loading, report, error } = state;
  if (report?.kind === "link" || (!loading && !error && !report?.checks.length && !report?.unchecked.length))
    return {};
  const label = loading ? "Checking…" : error || !report ? "Unavailable" : summary(report, primaryId);
  const warning = !!error || report?.checks.some((c) => c.failed.length || !c.assessment);
  return {
    trigger: (
      <button
        className="clinical-checks"
        type="button"
        data-warning={warning || undefined}
        aria-expanded={open}
        aria-controls={open ? "profile-results" : undefined}
        onClick={() => setExpanded(open ? undefined : bundle)}
      >
        <span aria-live="polite">Profile · {label}</span>
      </button>
    ),
    panel: open && (
      <div id="profile-results" role="region" aria-label="Local profile checks">
        <Results state={state} primaryId={primaryId} />
      </div>
    ),
  };
}

function FullReport({ bundle }: { bundle: unknown }) {
  const state = useClinicalChecks(bundle, true);
  return <Results state={state} />;
}

export function AllChecks({ bundle }: { bundle: unknown }) {
  const [run, setRun] = useState<{ bundle: unknown; id: number }>();
  if (bundle == null) return null;
  return (
    <div className="cc-all">
      <button type="button" className="small" onClick={() => setRun({ bundle, id: (run?.id ?? 0) + 1 })}>
        Run all profile checks
      </button>
      <span>Compare this Bundle with every installed card type.</span>
      {run?.bundle === bundle && <FullReport key={run.id} bundle={bundle} />}
    </div>
  );
}
