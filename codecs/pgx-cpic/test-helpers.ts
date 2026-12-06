/**
 * pgx-cpic test helpers: static 14-gene CPIC table metadata, primary closed FHIR R4 card builder
 * (`buildPgxCard`), and lossless round-trip extractor (`extractPanelFromBundle`).
 */
import type {
  GeneSpec,
  PgxGene,
  Shc2PgxCpicBundle,
  Shc2PgxCpicBundleEntry,
  Shc2PgxCpicCardContents,
  Shc2PgxCpicCodeableConcept,
  Shc2PgxCpicCoding,
  Shc2PgxCpicGenotype,
  Shc2PgxCpicGenomicReport,
  Shc2PgxCpicPatient,
  ShlInput,
} from "./model.d.ts";

export type {
  GeneSpec,
  PgxGene,
  Shc2PgxCpicBundle,
  Shc2PgxCpicCardContents,
  Shc2PgxCpicCodeableConcept as CodeableConcept,
  Shc2PgxCpicCoding as Coding,
  ShlInput as ShLink,
} from "./model.d.ts";

export interface PgxGeneResult {
  gene: PgxGene | Shc2PgxCpicCodeableConcept;
  diplotype: string;
}

export interface PgxPanel {
  patient: {
    family?: string;
    given?: string[];
    birthDate?: string;
  };
  lab?: { name: string };
  testDate: string;
  results: PgxGeneResult[];
  shlink?: ShlInput;
}

export const SHC2_PGX_PROFILES = {
  bundle: "https://lab.smarthealth.cards/StructureDefinition/shc2-pgx-cpic-bundle",
  patient: "https://lab.smarthealth.cards/StructureDefinition/shc2-pgx-cpic-patient",
  organization: "https://lab.smarthealth.cards/StructureDefinition/shc2-pgx-cpic-organization",
  genomicReport: "https://lab.smarthealth.cards/StructureDefinition/shc2-pgx-cpic-genomic-report",
  genotype: "https://lab.smarthealth.cards/StructureDefinition/shc2-pgx-cpic-genotype",
  phenotype: "https://lab.smarthealth.cards/StructureDefinition/shc2-pgx-cpic-phenotype",
  therapeuticImplication:
    "https://lab.smarthealth.cards/StructureDefinition/shc2-pgx-cpic-therapeutic-implication",
} as const;

export const CODEC_PROVENANCE_SYSTEM = "https://lab.smarthealth.cards/CodeSystem/codec-provenance";
export const CPIC_PROVENANCE_TAG = {
  system: CODEC_PROVENANCE_SYSTEM,
  code: "codec-derived",
  display: "Synthesized by deterministic WASM codec from CPIC guideline snapshot",
} as const;
export const CPIC_SNAPSHOT_LABEL = "CPIC guideline snapshot 2026-03 (immutable codec table)";

export const PGX_GENES = [
  "CYP2C19",
  "CYP2D6",
  "CYP2C9",
  "VKORC1",
  "SLCO1B1",
  "DPYD",
  "TPMT",
  "NUDT15",
  "UGT1A1",
  "CYP3A5",
  "HLA-B*57:01",
  "HLA-B*58:01",
  "HLA-B*15:02",
  "G6PD",
] as const;

export const GENE_SPECS: readonly GeneSpec[] = [
  {
    index: 0,
    gene: "CYP2C19",
    slug: "cyp2c19",
    hgncId: "HGNC:2621",
    hgncSymbol: "CYP2C19",
    bits: 4,
    escapeCode: 15,
    diplotypes: [
      { diplotype: "*1/*1", phenotype: "Normal Metabolizer" },
      { diplotype: "*1/*2", phenotype: "Intermediate Metabolizer" },
      { diplotype: "*1/*3", phenotype: "Intermediate Metabolizer" },
      { diplotype: "*2/*2", phenotype: "Poor Metabolizer" },
      { diplotype: "*2/*3", phenotype: "Poor Metabolizer" },
      { diplotype: "*3/*3", phenotype: "Poor Metabolizer" },
      { diplotype: "*1/*17", phenotype: "Rapid Metabolizer" },
      { diplotype: "*17/*17", phenotype: "Ultrarapid Metabolizer" },
      { diplotype: "*2/*17", phenotype: "Intermediate Metabolizer" },
      { diplotype: "*3/*17", phenotype: "Intermediate Metabolizer" },
      { diplotype: "*1/*4", phenotype: "Intermediate Metabolizer" },
      { diplotype: "*2/*4", phenotype: "Poor Metabolizer" },
      { diplotype: "*4/*4", phenotype: "Poor Metabolizer" },
      { diplotype: "*1/*8", phenotype: "Intermediate Metabolizer" },
      { diplotype: "*1/*38", phenotype: "Normal Metabolizer" },
    ],
  },
  {
    index: 1,
    gene: "CYP2D6",
    slug: "cyp2d6",
    hgncId: "HGNC:2625",
    hgncSymbol: "CYP2D6",
    bits: 5,
    escapeCode: 31,
    diplotypes: [
      { diplotype: "*1/*1", phenotype: "Normal Metabolizer" },
      { diplotype: "*1/*2", phenotype: "Normal Metabolizer" },
      { diplotype: "*2/*2", phenotype: "Normal Metabolizer" },
      { diplotype: "*1/*4", phenotype: "Intermediate Metabolizer" },
      { diplotype: "*1/*5", phenotype: "Intermediate Metabolizer" },
      { diplotype: "*1/*3", phenotype: "Intermediate Metabolizer" },
      { diplotype: "*1/*6", phenotype: "Intermediate Metabolizer" },
      { diplotype: "*1/*9", phenotype: "Normal Metabolizer" },
      { diplotype: "*1/*10", phenotype: "Normal Metabolizer" },
      { diplotype: "*1/*41", phenotype: "Normal Metabolizer" },
      { diplotype: "*2/*4", phenotype: "Intermediate Metabolizer" },
      { diplotype: "*2/*5", phenotype: "Intermediate Metabolizer" },
      { diplotype: "*4/*10", phenotype: "Intermediate Metabolizer" },
      { diplotype: "*4/*41", phenotype: "Intermediate Metabolizer" },
      { diplotype: "*10/*10", phenotype: "Intermediate Metabolizer" },
      { diplotype: "*10/*41", phenotype: "Intermediate Metabolizer" },
      { diplotype: "*41/*41", phenotype: "Intermediate Metabolizer" },
      { diplotype: "*4/*4", phenotype: "Poor Metabolizer" },
      { diplotype: "*4/*5", phenotype: "Poor Metabolizer" },
      { diplotype: "*3/*4", phenotype: "Poor Metabolizer" },
      { diplotype: "*4/*6", phenotype: "Poor Metabolizer" },
      { diplotype: "*5/*5", phenotype: "Poor Metabolizer" },
      { diplotype: "*3/*5", phenotype: "Poor Metabolizer" },
      { diplotype: "*1/*1xN", phenotype: "Ultrarapid Metabolizer" },
      { diplotype: "*1/*2xN", phenotype: "Ultrarapid Metabolizer" },
      { diplotype: "*2/*2xN", phenotype: "Ultrarapid Metabolizer" },
      { diplotype: "*1xN/*2", phenotype: "Ultrarapid Metabolizer" },
      { diplotype: "*1/*17", phenotype: "Normal Metabolizer" },
      { diplotype: "*1/*29", phenotype: "Normal Metabolizer" },
      { diplotype: "*17/*17", phenotype: "Intermediate Metabolizer" },
      { diplotype: "*4/*17", phenotype: "Intermediate Metabolizer" },
    ],
  },
  {
    index: 2,
    gene: "CYP2C9",
    slug: "cyp2c9",
    hgncId: "HGNC:2623",
    hgncSymbol: "CYP2C9",
    bits: 4,
    escapeCode: 15,
    diplotypes: [
      { diplotype: "*1/*1", phenotype: "Normal Metabolizer" },
      { diplotype: "*1/*2", phenotype: "Intermediate Metabolizer" },
      { diplotype: "*1/*3", phenotype: "Intermediate Metabolizer" },
      { diplotype: "*2/*2", phenotype: "Intermediate Metabolizer" },
      { diplotype: "*2/*3", phenotype: "Poor Metabolizer" },
      { diplotype: "*3/*3", phenotype: "Poor Metabolizer" },
      { diplotype: "*1/*5", phenotype: "Intermediate Metabolizer" },
      { diplotype: "*1/*6", phenotype: "Intermediate Metabolizer" },
      { diplotype: "*1/*8", phenotype: "Intermediate Metabolizer" },
      { diplotype: "*1/*11", phenotype: "Intermediate Metabolizer" },
      { diplotype: "*2/*8", phenotype: "Intermediate Metabolizer" },
      { diplotype: "*3/*5", phenotype: "Poor Metabolizer" },
      { diplotype: "*3/*6", phenotype: "Poor Metabolizer" },
      { diplotype: "*8/*8", phenotype: "Intermediate Metabolizer" },
      { diplotype: "*3/*8", phenotype: "Poor Metabolizer" },
    ],
  },
  {
    index: 3,
    gene: "VKORC1",
    slug: "vkorc1",
    hgncId: "HGNC:23663",
    hgncSymbol: "VKORC1",
    bits: 2,
    escapeCode: 3,
    diplotypes: [
      { diplotype: "G/G", phenotype: "Normal Warfarin Sensitivity" },
      { diplotype: "G/A", phenotype: "Intermediate Warfarin Sensitivity" },
      { diplotype: "A/A", phenotype: "High Warfarin Sensitivity" },
    ],
  },
  {
    index: 4,
    gene: "SLCO1B1",
    slug: "slco1b1",
    hgncId: "HGNC:10959",
    hgncSymbol: "SLCO1B1",
    bits: 4,
    escapeCode: 15,
    diplotypes: [
      { diplotype: "*1/*1", phenotype: "Normal Function" },
      { diplotype: "*1/*5", phenotype: "Decreased Function" },
      { diplotype: "*1/*15", phenotype: "Decreased Function" },
      { diplotype: "*5/*5", phenotype: "Poor Function" },
      { diplotype: "*5/*15", phenotype: "Poor Function" },
      { diplotype: "*15/*15", phenotype: "Poor Function" },
      { diplotype: "*1/*14", phenotype: "Increased Function" },
      { diplotype: "*14/*14", phenotype: "Increased Function" },
      { diplotype: "*1/*37", phenotype: "Normal Function" },
      { diplotype: "*37/*37", phenotype: "Normal Function" },
      { diplotype: "*14/*15", phenotype: "Decreased Function" },
      { diplotype: "*14/*5", phenotype: "Decreased Function" },
      { diplotype: "*5/*37", phenotype: "Decreased Function" },
      { diplotype: "*15/*37", phenotype: "Decreased Function" },
      { diplotype: "*1/*17", phenotype: "Decreased Function" },
    ],
  },
  {
    index: 5,
    gene: "DPYD",
    slug: "dpyd",
    hgncId: "HGNC:3012",
    hgncSymbol: "DPYD",
    bits: 4,
    escapeCode: 15,
    diplotypes: [
      { diplotype: "*1/*1", phenotype: "Normal Metabolizer" },
      { diplotype: "*1/*2A", phenotype: "Intermediate Metabolizer" },
      { diplotype: "*1/*13", phenotype: "Intermediate Metabolizer" },
      { diplotype: "*1/c.2846A>T", phenotype: "Intermediate Metabolizer" },
      { diplotype: "*1/HapB3", phenotype: "Intermediate Metabolizer" },
      { diplotype: "*2A/*2A", phenotype: "Poor Metabolizer" },
      { diplotype: "*2A/*13", phenotype: "Poor Metabolizer" },
      { diplotype: "*13/*13", phenotype: "Poor Metabolizer" },
      { diplotype: "*2A/c.2846A>T", phenotype: "Poor Metabolizer" },
      { diplotype: "*2A/HapB3", phenotype: "Poor Metabolizer" },
      { diplotype: "HapB3/HapB3", phenotype: "Intermediate Metabolizer" },
      { diplotype: "c.2846A>T/c.2846A>T", phenotype: "Intermediate Metabolizer" },
      { diplotype: "c.2846A>T/HapB3", phenotype: "Intermediate Metabolizer" },
      { diplotype: "*13/HapB3", phenotype: "Poor Metabolizer" },
      { diplotype: "*1/c.1905+1G>A", phenotype: "Intermediate Metabolizer" },
    ],
  },
  {
    index: 6,
    gene: "TPMT",
    slug: "tpmt",
    hgncId: "HGNC:12014",
    hgncSymbol: "TPMT",
    bits: 4,
    escapeCode: 15,
    diplotypes: [
      { diplotype: "*1/*1", phenotype: "Normal Metabolizer" },
      { diplotype: "*1/*2", phenotype: "Intermediate Metabolizer" },
      { diplotype: "*1/*3A", phenotype: "Intermediate Metabolizer" },
      { diplotype: "*1/*3B", phenotype: "Intermediate Metabolizer" },
      { diplotype: "*1/*3C", phenotype: "Intermediate Metabolizer" },
      { diplotype: "*3A/*3A", phenotype: "Poor Metabolizer" },
      { diplotype: "*3A/*3C", phenotype: "Poor Metabolizer" },
      { diplotype: "*2/*3A", phenotype: "Poor Metabolizer" },
      { diplotype: "*3C/*3C", phenotype: "Poor Metabolizer" },
      { diplotype: "*2/*3C", phenotype: "Poor Metabolizer" },
      { diplotype: "*2/*2", phenotype: "Poor Metabolizer" },
      { diplotype: "*3B/*3C", phenotype: "Poor Metabolizer" },
      { diplotype: "*1/*4", phenotype: "Intermediate Metabolizer" },
      { diplotype: "*1/*1S", phenotype: "Normal Metabolizer" },
      { diplotype: "*3A/*4", phenotype: "Poor Metabolizer" },
    ],
  },
  {
    index: 7,
    gene: "NUDT15",
    slug: "nudt15",
    hgncId: "HGNC:23063",
    hgncSymbol: "NUDT15",
    bits: 3,
    escapeCode: 7,
    diplotypes: [
      { diplotype: "*1/*1", phenotype: "Normal Metabolizer" },
      { diplotype: "*1/*2", phenotype: "Intermediate Metabolizer" },
      { diplotype: "*1/*3", phenotype: "Intermediate Metabolizer" },
      { diplotype: "*2/*2", phenotype: "Poor Metabolizer" },
      { diplotype: "*2/*3", phenotype: "Poor Metabolizer" },
      { diplotype: "*3/*3", phenotype: "Poor Metabolizer" },
      { diplotype: "*1/*9", phenotype: "Intermediate Metabolizer" },
    ],
  },
  {
    index: 8,
    gene: "UGT1A1",
    slug: "ugt1a1",
    hgncId: "HGNC:12530",
    hgncSymbol: "UGT1A1",
    bits: 3,
    escapeCode: 7,
    diplotypes: [
      { diplotype: "*1/*1", phenotype: "Normal Metabolizer" },
      { diplotype: "*1/*28", phenotype: "Intermediate Metabolizer" },
      { diplotype: "*1/*6", phenotype: "Intermediate Metabolizer" },
      { diplotype: "*28/*28", phenotype: "Poor Metabolizer" },
      { diplotype: "*6/*6", phenotype: "Poor Metabolizer" },
      { diplotype: "*6/*28", phenotype: "Poor Metabolizer" },
      { diplotype: "*1/*80", phenotype: "Intermediate Metabolizer" },
    ],
  },
  {
    index: 9,
    gene: "CYP3A5",
    slug: "cyp3a5",
    hgncId: "HGNC:2638",
    hgncSymbol: "CYP3A5",
    bits: 3,
    escapeCode: 7,
    diplotypes: [
      { diplotype: "*3/*3", phenotype: "Poor Metabolizer" },
      { diplotype: "*1/*1", phenotype: "Normal Metabolizer" },
      { diplotype: "*1/*3", phenotype: "Intermediate Metabolizer" },
      { diplotype: "*1/*6", phenotype: "Intermediate Metabolizer" },
      { diplotype: "*1/*7", phenotype: "Intermediate Metabolizer" },
      { diplotype: "*3/*6", phenotype: "Poor Metabolizer" },
      { diplotype: "*3/*7", phenotype: "Poor Metabolizer" },
    ],
  },
  {
    index: 10,
    gene: "HLA-B*57:01",
    slug: "hla-b-5701",
    hgncId: "HGNC:4932",
    hgncSymbol: "HLA-B",
    bits: 2,
    escapeCode: 2,
    diplotypes: [
      { diplotype: "negative", phenotype: "Low Risk Negative" },
      { diplotype: "positive", phenotype: "High Risk Positive" },
    ],
  },
  {
    index: 11,
    gene: "HLA-B*58:01",
    slug: "hla-b-5801",
    hgncId: "HGNC:4932",
    hgncSymbol: "HLA-B",
    bits: 2,
    escapeCode: 2,
    diplotypes: [
      { diplotype: "negative", phenotype: "Low Risk Negative" },
      { diplotype: "positive", phenotype: "High Risk Positive" },
    ],
  },
  {
    index: 12,
    gene: "HLA-B*15:02",
    slug: "hla-b-1502",
    hgncId: "HGNC:4932",
    hgncSymbol: "HLA-B",
    bits: 2,
    escapeCode: 2,
    diplotypes: [
      { diplotype: "negative", phenotype: "Low Risk Negative" },
      { diplotype: "positive", phenotype: "High Risk Positive" },
    ],
  },
  {
    index: 13,
    gene: "G6PD",
    slug: "g6pd",
    hgncId: "HGNC:4057",
    hgncSymbol: "G6PD",
    bits: 2,
    escapeCode: 3,
    diplotypes: [
      { diplotype: "normal", phenotype: "Normal Function" },
      { diplotype: "deficient", phenotype: "Deficient" },
      { diplotype: "variable", phenotype: "Variable Function" },
    ],
  },
];

const GENE_BY_NAME = new Map<string, GeneSpec>(GENE_SPECS.map((g) => [g.gene, g]));

/**
 * Builds a strictly closed primary-only FHIR R4 `Shc2PgxCpicCardContents` (`{ bundle, shlink? }`)
 * from a compact `PgxPanel` test specification.
 */
export function buildPgxCard(
  panel: PgxPanel,
  opts?: { useUuid?: boolean },
): Shc2PgxCpicCardContents {
  const useUuid = opts?.useUuid === true;
  const fullUrlFor = (idx: number): string =>
    useUuid
      ? `urn:uuid:00000000-0000-4000-8000-${String(idx + 1).padStart(12, "0")}`
      : `resource:${idx}`;

  const entries: Shc2PgxCpicBundleEntry[] = [];
  const patUrl = fullUrlFor(0);
  const pat: Shc2PgxCpicPatient = {
    resourceType: "Patient",
    id: "0",
    meta: { profile: [SHC2_PGX_PROFILES.patient] },
  };
  if (panel.patient.family !== undefined || (panel.patient.given && panel.patient.given.length > 0)) {
    const hn: { family?: string; given?: string[] } = {};
    if (panel.patient.family !== undefined) hn.family = panel.patient.family;
    if (panel.patient.given !== undefined) hn.given = [...panel.patient.given];
    pat.name = [hn];
  }
  if (panel.patient.birthDate !== undefined) pat.birthDate = panel.patient.birthDate;
  entries.push({ fullUrl: patUrl, resource: pat });

  let orgUrl: string | undefined;
  if (panel.lab) {
    orgUrl = fullUrlFor(entries.length);
    entries.push({
      fullUrl: orgUrl,
      resource: {
        resourceType: "Organization",
        id: "1",
        meta: { profile: [SHC2_PGX_PROFILES.organization] },
        name: panel.lab.name,
      },
    });
  }

  const reportUrl = fullUrlFor(entries.length);
  const obsBase = entries.length + 1;
  const genoRefs: { reference: string }[] = [];
  const genoEntries: Shc2PgxCpicBundleEntry[] = [];

  let customNum = 0;
  for (let i = 0; i < panel.results.length; i++) {
    const r = panel.results[i]!;
    const obsUrl = fullUrlFor(obsBase + i);
    genoRefs.push({ reference: obsUrl });

    let obsId: string;
    let geneVcc: Shc2PgxCpicCodeableConcept;
    let dipVal: Shc2PgxCpicGenotype["valueCodeableConcept"];

    if (typeof r.gene === "string") {
      const spec = GENE_BY_NAME.get(r.gene);
      if (!spec) throw new Error(`unknown built-in gene: ${r.gene}`);
      obsId = `geno-${spec.slug}`;
      geneVcc = {
        coding: [
          {
            system: "http://www.genenames.org",
            code: spec.hgncId,
            display: spec.hgncSymbol,
          },
        ],
        text: spec.gene,
      };
      const isBuiltinDip = spec.diplotypes.some((d) => d.diplotype === r.diplotype);
      dipVal = isBuiltinDip
        ? {
            coding: [
              {
                system: "https://cpicpgx.org/diplotype",
                code: `${spec.gene} ${r.diplotype}`,
                display: `${spec.gene} ${r.diplotype}`,
              },
            ],
            text: r.diplotype,
          }
        : { text: r.diplotype };
    } else {
      customNum += 1;
      obsId = `geno-custom-${customNum}`;
      geneVcc = r.gene;
      dipVal = { text: r.diplotype };
    }

    const genoObs: Shc2PgxCpicGenotype = {
      resourceType: "Observation",
      id: obsId,
      meta: { profile: [SHC2_PGX_PROFILES.genotype] },
      status: "final",
      category: [
        {
          coding: [
            {
              system: "http://terminology.hl7.org/CodeSystem/observation-category",
              code: "laboratory",
              display: "Laboratory",
            },
          ],
        },
        {
          coding: [
            {
              system: "http://terminology.hl7.org/CodeSystem/v2-0074",
              code: "GE",
              display: "Genetics",
            },
          ],
        },
      ],
      code: {
        coding: [
          {
            system: "http://loinc.org",
            code: "84413-4",
            display: "Genotype display name",
          },
        ],
      },
      subject: { reference: patUrl },
      effectiveDateTime: panel.testDate,
      ...(orgUrl ? { performer: [{ reference: orgUrl }] } : {}),
      valueCodeableConcept: dipVal,
      component: [
        {
          code: {
            coding: [
              {
                system: "http://loinc.org",
                code: "48018-6",
                display: "Gene studied [ID]",
              },
            ],
          },
          valueCodeableConcept: geneVcc,
        },
      ],
    };

    genoEntries.push({ fullUrl: obsUrl, resource: genoObs });
  }

  const report: Shc2PgxCpicGenomicReport = {
    resourceType: "DiagnosticReport",
    id: "pgx-report",
    meta: { profile: [SHC2_PGX_PROFILES.genomicReport] },
    status: "final",
    category: [
      {
        coding: [
          {
            system: "http://terminology.hl7.org/CodeSystem/v2-0074",
            code: "GE",
            display: "Genetics",
          },
        ],
      },
    ],
    code: {
      coding: [
        {
          system: "http://loinc.org",
          code: "51969-4",
          display: "Genetic analysis report",
        },
      ],
      text: "CPIC Pharmacogenomics Diplotype Panel",
    },
    subject: { reference: patUrl },
    effectiveDateTime: panel.testDate,
    ...(orgUrl ? { performer: [{ reference: orgUrl }] } : {}),
    result: genoRefs,
  };

  entries.push({ fullUrl: reportUrl, resource: report });
  entries.push(...genoEntries);

  const bundle: Shc2PgxCpicBundle = {
    resourceType: "Bundle",
    meta: { profile: [SHC2_PGX_PROFILES.bundle] },
    type: "collection",
    entry: entries,
  };

  const card: Shc2PgxCpicCardContents = { bundle };
  if (panel.shlink) card.shlink = { ...panel.shlink };
  return card;
}

/**
 * Extracts a PgxPanel back out of a decoded `{ bundle, shlink? }` card contents (or bare Bundle)
 * to verify 100% lossless round-trip of patient, lab, testDate, every gene/diplotype, and shlink.
 */
export function extractPanelFromBundle(output: any): PgxPanel {
  const isEnvelope = output && typeof output === "object" && !("resourceType" in output) && "bundle" in output;
  const bundle = isEnvelope ? output.bundle : output;
  if (bundle?.resourceType !== "Bundle" || !Array.isArray(bundle.entry)) {
    throw new Error("not a FHIR Bundle");
  }
  const resources = bundle.entry.map((e: any) => e.resource);
  const pat = resources.find((r: any) => r.resourceType === "Patient");
  const org = resources.find((r: any) => r.resourceType === "Organization");
  const report = resources.find((r: any) => r.resourceType === "DiagnosticReport");
  if (!pat || !report) throw new Error("Bundle missing Patient or DiagnosticReport");

  const patient: PgxPanel["patient"] = {};
  const name0 = pat.name?.[0];
  if (name0?.family) patient.family = name0.family;
  if (Array.isArray(name0?.given) && name0.given.length > 0) patient.given = [...name0.given];
  if (pat.birthDate) patient.birthDate = pat.birthDate;

  const results: PgxGeneResult[] = [];
  for (const r of resources) {
    if (r.resourceType !== "Observation") continue;
    const isGenotype = r.code?.coding?.some((c: any) => c.system === "http://loinc.org" && c.code === "84413-4");
    if (!isGenotype) continue;
    const geneComp = r.component?.find((c: any) =>
      c.code?.coding?.some((k: any) => k.system === "http://loinc.org" && k.code === "48018-6"),
    );
    const vcc = geneComp?.valueCodeableConcept;
    const diplotype = r.valueCodeableConcept?.text as string | undefined;
    if (!vcc || !diplotype) throw new Error("genotype observation missing gene or diplotype");
    if (typeof r.id === "string" && r.id.startsWith("geno-custom-")) {
      const cc: Shc2PgxCpicCodeableConcept = {};
      if (Array.isArray(vcc.coding) && vcc.coding.length > 0) {
        cc.coding = vcc.coding.map((c: any) => {
          const co: Shc2PgxCpicCoding = {};
          if (c.system !== undefined) co.system = c.system;
          if (c.code !== undefined) co.code = c.code;
          if (c.display !== undefined) co.display = c.display;
          return co;
        });
      }
      if (vcc.text !== undefined) cc.text = vcc.text;
      results.push({ gene: cc, diplotype });
    } else {
      const gene = vcc.text as PgxGene | undefined;
      if (!gene) throw new Error("built-in genotype observation missing gene text");
      results.push({ gene, diplotype });
    }
  }

  const panel: PgxPanel = { patient, testDate: report.effectiveDateTime, results };
  if (org?.name) panel.lab = { name: org.name };
  if (isEnvelope && output.shlink) {
    panel.shlink = {
      url: output.shlink.url,
      key: output.shlink.key,
      ...(output.shlink.exp !== undefined ? { exp: output.shlink.exp } : {}),
      ...(output.shlink.flag !== undefined ? { flag: output.shlink.flag } : {}),
      ...(output.shlink.label !== undefined ? { label: output.shlink.label } : {}),
    };
  }
  return panel;
}

/** Canonicalizes a PgxPanel by sorting built-in results into canonical PGX_GENES order followed by custom genes in input order. */
export function canonicalizePanel(panel: PgxPanel): PgxPanel {
  const order = new Map<string, number>(PGX_GENES.map((g, i) => [g, i]));
  const builtins = panel.results
    .filter((r) => typeof r.gene === "string")
    .sort((a, b) => (order.get(a.gene as string) ?? 99) - (order.get(b.gene as string) ?? 99));
  const customs = panel.results.filter((r) => typeof r.gene !== "string");
  const sorted = [...builtins, ...customs];
  const out: PgxPanel = {
    patient: {
      ...(panel.patient.family !== undefined ? { family: panel.patient.family } : {}),
      ...(panel.patient.given !== undefined ? { given: [...panel.patient.given] } : {}),
      ...(panel.patient.birthDate !== undefined ? { birthDate: panel.patient.birthDate } : {}),
    },
    testDate: panel.testDate,
    results: sorted.map((r) => ({ gene: r.gene, diplotype: r.diplotype })),
  };
  if (panel.lab) out.lab = { name: panel.lab.name };
  if (panel.shlink) {
    out.shlink = {
      url: panel.shlink.url,
      key: panel.shlink.key,
      ...(panel.shlink.exp !== undefined ? { exp: panel.shlink.exp } : {}),
      ...(panel.shlink.flag !== undefined ? { flag: panel.shlink.flag } : {}),
      ...(panel.shlink.label !== undefined ? { label: panel.shlink.label } : {}),
    };
  }
  return out;
}
