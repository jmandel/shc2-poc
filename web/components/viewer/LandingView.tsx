import { OfflineReader } from "./OfflineReader.tsx";
import { useRef, useState } from "react";
import { SCHEME } from "../../../src/transport.ts";
import { CLINICAL_CODEC_GROUPS } from "../../site/shared/codec-groups.ts";
import {
  DEMO_CARDS,
  EXTENSIONS,
  GENERIC_CARDS,
  SAMPLE_CARDS,
  SAMPLE_LIST,
  type DemoCardKind,
} from "../../core/viewer/load.ts";
import { ALL_DOMAIN_CODECS } from "../../core/viewer/state.ts";
import { fileBytesToOpenPayload } from "./ViewerApp.tsx";

const count = new Intl.NumberFormat("en-US");

function demoKindClass(kind: DemoCardKind, isLinkForm = false): string {
  if (kind === "signed") return isLinkForm ? "demo-kind-signed" : "demo-kind-signed-es384";
  if (kind === "hash-listed") return "demo-kind-hash-listed";
  if (kind === "hash-listed-link") return "demo-kind-hash-listed-link";
  return "demo-kind-linked";
}

function sampleAuthShort(authMode?: string): string {
  return authMode === "es384" ? " · ES384" : authMode === "hash-listed" ? " · ML-DSA-65" : "";
}

export function OpenRecordForm({
  onOpenText,
  compact = false,
}: {
  onOpenText: (text: string) => void;
  compact?: boolean;
}) {
  const [paste, setPaste] = useState("");
  const fileInputRef = useRef<HTMLInputElement>(null);

  const handleFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const bytes = new Uint8Array(await file.arrayBuffer());
    e.target.value = "";
    if (bytes.length > 0) {
      onOpenText(fileBytesToOpenPayload(bytes));
    }
  };

  if (compact) {
    return (
      <section id="open" className="open-quick-bar" aria-labelledby="open-quick-h">
        <div className="open-quick-head">
          <h2 id="open-quick-h">Open a card or FHIR Bundle</h2>
          <span className="open-quick-hint">
            Paste a link or JSON, or drop a .shc2 file. Decoding runs in your browser.
          </span>
        </div>
        <div className="open-quick-controls">
          <textarea
            id="paste"
            rows={2}
            spellCheck={false}
            placeholder={`${SCHEME}… or { "resourceType": "Bundle", … }`}
            aria-label="FHIR Bundle JSON or card link"
            value={paste}
            onChange={(e) => setPaste(e.target.value)}
          />
          <div className="open-quick-actions">
            <button
              type="button"
              className="primary"
              id="show"
              onClick={() => onOpenText(paste)}
            >
              Open record
            </button>
            <button
              type="button"
              className="small"
              onClick={() => fileInputRef.current?.click()}
            >
              Open file…
            </button>
            <input
              ref={fileInputRef}
              type="file"
              accept=".shc2,.json,application/shc2,application/json,application/fhir+json"
              hidden
              onChange={handleFileChange}
            />
          </div>
        </div>
      </section>
    );
  }

  return (
    <section id="open">
      <h2>Open a card or FHIR Bundle</h2>
      <p>
        Paste a card link (<code>{SCHEME}…</code>), upload a <code>.shc2</code> or{" "}
        <code>.json</code> file, or paste/drop <strong>any FHIR Bundle JSON</strong> anywhere on
        this page. Signed cards, linked records, and specialty clinical views are detected and
        verified locally in your browser.
      </p>
      <textarea
        id="paste"
        rows={5}
        spellCheck={false}
        aria-label="FHIR Bundle JSON or card link"
        value={paste}
        onChange={(e) => setPaste(e.target.value)}
      />
      <p className="actions">
        <button type="button" id="show" onClick={() => onOpenText(paste)}>
          Open record
        </button>
        <button type="button" onClick={() => fileInputRef.current?.click()}>
          Open file…
        </button>
        <input
          ref={fileInputRef}
          type="file"
          accept=".shc2,.json,application/shc2,application/json,application/fhir+json"
          hidden
          onChange={handleFileChange}
        />
      </p>
    </section>
  );
}

export function SampleNav({
  active,
  codecName,
  activeDigits,
}: {
  active?: string;
  codecName?: string;
  activeDigits?: string;
}) {
  if (codecName === "fhir-generic") {
    return (
      <nav className="samples" aria-labelledby="samples-h">
        <h2 id="samples-h">Other fhir-generic showcase cards</h2>
        <ul className="inline">
          {GENERIC_CARDS.map((g) => {
            const qr = g.qrL != null ? ` · Version ${g.qrL}-L` : "";
            const meta = ` (${count.format(g.cardBytes)} B${qr})`;
            return (
              <li key={g.name}>
                {activeDigits === g.card ? (
                  <b aria-current="page">{g.name}</b>
                ) : (
                  <a href={`#${SCHEME}${g.card}`}>{g.name}</a>
                )}
                <span className="nav-meta">{meta}</span>
              </li>
            );
          })}
        </ul>
        <p className="samples-hub-links">
          <a href="../compose/">Compose a custom card</a> ·{" "}
          <a href="#">Browse examples</a>
        </p>
      </nav>
    );
  }

  const ext =
    codecName && codecName !== "cycle-log"
      ? EXTENSIONS.find((e) => e.name === codecName)
      : undefined;
  if (ext) {
    return (
      <nav className="samples" aria-labelledby="samples-h">
        <h2 id="samples-h">Other sample records ({ext.title})</h2>
        <ul className="inline">
          {ext.samples.map((s) => {
            const qr = s.qrL != null ? ` · Version ${s.qrL}-L` : "";
            const meta = ` (${count.format(s.cardBytes)} B${qr})`;
            return (
              <li key={s.name}>
                {activeDigits === s.card ? (
                  <b aria-current="page">{s.name}</b>
                ) : (
                  <a href={`#${SCHEME}${s.card}`}>{s.name}</a>
                )}
                <span className="nav-meta">{meta}</span>
              </li>
            );
          })}
        </ul>
        <p className="samples-hub-links">
          <a href="#">Browse examples</a> ·{" "}
          <a href={`../codecs/${encodeURIComponent(ext.name)}/`}>{ext.name} Pack page</a>
        </p>
      </nav>
    );
  }

  if (codecName === "cycle-log") {
    return (
      <nav className="samples" aria-labelledby="samples-h">
        <h2 id="samples-h">Other sample records (Menstrual &amp; Cycle Log)</h2>
        <ul className="inline">
          {SAMPLE_LIST.map((s) => {
            const c = SAMPLE_CARDS.get(s.name);
            const isCurrent = s.name === active || (c != null && activeDigits === c.digits);
            const href = c ? `#${SCHEME}${c.digits}` : `#cycle-log/${encodeURIComponent(s.name)}`;
            return (
              <li key={s.name}>
                {isCurrent ? (
                  <b aria-current="page">{s.name}</b>
                ) : (
                  <a href={href}>{s.name}</a>
                )}
                {c && <span className="nav-meta">{` (${count.format(c.cardBytes)} B)`}</span>}
              </li>
            );
          })}
        </ul>
        <p className="samples-hub-links">
          <a href="#">Browse examples</a> ·{" "}
          <a href="../codecs/cycle-log/">cycle-log Pack page</a>
        </p>
      </nav>
    );
  }

  return (
    <nav className="samples" aria-label="Viewer navigation">
      <p className="samples-hub-links">
        <a href="#">Browse examples</a> ·{" "}
        <a href="../compose/">Compose a custom card</a> · <a href="../codecs/">Card types</a>
      </p>
    </nav>
  );
}

const GROUPED_CLINICAL_CODECS = CLINICAL_CODEC_GROUPS.map((group) => {
  const inGroup = new Set(group.codecs);
  return {
    ...group,
    entries: ALL_DOMAIN_CODECS.filter((ext) => inGroup.has(ext.name)),
  };
}).filter((group) => group.entries.length > 0);

const categories = [
  ["extensions", "Clinical"],
  ["pq-demos", "Trust & links"],
  ["generic-codec", "Generic FHIR"],
] as const;

export function LandingView({ onOpenText }: { onOpenText: (text: string) => void }) {
  const [category, setCategory] = useState<string>("extensions");
  return (
    <div className="viewer-start">
      <div className="section-head-row">
        <h1 tabIndex={-1}>Viewer</h1>
        <a href="../compose/">Build a card →</a>
      </div>
      <OpenRecordForm onOpenText={onOpenText} compact />
      <OfflineReader />

      <h2 id="example-heading">Try an example</h2>
      <div role="group" aria-labelledby="example-heading" className="example-picker">
        {categories.map(([id, label]) => (
          <button
            key={id}
            type="button"
            aria-pressed={category === id}
            aria-controls={id}
            onClick={() => setCategory(id)}
          >
            {label}
          </button>
        ))}
      </div>
      <section id="extensions" aria-label="Clinical examples" hidden={category !== "extensions"}>
        {GROUPED_CLINICAL_CODECS.map((group) => (
          <div key={group.id} className="ext-category" id={`group-${group.id}`}>
            <h3>{group.label}</h3>
            <div className="ext-grid">
              {group.entries.map((ext) => (
                <details key={ext.name}>
                  <summary>
                    <span>{ext.title}</span>
                    <span className="example-count">{ext.samples.length}</span>
                  </summary>
                  <ul className="ext-samples">
                    {ext.samples.map((s) => (
                      <li key={s.name}>
                        <a href={`#${SCHEME}${s.card}`}>
                          <strong>{s.title}</strong>
                          <span>
                            {count.format(s.cardBytes)} B
                            {s.qrL != null ? ` · V${s.qrL}-L` : " · Link"}
                            {sampleAuthShort(s.authMode) || " · Unsigned"}
                          </span>
                        </a>
                      </li>
                    ))}
                  </ul>
                  <p className="note">
                    <a href={`../codecs/${encodeURIComponent(ext.name)}/`}>
                      Card requirements and Pack
                    </a>
                  </p>
                </details>
              ))}
            </div>
          </div>
        ))}
      </section>

      <section id="pq-demos" aria-label="Trust and links" hidden={category !== "pq-demos"}>
        <p className="note">
          Try an offline signature, a signed list or an encrypted link. Open Crypto on a verified
          card and choose <strong>Tamper 1 bit</strong> to see how the reader detects a change.
        </p>
        <div className="demo-grid">
          {DEMO_CARDS.map((d) => {
            const sizeInfo =
              d.qrL != null
                ? `${count.format(d.cardBytes)} B · Version ${d.qrL}-L QR`
                : `${count.format(d.cardBytes)} B · Shareable link`;
            const extraBits: string[] = [sizeInfo];
            if (d.kind === "signed" && !d.isLinkForm) extraBits.push("Verifies offline · ES384");
            else if (d.kind === "signed" && d.isLinkForm)
              extraBits.push("Verifies offline · ML-DSA-65");
            else if (d.kind === "hash-listed" || d.kind === "hash-listed-link")
              extraBits.push("Preloaded list · ML-DSA-65");
            if (d.shlPath) extraBits.push("Encrypted linked record");
            return (
              <a key={d.id} className="demo-card" href={d.viewerHash}>
                <div className="demo-card-top">
                  <span className={`tag demo-mode-tag ${demoKindClass(d.kind, d.isLinkForm)}`}>
                    {d.modeBadge}
                  </span>
                  <span className="demo-card-codec">{d.codecName}</span>
                </div>
                <h3>{d.title}</h3>
                <p className="demo-card-sub">{d.subtitle}</p>
                <p className="demo-card-meta">{extraBits.join(" · ")}</p>
              </a>
            );
          })}
        </div>
      </section>

      <section id="generic-codec" aria-label="Generic FHIR" hidden={category !== "generic-codec"}>
        <p className="note">
          These examples use the Base Pack alone. Try a FHIR Bundle or a link-only card.
        </p>
        <div className="generic-grid">
          {GENERIC_CARDS.map((g) => {
            const qr = g.qrL != null ? `Version ${g.qrL}-L QR` : "Shareable link";
            const metaParts = [`${count.format(g.cardBytes)} B · ${qr}`];
            if (g.authMode === "es384") metaParts.push("Signed · ES384");
            else if (g.authMode === "hash-listed") metaParts.push("Hash-listed · ML-DSA-65");
            if (!g.shlinkOnly) {
              metaParts.push(`Compressed from ${count.format(g.origJsonBytes)} B FHIR`);
            } else {
              metaParts.push("Link only · no health data in QR");
            }
            return (
              <a key={g.name} className="generic-card" href={`#${SCHEME}${g.card}`}>
                <div className="generic-card-top">
                  <span className="tag generic-ver-tag">{g.fhirVersion}</span>
                  <span className="demo-card-codec">{g.name}</span>
                </div>
                <h3>{g.title}</h3>
                <p className="demo-card-sub">{g.subtitle}</p>
                <p className="demo-card-meta">{metaParts.join(" · ")}</p>
              </a>
            );
          })}
        </div>
      </section>
    </div>
  );
}
