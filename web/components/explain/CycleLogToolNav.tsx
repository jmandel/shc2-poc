import { PAGE_NAMES } from "../../site/shared/terms.ts";

export type CycleLogToolId = "lab" | "explain" | "import";

/**
 * Browser-safe orientation bar shared across /codecs/cycle-log/{lab,explain,import}/ so visitors
 * keep full CodecTabs parity with /codecs/cycle-log/{format,mapping,profiles,notes}/ and can
 * jump directly between Squeeze lab, How a card is packed, Import a calendar, and Compose.
 */
export function CycleLogToolNav({ active }: { active: CycleLogToolId }) {
  const hubTabs: { id: string; label: string; href: string }[] = [
    { id: "overview", label: "Overview", href: "../" },
    { id: "model", label: "Model", href: "../model.d.ts.txt" },
    { id: "format", label: "Format", href: "../format/" },
    { id: "mapping", label: "FHIR Mapping", href: "../mapping/" },
    { id: "examples", label: "Examples", href: "../#sample-files" },
    { id: "tools", label: "Tools", href: "../#tools" },
    { id: "profiles", label: "Profiles", href: "../profiles/" },
    { id: "notes", label: "Notes", href: "../notes/" },
  ];

  const tools: { id: CycleLogToolId; label: string; href: string }[] = [
    { id: "lab", label: PAGE_NAMES.lab, href: "../lab/" },
    { id: "explain", label: PAGE_NAMES.explain, href: "../explain/" },
    { id: "import", label: PAGE_NAMES.import, href: "../import/" },
  ];

  return (
    <>
      <nav className="codec-tabs" aria-label="cycle-log sections">
        {hubTabs.map((t) => (
          <a
            key={t.id}
            href={t.href}
            aria-current={t.id === "tools" ? "true" : undefined}
            style={
              t.id === "tools"
                ? {
                    background: "var(--brand-wash)",
                    color: "var(--brand-ink)",
                    boxShadow: "inset 0 -2px 0 var(--brand-ink)",
                  }
                : undefined
            }
          >
            {t.label}
          </a>
        ))}
      </nav>
      <nav
        className="ev-jump"
        aria-label="cycle-log interactive tools"
        style={{ marginTop: "calc(-1 * var(--space-2))", marginBottom: "var(--space-4)" }}
      >
        {tools.map((tool) => (
          <a
            key={tool.id}
            href={tool.id === active ? "./" : tool.href}
            aria-current={tool.id === active ? "page" : undefined}
            style={
              tool.id === active
                ? {
                    borderColor: "var(--brand)",
                    color: "var(--brand-ink)",
                    background: "var(--brand-wash)",
                  }
                : undefined
            }
          >
            {tool.label}
          </a>
        ))}
        <a href="../../../compose/?codec=cycle-log">Open in Compose →</a>
      </nav>
    </>
  );
}
