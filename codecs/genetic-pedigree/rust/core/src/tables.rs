//! Embedded clinical terminology tables for `genetic-pedigree`:
//! - 4 administrative sexes (`http://hl7.org/fhir/administrative-gender`)
//! - 3 vital statuses
//! - 3 FamilyMemberHistory statuses (`http://hl7.org/fhir/history-status`, excluding `entered-in-error`)
//! - 6 Condition clinicalStatus codes (`http://terminology.hl7.org/CodeSystem/condition-clinical`)
//! - 23 HL7 v3-RoleCode family relationships (`http://terminology.hl7.org/CodeSystem/v3-RoleCode`)
//! - 28 hereditary & chronic conditions (`http://snomed.info/sct` + `"other"` escape)
//! - 31 ACMG hereditary clinical genetics genes (`http://www.genenames.org/geneId`)
//! - 8 genetic variant clinical statuses (`http://loinc.org` + pedigree status code system)

pub const SEX_NAMES: &[&str] = &["female", "male", "other", "unknown"];
pub const SEX_DISPLAYS: &[&str] = &["Female", "Male", "Other", "Unknown"];

pub fn lookup_sex(s: &str) -> Option<u8> {
    SEX_NAMES.iter().position(|&n| n == s).map(|i| i as u8)
}

pub const VITAL_LIVING: u8 = 0;
pub const VITAL_DECEASED: u8 = 1;
pub const VITAL_UNKNOWN: u8 = 2;

// FHIR R4 FamilyMemberHistory.status (`http://hl7.org/fhir/history-status`), excluding `entered-in-error`
pub const FMH_COMPLETED: u8 = 0;
pub const FMH_PARTIAL: u8 = 1;
pub const FMH_HEALTH_UNKNOWN: u8 = 2;

pub const FMH_STATUS_NAMES: &[&str] = &["completed", "partial", "health-unknown"];

pub fn lookup_fmh_status(s: &str) -> Option<u8> {
    FMH_STATUS_NAMES.iter().position(|&n| n == s).map(|i| i as u8)
}

// FHIR R4 Condition.clinicalStatus (`http://terminology.hl7.org/CodeSystem/condition-clinical`)
pub const COND_CLIN_ACTIVE: u8 = 0;
pub const COND_CLIN_COUNT: usize = 6;

pub const COND_CLIN_CODES: [&str; COND_CLIN_COUNT] = [
    "active",
    "recurrence",
    "relapse",
    "inactive",
    "remission",
    "resolved",
];

pub const COND_CLIN_DISPLAYS: [&str; COND_CLIN_COUNT] = [
    "Active",
    "Recurrence",
    "Relapse",
    "Inactive",
    "Remission",
    "Resolved",
];

pub fn lookup_cond_clinical_status(s: &str) -> Option<u8> {
    COND_CLIN_CODES.iter().position(|&c| c == s).map(|i| i as u8)
}

pub struct RelationSpec {
    pub slug: &'static str,
    pub role_code: &'static str,
    pub role_display: &'static str,
    pub default_label: &'static str,
}

pub const REL_SELF: u8 = 0;
pub const REL_COUNT: usize = 23;

pub const RELATIONS: [RelationSpec; REL_COUNT] = [
    RelationSpec { slug: "self", role_code: "ONESELF", role_display: "self", default_label: "Proband" },
    RelationSpec { slug: "mother", role_code: "MTH", role_display: "mother", default_label: "Mother" },
    RelationSpec { slug: "father", role_code: "FTH", role_display: "father", default_label: "Father" },
    RelationSpec { slug: "sister", role_code: "SIS", role_display: "sister", default_label: "Sister" },
    RelationSpec { slug: "brother", role_code: "BRO", role_display: "brother", default_label: "Brother" },
    RelationSpec { slug: "daughter", role_code: "DAUC", role_display: "daughter", default_label: "Daughter" },
    RelationSpec { slug: "son", role_code: "SONC", role_display: "son", default_label: "Son" },
    RelationSpec { slug: "maternal-grandmother", role_code: "MGRMTH", role_display: "maternal grandmother", default_label: "Maternal Grandmother" },
    RelationSpec { slug: "maternal-grandfather", role_code: "MGRFTH", role_display: "maternal grandfather", default_label: "Maternal Grandfather" },
    RelationSpec { slug: "paternal-grandmother", role_code: "PGRMTH", role_display: "paternal grandmother", default_label: "Paternal Grandmother" },
    RelationSpec { slug: "paternal-grandfather", role_code: "PGRFTH", role_display: "paternal grandfather", default_label: "Paternal Grandfather" },
    RelationSpec { slug: "maternal-aunt", role_code: "MAUNT", role_display: "maternal aunt", default_label: "Maternal Aunt" },
    RelationSpec { slug: "maternal-uncle", role_code: "MUNCLE", role_display: "maternal uncle", default_label: "Maternal Uncle" },
    RelationSpec { slug: "paternal-aunt", role_code: "PAUNT", role_display: "paternal aunt", default_label: "Paternal Aunt" },
    RelationSpec { slug: "paternal-uncle", role_code: "PUNCLE", role_display: "paternal uncle", default_label: "Paternal Uncle" },
    RelationSpec { slug: "maternal-cousin", role_code: "MCOUSN", role_display: "maternal cousin", default_label: "Maternal Cousin" },
    RelationSpec { slug: "paternal-cousin", role_code: "PCOUSN", role_display: "paternal cousin", default_label: "Paternal Cousin" },
    RelationSpec { slug: "niece", role_code: "NIECE", role_display: "niece", default_label: "Niece" },
    RelationSpec { slug: "nephew", role_code: "NEPHEW", role_display: "nephew", default_label: "Nephew" },
    RelationSpec { slug: "half-sister", role_code: "HSIS", role_display: "half-sister", default_label: "Half-Sister" },
    RelationSpec { slug: "half-brother", role_code: "HBRO", role_display: "half-brother", default_label: "Half-Brother" },
    RelationSpec { slug: "partner", role_code: "SIGOTHR", role_display: "significant other", default_label: "Partner" },
    RelationSpec { slug: "other", role_code: "FAMMEMB", role_display: "family member", default_label: "Family Member" },
];

pub fn lookup_relation_by_role_code(code: &str) -> Option<u8> {
    RELATIONS
        .iter()
        .position(|s| s.role_code == code)
        .map(|i| i as u8)
}

pub struct ConditionSpec {
    pub slug: &'static str,
    pub snomed_code: &'static str,
    pub snomed_display: &'static str,
}

pub const COND_OTHER: u8 = 27;
pub const COND_COUNT: usize = 28;

pub const CONDITIONS: [ConditionSpec; COND_COUNT] = [
    ConditionSpec { slug: "breast-cancer", snomed_code: "254837009", snomed_display: "Malignant neoplasm of breast" },
    ConditionSpec { slug: "ovarian-cancer", snomed_code: "363443007", snomed_display: "Malignant tumor of ovary" },
    ConditionSpec { slug: "colorectal-cancer", snomed_code: "363406005", snomed_display: "Malignant tumor of colon" },
    ConditionSpec { slug: "prostate-cancer", snomed_code: "399068003", snomed_display: "Malignant tumor of prostate" },
    ConditionSpec { slug: "pancreatic-cancer", snomed_code: "363418001", snomed_display: "Malignant tumor of pancreas" },
    ConditionSpec { slug: "melanoma", snomed_code: "372244006", snomed_display: "Malignant melanoma" },
    ConditionSpec { slug: "endometrial-cancer", snomed_code: "254878006", snomed_display: "Endometrial carcinoma" },
    ConditionSpec { slug: "lynch-syndrome", snomed_code: "315058005", snomed_display: "Hereditary nonpolyposis colon cancer" },
    ConditionSpec { slug: "hypertrophic-cardiomyopathy", snomed_code: "233873004", snomed_display: "Hypertrophic cardiomyopathy" },
    ConditionSpec { slug: "dilated-cardiomyopathy", snomed_code: "195021004", snomed_display: "Primary dilated cardiomyopathy" },
    ConditionSpec { slug: "long-qt-syndrome", snomed_code: "9651007", snomed_display: "Long QT syndrome" },
    ConditionSpec { slug: "marfan-syndrome", snomed_code: "19346006", snomed_display: "Marfan syndrome" },
    ConditionSpec { slug: "familial-hypercholesterolemia", snomed_code: "398036000", snomed_display: "Familial hypercholesterolemia" },
    ConditionSpec { slug: "coronary-artery-disease", snomed_code: "53741008", snomed_display: "Coronary arteriosclerosis" },
    ConditionSpec { slug: "stroke", snomed_code: "230690007", snomed_display: "Cerebrovascular accident" },
    ConditionSpec { slug: "type2-diabetes", snomed_code: "44054006", snomed_display: "Diabetes mellitus type 2" },
    ConditionSpec { slug: "type1-diabetes", snomed_code: "46635009", snomed_display: "Diabetes mellitus type 1" },
    ConditionSpec { slug: "hypertension", snomed_code: "38341003", snomed_display: "Hypertensive disorder" },
    ConditionSpec { slug: "alzheimers", snomed_code: "26929004", snomed_display: "Alzheimer's disease" },
    ConditionSpec { slug: "parkinsons", snomed_code: "49049000", snomed_display: "Parkinson's disease" },
    ConditionSpec { slug: "huntingtons", snomed_code: "58756001", snomed_display: "Huntington's chorea" },
    ConditionSpec { slug: "epilepsy", snomed_code: "84757009", snomed_display: "Epilepsy" },
    ConditionSpec { slug: "autism", snomed_code: "408856003", snomed_display: "Autistic disorder" },
    ConditionSpec { slug: "intellectual-disability", snomed_code: "110359009", snomed_display: "Intellectual disability" },
    ConditionSpec { slug: "cystic-fibrosis", snomed_code: "190905008", snomed_display: "Cystic fibrosis" },
    ConditionSpec { slug: "sickle-cell-disease", snomed_code: "417357006", snomed_display: "Sickling disorder due to hemoglobin S" },
    ConditionSpec { slug: "brca-carrier", snomed_code: "718220008", snomed_display: "Hereditary breast and ovarian cancer syndrome" },
    ConditionSpec { slug: "other", snomed_code: "", snomed_display: "" },
];

pub fn lookup_condition_by_snomed(code: &str) -> Option<u8> {
    if code.is_empty() {
        return None;
    }
    CONDITIONS[..COND_OTHER as usize]
        .iter()
        .position(|s| s.snomed_code == code)
        .map(|i| i as u8)
}

pub struct GeneSpec {
    pub symbol: &'static str,
    pub hgnc_id: &'static str,
}

pub const GENE_COUNT: usize = 31;

pub const GENES: [GeneSpec; GENE_COUNT] = [
    GeneSpec { symbol: "BRCA1", hgnc_id: "HGNC:1100" },
    GeneSpec { symbol: "BRCA2", hgnc_id: "HGNC:1101" },
    GeneSpec { symbol: "PALB2", hgnc_id: "HGNC:26144" },
    GeneSpec { symbol: "CHEK2", hgnc_id: "HGNC:16627" },
    GeneSpec { symbol: "ATM", hgnc_id: "HGNC:795" },
    GeneSpec { symbol: "TP53", hgnc_id: "HGNC:11998" },
    GeneSpec { symbol: "PTEN", hgnc_id: "HGNC:9588" },
    GeneSpec { symbol: "CDH1", hgnc_id: "HGNC:1748" },
    GeneSpec { symbol: "MLH1", hgnc_id: "HGNC:7127" },
    GeneSpec { symbol: "MSH2", hgnc_id: "HGNC:7325" },
    GeneSpec { symbol: "MSH6", hgnc_id: "HGNC:7329" },
    GeneSpec { symbol: "PMS2", hgnc_id: "HGNC:9122" },
    GeneSpec { symbol: "EPCAM", hgnc_id: "HGNC:11529" },
    GeneSpec { symbol: "APC", hgnc_id: "HGNC:583" },
    GeneSpec { symbol: "MUTYH", hgnc_id: "HGNC:7527" },
    GeneSpec { symbol: "MYBPC3", hgnc_id: "HGNC:7551" },
    GeneSpec { symbol: "MYH7", hgnc_id: "HGNC:7577" },
    GeneSpec { symbol: "TNNT2", hgnc_id: "HGNC:11949" },
    GeneSpec { symbol: "LMNA", hgnc_id: "HGNC:6636" },
    GeneSpec { symbol: "SCN5A", hgnc_id: "HGNC:10593" },
    GeneSpec { symbol: "KCNQ1", hgnc_id: "HGNC:6294" },
    GeneSpec { symbol: "KCNH2", hgnc_id: "HGNC:6251" },
    GeneSpec { symbol: "FBN1", hgnc_id: "HGNC:3603" },
    GeneSpec { symbol: "LDLR", hgnc_id: "HGNC:6547" },
    GeneSpec { symbol: "APOB", hgnc_id: "HGNC:603" },
    GeneSpec { symbol: "PCSK9", hgnc_id: "HGNC:20001" },
    GeneSpec { symbol: "HTT", hgnc_id: "HGNC:4851" },
    GeneSpec { symbol: "CFTR", hgnc_id: "HGNC:1884" },
    GeneSpec { symbol: "HBB", hgnc_id: "HGNC:4827" },
    GeneSpec { symbol: "APOE", hgnc_id: "HGNC:613" },
    GeneSpec { symbol: "STK11", hgnc_id: "HGNC:11389" },
];

pub fn lookup_gene(s: &str) -> Option<u8> {
    GENES.iter().position(|g| g.symbol == s).map(|i| i as u8)
}

pub fn lookup_gene_by_hgnc(hgnc: &str) -> Option<u8> {
    GENES.iter().position(|g| g.hgnc_id == hgnc).map(|i| i as u8)
}

pub struct VariantStatusSpec {
    pub slug: &'static str,
    pub system: &'static str,
    pub code: &'static str,
    pub display: &'static str,
    pub present_code: &'static str,
    pub present_display: &'static str,
}

pub const STATUS_COUNT: usize = 8;

pub const VARIANT_STATUSES: [VariantStatusSpec; STATUS_COUNT] = [
    VariantStatusSpec {
        slug: "pathogenic",
        system: "http://loinc.org",
        code: "LA6668-3",
        display: "Pathogenic",
        present_code: "LA9633-4",
        present_display: "Present",
    },
    VariantStatusSpec {
        slug: "likely-pathogenic",
        system: "http://loinc.org",
        code: "LA26332-9",
        display: "Likely pathogenic",
        present_code: "LA9633-4",
        present_display: "Present",
    },
    VariantStatusSpec {
        slug: "vus",
        system: "http://loinc.org",
        code: "LA26333-7",
        display: "Uncertain significance",
        present_code: "LA9633-4",
        present_display: "Present",
    },
    VariantStatusSpec {
        slug: "obligate-carrier",
        system: "https://lab.smarthealth.cards/CodeSystem/pedigree-variant-status",
        code: "obligate-carrier",
        display: "Obligate carrier",
        present_code: "LA9633-4",
        present_display: "Present",
    },
    VariantStatusSpec {
        slug: "negative-tested",
        system: "https://lab.smarthealth.cards/CodeSystem/pedigree-variant-status",
        code: "negative-tested",
        display: "Tested negative for familial variant",
        present_code: "LA9634-2",
        present_display: "Absent",
    },
    VariantStatusSpec {
        slug: "benign",
        system: "http://loinc.org",
        code: "LA6675-8",
        display: "Benign",
        present_code: "LA9633-4",
        present_display: "Present",
    },
    VariantStatusSpec {
        slug: "likely-benign",
        system: "http://loinc.org",
        code: "LA26334-5",
        display: "Likely benign",
        present_code: "LA9633-4",
        present_display: "Present",
    },
    VariantStatusSpec {
        slug: "carrier",
        system: "https://lab.smarthealth.cards/CodeSystem/pedigree-variant-status",
        code: "carrier",
        display: "Carrier",
        present_code: "LA9633-4",
        present_display: "Present",
    },
];

pub fn lookup_variant_status(s: &str) -> Option<u8> {
    VARIANT_STATUSES
        .iter()
        .position(|v| v.slug == s)
        .map(|i| i as u8)
}

pub fn lookup_variant_status_by_coding(system: &str, code: &str) -> Option<u8> {
    VARIANT_STATUSES
        .iter()
        .position(|v| v.system == system && v.code == code)
        .map(|i| i as u8)
}
