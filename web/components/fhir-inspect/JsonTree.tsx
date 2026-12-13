/**
 * web/components/fhir-inspect/JsonTree.tsx — Reusable inline FHIR JSON viewer + copy buttons.
 *
 *   <ResourceJsonTree value={resource} />   collapsible, syntax-coloured, lazily rendered
 *   <CopyJsonButton value={resource} />     one-click copy of the exact resource JSON
 *
 * Pure React elements (no innerHTML). Children of a node are only rendered once expanded, so
 * very large resources (waveforms, 10k-element arrays) cost nothing until opened.
 */
import type { Lex } from "../../../tools/rigidity/json-lex.ts";
import { writeLex } from "../../../src/bundle-json.ts";
import { useEffect, useRef, useState } from "react";

/** Copy text to the clipboard (async Clipboard API, falling back to a hidden textarea). */
export async function copyText(text: string): Promise<boolean> {
  try {
    if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    /* fall through to the legacy path */
  }
  if (typeof document === "undefined") return false;
  const ta = document.createElement("textarea");
  ta.value = text;
  ta.setAttribute("readonly", "");
  ta.style.position = "fixed";
  ta.style.opacity = "0";
  document.body.appendChild(ta);
  ta.select();
  let ok = false;
  try {
    ok = document.execCommand("copy");
  } catch {
    ok = false;
  }
  ta.remove();
  return ok;
}

export function CopyButton({
  text,
  label,
  copiedLabel = "Copied ✓",
  className = "small fi-btn",
  ariaLabel,
}: {
  /** Text to copy, or a thunk (so large JSON is only stringified on click). */
  text: string | (() => string);
  label: string;
  copiedLabel?: string;
  className?: string;
  ariaLabel?: string;
}) {
  const [state, setState] = useState<"idle" | "ok" | "fail">("idle");
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(
    () => () => {
      if (timer.current) clearTimeout(timer.current);
    },
    [],
  );
  const onClick = async () => {
    const ok = await copyText(typeof text === "function" ? text() : text);
    setState(ok ? "ok" : "fail");
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => setState("idle"), 1800);
  };
  return (
    <button
      type="button"
      className={className}
      onClick={onClick}
      aria-label={ariaLabel ?? label}
      data-state={state}
    >
      <span aria-live="polite">{state === "ok" ? copiedLabel : state === "fail" ? "Copy failed" : label}</span>
    </button>
  );
}

export function CopyJsonButton({
  value,
  label = "Copy JSON",
  source,
}: {
  value: unknown;
  label?: string;
  source?: () => Lex | undefined;
}) {
  return (
    <CopyButton
      text={() => {
        const lex = source?.();
        return lex ? writeLex(lex, "") : JSON.stringify(value, null, 2);
      }}
      label={label}
      ariaLabel={`${label} to clipboard`}
    />
  );
}

/* ------------------------------------------------------------------------------------------ */

const LONG_STRING = 240;

function JsonString({ s }: { s: string }) {
  const [full, setFull] = useState(false);
  if (s.length <= LONG_STRING || full) return <span className="jt-str">{JSON.stringify(s)}</span>;
  return (
    <>
      <span className="jt-str">{JSON.stringify(s.slice(0, LONG_STRING)).slice(0, -1)}…"</span>{" "}
      <button type="button" className="jt-more" onClick={() => setFull(true)}>
        show all {s.length.toLocaleString("en-US")} chars
      </button>
    </>
  );
}

function JsonPrimitive({ v }: { v: unknown }) {
  if (typeof v === "string") return <JsonString s={v} />;
  if (typeof v === "number") return <span className="jt-num">{String(v)}</span>;
  if (typeof v === "boolean") return <span className="jt-bool">{String(v)}</span>;
  return <span className="jt-null">null</span>;
}

function JsonNode({
  name,
  lex,
  value,
  depth,
  openDepth,
  last,
}: {
  name: string | null;
  lex?: Lex;
  value: unknown;
  depth: number;
  openDepth: number;
  last: boolean;
}) {
  const isArr = Array.isArray(value);
  const isObj = value != null && typeof value === "object";
  const [open, setOpen] = useState(depth < openDepth);
  const comma = last ? "" : ",";
  const keyEl =
    name != null ? (
      <>
        <span className="jt-key">{JSON.stringify(name)}</span>
        <span className="jt-punc">: </span>
      </>
    ) : null;
  if (!isObj) {
    return (
      <div className="jt-line">
        {keyEl}
        {lex?.k === "num" ? <span className="jt-num">{lex.raw}</span> : <JsonPrimitive v={value} />}
        <span className="jt-punc">{comma}</span>
      </div>
    );
  }
  const entries: [string, unknown][] = isArr
    ? (value as unknown[]).map((v, i) => [String(i), v])
    : Object.entries(value as Record<string, unknown>);
  const [o, c] = isArr ? ["[", "]"] : ["{", "}"];
  if (entries.length === 0) {
    return (
      <div className="jt-line">
        {keyEl}
        <span className="jt-punc">{o + c + comma}</span>
      </div>
    );
  }
  return (
    <div className="jt-node">
      <div className="jt-line">
        <button
          type="button"
          className="jt-toggle"
          aria-expanded={open}
          aria-label={`${open ? "Collapse" : "Expand"} ${name ?? "root"}`}
          onClick={() => setOpen(!open)}
        >
          {open ? "▾" : "▸"}
        </button>
        {keyEl}
        <span className="jt-punc">{o}</span>
        {!open && (
          <>
            <button type="button" className="jt-summary" onClick={() => setOpen(true)}>
              {isArr
                ? `${entries.length} item${entries.length === 1 ? "" : "s"}`
                : `${entries.length} key${entries.length === 1 ? "" : "s"}`}
            </button>
            <span className="jt-punc">{c + comma}</span>
          </>
        )}
      </div>
      {open && (
        <>
          <div className="jt-children">
            {entries.map(([k, v], i) => (
              <JsonNode
                key={k}
                name={isArr ? null : k}
                value={v}
                lex={lex?.k === "arr" ? lex.v[i] : lex?.k === "obj" ? lex.v.get(k) : undefined}
                depth={depth + 1}
                openDepth={openDepth}
                last={i === entries.length - 1}
              />
            ))}
          </div>
          <div className="jt-line">
            <span className="jt-punc">{c + comma}</span>
          </div>
        </>
      )}
    </div>
  );
}

/** Collapsible, syntax-coloured JSON tree with expand/collapse-all and copy. */
export function ResourceJsonTree({
  value,
  lex,
  label = "FHIR JSON",
  initialDepth = 2,
}: {
  value: unknown;
  label?: string;
  initialDepth?: number;
  lex?: Lex;
}) {
  const [depth, setDepth] = useState(initialDepth);
  const [gen, setGen] = useState(0);
  const relayout = (d: number) => {
    setDepth(d);
    setGen((g) => g + 1);
  };
  return (
    <div className="fi-json" role="region" aria-label={label}>
      <div className="fi-json-bar">
        <span className="fi-json-label">{label}</span>
        <button type="button" className="small fi-btn" onClick={() => relayout(Number.POSITIVE_INFINITY)}>
          Expand all
        </button>
        <button type="button" className="small fi-btn" onClick={() => relayout(1)}>
          Collapse
        </button>
        <CopyJsonButton value={value} source={() => lex} />
      </div>
      <div className="jt" key={gen}>
        <JsonNode name={null} lex={lex} value={value} depth={0} openDepth={depth} last />
      </div>
    </div>
  );
}
