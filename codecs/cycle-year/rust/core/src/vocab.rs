//! Built-in tables, transcribed from `vocab.ts` / `model.ts`. The index of an
//! entry in each table is its code on the wire (MODEL.md section 9: the lists
//! are append-only once shipped).

/// The proposed CodeSystem for codes no standard covers (vocab.ts `CYCLE_YEAR_CS`).
/// The only place this URI appears.
pub const PROPOSED_URI: &[u8] = b"https://joshuamandel.com/shc2-poc/CodeSystem/cycle-year";

/// Well-known code systems (`WELL_KNOWN_SYSTEMS`), in table order. Index 0 is
/// SNOMED CT, whose concepts are written as bare ids.
pub const WELL_KNOWN: [&[u8]; 9] = [
    b"http://snomed.info/sct",
    b"http://loinc.org",
    b"http://www.nlm.nih.gov/research/umls/rxnorm",
    b"http://unitsofmeasure.org",
    b"https://cycle.fhir.me/CodeSystem/cycle",
    PROPOSED_URI,
    b"http://www.whocc.no/atc",
    b"http://hl7.org/fhir/sid/icd-10-cm",
    b"http://hl7.org/fhir/sid/ndc",
];
pub const SCT: u16 = 0;
pub const LOINC: u16 = 1;
pub const UCUM: &[u8] = b"http://unitsofmeasure.org";
pub const CYCLE: u16 = 4;
pub const PROPOSED: u16 = 5;
pub const OBS_CAT: &[u8] = b"http://terminology.hl7.org/CodeSystem/observation-category";

pub const BLEEDING: [&[u8]; 7] = [b"no-bleeding", b"flow-none", b"bleeding", b"spotting", b"light", b"moderate", b"heavy"];
pub const MUCUS: [&[u8]; 5] = [b"dry", b"sticky", b"creamy", b"watery", b"egg-white"];
pub const OVULATION_TEST: [&[u8]; 4] = [b"negative", b"lh-surge", b"estrogen-surge", b"indeterminate"];
pub const TEST_RESULT: [&[u8]; 3] = [b"negative", b"positive", b"indeterminate"];
pub const SEX: [&[u8]; 4] = [b"none", b"protected", b"unprotected", b"unspecified"];
pub const MOOD: [&[u8]; 7] = [
    b"very-unpleasant", b"unpleasant", b"slightly-unpleasant", b"neutral", b"slightly-pleasant", b"pleasant", b"very-pleasant",
];
pub const ENERGY: [&[u8]; 4] = [b"exhausted", b"low", b"high", b"energized"];
pub const PILL_LOG: [&[u8]; 2] = [b"taken", b"missed"];
pub const MED_STATUS: [&[u8]; 2] = [b"taken", b"not-taken"];
pub const INTERVAL_KIND: [&[u8]; 15] = [
    b"none", b"combined-pill", b"progestin-pill", b"patch", b"ring", b"injection", b"implant", b"hormonal-iud",
    b"copper-iud", b"iud-unspecified", b"condom", b"fertility-awareness", b"lactational-amenorrhea", b"pregnant", b"lactating",
];
pub const PROCEDURE: [&[u8]; 13] = [
    b"iud-insertion", b"iud-removal", b"implant-insertion", b"implant-removal", b"emergency-contraception",
    b"hysterectomy", b"endometrial-ablation", b"oophorectomy", b"bilateral-oophorectomy", b"myomectomy", b"d-and-c", b"polypectomy",
    b"uterine-artery-embolization",
];
pub const CONDITION_STATUS: [&[u8]; 2] = [b"active", b"resolved"];
pub const COVERAGE_STATUS: [&[u8]; 3] = [b"complete", b"incomplete", b"unsure"];
/// Series a completeness statement can name (`COVERAGE_SERIES`); a custom series is named by its code.
pub const COVERAGE_SERIES: [&[u8]; 17] = [
    b"all", b"bleeding", b"pain", b"symptoms", b"bbt", b"skinTemp", b"volume", b"mucus", b"ovulationTest", b"progesteroneTest",
    b"pregnancyTest", b"sex", b"mood", b"energy", b"sleep", b"pill", b"medications",
];
pub const COV_SKINTEMP: usize = 5;
pub const SKIN_TEMP_KIND: [&[u8]; 2] = [b"deviation", b"absolute"];

/// The seven built-in coded series (`CODED_SERIES`), in model / rank order.
pub const CODED_NAMES: [&[u8]; 7] = [b"mucus", b"ovulationTest", b"progesteroneTest", b"pregnancyTest", b"sex", b"mood", b"energy"];
pub fn coded_levels(s: usize) -> &'static [&'static [u8]] {
    match s {
        0 => &MUCUS,
        1 => &OVULATION_TEST,
        2 | 3 => &TEST_RESULT,
        4 => &SEX,
        5 => &MOOD,
        _ => &ENERGY,
    }
}

/// A concept as (system index into WELL_KNOWN, code).
pub type Bc = (u16, &'static [u8]);

/// Observation codes of the built-ins (`OBS`), in this order (the wave-2 codes appended).
pub const OBS: [Bc; 22] = [
    (PROPOSED, b"tracking-window"),
    (CYCLE, b"menstrual-bleeding"),
    (CYCLE, b"menstrual-flow"),
    (LOINC, b"72514-3"),
    (CYCLE, b"symptom"),
    (LOINC, b"8310-5"),
    (PROPOSED, b"cervical-mucus"),
    (PROPOSED, b"ovulation-test"),
    (PROPOSED, b"pdg-test"),
    (LOINC, b"2106-3"),
    (SCT, b"364316005"),
    (PROPOSED, b"mood-valence"),
    (PROPOSED, b"energy-level"),
    (LOINC, b"93832-4"),
    (PROPOSED, b"contraceptive-pill-taken"),
    (LOINC, b"8659-5"),
    (LOINC, b"82810-3"),
    (LOINC, b"63895-7"),
    (PROPOSED, b"menstrual-fluid-volume"),
    (PROPOSED, b"skin-temperature-deviation"),
    (PROPOSED, b"nightly-skin-temperature"),
    (PROPOSED, b"logging-completeness"),
];
pub const O_WINDOW: usize = 0;
pub const O_BLEEDING: usize = 1;
pub const O_FLOW: usize = 2;
pub const O_PAIN: usize = 3;
pub const O_SYMPTOM: usize = 4;
pub const O_BBT: usize = 5;
pub const O_CODED0: usize = 6; // mucus .. energy are 6..=12
pub const O_SLEEP: usize = 13;
pub const O_PILL: usize = 14;
pub const O_CONTRACEPTION: usize = 15;
pub const O_PREGNANCY: usize = 16;
pub const O_LACTATION: usize = 17;
pub const O_VOLUME: usize = 18;
pub const O_SKIN_DEV: usize = 19;
pub const O_SKIN_ABS: usize = 20;
pub const O_COVERAGE: usize = 21;

/// The concept naming each COVERAGE_SERIES entry (`coverageSeriesKey`); skinTemp is
/// the deviation code (the absolute one when the card's skin temperature is absolute).
pub const COVERAGE_SERIES_KEY: [Bc; 17] = [
    (PROPOSED, b"all-series"),
    OBS[O_BLEEDING],
    OBS[O_PAIN],
    OBS[O_SYMPTOM],
    OBS[O_BBT],
    OBS[O_SKIN_DEV],
    OBS[O_VOLUME],
    OBS[O_CODED0],
    OBS[O_CODED0 + 1],
    OBS[O_CODED0 + 2],
    OBS[O_CODED0 + 3],
    OBS[O_CODED0 + 4],
    OBS[O_CODED0 + 5],
    OBS[O_CODED0 + 6],
    OBS[O_SLEEP],
    OBS[O_PILL],
    (PROPOSED, b"medication-log"),
];
pub const COVERAGE_COMPONENT: Bc = (PROPOSED, b"logged-series");
pub const COVERAGE_VALUE: [Bc; 3] = [(PROPOSED, b"logging-complete"), (PROPOSED, b"logging-incomplete"), (PROPOSED, b"logging-unsure")];
pub const CONDITION_CLINICAL: &[u8] = b"http://terminology.hl7.org/CodeSystem/condition-clinical";

/// Screening questions (`QUESTIONS`), in table order: the LOINC code, then either
/// the coded answers (name, LOINC answer code) or the integer range and UCUM unit.
pub struct Question {
    pub name: &'static [u8],
    pub code: &'static [u8],
    pub answers: &'static [(&'static [u8], &'static [u8])],
    pub range: (i64, i64),
    pub unit: &'static [u8],
}
pub static QUESTIONS: [Question; 7] = [
    Question {
        name: b"usual-cycle-length",
        code: b"64700-8",
        answers: &[
            (b"<21", b"LA14649-0"),
            (b"21-25", b"LA14650-8"),
            (b"26-32", b"LA14651-6"),
            (b"33-35", b"LA14652-4"),
            (b"36-90", b"LA14653-2"),
            (b">90", b"LA14654-0"),
            (b"too-variable", b"LA14655-7"),
            (b"dont-know", b"LA12688-0"),
        ],
        range: (0, 0),
        unit: b"",
    },
    Question { name: b"periods-per-year", code: b"92656-8", answers: &[], range: (0, 100), unit: b"/a" },
    Question { name: b"missed-periods-3-months", code: b"65930-0", answers: &[], range: (0, 3), unit: b"{#}/(3.mo)" },
    Question { name: b"period-in-last-year", code: b"63889-0", answers: &[(b"yes", b"LA33-6"), (b"no", b"LA32-8")], range: (0, 0), unit: b"" },
    Question {
        name: b"periods-stopped",
        code: b"64701-6",
        answers: &[(b"yes-no-periods", b"LA14656-5"), (b"yes-hormones", b"LA14657-3"), (b"no", b"LA32-8"), (b"not-sure", b"LA12693-0")],
        range: (0, 0),
        unit: b"",
    },
    Question { name: b"age-periods-stopped", code: b"64702-4", answers: &[], range: (0, 100), unit: b"a" },
    Question { name: b"age-at-menarche", code: b"63888-2", answers: &[], range: (0, 100), unit: b"a" },
];
/// The largest number of coded answers of any question.
pub const MAX_ANSWERS: usize = 8;

/// Built-in conditions (`BUILTIN_CONDITIONS`).
pub const CONDITIONS: [Bc; 15] = [
    (SCT, b"237055002"),
    (SCT, b"95315005"),
    (SCT, b"784314006"),
    (SCT, b"1237359009"),
    (SCT, b"129103003"),
    (SCT, b"128105004"),
    (SCT, b"64779008"),
    (SCT, b"87522002"),
    (SCT, b"40930008"),
    (SCT, b"34486009"),
    (SCT, b"237662005"),
    (SCT, b"237788002"),
    (SCT, b"237120002"),
    (SCT, b"161541000119104"),
    (SCT, b"76498008"),
];

/// Guide-fixed displays (only these Observation codes carry one).
pub fn obs_display(o: usize) -> Option<&'static [u8]> {
    match o {
        O_BLEEDING => Some(b"Menstrual bleeding"),
        O_FLOW => Some(b"Patient-reported menstrual flow category"),
        O_PAIN => Some(b"Pain severity - 0-10 verbal numeric rating [Score] - Reported"),
        O_SYMPTOM => Some(b"Symptom"),
        O_BBT => Some(b"Body temperature"),
        _ => None,
    }
}

pub const FLOW_VALUE: [Bc; 5] = [
    (CYCLE, b"flow-none"),
    (CYCLE, b"flow-spotting"),
    (CYCLE, b"flow-light"),
    (CYCLE, b"flow-moderate"),
    (CYCLE, b"flow-heavy"),
];
/// The flow value of a bleeding state (index into BLEEDING), if it has one.
pub fn flow_of(b: usize) -> Option<usize> {
    match b {
        1 => Some(0),
        3 => Some(1),
        4 => Some(2),
        5 => Some(3),
        6 => Some(4),
        _ => None,
    }
}

const NEG: Bc = (SCT, b"260385009");
const POS: Bc = (SCT, b"10828004");
const IND: Bc = (SCT, b"82334004");
pub const LV_MUCUS: [Bc; 5] = [
    (PROPOSED, b"mucus-dry"),
    (PROPOSED, b"mucus-sticky"),
    (PROPOSED, b"mucus-creamy"),
    (PROPOSED, b"mucus-watery"),
    (PROPOSED, b"mucus-egg-white"),
];
pub const LV_OVULATION: [Bc; 4] = [NEG, POS, (PROPOSED, b"estrogen-surge"), IND];
pub const LV_TEST: [Bc; 3] = [NEG, POS, IND];
pub const LV_SEX: [Bc; 4] = [(PROPOSED, b"no-sexual-intercourse"), (SCT, b"63537005"), (SCT, b"2314005"), (SCT, b"70256003")];
pub const LV_MOOD: [Bc; 7] = [
    (PROPOSED, b"valence-very-unpleasant"),
    (PROPOSED, b"valence-unpleasant"),
    (PROPOSED, b"valence-slightly-unpleasant"),
    (PROPOSED, b"valence-neutral"),
    (PROPOSED, b"valence-slightly-pleasant"),
    (PROPOSED, b"valence-pleasant"),
    (PROPOSED, b"valence-very-pleasant"),
];
pub const LV_ENERGY: [Bc; 4] = [
    (PROPOSED, b"energy-exhausted"),
    (PROPOSED, b"energy-low"),
    (PROPOSED, b"energy-high"),
    (PROPOSED, b"energy-energized"),
];
pub fn level_concepts(s: usize) -> &'static [Bc] {
    match s {
        0 => &LV_MUCUS,
        1 => &LV_OVULATION,
        2 | 3 => &LV_TEST,
        4 => &LV_SEX,
        5 => &LV_MOOD,
        _ => &LV_ENERGY,
    }
}

pub const SYMPTOMS: [Bc; 35] = [
    (SCT, b"431416001"),
    (SCT, b"161891005"),
    (SCT, b"25064002"),
    (SCT, b"37796009"),
    (SCT, b"271681002"),
    (SCT, b"422587007"),
    (SCT, b"55222007"),
    (SCT, b"43548008"),
    (SCT, b"84229001"),
    (SCT, b"116289008"),
    (SCT, b"366979004"),
    (SCT, b"55929007"),
    (SCT, b"73595000"),
    (SCT, b"71315007"),
    (SCT, b"11381005"),
    (SCT, b"30473006"),
    (SCT, b"279039007"),
    (SCT, b"53430007"),
    (SCT, b"18963009"),
    (SCT, b"48694002"),
    (SCT, b"62315008"),
    (SCT, b"14760008"),
    (SCT, b"404640003"),
    (SCT, b"248132003"),
    (SCT, b"289532003"),
    (PROPOSED, b"hot-flash"),
    (SCT, b"42984000"),
    (SCT, b"193462001"),
    (SCT, b"31908003"),
    (SCT, b"80313002"),
    (SCT, b"165232002"),
    (SCT, b"225038006"),
    (SCT, b"56317004"),
    (SCT, b"58436003"),
    (SCT, b"8357008"),
];
pub const MEDICATIONS: [Bc; 7] = [
    (SCT, b"38268001"),
    (SCT, b"11847009"),
    (SCT, b"90332006"),
    (SCT, b"34364009"),
    (SCT, b"109006003"),
    (SCT, b"30729008"),
    (SCT, b"6247001"),
];

/// (Observation code index into OBS, value) for each INTERVAL_KIND.
pub const INTERVAL_CODE: [(usize, Bc); 15] = [
    (O_CONTRACEPTION, (LOINC, b"LA137-2")),
    (O_CONTRACEPTION, (LOINC, b"LA27908-5")),
    (O_CONTRACEPTION, (LOINC, b"LA27909-3")),
    (O_CONTRACEPTION, (LOINC, b"LA16581-3")),
    (O_CONTRACEPTION, (LOINC, b"LA27911-9")),
    (O_CONTRACEPTION, (LOINC, b"LA27907-7")),
    (O_CONTRACEPTION, (LOINC, b"LA27901-0")),
    (O_CONTRACEPTION, (LOINC, b"LA27902-8")),
    (O_CONTRACEPTION, (LOINC, b"LA27903-6")),
    (O_CONTRACEPTION, (LOINC, b"LA27904-4")),
    (O_CONTRACEPTION, (LOINC, b"LA27912-7")),
    (O_CONTRACEPTION, (LOINC, b"LA27918-4")),
    (O_CONTRACEPTION, (LOINC, b"LA27919-2")),
    (O_PREGNANCY, (LOINC, b"LA15173-0")),
    (O_LACTATION, (LOINC, b"LA29252-6")),
];
pub const PROCEDURE_CODE: [Bc; 13] = [
    (SCT, b"65200003"),
    (SCT, b"1263416007"),
    (SCT, b"169553002"),
    (SCT, b"301807007"),
    (SCT, b"1372819003"),
    (SCT, b"236886002"),
    (SCT, b"265060005"),
    (SCT, b"83152002"),
    (SCT, b"76876009"),
    (SCT, b"42010004"),
    (SCT, b"11401008"),
    (SCT, b"236884004"),
    (SCT, b"312138002"),
];

/// LOINC codes the HL7 validator binds to an R4 vital-signs profile (`R4_VITAL_SIGN_CODES`).
pub const R4_VITAL_SIGN_CODES: &[&[u8]] = &[
    b"85353-1", b"9279-1", b"76170-0", b"76172-6", b"76171-8", b"19840-8", b"33438-3", b"76270-8", b"11291-2",
    b"60978-4", b"73795-7", b"73799-9", b"76476-1", b"76477-9", b"8867-4", b"8889-8", b"8890-6", b"8891-4", b"8892-2", b"8893-0",
    b"40443-4", b"55425-3", b"68999-2", b"11328-2", b"69000-8", b"8886-4",
    b"2708-6", b"19224-5", b"20564-1", b"2709-4", b"2710-2", b"2713-6", b"51733-4", b"59408-5", b"59417-6", b"89276-0", b"97549-0",
    b"8310-5", b"60834-9", b"60835-6", b"60836-4", b"60838-0", b"60955-2", b"61009-7", b"75539-7", b"75987-8", b"76010-8", b"76011-6",
    b"76278-1", b"8309-7", b"8328-7", b"8329-5", b"8330-3", b"8331-1", b"8332-9", b"8333-7", b"8334-5", b"91371-5", b"98657-0", b"98663-8",
    b"8302-2", b"3137-7", b"3138-5", b"8306-3", b"8308-9", b"9843-4", b"8287-5", b"29463-7", b"3141-9", b"3142-7", b"75292-3", b"79348-9",
    b"8350-1", b"8351-9", b"39156-5", b"89270-3", b"85354-9", b"35094-2", b"8459-0", b"76534-7", b"55284-4", b"8480-6", b"8462-4", b"8478-0",
];

pub fn is_vital_sign_loinc(code: &[u8]) -> bool {
    !code.is_empty() && R4_VITAL_SIGN_CODES.iter().any(|c| *c == code)
}

/// What an R4 vital-signs profile fixes for its own LOINC code (`VITAL_SIGN_PROFILES`):
/// the profile name, the allowed units of the value, or (bp) the components and their units.
pub struct VitalProfile {
    pub code: &'static [u8],
    pub profile: &'static [u8],
    pub units: &'static [&'static [u8]],
    pub components: &'static [(&'static [u8], &'static [&'static [u8]])],
}
pub const VITAL_PROFILES: [VitalProfile; 8] = [
    VitalProfile { code: b"8867-4", profile: b"heartrate", units: &[b"/min"], components: &[] },
    VitalProfile { code: b"9279-1", profile: b"resprate", units: &[b"/min"], components: &[] },
    VitalProfile { code: b"2708-6", profile: b"oxygensat", units: &[b"%"], components: &[] },
    VitalProfile { code: b"8302-2", profile: b"bodyheight", units: &[b"cm", b"[in_i]"], components: &[] },
    VitalProfile { code: b"9843-4", profile: b"headcircum", units: &[b"cm", b"[in_i]"], components: &[] },
    VitalProfile { code: b"29463-7", profile: b"bodyweight", units: &[b"kg", b"g", b"[lb_av]"], components: &[] },
    VitalProfile { code: b"39156-5", profile: b"bmi", units: &[b"kg/m2"], components: &[] },
    VitalProfile { code: b"85354-9", profile: b"bp", units: &[], components: &[(b"8480-6", &[b"mm[Hg]"]), (b"8462-4", &[b"mm[Hg]"])] },
];
/// Units the R4 vitalsigns profile allows for a Quantity component (ucum-vitals-common, required).
pub const UCUM_VITALS_COMMON: [&[u8]; 12] = [b"%", b"cm", b"[in_i]", b"kg", b"g", b"[lb_av]", b"Cel", b"[degF]", b"mm[Hg]", b"/min", b"kg/m2", b"m2"];
/// The Bundle tag of a reduced card.
pub const SUBSETTED_META: &[u8] = b"\"meta\":{\"tag\":[{\"system\":\"http://terminology.hl7.org/CodeSystem/v3-ObservationValue\",\"code\":\"SUBSETTED\",\"display\":\"subsetted\"}]},";

/// Every built-in concept, in a fixed order; interned first by both encoder
/// and decoder so that their concept ids are identical (ids 0..N).
pub fn all_builtins() -> impl Iterator<Item = Bc> {
    OBS.iter()
        .copied()
        .chain(FLOW_VALUE.iter().copied())
        .chain(LV_MUCUS.iter().copied())
        .chain(LV_OVULATION.iter().copied())
        .chain(LV_TEST.iter().copied())
        .chain(LV_SEX.iter().copied())
        .chain(LV_MOOD.iter().copied())
        .chain(LV_ENERGY.iter().copied())
        .chain(SYMPTOMS.iter().copied())
        .chain(MEDICATIONS.iter().copied())
        .chain(INTERVAL_CODE.iter().map(|x| x.1))
        .chain(PROCEDURE_CODE.iter().copied())
        .chain(CONDITIONS.iter().copied())
        .chain(COVERAGE_SERIES_KEY.iter().copied())
        .chain(core::iter::once(COVERAGE_COMPONENT))
        .chain(COVERAGE_VALUE.iter().copied())
        .chain(QUESTIONS.iter().flat_map(|q| core::iter::once((LOINC, q.code)).chain(q.answers.iter().map(|a| (LOINC, a.1)))))
}

/// A code a custom series may not use, and (unless contraception, pregnancy or
/// lactation) an interval may not use: every built-in Observation code
/// (`RESERVED_SERIES_CODES`). `interval`: the three interval codes are allowed.
pub fn is_reserved_code(sys: u16, code: &[u8], interval: bool) -> bool {
    let obs = OBS.iter().enumerate().any(|(i, o)| o.0 == sys && o.1 == code && !(interval && (O_CONTRACEPTION..=O_LACTATION).contains(&i)));
    obs || (sys == LOINC && QUESTIONS.iter().any(|q| q.code == code))
}
