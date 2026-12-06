//! Static clinical terminology lookup tables for HL7 mCODE, CodeX RT, and HL7 Genomics Reporting.

pub struct CancerSiteSpec {
    pub slug: &'static [u8],
    pub display: &'static [u8],
    pub snomed: &'static [u8],
    pub icd10: &'static [u8],
    pub body_snomed: &'static [u8],
    pub body_display: &'static [u8],
}

pub const SITE_OTHER_IDX: u8 = 23;
pub const SITE_CC_CODE: u8 = 31;

pub const BUILTIN_SYSTEMS: [&[u8]; 7] = [
    b"http://snomed.info/sct",
    b"http://loinc.org",
    b"http://hl7.org/fhir/sid/icd-10-cm",
    b"http://hl7.org/fhir/sid/icd-o-3",
    b"http://ncicb.nci.nih.gov/xml/owl/EVS/Thesaurus.owl",
    b"http://www.nlm.nih.gov/research/umls/rxnorm",
    b"http://www.ama-assn.org/go/cpt",
];

pub fn lookup_builtin_system(s: &[u8]) -> Option<u8> {
    let mut i = 0usize;
    while i < BUILTIN_SYSTEMS.len() {
        if BUILTIN_SYSTEMS.get(i).copied() == Some(s) {
            return Some((i + 1) as u8); // 1..=7 (0 = custom)
        }
        i += 1;
    }
    None
}

pub const CANCER_SITES: [CancerSiteSpec; 24] = [
    CancerSiteSpec {
        slug: b"breast",
        display: b"Malignant neoplasm of breast",
        snomed: b"254837009",
        icd10: b"C50.9",
        body_snomed: b"76752008",
        body_display: b"Breast structure",
    },
    CancerSiteSpec {
        slug: b"lung-nsclc",
        display: b"Non-small cell lung cancer",
        snomed: b"254637007",
        icd10: b"C34.90",
        body_snomed: b"39607008",
        body_display: b"Lung structure",
    },
    CancerSiteSpec {
        slug: b"lung-sclc",
        display: b"Small cell carcinoma of lung",
        snomed: b"254632001",
        icd10: b"C34.90",
        body_snomed: b"39607008",
        body_display: b"Lung structure",
    },
    CancerSiteSpec {
        slug: b"colorectal",
        display: b"Malignant neoplasm of colon",
        snomed: b"363406005",
        icd10: b"C18.9",
        body_snomed: b"71854001",
        body_display: b"Colon structure",
    },
    CancerSiteSpec {
        slug: b"prostate",
        display: b"Malignant tumor of prostate",
        snomed: b"399068003",
        icd10: b"C61",
        body_snomed: b"41216001",
        body_display: b"Prostatic structure",
    },
    CancerSiteSpec {
        slug: b"melanoma",
        display: b"Malignant melanoma",
        snomed: b"372244006",
        icd10: b"C43.9",
        body_snomed: b"39937001",
        body_display: b"Skin structure",
    },
    CancerSiteSpec {
        slug: b"pancreatic",
        display: b"Malignant tumor of pancreas",
        snomed: b"363418001",
        icd10: b"C25.9",
        body_snomed: b"15776009",
        body_display: b"Pancreatic structure",
    },
    CancerSiteSpec {
        slug: b"ovarian",
        display: b"Malignant tumor of ovary",
        snomed: b"363443007",
        icd10: b"C56.9",
        body_snomed: b"15497006",
        body_display: b"Ovarian structure",
    },
    CancerSiteSpec {
        slug: b"endometrial",
        display: b"Endometrial carcinoma",
        snomed: b"254878006",
        icd10: b"C54.1",
        body_snomed: b"2739003",
        body_display: b"Endometrial structure",
    },
    CancerSiteSpec {
        slug: b"bladder",
        display: b"Malignant tumor of urinary bladder",
        snomed: b"399326009",
        icd10: b"C67.9",
        body_snomed: b"89837001",
        body_display: b"Urinary bladder structure",
    },
    CancerSiteSpec {
        slug: b"renal",
        display: b"Primary malignant neoplasm of kidney",
        snomed: b"93849006",
        icd10: b"C64.9",
        body_snomed: b"64033007",
        body_display: b"Kidney structure",
    },
    CancerSiteSpec {
        slug: b"thyroid",
        display: b"Malignant tumor of thyroid gland",
        snomed: b"363478007",
        icd10: b"C73",
        body_snomed: b"69748006",
        body_display: b"Thyroid structure",
    },
    CancerSiteSpec {
        slug: b"lymphoma-dlbcl",
        display: b"Diffuse large B-cell lymphoma",
        snomed: b"109979007",
        icd10: b"C83.30",
        body_snomed: b"59441001",
        body_display: b"Structure of lymph node",
    },
    CancerSiteSpec {
        slug: b"lymphoma-hodgkin",
        display: b"Hodgkin lymphoma",
        snomed: b"118599009",
        icd10: b"C81.90",
        body_snomed: b"59441001",
        body_display: b"Structure of lymph node",
    },
    CancerSiteSpec {
        slug: b"leukemia-aml",
        display: b"Acute myeloid leukemia",
        snomed: b"91861009",
        icd10: b"C92.00",
        body_snomed: b"14016003",
        body_display: b"Bone marrow structure",
    },
    CancerSiteSpec {
        slug: b"leukemia-cll",
        display: b"Chronic lymphocytic leukemia",
        snomed: b"51092000",
        icd10: b"C91.10",
        body_snomed: b"14016003",
        body_display: b"Bone marrow structure",
    },
    CancerSiteSpec {
        slug: b"myeloma",
        display: b"Multiple myeloma",
        snomed: b"109989006",
        icd10: b"C90.00",
        body_snomed: b"14016003",
        body_display: b"Bone marrow structure",
    },
    CancerSiteSpec {
        slug: b"glioblastoma",
        display: b"Glioblastoma multiforme",
        snomed: b"393563007",
        icd10: b"C71.9",
        body_snomed: b"12738006",
        body_display: b"Brain structure",
    },
    CancerSiteSpec {
        slug: b"head-neck",
        display: b"Malignant tumor of head and/or neck",
        snomed: b"255056009",
        icd10: b"C76.0",
        body_snomed: b"774007",
        body_display: b"Structure of head and/or neck",
    },
    CancerSiteSpec {
        slug: b"gastric",
        display: b"Malignant tumor of stomach",
        snomed: b"363349007",
        icd10: b"C16.9",
        body_snomed: b"69695003",
        body_display: b"Stomach structure",
    },
    CancerSiteSpec {
        slug: b"esophageal",
        display: b"Malignant tumor of esophagus",
        snomed: b"363402007",
        icd10: b"C15.9",
        body_snomed: b"32849002",
        body_display: b"Esophageal structure",
    },
    CancerSiteSpec {
        slug: b"hepatocellular",
        display: b"Hepatocellular carcinoma",
        snomed: b"109841003",
        icd10: b"C22.0",
        body_snomed: b"10200004",
        body_display: b"Liver structure",
    },
    CancerSiteSpec {
        slug: b"sarcoma",
        display: b"Soft tissue sarcoma",
        snomed: b"424413001",
        icd10: b"C49.9",
        body_snomed: b"87784001",
        body_display: b"Soft tissues",
    },
    CancerSiteSpec {
        slug: b"other",
        display: b"Malignant neoplastic disease",
        snomed: b"363346000",
        icd10: b"",
        body_snomed: b"",
        body_display: b"",
    },
];

pub fn lookup_cancer_site(s: &[u8]) -> Option<u8> {
    let mut i = 0usize;
    while i < CANCER_SITES.len() {
        if let Some(spec) = CANCER_SITES.get(i) {
            if spec.slug == s {
                return Some(i as u8);
            }
        }
        i += 1;
    }
    None
}

pub const GENDERS: [&[u8]; 4] = [b"male", b"female", b"other", b"unknown"];

pub fn lookup_gender(s: &[u8]) -> Option<u8> {
    let mut i = 0usize;
    while i < GENDERS.len() {
        if GENDERS.get(i).copied() == Some(s) {
            return Some(i as u8);
        }
        i += 1;
    }
    None
}

pub struct CodeSpec {
    pub slug: &'static [u8],
    pub code: &'static [u8],
    pub display: &'static [u8],
}

pub const LATERALITY_CC_CODE: u8 = 7;

pub const LATERALITIES: [CodeSpec; 4] = [
    CodeSpec { slug: b"left", code: b"7771000", display: b"Left" },
    CodeSpec { slug: b"right", code: b"24028007", display: b"Right" },
    CodeSpec { slug: b"bilateral", code: b"51440002", display: b"Bilateral" },
    CodeSpec { slug: b"midline", code: b"260528009", display: b"Midline" },
];

pub fn lookup_laterality(s: &[u8]) -> Option<u8> {
    let mut i = 0usize;
    while i < LATERALITIES.len() {
        if let Some(c) = LATERALITIES.get(i) {
            if c.slug == s {
                return Some((i + 1) as u8); // 1..=4 (0 = absent, 7 = CodeableConcept)
            }
        }
        i += 1;
    }
    None
}

pub const CLINICAL_STATUSES: [CodeSpec; 6] = [
    CodeSpec { slug: b"active", code: b"active", display: b"Active" },
    CodeSpec { slug: b"recurrence", code: b"recurrence", display: b"Recurrence" },
    CodeSpec { slug: b"relapse", code: b"relapse", display: b"Relapse" },
    CodeSpec { slug: b"inactive", code: b"inactive", display: b"Inactive" },
    CodeSpec { slug: b"remission", code: b"remission", display: b"Remission" },
    CodeSpec { slug: b"resolved", code: b"resolved", display: b"Resolved" },
];

pub fn lookup_clinical_status(s: &[u8]) -> Option<u8> {
    let mut i = 0usize;
    while i < CLINICAL_STATUSES.len() {
        if let Some(c) = CLINICAL_STATUSES.get(i) {
            if c.slug == s {
                return Some(i as u8);
            }
        }
        i += 1;
    }
    None
}

pub const STAGE_GROUP_CC_CODE: u8 = 15;

pub const STAGE_GROUPS: [CodeSpec; 15] = [
    CodeSpec { slug: b"0", code: b"258214002", display: b"Stage 0" },
    CodeSpec { slug: b"I", code: b"258215001", display: b"Stage I" },
    CodeSpec { slug: b"IA", code: b"261612004", display: b"Stage IA" },
    CodeSpec { slug: b"IB", code: b"261613009", display: b"Stage IB" },
    CodeSpec { slug: b"II", code: b"258219007", display: b"Stage II" },
    CodeSpec { slug: b"IIA", code: b"261615002", display: b"Stage IIA" },
    CodeSpec { slug: b"IIB", code: b"261616001", display: b"Stage IIB" },
    CodeSpec { slug: b"III", code: b"258224005", display: b"Stage III" },
    CodeSpec { slug: b"IIIA", code: b"261635004", display: b"Stage IIIA" },
    CodeSpec { slug: b"IIIB", code: b"261636003", display: b"Stage IIIB" },
    CodeSpec { slug: b"IIIC", code: b"261637007", display: b"Stage IIIC" },
    CodeSpec { slug: b"IV", code: b"2640006", display: b"Stage IV" },
    CodeSpec { slug: b"IVA", code: b"261643003", display: b"Stage IVA" },
    CodeSpec { slug: b"IVB", code: b"261644009", display: b"Stage IVB" },
    CodeSpec { slug: b"unknown", code: b"261665006", display: b"Stage unknown" },
];

pub fn lookup_stage_group(s: &[u8]) -> Option<u8> {
    let mut i = 0usize;
    while i < STAGE_GROUPS.len() {
        if let Some(c) = STAGE_GROUPS.get(i) {
            if c.slug == s {
                return Some(i as u8);
            }
        }
        i += 1;
    }
    None
}

pub struct MetastaticSiteSpec {
    pub slug: &'static [u8],
    pub icd10: &'static [u8],
    pub body_snomed: &'static [u8],
    pub body_display: &'static [u8],
}

pub const METASTATIC_CUSTOM_CODE: u8 = 9;

pub const METASTATIC_SITES: [MetastaticSiteSpec; 9] = [
    MetastaticSiteSpec { slug: b"bone", icd10: b"C79.51", body_snomed: b"272673000", body_display: b"Bone structure" },
    MetastaticSiteSpec { slug: b"liver", icd10: b"C78.7", body_snomed: b"10200004", body_display: b"Liver structure" },
    MetastaticSiteSpec { slug: b"brain", icd10: b"C79.31", body_snomed: b"12738006", body_display: b"Brain structure" },
    MetastaticSiteSpec { slug: b"lung", icd10: b"C78.00", body_snomed: b"39607008", body_display: b"Lung structure" },
    MetastaticSiteSpec { slug: b"adrenal", icd10: b"C79.70", body_snomed: b"23451007", body_display: b"Adrenal structure" },
    MetastaticSiteSpec { slug: b"lymph-node", icd10: b"C77.9", body_snomed: b"59441001", body_display: b"Structure of lymph node" },
    MetastaticSiteSpec { slug: b"pleura", icd10: b"C78.2", body_snomed: b"3120008", body_display: b"Pleural structure" },
    MetastaticSiteSpec { slug: b"peritoneum", icd10: b"C78.6", body_snomed: b"15425007", body_display: b"Peritoneum structure" },
    MetastaticSiteSpec { slug: b"skin", icd10: b"C79.2", body_snomed: b"39937001", body_display: b"Skin structure" },
];

pub fn lookup_metastatic_site(s: &[u8]) -> Option<u8> {
    let mut i = 0usize;
    while i < METASTATIC_SITES.len() {
        if let Some(m) = METASTATIC_SITES.get(i) {
            if m.slug == s {
                return Some(i as u8);
            }
        }
        i += 1;
    }
    None
}

pub struct EcogSpec {
    pub loinc_answer: &'static [u8],
    pub display: &'static [u8],
}

pub const ECOG_GRADES: [EcogSpec; 5] = [
    EcogSpec { loinc_answer: b"LA9622-7", display: b"Fully active, able to carry on all pre-disease performance without restriction" },
    EcogSpec { loinc_answer: b"LA9623-5", display: b"Restricted in physically strenuous activity but ambulatory and able to carry out work of a light or sedentary nature" },
    EcogSpec { loinc_answer: b"LA9624-3", display: b"Ambulatory and capable of all selfcare but unable to carry out any work activities; up and about more than 50% of waking hours" },
    EcogSpec { loinc_answer: b"LA9625-0", display: b"Capable of only limited selfcare; confined to bed or chair more than 50% of waking hours" },
    EcogSpec { loinc_answer: b"LA9626-8", display: b"Completely disabled; cannot carry on any selfcare; totally confined to bed or chair" },
];

pub struct BiomarkerSpec {
    pub name: &'static [u8],
    pub hgnc_id: &'static [u8],
    pub hgnc_symbol: &'static [u8],
    pub loinc_code: &'static [u8],
    pub loinc_display: &'static [u8],
}

pub const BIOMARKER_CUSTOM_CODE: u8 = 20;

pub const BIOMARKERS: [BiomarkerSpec; 20] = [
    BiomarkerSpec { name: b"EGFR", hgnc_id: b"HGNC:3236", hgnc_symbol: b"EGFR", loinc_code: b"69548-6", loinc_display: b"Genetic variant assessment" },
    BiomarkerSpec { name: b"ALK", hgnc_id: b"HGNC:427", hgnc_symbol: b"ALK", loinc_code: b"69548-6", loinc_display: b"Genetic variant assessment" },
    BiomarkerSpec { name: b"KRAS", hgnc_id: b"HGNC:6407", hgnc_symbol: b"KRAS", loinc_code: b"69548-6", loinc_display: b"Genetic variant assessment" },
    BiomarkerSpec { name: b"BRAF", hgnc_id: b"HGNC:1097", hgnc_symbol: b"BRAF", loinc_code: b"69548-6", loinc_display: b"Genetic variant assessment" },
    BiomarkerSpec { name: b"BRCA1", hgnc_id: b"HGNC:1100", hgnc_symbol: b"BRCA1", loinc_code: b"69548-6", loinc_display: b"Genetic variant assessment" },
    BiomarkerSpec { name: b"BRCA2", hgnc_id: b"HGNC:1101", hgnc_symbol: b"BRCA2", loinc_code: b"69548-6", loinc_display: b"Genetic variant assessment" },
    BiomarkerSpec { name: b"ERBB2/HER2", hgnc_id: b"HGNC:3430", hgnc_symbol: b"ERBB2", loinc_code: b"48676-1", loinc_display: b"HER2 [Interpretation] in Tissue" },
    BiomarkerSpec { name: b"ER", hgnc_id: b"HGNC:3467", hgnc_symbol: b"ESR1", loinc_code: b"85337-4", loinc_display: b"Estrogen receptor Ag [Presence] in Breast cancer specimen by Immune stain" },
    BiomarkerSpec { name: b"PR", hgnc_id: b"HGNC:8910", hgnc_symbol: b"PGR", loinc_code: b"85339-0", loinc_display: b"Progesterone receptor Ag [Presence] in Breast cancer specimen by Immune stain" },
    BiomarkerSpec { name: b"PD-L1", hgnc_id: b"HGNC:17635", hgnc_symbol: b"CD274", loinc_code: b"85147-7", loinc_display: b"PD-L1 by clone 22C3 [Interpretation] in Tissue by Immune stain" },
    BiomarkerSpec { name: b"MSI", hgnc_id: b"", hgnc_symbol: b"", loinc_code: b"81695-9", loinc_display: b"Microsatellite instability [Interpretation] in Cancer specimen Qualitative" },
    BiomarkerSpec { name: b"TMB", hgnc_id: b"", hgnc_symbol: b"", loinc_code: b"94076-7", loinc_display: b"Mutations/Megabase [# Ratio] in Tumor" },
    BiomarkerSpec { name: b"NTRK", hgnc_id: b"HGNC:8031", hgnc_symbol: b"NTRK1", loinc_code: b"69548-6", loinc_display: b"Genetic variant assessment" },
    BiomarkerSpec { name: b"ROS1", hgnc_id: b"HGNC:10261", hgnc_symbol: b"ROS1", loinc_code: b"69548-6", loinc_display: b"Genetic variant assessment" },
    BiomarkerSpec { name: b"RET", hgnc_id: b"HGNC:9967", hgnc_symbol: b"RET", loinc_code: b"69548-6", loinc_display: b"Genetic variant assessment" },
    BiomarkerSpec { name: b"MET", hgnc_id: b"HGNC:7029", hgnc_symbol: b"MET", loinc_code: b"69548-6", loinc_display: b"Genetic variant assessment" },
    BiomarkerSpec { name: b"PIK3CA", hgnc_id: b"HGNC:8975", hgnc_symbol: b"PIK3CA", loinc_code: b"69548-6", loinc_display: b"Genetic variant assessment" },
    BiomarkerSpec { name: b"TP53", hgnc_id: b"HGNC:11998", hgnc_symbol: b"TP53", loinc_code: b"69548-6", loinc_display: b"Genetic variant assessment" },
    BiomarkerSpec { name: b"IDH1", hgnc_id: b"HGNC:5382", hgnc_symbol: b"IDH1", loinc_code: b"69548-6", loinc_display: b"Genetic variant assessment" },
    BiomarkerSpec { name: b"MGMT", hgnc_id: b"HGNC:7059", hgnc_symbol: b"MGMT", loinc_code: b"69548-6", loinc_display: b"Genetic variant assessment" },
];

pub fn lookup_biomarker(s: &[u8]) -> Option<u8> {
    let mut i = 0usize;
    while i < BIOMARKERS.len() {
        if let Some(b) = BIOMARKERS.get(i) {
            if b.name == s {
                return Some(i as u8);
            }
        }
        i += 1;
    }
    None
}

pub struct BiomarkerStatusSpec {
    pub slug: &'static [u8],
    pub system: &'static [u8],
    pub code: &'static [u8],
    pub display: &'static [u8],
}

pub const BIOMARKER_STATUS_CC_CODE: u8 = 15;

pub const BIOMARKER_STATUSES: [BiomarkerStatusSpec; 15] = [
    BiomarkerStatusSpec { slug: b"positive", system: b"http://loinc.org", code: b"LA6576-8", display: b"Positive" },
    BiomarkerStatusSpec { slug: b"negative", system: b"http://loinc.org", code: b"LA6577-6", display: b"Negative" },
    BiomarkerStatusSpec { slug: b"amplified", system: b"http://snomed.info/sct", code: b"405825005", display: b"Gene amplification" },
    BiomarkerStatusSpec { slug: b"mutated", system: b"http://loinc.org", code: b"LA9633-4", display: b"Present" },
    BiomarkerStatusSpec { slug: b"fusion", system: b"http://snomed.info/sct", code: b"444729009", display: b"Gene fusion" },
    BiomarkerStatusSpec { slug: b"high", system: b"http://loinc.org", code: b"LA6626-1", display: b"High" },
    BiomarkerStatusSpec { slug: b"low", system: b"http://loinc.org", code: b"LA6627-9", display: b"Low" },
    BiomarkerStatusSpec { slug: b"equivocal", system: b"http://loinc.org", code: b"LA11884-6", display: b"Indeterminate" },
    BiomarkerStatusSpec { slug: b"not-detected", system: b"http://loinc.org", code: b"LA9634-2", display: b"Absent" },
    BiomarkerStatusSpec { slug: b"wild-type", system: b"http://ncicb.nci.nih.gov/xml/owl/EVS/Thesaurus.owl", code: b"C62195", display: b"Wild Type" },
    BiomarkerStatusSpec { slug: b"methylated", system: b"http://loinc.org", code: b"LA6576-8", display: b"Positive" },
    BiomarkerStatusSpec { slug: b"unmethylated", system: b"http://loinc.org", code: b"LA6577-6", display: b"Negative" },
    BiomarkerStatusSpec { slug: b"mss", system: b"http://loinc.org", code: b"LA14122-8", display: b"Stable" },
    BiomarkerStatusSpec { slug: b"dmmr", system: b"http://ncicb.nci.nih.gov/xml/owl/EVS/Thesaurus.owl", code: b"C136712", display: b"Mismatch Repair Deficiency" },
    BiomarkerStatusSpec { slug: b"pmmr", system: b"http://snomed.info/sct", code: b"17621005", display: b"Normal" },
];

pub fn lookup_biomarker_status(s: &[u8]) -> Option<u8> {
    let mut i = 0usize;
    while i < BIOMARKER_STATUSES.len() {
        if let Some(st) = BIOMARKER_STATUSES.get(i) {
            if st.slug == s {
                return Some(i as u8);
            }
        }
        i += 1;
    }
    None
}

pub const THERAPY_INTENT_CC_CODE: u8 = 7;

pub const THERAPY_INTENTS: [CodeSpec; 5] = [
    CodeSpec { slug: b"curative", code: b"373808002", display: b"Curative - procedure intent" },
    CodeSpec { slug: b"adjuvant", code: b"373846009", display: b"Adjuvant - intent" },
    CodeSpec { slug: b"neoadjuvant", code: b"373847000", display: b"Neo-adjuvant - intent" },
    CodeSpec { slug: b"palliative", code: b"363676003", display: b"Palliative - procedure intent" },
    CodeSpec { slug: b"maintenance", code: b"399707004", display: b"Maintenance - procedure intent" },
];

pub fn lookup_therapy_intent(s: &[u8]) -> Option<u8> {
    let mut i = 0usize;
    while i < THERAPY_INTENTS.len() {
        if let Some(t) = THERAPY_INTENTS.get(i) {
            if t.slug == s {
                return Some(i as u8);
            }
        }
        i += 1;
    }
    None
}

pub const THERAPY_STATUSES: [&[u8]; 8] = [
    b"active",
    b"completed",
    b"entered-in-error",
    b"intended",
    b"stopped",
    b"on-hold",
    b"unknown",
    b"not-taken",
];

pub fn lookup_therapy_status(s: &[u8]) -> Option<u8> {
    let mut i = 0usize;
    while i < THERAPY_STATUSES.len() {
        if THERAPY_STATUSES.get(i).copied() == Some(s) {
            return Some(i as u8);
        }
        i += 1;
    }
    None
}

pub const STATUS_REASON_CC_CODE: u8 = 7;

pub const THERAPY_STOP_REASONS: [CodeSpec; 5] = [
    CodeSpec { slug: b"toxicity", code: b"281647001", display: b"Adverse reaction" },
    CodeSpec { slug: b"progression", code: b"271299001", display: b"Patient's condition worsened" },
    CodeSpec { slug: b"patient-preference", code: b"182895007", display: b"Drug declined by patient" },
    CodeSpec { slug: b"completed-protocol", code: b"182992009", display: b"Treatment completed" },
    CodeSpec { slug: b"surgical-pause", code: b"385655000", display: b"Suspended" },
];

pub fn lookup_therapy_stop_reason(s: &[u8]) -> Option<u8> {
    let mut i = 0usize;
    while i < THERAPY_STOP_REASONS.len() {
        if let Some(r) = THERAPY_STOP_REASONS.get(i) {
            if r.slug == s {
                return Some(i as u8);
            }
        }
        i += 1;
    }
    None
}

pub const RADIATION_MODALITY_CC_CODE: u8 = 7;

pub const RADIATION_MODALITIES: [CodeSpec; 5] = [
    CodeSpec { slug: b"external-beam-imrt", code: b"1156506007", display: b"External beam radiation therapy using photons (IMRT)" },
    CodeSpec { slug: b"sbrt", code: b"445432005", display: b"Stereotactic body radiation therapy" },
    CodeSpec { slug: b"proton", code: b"10611004", display: b"External beam radiation therapy using protons" },
    CodeSpec { slug: b"brachytherapy", code: b"152198000", display: b"Brachytherapy" },
    CodeSpec { slug: b"radiopharmaceutical", code: b"399315003", display: b"Radionuclide therapy" },
];

pub fn lookup_radiation_modality(s: &[u8]) -> Option<u8> {
    let mut i = 0usize;
    while i < RADIATION_MODALITIES.len() {
        if let Some(m) = RADIATION_MODALITIES.get(i) {
            if m.slug == s {
                return Some(i as u8);
            }
        }
        i += 1;
    }
    None
}

pub const SURGERY_MARGINS_CC_CODE: u8 = 7;

pub const SURGERY_MARGINS: [CodeSpec; 4] = [
    CodeSpec { slug: b"r0-clear", code: b"55182004", display: b"Surgical margin uninvolved by tumor (R0)" },
    CodeSpec { slug: b"r1-microscopic", code: b"55183009", display: b"Microscopic residual tumor (R1)" },
    CodeSpec { slug: b"r2-macroscopic", code: b"396494001", display: b"Macroscopic residual tumor (R2)" },
    CodeSpec { slug: b"unknown", code: b"261665006", display: b"Unknown" },
];

pub fn lookup_surgery_margins(s: &[u8]) -> Option<u8> {
    let mut i = 0usize;
    while i < SURGERY_MARGINS.len() {
        if let Some(m) = SURGERY_MARGINS.get(i) {
            if m.slug == s {
                return Some((i + 1) as u8); // 1..=4 (0 = absent, 7 = CodeableConcept)
            }
        }
        i += 1;
    }
    None
}
