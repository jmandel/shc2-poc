/**
 * The cycle-log tab bar for /codecs/cycle-log/import/, the same tabs as the cycle-log Pack page's
 * (CodecTabs in pages/static/CodecsPage.tsx, which reads the file system and so cannot run here),
 * with Tools current and a way on to Compose.
 */
export function CycleLogToolNav() {
  const tabs: { id: string; label: string; href: string }[] = [
    { id: "overview", label: "Overview", href: "../" },
    { id: "model", label: "Model", href: "../model.d.ts.txt" },
    { id: "mapping", label: "FHIR Mapping", href: "../mapping/" },
    { id: "examples", label: "Examples", href: "../#sample-files" },
    { id: "tools", label: "Tools", href: "../#tools" },
    { id: "profiles", label: "Profiles", href: "../profiles/" },
    { id: "notes", label: "Notes", href: "../notes/" },
  ];

  return (
    <>
      <nav className="codec-tabs" aria-label="cycle-log sections">
        {tabs.map((t) => (
          <a key={t.id} href={t.href} aria-current={t.id === "tools" ? "page" : undefined}>
            {t.label}
          </a>
        ))}
      </nav>
      <p className="note" style={{ marginTop: "calc(-1 * var(--space-2))", marginBottom: "var(--space-4)" }}>
        <a href="../../../compose/?codec=cycle-log">Open in Compose →</a>
      </p>
    </>
  );
}
