import { useState } from "react";
import type { ReactNode } from "react";
import type { LoadedRecord } from "../../core/viewer/load.ts";
import { formatTransferBytes } from "../../core/viewer/load.ts";
import { catalog } from "../../../src/pack-catalog.ts";
import { AllChecks } from "./ClinicalChecks.tsx";

const n = new Intl.NumberFormat("en-US");

function CardDetails({ record, onCompose }: { record: LoadedRecord; onCompose: () => void }) {
  const { card, envelope } = record;
  if (!card || !envelope) return null;
  const m = card.merkle;
  // The internal manifest ID can differ from the public inspector route.
  const base = m?.manifestHash === catalog.base;
  const id = base ? "a0-baseline" : catalog.packs.find((p) => p.hash === m?.manifestHash)?.name;
  const auth = envelope.auth;
  const framing = card.cardBytes - envelope.inner.rawBody.length - 2;
  const kind =
    auth.kind === "none" ? "Unsigned" : auth.kind === "hash-bucket" ? "Hash list" : "Inline signature";
  return (
    <>
      <div className="wire-heading">
        <strong>Original card · {n.format(card.cardBytes)} B</strong>
        <span>Decoded JSON · {n.format(card.bundleBytes)} B</span>
        <a href="../spec/card/">Wire format</a>
        <button type="button" className="small" onClick={onCompose}>
          Explore in Composer
        </button>
      </div>
      <dl>
        <div>
          <dt>Card body</dt>
          <dd>{n.format(envelope.inner.rawBody.length)} B</dd>
          <small>
            Codec {card.codecId ?? "by hash"} · {n.format(envelope.inner.input.length)} B input
          </small>
        </div>
        <div>
          <dt>Authentication</dt>
          <dd>{framing} B</dd>
          <small>
            {kind} · <a href="../spec/auth/">Rules</a>
          </small>
        </div>
        <div>
          <dt>Damage check</dt>
          <dd>2 B</dd>
          <small>SHA-256 prefix</small>
        </div>
        <div>
          <dt>Local decode</dt>
          <dd>{Math.max(1, Math.round(card.milliseconds))} ms</dd>
          <small>
            {m?.bytesFetched ? formatTransferBytes(m.bytesFetched) + " fetched" : "No Pack download"}
          </small>
        </div>
      </dl>
      {m && (
        <div className="wire-pack">
          {id ? (
            <a href={"../packs/inspector/#" + id}>{base ? "Base" : id} Pack ↗</a>
          ) : (
            <span>Additional Pack</span>
          )}
          <span>
            {base ? "Implicit Base" : "Manifest SHA-256"} · {m.objectCount} objects checked · {m.cacheHits}{" "}
            cached
          </span>
          {m.manifestHash && <code>{m.manifestHash}</code>}
        </div>
      )}
      <p>
        Codec and Pack identify how to decode the bytes. Check issuer trust and clinical requirements
        separately.
      </p>
    </>
  );
}

// This row acts on the displayed Bundle. Never attribute the scanned card's
// size or signature to a subsequently fetched document.
export function RecordTools({
  record,
  views,
  telemetry,
  bundle,
  remote,
  onCompose,
}: {
  record: LoadedRecord;
  views?: ReactNode;
  telemetry?: ReactNode;
  bundle?: unknown;
  remote: boolean;
  onCompose: () => void;
}) {
  const [open, setOpen] = useState(false);
  const showCard = !remote && !!record.card;
  return (
    <div className="record-tools">
      <div className="record-controls">
        {views}
        {(showCard || !!bundle) && (
          <button
            type="button"
            className="wire-toggle"
            aria-expanded={open}
            aria-controls={open ? "wire-report" : undefined}
            onClick={() => setOpen(!open)}
          >
            <span aria-hidden="true">&lt;/&gt;</span> Protocol
          </button>
        )}
        {telemetry && <div className="record-stats">{telemetry}</div>}
      </div>
      {open && (
        <section className="wire-report" id="wire-report" aria-label="Card protocol">
          {showCard && <CardDetails record={record} onCompose={onCompose} />}
          {!!bundle && <AllChecks bundle={bundle} />}
        </section>
      )}
    </div>
  );
}
