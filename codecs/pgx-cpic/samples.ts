/**
 * Four realistic clinical pharmacogenomics showcase panels (all with clearly fictional identities).
 */
import type { PgxPanel } from "./model.d.ts";

export interface PgxSample {
  id: string;
  title: string;
  description: string;
  panel: PgxPanel;
}

export const SAMPLES: readonly PgxSample[] = [
  {
    id: "high-risk-multi",
    title: "High-Risk Multi-Gene Profile",
    description:
      "Multi-system high-risk PGx profile: CYP2C19 *2/*2 (avoid clopidogrel), CYP2D6 *4/*4 (avoid codeine/tramadol), DPYD *1/*2A (50% 5-FU/capecitabine reduction), SLCO1B1 *5/*5 (avoid simvastatin), HLA-B*57:01 positive (abacavir contraindicated).",
    panel: {
      patient: {
        family: "Vance",
        given: ["Elena", "M."],
        birthDate: "1974-08-19",
      },
      lab: { name: "Meridian Clinical Genomics Lab" },
      testDate: "2026-04-12",
      results: [
        { gene: "CYP2C19", diplotype: "*2/*2" },
        { gene: "CYP2D6", diplotype: "*4/*4" },
        { gene: "SLCO1B1", diplotype: "*5/*5" },
        { gene: "DPYD", diplotype: "*1/*2A" },
        { gene: "HLA-B*57:01", diplotype: "positive" },
      ],
    },
  },
  {
    id: "cardio-warfarin",
    title: "Cardiology / Anticoagulation Panel",
    description:
      "Cardiology & anticoagulation panel: CYP2C19 *1/*17 (Rapid), CYP2C9 *1/*3 (Intermediate), VKORC1 A/A (High Warfarin Sensitivity -> major warfarin dose reduction), SLCO1B1 *1/*5 (Decreased Function).",
    panel: {
      patient: {
        family: "Okafor",
        given: ["Marcus"],
        birthDate: "1959-11-03",
      },
      lab: { name: "Heartland Precision Diagnostics" },
      testDate: "2026-05-01",
      results: [
        { gene: "CYP2C19", diplotype: "*1/*17" },
        { gene: "CYP2C9", diplotype: "*1/*3" },
        { gene: "VKORC1", diplotype: "A/A" },
        { gene: "SLCO1B1", diplotype: "*1/*5" },
      ],
    },
  },
  {
    id: "oncology-immuno",
    title: "Oncology & Transplant Safety Panel",
    description:
      "Oncology & transplant safety panel: DPYD *2A/*2A (Poor Metabolizer -> AVOID 5-FU/capecitabine), TPMT *1/*3A (Intermediate), NUDT15 *1/*3 (Intermediate), UGT1A1 *28/*28 (Poor Metabolizer -> reduce irinotecan), CYP3A5 *1/*3 (Intermediate expresser -> higher tacrolimus dose).",
    panel: {
      patient: {
        family: "Takahashi",
        given: ["Kenji"],
        birthDate: "1968-02-27",
      },
      lab: { name: "Pacific Oncology Genomics" },
      testDate: "2026-06-15",
      results: [
        { gene: "DPYD", diplotype: "*2A/*2A" },
        { gene: "TPMT", diplotype: "*1/*3A" },
        { gene: "NUDT15", diplotype: "*1/*3" },
        { gene: "UGT1A1", diplotype: "*28/*28" },
        { gene: "CYP3A5", diplotype: "*1/*3" },
      ],
    },
  },
  {
    id: "all-normal-14",
    title: "All 14 Genes Tested — Normal / Low-Risk Baseline",
    description:
      "Complete 14-gene preemptive pharmacogenomics baseline panel with normal / low-risk genotypes across all 14 CPIC genes and 0 clinical safety alerts.",
    panel: {
      patient: {
        family: "Lindqvist",
        given: ["Soren"],
        birthDate: "1991-07-14",
      },
      lab: { name: "Northstar Preemptive PGx" },
      testDate: "2026-07-20",
      results: [
        { gene: "CYP2C19", diplotype: "*1/*1" },
        { gene: "CYP2D6", diplotype: "*1/*1" },
        { gene: "CYP2C9", diplotype: "*1/*1" },
        { gene: "VKORC1", diplotype: "G/G" },
        { gene: "SLCO1B1", diplotype: "*1/*1" },
        { gene: "DPYD", diplotype: "*1/*1" },
        { gene: "TPMT", diplotype: "*1/*1" },
        { gene: "NUDT15", diplotype: "*1/*1" },
        { gene: "UGT1A1", diplotype: "*1/*1" },
        { gene: "CYP3A5", diplotype: "*3/*3" },
        { gene: "HLA-B*57:01", diplotype: "negative" },
        { gene: "HLA-B*58:01", diplotype: "negative" },
        { gene: "HLA-B*15:02", diplotype: "negative" },
        { gene: "G6PD", diplotype: "normal" },
      ],
    },
  },
];

export const HYBRID_SAMPLE: PgxSample = {
  id: "high-risk-hybrid-shl",
  title: "14-Gene High-Risk PGx Panel + Embedded 1A SHLink (ML-DSA-65 Provenance)",
  description:
    "Full 14-gene high-risk pharmacogenomics panel with immediate offline CPIC safety alerts plus an embedded 1A SMART Health Link pointing to the full lab report and ML-DSA-65 cryptographic provenance.",
  panel: {
    patient: {
      family: "Vance",
      given: ["Elena", "M."],
      birthDate: "1974-08-19",
    },
    lab: { name: "Meridian Clinical Genomics Lab" },
    testDate: "2026-04-12",
    results: [
      { gene: "CYP2C19", diplotype: "*2/*2" },
      { gene: "CYP2D6", diplotype: "*4/*4" },
      { gene: "CYP2C9", diplotype: "*1/*3" },
      { gene: "VKORC1", diplotype: "A/A" },
      { gene: "SLCO1B1", diplotype: "*5/*5" },
      { gene: "DPYD", diplotype: "*1/*2A" },
      { gene: "TPMT", diplotype: "*1/*3A" },
      { gene: "NUDT15", diplotype: "*1/*3" },
      { gene: "UGT1A1", diplotype: "*28/*28" },
      { gene: "CYP3A5", diplotype: "*1/*3" },
      { gene: "HLA-B*57:01", diplotype: "positive" },
      { gene: "HLA-B*58:01", diplotype: "negative" },
      { gene: "HLA-B*15:02", diplotype: "negative" },
      { gene: "G6PD", diplotype: "deficient" },
    ],
    shlink: {
      url: "https://labs.meridian-genomics.example/shl/pgx-2026-vance-mldsa65",
      key: "cGd4LWNwaWMtMjAyNi1zaGwtbWwtZHNhLTY1LWtleSE",
      exp: 1807574400,
      flag: "L",
      label: "Full 14-Gene PGx Lab Report & ML-DSA-65 Signature",
    },
  },
};
