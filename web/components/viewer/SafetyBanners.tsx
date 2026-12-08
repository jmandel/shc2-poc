import type { ResolvedPlugin } from "../../core/viewer/renderers.ts";
import { extractBundleSafetyAlerts, isSubsettedBundle } from "../../core/viewer/state.ts";

export function SubsettedBanner({
  bundle,
  hasLinkedRecord,
  skip,
}: {
  bundle: any;
  hasLinkedRecord: boolean;
  skip?: boolean;
}) {
  if (skip || !isSubsettedBundle(bundle)) return null;
  return (
    <div className="subsetted-banner" role="status">
      <span className="tag subsetted-pill">PARTIAL SUMMARY</span>
      <span>
        Some entries or details from the original record may be omitted or summarized (
        <code>SUBSETTED</code>).
        {hasLinkedRecord
          ? " Open the linked record above or check the source EHR for the complete record."
          : " Check the source EHR for the complete record."}
      </span>
    </div>
  );
}

export function BundleSafetyBanners({
  bundle,
  skipFlags,
  skipDenyConsents,
  directivesHref,
}: {
  bundle: any;
  skipFlags?: boolean;
  skipDenyConsents?: boolean;
  directivesHref?: string;
}) {
  const { flags, denyConsents } = extractBundleSafetyAlerts(bundle, {
    skipFlags,
    skipDenyConsents,
  });

  if (flags.length === 0 && denyConsents.length === 0) return null;

  return (
    <>
      {flags.length > 0 && (
        <div className="safety-flag-banner" role="alert">
          <div className="safety-banner-head">
            <span className="tag safety-flag-pill">
              CLINICAL {flags.length === 1 ? "FLAG" : `FLAGS (${flags.length})`}
            </span>
          </div>
          <ul className="safety-list">
            {flags.map((f, i) => (
              <li key={i}>
                <strong>{f.text}</strong>
                {f.suffix && <span className="safety-meta"> ({f.suffix})</span>}
              </li>
            ))}
          </ul>
        </div>
      )}

      {denyConsents.length > 0 && (
        <div className="safety-deny-banner" role="note">
          <span className="tag safety-deny-pill">
            ⊘ ACCESS / CARE RESTRICTIONS ({denyConsents.length})
          </span>
          <span>
            {denyConsents.join(" · ")}
            {directivesHref && (
              <>
                {" "}
                — <a href={directivesHref}>view directives</a>
              </>
            )}
          </span>
        </div>
      )}
    </>
  );
}

export function PluginTabs({
  matches,
  activeId,
  onSelect,
}: {
  matches: ResolvedPlugin[];
  activeId: string;
  onSelect: (id: string) => void;
}) {
  if (matches.length <= 1) return null;
  const domainMatches = matches.filter((m) => !m.isGeneric);
  return (
    <div className="plugin-tabs" role="tablist" aria-label="Available views for this FHIR Bundle">
      <span className="plugin-tabs-label">{domainMatches.length > 1 ? "Views:" : "View:"}</span>
      {matches.map((m) => {
        const active = m.id === activeId;
        return (
          <button
            key={m.id}
            type="button"
            role="tab"
            aria-selected={active}
            className={`plugin-tab${active ? " is-active" : ""}`}
            data-plugin-tab={m.id}
            onClick={() => onSelect(m.id)}
          >
            {m.label}
          </button>
        );
      })}
    </div>
  );
}
