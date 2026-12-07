/**
 * pgx-cpic.ts — Clinical visualization plugin for the `pgx-cpic` SHA-256 extension codec.
 *
 * Pure FHIR R4 Bundle consumer: parses Patient, Organization (performing lab), DiagnosticReport
 * (`genomic-report`, LOINC 51969-4 / 81247-9), per-gene Genotype (LOINC 84413-4) and Predicted
 * Phenotype (LOINC 53040-2) Observations, and Genomics Reporting 3.0.0 `therapeutic-implication`
 * Observations (with fallback support for generic `DetectedIssue` alerts) into a severity-grouped
 * clinical decision support view and pharmacogene matrix table.
 */
import { bundleResources, codingsOf, esc, pluginCssFor, profilesOf } from "./shared.ts";
import type { CodecRenderer, RenderContext, RenderedView, ViewerPlugin } from "../renderers.ts";

const PGX_OBS_CODES = new Set(["84413-4", "53040-2", "therapeutic-implication"]);
const PGX_REPORT_LOINC = new Set(["51969-4", "81247-9"]);

export function scorePgxCpic(bundle: any): number {
  let score = 0;
  if (profilesOf(bundle).some((p) => p.includes("shc2-pgx-cpic-"))) return 100;
  for (const r of bundleResources(bundle)) {
    if (profilesOf(r).some((p) => p.includes("shc2-pgx-cpic-"))) return 100;
    if (r.resourceType === "DiagnosticReport") {
      if (profilesOf(r).some((p) => p.includes("genomics-reporting"))) return 100;
      if (codingsOf(r.code).some((c) => PGX_REPORT_LOINC.has(c.code))) score = Math.max(score, 85);
    } else if (r.resourceType === "Observation") {
      if (codingsOf(r.code).some((c) => PGX_OBS_CODES.has(c.code))) score = Math.max(score, 85);
    }
  }
  return score;
}

type Severity = "high" | "moderate" | "low";

interface GeneRow {
  gene: string;
  hgncId: string;
  hgncSymbol: string;
  diplotype: string;
  phenotype: string;
  phenotypeCode: string;
  interpretation: "normal" | "abnormal" | "indeterminate";
  genoRef: string;
  phenoRef: string;
  alerts: AlertItem[];
}

interface DrugRef {
  name: string;
  rxnorm: string;
}

interface AlertItem {
  id: string;
  severity: Severity;
  drugs: DrugRef[];
  geneLabel: string;
  geneContext: string;
  implication: string;
  recommendation: string;
  guidelineUrl: string;
  evidenceRefs: string[];
}

const countFmt = new Intl.NumberFormat("en-US");

function fmtBytesShort(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(2)} MB`;
  if (n >= 10_000) return `${Math.round(n / 1000)} KB`;
  return `${countFmt.format(n)} B`;
}

function formatPersonName(resource: any): string {
  const n = Array.isArray(resource?.name) ? resource.name[0] : null;
  if (!n) return "";
  if (n.text) return String(n.text);
  const given = Array.isArray(n.given) ? n.given.filter(Boolean).join(" ") : "";
  const family = n.family ? String(n.family) : "";
  return [given, family].filter(Boolean).join(" ");
}

function findGeneComponent(obs: any): { gene: string; hgncId: string; hgncSymbol: string } {
  const comps = Array.isArray(obs?.component) ? obs.component : [];
  const gc = comps.find((c: any) =>
    Array.isArray(c?.code?.coding) && c.code.coding.some((x: any) => x?.code === "48018-6"),
  ) ?? comps[0];
  const vcc = gc?.valueCodeableConcept;
  const c0 = Array.isArray(vcc?.coding) ? vcc.coding[0] : null;
  const hgncId = c0?.code ? String(c0.code) : "";
  const hgncSymbol = c0?.display ? String(c0.display) : "";
  const gene = String(vcc?.text || hgncSymbol || obs?.id || "Gene");
  return { gene, hgncId, hgncSymbol };
}

function isSafeHttpUrl(url: string): boolean {
  const trimmed = url.trim();
  if (!trimmed) return false;
  try {
    const u = new URL(trimmed);
    if (u.protocol !== "https:" && u.protocol !== "http:") return false;
    if (u.username || u.password) return false;
    return true;
  } catch {
    return false;
  }
}

function parseBundle(bundle: any): {
  patientName: string;
  patientBirthDate: string;
  labName: string;
  testDate: string;
  reportTitle: string;
  conclusion: string;
  genes: GeneRow[];
  alerts: AlertItem[];
} {
  const entries: any[] = Array.isArray(bundle?.entry) ? bundle.entry : [];

  let patientName = "";
  let patientBirthDate = "";
  let labName = "";
  let testDate = "";
  let reportTitle = "";
  let conclusion = "";

  const genoList: { fullUrl: string; obs: any }[] = [];
  const phenoList: { fullUrl: string; obs: any }[] = [];
  const implicationList: { fullUrl: string; obs: any }[] = [];
  const issueList: any[] = [];

  for (const e of entries) {
    const r = e?.resource;
    if (!r) continue;
    const fullUrl = String(e.fullUrl ?? (r.id ? `${r.resourceType}/${r.id}` : ""));

    if (r.resourceType === "Patient") {
      patientName = formatPersonName(r);
      if (r.birthDate) patientBirthDate = String(r.birthDate);
    } else if (r.resourceType === "Organization") {
      if (r.name && !labName) labName = String(r.name);
    } else if (r.resourceType === "DiagnosticReport") {
      if (r.effectiveDateTime) testDate = String(r.effectiveDateTime);
      if (r.code?.text) reportTitle = String(r.code.text);
      if (r.conclusion) conclusion = String(r.conclusion);
    } else if (r.resourceType === "Observation") {
      const codes: string[] = Array.isArray(r.code?.coding) ? r.code.coding.map((c: any) => String(c?.code ?? "")) : [];
      const profs = profilesOf(r);
      const id = String(r.id ?? "");
      if (!testDate && r.effectiveDateTime) testDate = String(r.effectiveDateTime);
      if (
        codes.includes("therapeutic-implication") ||
        profs.some((p) => p.includes("therapeutic-implication")) ||
        id.startsWith("implication-")
      ) {
        implicationList.push({ fullUrl, obs: r });
      } else if (codes.includes("84413-4") || id.startsWith("geno-")) {
        genoList.push({ fullUrl, obs: r });
      } else if (codes.includes("53040-2") || id.startsWith("pheno-")) {
        phenoList.push({ fullUrl, obs: r });
      }
    } else if (r.resourceType === "DetectedIssue") {
      issueList.push(r);
    }
  }

  // Pair genotype & phenotype Observations
  const genes: GeneRow[] = [];
  const byRef = new Map<string, GeneRow>();
  const byGeneName = new Map<string, GeneRow>();

  for (const { fullUrl, obs } of genoList) {
    const { gene, hgncId, hgncSymbol } = findGeneComponent(obs);
    const diplotype = String(obs.valueCodeableConcept?.text ?? obs.valueCodeableConcept?.coding?.[0]?.display ?? "—");
    const row: GeneRow = {
      gene,
      hgncId,
      hgncSymbol,
      diplotype,
      phenotype: "Indeterminate",
      phenotypeCode: "",
      interpretation: "indeterminate",
      genoRef: fullUrl,
      phenoRef: "",
      alerts: [],
    };
    genes.push(row);
    if (fullUrl) byRef.set(fullUrl, row);
    if (obs.id) byRef.set(`Observation/${obs.id}`, row);
    byGeneName.set(gene.toLowerCase(), row);
  }

  for (const { fullUrl, obs } of phenoList) {
    const derivedRef = String(obs.derivedFrom?.[0]?.reference ?? "");
    const { gene, hgncId, hgncSymbol } = findGeneComponent(obs);
    let row = (derivedRef && byRef.get(derivedRef)) || byGeneName.get(gene.toLowerCase());
    if (!row) {
      row = {
        gene,
        hgncId,
        hgncSymbol,
        diplotype: "—",
        phenotype: "Indeterminate",
        phenotypeCode: "",
        interpretation: "indeterminate",
        genoRef: "",
        phenoRef: fullUrl,
        alerts: [],
      };
      genes.push(row);
      byGeneName.set(gene.toLowerCase(), row);
    }
    row.phenoRef = fullUrl;
    if (fullUrl) byRef.set(fullUrl, row);
    if (obs.id) byRef.set(`Observation/${obs.id}`, row);

    const phenoText = String(obs.valueCodeableConcept?.text ?? obs.valueCodeableConcept?.coding?.[0]?.display ?? "Indeterminate");
    row.phenotype = phenoText;
    row.phenotypeCode = String(obs.valueCodeableConcept?.coding?.[0]?.code ?? "");

    const interpCode = String(obs.interpretation?.[0]?.coding?.[0]?.code ?? "").toUpperCase();
    if (interpCode === "N") row.interpretation = "normal";
    else if (interpCode === "A" || interpCode === "AA" || interpCode === "H" || interpCode === "L") row.interpretation = "abnormal";
    else if (/normal|negative|non-expresser/i.test(phenoText)) row.interpretation = "normal";
    else if (/indeterminate|unknown/i.test(phenoText)) row.interpretation = "indeterminate";
    else row.interpretation = "abnormal";
  }

  // Parse Genomics Reporting 3.0.0 therapeutic-implication Observations
  const alerts: AlertItem[] = [];
  for (const { obs: r } of implicationList) {
    const interp0 = Array.isArray(r.interpretation) ? r.interpretation[0] : null;
    const rawSevText = String(interp0?.text ?? "").trim().toLowerCase();
    const rawSevCode = String(interp0?.coding?.[0]?.code ?? "").trim().toUpperCase();
    const severity: Severity =
      rawSevText === "high" || rawSevCode === "AA" || rawSevCode === "HH"
        ? "high"
        : rawSevText === "low"
        ? "low"
        : "moderate";

    const evidenceRefs: string[] = [];
    if (Array.isArray(r.derivedFrom)) {
      for (const df of r.derivedFrom) {
        if (df?.reference) evidenceRefs.push(String(df.reference));
      }
    }

    let linkedRow: GeneRow | undefined;
    for (const ref of evidenceRefs) {
      if (byRef.has(ref)) {
        linkedRow = byRef.get(ref);
        break;
      }
    }

    const drugs: DrugRef[] = [];
    let implication = "";
    let recommendation = "";
    let geneContext = "";

    const comps = Array.isArray(r.component) ? r.component : [];
    for (const c of comps) {
      const cCodes = codingsOf(c?.code).map((x) => x.code);
      if (cCodes.includes("51963-7")) {
        const vcc = c?.valueCodeableConcept;
        const c0 = Array.isArray(vcc?.coding) ? vcc.coding[0] : null;
        const name = String(vcc?.text || c0?.display || "");
        const rxnorm = String(c0?.code ?? "");
        if (name && !drugs.some((d) => d.name.toLowerCase() === name.toLowerCase())) {
          drugs.push({ name, rxnorm });
        }
      } else if (cCodes.includes("therapeutic-implication")) {
        const rawText = String(c?.valueCodeableConcept?.text ?? c?.valueCodeableConcept?.coding?.[0]?.display ?? "").trim();
        if (rawText) {
          const colonIdx = rawText.indexOf(": ");
          if (colonIdx > 0 && colonIdx < 80) {
            geneContext = rawText.slice(0, colonIdx).trim();
            implication = rawText.slice(colonIdx + 2).trim();
          } else {
            implication = rawText;
          }
        }
      } else if (cCodes.includes("conclusion-string")) {
        if (typeof c?.valueString === "string" && c.valueString.trim()) {
          recommendation = c.valueString.trim();
        }
      }
    }

    let guidelineUrl = "";
    const notes = Array.isArray(r.note) ? r.note : [];
    for (const n of notes) {
      const txt = String(n?.text ?? "").trim();
      if (!txt) continue;
      if (!guidelineUrl) {
        const m = txt.match(/https?:\/\/\S+/i);
        if (m && isSafeHttpUrl(m[0])) guidelineUrl = m[0].trim();
      }
      if (!recommendation && txt.startsWith("Recommendation:")) {
        recommendation = txt
          .slice("Recommendation:".length)
          .replace(/\s*\[CPIC guideline snapshot[^\]]*\]\s*$/i, "")
          .trim();
      }
    }

    if (!linkedRow && geneContext) {
      const token = geneContext.split(/\s+/)[0]?.toLowerCase() ?? "";
      linkedRow = byGeneName.get(token);
    }
    const geneLabel = linkedRow?.gene || (geneContext ? geneContext.split(/\s+/)[0] ?? "Pharmacogene" : "Pharmacogene");

    const alert: AlertItem = {
      id: String(r.id ?? `implication-${alerts.length + 1}`),
      severity,
      drugs,
      geneLabel,
      geneContext: geneContext || (linkedRow ? `${linkedRow.gene} ${linkedRow.diplotype} (${linkedRow.phenotype})` : ""),
      implication,
      recommendation,
      guidelineUrl,
      evidenceRefs,
    };
    alerts.push(alert);
    if (linkedRow) linkedRow.alerts.push(alert);
  }

  // Fallback: parse DetectedIssue alerts for generic Bundles
  for (const r of issueList) {
    const rawSev = String(r.severity ?? "moderate").toLowerCase();
    const severity: Severity = rawSev === "high" ? "high" : rawSev === "low" ? "low" : "moderate";

    const drugs: DrugRef[] = [];
    let geneContext = "";
    let geneLabel = "";
    const evidenceRefs: string[] = [];

    const evidences = Array.isArray(r.evidence) ? r.evidence : [];
    for (const ev of evidences) {
      const codes = Array.isArray(ev?.code) ? ev.code : [];
      for (const cc of codes) {
        const c0 = Array.isArray(cc?.coding) ? cc.coding[0] : null;
        const sys = String(c0?.system ?? "");
        if (sys.includes("rxnorm")) {
          const name = String(c0?.display || cc?.text || "");
          const rxnorm = String(c0?.code ?? "");
          if (name && !drugs.some((d) => d.name.toLowerCase() === name.toLowerCase())) {
            drugs.push({ name, rxnorm });
          }
        } else if (sys.includes("genenames.org")) {
          if (cc?.text) geneContext = String(cc.text);
          if (c0?.display && !geneLabel) geneLabel = String(c0.display);
        }
      }
      const details = Array.isArray(ev?.detail) ? ev.detail : [];
      for (const d of details) {
        if (d?.reference) evidenceRefs.push(String(d.reference));
      }
    }

    // Fallback drug extraction from implicated[]
    if (!drugs.length && Array.isArray(r.implicated)) {
      for (const imp of r.implicated) {
        const disp = String(imp?.display ?? "").trim();
        if (!disp) continue;
        const m = disp.match(/^(.+?)\s*\(RxNorm:([^)]+)\)$/i);
        if (m) drugs.push({ name: m[1]!.trim(), rxnorm: m[2]!.trim() });
        else drugs.push({ name: disp, rxnorm: "" });
      }
    }

    // Match linked gene row via evidence reference or geneContext
    let linkedRow: GeneRow | undefined;
    for (const ref of evidenceRefs) {
      if (byRef.has(ref)) {
        linkedRow = byRef.get(ref);
        break;
      }
    }
    if (!linkedRow && geneContext) {
      const token = geneContext.split(/\s+/)[0]?.toLowerCase() ?? "";
      linkedRow = byGeneName.get(token);
    }
    if (linkedRow) geneLabel = linkedRow.gene;
    else if (!geneLabel && geneContext) geneLabel = geneContext.split(/\s+/)[0] ?? "";

    // Split detail cleanly into implication + recommendation without repeating recommendation twice
    const rawDetail = String(r.detail ?? "").trim();
    let recommendation = String(r.mitigation?.[0]?.action?.text ?? "").trim();
    let implication = rawDetail;

    const recIdx = rawDetail.indexOf("Recommendation:");
    if (recIdx >= 0) {
      implication = rawDetail.slice(0, recIdx).trim();
      if (!recommendation) recommendation = rawDetail.slice(recIdx + "Recommendation:".length).trim();
    }
    // Strip leading "GENE diplotype (Phenotype): " prefix if it duplicates geneContext
    const colonIdx = implication.indexOf(": ");
    if (colonIdx > 0 && colonIdx < 80 && geneContext && implication.startsWith(geneContext.slice(0, Math.min(12, geneContext.length)))) {
      implication = implication.slice(colonIdx + 2).trim();
    }

    const guidelineUrl = typeof r.reference === "string" && isSafeHttpUrl(r.reference) ? r.reference.trim() : "";

    const alert: AlertItem = {
      id: String(r.id ?? `alert-${alerts.length + 1}`),
      severity,
      drugs,
      geneLabel: geneLabel || "Pharmacogene",
      geneContext: geneContext || (linkedRow ? `${linkedRow.gene} ${linkedRow.diplotype} (${linkedRow.phenotype})` : ""),
      implication,
      recommendation,
      guidelineUrl,
      evidenceRefs,
    };
    alerts.push(alert);
    if (linkedRow) linkedRow.alerts.push(alert);
  }

  return { patientName, patientBirthDate, labName, testDate, reportTitle, conclusion, genes, alerts };
}

function titleCaseDrug(name: string): string {
  if (!name) return "";
  return name.charAt(0).toUpperCase() + name.slice(1);
}

function renderAlertCard(a: AlertItem): string {
  const sevBadge = a.severity === "high"
    ? `<span class="pgx-sev pgx-sev-high">HIGH · AVOID / CONTRAINDICATED</span>`
    : a.severity === "moderate"
    ? `<span class="pgx-sev pgx-sev-mod">MODERATE · DOSE ADJUST</span>`
    : `<span class="pgx-sev pgx-sev-low">LOW · MONITOR</span>`;

  const drugsHtml = a.drugs.length
    ? a.drugs.map((d) => `<span class="pgx-drug-name">${esc(titleCaseDrug(d.name))}</span>${d.rxnorm ? ` <code class="pgx-rx">RxNorm:${esc(d.rxnorm)}</code>` : ""}`).join(" · ")
    : `<span class="pgx-drug-name">Affected medication</span>`;

  const geneChip = `<span class="pgx-gene-chip">${esc(a.geneContext || a.geneLabel)}</span>`;
  const recHtml = a.recommendation
    ? `<div class="pgx-rec"><strong>CPIC Recommendation:</strong> ${esc(a.recommendation)}</div>`
    : "";
  const linkHtml = a.guidelineUrl
    ? `<p class="pgx-ref"><a href="${esc(a.guidelineUrl)}" target="_blank" rel="noopener noreferrer">CPIC Guideline reference ↗</a></p>`
    : "";

  return `<article class="pgx-alert pgx-alert-${a.severity}">
<div class="pgx-alert-head">
  <div class="pgx-alert-title">${sevBadge} <span class="pgx-drugs">${drugsHtml}</span></div>
  ${geneChip}
</div>
${a.implication ? `<p class="pgx-imp">${esc(a.implication)}</p>` : ""}
${recHtml}
${linkHtml}
</article>`;
}

function renderAlertsSection(alerts: AlertItem[], geneCount: number): string {
  if (!alerts.length) {
    return `<section id="pgx-alerts">
<h2>Actionable CPIC Drug-Gene Safety Alerts</h2>
<div class="pgx-calm" role="status">
  <span class="pgx-calm-badge">✓ ALL CLEAR</span>
  <p><b>No high- or moderate-risk CPIC drug-gene interactions detected across all ${countFmt.format(geneCount)} tested ${geneCount === 1 ? "pharmacogene" : "pharmacogenes"}.</b> Standard guideline-based drug selection and dosing apply for all evaluated CPIC drug-gene pairs.</p>
</div>
</section>`;
  }

  const high = alerts.filter((a) => a.severity === "high");
  const mod = alerts.filter((a) => a.severity === "moderate");
  const low = alerts.filter((a) => a.severity === "low");

  const groupBlock = (title: string, subtitle: string, list: AlertItem[], cls: string) => {
    if (!list.length) return "";
    return `<div class="pgx-group ${cls}">
<h3>${esc(title)} <span class="pgx-group-cnt">(${list.length})</span></h3>
<p class="note">${esc(subtitle)}</p>
<div class="pgx-alert-list">${list.map(renderAlertCard).join("\n")}</div>
</div>`;
  };

  return `<section id="pgx-alerts">
<h2>Actionable CPIC Drug-Gene Safety Alerts (${alerts.length})</h2>
${groupBlock("HIGH — Avoid / Contraindicated", "Strong CPIC safety warnings: avoid agent or select a non-interacting alternative.", high, "pgx-group-high")}
${groupBlock("MODERATE — Dose Adjustment / Alternative", "Consider dose modification, alternative therapy, or therapeutic drug monitoring.", mod, "pgx-group-mod")}
${groupBlock("LOW — Monitor / Clinical Awareness", "Optional monitoring or minor dosing considerations.", low, "pgx-group-low")}
</section>`;
}

function renderGeneMatrix(genes: GeneRow[]): string {
  if (!genes.length) {
    return `<section id="pgx-genes"><h2>Pharmacogene Panel</h2><p class="prose">No pharmacogene observations found in this Bundle.</p></section>`;
  }

  const rows = genes.map((g) => {
    const phenoBadge = g.interpretation === "abnormal"
      ? `<span class="pgx-pheno pgx-pheno-abn">▲ ${esc(g.phenotype)}</span>`
      : g.interpretation === "normal"
      ? `<span class="pgx-pheno pgx-pheno-norm">✓ ${esc(g.phenotype)}</span>`
      : `<span class="pgx-pheno pgx-pheno-ind">? ${esc(g.phenotype)}</span>`;

    let drugsCell = `<span class="pgx-none">None — standard dosing</span>`;
    if (g.alerts.length) {
      const sorted = [...g.alerts].sort((a, b) => {
        const rank = { high: 0, moderate: 1, low: 2 };
        return rank[a.severity] - rank[b.severity];
      });
      drugsCell = sorted.flatMap((a) =>
        a.drugs.map((d) => {
          const tagCls = a.severity === "high" ? "pgx-dtag-high" : a.severity === "moderate" ? "pgx-dtag-mod" : "pgx-dtag-low";
          const prefix = a.severity === "high" ? "HIGH" : a.severity === "moderate" ? "MOD" : "LOW";
          return `<span class="pgx-dtag ${tagCls}"><b>${prefix}</b> ${esc(titleCaseDrug(d.name))}</span>`;
        }),
      ).join(" ");
    }

    return `<tr>
<th scope="row"><span class="pgx-gname">${esc(g.gene)}</span>${g.hgncId ? `<br><span class="mono pgx-hgnc">${esc(g.hgncId)}</span>` : ""}</th>
<td data-label="Diplotype / genotype"><code class="pgx-dip">${esc(g.diplotype)}</code></td>
<td data-label="Predicted phenotype">${phenoBadge}</td>
<td data-label="Affected CPIC drugs">${drugsCell}</td>
</tr>`;
  }).join("\n");

  return `<section id="pgx-genes">
<h2>Pharmacogene Matrix (${genes.length} ${genes.length === 1 ? "gene" : "genes"} tested)</h2>
<div class="tablewrap stacks"><table>
<thead><tr><th>Gene</th><th>Diplotype / genotype</th><th>Predicted phenotype</th><th>Affected CPIC drugs</th></tr></thead>
<tbody>${rows}</tbody>
</table></div>
</section>`;
}

const CSS = `
.pgx-meta-row { display: flex; flex-wrap: wrap; gap: var(--space-2) var(--space-4); margin: 0 0 var(--space-3); font-size: var(--fs-sm); color: var(--fg-2); }
.pgx-meta-row strong { color: var(--fg-1); }
.pgx-kpi-high { border-color: #b91c1c; background: #fef2f2; }
.pgx-kpi-high .v { color: #991b1b; }
.pgx-kpi-mod { border-color: #d97706; background: #fffbeb; }
.pgx-kpi-mod .v { color: #92400e; }
.pgx-kpi-ok { border-color: #0f766e; background: #f0fdfa; }
.pgx-kpi-ok .v { color: #115e59; }
.pgx-kpi-accent { border-color: var(--brand); background: var(--info-wash); }
.pgx-kpi-accent .v { color: var(--brand-ink); }
.pgx-calm { display: flex; flex-wrap: wrap; align-items: flex-start; gap: var(--space-2) var(--space-3); padding: var(--space-4); border: 1.5px solid #0f766e; border-left: 5px solid #0f766e; border-radius: var(--radius-md); background: #f0fdfa; color: var(--fg-1); margin: var(--space-3) 0; }
.pgx-calm p { margin: 0; max-width: 60ch; }
.pgx-calm-badge { display: inline-block; padding: 2px 10px; border-radius: 12px; background: #115e59; color: #fff; font-size: var(--fs-xs); font-weight: 700; letter-spacing: 0.04em; line-height: 1.35; white-space: normal; overflow-wrap: anywhere; max-width: 100%; }
.pgx-group { margin: var(--space-4) 0 var(--space-5); }
.pgx-group h3 { margin: 0 0 var(--space-1); }
.pgx-group-high h3 { color: #991b1b; }
.pgx-group-mod h3 { color: #92400e; }
.pgx-group-low h3 { color: var(--brand-ink); }
.pgx-group-cnt { font-size: var(--fs-sm); font-weight: 600; color: var(--fg-3); margin-left: 0.25rem; white-space: nowrap; }
.pgx-alert-list { display: grid; gap: var(--space-3); margin-top: var(--space-3); }
.pgx-alert { border: 1px solid var(--border); border-radius: var(--radius-md); padding: var(--space-3) var(--space-4); background: var(--surface); }
.pgx-alert-high { border-color: #fca5a5; border-left: 6px double #b91c1c; background: #fffafa; }
.pgx-alert-moderate { border-color: #fcd34d; border-left: 4px solid #b45309; background: #fffdf5; }
.pgx-alert-low { border-color: #bfdbfe; border-left: 4px solid var(--brand); background: #f8fbff; }
.pgx-alert-head { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: var(--space-2); margin-bottom: var(--space-2); }
.pgx-alert-title { display: flex; flex-wrap: wrap; align-items: center; gap: var(--space-2); }
.pgx-sev { display: inline-block; padding: 2px 9px; border-radius: var(--radius-sm); font-size: 0.72rem; font-weight: 800; letter-spacing: 0.04em; white-space: nowrap; }
.pgx-sev-high { background: #991b1b; color: #ffffff; }
.pgx-sev-mod { background: #fef3c7; color: #78350f; border: 1px solid #d97706; }
.pgx-sev-low { background: #e0f2fe; color: #075985; border: 1px solid #0284c7; }
.pgx-drugs { display: inline-flex; flex-wrap: wrap; align-items: baseline; gap: 6px; }
.pgx-drug-name { font-size: var(--fs-md); font-weight: 700; color: var(--fg-1); }
.pgx-rx { font-size: var(--fs-xs); color: var(--fg-2); background: var(--bg-alt); border: 1px solid var(--border); padding: 1px 6px; border-radius: var(--radius-sm); }
.pgx-gene-chip { display: inline-block; padding: 2px 9px; border-radius: var(--radius-pill); background: var(--bg-alt); border: 1px solid var(--border-strong); font-size: var(--fs-xs); font-weight: 650; color: var(--fg-1); }
.pgx-imp { margin: 0 0 var(--space-2); font-size: var(--fs-sm); color: var(--fg-2); }
.pgx-rec { padding: var(--space-2) var(--space-3); border-radius: var(--radius-sm); background: var(--surface); border: 1px solid var(--border); font-size: var(--fs-sm); color: var(--fg-1); line-height: 1.45; }
.pgx-alert-high .pgx-rec { border-color: #fecaca; background: #ffffff; }
.pgx-ref { margin: var(--space-2) 0 0; font-size: var(--fs-xs); }
.pgx-gname { font-weight: 700; color: var(--fg-1); font-size: var(--fs-sm); white-space: nowrap; }
.pgx-hgnc { font-size: var(--fs-xs); color: var(--fg-3); white-space: nowrap; }
#pgx-genes table { width: 100%; }
.pgx-dip { font-weight: 700; font-size: var(--fs-sm); padding: 2px 8px; background: var(--bg-alt); border: 1px solid var(--border-strong); border-radius: var(--radius-sm); color: var(--fg-1); white-space: nowrap; }
.pgx-pheno { display: inline-block; padding: 2px 9px; border-radius: 12px; font-size: var(--fs-xs); font-weight: 650; line-height: 1.35; white-space: normal; overflow-wrap: anywhere; max-width: 100%; }
.pgx-pheno-abn { background: #fef2f2; color: #991b1b; border: 1.5px solid #dc2626; }
.pgx-pheno-norm { background: #f0fdfa; color: #115e59; border: 1px solid #0f766e; }
.pgx-pheno-ind { background: var(--bg-alt); color: var(--fg-2); border: 1px dashed var(--border-strong); }
.pgx-none { font-size: var(--fs-xs); color: var(--fg-3); }
.pgx-dtag { display: inline-flex; align-items: center; gap: 4px; padding: 2px 7px; border-radius: var(--radius-sm); font-size: var(--fs-xs); line-height: 1.35; margin: 1px 3px 1px 0; white-space: normal; overflow-wrap: anywhere; max-width: 100%; }
.pgx-dtag b { font-size: 0.68rem; letter-spacing: 0.03em; }
.pgx-dtag-high { background: #fef2f2; border: 1px solid #dc2626; color: #991b1b; }
.pgx-dtag-mod { background: #fffbeb; border: 1px solid #d97706; color: #92400e; }
.pgx-dtag-low { background: #eff6ff; border: 1px solid #2563eb; color: #1e40af; }
`;

export const renderPgxCpic: CodecRenderer = (ctx: RenderContext): RenderedView => {
  const { patientName, patientBirthDate, labName, testDate, reportTitle, conclusion, genes, alerts } = parseBundle(ctx.bundle);

  const heading = patientName
    ? `${patientName} — Pharmacogenomics Report`
    : reportTitle || "CPIC Pharmacogenomics Report";

  const badge = `<p class="codec-head-tags"><span class="tag">Codec · ${esc(ctx.codecName ?? "pgx-cpic")}</span><span class="tag">CPIC Drug-Gene Safety</span></p>`;

  const metaParts: string[] = [];
  if (patientBirthDate) metaParts.push(`<span>DOB <strong>${esc(patientBirthDate)}</strong></span>`);
  if (testDate) metaParts.push(`<span>Test date <strong>${esc(testDate)}</strong></span>`);
  if (labName) metaParts.push(`<span>Laboratory <strong>${esc(labName)}</strong></span>`);
  const metaRow = metaParts.length ? `<div class="pgx-meta-row">${metaParts.join("")}</div>` : "";

  const highCount = alerts.filter((a) => a.severity === "high").length;
  const modCount = alerts.filter((a) => a.severity === "moderate").length;
  const lowCount = alerts.filter((a) => a.severity === "low").length;
  const abnormalGenes = genes.filter((g) => g.interpretation === "abnormal").length;
  const ratio = ctx.cardBytes && ctx.cardBytes > 0 ? Math.max(1, Math.round(ctx.bundleBytes / ctx.cardBytes)) : null;

  const kpis = `<div class="kpi-strip" id="summary">
<div class="kpi-tile">
  <span class="k">Genes tested</span>
  <span class="v">${countFmt.format(genes.length)}</span>
  <span class="d">${abnormalGenes > 0 ? `${abnormalGenes} actionable · ${genes.length - abnormalGenes} baseline` : "All normal / baseline"}</span>
</div>
<div class="kpi-tile${highCount > 0 ? " pgx-kpi-high" : " pgx-kpi-ok"}">
  <span class="k">High-risk alerts</span>
  <span class="v">${countFmt.format(highCount)}</span>
  <span class="d">${highCount > 0 ? "Avoid / contraindicated" : "None detected"}</span>
</div>
<div class="kpi-tile${modCount > 0 ? " pgx-kpi-mod" : ""}">
  <span class="k">Moderate alerts</span>
  <span class="v">${countFmt.format(modCount)}</span>
  <span class="d">${modCount > 0 ? "Dose adjust / alternative" : "None detected"}${lowCount > 0 ? ` · ${lowCount} low` : ""}</span>
</div>
<div class="kpi-tile">
  <span class="k">Lab &amp; test date</span>
  <span class="v" style="font-size:var(--fs-md)">${esc(testDate || "—")}</span>
  <span class="d">${esc(labName || "Clinical Genomics Lab")}</span>
</div>
${ctx.cardBytes != null ? `<div class="kpi-tile pgx-kpi-accent">
  <span class="k">QR card size</span>
  <span class="v">${countFmt.format(ctx.cardBytes)} B</span>
  <span class="d">${ctx.qrVersion ? `Version ${ctx.qrVersion}-L · ` : ""}${ratio ? `~${countFmt.format(ratio)}× expansion (${fmtBytesShort(ctx.bundleBytes)} FHIR)` : fmtBytesShort(ctx.bundleBytes)}</span>
</div>` : ""}
</div>`;

  const conclusionBlock = conclusion
    ? `<div class="notice"><p><b>Diagnostic report summary:</b> ${esc(conclusion)}</p></div>`
    : "";

  const html = `<header class="top">
${badge}
<h1 tabindex="-1">${esc(heading)}</h1>
${metaRow}
<p class="meta">${esc(ctx.label)}</p>
</header>
${pluginCssFor({ id: "pgx-cpic", css: CSS })}
${kpis}
${renderAlertsSection(alerts, genes.length)}
${renderGeneMatrix(genes)}
${conclusionBlock}`;

  const slug = patientName ? patientName.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") : "panel";
  return {
    html,
    hasDayPanel: false,
    shareCaption: {
      caption: `CPIC Pharmacogenomics Panel (${genes.length} genes${alerts.length ? `, ${alerts.length} alerts` : ", all normal"})`,
      filename: `pgx-cpic-${slug || "panel"}-qr.png`,
    },
    downloadName: `pgx-cpic-${slug || "panel"}.fhir.json`,
  };
};

export const pgxCpicPlugin: ViewerPlugin = {
  id: "pgx-cpic",
  label: "Pharmacogenomics (CPIC)",
  canRender: scorePgxCpic,
  render: renderPgxCpic,
  css: CSS,
};
