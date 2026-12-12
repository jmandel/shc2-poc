/**
 * One piece of a Pack, opened in the inspector: fetched once, checked against its SHA-256, decoded in
 * this browser, and shown by kind, with every decoded field available as JSON underneath.
 */
import { useEffect, useRef } from "react";
import type { ManifestChildRef, PackCatalog, PackManifestEntry } from "../../core/packs/types.ts";
import { PIECE_KINDS, pieceKindName } from "../../site/shared/pack-pieces.ts";
import { usePacksStore } from "../../stores/packs-store.ts";
import { ResourceJsonTree } from "../fhir-inspect/JsonTree.tsx";
import { fmtBytes, jsonSafe, num } from "./pieces/common.tsx";
import { PriorView } from "./pieces/PriorView.tsx";
import { ProfileRulesView } from "./pieces/ProfileRulesView.tsx";
import { SchemaView } from "./pieces/SchemaView.tsx";
import { TableView } from "./pieces/TableView.tsx";
import { TextModelView } from "./pieces/TextModelView.tsx";
import { VocabView } from "./pieces/VocabView.tsx";

export function PieceView({
  catalog,
  manifest,
  child,
  onSelectPack,
  onBack,
}: {
  catalog: PackCatalog;
  manifest: PackManifestEntry;
  child: ManifestChildRef;
  onSelectPack: (domain: string) => void;
  onBack: () => void;
}) {
  const state = usePacksStore((s) => s.pieces[child.sha256.toLowerCase()]);
  const openPiece = usePacksStore((s) => s.openPiece);
  const top = useRef<HTMLElement>(null);
  useEffect(() => {
    void openPiece(child.sha256);
    // Opening a piece from far down a list lands at the piece's heading, not mid-page.
    const el = top.current;
    if (el && el.getBoundingClientRect().top < 0) el.scrollIntoView({ block: "start" });
  }, [child.sha256, openPiece]);

  const obj = catalog.objects[child.sha256];
  const others = (obj?.sharedBy ?? []).filter((d) => d !== manifest.domain);
  const piece = state?.piece;

  return (
    <section className="pi-pack pv" aria-label={`Piece ${child.id}`} ref={top}>
      <p className="pv-back">
        <button type="button" className="pi-link" onClick={onBack}>
          ← {manifest.domain === "a0-baseline" ? "Base Pack" : manifest.domain}: all pieces
        </button>
      </p>
      <h2>
        {child.id} <span className="pv-kind">{pieceKindName(child.kind)}</span>
      </h2>
      <p className="pi-pack-desc">{PIECE_KINDS.find((k) => k.kind === child.kind)?.does}</p>
      <p className="pi-pack-facts">
        {fmtBytes(child.wireBytes)}
        {piece && piece.payloadBytes !== piece.wireBytes && <> ({fmtBytes(piece.payloadBytes)} unpacked)</>}
        {" · "}
        {child.isSharedBase || others.length ? (
          others.length ? (
            <>
              also in{" "}
              {others.length > 4
                ? `${num.format(others.length)} other Packs`
                : others.map((d, i) => (
                    <span key={d}>
                      {i > 0 && ", "}
                      <button type="button" className="pi-link" onClick={() => onSelectPack(d)}>
                        {d}
                      </button>
                    </span>
                  ))}
            </>
          ) : (
            "shared"
          )
        ) : (
          "only in this Pack"
        )}
        {" · "}
        <span className="pv-hash" title={child.sha256}>
          SHA-256 <code>{child.sha256.slice(0, 12)}…</code>
        </span>
        {" · "}
        <a href={`../${child.sha256}.bin`} download={`${child.id}-${child.sha256.slice(0, 8)}.mkv1.bin`}>
          download
        </a>
      </p>

      {(!state || state.status === "loading") && (
        <p className="pv-status" role="status">
          Fetching {fmtBytes(child.wireBytes)}, checking its SHA-256 and decoding it in this browser…
        </p>
      )}
      {state?.status === "error" && (
        <div className="error" role="alert">
          {state.error}
        </div>
      )}
      {state?.status === "ready" && piece && (
        <>
          <p className="pv-status is-ok" role="status">
            ✓ The bytes match their SHA-256 ({state.fetchMs} ms) and were decoded here ({state.decodeMs} ms); everything
            below comes from them.
          </p>
          {piece.kind === "schema" && <SchemaView piece={piece} />}
          {piece.kind === "vocab" && <VocabView piece={piece} />}
          {piece.kind === "prior" && <PriorView piece={piece} manifest={manifest} catalog={catalog} />}
          {piece.kind === "table" && <TableView piece={piece} />}
          {piece.kind === "view" && <ProfileRulesView piece={piece} />}
          {piece.kind === "text_model" && <TextModelView piece={piece} />}
          {"obj" in piece && (
            <details className="pv-raw">
              <summary>Every field, as decoded</summary>
              <ResourceJsonTree value={jsonSafe(piece.obj)} label={`${child.id} (CBOR as JSON)`} initialDepth={1} />
            </details>
          )}
        </>
      )}
    </section>
  );
}
