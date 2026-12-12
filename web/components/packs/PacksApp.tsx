import { Fragment, useEffect, useMemo, useState } from "react";
import type { ManifestChildRef, PackCatalog, PackManifestEntry, PackObjectEntry } from "../../core/packs/types.ts";
import { CLINICAL_CODEC_GROUPS } from "../../site/shared/codec-groups.ts";
import { PAGE_NAMES, qrVersionText } from "../../site/shared/terms.ts";
import { PIECE_KINDS, pieceKindName } from "../../site/shared/pack-pieces.ts";
import {
  getSelectedManifest,
  getSharedObjectsRanked,
  packsStore,
  usePacksStore,
  type ObjectVerifyState,
} from "../../stores/packs-store.ts";
import { SiteLayout } from "../SiteLayout.tsx";
import { PieceView } from "./PieceView.tsx";

const countFmt = new Intl.NumberFormat("en-US");

function fmtBytes(n: number): string {
  if (n >= 1_048_576) return `${(n / 1_048_576).toFixed(1)} MB`;
  if (n >= 1_024) return `${(n / 1024).toFixed(1)} KiB`;
  return `${countFmt.format(n)} B`;
}

const BASE = "a0-baseline";

/** The Pack page for a domain; ips-eu is documented on the ips-full page. */
const packPageHref = (domain: string) => `../../codecs/${domain === "ips-eu" ? "ips-full" : domain}/`;

/** Labels stacked in one cell so the control keeps the width of the widest (see .label-stack). */
function LabelStack({ labels, current }: { labels: readonly string[]; current: string }) {
  return (
    <span className="label-stack">
      {labels.map((l) => (
        <span key={l} className={l === current ? undefined : "is-off"} aria-hidden={l === current ? undefined : true}>
          {l}
        </span>
      ))}
    </span>
  );
}

function CopyHashButton({ sha256 }: { sha256: string }) {
  const [copied, setCopied] = useState(false);
  const handleCopy = () => {
    void navigator.clipboard?.writeText(sha256).then(() => {
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    });
  };
  return (
    <button type="button" className="small" onClick={handleCopy}>
      <LabelStack labels={["Copy SHA-256", "Copied"]} current={copied ? "Copied" : "Copy SHA-256"} />
    </button>
  );
}

/** Fetches a piece and compares its SHA-256 with the one the manifest names. Keeps one width throughout. */
function CheckButton({
  sha256,
  state,
  onVerify,
  label = "Check",
}: {
  sha256: string;
  state?: ObjectVerifyState;
  onVerify: (sha256: string) => void;
  label?: string;
}) {
  const status = state?.status;
  const current =
    status === "verifying" ? "Checking…" : status === "verified" ? "✓ matches" : status === "error" ? "✕ failed" : label;
  const title =
    status === "verified"
      ? `SHA-256 ${state?.computedSha256} · ${state?.fetchedBytes} B in ${state?.elapsedMs} ms`
      : status === "error"
        ? state?.error
        : "Fetch it and compare its SHA-256";
  return (
    <button
      type="button"
      className={`small pi-check${status === "verified" ? " is-ok" : status === "error" ? " is-err" : ""}`}
      onClick={() => onVerify(sha256)}
      disabled={status === "verifying"}
      title={title}
    >
      <LabelStack labels={[label, "Checking…", "✓ matches", "✕ failed"]} current={current} />
    </button>
  );
}

/** What is inside a piece, as short phrases. */
function pieceDetails(obj: PackObjectEntry | undefined): string[] {
  const d = obj?.details;
  if (!obj || !d) return [];
  const out: string[] = [];
  const n = (x: number) => countFmt.format(x);
  if (obj.kind === "schema") {
    if (d.fhirVersion) out.push(`FHIR ${d.fhirVersion}`);
    if (d.typeCount) out.push(`${n(d.typeCount)} types`);
    if (d.valueSetCount) out.push(`${n(d.valueSetCount)} value sets`);
  } else if (obj.kind === "vocab") {
    const systems = d.systems ?? [];
    if (systems.length > 3) {
      out.push(`${n(systems.length)} code systems`);
    } else {
      for (const sys of systems) out.push(`${sys.uri.replace(/^https?:\/\//, "")} (${n(sys.count)} ${sys.count === 1 ? "code" : "codes"})`);
    }
    if (d.exactUriCount) out.push(`${n(d.exactUriCount)} URIs`);
  } else if (obj.kind === "prior") {
    if (d.presencePriorCount) out.push(`${n(d.presencePriorCount)} presence priors`);
    if (d.enumWeightCount) out.push(`${n(d.enumWeightCount)} enum priors`);
    if (d.numericHintCount) out.push(`${n(d.numericHintCount)} numeric hints`);
    if (d.seriesPredictorCount) out.push(`${d.seriesPredictorCount} series predictors`);
    if (d.neighborPredictorCount) out.push(`${d.neighborPredictorCount} spatial predictors`);
    if (d.hasCalendarGrid) out.push("calendar grid");
  } else if (obj.kind === "table") {
    if (d.tableNames?.length) out.push(`${d.tableNames.length} tables`);
    if (d.tableRowCount) out.push(`${n(d.tableRowCount)} rows`);
    if (d.tableRuleCount) out.push(`${d.tableRuleCount} rules`);
  } else if (obj.kind === "view") {
    if (d.profileIds?.length) out.push(`${d.profileIds.length} ${d.profileIds.length === 1 ? "profile" : "profiles"}`);
    if (d.resourceRuleCount) out.push(`${d.resourceRuleCount} resource rules`);
    if (d.indexedTableCount) out.push(`${d.indexedTableCount} indexed tables`);
  } else if (obj.kind === "text_model") {
    if (d.o3Contexts) out.push(`${n(d.o3Contexts)} three-letter contexts`);
  }
  return out;
}

function UsedBy({
  child,
  obj,
  self,
  packCount,
  onSelect,
}: {
  child: ManifestChildRef;
  obj?: PackObjectEntry;
  self: string;
  packCount: number;
  onSelect: (domain: string) => void;
}) {
  const count = obj?.sharedCount ?? child.sharedCount;
  if (count >= packCount) return <>all {packCount} Packs</>;
  const others = (obj?.sharedBy ?? []).filter((d) => d !== self);
  if (others.length === 0) return null;
  if (others.length > 3) return <>{count} Packs</>;
  return (
    <>
      {others.map((d, i) => (
        <Fragment key={d}>
          {i > 0 && ", "}
          <button type="button" className="pi-link" onClick={() => onSelect(d)}>
            {d}
          </button>
        </Fragment>
      ))}
    </>
  );
}

function PieceRows({
  title,
  rows,
  catalog,
  self,
  verifications,
  onVerify,
  onSelect,
}: {
  title: string;
  rows: ManifestChildRef[];
  catalog: PackCatalog;
  self: string;
  verifications: Record<string, ObjectVerifyState>;
  onVerify: (sha256: string) => void;
  onSelect: (domain: string) => void;
}) {
  if (rows.length === 0) return null;
  const total = rows.reduce((a, c) => a + c.wireBytes, 0);
  return (
    <tbody>
      <tr className="pi-group">
        <th colSpan={5} scope="rowgroup">
          {title} <span className="pi-muted">· {rows.length} · {fmtBytes(total)}</span>
        </th>
      </tr>
      {rows.map((c) => {
        const obj = catalog.objects[c.sha256];
        const details = pieceDetails(obj);
        return (
          <tr key={`${c.role}-${c.order}-${c.sha256}`}>
            <th scope="row">
              <a className="pi-piece-link" href={`#${self}/${encodeURIComponent(c.id)}`}>
                <code className="pi-id">{c.id}</code>
              </a>
              <span className="pi-sub">
                <span title={c.sha256}>{c.sha256.slice(0, 12)}…</span>
                {details.length > 0 && ` · ${details.join(" · ")}`}
              </span>
            </th>
            <td title={PIECE_KINDS.find((k) => k.kind === c.kind)?.does}>{pieceKindName(c.kind)}</td>
            <td className="num">{fmtBytes(c.wireBytes)}</td>
            <td className="pi-usedby">
              <UsedBy
                child={c}
                obj={obj}
                self={self}
                packCount={catalog.summary.domainManifestCount}
                onSelect={onSelect}
              />
            </td>
            <td className="pi-actions">
              <CheckButton sha256={c.sha256} state={verifications[c.sha256]} onVerify={onVerify} />
              <a className="button small" href={`../${c.sha256}.bin`} download={`${c.id}-${c.sha256.slice(0, 8)}.mkv1.bin`}>
                .bin
              </a>
            </td>
          </tr>
        );
      })}
    </tbody>
  );
}

const SHORT_GROUP: Record<string, string> = {
  "summaries-directives": "Summaries, directives & coverage",
  "logs-waveforms": "Logs & waveforms",
  "specialty-genomics": "Specialty & genomics",
};

export function PacksApp() {
  const status = usePacksStore((s) => s.status);
  const error = usePacksStore((s) => s.error);
  const catalog = usePacksStore((s) => s.catalog);
  const activeTab = usePacksStore((s) => s.activeTab);
  const selectedDomain = usePacksStore((s) => s.selectedDomain);
  const verifications = usePacksStore((s) => s.verifications);

  const setActiveTab = usePacksStore((s) => s.setActiveTab);
  const selectManifest = usePacksStore((s) => s.selectManifest);
  const verifyObjectInBrowser = usePacksStore((s) => s.verifyObjectInBrowser);

  useEffect(() => {
    const hash = typeof location !== "undefined" ? location.hash : "";
    void packsStore.getState().loadCatalog(hash);
    const onHash = () => {
      if (typeof location !== "undefined" && location.hash) {
        packsStore.getState().selectManifest(location.hash);
      }
    };
    // Links and Back/Forward change the hash; pushState entries come back through popstate.
    window.addEventListener("hashchange", onHash);
    window.addEventListener("popstate", onHash);
    return () => {
      window.removeEventListener("hashchange", onHash);
      window.removeEventListener("popstate", onHash);
    };
  }, []);

  const selected: PackManifestEntry | null = useMemo(
    () => getSelectedManifest({ catalog, selectedDomain }),
    [catalog, selectedDomain],
  );
  const selectedPieceSha = usePacksStore((s) => s.selectedObjectSha256);
  const selectObject = usePacksStore((s) => s.selectObject);
  const pieceChild = selected?.children.find((c) => c.sha256 === selectedPieceSha) ?? null;

  const sharedRanked = useMemo(() => getSharedObjectsRanked(catalog), [catalog]);

  const groups = useMemo(() => {
    if (!catalog) return [];
    return [
      ...CLINICAL_CODEC_GROUPS.map((g) => ({
        id: g.id,
        label: SHORT_GROUP[g.id] ?? g.label,
        items: catalog.manifests.filter((m) => m.groupId === g.id),
      })),
      { id: "baseline", label: "For any FHIR record", items: catalog.manifests.filter((m) => m.domain === BASE) },
    ].filter((g) => g.items.length > 0);
  }, [catalog]);

  const benchmarkManifests = useMemo(
    () => (catalog ? catalog.manifests.filter((m) => Boolean(m.benchmark)) : []),
    [catalog],
  );

  const isShared = (c: ManifestChildRef) => c.isSharedBase;
  const ownRows = selected ? selected.children.filter((c) => !isShared(c)) : [];
  const sharedRows = selected ? selected.children.filter(isShared) : [];
  const sum = (rows: ManifestChildRef[]) => rows.reduce((a, c) => a + c.wireBytes, 0);

  return (
    <SiteLayout app current="packs" root="../../">
      <div className="packs-app" id="app">
        <nav className="crumbs" aria-label="Breadcrumb">
          <ol>
            <li>
              <a href="../">Packs</a>
            </li>
            <li aria-current="page">{PAGE_NAMES.inspector}</li>
          </ol>
        </nav>
        <h1 className="pi-title">{PAGE_NAMES.inspector}</h1>
        <p className="pi-lede">
          Every piece of every Pack, by SHA-256. Choose a Pack to see the pieces its manifest lists, and open a piece
          to see what is in it, decoded here from bytes checked against its hash. What each kind of piece is for is on
          the <a href="../#anatomy">Packs page</a>.
        </p>

        {status === "loading" && <p role="status">Loading the pack catalog…</p>}

        {status === "error" && (
          <div className="error" role="alert">
            <strong>Could not load the pack catalog.</strong> {error}
          </div>
        )}

        {status === "ready" && catalog && (
          <>
            <nav className="pi-tabs" role="tablist" aria-label="Inspector views">
              {(
                [
                  ["dag", "By Pack"],
                  ["sharing", `Shared pieces (${sharedRanked.length})`],
                  ["benchmarks", "Card sizes"],
                ] as const
              ).map(([id, label]) => (
                <button
                  key={id}
                  type="button"
                  role="tab"
                  aria-selected={activeTab === id}
                  className={`pi-tab${activeTab === id ? " is-active" : ""}`}
                  onClick={() => setActiveTab(id)}
                >
                  {label}
                </button>
              ))}
            </nav>

            {activeTab === "dag" && selected && (
              <>
                <div className="pi-picker" role="group" aria-label="Choose a Pack">
                  {groups.map((g) => (
                    <div className="pi-picker-row" key={g.id}>
                      <span className="pi-picker-label">{g.label}</span>
                      <span className="pi-picker-items">
                        {g.items.map((m) => {
                          const on = m.domain === selected.domain;
                          return (
                            <button
                              key={m.domain}
                              type="button"
                              className={`pi-chip${on ? " is-active" : ""}`}
                              aria-pressed={on}
                              onClick={() => selectManifest(m.domain)}
                            >
                              {m.domain === BASE ? "Base Pack" : m.domain}
                            </button>
                          );
                        })}
                      </span>
                    </div>
                  ))}
                </div>

                {pieceChild ? (
                  <PieceView
                    catalog={catalog}
                    manifest={selected}
                    child={pieceChild}
                    onSelectPack={(d) => selectManifest(d)}
                    onBack={() => selectObject(null)}
                  />
                ) : (
                <section className="pi-pack" aria-label={`Pack ${selected.domain}`}>
                  <h2>
                    {selected.domain === BASE ? "Base Pack" : selected.title}{" "}
                    <code className="pi-pack-id">{selected.id}</code>
                  </h2>
                  {selected.description && <p className="pi-pack-desc">{selected.description}</p>}
                  <p className="pi-pack-facts">
                    {selected.domain === BASE ? (
                      <>Cards name it with the single byte <code>0x00</code>. </>
                    ) : (
                      <>
                        Cards name it by its manifest&apos;s SHA-256 <code title={selected.sha256}>{selected.sha256.slice(0, 12)}…</code>
                        {selected.alias != null && <> (or the 1-byte alias {selected.alias})</>}.{" "}
                      </>
                    )}
                    The {fmtBytes(selected.manifestWireBytes)} manifest lists {selected.children.length} pieces:{" "}
                    {ownRows.length > 0 && (
                      <>
                        {ownRows.length} Pack-specific ({fmtBytes(sum(ownRows))}) and{" "}
                      </>
                    )}
                    {sharedRows.length} shared ({fmtBytes(sum(sharedRows))}).
                  </p>
                  <p className="pi-pack-actions">
                    {selected.domain !== BASE ? (
                      <a className="button small" href={packPageHref(selected.domain)}>
                        Pack page
                      </a>
                    ) : (
                      <a className="button small" href="../../spec/fhir-codec/">
                        FHIR Codec spec
                      </a>
                    )}
                    <CheckButton
                      sha256={selected.sha256}
                      state={verifications[selected.sha256]}
                      onVerify={verifyObjectInBrowser}
                      label="Check manifest"
                    />
                    <CopyHashButton sha256={selected.sha256} />
                    <a className="button small" href={`../${selected.sha256}.bin`} download={`${selected.id}.mkv1.bin`}>
                      Download manifest
                    </a>
                  </p>

                  <div className="pi-tablewrap" tabIndex={0} role="region" aria-label={`Pieces of ${selected.id}`}>
                    <table className="pi-table pi-stack">
                      <thead>
                        <tr>
                          <th>Piece</th>
                          <th>Kind</th>
                          <th className="num">Size</th>
                          <th>Also used by</th>
                          <th>
                            <span className="sr-only">Actions</span>
                          </th>
                        </tr>
                      </thead>
                      {(
                        [
                          ["Pack-specific", ownRows],
                          ["Shared", sharedRows],
                        ] as const
                      ).map(([title, rows]) => (
                        <PieceRows
                          key={title}
                          title={title}
                          rows={rows}
                          catalog={catalog}
                          self={selected.domain}
                          verifications={verifications}
                          onVerify={verifyObjectInBrowser}
                          onSelect={selectManifest}
                        />
                      ))}
                    </table>
                  </div>
                </section>
                )}
              </>
            )}

            {activeTab === "sharing" && (
              <section aria-label="Shared pieces">
                <p className="pi-pack-desc">
                  {catalog.summary.uniqueObjectCount} distinct pieces, {fmtBytes(catalog.summary.totalUniqueBytes)} in
                  all. If every Pack carried its own copy of each piece it lists, the {catalog.summary.domainManifestCount}{" "}
                  Packs would take {fmtBytes(catalog.summary.unsharedNaiveBytes)}.
                </p>
                <div className="pi-tablewrap" tabIndex={0} role="region" aria-label="Shared pieces">
                  <table className="pi-table pi-stack">
                    <thead>
                      <tr>
                        <th>Piece</th>
                        <th>Kind</th>
                        <th className="num">Size</th>
                        <th>Used by</th>
                        <th>
                          <span className="sr-only">Actions</span>
                        </th>
                      </tr>
                    </thead>
                    <tbody>
                      {sharedRanked.map((obj) => (
                        <tr key={obj.sha256}>
                          <th scope="row">
                            <a className="pi-piece-link" href={`#${obj.sharedBy[0] ?? ""}/${encodeURIComponent(obj.id)}`}>
                              <code className="pi-id">{obj.id}</code>
                            </a>
                            <span className="pi-sub">
                              <span title={obj.sha256}>{obj.sha256.slice(0, 12)}…</span>
                              {pieceDetails(obj).length > 0 && ` · ${pieceDetails(obj).join(" · ")}`}
                            </span>
                          </th>
                          <td>{pieceKindName(obj.kind)}</td>
                          <td className="num">{fmtBytes(obj.wireBytes)}</td>
                          <td className="num">
                            {obj.sharedCount} of {catalog.summary.domainManifestCount}
                          </td>
                          <td className="pi-actions">
                            <CheckButton sha256={obj.sha256} state={verifications[obj.sha256]} onVerify={verifyObjectInBrowser} />
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </section>
            )}

            {activeTab === "benchmarks" && (
              <section aria-label="Card sizes by Pack">
                <p className="pi-pack-desc">
                  Median sample card per Pack, with the card naming its Pack by full 32-byte SHA-256, next to the same
                  record as FHIR JSON and as DEFLATE-compressed JSON.
                </p>
                <div className="pi-tablewrap" tabIndex={0} role="region" aria-label="Card sizes by Pack">
                  <table className="pi-table pi-stack">
                    <thead>
                      <tr>
                        <th>Pack</th>
                        <th className="num">Pack-specific</th>
                        <th className="num">FHIR JSON</th>
                        <th className="num">DEFLATE</th>
                        <th className="num">Card</th>
                        <th className="num">QR</th>
                        <th className="num">Encode / decode</th>
                      </tr>
                    </thead>
                    <tbody>
                      {benchmarkManifests.map((m) => {
                        const b = m.benchmark!;
                        return (
                          <tr key={m.domain}>
                            <th scope="row">
                              <button
                                type="button"
                                className="pi-link"
                                onClick={() => {
                                  selectManifest(m.domain);
                                  setActiveTab("dag");
                                }}
                              >
                                {m.domain}
                              </button>
                              <span className="pi-sub">{b.sampleCount} samples</span>
                            </th>
                            <td className="num">{fmtBytes(m.overlayBytes)}</td>
                            <td className="num">{fmtBytes(b.medianFhirBytes)}</td>
                            <td className="num">{countFmt.format(b.medianDeflateBytes)} B</td>
                            <td className="num">
                              <b>{countFmt.format(b.medianA4_32Bytes)} B</b>
                            </td>
                            <td className="num">{b.qrVersionA4_32 ? qrVersionText(b.qrVersionA4_32, "L") : "link"}</td>
                            <td className="num">
                              {b.encMsMedian.toFixed(1)} / {b.decMsMedian.toFixed(1)} ms
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              </section>
            )}
          </>
        )}
      </div>
    </SiteLayout>
  );
}
