/**
 * web/core/viewer/view-models/pgx-cpic.ts — Pure TypeScript ViewModel & FHIR scorer
 * for CPIC Pharmacogenomics reports (Genomics Reporting 3.0.0 + DetectedIssue fallback).
 *
 * ZERO React, ZERO DOM, ZERO HTML strings, ZERO Node APIs.
 */
import {
  bundleResources,
  ccLabel,
  codingsOf,
  extractNotes,
  formatPersonName,
  profilesOf,
  safeHttpUrl,
  slugifyId,
} from "../fhir-helpers.ts";

const PGX_OBS_CODES = new Set(["84413-4", "53040-2", "therapeutic-implication"]);
const PGX_REPORT_LOINC = new Set(["51969-4", "81247-9"]);

export function scorePgxCpic(bundle: any): number {
  let score = 0;
  if (profilesOf(bundle).some((p) => p.includes("shc2-pgx-cpic-"))) return 100;
  for (const r of bundleResources(bundle)) {
    if (profilesOf(r).some((p) => p.includes("shc2-pgx-cpic-"))) return 100;
    if (r.resourceType === "DiagnosticReport") {
      if (profilesOf(r).some((p) => p.includes("genomics-reporting"))) return 100;
      if (codingsOf(r.code).some((c) => PGX_REPORT_LOINC.has(c.code))) {
        score = Math.max(score, 85);
      }
    } else if (r.resourceType === "Observation") {
      if (codingsOf(r.code).some((c) => PGX_OBS_CODES.has(c.code))) {
        score = Math.max(score, 85);
      }
    }
  }
  return score;
}

export type PgxSeverity = "high" | "moderate" | "low";

export interface PgxDrugRef {
  name: string;
  rxnorm: string;
}

export interface PgxAlertItem {
  id: string;
  severity: PgxSeverity;
  drugs: PgxDrugRef[];
  geneLabel: string;
  geneContext: string;
  implication: string;
  recommendation: string;
  guidelineUrl: string;
  evidenceRefs: string[];
}

export interface PgxGeneRow {
  gene: string;
  hgncId: string;
  hgncSymbol: string;
  diplotype: string;
  phenotype: string;
  phenotypeCode: string;
  interpretation: "normal" | "abnormal" | "indeterminate";
  genoRef: string;
  phenoRef: string;
  alerts: PgxAlertItem[];
}

export interface PgxCpicViewModel {
  patientName: string;
  patientBirthDate: string;
  labName: string;
  testDate: string;
  reportTitle: string;
  conclusion: string;
  heading: string;
  slug: string;
  genes: PgxGeneRow[];
  alerts: PgxAlertItem[];
  highAlerts: PgxAlertItem[];
  moderateAlerts: PgxAlertItem[];
  lowAlerts: PgxAlertItem[];
  highCount: number;
  modCount: number;
  lowCount: number;
  abnormalGenes: number;
  jumpItems: { id: string; label: string }[];
}

function findGeneComponent(obs: any): { gene: string; hgncId: string; hgncSymbol: string } {
  const comps = Array.isArray(obs?.component) ? obs.component : [];
  const gc =
    comps.find(
      (c: any) =>
        Array.isArray(c?.code?.coding) &&
        c.code.coding.some((x: any) => x?.code === "48018-6"),
    ) ?? comps[0];
  const vcc = gc?.valueCodeableConcept;
  const c0 = Array.isArray(vcc?.coding) ? vcc.coding[0] : null;
  const hgncId = c0?.code ? String(c0.code) : "";
  const hgncSymbol = c0?.display ? String(c0.display) : "";
  const gene = String(vcc?.text || hgncSymbol || obs?.id || "Gene");
  return { gene, hgncId, hgncSymbol };
}

export function extractPgxCpicViewModel(bundle: any): PgxCpicViewModel {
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
      const codes: string[] = Array.isArray(r.code?.coding)
        ? r.code.coding.map((c: any) => String(c?.code ?? ""))
        : [];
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
  const genes: PgxGeneRow[] = [];
  const byRef = new Map<string, PgxGeneRow>();
  const byGeneName = new Map<string, PgxGeneRow>();

  for (const { fullUrl, obs } of genoList) {
    const { gene, hgncId, hgncSymbol } = findGeneComponent(obs);
    const diplotype = ccLabel(obs.valueCodeableConcept, "—");
    const row: PgxGeneRow = {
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

    const phenoText = ccLabel(obs.valueCodeableConcept, "Indeterminate");
    row.phenotype = phenoText;
    row.phenotypeCode = String(obs.valueCodeableConcept?.coding?.[0]?.code ?? "");

    const interpCode = String(obs.interpretation?.[0]?.coding?.[0]?.code ?? "").toUpperCase();
    if (interpCode === "N") row.interpretation = "normal";
    else if (
      interpCode === "A" ||
      interpCode === "AA" ||
      interpCode === "H" ||
      interpCode === "L"
    ) {
      row.interpretation = "abnormal";
    } else if (/normal|negative|non-expresser/i.test(phenoText)) row.interpretation = "normal";
    else if (/indeterminate|unknown/i.test(phenoText)) row.interpretation = "indeterminate";
    else row.interpretation = "abnormal";
  }

  // Parse Genomics Reporting 3.0.0 therapeutic-implication Observations
  const alerts: PgxAlertItem[] = [];
  for (const { obs: r } of implicationList) {
    const interp0 = Array.isArray(r.interpretation) ? r.interpretation[0] : null;
    const rawSevText = String(interp0?.text ?? "").trim().toLowerCase();
    const rawSevCode = String(interp0?.coding?.[0]?.code ?? "").trim().toUpperCase();
    const severity: PgxSeverity =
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

    let linkedRow: PgxGeneRow | undefined;
    for (const ref of evidenceRefs) {
      if (byRef.has(ref)) {
        linkedRow = byRef.get(ref);
        break;
      }
    }

    const drugs: PgxDrugRef[] = [];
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
        const rawText = ccLabel(c?.valueCodeableConcept).trim();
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
    for (const txt of extractNotes(r)) {
      if (!guidelineUrl) {
        const m = txt.match(/https?:\/\/\S+/i);
        const safeUrl = m ? safeHttpUrl(m[0]) : "";
        if (safeUrl) guidelineUrl = safeUrl;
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
    const geneLabel =
      linkedRow?.gene ||
      (geneContext ? geneContext.split(/\s+/)[0] ?? "Pharmacogene" : "Pharmacogene");

    const alert: PgxAlertItem = {
      id: String(r.id ?? `implication-${alerts.length + 1}`),
      severity,
      drugs,
      geneLabel,
      geneContext:
        geneContext ||
        (linkedRow
          ? `${linkedRow.gene} ${linkedRow.diplotype} (${linkedRow.phenotype})`
          : ""),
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
    const severity: PgxSeverity =
      rawSev === "high" ? "high" : rawSev === "low" ? "low" : "moderate";

    const drugs: PgxDrugRef[] = [];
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

    if (!drugs.length && Array.isArray(r.implicated)) {
      for (const imp of r.implicated) {
        const disp = String(imp?.display ?? "").trim();
        if (!disp) continue;
        const m = disp.match(/^(.+?)\s*\(RxNorm:([^)]+)\)$/i);
        if (m) drugs.push({ name: m[1]!.trim(), rxnorm: m[2]!.trim() });
        else drugs.push({ name: disp, rxnorm: "" });
      }
    }

    let linkedRow: PgxGeneRow | undefined;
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

    const rawDetail = String(r.detail ?? "").trim();
    let recommendation = String(r.mitigation?.[0]?.action?.text ?? "").trim();
    let implication = rawDetail;

    const recIdx = rawDetail.indexOf("Recommendation:");
    if (recIdx >= 0) {
      implication = rawDetail.slice(0, recIdx).trim();
      if (!recommendation) {
        recommendation = rawDetail.slice(recIdx + "Recommendation:".length).trim();
      }
    }
    const colonIdx = implication.indexOf(": ");
    if (
      colonIdx > 0 &&
      colonIdx < 80 &&
      geneContext &&
      implication.startsWith(geneContext.slice(0, Math.min(12, geneContext.length)))
    ) {
      implication = implication.slice(colonIdx + 2).trim();
    }

    const guidelineUrl = typeof r.reference === "string" ? safeHttpUrl(r.reference) : "";

    const alert: PgxAlertItem = {
      id: String(r.id ?? `alert-${alerts.length + 1}`),
      severity,
      drugs,
      geneLabel: geneLabel || "Pharmacogene",
      geneContext:
        geneContext ||
        (linkedRow
          ? `${linkedRow.gene} ${linkedRow.diplotype} (${linkedRow.phenotype})`
          : ""),
      implication,
      recommendation,
      guidelineUrl,
      evidenceRefs,
    };
    alerts.push(alert);
    if (linkedRow) linkedRow.alerts.push(alert);
  }

  const heading = patientName
    ? `${patientName} — Pharmacogenomics Report`
    : reportTitle || "CPIC Pharmacogenomics Report";
  const slug = slugifyId(patientName, "panel");
  const highAlerts = alerts.filter((a) => a.severity === "high");
  const moderateAlerts = alerts.filter((a) => a.severity === "moderate");
  const lowAlerts = alerts.filter((a) => a.severity === "low");
  const abnormalGenes = genes.filter((g) => g.interpretation === "abnormal").length;

  const jumpItems = [
    {
      id: "pgx-alerts",
      label:
        alerts.length > 0
          ? `Safety Alerts (${alerts.length})`
          : "Safety Alerts",
    },
    {
      id: "pgx-genes",
      label: `Pharmacogene Matrix (${genes.length})`,
    },
  ];

  return {
    patientName,
    patientBirthDate,
    labName,
    testDate,
    reportTitle,
    conclusion,
    heading,
    slug,
    genes,
    alerts,
    highAlerts,
    moderateAlerts,
    lowAlerts,
    highCount: highAlerts.length,
    modCount: moderateAlerts.length,
    lowCount: lowAlerts.length,
    abnormalGenes,
    jumpItems,
  };
}
