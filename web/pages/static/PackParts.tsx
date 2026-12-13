/**
 * PackParts.tsx — static sections that explain what a Pack is made of and how a card finds it.
 *
 * `PackAnatomy` sits on the Packs page; `PackContentsSection` sits on each Pack's page. Both read
 * the build's pack catalog (web/generated/packs/catalog.json), so every size and count is live.
 */

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { REPO_ROOT } from "../../../tools/codec-catalog.ts";
import { PAGE_NAMES } from "../../site/shared/terms.ts";
import { PIECE_KINDS, pieceKindName } from "../../site/shared/pack-pieces.ts";

interface CatalogChild {
  sha256: string;
  kind: string;
  wireBytes: number;
  id: string;
  isSharedBase: boolean;
  sharedCount: number;
}

interface CatalogObject {
  sharedBy: string[];
}

interface CatalogManifest {
  manifestKey: string;
  domain: string;
  id: string;
  title: string;
  sha256: string;
  manifestWireBytes: number;
  overlayBytes: number;
  children: CatalogChild[];
}

interface Catalog {
  a0BaselineHash: string;
  summary: { domainManifestCount: number };
  manifests: CatalogManifest[];
  objects: Record<string, CatalogObject>;
}

let cached: Catalog | null = null;

function packCatalog(): Catalog {
  cached ??= JSON.parse(readFileSync(join(REPO_ROOT, "web/generated/packs/catalog.json"), "utf8")) as Catalog;
  return cached;
}

/** The catalog domain a Pack page shows: fhir-generic cards decode with the Base Pack. */
const catalogDomain = (name: string): string => (name === "fhir-generic" ? "a0-baseline" : name);

export function packManifest(name: string): CatalogManifest | undefined {
  return packCatalog().manifests.find((m) => m.domain === catalogDomain(name));
}

const num = new Intl.NumberFormat("en-US");

function size(bytes: number): string {
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MiB`;
  if (bytes >= 1024) return `${(bytes / 1024).toFixed(1)} KiB`;
  return `${num.format(bytes)} B`;
}

const sum = (xs: number[]) => xs.reduce((a, b) => a + b, 0);

/** The inspector's page for one piece of a Pack; `root` reaches the site root. */
const pieceHref = (root: string, domain: string, pieceId: string) =>
  `${root}packs/inspector/#${domain}/${encodeURIComponent(pieceId)}`;

/** One piece of each kind to open from the Packs page (IPS's own pieces where it has them). */
const EXAMPLE_PIECES: Record<string, string> = {
  schema: "fhir-r4-core-v1",
  text_model: "public-lexicon-v1",
  vocab: "cs-loinc-v1",
  prior: "ips-prior-v1",
  table: "ips-tables-v1",
  view: "ips-view-v1",
};

/** Pack-specific bytes of one Pack: its manifest plus the pieces no other Pack's base shares. */
export function ownPieceBytes(name: string): number | null {
  const m = packManifest(name);
  return m ? m.overlayBytes : null;
}

/** Packs page: what a card carries, what a Pack is, and what each kind of piece does. */
export function PackAnatomy() {
  const cat = packCatalog();
  const domains = cat.manifests.filter((m) => m.domain !== "a0-baseline");
  const ips = domains.find((m) => m.domain === "ips-full") ?? domains[0]!;
  const pieceBytes = (shared: boolean) => sum(ips.children.filter(c => c.isSharedBase === shared).map(c => c.wireBytes));
  const manifestSizes = domains.map((m) => m.manifestWireBytes);

  // Per kind: how many distinct pieces exist, how many are shared base pieces, total bytes.
  const pieces = new Map<string, CatalogChild>();
  for (const m of cat.manifests) for (const c of m.children) pieces.set(c.sha256, c);
  const byKind = (kind: string) => [...pieces.values()].filter((c) => c.kind === kind);

  return (
    <section id="anatomy">
      <h2>How a card uses a Pack</h2>
      <ol className="pack-flow">
        <li>
          <span className="pack-flow-k">Card</span>
          <code className="pack-flow-bytes">
            SH2 · <b>{ips.sha256.slice(0, 8)}…</b> · compressed record
          </code>
          <span className="note">
            The compressed record starts with a 36-byte header: 4 bytes of framing and the 32-byte SHA-256 of a
            Pack manifest. Everything after it is the record.
          </span>
        </li>
        <li>
          <span className="pack-flow-k">Pack manifest</span>
          <code className="pack-flow-bytes">
            {ips.id} · {num.format(ips.manifestWireBytes)} B
          </code>
          <span className="note">
            A short list of piece hashes (the Packs here have {num.format(Math.min(...manifestSizes))}–
            {num.format(Math.max(...manifestSizes))} B manifests). The hash in the card pins exactly these pieces, so
            readers can verify the exact data needed for decoding.
          </span>
        </li>
        <li>
          <span className="pack-flow-k">Pieces</span>
          <code className="pack-flow-bytes">
            shared {size(pieceBytes(true))} + Pack-specific {size(pieceBytes(false))}
          </code>
          <span className="note">
            The figures here cover the pieces in this IPS manifest. Readers download a piece once. Some pieces are used across the catalog, others only by Packs that share a vocabulary.
          </span>
        </li>
      </ol>
      <p className="prose">
        A reader can <a href="../view/?offline=ips-full">preload a catalog release</a> for selected
        card types. Each object is checked against its SHA-256 digest. Base is implicit for a generic
        card. Its five-byte header contains four framing bytes and a single zero byte. A specialty card can use the same FHIR codec
        with additional predictions, including on records with extensions.
      </p>

      <h3>What goes into a Pack</h3>
      <div className="tablewrap stacks" tabIndex={0} role="region" aria-label="Kinds of Pack piece">
        <table>
          <thead>
            <tr>
              <th>Piece</th>
              <th>What it does</th>
              <th className="n">On this site</th>
              <th>Open one</th>
            </tr>
          </thead>
          <tbody>
            {PIECE_KINDS.map((k) => {
              const list = byKind(k.kind);
              const shared = list.filter((c) => c.isSharedBase).length;
              const own = list.length - shared;
              return (
                <tr key={k.kind}>
                  <th scope="row">
                    {k.name}
                    <span className="note" style={{ display: "block", fontWeight: 400 }}>
                      <code>{k.kind}</code>
                    </span>
                  </th>
                  <td>{k.does}</td>
                  <td className="n">
                    {shared > 0 && `${shared} shared`}
                    {shared > 0 && own > 0 && <br />}
                    {own > 0 && `${own} Pack-specific`}
                    <span className="note" style={{ display: "block" }}>
                      {size(sum(list.map((c) => c.wireBytes)))}
                    </span>
                  </td>
                  <td>
                    {ips?.children.some((c) => c.id === EXAMPLE_PIECES[k.kind]) && (
                      <a href={pieceHref("../", "ips-full", EXAMPLE_PIECES[k.kind]!)}>
                        <code>{EXAMPLE_PIECES[k.kind]}</code>
                      </a>
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      <p className="note">
        Every clinical Pack here has the same shape: the shared schema, text model and the terminologies it needs,
        plus one vocabulary, prior, table and set of predictions of its own. Open any piece to see what is in it,
        decoded in your browser from bytes checked against its SHA-256; the{" "}
        <a href="inspector/">{PAGE_NAMES.inspector}</a> lists them all.
      </p>
    </section>
  );
}

/** Who else uses a piece: by name when it is a handful of Packs, by count when it is most of them. */
function UsedBy({ piece, self, packCount }: { piece: CatalogChild; self: string; packCount: number }) {
  if (piece.sharedCount >= packCount) return <>all {packCount} Packs</>;
  const others = (packCatalog().objects[piece.sha256]?.sharedBy ?? []).filter((d) => d !== self);
  if (others.length === 0) return <>this Pack only</>;
  if (others.length > 3) return <>{piece.sharedCount} Packs</>;
  return (
    <>
      this Pack and{" "}
      {others.map((d, i) => (
        <span key={d}>
          {i > 0 && (i === others.length - 1 ? " and " : ", ")}
          <code>{d}</code>
        </span>
      ))}
    </>
  );
}

/** One Pack's page: the pieces its manifest lists, own pieces first. `root` reaches the site root. */
export function PackContentsSection({ name, root }: { name: string; root: string }) {
  const m = packManifest(name);
  if (!m) return null;
  const isBase = m.domain === "a0-baseline";
  const packCount = packCatalog().summary.domainManifestCount;
  const own = m.children.filter((c) => !c.isSharedBase);
  const shared = m.children.filter((c) => c.isSharedBase);
  const ownBytes = sum(own.map((c) => c.wireBytes));
  const sharedBytes = sum(shared.map((c) => c.wireBytes));
  const rows = [...own, ...shared];
  const inspectorHref = `${root}packs/inspector/#${m.domain}`;

  return (
    <section id="contents">
      <h2>What&apos;s in this Pack</h2>
      <p className="prose">
        {isBase ? (
          <>
            Cards made with the Base Pack carry a single <code>0x00</code> byte where other cards carry a Pack
            hash. Readers know the Base Pack&apos;s manifest (<code>{m.sha256.slice(0, 12)}…</code>,{" "}
            {num.format(m.manifestWireBytes)} B) in advance; it lists {m.children.length} pieces, all of them shared
            with the clinical Packs ({size(sharedBytes)}).
          </>
        ) : (
          <>
            Every sample card on this page names this Pack in its header by the SHA-256 of its manifest,{" "}
            <code>{m.sha256.slice(0, 12)}…</code>. To decode one, a reader loads that{" "}
            {num.format(m.manifestWireBytes)} B manifest and the {m.children.length} pieces it lists, checking each
            by SHA-256. {own.length} {own.length === 1 ? "piece" : "pieces"} ({size(ownBytes)}) belong to this Pack;
            the other {shared.length} ({size(sharedBytes)}) are shared with other Packs and download once. Open a piece to
            see what is in it.
          </>
        )}
      </p>
      <div className="tablewrap" tabIndex={0} role="region" aria-label={`Pieces of the ${m.id} Pack`}>
        <table>
          <thead>
            <tr>
              <th>Piece</th>
              <th>Kind</th>
              <th className="n">Size</th>
              <th>Used by</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((c) => (
              <tr key={c.sha256}>
                <th scope="row">
                  <a href={pieceHref(root, m.domain, c.id)}>
                    <code>{c.id}</code>
                  </a>
                </th>
                <td>{pieceKindName(c.kind)}</td>
                <td className="n">{size(c.wireBytes)}</td>
                <td>
                  <UsedBy piece={c} self={m.domain} packCount={packCount} />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="actions">
        <a className="button" href={inspectorHref}>
          Open in the {PAGE_NAMES.inspector}
        </a>{" "}
        <a className="button" href={`${root}packs/${m.sha256}.bin`} download={`${m.id}.mkv1.bin`}>
          Download manifest
        </a>{" "}
        {!isBase && (
          <a className="button" href={`${root}packs/source/${m.manifestKey}.json`} download>
            Download Pack source
          </a>
        )}{" "}
        <a className="button" href={`${root}packs/#anatomy`}>
          How Packs work
        </a>
      </p>
    </section>
  );
}
