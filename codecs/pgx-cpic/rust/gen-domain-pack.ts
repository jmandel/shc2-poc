#!/usr/bin/env bun
/**
 * Deterministic Tier-3 CPIC Pharmacogenomics (`TPK2` v2) Domain Pack generator.
 *
 * Compiles all 139 built-in CPIC gene+diplotype pairs (`https://cpicpgx.org/diplotype`),
 * HGNC gene IDs, Genomics Reporting 3.0.0 LOINC / TBD / RxNorm codes into
 * `codecs/pgx-cpic/rust/core/assets/pgx-cpic.tpk.br`.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { brotliCompressSync, constants as zlibConstants } from "node:zlib";
import { encodeTpk2, Tpk2Reader, type Tpk2SystemInput } from "../../../tools/gen-tho-pack.ts";
import { GENE_SPECS } from "../test-helpers.ts";

const HERE = dirname(fileURLToPath(import.meta.url));
const outFlagIdx = process.argv.indexOf("--out");
const OUT_BR =
  outFlagIdx >= 0 && process.argv[outFlagIdx + 1]
    ? process.argv[outFlagIdx + 1]!
    : join(HERE, "core", "assets", "pgx-cpic.tpk.br");

const CS_CPIC_DIP = "https://cpicpgx.org/diplotype";
const CS_HGNC = "http://www.genenames.org";
const CS_LOINC = "http://loinc.org";
const CS_TBD = "http://hl7.org/fhir/uv/genomics-reporting/CodeSystem/tbd-codes-cs";
const CS_RXNORM = "http://www.nlm.nih.gov/research/umls/rxnorm";
const CS_CODEC_PROV = "https://lab.smarthealth.cards/CodeSystem/codec-provenance";

// Put the most frequent normal/common diplotypes across all 14 genes FIRST
// so they receive 1-byte uvarint ordinals (0..127) ahead of rarer diplotypes!
const commonDips: { code: string; pt: string }[] = [];
const rareDips: { code: string; pt: string }[] = [];

for (const spec of GENE_SPECS) {
  spec.diplotypes.forEach((d, idx) => {
    const label = `${spec.gene} ${d.diplotype}`;
    if (idx < 8) {
      commonDips.push({ code: label, pt: label });
    } else {
      rareDips.push({ code: label, pt: label });
    }
  });
}

const cpicDipConcepts = [...commonDips, ...rareDips];

const SYSTEMS: Tpk2SystemInput[] = [
  {
    system: CS_CPIC_DIP,
    concepts: cpicDipConcepts,
  },
  {
    system: CS_HGNC,
    concepts: [
      { code: "HGNC:2621", pt: "CYP2C19" },
      { code: "HGNC:2625", pt: "CYP2D6" },
      { code: "HGNC:2623", pt: "CYP2C9" },
      { code: "HGNC:23663", pt: "VKORC1" },
      { code: "HGNC:10959", pt: "SLCO1B1" },
      { code: "HGNC:3012", pt: "DPYD" },
      { code: "HGNC:12014", pt: "TPMT" },
      { code: "HGNC:23063", pt: "NUDT15" },
      { code: "HGNC:12530", pt: "UGT1A1" },
      { code: "HGNC:2638", pt: "CYP3A5" },
      { code: "HGNC:4932", pt: "HLA-B" },
      { code: "HGNC:4057", pt: "G6PD" },
    ],
  },
  {
    system: CS_LOINC,
    concepts: [
      { code: "51969-4", pt: "Genetic analysis report" },
      { code: "84413-4", pt: "Genotype display name" },
      { code: "53040-2", pt: "Genetic variation's effect on drug metabolism" },
      { code: "48018-6", pt: "Gene studied [ID]" },
      { code: "51963-7", pt: "Medication assessed [ID]" },
      { code: "LA25391-6", pt: "Normal metabolizer" },
      { code: "LA10317-8", pt: "Intermediate metabolizer" },
      { code: "LA9657-3", pt: "Poor metabolizer" },
      { code: "LA25390-8", pt: "Rapid metabolizer" },
      { code: "LA10315-2", pt: "Ultrarapid metabolizer" },
      { code: "LA25393-2", pt: "Normal function" },
      { code: "LA25395-7", pt: "Decreased function" },
      { code: "LA25394-0", pt: "Poor function" },
      { code: "LA25392-4", pt: "Increased function" },
      { code: "LA19541-4", pt: "High risk" },
      { code: "LA19542-2", pt: "Low risk" },
      { code: "LA11884-6", pt: "Indeterminate" },
    ],
  },
  {
    system: CS_TBD,
    concepts: [
      { code: "therapeutic-implication", pt: "Therapeutic Implication" },
      { code: "conclusion-string", pt: "Conclusion Text" },
    ],
  },
  {
    system: CS_RXNORM,
    concepts: [
      { code: "32968", pt: "clopidogrel" },
      { code: "121243", pt: "voriconazole" },
      { code: "2556", pt: "citalopram" },
      { code: "321988", pt: "escitalopram" },
      { code: "36437", pt: "sertraline" },
      { code: "7646", pt: "omeprazole" },
      { code: "2670", pt: "codeine" },
      { code: "10689", pt: "tramadol" },
      { code: "10324", pt: "tamoxifen" },
      { code: "704", pt: "amitriptyline" },
      { code: "26225", pt: "ondansetron" },
      { code: "11289", pt: "warfarin" },
      { code: "8183", pt: "phenytoin" },
      { code: "2121085", pt: "siponimod" },
      { code: "140587", pt: "celecoxib" },
      { code: "36567", pt: "simvastatin" },
      { code: "83367", pt: "atorvastatin" },
      { code: "301542", pt: "rosuvastatin" },
      { code: "4492", pt: "fluorouracil" },
      { code: "194000", pt: "capecitabine" },
      { code: "1256", pt: "azathioprine" },
      { code: "103", pt: "mercaptopurine" },
      { code: "10485", pt: "thioguanine" },
      { code: "51499", pt: "irinotecan" },
      { code: "343047", pt: "atazanavir" },
      { code: "42316", pt: "tacrolimus" },
      { code: "190521", pt: "abacavir" },
      { code: "519", pt: "allopurinol" },
      { code: "2002", pt: "carbamazepine" },
      { code: "32624", pt: "oxcarbazepine" },
      { code: "283821", pt: "rasburicase" },
      { code: "8687", pt: "primaquine" },
    ],
  },
  {
    system: CS_CODEC_PROV,
    concepts: [
      {
        code: "codec-derived",
        pt: "Synthesized by deterministic WASM codec from CPIC guideline snapshot",
      },
    ],
  },
];

const encoded = encodeTpk2({
  packName: "pgx-cpic-domain",
  packVersion: "3.0.0",
  systems: SYSTEMS,
  blockSize: 128,
  hasPriorityOrder: true,
});

const reader = new Tpk2Reader(encoded.bytes);
if (reader.totalConcepts !== encoded.conceptCount) {
  throw new Error(`Unexpected concept count: ${encoded.conceptCount}`);
}
for (let ord = 0; ord < reader.totalConcepts; ord++) {
  const c = reader.decodeOrdinal(ord);
  if (!c) throw new Error(`Missing ordinal ${ord}`);
  const found = reader.lookup(c.system, c.code);
  if (found !== ord) {
    throw new Error(`Round-trip lookup mismatch at ordinal ${ord}: got ${found}`);
  }
}

const br = brotliCompressSync(encoded.bytes, {
  params: {
    [zlibConstants.BROTLI_PARAM_QUALITY]: 11,
    [zlibConstants.BROTLI_PARAM_LGWIN]: 22,
  },
});

mkdirSync(dirname(OUT_BR), { recursive: true });
writeFileSync(OUT_BR, br);
console.log(
  `Wrote ${OUT_BR}: ${encoded.systemCount} systems, ${encoded.conceptCount} concepts, raw=${encoded.bytes.length} B, br11=${br.length} B`,
);
