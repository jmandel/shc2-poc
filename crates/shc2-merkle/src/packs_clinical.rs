//! Strict zero-leakage clinical domain pack builders (`merkle-v1`, pure static — zero expression language).
//!
//! Builds content-addressed `MKV1` domain packs exclusively from official HL7 IG specs,
//! FHIR R4 / THO 7.5.0 / Big-4 atomic `VocabObj`s, normative `FORMAT.md` / `MAPPING.md` /
//! `CodeSystem` definitions, and existing `.tpk.br` domain terminology packs for 7 clinical domains:
//! 1. `cied-implant` (CardX CIED / IEEE 11073-10103 MDC)
//! 2. `adi-polst` (PACIO ADI 2.0 / National POLST)
//! 3. `insurance-card` (CARIN C4DIC STU1.1 / DaVinci Drug Formulary)
//! 4. `eye-exam` (HL7 Eyes on FHIR / VisionPrescription / ETDRS LogMAR↔Snellen)
//! 5. `oncology-mcode` (HL7 US mCODE STU4 4.0.0)
//! 6. `growth-chart` (Pediatric Anthropometric Growth Chart)
//! 7. `genetic-pedigree` (HL7 Genomics Reporting / FamilyMemberHistory Pedigree)

use crate::merkle::{
    MerkleStore, NumericHint, PriorObj, SeriesPredictorSpec, Sha256Hash, TableObj, TableRule,
};
use crate::pack_builder::{
    cat_json, cc_json, coding_json, concepts_from_pairs, import_tpk2_to_vocab, rt_rule, s_vec,
    u16_map, when_eq, SharedAssets, DAR_EXT_URL, SYS_COND_CAT, SYS_COND_CLIN, SYS_COND_VER,
    SYS_CONSENT_SCOPE, SYS_ICD10, SYS_LOINC, SYS_MDC, SYS_OBS_CAT, SYS_SNOMED, SYS_UCUM,
};
use crate::view::{MatchRule, ResourceRule, RoleDef, Selector, ViewObj, ViewProfile};
use crate::vocab::{VocabObj, VocabSystem};
use crate::Result;
use serde_json::{json, Value};
use std::collections::BTreeMap;
use std::path::Path;

/// Register all 7 clinical domain packs (`cied-implant`, `adi-polst`, `insurance-card`,
/// `eye-exam`, `oncology-mcode`, `growth-chart`, `genetic-pedigree`) into `store`.
pub fn register_clinical_packs(
    store: &mut MerkleStore,
    repo_root: &Path,
    shared: &SharedAssets,
    manifests: &mut BTreeMap<String, Sha256Hash>,
    overlay_objects: &mut BTreeMap<String, Vec<(&'static str, Sha256Hash)>>,
) -> Result<()> {
    register_cied_implant(store, shared, manifests, overlay_objects)?;
    register_adi_polst(store, repo_root, shared, manifests, overlay_objects)?;
    register_insurance_card(store, repo_root, shared, manifests, overlay_objects)?;
    register_eye_exam(store, shared, manifests, overlay_objects)?;
    register_oncology_mcode(store, repo_root, shared, manifests, overlay_objects)?;
    register_growth_chart(store, shared, manifests, overlay_objects)?;
    register_genetic_pedigree(store, shared, manifests, overlay_objects)?;
    Ok(())
}

// ---------------------------------------------------------------------------
// Shared Small Helpers
// ---------------------------------------------------------------------------

const SYS_US_NPI: &str = "http://hl7.org/fhir/sid/us-npi";
const SYS_ADMIN_GENDER: &str = "http://hl7.org/fhir/administrative-gender";
const SYS_ROLE_CODE: &str = "http://terminology.hl7.org/CodeSystem/v3-RoleCode";
const SYS_NULL_FLAVOR: &str = "http://terminology.hl7.org/CodeSystem/v3-NullFlavor";
const SYS_CODEC_PROV: &str = "https://lab.smarthealth.cards/CodeSystem/codec-provenance";

fn role(rt: &str) -> RoleDef {
    RoleDef {
        resource_type: rt.to_owned(),
    }
}

fn rt_rule_id(
    rt: &str,
    when: BTreeMap<String, Value>,
    profile: Option<String>,
    id_pat: Option<&str>,
    defaults: Vec<(&str, Value)>,
) -> ResourceRule {
    let mut r = rt_rule(rt, when, profile, defaults);
    r.default_id_pattern = id_pat.map(ToOwned::to_owned);
    r
}

fn code_rule(
    rt: &str,
    codes: &[&str],
    profile: Option<String>,
    id_pat: Option<&str>,
    defaults: Vec<(&str, Value)>,
) -> ResourceRule {
    let mut sel = Selector {
        resource_type: Some(rt.to_owned()),
        ..Default::default()
    };
    if codes.len() == 1 {
        sel.code = Some(codes[0].to_owned());
    } else if !codes.is_empty() {
        sel.code_in = s_vec(codes);
    }
    ResourceRule {
        selector: sel,
        default_meta_profile: profile,
        default_id_pattern: id_pat.map(ToOwned::to_owned),
        defaults: defaults.into_iter().map(|(k, v)| (k.to_owned(), v)).collect(),
        ..Default::default()
    }
}

fn with_slices(mut rule: ResourceRule, slices: Vec<(&str, Value)>) -> ResourceRule {
    rule.slice_defaults = slices.into_iter().map(|(k, v)| (k.to_owned(), v)).collect();
    rule
}

fn with_nested(mut rule: ResourceRule, nested: Vec<(&str, Value)>) -> ResourceRule {
    rule.nested_defaults = nested.into_iter().map(|(k, v)| (k.to_owned(), v)).collect();
    rule
}

fn make_sys(uri: &str, pairs: &[(&str, &str)]) -> VocabSystem {
    VocabSystem::from_concepts(uri.to_owned(), concepts_from_pairs(pairs))
}

/// Extract all `(system_uri, codes)` from an imported `VocabObj` for Tier-1 `hot_ordinals` compilation.
fn vocab_system_code_lists(vocab: &VocabObj) -> Result<Vec<(String, Vec<String>)>> {
    let mut out = Vec::with_capacity(vocab.systems.len());
    for sys in &vocab.systems {
        let codes: Vec<String> = sys.decode_concepts()?.into_iter().map(|c| c.code).collect();
        if !codes.is_empty() {
            out.push((sys.uri.clone(), codes));
        }
    }
    Ok(out)
}

fn compile_hot_from_owned(
    shared: &SharedAssets,
    cs_slugs: &[&str],
    extra_vocabs: &[VocabObj],
    owned: &[(String, Vec<String>)],
) -> Result<BTreeMap<String, Vec<u32>>> {
    let refs_inner: Vec<Vec<&str>> = owned
        .iter()
        .map(|(_, cs)| cs.iter().map(String::as_str).collect())
        .collect();
    let pairs: Vec<(&str, &[&str])> = owned
        .iter()
        .zip(refs_inner.iter())
        .map(|((u, _), cs)| (u.as_str(), cs.as_slice()))
        .collect();
    shared.compile_hot_ordinals(cs_slugs, extra_vocabs, &pairs)
}

fn push_cc_table(
    tables: &mut BTreeMap<String, BTreeMap<String, Value>>,
    table_rules: &mut Vec<TableRule>,
    rule_id: &str,
    table_name: &str,
    entries: &[(&str, &str, &str, &str)],
) {
    let mut tbl = BTreeMap::new();
    let mut order = Vec::with_capacity(entries.len());
    for &(key, sys, code, disp) in entries {
        tbl.insert(
            key.to_owned(),
            json!({ "system": sys, "code": code, "display": disp }),
        );
        order.push(key.to_owned());
    }
    tables.insert(table_name.to_owned(), tbl);
    table_rules.push(TableRule {
        id: rule_id.to_owned(),
        target_type: "CodeableConcept".into(),
        table: table_name.to_owned(),
        key_order: order,
        template: json!({
            "coding": [{ "system": "{{system}}", "code": "{{code}}", "display": "{{display}}" }]
        }),
    });
}

fn push_cc_text_table(
    tables: &mut BTreeMap<String, BTreeMap<String, Value>>,
    table_rules: &mut Vec<TableRule>,
    rule_id: &str,
    table_name: &str,
    entries: &[(&str, &str, &str, &str, &str)],
) {
    let mut tbl = BTreeMap::new();
    let mut order = Vec::with_capacity(entries.len());
    for &(key, sys, code, disp, text) in entries {
        tbl.insert(
            key.to_owned(),
            json!({ "system": sys, "code": code, "display": disp, "text": text }),
        );
        order.push(key.to_owned());
    }
    tables.insert(table_name.to_owned(), tbl);
    table_rules.push(TableRule {
        id: rule_id.to_owned(),
        target_type: "CodeableConcept".into(),
        table: table_name.to_owned(),
        key_order: order,
        template: json!({
            "coding": [{ "system": "{{system}}", "code": "{{code}}", "display": "{{display}}" }],
            "text": "{{text}}"
        }),
    });
}

// ===========================================================================
// 1. `cied-implant` — CardX CIED / IEEE 11073-10103 MDC
// ===========================================================================

const CIED_PROF: &str = "https://lab.smarthealth.cards/StructureDefinition/shc2-cied-implant-";
const CIED_BUNDLE: &str = "https://lab.smarthealth.cards/StructureDefinition/shc2-cied-implant-bundle";
const SYS_CIED: &str = "https://lab.smarthealth.cards/CodeSystem/cied-implant";

fn build_cied_vocab() -> VocabObj {
    let snomed_pairs: &[(&str, &str)] = &[
        ("14106009", "Cardiac pacemaker"),
        ("72506001", "Implantable defibrillator"),
        ("704707009", "Cardiac resynchronization therapy implantable defibrillator"),
        ("704708004", "Cardiac resynchronization therapy implantable pacemaker"),
        ("1204291003", "Leadless implantable cardiac pacemaker"),
        ("1236894001", "Subcutaneous implantable cardioverter defibrillator"),
        ("470646006", "Implantable cardiac monitor"),
        ("363698007", "Finding site"),
        ("78904004", "Chest wall structure"),
        ("818983003", "Abdomen"),
        ("53085002", "Right cardiac ventricular structure"),
        ("360129009", "Cardiac pacemaker lead"),
        ("705939002", "Internal defibrillator electrode"),
    ];

    let mdc_pairs: &[(&str, &str)] = &[
        ("720901", "MDC_IDC_DEV_IMPLANT_DT"),
        ("720964", "MDC_IDC_LEAD_IMPLANT_DT"),
        ("720965", "MDC_IDC_LEAD_POLARITY_TYPE"),
        ("720966", "MDC_IDC_LEAD_LOCATION"),
        ("720970", "MDC_IDC_LEAD_CONNECTION_STATUS"),
        ("721280", "MDC_IDC_MSMT_BATTERY_STATUS"),
        ("721472", "MDC_IDC_MSMT_BATTERY_REMAINING_LONGEVITY"),
        ("721536", "MDC_IDC_MSMT_BATTERY_REMAINING_PERCENTAGE"),
        ("722051", "MDC_IDC_MSMT_LEADCHNL_RA_SENSING_INTR_AMPL_MEAN"),
        ("722055", "MDC_IDC_MSMT_LEADCHNL_RV_SENSING_INTR_AMPL_MEAN"),
        ("722063", "MDC_IDC_MSMT_LEADCHNL_LV_SENSING_INTR_AMPL_MEAN"),
        ("722067", "MDC_IDC_MSMT_LEADCHNL_MIXED_SENSING_INTR_AMPL_MEAN"),
        ("722176", "MDC_IDC_MSMT_LEADCHNL_RA_PACING_THRESHOLD_AMPLITUDE"),
        ("722177", "MDC_IDC_MSMT_LEADCHNL_RV_PACING_THRESHOLD_AMPLITUDE"),
        ("722179", "MDC_IDC_MSMT_LEADCHNL_LV_PACING_THRESHOLD_AMPLITUDE"),
        ("722180", "MDC_IDC_MSMT_LEADCHNL_MIXED_PACING_THRESHOLD_AMPLITUDE"),
        ("722432", "MDC_IDC_MSMT_LEADCHNL_RA_IMPEDANCE_VALUE"),
        ("722433", "MDC_IDC_MSMT_LEADCHNL_RV_IMPEDANCE_VALUE"),
        ("722435", "MDC_IDC_MSMT_LEADCHNL_LV_IMPEDANCE_VALUE"),
        ("722436", "MDC_IDC_MSMT_LEADCHNL_MIXED_IMPEDANCE_VALUE"),
        ("729472", "MDC_IDC_SET_MAGNET_RESP"),
        ("730752", "MDC_IDC_SET_BRADY_MODE"),
        ("730880", "MDC_IDC_SET_BRADY_LOWRATE"),
        ("731136", "MDC_IDC_SET_BRADY_MAX_TRACKING_RATE"),
        ("731200", "MDC_IDC_SET_BRADY_MAX_SENSOR_RATE"),
        ("737696", "MDC_IDC_STAT_AT_BURDEN_PERCENT"),
        ("737824", "MDC_IDC_STAT_TACHYTHERAPY_SHOCKS_DELIVERED_RECENT"),
        ("753793", "MDC_IDC_ENUM_LEAD_POLARITY_TYPE_UNI"),
        ("753794", "MDC_IDC_ENUM_LEAD_POLARITY_TYPE_BI"),
        ("753796", "MDC_IDC_ENUM_LEAD_POLARITY_TYPE_QUAD"),
        ("753858", "MDC_IDC_ENUM_LEAD_LOCATION_CHAMBER_LV"),
        ("753859", "MDC_IDC_ENUM_LEAD_LOCATION_CHAMBER_RA"),
        ("753860", "MDC_IDC_ENUM_LEAD_LOCATION_CHAMBER_RV"),
        ("753985", "MDC_IDC_ENUM_LEAD_STATUS_Connected"),
        ("753986", "MDC_IDC_ENUM_LEAD_STATUS_Abandoned"),
        ("754113", "MDC_IDC_ENUM_BATTERY_STATUS_BOS"),
        ("754114", "MDC_IDC_ENUM_BATTERY_STATUS_EOS"),
        ("754115", "MDC_IDC_ENUM_BATTERY_STATUS_RRT"),
        ("754753", "MDC_IDC_ENUM_BRADY_MODE_AAI"),
        ("754754", "MDC_IDC_ENUM_BRADY_MODE_AAIR"),
        ("754760", "MDC_IDC_ENUM_BRADY_MODE_DDD"),
        ("754761", "MDC_IDC_ENUM_BRADY_MODE_DDDR"),
        ("754762", "MDC_IDC_ENUM_BRADY_MODE_DDI"),
        ("754764", "MDC_IDC_ENUM_BRADY_MODE_DOO"),
        ("754771", "MDC_IDC_ENUM_BRADY_MODE_VOO"),
        ("754773", "MDC_IDC_ENUM_BRADY_MODE_VVI"),
        ("754774", "MDC_IDC_ENUM_BRADY_MODE_VVIR"),
        ("754780", "MDC_IDC_ENUM_BRADY_MODE_ODO"),
    ];

    let cied_pairs: &[(&str, &str)] = &[
        ("chamber-his-bundle", "His bundle"),
        ("chamber-lbbap", "Left bundle branch area"),
        ("chamber-subcutaneous", "Subcutaneous"),
        ("lead-channel-measurements", "Lead channel electrical measurements"),
        ("lead-function-sensing-only", "Sensing-only lead"),
        ("lead-impedance", "Lead impedance"),
        ("lead-pacing-threshold", "Pacing capture threshold"),
        ("lead-sensing-amplitude", "Intrinsic sensing amplitude"),
        ("lead-status-capped", "Capped"),
        ("lead-status-extracted", "Extracted"),
        ("lead-status-unknown", "Unknown"),
        ("magnet-async-pacing", "Asynchronous pacing"),
        ("magnet-monitor-only", "Monitor only"),
        ("magnet-off", "Magnet response off"),
        ("magnet-tachy-inhibit", "Tachycardia therapy inhibited"),
        ("mr-conditional", "MR Conditional"),
        ("mr-safe", "MR Safe"),
        ("mr-unsafe", "MR Unsafe"),
        ("mri-abandoned-leads-present", "Abandoned leads present"),
        ("mri-max-static-field", "Maximum static magnetic field strength"),
        ("mri-max-whole-body-sar", "Maximum whole-body SAR"),
        ("mri-mode-required", "MRI programming mode required"),
        ("mri-safety-status", "MRI safety status"),
        ("mri-safety-unknown", "MRI Safety Information Unknown"),
        ("mri-whole-body-allowed", "Whole-body MRI scan allowed"),
        ("pacemaker-dependent", "Pacemaker dependent"),
        ("pacing-mode-crt-ddd", "CRT-DDD"),
        ("pacing-mode-crt-dddr", "CRT-DDDR"),
        ("polarity-integrated-bipolar", "Integrated bipolar"),
        ("site-abdominal", "Abdominal"),
        ("site-intracardiac-rv", "Intracardiac right ventricle"),
        ("site-left-midaxillary", "Left midaxillary"),
        ("site-left-pectoral", "Left pectoral"),
        ("site-right-pectoral", "Right pectoral"),
        ("vf-detection-zone-rate", "VF detection zone rate"),
        ("vt-detection-zone-rate", "VT detection zone rate"),
    ];

    let loinc_pairs: &[(&str, &str)] = &[
        ("11524-6", "EKG study"),
        ("18745-0", "Cardiac electrophysiology study"),
        ("8867-4", "Heart rate"),
    ];

    let mut hot_weights = BTreeMap::new();
    hot_weights.insert(
        SYS_MDC.into(),
        mdc_pairs.iter().map(|&(c, _)| (c.to_owned(), 2048)).collect(),
    );
    hot_weights.insert(
        SYS_SNOMED.into(),
        snomed_pairs.iter().map(|&(c, _)| (c.to_owned(), 2048)).collect(),
    );
    hot_weights.insert(
        SYS_CIED.into(),
        cied_pairs.iter().map(|&(c, _)| (c.to_owned(), 2048)).collect(),
    );
    hot_weights.insert(
        SYS_UCUM.into(),
        u16_map(&[
            ("T", 2048), ("W/kg", 2048), ("/min", 2048), ("%", 2048),
            ("a", 2048), ("1", 2048), ("Ohm", 2048), ("V", 2048), ("mV", 2048),
        ]),
    );
    hot_weights.insert(
        SYS_OBS_CAT.into(),
        u16_map(&[("exam", 2048), ("procedure", 2048), ("vital-signs", 1024)]),
    );

    VocabObj {
        id: "cied-implant-vocab-v1".into(),
        exact_uris: s_vec(&[
            SYS_MDC,
            SYS_CIED,
            SYS_OBS_CAT,
            "http://hl7.org/fhir/us/core/StructureDefinition/us-core-implantable-device",
            "http://hl7.org/fhir/us/core/StructureDefinition/us-core-patient",
            "http://hl7.org/fhir/us/core/StructureDefinition/us-core-organization",
            CIED_BUNDLE,
            "https://lab.smarthealth.cards/StructureDefinition/shc2-cied-implant-patient",
            "https://lab.smarthealth.cards/StructureDefinition/shc2-cied-implant-generator",
            "https://lab.smarthealth.cards/StructureDefinition/shc2-cied-implant-lead",
            "https://lab.smarthealth.cards/StructureDefinition/shc2-cied-implant-organization",
            "https://lab.smarthealth.cards/StructureDefinition/shc2-cied-implant-practitioner",
            "https://lab.smarthealth.cards/StructureDefinition/shc2-cied-implant-mri-safety",
            "https://lab.smarthealth.cards/StructureDefinition/shc2-cied-implant-settings",
            "https://lab.smarthealth.cards/StructureDefinition/shc2-cied-implant-pacemaker-dependence",
            "https://lab.smarthealth.cards/StructureDefinition/shc2-cied-implant-battery",
            "https://lab.smarthealth.cards/StructureDefinition/shc2-cied-implant-lead-measurement",
        ]),
        url_prefixes: s_vec(&[
            CIED_PROF,
            "http://hl7.org/fhir/us/core/StructureDefinition/",
            "http://hl7.org/fhir/us/cardx-cied/StructureDefinition/",
        ]),
        systems: vec![
            make_sys(SYS_CIED, cied_pairs),
            make_sys(SYS_MDC, mdc_pairs),
            make_sys(SYS_SNOMED, snomed_pairs),
            make_sys(SYS_LOINC, loinc_pairs),
        ],
        hot_weights,
        hot_lists: BTreeMap::new(),
    }
}

fn build_cied_tables() -> TableObj {
    let mut tables = BTreeMap::new();
    let mut table_rules = Vec::new();

    push_cc_table(
        &mut tables,
        &mut table_rules,
        "cied_std_cc_rule",
        "cied_std_ccs",
        &[
            ("cat_exam", SYS_OBS_CAT, "exam", "Exam"),
            ("cat_proc", SYS_OBS_CAT, "procedure", "Procedure"),
            ("finding_site", SYS_SNOMED, "363698007", "Finding site"),
            ("mdc_dev_dt", SYS_MDC, "720901", "MDC_IDC_DEV_IMPLANT_DT"),
            ("mdc_lead_dt", SYS_MDC, "720964", "MDC_IDC_LEAD_IMPLANT_DT"),
            ("mdc_lead_pol", SYS_MDC, "720965", "MDC_IDC_LEAD_POLARITY_TYPE"),
            ("mdc_lead_loc", SYS_MDC, "720966", "MDC_IDC_LEAD_LOCATION"),
            ("mdc_lead_stat", SYS_MDC, "720970", "MDC_IDC_LEAD_CONNECTION_STATUS"),
            ("mdc_batt_stat", SYS_MDC, "721280", "MDC_IDC_MSMT_BATTERY_STATUS"),
            ("mdc_batt_long", SYS_MDC, "721472", "MDC_IDC_MSMT_BATTERY_REMAINING_LONGEVITY"),
            ("mdc_batt_pct", SYS_MDC, "721536", "MDC_IDC_MSMT_BATTERY_REMAINING_PERCENTAGE"),
            ("mdc_mag_resp", SYS_MDC, "729472", "MDC_IDC_SET_MAGNET_RESP"),
            ("mdc_brady_mode", SYS_MDC, "730752", "MDC_IDC_SET_BRADY_MODE"),
            ("mdc_low_rate", SYS_MDC, "730880", "MDC_IDC_SET_BRADY_LOWRATE"),
            ("mdc_mtr", SYS_MDC, "731136", "MDC_IDC_SET_BRADY_MAX_TRACKING_RATE"),
            ("mdc_msr", SYS_MDC, "731200", "MDC_IDC_SET_BRADY_MAX_SENSOR_RATE"),
            ("mdc_at_burden", SYS_MDC, "737696", "MDC_IDC_STAT_AT_BURDEN_PERCENT"),
            ("mdc_shocks", SYS_MDC, "737824", "MDC_IDC_STAT_TACHYTHERAPY_SHOCKS_DELIVERED_RECENT"),
            ("cied_mri_stat", SYS_CIED, "mri-safety-status", "MRI safety status"),
            ("cied_mri_field", SYS_CIED, "mri-max-static-field", "Maximum static magnetic field strength"),
            ("cied_mri_wb", SYS_CIED, "mri-whole-body-allowed", "Whole-body MRI scan allowed"),
            ("cied_mri_sar", SYS_CIED, "mri-max-whole-body-sar", "Maximum whole-body SAR"),
            ("cied_mri_mode", SYS_CIED, "mri-mode-required", "MRI programming mode required"),
            ("cied_mri_aband", SYS_CIED, "mri-abandoned-leads-present", "Abandoned leads present"),
            ("cied_vt_rate", SYS_CIED, "vt-detection-zone-rate", "VT detection zone rate"),
            ("cied_vf_rate", SYS_CIED, "vf-detection-zone-rate", "VF detection zone rate"),
            ("cied_pm_dep", SYS_CIED, "pacemaker-dependent", "Pacemaker dependent"),
            ("cied_lead_meas", SYS_CIED, "lead-channel-measurements", "Lead channel electrical measurements"),
        ],
    );

    push_cc_text_table(
        &mut tables,
        &mut table_rules,
        "cied_text_cc_rule",
        "cied_text_ccs",
        &[
            ("dev_pm", SYS_SNOMED, "14106009", "Cardiac pacemaker", "Cardiac pacemaker"),
            ("dev_icd", SYS_SNOMED, "72506001", "Implantable defibrillator", "Implantable cardioverter-defibrillator (ICD)"),
            ("dev_crtd", SYS_SNOMED, "704707009", "Cardiac resynchronization therapy implantable defibrillator", "Cardiac resynchronization therapy defibrillator (CRT-D)"),
            ("dev_crtp", SYS_SNOMED, "704708004", "Cardiac resynchronization therapy implantable pacemaker", "Cardiac resynchronization therapy pacemaker (CRT-P)"),
            ("dev_leadless", SYS_SNOMED, "1204291003", "Leadless implantable cardiac pacemaker", "Leadless cardiac pacemaker"),
            ("dev_sicd", SYS_SNOMED, "1236894001", "Subcutaneous implantable cardioverter defibrillator", "Subcutaneous implantable cardioverter-defibrillator (S-ICD)"),
            ("dev_ilr", SYS_SNOMED, "470646006", "Implantable cardiac monitor", "Implantable loop recorder (ILR)"),
            ("lead_pacing", SYS_SNOMED, "360129009", "Cardiac pacemaker lead", "Pacing and sensing lead"),
            ("lead_defib", SYS_SNOMED, "705939002", "Internal defibrillator electrode", "Defibrillation lead"),
            ("mri_cond", SYS_CIED, "mr-conditional", "MR Conditional", "MR Conditional"),
            ("mri_unsafe", SYS_CIED, "mr-unsafe", "MR Unsafe", "MR Unsafe"),
            ("mri_unk", SYS_CIED, "mri-safety-unknown", "MRI Safety Information Unknown", "MRI Safety Information Unknown"),
            ("mri_safe", SYS_CIED, "mr-safe", "MR Safe", "MR Safe"),
            ("ch_ra", SYS_MDC, "753859", "MDC_IDC_ENUM_LEAD_LOCATION_CHAMBER_RA", "Right atrium (RA)"),
            ("ch_rv", SYS_MDC, "753860", "MDC_IDC_ENUM_LEAD_LOCATION_CHAMBER_RV", "Right ventricle (RV)"),
            ("ch_lv", SYS_MDC, "753858", "MDC_IDC_ENUM_LEAD_LOCATION_CHAMBER_LV", "Left ventricle / coronary sinus (LV)"),
            ("ls_conn", SYS_MDC, "753985", "MDC_IDC_ENUM_LEAD_STATUS_Connected", "active"),
            ("ls_aband", SYS_MDC, "753986", "MDC_IDC_ENUM_LEAD_STATUS_Abandoned", "abandoned"),
            ("pol_bi", SYS_MDC, "753794", "MDC_IDC_ENUM_LEAD_POLARITY_TYPE_BI", "bipolar"),
            ("pol_uni", SYS_MDC, "753793", "MDC_IDC_ENUM_LEAD_POLARITY_TYPE_UNI", "unipolar"),
            ("pol_quad", SYS_MDC, "753796", "MDC_IDC_ENUM_LEAD_POLARITY_TYPE_QUAD", "quadripolar"),
            ("pm_ddd", SYS_MDC, "754760", "MDC_IDC_ENUM_BRADY_MODE_DDD", "DDD"),
            ("pm_dddr", SYS_MDC, "754761", "MDC_IDC_ENUM_BRADY_MODE_DDDR", "DDDR"),
            ("pm_vvi", SYS_MDC, "754773", "MDC_IDC_ENUM_BRADY_MODE_VVI", "VVI"),
            ("pm_vvir", SYS_MDC, "754774", "MDC_IDC_ENUM_BRADY_MODE_VVIR", "VVIR"),
            ("pm_crt_ddd", SYS_CIED, "pacing-mode-crt-ddd", "CRT-DDD", "CRT-DDD"),
            ("pm_crt_dddr", SYS_CIED, "pacing-mode-crt-dddr", "CRT-DDDR", "CRT-DDDR"),
            ("batt_bos", SYS_MDC, "754113", "MDC_IDC_ENUM_BATTERY_STATUS_BOS", "BOS (OK)"),
            ("batt_rrt", SYS_MDC, "754115", "MDC_IDC_ENUM_BATTERY_STATUS_RRT", "ERI / RRT"),
            ("batt_eos", SYS_MDC, "754114", "MDC_IDC_ENUM_BATTERY_STATUS_EOS", "EOL / EOS"),
        ],
    );

    TableObj {
        id: "cied-implant-tables-v1".into(),
        tables,
        table_rules,
    }
}

fn build_cied_prior(hot_ordinals: BTreeMap<String, Vec<u32>>) -> PriorObj {
    let mut presence_p0 = u16_map(&[
        ("any:Bundle.type", 2048),
        ("any:Bundle.entry", 2048),
        ("any:Bundle.entry.fullUrl", 2048),
        ("any:Bundle.entry.resource", 2048),
        ("any:Resource.id", 4096),
        ("any:Resource.meta", 4096),
        ("any:Meta.profile", 2048),
        ("any:Device.status", 2048),
        ("any:Device.manufacturer", 4096),
        ("any:Device.serialNumber", 4096),
        ("any:Device.modelNumber", 4096),
        ("any:Device.type", 2048),
        ("any:Device.patient", 2048),
        ("any:Device.property", 4096),
        ("any:Observation.status", 2048),
        ("any:Observation.code", 2048),
        ("any:Observation.subject", 2048),
        ("any:Observation.device", 4096),
        ("any:Observation.component", 8192),
        ("any:Quantity.value", 2048),
        ("any:Quantity.unit", 2048),
        ("any:Quantity.system", 2048),
        ("any:Quantity.code", 2048),
    ]);
    for &(td, els) in &[
        ("Device", &["definition", "statusReason", "deviceName", "partNumber", "specialization", "version", "contact", "location", "url", "note", "safety"][..]),
        ("Observation", &["basedOn", "partOf", "focus", "encounter", "issued", "dataAbsentReason", "method", "specimen", "derivedFrom", "referenceRange"][..]),
        ("Patient", &["active", "telecom", "address", "maritalStatus", "multipleBirth", "photo", "contact", "communication", "generalPractitioner", "managingOrganization", "link"][..]),
        ("Organization", &["type", "alias", "address", "partOf", "contact", "endpoint"][..]),
        ("Practitioner", &["active", "address", "gender", "birthDate", "photo", "qualification", "communication"][..]),
    ] {
        for &el in els {
            presence_p0.insert(format!("any:{td}.{el}"), 61440);
        }
    }

    let mut enum_weights = BTreeMap::new();
    enum_weights.insert("Bundle.type".into(), u16_map(&[("collection", 64), ("document", 8)]));
    enum_weights.insert("Device.status".into(), u16_map(&[("active", 64), ("inactive", 16), ("unknown", 4)]));
    enum_weights.insert("Observation.status".into(), u16_map(&[("final", 64), ("preliminary", 4), ("amended", 4)]));
    enum_weights.insert("Patient.gender".into(), u16_map(&[("male", 32), ("female", 32), ("other", 4), ("unknown", 4)]));

    let text_dict = [
        CIED_PROF,
        SYS_CIED,
        SYS_MDC,
        "http://hl7.org/fhir/us/cardx-cied/StructureDefinition/",
        "MDC_IDC_",
        "MR Conditional",
        "MR Unsafe",
        "Pacemaker",
        "Implantable",
        "Cardiac resynchronization therapy",
        "Right atrium (RA)",
        "Right ventricle (RV)",
        "Left ventricle / coronary sinus (LV)",
    ]
    .join("\n")
        + "\n";

    PriorObj {
        id: "cied-implant-prior-v1".into(),
        presence_p0,
        enum_weights,
        hot_ordinals,
        text_dict_chunks: vec![text_dict],
        ..Default::default()
    }
}

fn build_cied_view() -> ViewObj {
    let mut roles = BTreeMap::new();
    roles.insert("patient".into(), role("Patient"));
    roles.insert("generator".into(), role("Device"));
    roles.insert("organization".into(), role("Organization"));
    roles.insert("practitioner".into(), role("Practitioner"));

    let mut bundle_defaults = BTreeMap::new();
    bundle_defaults.insert("type".into(), json!("collection"));
    bundle_defaults.insert("metaProfile".into(), json!(CIED_BUNDLE));

    let closed = ViewProfile {
        id: "shc2-cied-implant-closed-v1".into(),
        match_rule: MatchRule {
            bundle_profile: Some(CIED_BUNDLE.into()),
            ..Default::default()
        },
        roles: roles.clone(),
        bundle_defaults,
        resource_rules: vec![
            rt_rule_id("Patient", BTreeMap::new(), Some(format!("{CIED_PROF}patient")), Some("{{entry_idx}}"), vec![]),
            rt_rule_id(
                "Device",
                when_eq(&[("type", json!({ "$in": ["360129009", "705939002"] }))]),
                Some(format!("{CIED_PROF}lead")),
                Some("{{entry_idx}}"),
                vec![
                    ("status", json!("active")),
                    ("patient", json!({ "$ref": "patient" })),
                    ("parent", json!({ "$ref": "generator" })),
                ],
            ),
            rt_rule_id(
                "Device",
                BTreeMap::new(),
                Some(format!("{CIED_PROF}generator")),
                Some("{{entry_idx}}"),
                vec![
                    ("status", json!("active")),
                    ("patient", json!({ "$ref": "patient" })),
                    ("owner", json!({ "$ref": "organization" })),
                ],
            ),
            rt_rule_id(
                "Organization",
                BTreeMap::new(),
                Some(format!("{CIED_PROF}organization")),
                Some("{{entry_idx}}"),
                vec![("active", json!(true))],
            ),
            rt_rule_id(
                "Practitioner",
                BTreeMap::new(),
                Some(format!("{CIED_PROF}practitioner")),
                Some("{{entry_idx}}"),
                vec![],
            ),
            with_nested(
                code_rule(
                    "Observation",
                    &["mri-safety-status"],
                    Some(format!("{CIED_PROF}mri-safety")),
                    Some("{{entry_idx}}"),
                    vec![
                        ("status", json!("final")),
                        ("subject", json!({ "$ref": "patient" })),
                        ("performer", json!([{ "$ref": "practitioner" }])),
                        ("device", json!({ "$ref": "generator" })),
                    ],
                ),
                vec![("component.valueQuantity", json!({ "system": SYS_UCUM }))],
            ),
            with_nested(
                code_rule(
                    "Observation",
                    &["730752"],
                    Some(format!("{CIED_PROF}settings")),
                    Some("{{entry_idx}}"),
                    vec![
                        ("status", json!("final")),
                        ("subject", json!({ "$ref": "patient" })),
                        ("performer", json!([{ "$ref": "practitioner" }])),
                        ("device", json!({ "$ref": "generator" })),
                    ],
                ),
                vec![("component.valueQuantity", json!({ "system": SYS_UCUM }))],
            ),
            code_rule(
                "Observation",
                &["pacemaker-dependent"],
                Some(format!("{CIED_PROF}pacemaker-dependence")),
                Some("{{entry_idx}}"),
                vec![
                    ("status", json!("final")),
                    ("category", cat_json(SYS_OBS_CAT, "exam", "Exam")),
                    ("subject", json!({ "$ref": "patient" })),
                    ("performer", json!([{ "$ref": "practitioner" }])),
                    ("device", json!({ "$ref": "generator" })),
                ],
            ),
            with_nested(
                code_rule(
                    "Observation",
                    &["721280"],
                    Some(format!("{CIED_PROF}battery")),
                    Some("{{entry_idx}}"),
                    vec![
                        ("status", json!("final")),
                        ("subject", json!({ "$ref": "patient" })),
                        ("performer", json!([{ "$ref": "practitioner" }])),
                        ("device", json!({ "$ref": "generator" })),
                    ],
                ),
                vec![("component.valueQuantity", json!({ "system": SYS_UCUM }))],
            ),
            with_nested(
                code_rule(
                    "Observation",
                    &["lead-channel-measurements"],
                    Some(format!("{CIED_PROF}lead-measurement")),
                    Some("{{entry_idx}}"),
                    vec![
                        ("status", json!("final")),
                        ("subject", json!({ "$ref": "patient" })),
                        ("performer", json!([{ "$ref": "practitioner" }])),
                        ("device", json!({ "$ref": "generator" })),
                    ],
                ),
                vec![("component.valueQuantity", json!({ "system": SYS_UCUM }))],
            ),
            rt_rule_id(
                "Observation",
                BTreeMap::new(),
                None,
                Some("{{entry_idx}}"),
                vec![
                    ("status", json!("final")),
                    ("subject", json!({ "$ref": "patient" })),
                    ("performer", json!([{ "$ref": "practitioner" }])),
                    ("device", json!({ "$ref": "generator" })),
                ],
            ),
        ],
        ..Default::default()
    };

    let open_world = ViewProfile {
        id: "cied-implant-open-world-v1".into(),
        match_rule: MatchRule { always: true, ..Default::default() },
        roles,
        resource_rules: vec![
            rt_rule("Device", BTreeMap::new(), None, vec![
                ("status", json!("active")),
                ("patient", json!({ "$ref": "patient" })),
            ]),
            rt_rule("Observation", BTreeMap::new(), None, vec![
                ("status", json!("final")),
                ("subject", json!({ "$ref": "patient" })),
                ("device", json!({ "$ref": "generator" })),
            ]),
            rt_rule("Organization", BTreeMap::new(), None, vec![("active", json!(true))]),
        ],
        ..Default::default()
    };

    ViewObj {
        id: "cied-implant-view-v1".into(),
        profiles: vec![closed, open_world],
    }
}

fn register_cied_implant(
    store: &mut MerkleStore,
    shared: &SharedAssets,
    manifests: &mut BTreeMap<String, Sha256Hash>,
    overlay_objects: &mut BTreeMap<String, Vec<(&'static str, Sha256Hash)>>,
) -> Result<()> {
    let cs_slugs = ["iso-11073-mdc", "loinc", "ucum", "snomed-ct-int"];
    let vocab_obj = build_cied_vocab();
    let owned_codes = vocab_system_code_lists(&vocab_obj)?;
    let hot_ords = compile_hot_from_owned(shared, &cs_slugs, std::slice::from_ref(&vocab_obj), &owned_codes)?;

    let v_h = store.put_vocab(&vocab_obj)?;
    let p_h = store.put_prior(&build_cied_prior(hot_ords))?;
    let t_h = store.put_table(&build_cied_tables())?;
    let vw_h = store.put_view(&build_cied_view())?;
    let m_h = shared.put_domain_manifest(
        store,
        "cied-implant-v1",
        &cs_slugs,
        &[v_h],
        &[p_h],
        &[t_h],
        &[vw_h],
    )?;
    manifests.insert("cied-implant".into(), m_h);
    overlay_objects.insert(
        "cied-implant".into(),
        vec![("vocab", v_h), ("prior", p_h), ("table", t_h), ("view", vw_h), ("manifest", m_h)],
    );
    Ok(())
}

// ===========================================================================
// 2. `adi-polst` — PACIO ADI 2.0 / National POLST
// ===========================================================================

const ADI_PROF: &str = "https://lab.smarthealth.cards/StructureDefinition/shc2-adi-polst-";
const ADI_BUNDLE: &str = "https://lab.smarthealth.cards/StructureDefinition/shc2-adi-polst-bundle";
const PACIO_PROF: &str = "http://hl7.org/fhir/us/pacio-adi/StructureDefinition/";
const SYS_ADI_PREF_CAT: &str = "http://hl7.org/fhir/us/pacio-adi/CodeSystem/ADIPreferenceCategoryCS";
const SYS_V2_0360: &str = "http://terminology.hl7.org/CodeSystem/v2-0360";
const SYS_DATA_OP: &str = "http://terminology.hl7.org/CodeSystem/v3-DataOperation";
const SYS_DOC_COMP: &str = "http://terminology.hl7.org/CodeSystem/v3-DocumentCompletion";
const SYS_PROV_PART: &str = "http://terminology.hl7.org/CodeSystem/provenance-participant-type";
const SYS_ASTM_SIG: &str = "urn:iso-astm:E1762-95:2013";

fn build_adi_vocab(repo_root: &Path) -> Result<VocabObj> {
    let tpk_path = repo_root.join("assets/merkle-inputs/domains/pacio-adi.tpk.br");
    let mut vocab = import_tpk2_to_vocab(&tpk_path, "adi-polst-vocab-v1")?;

    vocab.exact_uris = s_vec(&[
        "http://hl7.org/fhir/us/pacio-adi/StructureDefinition/adi-document-revoke-status",
        "http://hl7.org/fhir/us/pacio-adi/StructureDefinition/adi-enclosedPrecondition-extension",
        "http://hl7.org/fhir/us/pacio-adi/StructureDefinition/adi-participant-extension",
        SYS_ADI_PREF_CAT,
        "urn:ietf:rfc:3986",
        SYS_ASTM_SIG,
        SYS_US_NPI,
        ADI_BUNDLE,
        "https://lab.smarthealth.cards/StructureDefinition/shc2-adi-polst-composition",
        "https://lab.smarthealth.cards/StructureDefinition/shc2-adi-polst-patient",
        "https://lab.smarthealth.cards/StructureDefinition/shc2-adi-polst-proxy",
        "https://lab.smarthealth.cards/StructureDefinition/shc2-adi-polst-consent",
        "https://lab.smarthealth.cards/StructureDefinition/shc2-adi-polst-order",
        "https://lab.smarthealth.cards/StructureDefinition/shc2-adi-polst-preference-observation",
        "https://lab.smarthealth.cards/StructureDefinition/shc2-adi-polst-goal",
        "https://lab.smarthealth.cards/StructureDefinition/shc2-adi-polst-practitioner",
        "https://lab.smarthealth.cards/StructureDefinition/shc2-adi-polst-provenance",
    ]);
    vocab.url_prefixes = s_vec(&[
        ADI_PROF,
        PACIO_PROF,
        "http://hl7.org/fhir/us/pacio-adi/CodeSystem/",
    ]);

    for sys in &vocab.systems {
        let codes = sys.decode_concepts()?;
        let wm: BTreeMap<String, u16> = codes.into_iter().map(|c| (c.code, 2048)).collect();
        if !wm.is_empty() {
            vocab.hot_weights.insert(sys.uri.clone(), wm);
        }
    }
    Ok(vocab)
}

fn build_adi_tables() -> TableObj {
    let mut tables = BTreeMap::new();
    let mut table_rules = Vec::new();

    push_cc_table(
        &mut tables,
        &mut table_rules,
        "adi_std_cc_rule",
        "adi_std_ccs",
        &[
            ("doc_polst", SYS_LOINC, "100821-8", "National POLST form: portable medical order panel"),
            ("doc_adi", SYS_LOINC, "42348-3", "Advance Healthcare Directives"),
            ("sec_pmo", SYS_LOINC, "93037-0", "Portable Medical Order Form"),
            ("sec_agent", SYS_LOINC, "81335-2", "Patient Healthcare agent"),
            ("sec_pref", SYS_LOINC, "81337-8", "Patient Goals, preferences, and priorities upon death"),
            ("ord_cpr_cat", SYS_LOINC, "100822-6", "Cardiopulmonary resuscitation orders"),
            ("ord_med_cat", SYS_LOINC, "100823-4", "Initial portable medical treatment orders"),
            ("ord_nutr_cat", SYS_LOINC, "100825-9", "Medically assisted nutrition orders"),
            ("ord_full", SYS_LOINC, "LA33473-2", "Full treatments"),
            ("ord_sel", SYS_LOINC, "LA33474-0", "Selective treatments"),
            ("ord_cmft", SYS_LOINC, "LA33475-7", "Comfort-focused treatments"),
            ("pref_organ", SYS_LOINC, "75781-5", "Thoughts on organ and tissue donations Narrative - Reported"),
            ("pref_autopsy", SYS_LOINC, "75782-3", "Thoughts regarding autopsy Narrative - Reported"),
            ("pref_loc", SYS_LOINC, "75780-7", "Preferred location to spend final days if possible to choose Narrative - Reported"),
            ("pref_relig", SYS_LOINC, "81364-2", "Religious or cultural beliefs Narrative - Reported"),
            ("goal_cat", SYS_LOINC, "87528-6", "Personal health goal"),
            ("pref_cat_cs", SYS_ADI_PREF_CAT, "care-experience-preference", "Care experience preference"),
            ("scope_adr", SYS_CONSENT_SCOPE, "adr", "Advanced Care Directive"),
            ("sct_for_resus", SYS_SNOMED, "304252001", "For resuscitation"),
            ("sct_dnr", SYS_SNOMED, "304253006", "Not for resuscitation"),
            ("sct_comfort", SYS_SNOMED, "133918004", "Comfort measures"),
            ("sct_intub", SYS_SNOMED, "112798008", "Insertion of endotracheal tube"),
            ("sct_enteral", SYS_SNOMED, "229912004", "Enteral feeding"),
            ("sct_iv", SYS_SNOMED, "281800008", "Intravenous fluid replacement"),
            ("sct_abx", SYS_SNOMED, "281789004", "Antibiotic therapy"),
            ("sct_transfer", SYS_SNOMED, "19712007", "Patient transfer, to another health care facility"),
            ("sct_donor", SYS_SNOMED, "105461009", "Organ donor"),
            ("sct_no_donor", SYS_SNOMED, "161034004", "Not willing to be a donor"),
            ("role_hpowatt", SYS_ROLE_CODE, "HPOWATT", "healthcare power of attorney"),
            ("role_sps", SYS_ROLE_CODE, "SPS", "spouse"),
            ("role_child", SYS_ROLE_CODE, "CHILD", "child"),
            ("role_prn", SYS_ROLE_CODE, "PRN", "parent"),
            ("role_sib", SYS_ROLE_CODE, "SIB", "sibling"),
            ("role_dompart", SYS_ROLE_CODE, "DOMPART", "domestic partner"),
            ("role_frnd", SYS_ROLE_CODE, "FRND", "unrelated friend"),
            ("role_powatt", SYS_ROLE_CODE, "POWATT", "power of attorney"),
            ("role_guard", SYS_ROLE_CODE, "GUARD", "guardian"),
            ("nf_oth", SYS_NULL_FLAVOR, "OTH", "other"),
            ("deg_md", SYS_V2_0360, "MD", "Doctor of Medicine"),
            ("deg_np", SYS_V2_0360, "NP", "Nurse Practitioner"),
            ("deg_pa", SYS_V2_0360, "PA", "Physician Assistant"),
            ("op_create", SYS_DATA_OP, "CREATE", "create"),
            ("doc_la", SYS_DOC_COMP, "LA", "legally authenticated"),
            ("prov_author", SYS_PROV_PART, "author", "Author"),
            ("prov_verifier", SYS_PROV_PART, "verifier", "Verifier"),
            ("prov_attester", SYS_PROV_PART, "attester", "Attester"),
        ],
    );

    let mut sig_tbl = BTreeMap::new();
    sig_tbl.insert(
        "author_sig".into(),
        json!({ "system": SYS_ASTM_SIG, "code": "1.2.840.10065.1.12.1.1", "display": "Author's Signature" }),
    );
    sig_tbl.insert(
        "verify_sig".into(),
        json!({ "system": SYS_ASTM_SIG, "code": "1.2.840.10065.1.12.1.5", "display": "Verification Signature" }),
    );
    tables.insert("adi_astm_sigs".into(), sig_tbl);
    table_rules.push(TableRule {
        id: "adi_astm_sig_coding_rule".into(),
        target_type: "Coding".into(),
        table: "adi_astm_sigs".into(),
        key_order: s_vec(&["author_sig", "verify_sig"]),
        template: json!({ "system": "{{system}}", "code": "{{code}}", "display": "{{display}}" }),
    });

    TableObj {
        id: "adi-polst-tables-v1".into(),
        tables,
        table_rules,
    }
}

fn build_adi_prior(hot_ordinals: BTreeMap<String, Vec<u32>>) -> PriorObj {
    let mut presence_p0 = u16_map(&[
        ("any:Bundle.type", 2048),
        ("any:Bundle.identifier", 4096),
        ("any:Bundle.timestamp", 4096),
        ("any:Bundle.entry", 2048),
        ("any:Composition.status", 2048),
        ("any:Composition.type", 2048),
        ("any:Composition.category", 4096),
        ("any:Composition.subject", 2048),
        ("any:Composition.date", 2048),
        ("any:Composition.author", 2048),
        ("any:Composition.title", 2048),
        ("any:Composition.section", 2048),
        ("any:Consent.status", 2048),
        ("any:Consent.scope", 2048),
        ("any:Consent.category", 2048),
        ("any:Consent.patient", 2048),
        ("any:Consent.policyRule", 2048),
        ("any:Consent.provision", 2048),
        ("any:ServiceRequest.status", 2048),
        ("any:ServiceRequest.intent", 2048),
        ("any:ServiceRequest.category", 2048),
        ("any:ServiceRequest.code", 2048),
        ("any:ServiceRequest.subject", 2048),
        ("any:RelatedPerson.active", 2048),
        ("any:RelatedPerson.patient", 2048),
        ("any:RelatedPerson.relationship", 2048),
        ("any:Goal.lifecycleStatus", 2048),
        ("any:Goal.description", 2048),
        ("any:Goal.subject", 2048),
        ("any:Provenance.target", 2048),
        ("any:Provenance.recorded", 2048),
        ("any:Provenance.activity", 2048),
        ("any:Provenance.agent", 2048),
    ]);
    for &(td, els) in &[
        ("Composition", &["encounter", "confidentiality", "custodian", "relatesTo", "event"][..]),
        ("ServiceRequest", &["instantiatesCanonical", "instantiatesUri", "basedOn", "replaces", "requisition", "priority", "quantity", "encounter", "occurrence", "asNeeded", "performerType", "performer", "locationCode", "locationReference", "reasonCode", "reasonReference", "insurance", "supportingInfo", "specimen", "bodySite", "patientInstruction", "relevantHistory"][..]),
        ("Consent", &["organization", "source", "policy", "verification"][..]),
        ("Goal", &["achievementStatus", "priority", "start", "target", "statusDate", "statusReason", "addresses", "note", "outcomeCode", "outcomeReference"][..]),
        ("RelatedPerson", &["identifier", "gender", "birthDate", "address", "photo", "period", "communication"][..]),
    ] {
        for &el in els {
            presence_p0.insert(format!("any:{td}.{el}"), 61440);
        }
    }

    let mut enum_weights = BTreeMap::new();
    enum_weights.insert("Bundle.type".into(), u16_map(&[("document", 64), ("collection", 8)]));
    enum_weights.insert("Composition.status".into(), u16_map(&[("final", 64), ("amended", 4)]));
    enum_weights.insert("Consent.status".into(), u16_map(&[("active", 64), ("draft", 4)]));
    enum_weights.insert("ServiceRequest.status".into(), u16_map(&[("active", 64), ("completed", 4)]));
    enum_weights.insert("ServiceRequest.intent".into(), u16_map(&[("order", 48), ("directive", 32)]));
    enum_weights.insert("Observation.status".into(), u16_map(&[("final", 64)]));
    enum_weights.insert("Goal.lifecycleStatus".into(), u16_map(&[("active", 48), ("accepted", 16), ("proposed", 8)]));
    enum_weights.insert("Narrative.status".into(), u16_map(&[("generated", 64), ("additional", 8)]));

    let text_dict = [
        ADI_PROF,
        PACIO_PROF,
        SYS_ADI_PREF_CAT,
        SYS_ASTM_SIG,
        "Advance Healthcare Directives",
        "Advance Healthcare Directive",
        "Portable Medical Orders (POLST)",
        "Portable Medical Orders",
        "Healthcare Agents",
        "Care Experience Preferences and Goals",
        "Advance Directive Consent and Authority",
        "Unspecified jurisdiction",
        "Priority 1: ",
        "Priority 2: ",
        "Full healthcare authority",
        "<div xmlns=\"http://www.w3.org/1999/xhtml\"><ul><li>",
        "</li><li>",
        "</li></ul></div>",
    ]
    .join("\n")
        + "\n";

    PriorObj {
        id: "adi-polst-prior-v1".into(),
        presence_p0,
        enum_weights,
        hot_ordinals,
        text_dict_chunks: vec![text_dict],
        ..Default::default()
    }
}

fn build_adi_view() -> ViewObj {
    let mut roles = BTreeMap::new();
    roles.insert("composition".into(), role("Composition"));
    roles.insert("patient".into(), role("Patient"));
    roles.insert("consent".into(), role("Consent"));
    roles.insert("practitioner".into(), role("Practitioner"));

    let mut section_templates = BTreeMap::new();
    section_templates.insert("system".into(), json!(SYS_LOINC));
    section_templates.insert(
        "sections".into(),
        json!([
            { "code": "93037-0", "display": "Portable Medical Order Form", "title": "Portable Medical Orders" },
            { "code": "81335-2", "display": "Patient Healthcare agent", "title": "Healthcare Agents" },
            { "code": "81337-8", "display": "Patient Goals, preferences, and priorities upon death", "title": "Care Experience Preferences and Goals" },
            { "code": "42348-3", "display": "Advance Healthcare Directives", "title": "Advance Directive Consent and Authority" }
        ]),
    );

    let mut bundle_defaults = BTreeMap::new();
    bundle_defaults.insert("type".into(), json!("document"));
    bundle_defaults.insert("metaProfile".into(), json!(ADI_BUNDLE));
    bundle_defaults.insert("timestampCopyFrom".into(), json!({ "role": "composition", "path": "date" }));

    let closed = ViewProfile {
        id: "shc2-adi-polst-closed-v1".into(),
        match_rule: MatchRule {
            bundle_profile: Some(ADI_BUNDLE.into()),
            ..Default::default()
        },
        roles: roles.clone(),
        section_templates: section_templates.clone(),
        bundle_defaults,
        resource_rules: vec![
            rt_rule_id(
                "Composition",
                BTreeMap::new(),
                Some(format!("{ADI_PROF}composition")),
                Some("{{entry_idx}}"),
                vec![
                    ("status", json!("final")),
                    ("category", cat_json(SYS_LOINC, "42348-3", "Advance Healthcare Directives")),
                    ("subject", json!({ "$ref": "patient" })),
                    ("author", json!([{ "reference": "resource:1" }])),
                ],
            ),
            rt_rule_id("Patient", BTreeMap::new(), Some(format!("{ADI_PROF}patient")), Some("{{entry_idx}}"), vec![]),
            rt_rule_id(
                "RelatedPerson",
                BTreeMap::new(),
                Some(format!("{ADI_PROF}proxy")),
                Some("{{entry_idx}}"),
                vec![
                    ("active", json!(true)),
                    ("patient", json!({ "$ref": "patient" })),
                ],
            ),
            with_nested(
                rt_rule_id(
                    "Consent",
                    BTreeMap::new(),
                    Some(format!("{ADI_PROF}consent")),
                    Some("{{entry_idx}}"),
                    vec![
                        ("status", json!("active")),
                        ("scope", cc_json(SYS_CONSENT_SCOPE, "adr", "Advanced Care Directive")),
                        ("patient", json!({ "$ref": "patient" })),
                        ("performer", json!([{ "reference": "resource:1" }])),
                        ("policyRule", json!({ "text": "Unspecified jurisdiction" })),
                    ],
                ),
                vec![("provision", json!({ "type": "permit" }))],
            ),
            rt_rule_id(
                "ServiceRequest",
                BTreeMap::new(),
                Some(format!("{ADI_PROF}order")),
                Some("{{entry_idx}}"),
                vec![
                    ("status", json!("active")),
                    ("intent", json!("order")),
                    ("subject", json!({ "$ref": "patient" })),
                    ("authoredOn", json!({ "$copyFromRole": { "role": "consent", "path": "dateTime" } })),
                    ("requester", json!({ "$ref": "practitioner" })),
                ],
            ),
            rt_rule_id(
                "Observation",
                BTreeMap::new(),
                Some(format!("{ADI_PROF}preference-observation")),
                Some("{{entry_idx}}"),
                vec![
                    ("status", json!("final")),
                    ("category", json!([
                        cc_json(SYS_ADI_PREF_CAT, "care-experience-preference", "Care experience preference"),
                        cc_json(SYS_LOINC, "81337-8", "Patient Goals, preferences, and priorities upon death")
                    ])),
                    ("subject", json!({ "$ref": "patient" })),
                ],
            ),
            rt_rule_id(
                "Goal",
                BTreeMap::new(),
                Some(format!("{ADI_PROF}goal")),
                Some("{{entry_idx}}"),
                vec![
                    ("lifecycleStatus", json!("active")),
                    ("category", cat_json(SYS_LOINC, "87528-6", "Personal health goal")),
                    ("subject", json!({ "$ref": "patient" })),
                    ("expressedBy", json!({ "$ref": "patient" })),
                ],
            ),
            rt_rule_id("Practitioner", BTreeMap::new(), Some(format!("{ADI_PROF}practitioner")), Some("{{entry_idx}}"), vec![]),
            rt_rule_id(
                "Provenance",
                BTreeMap::new(),
                Some(format!("{ADI_PROF}provenance")),
                Some("{{entry_idx}}"),
                vec![
                    ("target", json!([{ "reference": "resource:0" }])),
                    ("activity", cc_json(SYS_DATA_OP, "CREATE", "create")),
                ],
            ),
        ],
        ..Default::default()
    };

    let open_world = ViewProfile {
        id: "adi-polst-open-world-v1".into(),
        match_rule: MatchRule { always: true, ..Default::default() },
        roles,
        section_templates,
        resource_rules: vec![
            rt_rule("Composition", BTreeMap::new(), None, vec![
                ("status", json!("final")),
                ("subject", json!({ "$ref": "patient" })),
            ]),
            rt_rule("RelatedPerson", BTreeMap::new(), None, vec![
                ("active", json!(true)),
                ("patient", json!({ "$ref": "patient" })),
            ]),
            rt_rule("Consent", BTreeMap::new(), None, vec![
                ("status", json!("active")),
                ("scope", cc_json(SYS_CONSENT_SCOPE, "adr", "Advanced Care Directive")),
                ("patient", json!({ "$ref": "patient" })),
            ]),
            rt_rule("ServiceRequest", BTreeMap::new(), None, vec![
                ("status", json!("active")),
                ("subject", json!({ "$ref": "patient" })),
            ]),
            rt_rule("Observation", BTreeMap::new(), None, vec![
                ("status", json!("final")),
                ("subject", json!({ "$ref": "patient" })),
            ]),
            rt_rule("Goal", BTreeMap::new(), None, vec![
                ("lifecycleStatus", json!("active")),
                ("subject", json!({ "$ref": "patient" })),
            ]),
        ],
        ..Default::default()
    };

    ViewObj {
        id: "adi-polst-view-v1".into(),
        profiles: vec![closed, open_world],
    }
}

fn register_adi_polst(
    store: &mut MerkleStore,
    repo_root: &Path,
    shared: &SharedAssets,
    manifests: &mut BTreeMap<String, Sha256Hash>,
    overlay_objects: &mut BTreeMap<String, Vec<(&'static str, Sha256Hash)>>,
) -> Result<()> {
    let cs_slugs = ["loinc", "snomed-ct-int"];
    let vocab_obj = build_adi_vocab(repo_root)?;
    let owned_codes = vocab_system_code_lists(&vocab_obj)?;
    let hot_ords = compile_hot_from_owned(shared, &cs_slugs, std::slice::from_ref(&vocab_obj), &owned_codes)?;

    let v_h = store.put_vocab(&vocab_obj)?;
    let p_h = store.put_prior(&build_adi_prior(hot_ords))?;
    let t_h = store.put_table(&build_adi_tables())?;
    let vw_h = store.put_view(&build_adi_view())?;
    let m_h = shared.put_domain_manifest(
        store,
        "adi-polst-v1",
        &cs_slugs,
        &[v_h],
        &[p_h],
        &[t_h],
        &[vw_h],
    )?;
    manifests.insert("adi-polst".into(), m_h);
    overlay_objects.insert(
        "adi-polst".into(),
        vec![("vocab", v_h), ("prior", p_h), ("table", t_h), ("view", vw_h), ("manifest", m_h)],
    );
    Ok(())
}

// ===========================================================================
// 3. `insurance-card` — CARIN C4DIC STU1.1
// ===========================================================================

const INS_PROF: &str = "https://lab.smarthealth.cards/StructureDefinition/shc2-insurance-card-";
const INS_BUNDLE: &str = "https://lab.smarthealth.cards/StructureDefinition/shc2-insurance-card-bundle";
const C4DIC_PROF: &str = "http://hl7.org/fhir/us/insurance-card/StructureDefinition/";
const SYS_C4DIC_ID: &str = "http://hl7.org/fhir/us/insurance-card/CodeSystem/C4DICIdentifierType";
const SYS_C4DIC_CONTACT: &str = "http://hl7.org/fhir/us/insurance-card/CodeSystem/C4DICExtendedContactTypeCS";
const SYS_C4DIC_COPAY: &str = "http://hl7.org/fhir/us/insurance-card/CodeSystem/C4DICExtendedCopayTypeCS";
const SYS_USDF_TIER: &str = "http://hl7.org/fhir/us/davinci-drug-formulary/CodeSystem/usdf-DrugTierCS-TEMPORARY-TRIAL-USE";
const SYS_V2_0203: &str = "http://terminology.hl7.org/CodeSystem/v2-0203";
const SYS_ORG_TYPE: &str = "http://terminology.hl7.org/CodeSystem/organization-type";
const SYS_ACT_CODE: &str = "http://terminology.hl7.org/CodeSystem/v3-ActCode";
const SYS_SUB_REL: &str = "http://terminology.hl7.org/CodeSystem/subscriber-relationship";
const SYS_COV_CLASS: &str = "http://terminology.hl7.org/CodeSystem/coverage-class";
const SYS_COV_COPAY: &str = "http://terminology.hl7.org/CodeSystem/coverage-copay-type";
const SYS_CONTACT_ENT: &str = "http://terminology.hl7.org/CodeSystem/contactentity-type";
const SYS_APPLICABILITY: &str = "http://terminology.hl7.org/CodeSystem/applicability";
const SYS_INS_PLAN_TYPE: &str = "https://lab.smarthealth.cards/CodeSystem/shc2-insurance-plan-type";
const SYS_INS_BEN_TYPE: &str = "https://lab.smarthealth.cards/CodeSystem/shc2-insurance-benefit-type";
const SYS_INS_BEN_CAT: &str = "https://lab.smarthealth.cards/CodeSystem/shc2-insurance-benefit-category";
const SYS_INS_COST_KIND: &str = "https://lab.smarthealth.cards/CodeSystem/shc2-insurance-cost-kind";
const SYS_INS_CONTACT: &str = "https://lab.smarthealth.cards/CodeSystem/shc2-insurance-contact-purpose";

fn build_insurance_vocab(repo_root: &Path) -> Result<VocabObj> {
    let tpk_path = repo_root.join("assets/merkle-inputs/domains/c4dic.tpk.br");
    let mut vocab = import_tpk2_to_vocab(&tpk_path, "insurance-card-vocab-v1")?;

    vocab.exact_uris = s_vec(&[
        "http://hl7.org/fhir/us/insurance-card/StructureDefinition/C4DIC-AdditionalCardInformation-extension",
        "http://hl7.org/fhir/us/insurance-card/StructureDefinition/C4DIC-BeneficiaryCostString-extension",
        "http://hl7.org/fhir/us/insurance-card/StructureDefinition/C4DIC-ColorPalette-extension",
        "http://hl7.org/fhir/us/insurance-card/StructureDefinition/C4DIC-BackgroundColor-extension",
        "http://hl7.org/fhir/us/insurance-card/StructureDefinition/C4DIC-ForegroundColor-extension",
        "http://hl7.org/fhir/us/insurance-card/StructureDefinition/C4DIC-HighlightColor-extension",
        "http://hl7.org/fhir/us/insurance-card/StructureDefinition/C4DIC-Logo-extension",
        "http://hl7.org/fhir/us/insurance-card/StructureDefinition/C4DIC-CardIssueDate-extension",
        "http://hl7.org/fhir/us/insurance-card/StructureDefinition/C4DIC-PlanBeneficiary-extension",
        "http://hl7.org/fhir/us/insurance-card/StructureDefinition/C4DIC-Barcode-extension",
        "http://hl7.org/fhir/us/insurance-card/StructureDefinition/C4DIC-Patient",
        "http://hl7.org/fhir/us/insurance-card/StructureDefinition/C4DIC-Organization",
        "http://hl7.org/fhir/us/insurance-card/StructureDefinition/C4DIC-Coverage",
        "https://lab.smarthealth.cards/sid/member-id",
        "https://lab.smarthealth.cards/sid/digital-card-bundle",
        "https://lab.smarthealth.cards/sid/c4dic-digital-card-bundle",
        "urn:iso:std:iso:4217",
        SYS_C4DIC_COPAY,
        SYS_C4DIC_CONTACT,
        SYS_C4DIC_ID,
        SYS_USDF_TIER,
        SYS_INS_BEN_TYPE,
        SYS_INS_BEN_CAT,
        SYS_INS_COST_KIND,
        SYS_INS_PLAN_TYPE,
        SYS_INS_CONTACT,
        INS_BUNDLE,
        "https://lab.smarthealth.cards/StructureDefinition/shc2-insurance-card-patient",
        "https://lab.smarthealth.cards/StructureDefinition/shc2-insurance-card-organization",
        "https://lab.smarthealth.cards/StructureDefinition/shc2-insurance-card-coverage",
        "https://lab.smarthealth.cards/StructureDefinition/shc2-insurance-card-subscriber",
        "https://lab.smarthealth.cards/StructureDefinition/shc2-insurance-card-pcp",
        "https://lab.smarthealth.cards/StructureDefinition/shc2-insurance-card-plan",
    ]);
    vocab.url_prefixes = s_vec(&[
        INS_PROF,
        C4DIC_PROF,
        "http://hl7.org/fhir/us/insurance-card/CodeSystem/",
        "https://lab.smarthealth.cards/CodeSystem/shc2-insurance-",
        "https://lab.smarthealth.cards/sid/",
    ]);

    for sys in &vocab.systems {
        let codes = sys.decode_concepts()?;
        let wm: BTreeMap<String, u16> = codes.into_iter().map(|c| (c.code, 2048)).collect();
        if !wm.is_empty() {
            vocab.hot_weights.insert(sys.uri.clone(), wm);
        }
    }
    vocab.hot_weights.entry(SYS_UCUM.into()).or_default().insert("%".into(), 2048);
    Ok(vocab)
}

fn build_insurance_tables() -> TableObj {
    let mut tables = BTreeMap::new();
    let mut table_rules = Vec::new();

    push_cc_table(
        &mut tables,
        &mut table_rules,
        "c4dic_std_cc_rule",
        "c4dic_std_ccs",
        &[
            ("id_mb", SYS_V2_0203, "MB", "Member Number"),
            ("id_payer", SYS_C4DIC_ID, "payerid", "Payer ID"),
            ("org_pay", SYS_ORG_TYPE, "pay", "Payer"),
            ("rel_self", SYS_SUB_REL, "self", "Self"),
            ("rel_spouse", SYS_SUB_REL, "spouse", "Spouse"),
            ("rel_child", SYS_SUB_REL, "child", "Child"),
            ("rel_parent", SYS_SUB_REL, "parent", "Parent"),
            ("rel_common", SYS_SUB_REL, "common", "Common Law Spouse"),
            ("rel_other", SYS_SUB_REL, "other", "Other"),
            ("cls_group", SYS_COV_CLASS, "group", "Group"),
            ("cls_plan", SYS_COV_CLASS, "plan", "Plan"),
            ("cls_rxbin", SYS_COV_CLASS, "rxbin", "RX BIN"),
            ("cls_rxpcn", SYS_COV_CLASS, "rxpcn", "RX PCN"),
            ("cls_rxgroup", SYS_COV_CLASS, "rxgroup", "RX Group"),
            ("cls_rxid", SYS_COV_CLASS, "rxid", "RX Id"),
            ("app_in", SYS_APPLICABILITY, "in-network", "In Network"),
            ("app_out", SYS_APPLICABILITY, "out-of-network", "Out of Network"),
            ("app_other", SYS_APPLICABILITY, "other", "Other"),
            ("ct_patinf", SYS_CONTACT_ENT, "PATINF", "Patient"),
            ("ct_payor", SYS_CONTACT_ENT, "PAYOR", "Payor"),
            ("ct_prov", SYS_C4DIC_CONTACT, "provider", "Provider Service"),
            ("ct_pharma", SYS_C4DIC_CONTACT, "pharma", "Pharmacists"),
            ("ct_virt", SYS_C4DIC_CONTACT, "virtual", "Virtual Care Services"),
            ("ct_bh", SYS_INS_CONTACT, "behavioral-health", "Behavioral Health"),
            ("cat_med", SYS_INS_BEN_CAT, "medical", "Medical"),
            ("cat_rx", SYS_INS_BEN_CAT, "pharmacy", "Pharmacy"),
            ("cat_oth", SYS_INS_BEN_CAT, "other", "Other"),
            ("ck_copay", SYS_INS_COST_KIND, "copay", "Copay"),
            ("ck_coins", SYS_INS_COST_KIND, "coinsurance", "Coinsurance"),
            ("ck_amt", SYS_INS_COST_KIND, "amount", "Amount"),
            ("ck_nc", SYS_INS_COST_KIND, "no-charge", "No charge"),
            ("ck_dtc", SYS_INS_COST_KIND, "deductible-then-coinsurance", "Deductible then coinsurance"),
            ("ck_text", SYS_INS_COST_KIND, "text", "Text"),
            ("cp_gp", SYS_COV_COPAY, "gpvisit", "GP Office Visit"),
            ("cp_sp", SYS_COV_COPAY, "spvisit", "Specialist Office Visit"),
            ("cp_uc", SYS_COV_COPAY, "urgentcare", "Urgent Care"),
            ("cp_er", SYS_COV_COPAY, "emergency", "Emergency"),
            ("cp_inp", SYS_COV_COPAY, "inpthosp", "Inpatient Hospital"),
            ("cp_ded", SYS_COV_COPAY, "deductible", "Deductible"),
            ("cp_oop", SYS_COV_COPAY, "maxoutofpocket", "Maximum out of pocket"),
            ("rx_gen", SYS_USDF_TIER, "generic", "Generic"),
            ("rx_pref", SYS_USDF_TIER, "preferred-brand", "Preferred Brand"),
            ("rx_spec", SYS_USDF_TIER, "specialty", "Specialty"),
            ("ind_in_ded", SYS_C4DIC_COPAY, "IndInDed", "Individual In Network Deductible"),
            ("ind_out_ded", SYS_C4DIC_COPAY, "IndOutDed", "Individual Out of Network Deductible"),
            ("fam_in_ded", SYS_C4DIC_COPAY, "FamInDed", "Family In Network Deductible"),
            ("fam_out_ded", SYS_C4DIC_COPAY, "FamOutDed", "Family Out of Network Deductible"),
            ("ind_in_max", SYS_C4DIC_COPAY, "IndInMax", "Individual In Network Out of Pocket Maximum"),
            ("ind_out_max", SYS_C4DIC_COPAY, "IndOutMax", "Individual Out of Network Out of Pocket Maximum"),
            ("fam_in_max", SYS_C4DIC_COPAY, "FamInMax", "Family In Network Out of Pocket Maximum"),
            ("fam_out_max", SYS_C4DIC_COPAY, "FamOutMax", "Family Out of Network Out of Pocket Maximum"),
        ],
    );

    // Dual-coded standard plan types (`v3-ActCode` + `shc2-insurance-plan-type` + `text`)
    let plan_specs: &[(&str, &str, &str, &str, &str)] = &[
        ("ppo", "PPO", "preferred provider organization policy", "ppo", "PPO"),
        ("hmo", "HMO", "health maintenance organization policy", "hmo", "HMO"),
        ("epo", "EHCPOL", "extended healthcare", "epo", "EPO"),
        ("pos", "POS", "point of service policy", "pos", "POS"),
        ("hdhp", "HIP", "health insurance plan policy", "hdhp", "HDHP"),
        ("ma", "MCPOL", "managed care policy", "medicare-advantage", "Medicare Advantage"),
        ("medicaid", "SUBSIDIZ", "subsidized health program", "medicaid", "Medicaid"),
        ("tricare", "MILITARY", "military health program", "tricare", "TRICARE"),
        ("dental", "DENTAL", "dental care policy", "dental", "Dental"),
        ("vision", "VISPOL", "vision care policy", "vision", "Vision"),
    ];
    let mut plan_tbl = BTreeMap::new();
    let mut plan_ord = Vec::with_capacity(plan_specs.len());
    for &(k, act_c, act_d, loc_c, loc_d) in plan_specs {
        plan_tbl.insert(
            k.to_owned(),
            json!({ "act_c": act_c, "act_d": act_d, "loc_c": loc_c, "loc_d": loc_d }),
        );
        plan_ord.push(k.to_owned());
    }
    tables.insert("c4dic_plan_types".into(), plan_tbl);
    table_rules.push(TableRule {
        id: "c4dic_plan_type_cc_rule".into(),
        target_type: "CodeableConcept".into(),
        table: "c4dic_plan_types".into(),
        key_order: plan_ord,
        template: json!({
            "coding": [
                { "system": SYS_ACT_CODE, "code": "{{act_c}}", "display": "{{act_d}}" },
                { "system": SYS_INS_PLAN_TYPE, "code": "{{loc_c}}", "display": "{{loc_d}}" }
            ],
            "text": "{{loc_d}}"
        }),
    });

    TableObj {
        id: "insurance-card-tables-v1".into(),
        tables,
        table_rules,
    }
}

fn build_insurance_prior(hot_ordinals: BTreeMap<String, Vec<u32>>) -> PriorObj {
    let mut presence_p0 = u16_map(&[
        ("any:Bundle.type", 2048),
        ("any:Bundle.entry", 2048),
        ("any:Patient.identifier", 2048),
        ("any:Patient.name", 2048),
        ("any:Patient.birthDate", 2048),
        ("any:Organization.active", 2048),
        ("any:Organization.type", 2048),
        ("any:Organization.name", 2048),
        ("any:Coverage.identifier", 2048),
        ("any:Coverage.status", 2048),
        ("any:Coverage.type", 2048),
        ("any:Coverage.subscriber", 2048),
        ("any:Coverage.subscriberId", 2048),
        ("any:Coverage.beneficiary", 2048),
        ("any:Coverage.relationship", 2048),
        ("any:Coverage.period", 2048),
        ("any:Coverage.payor", 2048),
        ("any:Coverage.class", 2048),
        ("any:Coverage.class.type", 2048),
        ("any:Coverage.class.value", 2048),
        ("any:Coverage.costToBeneficiary.type", 2048),
        ("any:Coverage.costToBeneficiary.value", 2048),
        ("any:Money.value", 2048),
        ("any:Money.currency", 2048),
        ("any:InsurancePlan.status", 2048),
        ("any:InsurancePlan.name", 2048),
        ("any:InsurancePlan.ownedBy", 2048),
        ("any:InsurancePlan.plan", 2048),
    ]);
    for &(td, els) in &[
        ("Patient", &["active", "telecom", "address", "maritalStatus", "multipleBirth", "photo", "contact", "communication", "managingOrganization", "link"][..]),
        ("Organization", &["alias", "telecom", "address", "partOf", "endpoint"][..]),
        ("Coverage", &["policyHolder", "dependent", "order", "network", "subrogation", "contract"][..]),
        ("InsurancePlan", &["identifier", "alias", "administeredBy", "coverageArea", "contact", "endpoint", "network", "coverage"][..]),
    ] {
        for &el in els {
            presence_p0.insert(format!("any:{td}.{el}"), 61440);
        }
    }

    let mut enum_weights = BTreeMap::new();
    enum_weights.insert("Bundle.type".into(), u16_map(&[("collection", 64), ("document", 4)]));
    enum_weights.insert("Coverage.status".into(), u16_map(&[("active", 64), ("draft", 4), ("cancelled", 4)]));
    enum_weights.insert("InsurancePlan.status".into(), u16_map(&[("active", 64), ("draft", 4), ("retired", 4)]));
    enum_weights.insert("ContactPoint.system".into(), u16_map(&[("phone", 48), ("url", 16), ("email", 4)]));
    enum_weights.insert("ContactPoint.use".into(), u16_map(&[("work", 64), ("mobile", 4), ("home", 4)]));
    enum_weights.insert("Patient.gender".into(), u16_map(&[("female", 32), ("male", 32), ("other", 4), ("unknown", 4)]));

    let text_dict = [
        INS_PROF,
        C4DIC_PROF,
        "C4DIC-BeneficiaryCostString-extension",
        "C4DIC-AdditionalCardInformation-extension",
        "https://lab.smarthealth.cards/sid/member-id",
        "urn:iso:std:iso:4217",
        "USD",
        "In Network",
        "Out of Network",
        "copay",
        "after deductible",
        "No charge",
        "Deductible",
        "Out of Pocket Maximum",
        "Member Number",
        "Payer ID",
    ]
    .join("\n")
        + "\n";

    PriorObj {
        id: "insurance-card-prior-v1".into(),
        presence_p0,
        enum_weights,
        hot_ordinals,
        text_dict_chunks: vec![text_dict],
        ..Default::default()
    }
}

fn build_insurance_view() -> ViewObj {
    let mut roles = BTreeMap::new();
    roles.insert("patient".into(), role("Patient"));
    roles.insert("organization".into(), role("Organization"));
    roles.insert("coverage".into(), role("Coverage"));
    roles.insert("subscriber".into(), role("RelatedPerson"));
    roles.insert("pcp".into(), role("Practitioner"));

    let mut bundle_defaults = BTreeMap::new();
    bundle_defaults.insert("type".into(), json!("collection"));
    bundle_defaults.insert("metaProfile".into(), json!(INS_BUNDLE));

    let closed = ViewProfile {
        id: "shc2-insurance-card-closed-v1".into(),
        match_rule: MatchRule {
            bundle_profile: Some(INS_BUNDLE.into()),
            ..Default::default()
        },
        roles: roles.clone(),
        bundle_defaults,
        resource_rules: vec![
            with_slices(
                rt_rule_id("Patient", BTreeMap::new(), None, Some("{{entry_idx}}"), vec![
                    ("generalPractitioner", json!([{ "$ref": "pcp" }])),
                ]),
                vec![
                    ("meta", json!({ "profile": [format!("{INS_PROF}patient"), "http://hl7.org/fhir/us/insurance-card/StructureDefinition/C4DIC-Patient"] })),
                    (
                        "identifier[@type=MB]",
                        json!({ "system": "https://lab.smarthealth.cards/sid/member-id" }),
                    ),
                ],
            ),
            with_slices(
                rt_rule_id(
                    "Organization",
                    BTreeMap::new(),
                    None,
                    Some("{{entry_idx}}"),
                    vec![
                        ("active", json!(true)),
                        ("type", cat_json(SYS_ORG_TYPE, "pay", "Payer")),
                    ],
                ),
                vec![
                    ("meta", json!({
                        "profile": [format!("{INS_PROF}organization"), "http://hl7.org/fhir/us/insurance-card/StructureDefinition/C4DIC-Organization"],
                        "lastUpdated": { "$copyFromRole": { "role": "patient", "path": "meta.lastUpdated" } }
                    })),
                ],
            ),
            with_nested(
                with_slices(
                    rt_rule_id(
                        "Coverage",
                        BTreeMap::new(),
                        None,
                        Some("{{entry_idx}}"),
                        vec![
                            ("status", json!("active")),
                            ("beneficiary", json!({ "$ref": "patient" })),
                            ("subscriber", json!({ "$ref": "patient" })),
                            ("payor", json!([{ "$ref": "organization" }])),
                            ("relationship", cc_json(SYS_SUB_REL, "self", "Self")),
                        ],
                    ),
                    vec![
                        ("meta", json!({
                            "profile": [format!("{INS_PROF}coverage"), "http://hl7.org/fhir/us/insurance-card/StructureDefinition/C4DIC-Coverage"],
                            "lastUpdated": { "$copyFromRole": { "role": "patient", "path": "meta.lastUpdated" } }
                        })),
                        ("identifier[@type=MB]", json!({
                            "system": "https://lab.smarthealth.cards/sid/member-id",
                            "assigner": { "$ref": "organization" }
                        })),
                    ],
                ),
                vec![("costToBeneficiary.valueMoney", json!({ "currency": "USD" }))],
            ),
            rt_rule_id(
                "RelatedPerson",
                BTreeMap::new(),
                Some(format!("{INS_PROF}subscriber")),
                Some("{{entry_idx}}"),
                vec![("patient", json!({ "$ref": "patient" }))],
            ),
            rt_rule_id(
                "Practitioner",
                BTreeMap::new(),
                Some(format!("{INS_PROF}pcp")),
                Some("{{entry_idx}}"),
                vec![],
            ),
            with_nested(
                rt_rule_id(
                    "InsurancePlan",
                    BTreeMap::new(),
                    Some(format!("{INS_PROF}plan")),
                    Some("{{entry_idx}}"),
                    vec![
                        ("status", json!("active")),
                        ("ownedBy", json!({ "$ref": "organization" })),
                        ("type", json!([{ "$copyFromRole": { "role": "coverage", "path": "type" } }])),
                        ("name", json!({ "$copyFromRole": { "role": "coverage", "path": "class[@type=plan].value" } })),
                        ("period", json!({ "$copyFromRole": { "role": "coverage", "path": "period" } })),
                    ],
                ),
                vec![
                    ("plan.generalCost.cost", json!({ "currency": "USD" })),
                    ("plan.specificCost.benefit.cost.value", json!({ "system": SYS_UCUM })),
                ],
            ),
        ],
        ..Default::default()
    };

    let open_world = ViewProfile {
        id: "insurance-card-open-world-v1".into(),
        match_rule: MatchRule { always: true, ..Default::default() },
        roles,
        resource_rules: vec![
            rt_rule("Organization", BTreeMap::new(), None, vec![("active", json!(true))]),
            rt_rule("Coverage", BTreeMap::new(), None, vec![
                ("status", json!("active")),
                ("beneficiary", json!({ "$ref": "patient" })),
            ]),
            rt_rule("RelatedPerson", BTreeMap::new(), None, vec![("patient", json!({ "$ref": "patient" }))]),
            rt_rule("InsurancePlan", BTreeMap::new(), None, vec![("status", json!("active"))]),
        ],
        ..Default::default()
    };

    ViewObj {
        id: "insurance-card-view-v1".into(),
        profiles: vec![closed, open_world],
    }
}

fn register_insurance_card(
    store: &mut MerkleStore,
    repo_root: &Path,
    shared: &SharedAssets,
    manifests: &mut BTreeMap<String, Sha256Hash>,
    overlay_objects: &mut BTreeMap<String, Vec<(&'static str, Sha256Hash)>>,
) -> Result<()> {
    let cs_slugs = ["ucum"];
    let vocab_obj = build_insurance_vocab(repo_root)?;
    let owned_codes = vocab_system_code_lists(&vocab_obj)?;
    let hot_ords = compile_hot_from_owned(shared, &cs_slugs, std::slice::from_ref(&vocab_obj), &owned_codes)?;

    let v_h = store.put_vocab(&vocab_obj)?;
    let p_h = store.put_prior(&build_insurance_prior(hot_ords))?;
    let t_h = store.put_table(&build_insurance_tables())?;
    let vw_h = store.put_view(&build_insurance_view())?;
    let m_h = shared.put_domain_manifest(
        store,
        "insurance-card-v1",
        &cs_slugs,
        &[v_h],
        &[p_h],
        &[t_h],
        &[vw_h],
    )?;
    manifests.insert("insurance-card".into(), m_h);
    overlay_objects.insert(
        "insurance-card".into(),
        vec![("vocab", v_h), ("prior", p_h), ("table", t_h), ("view", vw_h), ("manifest", m_h)],
    );
    Ok(())
}

// ===========================================================================
// 4. `eye-exam` — HL7 Eyes on FHIR / VisionPrescription / LogMAR↔Snellen
// ===========================================================================

const EYE_PROF: &str = "https://lab.smarthealth.cards/StructureDefinition/shc2-eye-exam-";
const EYE_BUNDLE: &str = "https://lab.smarthealth.cards/StructureDefinition/shc2-eye-exam-bundle";
const SYS_EYE: &str = "https://lab.smarthealth.cards/CodeSystem/eye-exam";
const SYS_VISION_PROD: &str = "http://terminology.hl7.org/CodeSystem/ex-visionprescriptionproduct";
const EXT_RX_EXP: &str = "https://lab.smarthealth.cards/StructureDefinition/shc2-eye-exam-rx-expiration";
const EXT_BODY_SITE: &str = "http://hl7.org/fhir/StructureDefinition/bodySite";

/// `round(1000 * 10^(r/100))` for `r = 0..99` (exact pure-integer ETDRS LogMAR->Snellen conversion).
const LOGMAR_POW10_X1000: [u16; 100] = [
    1000, 1023, 1047, 1072, 1096, 1122, 1148, 1175, 1202, 1230, 1259, 1288, 1318, 1349, 1380,
    1413, 1445, 1479, 1514, 1549, 1585, 1622, 1660, 1698, 1738, 1778, 1820, 1862, 1905, 1950,
    1995, 2042, 2089, 2138, 2188, 2239, 2291, 2344, 2399, 2455, 2512, 2570, 2630, 2692, 2754,
    2818, 2884, 2951, 3020, 3090, 3162, 3236, 3311, 3388, 3467, 3548, 3631, 3715, 3802, 3890,
    3981, 4074, 4169, 4266, 4365, 4467, 4571, 4677, 4786, 4898, 5012, 5129, 5248, 5370, 5495,
    5623, 5754, 5888, 6026, 6166, 6310, 6457, 6607, 6761, 6918, 7079, 7244, 7413, 7586, 7762,
    7943, 8128, 8318, 8511, 8710, 8913, 9120, 9333, 9550, 9772,
];

fn snellen_for_logmar_h(logmar_h: i16) -> String {
    let landmark = match logmar_h {
        -30 => Some("20/10"),
        -20 => Some("20/12.5"),
        -10 => Some("20/16"),
        0 => Some("20/20"),
        10 => Some("20/25"),
        18 => Some("20/30"),
        20 => Some("20/32"),
        30 => Some("20/40"),
        40 => Some("20/50"),
        48 => Some("20/60"),
        50 => Some("20/63"),
        54 => Some("20/70"),
        60 => Some("20/80"),
        70 => Some("20/100"),
        80 => Some("20/125"),
        88 => Some("20/150"),
        90 => Some("20/160"),
        100 => Some("20/200"),
        110 => Some("20/250"),
        120 => Some("20/320"),
        130 => Some("20/400"),
        140 => Some("20/500"),
        150 => Some("20/630"),
        160 => Some("20/800"),
        170 => Some("20/1000"),
        180..=214 => Some("CF"),
        215..=254 => Some("HM"),
        255..=289 => Some("LP"),
        290..=300 => Some("NLP"),
        _ => None,
    };
    if let Some(s) = landmark {
        return s.to_owned();
    }
    let shifted = (logmar_h as i32) + 100;
    let rem = (shifted % 100) as usize;
    let mant = LOGMAR_POW10_X1000[rem] as u64;
    let denom = if logmar_h < 0 {
        (2 * mant + 500) / 1000
    } else if logmar_h < 100 {
        (20 * mant + 500) / 1000
    } else {
        (200 * mant + 500) / 1000
    };
    format!("20/{denom}")
}

fn fmt_logmar_keys(h: i16) -> Vec<String> {
    let neg = h < 0;
    let abs = h.unsigned_abs();
    let whole = abs / 100;
    let frac = abs % 100;
    let sign = if neg { "-" } else { "" };
    let mut keys = Vec::with_capacity(3);
    let full = format!("{sign}{whole}.{frac:02}");
    keys.push(full.clone());
    if frac == 0 {
        keys.push(format!("{sign}{whole}"));
        keys.push(format!("{sign}{whole}.0"));
    } else if frac % 10 == 0 {
        keys.push(format!("{sign}{whole}.{}", frac / 10));
    }
    keys
}

fn build_eye_vocab() -> VocabObj {
    let loinc_pairs: &[(&str, &str)] = &[
        ("79825-6", "Right eye Corneal thickness"),
        ("79826-4", "Left eye Corneal thickness"),
        ("79892-6", "Right eye Intraocular pressure"),
        ("79893-4", "Left eye Intraocular pressure"),
        ("79882-7", "Right eye Visual acuity uncorrected"),
        ("79883-5", "Left eye Visual acuity uncorrected"),
        ("79880-1", "Right eye Visual acuity best corrected"),
        ("79881-9", "Left eye Visual acuity best corrected"),
        ("71485-7", "Right eye Optic disc cup-to-disc ratio"),
        ("71484-0", "Left eye Optic disc cup-to-disc ratio"),
        ("8639-7", "Eye Pupillary distance.binocular"),
    ];

    let snomed_pairs: &[(&str, &str)] = &[
        ("244486005", "Entire eye"),
        ("24028007", "Right"),
        ("7771000", "Left"),
        ("1290032005", "Structure of right eye proper"),
        ("1290031003", "Structure of left eye proper"),
        ("41633001", "Intraocular pressure"),
        ("397536007", "Corrected visual acuity"),
        ("251794006", "Clinical refraction"),
        ("251795007", "Sphere"),
        ("251797004", "Cylinder"),
        ("251799001", "Axis"),
        ("389152008", "Goldmann applanation tonometry"),
        ("1286870002", "Rebound tonometry"),
        ("252803002", "Non-contact tonometry"),
        ("389150000", "Pneumatonometry"),
        ("252804008", "Schiotz tonometry"),
        ("389151001", "Perkins applanation tonometry"),
        ("23986001", "Glaucoma"),
        ("833278008", "Glaucoma suspect"),
        ("77075001", "Primary open angle glaucoma"),
        ("392288006", "Primary angle-closure glaucoma"),
        ("50485007", "Low tension glaucoma"),
        ("95717004", "Secondary glaucoma"),
        ("4210003", "Ocular hypertension"),
        ("54485002", "Ophthalmic route"),
    ];

    let eye_local_pairs: &[(&str, &str)] = &[
        ("oct-rnfl-avg-thickness", "OCT RNFL average thickness"),
        ("other-tonometry", "Other tonometry"),
        ("vf-mean-deviation", "Visual field mean deviation"),
        ("vf-pattern-std-dev", "Visual field pattern standard deviation"),
    ];

    let prod_pairs: &[(&str, &str)] = &[
        ("contact", "Contact Lens"),
        ("lens", "Lens"),
    ];

    let mut hot_weights = BTreeMap::new();
    hot_weights.insert(
        SYS_LOINC.into(),
        loinc_pairs.iter().map(|&(c, _)| (c.to_owned(), 2048)).collect(),
    );
    hot_weights.insert(
        SYS_SNOMED.into(),
        snomed_pairs.iter().map(|&(c, _)| (c.to_owned(), 2048)).collect(),
    );
    hot_weights.insert(
        SYS_EYE.into(),
        eye_local_pairs.iter().map(|&(c, _)| (c.to_owned(), 2048)).collect(),
    );
    hot_weights.insert(
        SYS_VISION_PROD.into(),
        prod_pairs.iter().map(|&(c, _)| (c.to_owned(), 2048)).collect(),
    );
    hot_weights.insert(
        SYS_UCUM.into(),
        u16_map(&[
            ("mm[Hg]", 2048), ("{LogMAR}", 2048), ("{ratio}", 2048), ("dB", 2048),
            ("um", 2048), ("[diop]", 2048), ("deg", 2048), ("mm", 2048),
            ("d", 1536), ("wk", 1536), ("mo", 1536), ("a", 1536),
        ]),
    );
    hot_weights.insert(SYS_OBS_CAT.into(), u16_map(&[("exam", 2048)]));

    VocabObj {
        id: "eye-exam-vocab-v1".into(),
        exact_uris: s_vec(&[
            "http://hl7.org/fhir/uv/eyecare/CodeSystem/iop-methods",
            "http://hl7.org/fhir/uv/eyecare/CodeSystem/visual-field-observations",
            EXT_BODY_SITE,
            SYS_US_NPI,
            SYS_VISION_PROD,
            SYS_EYE,
            EXT_RX_EXP,
            DAR_EXT_URL,
            EYE_BUNDLE,
            "https://lab.smarthealth.cards/StructureDefinition/shc2-eye-exam-patient",
            "https://lab.smarthealth.cards/StructureDefinition/shc2-eye-exam-practitioner",
            "https://lab.smarthealth.cards/StructureDefinition/shc2-eye-exam-organization",
            "https://lab.smarthealth.cards/StructureDefinition/shc2-eye-exam-body-structure",
            "https://lab.smarthealth.cards/StructureDefinition/shc2-eye-exam-condition",
            "https://lab.smarthealth.cards/StructureDefinition/shc2-eye-exam-medication-statement",
            "https://lab.smarthealth.cards/StructureDefinition/shc2-eye-exam-target-iop-goal",
            "https://lab.smarthealth.cards/StructureDefinition/shc2-eye-exam-pachymetry-obs",
            "https://lab.smarthealth.cards/StructureDefinition/shc2-eye-exam-iop-obs",
            "https://lab.smarthealth.cards/StructureDefinition/shc2-eye-exam-va-obs",
            "https://lab.smarthealth.cards/StructureDefinition/shc2-eye-exam-cup-disc-obs",
            "https://lab.smarthealth.cards/StructureDefinition/shc2-eye-exam-vf-obs",
            "https://lab.smarthealth.cards/StructureDefinition/shc2-eye-exam-rnfl-obs",
            "https://lab.smarthealth.cards/StructureDefinition/shc2-eye-exam-refraction-obs",
            "https://lab.smarthealth.cards/StructureDefinition/shc2-eye-exam-vision-prescription",
            "https://lab.smarthealth.cards/StructureDefinition/shc2-eye-exam-pd-obs",
        ]),
        url_prefixes: s_vec(&[
            EYE_PROF,
            "http://hl7.org/fhir/uv/eyecare/StructureDefinition/",
            "http://hl7.org/fhir/uv/eyecare/CodeSystem/",
        ]),
        systems: vec![
            make_sys(SYS_EYE, eye_local_pairs),
            make_sys(SYS_VISION_PROD, prod_pairs),
            make_sys(SYS_LOINC, loinc_pairs),
            make_sys(SYS_SNOMED, snomed_pairs),
        ],
        hot_weights,
        hot_lists: BTreeMap::new(),
    }
}

fn build_eye_tables() -> TableObj {
    let mut tables = BTreeMap::new();
    let mut table_rules = Vec::new();

    // 1. Static LogMAR <-> Snellen table (pure static lookup for VA Observations + component TableRule!)
    let mut logmar_comp_tbl = BTreeMap::new();
    let mut distinct_snellens: BTreeMap<String, Value> = BTreeMap::new();
    // Cover all standard ETDRS/Snellen landmarks + 0.02/0.05/0.10 clinical steps across -0.30..=3.00
    let mut logmar_hs: Vec<i16> = (-30..=180).collect();
    logmar_hs.extend_from_slice(&[190, 200, 210, 220, 230, 240, 250, 260, 270, 280, 290, 300]);
    for h in logmar_hs {
        let snellen = snellen_for_logmar_h(h);
        let comp_arr = json!([{
            "code": { "text": "Snellen equivalent (derived)" },
            "valueString": snellen
        }]);
        for k in fmt_logmar_keys(h) {
            logmar_comp_tbl.insert(k, comp_arr.clone());
        }
        distinct_snellens
            .entry(snellen.clone())
            .or_insert_with(|| json!({ "snellen": snellen }));
    }
    tables.insert("logmar_snellen_comp".into(), logmar_comp_tbl);

    let snellen_order: Vec<String> = distinct_snellens.keys().cloned().collect();
    tables.insert("snellen_components".into(), distinct_snellens);
    table_rules.push(TableRule {
        id: "eye_snellen_component_rule".into(),
        target_type: "Observation.component".into(),
        table: "snellen_components".into(),
        key_order: snellen_order,
        template: json!({
            "code": { "text": "Snellen equivalent (derived)" },
            "valueString": "{{snellen}}"
        }),
    });

    // 2. Standard Ophthalmology CodeableConcepts
    push_cc_table(
        &mut tables,
        &mut table_rules,
        "eye_std_cc_rule",
        "eye_std_ccs",
        &[
            ("cat_exam", SYS_OBS_CAT, "exam", "Exam"),
            ("cond_prob", SYS_COND_CAT, "problem-list-item", "Problem List Item"),
            ("cond_act", SYS_COND_CLIN, "active", "Active"),
            ("cond_conf", SYS_COND_VER, "confirmed", "Confirmed"),
            ("cond_prov", SYS_COND_VER, "provisional", "Provisional"),
            ("cond_ref", SYS_COND_VER, "refuted", "Refuted"),
            ("eye_entire", SYS_SNOMED, "244486005", "Entire eye"),
            ("eye_right", SYS_SNOMED, "24028007", "Right"),
            ("eye_left", SYS_SNOMED, "7771000", "Left"),
            ("route_oph", SYS_SNOMED, "54485002", "Ophthalmic route"),
            ("cct_od", SYS_LOINC, "79825-6", "Right eye Corneal thickness"),
            ("cct_os", SYS_LOINC, "79826-4", "Left eye Corneal thickness"),
            ("cd_od", SYS_LOINC, "71485-7", "Right eye Optic disc cup-to-disc ratio"),
            ("cd_os", SYS_LOINC, "71484-0", "Left eye Optic disc cup-to-disc ratio"),
            ("pd_bin", SYS_LOINC, "8639-7", "Eye Pupillary distance.binocular"),
            ("vf_md", SYS_EYE, "vf-mean-deviation", "Visual field mean deviation"),
            ("vf_psd", SYS_EYE, "vf-pattern-std-dev", "Visual field pattern standard deviation"),
            ("rnfl", SYS_EYE, "oct-rnfl-avg-thickness", "OCT RNFL average thickness"),
            ("refr", SYS_SNOMED, "251794006", "Clinical refraction"),
            ("sph", SYS_SNOMED, "251795007", "Sphere"),
            ("cyl", SYS_SNOMED, "251797004", "Cylinder"),
            ("axis", SYS_SNOMED, "251799001", "Axis"),
            ("ton_gold", SYS_SNOMED, "389152008", "Goldmann applanation tonometry"),
            ("ton_reb", SYS_SNOMED, "1286870002", "Rebound tonometry"),
            ("ton_nct", SYS_SNOMED, "252803002", "Non-contact tonometry"),
            ("ton_pneu", SYS_SNOMED, "389150000", "Pneumatonometry"),
            ("prod_lens", SYS_VISION_PROD, "lens", "Lens"),
            ("prod_contact", SYS_VISION_PROD, "contact", "Contact Lens"),
            ("dx_poag", SYS_SNOMED, "77075001", "Primary open angle glaucoma"),
            ("dx_pacg", SYS_SNOMED, "392288006", "Primary angle-closure glaucoma"),
            ("dx_ntg", SYS_SNOMED, "50485007", "Low tension glaucoma"),
            ("dx_oht", SYS_SNOMED, "4210003", "Ocular hypertension"),
            ("dx_susp", SYS_SNOMED, "833278008", "Glaucoma suspect"),
        ],
    );

    // Dual-coded IOP OD/OS
    let mut iop_tbl = BTreeMap::new();
    iop_tbl.insert("iop_od".into(), json!({ "lcode": "79892-6", "ldisp": "Right eye Intraocular pressure" }));
    iop_tbl.insert("iop_os".into(), json!({ "lcode": "79893-4", "ldisp": "Left eye Intraocular pressure" }));
    tables.insert("eye_iop_codes".into(), iop_tbl);
    table_rules.push(TableRule {
        id: "eye_iop_cc_rule".into(),
        target_type: "CodeableConcept".into(),
        table: "eye_iop_codes".into(),
        key_order: s_vec(&["iop_od", "iop_os"]),
        template: json!({
            "coding": [
                { "system": SYS_LOINC, "code": "{{lcode}}", "display": "{{ldisp}}" },
                { "system": SYS_SNOMED, "code": "41633001", "display": "Intraocular pressure" }
            ]
        }),
    });

    // Visual Acuity CCs with text
    push_cc_text_table(
        &mut tables,
        &mut table_rules,
        "eye_va_cc_rule",
        "eye_va_ccs",
        &[
            ("va_uc_od", SYS_LOINC, "79882-7", "Right eye Visual acuity uncorrected", "Visual acuity uncorrected (LogMAR)"),
            ("va_uc_os", SYS_LOINC, "79883-5", "Left eye Visual acuity uncorrected", "Visual acuity uncorrected (LogMAR)"),
            ("va_bc_od", SYS_LOINC, "79880-1", "Right eye Visual acuity best corrected", "Visual acuity best corrected (LogMAR)"),
            ("va_bc_os", SYS_LOINC, "79881-9", "Left eye Visual acuity best corrected", "Visual acuity best corrected (LogMAR)"),
            ("va_hab", SYS_SNOMED, "397536007", "Corrected visual acuity", "Visual acuity habitual corrected (LogMAR)"),
        ],
    );

    TableObj {
        id: "eye-exam-tables-v1".into(),
        tables,
        table_rules,
    }
}

fn build_eye_prior(hot_ordinals: BTreeMap<String, Vec<u32>>) -> PriorObj {
    let mut presence_p0 = u16_map(&[
        ("any:Bundle.type", 2048),
        ("any:Bundle.entry", 2048),
        ("any:Observation.status", 2048),
        ("any:Observation.category", 2048),
        ("any:Observation.code", 2048),
        ("any:Observation.subject", 2048),
        ("any:Observation.effective", 2048),
        ("any:Observation.bodySite", 4096),
        ("any:Observation.value", 4096),
        ("any:VisionPrescription.status", 2048),
        ("any:VisionPrescription.created", 2048),
        ("any:VisionPrescription.patient", 2048),
        ("any:VisionPrescription.dateWritten", 2048),
        ("any:VisionPrescription.prescriber", 2048),
        ("any:VisionPrescription.lensSpecification", 2048),
        ("any:VisionPrescription.lensSpecification.product", 2048),
        ("any:VisionPrescription.lensSpecification.eye", 2048),
        ("any:BodyStructure.location", 2048),
        ("any:BodyStructure.locationQualifier", 2048),
        ("any:BodyStructure.patient", 2048),
        ("any:Quantity.value", 2048),
        ("any:Quantity.unit", 2048),
        ("any:Quantity.system", 2048),
        ("any:Quantity.code", 2048),
    ]);
    for &(td, els) in &[
        ("Observation", &["basedOn", "partOf", "focus", "encounter", "issued", "dataAbsentReason", "specimen", "device", "derivedFrom", "referenceRange", "interpretation"][..]),
        ("Patient", &["identifier", "active", "telecom", "address", "maritalStatus", "multipleBirth", "photo", "contact", "communication", "generalPractitioner", "managingOrganization", "link"][..]),
        ("VisionPrescription", &["identifier", "encounter"][..]),
    ] {
        for &el in els {
            presence_p0.insert(format!("any:{td}.{el}"), 61440);
        }
    }

    let mut enum_weights = BTreeMap::new();
    enum_weights.insert("Bundle.type".into(), u16_map(&[("collection", 64)]));
    enum_weights.insert("Observation.status".into(), u16_map(&[("final", 64)]));
    enum_weights.insert("VisionPrescription.status".into(), u16_map(&[("active", 64), ("cancelled", 4)]));
    enum_weights.insert("VisionPrescription.lensSpecification.eye".into(), u16_map(&[("right", 32), ("left", 32)]));
    enum_weights.insert("Goal.lifecycleStatus".into(), u16_map(&[("active", 64)]));
    enum_weights.insert("MedicationStatement.status".into(), u16_map(&[("active", 64)]));

    let mut numeric_hints = BTreeMap::new();
    numeric_hints.insert("Quantity.value".into(), NumericHint { lo: -350, hi: 800, grid: 1 });

    let text_dict = [
        EYE_PROF,
        SYS_EYE,
        EXT_RX_EXP,
        EXT_BODY_SITE,
        "http://hl7.org/fhir/uv/eyecare/StructureDefinition/",
        "Snellen equivalent (derived)",
        "Visual acuity uncorrected (LogMAR)",
        "Visual acuity best corrected (LogMAR)",
        "Visual acuity habitual corrected (LogMAR)",
        "Structure of right eye proper",
        "Structure of left eye proper",
        "mm[Hg]",
        "{LogMAR}",
        "{ratio}",
        "[diop]",
        "20/20",
        "20/25",
        "20/30",
        "20/40",
        "20/50",
    ]
    .join("\n")
        + "\n";

    PriorObj {
        id: "eye-exam-prior-v1".into(),
        presence_p0,
        enum_weights,
        numeric_hints,
        hot_ordinals,
        text_dict_chunks: vec![text_dict],
        ..Default::default()
    }
}

fn build_eye_view() -> ViewObj {
    let mut roles = BTreeMap::new();
    roles.insert("patient".into(), role("Patient"));
    roles.insert("practitioner".into(), role("Practitioner"));
    roles.insert("organization".into(), role("Organization"));

    let mut bundle_defaults = BTreeMap::new();
    bundle_defaults.insert("type".into(), json!("collection"));
    bundle_defaults.insert("metaProfile".into(), json!(EYE_BUNDLE));

    let cat_exam = cat_json(SYS_OBS_CAT, "exam", "Exam");

    let closed = ViewProfile {
        id: "shc2-eye-exam-closed-v1".into(),
        match_rule: MatchRule {
            bundle_profile: Some(EYE_BUNDLE.into()),
            ..Default::default()
        },
        roles: roles.clone(),
        bundle_defaults,
        resource_rules: vec![
            rt_rule_id("Patient", BTreeMap::new(), Some(format!("{EYE_PROF}patient")), Some("{{entry_idx}}"), vec![]),
            rt_rule_id("Practitioner", BTreeMap::new(), Some(format!("{EYE_PROF}practitioner")), Some("{{entry_idx}}"), vec![]),
            rt_rule_id("Organization", BTreeMap::new(), Some(format!("{EYE_PROF}organization")), Some("{{entry_idx}}"), vec![]),
            rt_rule_id(
                "BodyStructure",
                BTreeMap::new(),
                Some(format!("{EYE_PROF}body-structure")),
                Some("{{entry_idx}}"),
                vec![
                    ("location", cc_json(SYS_SNOMED, "244486005", "Entire eye")),
                    ("patient", json!({ "$ref": "patient" })),
                ],
            ),
            rt_rule_id(
                "Condition",
                BTreeMap::new(),
                Some(format!("{EYE_PROF}condition")),
                Some("{{entry_idx}}"),
                vec![
                    ("category", cat_json(SYS_COND_CAT, "problem-list-item", "Problem List Item")),
                    ("clinicalStatus", cc_json(SYS_COND_CLIN, "active", "Active")),
                    ("verificationStatus", cc_json(SYS_COND_VER, "confirmed", "Confirmed")),
                    ("subject", json!({ "$ref": "patient" })),
                ],
            ),
            rt_rule_id(
                "MedicationStatement",
                BTreeMap::new(),
                Some(format!("{EYE_PROF}medication-statement")),
                Some("{{entry_idx}}"),
                vec![
                    ("status", json!("active")),
                    ("subject", json!({ "$ref": "patient" })),
                    ("dosage", json!([{ "route": cc_json(SYS_SNOMED, "54485002", "Ophthalmic route") }])),
                ],
            ),
            rt_rule_id(
                "Goal",
                BTreeMap::new(),
                Some(format!("{EYE_PROF}target-iop-goal")),
                Some("{{entry_idx}}"),
                vec![
                    ("lifecycleStatus", json!("active")),
                    ("subject", json!({ "$ref": "patient" })),
                ],
            ),
            rt_rule_id(
                "VisionPrescription",
                BTreeMap::new(),
                Some(format!("{EYE_PROF}vision-prescription")),
                Some("{{entry_idx}}"),
                vec![
                    ("status", json!("active")),
                    ("created", json!({ "$copySelf": "dateWritten" })),
                    ("patient", json!({ "$ref": "patient" })),
                    ("prescriber", json!({ "$ref": "practitioner" })),
                ],
            ),
            with_nested(
                code_rule(
                    "Observation",
                    &["79825-6", "79826-4"],
                    Some(format!("{EYE_PROF}pachymetry-obs")),
                    Some("{{entry_idx}}"),
                    vec![
                        ("status", json!("final")),
                        ("category", cat_exam.clone()),
                        ("subject", json!({ "$ref": "patient" })),
                        ("performer", json!([{ "$ref": "practitioner" }])),
                    ],
                ),
                vec![("valueQuantity", json!({ "unit": "um", "system": SYS_UCUM, "code": "um" }))],
            ),
            with_nested(
                code_rule(
                    "Observation",
                    &["79892-6", "79893-4"],
                    Some(format!("{EYE_PROF}iop-obs")),
                    Some("{{entry_idx}}"),
                    vec![
                        ("status", json!("final")),
                        ("category", cat_exam.clone()),
                        ("subject", json!({ "$ref": "patient" })),
                        ("performer", json!([{ "$ref": "practitioner" }])),
                    ],
                ),
                vec![("valueQuantity", json!({ "unit": "mmHg", "system": SYS_UCUM, "code": "mm[Hg]" }))],
            ),
            with_nested(
                code_rule(
                    "Observation",
                    &["79882-7", "79883-5", "79880-1", "79881-9", "397536007"],
                    Some(format!("{EYE_PROF}va-obs")),
                    Some("{{entry_idx}}"),
                    vec![
                        ("status", json!("final")),
                        ("category", cat_exam.clone()),
                        ("subject", json!({ "$ref": "patient" })),
                        ("performer", json!([{ "$ref": "practitioner" }])),
                        ("component", json!({ "$tableLookup": { "table": "logmar_snellen_comp", "keyPath": "valueQuantity.value" } })),
                    ],
                ),
                vec![("valueQuantity", json!({ "unit": "LogMAR", "system": SYS_UCUM, "code": "{LogMAR}" }))],
            ),
            with_nested(
                code_rule(
                    "Observation",
                    &["71485-7", "71484-0"],
                    Some(format!("{EYE_PROF}cup-disc-obs")),
                    Some("{{entry_idx}}"),
                    vec![
                        ("status", json!("final")),
                        ("category", cat_exam.clone()),
                        ("subject", json!({ "$ref": "patient" })),
                        ("performer", json!([{ "$ref": "practitioner" }])),
                    ],
                ),
                vec![("valueQuantity", json!({ "unit": "ratio", "system": SYS_UCUM, "code": "{ratio}" }))],
            ),
            with_nested(
                code_rule(
                    "Observation",
                    &["vf-mean-deviation", "vf-pattern-std-dev"],
                    Some(format!("{EYE_PROF}vf-obs")),
                    Some("{{entry_idx}}"),
                    vec![
                        ("status", json!("final")),
                        ("category", cat_exam.clone()),
                        ("subject", json!({ "$ref": "patient" })),
                        ("performer", json!([{ "$ref": "practitioner" }])),
                    ],
                ),
                vec![("valueQuantity", json!({ "unit": "dB", "system": SYS_UCUM, "code": "dB" }))],
            ),
            with_nested(
                code_rule(
                    "Observation",
                    &["oct-rnfl-avg-thickness"],
                    Some(format!("{EYE_PROF}rnfl-obs")),
                    Some("{{entry_idx}}"),
                    vec![
                        ("status", json!("final")),
                        ("category", cat_exam.clone()),
                        ("subject", json!({ "$ref": "patient" })),
                        ("performer", json!([{ "$ref": "practitioner" }])),
                    ],
                ),
                vec![("valueQuantity", json!({ "unit": "um", "system": SYS_UCUM, "code": "um" }))],
            ),
            with_nested(
                code_rule(
                    "Observation",
                    &["251794006"],
                    Some(format!("{EYE_PROF}refraction-obs")),
                    Some("{{entry_idx}}"),
                    vec![
                        ("status", json!("final")),
                        ("category", cat_exam.clone()),
                        ("subject", json!({ "$ref": "patient" })),
                        ("performer", json!([{ "$ref": "practitioner" }])),
                    ],
                ),
                vec![("component.valueQuantity", json!({ "system": SYS_UCUM }))],
            ),
            with_nested(
                code_rule(
                    "Observation",
                    &["8639-7"],
                    Some(format!("{EYE_PROF}pd-obs")),
                    Some("{{entry_idx}}"),
                    vec![
                        ("status", json!("final")),
                        ("category", cat_exam.clone()),
                        ("subject", json!({ "$ref": "patient" })),
                        ("performer", json!([{ "$ref": "practitioner" }])),
                    ],
                ),
                vec![
                    ("valueQuantity", json!({ "unit": "mm", "system": SYS_UCUM, "code": "mm" })),
                    ("component.valueQuantity", json!({ "unit": "mm", "system": SYS_UCUM, "code": "mm" })),
                ],
            ),
            rt_rule_id(
                "Observation",
                BTreeMap::new(),
                None,
                Some("{{entry_idx}}"),
                vec![
                    ("status", json!("final")),
                    ("category", cat_exam),
                    ("subject", json!({ "$ref": "patient" })),
                    ("performer", json!([{ "$ref": "practitioner" }])),
                ],
            ),
        ],
        ..Default::default()
    };

    let open_world = ViewProfile {
        id: "eye-exam-open-world-v1".into(),
        match_rule: MatchRule { always: true, ..Default::default() },
        roles,
        resource_rules: vec![
            rt_rule("VisionPrescription", BTreeMap::new(), None, vec![
                ("status", json!("active")),
                ("created", json!({ "$copySelf": "dateWritten" })),
                ("patient", json!({ "$ref": "patient" })),
            ]),
            rt_rule("Observation", BTreeMap::new(), None, vec![
                ("status", json!("final")),
                ("subject", json!({ "$ref": "patient" })),
            ]),
            rt_rule("BodyStructure", BTreeMap::new(), None, vec![("patient", json!({ "$ref": "patient" }))]),
            rt_rule("Condition", BTreeMap::new(), None, vec![("subject", json!({ "$ref": "patient" }))]),
        ],
        ..Default::default()
    };

    ViewObj {
        id: "eye-exam-view-v1".into(),
        profiles: vec![closed, open_world],
    }
}

fn register_eye_exam(
    store: &mut MerkleStore,
    shared: &SharedAssets,
    manifests: &mut BTreeMap<String, Sha256Hash>,
    overlay_objects: &mut BTreeMap<String, Vec<(&'static str, Sha256Hash)>>,
) -> Result<()> {
    let cs_slugs = ["loinc", "ucum", "snomed-ct-int"];
    let vocab_obj = build_eye_vocab();
    let owned_codes = vocab_system_code_lists(&vocab_obj)?;
    let hot_ords = compile_hot_from_owned(shared, &cs_slugs, std::slice::from_ref(&vocab_obj), &owned_codes)?;

    let v_h = store.put_vocab(&vocab_obj)?;
    let p_h = store.put_prior(&build_eye_prior(hot_ords))?;
    let t_h = store.put_table(&build_eye_tables())?;
    let vw_h = store.put_view(&build_eye_view())?;
    let m_h = shared.put_domain_manifest(
        store,
        "eye-exam-v1",
        &cs_slugs,
        &[v_h],
        &[p_h],
        &[t_h],
        &[vw_h],
    )?;
    manifests.insert("eye-exam".into(), m_h);
    overlay_objects.insert(
        "eye-exam".into(),
        vec![("vocab", v_h), ("prior", p_h), ("table", t_h), ("view", vw_h), ("manifest", m_h)],
    );
    Ok(())
}

// ===========================================================================
// 5. `oncology-mcode` — HL7 US mCODE STU4 4.0.0
// ===========================================================================

const MCODE_PROF: &str = "https://lab.smarthealth.cards/StructureDefinition/shc2-oncology-mcode-";
const MCODE_BUNDLE: &str = "https://lab.smarthealth.cards/StructureDefinition/shc2-oncology-mcode-bundle";
const US_MCODE_PROF: &str = "http://hl7.org/fhir/us/mcode/StructureDefinition/";
const SYS_FLAG_CAT: &str = "http://terminology.hl7.org/CodeSystem/flag-category";
const AJCC_METHOD_DISP: &str =
    "American Joint Committee on Cancer, Cancer Staging Manual, 8th edition neoplasm staging system";

fn build_mcode_vocab(repo_root: &Path) -> Result<VocabObj> {
    let tpk_path = repo_root.join("assets/merkle-inputs/domains/oncology-mcode.tpk.br");
    let mut vocab = import_tpk2_to_vocab(&tpk_path, "oncology-mcode-vocab-v1")?;

    vocab.exact_uris = s_vec(&[
        MCODE_BUNDLE,
        "http://hl7.org/fhir/us/mcode/StructureDefinition/mcode-laterality-qualifier",
        "http://hl7.org/fhir/us/mcode/StructureDefinition/mcode-histology-morphology-behavior",
        "http://hl7.org/fhir/us/mcode/StructureDefinition/mcode-cancer-disease-status-evidence-type",
        "http://hl7.org/fhir/us/mcode/StructureDefinition/mcode-procedure-intent",
        "http://hl7.org/fhir/us/mcode/StructureDefinition/mcode-radiotherapy-sessions",
        "http://hl7.org/fhir/us/mcode/StructureDefinition/mcode-radiotherapy-dose-delivered-to-volume",
        "http://hl7.org/fhir/us/mcode/StructureDefinition/mcode-radiotherapy-modality-and-technique",
        "http://hl7.org/fhir/us/mcode/StructureDefinition/mcode-radiotherapy-modality",
        "http://hl7.org/fhir/us/mcode/StructureDefinition/mcode-radiotherapy-technique",
        "http://hl7.org/fhir/StructureDefinition/condition-related",
        "http://www.genenames.org",
        SYS_ICD10,
        "http://hl7.org/fhir/sid/icd-o-3",
        "http://www.ncbi.nlm.nih.gov/gtr",
        "http://ncicb.nci.nih.gov/xml/owl/EVS/Thesaurus.owl",
        SYS_CODEC_PROV,
        "https://lab.smarthealth.cards/StructureDefinition/shc2-oncology-mcode-patient",
        "https://lab.smarthealth.cards/StructureDefinition/shc2-oncology-mcode-practitioner",
        "https://lab.smarthealth.cards/StructureDefinition/shc2-oncology-mcode-organization",
        "https://lab.smarthealth.cards/StructureDefinition/shc2-oncology-mcode-primary-cancer-condition",
        "https://lab.smarthealth.cards/StructureDefinition/shc2-oncology-mcode-secondary-cancer-condition",
        "https://lab.smarthealth.cards/StructureDefinition/shc2-oncology-mcode-tnm-stage-group",
        "https://lab.smarthealth.cards/StructureDefinition/shc2-oncology-mcode-cancer-stage",
        "https://lab.smarthealth.cards/StructureDefinition/shc2-oncology-mcode-tnm-primary-tumor",
        "https://lab.smarthealth.cards/StructureDefinition/shc2-oncology-mcode-tnm-regional-nodes",
        "https://lab.smarthealth.cards/StructureDefinition/shc2-oncology-mcode-tnm-distant-metastases",
        "https://lab.smarthealth.cards/StructureDefinition/shc2-oncology-mcode-cancer-disease-status",
        "https://lab.smarthealth.cards/StructureDefinition/shc2-oncology-mcode-ecog-performance-status",
        "https://lab.smarthealth.cards/StructureDefinition/shc2-oncology-mcode-karnofsky-performance-status",
        "https://lab.smarthealth.cards/StructureDefinition/shc2-oncology-mcode-genomic-variant",
        "https://lab.smarthealth.cards/StructureDefinition/shc2-oncology-mcode-tumor-marker-test",
        "https://lab.smarthealth.cards/StructureDefinition/shc2-oncology-mcode-medication-statement",
        "https://lab.smarthealth.cards/StructureDefinition/shc2-oncology-mcode-immunotherapy-flag",
        "https://lab.smarthealth.cards/StructureDefinition/shc2-oncology-mcode-radiotherapy-volume",
        "https://lab.smarthealth.cards/StructureDefinition/shc2-oncology-mcode-radiotherapy-course-summary",
        "https://lab.smarthealth.cards/StructureDefinition/shc2-oncology-mcode-surgical-procedure",
    ]);
    vocab.url_prefixes = s_vec(&[
        MCODE_PROF,
        US_MCODE_PROF,
        "http://hl7.org/fhir/us/core/StructureDefinition/",
    ]);

    for sys in &vocab.systems {
        let codes = sys.decode_concepts()?;
        let wm: BTreeMap<String, u16> = codes.into_iter().map(|c| (c.code, 2048)).collect();
        if !wm.is_empty() {
            vocab.hot_weights.insert(sys.uri.clone(), wm);
        }
    }
    vocab.hot_weights.entry(SYS_UCUM.into()).or_default().insert("cGy".into(), 2048);
    Ok(vocab)
}

fn build_mcode_tables() -> TableObj {
    let mut tables = BTreeMap::new();
    let mut table_rules = Vec::new();

    // ECOG 0..4 valueInteger -> full LOINC LL529-9 interpretation array
    let mut ecog_tbl = BTreeMap::new();
    for (score, code, disp) in [
        ("0", "LA9622-7", "Fully active, able to carry on all pre-disease performance without restriction"),
        ("1", "LA9623-5", "Restricted in physically strenuous activity but ambulatory and able to carry out work of a light or sedentary nature, e.g., light house work, office work"),
        ("2", "LA9624-3", "Ambulatory and capable of all selfcare but unable to carry out any work activities. Up and about more than 50% of waking hours"),
        ("3", "LA9625-0", "Capable of only limited selfcare, confined to bed or chair more than 50% of waking hours"),
        ("4", "LA9626-8", "Completely disabled. Cannot carry on any selfcare. Totally confined to bed or chair"),
    ] {
        ecog_tbl.insert(score.to_owned(), json!([cc_json(SYS_LOINC, code, disp)]));
    }
    tables.insert("ecog_interp".into(), ecog_tbl);

    push_cc_table(
        &mut tables,
        &mut table_rules,
        "mcode_std_cc_rule",
        "mcode_std_ccs",
        &[
            ("cond_prob", SYS_COND_CAT, "problem-list-item", "Problem List Item"),
            ("cond_act", SYS_COND_CLIN, "active", "Active"),
            ("cond_rem", SYS_COND_CLIN, "remission", "Remission"),
            ("cond_res", SYS_COND_CLIN, "resolved", "Resolved"),
            ("cond_rec", SYS_COND_CLIN, "recurrence", "Recurrence"),
            ("cond_conf", SYS_COND_VER, "confirmed", "Confirmed"),
            ("obs_exam", SYS_OBS_CAT, "exam", "Exam"),
            ("obs_lab", SYS_OBS_CAT, "laboratory", "Laboratory"),
            ("flag_drug", SYS_FLAG_CAT, "drug", "Drug"),
            ("ajcc8", SYS_SNOMED, "897275008", AJCC_METHOD_DISP),
            ("tnm_c_grp", SYS_SNOMED, "399537006", "Clinical TNM stage grouping"),
            ("tnm_p_grp", SYS_SNOMED, "399588009", "Pathologic TNM stage grouping"),
            ("tnm_c_t", SYS_SNOMED, "399504009", "cT category"),
            ("tnm_p_t", SYS_SNOMED, "384625004", "pT category"),
            ("tnm_c_n", SYS_SNOMED, "399534004", "cN category"),
            ("tnm_p_n", SYS_SNOMED, "371494008", "pN category"),
            ("tnm_c_m", SYS_SNOMED, "399387003", "cM category"),
            ("tnm_p_m", SYS_SNOMED, "371497001", "pM category"),
            ("stg_0", SYS_SNOMED, "1222605001", "0 (AJCC)"),
            ("stg_1", SYS_SNOMED, "1222723001", "I (AJCC)"),
            ("stg_1a", SYS_SNOMED, "1222724007", "IA (AJCC)"),
            ("stg_1b", SYS_SNOMED, "1222728005", "IB (AJCC)"),
            ("stg_2", SYS_SNOMED, "1222765007", "II (AJCC)"),
            ("stg_2a", SYS_SNOMED, "1222766008", "IIA (AJCC)"),
            ("stg_2b", SYS_SNOMED, "1222769001", "IIB (AJCC)"),
            ("stg_3", SYS_SNOMED, "1222801008", "III (AJCC)"),
            ("stg_3a", SYS_SNOMED, "1222802001", "IIIA (AJCC)"),
            ("stg_3b", SYS_SNOMED, "1222805004", "IIIB (AJCC)"),
            ("stg_3c", SYS_SNOMED, "1222806003", "IIIC (AJCC)"),
            ("stg_4", SYS_SNOMED, "1222837003", "IV (AJCC)"),
            ("stg_4a", SYS_SNOMED, "1222838008", "IVA (AJCC)"),
            ("stg_4b", SYS_SNOMED, "1222841004", "IVB (AJCC)"),
            ("ds_code", SYS_LOINC, "97509-4", "Cancer Disease Progression"),
            ("ds_imp", SYS_SNOMED, "268910001", "Patient's condition improved (finding)"),
            ("ds_stb", SYS_SNOMED, "359746009", "Patient's condition stable (finding)"),
            ("ds_wrs", SYS_SNOMED, "271299001", "Patient's condition worsened (finding)"),
            ("ds_und", SYS_SNOMED, "709137006", "Patient condition undetermined (finding)"),
            ("ecog_code", SYS_LOINC, "89247-1", "ECOG Performance Status score"),
            ("kps_code", SYS_LOINC, "89243-0", "Karnofsky Performance Status score"),
            ("gene_studied", SYS_LOINC, "48018-6", "Gene studied [ID]"),
            ("var_pres", SYS_LOINC, "LA9633-4", "Present"),
            ("var_abs", SYS_LOINC, "LA9634-2", "Absent"),
            ("var_ind", SYS_LOINC, "LA11884-6", "Indeterminate"),
            ("var_nc", SYS_LOINC, "LA18198-4", "No call"),
            ("lat_l", SYS_SNOMED, "7771000", "Left"),
            ("lat_r", SYS_SNOMED, "24028007", "Right"),
            ("lat_bi", SYS_SNOMED, "51440002", "Right and left"),
            ("lat_mid", SYS_SNOMED, "399488007", "Midline"),
            ("rt_cat", SYS_SNOMED, "108290001", "Radiation oncology AND/OR radiotherapy"),
            ("rt_code", SYS_SNOMED, "1217123003", "Radiotherapy course of treatment (regime/therapy)"),
            ("surg_cat", SYS_SNOMED, "387713003", "Surgical procedure"),
            ("mrg_r0", SYS_SNOMED, "55182004", "Surgical margin uninvolved by tumor"),
            ("mrg_r1", SYS_SNOMED, "1222639002", "R1 (AJCC)"),
            ("mrg_r2", SYS_SNOMED, "1222640000", "R2 (AJCC)"),
            ("int_cur", SYS_SNOMED, "373808002", "Curative - procedure intent"),
            ("int_adj", SYS_SNOMED, "373846009", "Adjuvant - intent"),
            ("int_neo", SYS_SNOMED, "373847000", "Neoadjuvant intent"),
            ("int_pal", SYS_SNOMED, "363676003", "Palliative - procedure intent"),
            ("rt_phot", SYS_SNOMED, "1156506007", "External beam radiation therapy using photons"),
            ("rt_imrt", SYS_SNOMED, "441799006", "Intensity modulated radiation therapy"),
            ("rt_prot", SYS_SNOMED, "10611004", "External beam radiation therapy protons"),
            ("rt_brachy", SYS_SNOMED, "394902000", "High dose brachytherapy"),
        ],
    );

    let mut tag_tbl = BTreeMap::new();
    tag_tbl.insert(
        "irae_derived".into(),
        json!({
            "system": SYS_CODEC_PROV,
            "code": "codec-derived",
            "display": "Synthesized by deterministic WASM codec for immune checkpoint inhibitor safety"
        }),
    );
    tables.insert("mcode_codings".into(), tag_tbl);
    table_rules.push(TableRule {
        id: "mcode_coding_rule".into(),
        target_type: "Coding".into(),
        table: "mcode_codings".into(),
        key_order: s_vec(&["irae_derived"]),
        template: json!({ "system": "{{system}}", "code": "{{code}}", "display": "{{display}}" }),
    });

    TableObj {
        id: "oncology-mcode-tables-v1".into(),
        tables,
        table_rules,
    }
}

fn build_mcode_prior(hot_ordinals: BTreeMap<String, Vec<u32>>) -> PriorObj {
    let mut presence_p0 = u16_map(&[
        ("any:Bundle.type", 2048),
        ("any:Bundle.entry", 2048),
        ("any:Condition.clinicalStatus", 2048),
        ("any:Condition.verificationStatus", 2048),
        ("any:Condition.category", 2048),
        ("any:Condition.code", 2048),
        ("any:Condition.bodySite", 4096),
        ("any:Condition.subject", 2048),
        ("any:Observation.status", 2048),
        ("any:Observation.code", 2048),
        ("any:Observation.subject", 2048),
        ("any:Observation.focus", 4096),
        ("any:Observation.value", 4096),
        ("any:MedicationStatement.status", 2048),
        ("any:MedicationStatement.medication", 2048),
        ("any:MedicationStatement.subject", 2048),
        ("any:Procedure.status", 2048),
        ("any:Procedure.category", 2048),
        ("any:Procedure.code", 2048),
        ("any:Procedure.subject", 2048),
        ("any:Procedure.reasonReference", 4096),
        ("any:BodyStructure.location", 2048),
        ("any:BodyStructure.patient", 2048),
    ]);
    for &(td, els) in &[
        ("Condition", &["severity", "encounter", "abatement", "asserter", "evidence"][..]),
        ("Observation", &["basedOn", "partOf", "encounter", "issued", "dataAbsentReason", "bodySite", "specimen", "device", "derivedFrom", "referenceRange"][..]),
        ("MedicationStatement", &["basedOn", "partOf", "category", "context", "dateAsserted", "informationSource", "derivedFrom", "reasonCode", "dosage"][..]),
        ("Procedure", &["instantiatesCanonical", "instantiatesUri", "basedOn", "partOf", "statusReason", "encounter", "recorder", "asserter", "performer", "location", "reasonCode", "report", "complication", "complicationDetail", "followUp", "focalDevice", "usedReference", "usedCode"][..]),
    ] {
        for &el in els {
            presence_p0.insert(format!("any:{td}.{el}"), 61440);
        }
    }

    let mut enum_weights = BTreeMap::new();
    enum_weights.insert("Bundle.type".into(), u16_map(&[("collection", 64), ("document", 4)]));
    enum_weights.insert("Observation.status".into(), u16_map(&[("final", 64), ("preliminary", 4)]));
    enum_weights.insert("MedicationStatement.status".into(), u16_map(&[("active", 48), ("completed", 32), ("stopped", 16), ("intended", 4), ("on-hold", 4)]));
    enum_weights.insert("MedicationRequest.status".into(), u16_map(&[("active", 48), ("completed", 32), ("stopped", 8)]));
    enum_weights.insert("MedicationRequest.intent".into(), u16_map(&[("order", 64), ("plan", 8)]));
    enum_weights.insert("Procedure.status".into(), u16_map(&[("completed", 64), ("in-progress", 16)]));
    enum_weights.insert("Flag.status".into(), u16_map(&[("active", 64)]));
    enum_weights.insert("Patient.gender".into(), u16_map(&[("female", 32), ("male", 32), ("other", 4), ("unknown", 4)]));

    let text_dict = [
        MCODE_PROF,
        US_MCODE_PROF,
        "mcode-laterality-qualifier",
        "mcode-histology-morphology-behavior",
        "mcode-procedure-intent",
        "mcode-radiotherapy-sessions",
        "mcode-radiotherapy-dose-delivered-to-volume",
        "mcode-radiotherapy-modality-and-technique",
        "http://www.genenames.org",
        "http://hl7.org/fhir/sid/icd-10-cm",
        "Malignant neoplasm of ",
        "Genetic variant assessment",
        "Cycles completed: ",
        "Cardiotoxic cumulative dose: ",
        AJCC_METHOD_DISP,
    ]
    .join("\n")
        + "\n";

    PriorObj {
        id: "oncology-mcode-prior-v1".into(),
        presence_p0,
        enum_weights,
        hot_ordinals,
        text_dict_chunks: vec![text_dict],
        ..Default::default()
    }
}

fn build_mcode_view() -> ViewObj {
    let mut roles = BTreeMap::new();
    roles.insert("patient".into(), role("Patient"));
    roles.insert("practitioner".into(), role("Practitioner"));
    roles.insert("organization".into(), role("Organization"));
    roles.insert("primary_cancer".into(), role("Condition"));

    let mut bundle_defaults = BTreeMap::new();
    bundle_defaults.insert("type".into(), json!("collection"));
    bundle_defaults.insert("metaProfile".into(), json!(MCODE_BUNDLE));

    let cond_active = cc_json(SYS_COND_CLIN, "active", "Active");
    let cond_conf = cc_json(SYS_COND_VER, "confirmed", "Confirmed");
    let cond_prob = cat_json(SYS_COND_CAT, "problem-list-item", "Problem List Item");
    let cat_exam = cat_json(SYS_OBS_CAT, "exam", "Exam");
    let cat_lab = cat_json(SYS_OBS_CAT, "laboratory", "Laboratory");
    let ajcc8 = cc_json(SYS_SNOMED, "897275008", AJCC_METHOD_DISP);

    let closed = ViewProfile {
        id: "shc2-oncology-mcode-closed-v1".into(),
        match_rule: MatchRule {
            bundle_profile: Some(MCODE_BUNDLE.into()),
            ..Default::default()
        },
        roles: roles.clone(),
        bundle_defaults,
        resource_rules: vec![
            rt_rule_id(
                "Patient",
                BTreeMap::new(),
                Some(format!("{MCODE_PROF}patient")),
                Some("{{entry_idx}}"),
                vec![("managingOrganization", json!({ "$ref": "organization" }))],
            ),
            rt_rule_id("Practitioner", BTreeMap::new(), Some(format!("{MCODE_PROF}practitioner")), Some("{{entry_idx}}"), vec![]),
            rt_rule_id("Organization", BTreeMap::new(), Some(format!("{MCODE_PROF}organization")), Some("{{entry_idx}}"), vec![]),
            code_rule(
                "Condition",
                &["128462008"],
                Some(format!("{MCODE_PROF}secondary-cancer-condition")),
                Some("{{entry_idx}}"),
                vec![
                    ("clinicalStatus", cond_active.clone()),
                    ("verificationStatus", cond_conf.clone()),
                    ("category", cond_prob.clone()),
                    ("subject", json!({ "$ref": "patient" })),
                ],
            ),
            rt_rule_id(
                "Condition",
                BTreeMap::new(),
                Some(format!("{MCODE_PROF}primary-cancer-condition")),
                Some("{{entry_idx}}"),
                vec![
                    ("clinicalStatus", cond_active),
                    ("verificationStatus", cond_conf),
                    ("category", cond_prob),
                    ("subject", json!({ "$ref": "patient" })),
                    ("recorder", json!({ "$ref": "practitioner" })),
                ],
            ),
            code_rule(
                "Observation",
                &["399537006", "399588009"],
                Some(format!("{MCODE_PROF}tnm-stage-group")),
                Some("{{entry_idx}}"),
                vec![
                    ("status", json!("final")),
                    ("subject", json!({ "$ref": "patient" })),
                    ("focus", json!([{ "$ref": "primary_cancer" }])),
                    ("method", ajcc8.clone()),
                ],
            ),
            code_rule(
                "Observation",
                &["399504009", "384625004"],
                Some(format!("{MCODE_PROF}tnm-primary-tumor")),
                Some("{{entry_idx}}"),
                vec![
                    ("status", json!("final")),
                    ("subject", json!({ "$ref": "patient" })),
                    ("focus", json!([{ "$ref": "primary_cancer" }])),
                    ("method", ajcc8.clone()),
                ],
            ),
            code_rule(
                "Observation",
                &["399534004", "371494008"],
                Some(format!("{MCODE_PROF}tnm-regional-nodes")),
                Some("{{entry_idx}}"),
                vec![
                    ("status", json!("final")),
                    ("subject", json!({ "$ref": "patient" })),
                    ("focus", json!([{ "$ref": "primary_cancer" }])),
                    ("method", ajcc8.clone()),
                ],
            ),
            code_rule(
                "Observation",
                &["399387003", "371497001"],
                Some(format!("{MCODE_PROF}tnm-distant-metastases")),
                Some("{{entry_idx}}"),
                vec![
                    ("status", json!("final")),
                    ("subject", json!({ "$ref": "patient" })),
                    ("focus", json!([{ "$ref": "primary_cancer" }])),
                    ("method", ajcc8),
                ],
            ),
            code_rule(
                "Observation",
                &["97509-4"],
                Some(format!("{MCODE_PROF}cancer-disease-status")),
                Some("{{entry_idx}}"),
                vec![
                    ("status", json!("final")),
                    ("subject", json!({ "$ref": "patient" })),
                    ("focus", json!([{ "$ref": "primary_cancer" }])),
                ],
            ),
            code_rule(
                "Observation",
                &["89247-1"],
                Some(format!("{MCODE_PROF}ecog-performance-status")),
                Some("{{entry_idx}}"),
                vec![
                    ("status", json!("final")),
                    ("category", cat_exam.clone()),
                    ("subject", json!({ "$ref": "patient" })),
                    ("interpretation", json!({ "$tableLookup": { "table": "ecog_interp", "keyPath": "valueInteger" } })),
                ],
            ),
            code_rule(
                "Observation",
                &["89243-0"],
                Some(format!("{MCODE_PROF}karnofsky-performance-status")),
                Some("{{entry_idx}}"),
                vec![
                    ("status", json!("final")),
                    ("category", cat_exam),
                    ("subject", json!({ "$ref": "patient" })),
                ],
            ),
            with_nested(
                code_rule(
                    "Observation",
                    &["69548-6"],
                    Some(format!("{MCODE_PROF}genomic-variant")),
                    Some("{{entry_idx}}"),
                    vec![
                        ("status", json!("final")),
                        ("category", cat_lab.clone()),
                        ("subject", json!({ "$ref": "patient" })),
                        ("focus", json!([{ "$ref": "primary_cancer" }])),
                    ],
                ),
                vec![("component.code", cc_json(SYS_LOINC, "48018-6", "Gene studied [ID]"))],
            ),
            code_rule(
                "Observation",
                &["85337-4", "85339-0", "48676-1", "85147-7", "81695-9", "94076-7"],
                Some(format!("{MCODE_PROF}tumor-marker-test")),
                Some("{{entry_idx}}"),
                vec![
                    ("status", json!("final")),
                    ("category", cat_lab),
                    ("subject", json!({ "$ref": "patient" })),
                    ("focus", json!([{ "$ref": "primary_cancer" }])),
                ],
            ),
            rt_rule_id(
                "Observation",
                BTreeMap::new(),
                None,
                Some("{{entry_idx}}"),
                vec![
                    ("status", json!("final")),
                    ("subject", json!({ "$ref": "patient" })),
                    ("focus", json!([{ "$ref": "primary_cancer" }])),
                ],
            ),
            rt_rule_id(
                "MedicationStatement",
                BTreeMap::new(),
                Some(format!("{MCODE_PROF}medication-statement")),
                Some("{{entry_idx}}"),
                vec![
                    ("status", json!("active")),
                    ("subject", json!({ "$ref": "patient" })),
                    ("reasonReference", json!([{ "$ref": "primary_cancer" }])),
                ],
            ),
            rt_rule_id(
                "MedicationRequest",
                BTreeMap::new(),
                None,
                Some("{{entry_idx}}"),
                vec![
                    ("status", json!("active")),
                    ("intent", json!("order")),
                    ("subject", json!({ "$ref": "patient" })),
                ],
            ),
            with_nested(
                rt_rule_id(
                    "Flag",
                    BTreeMap::new(),
                    None,
                    Some("{{entry_idx}}"),
                    vec![
                        ("meta", json!({
                            "profile": [format!("{MCODE_PROF}immunotherapy-flag")],
                            "tag": [{
                                "system": SYS_CODEC_PROV,
                                "code": "codec-derived",
                                "display": "Synthesized by deterministic WASM codec for immune checkpoint inhibitor safety"
                            }]
                        })),
                        ("status", json!("active")),
                        ("category", cat_json(SYS_FLAG_CAT, "drug", "Drug")),
                        ("subject", json!({ "$ref": "patient" })),
                        ("author", json!({ "$ref": "practitioner" })),
                    ],
                ),
                vec![("code", json!({ "coding": [{ "system": SYS_SNOMED, "code": "76334006", "display": "Immunological therapy" }] }))],
            ),
            with_nested(
                rt_rule_id(
                    "BodyStructure",
                    BTreeMap::new(),
                    Some(format!("{MCODE_PROF}radiotherapy-volume")),
                    Some("{{entry_idx}}"),
                    vec![("patient", json!({ "$ref": "patient" }))],
                ),
                vec![("location", json!({ "coding": [{ "system": SYS_SNOMED, "code": "123037004", "display": "Body structure" }] }))],
            ),
            with_nested(
                code_rule(
                    "Procedure",
                    &["1217123003"],
                    Some(format!("{MCODE_PROF}radiotherapy-course-summary")),
                    Some("{{entry_idx}}"),
                    vec![
                        ("status", json!("completed")),
                        ("category", cc_json(SYS_SNOMED, "108290001", "Radiation oncology AND/OR radiotherapy")),
                        ("subject", json!({ "$ref": "patient" })),
                        ("reasonReference", json!([{ "$ref": "primary_cancer" }])),
                    ],
                ),
                vec![("extension.extension.valueQuantity", json!({ "unit": "cGy", "system": SYS_UCUM, "code": "cGy" }))],
            ),
            rt_rule_id(
                "Procedure",
                BTreeMap::new(),
                Some(format!("{MCODE_PROF}surgical-procedure")),
                Some("{{entry_idx}}"),
                vec![
                    ("status", json!("completed")),
                    ("category", cc_json(SYS_SNOMED, "387713003", "Surgical procedure")),
                    ("subject", json!({ "$ref": "patient" })),
                    ("reasonReference", json!([{ "$ref": "primary_cancer" }])),
                ],
            ),
        ],
        ..Default::default()
    };

    let open_world = ViewProfile {
        id: "oncology-mcode-open-world-v1".into(),
        match_rule: MatchRule { always: true, ..Default::default() },
        roles,
        resource_rules: vec![
            rt_rule("Condition", BTreeMap::new(), None, vec![("subject", json!({ "$ref": "patient" }))]),
            rt_rule("Observation", BTreeMap::new(), None, vec![
                ("status", json!("final")),
                ("subject", json!({ "$ref": "patient" })),
            ]),
            rt_rule("MedicationStatement", BTreeMap::new(), None, vec![("subject", json!({ "$ref": "patient" }))]),
            rt_rule("MedicationRequest", BTreeMap::new(), None, vec![
                ("status", json!("active")),
                ("intent", json!("order")),
                ("subject", json!({ "$ref": "patient" })),
            ]),
            rt_rule("Procedure", BTreeMap::new(), None, vec![
                ("status", json!("completed")),
                ("subject", json!({ "$ref": "patient" })),
            ]),
            rt_rule("BodyStructure", BTreeMap::new(), None, vec![("patient", json!({ "$ref": "patient" }))]),
        ],
        ..Default::default()
    };

    ViewObj {
        id: "oncology-mcode-view-v1".into(),
        profiles: vec![closed, open_world],
    }
}

fn register_oncology_mcode(
    store: &mut MerkleStore,
    repo_root: &Path,
    shared: &SharedAssets,
    manifests: &mut BTreeMap<String, Sha256Hash>,
    overlay_objects: &mut BTreeMap<String, Vec<(&'static str, Sha256Hash)>>,
) -> Result<()> {
    let cs_slugs = ["loinc", "ucum", "icd-10-cm", "rxnorm", "snomed-ct-int"];
    let vocab_obj = build_mcode_vocab(repo_root)?;
    let owned_codes = vocab_system_code_lists(&vocab_obj)?;
    let hot_ords = compile_hot_from_owned(shared, &cs_slugs, std::slice::from_ref(&vocab_obj), &owned_codes)?;

    let v_h = store.put_vocab(&vocab_obj)?;
    let p_h = store.put_prior(&build_mcode_prior(hot_ords))?;
    let t_h = store.put_table(&build_mcode_tables())?;
    let vw_h = store.put_view(&build_mcode_view())?;
    let m_h = shared.put_domain_manifest(
        store,
        "oncology-mcode-v1",
        &cs_slugs,
        &[v_h],
        &[p_h],
        &[t_h],
        &[vw_h],
    )?;
    manifests.insert("oncology-mcode".into(), m_h);
    overlay_objects.insert(
        "oncology-mcode".into(),
        vec![("vocab", v_h), ("prior", p_h), ("table", t_h), ("view", vw_h), ("manifest", m_h)],
    );
    Ok(())
}

// ===========================================================================
// 6. `growth-chart` — Pediatric Anthropometric Growth Chart
// ===========================================================================

const GROWTH_PROF: &str = "https://lab.smarthealth.cards/StructureDefinition/shc2-growth-chart-";
const GROWTH_BUNDLE: &str = "https://lab.smarthealth.cards/StructureDefinition/shc2-growth-chart-bundle";
const SYS_GROWTH: &str = "https://lab.smarthealth.cards/CodeSystem/growth-chart";
const BMI_DERIVED_DISP: &str = "Computed deterministically by WASM codec from height and weight";

fn build_growth_vocab() -> VocabObj {
    let loinc_pairs: &[(&str, &str)] = &[
        ("8302-2", "Body height"),
        ("8306-3", "Body height --lying"),
        ("8308-9", "Body height --standing"),
        ("3137-7", "Body height Measured"),
        ("3138-5", "Body height Stated"),
        ("29463-7", "Body weight"),
        ("3141-9", "Body weight Measured"),
        ("8339-4", "Birth weight Measured"),
        ("89269-5", "Body height Measured --at birth"),
        ("39156-5", "Body mass index (BMI) [Ratio]"),
        ("59576-9", "Body mass index (BMI) [Percentile] Per age and sex"),
        ("77606-2", "Weight-for-length Per age and sex"),
        ("9843-4", "Head Occipital-frontal circumference"),
        ("8287-5", "Head Occipital-frontal circumference by Tape measure"),
        ("8289-1", "Head Occipital-frontal circumference Percentile"),
        ("76516-4", "Gestational age--at birth"),
        ("18185-9", "Gestational age"),
        ("11884-4", "Gestational age Estimated"),
        ("85151-9", "XR Bone age"),
        ("37362-1", "Bone age"),
        ("85353-1", "Vital signs, weight, height, head circumference, oxygen saturation and BMI panel"),
        ("8277-6", "Body surface area"),
        ("56086-2", "Chest Circumference"),
        ("56072-2", "Circumference Mid upper arm - right"),
        ("8280-0", "Waist Circumference at umbilicus by Tape measure"),
    ];

    let ucum_pairs: &[(&str, &str)] = &[
        ("cm", "cm"),
        ("kg", "kg"),
        ("g", "g"),
        ("kg/m2", "kg/m2"),
        ("mo", "mo"),
        ("wk", "wk"),
        ("d", "d"),
        ("a", "yr"),
        ("m", "m"),
        ("%", "%"),
        ("[in_i]", "in"),
        ("[lb_av]", "lb"),
        ("[oz_av]", "oz"),
    ];

    let snomed_pairs: &[(&str, &str)] = &[
        ("248333004", "Standing height"),
        ("248334005", "Length of body"),
        ("27113001", "Body weight"),
        ("363812007", "Head circumference"),
        ("60621009", "Body mass index"),
        ("57036006", "Fetal gestational age"),
        ("412726003", "Length of gestation at birth"),
        ("258319002", "Bone age"),
    ];

    let growth_local: &[(&str, &str)] = &[("mid-parental-height", "Mid-parental target height")];
    let prov_local: &[(&str, &str)] = &[("codec-derived", BMI_DERIVED_DISP)];

    let mut hot_weights = BTreeMap::new();
    hot_weights.insert(
        SYS_LOINC.into(),
        loinc_pairs.iter().map(|&(c, _)| (c.to_owned(), 2048)).collect(),
    );
    hot_weights.insert(
        SYS_UCUM.into(),
        ucum_pairs.iter().map(|&(c, _)| (c.to_owned(), 2048)).collect(),
    );
    hot_weights.insert(
        SYS_SNOMED.into(),
        snomed_pairs.iter().map(|&(c, _)| (c.to_owned(), 2048)).collect(),
    );
    hot_weights.insert(
        SYS_OBS_CAT.into(),
        u16_map(&[("vital-signs", 2048), ("exam", 1536), ("imaging", 1536)]),
    );
    hot_weights.insert(SYS_GROWTH.into(), u16_map(&[("mid-parental-height", 2048)]));
    hot_weights.insert(SYS_CODEC_PROV.into(), u16_map(&[("codec-derived", 2048)]));

    VocabObj {
        id: "growth-chart-vocab-v1".into(),
        exact_uris: s_vec(&[
            SYS_GROWTH,
            SYS_CODEC_PROV,
            SYS_OBS_CAT,
            SYS_ADMIN_GENDER,
            GROWTH_BUNDLE,
            "https://lab.smarthealth.cards/StructureDefinition/shc2-growth-chart-patient",
            "https://lab.smarthealth.cards/StructureDefinition/shc2-growth-chart-practitioner",
            "https://lab.smarthealth.cards/StructureDefinition/shc2-growth-chart-organization",
            "https://lab.smarthealth.cards/StructureDefinition/shc2-growth-chart-gestational-age",
            "https://lab.smarthealth.cards/StructureDefinition/shc2-growth-chart-mid-parental-height",
            "https://lab.smarthealth.cards/StructureDefinition/shc2-growth-chart-height",
            "https://lab.smarthealth.cards/StructureDefinition/shc2-growth-chart-weight",
            "https://lab.smarthealth.cards/StructureDefinition/shc2-growth-chart-bmi",
            "https://lab.smarthealth.cards/StructureDefinition/shc2-growth-chart-head-circumference",
            "https://lab.smarthealth.cards/StructureDefinition/shc2-growth-chart-bone-age",
        ]),
        url_prefixes: s_vec(&[
            GROWTH_PROF,
            "http://hl7.org/fhir/us/core/StructureDefinition/pediatric-",
            "http://hl7.org/fhir/StructureDefinition/body",
        ]),
        systems: vec![
            make_sys(SYS_GROWTH, growth_local),
            make_sys(SYS_CODEC_PROV, prov_local),
            make_sys(SYS_LOINC, loinc_pairs),
            make_sys(SYS_SNOMED, snomed_pairs),
        ],
        hot_weights,
        hot_lists: BTreeMap::new(),
    }
}

fn build_growth_tables() -> TableObj {
    let mut tables = BTreeMap::new();
    let mut table_rules = Vec::new();

    push_cc_table(
        &mut tables,
        &mut table_rules,
        "growth_std_cc_rule",
        "growth_std_ccs",
        &[
            ("cat_vs", SYS_OBS_CAT, "vital-signs", "Vital Signs"),
            ("cat_exam", SYS_OBS_CAT, "exam", "Exam"),
            ("cat_img", SYS_OBS_CAT, "imaging", "Imaging"),
            ("height", SYS_LOINC, "8302-2", "Body height"),
            ("weight", SYS_LOINC, "29463-7", "Body weight"),
            ("bmi", SYS_LOINC, "39156-5", "Body mass index (BMI) [Ratio]"),
            ("hc", SYS_LOINC, "9843-4", "Head Occipital-frontal circumference"),
            ("bone_age", SYS_LOINC, "85151-9", "XR Bone age"),
        ],
    );

    // Dual-coded recumbent length `[8302-2, 8306-3]` and gestational age `[76516-4, 18185-9]`
    let mut dual_tbl = BTreeMap::new();
    dual_tbl.insert(
        "recumbent".into(),
        json!({ "c1": "8302-2", "d1": "Body height", "c2": "8306-3", "d2": "Body height --lying" }),
    );
    dual_tbl.insert(
        "gest_age".into(),
        json!({ "c1": "76516-4", "d1": "Gestational age--at birth", "c2": "18185-9", "d2": "Gestational age" }),
    );
    tables.insert("growth_dual_loinc".into(), dual_tbl);
    table_rules.push(TableRule {
        id: "growth_dual_loinc_rule".into(),
        target_type: "CodeableConcept".into(),
        table: "growth_dual_loinc".into(),
        key_order: s_vec(&["recumbent", "gest_age"]),
        template: json!({
            "coding": [
                { "system": SYS_LOINC, "code": "{{c1}}", "display": "{{d1}}" },
                { "system": SYS_LOINC, "code": "{{c2}}", "display": "{{d2}}" }
            ]
        }),
    });

    push_cc_text_table(
        &mut tables,
        &mut table_rules,
        "growth_mph_cc_rule",
        "growth_mph_ccs",
        &[(
            "mph",
            SYS_GROWTH,
            "mid-parental-height",
            "Mid-parental target height",
            "Mid-parental target height",
        )],
    );

    let mut tag_tbl = BTreeMap::new();
    tag_tbl.insert(
        "bmi_derived".into(),
        json!({ "system": SYS_CODEC_PROV, "code": "codec-derived", "display": BMI_DERIVED_DISP }),
    );
    tables.insert("growth_codings".into(), tag_tbl);
    table_rules.push(TableRule {
        id: "growth_coding_rule".into(),
        target_type: "Coding".into(),
        table: "growth_codings".into(),
        key_order: s_vec(&["bmi_derived"]),
        template: json!({ "system": "{{system}}", "code": "{{code}}", "display": "{{display}}" }),
    });

    TableObj {
        id: "growth-chart-tables-v1".into(),
        tables,
        table_rules,
    }
}

fn build_growth_prior(hot_ordinals: BTreeMap<String, Vec<u32>>) -> PriorObj {
    let mut presence_p0 = u16_map(&[
        ("any:Bundle.type", 2048),
        ("any:Bundle.entry", 2048),
        ("any:Observation.status", 2048),
        ("any:Observation.category", 2048),
        ("any:Observation.code", 2048),
        ("any:Observation.subject", 2048),
        ("any:Observation.effective", 2048),
        ("any:Observation.value", 2048),
        ("any:Quantity.value", 2048),
        ("any:Quantity.unit", 2048),
        ("any:Quantity.system", 2048),
        ("any:Quantity.code", 2048),
        ("any:Patient.gender", 2048),
        ("any:Patient.birthDate", 2048),
    ]);
    for &(td, els) in &[
        ("Observation", &["identifier", "basedOn", "partOf", "focus", "encounter", "issued", "dataAbsentReason", "interpretation", "bodySite", "method", "specimen", "device", "referenceRange", "hasMember", "component"][..]),
        ("Patient", &["identifier", "active", "telecom", "address", "maritalStatus", "multipleBirth", "photo", "contact", "communication", "generalPractitioner", "managingOrganization", "link"][..]),
    ] {
        for &el in els {
            presence_p0.insert(format!("any:{td}.{el}"), 61440);
        }
    }

    let mut enum_weights = BTreeMap::new();
    enum_weights.insert("Bundle.type".into(), u16_map(&[("collection", 64)]));
    enum_weights.insert("Observation.status".into(), u16_map(&[("final", 64)]));
    enum_weights.insert("Patient.gender".into(), u16_map(&[("female", 32), ("male", 32), ("other", 4), ("unknown", 4)]));

    let mut numeric_hints = BTreeMap::new();
    numeric_hints.insert("Quantity.value".into(), NumericHint { lo: 0, hi: 25_000, grid: 1 });

    let series_predictors = vec![
        SeriesPredictorSpec {
            name: "prev".into(),
            terms: vec![(1.into(), 1)],
            divisor: 1,
            rounding: "trunc_zero".into(),
        },
        SeriesPredictorSpec {
            name: "linear2".into(),
            terms: vec![(1.into(), 2), (2.into(), -1)],
            divisor: 1,
            rounding: "trunc_zero".into(),
        },
    ];

    let text_dict = [
        GROWTH_PROF,
        SYS_GROWTH,
        SYS_CODEC_PROV,
        BMI_DERIVED_DISP,
        "v-0-height",
        "v-0-weight",
        "v-0-bmi",
        "v-0-head-circ",
        "v-0-bone-age",
        "-height",
        "-weight",
        "-bmi",
        "-head-circ",
        "-bone-age",
        "gestational-age",
        "mid-parental-height",
        "kg/m2",
    ]
    .join("\n")
        + "\n";

    PriorObj {
        id: "growth-chart-prior-v1".into(),
        presence_p0,
        enum_weights,
        numeric_hints,
        series_predictors,
        hot_ordinals,
        text_dict_chunks: vec![text_dict],
        ..Default::default()
    }
}

fn build_growth_view() -> ViewObj {
    let mut roles = BTreeMap::new();
    roles.insert("patient".into(), role("Patient"));
    roles.insert("practitioner".into(), role("Practitioner"));
    roles.insert("organization".into(), role("Organization"));

    let mut bundle_defaults = BTreeMap::new();
    bundle_defaults.insert("type".into(), json!("collection"));
    bundle_defaults.insert("metaProfile".into(), json!(GROWTH_BUNDLE));

    let cat_vs = cat_json(SYS_OBS_CAT, "vital-signs", "Vital Signs");
    let cat_exam = cat_json(SYS_OBS_CAT, "exam", "Exam");
    let cat_img = cat_json(SYS_OBS_CAT, "imaging", "Imaging");
    let bmi_meta = json!({
        "profile": [format!("{GROWTH_PROF}bmi")],
        "tag": [coding_json(SYS_CODEC_PROV, "codec-derived", BMI_DERIVED_DISP)]
    });

    let ucum_nested = |u: &str| {
        vec![("valueQuantity", json!({ "system": SYS_UCUM, "unit": u, "code": u }))]
    };

    let closed = ViewProfile {
        id: "shc2-growth-chart-closed-v1".into(),
        match_rule: MatchRule {
            bundle_profile: Some(GROWTH_BUNDLE.into()),
            ..Default::default()
        },
        roles: roles.clone(),
        bundle_defaults,
        resource_rules: vec![
            rt_rule_id("Patient", BTreeMap::new(), Some(format!("{GROWTH_PROF}patient")), Some("{{entry_idx}}"), vec![]),
            rt_rule_id("Practitioner", BTreeMap::new(), Some(format!("{GROWTH_PROF}practitioner")), Some("{{entry_idx}}"), vec![]),
            rt_rule_id("Organization", BTreeMap::new(), Some(format!("{GROWTH_PROF}organization")), Some("{{entry_idx}}"), vec![]),
            with_nested(
                code_rule(
                    "Observation",
                    &["76516-4"],
                    Some(format!("{GROWTH_PROF}gestational-age")),
                    None,
                    vec![
                        ("id", json!("gestational-age")),
                        ("status", json!("final")),
                        ("category", cat_exam.clone()),
                        ("subject", json!({ "$ref": "patient" })),
                        ("effectiveDateTime", json!({ "$copyFromRole": { "role": "patient", "path": "birthDate" } })),
                    ],
                ),
                ucum_nested("wk"),
            ),
            with_nested(
                code_rule(
                    "Observation",
                    &["mid-parental-height"],
                    Some(format!("{GROWTH_PROF}mid-parental-height")),
                    None,
                    vec![
                        ("id", json!("mid-parental-height")),
                        ("status", json!("final")),
                        ("category", cat_exam),
                        ("subject", json!({ "$ref": "patient" })),
                    ],
                ),
                ucum_nested("cm"),
            ),
            with_nested(
                code_rule(
                    "Observation",
                    &["8302-2"],
                    Some(format!("{GROWTH_PROF}height")),
                    None,
                    vec![
                        ("status", json!("final")),
                        ("category", cat_vs.clone()),
                        ("subject", json!({ "$ref": "patient" })),
                    ],
                ),
                ucum_nested("cm"),
            ),
            with_nested(
                code_rule(
                    "Observation",
                    &["29463-7"],
                    Some(format!("{GROWTH_PROF}weight")),
                    None,
                    vec![
                        ("status", json!("final")),
                        ("category", cat_vs.clone()),
                        ("subject", json!({ "$ref": "patient" })),
                    ],
                ),
                ucum_nested("kg"),
            ),
            with_nested(
                code_rule(
                    "Observation",
                    &["39156-5"],
                    None,
                    None,
                    vec![
                        ("meta", bmi_meta),
                        ("status", json!("final")),
                        ("category", cat_vs.clone()),
                        ("subject", json!({ "$ref": "patient" })),
                    ],
                ),
                ucum_nested("kg/m2"),
            ),
            with_nested(
                code_rule(
                    "Observation",
                    &["9843-4"],
                    Some(format!("{GROWTH_PROF}head-circumference")),
                    None,
                    vec![
                        ("status", json!("final")),
                        ("category", cat_vs),
                        ("subject", json!({ "$ref": "patient" })),
                    ],
                ),
                ucum_nested("cm"),
            ),
            with_nested(
                code_rule(
                    "Observation",
                    &["85151-9"],
                    Some(format!("{GROWTH_PROF}bone-age")),
                    None,
                    vec![
                        ("status", json!("final")),
                        ("category", cat_img),
                        ("subject", json!({ "$ref": "patient" })),
                    ],
                ),
                ucum_nested("mo"),
            ),
            rt_rule("Observation", BTreeMap::new(), None, vec![
                ("status", json!("final")),
                ("subject", json!({ "$ref": "patient" })),
            ]),
        ],
        ..Default::default()
    };

    let open_world = ViewProfile {
        id: "growth-chart-open-world-v1".into(),
        match_rule: MatchRule { always: true, ..Default::default() },
        roles,
        resource_rules: vec![
            rt_rule("Observation", BTreeMap::new(), None, vec![
                ("status", json!("final")),
                ("subject", json!({ "$ref": "patient" })),
            ]),
        ],
        ..Default::default()
    };

    ViewObj {
        id: "growth-chart-view-v1".into(),
        profiles: vec![closed, open_world],
    }
}

fn register_growth_chart(
    store: &mut MerkleStore,
    shared: &SharedAssets,
    manifests: &mut BTreeMap<String, Sha256Hash>,
    overlay_objects: &mut BTreeMap<String, Vec<(&'static str, Sha256Hash)>>,
) -> Result<()> {
    let cs_slugs = ["loinc", "ucum", "snomed-ct-int"];
    let vocab_obj = build_growth_vocab();
    let owned_codes = vocab_system_code_lists(&vocab_obj)?;
    let hot_ords = compile_hot_from_owned(shared, &cs_slugs, std::slice::from_ref(&vocab_obj), &owned_codes)?;

    let v_h = store.put_vocab(&vocab_obj)?;
    let p_h = store.put_prior(&build_growth_prior(hot_ords))?;
    let t_h = store.put_table(&build_growth_tables())?;
    let vw_h = store.put_view(&build_growth_view())?;
    let m_h = shared.put_domain_manifest(
        store,
        "growth-chart-v1",
        &cs_slugs,
        &[v_h],
        &[p_h],
        &[t_h],
        &[vw_h],
    )?;
    manifests.insert("growth-chart".into(), m_h);
    overlay_objects.insert(
        "growth-chart".into(),
        vec![("vocab", v_h), ("prior", p_h), ("table", t_h), ("view", vw_h), ("manifest", m_h)],
    );
    Ok(())
}

// ===========================================================================
// 7. `genetic-pedigree` — HL7 Genomics Reporting / FamilyMemberHistory
// ===========================================================================

const PED_PROF: &str = "https://lab.smarthealth.cards/StructureDefinition/shc2-genetic-pedigree-";
const PED_EXT: &str = "https://lab.smarthealth.cards/StructureDefinition/pedigree-";
const PED_BUNDLE: &str = "https://lab.smarthealth.cards/StructureDefinition/shc2-genetic-pedigree-bundle";
const SYS_HGNC_ID: &str = "http://www.genenames.org/geneId";
const SYS_PED_VAR_STAT: &str = "https://lab.smarthealth.cards/CodeSystem/pedigree-variant-status";
const SYS_V2_0074: &str = "http://terminology.hl7.org/CodeSystem/v2-0074";
const SYS_GEN_TBD: &str = "http://hl7.org/fhir/uv/genomics-reporting/CodeSystem/tbd-codes-cs";

/// `(role_code, role_display, default_label, implied_sex_opt)`
const PED_RELATIONS: &[(&str, &str, &str, Option<&str>)] = &[
    ("ONESELF", "self", "Proband", None),
    ("MTH", "mother", "Mother", Some("female")),
    ("FTH", "father", "Father", Some("male")),
    ("SIS", "sister", "Sister", Some("female")),
    ("BRO", "brother", "Brother", Some("male")),
    ("DAUC", "daughter", "Daughter", Some("female")),
    ("SONC", "son", "Son", Some("male")),
    ("MGRMTH", "maternal grandmother", "Maternal Grandmother", Some("female")),
    ("MGRFTH", "maternal grandfather", "Maternal Grandfather", Some("male")),
    ("PGRMTH", "paternal grandmother", "Paternal Grandmother", Some("female")),
    ("PGRFTH", "paternal grandfather", "Paternal Grandfather", Some("male")),
    ("MAUNT", "maternal aunt", "Maternal Aunt", Some("female")),
    ("MUNCLE", "maternal uncle", "Maternal Uncle", Some("male")),
    ("PAUNT", "paternal aunt", "Paternal Aunt", Some("female")),
    ("PUNCLE", "paternal uncle", "Paternal Uncle", Some("male")),
    ("MCOUSN", "maternal cousin", "Maternal Cousin", None),
    ("PCOUSN", "paternal cousin", "Paternal Cousin", None),
    ("NIECE", "niece", "Niece", Some("female")),
    ("NEPHEW", "nephew", "Nephew", Some("male")),
    ("HSIS", "half-sister", "Half-Sister", Some("female")),
    ("HBRO", "half-brother", "Half-Brother", Some("male")),
    ("SIGOTHR", "significant other", "Partner", None),
    ("FAMMEMB", "family member", "Family Member", None),
];

const PED_SNOMED_CONDS: &[(&str, &str)] = &[
    ("254837009", "Malignant neoplasm of breast"),
    ("363443007", "Malignant tumor of ovary"),
    ("363406005", "Malignant tumor of colon"),
    ("399068003", "Malignant tumor of prostate"),
    ("363418001", "Malignant tumor of pancreas"),
    ("372244006", "Malignant melanoma"),
    ("254878006", "Endometrial carcinoma"),
    ("315058005", "Hereditary nonpolyposis colon cancer"),
    ("233873004", "Hypertrophic cardiomyopathy"),
    ("195021004", "Primary dilated cardiomyopathy"),
    ("9651007", "Long QT syndrome"),
    ("19346006", "Marfan syndrome"),
    ("398036000", "Familial hypercholesterolemia"),
    ("53741008", "Coronary arteriosclerosis"),
    ("230690007", "Cerebrovascular accident"),
    ("44054006", "Diabetes mellitus type 2"),
    ("46635009", "Diabetes mellitus type 1"),
    ("38341003", "Hypertensive disorder"),
    ("26929004", "Alzheimer's disease"),
    ("49049000", "Parkinson's disease"),
    ("58756001", "Huntington's chorea"),
    ("84757009", "Epilepsy"),
    ("408856003", "Autistic disorder"),
    ("110359009", "Intellectual disability"),
    ("190905008", "Cystic fibrosis"),
    ("417357006", "Sickling disorder due to hemoglobin S"),
    ("718220008", "Hereditary breast and ovarian cancer syndrome"),
];

const PED_GENES: &[(&str, &str)] = &[
    ("HGNC:1100", "BRCA1"), ("HGNC:1101", "BRCA2"), ("HGNC:26144", "PALB2"),
    ("HGNC:16627", "CHEK2"), ("HGNC:795", "ATM"), ("HGNC:11998", "TP53"),
    ("HGNC:9588", "PTEN"), ("HGNC:1748", "CDH1"), ("HGNC:7127", "MLH1"),
    ("HGNC:7325", "MSH2"), ("HGNC:7329", "MSH6"), ("HGNC:9122", "PMS2"),
    ("HGNC:11529", "EPCAM"), ("HGNC:583", "APC"), ("HGNC:7527", "MUTYH"),
    ("HGNC:7551", "MYBPC3"), ("HGNC:7577", "MYH7"), ("HGNC:11949", "TNNT2"),
    ("HGNC:6636", "LMNA"), ("HGNC:10593", "SCN5A"), ("HGNC:6294", "KCNQ1"),
    ("HGNC:6251", "KCNH2"), ("HGNC:3603", "FBN1"), ("HGNC:6547", "LDLR"),
    ("HGNC:603", "APOB"), ("HGNC:20001", "PCSK9"), ("HGNC:4851", "HTT"),
    ("HGNC:1884", "CFTR"), ("HGNC:4827", "HBB"), ("HGNC:613", "APOE"),
    ("HGNC:11389", "STK11"),
];

fn build_pedigree_vocab() -> VocabObj {
    let mut role_pairs: Vec<(&str, &str)> = PED_RELATIONS.iter().map(|&(c, d, _, _)| (c, d)).collect();
    role_pairs.extend_from_slice(&[
        ("NMTH", "natural mother"),
        ("NFTH", "natural father"),
        ("GRNDDAU", "granddaughter"),
        ("GRNDSON", "grandson"),
        ("STPMTH", "stepmother"),
        ("STPFTH", "stepfather"),
    ]);

    let loinc_pairs: &[(&str, &str)] = &[
        ("69548-6", "Genetic variant assessment"),
        ("48018-6", "Gene studied [ID]"),
        ("53037-8", "Genetic variation clinical significance [Imp]"),
        ("81252-9", "Discrete genetic variant"),
        ("48004-6", "DNA change (c.HGVS)"),
        ("48005-3", "Amino acid change (p.HGVS)"),
        ("48002-0", "Genomic source class [Type]"),
        ("53034-5", "Allelic state"),
        ("LA9633-4", "Present"),
        ("LA9634-2", "Absent"),
        ("LA6668-3", "Pathogenic"),
        ("LA26332-9", "Likely pathogenic"),
        ("LA26333-7", "Uncertain significance"),
        ("LA6675-8", "Benign"),
        ("LA26334-5", "Likely benign"),
        ("LA26331-1", "Conflicting interpretations of pathogenicity"),
    ];

    let ped_var_pairs: &[(&str, &str)] = &[
        ("carrier", "Carrier"),
        ("negative-tested", "Tested negative for familial variant"),
        ("obligate-carrier", "Obligate carrier"),
    ];

    let tbd_pairs: &[(&str, &str)] = &[
        ("diagnostic-implication", "Diagnostic Implication"),
        ("therapeutic-implication", "Therapeutic Implication"),
    ];

    let mut hot_weights = BTreeMap::new();
    hot_weights.insert(
        SYS_ROLE_CODE.into(),
        role_pairs.iter().map(|&(c, _)| (c.to_owned(), 2048)).collect(),
    );
    hot_weights.insert(
        SYS_SNOMED.into(),
        PED_SNOMED_CONDS.iter().map(|&(c, _)| (c.to_owned(), 2048)).collect(),
    );
    hot_weights.insert(
        SYS_HGNC_ID.into(),
        PED_GENES.iter().map(|&(c, _)| (c.to_owned(), 2048)).collect(),
    );
    hot_weights.insert(
        SYS_LOINC.into(),
        loinc_pairs.iter().map(|&(c, _)| (c.to_owned(), 2048)).collect(),
    );
    hot_weights.insert(
        SYS_PED_VAR_STAT.into(),
        ped_var_pairs.iter().map(|&(c, _)| (c.to_owned(), 2048)).collect(),
    );
    hot_weights.insert(
        SYS_ADMIN_GENDER.into(),
        u16_map(&[("female", 2048), ("male", 2048), ("other", 1024), ("unknown", 1024)]),
    );
    hot_weights.insert(SYS_UCUM.into(), u16_map(&[("a", 2048)]));
    hot_weights.insert(SYS_OBS_CAT.into(), u16_map(&[("laboratory", 2048)]));
    hot_weights.insert(SYS_V2_0074.into(), u16_map(&[("GE", 2048)]));

    VocabObj {
        id: "genetic-pedigree-vocab-v1".into(),
        exact_uris: s_vec(&[
            SYS_HGNC_ID,
            "http://varnomen.hgvs.org",
            "http://www.ncbi.nlm.nih.gov/clinvar",
            SYS_PED_VAR_STAT,
            SYS_GEN_TBD,
            SYS_ROLE_CODE,
            SYS_ADMIN_GENDER,
            SYS_COND_CLIN,
            SYS_COND_VER,
            SYS_OBS_CAT,
            SYS_V2_0074,
            PED_BUNDLE,
            "https://lab.smarthealth.cards/StructureDefinition/shc2-genetic-pedigree-patient",
            "https://lab.smarthealth.cards/StructureDefinition/shc2-genetic-pedigree-practitioner",
            "https://lab.smarthealth.cards/StructureDefinition/shc2-genetic-pedigree-organization",
            "https://lab.smarthealth.cards/StructureDefinition/shc2-genetic-pedigree-group",
            "https://lab.smarthealth.cards/StructureDefinition/shc2-genetic-pedigree-condition",
            "https://lab.smarthealth.cards/StructureDefinition/shc2-genetic-pedigree-variant",
            "https://lab.smarthealth.cards/StructureDefinition/shc2-genetic-pedigree-family-member-history",
            "https://lab.smarthealth.cards/StructureDefinition/pedigree-member-index",
            "https://lab.smarthealth.cards/StructureDefinition/pedigree-mother-index",
            "https://lab.smarthealth.cards/StructureDefinition/pedigree-father-index",
            "https://lab.smarthealth.cards/StructureDefinition/pedigree-adopted",
            "https://lab.smarthealth.cards/StructureDefinition/pedigree-twin-group",
            "https://lab.smarthealth.cards/StructureDefinition/pedigree-monozygotic",
            "https://lab.smarthealth.cards/StructureDefinition/pedigree-consanguineous-partner-index",
            "https://lab.smarthealth.cards/StructureDefinition/pedigree-member-id",
            "https://lab.smarthealth.cards/StructureDefinition/pedigree-display-label",
            "https://lab.smarthealth.cards/StructureDefinition/pedigree-person-family",
            "https://lab.smarthealth.cards/StructureDefinition/pedigree-person-given",
            "https://lab.smarthealth.cards/StructureDefinition/pedigree-age-years",
            "https://lab.smarthealth.cards/StructureDefinition/pedigree-deceased-year",
            "https://lab.smarthealth.cards/StructureDefinition/pedigree-contributed-to-death",
            "https://lab.smarthealth.cards/StructureDefinition/pedigree-genetic-variant",
            "https://lab.smarthealth.cards/StructureDefinition/pedigree-recorded-date",
            "https://lab.smarthealth.cards/StructureDefinition/pedigree-proband",
            "https://lab.smarthealth.cards/StructureDefinition/pedigree-counselor",
            "https://lab.smarthealth.cards/StructureDefinition/pedigree-indication",
            "https://lab.smarthealth.cards/StructureDefinition/pedigree-ancestry-notes",
        ]),
        url_prefixes: s_vec(&[
            PED_PROF,
            PED_EXT,
            "http://hl7.org/fhir/uv/genomics-reporting/StructureDefinition/",
        ]),
        systems: vec![
            make_sys(SYS_HGNC_ID, PED_GENES),
            make_sys(SYS_PED_VAR_STAT, ped_var_pairs),
            make_sys(SYS_GEN_TBD, tbd_pairs),
            make_sys(SYS_ROLE_CODE, &role_pairs),
            make_sys(SYS_SNOMED, PED_SNOMED_CONDS),
            make_sys(SYS_LOINC, loinc_pairs),
        ],
        hot_weights,
        hot_lists: BTreeMap::new(),
    }
}

fn build_pedigree_tables() -> TableObj {
    let mut tables = BTreeMap::new();
    let mut table_rules = Vec::new();

    // RoleCode -> implied sex CodeableConcept (pure static lookup for FamilyMemberHistory.sex!)
    let mut role_to_sex = BTreeMap::new();
    let mut role_to_name = BTreeMap::new();
    for &(code, _, label, sex_opt) in PED_RELATIONS {
        role_to_name.insert(code.to_owned(), json!(label));
        if let Some(sx) = sex_opt {
            let disp = if sx == "female" { "Female" } else { "Male" };
            role_to_sex.insert(code.to_owned(), cc_json(SYS_ADMIN_GENDER, sx, disp));
        }
    }
    tables.insert("role_to_default_sex".into(), role_to_sex);
    tables.insert("role_to_default_name".into(), role_to_name);

    // TableRule for RoleCodes, administrative-gender, SNOMED hereditary conditions, LOINC genomics
    let mut cc_entries: Vec<(&str, &str, &str, &str)> = vec![
        ("sex_f", SYS_ADMIN_GENDER, "female", "Female"),
        ("sex_m", SYS_ADMIN_GENDER, "male", "Male"),
        ("sex_o", SYS_ADMIN_GENDER, "other", "Other"),
        ("sex_u", SYS_ADMIN_GENDER, "unknown", "Unknown"),
        ("clin_act", SYS_COND_CLIN, "active", "Active"),
        ("clin_res", SYS_COND_CLIN, "resolved", "Resolved"),
        ("clin_rem", SYS_COND_CLIN, "remission", "Remission"),
        ("ver_conf", SYS_COND_VER, "confirmed", "Confirmed"),
        ("cat_lab", SYS_OBS_CAT, "laboratory", "Laboratory"),
        ("cat_ge", SYS_V2_0074, "GE", "Genetics"),
        ("loinc_var", SYS_LOINC, "69548-6", "Genetic variant assessment"),
        ("loinc_gene", SYS_LOINC, "48018-6", "Gene studied [ID]"),
        ("loinc_sig", SYS_LOINC, "53037-8", "Genetic variation clinical significance [Imp]"),
        ("loinc_disc", SYS_LOINC, "81252-9", "Discrete genetic variant"),
        ("loinc_pres", SYS_LOINC, "LA9633-4", "Present"),
        ("loinc_abs", SYS_LOINC, "LA9634-2", "Absent"),
    ];
    for &(rc, rd, _, _) in PED_RELATIONS {
        cc_entries.push((rc, SYS_ROLE_CODE, rc, rd));
    }
    for &(sc, sd) in PED_SNOMED_CONDS {
        cc_entries.push((sc, SYS_SNOMED, sc, sd));
    }
    push_cc_table(
        &mut tables,
        &mut table_rules,
        "pedigree_std_cc_rule",
        "pedigree_std_ccs",
        &cc_entries,
    );

    // TableRule for HGNC gene CodeableConcepts (`coding: [HGNC] + text: symbol`)
    let mut gene_tbl = BTreeMap::new();
    let mut gene_ord = Vec::with_capacity(PED_GENES.len());
    for &(hgnc, sym) in PED_GENES {
        gene_tbl.insert(sym.to_owned(), json!({ "hgnc": hgnc, "sym": sym }));
        gene_ord.push(sym.to_owned());
    }
    tables.insert("pedigree_genes".into(), gene_tbl);
    table_rules.push(TableRule {
        id: "pedigree_gene_cc_rule".into(),
        target_type: "CodeableConcept".into(),
        table: "pedigree_genes".into(),
        key_order: gene_ord,
        template: json!({
            "coding": [{ "system": SYS_HGNC_ID, "code": "{{hgnc}}", "display": "{{sym}}" }],
            "text": "{{sym}}"
        }),
    });

    TableObj {
        id: "genetic-pedigree-tables-v1".into(),
        tables,
        table_rules,
    }
}

fn build_pedigree_prior(hot_ordinals: BTreeMap<String, Vec<u32>>) -> PriorObj {
    let mut presence_p0 = u16_map(&[
        ("any:Bundle.type", 2048),
        ("any:Bundle.entry", 2048),
        ("any:FamilyMemberHistory.status", 2048),
        ("any:FamilyMemberHistory.patient", 2048),
        ("any:FamilyMemberHistory.name", 4096),
        ("any:FamilyMemberHistory.relationship", 2048),
        ("any:FamilyMemberHistory.sex", 2048),
        ("any:FamilyMemberHistory.extension", 2048),
        ("any:Group.type", 2048),
        ("any:Group.actual", 2048),
        ("any:Group.name", 2048),
        ("any:Group.quantity", 2048),
        ("any:Group.member", 2048),
        ("any:Condition.clinicalStatus", 2048),
        ("any:Condition.verificationStatus", 2048),
        ("any:Condition.code", 2048),
        ("any:Condition.subject", 2048),
        ("any:Observation.status", 2048),
        ("any:Observation.category", 2048),
        ("any:Observation.code", 2048),
        ("any:Observation.subject", 2048),
        ("any:Observation.component", 2048),
    ]);
    for &(td, els) in &[
        ("FamilyMemberHistory", &["identifier", "instantiatesCanonical", "instantiatesUri", "dataAbsentReason", "estimatedAge", "reasonCode", "reasonReference"][..]),
        ("Group", &["identifier", "active", "code", "characteristic"][..]),
        ("Condition", &["category", "severity", "bodySite", "encounter", "abatement", "recorder", "asserter", "stage", "evidence"][..]),
        ("Patient", &["identifier", "active", "telecom", "address", "maritalStatus", "multipleBirth", "photo", "contact", "communication", "generalPractitioner", "managingOrganization", "link"][..]),
    ] {
        for &el in els {
            presence_p0.insert(format!("any:{td}.{el}"), 61440);
        }
    }

    let mut enum_weights = BTreeMap::new();
    enum_weights.insert("Bundle.type".into(), u16_map(&[("collection", 64)]));
    enum_weights.insert("FamilyMemberHistory.status".into(), u16_map(&[("completed", 64), ("partial", 16), ("health-unknown", 8)]));
    enum_weights.insert("Observation.status".into(), u16_map(&[("final", 64)]));
    enum_weights.insert("Group.type".into(), u16_map(&[("person", 64)]));
    enum_weights.insert("List.status".into(), u16_map(&[("current", 64)]));
    enum_weights.insert("List.mode".into(), u16_map(&[("snapshot", 64), ("working", 8)]));
    enum_weights.insert("Patient.gender".into(), u16_map(&[("female", 32), ("male", 32), ("other", 4), ("unknown", 4)]));

    let text_dict = [
        PED_PROF,
        PED_EXT,
        SYS_HGNC_ID,
        SYS_PED_VAR_STAT,
        "Family Pedigree",
        "Genetic finding: ",
        "member-",
        "proband-cond-",
        "proband-var-",
        "counselor",
        "clinic",
        "pedigree",
        "pathogenic",
        "likely-pathogenic",
        "negative-tested",
        "obligate-carrier",
        "Maternal ",
        "Paternal ",
    ]
    .join("\n")
        + "\n";

    PriorObj {
        id: "genetic-pedigree-prior-v1".into(),
        presence_p0,
        enum_weights,
        hot_ordinals,
        text_dict_chunks: vec![text_dict],
        ..Default::default()
    }
}

fn build_pedigree_view() -> ViewObj {
    let mut roles = BTreeMap::new();
    roles.insert("patient".into(), role("Patient"));
    roles.insert("practitioner".into(), role("Practitioner"));
    roles.insert("organization".into(), role("Organization"));
    roles.insert("group".into(), role("Group"));

    let mut bundle_defaults = BTreeMap::new();
    bundle_defaults.insert("type".into(), json!("collection"));
    bundle_defaults.insert("metaProfile".into(), json!(PED_BUNDLE));

    let closed = ViewProfile {
        id: "shc2-genetic-pedigree-closed-v1".into(),
        match_rule: MatchRule {
            bundle_profile: Some(PED_BUNDLE.into()),
            ..Default::default()
        },
        roles: roles.clone(),
        bundle_defaults,
        resource_rules: vec![
            rt_rule_id("Patient", BTreeMap::new(), Some(format!("{PED_PROF}patient")), Some("{{entry_idx}}"), vec![]),
            rt_rule(
                "Practitioner",
                BTreeMap::new(),
                Some(format!("{PED_PROF}practitioner")),
                vec![("id", json!("counselor"))],
            ),
            rt_rule(
                "Organization",
                BTreeMap::new(),
                Some(format!("{PED_PROF}organization")),
                vec![("id", json!("clinic"))],
            ),
            rt_rule(
                "Group",
                BTreeMap::new(),
                Some(format!("{PED_PROF}group")),
                vec![
                    ("id", json!("pedigree")),
                    ("type", json!("person")),
                    ("actual", json!(true)),
                    ("name", json!("Family Pedigree")),
                    ("member", json!([{ "entity": { "reference": "resource:0" } }])),
                    ("managingEntity", json!({ "$ref": "organization" })),
                ],
            ),
            with_nested(
                rt_rule(
                    "Condition",
                    BTreeMap::new(),
                    Some(format!("{PED_PROF}condition")),
                    vec![
                        ("clinicalStatus", cc_json(SYS_COND_CLIN, "active", "Active")),
                        ("verificationStatus", cc_json(SYS_COND_VER, "confirmed", "Confirmed")),
                        ("subject", json!({ "$ref": "patient" })),
                    ],
                ),
                vec![("onsetAge", json!({ "unit": "yr", "system": SYS_UCUM, "code": "a" }))],
            ),
            code_rule(
                "Observation",
                &["69548-6"],
                Some(format!("{PED_PROF}variant")),
                None,
                vec![
                    ("status", json!("final")),
                    ("category", json!([
                        cc_json(SYS_OBS_CAT, "laboratory", "Laboratory"),
                        cc_json(SYS_V2_0074, "GE", "Genetics")
                    ])),
                    ("subject", json!({ "$ref": "patient" })),
                    ("performer", json!([{ "$ref": "practitioner" }])),
                    ("valueCodeableConcept", cc_json(SYS_LOINC, "LA9633-4", "Present")),
                ],
            ),
            rt_rule(
                "Observation",
                BTreeMap::new(),
                None,
                vec![
                    ("status", json!("final")),
                    ("subject", json!({ "$ref": "patient" })),
                ],
            ),
            rt_rule(
                "FamilyMemberHistory",
                BTreeMap::new(),
                Some(format!("{PED_PROF}family-member-history")),
                vec![
                    ("status", json!("completed")),
                    ("patient", json!({ "$ref": "patient" })),
                    ("sex", json!({ "$tableLookup": { "table": "role_to_default_sex", "keyPath": "relationship.coding.code" } })),
                    ("name", json!({ "$tableLookup": { "table": "role_to_default_name", "keyPath": "relationship.coding.code" } })),
                    ("deceasedBoolean", json!(false)),
                ],
            ),
            rt_rule(
                "List",
                BTreeMap::new(),
                None,
                vec![
                    ("status", json!("current")),
                    ("mode", json!("snapshot")),
                    ("subject", json!({ "$ref": "patient" })),
                ],
            ),
        ],
        ..Default::default()
    };

    let open_world = ViewProfile {
        id: "genetic-pedigree-open-world-v1".into(),
        match_rule: MatchRule { always: true, ..Default::default() },
        roles,
        resource_rules: vec![
            rt_rule("FamilyMemberHistory", BTreeMap::new(), None, vec![
                ("status", json!("completed")),
                ("patient", json!({ "$ref": "patient" })),
                ("sex", json!({ "$tableLookup": { "table": "role_to_default_sex", "keyPath": "relationship.coding.code" } })),
            ]),
            rt_rule("Observation", BTreeMap::new(), None, vec![
                ("status", json!("final")),
                ("subject", json!({ "$ref": "patient" })),
            ]),
            rt_rule("Condition", BTreeMap::new(), None, vec![("subject", json!({ "$ref": "patient" }))]),
            rt_rule("List", BTreeMap::new(), None, vec![
                ("status", json!("current")),
                ("mode", json!("snapshot")),
                ("subject", json!({ "$ref": "patient" })),
            ]),
        ],
        ..Default::default()
    };

    ViewObj {
        id: "genetic-pedigree-view-v1".into(),
        profiles: vec![closed, open_world],
    }
}

fn register_genetic_pedigree(
    store: &mut MerkleStore,
    shared: &SharedAssets,
    manifests: &mut BTreeMap<String, Sha256Hash>,
    overlay_objects: &mut BTreeMap<String, Vec<(&'static str, Sha256Hash)>>,
) -> Result<()> {
    let cs_slugs = ["loinc", "ucum", "snomed-ct-int"];
    let vocab_obj = build_pedigree_vocab();
    let owned_codes = vocab_system_code_lists(&vocab_obj)?;
    let hot_ords = compile_hot_from_owned(shared, &cs_slugs, std::slice::from_ref(&vocab_obj), &owned_codes)?;

    let v_h = store.put_vocab(&vocab_obj)?;
    let p_h = store.put_prior(&build_pedigree_prior(hot_ords))?;
    let t_h = store.put_table(&build_pedigree_tables())?;
    let vw_h = store.put_view(&build_pedigree_view())?;
    let m_h = shared.put_domain_manifest(
        store,
        "genetic-pedigree-v1",
        &cs_slugs,
        &[v_h],
        &[p_h],
        &[t_h],
        &[vw_h],
    )?;
    manifests.insert("genetic-pedigree".into(), m_h);
    overlay_objects.insert(
        "genetic-pedigree".into(),
        vec![("vocab", v_h), ("prior", p_h), ("table", t_h), ("view", vw_h), ("manifest", m_h)],
    );
    Ok(())
}

#[cfg(test)]
mod a3_tests {
    use super::*;
    use crate::view::{canon_eq, view_reconstruct, view_strip_as};

    fn load(rel: &str) -> Value {
        let p = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../../codecs").join(rel);
        serde_json::from_str::<Value>(&std::fs::read_to_string(p).unwrap()).unwrap()["bundle"].clone()
    }

    fn walk(v: &mut Value, map: &BTreeMap<String, String>) {
        match v {
            Value::Object(m) => {
                if let Some(Value::String(r)) = m.get_mut("reference") { if let Some(t) = map.get(r.as_str()) { *r = t.clone(); } }
                for x in m.values_mut() { walk(x, map); }
            }
            Value::Array(a) => for x in a { walk(x, map); },
            _ => {}
        }
    }

    /// Moves the Patient last, renumbering positional `resource:N` fullUrls and references.
    fn patient_last(b: &mut Value) {
        let es = b["entry"].as_array().unwrap().clone();
        let pi = es.iter().position(|e| e["resource"]["resourceType"] == "Patient").unwrap();
        let mut order: Vec<usize> = (0..es.len()).filter(|&i| i != pi).collect();
        order.push(pi);
        let map: BTreeMap<String, String> = order.iter().enumerate().map(|(n, &o)| (format!("resource:{o}"), format!("resource:{n}"))).collect();
        let mut ne: Vec<Value> = order.iter().map(|&o| es[o].clone()).collect();
        for (n, e) in ne.iter_mut().enumerate() { e["fullUrl"] = Value::String(format!("resource:{n}")); walk(&mut e["resource"], &map); }
        b["entry"] = Value::Array(ne);
    }

    #[test]
    fn insurance_card_patient_last_through_prepare_round_trips() {
        // A3 (t9.ts): Patient last, then prepare() compact (no fullUrls), every insurance example.
        let view = build_insurance_view();
        let tables = build_insurance_tables().tables;
        let dir = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../../codecs/insurance-card").join("examples");
        for f in std::fs::read_dir(&dir).unwrap().map(|e| e.unwrap().file_name().into_string().unwrap()).filter(|f| f.ends_with(".json")) {
            let mut b = load(&format!("insurance-card/{}/{f}", "examples"));
            patient_last(&mut b);
            let b = crate::prepare::prepare(&b, &crate::prepare::PreparePolicy::compact());
            let s = view_strip_as(&b, &view.profiles, &tables, 1);
            assert_eq!(s.profile_idx, 1, "{f}: closed profile kept");
            assert!(s.rule_masks.iter().any(|&m| m != 0), "{f}: rules still strip");
            assert!(canon_eq(&view_reconstruct(&s, &view.profiles, &tables), &b), "{f}");
        }
    }
}
