//! Strict Zero-Leakage Signal & PGx Domain Packs (`merkle-v1`):
//! - `ecg-strip` (`ecg-strip-v1`): 1/6/12-lead ECG waveform strips with Einthoven/Goldberger
//!   cross-lead linear `SeriesPredictorSpec` weights, MDC/LOINC/SNOMED/UCUM vocab, `TableRule`s,
//!   and closed + open-world `ViewProfile`s.
//! - `cgm-agp` (`cgm-agp-v1`): HL7 CGM IG 1.0.0 / ATTD AGP continuous glucose monitoring with
//!   5-minute `CalendarGridPrior`, physiological glucose `NumericHint`s, CGM LOINC/UCUM vocab,
//!   and closed + open-world `ViewProfile`s.
//! - `pgx-cpic` (`pgx-cpic-v1`): HL7 Genomics Reporting 3.0.0 / CPIC 14-gene pharmacogenomics
//!   importing `codecs/pgx-cpic/rust/core/assets/pgx-cpic.tpk.br`, static 14-gene CPIC clinical
//!   knowledge `TableObj` + `TableRule`s + `$tableLookup` `ResourceRule`s (ZERO expression language!).
//! - `bp-smbp` (`bp-smbp-v1`): CardX Hypertension Management / SMBP home blood pressure logs
//!   with AM/PM `CalendarGridPrior`, ~55-concept local vocab, ACC/AHA 2017 & CardX `TableRule`s,
//!   and `issued == effectiveDateTime` `$copySelf` stripping.
//!
//! STRICT ZERO-LEAKAGE: Built exclusively from official HL7 FHIR R4 / IG specifications
//! (`FORMAT.md`, `MAPPING.md`, `tpk2_local.rs`, `einthoven.rs`, `cpic.rs`, `pgx-cpic.tpk.br`),
//! atomic standard CodeSystems, HL7 THO 7.5.0, and universal physiological laws.

use crate::merkle::{
    CalendarGridPrior, MerkleStore, NumericHint, PriorObj, SeriesPredictorSpec, Sha256Hash,
    TableObj, TableRule,
};
use crate::pack_builder::{
    cat_json, cc_json, cc_text_json, coding_json, concepts_from_pairs, import_tpk2_to_vocab,
    rt_rule, s_vec, u16_map, when_eq, SharedAssets, SYS_LOINC, SYS_MDC, SYS_OBS_CAT,
    SYS_OBS_INTERP, SYS_RXNORM, SYS_SNOMED, SYS_UCUM,
};
use crate::view::{MatchRule, ResourceRule, RoleDef, Selector, ViewObj, ViewProfile};
use crate::vocab::{VocabObj, VocabSystem};
use crate::Result;
use serde_json::{json, Value};
use std::collections::BTreeMap;
use std::path::Path;

const SYS_CODEC_PROV: &str = "https://lab.smarthealth.cards/CodeSystem/codec-provenance";
const SYS_V2_0074: &str = "http://terminology.hl7.org/CodeSystem/v2-0074";
const SYS_HGNC: &str = "http://www.genenames.org";
const SYS_CPIC_DIP: &str = "https://cpicpgx.org/diplotype";
const SYS_TBD_CS: &str = "http://hl7.org/fhir/uv/genomics-reporting/CodeSystem/tbd-codes-cs";
const SYS_BP_SMBP: &str = "https://lab.smarthealth.cards/CodeSystem/bp-smbp";
const SYS_ADMIN_GENDER: &str = "http://hl7.org/fhir/administrative-gender";

/// Register all 4 signal/PGx domain packs (`ecg-strip`, `cgm-agp`, `pgx-cpic`, `bp-smbp`)
/// into `store`, `manifests`, and `overlay_objects`.
pub fn register_signal_packs(
    store: &mut MerkleStore,
    repo_root: &Path,
    shared: &SharedAssets,
    manifests: &mut BTreeMap<String, Sha256Hash>,
    overlay_objects: &mut BTreeMap<String, Vec<(&'static str, Sha256Hash)>>,
) -> Result<()> {
    register_ecg_strip(store, shared, manifests, overlay_objects)?;
    register_cgm_agp(store, shared, manifests, overlay_objects)?;
    register_pgx_cpic(store, repo_root, shared, manifests, overlay_objects)?;
    register_bp_smbp(store, shared, manifests, overlay_objects)?;
    Ok(())
}

// ===========================================================================
// 1. Domain: `ecg-strip` (`ecg-strip-v1`)
// ===========================================================================

const ECG_PROF_BUNDLE: &str =
    "https://lab.smarthealth.cards/StructureDefinition/shc2-ecg-strip-bundle";
const ECG_PROF_PATIENT: &str =
    "https://lab.smarthealth.cards/StructureDefinition/shc2-ecg-strip-patient";
const ECG_PROF_DEVICE: &str =
    "https://lab.smarthealth.cards/StructureDefinition/shc2-ecg-strip-device";
const ECG_PROF_LEAD: &str =
    "https://lab.smarthealth.cards/StructureDefinition/shc2-ecg-strip-lead-observation";
const ECG_PROF_DERIVED: &str =
    "https://lab.smarthealth.cards/StructureDefinition/shc2-ecg-strip-derived-lead-observation";
const ECG_DERIVED_DISP: &str =
    "Derived by codec from leads I and II via Einthoven/Goldberger equations";

const ECG_MDC_CONCEPTS: &[(&str, &str)] = &[
    ("131329", "MDC_ECG_ELEC_POTL_I"),
    ("131330", "MDC_ECG_ELEC_POTL_II"),
    ("131389", "MDC_ECG_ELEC_POTL_III"),
    ("131390", "MDC_ECG_ELEC_POTL_AVR"),
    ("131391", "MDC_ECG_ELEC_POTL_AVL"),
    ("131392", "MDC_ECG_ELEC_POTL_AVF"),
    ("131331", "MDC_ECG_ELEC_POTL_V1"),
    ("131332", "MDC_ECG_ELEC_POTL_V2"),
    ("131333", "MDC_ECG_ELEC_POTL_V3"),
    ("131334", "MDC_ECG_ELEC_POTL_V4"),
    ("131335", "MDC_ECG_ELEC_POTL_V5"),
    ("131336", "MDC_ECG_ELEC_POTL_V6"),
    ("131339", "MDC_ECG_ELEC_POTL_V3R"),
    ("131340", "MDC_ECG_ELEC_POTL_V4R"),
    ("131341", "MDC_ECG_ELEC_POTL_V5R"),
    ("131346", "MDC_ECG_ELEC_POTL_V7"),
    ("131347", "MDC_ECG_ELEC_POTL_V8"),
    ("131348", "MDC_ECG_ELEC_POTL_V9"),
];

const ECG_BUILTIN_LEADS: &[(&str, &str, &str)] = &[
    ("I", "131329", "MDC_ECG_ELEC_POTL_I"),
    ("II", "131330", "MDC_ECG_ELEC_POTL_II"),
    ("III", "131389", "MDC_ECG_ELEC_POTL_III"),
    ("aVR", "131390", "MDC_ECG_ELEC_POTL_AVR"),
    ("aVL", "131391", "MDC_ECG_ELEC_POTL_AVL"),
    ("aVF", "131392", "MDC_ECG_ELEC_POTL_AVF"),
    ("V1", "131331", "MDC_ECG_ELEC_POTL_V1"),
    ("V2", "131332", "MDC_ECG_ELEC_POTL_V2"),
    ("V3", "131333", "MDC_ECG_ELEC_POTL_V3"),
    ("V4", "131334", "MDC_ECG_ELEC_POTL_V4"),
    ("V5", "131335", "MDC_ECG_ELEC_POTL_V5"),
    ("V6", "131336", "MDC_ECG_ELEC_POTL_V6"),
    ("MLII", "131330", "MDC_ECG_ELEC_POTL_II"),
    ("MLIII", "131389", "MDC_ECG_ELEC_POTL_III"),
];

const ECG_LOINC_CONCEPTS: &[(&str, &str)] = &[
    ("8601-7", "EKG impression"),
    ("11524-6", "EKG study"),
    ("8867-4", "Heart rate"),
    ("8625-6", "P-R Interval"),
    ("8633-0", "QRS duration"),
    ("8634-8", "Q-T interval"),
    ("8636-3", "Q-T interval corrected"),
    ("34534-8", "12 lead EKG panel"),
];

const ECG_SNOMED_CONCEPTS: &[(&str, &str)] = &[
    ("426783006", "ECG: sinus rhythm"),
    ("49436004", "Atrial fibrillation"),
    ("426749004", "ECG: atrial fibrillation"),
    ("251173003", "Ventricular bigeminy"),
    ("164909002", "Left bundle branch block"),
    ("25569003", "Ventricular tachycardia"),
    ("270492004", "First degree atrioventricular block"),
    ("401303003", "Acute ST segment elevation myocardial infarction"),
    ("54329005", "Acute myocardial infarction"),
];

const ECG_UCUM_CONCEPTS: &[(&str, &str)] = &[
    ("mV", "mV"),
    ("uV", "uV"),
    ("ms", "ms"),
    ("/min", "/min"),
];

fn build_ecg_vocab() -> VocabObj {
    let mut hot_weights = BTreeMap::new();
    hot_weights.insert(
        SYS_MDC.into(),
        u16_map(&[
            ("131329", 64),
            ("131330", 64),
            ("131389", 40),
            ("131390", 40),
            ("131391", 40),
            ("131392", 40),
            ("131331", 32),
            ("131332", 32),
            ("131333", 32),
            ("131334", 32),
            ("131335", 32),
            ("131336", 32),
        ]),
    );
    hot_weights.insert(
        SYS_UCUM.into(),
        u16_map(&[("mV", 64), ("ms", 16), ("/min", 16), ("uV", 8)]),
    );
    hot_weights.insert(
        SYS_OBS_CAT.into(),
        u16_map(&[("procedure", 64), ("vital-signs", 16)]),
    );
    hot_weights.insert(
        SYS_CODEC_PROV.into(),
        u16_map(&[("codec-derived", 64)]),
    );

    VocabObj {
        id: "ecg-strip-vocab-v1".into(),
        exact_uris: s_vec(&[
            ECG_PROF_BUNDLE,
            ECG_PROF_PATIENT,
            ECG_PROF_DEVICE,
            ECG_PROF_LEAD,
            ECG_PROF_DERIVED,
            SYS_MDC,
            SYS_UCUM,
            SYS_OBS_CAT,
            SYS_CODEC_PROV,
        ]),
        url_prefixes: s_vec(&[
            "https://lab.smarthealth.cards/StructureDefinition/shc2-ecg-strip-",
            "urn:iso:std:iso:11073:",
            "https://lab.smarthealth.cards/CodeSystem/",
        ]),
        systems: vec![
            VocabSystem::from_concepts(SYS_MDC, concepts_from_pairs(ECG_MDC_CONCEPTS)),
            VocabSystem::from_concepts(SYS_LOINC, concepts_from_pairs(ECG_LOINC_CONCEPTS)),
            VocabSystem::from_concepts(SYS_SNOMED, concepts_from_pairs(ECG_SNOMED_CONCEPTS)),
            VocabSystem::from_concepts(SYS_UCUM, concepts_from_pairs(ECG_UCUM_CONCEPTS)),
            VocabSystem::from_concepts(
                SYS_CODEC_PROV,
                concepts_from_pairs(&[("codec-derived", ECG_DERIVED_DISP)]),
            ),
        ],
        hot_weights,
        hot_lists: BTreeMap::new(),
    }
}

fn build_ecg_prior(hot_ordinals: BTreeMap<String, Vec<u32>>) -> PriorObj {
    let mut enum_weights = BTreeMap::new();
    enum_weights.insert("Bundle.type".into(), u16_map(&[("collection", 64)]));
    enum_weights.insert("Observation.status".into(), u16_map(&[("final", 64)]));
    enum_weights.insert(
        "Device.deviceName.type".into(),
        u16_map(&[("user-friendly-name", 64)]),
    );

    let mut numeric_hints = BTreeMap::new();
    numeric_hints.insert(
        "SampledData.dimensions".into(),
        NumericHint { lo: 1, hi: 1, grid: 1 },
    );
    numeric_hints.insert(
        "SampledData.period".into(),
        NumericHint { lo: 1, hi: 20, grid: 1 },
    );

    // Einthoven's law & Goldberger's augmented limb equations (truncating toward zero), with the
    // leads named by their MDC codes (series keys), not by coding order:
    //   III = II - I
    //   aVR = -(I + II) / 2
    //   aVL = (2*I - II) / 2
    //   aVF = (2*II - I) / 2
    let series_predictors = vec![
        SeriesPredictorSpec {
            name: "einthoven_iii".into(),
            terms: vec![("urn:iso:std:iso:11073:10101|131330".into(), 1), ("urn:iso:std:iso:11073:10101|131329".into(), -1)],
            divisor: 1,
            rounding: "trunc_zero".into(),
        },
        SeriesPredictorSpec {
            name: "goldberger_avr".into(),
            terms: vec![("urn:iso:std:iso:11073:10101|131329".into(), -1), ("urn:iso:std:iso:11073:10101|131330".into(), -1)],
            divisor: 2,
            rounding: "trunc_zero".into(),
        },
        SeriesPredictorSpec {
            name: "goldberger_avl".into(),
            terms: vec![("urn:iso:std:iso:11073:10101|131329".into(), 2), ("urn:iso:std:iso:11073:10101|131330".into(), -1)],
            divisor: 2,
            rounding: "trunc_zero".into(),
        },
        SeriesPredictorSpec {
            name: "goldberger_avf".into(),
            terms: vec![("urn:iso:std:iso:11073:10101|131330".into(), 2), ("urn:iso:std:iso:11073:10101|131329".into(), -1)],
            divisor: 2,
            rounding: "trunc_zero".into(),
        },
    ];

    let text_dict = [
        ECG_PROF_BUNDLE,
        ECG_PROF_PATIENT,
        ECG_PROF_DEVICE,
        ECG_PROF_LEAD,
        ECG_PROF_DERIVED,
        ECG_DERIVED_DISP,
        "ECG Lead I",
        "ECG Lead II",
        "ECG Lead III",
        "ECG Lead aVR",
        "ECG Lead aVL",
        "ECG Lead aVF",
        "ECG Lead V1",
        "ECG Lead V2",
        "ECG Lead V3",
        "ECG Lead V4",
        "ECG Lead V5",
        "ECG Lead V6",
        "ECG Lead MLII",
        "ECG Lead MLIII",
        "MDC_ECG_ELEC_POTL_",
        "mV",
        "procedure",
        "user-friendly-name",
    ]
    .join("\n")
        + "\n";

    PriorObj {
        id: "ecg-strip-prior-v1".into(),
        enum_weights,
        numeric_hints,
        series_predictors,
        text_dict_chunks: vec![text_dict],
        hot_ordinals,
        ..Default::default()
    }
}

fn build_ecg_tables() -> TableObj {
    let mut lead_ccs = BTreeMap::new();
    let mut lead_order = Vec::with_capacity(ECG_BUILTIN_LEADS.len());
    for &(name, code, disp) in ECG_BUILTIN_LEADS {
        lead_ccs.insert(
            name.to_owned(),
            json!({ "code": code, "display": disp, "text": format!("ECG Lead {name}") }),
        );
        lead_order.push(name.to_owned());
    }

    let mut std_ccs = BTreeMap::new();
    let mut std_cc_order = Vec::new();
    let std_spec: Vec<(&str, &str, &str, &str)> = {
        let mut v = vec![
            ("cat_procedure", SYS_OBS_CAT, "procedure", "Procedure"),
            ("cat_vitals", SYS_OBS_CAT, "vital-signs", "Vital Signs"),
        ];
        for &(c, d) in ECG_SNOMED_CONCEPTS {
            v.push((c, SYS_SNOMED, c, d));
        }
        for &(c, d) in ECG_LOINC_CONCEPTS {
            v.push((c, SYS_LOINC, c, d));
        }
        for &(c, d) in ECG_MDC_CONCEPTS {
            v.push((c, SYS_MDC, c, d));
        }
        v
    };
    for (k, sys, code, disp) in std_spec {
        if !std_ccs.contains_key(k) {
            std_ccs.insert(
                k.to_owned(),
                json!({ "system": sys, "code": code, "display": disp }),
            );
            std_cc_order.push(k.to_owned());
        }
    }

    let mut std_codings = BTreeMap::new();
    std_codings.insert(
        "codec_derived".into(),
        json!({ "system": SYS_CODEC_PROV, "code": "codec-derived", "display": ECG_DERIVED_DISP }),
    );

    let mut origin_qtys = BTreeMap::new();
    origin_qtys.insert("zero_mv".into(), json!({ "unit": "mV", "code": "mV" }));

    let mut tables = BTreeMap::new();
    tables.insert("ecg_lead_ccs".into(), lead_ccs);
    tables.insert("ecg_std_ccs".into(), std_ccs);
    tables.insert("ecg_std_codings".into(), std_codings);
    tables.insert("ecg_origin_qtys".into(), origin_qtys);

    TableObj {
        id: "ecg-strip-tables-v1".into(),
        tables,
        table_rules: vec![
            TableRule {
                id: "ecg_lead_cc_rule".into(),
                target_type: "CodeableConcept".into(),
                table: "ecg_lead_ccs".into(),
                key_order: lead_order,
                template: json!({
                    "coding": [{ "system": SYS_MDC, "code": "{{code}}", "display": "{{display}}" }],
                    "text": "{{text}}"
                }),
            },
            TableRule {
                id: "ecg_std_cc_rule".into(),
                target_type: "CodeableConcept".into(),
                table: "ecg_std_ccs".into(),
                key_order: std_cc_order,
                template: json!({
                    "coding": [{ "system": "{{system}}", "code": "{{code}}", "display": "{{display}}" }]
                }),
            },
            TableRule {
                id: "ecg_derived_coding_rule".into(),
                target_type: "Coding".into(),
                table: "ecg_std_codings".into(),
                key_order: vec!["codec_derived".into()],
                template: json!({ "system": "{{system}}", "code": "{{code}}", "display": "{{display}}" }),
            },
            TableRule {
                id: "ecg_origin_qty_rule".into(),
                target_type: "Quantity".into(),
                table: "ecg_origin_qtys".into(),
                key_order: vec!["zero_mv".into()],
                template: json!({ "value": 0, "unit": "{{unit}}", "system": SYS_UCUM, "code": "{{code}}" }),
            },
        ],
    }
}

fn build_ecg_view() -> ViewObj {
    let mut roles = BTreeMap::new();
    roles.insert(
        "patient".into(),
        RoleDef {
            resource_type: "Patient".into(),
        },
    );
    roles.insert(
        "device".into(),
        RoleDef {
            resource_type: "Device".into(),
        },
    );

    let proc_cat = cat_json(SYS_OBS_CAT, "procedure", "Procedure");
    let derived_tag = json!({ "tag": [coding_json(SYS_CODEC_PROV, "codec-derived", ECG_DERIVED_DISP)] });

    let mut closed_bdef = BTreeMap::new();
    closed_bdef.insert("type".into(), json!("collection"));
    closed_bdef.insert("metaProfile".into(), json!(ECG_PROF_BUNDLE));

    let mut open_bdef = BTreeMap::new();
    open_bdef.insert("type".into(), json!("collection"));

    // Closed-profile ResourceRules (strictly post-strip selector invariant: derivedFrom is never stripped)
    let closed_rules = vec![
        ResourceRule {
            selector: Selector {
                resource_type: Some("Patient".into()),
                ..Default::default()
            },
            default_meta_profile: Some(ECG_PROF_PATIENT.into()),
            default_id_pattern: Some("{{entry_idx}}".into()),
            ..Default::default()
        },
        ResourceRule {
            selector: Selector {
                resource_type: Some("Device".into()),
                ..Default::default()
            },
            default_meta_profile: Some(ECG_PROF_DEVICE.into()),
            default_id_pattern: Some("{{entry_idx}}".into()),
            ..Default::default()
        },
        ResourceRule {
            selector: Selector {
                resource_type: Some("Observation".into()),
                when: when_eq(&[("derivedFrom", json!({ "$exists": true }))]),
                ..Default::default()
            },
            default_meta_profile: Some(ECG_PROF_DERIVED.into()),
            default_id_pattern: Some("{{entry_idx}}".into()),
            slice_defaults: BTreeMap::from([("meta".into(), derived_tag)]),
            defaults: BTreeMap::from([
                ("status".into(), json!("final")),
                ("category".into(), proc_cat.clone()),
                ("subject".into(), json!({ "$ref": "patient" })),
                ("device".into(), json!({ "$ref": "device" })),
            ]),
            ..Default::default()
        },
        ResourceRule {
            selector: Selector {
                resource_type: Some("Observation".into()),
                ..Default::default()
            },
            default_meta_profile: Some(ECG_PROF_LEAD.into()),
            default_id_pattern: Some("{{entry_idx}}".into()),
            defaults: BTreeMap::from([
                ("status".into(), json!("final")),
                ("category".into(), proc_cat.clone()),
                ("subject".into(), json!({ "$ref": "patient" })),
                ("device".into(), json!({ "$ref": "device" })),
            ]),
            ..Default::default()
        },
    ];

    let open_rules = vec![rt_rule(
        "Observation",
        BTreeMap::new(),
        None,
        vec![
            ("status", json!("final")),
            ("category", proc_cat),
            ("subject", json!({ "$ref": "patient" })),
            ("device", json!({ "$ref": "device" })),
        ],
    )];

    ViewObj {
        id: "ecg-strip-view-v1".into(),
        profiles: vec![
            ViewProfile {
                id: "ecg-strip-closed-v1".into(),
                match_rule: MatchRule {
                    bundle_profile: Some(ECG_PROF_BUNDLE.into()),
                    ..Default::default()
                },
                roles: roles.clone(),
                bundle_defaults: closed_bdef,
                resource_rules: closed_rules,
                ..Default::default()
            },
            ViewProfile {
                id: "ecg-strip-open-v1".into(),
                match_rule: MatchRule {
                    always: true,
                    ..Default::default()
                },
                roles,
                bundle_defaults: open_bdef,
                resource_rules: open_rules,
                ..Default::default()
            },
        ],
    }
}

fn register_ecg_strip(
    store: &mut MerkleStore,
    shared: &SharedAssets,
    manifests: &mut BTreeMap<String, Sha256Hash>,
    overlay_objects: &mut BTreeMap<String, Vec<(&'static str, Sha256Hash)>>,
) -> Result<()> {
    let cs_slugs = &["iso-11073-mdc", "loinc", "ucum", "snomed-ct-int"];
    let vocab_obj = build_ecg_vocab();
    let vocab_h = store.put_vocab(&vocab_obj)?;

    let mdc_codes: Vec<&str> = ECG_MDC_CONCEPTS.iter().map(|&(c, _)| c).collect();
    let loinc_codes: Vec<&str> = ECG_LOINC_CONCEPTS.iter().map(|&(c, _)| c).collect();
    let snomed_codes: Vec<&str> = ECG_SNOMED_CONCEPTS.iter().map(|&(c, _)| c).collect();
    let ucum_codes: Vec<&str> = ECG_UCUM_CONCEPTS.iter().map(|&(c, _)| c).collect();
    let hot_ords = shared.compile_hot_ordinals(
        cs_slugs,
        std::slice::from_ref(&vocab_obj),
        &[
            (SYS_MDC, &mdc_codes),
            (SYS_LOINC, &loinc_codes),
            (SYS_SNOMED, &snomed_codes),
            (SYS_UCUM, &ucum_codes),
            (SYS_OBS_CAT, &["procedure", "vital-signs"]),
            (SYS_CODEC_PROV, &["codec-derived"]),
        ],
    )?;

    let prior_h = store.put_prior(&crate::pack_builder::finish_prior(build_ecg_prior(hot_ords)))?;
    let table_h = store.put_table(&build_ecg_tables())?;
    let view_h = store.put_view(&build_ecg_view())?;
    let manifest_h = shared.put_domain_manifest(
        store,
        "ecg-strip-v1",
        cs_slugs,
        &[vocab_h],
        &[prior_h],
        &[table_h],
        &[view_h],
    )?;

    manifests.insert("ecg-strip".into(), manifest_h);
    overlay_objects.insert(
        "ecg-strip".into(),
        vec![
            ("vocab", vocab_h),
            ("prior+hot_ords", prior_h),
            ("table", table_h),
            ("view", view_h),
            ("manifest", manifest_h),
        ],
    );
    Ok(())
}

// ===========================================================================
// 2. Domain: `cgm-agp` (`cgm-agp-v1`)
// ===========================================================================

const CGM_PROF_BUNDLE: &str =
    "https://lab.smarthealth.cards/StructureDefinition/shc2-cgm-agp-bundle";
const CGM_PROF_PATIENT: &str =
    "https://lab.smarthealth.cards/StructureDefinition/shc2-cgm-agp-patient";
const CGM_PROF_DEVICE: &str =
    "https://lab.smarthealth.cards/StructureDefinition/shc2-cgm-agp-device";
const CGM_PROF_SUMMARY: &str =
    "https://lab.smarthealth.cards/StructureDefinition/shc2-cgm-agp-summary";
const CGM_PROF_MEAN: &str =
    "https://lab.smarthealth.cards/StructureDefinition/shc2-cgm-agp-mean-glucose";
const CGM_PROF_TIR: &str =
    "https://lab.smarthealth.cards/StructureDefinition/shc2-cgm-agp-times-in-ranges";
const CGM_PROF_GMI: &str =
    "https://lab.smarthealth.cards/StructureDefinition/shc2-cgm-agp-gmi";
const CGM_PROF_CV: &str =
    "https://lab.smarthealth.cards/StructureDefinition/shc2-cgm-agp-cv";
const CGM_PROF_DAYS: &str =
    "https://lab.smarthealth.cards/StructureDefinition/shc2-cgm-agp-days-of-wear";
const CGM_PROF_ACTIVE: &str =
    "https://lab.smarthealth.cards/StructureDefinition/shc2-cgm-agp-sensor-active-percentage";
const CGM_PROF_READING: &str =
    "https://lab.smarthealth.cards/StructureDefinition/shc2-cgm-agp-sensor-reading";
const CGM_DERIVED_DISP: &str =
    "Computed deterministically by WASM codec from raw CGM readings";

const CGM_LOINC_CONCEPTS: &[(&str, &str)] = &[
    ("99504-3", "Glucose [Mass/volume] in Interstitial fluid"),
    ("105272-9", "Glucose [Moles/volume] in Interstitial fluid"),
    ("14745-4", "Glucose [Moles/volume] in Interstitial fluid"),
    (
        "107931-8",
        "Continuous glucose monitoring summary panel - Reporting Period",
    ),
    (
        "97507-8",
        "Average glucose [Mass/volume] in Interstitial fluid during Reporting Period",
    ),
    (
        "105273-7",
        "Average glucose [Moles/volume] in Interstitial fluid during Reporting Period",
    ),
    (
        "97508-6",
        "Average glucose [Moles/volume] in Interstitial fluid during Reporting Period",
    ),
    (
        "106793-3",
        "Continuous glucose monitoring time in ranges panel",
    ),
    (
        "104642-4",
        "Time below range, very low in Reporting Period Interstitial fluid by calculation",
    ),
    (
        "104641-6",
        "Time below range, low in Reporting Period Interstitial fluid by calculation",
    ),
    (
        "97510-2",
        "Glucose measurements in range out of Total glucose measurements during reporting period",
    ),
    (
        "104640-8",
        "Time above range, high in Reporting Period Interstitial fluid by calculation",
    ),
    (
        "104639-0",
        "Time above range, very high in Reporting Period Interstitial fluid by calculation",
    ),
    ("97506-0", "Glucose management indicator"),
    (
        "104638-2",
        "Glucose standard deviation/Glucose mean in Reporting Period Interstitial fluid by calculation",
    ),
    (
        "104636-6",
        "Days continuous glucose monitor device worn [#] Reporting Period Estimated",
    ),
    (
        "104637-4",
        "Percentage of time continuous glucose monitor device worn Reporting Period Calculated",
    ),
    (
        "41653-7",
        "Glucose [Mass/volume] in Capillary blood by Glucometer",
    ),
    ("2339-0", "Glucose [Mass/volume] in Blood"),
    ("2345-7", "Glucose [Mass/volume] in Serum or Plasma"),
    ("15074-8", "Glucose [Moles/volume] in Blood"),
];

const CGM_UCUM_CONCEPTS: &[(&str, &str)] = &[
    ("mg/dL", "mg/dl"),
    ("mmol/L", "mmol/L"),
    ("%", "%"),
    ("d", "days"),
];

fn build_cgm_vocab() -> VocabObj {
    let mut hot_weights = BTreeMap::new();
    hot_weights.insert(
        SYS_LOINC.into(),
        u16_map(&[
            ("99504-3", 128),
            ("107931-8", 16),
            ("97507-8", 16),
            ("106793-3", 16),
            ("104642-4", 16),
            ("104641-6", 16),
            ("97510-2", 16),
            ("104640-8", 16),
            ("104639-0", 16),
            ("97506-0", 16),
            ("104638-2", 16),
            ("104636-6", 16),
            ("104637-4", 16),
            ("41653-7", 16),
            ("2339-0", 8),
        ]),
    );
    hot_weights.insert(
        SYS_UCUM.into(),
        u16_map(&[("mg/dL", 128), ("%", 32), ("d", 16), ("mmol/L", 16)]),
    );
    hot_weights.insert(SYS_OBS_CAT.into(), u16_map(&[("laboratory", 64)]));
    hot_weights.insert(SYS_CODEC_PROV.into(), u16_map(&[("codec-derived", 64)]));

    VocabObj {
        id: "cgm-agp-vocab-v1".into(),
        exact_uris: s_vec(&[
            CGM_PROF_BUNDLE,
            CGM_PROF_PATIENT,
            CGM_PROF_DEVICE,
            CGM_PROF_SUMMARY,
            CGM_PROF_MEAN,
            CGM_PROF_TIR,
            CGM_PROF_GMI,
            CGM_PROF_CV,
            CGM_PROF_DAYS,
            CGM_PROF_ACTIVE,
            CGM_PROF_READING,
            SYS_CODEC_PROV,
        ]),
        url_prefixes: s_vec(&[
            "https://lab.smarthealth.cards/StructureDefinition/shc2-cgm-agp-",
            "http://hl7.org/fhir/uv/cgm/StructureDefinition/",
            "https://lab.smarthealth.cards/CodeSystem/",
        ]),
        systems: vec![
            VocabSystem::from_concepts(SYS_LOINC, concepts_from_pairs(CGM_LOINC_CONCEPTS)),
            VocabSystem::from_concepts(SYS_UCUM, concepts_from_pairs(CGM_UCUM_CONCEPTS)),
            VocabSystem::from_concepts(
                SYS_CODEC_PROV,
                concepts_from_pairs(&[("codec-derived", CGM_DERIVED_DISP)]),
            ),
        ],
        hot_weights,
        hot_lists: BTreeMap::new(),
    }
}

fn build_cgm_prior(hot_ordinals: BTreeMap<String, Vec<u32>>) -> PriorObj {
    let mut enum_weights = BTreeMap::new();
    enum_weights.insert("Bundle.type".into(), u16_map(&[("collection", 64)]));
    enum_weights.insert("Observation.status".into(), u16_map(&[("final", 64)]));
    enum_weights.insert(
        "Device.deviceName.type".into(),
        u16_map(&[("user-friendly-name", 64)]),
    );

    let mut numeric_hints = BTreeMap::new();
    // Physiological interstitial glucose range (mg/dL, 1 mg/dL grid)
    numeric_hints.insert(
        "Quantity.value".into(),
        NumericHint {
            lo: 20,
            hi: 600,
            grid: 1,
        },
    );

    let text_dict = [
        CGM_PROF_BUNDLE,
        CGM_PROF_READING,
        CGM_DERIVED_DISP,
        "cgm-summary",
        "mean-glucose-mass-per-volume",
        "times-in-ranges",
        "gmi",
        "cv",
        "days-of-wear",
        "sensor-active-percentage",
        "g-0",
        "g-1",
        "g-10",
        "g-100",
        "mg/dl",
        "mg/dL",
        "laboratory",
        "Laboratory",
    ]
    .join("\n")
        + "\n";

    PriorObj {
        id: "cgm-agp-prior-v1".into(),
        enum_weights,
        numeric_hints,
        // Enable calendar-grid timestamp coder so 5-min CGM traces reuse slot EMA + `:00` + sticky TZ!
        calendar_grid: Some(CalendarGridPrior {
            enabled: true,
            max_span_days: 3650,
            ..Default::default()
        }),
        text_dict_chunks: vec![text_dict],
        hot_ordinals,
        ..Default::default()
    }
}

fn build_cgm_tables() -> TableObj {
    let mut std_ccs = BTreeMap::new();
    let mut std_cc_order = Vec::new();
    std_ccs.insert(
        "cat_lab".into(),
        json!({ "system": SYS_OBS_CAT, "code": "laboratory", "display": "Laboratory" }),
    );
    std_cc_order.push("cat_lab".into());
    for &(code, disp) in CGM_LOINC_CONCEPTS {
        std_ccs.insert(
            code.to_owned(),
            json!({ "system": SYS_LOINC, "code": code, "display": disp }),
        );
        std_cc_order.push(code.to_owned());
    }

    let mut std_codings = BTreeMap::new();
    std_codings.insert(
        "codec_derived".into(),
        json!({ "system": SYS_CODEC_PROV, "code": "codec-derived", "display": CGM_DERIVED_DISP }),
    );

    let mut tables = BTreeMap::new();
    tables.insert("cgm_std_ccs".into(), std_ccs);
    tables.insert("cgm_std_codings".into(), std_codings);

    TableObj {
        id: "cgm-agp-tables-v1".into(),
        tables,
        table_rules: vec![
            TableRule {
                id: "cgm_std_cc_rule".into(),
                target_type: "CodeableConcept".into(),
                table: "cgm_std_ccs".into(),
                key_order: std_cc_order,
                template: json!({
                    "coding": [{ "system": "{{system}}", "code": "{{code}}", "display": "{{display}}" }]
                }),
            },
            TableRule {
                id: "cgm_derived_coding_rule".into(),
                target_type: "Coding".into(),
                table: "cgm_std_codings".into(),
                key_order: vec!["codec_derived".into()],
                template: json!({ "system": "{{system}}", "code": "{{code}}", "display": "{{display}}" }),
            },
        ],
    }
}

fn build_cgm_view() -> ViewObj {
    let mut roles = BTreeMap::new();
    roles.insert(
        "patient".into(),
        RoleDef {
            resource_type: "Patient".into(),
        },
    );
    roles.insert(
        "device".into(),
        RoleDef {
            resource_type: "Device".into(),
        },
    );

    let lab_cat = cat_json(SYS_OBS_CAT, "laboratory", "Laboratory");
    let reading_code = cc_json(
        SYS_LOINC,
        "99504-3",
        "Glucose [Mass/volume] in Interstitial fluid",
    );
    let derived_tag = coding_json(SYS_CODEC_PROV, "codec-derived", CGM_DERIVED_DISP);

    let mut closed_bdef = BTreeMap::new();
    closed_bdef.insert("type".into(), json!("collection"));
    closed_bdef.insert("metaProfile".into(), json!(CGM_PROF_BUNDLE));

    let mut open_bdef = BTreeMap::new();
    open_bdef.insert("type".into(), json!("collection"));

    // Closed-profile rules:
    // - 7 summary Observations match `effectivePeriod.$exists = true` + `code` (neither is stripped -> 100% invariant!)
    // - Sensor readings match `effectiveDateTime.$exists = true` (never stripped -> 100% invariant!)
    let mut closed_rules = vec![
        ResourceRule {
            selector: Selector {
                resource_type: Some("Patient".into()),
                ..Default::default()
            },
            default_meta_profile: Some(CGM_PROF_PATIENT.into()),
            default_id_pattern: Some("{{entry_idx}}".into()),
            ..Default::default()
        },
        ResourceRule {
            selector: Selector {
                resource_type: Some("Device".into()),
                ..Default::default()
            },
            default_meta_profile: Some(CGM_PROF_DEVICE.into()),
            default_id_pattern: Some("{{entry_idx}}".into()),
            ..Default::default()
        },
    ];

    let summary_specs: &[(&str, &str, &str, Option<(&str, &str, &str)>)] = &[
        ("107931-8", "cgm-summary", CGM_PROF_SUMMARY, None),
        ("97507-8", "mean-glucose-mass-per-volume", CGM_PROF_MEAN, Some(("valueQuantity", "mg/dl", "mg/dL"))),
        ("106793-3", "times-in-ranges", CGM_PROF_TIR, Some(("component.valueQuantity", "%", "%"))),
        ("97506-0", "gmi", CGM_PROF_GMI, Some(("valueQuantity", "%", "%"))),
        ("104638-2", "cv", CGM_PROF_CV, Some(("valueQuantity", "%", "%"))),
        ("104636-6", "days-of-wear", CGM_PROF_DAYS, Some(("valueQuantity", "days", "d"))),
        ("104637-4", "sensor-active-percentage", CGM_PROF_ACTIVE, Some(("valueQuantity", "%", "%"))),
    ];
    for &(loinc_code, res_id, prof, qty_def) in summary_specs {
        let mut nested_defaults = BTreeMap::new();
        if let Some((qpath, qunit, qcode)) = qty_def {
            nested_defaults.insert(qpath.into(), json!({ "unit": qunit, "system": SYS_UCUM, "code": qcode }));
        }
        closed_rules.push(ResourceRule {
            selector: Selector {
                resource_type: Some("Observation".into()),
                system: Some(SYS_LOINC.into()),
                code: Some(loinc_code.into()),
                when: when_eq(&[("effectivePeriod", json!({ "$exists": true }))]),
                ..Default::default()
            },
            default_meta_profile: Some(prof.into()),
            slice_defaults: BTreeMap::from([("meta".into(), json!({ "tag": [derived_tag] }))]),
            defaults: BTreeMap::from([
                ("id".into(), json!(res_id)),
                ("status".into(), json!("final")),
                ("category".into(), lab_cat.clone()),
                ("subject".into(), json!({ "$ref": "patient" })),
            ]),
            nested_defaults,
            ..Default::default()
        });
    }

    closed_rules.push(ResourceRule {
        selector: Selector {
            resource_type: Some("Observation".into()),
            when: when_eq(&[("effectiveDateTime", json!({ "$exists": true }))]),
            ..Default::default()
        },
        default_meta_profile: Some(CGM_PROF_READING.into()),
        defaults: BTreeMap::from([
            ("status".into(), json!("final")),
            ("category".into(), lab_cat.clone()),
            ("code".into(), reading_code.clone()),
            ("subject".into(), json!({ "$ref": "patient" })),
            ("device".into(), json!({ "$ref": "device" })),
        ]),
        ..Default::default()
    });

    let open_rules = vec![rt_rule(
        "Observation",
        BTreeMap::new(),
        None,
        vec![
            ("status", json!("final")),
            ("category", lab_cat),
            ("code", reading_code),
            ("subject", json!({ "$ref": "patient" })),
            ("device", json!({ "$ref": "device" })),
        ],
    )];

    ViewObj {
        id: "cgm-agp-view-v1".into(),
        profiles: vec![
            ViewProfile {
                id: "cgm-agp-closed-v1".into(),
                match_rule: MatchRule {
                    bundle_profile: Some(CGM_PROF_BUNDLE.into()),
                    ..Default::default()
                },
                roles: roles.clone(),
                bundle_defaults: closed_bdef,
                resource_rules: closed_rules,
                ..Default::default()
            },
            ViewProfile {
                id: "cgm-agp-open-v1".into(),
                match_rule: MatchRule {
                    always: true,
                    ..Default::default()
                },
                roles,
                bundle_defaults: open_bdef,
                resource_rules: open_rules,
                ..Default::default()
            },
        ],
    }
}

fn register_cgm_agp(
    store: &mut MerkleStore,
    shared: &SharedAssets,
    manifests: &mut BTreeMap<String, Sha256Hash>,
    overlay_objects: &mut BTreeMap<String, Vec<(&'static str, Sha256Hash)>>,
) -> Result<()> {
    let cs_slugs = &["loinc", "ucum", "snomed-ct-int"];
    let vocab_obj = build_cgm_vocab();
    let vocab_h = store.put_vocab(&vocab_obj)?;

    let loinc_codes: Vec<&str> = CGM_LOINC_CONCEPTS.iter().map(|&(c, _)| c).collect();
    let ucum_codes: Vec<&str> = CGM_UCUM_CONCEPTS.iter().map(|&(c, _)| c).collect();
    let hot_ords = shared.compile_hot_ordinals(
        cs_slugs,
        std::slice::from_ref(&vocab_obj),
        &[
            (SYS_LOINC, &loinc_codes),
            (SYS_UCUM, &ucum_codes),
            (SYS_OBS_CAT, &["laboratory"]),
            (SYS_CODEC_PROV, &["codec-derived"]),
        ],
    )?;

    let prior_h = store.put_prior(&crate::pack_builder::finish_prior(build_cgm_prior(hot_ords)))?;
    let table_h = store.put_table(&build_cgm_tables())?;
    let view_h = store.put_view(&build_cgm_view())?;
    let manifest_h = shared.put_domain_manifest(
        store,
        "cgm-agp-v1",
        cs_slugs,
        &[vocab_h],
        &[prior_h],
        &[table_h],
        &[view_h],
    )?;

    manifests.insert("cgm-agp".into(), manifest_h);
    overlay_objects.insert(
        "cgm-agp".into(),
        vec![
            ("vocab", vocab_h),
            ("prior+hot_ords", prior_h),
            ("table", table_h),
            ("view", view_h),
            ("manifest", manifest_h),
        ],
    );
    Ok(())
}

// ===========================================================================
// 3. Domain: `pgx-cpic` (`pgx-cpic-v1`)
// ===========================================================================

const PGX_PROF_BUNDLE: &str =
    "https://lab.smarthealth.cards/StructureDefinition/shc2-pgx-cpic-bundle";
const PGX_PROF_PATIENT: &str =
    "https://lab.smarthealth.cards/StructureDefinition/shc2-pgx-cpic-patient";
const PGX_PROF_ORG: &str =
    "https://lab.smarthealth.cards/StructureDefinition/shc2-pgx-cpic-organization";
const PGX_PROF_REPORT: &str =
    "https://lab.smarthealth.cards/StructureDefinition/shc2-pgx-cpic-genomic-report";
const PGX_PROF_GENOTYPE: &str =
    "https://lab.smarthealth.cards/StructureDefinition/shc2-pgx-cpic-genotype";
const PGX_PROF_PHENOTYPE: &str =
    "https://lab.smarthealth.cards/StructureDefinition/shc2-pgx-cpic-phenotype";
const PGX_PROF_IMPLICATION: &str =
    "https://lab.smarthealth.cards/StructureDefinition/shc2-pgx-cpic-therapeutic-implication";
const PGX_DERIVED_DISP: &str =
    "Synthesized by deterministic WASM codec from CPIC guideline snapshot";
const PGX_SNAPSHOT_NOTE: &str =
    " [CPIC guideline snapshot 2026-03 (immutable codec table)]";
const PGX_REPORT_TEXT: &str = "CPIC Pharmacogenomics Diplotype Panel";

#[derive(Clone, Copy, PartialEq, Eq)]
enum CpicPheno {
    NormalMetabolizer,
    IntermediateMetabolizer,
    PoorMetabolizer,
    RapidMetabolizer,
    UltrarapidMetabolizer,
    NormalFunction,
    DecreasedFunction,
    PoorFunction,
    IncreasedFunction,
    NormalWarfarin,
    IntermediateWarfarin,
    HighWarfarin,
    LowRiskNegative,
    HighRiskPositive,
    Deficient,
    VariableFunction,
    Indeterminate,
}

struct CpicPhenoMeta {
    display: &'static str,
    loinc_code: &'static str,
    loinc_display: &'static str,
    interp_code: &'static str,
    interp_display: &'static str,
}

impl CpicPheno {
    const ALL: [Self; 17] = [
        Self::NormalMetabolizer,
        Self::IntermediateMetabolizer,
        Self::PoorMetabolizer,
        Self::RapidMetabolizer,
        Self::UltrarapidMetabolizer,
        Self::NormalFunction,
        Self::DecreasedFunction,
        Self::PoorFunction,
        Self::IncreasedFunction,
        Self::NormalWarfarin,
        Self::IntermediateWarfarin,
        Self::HighWarfarin,
        Self::LowRiskNegative,
        Self::HighRiskPositive,
        Self::Deficient,
        Self::VariableFunction,
        Self::Indeterminate,
    ];

    const fn meta(self) -> CpicPhenoMeta {
        match self {
            Self::NormalMetabolizer => CpicPhenoMeta { display: "Normal Metabolizer", loinc_code: "LA25391-6", loinc_display: "Normal metabolizer", interp_code: "N", interp_display: "Normal" },
            Self::IntermediateMetabolizer => CpicPhenoMeta { display: "Intermediate Metabolizer", loinc_code: "LA10317-8", loinc_display: "Intermediate metabolizer", interp_code: "A", interp_display: "Abnormal" },
            Self::PoorMetabolizer => CpicPhenoMeta { display: "Poor Metabolizer", loinc_code: "LA9657-3", loinc_display: "Poor metabolizer", interp_code: "A", interp_display: "Abnormal" },
            Self::RapidMetabolizer => CpicPhenoMeta { display: "Rapid Metabolizer", loinc_code: "LA25390-8", loinc_display: "Rapid metabolizer", interp_code: "A", interp_display: "Abnormal" },
            Self::UltrarapidMetabolizer => CpicPhenoMeta { display: "Ultrarapid Metabolizer", loinc_code: "LA10315-2", loinc_display: "Ultrarapid metabolizer", interp_code: "A", interp_display: "Abnormal" },
            Self::NormalFunction => CpicPhenoMeta { display: "Normal Function", loinc_code: "LA25393-2", loinc_display: "Normal function", interp_code: "N", interp_display: "Normal" },
            Self::DecreasedFunction => CpicPhenoMeta { display: "Decreased Function", loinc_code: "LA25395-7", loinc_display: "Decreased function", interp_code: "A", interp_display: "Abnormal" },
            Self::PoorFunction => CpicPhenoMeta { display: "Poor Function", loinc_code: "LA25394-0", loinc_display: "Poor function", interp_code: "A", interp_display: "Abnormal" },
            Self::IncreasedFunction => CpicPhenoMeta { display: "Increased Function", loinc_code: "LA25392-4", loinc_display: "Increased function", interp_code: "N", interp_display: "Normal" },
            Self::NormalWarfarin => CpicPhenoMeta { display: "Normal Warfarin Sensitivity", loinc_code: "LA25393-2", loinc_display: "Normal function", interp_code: "N", interp_display: "Normal" },
            Self::IntermediateWarfarin => CpicPhenoMeta { display: "Intermediate Warfarin Sensitivity", loinc_code: "LA25395-7", loinc_display: "Decreased function", interp_code: "A", interp_display: "Abnormal" },
            Self::HighWarfarin => CpicPhenoMeta { display: "High Warfarin Sensitivity", loinc_code: "LA19541-4", loinc_display: "High risk", interp_code: "H", interp_display: "High" },
            Self::LowRiskNegative => CpicPhenoMeta { display: "Low Risk Negative", loinc_code: "LA19542-2", loinc_display: "Low risk", interp_code: "NEG", interp_display: "Negative" },
            Self::HighRiskPositive => CpicPhenoMeta { display: "High Risk Positive", loinc_code: "LA19541-4", loinc_display: "High risk", interp_code: "POS", interp_display: "Positive" },
            Self::Deficient => CpicPhenoMeta { display: "Deficient", loinc_code: "LA25394-0", loinc_display: "Poor function", interp_code: "A", interp_display: "Abnormal" },
            Self::VariableFunction => CpicPhenoMeta { display: "Variable Function", loinc_code: "LA25395-7", loinc_display: "Decreased function", interp_code: "A", interp_display: "Abnormal" },
            Self::Indeterminate => CpicPhenoMeta { display: "Indeterminate", loinc_code: "LA11884-6", loinc_display: "Indeterminate", interp_code: "IND", interp_display: "Indeterminate" },
        }
    }
}

struct CpicGene {
    index: usize,
    gene: &'static str,
    slug: &'static str,
    hgnc_id: &'static str,
    hgnc_symbol: &'static str,
    diplotypes: &'static [(&'static str, CpicPheno)],
}

struct CpicAlert {
    severity: &'static str,
    rxnorm: &'static str,
    drug: &'static str,
    implication: &'static str,
    recommendation: &'static str,
    guideline_url: &'static str,
}

const CPIC_GENES: &[CpicGene] = &[
    CpicGene {
        index: 0, gene: "CYP2C19", slug: "cyp2c19", hgnc_id: "HGNC:2621", hgnc_symbol: "CYP2C19",
        diplotypes: &[
            ("*1/*1", CpicPheno::NormalMetabolizer), ("*1/*2", CpicPheno::IntermediateMetabolizer),
            ("*1/*3", CpicPheno::IntermediateMetabolizer), ("*2/*2", CpicPheno::PoorMetabolizer),
            ("*2/*3", CpicPheno::PoorMetabolizer), ("*3/*3", CpicPheno::PoorMetabolizer),
            ("*1/*17", CpicPheno::RapidMetabolizer), ("*17/*17", CpicPheno::UltrarapidMetabolizer),
            ("*2/*17", CpicPheno::IntermediateMetabolizer), ("*3/*17", CpicPheno::IntermediateMetabolizer),
            ("*1/*4", CpicPheno::IntermediateMetabolizer), ("*2/*4", CpicPheno::PoorMetabolizer),
            ("*4/*4", CpicPheno::PoorMetabolizer), ("*1/*8", CpicPheno::IntermediateMetabolizer),
            ("*1/*38", CpicPheno::NormalMetabolizer),
        ],
    },
    CpicGene {
        index: 1, gene: "CYP2D6", slug: "cyp2d6", hgnc_id: "HGNC:2625", hgnc_symbol: "CYP2D6",
        diplotypes: &[
            ("*1/*1", CpicPheno::NormalMetabolizer), ("*1/*2", CpicPheno::NormalMetabolizer),
            ("*2/*2", CpicPheno::NormalMetabolizer), ("*1/*4", CpicPheno::IntermediateMetabolizer),
            ("*1/*5", CpicPheno::IntermediateMetabolizer), ("*1/*3", CpicPheno::IntermediateMetabolizer),
            ("*1/*6", CpicPheno::IntermediateMetabolizer), ("*1/*9", CpicPheno::NormalMetabolizer),
            ("*1/*10", CpicPheno::NormalMetabolizer), ("*1/*41", CpicPheno::NormalMetabolizer),
            ("*2/*4", CpicPheno::IntermediateMetabolizer), ("*2/*5", CpicPheno::IntermediateMetabolizer),
            ("*4/*10", CpicPheno::IntermediateMetabolizer), ("*4/*41", CpicPheno::IntermediateMetabolizer),
            ("*10/*10", CpicPheno::IntermediateMetabolizer), ("*10/*41", CpicPheno::IntermediateMetabolizer),
            ("*41/*41", CpicPheno::IntermediateMetabolizer), ("*4/*4", CpicPheno::PoorMetabolizer),
            ("*4/*5", CpicPheno::PoorMetabolizer), ("*3/*4", CpicPheno::PoorMetabolizer),
            ("*4/*6", CpicPheno::PoorMetabolizer), ("*5/*5", CpicPheno::PoorMetabolizer),
            ("*3/*5", CpicPheno::PoorMetabolizer), ("*1/*1xN", CpicPheno::UltrarapidMetabolizer),
            ("*1/*2xN", CpicPheno::UltrarapidMetabolizer), ("*2/*2xN", CpicPheno::UltrarapidMetabolizer),
            ("*1xN/*2", CpicPheno::UltrarapidMetabolizer), ("*1/*17", CpicPheno::NormalMetabolizer),
            ("*1/*29", CpicPheno::NormalMetabolizer), ("*17/*17", CpicPheno::IntermediateMetabolizer),
            ("*4/*17", CpicPheno::IntermediateMetabolizer),
        ],
    },
    CpicGene {
        index: 2, gene: "CYP2C9", slug: "cyp2c9", hgnc_id: "HGNC:2623", hgnc_symbol: "CYP2C9",
        diplotypes: &[
            ("*1/*1", CpicPheno::NormalMetabolizer), ("*1/*2", CpicPheno::IntermediateMetabolizer),
            ("*1/*3", CpicPheno::IntermediateMetabolizer), ("*2/*2", CpicPheno::IntermediateMetabolizer),
            ("*2/*3", CpicPheno::PoorMetabolizer), ("*3/*3", CpicPheno::PoorMetabolizer),
            ("*1/*5", CpicPheno::IntermediateMetabolizer), ("*1/*6", CpicPheno::IntermediateMetabolizer),
            ("*1/*8", CpicPheno::IntermediateMetabolizer), ("*1/*11", CpicPheno::IntermediateMetabolizer),
            ("*2/*8", CpicPheno::IntermediateMetabolizer), ("*3/*5", CpicPheno::PoorMetabolizer),
            ("*3/*6", CpicPheno::PoorMetabolizer), ("*8/*8", CpicPheno::IntermediateMetabolizer),
            ("*3/*8", CpicPheno::PoorMetabolizer),
        ],
    },
    CpicGene {
        index: 3, gene: "VKORC1", slug: "vkorc1", hgnc_id: "HGNC:23663", hgnc_symbol: "VKORC1",
        diplotypes: &[
            ("G/G", CpicPheno::NormalWarfarin), ("G/A", CpicPheno::IntermediateWarfarin),
            ("A/A", CpicPheno::HighWarfarin),
        ],
    },
    CpicGene {
        index: 4, gene: "SLCO1B1", slug: "slco1b1", hgnc_id: "HGNC:10959", hgnc_symbol: "SLCO1B1",
        diplotypes: &[
            ("*1/*1", CpicPheno::NormalFunction), ("*1/*5", CpicPheno::DecreasedFunction),
            ("*1/*15", CpicPheno::DecreasedFunction), ("*5/*5", CpicPheno::PoorFunction),
            ("*5/*15", CpicPheno::PoorFunction), ("*15/*15", CpicPheno::PoorFunction),
            ("*1/*14", CpicPheno::IncreasedFunction), ("*14/*14", CpicPheno::IncreasedFunction),
            ("*1/*37", CpicPheno::NormalFunction), ("*37/*37", CpicPheno::NormalFunction),
            ("*14/*15", CpicPheno::DecreasedFunction), ("*14/*5", CpicPheno::DecreasedFunction),
            ("*5/*37", CpicPheno::DecreasedFunction), ("*15/*37", CpicPheno::DecreasedFunction),
            ("*1/*17", CpicPheno::DecreasedFunction),
        ],
    },
    CpicGene {
        index: 5, gene: "DPYD", slug: "dpyd", hgnc_id: "HGNC:3012", hgnc_symbol: "DPYD",
        diplotypes: &[
            ("*1/*1", CpicPheno::NormalMetabolizer), ("*1/*2A", CpicPheno::IntermediateMetabolizer),
            ("*1/*13", CpicPheno::IntermediateMetabolizer), ("*1/c.2846A>T", CpicPheno::IntermediateMetabolizer),
            ("*1/HapB3", CpicPheno::IntermediateMetabolizer), ("*2A/*2A", CpicPheno::PoorMetabolizer),
            ("*2A/*13", CpicPheno::PoorMetabolizer), ("*13/*13", CpicPheno::PoorMetabolizer),
            ("*2A/c.2846A>T", CpicPheno::PoorMetabolizer), ("*2A/HapB3", CpicPheno::PoorMetabolizer),
            ("HapB3/HapB3", CpicPheno::IntermediateMetabolizer), ("c.2846A>T/c.2846A>T", CpicPheno::IntermediateMetabolizer),
            ("c.2846A>T/HapB3", CpicPheno::IntermediateMetabolizer), ("*13/HapB3", CpicPheno::PoorMetabolizer),
            ("*1/c.1905+1G>A", CpicPheno::IntermediateMetabolizer),
        ],
    },
    CpicGene {
        index: 6, gene: "TPMT", slug: "tpmt", hgnc_id: "HGNC:12014", hgnc_symbol: "TPMT",
        diplotypes: &[
            ("*1/*1", CpicPheno::NormalMetabolizer), ("*1/*2", CpicPheno::IntermediateMetabolizer),
            ("*1/*3A", CpicPheno::IntermediateMetabolizer), ("*1/*3B", CpicPheno::IntermediateMetabolizer),
            ("*1/*3C", CpicPheno::IntermediateMetabolizer), ("*3A/*3A", CpicPheno::PoorMetabolizer),
            ("*3A/*3C", CpicPheno::PoorMetabolizer), ("*2/*3A", CpicPheno::PoorMetabolizer),
            ("*3C/*3C", CpicPheno::PoorMetabolizer), ("*2/*3C", CpicPheno::PoorMetabolizer),
            ("*2/*2", CpicPheno::PoorMetabolizer), ("*3B/*3C", CpicPheno::PoorMetabolizer),
            ("*1/*4", CpicPheno::IntermediateMetabolizer), ("*1/*1S", CpicPheno::NormalMetabolizer),
            ("*3A/*4", CpicPheno::PoorMetabolizer),
        ],
    },
    CpicGene {
        index: 7, gene: "NUDT15", slug: "nudt15", hgnc_id: "HGNC:23063", hgnc_symbol: "NUDT15",
        diplotypes: &[
            ("*1/*1", CpicPheno::NormalMetabolizer), ("*1/*2", CpicPheno::IntermediateMetabolizer),
            ("*1/*3", CpicPheno::IntermediateMetabolizer), ("*2/*2", CpicPheno::PoorMetabolizer),
            ("*2/*3", CpicPheno::PoorMetabolizer), ("*3/*3", CpicPheno::PoorMetabolizer),
            ("*1/*9", CpicPheno::IntermediateMetabolizer),
        ],
    },
    CpicGene {
        index: 8, gene: "UGT1A1", slug: "ugt1a1", hgnc_id: "HGNC:12530", hgnc_symbol: "UGT1A1",
        diplotypes: &[
            ("*1/*1", CpicPheno::NormalMetabolizer), ("*1/*28", CpicPheno::IntermediateMetabolizer),
            ("*1/*6", CpicPheno::IntermediateMetabolizer), ("*28/*28", CpicPheno::PoorMetabolizer),
            ("*6/*6", CpicPheno::PoorMetabolizer), ("*6/*28", CpicPheno::PoorMetabolizer),
            ("*1/*80", CpicPheno::IntermediateMetabolizer),
        ],
    },
    CpicGene {
        index: 9, gene: "CYP3A5", slug: "cyp3a5", hgnc_id: "HGNC:2638", hgnc_symbol: "CYP3A5",
        diplotypes: &[
            ("*3/*3", CpicPheno::PoorMetabolizer), ("*1/*1", CpicPheno::NormalMetabolizer),
            ("*1/*3", CpicPheno::IntermediateMetabolizer), ("*1/*6", CpicPheno::IntermediateMetabolizer),
            ("*1/*7", CpicPheno::IntermediateMetabolizer), ("*3/*6", CpicPheno::PoorMetabolizer),
            ("*3/*7", CpicPheno::PoorMetabolizer),
        ],
    },
    CpicGene {
        index: 10, gene: "HLA-B*57:01", slug: "hla-b-5701", hgnc_id: "HGNC:4932", hgnc_symbol: "HLA-B",
        diplotypes: &[("negative", CpicPheno::LowRiskNegative), ("positive", CpicPheno::HighRiskPositive)],
    },
    CpicGene {
        index: 11, gene: "HLA-B*58:01", slug: "hla-b-5801", hgnc_id: "HGNC:4932", hgnc_symbol: "HLA-B",
        diplotypes: &[("negative", CpicPheno::LowRiskNegative), ("positive", CpicPheno::HighRiskPositive)],
    },
    CpicGene {
        index: 12, gene: "HLA-B*15:02", slug: "hla-b-1502", hgnc_id: "HGNC:4932", hgnc_symbol: "HLA-B",
        diplotypes: &[("negative", CpicPheno::LowRiskNegative), ("positive", CpicPheno::HighRiskPositive)],
    },
    CpicGene {
        index: 13, gene: "G6PD", slug: "g6pd", hgnc_id: "HGNC:4057", hgnc_symbol: "G6PD",
        diplotypes: &[
            ("normal", CpicPheno::NormalFunction), ("deficient", CpicPheno::Deficient),
            ("variable", CpicPheno::VariableFunction),
        ],
    },
];

fn cpic_alerts_for(gene_idx: usize, pheno: CpicPheno) -> &'static [CpicAlert] {
    use CpicPheno::*;
    match (gene_idx, pheno) {
        (0, PoorMetabolizer) => &[
            CpicAlert { severity: "high", rxnorm: "32968", drug: "clopidogrel", implication: "Significantly reduced clopidogrel active metabolite formation and diminished platelet inhibition; high risk of major adverse cardiovascular events (MACE) and stent thrombosis.", recommendation: "Avoid clopidogrel; use an alternative antiplatelet agent (prasugrel or ticagrelor) if no contraindication.", guideline_url: "guideline-for-clopidogrel-and-cyp2c19/" },
            CpicAlert { severity: "moderate", rxnorm: "121243", drug: "voriconazole", implication: "Higher voriconazole trough concentrations increase risk of hepatotoxicity, visual disturbances, and neurotoxicity.", recommendation: "Choose an alternative antifungal not dependent on CYP2C19, or administer reduced voriconazole dose with therapeutic drug monitoring.", guideline_url: "guideline-for-voriconazole-and-cyp2c19/" },
            CpicAlert { severity: "moderate", rxnorm: "2556", drug: "citalopram", implication: "Higher plasma citalopram concentrations increase risk of QT prolongation and adverse effects.", recommendation: "Consider a 50% reduction of recommended starting dose and titrate to response, or select an alternative antidepressant not predominantly metabolized by CYP2C19.", guideline_url: "cpic-guideline-for-ssri-and-snri-antidepressants/" },
            CpicAlert { severity: "moderate", rxnorm: "321988", drug: "escitalopram", implication: "Higher plasma escitalopram concentrations increase risk of QT prolongation and adverse effects.", recommendation: "Consider a 50% reduction of recommended starting dose and titrate to response, or select an alternative antidepressant not predominantly metabolized by CYP2C19.", guideline_url: "cpic-guideline-for-ssri-and-snri-antidepressants/" },
            CpicAlert { severity: "moderate", rxnorm: "36437", drug: "sertraline", implication: "Higher plasma sertraline concentrations increase risk of adverse effects.", recommendation: "Consider a 50% reduction of recommended starting dose and titrate to response, or select an alternative SSRI.", guideline_url: "cpic-guideline-for-ssri-and-snri-antidepressants/" },
            CpicAlert { severity: "low", rxnorm: "7646", drug: "omeprazole", implication: "Higher omeprazole plasma concentrations increase efficacy but may increase risk of long-term toxicity.", recommendation: "Initiate standard daily dose; for chronic therapy (>12 weeks), consider a 50% reduction in daily dose once efficacy is achieved.", guideline_url: "cpic-guideline-for-proton-pump-inhibitors-and-cyp2c19/" },
        ],
        (0, IntermediateMetabolizer) => &[
            CpicAlert { severity: "high", rxnorm: "32968", drug: "clopidogrel", implication: "Reduced clopidogrel active metabolite formation and lower platelet inhibition; increased risk of MACE in ACS/PCI.", recommendation: "Avoid clopidogrel for ACS/PCI; use prasugrel or ticagrelor if no contraindication.", guideline_url: "guideline-for-clopidogrel-and-cyp2c19/" },
            CpicAlert { severity: "low", rxnorm: "2556", drug: "citalopram", implication: "Modestly increased plasma citalopram concentrations.", recommendation: "Initiate at standard starting dose; consider slower titration and lower maintenance dose if adverse effects occur.", guideline_url: "cpic-guideline-for-ssri-and-snri-antidepressants/" },
            CpicAlert { severity: "low", rxnorm: "321988", drug: "escitalopram", implication: "Modestly increased plasma escitalopram concentrations.", recommendation: "Initiate at standard starting dose; consider slower titration and lower maintenance dose if adverse effects occur.", guideline_url: "cpic-guideline-for-ssri-and-snri-antidepressants/" },
            CpicAlert { severity: "low", rxnorm: "7646", drug: "omeprazole", implication: "Increased omeprazole plasma concentrations.", recommendation: "Initiate standard daily dose; for chronic therapy (>12 weeks), consider a 50% reduction in daily dose once efficacy is achieved.", guideline_url: "cpic-guideline-for-proton-pump-inhibitors-and-cyp2c19/" },
        ],
        (0, RapidMetabolizer) => &[
            CpicAlert { severity: "moderate", rxnorm: "121243", drug: "voriconazole", implication: "Lower voriconazole trough concentrations increase probability of failing to achieve therapeutic target.", recommendation: "Select an alternative antifungal not dependent on CYP2C19 metabolism (e.g., isavuconazole, posaconazole, or liposomal amphotericin B).", guideline_url: "guideline-for-voriconazole-and-cyp2c19/" },
            CpicAlert { severity: "low", rxnorm: "2556", drug: "citalopram", implication: "Lower plasma citalopram concentrations may increase risk of therapeutic failure.", recommendation: "Initiate standard dose; if inadequate clinical response, consider an alternative antidepressant not predominantly metabolized by CYP2C19.", guideline_url: "cpic-guideline-for-ssri-and-snri-antidepressants/" },
            CpicAlert { severity: "low", rxnorm: "321988", drug: "escitalopram", implication: "Lower plasma escitalopram concentrations may increase risk of therapeutic failure.", recommendation: "Initiate standard dose; if inadequate clinical response, consider an alternative antidepressant not predominantly metabolized by CYP2C19.", guideline_url: "cpic-guideline-for-ssri-and-snri-antidepressants/" },
            CpicAlert { severity: "low", rxnorm: "7646", drug: "omeprazole", implication: "Lower omeprazole plasma concentrations increase risk of therapeutic failure.", recommendation: "Initiate standard dose; consider increasing dose by 50-100% for H. pylori eradication or erosive esophagitis.", guideline_url: "cpic-guideline-for-proton-pump-inhibitors-and-cyp2c19/" },
        ],
        (0, UltrarapidMetabolizer) => &[
            CpicAlert { severity: "high", rxnorm: "121243", drug: "voriconazole", implication: "Substantially reduced voriconazole trough concentrations with high probability of therapeutic failure.", recommendation: "Avoid voriconazole; choose an alternative antifungal not dependent on CYP2C19 metabolism.", guideline_url: "guideline-for-voriconazole-and-cyp2c19/" },
            CpicAlert { severity: "moderate", rxnorm: "2556", drug: "citalopram", implication: "Lower plasma citalopram concentrations increase probability of therapeutic failure.", recommendation: "Consider an alternative antidepressant not predominantly metabolized by CYP2C19.", guideline_url: "cpic-guideline-for-ssri-and-snri-antidepressants/" },
            CpicAlert { severity: "moderate", rxnorm: "321988", drug: "escitalopram", implication: "Lower plasma escitalopram concentrations increase probability of therapeutic failure.", recommendation: "Consider an alternative antidepressant not predominantly metabolized by CYP2C19.", guideline_url: "cpic-guideline-for-ssri-and-snri-antidepressants/" },
            CpicAlert { severity: "moderate", rxnorm: "7646", drug: "omeprazole", implication: "Substantially lower omeprazole plasma concentrations increase risk of therapeutic failure.", recommendation: "Increase starting daily dose by 100% and monitor for clinical efficacy.", guideline_url: "cpic-guideline-for-proton-pump-inhibitors-and-cyp2c19/" },
        ],
        (1, PoorMetabolizer) => &[
            CpicAlert { severity: "high", rxnorm: "2670", drug: "codeine", implication: "Greatly reduced bioactivation of codeine to morphine resulting in lack of analgesic efficacy.", recommendation: "Avoid codeine use; select a non-tramadol alternative analgesic (e.g., morphine, hydromorphone, or non-opioid).", guideline_url: "cpic-guideline-for-codeine-therapy-in-the-context-of-cytochrome-p450-2d6-cyp2d6-genotype/" },
            CpicAlert { severity: "high", rxnorm: "10689", drug: "tramadol", implication: "Greatly reduced conversion to active O-desmethyltramadol resulting in lack of analgesic efficacy.", recommendation: "Avoid tramadol use; select a non-codeine alternative analgesic.", guideline_url: "cpic-guideline-for-codeine-therapy-in-the-context-of-cytochrome-p450-2d6-cyp2d6-genotype/" },
            CpicAlert { severity: "high", rxnorm: "10324", drug: "tamoxifen", implication: "Lower endoxifen concentrations associated with higher risk of breast cancer recurrence.", recommendation: "Recommend alternative hormonal therapy such as an aromatase inhibitor (with ovarian function suppression if premenopausal).", guideline_url: "cpic-guideline-for-tamoxifen-based-on-cyp2d6-genotype/" },
            CpicAlert { severity: "high", rxnorm: "704", drug: "amitriptyline", implication: "Greatly reduced metabolism increases plasma concentrations and risk of anticholinergic, CNS, and cardiac toxicity.", recommendation: "Avoid tricyclic use; consider an alternative not metabolized by CYP2D6, or reduce starting dose by 50% with therapeutic drug monitoring.", guideline_url: "guideline-for-tricyclic-antidepressants-and-cyp2d6-and-cyp2c19/" },
        ],
        (1, UltrarapidMetabolizer) => &[
            CpicAlert { severity: "high", rxnorm: "2670", drug: "codeine", implication: "Rapid and extensive conversion to morphine causing life-threatening respiratory depression and opioid toxicity.", recommendation: "Avoid codeine use due to potential for life-threatening toxicity; select a non-tramadol alternative analgesic.", guideline_url: "cpic-guideline-for-codeine-therapy-in-the-context-of-cytochrome-p450-2d6-cyp2d6-genotype/" },
            CpicAlert { severity: "high", rxnorm: "10689", drug: "tramadol", implication: "Rapid conversion to O-desmethyltramadol causing life-threatening respiratory depression and opioid toxicity.", recommendation: "Avoid tramadol use due to potential for life-threatening toxicity; select a non-codeine alternative analgesic.", guideline_url: "cpic-guideline-for-codeine-therapy-in-the-context-of-cytochrome-p450-2d6-cyp2d6-genotype/" },
            CpicAlert { severity: "high", rxnorm: "704", drug: "amitriptyline", implication: "Greatly increased metabolism to less active compounds causing lack of therapeutic efficacy.", recommendation: "Avoid tricyclic use due to potential lack of efficacy; consider an alternative drug not metabolized by CYP2D6.", guideline_url: "guideline-for-tricyclic-antidepressants-and-cyp2d6-and-cyp2c19/" },
            CpicAlert { severity: "moderate", rxnorm: "26225", drug: "ondansetron", implication: "Increased ondansetron clearance resulting in reduced antiemetic efficacy and higher risk of vomiting.", recommendation: "Select an alternative antiemetic not predominantly metabolized by CYP2D6 (e.g., granisetron).", guideline_url: "guideline-for-ondansetron-and-tropisetron-based-on-cyp2d6-genotype/" },
        ],
        (1, IntermediateMetabolizer) => &[
            CpicAlert { severity: "moderate", rxnorm: "2670", drug: "codeine", implication: "Reduced conversion to morphine may result in diminished analgesia.", recommendation: "Use label-recommended dose and monitor closely for inadequate analgesia; consider alternative non-tramadol analgesic if no response.", guideline_url: "cpic-guideline-for-codeine-therapy-in-the-context-of-cytochrome-p450-2d6-cyp2d6-genotype/" },
            CpicAlert { severity: "moderate", rxnorm: "10689", drug: "tramadol", implication: "Reduced conversion to active O-desmethyltramadol may result in diminished analgesia.", recommendation: "Use label-recommended dose and monitor closely for inadequate analgesia; consider alternative analgesic if no response.", guideline_url: "cpic-guideline-for-codeine-therapy-in-the-context-of-cytochrome-p450-2d6-cyp2d6-genotype/" },
            CpicAlert { severity: "moderate", rxnorm: "10324", drug: "tamoxifen", implication: "Lower endoxifen concentrations may increase risk of breast cancer recurrence.", recommendation: "Consider alternative hormonal therapy (aromatase inhibitor) or higher tamoxifen dose (40 mg/day) if aromatase inhibitor is contraindicated.", guideline_url: "cpic-guideline-for-tamoxifen-based-on-cyp2d6-genotype/" },
            CpicAlert { severity: "moderate", rxnorm: "704", drug: "amitriptyline", implication: "Reduced metabolism increases plasma concentrations and adverse-effect risk.", recommendation: "Consider a 25% reduction of recommended starting dose and utilize therapeutic drug monitoring.", guideline_url: "guideline-for-tricyclic-antidepressants-and-cyp2d6-and-cyp2c19/" },
        ],
        (2, PoorMetabolizer) => &[
            CpicAlert { severity: "high", rxnorm: "11289", drug: "warfarin", implication: "Markedly decreased S-warfarin clearance with high risk of supratherapeutic INR and major bleeding.", recommendation: "Substantially reduce initial warfarin dose using a validated pharmacogenomic algorithm (incorporating VKORC1) and monitor INR frequently.", guideline_url: "guideline-for-warfarin-and-cyp2c9-and-vkorc1/" },
            CpicAlert { severity: "high", rxnorm: "8183", drug: "phenytoin", implication: "Greatly reduced phenytoin clearance causing severe CNS toxicity (ataxia, nystagmus, encephalopathy).", recommendation: "Reduce starting maintenance dose by at least 50% and guide subsequent dosing with therapeutic drug monitoring.", guideline_url: "guideline-for-phenytoin-and-cyp2c9-and-hla-b/" },
            CpicAlert { severity: "high", rxnorm: "2121085", drug: "siponimod", implication: "Substantially increased systemic exposure and risk of bradycardia and lymphopenia.", recommendation: "Siponimod is contraindicated in CYP2C9 *3/*3; for CYP2C9 *2/*3 use reduced maintenance dose of 1 mg daily.", guideline_url: "" },
            CpicAlert { severity: "moderate", rxnorm: "140587", drug: "celecoxib", implication: "Markedly elevated systemic exposure increasing risk of GI bleeding, cardiovascular, and renal toxicity.", recommendation: "Initiate at 25-50% of lowest recommended starting dose or select an alternative NSAID not metabolized by CYP2C9.", guideline_url: "cpic-guideline-for-nsaids-based-on-cyp2c9-genotype/" },
        ],
        (2, IntermediateMetabolizer) => &[
            CpicAlert { severity: "moderate", rxnorm: "11289", drug: "warfarin", implication: "Decreased S-warfarin clearance increases risk of supratherapeutic INR and bleeding.", recommendation: "Calculate reduced initial warfarin dose using a pharmacogenomic algorithm (incorporating VKORC1) and monitor INR closely.", guideline_url: "guideline-for-warfarin-and-cyp2c9-and-vkorc1/" },
            CpicAlert { severity: "moderate", rxnorm: "8183", drug: "phenytoin", implication: "Decreased phenytoin clearance increases risk of neurotoxicity.", recommendation: "Consider at least a 25% reduction in recommended starting maintenance dose and monitor serum concentrations.", guideline_url: "guideline-for-phenytoin-and-cyp2c9-and-hla-b/" },
            CpicAlert { severity: "moderate", rxnorm: "2121085", drug: "siponimod", implication: "Increased systemic exposure in CYP2C9 *1/*3 genotypes.", recommendation: "Use reduced maintenance dose (1 mg daily) for CYP2C9 *1/*3 per FDA/CPIC guidance.", guideline_url: "" },
            CpicAlert { severity: "low", rxnorm: "140587", drug: "celecoxib", implication: "Moderately elevated celecoxib systemic exposure.", recommendation: "Initiate at lowest recommended starting dose and titrate cautiously to lowest effective dose.", guideline_url: "cpic-guideline-for-nsaids-based-on-cyp2c9-genotype/" },
        ],
        (3, HighWarfarin) => &[
            CpicAlert { severity: "high", rxnorm: "11289", drug: "warfarin", implication: "VKORC1 -1639 A/A markedly reduces vitamin K epoxide reductase expression, causing high warfarin sensitivity and elevated risk of supratherapeutic INR and hemorrhage.", recommendation: "Substantially reduce initial warfarin dose (typically 30-50% lower; calculate with IWPC/Gage algorithm incorporating CYP2C9) and monitor INR closely.", guideline_url: "guideline-for-warfarin-and-cyp2c9-and-vkorc1/" },
        ],
        (3, IntermediateWarfarin) => &[
            CpicAlert { severity: "moderate", rxnorm: "11289", drug: "warfarin", implication: "VKORC1 -1639 G/A increases sensitivity to warfarin.", recommendation: "Reduce initial warfarin dose using a pharmacogenomic dosing algorithm (incorporating CYP2C9) and monitor INR closely.", guideline_url: "guideline-for-warfarin-and-cyp2c9-and-vkorc1/" },
        ],
        (4, PoorFunction) => &[
            CpicAlert { severity: "high", rxnorm: "36567", drug: "simvastatin", implication: "Markedly increased simvastatin acid exposure with high risk of statin-associated musculoskeletal symptoms (SAMS) and rhabdomyolysis.", recommendation: "Avoid simvastatin; prescribe an alternative statin (e.g., rosuvastatin <=20 mg, pravastatin, or fluvastatin) based on cardiovascular risk.", guideline_url: "cpic-guideline-for-statins/" },
            CpicAlert { severity: "moderate", rxnorm: "83367", drug: "atorvastatin", implication: "Increased atorvastatin systemic exposure and elevated risk of myopathy.", recommendation: "Prescribe <=20 mg/day as starting dose or select an alternative statin; consider combination therapy if higher LDL reduction is required.", guideline_url: "cpic-guideline-for-statins/" },
            CpicAlert { severity: "moderate", rxnorm: "301542", drug: "rosuvastatin", implication: "Increased rosuvastatin systemic exposure and elevated risk of myopathy.", recommendation: "Prescribe <=20 mg/day as starting dose and monitor for musculoskeletal symptoms.", guideline_url: "cpic-guideline-for-statins/" },
        ],
        (4, DecreasedFunction) => &[
            CpicAlert { severity: "moderate", rxnorm: "36567", drug: "simvastatin", implication: "Increased simvastatin acid exposure and elevated myopathy risk.", recommendation: "Prescribe an alternative statin or limit simvastatin dose to <=20 mg/day and monitor for muscle symptoms.", guideline_url: "cpic-guideline-for-statins/" },
            CpicAlert { severity: "low", rxnorm: "83367", drug: "atorvastatin", implication: "Modestly increased atorvastatin systemic exposure.", recommendation: "Prescribe <=40 mg/day as starting dose and monitor for musculoskeletal symptoms.", guideline_url: "cpic-guideline-for-statins/" },
        ],
        (5, PoorMetabolizer) => &[
            CpicAlert { severity: "high", rxnorm: "4492", drug: "fluorouracil", implication: "Complete or near-complete DPD deficiency causes severe, potentially fatal hematologic, gastrointestinal, and neurologic toxicity.", recommendation: "AVOID fluorouracil (5-FU); select an alternative non-fluoropyrimidine chemotherapy regimen.", guideline_url: "guideline-for-fluoropyrimidines-and-dpyd/" },
            CpicAlert { severity: "high", rxnorm: "194000", drug: "capecitabine", implication: "Complete or near-complete DPD deficiency causes severe, potentially fatal fluoropyrimidine toxicity.", recommendation: "AVOID capecitabine; select an alternative non-fluoropyrimidine chemotherapy regimen.", guideline_url: "guideline-for-fluoropyrimidines-and-dpyd/" },
        ],
        (5, IntermediateMetabolizer) => &[
            CpicAlert { severity: "high", rxnorm: "4492", drug: "fluorouracil", implication: "Partial DPD deficiency substantially increases risk of severe or life-threatening fluoropyrimidine toxicity.", recommendation: "Reduce starting dose of fluorouracil (5-FU) by 50%, followed by titration based on clinical toxicity or therapeutic drug monitoring.", guideline_url: "guideline-for-fluoropyrimidines-and-dpyd/" },
            CpicAlert { severity: "high", rxnorm: "194000", drug: "capecitabine", implication: "Partial DPD deficiency substantially increases risk of severe or life-threatening fluoropyrimidine toxicity.", recommendation: "Reduce starting dose of capecitabine by 50%, followed by titration based on clinical toxicity or therapeutic drug monitoring.", guideline_url: "guideline-for-fluoropyrimidines-and-dpyd/" },
        ],
        (6, PoorMetabolizer) => &[
            CpicAlert { severity: "high", rxnorm: "1256", drug: "azathioprine", implication: "Severely reduced TPMT activity causes extreme accumulation of cytotoxic TGN metabolites and life-threatening myelosuppression.", recommendation: "Avoid azathioprine for non-malignant conditions; for malignancy reduce daily dose 10-fold and administer thrice weekly with strict CBC monitoring.", guideline_url: "guideline-for-thiopurines-and-tpmt/" },
            CpicAlert { severity: "high", rxnorm: "103", drug: "mercaptopurine", implication: "Severely reduced TPMT activity causes life-threatening myelosuppression.", recommendation: "Reduce daily dose 10-fold (to 10% of standard) and give thrice weekly for malignancy, or use non-thiopurine alternative for non-malignant indications.", guideline_url: "guideline-for-thiopurines-and-tpmt/" },
            CpicAlert { severity: "high", rxnorm: "10485", drug: "thioguanine", implication: "Severely reduced TPMT activity causes life-threatening myelosuppression.", recommendation: "Start with drastically reduced doses (10-fold reduction, thrice weekly) or choose an alternative non-thiopurine agent.", guideline_url: "guideline-for-thiopurines-and-tpmt/" },
        ],
        (6, IntermediateMetabolizer) => &[
            CpicAlert { severity: "moderate", rxnorm: "1256", drug: "azathioprine", implication: "Increased TGN metabolite accumulation and elevated risk of myelosuppression.", recommendation: "Start with reduced dose (30-80% of normal) and adjust based on myelosuppression and disease-specific guidelines.", guideline_url: "guideline-for-thiopurines-and-tpmt/" },
            CpicAlert { severity: "moderate", rxnorm: "103", drug: "mercaptopurine", implication: "Increased TGN metabolite accumulation and elevated risk of myelosuppression.", recommendation: "Start with reduced dose (30-80% of normal) and monitor CBC closely.", guideline_url: "guideline-for-thiopurines-and-tpmt/" },
            CpicAlert { severity: "moderate", rxnorm: "10485", drug: "thioguanine", implication: "Increased risk of myelosuppression.", recommendation: "Start with reduced dose (50-80% of normal) and monitor CBC closely.", guideline_url: "guideline-for-thiopurines-and-tpmt/" },
        ],
        (7, PoorMetabolizer) => &[
            CpicAlert { severity: "high", rxnorm: "1256", drug: "azathioprine", implication: "Deficient NUDT15 activity causes severe accumulation of active thioguanine triphosphates and life-threatening myelosuppression.", recommendation: "Avoid azathioprine for non-malignant conditions; for malignancy reduce starting dose drastically (e.g., 10 mg/m2/day) with close hematologic monitoring.", guideline_url: "guideline-for-thiopurines-and-tpmt/" },
            CpicAlert { severity: "high", rxnorm: "103", drug: "mercaptopurine", implication: "Deficient NUDT15 activity causes life-threatening myelosuppression.", recommendation: "Reduce starting dose drastically (10 mg/m2/day) for malignancy or avoid in non-malignant conditions.", guideline_url: "guideline-for-thiopurines-and-tpmt/" },
        ],
        (7, IntermediateMetabolizer) => &[
            CpicAlert { severity: "moderate", rxnorm: "1256", drug: "azathioprine", implication: "Increased risk of thiopurine-induced myelosuppression.", recommendation: "Start with reduced dose (30-80% of standard; if also TPMT Intermediate consider further reduction) and monitor CBC closely.", guideline_url: "guideline-for-thiopurines-and-tpmt/" },
            CpicAlert { severity: "moderate", rxnorm: "103", drug: "mercaptopurine", implication: "Increased risk of thiopurine-induced myelosuppression.", recommendation: "Start with reduced dose (30-80% of standard) and adjust based on hematologic tolerance.", guideline_url: "guideline-for-thiopurines-and-tpmt/" },
        ],
        (8, PoorMetabolizer) => &[
            CpicAlert { severity: "high", rxnorm: "51499", drug: "irinotecan", implication: "Markedly reduced glucuronidation of active SN-38 metabolite causing high risk of severe neutropenia and diarrhea.", recommendation: "Reduce irinotecan starting dose by at least 30% (for doses >=180 mg/m2) and monitor CBC and GI toxicity closely.", guideline_url: "" },
            CpicAlert { severity: "moderate", rxnorm: "343047", drug: "atazanavir", implication: "Very high likelihood of unconjugated hyperbilirubinemia and clinically visible jaundice leading to discontinuation.", recommendation: "Consider an alternative antiretroviral agent, particularly where jaundice would be of concern.", guideline_url: "guideline-for-atazanavir-and-ugt1a1/" },
        ],
        (8, IntermediateMetabolizer) => &[
            CpicAlert { severity: "low", rxnorm: "51499", drug: "irinotecan", implication: "Slightly reduced SN-38 clearance.", recommendation: "Standard starting dose is generally tolerated; monitor for neutropenia and diarrhea at high doses.", guideline_url: "" },
        ],
        (9, NormalMetabolizer) | (9, IntermediateMetabolizer) => &[
            CpicAlert { severity: "moderate", rxnorm: "42316", drug: "tacrolimus", implication: "CYP3A5 expresser genotype accelerates tacrolimus metabolism, lowering trough concentrations and increasing risk of subtherapeutic exposure and acute rejection.", recommendation: "Increase starting dose 1.5 to 2 times recommended starting dose (not exceeding 0.3 mg/kg/day) and guide titration with therapeutic drug monitoring.", guideline_url: "guideline-for-tacrolimus-and-cyp3a5/" },
        ],
        (10, HighRiskPositive) => &[
            CpicAlert { severity: "high", rxnorm: "190521", drug: "abacavir", implication: "High risk of severe, potentially fatal abacavir hypersensitivity reaction (HSR).", recommendation: "Abacavir is CONTRAINDICATED; permanently document contraindication and select an alternative antiretroviral agent.", guideline_url: "guideline-for-abacavir-and-hla-b/" },
        ],
        (11, HighRiskPositive) => &[
            CpicAlert { severity: "high", rxnorm: "519", drug: "allopurinol", implication: "Markedly increased risk of severe cutaneous adverse reactions (SCAR), including Stevens-Johnson syndrome (SJS), toxic epidermal necrolysis (TEN), and DRESS.", recommendation: "Allopurinol is CONTRAINDICATED; use an alternative urate-lowering therapy (e.g., febuxostat).", guideline_url: "guideline-for-allopurinol-and-hla-b/" },
        ],
        (12, HighRiskPositive) => &[
            CpicAlert { severity: "high", rxnorm: "2002", drug: "carbamazepine", implication: "High risk of life-threatening Stevens-Johnson syndrome (SJS) and toxic epidermal necrolysis (TEN).", recommendation: "Carbamazepine is CONTRAINDICATED in carbamazepine-naive patients; select a structurally unrelated alternative anticonvulsant or mood stabilizer.", guideline_url: "guideline-for-carbamazepine-and-hla-b/" },
            CpicAlert { severity: "high", rxnorm: "32624", drug: "oxcarbazepine", implication: "High risk of life-threatening Stevens-Johnson syndrome (SJS) and toxic epidermal necrolysis (TEN).", recommendation: "Oxcarbazepine is CONTRAINDICATED in oxcarbazepine-naive patients; select a structurally unrelated alternative agent.", guideline_url: "guideline-for-carbamazepine-and-hla-b/" },
        ],
        (13, Deficient) => &[
            CpicAlert { severity: "high", rxnorm: "283821", drug: "rasburicase", implication: "High risk of life-threatening acute hemolytic anemia and methemoglobinemia.", recommendation: "Rasburicase is CONTRAINDICATED; use an alternative agent (e.g., allopurinol if HLA-B*58:01 negative).", guideline_url: "cpic-guideline-for-medication-use-in-the-context-of-g6pd-genotype/" },
            CpicAlert { severity: "high", rxnorm: "8687", drug: "primaquine", implication: "High risk of severe acute hemolytic anemia at standard daily doses.", recommendation: "Avoid standard-dose primaquine; use modified weekly regimen only under close clinical supervision or select alternative antimalarial therapy.", guideline_url: "cpic-guideline-for-medication-use-in-the-context-of-g6pd-genotype/" },
        ],
        (13, VariableFunction) => &[
            CpicAlert { severity: "moderate", rxnorm: "283821", drug: "rasburicase", implication: "Unpredictable G6PD enzyme activity (e.g., heterozygous female).", recommendation: "Confirm G6PD enzyme activity by quantitative assay before administering rasburicase; avoid if enzyme activity is deficient.", guideline_url: "cpic-guideline-for-medication-use-in-the-context-of-g6pd-genotype/" },
            CpicAlert { severity: "moderate", rxnorm: "8687", drug: "primaquine", implication: "Unpredictable G6PD enzyme activity.", recommendation: "Confirm G6PD enzyme activity by quantitative assay before administering standard-dose primaquine.", guideline_url: "cpic-guideline-for-medication-use-in-the-context-of-g6pd-genotype/" },
        ],
        _ => &[],
    }
}

fn pgx_obs_categories() -> Value {
    json!([
        { "coding": [coding_json(SYS_OBS_CAT, "laboratory", "Laboratory")] },
        { "coding": [coding_json(SYS_V2_0074, "GE", "Genetics")] }
    ])
}

fn pgx_gene_component(g: &CpicGene) -> Value {
    json!([{
        "code": cc_json(SYS_LOINC, "48018-6", "Gene studied [ID]"),
        "valueCodeableConcept": cc_text_json(SYS_HGNC, g.hgnc_id, g.hgnc_symbol, g.gene)
    }])
}

fn build_pgx_vocab(repo_root: &Path) -> Result<VocabObj> {
    let tpk_path = repo_root.join("assets/merkle-inputs/domains/pgx-cpic.tpk.br");
    let mut vocab = import_tpk2_to_vocab(&tpk_path, "pgx-cpic-vocab-v1")?;

    vocab.exact_uris = s_vec(&[
        PGX_PROF_BUNDLE,
        PGX_PROF_PATIENT,
        PGX_PROF_ORG,
        PGX_PROF_REPORT,
        PGX_PROF_GENOTYPE,
        PGX_PROF_PHENOTYPE,
        PGX_PROF_IMPLICATION,
        SYS_CPIC_DIP,
        SYS_HGNC,
        SYS_TBD_CS,
        "http://hl7.org/fhir/uv/genomics-reporting/StructureDefinition/genomic-report",
        "http://hl7.org/fhir/uv/genomics-reporting/StructureDefinition/genotype",
        "http://hl7.org/fhir/uv/genomics-reporting/StructureDefinition/therapeutic-implication",
        SYS_CODEC_PROV,
    ]);
    vocab.url_prefixes = s_vec(&[
        "https://lab.smarthealth.cards/StructureDefinition/shc2-pgx-cpic-",
        "http://hl7.org/fhir/uv/genomics-reporting/StructureDefinition/",
        "http://hl7.org/fhir/uv/genomics-reporting/CodeSystem/",
        "https://lab.smarthealth.cards/CodeSystem/",
    ]);
    vocab.systems.push(VocabSystem::from_concepts(
        SYS_CODEC_PROV,
        concepts_from_pairs(&[("codec-derived", PGX_DERIVED_DISP)]),
    ));

    vocab.hot_weights.insert(
        SYS_LOINC.into(),
        u16_map(&[
            ("48018-6", 64),
            ("84413-4", 48),
            ("53040-2", 48),
            ("51963-7", 48),
            ("51969-4", 24),
            ("LA25391-6", 32),
            ("LA10317-8", 32),
            ("LA9657-3", 32),
            ("LA25390-8", 16),
            ("LA10315-2", 16),
            ("LA25393-2", 24),
            ("LA25395-7", 24),
            ("LA25394-0", 24),
            ("LA25392-4", 12),
            ("LA19542-2", 16),
            ("LA19541-4", 16),
            ("LA11884-6", 12),
        ]),
    );
    vocab.hot_weights.insert(
        SYS_TBD_CS.into(),
        u16_map(&[("therapeutic-implication", 64), ("conclusion-string", 48)]),
    );
    vocab.hot_weights.insert(
        SYS_OBS_INTERP.into(),
        u16_map(&[
            ("A", 48),
            ("AA", 48),
            ("N", 32),
            ("H", 16),
            ("NEG", 16),
            ("POS", 16),
            ("IND", 8),
        ]),
    );
    vocab
        .hot_weights
        .insert(SYS_OBS_CAT.into(), u16_map(&[("laboratory", 64)]));
    vocab
        .hot_weights
        .insert(SYS_V2_0074.into(), u16_map(&[("GE", 64)]));
    vocab
        .hot_weights
        .insert(SYS_CODEC_PROV.into(), u16_map(&[("codec-derived", 64)]));

    Ok(vocab)
}

fn build_pgx_prior(hot_ordinals: BTreeMap<String, Vec<u32>>) -> PriorObj {
    let mut enum_weights = BTreeMap::new();
    enum_weights.insert("Bundle.type".into(), u16_map(&[("collection", 64)]));
    enum_weights.insert("Observation.status".into(), u16_map(&[("final", 64)]));
    enum_weights.insert("DiagnosticReport.status".into(), u16_map(&[("final", 64)]));

    let text_dict = [
        PGX_PROF_BUNDLE,
        PGX_PROF_GENOTYPE,
        PGX_PROF_PHENOTYPE,
        PGX_PROF_IMPLICATION,
        PGX_DERIVED_DISP,
        PGX_SNAPSHOT_NOTE,
        PGX_REPORT_TEXT,
        "pgx-report",
        "geno-",
        "pheno-",
        "implication-",
        "CPIC Drug-Gene Implication: ",
        "CPIC pharmacogenes analyzed; ",
        "actionable CPIC drug-gene therapeutic implications (",
        " high, ",
        " moderate, ",
        " low).",
        "https://cpicpgx.org/guidelines/",
        "Recommendation: ",
    ]
    .join("\n")
        + "\n";

    PriorObj {
        id: "pgx-cpic-prior-v1".into(),
        enum_weights,
        text_dict_chunks: vec![text_dict],
        hot_ordinals,
        ..Default::default()
    }
}

fn build_pgx_tables() -> TableObj {
    // 1. Diplotype -> Genotype id + gene-studied component (for Genotype ResourceRule $tableLookup)
    let mut diplotype_geno = BTreeMap::new();
    // 2. Gene name -> Phenotype id (for Phenotype ResourceRule $tableLookup)
    let mut gene_pheno_id = BTreeMap::new();
    // 3. Phenotype display -> Interpretation array (for Phenotype ResourceRule $tableLookup)
    let mut pheno_interp = BTreeMap::new();
    // 4. Recommendation string -> { note, interpretation } (for Implication ResourceRule $tableLookup)
    let mut rec_meta = BTreeMap::new();

    // 5. TableRule tables
    let mut std_ccs = BTreeMap::new();
    let mut std_cc_order = Vec::new();
    let mut add_cc = |k: String, v: Value| {
        if !std_ccs.contains_key(&k) {
            std_ccs.insert(k.clone(), v);
            std_cc_order.push(k);
        }
    };

    // Standard CodeableConcepts (coding-only)
    for &(k, sys, code, disp) in &[
        ("cat_lab", SYS_OBS_CAT, "laboratory", "Laboratory"),
        ("cat_ge", SYS_V2_0074, "GE", "Genetics"),
        ("code_geno", SYS_LOINC, "84413-4", "Genotype display name"),
        (
            "code_pheno",
            SYS_LOINC,
            "53040-2",
            "Genetic variation's effect on drug metabolism",
        ),
        ("code_gene", SYS_LOINC, "48018-6", "Gene studied [ID]"),
        ("code_med", SYS_LOINC, "51963-7", "Medication assessed [ID]"),
        (
            "code_imp",
            SYS_TBD_CS,
            "therapeutic-implication",
            "Therapeutic Implication",
        ),
        (
            "code_concl",
            SYS_TBD_CS,
            "conclusion-string",
            "Conclusion Text",
        ),
        ("interp_N", SYS_OBS_INTERP, "N", "Normal"),
        ("interp_A", SYS_OBS_INTERP, "A", "Abnormal"),
        ("interp_AA", SYS_OBS_INTERP, "AA", "Critical abnormal"),
        ("interp_H", SYS_OBS_INTERP, "H", "High"),
        ("interp_NEG", SYS_OBS_INTERP, "NEG", "Negative"),
        ("interp_POS", SYS_OBS_INTERP, "POS", "Positive"),
        ("interp_IND", SYS_OBS_INTERP, "IND", "Indeterminate"),
    ] {
        add_cc(
            k.to_owned(),
            json!({ "coding": [coding_json(sys, code, disp)] }),
        );
    }
    // Report + severity interpretation CCs with text
    add_cc(
        "code_report".into(),
        cc_text_json(SYS_LOINC, "51969-4", "Genetic analysis report", PGX_REPORT_TEXT),
    );
    for &(sev, ic, idisp) in &[
        ("high", "AA", "Critical abnormal"),
        ("moderate", "A", "Abnormal"),
        ("low", "A", "Abnormal"),
    ] {
        add_cc(
            format!("sev_{sev}"),
            cc_text_json(SYS_OBS_INTERP, ic, idisp, sev),
        );
    }

    // Phenotype CCs + pheno_interp lookup
    for pheno in CpicPheno::ALL {
        let pm = pheno.meta();
        pheno_interp.insert(
            pm.display.to_owned(),
            json!([{ "coding": [coding_json(SYS_OBS_INTERP, pm.interp_code, pm.interp_display)] }]),
        );
        add_cc(
            format!("pheno_{}", pm.display),
            cc_text_json(SYS_LOINC, pm.loinc_code, pm.loinc_display, pm.display),
        );
    }

    // Component TableRule tables
    let mut comp_gene = BTreeMap::new();
    let mut comp_gene_order = Vec::new();
    let mut comp_med = BTreeMap::new();
    let mut comp_med_order = Vec::new();
    let mut comp_concl = BTreeMap::new();
    let mut comp_concl_order = Vec::new();
    let mut comp_imp = BTreeMap::new();
    let mut comp_imp_order = Vec::new();
    let mut notes_tbl = BTreeMap::new();
    let mut notes_order = Vec::new();

    for g in CPIC_GENES {
        gene_pheno_id.insert(g.gene.to_owned(), json!(format!("pheno-{}", g.slug)));
        let gc = pgx_gene_component(g);

        add_cc(
            format!("gene_{}", g.slug),
            cc_text_json(SYS_HGNC, g.hgnc_id, g.hgnc_symbol, g.gene),
        );
        comp_gene.insert(
            g.slug.to_owned(),
            json!({ "hgnc_id": g.hgnc_id, "hgnc_symbol": g.hgnc_symbol, "gene": g.gene }),
        );
        comp_gene_order.push(g.slug.to_owned());

        for &(dip, pheno) in g.diplotypes {
            let label = format!("{} {dip}", g.gene);
            diplotype_geno.insert(
                label.clone(),
                json!({
                    "geno_id": format!("geno-{}", g.slug),
                    "gene_comp": gc
                }),
            );
            add_cc(
                format!("dip_{label}"),
                cc_text_json(SYS_CPIC_DIP, &label, &label, dip),
            );

            let pm = pheno.meta();
            for (ai, rule) in cpic_alerts_for(g.index, pheno).iter().enumerate() {
                // Implication Observation.code CC
                add_cc(
                    format!("impcode_{}_{}", g.slug, rule.drug),
                    cc_text_json(
                        SYS_TBD_CS,
                        "therapeutic-implication",
                        "Therapeutic Implication",
                        &format!("CPIC Drug-Gene Implication: {} / {}", rule.drug, g.gene),
                    ),
                );
                // Medication assessed CC & component[1]
                add_cc(
                    format!("drug_{}", rule.drug),
                    cc_text_json(SYS_RXNORM, rule.rxnorm, rule.drug, rule.drug),
                );
                if !comp_med.contains_key(rule.drug) {
                    comp_med.insert(
                        rule.drug.to_owned(),
                        json!({ "rxnorm": rule.rxnorm, "drug": rule.drug }),
                    );
                    comp_med_order.push(rule.drug.to_owned());
                }
                // Conclusion string component[2] & rec_meta lookup
                let (sev_c, sev_d) = if rule.severity == "high" {
                    ("AA", "Critical abnormal")
                } else {
                    ("A", "Abnormal")
                };
                let note0 = format!("Recommendation: {}{PGX_SNAPSHOT_NOTE}", rule.recommendation);
                let mut note_arr = vec![json!({ "text": note0 })];
                if !notes_tbl.contains_key(&note0) {
                    notes_tbl.insert(note0.clone(), json!({ "text": note0 }));
                    notes_order.push(note0);
                }
                if !rule.guideline_url.is_empty() {
                    let note1 = format!("CPIC Guideline: https://cpicpgx.org/guidelines/{}", rule.guideline_url);
                    note_arr.push(json!({ "text": note1 }));
                    if !notes_tbl.contains_key(&note1) {
                        notes_tbl.insert(note1.clone(), json!({ "text": note1 }));
                        notes_order.push(note1);
                    }
                }
                rec_meta.entry(rule.recommendation.to_owned()).or_insert_with(|| {
                    json!({
                        "note": note_arr,
                        "interpretation": [cc_text_json(SYS_OBS_INTERP, sev_c, sev_d, rule.severity)]
                    })
                });
                if !comp_concl.contains_key(rule.recommendation) {
                    comp_concl.insert(
                        rule.recommendation.to_owned(),
                        json!({ "rec": rule.recommendation }),
                    );
                    comp_concl_order.push(rule.recommendation.to_owned());
                }
                // Therapeutic-implication component[0]
                let imp_key = format!("{}_{}_{}", g.slug, dip, ai);
                let imp_text = format!("{} {dip} ({}): {}", g.gene, pm.display, rule.implication);
                if !comp_imp.contains_key(&imp_key) {
                    comp_imp.insert(
                        imp_key.clone(),
                        json!({
                            "loinc_code": pm.loinc_code,
                            "loinc_display": pm.loinc_display,
                            "text": imp_text
                        }),
                    );
                    comp_imp_order.push(imp_key);
                }
            }
        }
    }

    let mut std_codings = BTreeMap::new();
    std_codings.insert(
        "codec_derived".into(),
        json!({ "system": SYS_CODEC_PROV, "code": "codec-derived", "display": PGX_DERIVED_DISP }),
    );

    let mut tables = BTreeMap::new();
    tables.insert("pgx_diplotype_geno".into(), diplotype_geno);
    tables.insert("pgx_gene_pheno_id".into(), gene_pheno_id);
    tables.insert("pgx_pheno_interp".into(), pheno_interp);
    tables.insert("pgx_rec_meta".into(), rec_meta);
    tables.insert("pgx_std_ccs".into(), std_ccs);
    tables.insert("pgx_comp_gene".into(), comp_gene);
    tables.insert("pgx_comp_med".into(), comp_med);
    tables.insert("pgx_comp_concl".into(), comp_concl);
    tables.insert("pgx_comp_imp".into(), comp_imp);
    tables.insert("pgx_notes".into(), notes_tbl);
    tables.insert("pgx_std_codings".into(), std_codings);

    TableObj {
        id: "pgx-cpic-tables-v1".into(),
        tables,
        table_rules: vec![
            TableRule {
                id: "pgx_std_cc_rule".into(),
                target_type: "CodeableConcept".into(),
                table: "pgx_std_ccs".into(),
                key_order: std_cc_order,
                template: json!("{{row}}"),
            },
            TableRule {
                id: "pgx_comp_gene_rule".into(),
                target_type: "Observation.component".into(),
                table: "pgx_comp_gene".into(),
                key_order: comp_gene_order,
                template: json!({
                    "code": cc_json(SYS_LOINC, "48018-6", "Gene studied [ID]"),
                    "valueCodeableConcept": {
                        "coding": [{ "system": SYS_HGNC, "code": "{{hgnc_id}}", "display": "{{hgnc_symbol}}" }],
                        "text": "{{gene}}"
                    }
                }),
            },
            TableRule {
                id: "pgx_comp_med_rule".into(),
                target_type: "Observation.component".into(),
                table: "pgx_comp_med".into(),
                key_order: comp_med_order,
                template: json!({
                    "code": cc_json(SYS_LOINC, "51963-7", "Medication assessed [ID]"),
                    "valueCodeableConcept": {
                        "coding": [{ "system": SYS_RXNORM, "code": "{{rxnorm}}", "display": "{{drug}}" }],
                        "text": "{{drug}}"
                    }
                }),
            },
            TableRule {
                id: "pgx_comp_concl_rule".into(),
                target_type: "Observation.component".into(),
                table: "pgx_comp_concl".into(),
                key_order: comp_concl_order,
                template: json!({
                    "code": cc_json(SYS_TBD_CS, "conclusion-string", "Conclusion Text"),
                    "valueString": "{{rec}}"
                }),
            },
            TableRule {
                id: "pgx_comp_imp_rule".into(),
                target_type: "Observation.component".into(),
                table: "pgx_comp_imp".into(),
                key_order: comp_imp_order,
                template: json!({
                    "code": cc_json(SYS_TBD_CS, "therapeutic-implication", "Therapeutic Implication"),
                    "valueCodeableConcept": {
                        "coding": [{ "system": SYS_LOINC, "code": "{{loinc_code}}", "display": "{{loinc_display}}" }],
                        "text": "{{text}}"
                    }
                }),
            },
            TableRule {
                id: "pgx_note_rule".into(),
                target_type: "Annotation".into(),
                table: "pgx_notes".into(),
                key_order: notes_order,
                template: json!({ "text": "{{text}}" }),
            },
            TableRule {
                id: "pgx_derived_coding_rule".into(),
                target_type: "Coding".into(),
                table: "pgx_std_codings".into(),
                key_order: vec!["codec_derived".into()],
                template: json!({ "system": "{{system}}", "code": "{{code}}", "display": "{{display}}" }),
            },
        ],
    }
}

fn build_pgx_view() -> ViewObj {
    let mut roles = BTreeMap::new();
    roles.insert(
        "patient".into(),
        RoleDef {
            resource_type: "Patient".into(),
        },
    );
    roles.insert(
        "org".into(),
        RoleDef {
            resource_type: "Organization".into(),
        },
    );
    roles.insert(
        "report".into(),
        RoleDef {
            resource_type: "DiagnosticReport".into(),
        },
    );

    let obs_cats = pgx_obs_categories();
    let derived_tag = coding_json(SYS_CODEC_PROV, "codec-derived", PGX_DERIVED_DISP);
    let report_eff = json!({ "$copyFromRole": { "role": "report", "path": "effectiveDateTime" } });
    let lab_perf = json!([{ "$ref": "org" }]);

    let mut closed_bdef = BTreeMap::new();
    closed_bdef.insert("type".into(), json!("collection"));
    closed_bdef.insert("metaProfile".into(), json!(PGX_PROF_BUNDLE));

    let mut open_bdef = BTreeMap::new();
    open_bdef.insert("type".into(), json!("collection"));

    // Strictly post-strip selector-invariant ResourceRules:
    // - Genotype:    `derivedFrom.$exists = false` (neither `derivedFrom` nor `valueCodeableConcept` stripped)
    // - Phenotype:   `derivedFrom.$exists = true` & `valueCodeableConcept.$exists = true` (neither stripped)
    // - Implication: `derivedFrom.$exists = true` & `valueCodeableConcept.$exists = false` (`component` not stripped)
    let closed_rules = vec![
        ResourceRule {
            selector: Selector {
                resource_type: Some("Patient".into()),
                ..Default::default()
            },
            default_meta_profile: Some(PGX_PROF_PATIENT.into()),
            default_id_pattern: Some("{{entry_idx}}".into()),
            ..Default::default()
        },
        ResourceRule {
            selector: Selector {
                resource_type: Some("Organization".into()),
                ..Default::default()
            },
            default_meta_profile: Some(PGX_PROF_ORG.into()),
            default_id_pattern: Some("{{entry_idx}}".into()),
            ..Default::default()
        },
        ResourceRule {
            selector: Selector {
                resource_type: Some("DiagnosticReport".into()),
                ..Default::default()
            },
            default_meta_profile: Some(PGX_PROF_REPORT.into()),
            defaults: BTreeMap::from([
                ("id".into(), json!("pgx-report")),
                ("status".into(), json!("final")),
                (
                    "category".into(),
                    cat_json(SYS_V2_0074, "GE", "Genetics"),
                ),
                (
                    "code".into(),
                    cc_text_json(SYS_LOINC, "51969-4", "Genetic analysis report", PGX_REPORT_TEXT),
                ),
                ("subject".into(), json!({ "$ref": "patient" })),
                ("performer".into(), lab_perf.clone()),
                ("result".into(), json!({ "$allEntriesOfType": "Observation" })),
            ]),
            ..Default::default()
        },
        // 1. Genotype Observation
        ResourceRule {
            selector: Selector {
                resource_type: Some("Observation".into()),
                when: when_eq(&[("derivedFrom", json!({ "$exists": false }))]),
                ..Default::default()
            },
            default_meta_profile: Some(PGX_PROF_GENOTYPE.into()),
            defaults: BTreeMap::from([
                (
                    "id".into(),
                    json!({ "$tableLookup": { "table": "pgx_diplotype_geno", "keyPath": "valueCodeableConcept.coding.code", "field": "geno_id" } }),
                ),
                ("status".into(), json!("final")),
                ("category".into(), obs_cats.clone()),
                (
                    "code".into(),
                    cc_json(SYS_LOINC, "84413-4", "Genotype display name"),
                ),
                ("subject".into(), json!({ "$ref": "patient" })),
                ("effectiveDateTime".into(), report_eff.clone()),
                ("performer".into(), lab_perf.clone()),
                (
                    "component".into(),
                    json!({ "$tableLookup": { "table": "pgx_diplotype_geno", "keyPath": "valueCodeableConcept.coding.code", "field": "gene_comp" } }),
                ),
            ]),
            ..Default::default()
        },
        // 2. Derived Phenotype Observation
        ResourceRule {
            selector: Selector {
                resource_type: Some("Observation".into()),
                when: when_eq(&[
                    ("derivedFrom", json!({ "$exists": true })),
                    ("valueCodeableConcept", json!({ "$exists": true })),
                ]),
                ..Default::default()
            },
            default_meta_profile: Some(PGX_PROF_PHENOTYPE.into()),
            slice_defaults: BTreeMap::from([("meta".into(), json!({ "tag": [derived_tag.clone()] }))]),
            defaults: BTreeMap::from([
                (
                    "id".into(),
                    json!({ "$tableLookup": { "table": "pgx_gene_pheno_id", "keyPath": "component[@code=48018-6].valueCodeableConcept.text" } }),
                ),
                ("status".into(), json!("final")),
                ("category".into(), obs_cats.clone()),
                (
                    "code".into(),
                    cc_json(
                        SYS_LOINC,
                        "53040-2",
                        "Genetic variation's effect on drug metabolism",
                    ),
                ),
                ("subject".into(), json!({ "$ref": "patient" })),
                ("effectiveDateTime".into(), report_eff.clone()),
                ("performer".into(), lab_perf.clone()),
                (
                    "interpretation".into(),
                    json!({ "$tableLookup": { "table": "pgx_pheno_interp", "keyPath": "valueCodeableConcept.text" } }),
                ),
            ]),
            ..Default::default()
        },
        // 3. Derived Therapeutic Implication Observation
        ResourceRule {
            selector: Selector {
                resource_type: Some("Observation".into()),
                when: when_eq(&[
                    ("derivedFrom", json!({ "$exists": true })),
                    ("valueCodeableConcept", json!({ "$exists": false })),
                ]),
                ..Default::default()
            },
            default_meta_profile: Some(PGX_PROF_IMPLICATION.into()),
            slice_defaults: BTreeMap::from([("meta".into(), json!({ "tag": [derived_tag] }))]),
            defaults: BTreeMap::from([
                ("status".into(), json!("final")),
                ("category".into(), obs_cats.clone()),
                ("subject".into(), json!({ "$ref": "patient" })),
                ("effectiveDateTime".into(), report_eff.clone()),
                ("performer".into(), lab_perf.clone()),
                (
                    "note".into(),
                    json!({ "$tableLookup": { "table": "pgx_rec_meta", "keyPath": "component[@code=conclusion-string].valueString", "field": "note" } }),
                ),
                (
                    "interpretation".into(),
                    json!({ "$tableLookup": { "table": "pgx_rec_meta", "keyPath": "component[@code=conclusion-string].valueString", "field": "interpretation" } }),
                ),
            ]),
            ..Default::default()
        },
    ];

    let open_rules = vec![
        rt_rule(
            "DiagnosticReport",
            BTreeMap::new(),
            None,
            vec![
                ("status", json!("final")),
                ("category", cat_json(SYS_V2_0074, "GE", "Genetics")),
                ("subject", json!({ "$ref": "patient" })),
            ],
        ),
        rt_rule(
            "Observation",
            BTreeMap::new(),
            None,
            vec![
                ("status", json!("final")),
                ("category", obs_cats),
                ("subject", json!({ "$ref": "patient" })),
                ("effectiveDateTime", report_eff),
            ],
        ),
    ];

    ViewObj {
        id: "pgx-cpic-view-v1".into(),
        profiles: vec![
            ViewProfile {
                id: "pgx-cpic-closed-v1".into(),
                match_rule: MatchRule {
                    bundle_profile: Some(PGX_PROF_BUNDLE.into()),
                    ..Default::default()
                },
                roles: roles.clone(),
                bundle_defaults: closed_bdef,
                resource_rules: closed_rules,
                ..Default::default()
            },
            ViewProfile {
                id: "pgx-cpic-open-v1".into(),
                match_rule: MatchRule {
                    always: true,
                    ..Default::default()
                },
                roles,
                bundle_defaults: open_bdef,
                resource_rules: open_rules,
                ..Default::default()
            },
        ],
    }
}

fn register_pgx_cpic(
    store: &mut MerkleStore,
    repo_root: &Path,
    shared: &SharedAssets,
    manifests: &mut BTreeMap<String, Sha256Hash>,
    overlay_objects: &mut BTreeMap<String, Vec<(&'static str, Sha256Hash)>>,
) -> Result<()> {
    let cs_slugs = &["loinc", "rxnorm", "snomed-ct-int"];
    let vocab_obj = build_pgx_vocab(repo_root)?;
    let vocab_h = store.put_vocab(&vocab_obj)?;

    let mut rxnorm_codes: Vec<&str> = Vec::new();
    for g in CPIC_GENES {
        for &(_, pheno) in g.diplotypes {
            for r in cpic_alerts_for(g.index, pheno) {
                if !rxnorm_codes.contains(&r.rxnorm) {
                    rxnorm_codes.push(r.rxnorm);
                }
            }
        }
    }
    let hgnc_codes: Vec<&str> = CPIC_GENES.iter().map(|g| g.hgnc_id).collect();
    let hot_ords = shared.compile_hot_ordinals(
        cs_slugs,
        std::slice::from_ref(&vocab_obj),
        &[
            (
                SYS_LOINC,
                &[
                    "51969-4", "84413-4", "53040-2", "48018-6", "51963-7",
                    "LA25391-6", "LA10317-8", "LA9657-3", "LA25390-8", "LA10315-2",
                    "LA25393-2", "LA25395-7", "LA25394-0", "LA25392-4", "LA19542-2",
                    "LA19541-4", "LA11884-6",
                ],
            ),
            (SYS_RXNORM, &rxnorm_codes),
            (SYS_HGNC, &hgnc_codes),
            (SYS_TBD_CS, &["therapeutic-implication", "conclusion-string"]),
            (SYS_OBS_CAT, &["laboratory"]),
            (SYS_V2_0074, &["GE"]),
            (SYS_OBS_INTERP, &["N", "A", "AA", "H", "NEG", "POS", "IND"]),
            (SYS_CODEC_PROV, &["codec-derived"]),
        ],
    )?;

    let prior_h = store.put_prior(&crate::pack_builder::finish_prior(build_pgx_prior(hot_ords)))?;
    let table_h = store.put_table(&build_pgx_tables())?;
    let view_h = store.put_view(&build_pgx_view())?;
    let manifest_h = shared.put_domain_manifest(
        store,
        "pgx-cpic-v1",
        cs_slugs,
        &[vocab_h],
        &[prior_h],
        &[table_h],
        &[view_h],
    )?;

    manifests.insert("pgx-cpic".into(), manifest_h);
    overlay_objects.insert(
        "pgx-cpic".into(),
        vec![
            ("vocab:pgx-tpk", vocab_h),
            ("prior+hot_ords", prior_h),
            ("table:cpic-14", table_h),
            ("view", view_h),
            ("manifest", manifest_h),
        ],
    );
    Ok(())
}

// ===========================================================================
// 4. Domain: `bp-smbp` (`bp-smbp-v1`)
// ===========================================================================

const BP_PROF_BUNDLE: &str =
    "https://lab.smarthealth.cards/StructureDefinition/shc2-bp-smbp-bundle";
const BP_PROF_PATIENT: &str =
    "https://lab.smarthealth.cards/StructureDefinition/shc2-bp-smbp-patient";
const BP_PROF_DEVICE: &str =
    "https://lab.smarthealth.cards/StructureDefinition/shc2-bp-smbp-device";
const BP_PROF_GOAL: &str =
    "https://lab.smarthealth.cards/StructureDefinition/shc2-bp-smbp-goal";
const BP_PROF_AVERAGE: &str =
    "https://lab.smarthealth.cards/StructureDefinition/shc2-bp-smbp-average";
const BP_PROF_CATEGORY: &str =
    "https://lab.smarthealth.cards/StructureDefinition/shc2-bp-smbp-category";
const BP_PROF_READING: &str =
    "https://lab.smarthealth.cards/StructureDefinition/shc2-bp-smbp-reading";
const BP_CARDX_NUM_MEAS_EXT: &str =
    "http://hl7.org/fhir/uv/cardx-htn-mng/StructureDefinition/NumberOfMeasurementsExt";
const BP_DERIVED_DISP: &str =
    "Computed deterministically by WASM codec from raw home BP readings";

const BP_LOINC_CONCEPTS: &[(&str, &str)] = &[
    ("85354-9", "Blood pressure panel with all children optional"),
    ("55284-4", "Blood pressure systolic and diastolic"),
    ("96607-7", "Blood pressure panel mean systolic and mean diastolic"),
    ("8480-6", "Systolic blood pressure"),
    ("96608-5", "Systolic blood pressure mean"),
    ("8462-4", "Diastolic blood pressure"),
    ("96609-3", "Diastolic blood pressure mean"),
    ("8478-0", "Mean blood pressure"),
    ("8867-4", "Heart rate"),
    ("8361-8", "Bdy position with respect to gravity"),
    ("8358-4", "Blood pressure device Cuff size"),
    ("8357-6", "Blood pressure method"),
    ("41904-4", "Blood pressure measurement site"),
    ("8459-0", "Systolic blood pressure--sitting"),
    ("8453-3", "Diastolic blood pressure--sitting"),
    ("8460-8", "Systolic blood pressure--standing"),
    ("8454-1", "Diastolic blood pressure--standing"),
    ("8461-6", "Systolic blood pressure--supine"),
    ("8455-8", "Diastolic blood pressure--supine"),
];

const BP_UCUM_CONCEPTS: &[(&str, &str)] = &[
    ("mm[Hg]", "mmHg"),
    ("/min", "/min"),
    ("{beats}/min", "beats/min"),
    ("cm", "cm"),
    ("kg", "kg"),
    ("%", "%"),
];

const BP_SNOMED_CONCEPTS: &[(&str, &str)] = &[
    ("368208006", "Left upper arm structure"),
    ("368209003", "Right upper arm structure"),
    ("33586001", "Sitting position"),
    ("10904000", "Orthostatic body position"),
    ("40199007", "Supine body position"),
    ("102536004", "Left lateral decubitus position"),
    ("5951000", "Left wrist region"),
    ("706689003", "Thigh blood pressure cuff"),
    ("37931006", "Auscultation"),
    ("258083009", "Visual estimation"),
    ("75367002", "Blood pressure"),
    ("38341003", "Hypertensive disorder, systemic arterial"),
    ("48146000", "Diastolic hypertension"),
    ("56218007", "Systolic hypertension"),
    ("398254007", "Pre-eclampsia"),
];

const BP_LOCAL_CONCEPTS: &[(&str, &str)] = &[
    ("acc-aha-2017-bp-category", "ACC/AHA 2017 Blood Pressure Category"),
    ("normal", "Normal"),
    ("elevated", "Elevated"),
    ("stage-1-hypertension", "Stage 1 Hypertension"),
    ("stage-2-hypertension", "Stage 2 Hypertension"),
    ("hypertensive-crisis", "Hypertensive Crisis"),
    ("cuff-pediatric", "Pediatric"),
    ("cuff-small", "Small adult"),
    ("cuff-standard", "Standard adult"),
    ("cuff-large", "Large adult"),
    ("cuff-xl", "Extra-large adult"),
    ("irregular-pulse", "Irregular pulse detected"),
];

fn build_bp_vocab() -> VocabObj {
    let mut hot_weights = BTreeMap::new();
    hot_weights.insert(
        SYS_LOINC.into(),
        u16_map(&[
            ("85354-9", 96),
            ("8480-6", 96),
            ("8462-4", 96),
            ("8867-4", 64),
            ("8361-8", 48),
            ("8358-4", 48),
            ("96607-7", 32),
            ("96608-5", 24),
            ("96609-3", 24),
            ("55284-4", 16),
        ]),
    );
    hot_weights.insert(
        SYS_UCUM.into(),
        u16_map(&[("mm[Hg]", 128), ("/min", 64), ("{beats}/min", 16)]),
    );
    hot_weights.insert(
        SYS_SNOMED.into(),
        u16_map(&[
            ("368208006", 64),
            ("368209003", 32),
            ("33586001", 64),
            ("10904000", 24),
            ("40199007", 24),
        ]),
    );
    hot_weights.insert(
        SYS_BP_SMBP.into(),
        u16_map(&[
            ("cuff-standard", 48),
            ("cuff-large", 32),
            ("cuff-small", 16),
            ("irregular-pulse", 16),
            ("acc-aha-2017-bp-category", 16),
            ("normal", 16),
            ("elevated", 16),
            ("stage-1-hypertension", 16),
            ("stage-2-hypertension", 16),
            ("hypertensive-crisis", 8),
        ]),
    );
    hot_weights.insert(
        SYS_OBS_CAT.into(),
        u16_map(&[("vital-signs", 96), ("exam", 8), ("survey", 8)]),
    );
    hot_weights.insert(
        SYS_OBS_INTERP.into(),
        u16_map(&[("N", 24), ("A", 24), ("H", 32), ("HH", 16)]),
    );
    hot_weights.insert(SYS_MDC.into(), u16_map(&[("528391", 32)]));
    hot_weights.insert(SYS_CODEC_PROV.into(), u16_map(&[("codec-derived", 48)]));

    VocabObj {
        id: "bp-smbp-vocab-v1".into(),
        exact_uris: s_vec(&[
            BP_PROF_BUNDLE,
            BP_PROF_PATIENT,
            BP_PROF_DEVICE,
            BP_PROF_GOAL,
            BP_PROF_AVERAGE,
            BP_PROF_CATEGORY,
            BP_PROF_READING,
            SYS_BP_SMBP,
            SYS_CODEC_PROV,
            BP_CARDX_NUM_MEAS_EXT,
            SYS_MDC,
            SYS_OBS_CAT,
            SYS_OBS_INTERP,
            SYS_ADMIN_GENDER,
        ]),
        url_prefixes: s_vec(&[
            "https://lab.smarthealth.cards/StructureDefinition/shc2-bp-smbp-",
            "http://hl7.org/fhir/uv/cardx-htn-mng/StructureDefinition/",
            "https://lab.smarthealth.cards/CodeSystem/",
        ]),
        systems: vec![
            VocabSystem::from_concepts(SYS_LOINC, concepts_from_pairs(BP_LOINC_CONCEPTS)),
            VocabSystem::from_concepts(SYS_UCUM, concepts_from_pairs(BP_UCUM_CONCEPTS)),
            VocabSystem::from_concepts(SYS_SNOMED, concepts_from_pairs(BP_SNOMED_CONCEPTS)),
            VocabSystem::from_concepts(
                SYS_OBS_CAT,
                concepts_from_pairs(&[
                    ("vital-signs", "Vital Signs"),
                    ("exam", "Exam"),
                    ("survey", "Survey"),
                ]),
            ),
            VocabSystem::from_concepts(
                SYS_OBS_INTERP,
                concepts_from_pairs(&[
                    ("N", "Normal"),
                    ("A", "Abnormal"),
                    ("H", "High"),
                    ("HH", "Critical high"),
                    ("L", "Low"),
                    ("LL", "Critical low"),
                ]),
            ),
            VocabSystem::from_concepts(SYS_BP_SMBP, concepts_from_pairs(BP_LOCAL_CONCEPTS)),
            VocabSystem::from_concepts(
                SYS_CODEC_PROV,
                concepts_from_pairs(&[("codec-derived", BP_DERIVED_DISP)]),
            ),
            VocabSystem::from_concepts(
                SYS_MDC,
                concepts_from_pairs(&[("528391", "MDC_DEV_SPEC_PROFILE_BP")]),
            ),
            VocabSystem::from_concepts(
                SYS_ADMIN_GENDER,
                concepts_from_pairs(&[
                    ("male", "Male"),
                    ("female", "Female"),
                    ("other", "Other"),
                    ("unknown", "Unknown"),
                ]),
            ),
        ],
        hot_weights,
        hot_lists: BTreeMap::new(),
    }
}

fn build_bp_prior(hot_ordinals: BTreeMap<String, Vec<u32>>) -> PriorObj {
    let mut enum_weights = BTreeMap::new();
    enum_weights.insert("Bundle.type".into(), u16_map(&[("collection", 64)]));
    enum_weights.insert("Observation.status".into(), u16_map(&[("final", 64)]));
    enum_weights.insert("Goal.lifecycleStatus".into(), u16_map(&[("active", 64)]));
    enum_weights.insert(
        "Device.deviceName.type".into(),
        u16_map(&[("user-friendly-name", 64)]),
    );
    enum_weights.insert("Quantity.comparator".into(), u16_map(&[("<", 64)]));

    let mut numeric_hints = BTreeMap::new();
    numeric_hints.insert(
        "Quantity.value".into(),
        NumericHint {
            lo: 30,
            hi: 300,
            grid: 1,
        },
    );

    let text_dict = [
        BP_PROF_BUNDLE,
        BP_PROF_READING,
        BP_CARDX_NUM_MEAS_EXT,
        BP_DERIVED_DISP,
        "bp-target",
        "bp-average-overall",
        "bp-average-7d",
        "bp-average-am",
        "bp-average-pm",
        "bp-category",
        "bp-0",
        "bp-1",
        "bp-10",
        "Target home blood pressure",
        "Blood pressure monitor",
        "ACC/AHA 2017 Blood Pressure Category",
        "mmHg",
        "mm[Hg]",
        "/min",
        "readings",
        "days",
    ]
    .join("\n")
        + "\n";

    let series_predictors = vec![
        SeriesPredictorSpec {
            name: "dia_from_sys_2_3".into(),
            terms: vec![("http://loinc.org|8480-6".into(), 2)],
            divisor: 3,
            rounding: "round".into(),
        },
        SeriesPredictorSpec {
            name: "dia_from_sys_5_8".into(),
            terms: vec![("http://loinc.org|8480-6".into(), 5)],
            divisor: 8,
            rounding: "round".into(),
        },
        SeriesPredictorSpec {
            name: "dia_from_sys_3_5".into(),
            terms: vec![("http://loinc.org|8480-6".into(), 3)],
            divisor: 5,
            rounding: "round".into(),
        },
        SeriesPredictorSpec {
            name: "dia_from_sys_7_10".into(),
            terms: vec![("http://loinc.org|8480-6".into(), 7)],
            divisor: 10,
            rounding: "round".into(),
        },
    ];

    PriorObj {
        id: "bp-smbp-prior-v1".into(),
        enum_weights,
        numeric_hints,
        series_predictors,
        // Enable calendar-grid timestamp coder for daily AM/PM home BP logs (`:00` seconds + sticky TZ)
        calendar_grid: Some(CalendarGridPrior {
            enabled: true,
            max_span_days: 3650,
            ..Default::default()
        }),
        text_dict_chunks: vec![text_dict],
        hot_ordinals,
        ..Default::default()
    }
}

fn build_bp_tables() -> TableObj {
    let mut std_ccs = BTreeMap::new();
    let mut std_cc_order = Vec::new();
    let mut add_cc = |k: String, v: Value| {
        if !std_ccs.contains_key(&k) {
            std_ccs.insert(k.clone(), v);
            std_cc_order.push(k);
        }
    };

    add_cc(
        "cat_vitals".into(),
        json!({ "coding": [coding_json(SYS_OBS_CAT, "vital-signs", "Vital Signs")] }),
    );
    for &(code, disp) in BP_LOINC_CONCEPTS {
        add_cc(
            format!("loinc_{code}"),
            json!({ "coding": [coding_json(SYS_LOINC, code, disp)] }),
        );
    }
    for &(code, disp) in BP_SNOMED_CONCEPTS {
        add_cc(
            format!("sct_{code}"),
            json!({ "coding": [coding_json(SYS_SNOMED, code, disp)] }),
        );
    }
    for &(code, disp) in BP_LOCAL_CONCEPTS {
        add_cc(
            format!("bp_{code}"),
            json!({ "coding": [coding_json(SYS_BP_SMBP, code, disp)] }),
        );
    }
    // Dual-coding systolic & diastolic mean components from CardX AverageSMBP
    add_cc(
        "mean_sys_dual".into(),
        json!({
            "coding": [
                coding_json(SYS_LOINC, "8480-6", "Systolic blood pressure"),
                coding_json(SYS_LOINC, "96608-5", "Systolic blood pressure mean")
            ]
        }),
    );
    add_cc(
        "mean_dia_dual".into(),
        json!({
            "coding": [
                coding_json(SYS_LOINC, "8462-4", "Diastolic blood pressure"),
                coding_json(SYS_LOINC, "96609-3", "Diastolic blood pressure mean")
            ]
        }),
    );
    // Device.type CC
    add_cc(
        "dev_bp_mon".into(),
        cc_text_json(
            SYS_MDC,
            "528391",
            "MDC_DEV_SPEC_PROFILE_BP",
            "Blood pressure monitor",
        ),
    );
    // ACC/AHA 2017 interpretation CCs (both coding-only and with category text)
    for &(ic, idisp, cat_text) in &[
        ("N", "Normal", "Normal"),
        ("A", "Abnormal", "Elevated"),
        ("H", "High", "Stage 1 Hypertension"),
        ("H", "High", "Stage 2 Hypertension"),
        ("HH", "Critical high", "Hypertensive Crisis"),
    ] {
        add_cc(
            format!("interp_{ic}"),
            json!({ "coding": [coding_json(SYS_OBS_INTERP, ic, idisp)] }),
        );
        add_cc(
            format!("interp_{ic}_{cat_text}"),
            cc_text_json(SYS_OBS_INTERP, ic, idisp, cat_text),
        );
    }

    let mut std_codings = BTreeMap::new();
    std_codings.insert(
        "codec_derived".into(),
        json!({ "system": SYS_CODEC_PROV, "code": "codec-derived", "display": BP_DERIVED_DISP }),
    );

    let mut tables = BTreeMap::new();
    tables.insert("bp_std_ccs".into(), std_ccs);
    tables.insert("bp_std_codings".into(), std_codings);

    TableObj {
        id: "bp-smbp-tables-v1".into(),
        tables,
        table_rules: vec![
            TableRule {
                id: "bp_std_cc_rule".into(),
                target_type: "CodeableConcept".into(),
                table: "bp_std_ccs".into(),
                key_order: std_cc_order,
                template: json!("{{row}}"),
            },
            TableRule {
                id: "bp_derived_coding_rule".into(),
                target_type: "Coding".into(),
                table: "bp_std_codings".into(),
                key_order: vec!["codec_derived".into()],
                template: json!({ "system": "{{system}}", "code": "{{code}}", "display": "{{display}}" }),
            },
        ],
    }
}

fn build_bp_view() -> ViewObj {
    let mut roles = BTreeMap::new();
    roles.insert(
        "patient".into(),
        RoleDef {
            resource_type: "Patient".into(),
        },
    );
    roles.insert(
        "device".into(),
        RoleDef {
            resource_type: "Device".into(),
        },
    );

    let vitals_cat = cat_json(SYS_OBS_CAT, "vital-signs", "Vital Signs");
    let reading_code = cc_json(
        SYS_LOINC,
        "85354-9",
        "Blood pressure panel with all children optional",
    );
    let avg_code = cc_json(
        SYS_LOINC,
        "96607-7",
        "Blood pressure panel mean systolic and mean diastolic",
    );
    let cat_code = cc_json(
        SYS_BP_SMBP,
        "acc-aha-2017-bp-category",
        "ACC/AHA 2017 Blood Pressure Category",
    );
    let derived_tag = coding_json(SYS_CODEC_PROV, "codec-derived", BP_DERIVED_DISP);
    let pat_perf = json!([{ "$ref": "patient" }]);

    let mut closed_bdef = BTreeMap::new();
    closed_bdef.insert("type".into(), json!("collection"));
    closed_bdef.insert("metaProfile".into(), json!(BP_PROF_BUNDLE));

    let mut open_bdef = BTreeMap::new();
    open_bdef.insert("type".into(), json!("collection"));

    // Strictly post-strip selector-invariant ResourceRules:
    // - Category Obs: `derivedFrom.$exists = true` (never stripped)
    // - Average Obs:  `effectivePeriod.$exists = true` (never stripped)
    // - Reading Obs:  `effectiveDateTime.$exists = true` (never stripped; strips `issued == effectiveDateTime`!)
    let closed_rules = vec![
        ResourceRule {
            selector: Selector {
                resource_type: Some("Patient".into()),
                ..Default::default()
            },
            default_meta_profile: Some(BP_PROF_PATIENT.into()),
            default_id_pattern: Some("{{entry_idx}}".into()),
            ..Default::default()
        },
        ResourceRule {
            selector: Selector {
                resource_type: Some("Device".into()),
                ..Default::default()
            },
            default_meta_profile: Some(BP_PROF_DEVICE.into()),
            default_id_pattern: Some("{{entry_idx}}".into()),
            defaults: BTreeMap::from([(
                "type".into(),
                cc_text_json(
                    SYS_MDC,
                    "528391",
                    "MDC_DEV_SPEC_PROFILE_BP",
                    "Blood pressure monitor",
                ),
            )]),
            ..Default::default()
        },
        ResourceRule {
            selector: Selector {
                resource_type: Some("Goal".into()),
                ..Default::default()
            },
            default_meta_profile: Some(BP_PROF_GOAL.into()),
            defaults: BTreeMap::from([
                ("id".into(), json!("bp-target")),
                ("lifecycleStatus".into(), json!("active")),
                (
                    "description".into(),
                    json!({ "text": "Target home blood pressure" }),
                ),
                ("subject".into(), json!({ "$ref": "patient" })),
            ]),
            nested_defaults: BTreeMap::from([(
                "target.detailQuantity".into(),
                json!({ "comparator": "<", "unit": "mmHg", "system": SYS_UCUM, "code": "mm[Hg]" }),
            )]),
            ..Default::default()
        },
        // ACC/AHA 2017 BP Category Observation
        ResourceRule {
            selector: Selector {
                resource_type: Some("Observation".into()),
                when: when_eq(&[("derivedFrom", json!({ "$exists": true }))]),
                ..Default::default()
            },
            default_meta_profile: Some(BP_PROF_CATEGORY.into()),
            slice_defaults: BTreeMap::from([("meta".into(), json!({ "tag": [derived_tag.clone()] }))]),
            defaults: BTreeMap::from([
                ("id".into(), json!("bp-category")),
                ("status".into(), json!("final")),
                ("category".into(), vitals_cat.clone()),
                ("code".into(), cat_code),
                ("subject".into(), json!({ "$ref": "patient" })),
                ("performer".into(), pat_perf.clone()),
            ]),
            ..Default::default()
        },
        // CardX AverageSMBP Observation (overall / 7d / am / pm)
        ResourceRule {
            selector: Selector {
                resource_type: Some("Observation".into()),
                when: when_eq(&[("effectivePeriod", json!({ "$exists": true }))]),
                ..Default::default()
            },
            default_meta_profile: Some(BP_PROF_AVERAGE.into()),
            slice_defaults: BTreeMap::from([("meta".into(), json!({ "tag": [derived_tag] }))]),
            defaults: BTreeMap::from([
                ("status".into(), json!("final")),
                ("category".into(), vitals_cat.clone()),
                ("code".into(), avg_code),
                ("subject".into(), json!({ "$ref": "patient" })),
                ("performer".into(), pat_perf.clone()),
                (
                    "issued".into(),
                    json!({ "$copySelf": "effectivePeriod.end" }),
                ),
            ]),
            ..Default::default()
        },
        // Individual Home BP Reading Observation (`issued == effectiveDateTime` -> 0 bits!)
        ResourceRule {
            selector: Selector {
                resource_type: Some("Observation".into()),
                when: when_eq(&[("effectiveDateTime", json!({ "$exists": true }))]),
                ..Default::default()
            },
            default_meta_profile: Some(BP_PROF_READING.into()),
            defaults: BTreeMap::from([
                ("status".into(), json!("final")),
                ("category".into(), vitals_cat.clone()),
                ("code".into(), reading_code.clone()),
                ("subject".into(), json!({ "$ref": "patient" })),
                ("issued".into(), json!({ "$copySelf": "effectiveDateTime" })),
                ("performer".into(), pat_perf),
                ("device".into(), json!({ "$ref": "device" })),
            ]),
            ..Default::default()
        },
    ];

    let open_rules = vec![rt_rule(
        "Observation",
        BTreeMap::new(),
        None,
        vec![
            ("status", json!("final")),
            ("category", vitals_cat),
            ("code", reading_code),
            ("subject", json!({ "$ref": "patient" })),
            ("issued", json!({ "$copySelf": "effectiveDateTime" })),
            ("device", json!({ "$ref": "device" })),
        ],
    )];

    ViewObj {
        id: "bp-smbp-view-v1".into(),
        profiles: vec![
            ViewProfile {
                id: "bp-smbp-closed-v1".into(),
                match_rule: MatchRule {
                    bundle_profile: Some(BP_PROF_BUNDLE.into()),
                    ..Default::default()
                },
                roles: roles.clone(),
                bundle_defaults: closed_bdef,
                resource_rules: closed_rules,
                ..Default::default()
            },
            ViewProfile {
                id: "bp-smbp-open-v1".into(),
                match_rule: MatchRule {
                    always: true,
                    ..Default::default()
                },
                roles,
                bundle_defaults: open_bdef,
                resource_rules: open_rules,
                ..Default::default()
            },
        ],
    }
}

fn register_bp_smbp(
    store: &mut MerkleStore,
    shared: &SharedAssets,
    manifests: &mut BTreeMap<String, Sha256Hash>,
    overlay_objects: &mut BTreeMap<String, Vec<(&'static str, Sha256Hash)>>,
) -> Result<()> {
    let cs_slugs = &["loinc", "ucum", "snomed-ct-int", "iso-11073-mdc", "rxnorm"];
    let vocab_obj = build_bp_vocab();
    let vocab_h = store.put_vocab(&vocab_obj)?;

    let loinc_codes: Vec<&str> = BP_LOINC_CONCEPTS.iter().map(|&(c, _)| c).collect();
    let ucum_codes: Vec<&str> = BP_UCUM_CONCEPTS.iter().map(|&(c, _)| c).collect();
    let snomed_codes: Vec<&str> = BP_SNOMED_CONCEPTS.iter().map(|&(c, _)| c).collect();
    let bp_codes: Vec<&str> = BP_LOCAL_CONCEPTS.iter().map(|&(c, _)| c).collect();
    let hot_ords = shared.compile_hot_ordinals(
        cs_slugs,
        std::slice::from_ref(&vocab_obj),
        &[
            (SYS_LOINC, &loinc_codes),
            (SYS_UCUM, &ucum_codes),
            (SYS_SNOMED, &snomed_codes),
            (SYS_BP_SMBP, &bp_codes),
            (SYS_OBS_CAT, &["vital-signs", "exam", "survey"]),
            (SYS_OBS_INTERP, &["N", "A", "H", "HH", "L", "LL"]),
            (SYS_MDC, &["528391"]),
            (SYS_CODEC_PROV, &["codec-derived"]),
        ],
    )?;

    let prior_h = store.put_prior(&crate::pack_builder::finish_prior(build_bp_prior(hot_ords)))?;
    let table_h = store.put_table(&build_bp_tables())?;
    let view_h = store.put_view(&build_bp_view())?;
    let manifest_h = shared.put_domain_manifest(
        store,
        "bp-smbp-v1",
        cs_slugs,
        &[vocab_h],
        &[prior_h],
        &[table_h],
        &[view_h],
    )?;

    manifests.insert("bp-smbp".into(), manifest_h);
    overlay_objects.insert(
        "bp-smbp".into(),
        vec![
            ("vocab", vocab_h),
            ("prior+hot_ords", prior_h),
            ("table", table_h),
            ("view", view_h),
            ("manifest", manifest_h),
        ],
    );
    Ok(())
}

#[cfg(test)]
mod a3_tests {
    use super::*;
    use crate::view::{canon_eq, view_reconstruct, view_strip_as};

    #[test]
    fn pgx_fullurls_out_of_array_order_round_trip() {
        // A3 (battery entries-reverse-tail): fullUrls `resource:N` no longer in array order.
        let view = build_pgx_view();
        let tables = build_pgx_tables().tables;
        let dir = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../../codecs/pgx-cpic").join("examples");
        for f in std::fs::read_dir(&dir).unwrap().map(|e| e.unwrap().file_name().into_string().unwrap()).filter(|f| f.ends_with(".json")) {
            let p = dir.join(&f);
            let mut b = serde_json::from_str::<Value>(&std::fs::read_to_string(p).unwrap()).unwrap()["bundle"].clone();
            let es = b["entry"].as_array_mut().unwrap();
            let tail: Vec<Value> = es.drain(1..).rev().collect();
            es.extend(tail);
            let s = view_strip_as(&b, &view.profiles, &tables, 1);
            assert!(s.rule_masks.iter().any(|&m| m != 0));
            assert!(canon_eq(&view_reconstruct(&s, &view.profiles, &tables), &b), "{f}");
        }
    }
}
