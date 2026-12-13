import { useEffect, useState } from "react";
import type { ClinicalReport } from "../../../src/clinical.ts";

let source: Promise<Blob> | undefined;
// Cache the complete worker in this tab for offline checks and clean restarts.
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

export function ClinicalChecks({ bundle }: { bundle: unknown }) {
  const [report, setReport] = useState<ClinicalReport>();
  const [error, setError] = useState("");
  const [visible, show] = useState(false);
  useEffect(() => {
    if (!visible) return;
    let current = true;
    let worker: Worker | undefined;
    let url: string | undefined;
    function close() {
      current = false;
      clearTimeout(timer);
      worker?.terminate();
      if (url) URL.revokeObjectURL(url);
    }
    function fail() {
      if (current) setError("Checks unavailable. No conformance result. Close and reopen to retry.");
      close();
    }
    const timer = setTimeout(fail, 60000);
    setReport(undefined);
    setError("");
    preloadChecks()
      .then((blob) => {
        if (!current) return;
        url = URL.createObjectURL(blob);
        worker = new Worker(url);
        worker.onerror = worker.onmessageerror = fail;
        worker.onmessage = ({ data }) => {
          if (current) setReport(data);
          close();
        };
        worker.postMessage({ bundle });
      })
      .catch(fail);
    return close;
  }, [bundle, visible]);
  return (
    <details onToggle={(e) => show(e.currentTarget.open)} className="clinical-checks">
      <summary aria-label="Profiles: check clinical requirements locally">Profiles</summary>
      <p>
        These checks cover the lab’s R4 card requirements. They assume valid FHIR. They cannot verify the
        issuer or the accuracy of the information.
      </p>
      <div role="status">
        {error || (!report && visible && "Checking this Bundle against the installed definitions…")}
      </div>
      {report && report.kind !== "link" && (
        <>
          <ul>
            {report.checks.map(({ id, version, declared, failed, assessment }) => (
              <li key={id}>
                <b>{id}</b> v{version} ·{" "}
                {assessment?.match === "strict"
                  ? "strict and open match"
                  : assessment?.match === "open"
                    ? "open match only"
                    : assessment
                      ? "no match"
                      : "check unavailable"}
                {declared.length > 0 && <> · declared {declared.join(", ")}</>}
                {failed.length > 0 && <strong> · failed declaration ({failed.join(", ")})</strong>}
                {assessment && (failed.length > 0 || assessment.match === "open") && (
                  <div>{[...assessment.coreIssues, ...assessment.strictIssues].join(" · ")}</div>
                )}
              </li>
            ))}
          </ul>
          {report.unchecked.length > 0 && (
            <p>Other profile declarations were not checked here. {report.unchecked.join(", ")}</p>
          )}
        </>
      )}
    </details>
  );
}
