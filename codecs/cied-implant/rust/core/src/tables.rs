//! Normative CIED / CardX / IEEE 11073-10103 MDC / SNOMED CT code tables for `cied-implant` v3.

pub const SHC2_CIED_BUNDLE_PROFILE: &str =
    "https://lab.smarthealth.cards/StructureDefinition/shc2-cied-implant-bundle";
pub const PROF_PATIENT: &str =
    "https://lab.smarthealth.cards/StructureDefinition/shc2-cied-implant-patient";
pub const PROF_GENERATOR: &str =
    "https://lab.smarthealth.cards/StructureDefinition/shc2-cied-implant-generator";
pub const PROF_LEAD: &str =
    "https://lab.smarthealth.cards/StructureDefinition/shc2-cied-implant-lead";
pub const PROF_ORG: &str =
    "https://lab.smarthealth.cards/StructureDefinition/shc2-cied-implant-organization";
pub const PROF_PRAC: &str =
    "https://lab.smarthealth.cards/StructureDefinition/shc2-cied-implant-practitioner";
pub const PROF_MRI: &str =
    "https://lab.smarthealth.cards/StructureDefinition/shc2-cied-implant-mri-safety";
pub const PROF_SETTINGS: &str =
    "https://lab.smarthealth.cards/StructureDefinition/shc2-cied-implant-settings";
pub const PROF_PM_DEP: &str =
    "https://lab.smarthealth.cards/StructureDefinition/shc2-cied-implant-pacemaker-dependence";
pub const PROF_BATTERY: &str =
    "https://lab.smarthealth.cards/StructureDefinition/shc2-cied-implant-battery";
pub const PROF_LEAD_MEAS: &str =
    "https://lab.smarthealth.cards/StructureDefinition/shc2-cied-implant-lead-measurement";

pub const SYS_SNOMED: &str = "http://snomed.info/sct";
pub const SYS_MDC: &str = "urn:iso:std:iso:11073:10101";
pub const SYS_CIED: &str = "https://lab.smarthealth.cards/CodeSystem/cied-implant";
pub const SYS_UCUM: &str = "http://unitsofmeasure.org";
pub const SYS_OBS_CAT: &str = "http://terminology.hl7.org/CodeSystem/observation-category";
pub const SYS_LOINC: &str = "http://loinc.org";

pub struct SingleCodeSpec {
    pub system: &'static str,
    pub code: &'static str,
    pub display: &'static str,
    pub text: &'static str,
}

pub struct DualCodeSpec {
    pub sys1: &'static str,
    pub code1: &'static str,
    pub disp1: &'static str,
    pub sys2: &'static str,
    pub code2: &'static str,
    pub disp2: &'static str,
}

/// Verified SNOMED CT device types (0..=6).
pub const DEVICE_TYPES: [SingleCodeSpec; 7] = [
    SingleCodeSpec {
        system: SYS_SNOMED,
        code: "14106009",
        display: "Cardiac pacemaker",
        text: "Cardiac pacemaker",
    },
    SingleCodeSpec {
        system: SYS_SNOMED,
        code: "72506001",
        display: "Implantable defibrillator",
        text: "Implantable cardioverter-defibrillator (ICD)",
    },
    SingleCodeSpec {
        system: SYS_SNOMED,
        code: "704707009",
        display: "Cardiac resynchronization therapy implantable defibrillator",
        text: "Cardiac resynchronization therapy defibrillator (CRT-D)",
    },
    SingleCodeSpec {
        system: SYS_SNOMED,
        code: "704708004",
        display: "Cardiac resynchronization therapy implantable pacemaker",
        text: "Cardiac resynchronization therapy pacemaker (CRT-P)",
    },
    SingleCodeSpec {
        system: SYS_SNOMED,
        code: "1204291003",
        display: "Leadless implantable cardiac pacemaker",
        text: "Leadless cardiac pacemaker",
    },
    SingleCodeSpec {
        system: SYS_SNOMED,
        code: "1236894001",
        display: "Subcutaneous implantable cardioverter defibrillator",
        text: "Subcutaneous implantable cardioverter-defibrillator (S-ICD)",
    },
    SingleCodeSpec {
        system: SYS_SNOMED,
        code: "470646006",
        display: "Implantable cardiac monitor",
        text: "Implantable loop recorder (ILR)",
    },
];

/// Dual-coded SNOMED + CIED implant sites (0..=4).
pub const IMPLANT_SITES: [DualCodeSpec; 5] = [
    DualCodeSpec {
        sys1: SYS_SNOMED,
        code1: "78904004",
        disp1: "Chest wall structure",
        sys2: SYS_CIED,
        code2: "site-left-pectoral",
        disp2: "Left pectoral",
    },
    DualCodeSpec {
        sys1: SYS_SNOMED,
        code1: "78904004",
        disp1: "Chest wall structure",
        sys2: SYS_CIED,
        code2: "site-right-pectoral",
        disp2: "Right pectoral",
    },
    DualCodeSpec {
        sys1: SYS_SNOMED,
        code1: "818983003",
        disp1: "Abdomen",
        sys2: SYS_CIED,
        code2: "site-abdominal",
        disp2: "Abdominal",
    },
    DualCodeSpec {
        sys1: SYS_SNOMED,
        code1: "78904004",
        disp1: "Chest wall structure",
        sys2: SYS_CIED,
        code2: "site-left-midaxillary",
        disp2: "Left midaxillary",
    },
    DualCodeSpec {
        sys1: SYS_SNOMED,
        code1: "53085002",
        disp1: "Right cardiac ventricular structure",
        sys2: SYS_CIED,
        code2: "site-intracardiac-rv",
        disp2: "Intracardiac right ventricle",
    },
];

/// MRI safety statuses (0=conditional, 1=unsafe, 2=unknown, 3=mr-safe).
pub const MRI_STATUSES: [SingleCodeSpec; 4] = [
    SingleCodeSpec {
        system: SYS_CIED,
        code: "mr-conditional",
        display: "MR Conditional",
        text: "MR Conditional",
    },
    SingleCodeSpec {
        system: SYS_CIED,
        code: "mr-unsafe",
        display: "MR Unsafe",
        text: "MR Unsafe",
    },
    SingleCodeSpec {
        system: SYS_CIED,
        code: "mri-safety-unknown",
        display: "MRI Safety Information Unknown",
        text: "MRI Safety Information Unknown",
    },
    SingleCodeSpec {
        system: SYS_CIED,
        code: "mr-safe",
        display: "MR Safe",
        text: "MR Safe",
    },
];

/// Lead chambers (0..=5).
pub const CHAMBERS: [SingleCodeSpec; 6] = [
    SingleCodeSpec {
        system: SYS_MDC,
        code: "753859",
        display: "MDC_IDC_ENUM_LEAD_LOCATION_CHAMBER_RA",
        text: "Right atrium (RA)",
    },
    SingleCodeSpec {
        system: SYS_MDC,
        code: "753860",
        display: "MDC_IDC_ENUM_LEAD_LOCATION_CHAMBER_RV",
        text: "Right ventricle (RV)",
    },
    SingleCodeSpec {
        system: SYS_MDC,
        code: "753858",
        display: "MDC_IDC_ENUM_LEAD_LOCATION_CHAMBER_LV",
        text: "Left ventricle / coronary sinus (LV)",
    },
    SingleCodeSpec {
        system: SYS_CIED,
        code: "chamber-his-bundle",
        display: "His bundle",
        text: "His bundle",
    },
    SingleCodeSpec {
        system: SYS_CIED,
        code: "chamber-lbbap",
        display: "Left bundle branch area",
        text: "Left bundle branch area",
    },
    SingleCodeSpec {
        system: SYS_CIED,
        code: "chamber-subcutaneous",
        display: "Subcutaneous",
        text: "Subcutaneous",
    },
];

/// Lead statuses (0=active, 1=abandoned, 2=capped, 3=extracted, 4=unknown).
pub const LEAD_STATUS_ACTIVE: u8 = 0;
pub const LEAD_STATUS_ABANDONED: u8 = 1;
pub const LEAD_STATUS_CAPPED: u8 = 2;
pub const LEAD_STATUS_EXTRACTED: u8 = 3;
pub const LEAD_STATUS_UNKNOWN: u8 = 4;

pub const LEAD_STATUSES: [SingleCodeSpec; 5] = [
    SingleCodeSpec {
        system: SYS_MDC,
        code: "753985",
        display: "MDC_IDC_ENUM_LEAD_STATUS_Connected",
        text: "active",
    },
    SingleCodeSpec {
        system: SYS_MDC,
        code: "753986",
        display: "MDC_IDC_ENUM_LEAD_STATUS_Abandoned",
        text: "abandoned",
    },
    SingleCodeSpec {
        system: SYS_CIED,
        code: "lead-status-capped",
        display: "Capped",
        text: "capped",
    },
    SingleCodeSpec {
        system: SYS_CIED,
        code: "lead-status-extracted",
        display: "Extracted",
        text: "extracted",
    },
    SingleCodeSpec {
        system: SYS_CIED,
        code: "lead-status-unknown",
        display: "Unknown",
        text: "unknown",
    },
];

/// Lead polarities (0=bipolar, 1=unipolar, 2=integrated-bipolar, 3=quadripolar).
pub const POLARITIES: [SingleCodeSpec; 4] = [
    SingleCodeSpec {
        system: SYS_MDC,
        code: "753794",
        display: "MDC_IDC_ENUM_LEAD_POLARITY_TYPE_BI",
        text: "bipolar",
    },
    SingleCodeSpec {
        system: SYS_MDC,
        code: "753793",
        display: "MDC_IDC_ENUM_LEAD_POLARITY_TYPE_UNI",
        text: "unipolar",
    },
    SingleCodeSpec {
        system: SYS_CIED,
        code: "polarity-integrated-bipolar",
        display: "Integrated bipolar",
        text: "integrated-bipolar",
    },
    SingleCodeSpec {
        system: SYS_MDC,
        code: "753796",
        display: "MDC_IDC_ENUM_LEAD_POLARITY_TYPE_QUAD",
        text: "quadripolar",
    },
];

/// Lead functions: 0 = pacing-sensing (SNOMED 360129009), 1 = defibrillation (SNOMED 705939002),
/// 2 = sensing-only (dual SNOMED 360129009 + CIED lead-function-sensing-only).
pub const LEAD_FUNC_PACING: SingleCodeSpec = SingleCodeSpec {
    system: SYS_SNOMED,
    code: "360129009",
    display: "Cardiac pacemaker lead",
    text: "Pacing and sensing lead",
};
pub const LEAD_FUNC_DEFIB: SingleCodeSpec = SingleCodeSpec {
    system: SYS_SNOMED,
    code: "705939002",
    display: "Internal defibrillator electrode",
    text: "Defibrillation lead",
};
pub const LEAD_FUNC_SENSING: DualCodeSpec = DualCodeSpec {
    sys1: SYS_SNOMED,
    code1: "360129009",
    disp1: "Cardiac pacemaker lead",
    sys2: SYS_CIED,
    code2: "lead-function-sensing-only",
    disp2: "Sensing-only lead",
};

/// Programmed pacing modes (0..=11).
pub const PACING_MODES: [SingleCodeSpec; 12] = [
    SingleCodeSpec { system: SYS_MDC, code: "754760", display: "MDC_IDC_ENUM_BRADY_MODE_DDD", text: "DDD" },
    SingleCodeSpec { system: SYS_MDC, code: "754761", display: "MDC_IDC_ENUM_BRADY_MODE_DDDR", text: "DDDR" },
    SingleCodeSpec { system: SYS_MDC, code: "754773", display: "MDC_IDC_ENUM_BRADY_MODE_VVI", text: "VVI" },
    SingleCodeSpec { system: SYS_MDC, code: "754774", display: "MDC_IDC_ENUM_BRADY_MODE_VVIR", text: "VVIR" },
    SingleCodeSpec { system: SYS_MDC, code: "754753", display: "MDC_IDC_ENUM_BRADY_MODE_AAI", text: "AAI" },
    SingleCodeSpec { system: SYS_MDC, code: "754754", display: "MDC_IDC_ENUM_BRADY_MODE_AAIR", text: "AAIR" },
    SingleCodeSpec { system: SYS_MDC, code: "754762", display: "MDC_IDC_ENUM_BRADY_MODE_DDI", text: "DDI" },
    SingleCodeSpec { system: SYS_MDC, code: "754771", display: "MDC_IDC_ENUM_BRADY_MODE_VOO", text: "VOO" },
    SingleCodeSpec { system: SYS_MDC, code: "754764", display: "MDC_IDC_ENUM_BRADY_MODE_DOO", text: "DOO" },
    SingleCodeSpec { system: SYS_MDC, code: "754780", display: "MDC_IDC_ENUM_BRADY_MODE_ODO", text: "ODO" },
    SingleCodeSpec { system: SYS_CIED, code: "pacing-mode-crt-ddd", display: "CRT-DDD", text: "CRT-DDD" },
    SingleCodeSpec { system: SYS_CIED, code: "pacing-mode-crt-dddr", display: "CRT-DDDR", text: "CRT-DDDR" },
];

/// Magnet responses (0..=3).
pub const MAGNET_RESPONSES: [SingleCodeSpec; 4] = [
    SingleCodeSpec {
        system: SYS_CIED,
        code: "magnet-async-pacing",
        display: "Asynchronous pacing",
        text: "Asynchronous pacing",
    },
    SingleCodeSpec {
        system: SYS_CIED,
        code: "magnet-tachy-inhibit",
        display: "Tachycardia therapy inhibited",
        text: "Tachycardia therapy inhibited",
    },
    SingleCodeSpec {
        system: SYS_CIED,
        code: "magnet-monitor-only",
        display: "Monitor only",
        text: "Monitor only",
    },
    SingleCodeSpec {
        system: SYS_CIED,
        code: "magnet-off",
        display: "Magnet response off",
        text: "Magnet response off",
    },
];

/// Battery statuses (0..=2).
pub const BATTERY_STATUSES: [SingleCodeSpec; 3] = [
    SingleCodeSpec {
        system: SYS_MDC,
        code: "754113",
        display: "MDC_IDC_ENUM_BATTERY_STATUS_BOS",
        text: "BOS (OK)",
    },
    SingleCodeSpec {
        system: SYS_MDC,
        code: "754115",
        display: "MDC_IDC_ENUM_BATTERY_STATUS_RRT",
        text: "ERI / RRT",
    },
    SingleCodeSpec {
        system: SYS_MDC,
        code: "754114",
        display: "MDC_IDC_ENUM_BATTERY_STATUS_EOS",
        text: "EOL / EOS",
    },
];

pub fn lead_mdc_codes(
    chamber: Option<u8>,
) -> (
    (&'static str, &'static str),
    (&'static str, &'static str),
    (&'static str, &'static str),
) {
    match chamber {
        Some(0) => (
            ("722432", "MDC_IDC_MSMT_LEADCHNL_RA_IMPEDANCE_VALUE"),
            ("722176", "MDC_IDC_MSMT_LEADCHNL_RA_PACING_THRESHOLD_AMPLITUDE"),
            ("722051", "MDC_IDC_MSMT_LEADCHNL_RA_SENSING_INTR_AMPL_MEAN"),
        ),
        Some(1) => (
            ("722433", "MDC_IDC_MSMT_LEADCHNL_RV_IMPEDANCE_VALUE"),
            ("722177", "MDC_IDC_MSMT_LEADCHNL_RV_PACING_THRESHOLD_AMPLITUDE"),
            ("722055", "MDC_IDC_MSMT_LEADCHNL_RV_SENSING_INTR_AMPL_MEAN"),
        ),
        Some(2) => (
            ("722435", "MDC_IDC_MSMT_LEADCHNL_LV_IMPEDANCE_VALUE"),
            ("722179", "MDC_IDC_MSMT_LEADCHNL_LV_PACING_THRESHOLD_AMPLITUDE"),
            ("722063", "MDC_IDC_MSMT_LEADCHNL_LV_SENSING_INTR_AMPL_MEAN"),
        ),
        _ => (
            ("722436", "MDC_IDC_MSMT_LEADCHNL_MIXED_IMPEDANCE_VALUE"),
            ("722180", "MDC_IDC_MSMT_LEADCHNL_MIXED_PACING_THRESHOLD_AMPLITUDE"),
            ("722067", "MDC_IDC_MSMT_LEADCHNL_MIXED_SENSING_INTR_AMPL_MEAN"),
        ),
    }
}
