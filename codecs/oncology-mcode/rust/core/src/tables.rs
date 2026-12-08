//! Static clinical terminology lookup tables verified against `hl7.fhir.us.mcode#4.0.0`
//! and live `tx.fhir.org` (SNOMED CT, LOINC, ICD-10-CM, HGNC, HL7 v3-NullFlavor).

pub struct CancerSiteSpec {
    pub slug: &'static [u8],
    pub display: &'static [u8],
    pub snomed: &'static [u8],
    pub icd10: &'static [u8],
    pub icd10_display: &'static [u8],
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
    b"http://www.genenames.org",
    b"http://www.nlm.nih.gov/research/umls/rxnorm",
    b"http://terminology.hl7.org/CodeSystem/v3-NullFlavor",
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
        icd10_display: b"Malignant neoplasm of breast of unspecified site",
        body_snomed: b"76752008",
        body_display: b"Breast structure",
    },
    CancerSiteSpec {
        slug: b"lung-nsclc",
        display: b"Non-small cell lung cancer",
        snomed: b"254637007",
        icd10: b"C34.90",
        icd10_display: b"Malignant neoplasm of unspecified part of unspecified bronchus or lung",
        body_snomed: b"39607008",
        body_display: b"Lung structure",
    },
    CancerSiteSpec {
        slug: b"lung-sclc",
        display: b"Small cell carcinoma of lung",
        snomed: b"254632001",
        icd10: b"C34.90",
        icd10_display: b"Malignant neoplasm of unspecified part of unspecified bronchus or lung",
        body_snomed: b"39607008",
        body_display: b"Lung structure",
    },
    CancerSiteSpec {
        slug: b"colorectal",
        display: b"Malignant neoplasm of colon",
        snomed: b"363406005",
        icd10: b"C18.9",
        icd10_display: b"Malignant neoplasm of colon, unspecified",
        body_snomed: b"71854001",
        body_display: b"Colon structure",
    },
    CancerSiteSpec {
        slug: b"prostate",
        display: b"Malignant neoplasm of prostate",
        snomed: b"399068003",
        icd10: b"C61",
        icd10_display: b"Malignant neoplasm of prostate",
        body_snomed: b"41216001",
        body_display: b"Prostatic structure",
    },
    CancerSiteSpec {
        slug: b"melanoma",
        display: b"Malignant melanoma",
        snomed: b"372244006",
        icd10: b"C43.9",
        icd10_display: b"Malignant melanoma of skin, unspecified",
        body_snomed: b"39937001",
        body_display: b"Skin structure",
    },
    CancerSiteSpec {
        slug: b"pancreatic",
        display: b"Malignant neoplasm of pancreas",
        snomed: b"363418001",
        icd10: b"C25.9",
        icd10_display: b"Malignant neoplasm of pancreas, unspecified",
        body_snomed: b"15776009",
        body_display: b"Pancreatic structure",
    },
    CancerSiteSpec {
        slug: b"ovarian",
        display: b"Malignant neoplasm of ovary",
        snomed: b"363443007",
        icd10: b"C56.9",
        icd10_display: b"Malignant neoplasm of unspecified ovary",
        body_snomed: b"15497006",
        body_display: b"Ovarian structure",
    },
    CancerSiteSpec {
        slug: b"endometrial",
        display: b"Endometrial carcinoma",
        snomed: b"254878006",
        icd10: b"C54.1",
        icd10_display: b"Malignant neoplasm of endometrium",
        body_snomed: b"2739003",
        body_display: b"Endometrial structure",
    },
    CancerSiteSpec {
        slug: b"bladder",
        display: b"Malignant neoplasm of urinary bladder",
        snomed: b"399326009",
        icd10: b"C67.9",
        icd10_display: b"Malignant neoplasm of bladder, unspecified",
        body_snomed: b"89837001",
        body_display: b"Urinary bladder structure",
    },
    CancerSiteSpec {
        slug: b"renal",
        display: b"Primary malignant neoplasm of kidney",
        snomed: b"93849006",
        icd10: b"C64.9",
        icd10_display: b"Malignant neoplasm of unspecified kidney, except renal pelvis",
        body_snomed: b"64033007",
        body_display: b"Kidney structure",
    },
    CancerSiteSpec {
        slug: b"thyroid",
        display: b"Malignant neoplasm of thyroid gland",
        snomed: b"363478007",
        icd10: b"C73",
        icd10_display: b"Malignant neoplasm of thyroid gland",
        body_snomed: b"69748006",
        body_display: b"Thyroid structure",
    },
    CancerSiteSpec {
        slug: b"lymphoma-dlbcl",
        display: b"B-cell lymphoma",
        snomed: b"109979007",
        icd10: b"C83.30",
        icd10_display: b"Diffuse large B-cell lymphoma, unspecified site",
        body_snomed: b"59441001",
        body_display: b"Structure of lymph node",
    },
    CancerSiteSpec {
        slug: b"lymphoma-hodgkin",
        display: b"Hodgkin's disease",
        snomed: b"118599009",
        icd10: b"C81.90",
        icd10_display: b"Hodgkin lymphoma, unspecified, unspecified site",
        body_snomed: b"59441001",
        body_display: b"Structure of lymph node",
    },
    CancerSiteSpec {
        slug: b"leukemia-aml",
        display: b"Acute myeloid leukemia, disease",
        snomed: b"91861009",
        icd10: b"C92.00",
        icd10_display: b"Acute myeloblastic leukemia, not having achieved remission",
        body_snomed: b"14016003",
        body_display: b"Bone marrow structure",
    },
    CancerSiteSpec {
        slug: b"leukemia-cll",
        display: b"B-cell chronic lymphocytic leukemia/small lymphocytic lymphoma",
        snomed: b"51092000",
        icd10: b"C91.10",
        icd10_display: b"Chronic lymphocytic leukemia of B-cell type not having achieved remission",
        body_snomed: b"14016003",
        body_display: b"Bone marrow structure",
    },
    CancerSiteSpec {
        slug: b"myeloma",
        display: b"Multiple myeloma",
        snomed: b"109989006",
        icd10: b"C90.00",
        icd10_display: b"Multiple myeloma not having achieved remission",
        body_snomed: b"14016003",
        body_display: b"Bone marrow structure",
    },
    CancerSiteSpec {
        slug: b"glioblastoma",
        display: b"Glioblastoma multiforme",
        snomed: b"393563007",
        icd10: b"C71.9",
        icd10_display: b"Malignant neoplasm of brain, unspecified",
        body_snomed: b"12738006",
        body_display: b"Brain structure",
    },
    CancerSiteSpec {
        slug: b"head-neck",
        display: b"Malignant neoplasm of head and/or neck",
        snomed: b"255056009",
        icd10: b"C76.0",
        icd10_display: b"Malignant neoplasm of head, face and neck",
        body_snomed: b"774007",
        body_display: b"Structure of head and/or neck",
    },
    CancerSiteSpec {
        slug: b"gastric",
        display: b"Malignant neoplasm of stomach",
        snomed: b"363349007",
        icd10: b"C16.9",
        icd10_display: b"Malignant neoplasm of stomach, unspecified",
        body_snomed: b"69695003",
        body_display: b"Stomach structure",
    },
    CancerSiteSpec {
        slug: b"esophageal",
        display: b"Malignant neoplasm of esophagus",
        snomed: b"363402007",
        icd10: b"C15.9",
        icd10_display: b"Malignant neoplasm of esophagus, unspecified",
        body_snomed: b"32849002",
        body_display: b"Esophageal structure",
    },
    CancerSiteSpec {
        slug: b"hepatocellular",
        display: b"Hepatocellular carcinoma",
        snomed: b"109841003",
        icd10: b"C22.0",
        icd10_display: b"Liver cell carcinoma",
        body_snomed: b"10200004",
        body_display: b"Liver structure",
    },
    CancerSiteSpec {
        slug: b"sarcoma",
        display: b"Sarcoma",
        snomed: b"424413001",
        icd10: b"C49.9",
        icd10_display: b"Malignant neoplasm of connective and soft tissue, unspecified",
        body_snomed: b"87784001",
        body_display: b"Soft tissues",
    },
    CancerSiteSpec {
        slug: b"other",
        display: b"Malignant neoplastic disease",
        snomed: b"363346000",
        icd10: b"",
        icd10_display: b"",
        body_snomed: b"",
        body_display: b"",
    },
];

pub fn lookup_cancer_site_by_snomed(code: &[u8]) -> Option<u8> {
    let mut i = 0usize;
    while i < CANCER_SITES.len() {
        if let Some(spec) = CANCER_SITES.get(i) {
            if spec.snomed == code {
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

/// Exact `hl7.fhir.us.mcode#4.0.0` `mcode-laterality-qualifier-vs` (required binding).
pub const LATERALITIES: [CodeSpec; 4] = [
    CodeSpec { slug: b"left", code: b"7771000", display: b"Left" },
    CodeSpec { slug: b"right", code: b"24028007", display: b"Right" },
    CodeSpec { slug: b"bilateral", code: b"51440002", display: b"Right and left" },
    CodeSpec { slug: b"midline", code: b"399488007", display: b"Midline" },
];

pub fn lookup_laterality_by_code(code: &[u8]) -> Option<u8> {
    let mut i = 0usize;
    while i < LATERALITIES.len() {
        if let Some(c) = LATERALITIES.get(i) {
            if c.code == code {
                return Some((i + 1) as u8); // 1..=4 (0 = absent)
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
            if c.code == s {
                return Some(i as u8);
            }
        }
        i += 1;
    }
    None
}

pub const STAGING_KIND_CLINICAL: u8 = 0;
pub const STAGING_KIND_PATHOLOGIC: u8 = 1;
pub const STAGING_KIND_NON_TNM: u8 = 2;

pub const DISEASE_STATUS_CC_CODE: u8 = 7;

/// Exact `hl7.fhir.us.mcode#4.0.0` `mcode-condition-status-trend-vs` SNOMED CT codes.
pub const DISEASE_STATUSES: [CodeSpec; 4] = [
    CodeSpec { slug: b"improved", code: b"268910001", display: b"Patient's condition improved (finding)" },
    CodeSpec { slug: b"stable", code: b"359746009", display: b"Patient's condition stable (finding)" },
    CodeSpec { slug: b"worsened", code: b"271299001", display: b"Patient's condition worsened (finding)" },
    CodeSpec { slug: b"undetermined", code: b"709137006", display: b"Patient condition undetermined (finding)" },
];

pub fn lookup_disease_status_by_code(code: &[u8]) -> Option<u8> {
    let mut i = 0usize;
    while i < DISEASE_STATUSES.len() {
        if let Some(c) = DISEASE_STATUSES.get(i) {
            if c.code == code {
                return Some(i as u8);
            }
        }
        i += 1;
    }
    None
}

pub const STAGE_GROUP_CC_CODE: u8 = 15;

/// Verified AJCC SNOMED CT stage group codes (`descendent-of 1222592004`, `mcode-tnm-stage-group-vs`).
pub const STAGE_GROUPS: [CodeSpec; 15] = [
    CodeSpec { slug: b"0", code: b"1222605001", display: b"0 (AJCC)" },
    CodeSpec { slug: b"I", code: b"1222723001", display: b"I (AJCC)" },
    CodeSpec { slug: b"IA", code: b"1222724007", display: b"IA (AJCC)" },
    CodeSpec { slug: b"IB", code: b"1222728005", display: b"IB (AJCC)" },
    CodeSpec { slug: b"II", code: b"1222765007", display: b"II (AJCC)" },
    CodeSpec { slug: b"IIA", code: b"1222766008", display: b"IIA (AJCC)" },
    CodeSpec { slug: b"IIB", code: b"1222769001", display: b"IIB (AJCC)" },
    CodeSpec { slug: b"III", code: b"1222801008", display: b"III (AJCC)" },
    CodeSpec { slug: b"IIIA", code: b"1222802001", display: b"IIIA (AJCC)" },
    CodeSpec { slug: b"IIIB", code: b"1222805004", display: b"IIIB (AJCC)" },
    CodeSpec { slug: b"IIIC", code: b"1222806003", display: b"IIIC (AJCC)" },
    CodeSpec { slug: b"IV", code: b"1222837003", display: b"IV (AJCC)" },
    CodeSpec { slug: b"IVA", code: b"1222838008", display: b"IVA (AJCC)" },
    CodeSpec { slug: b"IVB", code: b"1222841004", display: b"IVB (AJCC)" },
    CodeSpec { slug: b"Occult", code: b"1356744002", display: b"Occult carcinoma (AJCC)" },
];

pub fn lookup_stage_group_by_code(code: &[u8]) -> Option<u8> {
    let mut i = 0usize;
    while i < STAGE_GROUPS.len() {
        if let Some(c) = STAGE_GROUPS.get(i) {
            if c.code == code {
                return Some(i as u8);
            }
        }
        i += 1;
    }
    None
}

pub const DEFAULT_TNM_METHOD_CODE: &[u8] = b"897275008";
pub const DEFAULT_TNM_METHOD_DISPLAY: &[u8] =
    b"American Joint Committee on Cancer, Cancer Staging Manual, 8th edition neoplasm staging system";

pub struct MetastaticSiteSpec {
    pub slug: &'static [u8],
    pub icd10: &'static [u8],
    pub icd10_display: &'static [u8],
    pub body_snomed: &'static [u8],
    pub body_display: &'static [u8],
}

pub const METASTATIC_CUSTOM_CODE: u8 = 9;

pub const METASTATIC_SITES: [MetastaticSiteSpec; 9] = [
    MetastaticSiteSpec { slug: b"bone", icd10: b"C79.51", icd10_display: b"Secondary malignant neoplasm of bone", body_snomed: b"272673000", body_display: b"Bone structure" },
    MetastaticSiteSpec { slug: b"liver", icd10: b"C78.7", icd10_display: b"Secondary malignant neoplasm of liver and intrahepatic bile duct", body_snomed: b"10200004", body_display: b"Liver structure" },
    MetastaticSiteSpec { slug: b"brain", icd10: b"C79.31", icd10_display: b"Secondary malignant neoplasm of brain", body_snomed: b"12738006", body_display: b"Brain structure" },
    MetastaticSiteSpec { slug: b"lung", icd10: b"C78.00", icd10_display: b"Secondary malignant neoplasm of unspecified lung", body_snomed: b"39607008", body_display: b"Lung structure" },
    MetastaticSiteSpec { slug: b"adrenal", icd10: b"C79.70", icd10_display: b"Secondary malignant neoplasm of unspecified adrenal gland", body_snomed: b"23451007", body_display: b"Adrenal structure" },
    MetastaticSiteSpec { slug: b"lymph-node", icd10: b"C77.9", icd10_display: b"Secondary and unspecified malignant neoplasm of lymph node, unspecified", body_snomed: b"59441001", body_display: b"Structure of lymph node" },
    MetastaticSiteSpec { slug: b"pleura", icd10: b"C78.2", icd10_display: b"Secondary malignant neoplasm of pleura", body_snomed: b"3120008", body_display: b"Pleural structure" },
    MetastaticSiteSpec { slug: b"peritoneum", icd10: b"C78.6", icd10_display: b"Secondary malignant neoplasm of retroperitoneum and peritoneum", body_snomed: b"15425007", body_display: b"Structure of serous membrane of peritoneum" },
    MetastaticSiteSpec { slug: b"skin", icd10: b"C79.2", icd10_display: b"Secondary malignant neoplasm of skin", body_snomed: b"39937001", body_display: b"Skin structure" },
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
    EcogSpec { loinc_answer: b"LA9623-5", display: b"Restricted in physically strenuous activity but ambulatory and able to carry out work of a light or sedentary nature, e.g., light house work, office work" },
    EcogSpec { loinc_answer: b"LA9624-3", display: b"Ambulatory and capable of all selfcare but unable to carry out any work activities. Up and about more than 50% of waking hours" },
    EcogSpec { loinc_answer: b"LA9625-0", display: b"Capable of only limited selfcare, confined to bed or chair more than 50% of waking hours" },
    EcogSpec { loinc_answer: b"LA9626-8", display: b"Completely disabled. Cannot carry on any selfcare. Totally confined to bed or chair" },
];

pub struct BiomarkerSpec {
    pub name: &'static [u8],
    pub is_variant: bool,
    pub hgnc_id: &'static [u8],
    pub hgnc_symbol: &'static [u8],
    pub loinc_code: &'static [u8],
    pub loinc_display: &'static [u8],
}

pub const BIOMARKER_CUSTOM_CODE: u8 = 20;

/// Built-in oncology biomarkers cleanly partitioned into:
/// - `is_variant: true` -> `mcode-genomic-variant` (`LOINC#69548-6` + `gene-studied` `LOINC#48018-6` HGNC)
/// - `is_variant: false` -> `mcode-tumor-marker-test` (specific LOINC code in `mcode-tumor-marker-test-vs`)
pub const BIOMARKERS: [BiomarkerSpec; 20] = [
    BiomarkerSpec { name: b"EGFR", is_variant: true, hgnc_id: b"HGNC:3236", hgnc_symbol: b"EGFR", loinc_code: b"69548-6", loinc_display: b"Genetic variant assessment" },
    BiomarkerSpec { name: b"ALK", is_variant: true, hgnc_id: b"HGNC:427", hgnc_symbol: b"ALK", loinc_code: b"69548-6", loinc_display: b"Genetic variant assessment" },
    BiomarkerSpec { name: b"KRAS", is_variant: true, hgnc_id: b"HGNC:6407", hgnc_symbol: b"KRAS", loinc_code: b"69548-6", loinc_display: b"Genetic variant assessment" },
    BiomarkerSpec { name: b"BRAF", is_variant: true, hgnc_id: b"HGNC:1097", hgnc_symbol: b"BRAF", loinc_code: b"69548-6", loinc_display: b"Genetic variant assessment" },
    BiomarkerSpec { name: b"BRCA1", is_variant: true, hgnc_id: b"HGNC:1100", hgnc_symbol: b"BRCA1", loinc_code: b"69548-6", loinc_display: b"Genetic variant assessment" },
    BiomarkerSpec { name: b"BRCA2", is_variant: true, hgnc_id: b"HGNC:1101", hgnc_symbol: b"BRCA2", loinc_code: b"69548-6", loinc_display: b"Genetic variant assessment" },
    BiomarkerSpec { name: b"ERBB2/HER2", is_variant: false, hgnc_id: b"", hgnc_symbol: b"", loinc_code: b"48676-1", loinc_display: b"HER2 Ag [Interpretation] in Tissue" },
    BiomarkerSpec { name: b"ER", is_variant: false, hgnc_id: b"", hgnc_symbol: b"", loinc_code: b"85337-4", loinc_display: b"Estrogen receptor Ag [Presence] in Breast cancer specimen by Immune stain" },
    BiomarkerSpec { name: b"PR", is_variant: false, hgnc_id: b"", hgnc_symbol: b"", loinc_code: b"85339-0", loinc_display: b"Progesterone receptor Ag [Presence] in Breast cancer specimen by Immune stain" },
    BiomarkerSpec { name: b"PD-L1", is_variant: false, hgnc_id: b"", hgnc_symbol: b"", loinc_code: b"85147-7", loinc_display: b"PD-L1 by clone 22C3 in Tissue by Immune stain Report" },
    BiomarkerSpec { name: b"MSI", is_variant: false, hgnc_id: b"", hgnc_symbol: b"", loinc_code: b"81695-9", loinc_display: b"Microsatellite instability [Interpretation] in Cancer specimen Qualitative" },
    BiomarkerSpec { name: b"TMB", is_variant: false, hgnc_id: b"", hgnc_symbol: b"", loinc_code: b"94076-7", loinc_display: b"Mutations/Megabase [# Ratio] in Tumor" },
    BiomarkerSpec { name: b"NTRK", is_variant: true, hgnc_id: b"HGNC:8031", hgnc_symbol: b"NTRK1", loinc_code: b"69548-6", loinc_display: b"Genetic variant assessment" },
    BiomarkerSpec { name: b"ROS1", is_variant: true, hgnc_id: b"HGNC:10261", hgnc_symbol: b"ROS1", loinc_code: b"69548-6", loinc_display: b"Genetic variant assessment" },
    BiomarkerSpec { name: b"RET", is_variant: true, hgnc_id: b"HGNC:9967", hgnc_symbol: b"RET", loinc_code: b"69548-6", loinc_display: b"Genetic variant assessment" },
    BiomarkerSpec { name: b"MET", is_variant: true, hgnc_id: b"HGNC:7029", hgnc_symbol: b"MET", loinc_code: b"69548-6", loinc_display: b"Genetic variant assessment" },
    BiomarkerSpec { name: b"PIK3CA", is_variant: true, hgnc_id: b"HGNC:8975", hgnc_symbol: b"PIK3CA", loinc_code: b"69548-6", loinc_display: b"Genetic variant assessment" },
    BiomarkerSpec { name: b"TP53", is_variant: true, hgnc_id: b"HGNC:11998", hgnc_symbol: b"TP53", loinc_code: b"69548-6", loinc_display: b"Genetic variant assessment" },
    BiomarkerSpec { name: b"IDH1", is_variant: true, hgnc_id: b"HGNC:5382", hgnc_symbol: b"IDH1", loinc_code: b"69548-6", loinc_display: b"Genetic variant assessment" },
    BiomarkerSpec { name: b"MGMT", is_variant: true, hgnc_id: b"HGNC:7059", hgnc_symbol: b"MGMT", loinc_code: b"69548-6", loinc_display: b"Genetic variant assessment" },
];

pub fn lookup_tumor_marker_by_loinc(loinc: &[u8], text: Option<&[u8]>) -> Option<u8> {
    let mut i = 0usize;
    while i < BIOMARKERS.len() {
        if let Some(b) = BIOMARKERS.get(i) {
            if !b.is_variant && b.loinc_code == loinc {
                if text.is_none() || text == Some(b.name) {
                    return Some(i as u8);
                }
            }
        }
        i += 1;
    }
    None
}

pub fn lookup_variant_by_hgnc(hgnc: &[u8], text: Option<&[u8]>) -> Option<u8> {
    let mut i = 0usize;
    while i < BIOMARKERS.len() {
        if let Some(b) = BIOMARKERS.get(i) {
            if b.is_variant && b.hgnc_id == hgnc {
                if text.is_none() || text == Some(b.name) || text == Some(b.hgnc_symbol) {
                    return Some(i as u8);
                }
            }
        }
        i += 1;
    }
    None
}

/// Required LOINC Answer List `http://loinc.org/vs/LL1971-2` for `mcode-genomic-variant.valueCodeableConcept`.
pub const VARIANT_STATUSES: [CodeSpec; 4] = [
    CodeSpec { slug: b"present", code: b"LA9633-4", display: b"Present" },
    CodeSpec { slug: b"absent", code: b"LA9634-2", display: b"Absent" },
    CodeSpec { slug: b"indeterminate", code: b"LA11884-6", display: b"Indeterminate" },
    CodeSpec { slug: b"no-call", code: b"LA18198-4", display: b"No call" },
];

pub fn lookup_variant_status_by_code(code: &[u8]) -> Option<u8> {
    let mut i = 0usize;
    while i < VARIANT_STATUSES.len() {
        if let Some(s) = VARIANT_STATUSES.get(i) {
            if s.code == code {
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

pub const BIOMARKER_STATUS_QTY_CODE: u8 = 14;
pub const BIOMARKER_STATUS_CC_CODE: u8 = 15;

/// Verified SNOMED CT / LOINC statuses for `mcode-tumor-marker-test.valueCodeableConcept`.
pub const TUMOR_MARKER_STATUSES: [BiomarkerStatusSpec; 9] = [
    BiomarkerStatusSpec { slug: b"positive", system: b"http://loinc.org", code: b"LA6576-8", display: b"Positive" },
    BiomarkerStatusSpec { slug: b"negative", system: b"http://loinc.org", code: b"LA6577-6", display: b"Negative" },
    BiomarkerStatusSpec { slug: b"high", system: b"http://snomed.info/sct", code: b"75540009", display: b"High" },
    BiomarkerStatusSpec { slug: b"low", system: b"http://snomed.info/sct", code: b"62482003", display: b"Low" },
    BiomarkerStatusSpec { slug: b"equivocal", system: b"http://snomed.info/sct", code: b"42425007", display: b"Equivocal" },
    BiomarkerStatusSpec { slug: b"msi-h", system: b"http://loinc.org", code: b"LA26203-2", display: b"MSI-H" },
    BiomarkerStatusSpec { slug: b"mss", system: b"http://loinc.org", code: b"LA14122-8", display: b"Stable" },
    BiomarkerStatusSpec { slug: b"pmmr", system: b"http://snomed.info/sct", code: b"17621005", display: b"Normal" },
    BiomarkerStatusSpec { slug: b"dmmr", system: b"http://snomed.info/sct", code: b"10828004", display: b"Positive" },
];

pub fn lookup_tumor_marker_status(system: &[u8], code: &[u8], text: Option<&[u8]>) -> Option<u8> {
    let mut i = 0usize;
    while i < TUMOR_MARKER_STATUSES.len() {
        if let Some(st) = TUMOR_MARKER_STATUSES.get(i) {
            if st.system == system && st.code == code && text == Some(st.slug) {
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
    CodeSpec { slug: b"neoadjuvant", code: b"373847000", display: b"Neoadjuvant intent" },
    CodeSpec { slug: b"palliative", code: b"363676003", display: b"Palliative - procedure intent" },
    CodeSpec { slug: b"maintenance", code: b"399707004", display: b"Supportive - procedure intent" },
];

pub fn lookup_therapy_intent_by_code(code: &[u8], text: Option<&[u8]>) -> Option<u8> {
    let mut i = 0usize;
    while i < THERAPY_INTENTS.len() {
        if let Some(t) = THERAPY_INTENTS.get(i) {
            if t.code == code && (text.is_none() || text == Some(t.slug)) {
                return Some(i as u8);
            }
        }
        i += 1;
    }
    None
}

/// Active/historical FHIR R4 MedicationStatement statuses (excludes `entered-in-error`).
pub const THERAPY_STATUSES: [&[u8]; 7] = [
    b"active",
    b"completed",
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

/// Verified SNOMED CT treatment termination reasons aligned with `mcode-treatment-termination-reason-vs`.
pub const THERAPY_STOP_REASONS: [CodeSpec; 5] = [
    CodeSpec { slug: b"toxicity", code: b"407563006", display: b"Treatment not tolerated" },
    CodeSpec { slug: b"progression", code: b"266721009", display: b"Absent response to treatment" },
    CodeSpec { slug: b"patient-preference", code: b"105480006", display: b"Refusal of treatment by patient" },
    CodeSpec { slug: b"completed-protocol", code: b"182992009", display: b"Treatment completed" },
    CodeSpec { slug: b"surgical-pause", code: b"385655000", display: b"Suspended" },
];

pub fn lookup_therapy_stop_reason_by_code(code: &[u8], text: Option<&[u8]>) -> Option<u8> {
    let mut i = 0usize;
    while i < THERAPY_STOP_REASONS.len() {
        if let Some(r) = THERAPY_STOP_REASONS.get(i) {
            if r.code == code && (text.is_none() || text == Some(r.slug)) {
                return Some(i as u8);
            }
        }
        i += 1;
    }
    None
}

pub struct RadiotherapyModTechSpec {
    pub slug: &'static [u8],
    pub label: &'static [u8],
    pub mod_system: &'static [u8],
    pub mod_code: &'static [u8],
    pub mod_display: &'static [u8],
    pub tech_system: &'static [u8],
    pub tech_code: &'static [u8],
    pub tech_display: &'static [u8],
    pub tech_text: &'static [u8],
}

pub const RADIATION_MODALITY_CC_CODE: u8 = 7;

/// Verified `hl7.fhir.us.mcode#4.0.0` `mcode-radiotherapy-modality-and-technique` pairs
/// satisfying every modality->technique FHIRPath invariant in `hl7.fhir.us.mcode#4.0.0`.
pub const RADIATION_MODALITIES: [RadiotherapyModTechSpec; 5] = [
    RadiotherapyModTechSpec {
        slug: b"external-beam-imrt",
        label: b"External beam radiation therapy using photons (IMRT)",
        mod_system: b"http://snomed.info/sct",
        mod_code: b"1156506007",
        mod_display: b"External beam radiation therapy using photons",
        tech_system: b"http://snomed.info/sct",
        tech_code: b"441799006",
        tech_display: b"Intensity modulated radiation therapy",
        tech_text: b"",
    },
    RadiotherapyModTechSpec {
        slug: b"sbrt",
        label: b"Stereotactic body radiation therapy (SBRT)",
        mod_system: b"http://snomed.info/sct",
        mod_code: b"1156506007",
        mod_display: b"External beam radiation therapy using photons",
        tech_system: b"http://terminology.hl7.org/CodeSystem/v3-NullFlavor",
        tech_code: b"UNC",
        tech_display: b"un-encoded",
        tech_text: b"Stereotactic body radiation therapy (SBRT)",
    },
    RadiotherapyModTechSpec {
        slug: b"proton",
        label: b"External beam radiation therapy using protons",
        mod_system: b"http://snomed.info/sct",
        mod_code: b"10611004",
        mod_display: b"External beam radiation therapy protons",
        tech_system: b"http://snomed.info/sct",
        tech_code: b"1156528007",
        tech_display: b"External beam radiation therapy using particle spot scanning technique",
        tech_text: b"",
    },
    RadiotherapyModTechSpec {
        slug: b"brachytherapy",
        label: b"High dose brachytherapy",
        mod_system: b"http://snomed.info/sct",
        mod_code: b"394902000",
        mod_display: b"High dose brachytherapy",
        tech_system: b"http://snomed.info/sct",
        tech_code: b"384692006",
        tech_display: b"Intracavitary brachytherapy",
        tech_text: b"",
    },
    RadiotherapyModTechSpec {
        slug: b"radiopharmaceutical",
        label: b"Administration of radiopharmaceutical",
        mod_system: b"http://snomed.info/sct",
        mod_code: b"440252007",
        mod_display: b"Administration of radiopharmaceutical",
        tech_system: b"http://snomed.info/sct",
        tech_code: b"16560241000119104",
        tech_display: b"Oral radionuclide therapy",
        tech_text: b"",
    },
];

pub fn lookup_radiation_mod_tech(
    mod_sys: &[u8],
    mod_code: &[u8],
    tech_sys: &[u8],
    tech_code: &[u8],
    tech_text: Option<&[u8]>,
) -> Option<u8> {
    let mut i = 0usize;
    while i < RADIATION_MODALITIES.len() {
        if let Some(m) = RADIATION_MODALITIES.get(i) {
            if m.mod_system == mod_sys
                && m.mod_code == mod_code
                && m.tech_system == tech_sys
                && m.tech_code == tech_code
            {
                let text_ok = if m.tech_text.is_empty() {
                    tech_text.is_none()
                } else {
                    tech_text == Some(m.tech_text)
                };
                if text_ok {
                    return Some(i as u8);
                }
            }
        }
        i += 1;
    }
    None
}

pub const SURGERY_MARGINS_CC_CODE: u8 = 7;

/// Verified SNOMED CT surgical margin outcome codes (R0/R1/R2/Unknown).
pub const SURGERY_MARGINS: [CodeSpec; 4] = [
    CodeSpec { slug: b"r0-clear", code: b"55182004", display: b"Surgical margin uninvolved by tumor" },
    CodeSpec { slug: b"r1-microscopic", code: b"1222639002", display: b"R1 (AJCC)" },
    CodeSpec { slug: b"r2-macroscopic", code: b"1222640000", display: b"R2 (AJCC)" },
    CodeSpec { slug: b"unknown", code: b"261665006", display: b"Unknown" },
];

pub fn lookup_surgery_margins_by_code(code: &[u8], text: Option<&[u8]>) -> Option<u8> {
    let mut i = 0usize;
    while i < SURGERY_MARGINS.len() {
        if let Some(m) = SURGERY_MARGINS.get(i) {
            if m.code == code && (text.is_none() || text == Some(m.slug)) {
                return Some((i + 1) as u8); // 1..=4 (0 = absent, 7 = CodeableConcept)
            }
        }
        i += 1;
    }
    None
}
