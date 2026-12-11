import { useEffect, useMemo, useState } from "react";
import type {
  ManifestChildRef,
  PackManifestEntry,
  PackObjectEntry,
} from "../../core/packs/types.ts";
import { CLINICAL_CODEC_GROUPS } from "../../site/shared/codec-groups.ts";
import { PAGE_NAMES, qrVersionText } from "../../site/shared/terms.ts";
import { PIECE_KINDS, pieceKindName } from "../../site/shared/pack-pieces.ts";
import {
  getSelectedManifest,
  getSharedObjectsRanked,
  packsStore,
  usePacksStore,
  type KindFilter,
  type ObjectVerifyState,
} from "../../stores/packs-store.ts";
import { SiteLayout } from "../SiteLayout.tsx";

const countFmt = new Intl.NumberFormat("en-US");

function fmtBytes(n: number): string {
  if (n >= 1_048_576) return `${(n / 1_048_576).toFixed(2)} MiB`;
  if (n >= 10_240) return `${(n / 1024).toFixed(1)} KiB`;
  if (n >= 1_024) return `${(n / 1024).toFixed(2)} KiB`;
  return `${countFmt.format(n)} B`;
}

function fmtBytesDecimal(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(2)} MB`;
  if (n >= 10_000) return `${(n / 1_000).toFixed(1)} KB`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(2)} KB`;
  return `${countFmt.format(n)} B`;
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
      {copied ? "✓ Copied" : "Copy SHA-256"}
    </button>
  );
}

function VerifyButton({
  sha256,
  state,
  onVerify,
}: {
  sha256: string;
  state?: ObjectVerifyState;
  onVerify: (sha256: string) => void;
}) {
  if (state?.status === "verifying") {
    return <span className="packs-verify-pill">Verifying…</span>;
  }
  if (state?.status === "verified") {
    return (
      <span
        className="packs-verify-pill is-ok"
        title={`Verified ${state.computedSha256} (${state.fetchedBytes} B in ${state.elapsedMs} ms)`}
      >
        ✓ Verified ({state.elapsedMs} ms)
      </span>
    );
  }
  if (state?.status === "error") {
    return (
      <span className="packs-verify-pill is-err" title={state.error}>
        ✕ {state.error ?? "Verify failed"}
      </span>
    );
  }
  return (
    <button type="button" className="small" onClick={() => onVerify(sha256)}>
      Verify integrity
    </button>
  );
}

function ObjectDetailsPills({ obj }: { obj: PackObjectEntry }) {
  const d = obj.details;
  if (!d) return null;
  const pills: string[] = [];

  if (obj.kind === "schema") {
    if (d.fhirVersion) pills.push(`FHIR ${d.fhirVersion}`);
    if (d.typeCount) pills.push(`${countFmt.format(d.typeCount)} types`);
    if (d.valueSetCount) pills.push(`${countFmt.format(d.valueSetCount)} ValueSets`);
  } else if (obj.kind === "vocab") {
    if (d.systems && d.systems.length > 0) {
      for (const sys of d.systems.slice(0, 4)) {
        const shortUri = sys.uri.replace(/^https?:\/\//, "");
        const ver = sys.releaseVersion ? ` v${sys.releaseVersion}` : "";
        const ed = sys.edition ? ` [${sys.edition}]` : "";
        pills.push(`${shortUri}${ver}${ed} (${countFmt.format(sys.count)} concepts)`);
      }
      if (d.systems.length > 4) pills.push(`+${d.systems.length - 4} more CodeSystems`);
    }
    if (d.exactUriCount) pills.push(`${countFmt.format(d.exactUriCount)} exact URIs`);
    if (d.hotWeightSystems) pills.push(`${d.hotWeightSystems} Zipf hot-weight maps`);
  } else if (obj.kind === "prior") {
    if (d.presencePriorCount) pills.push(`${countFmt.format(d.presencePriorCount)} presence priors`);
    if (d.enumWeightCount) pills.push(`${countFmt.format(d.enumWeightCount)} enum priors`);
    if (d.numericHintCount) pills.push(`${countFmt.format(d.numericHintCount)} numeric hints`);
    if (d.seriesPredictorCount) pills.push(`${d.seriesPredictorCount} linear predictors`);
    if (d.neighborPredictorCount) pills.push(`${d.neighborPredictorCount} spatial predictors`);
    if (d.hasCalendarGrid) pills.push("CalendarGridPrior");
    if (d.hotOrdinalSystems) pills.push(`${d.hotOrdinalSystems} hot-ordinal maps`);
    if (d.textDictChunkCount) pills.push(`${d.textDictChunkCount} dict chunks`);
  } else if (obj.kind === "table") {
    if (d.tableNames?.length) pills.push(`tables: ${d.tableNames.slice(0, 4).join(", ")}${d.tableNames.length > 4 ? "…" : ""}`);
    if (d.tableRowCount) pills.push(`${countFmt.format(d.tableRowCount)} rows`);
    if (d.tableRuleCount) pills.push(`${d.tableRuleCount} table rules`);
  } else if (obj.kind === "view") {
    if (d.profileIds?.length) pills.push(`profiles: ${d.profileIds.join(", ")}`);
    if (d.indexedTableCount) pills.push(`${d.indexedTableCount} indexed tables`);
    if (d.resourceRuleCount) pills.push(`${d.resourceRuleCount} resource rules`);
  } else if (obj.kind === "text_model") {
    if (d.o1Pairs) pills.push(`${countFmt.format(d.o1Pairs)} O1 transitions`);
    if (d.o2Contexts) pills.push(`${countFmt.format(d.o2Contexts)} O2 contexts`);
    if (d.o3Contexts) pills.push(`${countFmt.format(d.o3Contexts)} O3 contexts`);
    pills.push("public-lexicon PPMD prior");
  }

  if (pills.length === 0) return null;
  return (
    <div className="packs-meta-pills">
      {pills.map((p, i) => (
        <span key={i} className="packs-meta-pill">
          {p}
        </span>
      ))}
    </div>
  );
}

function ChildObjectCard({
  child,
  obj,
  domainManifestCount,
  verifyState,
  onVerify,
  onSelectManifest,
}: {
  child: ManifestChildRef;
  obj?: PackObjectEntry;
  domainManifestCount: number;
  verifyState?: ObjectVerifyState;
  onVerify: (sha256: string) => void;
  onSelectManifest: (domain: string) => void;
}) {
  const isShared = child.isSharedBase || (obj?.sharedCount ?? child.sharedCount) > 1;
  const sharedCount = obj?.sharedCount ?? child.sharedCount;
  const encodingLabel = obj ? (obj.encoding === "brotli" ? "Brotli" : "Raw") : "MKV1";
  const rawBytes = obj?.rawBytes ?? child.wireBytes;

  return (
    <article className={`packs-obj-card ${isShared ? "is-shared" : "is-overlay"}`}>
      <div className="packs-obj-top">
        <div className="packs-obj-title-wrap">
          <span className={`packs-kind-badge kind-${child.kind}`} title={PIECE_KINDS.find((k) => k.kind === child.kind)?.does}>
            {pieceKindName(child.kind)}
          </span>
          <span className="packs-obj-id">{child.id}</span>
          {sharedCount > 1 ? (
            <span className="packs-share-badge">
              Shared across {sharedCount}/{domainManifestCount} manifests
            </span>
          ) : (
            <span className="packs-overlay-badge">This Pack only</span>
          )}
        </div>
        <span className="packs-obj-size">
          <strong>{fmtBytes(child.wireBytes)}</strong> compressed
          {obj && rawBytes !== child.wireBytes ? ` (${fmtBytes(rawBytes)} raw · ${encodingLabel})` : ` (${encodingLabel})`}
        </span>
      </div>

      {obj && <ObjectDetailsPills obj={obj} />}

      {obj && obj.sharedBy.length > 1 && (
        <div className="packs-shared-by">
          Used by:{" "}
          {obj.sharedBy.map((dom) => (
            <button key={dom} type="button" onClick={() => onSelectManifest(dom)}>
              {dom}
            </button>
          ))}
        </div>
      )}

      <div className="packs-obj-hash-row">
        <details style={{ fontSize: "0.8rem", color: "var(--fg-3)" }}>
          <summary style={{ cursor: "pointer" }}>Technical hashes</summary>
          <code className="packs-obj-hash" style={{ display: "block", marginTop: "0.25rem" }}>
            {child.sha256}
          </code>
        </details>
        <div className="packs-obj-actions">
          <VerifyButton sha256={child.sha256} state={verifyState} onVerify={onVerify} />
          <a
            className="button small"
            href={`../${child.sha256}.bin`}
            download={`${child.id}-${child.sha256.slice(0, 8)}.mkv1.bin`}
          >
            .bin
          </a>
        </div>
      </div>
    </article>
  );
}

const KIND_FILTERS: { id: KindFilter; label: string }[] = [
  { id: "all", label: "All kinds" },
  ...PIECE_KINDS.map((k) => ({ id: k.kind, label: k.name })),
];

export function PacksApp() {
  const status = usePacksStore((s) => s.status);
  const error = usePacksStore((s) => s.error);
  const catalog = usePacksStore((s) => s.catalog);
  const activeTab = usePacksStore((s) => s.activeTab);
  const selectedDomain = usePacksStore((s) => s.selectedDomain);
  const kindFilter = usePacksStore((s) => s.kindFilter);
  const scopeFilter = usePacksStore((s) => s.scopeFilter);
  const searchQuery = usePacksStore((s) => s.searchQuery);
  const verifications = usePacksStore((s) => s.verifications);

  const setActiveTab = usePacksStore((s) => s.setActiveTab);
  const selectManifest = usePacksStore((s) => s.selectManifest);
  const setKindFilter = usePacksStore((s) => s.setKindFilter);
  const setScopeFilter = usePacksStore((s) => s.setScopeFilter);
  const setSearchQuery = usePacksStore((s) => s.setSearchQuery);
  const verifyObjectInBrowser = usePacksStore((s) => s.verifyObjectInBrowser);

  useEffect(() => {
    const hash = typeof location !== "undefined" ? location.hash : "";
    void packsStore.getState().loadCatalog(hash);
    const onHash = () => {
      if (typeof location !== "undefined" && location.hash) {
        packsStore.getState().selectManifest(location.hash);
      }
    };
    window.addEventListener("hashchange", onHash);
    return () => window.removeEventListener("hashchange", onHash);
  }, []);

  const selectedManifest: PackManifestEntry | null = useMemo(
    () => getSelectedManifest({ catalog, selectedDomain }),
    [catalog, selectedDomain],
  );

  const sharedRanked = useMemo(() => getSharedObjectsRanked(catalog), [catalog]);

  const groupedManifests = useMemo(() => {
    if (!catalog) return [];
    const groups: { id: string; label: string; items: PackManifestEntry[] }[] = [
      ...CLINICAL_CODEC_GROUPS.map((g) => ({
        id: g.id,
        label: g.label,
        items: catalog.manifests.filter((m) => m.groupId === g.id),
      })),
      {
        id: "baseline",
        label: "Universal Open-World Baseline",
        items: catalog.manifests.filter((m) => m.groupId === "baseline"),
      },
    ];
    return groups.filter((g) => g.items.length > 0);
  }, [catalog]);

  const filteredChildren = useMemo(() => {
    if (!selectedManifest || !catalog) return [];
    const q = searchQuery.trim().toLowerCase();
    return selectedManifest.children.filter((ch) => {
      if (kindFilter !== "all" && ch.kind !== kindFilter) return false;
      const obj = catalog.objects[ch.sha256];
      const isShared = ch.isSharedBase || (obj?.sharedCount ?? ch.sharedCount) > 1;
      if (scopeFilter === "shared" && !isShared) return false;
      if (scopeFilter === "overlay" && isShared) return false;
      if (q) {
        const hay = [
          ch.id,
          ch.label,
          ch.kind,
          ch.sha256,
          ...(obj?.details?.systems?.map((s) => s.uri) ?? []),
          ...(obj?.details?.tableNames ?? []),
          ...(obj?.details?.profileIds ?? []),
        ]
          .join(" ")
          .toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [selectedManifest, catalog, kindFilter, scopeFilter, searchQuery]);

  const benchmarkManifests = useMemo(
    () => (catalog ? catalog.manifests.filter((m) => Boolean(m.benchmark)) : []),
    [catalog],
  );

  return (
    <SiteLayout current="packs" root="../../">
      <div className="packs-app" id="app">
        <nav className="crumbs" aria-label="Breadcrumb" style={{ marginBottom: "0.75rem" }}>
          <ol>
            <li>
              <a href="../">Packs</a>
            </li>
            <li aria-current="page">{PAGE_NAMES.inspector}</li>
          </ol>
        </nav>
        <header className="packs-hero">
          <div className="packs-hero-copy">
            <h1>{PAGE_NAMES.inspector}</h1>
            <p className="packs-subtitle">
              Every piece of every Pack, with its SHA-256. Pick a Pack to see the pieces its manifest lists, then
              fetch and check any of them in your browser. What the pieces do is explained on the{" "}
              <a href="../#anatomy">Packs page</a>.
            </p>
          </div>
          <div className="packs-hero-actions">
            <a className="button small" href="../">
              ← All Packs
            </a>
            <a className="button small" href="../catalog.json">
              catalog.json
            </a>
            <a className="button small primary" href="../../view/">
              Open Viewer
            </a>
          </div>
        </header>

        {status === "loading" && (
          <div className="packs-manifest-card" role="status">
            Loading <code>/packs/catalog.json</code>…
          </div>
        )}

        {status === "error" && (
          <div className="error" role="alert">
            <strong>Could not load pack catalog.</strong> {error}
          </div>
        )}

        {status === "ready" && catalog && (
          <>
            <section className="packs-kpi-grid" aria-label="Pack store overview">
              <div className="packs-kpi is-highlight">
                <p className="packs-kpi-label">Shared FHIR Codec</p>
                <div className="packs-kpi-value">
                  {catalog.summary.decoderWasmBrotliBytes
                    ? fmtBytes(catalog.summary.decoderWasmBrotliBytes)
                    : "~226 KiB"}
                </div>
                <div className="packs-kpi-sub">
                  One compressed decoder shared by every Pack (zero custom code per card)
                </div>
              </div>
              <div className="packs-kpi">
                <p className="packs-kpi-label">Packs</p>
                <div className="packs-kpi-value">
                  Base + {catalog.summary.domainManifestCount}
                </div>
                <div className="packs-kpi-sub">
                  {catalog.summary.uniqueObjectCount} unique immutable pieces
                </div>
              </div>
              <div className="packs-kpi">
                <p className="packs-kpi-label">Shared Base Pieces</p>
                <div className="packs-kpi-value">{fmtBytesDecimal(catalog.summary.sharedBaseBytes)}</div>
                <div className="packs-kpi-sub">
                  FHIR schema, medical vocabularies &amp; text model — fetched on demand and reused (<strong>{catalog.summary.dedupFactor}×</strong> dedup)
                </div>
              </div>
              <div className="packs-kpi is-highlight">
                <p className="packs-kpi-label">Pack-specific pieces</p>
                <div className="packs-kpi-value">{fmtBytes(catalog.summary.combinedOverlayBytes)}</div>
                <div className="packs-kpi-sub">
                  Incremental rules &amp; priors across {catalog.summary.domainManifestCount} Packs (~{(catalog.summary.combinedOverlayBytes / catalog.summary.domainManifestCount / 1024).toFixed(1)} KiB avg, paired with shared pieces)
                </div>
              </div>
            </section>

            <nav className="packs-tabs" role="tablist" aria-label="Explorer views">
              <button
                type="button"
                role="tab"
                aria-selected={activeTab === "dag"}
                className={`packs-tab-btn${activeTab === "dag" ? " is-active" : ""}`}
                onClick={() => setActiveTab("dag")}
              >
                Packs ({catalog.manifests.length})
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={activeTab === "sharing"}
                className={`packs-tab-btn${activeTab === "sharing" ? " is-active" : ""}`}
                onClick={() => setActiveTab("sharing")}
              >
                Shared Pieces ({sharedRanked.length})
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={activeTab === "benchmarks"}
                className={`packs-tab-btn${activeTab === "benchmarks" ? " is-active" : ""}`}
                onClick={() => setActiveTab("benchmarks")}
              >
                Benchmarks
              </button>
            </nav>

            {activeTab === "dag" && selectedManifest && (
              <div className="packs-explorer-grid">
                <aside className="packs-sidebar" aria-label="Packs">
                  <div className="packs-sidebar-head">
                    <h2>Packs</h2>
                    <span className="packs-alias-pill">{catalog.manifests.length} total</span>
                  </div>
                  {groupedManifests.map((group) => (
                    <div key={group.id}>
                      <div className="packs-group-label">{group.label}</div>
                      <ul className="packs-manifest-list">
                        {group.items.map((m) => {
                          const isActive = m.domain === selectedManifest.domain;
                          return (
                            <li key={m.domain}>
                              <button
                                type="button"
                                className={`packs-manifest-btn${isActive ? " is-active" : ""}`}
                                aria-current={isActive ? "true" : undefined}
                                onClick={() => selectManifest(m.domain)}
                              >
                                <span className="packs-manifest-btn-top">
                                  <span className="packs-manifest-slug">
                                    {m.domain === "a0-baseline" ? "base" : m.domain}
                                  </span>
                                  {m.alias !== null ? (
                                    <span className="packs-alias-pill">#{m.alias}</span>
                                  ) : (
                                    <span className="packs-alias-pill">Base</span>
                                  )}
                                </span>
                                <span className="packs-manifest-meta">
                                  <span>{fmtBytes(m.overlayBytes)}</span>
                                  <span aria-hidden="true"> · </span>
                                  <span>{m.children.length} pieces</span>
                                </span>
                              </button>
                            </li>
                          );
                        })}
                      </ul>
                    </div>
                  ))}
                </aside>

                <section className="packs-detail" aria-label={`Pack ${selectedManifest.domain}`}>
                  <div className="packs-manifest-card">
                    <div className="packs-manifest-header">
                      <div>
                        <h2>
                          {selectedManifest.title}{" "}
                          <code style={{ fontSize: "0.85em", fontWeight: 500 }}>
                            ({selectedManifest.id})
                          </code>
                        </h2>
                        <p className="packs-manifest-desc">{selectedManifest.description}</p>
                      </div>
                      <div className="packs-obj-actions">
                        {selectedManifest.domain !== "a0-baseline" ? (
                          <>
                            <a
                              className="button small primary"
                              href={`../../codecs/${selectedManifest.domain === "ips-eu" ? "ips-full" : selectedManifest.domain}/`}
                            >
                              Open Pack Page
                            </a>
                            <a
                              className="button small"
                              href={`../../codecs/${selectedManifest.domain === "ips-eu" ? "ips-full" : selectedManifest.domain}/profiles/`}
                            >
                              FHIR Profiles
                            </a>
                          </>
                        ) : (
                          <a className="button small primary" href="../../spec/fhir-codec/">
                            FHIR Codec Spec
                          </a>
                        )}
                        <VerifyButton
                          sha256={selectedManifest.sha256}
                          state={verifications[selectedManifest.sha256]}
                          onVerify={verifyObjectInBrowser}
                        />
                        <CopyHashButton sha256={selectedManifest.sha256} />
                        <a
                          className="button small"
                          href={`../${selectedManifest.sha256}.bin`}
                          download={`${selectedManifest.id}.mkv1.bin`}
                        >
                          Download .bin
                        </a>
                      </div>
                    </div>

                    <details style={{ margin: "0.5rem 0 0.75rem", fontSize: "0.82rem", color: "var(--fg-3)" }}>
                      <summary style={{ cursor: "pointer", fontWeight: 500 }}>Technical hashes</summary>
                      <div className="packs-hash-bar" style={{ marginTop: "0.45rem" }}>
                        <strong>Pack SHA-256:</strong>
                        <code className="packs-hash-code">{selectedManifest.sha256}</code>
                        <a
                          className="packs-meta-pill"
                          href={`../../.well-known/shc2-packs/${selectedManifest.sha256}.bin`}
                        >
                          /.well-known/shc2-packs/…
                        </a>
                      </div>
                    </details>

                    <div className="packs-stat-row">
                      <div className="packs-stat-box">
                        <span>Pack-specific pieces</span>
                        <strong>{fmtBytes(selectedManifest.overlayBytes)}</strong>
                      </div>
                      <div className="packs-stat-box">
                        <span>Referenced Shared Pieces</span>
                        <strong>{fmtBytesDecimal(selectedManifest.sharedReferencedBytes)}</strong>
                      </div>
                      <div className="packs-stat-box">
                        <span>Pieces</span>
                        <strong>
                          {selectedManifest.children.length} ({selectedManifest.counts.vocab} vocab)
                        </strong>
                      </div>
                      {selectedManifest.benchmark ? (
                        <>
                          <div className="packs-stat-box">
                            <span>Median Card</span>
                            <strong>
                              {countFmt.format(selectedManifest.benchmark.medianA4_32Bytes)} B
                              {selectedManifest.benchmark.qrVersionA4_32
                                ? ` · ${qrVersionText(selectedManifest.benchmark.qrVersionA4_32, "L")}`
                                : ""}
                            </strong>
                          </div>
                          <div className="packs-stat-box">
                            <span>vs. Raw DEFLATE</span>
                            <strong>
                              {(
                                selectedManifest.benchmark.medianDeflateBytes /
                                Math.max(1, selectedManifest.benchmark.medianA4_32Bytes)
                              ).toFixed(1)}
                              × smaller
                            </strong>
                          </div>
                        </>
                      ) : (
                        <div className="packs-stat-box">
                          <span>Manifest Size</span>
                          <strong>{fmtBytes(selectedManifest.manifestWireBytes)}</strong>
                        </div>
                      )}
                    </div>
                  </div>

                  <div className="packs-toolbar" role="region" aria-label="Filter child objects">
                    <div className="packs-filter-pills">
                      {KIND_FILTERS.map((f) => (
                        <button
                          key={f.id}
                          type="button"
                          className={`packs-pill${kindFilter === f.id ? " is-active" : ""}`}
                          onClick={() => setKindFilter(f.id)}
                        >
                          {f.label}
                        </button>
                      ))}
                    </div>
                    <div className="packs-filter-pills">
                      {(["all", "shared", "overlay"] as const).map((sc) => (
                        <button
                          key={sc}
                          type="button"
                          className={`packs-pill${scopeFilter === sc ? " is-active" : ""}`}
                          onClick={() => setScopeFilter(sc)}
                        >
                          {sc === "all" ? "All scopes" : sc === "shared" ? "Shared" : "Pack-specific"}
                        </button>
                      ))}
                      <input
                        type="search"
                        className="packs-search-input"
                        placeholder="Filter by id, URI, or hash…"
                        aria-label="Filter child objects"
                        value={searchQuery}
                        onChange={(e) => setSearchQuery(e.target.value)}
                      />
                    </div>
                  </div>

                  <div className="packs-dag-list">
                    {filteredChildren.length === 0 ? (
                      <div className="packs-manifest-card">
                        No child objects match the current filter.
                      </div>
                    ) : (
                      filteredChildren.map((ch) => (
                        <ChildObjectCard
                          key={`${ch.role}-${ch.order}-${ch.sha256}`}
                          child={ch}
                          obj={catalog.objects[ch.sha256]}
                          domainManifestCount={catalog.summary.domainManifestCount}
                          verifyState={verifications[ch.sha256]}
                          onVerify={verifyObjectInBrowser}
                          onSelectManifest={selectManifest}
                        />
                      ))
                    )}
                  </div>
                </section>
              </div>
            )}

            {activeTab === "sharing" && (
              <section className="packs-table-wrap" aria-label="Cross-domain atomic object sharing">
                <h2>Atomic Object Deduplication Across All {catalog.summary.domainManifestCount} Manifests</h2>
                <p>
                  Without content addressing, shipping all {catalog.summary.domainManifestCount} Packs
                  would require <strong>{fmtBytesDecimal(catalog.summary.unsharedNaiveBytes)}</strong>.
                  With flat <code>MKV1</code> manifests pointing to shared atomic CodeSystems, the entire store
                  deduplicates to <strong>{fmtBytesDecimal(catalog.summary.totalUniqueBytes)}</strong> — saving{" "}
                  <strong>{fmtBytesDecimal(catalog.summary.dedupSavedBytes)}</strong> (
                  <strong>{catalog.summary.dedupFactor}×</strong> reduction).
                </p>
                <table className="packs-table">
                  <thead>
                    <tr>
                      <th>Kind</th>
                      <th>Object ID</th>
                      <th>Reuse</th>
                      <th className="num">Compressed Size</th>
                      <th className="num">Dedup Saved</th>
                      <th>Verify</th>
                    </tr>
                  </thead>
                  <tbody>
                    {sharedRanked.map((obj) => {
                      const pct = Math.round((obj.sharedCount / catalog.summary.domainManifestCount) * 100);
                      const saved = Math.max(0, (obj.sharedCount - 1) * obj.wireBytes);
                      return (
                        <tr key={obj.sha256}>
                          <td>
                            <span className={`packs-kind-badge kind-${obj.kind}`}>{pieceKindName(obj.kind)}</span>
                          </td>
                          <td>
                            <strong title={obj.sha256}>
                              <code>{obj.id}</code>
                            </strong>
                            {obj.details?.systems?.[0] && (
                              <div style={{ fontSize: "0.76rem", color: "var(--fg-3)" }}>
                                {obj.details.systems[0].uri}
                                {obj.details.systems[0].releaseVersion
                                  ? ` · v${obj.details.systems[0].releaseVersion}`
                                  : ""}
                              </div>
                            )}
                          </td>
                          <td>
                            <span className="packs-bar-track" aria-hidden="true">
                              <span className="packs-bar-fill" style={{ width: `${pct}%` }} />
                            </span>
                            <span className="mono" style={{ fontSize: "0.8rem" }}>
                              {obj.sharedCount}/{catalog.summary.domainManifestCount}
                            </span>
                          </td>
                          <td className="num">{fmtBytes(obj.wireBytes)}</td>
                          <td className="num">{saved > 0 ? fmtBytesDecimal(saved) : "—"}</td>
                          <td>
                            <VerifyButton
                              sha256={obj.sha256}
                              state={verifications[obj.sha256]}
                              onVerify={verifyObjectInBrowser}
                            />
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </section>
            )}

            {activeTab === "benchmarks" && (
              <section className="packs-table-wrap" aria-label="14-domain FHIR Codec benchmark matrix">
                <h2>14-Domain Compression &amp; Latency Benchmarks</h2>
                <p>
                  Median lossless card bytes across all 14 clinical domains using the single{" "}
                  {catalog.summary.decoderWasmBrotliBytes
                    ? fmtBytes(catalog.summary.decoderWasmBrotliBytes)
                    : "~226 KiB"}{" "}
                  Brotli FHIR Codec decoder and read-only Packs, compared against standard FHIR JSON and
                  raw DEFLATE.
                </p>
                <table className="packs-table">
                  <thead>
                    <tr>
                      <th>Domain</th>
                      <th className="num">Overlay</th>
                      <th className="num">FHIR JSON</th>
                      <th className="num">Raw DEFLATE</th>
                      <th className="num">SHC2 Card (32B)</th>
                      <th className="num">QR Version</th>
                      <th className="num">vs. DEFLATE</th>
                      <th className="num">Enc / Dec ms</th>
                    </tr>
                  </thead>
                  <tbody>
                    {benchmarkManifests.map((m) => {
                      const b = m.benchmark!;
                      const vsDeflate =
                        b.medianA4_32Bytes > 0 ? b.medianDeflateBytes / b.medianA4_32Bytes : 1;
                      return (
                        <tr key={m.domain}>
                          <td>
                            <button
                              type="button"
                              style={{
                                background: "none",
                                border: "none",
                                padding: 0,
                                color: "var(--brand)",
                                fontFamily: "var(--font-mono)",
                                fontWeight: 600,
                                cursor: "pointer",
                                textDecoration: "underline",
                              }}
                              onClick={() => {
                                selectManifest(m.domain);
                                setActiveTab("dag");
                              }}
                            >
                              {m.domain}
                            </button>
                            <div style={{ fontSize: "0.74rem", color: "var(--fg-3)" }}>
                              n={b.sampleCount} · alias {b.alias}
                            </div>
                          </td>
                          <td className="num">{b.overlayKb.toFixed(1)} KB</td>
                          <td className="num">{fmtBytesDecimal(b.medianFhirBytes)}</td>
                          <td className="num">{countFmt.format(b.medianDeflateBytes)} B</td>
                          <td className="num">
                            <strong>{countFmt.format(b.medianA4_32Bytes)} B</strong>
                          </td>
                          <td className="num">
                            {b.qrVersionA4_32 ? qrVersionText(b.qrVersionA4_32, "L") : "Link"}
                          </td>
                          <td className="num">
                            <span className="packs-win-chip">{vsDeflate.toFixed(1)}× smaller</span>
                          </td>
                          <td className="num">
                            {b.encMsMedian.toFixed(1)} / {b.decMsMedian.toFixed(2)} ms
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </section>
            )}

            <section
              style={{
                marginTop: "1.75rem",
                padding: "0.95rem 1.15rem",
                border: "1px solid var(--line)",
                borderRadius: "10px",
                background: "var(--surface)",
                display: "flex",
                flexWrap: "wrap",
                alignItems: "center",
                justifyContent: "space-between",
                gap: "0.75rem",
                fontSize: "0.9rem",
              }}
              aria-label="Raw bytes codec note"
            >
              <div>
                <strong>Need uncompressed pass-through without a Pack?</strong> Use the built-in{" "}
                <code>raw</code> codec (ID 1) for plain files or verbatim UTF-8 FHIR JSON with zero WebAssembly.
              </div>
              <div style={{ display: "flex", gap: "0.5rem" }}>
                <a className="button small" href="../../codecs/raw/">
                  Raw Bytes (id 1) →
                </a>
                <a className="button small" href="../../spec/fhir-codec/extending/">
                  Author a Pack →
                </a>
              </div>
            </section>
          </>
        )}
      </div>
    </SiteLayout>
  );
}
