/**
 * ProfilesPage.tsx — declarative React 19 SSR pages for the closed FHIR R4 profile catalog:
 *   - /profiles/                     Platform hub featuring all discovered FSH closed-profile codecs
 *   - /codecs/<name>/profiles/       Auto-discovered FSH closed profile suites (StructureDefinitions + ValueSets + FSH)
 */
import { Fragment } from "react";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { renderToStaticMarkup } from "react-dom/server";
import { REPO, renderStaticPageHtml } from "../../components/SiteLayout.tsx";
import { CodecTabs } from "./CodecsPage.tsx";
import { EXTENSION_SPECS, loadCodecManifest, REPO_ROOT } from "../../../tools/codec-catalog.ts";
import {
  baseIgList,
  formatBaseIgLabel,
  type CodecProfilesManifest,
} from "../../../tools/check-profiles.ts";
import { highlightCode } from "../../../site/highlight.ts";
import { PAGE_NAMES } from "../../../site/shared/terms.ts";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Json = any;
const BASE = "https://lab.smarthealth.cards/";

export interface ParsedStructureDefinition {
  file: string;
  id: string;
  name: string;
  title: string;
  description: string;
  url: string;
  kind: string;
  type: string;
  baseDefinition: string;
  invariants: { key: string; human: string; expression: string }[];
}

export interface ParsedValueSet {
  file: string;
  id: string;
  title: string;
  description: string;
  url: string;
  conceptCount: number;
}

export interface FshSourceFile {
  name: string;
  lines: number;
  bytes: number;
  text: string;
}

export interface DiscoveredFshProfileCodec {
  codec: string;
  codecTitle: string;
  profilesDir: string;
  manifestText: string;
  manifest: CodecProfilesManifest;
  baseIgs: string[];
  baseIgLabel: string;
  bundleType: string;
  hasFromBundle: boolean;
  fshFiles: FshSourceFile[];
  structureDefinitions: ParsedStructureDefinition[];
  valueSets: ParsedValueSet[];
  bundleSd: ParsedStructureDefinition | null;
  closedBundleId: string;
  profileCount: number;
  resourceProfileCount: number;
  datatypeProfileCount: number;
  valueSetCount: number;
  fshCount: number;
  resourceFiles: { file: string; text: string; json: Json }[];
}

function shortBaseName(url: string): string {
  const parts = url.split("/");
  return parts[parts.length - 1] ?? url;
}

function codecDisplayTitle(codec: string): string {
  const spec = EXTENSION_SPECS.find((s) => s.name === codec);
  if (spec) return spec.title;
  if (codec === "cycle-log") return "Menstrual Cycle & Health Log";
  if (codec === "fhir-generic") return "Universal FHIR Bundle";
  return codec;
}

/**
 * Auto-discovers every codec with `codecs/<name>/profiles/profiles.json`, reading its
 * manifest, `input/fsh/*.fsh` sources, and compiled `fsh-generated/resources/*.json`
 * StructureDefinitions & ValueSets, sorted deterministically by codec name.
 */
export function discoverFshProfileCodecs(rootDir: string = REPO_ROOT): DiscoveredFshProfileCodec[] {
  const codecsDir = join(rootDir, "codecs");
  if (!existsSync(codecsDir)) return [];

  const discovered: DiscoveredFshProfileCodec[] = [];
  for (const name of readdirSync(codecsDir).sort()) {
    const profilesDir = join(codecsDir, name, "profiles");
    const manifestPath = join(profilesDir, "profiles.json");
    if (!existsSync(manifestPath)) continue;

    const manifestText = readFileSync(manifestPath, "utf8");
    const manifest = JSON.parse(manifestText) as CodecProfilesManifest;
    const codec = manifest.codec || name;
    const baseIgs = baseIgList(manifest);
    const baseIgLabel = formatBaseIgLabel(manifest);

    const fshDir = join(profilesDir, "input/fsh");
    const fshFiles: FshSourceFile[] = [];
    if (existsSync(fshDir)) {
      for (const f of readdirSync(fshDir)
        .filter((x) => x.endsWith(".fsh"))
        .sort()) {
        const text = readFileSync(join(fshDir, f), "utf8");
        fshFiles.push({
          name: f,
          lines: text.split("\n").length,
          bytes: Buffer.byteLength(text, "utf8"),
          text,
        });
      }
    }

    const resourcesDir = join(profilesDir, manifest.resourcesDir);
    const structureDefinitions: ParsedStructureDefinition[] = [];
    const valueSets: ParsedValueSet[] = [];
    const resourceFiles: { file: string; text: string; json: Json }[] = [];

    if (existsSync(resourcesDir)) {
      for (const f of readdirSync(resourcesDir)
        .filter((x) => x.endsWith(".json"))
        .sort()) {
        const text = readFileSync(join(resourcesDir, f), "utf8");
        const json = JSON.parse(text) as Json;
        resourceFiles.push({ file: f, text, json });

        if (json.resourceType === "StructureDefinition" && typeof json.id === "string") {
          const rootEl = (json.differential?.element ?? []).find((e: Json) => e.id === json.type);
          const invariants = Array.isArray(rootEl?.constraint)
            ? rootEl.constraint.map((c: Json) => ({
                key: String(c.key ?? ""),
                human: String(c.human ?? ""),
                expression: String(c.expression ?? ""),
              }))
            : [];
          structureDefinitions.push({
            file: f,
            id: json.id,
            name: String(json.name ?? json.id),
            title: String(json.title ?? json.name ?? json.id),
            description: String(json.description ?? ""),
            url: String(json.url ?? `${BASE}StructureDefinition/${json.id}`),
            kind: String(json.kind ?? "resource"),
            type: String(json.type ?? ""),
            baseDefinition: String(json.baseDefinition ?? ""),
            invariants,
          });
        } else if (json.resourceType === "ValueSet" && typeof json.id === "string") {
          const conceptCount = (json.compose?.include ?? []).reduce(
            (acc: number, inc: Json) => acc + (Array.isArray(inc.concept) ? inc.concept.length : 0),
            0,
          );
          valueSets.push({
            file: f,
            id: json.id,
            title: String(json.title ?? json.name ?? json.id),
            description: String(json.description ?? ""),
            url: String(json.url ?? `${BASE}ValueSet/${json.id}`),
            conceptCount,
          });
        }
      }
    }

    const bundleSd =
      structureDefinitions.find((s) => s.url === manifest.closedBundleProfile) ??
      structureDefinitions.find((s) => s.type === "Bundle") ??
      null;
    const closedBundleId = bundleSd?.id ?? shortBaseName(manifest.closedBundleProfile);
    const codecMeta = loadCodecManifest(codec);
    const bundleType = manifest.expectedBundleType ?? codecMeta?.bundleType ?? "collection";
    const hasFromBundle = existsSync(join(codecsDir, codec, "from-bundle.ts"));
    const datatypeProfileCount = structureDefinitions.filter(
      (sd) => sd.kind === "complex-type",
    ).length;

    discovered.push({
      codec,
      codecTitle: codecDisplayTitle(codec),
      profilesDir,
      manifestText,
      manifest,
      baseIgs,
      baseIgLabel,
      bundleType,
      hasFromBundle,
      fshFiles,
      structureDefinitions,
      valueSets,
      bundleSd,
      closedBundleId,
      profileCount: structureDefinitions.length,
      resourceProfileCount: structureDefinitions.length - datatypeProfileCount,
      datatypeProfileCount,
      valueSetCount: valueSets.length,
      fshCount: fshFiles.length,
      resourceFiles,
    });
  }

  return discovered.sort((a, b) => a.codec.localeCompare(b.codec));
}

function fshProfileGroup(sd: ParsedStructureDefinition, hasComposition: boolean): string {
  if (sd.type === "Bundle" || sd.type === "Composition") {
    return hasComposition ? "Document & Composition" : "Bundle";
  }
  if (sd.kind === "complex-type") return "Closed Datatypes";
  if (sd.type === "Observation") return "Observations";
  return "Clinical Resources";
}

function bundleKindLabel(bundleType: string): string {
  if (bundleType === "document") return "Document Bundle";
  if (bundleType === "collection") return "Collection Bundle";
  return `${bundleType} Bundle`;
}

function JoinedCodeList({ items, sep }: { items: string[]; sep: string }) {
  return (
    <>
      {items.map((item, i) => (
        <Fragment key={item}>
          {i > 0 && sep}
          <code>{item}</code>
        </Fragment>
      ))}
    </>
  );
}

function CodeBlock({
  code,
  lang,
  filename,
  className,
  copyable = true,
}: {
  code: string;
  lang?: string;
  filename?: string;
  className?: string;
  copyable?: boolean;
}) {
  const { html, lang: resolvedLang, label } = highlightCode(code, lang);
  const trimmedFilename = filename?.trim() ?? "";
  const hasLabel = Boolean(trimmedFilename || label);
  const cls = [
    "codeblock",
    `lang-${resolvedLang}`,
    !hasLabel ? "code-plain" : "",
    className?.trim() ?? "",
  ]
    .filter(Boolean)
    .join(" ");

  return (
    <div className={cls}>
      {(hasLabel || copyable) && (
        <div className={`code-head${!hasLabel ? " code-head-plain" : ""}`}>
          {hasLabel && (
            <span className="code-label">
              {trimmedFilename && <span className="code-file">{trimmedFilename}</span>}
              {label && (
                <span className={`code-lang${!trimmedFilename ? " code-lang-only" : ""}`}>
                  {label}
                </span>
              )}
            </span>
          )}
          {copyable && (
            <button type="button" className="code-copy" aria-label="Copy code">
              <svg
                className="ico-copy"
                width="13"
                height="13"
                viewBox="0 0 16 16"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.5"
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden="true"
              >
                <rect x="5.5" y="5.5" width="8" height="8" rx="1.5" />
                <path d="M3.5 10.5H3a1.5 1.5 0 0 1-1.5-1.5V3A1.5 1.5 0 0 1 3 1.5h6A1.5 1.5 0 0 1 10.5 3v.5" />
              </svg>
              <span className="code-copy-lbl">Copy</span>
            </button>
          )}
        </div>
      )}
      <pre tabIndex={0}>
        <code
          className={
            resolvedLang && resolvedLang !== "text" ? `language-${resolvedLang}` : undefined
          }
          dangerouslySetInnerHTML={{ __html: html }}
        />
      </pre>
    </div>
  );
}

export function FshProfilesContent({ discovered }: { discovered: DiscoveredFshProfileCodec }) {
  const {
    codec,
    manifest,
    baseIgs,
    baseIgLabel,
    bundleType,
    hasFromBundle,
    fshFiles,
    structureDefinitions: sds,
    valueSets: vss,
    bundleSd,
    closedBundleId,
  } = discovered;

  const bundleInvariants = bundleSd?.invariants ?? [];
  const hasComposition = sds.some((sd) => sd.type === "Composition");
  const bundleGroup = hasComposition ? "Document & Composition" : "Bundle";
  const groupOrder = [bundleGroup, "Clinical Resources", "Observations", "Closed Datatypes"];

  const groupedProfiles = groupOrder
    .map((group) => {
      const items = sds
        .filter((sd) => fshProfileGroup(sd, hasComposition) === group)
        .sort((a, b) => {
          if (a.type === "Bundle" && b.type !== "Bundle") return -1;
          if (b.type === "Bundle" && a.type !== "Bundle") return 1;
          return a.id.localeCompare(b.id);
        });
      return { group, items };
    })
    .filter((g) => g.items.length > 0);

  const checkCommands = `# 5-stage design-time gate: SUSHI -> Validator >= 7.0 defs -> pos/neg fixtures -> strict fromBundle -> WASM round-trip
FHIR_VALIDATOR_JAR=/path/to/validator_cli.jar bun run profiles:check ${codec}

# Full compile + offline + live tx.fhir.org check (${baseIgLabel})
FHIR_VALIDATOR_JAR=/path/to/validator_cli.jar bun tools/check-profiles.ts ${codec} --compile --tx online`;

  return (
    <>
      <nav className="crumbs" aria-label="Breadcrumb">
        <ol>
          <li>
            <a href="../../">{PAGE_NAMES.codecs}</a>
          </li>
          <li>
            <a href="../">{codec}</a>
          </li>
          <li aria-current="page">{PAGE_NAMES.profiles}</li>
        </ol>
      </nav>
      <CodecTabs name={codec} active="profiles" base="../" />

      <div className="pagehead">
        <div className="codec-head-tags">
          <span className="tag">FSH / SUSHI</span>
          {baseIgs.length > 0 ? (
            baseIgs.map((ig) => (
              <span key={ig} className="tag">
                Parent: <code>{ig}</code>
              </span>
            ))
          ) : (
            <span className="tag">
              Parent: <code>FHIR R4 ({manifest.fhirVersion})</code>
            </span>
          )}
          <span className="tag">{sds.length} StructureDefinitions</span>
          {vss.length > 0 && <span className="tag">{vss.length} ValueSets</span>}
        </div>
        <h1>
          <code>{codec}</code> FHIR Profiles
        </h1>
        <p className="lede">
          {baseIgs.length > 0 ? (
            <>
              Closed FHIR R4 profiles derived from <JoinedCodeList items={baseIgs} sep=" and " />.
              They specify the exact {bundleKindLabel(bundleType)} fields preserved losslessly by{" "}
              <code>{codec}.wasm</code>.
            </>
          ) : (
            <>
              Closed FHIR R4 profiles built on base FHIR {manifest.fhirVersion}. They specify the
              exact {bundleKindLabel(bundleType)} fields preserved losslessly by{" "}
              <code>{codec}.wasm</code>.
            </>
          )}
        </p>
        <dl className="facts">
          <div>
            <dt>Closed Bundle Profile</dt>
            <dd>
              <a href={`../../../StructureDefinition/${closedBundleId}.json`}>
                <code>{manifest.closedBundleProfile}</code>
              </a>
            </dd>
          </div>
          <div>
            <dt>{manifest.baseBundleProfile ? "Upstream Base Profile" : "Upstream Base"}</dt>
            <dd>
              {manifest.baseBundleProfile ? (
                <>
                  <code>{manifest.baseBundleProfile}</code>
                  {baseIgs.length > 0 && (
                    <>
                      {" "}
                      (<JoinedCodeList items={baseIgs} sep=" · " />)
                    </>
                  )}
                </>
              ) : baseIgs.length > 0 ? (
                <>
                  <JoinedCodeList items={baseIgs} sep=" · " /> (resource profiles on FHIR{" "}
                  {manifest.fhirVersion} <code>Bundle</code>)
                </>
              ) : (
                <>
                  Base FHIR R4 (<code>{manifest.fhirVersion}</code>)
                </>
              )}
            </dd>
          </div>
          <div>
            <dt>Manifest &amp; Sources</dt>
            <dd>
              <a href="profiles.json">
                <code>profiles.json</code>
              </a>
              {fshFiles.map((f) => (
                <Fragment key={f.name}>
                  {" "}
                  ·{" "}
                  <a href={`input/fsh/${f.name}`}>
                    <code>{f.name}</code>
                  </a>
                </Fragment>
              ))}{" "}
              · <a href={`${REPO}/tree/main/codecs/${codec}/profiles`}>Source on GitHub</a>
            </dd>
          </div>
          <div>
            <dt>Directory</dt>
            <dd>
              Also featured on the <a href="../../../profiles/">platform FHIR profiles directory</a>{" "}
              · see{" "}
              <a href="../../../build/codec/#closed-profiles">
                closed-profile authoring methodology
              </a>
            </dd>
          </div>
        </dl>
      </div>

      <section id="contract">
        <h2>The closed-profile contract</h2>
        <div className="prose">
          <p>
            Any FHIR R4 {bundleKindLabel(bundleType)} conforming to{" "}
            <code>{manifest.closedBundleProfile}</code> is guaranteed to:
          </p>
          <ol className="dense">
            <li>
              {manifest.baseBundleProfile ? (
                <>
                  Conform simultaneously to upstream <code>{manifest.baseBundleProfile}</code>
                  {baseIgs.length > 0 && (
                    <>
                      {" "}
                      (<JoinedCodeList items={baseIgs} sep=", " />)
                    </>
                  )}
                  .
                </>
              ) : baseIgs.length > 0 ? (
                <>
                  Conform simultaneously to FHIR {manifest.fhirVersion} and the upstream resource
                  profiles from <JoinedCodeList items={baseIgs} sep=" and " />.
                </>
              ) : (
                <>
                  Conform cleanly to base FHIR R4 (<code>{manifest.fhirVersion}</code>) with zero
                  unmodeled elements or unwhitelisted extensions.
                </>
              )}
            </li>
            <li>
              {hasFromBundle ? (
                <>
                  Project through{" "}
                  <a href="../from-bundle.ts.txt">
                    <code>from-bundle.ts</code>
                  </a>{" "}
                  with{" "}
                  <strong>
                    zero <code>clinicalUnmapped[]</code> items
                  </strong>{" "}
                  under hybrid opt-in (automatic when <code>Bundle.meta.profile</code> declares{" "}
                  <code>{closedBundleId}</code>, or via <code>{"{ strict: true }"}</code>).
                </>
              ) : (
                <>
                  Match the exact FHIR R4 output surface emitted by <code>{codec}.wasm</code> with
                  zero unmodeled clinical fields.
                </>
              )}
            </li>
            <li>
              Round-trip cleanly through <code>{codec}.wasm</code> (<code>shc_encode</code> →{" "}
              <code>shc_decode</code>) and validate against both{" "}
              <code>{bundleSd?.name ?? closedBundleId}</code> (offline <code>-tx n/a</code>) and{" "}
              {manifest.baseBundleProfile ? (
                <>
                  base <code>{shortBaseName(manifest.baseBundleProfile)}</code>
                </>
              ) : baseIgs.length > 0 ? (
                <>
                  upstream <JoinedCodeList items={baseIgs} sep=" + " />
                </>
              ) : (
                "base FHIR R4"
              )}{" "}
              (live <code>tx.fhir.org</code>).
            </li>
          </ol>
          <p>
            Addressing (<code>Resource.id</code> and <code>Bundle.entry.fullUrl</code>) stays open
            so both external EHR <code>urn:uuid:</code> inputs and decoded <code>resource:N</code>{" "}
            outputs conform identically.
          </p>
        </div>
        <CodeBlock code={checkCommands} lang="bash" filename="Terminal" />
      </section>

      {bundleInvariants.length > 0 && (
        <section id="invariants">
          <h2>Bundle-level closure invariants ({bundleInvariants.length})</h2>
          <div
            className="tablewrap stacks"
            tabIndex={0}
            role="region"
            aria-label="Bundle closure invariants"
          >
            <table>
              <thead>
                <tr>
                  <th>Key</th>
                  <th>Requirement</th>
                  <th>FHIRPath expression</th>
                </tr>
              </thead>
              <tbody>
                {bundleInvariants.map((inv) => (
                  <tr key={inv.key}>
                    <th scope="row">
                      <code>{inv.key}</code>
                    </th>
                    <td data-label="Requirement">{inv.human}</td>
                    <td data-label="FHIRPath">
                      <code>{inv.expression}</code>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}

      <section id="profiles">
        <h2>StructureDefinitions ({sds.length})</h2>
        <p className="prose">
          Each profile JSON is published under <code>{manifest.resourcesDir}/</code> and at its
          canonical <code>StructureDefinition/&lt;id&gt;.json</code> URL:
        </p>
        <div
          className="tablewrap stacks"
          tabIndex={0}
          role="region"
          aria-label={`${codec} closed StructureDefinitions`}
        >
          <table className="profiles">
            <thead>
              <tr>
                <th>Profile ID</th>
                <th>Upstream base</th>
                <th>Scope</th>
                <th>Canonical JSON</th>
              </tr>
            </thead>
            <tbody>
              {groupedProfiles.map(({ group, items }) => (
                <Fragment key={group}>
                  <tr className="group">
                    <th colSpan={4} scope="colgroup">
                      {group} ({items.length})
                    </th>
                  </tr>
                  {items.map((sd) => (
                    <tr key={sd.id}>
                      <th scope="row">
                        <a href={`${manifest.resourcesDir}/${sd.file}`}>
                          <code>{sd.id}</code>
                        </a>
                        <span className="note" style={{ display: "block", fontWeight: 400 }}>
                          {sd.title}
                        </span>
                      </th>
                      <td data-label="Base profile">
                        <code>{shortBaseName(sd.baseDefinition)}</code>
                      </td>
                      <td data-label="Scope">{sd.description}</td>
                      <td data-label="Canonical JSON">
                        <a href={`../../../StructureDefinition/${sd.id}.json`}>
                          <code>StructureDefinition/{sd.id}.json</code>
                        </a>
                      </td>
                    </tr>
                  ))}
                </Fragment>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      {vss.length > 0 && (
        <section id="valuesets">
          <h2>Closed ValueSets ({vss.length})</h2>
          <p className="prose">
            Allowed code sets supported by <code>{codec}.wasm</code>, excluding retracted statuses
            such as <code>entered-in-error</code>:
          </p>
          <div
            className="tablewrap stacks"
            tabIndex={0}
            role="region"
            aria-label={`${codec} closed ValueSets`}
          >
            <table>
              <thead>
                <tr>
                  <th>ValueSet ID</th>
                  <th className="n">Concepts</th>
                  <th>Scope</th>
                  <th>Canonical JSON</th>
                </tr>
              </thead>
              <tbody>
                {vss.map((vs) => (
                  <tr key={vs.id}>
                    <th scope="row">
                      <a href={`${manifest.resourcesDir}/${vs.file}`}>
                        <code>{vs.id}</code>
                      </a>
                      <span className="note" style={{ display: "block", fontWeight: 400 }}>
                        {vs.title}
                      </span>
                    </th>
                    <td className="n" data-label="Concepts">
                      {vs.conceptCount}
                    </td>
                    <td data-label="Scope">{vs.description}</td>
                    <td data-label="Canonical JSON">
                      <a href={`../../../ValueSet/${vs.id}.json`}>
                        <code>ValueSet/{vs.id}.json</code>
                      </a>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}

      {fshFiles.length > 0 && (
        <section id="fsh-sources">
          <h2>FSH source files ({fshFiles.length})</h2>
          <ul className="dense prose">
            {fshFiles.map((f) => (
              <li key={f.name}>
                <a href={`input/fsh/${f.name}`}>
                  <code>input/fsh/{f.name}</code>
                </a>{" "}
                <span className="note">
                  ({f.lines} lines · {(f.bytes / 1024).toFixed(1)} KB)
                </span>
              </li>
            ))}
          </ul>
        </section>
      )}
    </>
  );
}

/**
 * Builds `/codecs/<name>/profiles/` and collects static files to publish under
 * `site/dist/codecs/<name>/profiles/` and at canonical `StructureDefinition/` & `ValueSet/` URLs.
 */
export function fshProfilesPage(discovered: DiscoveredFshProfileCodec): {
  html: string;
  body: string;
  files: { path: string; text: string }[];
  summary: DiscoveredFshProfileCodec;
} {
  const { codec, manifestText, manifest, fshFiles, resourceFiles } = discovered;

  const files: { path: string; text: string }[] = [
    { path: `codecs/${codec}/profiles/profiles.json`, text: manifestText },
  ];

  for (const f of fshFiles) {
    files.push({ path: `codecs/${codec}/profiles/input/fsh/${f.name}`, text: f.text });
  }

  for (const rf of resourceFiles) {
    files.push({
      path: `codecs/${codec}/profiles/${manifest.resourcesDir}/${rf.file}`,
      text: rf.text,
    });
    if (rf.json.resourceType === "StructureDefinition" && typeof rf.json.id === "string") {
      files.push({ path: `StructureDefinition/${rf.json.id}`, text: rf.text });
      files.push({ path: `StructureDefinition/${rf.json.id}.json`, text: rf.text });
    } else if (rf.json.resourceType === "ValueSet" && typeof rf.json.id === "string") {
      files.push({ path: `ValueSet/${rf.json.id}`, text: rf.text });
      files.push({ path: `ValueSet/${rf.json.id}.json`, text: rf.text });
    }
  }

  const content = <FshProfilesContent discovered={discovered} />;
  const body = renderToStaticMarkup(content);
  const html = renderStaticPageHtml({
    title: `${PAGE_NAMES.profiles}: ${discovered.codec} codec`,
    description: `Closed FHIR R4 profiles for ${discovered.codec} (${discovered.baseIgLabel}): ${discovered.profileCount} StructureDefinitions, ${discovered.valueSetCount} ValueSets, and FSH sources.`,
    current: "codecs",
    root: "../../../",
    mainClass: "docpage",
    children: content,
  });

  return {
    html,
    body,
    files,
    summary: discovered,
  };
}

/**
 * Platform-level /profiles/ directory featuring all auto-discovered FSH closed-profile codecs,
 * plus links to the authoring methodology and verification harness.
 */
export function profilesHubPage(opts: { fshCodecs: DiscoveredFshProfileCodec[] }): string {
  const { fshCodecs } = opts;
  const totalSuites = fshCodecs.length;
  const totalProfiles = fshCodecs.reduce((sum, c) => sum + c.profileCount, 0);
  const totalValueSets = fshCodecs.reduce((sum, c) => sum + c.valueSetCount, 0);
  const suiteNames = fshCodecs.map((c) => c.codec).join(", ");
  const kpiMethodDetail = `${fshCodecs.length} FSH / SUSHI (all domain codecs)`;

  return renderStaticPageHtml({
    title: `${PAGE_NAMES.profiles}: SMART Health Cards Lab`,
    description: `Closed FHIR R4 profile suites for ${totalSuites} codecs (${suiteNames}), with ${totalProfiles} canonical StructureDefinitions, ${totalValueSets} ValueSets, FSH sources, and design-time validation.`,
    current: "codecs",
    root: "../",
    mainClass: "docpage",
    children: (
      <>
        <div className="pagehead">
          <p className="eyebrow">SMART Health Cards Lab · Closed FHIR Profiles</p>
          <h1>Closed FHIR R4 Profiles</h1>
          <p className="lede">
            Strict FHIR R4 profiles that specify the exact clinical fields each domain codec
            preserves losslessly. Every profile is a valid subset of its upstream HL7 Implementation
            Guide and is tested to prevent silent data loss.
          </p>
          <div className="kpi-strip">
            <div className="kpi-tile">
              <span className="k">Suites</span>
              <span className="v">{totalSuites}</span>
              <span className="d">{kpiMethodDetail}</span>
            </div>
            <div className="kpi-tile">
              <span className="k">Profiles</span>
              <span className="v">{totalProfiles}</span>
              <span className="d">FSH-compiled JSON</span>
            </div>
            <div className="kpi-tile">
              <span className="k">ValueSets</span>
              <span className="v">{totalValueSets}</span>
              <span className="d">Closed bindings</span>
            </div>
          </div>
        </div>

        <section id="suites">
          <h2>Published closed-profile suites ({totalSuites} codecs)</h2>
          <div
            className="tablewrap stacks"
            tabIndex={0}
            role="region"
            aria-label="Published closed-profile suites"
          >
            <table>
              <thead>
                <tr>
                  <th>Codec</th>
                  <th>Method</th>
                  <th>Upstream IG</th>
                  <th className="n">Profiles</th>
                  <th className="n">ValueSets</th>
                  <th>Closed Bundle</th>
                  <th>Links</th>
                </tr>
              </thead>
              <tbody>
                {fshCodecs.map((c) => (
                  <tr key={c.codec}>
                    <th scope="row">
                      <a href={`../codecs/${c.codec}/profiles/`}>
                        <code>{c.codec}</code>
                      </a>
                      <span className="note" style={{ display: "block", fontWeight: 400 }}>
                        {c.codecTitle}
                      </span>
                    </th>
                    <td data-label="Method">
                      <span className="tag">FSH / SUSHI</span>
                    </td>
                    <td data-label="Upstream IG">
                      {c.baseIgs.length > 0 ? (
                        c.baseIgs.map((ig, i) => (
                          <Fragment key={ig}>
                            {i > 0 && <br />}
                            <code>{ig}</code>
                          </Fragment>
                        ))
                      ) : (
                        <code>FHIR R4 ({c.manifest.fhirVersion})</code>
                      )}
                    </td>
                    <td className="n" data-label="Profiles">
                      {c.profileCount}
                    </td>
                    <td className="n" data-label="ValueSets">
                      {c.valueSetCount}
                    </td>
                    <td data-label="Bundle profile">
                      <a href={`../StructureDefinition/${c.closedBundleId}.json`}>
                        <code>{c.closedBundleId}</code>
                      </a>
                    </td>
                    <td data-label="Links">
                      <a href={`../codecs/${c.codec}/profiles/`}>Profiles</a> ·{" "}
                      <a href={`../codecs/${c.codec}/profiles/profiles.json`}>manifest</a> ·{" "}
                      <a href={`../codecs/${c.codec}/`}>hub</a>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div className="card-grid card-grid-2" style={{ marginTop: "var(--space-5)" }}>
            {fshCodecs.map((c) => (
              <article key={c.codec} className="card-tile">
                <h3>
                  <a href={`../codecs/${c.codec}/profiles/`}>
                    <code>{c.codec}</code> — {c.codecTitle}
                  </a>{" "}
                  <span className="tag">FSH / SUSHI</span>{" "}
                  <span className="tag">
                    {c.baseIgs.length > 0 ? c.baseIgs.join(" + ") : "Base FHIR R4"}
                  </span>
                </h3>
                <p>
                  <strong>{c.profileCount} StructureDefinitions</strong>
                  {c.datatypeProfileCount > 0 &&
                    ` (${c.resourceProfileCount} resource profiles + ${c.datatypeProfileCount} closed datatypes)`}
                  {c.valueSetCount > 0 && (
                    <>
                      {" "}
                      and <strong>{c.valueSetCount} closed ValueSets</strong>
                    </>
                  )}
                  ,{" "}
                  {c.baseIgs.length > 0 ? (
                    <>
                      derived directly from <JoinedCodeList items={c.baseIgs} sep=" + " /> via FSH
                    </>
                  ) : (
                    <>
                      authored in FSH directly on base FHIR R4 (<code>{c.manifest.fhirVersion}</code>
                      )
                    </>
                  )}
                  .
                </p>
                <ul className="dense">
                  <li>
                    <b>Closed Bundle URL:</b>{" "}
                    <a href={`../StructureDefinition/${c.closedBundleId}.json`}>
                      <code>{c.closedBundleId}</code>
                    </a>
                  </li>
                  <li>
                    <b>Bundle type:</b> <code>{c.bundleType}</code> ·{" "}
                    {c.hasFromBundle ? (
                      <>
                        Strict <code>fromBundle({"{ strict: true }"})</code> opt-in verified
                      </>
                    ) : (
                      "Round-trip verified against WASM decoder output"
                    )}
                    .
                  </li>
                  <li>
                    <b>Verification:</b> <code>bun run profiles:check {c.codec}</code> (SUSHI + HL7
                    Validator 7.0+ + WASM round-trip).
                  </li>
                </ul>
                <p className="actions" style={{ margin: "var(--space-2) 0 0" }}>
                  <a className="button small primary" href={`../codecs/${c.codec}/profiles/`}>
                    Browse profiles
                  </a>{" "}
                  <a
                    className="button small"
                    href={`../codecs/${c.codec}/profiles/profiles.json`}
                  >
                    profiles.json
                  </a>{" "}
                  <a className="button small" href={`../codecs/${c.codec}/`}>
                    {c.codec} hub
                  </a>
                </p>
              </article>
            ))}
          </div>
        </section>

        <section id="methodology">
          <h2>Why closed profiles matter</h2>
          <div className="prose">
            <p>
              Domain codecs achieve high QR compression by knowing the exact shape of a clinical
              record. Closed profiles turn that contract into machine-checkable FHIR rules:
            </p>
            <ul className="dense">
              <li>
                <b>Compatible with upstream HL7 IGs:</b> Each profile derives from its upstream
                Implementation Guide (<code>Parent: &lt;UpstreamProfile&gt;</code>) and closes
                unused fields to <code>0..0</code>, so any card bundle validates cleanly against
                both the codec profile and the standard HL7 IG.
              </li>
              <li>
                <b>No silent data drops:</b> Standard FHIR Bundles still project best-effort with an
                explicit <code>clinicalUnmapped[]</code> report. Declaring the closed profile URL in{" "}
                <code>Bundle.meta.profile</code> (or passing <code>{"{ strict: true }"}</code>)
                enforces zero unmapped clinical fields.
              </li>
              <li>
                <b>Verified end-to-end before release:</b> Running{" "}
                <code>bun run profiles:check</code> compiles the FSH sources with SUSHI, checks
                positive and negative fixtures in the HL7 FHIR Validator, and verifies round-trip
                encode/decode through the codec WASM.
              </li>
            </ul>
            <p className="actions">
              <a className="button primary" href="../build/codec/#closed-profiles">
                Read the closed-profile methodology
              </a>{" "}
              <a className="button" href="../codecs/">
                Browse all codecs
              </a>
            </p>
          </div>
        </section>
      </>
    ),
  });
}
