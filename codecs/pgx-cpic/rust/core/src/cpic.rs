//! Embedded CPIC Pharmacogenomics Clinical Knowledge Table (14 core pharmacogenes).
//! Zero floats, zero heap allocation, static read-only tables.

pub const NUM_GENES: usize = 14;

#[derive(Clone, Copy, PartialEq, Eq)]
#[repr(u8)]
pub enum Phenotype {
    NormalMetabolizer = 0,
    IntermediateMetabolizer = 1,
    PoorMetabolizer = 2,
    RapidMetabolizer = 3,
    UltrarapidMetabolizer = 4,
    NormalFunction = 5,
    DecreasedFunction = 6,
    PoorFunction = 7,
    IncreasedFunction = 8,
    NormalWarfarin = 9,
    IntermediateWarfarin = 10,
    HighWarfarin = 11,
    LowRiskNegative = 12,
    HighRiskPositive = 13,
    Deficient = 14,
    VariableFunction = 15,
    Indeterminate = 16,
}

pub struct PhenoMeta {
    pub display: &'static str,
    pub loinc_code: &'static str,
    pub loinc_display: &'static str,
    pub interp_code: &'static str,
    pub interp_display: &'static str,
}

impl Phenotype {
    pub const fn meta(self) -> PhenoMeta {
        match self {
            Self::NormalMetabolizer => PhenoMeta {
                display: "Normal Metabolizer",
                loinc_code: "LA25391-6",
                loinc_display: "Normal metabolizer",
                interp_code: "N",
                interp_display: "Normal",
            },
            Self::IntermediateMetabolizer => PhenoMeta {
                display: "Intermediate Metabolizer",
                loinc_code: "LA10317-8",
                loinc_display: "Intermediate metabolizer",
                interp_code: "A",
                interp_display: "Abnormal",
            },
            Self::PoorMetabolizer => PhenoMeta {
                display: "Poor Metabolizer",
                loinc_code: "LA9657-3",
                loinc_display: "Poor metabolizer",
                interp_code: "A",
                interp_display: "Abnormal",
            },
            Self::RapidMetabolizer => PhenoMeta {
                display: "Rapid Metabolizer",
                loinc_code: "LA25390-8",
                loinc_display: "Rapid metabolizer",
                interp_code: "A",
                interp_display: "Abnormal",
            },
            Self::UltrarapidMetabolizer => PhenoMeta {
                display: "Ultrarapid Metabolizer",
                loinc_code: "LA10315-2",
                loinc_display: "Ultrarapid metabolizer",
                interp_code: "A",
                interp_display: "Abnormal",
            },
            Self::NormalFunction => PhenoMeta {
                display: "Normal Function",
                loinc_code: "LA25393-2",
                loinc_display: "Normal function",
                interp_code: "N",
                interp_display: "Normal",
            },
            Self::DecreasedFunction => PhenoMeta {
                display: "Decreased Function",
                loinc_code: "LA25395-7",
                loinc_display: "Decreased function",
                interp_code: "A",
                interp_display: "Abnormal",
            },
            Self::PoorFunction => PhenoMeta {
                display: "Poor Function",
                loinc_code: "LA25394-0",
                loinc_display: "Poor function",
                interp_code: "A",
                interp_display: "Abnormal",
            },
            Self::IncreasedFunction => PhenoMeta {
                display: "Increased Function",
                loinc_code: "LA25392-4",
                loinc_display: "Increased function",
                interp_code: "N",
                interp_display: "Normal",
            },
            Self::NormalWarfarin => PhenoMeta {
                display: "Normal Warfarin Sensitivity",
                loinc_code: "LA25393-2",
                loinc_display: "Normal function",
                interp_code: "N",
                interp_display: "Normal",
            },
            Self::IntermediateWarfarin => PhenoMeta {
                display: "Intermediate Warfarin Sensitivity",
                loinc_code: "LA25395-7",
                loinc_display: "Decreased function",
                interp_code: "A",
                interp_display: "Abnormal",
            },
            Self::HighWarfarin => PhenoMeta {
                display: "High Warfarin Sensitivity",
                loinc_code: "LA19541-4",
                loinc_display: "High risk",
                interp_code: "H",
                interp_display: "High",
            },
            Self::LowRiskNegative => PhenoMeta {
                display: "Low Risk Negative",
                loinc_code: "LA19542-2",
                loinc_display: "Low risk",
                interp_code: "NEG",
                interp_display: "Negative",
            },
            Self::HighRiskPositive => PhenoMeta {
                display: "High Risk Positive",
                loinc_code: "LA19541-4",
                loinc_display: "High risk",
                interp_code: "POS",
                interp_display: "Positive",
            },
            Self::Deficient => PhenoMeta {
                display: "Deficient",
                loinc_code: "LA25394-0",
                loinc_display: "Poor function",
                interp_code: "A",
                interp_display: "Abnormal",
            },
            Self::VariableFunction => PhenoMeta {
                display: "Variable Function",
                loinc_code: "LA25395-7",
                loinc_display: "Decreased function",
                interp_code: "A",
                interp_display: "Abnormal",
            },
            Self::Indeterminate => PhenoMeta {
                display: "Indeterminate",
                loinc_code: "LA11884-6",
                loinc_display: "Indeterminate",
                interp_code: "IND",
                interp_display: "Indeterminate",
            },
        }
    }
}

#[derive(Clone, Copy)]
pub struct DiplotypeEntry {
    pub diplotype: &'static str,
    pub phenotype: Phenotype,
}

#[derive(Clone, Copy)]
pub struct AlertRule {
    pub severity: &'static str, // "high" | "moderate" | "low"
    pub rxnorm: &'static str,
    pub drug: &'static str,
    pub implication: &'static str,
    pub recommendation: &'static str,
    pub guideline_url: &'static str,
}

impl AlertRule {
    pub fn severity_interp(&self) -> (&'static str, &'static str) {
        if self.severity.as_bytes() == b"high" {
            ("AA", "Critical abnormal")
        } else {
            ("A", "Abnormal")
        }
    }
}

pub struct GeneDef {
    pub index: u8,
    pub gene: &'static str,
    pub slug: &'static str,
    pub hgnc_id: &'static str,
    pub hgnc_symbol: &'static str,
    pub bits: u8,
    pub escape_code: u8,
    pub diplotypes: &'static [DiplotypeEntry],
}

const CYP2C19_DIPS: &[DiplotypeEntry] = &[
    DiplotypeEntry { diplotype: "*1/*1", phenotype: Phenotype::NormalMetabolizer },
    DiplotypeEntry { diplotype: "*1/*2", phenotype: Phenotype::IntermediateMetabolizer },
    DiplotypeEntry { diplotype: "*1/*3", phenotype: Phenotype::IntermediateMetabolizer },
    DiplotypeEntry { diplotype: "*2/*2", phenotype: Phenotype::PoorMetabolizer },
    DiplotypeEntry { diplotype: "*2/*3", phenotype: Phenotype::PoorMetabolizer },
    DiplotypeEntry { diplotype: "*3/*3", phenotype: Phenotype::PoorMetabolizer },
    DiplotypeEntry { diplotype: "*1/*17", phenotype: Phenotype::RapidMetabolizer },
    DiplotypeEntry { diplotype: "*17/*17", phenotype: Phenotype::UltrarapidMetabolizer },
    DiplotypeEntry { diplotype: "*2/*17", phenotype: Phenotype::IntermediateMetabolizer },
    DiplotypeEntry { diplotype: "*3/*17", phenotype: Phenotype::IntermediateMetabolizer },
    DiplotypeEntry { diplotype: "*1/*4", phenotype: Phenotype::IntermediateMetabolizer },
    DiplotypeEntry { diplotype: "*2/*4", phenotype: Phenotype::PoorMetabolizer },
    DiplotypeEntry { diplotype: "*4/*4", phenotype: Phenotype::PoorMetabolizer },
    DiplotypeEntry { diplotype: "*1/*8", phenotype: Phenotype::IntermediateMetabolizer },
    DiplotypeEntry { diplotype: "*1/*38", phenotype: Phenotype::NormalMetabolizer },
];

const CYP2D6_DIPS: &[DiplotypeEntry] = &[
    DiplotypeEntry { diplotype: "*1/*1", phenotype: Phenotype::NormalMetabolizer },
    DiplotypeEntry { diplotype: "*1/*2", phenotype: Phenotype::NormalMetabolizer },
    DiplotypeEntry { diplotype: "*2/*2", phenotype: Phenotype::NormalMetabolizer },
    DiplotypeEntry { diplotype: "*1/*4", phenotype: Phenotype::IntermediateMetabolizer },
    DiplotypeEntry { diplotype: "*1/*5", phenotype: Phenotype::IntermediateMetabolizer },
    DiplotypeEntry { diplotype: "*1/*3", phenotype: Phenotype::IntermediateMetabolizer },
    DiplotypeEntry { diplotype: "*1/*6", phenotype: Phenotype::IntermediateMetabolizer },
    DiplotypeEntry { diplotype: "*1/*9", phenotype: Phenotype::NormalMetabolizer },
    DiplotypeEntry { diplotype: "*1/*10", phenotype: Phenotype::NormalMetabolizer },
    DiplotypeEntry { diplotype: "*1/*41", phenotype: Phenotype::NormalMetabolizer },
    DiplotypeEntry { diplotype: "*2/*4", phenotype: Phenotype::IntermediateMetabolizer },
    DiplotypeEntry { diplotype: "*2/*5", phenotype: Phenotype::IntermediateMetabolizer },
    DiplotypeEntry { diplotype: "*4/*10", phenotype: Phenotype::IntermediateMetabolizer },
    DiplotypeEntry { diplotype: "*4/*41", phenotype: Phenotype::IntermediateMetabolizer },
    DiplotypeEntry { diplotype: "*10/*10", phenotype: Phenotype::IntermediateMetabolizer },
    DiplotypeEntry { diplotype: "*10/*41", phenotype: Phenotype::IntermediateMetabolizer },
    DiplotypeEntry { diplotype: "*41/*41", phenotype: Phenotype::IntermediateMetabolizer },
    DiplotypeEntry { diplotype: "*4/*4", phenotype: Phenotype::PoorMetabolizer },
    DiplotypeEntry { diplotype: "*4/*5", phenotype: Phenotype::PoorMetabolizer },
    DiplotypeEntry { diplotype: "*3/*4", phenotype: Phenotype::PoorMetabolizer },
    DiplotypeEntry { diplotype: "*4/*6", phenotype: Phenotype::PoorMetabolizer },
    DiplotypeEntry { diplotype: "*5/*5", phenotype: Phenotype::PoorMetabolizer },
    DiplotypeEntry { diplotype: "*3/*5", phenotype: Phenotype::PoorMetabolizer },
    DiplotypeEntry { diplotype: "*1/*1xN", phenotype: Phenotype::UltrarapidMetabolizer },
    DiplotypeEntry { diplotype: "*1/*2xN", phenotype: Phenotype::UltrarapidMetabolizer },
    DiplotypeEntry { diplotype: "*2/*2xN", phenotype: Phenotype::UltrarapidMetabolizer },
    DiplotypeEntry { diplotype: "*1xN/*2", phenotype: Phenotype::UltrarapidMetabolizer },
    DiplotypeEntry { diplotype: "*1/*17", phenotype: Phenotype::NormalMetabolizer },
    DiplotypeEntry { diplotype: "*1/*29", phenotype: Phenotype::NormalMetabolizer },
    DiplotypeEntry { diplotype: "*17/*17", phenotype: Phenotype::IntermediateMetabolizer },
    DiplotypeEntry { diplotype: "*4/*17", phenotype: Phenotype::IntermediateMetabolizer },
];

const CYP2C9_DIPS: &[DiplotypeEntry] = &[
    DiplotypeEntry { diplotype: "*1/*1", phenotype: Phenotype::NormalMetabolizer },
    DiplotypeEntry { diplotype: "*1/*2", phenotype: Phenotype::IntermediateMetabolizer },
    DiplotypeEntry { diplotype: "*1/*3", phenotype: Phenotype::IntermediateMetabolizer },
    DiplotypeEntry { diplotype: "*2/*2", phenotype: Phenotype::IntermediateMetabolizer },
    DiplotypeEntry { diplotype: "*2/*3", phenotype: Phenotype::PoorMetabolizer },
    DiplotypeEntry { diplotype: "*3/*3", phenotype: Phenotype::PoorMetabolizer },
    DiplotypeEntry { diplotype: "*1/*5", phenotype: Phenotype::IntermediateMetabolizer },
    DiplotypeEntry { diplotype: "*1/*6", phenotype: Phenotype::IntermediateMetabolizer },
    DiplotypeEntry { diplotype: "*1/*8", phenotype: Phenotype::IntermediateMetabolizer },
    DiplotypeEntry { diplotype: "*1/*11", phenotype: Phenotype::IntermediateMetabolizer },
    DiplotypeEntry { diplotype: "*2/*8", phenotype: Phenotype::IntermediateMetabolizer },
    DiplotypeEntry { diplotype: "*3/*5", phenotype: Phenotype::PoorMetabolizer },
    DiplotypeEntry { diplotype: "*3/*6", phenotype: Phenotype::PoorMetabolizer },
    DiplotypeEntry { diplotype: "*8/*8", phenotype: Phenotype::IntermediateMetabolizer },
    DiplotypeEntry { diplotype: "*3/*8", phenotype: Phenotype::PoorMetabolizer },
];

const VKORC1_DIPS: &[DiplotypeEntry] = &[
    DiplotypeEntry { diplotype: "G/G", phenotype: Phenotype::NormalWarfarin },
    DiplotypeEntry { diplotype: "G/A", phenotype: Phenotype::IntermediateWarfarin },
    DiplotypeEntry { diplotype: "A/A", phenotype: Phenotype::HighWarfarin },
];

const SLCO1B1_DIPS: &[DiplotypeEntry] = &[
    DiplotypeEntry { diplotype: "*1/*1", phenotype: Phenotype::NormalFunction },
    DiplotypeEntry { diplotype: "*1/*5", phenotype: Phenotype::DecreasedFunction },
    DiplotypeEntry { diplotype: "*1/*15", phenotype: Phenotype::DecreasedFunction },
    DiplotypeEntry { diplotype: "*5/*5", phenotype: Phenotype::PoorFunction },
    DiplotypeEntry { diplotype: "*5/*15", phenotype: Phenotype::PoorFunction },
    DiplotypeEntry { diplotype: "*15/*15", phenotype: Phenotype::PoorFunction },
    DiplotypeEntry { diplotype: "*1/*14", phenotype: Phenotype::IncreasedFunction },
    DiplotypeEntry { diplotype: "*14/*14", phenotype: Phenotype::IncreasedFunction },
    DiplotypeEntry { diplotype: "*1/*37", phenotype: Phenotype::NormalFunction },
    DiplotypeEntry { diplotype: "*37/*37", phenotype: Phenotype::NormalFunction },
    DiplotypeEntry { diplotype: "*14/*15", phenotype: Phenotype::DecreasedFunction },
    DiplotypeEntry { diplotype: "*14/*5", phenotype: Phenotype::DecreasedFunction },
    DiplotypeEntry { diplotype: "*5/*37", phenotype: Phenotype::DecreasedFunction },
    DiplotypeEntry { diplotype: "*15/*37", phenotype: Phenotype::DecreasedFunction },
    DiplotypeEntry { diplotype: "*1/*17", phenotype: Phenotype::DecreasedFunction },
];

const DPYD_DIPS: &[DiplotypeEntry] = &[
    DiplotypeEntry { diplotype: "*1/*1", phenotype: Phenotype::NormalMetabolizer },
    DiplotypeEntry { diplotype: "*1/*2A", phenotype: Phenotype::IntermediateMetabolizer },
    DiplotypeEntry { diplotype: "*1/*13", phenotype: Phenotype::IntermediateMetabolizer },
    DiplotypeEntry { diplotype: "*1/c.2846A>T", phenotype: Phenotype::IntermediateMetabolizer },
    DiplotypeEntry { diplotype: "*1/HapB3", phenotype: Phenotype::IntermediateMetabolizer },
    DiplotypeEntry { diplotype: "*2A/*2A", phenotype: Phenotype::PoorMetabolizer },
    DiplotypeEntry { diplotype: "*2A/*13", phenotype: Phenotype::PoorMetabolizer },
    DiplotypeEntry { diplotype: "*13/*13", phenotype: Phenotype::PoorMetabolizer },
    DiplotypeEntry { diplotype: "*2A/c.2846A>T", phenotype: Phenotype::PoorMetabolizer },
    DiplotypeEntry { diplotype: "*2A/HapB3", phenotype: Phenotype::PoorMetabolizer },
    DiplotypeEntry { diplotype: "HapB3/HapB3", phenotype: Phenotype::IntermediateMetabolizer },
    DiplotypeEntry { diplotype: "c.2846A>T/c.2846A>T", phenotype: Phenotype::IntermediateMetabolizer },
    DiplotypeEntry { diplotype: "c.2846A>T/HapB3", phenotype: Phenotype::IntermediateMetabolizer },
    DiplotypeEntry { diplotype: "*13/HapB3", phenotype: Phenotype::PoorMetabolizer },
    DiplotypeEntry { diplotype: "*1/c.1905+1G>A", phenotype: Phenotype::IntermediateMetabolizer },
];

const TPMT_DIPS: &[DiplotypeEntry] = &[
    DiplotypeEntry { diplotype: "*1/*1", phenotype: Phenotype::NormalMetabolizer },
    DiplotypeEntry { diplotype: "*1/*2", phenotype: Phenotype::IntermediateMetabolizer },
    DiplotypeEntry { diplotype: "*1/*3A", phenotype: Phenotype::IntermediateMetabolizer },
    DiplotypeEntry { diplotype: "*1/*3B", phenotype: Phenotype::IntermediateMetabolizer },
    DiplotypeEntry { diplotype: "*1/*3C", phenotype: Phenotype::IntermediateMetabolizer },
    DiplotypeEntry { diplotype: "*3A/*3A", phenotype: Phenotype::PoorMetabolizer },
    DiplotypeEntry { diplotype: "*3A/*3C", phenotype: Phenotype::PoorMetabolizer },
    DiplotypeEntry { diplotype: "*2/*3A", phenotype: Phenotype::PoorMetabolizer },
    DiplotypeEntry { diplotype: "*3C/*3C", phenotype: Phenotype::PoorMetabolizer },
    DiplotypeEntry { diplotype: "*2/*3C", phenotype: Phenotype::PoorMetabolizer },
    DiplotypeEntry { diplotype: "*2/*2", phenotype: Phenotype::PoorMetabolizer },
    DiplotypeEntry { diplotype: "*3B/*3C", phenotype: Phenotype::PoorMetabolizer },
    DiplotypeEntry { diplotype: "*1/*4", phenotype: Phenotype::IntermediateMetabolizer },
    DiplotypeEntry { diplotype: "*1/*1S", phenotype: Phenotype::NormalMetabolizer },
    DiplotypeEntry { diplotype: "*3A/*4", phenotype: Phenotype::PoorMetabolizer },
];

const NUDT15_DIPS: &[DiplotypeEntry] = &[
    DiplotypeEntry { diplotype: "*1/*1", phenotype: Phenotype::NormalMetabolizer },
    DiplotypeEntry { diplotype: "*1/*2", phenotype: Phenotype::IntermediateMetabolizer },
    DiplotypeEntry { diplotype: "*1/*3", phenotype: Phenotype::IntermediateMetabolizer },
    DiplotypeEntry { diplotype: "*2/*2", phenotype: Phenotype::PoorMetabolizer },
    DiplotypeEntry { diplotype: "*2/*3", phenotype: Phenotype::PoorMetabolizer },
    DiplotypeEntry { diplotype: "*3/*3", phenotype: Phenotype::PoorMetabolizer },
    DiplotypeEntry { diplotype: "*1/*9", phenotype: Phenotype::IntermediateMetabolizer },
];

const UGT1A1_DIPS: &[DiplotypeEntry] = &[
    DiplotypeEntry { diplotype: "*1/*1", phenotype: Phenotype::NormalMetabolizer },
    DiplotypeEntry { diplotype: "*1/*28", phenotype: Phenotype::IntermediateMetabolizer },
    DiplotypeEntry { diplotype: "*1/*6", phenotype: Phenotype::IntermediateMetabolizer },
    DiplotypeEntry { diplotype: "*28/*28", phenotype: Phenotype::PoorMetabolizer },
    DiplotypeEntry { diplotype: "*6/*6", phenotype: Phenotype::PoorMetabolizer },
    DiplotypeEntry { diplotype: "*6/*28", phenotype: Phenotype::PoorMetabolizer },
    DiplotypeEntry { diplotype: "*1/*80", phenotype: Phenotype::IntermediateMetabolizer },
];

const CYP3A5_DIPS: &[DiplotypeEntry] = &[
    DiplotypeEntry { diplotype: "*3/*3", phenotype: Phenotype::PoorMetabolizer },
    DiplotypeEntry { diplotype: "*1/*1", phenotype: Phenotype::NormalMetabolizer },
    DiplotypeEntry { diplotype: "*1/*3", phenotype: Phenotype::IntermediateMetabolizer },
    DiplotypeEntry { diplotype: "*1/*6", phenotype: Phenotype::IntermediateMetabolizer },
    DiplotypeEntry { diplotype: "*1/*7", phenotype: Phenotype::IntermediateMetabolizer },
    DiplotypeEntry { diplotype: "*3/*6", phenotype: Phenotype::PoorMetabolizer },
    DiplotypeEntry { diplotype: "*3/*7", phenotype: Phenotype::PoorMetabolizer },
];

const HLA_DIPS: &[DiplotypeEntry] = &[
    DiplotypeEntry { diplotype: "negative", phenotype: Phenotype::LowRiskNegative },
    DiplotypeEntry { diplotype: "positive", phenotype: Phenotype::HighRiskPositive },
];

const G6PD_DIPS: &[DiplotypeEntry] = &[
    DiplotypeEntry { diplotype: "normal", phenotype: Phenotype::NormalFunction },
    DiplotypeEntry { diplotype: "deficient", phenotype: Phenotype::Deficient },
    DiplotypeEntry { diplotype: "variable", phenotype: Phenotype::VariableFunction },
];

pub const GENES: [GeneDef; NUM_GENES] = [
    GeneDef { index: 0, gene: "CYP2C19", slug: "cyp2c19", hgnc_id: "HGNC:2621", hgnc_symbol: "CYP2C19", bits: 4, escape_code: 15, diplotypes: CYP2C19_DIPS },
    GeneDef { index: 1, gene: "CYP2D6", slug: "cyp2d6", hgnc_id: "HGNC:2625", hgnc_symbol: "CYP2D6", bits: 5, escape_code: 31, diplotypes: CYP2D6_DIPS },
    GeneDef { index: 2, gene: "CYP2C9", slug: "cyp2c9", hgnc_id: "HGNC:2623", hgnc_symbol: "CYP2C9", bits: 4, escape_code: 15, diplotypes: CYP2C9_DIPS },
    GeneDef { index: 3, gene: "VKORC1", slug: "vkorc1", hgnc_id: "HGNC:23663", hgnc_symbol: "VKORC1", bits: 2, escape_code: 3, diplotypes: VKORC1_DIPS },
    GeneDef { index: 4, gene: "SLCO1B1", slug: "slco1b1", hgnc_id: "HGNC:10959", hgnc_symbol: "SLCO1B1", bits: 4, escape_code: 15, diplotypes: SLCO1B1_DIPS },
    GeneDef { index: 5, gene: "DPYD", slug: "dpyd", hgnc_id: "HGNC:3012", hgnc_symbol: "DPYD", bits: 4, escape_code: 15, diplotypes: DPYD_DIPS },
    GeneDef { index: 6, gene: "TPMT", slug: "tpmt", hgnc_id: "HGNC:12014", hgnc_symbol: "TPMT", bits: 4, escape_code: 15, diplotypes: TPMT_DIPS },
    GeneDef { index: 7, gene: "NUDT15", slug: "nudt15", hgnc_id: "HGNC:23063", hgnc_symbol: "NUDT15", bits: 3, escape_code: 7, diplotypes: NUDT15_DIPS },
    GeneDef { index: 8, gene: "UGT1A1", slug: "ugt1a1", hgnc_id: "HGNC:12530", hgnc_symbol: "UGT1A1", bits: 3, escape_code: 7, diplotypes: UGT1A1_DIPS },
    GeneDef { index: 9, gene: "CYP3A5", slug: "cyp3a5", hgnc_id: "HGNC:2638", hgnc_symbol: "CYP3A5", bits: 3, escape_code: 7, diplotypes: CYP3A5_DIPS },
    GeneDef { index: 10, gene: "HLA-B*57:01", slug: "hla-b-5701", hgnc_id: "HGNC:4932", hgnc_symbol: "HLA-B", bits: 2, escape_code: 2, diplotypes: HLA_DIPS },
    GeneDef { index: 11, gene: "HLA-B*58:01", slug: "hla-b-5801", hgnc_id: "HGNC:4932", hgnc_symbol: "HLA-B", bits: 2, escape_code: 2, diplotypes: HLA_DIPS },
    GeneDef { index: 12, gene: "HLA-B*15:02", slug: "hla-b-1502", hgnc_id: "HGNC:4932", hgnc_symbol: "HLA-B", bits: 2, escape_code: 2, diplotypes: HLA_DIPS },
    GeneDef { index: 13, gene: "G6PD", slug: "g6pd", hgnc_id: "HGNC:4057", hgnc_symbol: "G6PD", bits: 2, escape_code: 3, diplotypes: G6PD_DIPS },
];

pub fn find_gene(name: &[u8]) -> Option<usize> {
    let mut i = 0;
    while i < NUM_GENES {
        if let Some(g) = GENES.get(i) {
            if g.gene.as_bytes() == name {
                return Some(i);
            }
        }
        i += 1;
    }
    None
}

pub fn find_diplotype(gene_idx: usize, dip: &[u8]) -> Option<u8> {
    let g = GENES.get(gene_idx)?;
    let mut i = 0;
    while i < g.diplotypes.len() {
        if let Some(d) = g.diplotypes.get(i) {
            if d.diplotype.as_bytes() == dip {
                return Some(i as u8);
            }
        }
        i += 1;
    }
    None
}

// --- CPIC Clinical Drug-Gene Alert Rules (deterministically expanded at 0 extra QR bytes) ---

const CYP2C19_PM_ALERTS: &[AlertRule] = &[
    AlertRule {
        severity: "high",
        rxnorm: "32968",
        drug: "clopidogrel",
        implication: "Significantly reduced clopidogrel active metabolite formation and diminished platelet inhibition; high risk of major adverse cardiovascular events (MACE) and stent thrombosis.",
        recommendation: "Avoid clopidogrel; use an alternative antiplatelet agent (prasugrel or ticagrelor) if no contraindication.",
        guideline_url: "guideline-for-clopidogrel-and-cyp2c19/",
    },
    AlertRule {
        severity: "moderate",
        rxnorm: "121243",
        drug: "voriconazole",
        implication: "Higher voriconazole trough concentrations increase risk of hepatotoxicity, visual disturbances, and neurotoxicity.",
        recommendation: "Choose an alternative antifungal not dependent on CYP2C19, or administer reduced voriconazole dose with therapeutic drug monitoring.",
        guideline_url: "guideline-for-voriconazole-and-cyp2c19/",
    },
    AlertRule {
        severity: "moderate",
        rxnorm: "2556",
        drug: "citalopram",
        implication: "Higher plasma citalopram concentrations increase risk of QT prolongation and adverse effects.",
        recommendation: "Consider a 50% reduction of recommended starting dose and titrate to response, or select an alternative antidepressant not predominantly metabolized by CYP2C19.",
        guideline_url: "cpic-guideline-for-ssri-and-snri-antidepressants/",
    },
    AlertRule {
        severity: "moderate",
        rxnorm: "321988",
        drug: "escitalopram",
        implication: "Higher plasma escitalopram concentrations increase risk of QT prolongation and adverse effects.",
        recommendation: "Consider a 50% reduction of recommended starting dose and titrate to response, or select an alternative antidepressant not predominantly metabolized by CYP2C19.",
        guideline_url: "cpic-guideline-for-ssri-and-snri-antidepressants/",
    },
    AlertRule {
        severity: "moderate",
        rxnorm: "36437",
        drug: "sertraline",
        implication: "Higher plasma sertraline concentrations increase risk of adverse effects.",
        recommendation: "Consider a 50% reduction of recommended starting dose and titrate to response, or select an alternative SSRI.",
        guideline_url: "cpic-guideline-for-ssri-and-snri-antidepressants/",
    },
    AlertRule {
        severity: "low",
        rxnorm: "7646",
        drug: "omeprazole",
        implication: "Higher omeprazole plasma concentrations increase efficacy but may increase risk of long-term toxicity.",
        recommendation: "Initiate standard daily dose; for chronic therapy (>12 weeks), consider a 50% reduction in daily dose once efficacy is achieved.",
        guideline_url: "cpic-guideline-for-proton-pump-inhibitors-and-cyp2c19/",
    },
];

const CYP2C19_IM_ALERTS: &[AlertRule] = &[
    AlertRule {
        severity: "high",
        rxnorm: "32968",
        drug: "clopidogrel",
        implication: "Reduced clopidogrel active metabolite formation and lower platelet inhibition; increased risk of MACE in ACS/PCI.",
        recommendation: "Avoid clopidogrel for ACS/PCI; use prasugrel or ticagrelor if no contraindication.",
        guideline_url: "guideline-for-clopidogrel-and-cyp2c19/",
    },
    AlertRule {
        severity: "low",
        rxnorm: "2556",
        drug: "citalopram",
        implication: "Modestly increased plasma citalopram concentrations.",
        recommendation: "Initiate at standard starting dose; consider slower titration and lower maintenance dose if adverse effects occur.",
        guideline_url: "cpic-guideline-for-ssri-and-snri-antidepressants/",
    },
    AlertRule {
        severity: "low",
        rxnorm: "321988",
        drug: "escitalopram",
        implication: "Modestly increased plasma escitalopram concentrations.",
        recommendation: "Initiate at standard starting dose; consider slower titration and lower maintenance dose if adverse effects occur.",
        guideline_url: "cpic-guideline-for-ssri-and-snri-antidepressants/",
    },
    AlertRule {
        severity: "low",
        rxnorm: "7646",
        drug: "omeprazole",
        implication: "Increased omeprazole plasma concentrations.",
        recommendation: "Initiate standard daily dose; for chronic therapy (>12 weeks), consider a 50% reduction in daily dose once efficacy is achieved.",
        guideline_url: "cpic-guideline-for-proton-pump-inhibitors-and-cyp2c19/",
    },
];

const CYP2C19_RM_ALERTS: &[AlertRule] = &[
    AlertRule {
        severity: "moderate",
        rxnorm: "121243",
        drug: "voriconazole",
        implication: "Lower voriconazole trough concentrations increase probability of failing to achieve therapeutic target.",
        recommendation: "Select an alternative antifungal not dependent on CYP2C19 metabolism (e.g., isavuconazole, posaconazole, or liposomal amphotericin B).",
        guideline_url: "guideline-for-voriconazole-and-cyp2c19/",
    },
    AlertRule {
        severity: "low",
        rxnorm: "2556",
        drug: "citalopram",
        implication: "Lower plasma citalopram concentrations may increase risk of therapeutic failure.",
        recommendation: "Initiate standard dose; if inadequate clinical response, consider an alternative antidepressant not predominantly metabolized by CYP2C19.",
        guideline_url: "cpic-guideline-for-ssri-and-snri-antidepressants/",
    },
    AlertRule {
        severity: "low",
        rxnorm: "321988",
        drug: "escitalopram",
        implication: "Lower plasma escitalopram concentrations may increase risk of therapeutic failure.",
        recommendation: "Initiate standard dose; if inadequate clinical response, consider an alternative antidepressant not predominantly metabolized by CYP2C19.",
        guideline_url: "cpic-guideline-for-ssri-and-snri-antidepressants/",
    },
    AlertRule {
        severity: "low",
        rxnorm: "7646",
        drug: "omeprazole",
        implication: "Lower omeprazole plasma concentrations increase risk of therapeutic failure.",
        recommendation: "Initiate standard dose; consider increasing dose by 50-100% for H. pylori eradication or erosive esophagitis.",
        guideline_url: "cpic-guideline-for-proton-pump-inhibitors-and-cyp2c19/",
    },
];

const CYP2C19_UM_ALERTS: &[AlertRule] = &[
    AlertRule {
        severity: "high",
        rxnorm: "121243",
        drug: "voriconazole",
        implication: "Substantially reduced voriconazole trough concentrations with high probability of therapeutic failure.",
        recommendation: "Avoid voriconazole; choose an alternative antifungal not dependent on CYP2C19 metabolism.",
        guideline_url: "guideline-for-voriconazole-and-cyp2c19/",
    },
    AlertRule {
        severity: "moderate",
        rxnorm: "2556",
        drug: "citalopram",
        implication: "Lower plasma citalopram concentrations increase probability of therapeutic failure.",
        recommendation: "Consider an alternative antidepressant not predominantly metabolized by CYP2C19.",
        guideline_url: "cpic-guideline-for-ssri-and-snri-antidepressants/",
    },
    AlertRule {
        severity: "moderate",
        rxnorm: "321988",
        drug: "escitalopram",
        implication: "Lower plasma escitalopram concentrations increase probability of therapeutic failure.",
        recommendation: "Consider an alternative antidepressant not predominantly metabolized by CYP2C19.",
        guideline_url: "cpic-guideline-for-ssri-and-snri-antidepressants/",
    },
    AlertRule {
        severity: "moderate",
        rxnorm: "7646",
        drug: "omeprazole",
        implication: "Substantially lower omeprazole plasma concentrations increase risk of therapeutic failure.",
        recommendation: "Increase starting daily dose by 100% and monitor for clinical efficacy.",
        guideline_url: "cpic-guideline-for-proton-pump-inhibitors-and-cyp2c19/",
    },
];

const CYP2D6_PM_ALERTS: &[AlertRule] = &[
    AlertRule {
        severity: "high",
        rxnorm: "2670",
        drug: "codeine",
        implication: "Greatly reduced bioactivation of codeine to morphine resulting in lack of analgesic efficacy.",
        recommendation: "Avoid codeine use; select a non-tramadol alternative analgesic (e.g., morphine, hydromorphone, or non-opioid).",
        guideline_url: "cpic-guideline-for-codeine-therapy-in-the-context-of-cytochrome-p450-2d6-cyp2d6-genotype/",
    },
    AlertRule {
        severity: "high",
        rxnorm: "10689",
        drug: "tramadol",
        implication: "Greatly reduced conversion to active O-desmethyltramadol resulting in lack of analgesic efficacy.",
        recommendation: "Avoid tramadol use; select a non-codeine alternative analgesic.",
        guideline_url: "cpic-guideline-for-codeine-therapy-in-the-context-of-cytochrome-p450-2d6-cyp2d6-genotype/",
    },
    AlertRule {
        severity: "high",
        rxnorm: "10324",
        drug: "tamoxifen",
        implication: "Lower endoxifen concentrations associated with higher risk of breast cancer recurrence.",
        recommendation: "Recommend alternative hormonal therapy such as an aromatase inhibitor (with ovarian function suppression if premenopausal).",
        guideline_url: "cpic-guideline-for-tamoxifen-based-on-cyp2d6-genotype/",
    },
    AlertRule {
        severity: "high",
        rxnorm: "704",
        drug: "amitriptyline",
        implication: "Greatly reduced metabolism increases plasma concentrations and risk of anticholinergic, CNS, and cardiac toxicity.",
        recommendation: "Avoid tricyclic use; consider an alternative not metabolized by CYP2D6, or reduce starting dose by 50% with therapeutic drug monitoring.",
        guideline_url: "guideline-for-tricyclic-antidepressants-and-cyp2d6-and-cyp2c19/",
    },
];

const CYP2D6_UM_ALERTS: &[AlertRule] = &[
    AlertRule {
        severity: "high",
        rxnorm: "2670",
        drug: "codeine",
        implication: "Rapid and extensive conversion to morphine causing life-threatening respiratory depression and opioid toxicity.",
        recommendation: "Avoid codeine use due to potential for life-threatening toxicity; select a non-tramadol alternative analgesic.",
        guideline_url: "cpic-guideline-for-codeine-therapy-in-the-context-of-cytochrome-p450-2d6-cyp2d6-genotype/",
    },
    AlertRule {
        severity: "high",
        rxnorm: "10689",
        drug: "tramadol",
        implication: "Rapid conversion to O-desmethyltramadol causing life-threatening respiratory depression and opioid toxicity.",
        recommendation: "Avoid tramadol use due to potential for life-threatening toxicity; select a non-codeine alternative analgesic.",
        guideline_url: "cpic-guideline-for-codeine-therapy-in-the-context-of-cytochrome-p450-2d6-cyp2d6-genotype/",
    },
    AlertRule {
        severity: "high",
        rxnorm: "704",
        drug: "amitriptyline",
        implication: "Greatly increased metabolism to less active compounds causing lack of therapeutic efficacy.",
        recommendation: "Avoid tricyclic use due to potential lack of efficacy; consider an alternative drug not metabolized by CYP2D6.",
        guideline_url: "guideline-for-tricyclic-antidepressants-and-cyp2d6-and-cyp2c19/",
    },
    AlertRule {
        severity: "moderate",
        rxnorm: "26225",
        drug: "ondansetron",
        implication: "Increased ondansetron clearance resulting in reduced antiemetic efficacy and higher risk of vomiting.",
        recommendation: "Select an alternative antiemetic not predominantly metabolized by CYP2D6 (e.g., granisetron).",
        guideline_url: "guideline-for-ondansetron-and-tropisetron-based-on-cyp2d6-genotype/",
    },
];

const CYP2D6_IM_ALERTS: &[AlertRule] = &[
    AlertRule {
        severity: "moderate",
        rxnorm: "2670",
        drug: "codeine",
        implication: "Reduced conversion to morphine may result in diminished analgesia.",
        recommendation: "Use label-recommended dose and monitor closely for inadequate analgesia; consider alternative non-tramadol analgesic if no response.",
        guideline_url: "cpic-guideline-for-codeine-therapy-in-the-context-of-cytochrome-p450-2d6-cyp2d6-genotype/",
    },
    AlertRule {
        severity: "moderate",
        rxnorm: "10689",
        drug: "tramadol",
        implication: "Reduced conversion to active O-desmethyltramadol may result in diminished analgesia.",
        recommendation: "Use label-recommended dose and monitor closely for inadequate analgesia; consider alternative analgesic if no response.",
        guideline_url: "cpic-guideline-for-codeine-therapy-in-the-context-of-cytochrome-p450-2d6-cyp2d6-genotype/",
    },
    AlertRule {
        severity: "moderate",
        rxnorm: "10324",
        drug: "tamoxifen",
        implication: "Lower endoxifen concentrations may increase risk of breast cancer recurrence.",
        recommendation: "Consider alternative hormonal therapy (aromatase inhibitor) or higher tamoxifen dose (40 mg/day) if aromatase inhibitor is contraindicated.",
        guideline_url: "cpic-guideline-for-tamoxifen-based-on-cyp2d6-genotype/",
    },
    AlertRule {
        severity: "moderate",
        rxnorm: "704",
        drug: "amitriptyline",
        implication: "Reduced metabolism increases plasma concentrations and adverse-effect risk.",
        recommendation: "Consider a 25% reduction of recommended starting dose and utilize therapeutic drug monitoring.",
        guideline_url: "guideline-for-tricyclic-antidepressants-and-cyp2d6-and-cyp2c19/",
    },
];

const CYP2C9_PM_ALERTS: &[AlertRule] = &[
    AlertRule {
        severity: "high",
        rxnorm: "11289",
        drug: "warfarin",
        implication: "Markedly decreased S-warfarin clearance with high risk of supratherapeutic INR and major bleeding.",
        recommendation: "Substantially reduce initial warfarin dose using a validated pharmacogenomic algorithm (incorporating VKORC1) and monitor INR frequently.",
        guideline_url: "guideline-for-warfarin-and-cyp2c9-and-vkorc1/",
    },
    AlertRule {
        severity: "high",
        rxnorm: "8183",
        drug: "phenytoin",
        implication: "Greatly reduced phenytoin clearance causing severe CNS toxicity (ataxia, nystagmus, encephalopathy).",
        recommendation: "Reduce starting maintenance dose by at least 50% and guide subsequent dosing with therapeutic drug monitoring.",
        guideline_url: "guideline-for-phenytoin-and-cyp2c9-and-hla-b/",
    },
    AlertRule {
        severity: "high",
        rxnorm: "2121085",
        drug: "siponimod",
        implication: "Substantially increased systemic exposure and risk of bradycardia and lymphopenia.",
        recommendation: "Siponimod is contraindicated in CYP2C9 *3/*3; for CYP2C9 *2/*3 use reduced maintenance dose of 1 mg daily.",
        guideline_url: "",
    },
    AlertRule {
        severity: "moderate",
        rxnorm: "140587",
        drug: "celecoxib",
        implication: "Markedly elevated systemic exposure increasing risk of GI bleeding, cardiovascular, and renal toxicity.",
        recommendation: "Initiate at 25-50% of lowest recommended starting dose or select an alternative NSAID not metabolized by CYP2C9.",
        guideline_url: "cpic-guideline-for-nsaids-based-on-cyp2c9-genotype/",
    },
];

const CYP2C9_IM_ALERTS: &[AlertRule] = &[
    AlertRule {
        severity: "moderate",
        rxnorm: "11289",
        drug: "warfarin",
        implication: "Decreased S-warfarin clearance increases risk of supratherapeutic INR and bleeding.",
        recommendation: "Calculate reduced initial warfarin dose using a pharmacogenomic algorithm (incorporating VKORC1) and monitor INR closely.",
        guideline_url: "guideline-for-warfarin-and-cyp2c9-and-vkorc1/",
    },
    AlertRule {
        severity: "moderate",
        rxnorm: "8183",
        drug: "phenytoin",
        implication: "Decreased phenytoin clearance increases risk of neurotoxicity.",
        recommendation: "Consider at least a 25% reduction in recommended starting maintenance dose and monitor serum concentrations.",
        guideline_url: "guideline-for-phenytoin-and-cyp2c9-and-hla-b/",
    },
    AlertRule {
        severity: "moderate",
        rxnorm: "2121085",
        drug: "siponimod",
        implication: "Increased systemic exposure in CYP2C9 *1/*3 genotypes.",
        recommendation: "Use reduced maintenance dose (1 mg daily) for CYP2C9 *1/*3 per FDA/CPIC guidance.",
        guideline_url: "",
    },
    AlertRule {
        severity: "low",
        rxnorm: "140587",
        drug: "celecoxib",
        implication: "Moderately elevated celecoxib systemic exposure.",
        recommendation: "Initiate at lowest recommended starting dose and titrate cautiously to lowest effective dose.",
        guideline_url: "cpic-guideline-for-nsaids-based-on-cyp2c9-genotype/",
    },
];

const VKORC1_HIGH_ALERTS: &[AlertRule] = &[
    AlertRule {
        severity: "high",
        rxnorm: "11289",
        drug: "warfarin",
        implication: "VKORC1 -1639 A/A markedly reduces vitamin K epoxide reductase expression, causing high warfarin sensitivity and elevated risk of supratherapeutic INR and hemorrhage.",
        recommendation: "Substantially reduce initial warfarin dose (typically 30-50% lower; calculate with IWPC/Gage algorithm incorporating CYP2C9) and monitor INR closely.",
        guideline_url: "guideline-for-warfarin-and-cyp2c9-and-vkorc1/",
    },
];

const VKORC1_INT_ALERTS: &[AlertRule] = &[
    AlertRule {
        severity: "moderate",
        rxnorm: "11289",
        drug: "warfarin",
        implication: "VKORC1 -1639 G/A increases sensitivity to warfarin.",
        recommendation: "Reduce initial warfarin dose using a pharmacogenomic dosing algorithm (incorporating CYP2C9) and monitor INR closely.",
        guideline_url: "guideline-for-warfarin-and-cyp2c9-and-vkorc1/",
    },
];

const SLCO1B1_POOR_ALERTS: &[AlertRule] = &[
    AlertRule {
        severity: "high",
        rxnorm: "36567",
        drug: "simvastatin",
        implication: "Markedly increased simvastatin acid exposure with high risk of statin-associated musculoskeletal symptoms (SAMS) and rhabdomyolysis.",
        recommendation: "Avoid simvastatin; prescribe an alternative statin (e.g., rosuvastatin <=20 mg, pravastatin, or fluvastatin) based on cardiovascular risk.",
        guideline_url: "cpic-guideline-for-statins/",
    },
    AlertRule {
        severity: "moderate",
        rxnorm: "83367",
        drug: "atorvastatin",
        implication: "Increased atorvastatin systemic exposure and elevated risk of myopathy.",
        recommendation: "Prescribe <=20 mg/day as starting dose or select an alternative statin; consider combination therapy if higher LDL reduction is required.",
        guideline_url: "cpic-guideline-for-statins/",
    },
    AlertRule {
        severity: "moderate",
        rxnorm: "301542",
        drug: "rosuvastatin",
        implication: "Increased rosuvastatin systemic exposure and elevated risk of myopathy.",
        recommendation: "Prescribe <=20 mg/day as starting dose and monitor for musculoskeletal symptoms.",
        guideline_url: "cpic-guideline-for-statins/",
    },
];

const SLCO1B1_DEC_ALERTS: &[AlertRule] = &[
    AlertRule {
        severity: "moderate",
        rxnorm: "36567",
        drug: "simvastatin",
        implication: "Increased simvastatin acid exposure and elevated myopathy risk.",
        recommendation: "Prescribe an alternative statin or limit simvastatin dose to <=20 mg/day and monitor for muscle symptoms.",
        guideline_url: "cpic-guideline-for-statins/",
    },
    AlertRule {
        severity: "low",
        rxnorm: "83367",
        drug: "atorvastatin",
        implication: "Modestly increased atorvastatin systemic exposure.",
        recommendation: "Prescribe <=40 mg/day as starting dose and monitor for musculoskeletal symptoms.",
        guideline_url: "cpic-guideline-for-statins/",
    },
];

const DPYD_PM_ALERTS: &[AlertRule] = &[
    AlertRule {
        severity: "high",
        rxnorm: "4492",
        drug: "fluorouracil",
        implication: "Complete or near-complete DPD deficiency causes severe, potentially fatal hematologic, gastrointestinal, and neurologic toxicity.",
        recommendation: "AVOID fluorouracil (5-FU); select an alternative non-fluoropyrimidine chemotherapy regimen.",
        guideline_url: "guideline-for-fluoropyrimidines-and-dpyd/",
    },
    AlertRule {
        severity: "high",
        rxnorm: "194000",
        drug: "capecitabine",
        implication: "Complete or near-complete DPD deficiency causes severe, potentially fatal fluoropyrimidine toxicity.",
        recommendation: "AVOID capecitabine; select an alternative non-fluoropyrimidine chemotherapy regimen.",
        guideline_url: "guideline-for-fluoropyrimidines-and-dpyd/",
    },
];

const DPYD_IM_ALERTS: &[AlertRule] = &[
    AlertRule {
        severity: "high",
        rxnorm: "4492",
        drug: "fluorouracil",
        implication: "Partial DPD deficiency substantially increases risk of severe or life-threatening fluoropyrimidine toxicity.",
        recommendation: "Reduce starting dose of fluorouracil (5-FU) by 50%, followed by titration based on clinical toxicity or therapeutic drug monitoring.",
        guideline_url: "guideline-for-fluoropyrimidines-and-dpyd/",
    },
    AlertRule {
        severity: "high",
        rxnorm: "194000",
        drug: "capecitabine",
        implication: "Partial DPD deficiency substantially increases risk of severe or life-threatening fluoropyrimidine toxicity.",
        recommendation: "Reduce starting dose of capecitabine by 50%, followed by titration based on clinical toxicity or therapeutic drug monitoring.",
        guideline_url: "guideline-for-fluoropyrimidines-and-dpyd/",
    },
];

const TPMT_PM_ALERTS: &[AlertRule] = &[
    AlertRule {
        severity: "high",
        rxnorm: "1256",
        drug: "azathioprine",
        implication: "Severely reduced TPMT activity causes extreme accumulation of cytotoxic TGN metabolites and life-threatening myelosuppression.",
        recommendation: "Avoid azathioprine for non-malignant conditions; for malignancy reduce daily dose 10-fold and administer thrice weekly with strict CBC monitoring.",
        guideline_url: "guideline-for-thiopurines-and-tpmt/",
    },
    AlertRule {
        severity: "high",
        rxnorm: "103",
        drug: "mercaptopurine",
        implication: "Severely reduced TPMT activity causes life-threatening myelosuppression.",
        recommendation: "Reduce daily dose 10-fold (to 10% of standard) and give thrice weekly for malignancy, or use non-thiopurine alternative for non-malignant indications.",
        guideline_url: "guideline-for-thiopurines-and-tpmt/",
    },
    AlertRule {
        severity: "high",
        rxnorm: "10485",
        drug: "thioguanine",
        implication: "Severely reduced TPMT activity causes life-threatening myelosuppression.",
        recommendation: "Start with drastically reduced doses (10-fold reduction, thrice weekly) or choose an alternative non-thiopurine agent.",
        guideline_url: "guideline-for-thiopurines-and-tpmt/",
    },
];

const TPMT_IM_ALERTS: &[AlertRule] = &[
    AlertRule {
        severity: "moderate",
        rxnorm: "1256",
        drug: "azathioprine",
        implication: "Increased TGN metabolite accumulation and elevated risk of myelosuppression.",
        recommendation: "Start with reduced dose (30-80% of normal) and adjust based on myelosuppression and disease-specific guidelines.",
        guideline_url: "guideline-for-thiopurines-and-tpmt/",
    },
    AlertRule {
        severity: "moderate",
        rxnorm: "103",
        drug: "mercaptopurine",
        implication: "Increased TGN metabolite accumulation and elevated risk of myelosuppression.",
        recommendation: "Start with reduced dose (30-80% of normal) and monitor CBC closely.",
        guideline_url: "guideline-for-thiopurines-and-tpmt/",
    },
    AlertRule {
        severity: "moderate",
        rxnorm: "10485",
        drug: "thioguanine",
        implication: "Increased risk of myelosuppression.",
        recommendation: "Start with reduced dose (50-80% of normal) and monitor CBC closely.",
        guideline_url: "guideline-for-thiopurines-and-tpmt/",
    },
];

const NUDT15_PM_ALERTS: &[AlertRule] = &[
    AlertRule {
        severity: "high",
        rxnorm: "1256",
        drug: "azathioprine",
        implication: "Deficient NUDT15 activity causes severe accumulation of active thioguanine triphosphates and life-threatening myelosuppression.",
        recommendation: "Avoid azathioprine for non-malignant conditions; for malignancy reduce starting dose drastically (e.g., 10 mg/m2/day) with close hematologic monitoring.",
        guideline_url: "guideline-for-thiopurines-and-tpmt/",
    },
    AlertRule {
        severity: "high",
        rxnorm: "103",
        drug: "mercaptopurine",
        implication: "Deficient NUDT15 activity causes life-threatening myelosuppression.",
        recommendation: "Reduce starting dose drastically (10 mg/m2/day) for malignancy or avoid in non-malignant conditions.",
        guideline_url: "guideline-for-thiopurines-and-tpmt/",
    },
];

const NUDT15_IM_ALERTS: &[AlertRule] = &[
    AlertRule {
        severity: "moderate",
        rxnorm: "1256",
        drug: "azathioprine",
        implication: "Increased risk of thiopurine-induced myelosuppression.",
        recommendation: "Start with reduced dose (30-80% of standard; if also TPMT Intermediate consider further reduction) and monitor CBC closely.",
        guideline_url: "guideline-for-thiopurines-and-tpmt/",
    },
    AlertRule {
        severity: "moderate",
        rxnorm: "103",
        drug: "mercaptopurine",
        implication: "Increased risk of thiopurine-induced myelosuppression.",
        recommendation: "Start with reduced dose (30-80% of standard) and adjust based on hematologic tolerance.",
        guideline_url: "guideline-for-thiopurines-and-tpmt/",
    },
];

const UGT1A1_PM_ALERTS: &[AlertRule] = &[
    AlertRule {
        severity: "high",
        rxnorm: "51499",
        drug: "irinotecan",
        implication: "Markedly reduced glucuronidation of active SN-38 metabolite causing high risk of severe neutropenia and diarrhea.",
        recommendation: "Reduce irinotecan starting dose by at least 30% (for doses >=180 mg/m2) and monitor CBC and GI toxicity closely.",
        guideline_url: "",
    },
    AlertRule {
        severity: "moderate",
        rxnorm: "343047",
        drug: "atazanavir",
        implication: "Very high likelihood of unconjugated hyperbilirubinemia and clinically visible jaundice leading to discontinuation.",
        recommendation: "Consider an alternative antiretroviral agent, particularly where jaundice would be of concern.",
        guideline_url: "guideline-for-atazanavir-and-ugt1a1/",
    },
];

const UGT1A1_IM_ALERTS: &[AlertRule] = &[
    AlertRule {
        severity: "low",
        rxnorm: "51499",
        drug: "irinotecan",
        implication: "Slightly reduced SN-38 clearance.",
        recommendation: "Standard starting dose is generally tolerated; monitor for neutropenia and diarrhea at high doses.",
        guideline_url: "",
    },
];

const CYP3A5_EXP_ALERTS: &[AlertRule] = &[
    AlertRule {
        severity: "moderate",
        rxnorm: "42316",
        drug: "tacrolimus",
        implication: "CYP3A5 expresser genotype accelerates tacrolimus metabolism, lowering trough concentrations and increasing risk of subtherapeutic exposure and acute rejection.",
        recommendation: "Increase starting dose 1.5 to 2 times recommended starting dose (not exceeding 0.3 mg/kg/day) and guide titration with therapeutic drug monitoring.",
        guideline_url: "guideline-for-tacrolimus-and-cyp3a5/",
    },
];

const HLA_B5701_POS_ALERTS: &[AlertRule] = &[
    AlertRule {
        severity: "high",
        rxnorm: "190521",
        drug: "abacavir",
        implication: "High risk of severe, potentially fatal abacavir hypersensitivity reaction (HSR).",
        recommendation: "Abacavir is CONTRAINDICATED; permanently document contraindication and select an alternative antiretroviral agent.",
        guideline_url: "guideline-for-abacavir-and-hla-b/",
    },
];

const HLA_B5801_POS_ALERTS: &[AlertRule] = &[
    AlertRule {
        severity: "high",
        rxnorm: "519",
        drug: "allopurinol",
        implication: "Markedly increased risk of severe cutaneous adverse reactions (SCAR), including Stevens-Johnson syndrome (SJS), toxic epidermal necrolysis (TEN), and DRESS.",
        recommendation: "Allopurinol is CONTRAINDICATED; use an alternative urate-lowering therapy (e.g., febuxostat).",
        guideline_url: "guideline-for-allopurinol-and-hla-b/",
    },
];

const HLA_B1502_POS_ALERTS: &[AlertRule] = &[
    AlertRule {
        severity: "high",
        rxnorm: "2002",
        drug: "carbamazepine",
        implication: "High risk of life-threatening Stevens-Johnson syndrome (SJS) and toxic epidermal necrolysis (TEN).",
        recommendation: "Carbamazepine is CONTRAINDICATED in carbamazepine-naive patients; select a structurally unrelated alternative anticonvulsant or mood stabilizer.",
        guideline_url: "guideline-for-carbamazepine-and-hla-b/",
    },
    AlertRule {
        severity: "high",
        rxnorm: "32624",
        drug: "oxcarbazepine",
        implication: "High risk of life-threatening Stevens-Johnson syndrome (SJS) and toxic epidermal necrolysis (TEN).",
        recommendation: "Oxcarbazepine is CONTRAINDICATED in oxcarbazepine-naive patients; select a structurally unrelated alternative agent.",
        guideline_url: "guideline-for-carbamazepine-and-hla-b/",
    },
];

const G6PD_DEF_ALERTS: &[AlertRule] = &[
    AlertRule {
        severity: "high",
        rxnorm: "283821",
        drug: "rasburicase",
        implication: "High risk of life-threatening acute hemolytic anemia and methemoglobinemia.",
        recommendation: "Rasburicase is CONTRAINDICATED; use an alternative agent (e.g., allopurinol if HLA-B*58:01 negative).",
        guideline_url: "cpic-guideline-for-medication-use-in-the-context-of-g6pd-genotype/",
    },
    AlertRule {
        severity: "high",
        rxnorm: "8687",
        drug: "primaquine",
        implication: "High risk of severe acute hemolytic anemia at standard daily doses.",
        recommendation: "Avoid standard-dose primaquine; use modified weekly regimen only under close clinical supervision or select alternative antimalarial therapy.",
        guideline_url: "cpic-guideline-for-medication-use-in-the-context-of-g6pd-genotype/",
    },
];

const G6PD_VAR_ALERTS: &[AlertRule] = &[
    AlertRule {
        severity: "moderate",
        rxnorm: "283821",
        drug: "rasburicase",
        implication: "Unpredictable G6PD enzyme activity (e.g., heterozygous female).",
        recommendation: "Confirm G6PD enzyme activity by quantitative assay before administering rasburicase; avoid if enzyme activity is deficient.",
        guideline_url: "cpic-guideline-for-medication-use-in-the-context-of-g6pd-genotype/",
    },
    AlertRule {
        severity: "moderate",
        rxnorm: "8687",
        drug: "primaquine",
        implication: "Unpredictable G6PD enzyme activity.",
        recommendation: "Confirm G6PD enzyme activity by quantitative assay before administering standard-dose primaquine.",
        guideline_url: "cpic-guideline-for-medication-use-in-the-context-of-g6pd-genotype/",
    },
];

/// Returns deterministically expanded CPIC drug-safety alerts for a given (gene_idx, phenotype).
/// Normal / baseline findings return an empty slice (`&[]`).
pub fn alerts_for(gene_idx: usize, pheno: Phenotype) -> &'static [AlertRule] {
    match (gene_idx, pheno) {
        (0, Phenotype::PoorMetabolizer) => CYP2C19_PM_ALERTS,
        (0, Phenotype::IntermediateMetabolizer) => CYP2C19_IM_ALERTS,
        (0, Phenotype::RapidMetabolizer) => CYP2C19_RM_ALERTS,
        (0, Phenotype::UltrarapidMetabolizer) => CYP2C19_UM_ALERTS,

        (1, Phenotype::PoorMetabolizer) => CYP2D6_PM_ALERTS,
        (1, Phenotype::UltrarapidMetabolizer) => CYP2D6_UM_ALERTS,
        (1, Phenotype::IntermediateMetabolizer) => CYP2D6_IM_ALERTS,

        (2, Phenotype::PoorMetabolizer) => CYP2C9_PM_ALERTS,
        (2, Phenotype::IntermediateMetabolizer) => CYP2C9_IM_ALERTS,

        (3, Phenotype::HighWarfarin) => VKORC1_HIGH_ALERTS,
        (3, Phenotype::IntermediateWarfarin) => VKORC1_INT_ALERTS,

        (4, Phenotype::PoorFunction) => SLCO1B1_POOR_ALERTS,
        (4, Phenotype::DecreasedFunction) => SLCO1B1_DEC_ALERTS,

        (5, Phenotype::PoorMetabolizer) => DPYD_PM_ALERTS,
        (5, Phenotype::IntermediateMetabolizer) => DPYD_IM_ALERTS,

        (6, Phenotype::PoorMetabolizer) => TPMT_PM_ALERTS,
        (6, Phenotype::IntermediateMetabolizer) => TPMT_IM_ALERTS,

        (7, Phenotype::PoorMetabolizer) => NUDT15_PM_ALERTS,
        (7, Phenotype::IntermediateMetabolizer) => NUDT15_IM_ALERTS,

        (8, Phenotype::PoorMetabolizer) => UGT1A1_PM_ALERTS,
        (8, Phenotype::IntermediateMetabolizer) => UGT1A1_IM_ALERTS,

        // CYP3A5: *3/*3 Poor Metabolizer is standard-dose baseline; *1/*1 & *1/*3 expressers need higher tacrolimus dose!
        (9, Phenotype::NormalMetabolizer) | (9, Phenotype::IntermediateMetabolizer) => CYP3A5_EXP_ALERTS,

        (10, Phenotype::HighRiskPositive) => HLA_B5701_POS_ALERTS,
        (11, Phenotype::HighRiskPositive) => HLA_B5801_POS_ALERTS,
        (12, Phenotype::HighRiskPositive) => HLA_B1502_POS_ALERTS,

        (13, Phenotype::Deficient) => G6PD_DEF_ALERTS,
        (13, Phenotype::VariableFunction) => G6PD_VAR_ALERTS,

        _ => &[],
    }
}
