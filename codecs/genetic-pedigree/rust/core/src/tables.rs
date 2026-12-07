//! Embedded clinical terminology tables for `genetic-pedigree`:
//! - 4 administrative sexes (`http://hl7.org/fhir/administrative-gender`)
//! - 3 vital statuses
//! - 3 FamilyMemberHistory statuses (`http://hl7.org/fhir/history-status`, excluding `entered-in-error`)
//! - 23 HL7 v3-RoleCode family relationships (`http://terminology.hl7.org/CodeSystem/v3-RoleCode`)
//! - 28 hereditary & chronic conditions (`http://snomed.info/sct` + `"other"` escape)
//! - 31 ACMG hereditary clinical genetics genes (`http://www.genenames.org/geneId` + escape code 31)
//! - 8 genetic variant clinical statuses (`http://loinc.org` + pedigree status code system)

pub const SEX_NAMES: &[&[u8]] = &[b"female", b"male", b"other", b"unknown"];
pub const SEX_DISPLAYS: &[&[u8]] = &[b"Female", b"Male", b"Other", b"Unknown"];

pub fn lookup_sex(s: &[u8]) -> Option<u8> {
    let mut i = 0usize;
    while i < SEX_NAMES.len() {
        if let Some(&name) = SEX_NAMES.get(i) {
            if name == s {
                return Some(i as u8);
            }
        }
        i += 1;
    }
    None
}

pub const VITAL_LIVING: u8 = 0;
pub const VITAL_DECEASED: u8 = 1;
pub const VITAL_UNKNOWN: u8 = 2;

pub const VITAL_NAMES: &[&[u8]] = &[b"living", b"deceased", b"unknown"];

pub fn lookup_vital(s: &[u8]) -> Option<u8> {
    let mut i = 0usize;
    while i < VITAL_NAMES.len() {
        if let Some(&name) = VITAL_NAMES.get(i) {
            if name == s {
                return Some(i as u8);
            }
        }
        i += 1;
    }
    None
}

// FHIR R4 FamilyMemberHistory.status (`http://hl7.org/fhir/history-status`), excluding `entered-in-error`
pub const FMH_COMPLETED: u8 = 0;
pub const FMH_PARTIAL: u8 = 1;
pub const FMH_HEALTH_UNKNOWN: u8 = 2;

pub const FMH_STATUS_NAMES: &[&[u8]] = &[b"completed", b"partial", b"health-unknown"];

pub fn lookup_fmh_status(s: &[u8]) -> Option<u8> {
    let mut i = 0usize;
    while i < FMH_STATUS_NAMES.len() {
        if let Some(&name) = FMH_STATUS_NAMES.get(i) {
            if name == s {
                return Some(i as u8);
            }
        }
        i += 1;
    }
    None
}

// FHIR R4 Condition.clinicalStatus (`http://terminology.hl7.org/CodeSystem/condition-clinical`)
pub const COND_CLIN_ACTIVE: u8 = 0;
pub const COND_CLIN_COUNT: usize = 6;

pub const COND_CLIN_CODES: [&[u8]; COND_CLIN_COUNT] = [
    b"active",
    b"recurrence",
    b"relapse",
    b"inactive",
    b"remission",
    b"resolved",
];

pub const COND_CLIN_DISPLAYS: [&[u8]; COND_CLIN_COUNT] = [
    b"Active",
    b"Recurrence",
    b"Relapse",
    b"Inactive",
    b"Remission",
    b"Resolved",
];

pub fn lookup_cond_clinical_status(s: &[u8]) -> Option<u8> {
    let mut i = 0usize;
    while i < COND_CLIN_CODES.len() {
        if let Some(&code) = COND_CLIN_CODES.get(i) {
            if code == s {
                return Some(i as u8);
            }
        }
        i += 1;
    }
    None
}

pub struct RelationSpec {
    pub slug: &'static [u8],
    pub role_code: &'static [u8],
    pub role_display: &'static [u8],
    pub default_label: &'static [u8],
}

pub const REL_SELF: u8 = 0;
pub const REL_COUNT: usize = 23;
/// Highest 5-bit sentinel (`2^5 - 1`) for `RelationToProband` `CodeableConcept` escape.
pub const REL_CUSTOM: u8 = 31;

pub const RELATIONS: [RelationSpec; REL_COUNT] = [
    RelationSpec { slug: b"self", role_code: b"ONESELF", role_display: b"self", default_label: b"Proband" },
    RelationSpec { slug: b"mother", role_code: b"MTH", role_display: b"mother", default_label: b"Mother" },
    RelationSpec { slug: b"father", role_code: b"FTH", role_display: b"father", default_label: b"Father" },
    RelationSpec { slug: b"sister", role_code: b"SIS", role_display: b"sister", default_label: b"Sister" },
    RelationSpec { slug: b"brother", role_code: b"BRO", role_display: b"brother", default_label: b"Brother" },
    RelationSpec { slug: b"daughter", role_code: b"DAUC", role_display: b"daughter", default_label: b"Daughter" },
    RelationSpec { slug: b"son", role_code: b"SONC", role_display: b"son", default_label: b"Son" },
    RelationSpec { slug: b"maternal-grandmother", role_code: b"MGRMTH", role_display: b"maternal grandmother", default_label: b"Maternal Grandmother" },
    RelationSpec { slug: b"maternal-grandfather", role_code: b"MGRFTH", role_display: b"maternal grandfather", default_label: b"Maternal Grandfather" },
    RelationSpec { slug: b"paternal-grandmother", role_code: b"PGRMTH", role_display: b"paternal grandmother", default_label: b"Paternal Grandmother" },
    RelationSpec { slug: b"paternal-grandfather", role_code: b"PGRFTH", role_display: b"paternal grandfather", default_label: b"Paternal Grandfather" },
    RelationSpec { slug: b"maternal-aunt", role_code: b"MAUNT", role_display: b"maternal aunt", default_label: b"Maternal Aunt" },
    RelationSpec { slug: b"maternal-uncle", role_code: b"MUNCLE", role_display: b"maternal uncle", default_label: b"Maternal Uncle" },
    RelationSpec { slug: b"paternal-aunt", role_code: b"PAUNT", role_display: b"paternal aunt", default_label: b"Paternal Aunt" },
    RelationSpec { slug: b"paternal-uncle", role_code: b"PUNCLE", role_display: b"paternal uncle", default_label: b"Paternal Uncle" },
    RelationSpec { slug: b"maternal-cousin", role_code: b"MCOUSN", role_display: b"maternal cousin", default_label: b"Maternal Cousin" },
    RelationSpec { slug: b"paternal-cousin", role_code: b"PCOUSN", role_display: b"paternal cousin", default_label: b"Paternal Cousin" },
    RelationSpec { slug: b"niece", role_code: b"NIECE", role_display: b"niece", default_label: b"Niece" },
    RelationSpec { slug: b"nephew", role_code: b"NEPHEW", role_display: b"nephew", default_label: b"Nephew" },
    RelationSpec { slug: b"half-sister", role_code: b"HSIS", role_display: b"half-sister", default_label: b"Half-Sister" },
    RelationSpec { slug: b"half-brother", role_code: b"HBRO", role_display: b"half-brother", default_label: b"Half-Brother" },
    RelationSpec { slug: b"partner", role_code: b"SIGOTHR", role_display: b"significant other", default_label: b"Partner" },
    RelationSpec { slug: b"other", role_code: b"FAMMEMB", role_display: b"family member", default_label: b"Family Member" },
];

pub fn lookup_relation(s: &[u8]) -> Option<u8> {
    let mut i = 0usize;
    while i < RELATIONS.len() {
        if let Some(spec) = RELATIONS.get(i) {
            if spec.slug == s {
                return Some(i as u8);
            }
        }
        i += 1;
    }
    None
}

pub fn lookup_relation_by_role_code(code: &[u8]) -> Option<u8> {
    let mut i = 0usize;
    while i < RELATIONS.len() {
        if let Some(spec) = RELATIONS.get(i) {
            if spec.role_code == code {
                return Some(i as u8);
            }
        }
        i += 1;
    }
    None
}

pub struct ConditionSpec {
    pub slug: &'static [u8],
    pub snomed_code: &'static [u8],
    pub snomed_display: &'static [u8],
}

pub const COND_OTHER: u8 = 27;
pub const COND_COUNT: usize = 28;
/// Highest 5-bit sentinel (`2^5 - 1`) for `HereditaryCondition` `CodeableConcept` escape.
pub const COND_CUSTOM: u8 = 31;

pub const CONDITIONS: [ConditionSpec; COND_COUNT] = [
    ConditionSpec { slug: b"breast-cancer", snomed_code: b"254837009", snomed_display: b"Malignant neoplasm of breast" },
    ConditionSpec { slug: b"ovarian-cancer", snomed_code: b"363443007", snomed_display: b"Malignant tumor of ovary" },
    ConditionSpec { slug: b"colorectal-cancer", snomed_code: b"363406005", snomed_display: b"Malignant tumor of colon" },
    ConditionSpec { slug: b"prostate-cancer", snomed_code: b"399068003", snomed_display: b"Malignant tumor of prostate" },
    ConditionSpec { slug: b"pancreatic-cancer", snomed_code: b"363418001", snomed_display: b"Malignant tumor of pancreas" },
    ConditionSpec { slug: b"melanoma", snomed_code: b"372244006", snomed_display: b"Malignant melanoma" },
    ConditionSpec { slug: b"endometrial-cancer", snomed_code: b"254878006", snomed_display: b"Endometrial carcinoma" },
    ConditionSpec { slug: b"lynch-syndrome", snomed_code: b"315058005", snomed_display: b"Hereditary nonpolyposis colon cancer" },
    ConditionSpec { slug: b"hypertrophic-cardiomyopathy", snomed_code: b"233873004", snomed_display: b"Hypertrophic cardiomyopathy" },
    ConditionSpec { slug: b"dilated-cardiomyopathy", snomed_code: b"195021004", snomed_display: b"Primary dilated cardiomyopathy" },
    ConditionSpec { slug: b"long-qt-syndrome", snomed_code: b"9651007", snomed_display: b"Long QT syndrome" },
    ConditionSpec { slug: b"marfan-syndrome", snomed_code: b"19346006", snomed_display: b"Marfan syndrome" },
    ConditionSpec { slug: b"familial-hypercholesterolemia", snomed_code: b"398036000", snomed_display: b"Familial hypercholesterolemia" },
    ConditionSpec { slug: b"coronary-artery-disease", snomed_code: b"53741008", snomed_display: b"Coronary arteriosclerosis" },
    ConditionSpec { slug: b"stroke", snomed_code: b"230690007", snomed_display: b"Cerebrovascular accident" },
    ConditionSpec { slug: b"type2-diabetes", snomed_code: b"44054006", snomed_display: b"Diabetes mellitus type 2" },
    ConditionSpec { slug: b"type1-diabetes", snomed_code: b"46635009", snomed_display: b"Diabetes mellitus type 1" },
    ConditionSpec { slug: b"hypertension", snomed_code: b"38341003", snomed_display: b"Hypertensive disorder" },
    ConditionSpec { slug: b"alzheimers", snomed_code: b"26929004", snomed_display: b"Alzheimer's disease" },
    ConditionSpec { slug: b"parkinsons", snomed_code: b"49049000", snomed_display: b"Parkinson's disease" },
    ConditionSpec { slug: b"huntingtons", snomed_code: b"58756001", snomed_display: b"Huntington's chorea" },
    ConditionSpec { slug: b"epilepsy", snomed_code: b"84757009", snomed_display: b"Epilepsy" },
    ConditionSpec { slug: b"autism", snomed_code: b"408856003", snomed_display: b"Autistic disorder" },
    ConditionSpec { slug: b"intellectual-disability", snomed_code: b"110359009", snomed_display: b"Intellectual disability" },
    ConditionSpec { slug: b"cystic-fibrosis", snomed_code: b"190905008", snomed_display: b"Cystic fibrosis" },
    ConditionSpec { slug: b"sickle-cell-disease", snomed_code: b"417357006", snomed_display: b"Sickling disorder due to hemoglobin S" },
    ConditionSpec { slug: b"brca-carrier", snomed_code: b"718220008", snomed_display: b"Hereditary breast and ovarian cancer syndrome" },
    ConditionSpec { slug: b"other", snomed_code: b"", snomed_display: b"" },
];

pub fn lookup_condition(s: &[u8]) -> Option<u8> {
    let mut i = 0usize;
    while i < CONDITIONS.len() {
        if let Some(spec) = CONDITIONS.get(i) {
            if spec.slug == s {
                return Some(i as u8);
            }
        }
        i += 1;
    }
    None
}

pub fn lookup_condition_by_snomed(code: &[u8]) -> Option<u8> {
    if code.is_empty() {
        return None;
    }
    let mut i = 0usize;
    while i < COND_OTHER as usize {
        if let Some(spec) = CONDITIONS.get(i) {
            if spec.snomed_code == code {
                return Some(i as u8);
            }
        }
        i += 1;
    }
    None
}

pub struct GeneSpec {
    pub symbol: &'static [u8],
    pub hgnc_id: &'static [u8],
}

pub const GENE_ESCAPE: u8 = 31;
pub const GENE_COUNT: usize = 31;

pub const GENES: [GeneSpec; GENE_COUNT] = [
    GeneSpec { symbol: b"BRCA1", hgnc_id: b"HGNC:1100" },
    GeneSpec { symbol: b"BRCA2", hgnc_id: b"HGNC:1101" },
    GeneSpec { symbol: b"PALB2", hgnc_id: b"HGNC:26144" },
    GeneSpec { symbol: b"CHEK2", hgnc_id: b"HGNC:16627" },
    GeneSpec { symbol: b"ATM", hgnc_id: b"HGNC:795" },
    GeneSpec { symbol: b"TP53", hgnc_id: b"HGNC:11998" },
    GeneSpec { symbol: b"PTEN", hgnc_id: b"HGNC:9588" },
    GeneSpec { symbol: b"CDH1", hgnc_id: b"HGNC:1748" },
    GeneSpec { symbol: b"MLH1", hgnc_id: b"HGNC:7127" },
    GeneSpec { symbol: b"MSH2", hgnc_id: b"HGNC:7325" },
    GeneSpec { symbol: b"MSH6", hgnc_id: b"HGNC:7329" },
    GeneSpec { symbol: b"PMS2", hgnc_id: b"HGNC:9122" },
    GeneSpec { symbol: b"EPCAM", hgnc_id: b"HGNC:11529" },
    GeneSpec { symbol: b"APC", hgnc_id: b"HGNC:583" },
    GeneSpec { symbol: b"MUTYH", hgnc_id: b"HGNC:7527" },
    GeneSpec { symbol: b"MYBPC3", hgnc_id: b"HGNC:7551" },
    GeneSpec { symbol: b"MYH7", hgnc_id: b"HGNC:7577" },
    GeneSpec { symbol: b"TNNT2", hgnc_id: b"HGNC:11949" },
    GeneSpec { symbol: b"LMNA", hgnc_id: b"HGNC:6636" },
    GeneSpec { symbol: b"SCN5A", hgnc_id: b"HGNC:10593" },
    GeneSpec { symbol: b"KCNQ1", hgnc_id: b"HGNC:6294" },
    GeneSpec { symbol: b"KCNH2", hgnc_id: b"HGNC:6251" },
    GeneSpec { symbol: b"FBN1", hgnc_id: b"HGNC:3603" },
    GeneSpec { symbol: b"LDLR", hgnc_id: b"HGNC:6547" },
    GeneSpec { symbol: b"APOB", hgnc_id: b"HGNC:603" },
    GeneSpec { symbol: b"PCSK9", hgnc_id: b"HGNC:20001" },
    GeneSpec { symbol: b"HTT", hgnc_id: b"HGNC:4851" },
    GeneSpec { symbol: b"CFTR", hgnc_id: b"HGNC:1884" },
    GeneSpec { symbol: b"HBB", hgnc_id: b"HGNC:4827" },
    GeneSpec { symbol: b"APOE", hgnc_id: b"HGNC:613" },
    GeneSpec { symbol: b"STK11", hgnc_id: b"HGNC:11389" },
];

pub fn lookup_gene(s: &[u8]) -> Option<u8> {
    let mut i = 0usize;
    while i < GENES.len() {
        if let Some(spec) = GENES.get(i) {
            if spec.symbol == s {
                return Some(i as u8);
            }
        }
        i += 1;
    }
    None
}

pub fn lookup_gene_by_hgnc(hgnc: &[u8]) -> Option<u8> {
    let mut i = 0usize;
    while i < GENES.len() {
        if let Some(spec) = GENES.get(i) {
            if spec.hgnc_id == hgnc {
                return Some(i as u8);
            }
        }
        i += 1;
    }
    None
}

pub struct VariantStatusSpec {
    pub slug: &'static [u8],
    pub system: &'static [u8],
    pub code: &'static [u8],
    pub display: &'static [u8],
    pub present_code: &'static [u8],
    pub present_display: &'static [u8],
}

pub const STATUS_COUNT: usize = 8;
/// Highest 4-bit sentinel (`2^4 - 1`) for `VariantStatus` `CodeableConcept` escape.
pub const STATUS_CUSTOM: u8 = 15;

pub const VARIANT_STATUSES: [VariantStatusSpec; STATUS_COUNT] = [
    VariantStatusSpec {
        slug: b"pathogenic",
        system: b"http://loinc.org",
        code: b"LA6668-3",
        display: b"Pathogenic",
        present_code: b"LA9633-4",
        present_display: b"Present",
    },
    VariantStatusSpec {
        slug: b"likely-pathogenic",
        system: b"http://loinc.org",
        code: b"LA26332-9",
        display: b"Likely pathogenic",
        present_code: b"LA9633-4",
        present_display: b"Present",
    },
    VariantStatusSpec {
        slug: b"vus",
        system: b"http://loinc.org",
        code: b"LA26333-7",
        display: b"Uncertain significance",
        present_code: b"LA9633-4",
        present_display: b"Present",
    },
    VariantStatusSpec {
        slug: b"obligate-carrier",
        system: b"https://lab.smarthealth.cards/CodeSystem/pedigree-variant-status",
        code: b"obligate-carrier",
        display: b"Obligate carrier",
        present_code: b"LA9633-4",
        present_display: b"Present",
    },
    VariantStatusSpec {
        slug: b"negative-tested",
        system: b"https://lab.smarthealth.cards/CodeSystem/pedigree-variant-status",
        code: b"negative-tested",
        display: b"Tested negative for familial variant",
        present_code: b"LA9634-2",
        present_display: b"Absent",
    },
    VariantStatusSpec {
        slug: b"benign",
        system: b"http://loinc.org",
        code: b"LA6675-8",
        display: b"Benign",
        present_code: b"LA9633-4",
        present_display: b"Present",
    },
    VariantStatusSpec {
        slug: b"likely-benign",
        system: b"http://loinc.org",
        code: b"LA26334-5",
        display: b"Likely benign",
        present_code: b"LA9633-4",
        present_display: b"Present",
    },
    VariantStatusSpec {
        slug: b"carrier",
        system: b"https://lab.smarthealth.cards/CodeSystem/pedigree-variant-status",
        code: b"carrier",
        display: b"Carrier",
        present_code: b"LA9633-4",
        present_display: b"Present",
    },
];

pub fn lookup_variant_status(s: &[u8]) -> Option<u8> {
    let mut i = 0usize;
    while i < VARIANT_STATUSES.len() {
        if let Some(spec) = VARIANT_STATUSES.get(i) {
            if spec.slug == s {
                return Some(i as u8);
            }
        }
        i += 1;
    }
    None
}

pub fn lookup_variant_status_by_coding(system: &[u8], code: &[u8]) -> Option<u8> {
    let mut i = 0usize;
    while i < VARIANT_STATUSES.len() {
        if let Some(spec) = VARIANT_STATUSES.get(i) {
            if spec.system == system && spec.code == code {
                return Some(i as u8);
            }
        }
        i += 1;
    }
    None
}
