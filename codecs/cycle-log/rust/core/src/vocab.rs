//! Built-in vocabularies, systems, and canonical concept ordering for cycle-log-v2.

use crate::util::*;

pub const CS_V2: &str = "https://lab.smarthealth.cards/CodeSystem/cycle-log";
pub const SYS_SCT: &str = "http://snomed.info/sct";
pub const SYS_LOINC: &str = "http://loinc.org";
pub const SYS_RXNORM: &str = "http://www.nlm.nih.gov/research/umls/rxnorm";
pub const SYS_UCUM: &str = "http://unitsofmeasure.org";
pub const SYS_ATC: &str = "http://www.whocc.no/atc";
pub const SYS_ICD10: &str = "http://hl7.org/fhir/sid/icd-10-cm";
pub const SYS_NDC: &str = "http://hl7.org/fhir/sid/ndc";
pub const SYS_OBS_CAT: &str = "http://terminology.hl7.org/CodeSystem/observation-category";
pub const SYS_COND_CLIN: &str = "http://terminology.hl7.org/CodeSystem/condition-clinical";
pub const SYS_OBS_VAL: &str = "http://terminology.hl7.org/CodeSystem/v3-ObservationValue";

pub const WELL_KNOWN_SYSTEMS: [&str; 8] = [
    SYS_SCT, SYS_LOINC, SYS_RXNORM, SYS_UCUM, CS_V2, SYS_ATC, SYS_ICD10, SYS_NDC,
];

pub fn well_known_idx(sys: &[u8]) -> Option<usize> {
    for (i, s) in WELL_KNOWN_SYSTEMS.iter().enumerate() {
        if s.as_bytes() == sys { return Some(i); }
    }
    None
}

pub const BLEEDING_NAMES: [&str; 7] = ["no-bleeding", "flow-none", "bleeding", "spotting", "light", "moderate", "heavy"];
pub const MUCUS_NAMES: [&str; 5] = ["dry", "sticky", "creamy", "watery", "egg-white"];
pub const OV_NAMES: [&str; 4] = ["negative", "lh-surge", "estrogen-surge", "indeterminate"];
pub const TEST_NAMES: [&str; 3] = ["negative", "positive", "indeterminate"];
pub const SEX_NAMES: [&str; 4] = ["none", "protected", "unprotected", "unspecified"];
pub const MOOD_NAMES: [&str; 7] = ["very-unpleasant", "unpleasant", "slightly-unpleasant", "neutral", "slightly-pleasant", "pleasant", "very-pleasant"];
pub const ENERGY_NAMES: [&str; 4] = ["exhausted", "low", "high", "energized"];
pub const PILL_NAMES: [&str; 2] = ["taken", "missed"];
pub const EXCLUDE_REASON_NAMES: [&str; 8] = ["fever", "alcohol", "poor-sleep", "late-wake", "travel", "stress", "medication", "other"];
pub const INTERVAL_NAMES: [&str; 15] = [
    "none", "combined-pill", "progestin-pill", "patch", "ring", "injection", "implant",
    "hormonal-iud", "copper-iud", "iud-unspecified", "condom", "fertility-awareness", "lactational-amenorrhea",
    "pregnant", "breastfeeding",
];
pub const PROCEDURE_NAMES: [&str; 13] = [
    "iud-insertion", "iud-removal", "implant-insertion", "implant-removal", "emergency-contraception",
    "hysterectomy", "endometrial-ablation", "oophorectomy", "bilateral-oophorectomy", "myomectomy",
    "d-and-c", "polypectomy", "uterine-artery-embolization",
];
pub const SYMPTOM_NAMES: [&str; 35] = [
    "menstrual-cramp", "backache", "headache", "migraine", "stomach-ache", "nausea", "breast-tenderness", "ovulation-pain", "fatigue", "bloating",
    "depressed-mood", "irritable", "stress", "dyspareunia", "acne", "pelvic-pain", "low-back-pain", "breast-pain", "mood-swings", "anxiety",
    "diarrhea", "constipation", "dizziness", "food-craving", "vaginal-clots", "hot-flash", "night-sweats", "insomnia", "vaginal-dryness", "palpitations",
    "urinary-incontinence", "memory-lapses", "hair-loss", "increased-libido", "reduced-libido",
];
pub const MED_NAMES: [&str; 7] = [
    "ibuprofen", "naproxen", "acetaminophen", "mefenamic-acid", "tranexamic-acid", "iron", "folic-acid",
];
pub const COND_NAMES: [&str; 15] = [
    "pcos", "uterine-fibroids", "adenomyosis", "endometrial-polyp", "endometriosis",
    "von-willebrand-disorder", "coagulation-disorder", "iron-deficiency-anemia",
    "hypothyroidism", "hyperthyroidism", "hyperprolactinemia", "premature-ovarian-insufficiency",
    "hypothalamic-amenorrhea", "perimenopause", "postmenopause",
];
pub const COND_STATUS_NAMES: [&str; 6] = [
    "active", "recurrence", "relapse", "inactive", "remission", "resolved",
];
pub const COND_STATUS_DISPLAYS: [&str; 6] = [
    "Active", "Recurrence", "Relapse", "Inactive", "Remission", "Resolved",
];
pub const QUESTION_NAMES: [&str; 7] = [
    "usual-cycle-length", "periods-per-year", "missed-periods-3-months", "period-in-last-year",
    "periods-stopped", "age-periods-stopped", "age-at-menarche",
];

pub const OBS_CODES: [(&str, &str, Option<&str>); 20] = [
    (CS_V2, "menstrual-bleeding", Some("Menstrual bleeding")),
    (CS_V2, "menstrual-flow", Some("Patient-reported menstrual flow category")),
    (SYS_LOINC, "72514-3", Some("Pain severity - 0-10 verbal numeric rating [Score] - Reported")),
    (CS_V2, "symptom", Some("Symptom")),
    (CS_V2, "basal-body-temperature", Some("Basal body temperature")),
    (CS_V2, "cervical-mucus", Some("Cervical mucus quality (self-observed)")),
    (CS_V2, "ovulation-test", Some("Home urine ovulation test result")),
    (CS_V2, "pdg-test", Some("Home urine progesterone metabolite (PdG) test result")),
    (SYS_LOINC, "2106-3", Some("Choriogonadotropin [Presence] in Urine")),
    (SYS_SCT, "364316005", Some("Sexual intercourse observable")),
    (CS_V2, "mood-valence", Some("Self-rated mood valence (7-point)")),
    (CS_V2, "energy-level", Some("Self-rated energy level (4-point)")),
    (SYS_LOINC, "93832-4", Some("Sleep duration")),
    (CS_V2, "contraceptive-pill-taken", Some("Contraceptive pill taken (self-reported)")),
    (CS_V2, "menstrual-fluid-volume", Some("Menstrual fluid volume collected (measured)")),
    (CS_V2, "skin-temperature-deviation", Some("Nightly skin temperature deviation from personal baseline (wearable)")),
    (CS_V2, "nightly-skin-temperature", Some("Nightly skin temperature (wearable, absolute)")),
    (SYS_LOINC, "8659-5", Some("Birth control method - Reported")),
    (SYS_LOINC, "82810-3", Some("Pregnancy status")),
    (SYS_LOINC, "63895-7", Some("Breastfeeding status")),
];

pub const FLOW_CODES: [&str; 5] = ["flow-none", "flow-spotting", "flow-light", "flow-moderate", "flow-heavy"];
pub const MUCUS_CODES: [&str; 5] = ["mucus-dry", "mucus-sticky", "mucus-creamy", "mucus-watery", "mucus-egg-white"];
pub const MOOD_CODES: [&str; 7] = ["valence-very-unpleasant", "valence-unpleasant", "valence-slightly-unpleasant", "valence-neutral", "valence-slightly-pleasant", "valence-pleasant", "valence-very-pleasant"];
pub const ENERGY_CODES: [&str; 4] = ["energy-exhausted", "energy-low", "energy-high", "energy-energized"];
pub const EXCLUDE_REASON_CODES: [(&str, &str); 8] = [
    (CS_V2, "exclude-fever"),
    (CS_V2, "exclude-alcohol"),
    (CS_V2, "exclude-poor-sleep"),
    (CS_V2, "exclude-late-wake"),
    (CS_V2, "exclude-travel"),
    (CS_V2, "exclude-stress"),
    (CS_V2, "exclude-medication"),
    (CS_V2, "exclude-other"),
];

pub const BUILTIN_SYMPTOMS: [(&str, &str); 35] = [
    (SYS_SCT, "431416001"), (SYS_SCT, "161891005"), (SYS_SCT, "25064002"), (SYS_SCT, "37796009"),
    (SYS_SCT, "271681002"), (SYS_SCT, "422587007"), (SYS_SCT, "55222007"), (SYS_SCT, "43548008"),
    (SYS_SCT, "84229001"), (SYS_SCT, "116289008"), (SYS_SCT, "366979004"), (SYS_SCT, "55929007"),
    (SYS_SCT, "73595000"), (SYS_SCT, "71315007"), (SYS_SCT, "11381005"), (SYS_SCT, "30473006"),
    (SYS_SCT, "279039007"), (SYS_SCT, "53430007"), (SYS_SCT, "18963009"), (SYS_SCT, "48694002"),
    (SYS_SCT, "62315008"), (SYS_SCT, "14760008"), (SYS_SCT, "404640003"), (SYS_SCT, "248132003"),
    (SYS_SCT, "289532003"), (CS_V2, "hot-flash"), (SYS_SCT, "42984000"), (SYS_SCT, "193462001"),
    (SYS_SCT, "31908003"), (SYS_SCT, "80313002"), (SYS_SCT, "165232002"), (SYS_SCT, "225038006"),
    (SYS_SCT, "56317004"), (SYS_SCT, "58436003"), (SYS_SCT, "8357008"),
];

pub const BUILTIN_MEDS: [&str; 7] = ["38268001", "11847009", "90332006", "34364009", "109006003", "30729008", "6247001"];

pub const BUILTIN_CONDS: [&str; 15] = [
    "237055002", "95315005", "784314006", "1237359009", "129103003", "128105004", "64779008", "87522002",
    "40930008", "34486009", "237662005", "237788002", "237120002", "161541000119104", "76498008",
];

pub const INTERVAL_PAIRS: [(&str, &str); 15] = [
    ("8659-5", "LA137-2"), ("8659-5", "LA27908-5"), ("8659-5", "LA27909-3"), ("8659-5", "LA16581-3"),
    ("8659-5", "LA27911-9"), ("8659-5", "LA27907-7"), ("8659-5", "LA27901-0"), ("8659-5", "LA27902-8"),
    ("8659-5", "LA27903-6"), ("8659-5", "LA27904-4"), ("8659-5", "LA27912-7"), ("8659-5", "LA27918-4"),
    ("8659-5", "LA27919-2"), ("82810-3", "LA15173-0"), ("63895-7", "LA29252-6"),
];

pub const PROCEDURE_CODES: [&str; 13] = [
    "65200003", "1263416007", "169553002", "301807007", "1372819003", "236886002", "265060005",
    "83152002", "76876009", "42010004", "11401008", "236884004", "312138002",
];

pub const QUESTION_LOINC: [&str; 7] = ["64700-8", "92656-8", "65930-0", "63889-0", "64701-6", "64702-4", "63888-2"];
pub const Q0_ANS: [(&str, &str); 8] = [
    ("<21", "LA14649-0"), ("21-25", "LA14650-8"), ("26-32", "LA14651-6"), ("33-35", "LA14652-4"),
    ("36-90", "LA14653-2"), (">90", "LA14654-0"), ("too-variable", "LA14655-7"), ("dont-know", "LA12688-0"),
];
pub const Q3_ANS: [(&str, &str); 2] = [("yes", "LA33-6"), ("no", "LA32-8")];
pub const Q4_ANS: [(&str, &str); 4] = [
    ("yes-no-periods", "LA14656-5"), ("yes-hormones", "LA14657-3"), ("no", "LA32-8"), ("not-sure", "LA12693-0"),
];

pub fn q_answers(q: usize) -> &'static [(&'static str, &'static str)] {
    match q {
        0 => &Q0_ANS,
        3 => &Q3_ANS,
        4 => &Q4_ANS,
        _ => &[],
    }
}
pub fn q_range(q: usize) -> Option<(i64, i64, &'static str)> {
    match q {
        1 => Some((0, 100, "/a")),
        2 => Some((0, 3, "{#}/(3.mo)")),
        5 => Some((0, 100, "a")),
        6 => Some((0, 100, "a")),
        _ => None,
    }
}

pub const R4_VITAL_LOINC: [&str; 80] = [
    "85353-1", "9279-1", "76170-0", "76172-6", "76171-8", "19840-8", "33438-3", "76270-8", "11291-2",
    "60978-4", "73795-7", "73799-9", "76476-1", "76477-9", "8867-4", "8889-8", "8890-6", "8891-4",
    "8892-2", "8893-0", "40443-4", "55425-3", "68999-2", "11328-2", "69000-8", "8886-4",
    "2708-6", "19224-5", "20564-1", "2709-4", "2710-2", "2713-6", "51733-4", "59408-5", "59417-6", "89276-0", "97549-0",
    "8310-5", "60834-9", "60835-6", "60836-4", "60838-0", "60955-2", "61009-7", "75539-7", "75987-8",
    "76010-8", "76011-6", "76278-1", "8309-7", "8328-7", "8329-5", "8330-3", "8331-1", "8332-9",
    "8333-7", "8334-5", "91371-5", "98657-0", "98663-8",
    "8302-2", "3137-7", "3138-5", "8306-3", "8308-9", "9843-4", "8287-5", "29463-7", "3141-9",
    "3142-7", "75292-3", "79348-9", "8350-1", "8351-9", "39156-5", "89270-3", "85354-9", "35094-2",
    "8459-0", "76534-7",
];
pub const R4_VITAL_LOINC_EXTRA: [&str; 4] = ["55284-4", "8480-6", "8462-4", "8478-0"];

pub fn is_r4_vital_sign(sys: &[u8], code: &[u8]) -> bool {
    if sys != SYS_LOINC.as_bytes() { return false; }
    for c in R4_VITAL_LOINC.iter().chain(R4_VITAL_LOINC_EXTRA.iter()) {
        if c.as_bytes() == code { return true; }
    }
    false
}

pub const UCUM_VITALS_COMMON: [&str; 12] = [
    "%", "cm", "[in_i]", "kg", "g", "[lb_av]", "Cel", "[degF]", "mm[Hg]", "/min", "kg/m2", "m2",
];

pub fn is_reserved_series_code(sys: &[u8], code: &[u8]) -> bool {
    for &(os, oc, _) in OBS_CODES.iter() {
        if sys == os.as_bytes() && code == oc.as_bytes() {
            return true;
        }
    }
    if sys == SYS_LOINC.as_bytes() && QUESTION_LOINC.iter().any(|&q| q.as_bytes() == code) {
        return true;
    }
    false
}

pub fn is_interval_reserved_code(sys: &[u8], code: &[u8]) -> bool {
    if is_r4_vital_sign(sys, code) {
        return true;
    }
    if sys == SYS_LOINC.as_bytes() && (code == b"8659-5" || code == b"82810-3" || code == b"63895-7") {
        return false;
    }
    is_reserved_series_code(sys, code)
}

pub fn vital_profile_units(sys: &[u8], code: &[u8]) -> Option<&'static [&'static str]> {
    if sys != SYS_LOINC.as_bytes() { return None; }
    match code {
        b"8310-5" => Some(&["Cel", "[degF]"]),
        b"8867-4" | b"9279-1" => Some(&["/min"]),
        b"2708-6" => Some(&["%"]),
        b"8302-2" | b"9843-4" => Some(&["cm", "[in_i]"]),
        b"29463-7" => Some(&["kg", "g", "[lb_av]"]),
        b"39156-5" => Some(&["kg/m2"]),
        _ => None,
    }
}

pub fn is_bp_panel(sys: &[u8], code: &[u8]) -> bool {
    sys == SYS_LOINC.as_bytes() && code == b"85354-9"
}

pub fn is_bp_component(sys: &[u8], code: &[u8]) -> bool {
    sys == SYS_LOINC.as_bytes() && (code == b"8480-6" || code == b"8462-4")
}

pub fn level_pair(series: usize, idx: usize) -> (&'static str, &'static str) {
    match series {
        0 => (CS_V2, at(&MUCUS_CODES, idx)),
        1 => match idx {
            0 => (SYS_SCT, "260385009"),
            1 => (SYS_SCT, "10828004"),
            2 => (CS_V2, "estrogen-surge"),
            _ => (SYS_SCT, "82334004"),
        },
        2 | 3 => match idx {
            0 => (SYS_SCT, "260385009"),
            1 => (SYS_SCT, "10828004"),
            _ => (SYS_SCT, "82334004"),
        },
        4 => match idx {
            0 => (CS_V2, "no-sexual-intercourse"),
            1 => (SYS_SCT, "63537005"),
            2 => (SYS_SCT, "2314005"),
            _ => (SYS_SCT, "70256003"),
        },
        5 => (CS_V2, at(&MOOD_CODES, idx)),
        _ => (CS_V2, at(&ENERGY_CODES, idx)),
    }
}

pub fn level_count(series: usize) -> usize {
    match series {
        0 => 5,
        1 => 4,
        2 | 3 => 3,
        4 => 4,
        5 => 7,
        _ => 4,
    }
}

pub fn level_name(series: usize, idx: usize) -> &'static str {
    match series {
        0 => at(&MUCUS_NAMES, idx),
        1 => at(&OV_NAMES, idx),
        2 | 3 => at(&TEST_NAMES, idx),
        4 => at(&SEX_NAMES, idx),
        5 => at(&MOOD_NAMES, idx),
        _ => at(&ENERGY_NAMES, idx),
    }
}

pub fn find_str(list: &[&str], s: &[u8]) -> Option<usize> {
    for (i, &x) in list.iter().enumerate() {
        if x.as_bytes() == s { return Some(i); }
    }
    None
}

/// Official verified HL7 FHIR R4 display for `Condition.clinicalStatus` (`condition-clinical`).
pub fn cond_status_display(code: &[u8]) -> Option<&'static str> {
    find_str(&COND_STATUS_NAMES, code).map(|idx| at(&COND_STATUS_DISPLAYS, idx))
}

/// Official verified `Coding.display` string for every built-in concept in `cycle-log`
/// (all <= 128 chars per `shc2-cycle-log-coding`, hydrated at 0 extra wire bytes).
pub fn builtin_display(sys: &[u8], code: &[u8]) -> Option<&'static str> {
    if sys == CS_V2.as_bytes() {
        return match code {
            b"basal-body-temperature" => Some("Basal body temperature"),
            b"cervical-mucus" => Some("Cervical mucus quality (self-observed)"),
            b"contraceptive-pill-taken" => Some("Contraceptive pill taken (self-reported)"),
            b"energy-energized" => Some("Energized"),
            b"energy-exhausted" => Some("Exhausted"),
            b"energy-high" => Some("High energy"),
            b"energy-level" => Some("Self-rated energy level (4-point)"),
            b"energy-low" => Some("Low energy"),
            b"estrogen-surge" => Some("Estrogen rise detected, no LH surge"),
            b"exclude-alcohol" => Some("Alcohol"),
            b"exclude-fever" => Some("Fever or illness"),
            b"exclude-late-wake" => Some("Unusual wake time"),
            b"exclude-medication" => Some("Medication effect"),
            b"exclude-other" => Some("Other disturbance"),
            b"exclude-poor-sleep" => Some("Poor or disrupted sleep"),
            b"exclude-stress" => Some("Stress"),
            b"exclude-travel" => Some("Travel or time-zone shift"),
            b"flow-heavy" => Some("Heavy flow"),
            b"flow-light" => Some("Light flow"),
            b"flow-moderate" => Some("Moderate flow"),
            b"flow-none" => Some("No flow"),
            b"flow-spotting" => Some("Spotting"),
            b"hot-flash" => Some("Hot flash"),
            b"menstrual-bleeding" => Some("Menstrual bleeding"),
            b"menstrual-flow" => Some("Patient-reported menstrual flow category"),
            b"menstrual-fluid-volume" => Some("Menstrual fluid volume collected (measured)"),
            b"mood-valence" => Some("Self-rated mood valence (7-point)"),
            b"mucus-creamy" => Some("Creamy"),
            b"mucus-dry" => Some("Dry"),
            b"mucus-egg-white" => Some("Egg white"),
            b"mucus-sticky" => Some("Sticky"),
            b"mucus-watery" => Some("Watery"),
            b"nightly-skin-temperature" => Some("Nightly skin temperature (wearable, absolute)"),
            b"no-sexual-intercourse" => Some("No sexual intercourse (explicitly recorded)"),
            b"ovulation-test" => Some("Home urine ovulation test result"),
            b"pdg-test" => Some("Home urine progesterone metabolite (PdG) test result"),
            b"reading-excluded" => Some("Reading excluded from baseline/shift"),
            b"reading-exclusion-reason" => Some("Reason reading was excluded"),
            b"skin-temperature-deviation" => Some("Nightly skin temperature deviation from personal baseline (wearable)"),
            b"symptom" => Some("Symptom"),
            b"valence-neutral" => Some("Neutral"),
            b"valence-pleasant" => Some("Pleasant"),
            b"valence-slightly-pleasant" => Some("Slightly pleasant"),
            b"valence-slightly-unpleasant" => Some("Slightly unpleasant"),
            b"valence-unpleasant" => Some("Unpleasant"),
            b"valence-very-pleasant" => Some("Very pleasant"),
            b"valence-very-unpleasant" => Some("Very unpleasant"),
            _ => None,
        };
    }
    if sys == SYS_LOINC.as_bytes() {
        return match code {
            b"2106-3" => Some("Choriogonadotropin [Presence] in Urine"),
            b"63888-2" => Some("Age at first menstrual period"),
            b"63889-0" => Some("Have you had a menstrual period within the last year [PhenX]"),
            b"63895-7" => Some("Breastfeeding status"),
            b"64700-8" => Some("Menstrual cycle typical days PhenX"),
            b"64701-6" => Some("Have your menstrual periods stopped permanently [PhenX]"),
            b"64702-4" => Some("How old were you when your periods stopped [PhenX]"),
            b"65930-0" => Some("Over the past 3 months, how many menstrual periods have you missed [EDDS]"),
            b"72514-3" => Some("Pain severity - 0-10 verbal numeric rating [Score] - Reported"),
            b"82810-3" => Some("Pregnancy status"),
            b"8659-5" => Some("Birth control method - Reported"),
            b"92656-8" => Some("Number of menstrual periods per year"),
            b"93832-4" => Some("Sleep duration"),
            b"LA12688-0" => Some("Don't know"),
            b"LA12693-0" => Some("Not sure"),
            b"LA137-2" => Some("None"),
            b"LA14649-0" => Some("Less than 21 days"),
            b"LA14650-8" => Some("21-25 days"),
            b"LA14651-6" => Some("26-32 days"),
            b"LA14652-4" => Some("33-35 days"),
            b"LA14653-2" => Some("36-90 days"),
            b"LA14654-0" => Some("More than 90 days"),
            b"LA14655-7" => Some("Too variable to say"),
            b"LA14656-5" => Some("Yes, no menstrual periods"),
            b"LA14657-3" => Some("Yes, but have periods now due to female hormones"),
            b"LA15173-0" => Some("Pregnant"),
            b"LA16581-3" => Some("Contraceptive patch"),
            b"LA27901-0" => Some("Implantable rod"),
            b"LA27902-8" => Some("IUD with Progestin"),
            b"LA27903-6" => Some("IUD copper"),
            b"LA27904-4" => Some("IUD unspecified"),
            b"LA27907-7" => Some("Injectables"),
            b"LA27908-5" => Some("Combined oral contraceptive pills"),
            b"LA27909-3" => Some("Progestin only contraceptive pills"),
            b"LA27911-9" => Some("Vaginal ring"),
            b"LA27912-7" => Some("Male condom"),
            b"LA27918-4" => Some("Fertility awareness-based methods"),
            b"LA27919-2" => Some("Lactational amenorrhea method"),
            b"LA29252-6" => Some("Currently breastfeeding"),
            b"LA32-8" => Some("No"),
            b"LA33-6" => Some("Yes"),
            _ => None,
        };
    }
    if sys == SYS_SCT.as_bytes() {
        return match code {
            b"10828004" => Some("Positive"),
            b"109006003" => Some("Tranexamic acid-containing product"),
            b"11381005" => Some("Acne"),
            b"11401008" => Some("Dilation and curettage of uterus"),
            b"116289008" => Some("Abdominal bloating"),
            b"11847009" => Some("Naproxen-containing product"),
            b"1237359009" => Some("Endometrial polyp"),
            b"1263416007" => Some("Removal of intrauterine contraceptive device"),
            b"128105004" => Some("von Willebrand disorder"),
            b"129103003" => Some("Endometriosis"),
            b"1372819003" => Some("Administration of postcoital oral contraceptive"),
            b"14760008" => Some("Constipation"),
            b"161541000119104" => Some("Perimenopausal state"),
            b"161891005" => Some("Backache"),
            b"165232002" => Some("Urinary incontinence"),
            b"169553002" => Some("Implantation of subcutaneous contraceptive"),
            b"18963009" => Some("Mood swings"),
            b"193462001" => Some("Insomnia"),
            b"225038006" => Some("Memory lapses"),
            b"2314005" => Some("Unprotected sexual intercourse"),
            b"236884004" => Some("Excision of uterine polyp"),
            b"236886002" => Some("Hysterectomy"),
            b"237055002" => Some("Polycystic ovary syndrome"),
            b"237120002" => Some("Hypothalamic amenorrhea"),
            b"237662005" => Some("Hyperprolactinemia"),
            b"237788002" => Some("Premature ovarian insufficiency"),
            b"248132003" => Some("Craving for food or drink"),
            b"25064002" => Some("Headache"),
            b"260385009" => Some("Negative"),
            b"265060005" => Some("Endometrial ablation"),
            b"271681002" => Some("Stomach ache"),
            b"279039007" => Some("Low back pain"),
            b"289532003" => Some("Passing clots vaginally"),
            b"301807007" => Some("Removal of subcutaneous contraceptive implant"),
            b"30473006" => Some("Pain in pelvis"),
            b"30729008" => Some("Iron-containing product"),
            b"312138002" => Some("Embolization of uterine artery"),
            b"31908003" => Some("Vaginal dryness"),
            b"34364009" => Some("Mefenamic acid-containing product"),
            b"34486009" => Some("Hyperthyroidism"),
            b"364316005" => Some("Sexual intercourse observable"),
            b"366979004" => Some("Depressed mood"),
            b"37796009" => Some("Migraine"),
            b"38268001" => Some("Ibuprofen-containing product"),
            b"404640003" => Some("Dizziness"),
            b"40930008" => Some("Hypothyroidism"),
            b"42010004" => Some("Uterine myomectomy"),
            b"422587007" => Some("Nausea"),
            b"42984000" => Some("Night sweats"),
            b"431416001" => Some("Menstrual cramp"),
            b"43548008" => Some("Mittelschmerz"),
            b"48694002" => Some("Anxiety"),
            b"53430007" => Some("Pain of breast"),
            b"55222007" => Some("Tenderness of breast"),
            b"55929007" => Some("Feeling irritable"),
            b"56317004" => Some("Alopecia"),
            b"58436003" => Some("Increased libido"),
            b"62315008" => Some("Diarrhea"),
            b"6247001" => Some("Folic acid-containing product"),
            b"63537005" => Some("Protected sexual intercourse"),
            b"64779008" => Some("Blood coagulation disorder"),
            b"65200003" => Some("Insertion of intrauterine contraceptive device"),
            b"70256003" => Some("Sexual intercourse - finding"),
            b"71315007" => Some("Dyspareunia"),
            b"73595000" => Some("Stress"),
            b"76498008" => Some("Postmenopausal state"),
            b"76876009" => Some("Excision of bilateral ovaries"),
            b"784314006" => Some("Uterine adenomyosis"),
            b"80313002" => Some("Palpitations"),
            b"82334004" => Some("Indeterminate"),
            b"83152002" => Some("Oophorectomy"),
            b"8357008" => Some("Reduced libido"),
            b"84229001" => Some("Fatigue"),
            b"87522002" => Some("Iron deficiency anemia"),
            b"90332006" => Some("Acetaminophen-containing product"),
            b"95315005" => Some("Uterine leiomyoma"),
            _ => None,
        };
    }
    if sys == SYS_OBS_CAT.as_bytes() {
        return match code {
            b"vital-signs" => Some("Vital Signs"),
            _ => None,
        };
    }
    None
}
