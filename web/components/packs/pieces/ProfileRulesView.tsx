/**
 * A view piece ("profile rules", SPEC §3.6): what the Pack's FHIR profiles fix, so the card leaves it
 * out and the decoder puts it back. Each rule is shown as the members it fills in, with the template
 * operators (§3.6.8, §3.7) written out as sentences.
 */
import type { ReactNode } from "react";
import type { ViewPiece, ViewProfile } from "../../../core/packs/piece-decode.ts";
import { PieceSection, compact, num } from "./common.tsx";

type Json = unknown;
type Roles = Record<string, { resourceType: string; defaultRef?: string }>;

const shortSystem = (s: string) =>
  s.replace(/^https?:\/\//, "").replace(/^(www\.)?/, "").replace(/^terminology\.hl7\.org\/CodeSystem\//, "");

/** One Coding as `system|code "display"`. */
function CodingText({ c }: { c: Record<string, unknown> }) {
  return (
    <span className="pv-coding">
      <code>
        {c.system ? `${shortSystem(String(c.system))}|` : ""}
        {String(c.code ?? "")}
      </code>
      {c.display ? <> “{String(c.display)}”</> : null}
    </span>
  );
}

const isObj = (v: Json): v is Record<string, Json> => !!v && typeof v === "object" && !Array.isArray(v);

/** A default spec (§3.6.8) or plain value, as readable text. */
export function RuleValue({ v, roles }: { v: Json; roles: Roles }): ReactNode {
  if (Array.isArray(v)) {
    return v.map((x, i) => (
      <span key={i}>
        {i > 0 && "; "}
        <RuleValue v={x} roles={roles} />
      </span>
    ));
  }
  if (isObj(v)) {
    const keys = Object.keys(v);
    if (keys.length === 1 && keys[0]!.startsWith("$")) {
      const op = keys[0]!;
      const a = v[op] as Json;
      const argObj = isObj(a) ? a : {};
      const said = (() => {
        switch (op) {
          case "$ref": {
            const r = roles[String(a)];
            return `→ the ${String(a)}${r ? ` (${r.resourceType})` : ""}`;
          }
          case "$relRef": {
            const d = Number(a);
            return `→ the entry ${Math.abs(d)} ${d >= 0 ? "after" : "before"} this one`;
          }
          case "$relRefIfType": {
            const d = Number(argObj.delta ?? 1);
            const where = d === 1 ? "the next entry" : `the entry ${Math.abs(d)} ${d >= 0 ? "after" : "before"} this one`;
            return `→ ${where}, if it is a ${String(argObj.resourceType)}`;
          }
          case "$copyFromRole":
            return `copied from the ${String(argObj.role)}’s ${String(argObj.path)}`;
          case "$copySelf":
            return `copied from this resource’s ${String(a)}`;
          case "$allEntriesOfType":
            return `→ every ${String(a)} entry`;
          case "$entryIndexStr":
            return "this entry’s position, as text";
          case "$tableLookup":
            return `looked up in table ${String(argObj.table)} by this resource’s ${String(argObj.keyPath)}${
              argObj.field ? `, field ${String(argObj.field)}` : ""
            }`;
          default:
            return null;
        }
      })();
      if (said) return <span className="pv-op" title={`${op}: ${compact(a)}`}>{said}</span>;
    }
    if (Array.isArray(v.coding)) {
      const extra = keys.filter((k) => k !== "coding");
      return (
        <>
          {(v.coding as Record<string, unknown>[]).map((c, i) => (
            <span key={i}>
              {i > 0 && ", "}
              <CodingText c={c} />
            </span>
          ))}
          {extra.length > 0 && <span className="pi-muted"> + {compact(Object.fromEntries(extra.map((k) => [k, v[k]])))}</span>}
        </>
      );
    }
    if (typeof v.code === "string" && (typeof v.system === "string" || typeof v.display === "string")) {
      return <CodingText c={v} />;
    }
    return <code className="pv-json">{compact(v, 300)}</code>;
  }
  return <code>{typeof v === "string" ? v : JSON.stringify(v)}</code>;
}

/** A selector (§3.7.2) as a short phrase. */
function selectorText(sel: Json): string {
  if (!isObj(sel)) return compact(sel);
  const parts: string[] = [];
  const types = sel.resourceType ? [String(sel.resourceType)] : Array.isArray(sel.resourceTypeIn) ? (sel.resourceTypeIn as string[]) : [];
  parts.push(types.length ? types.join(" or ") : "Any resource");
  const sys = sel.system ? `${shortSystem(String(sel.system))}|` : "";
  if (sel.code) parts.push(`with code ${sys}${String(sel.code)}`);
  if (Array.isArray(sel.codeIn) && sel.codeIn.length) parts.push(`with code ${sys}${(sel.codeIn as string[]).join(", ")}`);
  if (sel.profile) parts.push(`with profile ${String(sel.profile)}`);
  if (isObj(sel.when)) {
    for (const [p, c] of Object.entries(sel.when)) {
      if (isObj(c) && Array.isArray(c.$in)) parts.push(`where ${p} is one of ${(c.$in as unknown[]).map(String).join(", ")}`);
      else if (isObj(c) && typeof c.$exists === "boolean") parts.push(`where ${p} is ${c.$exists ? "present" : "absent"}`);
      else parts.push(`where ${p} = ${compact(c)}`);
    }
  }
  return parts.join(", ");
}

function matchText(m: Json): string {
  if (!isObj(m)) return "";
  const parts: string[] = [];
  if (m.bundleProfile) parts.push(`the Bundle has profile ${String(m.bundleProfile)}`);
  if (m.anyEntryProfile) parts.push(`an entry has profile ${String(m.anyEntryProfile)}`);
  if (isObj(m.anyEntryCode)) parts.push(`an entry is ${selectorText(m.anyEntryCode).replace(/^Any resource/, "any resource")}`);
  if (m.always) parts.push("always");
  return parts.length ? parts.join(", or ") : "never chosen automatically";
}

function Members({ entries, roles }: { entries: [string, Json][]; roles: Roles }) {
  return (
    <dl className="pv-members">
      {entries.map(([k, v]) => (
        <div key={k}>
          <dt>
            <code>{k}</code>
          </dt>
          <dd>
            <RuleValue v={v} roles={roles} />
          </dd>
        </div>
      ))}
    </dl>
  );
}

function ResourceRules({ rules, roles }: { rules: Record<string, Json>[]; roles: Roles }) {
  return (
    <PieceSection
      title="Filled in on each resource"
      count={rules.length}
      note="For each entry, the first rule whose selector matches predicts these members; the card says, member by member, which predictions hold, and sends only the rest."
    >
      <ol className="pv-rules">
        {rules.map((r, i) => {
          const members: [string, Json][] = [];
          if (r.defaultMetaProfile) members.push(["meta.profile", r.defaultMetaProfile]);
          if (r.defaultIdPattern) members.push(["id", `pattern ${String(r.defaultIdPattern)}`]);
          if (isObj(r.defaults)) members.push(...Object.entries(r.defaults));
          const nested = [...Object.entries(isObj(r.sliceDefaults) ? r.sliceDefaults : {}), ...Object.entries(isObj(r.nestedDefaults) ? r.nestedDefaults : {})];
          for (const [path, sub] of nested) {
            if (isObj(sub)) for (const [k, v] of Object.entries(sub)) members.push([`${path}.${k}`, v]);
          }
          return (
            <li key={i} className="pv-rule">
              <p className="pv-rule-head">{selectorText(r.selector)}</p>
              {members.length ? <Members entries={members} roles={roles} /> : <p className="pi-muted">Nothing predicted.</p>}
            </li>
          );
        })}
      </ol>
    </PieceSection>
  );
}

function Profile({ p }: { p: ViewProfile }) {
  const roles = (isObj(p.roles) ? p.roles : {}) as Roles;
  const rules = (Array.isArray(p.resourceRules) ? p.resourceRules : []) as Record<string, Json>[];
  const bd = isObj(p.bundleDefaults) ? p.bundleDefaults : {};
  const st = isObj(p.sectionTemplates) ? p.sectionTemplates : null;
  const sections = st && Array.isArray(st.sections) ? (st.sections as Record<string, Json>[]) : [];
  const prefixes = st && isObj(st.emptyTextPrefixByCode) ? st.emptyTextPrefixByCode : {};
  const tables = (Array.isArray(p.indexedTables) ? p.indexedTables : []) as Record<string, Json>[];
  const companions = (Array.isArray(p.companionViews) ? p.companionViews : []) as Record<string, Json>[];
  const sort = isObj(p.entrySort) ? p.entrySort : null;
  const bdEntries: [string, Json][] = Object.entries(bd).map(([k, v]) => {
    if (k === "metaProfile") return ["meta.profile", v];
    if (k === "timestampCopyFrom" && isObj(v)) return ["timestamp", `copied from entry ${String(v.entryIndex)}’s ${String(v.path)}`];
    return [k, v];
  });

  return (
    <div className="pv-profile">
      <h3 className="pv-profile-head">
        <code>{p.id}</code>
      </h3>
      <p className="pv-note">
        The encoder uses this profile {matchText(p.match) === "always" ? "for every Bundle" : `when ${matchText(p.match)}`}; the
        card then carries its number, and the decoder never re-checks the condition.
      </p>

      {Object.keys(roles).length > 0 && (
        <PieceSection title="Roles" count={Object.keys(roles).length} note="Names the rules use for the record’s key resources: the first entry of each type, or the default reference.">
          <dl className="pv-members">
            {Object.entries(roles).map(([name, r]) => (
              <div key={name}>
                <dt>
                  <code>{name}</code>
                </dt>
                <dd>
                  the first {r.resourceType}
                  {r.defaultRef && <span className="pi-muted"> (else {r.defaultRef})</span>}
                </dd>
              </div>
            ))}
          </dl>
        </PieceSection>
      )}

      {rules.length > 0 && <ResourceRules rules={rules} roles={roles} />}

      {bdEntries.length > 0 && (
        <PieceSection title="Filled in on the Bundle" count={bdEntries.length}>
          <Members entries={bdEntries} roles={roles} />
        </PieceSection>
      )}

      {sections.length > 0 && st && (
        <PieceSection
          title="Document sections"
          count={sections.length}
          note={
            <>
              Section titles, displays and generated narrative the decoder can write back from a few flag bits per
              section (codes from <code>{String(st.system ?? "")}</code>).
            </>
          }
        >
          <div className="pi-tablewrap" tabIndex={0} role="region" aria-label="Sections">
            <table className="pi-table">
              <thead>
                <tr>
                  <th>Code</th>
                  <th>Title</th>
                  <th>Display</th>
                  <th>Empty-section noun</th>
                </tr>
              </thead>
              <tbody>
                {sections.map((s) => (
                  <tr key={String(s.code)}>
                    <th scope="row">
                      <code className="pi-id">{String(s.code)}</code>
                    </th>
                    <td>{String(s.title ?? "")}</td>
                    <td>{String(s.display ?? "")}</td>
                    <td>{s.emptyNoun ? String(s.emptyNoun) : ""}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {Object.keys(prefixes).length > 0 && (
            <p className="pv-note">
              An empty section&apos;s text is a prefix chosen by its empty reason, then the noun:{" "}
              {Object.entries(prefixes)
                .map(([code, pre]) => `${code} → “${String(pre)}…”`)
                .join(", ")}
              .
            </p>
          )}
        </PieceSection>
      )}

      {tables.length > 0 && (
        <PieceSection
          title="Entries rebuilt from a table"
          count={tables.length}
          note="A family of entries, one per key of a fixed list (a tooth, a site), sent as columns of values and rebuilt from a template."
        >
          {tables.map((t) => (
            <div key={String(t.id)} className="pv-system">
              <p className="pv-system-head">
                <code>{String(t.id)}</code>
                <span className="pi-muted">
                  {" "}
                  · {num.format(Array.isArray(t.keys) ? t.keys.length : 0)} keys from table {String(t.table)}
                </span>
              </p>
              <ul className="pv-list">
                {(Array.isArray(t.layers) ? (t.layers as Record<string, Json>[]) : []).map((l) => (
                  <li key={String(l.id)}>
                    <code>{String(l.id)}</code>: {selectorText(l.selector)}, {l.sparse ? "any number per key" : "at most one per key"}
                    {Array.isArray(l.columns) && l.columns.length > 0 && (
                      <span className="pi-sub">
                        columns:{" "}
                        {(l.columns as Record<string, Json>[]).map((c) => `${String(c.name)} (${String(c.kind).replace(/_/g, " ")})`).join(", ")}
                      </span>
                    )}
                  </li>
                ))}
              </ul>
            </div>
          ))}
        </PieceSection>
      )}

      {companions.length > 0 && (
        <PieceSection
          title="Entries implied by another entry"
          count={companions.length}
          note="An entry fully determined by another entry plus a table row is left out and rebuilt next to its source."
        >
          <ul className="pv-list">
            {companions.map((c) => (
              <li key={String(c.id)}>
                <code>{String(c.id)}</code>: from {selectorText(c.sourceSelector)}, keyed by {String(c.keyPath)} in table{" "}
                {String(c.table)}
              </li>
            ))}
          </ul>
        </PieceSection>
      )}

      {sort && (
        <PieceSection title="Entry order" note="The usual order of entries, so a card in that order needs no order of its own.">
          <p className="pv-note">
            {isObj(sort.rtBuckets) &&
              `By type: ${Object.entries(sort.rtBuckets)
                .sort((a, b) => Number(a[1]) - Number(b[1]))
                .map(([t]) => t)
                .join(", ")}. `}
            {Array.isArray(sort.datePaths) && sort.datePaths.length > 0 && `Then by date (${(sort.datePaths as string[]).join(", ")}). `}
            {sort.rankTable ? `Ties ranked by table ${String(sort.rankTable)}.` : ""}
          </p>
        </PieceSection>
      )}
    </div>
  );
}

export function ProfileRulesView({ piece }: { piece: ViewPiece }) {
  const profiles = piece.obj.profiles ?? [];
  return (
    <>
      <p className="pv-note">
        The decoder rebuilds in this order: resource members, then the Bundle’s, then section text, then entries rebuilt
        from tables, then implied entries, then entry order and <code>fullUrl</code>s.
        {profiles.length > 1 && ` This piece has ${profiles.length} profiles; a card names the one it uses.`}
      </p>
      {profiles.map((p) => (
        <Profile key={p.id} p={p} />
      ))}
    </>
  );
}
