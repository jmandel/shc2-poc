/**
 * web/components/fhir-inspect/FactViews.tsx — Renderers for the inspector view models:
 * FactValue, fact grids, sections/tables, reference pills and narrative text.
 * Pure presentation; all data shaping lives in web/core/viewer/fhir-inspect/.
 */
import { createContext, useContext, useMemo, type ReactNode } from "react";
import type { Fact, FactValue, RefVM, SectionVM, Tone } from "../../core/viewer/fhir-inspect/index.ts";

/** Navigation hook-up provided by the Inspector (no-op outside it, e.g. in other cards). */
export interface InspectorNav {
  navigate(key: string): void;
}
export const NavContext = createContext<InspectorNav>({ navigate: () => {} });

export function toneClass(tone?: Tone): string {
  switch (tone) {
    case "ok":
      return "pill pill-ok";
    case "warn":
      return "pill pill-warn";
    case "alert":
      return "pill pill-alert";
    case "brand":
      return "pill pill-brand";
    case "muted":
      return "pill pill-muted";
    default:
      return "pill";
  }
}

export function RefPill({ refVM }: { refVM: RefVM }) {
  const nav = useContext(NavContext);
  const label = refVM.targetTitle || refVM.display || refVM.reference || "(reference)";
  const extraTitle = refVM.extra?.map((f) => `${f.label}: ${plainText(f.value)}`).join("\n") ?? "";
  if (refVM.targetKey) {
    const key = refVM.targetKey;
    return (
      <button
        type="button"
        className="fi-ref"
        title={[`Go to ${refVM.reference}`, extraTitle].filter(Boolean).join("\n")}
        onClick={() => nav.navigate(key)}
      >
        {refVM.targetType && <span className="fi-ref-type">{refVM.targetType}</span>}
        <span className="fi-ref-label">{label}</span>
      </button>
    );
  }
  return (
    <span
      className="fi-ref is-unresolved"
      title={[refVM.reference ? `${refVM.reference} — not in this bundle` : "Display-only reference", extraTitle]
        .filter(Boolean)
        .join("\n")}
    >
      {refVM.targetType && <span className="fi-ref-type">{refVM.targetType}</span>}
      <span className="fi-ref-label">{label}</span>
    </span>
  );
}

function plainText(v: FactValue): string {
  switch (v.kind) {
    case "ref":
      return v.ref.targetTitle || v.ref.display || v.ref.reference;
    case "list":
      return v.items.map(plainText).join(", ");
    case "struct":
      return v.text ?? v.facts.map((f) => `${f.label}: ${plainText(f.value)}`).join("; ");
    default:
      return v.text;
  }
}

const INLINE_KINDS = new Set(["text", "date", "number", "boolean", "code", "quantity", "pill", "ref", "link"]);

export function FactValueView({ v }: { v: FactValue }): ReactNode {
  switch (v.kind) {
    case "text":
      return v.mono ? <code className="fi-mono">{v.text}</code> : <span>{v.text}</span>;
    case "multiline":
      return <div className="fi-multiline">{v.text}</div>;
    case "date":
      return (
        <time dateTime={v.iso.includes("/") ? undefined : v.iso} title={v.iso}>
          {v.text}
        </time>
      );
    case "number":
    case "boolean":
      return <span className="fi-num">{v.text}</span>;
    case "quantity":
      return (
        <span className="fi-num" title={[v.system, v.code].filter(Boolean).join(" ") || undefined}>
          {v.text}
        </span>
      );
    case "code": {
      const coded = v.codings.filter((c) => c.code);
      // Widely used terminologies get visible chips; local/IG code systems stay one hover away
      // (unless the codes are the only label available).
      const inline = v.text ? coded.filter((c) => c.wellKnown) : coded;
      const tucked = v.text ? coded.filter((c) => !c.wellKnown) : [];
      const describe = (c: (typeof coded)[number]) =>
        [`${c.system || "(no system)"} | ${c.code}`, c.display, c.version ? `version ${c.version}` : "", c.userSelected ? "user selected" : ""]
          .filter(Boolean)
          .join(" · ");
      return (
        <span className="fi-code">
          {v.text && <span className="fi-code-text">{v.text}</span>}
          {inline.map((c, i) => (
            <span key={i} className="fi-coding" title={describe(c)}>
              {c.systemLabel ? `${c.systemLabel} ` : ""}
              {c.code}
            </span>
          ))}
          {tucked.length > 0 && (
            <span
              className="fi-coding fi-coding-more"
              tabIndex={0}
              title={tucked.map(describe).join("\n")}
              aria-label={`Codes: ${tucked.map(describe).join("; ")}`}
            >
              {tucked.length === 1 ? "code" : `${tucked.length} codes`}
            </span>
          )}
        </span>
      );
    }
    case "pill":
      return <span className={toneClass(v.tone)}>{v.text}</span>;
    case "ref":
      return <RefPill refVM={v.ref} />;
    case "link":
      return (
        <a href={v.href} target="_blank" rel="noopener noreferrer">
          {v.text}
        </a>
      );
    case "binary":
      return (
        <span className="fi-binary" title="Binary payload — full value in the FHIR JSON view">
          {v.text}
        </span>
      );
    case "list": {
      const inline = v.items.every((x) => INLINE_KINDS.has(x.kind));
      if (inline) {
        return (
          <span className="fi-inline-list">
            {v.items.map((x, i) => (
              <span key={i} className="fi-inline-item">
                <FactValueView v={x} />
              </span>
            ))}
          </span>
        );
      }
      return (
        <ol className="fi-list">
          {v.items.map((x, i) => (
            <li key={i}>
              <FactValueView v={x} />
            </li>
          ))}
        </ol>
      );
    }
    case "struct":
      if (v.text) {
        return (
          <details className="fi-struct">
            <summary>{v.text}</summary>
            <FactGrid facts={v.facts} nested />
          </details>
        );
      }
      return <FactGrid facts={v.facts} nested />;
  }
}

export function FactGrid({ facts, nested = false }: { facts: Fact[]; nested?: boolean }) {
  if (facts.length === 0) return null;
  return (
    <dl className={nested ? "fi-facts fi-facts-nested" : "fi-facts"}>
      {facts.map((f, i) => (
        <div
          key={i}
          className={`fi-fact${f.modifier ? " is-modifier" : ""}${f.tone ? ` tone-${f.tone}` : ""}`}
          title={f.url || undefined}
        >
          <dt>
            {f.label}
            {f.url && <span className="fi-ext-mark">ext</span>}
          </dt>
          <dd>
            <FactValueView v={f.value} />
          </dd>
        </div>
      ))}
    </dl>
  );
}

export function TableView({ columns, rows }: { columns: string[]; rows: FactValue[][] }) {
  return (
    <div className="tablewrap stacks fi-table">
      <table>
        <thead>
          <tr>
            {columns.map((c, i) => (
              <th key={i} scope="col">
                {c}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((row, r) => (
            <tr key={r}>
              {row.map((cell, c) => {
                const empty = cell.kind === "text" && (cell.text === "" || cell.text === "—");
                return (
                  <td key={c} data-label={columns[c]} className={empty ? "is-empty" : undefined}>
                    {cell.kind === "text" && cell.text === "" ? <span className="fi-muted">—</span> : <FactValueView v={cell} />}
                  </td>
                );
              })}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export function SectionView({ s, level = 0 }: { s: SectionVM; level?: number }) {
  return (
    <section className={`fi-sec${s.tone ? ` tone-${s.tone}` : ""}${level ? " fi-sec-nested" : ""}`}>
      <h5 className="fi-sec-title">
        {s.tone && s.tone !== "neutral" && <span className={`fi-dot tone-${s.tone}`} aria-hidden="true" />}
        {s.title}
      </h5>
      {s.refs && s.refs.length > 0 && (
        <div className="fi-refs">
          {s.refs.map((r, i) => (
            <RefPill key={i} refVM={r} />
          ))}
        </div>
      )}
      {s.text && <div className="fi-multiline">{s.text}</div>}
      {s.narrative && <NarrativeView xhtml={s.narrative.xhtml} status={s.narrative.status} />}
      {s.facts && <FactGrid facts={s.facts} />}
      {s.table && <TableView columns={s.table.columns} rows={s.table.rows} />}
      {s.children?.map((c, i) => (
        <SectionView key={i} s={c} level={level + 1} />
      ))}
    </section>
  );
}

const BLOCK_TAGS = new Set(["P", "DIV", "BR", "LI", "TR", "H1", "H2", "H3", "H4", "H5", "H6", "TABLE", "UL", "OL"]);

/** Text of an XHTML narrative via DOMParser (never innerHTML); raw markup when unavailable (SSR). */
export function narrativeText(xhtml: string): string | null {
  if (typeof DOMParser === "undefined") return null;
  try {
    const doc = new DOMParser().parseFromString(xhtml, "text/html");
    const out: string[] = [];
    const walk = (n: Node) => {
      if (n.nodeType === 3) out.push(n.textContent ?? "");
      else if (n.nodeType === 1) {
        const el = n as Element;
        if (el.tagName === "SCRIPT" || el.tagName === "STYLE") return;
        const block = BLOCK_TAGS.has(el.tagName);
        if (block) out.push("\n");
        if (el.tagName === "TD" || el.tagName === "TH") out.push(" · ");
        el.childNodes.forEach(walk);
        if (block) out.push("\n");
      }
    };
    walk(doc.body);
    return out.join("").replace(/[ \t]+\n/g, "\n").replace(/\n{3,}/g, "\n\n").trim();
  } catch {
    return null;
  }
}

export function NarrativeView({ xhtml, status }: { xhtml: string; status: string }) {
  const text = useMemo(() => narrativeText(xhtml), [xhtml]);
  return (
    <details className="fi-narrative">
      <summary>
        Narrative{status ? ` (${status})` : ""}
      </summary>
      {text != null ? <div className="fi-multiline">{text}</div> : <pre className="fi-raw">{xhtml}</pre>}
      <details className="fi-narrative-raw">
        <summary>XHTML source</summary>
        <pre className="fi-raw">{xhtml}</pre>
      </details>
    </details>
  );
}
