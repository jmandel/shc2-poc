//! Strict closed FHIR R4 `Bundle` + `ShlInput` parser for `pgx-cpic` Full FHIR Lockdown (`shc_encode`).
//! Uses `shc2_codec_kit::fhir_bundle` with `#![no_std]`, `#![forbid(unsafe_code)]`, zero floats, zero panics.

use crate::bundle::{
    write_conclusion_text, CPIC_SNAPSHOT_NOTE, P_BUNDLE, P_GENOMIC_REPORT, P_GENOTYPE,
    P_ORGANIZATION, P_PATIENT, P_PHENOTYPE, P_THERAPEUTIC_IMPLICATION, REPORT_CODE_TEXT,
};
use crate::cpic::{alerts_for, find_diplotype, find_gene, AlertRule, GeneDef, Phenotype, GENES, NUM_GENES};
use crate::util::*;
use crate::wire::{
    CodeableConcept, Coding, CustomGeneCall, GeneCall, Panel, ShLink, MAX_CC_CODE, MAX_CC_CODINGS,
    MAX_CC_DISPLAY, MAX_CC_SYSTEM, MAX_CC_TEXT, MAX_CUSTOM_GENES, MAX_SHL_FLAG, MAX_SHL_LABEL,
    MAX_SHL_URL, SYS_HGNC,
};
use shc2_codec_kit::fhir_bundle::{
    check_domain_resource_closed, check_keys, check_no_unexpected_primitive_exts, is_codec_derived,
    parse_bundle_envelope, parse_card_input, parse_codeable_concept, parse_coding, parse_reference,
    CardInput, JsonDoc, NodeId, ParsedBundle, CODEC_DERIVED_CODE, CODEC_PROVENANCE_SYSTEM,
};
use shc2_codec_kit::{base64url_encode_32, ShlInput};

const SYS_LOINC: &str = "http://loinc.org";
const SYS_V2_0074: &str = "http://terminology.hl7.org/CodeSystem/v2-0074";
const SYS_OBS_CAT: &str = "http://terminology.hl7.org/CodeSystem/observation-category";
const SYS_OBS_INTERP: &str = "http://terminology.hl7.org/CodeSystem/v3-ObservationInterpretation";
const SYS_RXNORM: &str = "http://www.nlm.nih.gov/research/umls/rxnorm";
const SYS_CPIC_DIP: &str = "https://cpicpgx.org/diplotype";
const SYS_TBD_CS: &str = "http://hl7.org/fhir/uv/genomics-reporting/CodeSystem/tbd-codes-cs";
const MAX_TOTAL_GENES: usize = NUM_GENES + MAX_CUSTOM_GENES; // 30
const MAX_IMPLICATIONS: usize = 128;

#[derive(Clone, Copy)]
struct TrackedGenotype {
    entry_idx: usize,
    is_builtin_gene: bool,
    gene_idx: usize,
    custom_idx: usize,
    dip: &'static [u8],
    pheno: Phenotype,
    is_builtin_dip: bool,
    seen_pheno: bool,
    seen_rules_mask: u32,
}

impl TrackedGenotype {
    const fn empty() -> Self {
        Self {
            entry_idx: 0,
            is_builtin_gene: false,
            gene_idx: 0,
            custom_idx: 0,
            dip: b"",
            pheno: Phenotype::Indeterminate,
            is_builtin_dip: false,
            seen_pheno: false,
            seen_rules_mask: 0,
        }
    }
}

pub fn parse_panel<M: Mem>(m: &mut M, input: &[u8]) -> R<Panel> {
    let doc = JsonDoc::parse(m, input)?;
    let mut shl_pool = Buf::new(m, 256)?;
    let card = parse_card_input(&doc, doc.root, m, &mut shl_pool, false)?;
    let (bundle_node, shl_opt) = match card {
        CardInput::BundleOnly(b) => (b, None),
        CardInput::BundleAndShlink(b, s) => (b, Some(s)),
        CardInput::ShlinkOnly(_) => {
            return Err(malformed("bundle is required (link-only input not supported)"))
        }
    };

    check_no_unexpected_primitive_exts(&doc, bundle_node, &[])?;
    let parsed = parse_bundle_envelope(&doc, m, bundle_node, "collection", false, false)?;
    check_primary_meta(&doc, bundle_node, P_BUNDLE)?;

    let mut panel = Panel::empty(0);
    if let Some(shl) = shl_opt {
        panel.shlink = Some(convert_shlink(m, &shl_pool, &shl)?);
    }

    // 1. Classify all Bundle entries strictly (no unsupported resource types or duplicates).
    let mut pat_idx: Option<usize> = None;
    let mut org_idx: Option<usize> = None;
    let mut rep_idx: Option<usize> = None;
    let mut geno_entries = [0usize; MAX_TOTAL_GENES];
    let mut geno_count: usize = 0;
    let mut pheno_entries = [0usize; MAX_TOTAL_GENES];
    let mut pheno_count: usize = 0;
    let mut imp_entries = [0usize; MAX_IMPLICATIONS];
    let mut imp_count: usize = 0;

    let mut ei = 0;
    while ei < parsed.len() {
        let Some(entry) = parsed.entry(ei) else {
            return Err(malformed("invalid entry index"));
        };
        let rt = doc.str_from_ref(entry.resource_type);
        match rt {
            "Patient" => {
                if pat_idx.is_some() {
                    return Err(malformed("Bundle must contain exactly one Patient"));
                }
                if entry.codec_derived {
                    return Err(malformed("Patient cannot be codec-derived"));
                }
                pat_idx = Some(ei);
            }
            "Organization" => {
                if org_idx.is_some() {
                    return Err(malformed("Bundle may contain at most one Organization"));
                }
                if entry.codec_derived {
                    return Err(malformed("Organization cannot be codec-derived"));
                }
                org_idx = Some(ei);
            }
            "DiagnosticReport" => {
                if rep_idx.is_some() {
                    return Err(malformed("Bundle must contain exactly one DiagnosticReport"));
                }
                if entry.codec_derived {
                    return Err(malformed("DiagnosticReport cannot be codec-derived"));
                }
                rep_idx = Some(ei);
            }
            "Observation" => {
                let code_node = doc
                    .get_object(entry.resource, "code")
                    .ok_or(malformed("Observation.code is required"))?;
                let kind = classify_observation_code(&doc, code_node)?;
                match kind {
                    ObsKind::Genotype => {
                        if entry.codec_derived {
                            return Err(malformed("Genotype Observation cannot be codec-derived"));
                        }
                        if geno_count >= MAX_TOTAL_GENES {
                            return Err(malformed("too many Genotype Observations (max 30)"));
                        }
                        if let Some(slot) = geno_entries.get_mut(geno_count) {
                            *slot = ei;
                        }
                        geno_count += 1;
                    }
                    ObsKind::Phenotype => {
                        if !entry.codec_derived {
                            return Err(malformed("Phenotype Observation must carry codec-derived tag"));
                        }
                        if pheno_count >= MAX_TOTAL_GENES {
                            return Err(malformed("too many Phenotype Observations (max 30)"));
                        }
                        if let Some(slot) = pheno_entries.get_mut(pheno_count) {
                            *slot = ei;
                        }
                        pheno_count += 1;
                    }
                    ObsKind::TherapeuticImplication => {
                        if !entry.codec_derived {
                            return Err(malformed(
                                "TherapeuticImplication Observation must carry codec-derived tag",
                            ));
                        }
                        if imp_count >= MAX_IMPLICATIONS {
                            return Err(limit("too many TherapeuticImplication Observations"));
                        }
                        if let Some(slot) = imp_entries.get_mut(imp_count) {
                            *slot = ei;
                        }
                        imp_count += 1;
                    }
                }
            }
            _ => return Err(malformed("unsupported resourceType in pgx-cpic Bundle")),
        }
        ei += 1;
    }

    let pat_i = pat_idx.ok_or(malformed("Bundle missing required Patient"))?;
    let rep_i = rep_idx.ok_or(malformed("Bundle missing required DiagnosticReport"))?;
    if geno_count == 0 {
        return Err(malformed("Bundle must contain at least one Genotype Observation"));
    }

    // 2. Validate Patient and optional Organization.
    let pat_node = parsed.entry(pat_i).ok_or(malformed("Patient missing"))?.resource;
    parse_patient_resource(m, &doc, pat_node, &mut panel)?;

    if let Some(oi) = org_idx {
        let org_node = parsed.entry(oi).ok_or(malformed("Organization missing"))?.resource;
        parse_organization_resource(m, &doc, org_node, &mut panel)?;
    }

    // 3. Validate DiagnosticReport (header + result references).
    let rep_node = parsed.entry(rep_i).ok_or(malformed("DiagnosticReport missing"))?.resource;
    let conclusion_opt = parse_diagnostic_report_resource(
        &doc,
        &parsed,
        rep_node,
        pat_i,
        org_idx,
        geno_entries.get(..geno_count).unwrap_or(&[]),
        pheno_entries.get(..pheno_count).unwrap_or(&[]),
        imp_entries.get(..imp_count).unwrap_or(&[]),
        &mut panel,
    )?;

    // 4. Validate every primary Genotype Observation and populate Panel.
    let mut tracked = [TrackedGenotype::empty(); MAX_TOTAL_GENES];
    let mut gi_pos = 0;
    while gi_pos < geno_count {
        let entry_idx = at(&geno_entries, gi_pos);
        let obs_node = parsed.entry(entry_idx).ok_or(malformed("Genotype missing"))?.resource;
        let tg = parse_genotype_obs(m, &doc, &parsed, obs_node, entry_idx, pat_i, org_idx, &mut panel)?;
        if let Some(slot) = tracked.get_mut(gi_pos) {
            *slot = tg;
        }
        gi_pos += 1;
    }

    if (panel.gene_mask & 0x3fff) == 0 && panel.custom_len == 0 {
        return Err(malformed("results must contain at least one gene"));
    }

    // 5. Validate optional codec-derived Phenotype Observations against deterministic CPIC table.
    let mut pi = 0;
    while pi < pheno_count {
        let entry_idx = at(&pheno_entries, pi);
        let obs_node = parsed.entry(entry_idx).ok_or(malformed("Phenotype missing"))?.resource;
        let tracked_slice = tracked
            .get_mut(..geno_count)
            .ok_or(malformed("genotype count out of bounds"))?;
        validate_derived_phenotype_obs(
            &doc,
            &parsed,
            obs_node,
            pat_i,
            org_idx,
            panel.test_days,
            &panel,
            tracked_slice,
        )?;
        pi += 1;
    }

    // 6. Validate optional codec-derived Therapeutic Implication Observations against deterministic CPIC table.
    let mut ii = 0;
    while ii < imp_count {
        let entry_idx = at(&imp_entries, ii);
        let obs_node = parsed
            .entry(entry_idx)
            .ok_or(malformed("TherapeuticImplication missing"))?
            .resource;
        let tracked_slice = tracked
            .get_mut(..geno_count)
            .ok_or(malformed("genotype count out of bounds"))?;
        validate_derived_implication_obs(
            m,
            &doc,
            &parsed,
            obs_node,
            pat_i,
            org_idx,
            panel.test_days,
            tracked_slice,
        )?;
        ii += 1;
    }

    // 7. If DiagnosticReport.conclusion is present, verify exact deterministic CPIC summary text.
    if let Some(conc) = conclusion_opt {
        let mut high_alerts: u64 = 0;
        let mut mod_alerts: u64 = 0;
        let mut low_alerts: u64 = 0;
        let mut g_i = 0;
        while g_i < NUM_GENES {
            if ((panel.gene_mask >> g_i) & 1) != 0 {
                let g = GENES.get(g_i).ok_or(malformed("gene index"))?;
                let call = panel.calls.get(g_i).and_then(|c| *c).ok_or(malformed("missing call"))?;
                let pheno = g
                    .diplotypes
                    .get(call.code as usize)
                    .map_or(Phenotype::Indeterminate, |d| d.phenotype);
                for rule in alerts_for(g_i, pheno) {
                    match rule.severity.as_bytes() {
                        b"high" => high_alerts += 1,
                        b"moderate" => mod_alerts += 1,
                        _ => low_alerts += 1,
                    }
                }
            }
            g_i += 1;
        }
        let total_alerts = high_alerts + mod_alerts + low_alerts;
        let mut expected = Buf::new(m, 160)?;
        write_conclusion_text(
            m,
            &mut expected,
            geno_count as u64,
            total_alerts,
            high_alerts,
            mod_alerts,
            low_alerts,
        );
        if expected.oom {
            return Err(limit("out of memory"));
        }
        if conc.as_bytes() != expected.as_slice() {
            return Err(malformed(
                "DiagnosticReport.conclusion does not match deterministic CPIC summary",
            ));
        }
    }

    Ok(panel)
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum ObsKind {
    Genotype,
    Phenotype,
    TherapeuticImplication,
}

fn classify_observation_code(doc: &JsonDoc, code_node: NodeId) -> R<ObsKind> {
    let cc = parse_codeable_concept(doc, code_node, 1, 256)?;
    if cc.coding_len() != 1 {
        return Err(malformed("Observation.code must contain exactly one coding"));
    }
    let c0 = cc.coding(doc, 0).ok_or(malformed("missing Observation.code coding"))?;
    match (c0.system, c0.code) {
        (Some(SYS_LOINC), Some("84413-4")) => Ok(ObsKind::Genotype),
        (Some(SYS_LOINC), Some("53040-2")) => Ok(ObsKind::Phenotype),
        (Some(SYS_TBD_CS), Some("therapeutic-implication")) => Ok(ObsKind::TherapeuticImplication),
        _ => Err(malformed("unsupported Observation.code in pgx-cpic Bundle")),
    }
}

fn convert_shlink<M: Mem>(m: &mut M, shl_pool: &Buf, shl: &ShlInput) -> R<ShLink> {
    let url_raw = shl_pool.slice_ref(shl.url);
    validate_text(url_raw, MAX_SHL_URL)?;
    let url = intern_bytes(m, url_raw)?;

    let b64_key = base64url_encode_32(&shl.key);
    let key = intern_bytes(m, &b64_key)?;

    let flag = if shl.has_flag {
        let fl_raw = shl_pool.slice_ref(shl.flag);
        validate_text(fl_raw, MAX_SHL_FLAG)?;
        Some(intern_bytes(m, fl_raw)?)
    } else {
        None
    };

    let label = if shl.has_label {
        let lb_raw = shl_pool.slice_ref(shl.label);
        validate_text(lb_raw, MAX_SHL_LABEL)?;
        Some(intern_bytes(m, lb_raw)?)
    } else {
        None
    };

    Ok(ShLink {
        url,
        key,
        exp: if shl.has_exp { Some(shl.exp) } else { None },
        flag,
        label,
    })
}

fn check_primary_meta(doc: &JsonDoc, res_node: NodeId, expected_profile: &[u8]) -> R<()> {
    let Some(meta) = doc.get_object(res_node, "meta") else {
        return Ok(());
    };
    if doc.get(meta, "tag").is_some() {
        return Err(malformed("primary resource must not carry meta.tag"));
    }
    if let Some(profiles) = doc.get_array(meta, "profile") {
        for &p in profiles {
            let s = doc.as_str(p).ok_or(malformed("meta.profile must be string"))?;
            if s.starts_with("https://lab.smarthealth.cards/StructureDefinition/shc2-pgx-cpic-")
                && s.as_bytes() != expected_profile
            {
                return Err(malformed("mismatched shc2-pgx-cpic meta.profile"));
            }
        }
    }
    Ok(())
}

fn check_derived_meta(doc: &JsonDoc, res_node: NodeId, expected_profile: &[u8]) -> R<()> {
    let meta = doc
        .get_object(res_node, "meta")
        .ok_or(malformed("derived Observation requires meta"))?;
    if !is_codec_derived(doc, res_node) {
        return Err(malformed("derived Observation requires codec-derived meta.tag"));
    }
    let tags = doc
        .get_array(meta, "tag")
        .ok_or(malformed("derived Observation requires meta.tag"))?;
    if tags.len() != 1 {
        return Err(malformed("derived Observation must have exactly one meta.tag"));
    }
    let t0 = parse_coding(doc, at(tags, 0), 256)?;
    if t0.system != Some(CODEC_PROVENANCE_SYSTEM) || t0.code != Some(CODEC_DERIVED_CODE) {
        return Err(malformed("invalid codec-derived meta.tag"));
    }
    if let Some(profiles) = doc.get_array(meta, "profile") {
        for &p in profiles {
            let s = doc.as_str(p).ok_or(malformed("meta.profile must be string"))?;
            if s.starts_with("https://lab.smarthealth.cards/StructureDefinition/shc2-pgx-cpic-")
                && s.as_bytes() != expected_profile
            {
                return Err(malformed("mismatched shc2-pgx-cpic meta.profile"));
            }
        }
    }
    Ok(())
}

fn parse_patient_resource<M: Mem>(m: &mut M, doc: &JsonDoc, node: NodeId, panel: &mut Panel) -> R<()> {
    check_domain_resource_closed(doc, node, &["name", "birthDate"], false)?;
    check_primary_meta(doc, node, P_PATIENT)?;

    if let Some(name_node) = doc.get(node, "name") {
        let arr = doc
            .as_array(name_node)
            .ok_or(malformed("Patient.name must be an array"))?;
        if arr.len() != 1 {
            return Err(malformed("Patient.name must contain exactly 1 HumanName"));
        }
        let hn = at(arr, 0);
        check_keys(doc, hn, &["family", "given"])?;
        let mut has_any = false;
        if let Some(fam) = doc.opt_str(hn, "family", 128)? {
            validate_text(fam.as_bytes(), 128)?;
            panel.family = Some(intern_bytes(m, fam.as_bytes())?);
            has_any = true;
        }
        if let Some(g_node) = doc.get(hn, "given") {
            let garr = doc
                .as_array(g_node)
                .ok_or(malformed("Patient.name.given must be an array"))?;
            if garr.is_empty() || garr.len() > 8 {
                return Err(malformed("Patient.name.given must have 1..=8 entries"));
            }
            for &gn in garr {
                let s = doc
                    .as_str(gn)
                    .ok_or(malformed("Patient.name.given entries must be strings"))?;
                validate_text(s.as_bytes(), 64)?;
                let interned = intern_bytes(m, s.as_bytes())?;
                if let Some(slot) = panel.given.get_mut(panel.given_len) {
                    *slot = interned;
                    panel.given_len += 1;
                }
            }
            has_any = true;
        }
        if !has_any {
            return Err(malformed("Patient.name[0] must contain family and/or given"));
        }
    }

    if let Some(bd) = doc.opt_str(node, "birthDate", 16)? {
        panel.birth_days = Some(parse_ymd_days(bd.as_bytes())?);
    }

    Ok(())
}

fn parse_organization_resource<M: Mem>(
    m: &mut M,
    doc: &JsonDoc,
    node: NodeId,
    panel: &mut Panel,
) -> R<()> {
    check_domain_resource_closed(doc, node, &["name"], false)?;
    check_primary_meta(doc, node, P_ORGANIZATION)?;
    let name = doc.req_str(node, "name", 128)?;
    validate_text(name.as_bytes(), 128)?;
    panel.lab_name = Some(intern_bytes(m, name.as_bytes())?);
    Ok(())
}

#[allow(clippy::too_many_arguments)]
fn parse_diagnostic_report_resource<'a>(
    doc: &'a JsonDoc,
    parsed: &ParsedBundle,
    node: NodeId,
    pat_idx: usize,
    org_idx: Option<usize>,
    geno_entries: &[usize],
    pheno_entries: &[usize],
    imp_entries: &[usize],
    panel: &mut Panel,
) -> R<Option<&'a str>> {
    check_domain_resource_closed(
        doc,
        node,
        &[
            "status",
            "category",
            "code",
            "subject",
            "effectiveDateTime",
            "performer",
            "result",
            "conclusion",
        ],
        false,
    )?;
    check_primary_meta(doc, node, P_GENOMIC_REPORT)?;

    if doc.get_str(node, "status") != Some("final") {
        return Err(malformed("DiagnosticReport.status must be \"final\""));
    }

    // category: 1..1 Genetics (v2-0074#GE)
    let cats = doc
        .get_array(node, "category")
        .ok_or(malformed("DiagnosticReport.category is required"))?;
    if cats.len() != 1 {
        return Err(malformed("DiagnosticReport.category must have length 1"));
    }
    check_exact_single_cc(doc, at(cats, 0), SYS_V2_0074, "GE", Some("Genetics"), None)?;

    // code: LOINC#51969-4 ("Genetic analysis report"), optional exact text
    let code_node = doc
        .get_object(node, "code")
        .ok_or(malformed("DiagnosticReport.code is required"))?;
    let cc = parse_codeable_concept(doc, code_node, 1, 256)?;
    if cc.coding_len() != 1 {
        return Err(malformed("DiagnosticReport.code must contain 1 coding"));
    }
    let c0 = cc.coding(doc, 0).ok_or(malformed("missing DiagnosticReport.code coding"))?;
    if c0.system != Some(SYS_LOINC) || c0.code != Some("51969-4") {
        return Err(malformed("DiagnosticReport.code must be LOINC#51969-4"));
    }
    if let Some(d) = c0.display {
        if d != "Genetic analysis report" {
            return Err(malformed("unexpected DiagnosticReport.code display"));
        }
    }
    if let Some(t) = cc.text {
        if t.as_bytes() != REPORT_CODE_TEXT {
            return Err(malformed("unexpected DiagnosticReport.code.text"));
        }
    }

    // subject -> Patient
    let subj_node = doc
        .get_object(node, "subject")
        .ok_or(malformed("DiagnosticReport.subject is required"))?;
    let subj_ref = parse_reference(doc, subj_node)?;
    if parsed.resolve_ref(doc, subj_ref) != Some(pat_idx) {
        return Err(malformed("DiagnosticReport.subject must resolve to Patient"));
    }

    // effectiveDateTime -> panel.test_days
    let eff = doc.req_str(node, "effectiveDateTime", 16)?;
    panel.test_days = parse_ymd_days(eff.as_bytes())?;

    // performer -> matches Organization presence
    check_performer(doc, parsed, node, org_idx)?;

    // result[] -> must reference every Genotype, Phenotype, and TherapeuticImplication entry (no duplicates/dangling)
    let results = doc
        .get_array(node, "result")
        .ok_or(malformed("DiagnosticReport.result is required"))?;
    let expected_total = geno_entries.len() + pheno_entries.len() + imp_entries.len();
    if results.len() != expected_total {
        return Err(malformed(
            "DiagnosticReport.result must reference every Observation in the Bundle exactly once",
        ));
    }

    let mut seen_geno = [false; MAX_TOTAL_GENES];
    let mut seen_pheno = [false; MAX_TOTAL_GENES];
    let mut seen_imp = [false; MAX_IMPLICATIONS];

    for &rn in results {
        let rstr = parse_reference(doc, rn)?;
        let target = parsed
            .resolve_ref(doc, rstr)
            .ok_or(malformed("dangling DiagnosticReport.result reference"))?;
        let mut matched = false;

        let mut k = 0;
        while k < geno_entries.len() {
            if at(geno_entries, k) == target {
                if at(&seen_geno, k) {
                    return Err(malformed("duplicate DiagnosticReport.result reference"));
                }
                put(&mut seen_geno, k, true);
                matched = true;
                break;
            }
            k += 1;
        }
        if !matched {
            k = 0;
            while k < pheno_entries.len() {
                if at(pheno_entries, k) == target {
                    if at(&seen_pheno, k) {
                        return Err(malformed("duplicate DiagnosticReport.result reference"));
                    }
                    put(&mut seen_pheno, k, true);
                    matched = true;
                    break;
                }
                k += 1;
            }
        }
        if !matched {
            k = 0;
            while k < imp_entries.len() {
                if at(imp_entries, k) == target {
                    if at(&seen_imp, k) {
                        return Err(malformed("duplicate DiagnosticReport.result reference"));
                    }
                    put(&mut seen_imp, k, true);
                    matched = true;
                    break;
                }
                k += 1;
            }
        }
        if !matched {
            return Err(malformed("DiagnosticReport.result references non-Observation entry"));
        }
    }

    let conclusion = doc.opt_str(node, "conclusion", 512)?;
    if let Some(c) = conclusion {
        validate_text(c.as_bytes(), 512)?;
    }
    Ok(conclusion)
}

fn check_performer(
    doc: &JsonDoc,
    parsed: &ParsedBundle,
    node: NodeId,
    org_idx: Option<usize>,
) -> R<()> {
    match (doc.get(node, "performer"), org_idx) {
        (Some(p_node), Some(oi)) => {
            let arr = doc
                .as_array(p_node)
                .ok_or(malformed("performer must be an array"))?;
            if arr.len() != 1 {
                return Err(malformed("performer must have length 1"));
            }
            let rstr = parse_reference(doc, at(arr, 0))?;
            if parsed.resolve_ref(doc, rstr) != Some(oi) {
                return Err(malformed("performer must resolve to Organization"));
            }
            Ok(())
        }
        (None, None) => Ok(()),
        (Some(_), None) => Err(malformed("performer present without Organization entry")),
        (None, Some(_)) => Err(malformed("Organization entry present without performer reference")),
    }
}

fn check_obs_categories(doc: &JsonDoc, node: NodeId) -> R<()> {
    let cats = doc
        .get_array(node, "category")
        .ok_or(malformed("Observation.category is required"))?;
    if cats.len() != 2 {
        return Err(malformed("Observation.category must have length 2 (laboratory + GE)"));
    }
    let mut has_lab = false;
    let mut has_ge = false;
    for &cn in cats {
        let cc = parse_codeable_concept(doc, cn, 1, 128)?;
        if cc.coding_len() != 1 || cc.text.is_some() {
            return Err(malformed("Observation.category entry must have single coding and no text"));
        }
        let c0 = cc.coding(doc, 0).ok_or(malformed("missing category coding"))?;
        if c0.system == Some(SYS_OBS_CAT)
            && c0.code == Some("laboratory")
            && (c0.display.is_none() || c0.display == Some("Laboratory"))
        {
            has_lab = true;
        } else if c0.system == Some(SYS_V2_0074)
            && c0.code == Some("GE")
            && (c0.display.is_none() || c0.display == Some("Genetics"))
        {
            has_ge = true;
        } else {
            return Err(malformed("unexpected Observation.category coding"));
        }
    }
    if !has_lab || !has_ge {
        return Err(malformed("Observation.category must include both laboratory and GE"));
    }
    Ok(())
}

fn check_exact_single_cc(
    doc: &JsonDoc,
    node: NodeId,
    expected_sys: &str,
    expected_code: &str,
    expected_disp: Option<&str>,
    expected_text: Option<&str>,
) -> R<()> {
    let cc = parse_codeable_concept(doc, node, 1, 512)?;
    if cc.coding_len() != 1 {
        return Err(malformed("CodeableConcept must contain exactly 1 coding"));
    }
    let c0 = cc.coding(doc, 0).ok_or(malformed("missing coding"))?;
    if c0.system != Some(expected_sys) || c0.code != Some(expected_code) {
        return Err(malformed("unexpected CodeableConcept system or code"));
    }
    if let Some(d) = c0.display {
        if Some(d) != expected_disp {
            return Err(malformed("unexpected Coding.display"));
        }
    }
    match (cc.text, expected_text) {
        (None, None) => Ok(()),
        (Some(t), Some(et)) if t == et => Ok(()),
        _ => Err(malformed("unexpected CodeableConcept.text")),
    }
}

fn parse_wire_cc<M: Mem>(m: &mut M, doc: &JsonDoc, node: NodeId) -> R<CodeableConcept> {
    let parsed_cc = parse_codeable_concept(doc, node, MAX_CC_CODINGS, MAX_CC_TEXT)?;
    let mut cc = CodeableConcept::empty();
    let mut i = 0;
    while i < parsed_cc.coding_len() {
        let pc = parsed_cc.coding(doc, i).ok_or(malformed("missing coding"))?;
        let mut c = Coding::empty();
        if let Some(s) = pc.system {
            validate_text(s.as_bytes(), MAX_CC_SYSTEM)?;
            c.system = Some(intern_bytes(m, s.as_bytes())?);
        }
        if let Some(s) = pc.code {
            validate_text(s.as_bytes(), MAX_CC_CODE)?;
            c.code = Some(intern_bytes(m, s.as_bytes())?);
        }
        if let Some(s) = pc.display {
            validate_text(s.as_bytes(), MAX_CC_DISPLAY)?;
            c.display = Some(intern_bytes(m, s.as_bytes())?);
        }
        if let Some(slot) = cc.codings.get_mut(i) {
            *slot = c;
        }
        cc.ncodings += 1;
        i += 1;
    }
    if let Some(t) = parsed_cc.text {
        validate_text(t.as_bytes(), MAX_CC_TEXT)?;
        cc.text = Some(intern_bytes(m, t.as_bytes())?);
    }
    cc.validate()?;
    Ok(cc)
}

/// Checks whether a gene-studied `CodeableConcept` maps to one of the 14 built-in CPIC genes.
fn match_builtin_gene(cc: &CodeableConcept) -> R<Option<usize>> {
    if cc.ncodings == 0 {
        if let Some(t) = cc.text {
            if let Some(gi) = find_gene(t) {
                return Ok(Some(gi));
            }
        }
        return Ok(None);
    }
    if cc.ncodings == 1 {
        let c0 = cc.codings.first().copied().unwrap_or(Coding::empty());
        if c0.system == Some(SYS_HGNC) {
            let mut i = 0;
            while i < NUM_GENES {
                if let Some(g) = GENES.get(i) {
                    if c0.code == Some(g.hgnc_id.as_bytes()) {
                        let disp_ok =
                            c0.display.is_none() || c0.display == Some(g.hgnc_symbol.as_bytes());
                        if g.gene == g.hgnc_symbol {
                            if !disp_ok {
                                return Err(malformed("mismatched HGNC display for built-in gene"));
                            }
                            if cc.text.is_none() || cc.text == Some(g.gene.as_bytes()) {
                                return Ok(Some(i));
                            }
                            return Err(malformed("mismatched gene text for built-in HGNC gene"));
                        } else if disp_ok && cc.text == Some(g.gene.as_bytes()) {
                            return Ok(Some(i));
                        }
                    }
                }
                i += 1;
            }
        }
    }
    Ok(None)
}

fn check_gene_component_matches_builtin(doc: &JsonDoc, comp_node: NodeId, g: &GeneDef) -> R<()> {
    check_keys(doc, comp_node, &["code", "valueCodeableConcept"])?;
    let c_code = doc
        .get_object(comp_node, "code")
        .ok_or(malformed("component.code is required"))?;
    check_exact_single_cc(doc, c_code, SYS_LOINC, "48018-6", Some("Gene studied [ID]"), None)?;
    let v_node = doc
        .get_object(comp_node, "valueCodeableConcept")
        .ok_or(malformed("component.valueCodeableConcept is required"))?;
    check_exact_single_cc(
        doc,
        v_node,
        "http://www.genenames.org",
        g.hgnc_id,
        Some(g.hgnc_symbol),
        Some(g.gene),
    )
}

fn parse_genotype_obs<M: Mem>(
    m: &mut M,
    doc: &JsonDoc,
    parsed: &ParsedBundle,
    node: NodeId,
    entry_idx: usize,
    pat_idx: usize,
    org_idx: Option<usize>,
    panel: &mut Panel,
) -> R<TrackedGenotype> {
    check_domain_resource_closed(
        doc,
        node,
        &[
            "status",
            "category",
            "code",
            "subject",
            "effectiveDateTime",
            "performer",
            "valueCodeableConcept",
            "component",
        ],
        false,
    )?;
    check_primary_meta(doc, node, P_GENOTYPE)?;

    if doc.get_str(node, "status") != Some("final") {
        return Err(malformed("Genotype Observation.status must be \"final\""));
    }
    check_obs_categories(doc, node)?;

    let code_node = doc
        .get_object(node, "code")
        .ok_or(malformed("Genotype Observation.code is required"))?;
    check_exact_single_cc(doc, code_node, SYS_LOINC, "84413-4", Some("Genotype display name"), None)?;

    let subj_node = doc
        .get_object(node, "subject")
        .ok_or(malformed("Genotype Observation.subject is required"))?;
    if parsed.resolve_ref(doc, parse_reference(doc, subj_node)?) != Some(pat_idx) {
        return Err(malformed("Genotype Observation.subject must resolve to Patient"));
    }

    let eff = doc.req_str(node, "effectiveDateTime", 16)?;
    if parse_ymd_days(eff.as_bytes())? != panel.test_days {
        return Err(malformed(
            "Genotype Observation.effectiveDateTime must match DiagnosticReport.effectiveDateTime",
        ));
    }

    check_performer(doc, parsed, node, org_idx)?;

    // component: exactly 1 gene-studied (LOINC#48018-6)
    let comps = doc
        .get_array(node, "component")
        .ok_or(malformed("Genotype Observation.component is required"))?;
    if comps.len() != 1 {
        return Err(malformed("Genotype Observation.component must have length 1"));
    }
    let comp0 = at(comps, 0);
    check_keys(doc, comp0, &["code", "valueCodeableConcept"])?;
    let comp_code = doc
        .get_object(comp0, "code")
        .ok_or(malformed("component.code is required"))?;
    check_exact_single_cc(doc, comp_code, SYS_LOINC, "48018-6", Some("Gene studied [ID]"), None)?;
    let gene_vcc_node = doc
        .get_object(comp0, "valueCodeableConcept")
        .ok_or(malformed("component.valueCodeableConcept is required"))?;
    let gene_cc = parse_wire_cc(m, doc, gene_vcc_node)?;

    // valueCodeableConcept: diplotype text + optional CPIC diplotype coding
    let val_node = doc
        .get_object(node, "valueCodeableConcept")
        .ok_or(malformed("Genotype Observation.valueCodeableConcept is required"))?;
    let val_cc = parse_codeable_concept(doc, val_node, 1, 128)?;
    let dip_str = val_cc
        .text
        .ok_or(malformed("Genotype valueCodeableConcept.text (diplotype) is required"))?;
    validate_text(dip_str.as_bytes(), 64)?;
    let dip_bytes = intern_bytes(m, dip_str.as_bytes())?;

    if let Some(gi) = match_builtin_gene(&gene_cc)? {
        if ((panel.gene_mask >> gi) & 1) != 0 {
            return Err(malformed("duplicate built-in pharmacogene in Bundle"));
        }
        let g = GENES.get(gi).ok_or(malformed("gene index"))?;
        let (call, pheno, is_builtin_dip) = match find_diplotype(gi, dip_bytes) {
            Some(code) => {
                // Validate optional CPIC diplotype coding if provided
                if val_cc.coding_len() > 0 {
                    let c0 = val_cc.coding(doc, 0).ok_or(malformed("missing coding"))?;
                    if c0.system != Some(SYS_CPIC_DIP) {
                        return Err(malformed("unexpected diplotype coding system"));
                    }
                    let mut expected_code = Buf::new(m, 96)?;
                    expected_code.ws(m, g.gene.as_bytes());
                    expected_code.wb(m, b' ');
                    expected_code.ws(m, dip_bytes);
                    if expected_code.oom {
                        return Err(limit("out of memory"));
                    }
                    if c0.code.map(str::as_bytes) != Some(expected_code.as_slice()) {
                        return Err(malformed("mismatched CPIC diplotype coding.code"));
                    }
                    if let Some(disp) = c0.display {
                        if disp.as_bytes() != expected_code.as_slice() {
                            return Err(malformed("mismatched CPIC diplotype coding.display"));
                        }
                    }
                }
                let entry_pheno = g
                    .diplotypes
                    .get(code as usize)
                    .map_or(Phenotype::Indeterminate, |d| d.phenotype);
                (GeneCall { code, escape: b"" }, entry_pheno, true)
            }
            None => {
                if val_cc.coding_len() != 0 {
                    return Err(malformed("escape diplotype must not carry valueCodeableConcept.coding"));
                }
                (GeneCall { code: g.escape_code, escape: dip_bytes }, Phenotype::Indeterminate, false)
            }
        };

        panel.gene_mask |= 1u16 << gi;
        if let Some(slot) = panel.calls.get_mut(gi) {
            *slot = Some(call);
        }
        Ok(TrackedGenotype {
            entry_idx,
            is_builtin_gene: true,
            gene_idx: gi,
            custom_idx: 0,
            dip: dip_bytes,
            pheno,
            is_builtin_dip,
            seen_pheno: false,
            seen_rules_mask: 0,
        })
    } else {
        if val_cc.coding_len() != 0 {
            return Err(malformed("custom gene diplotype must not carry valueCodeableConcept.coding"));
        }
        if panel.custom_len >= MAX_CUSTOM_GENES {
            return Err(malformed("too many custom pharmacogenes (max 16)"));
        }
        let mut prev = 0;
        while prev < panel.custom_len {
            if let Some(pcg) = panel.custom_calls.get(prev) {
                if pcg.gene.eq_cc(&gene_cc) {
                    return Err(malformed("duplicate custom pharmacogene in Bundle"));
                }
            }
            prev += 1;
        }
        let custom_idx = panel.custom_len;
        if let Some(slot) = panel.custom_calls.get_mut(custom_idx) {
            *slot = CustomGeneCall { gene: gene_cc, diplotype: dip_bytes };
        }
        panel.custom_len += 1;
        Ok(TrackedGenotype {
            entry_idx,
            is_builtin_gene: false,
            gene_idx: 0,
            custom_idx,
            dip: dip_bytes,
            pheno: Phenotype::Indeterminate,
            is_builtin_dip: false,
            seen_pheno: false,
            seen_rules_mask: 0,
        })
    }
}

#[allow(clippy::too_many_arguments)]
fn validate_derived_phenotype_obs(
    doc: &JsonDoc,
    parsed: &ParsedBundle,
    node: NodeId,
    pat_idx: usize,
    org_idx: Option<usize>,
    test_days: u16,
    panel: &Panel,
    tracked: &mut [TrackedGenotype],
) -> R<()> {
    check_domain_resource_closed(
        doc,
        node,
        &[
            "status",
            "category",
            "code",
            "subject",
            "effectiveDateTime",
            "performer",
            "valueCodeableConcept",
            "interpretation",
            "derivedFrom",
            "component",
        ],
        false,
    )?;
    check_derived_meta(doc, node, P_PHENOTYPE)?;

    if doc.get_str(node, "status") != Some("final") {
        return Err(malformed("Phenotype Observation.status must be \"final\""));
    }
    check_obs_categories(doc, node)?;

    let code_node = doc
        .get_object(node, "code")
        .ok_or(malformed("Phenotype Observation.code is required"))?;
    check_exact_single_cc(
        doc,
        code_node,
        SYS_LOINC,
        "53040-2",
        Some("Genetic variation's effect on drug metabolism"),
        None,
    )?;

    let subj_node = doc
        .get_object(node, "subject")
        .ok_or(malformed("Phenotype Observation.subject is required"))?;
    if parsed.resolve_ref(doc, parse_reference(doc, subj_node)?) != Some(pat_idx) {
        return Err(malformed("Phenotype Observation.subject must resolve to Patient"));
    }

    let eff = doc.req_str(node, "effectiveDateTime", 16)?;
    if parse_ymd_days(eff.as_bytes())? != test_days {
        return Err(malformed("Phenotype Observation.effectiveDateTime mismatch"));
    }
    check_performer(doc, parsed, node, org_idx)?;

    // derivedFrom: 1..1 -> tracked Genotype entry
    let df_arr = doc
        .get_array(node, "derivedFrom")
        .ok_or(malformed("Phenotype Observation.derivedFrom is required"))?;
    if df_arr.len() != 1 {
        return Err(malformed("Phenotype Observation.derivedFrom must have length 1"));
    }
    let geno_entry_idx = parsed
        .resolve_ref(doc, parse_reference(doc, at(df_arr, 0))?)
        .ok_or(malformed("dangling Phenotype Observation.derivedFrom reference"))?;

    let mut found_slot: Option<usize> = None;
    let mut k = 0;
    while k < tracked.len() {
        if tracked.get(k).is_some_and(|t| t.entry_idx == geno_entry_idx) {
            found_slot = Some(k);
            break;
        }
        k += 1;
    }
    let slot = found_slot.ok_or(malformed("Phenotype derivedFrom must reference a Genotype Observation"))?;
    let tg = tracked.get_mut(slot).ok_or(malformed("tracked genotype index"))?;
    if tg.seen_pheno {
        return Err(malformed("duplicate Phenotype Observation for the same Genotype"));
    }
    tg.seen_pheno = true;

    let pm = tg.pheno.meta();
    let val_node = doc
        .get_object(node, "valueCodeableConcept")
        .ok_or(malformed("Phenotype valueCodeableConcept is required"))?;
    check_exact_single_cc(
        doc,
        val_node,
        SYS_LOINC,
        pm.loinc_code,
        Some(pm.loinc_display),
        Some(pm.display),
    )?;

    let interp_arr = doc
        .get_array(node, "interpretation")
        .ok_or(malformed("Phenotype interpretation is required"))?;
    if interp_arr.len() != 1 {
        return Err(malformed("Phenotype interpretation must have length 1"));
    }
    check_exact_single_cc(
        doc,
        at(interp_arr, 0),
        SYS_OBS_INTERP,
        pm.interp_code,
        Some(pm.interp_display),
        None,
    )?;

    // component: 1..1 gene-studied matching the referenced genotype's gene
    let comps = doc
        .get_array(node, "component")
        .ok_or(malformed("Phenotype component is required"))?;
    if comps.len() != 1 {
        return Err(malformed("Phenotype component must have length 1"));
    }
    let comp0 = at(comps, 0);
    if tg.is_builtin_gene {
        let g = GENES.get(tg.gene_idx).ok_or(malformed("gene index"))?;
        check_gene_component_matches_builtin(doc, comp0, g)?;
    } else {
        check_keys(doc, comp0, &["code", "valueCodeableConcept"])?;
        let comp_code = doc
            .get_object(comp0, "code")
            .ok_or(malformed("component.code is required"))?;
        check_exact_single_cc(doc, comp_code, SYS_LOINC, "48018-6", Some("Gene studied [ID]"), None)?;
        let gene_vcc = doc
            .get_object(comp0, "valueCodeableConcept")
            .ok_or(malformed("component.valueCodeableConcept is required"))?;
        let expected_cc = panel
            .custom_calls
            .get(tg.custom_idx)
            .ok_or(malformed("custom gene index"))?
            .gene;
        if !cc_node_equals_wire_cc(doc, gene_vcc, &expected_cc)? {
            return Err(malformed("Phenotype gene-studied component does not match Genotype"));
        }
    }

    Ok(())
}

fn cc_node_equals_wire_cc(doc: &JsonDoc, node: NodeId, expected: &CodeableConcept) -> R<bool> {
    let parsed_cc = parse_codeable_concept(doc, node, MAX_CC_CODINGS, MAX_CC_TEXT)?;
    if parsed_cc.coding_len() != expected.ncodings {
        return Ok(false);
    }
    if parsed_cc.text.map(str::as_bytes) != expected.text {
        return Ok(false);
    }
    let mut i = 0;
    while i < expected.ncodings {
        let pc = parsed_cc.coding(doc, i).ok_or(malformed("missing coding"))?;
        let ec = expected.codings.get(i).copied().unwrap_or(Coding::empty());
        if pc.system.map(str::as_bytes) != ec.system
            || pc.code.map(str::as_bytes) != ec.code
            || pc.display.map(str::as_bytes) != ec.display
        {
            return Ok(false);
        }
        i += 1;
    }
    Ok(true)
}

#[allow(clippy::too_many_arguments)]
fn validate_derived_implication_obs<M: Mem>(
    m: &mut M,
    doc: &JsonDoc,
    parsed: &ParsedBundle,
    node: NodeId,
    pat_idx: usize,
    org_idx: Option<usize>,
    test_days: u16,
    tracked: &mut [TrackedGenotype],
) -> R<()> {
    check_domain_resource_closed(
        doc,
        node,
        &[
            "status",
            "category",
            "code",
            "subject",
            "effectiveDateTime",
            "performer",
            "interpretation",
            "note",
            "derivedFrom",
            "component",
        ],
        false,
    )?;
    check_derived_meta(doc, node, P_THERAPEUTIC_IMPLICATION)?;

    if doc.get_str(node, "status") != Some("final") {
        return Err(malformed("TherapeuticImplication Observation.status must be \"final\""));
    }
    check_obs_categories(doc, node)?;

    let subj_node = doc
        .get_object(node, "subject")
        .ok_or(malformed("TherapeuticImplication subject is required"))?;
    if parsed.resolve_ref(doc, parse_reference(doc, subj_node)?) != Some(pat_idx) {
        return Err(malformed("TherapeuticImplication subject must resolve to Patient"));
    }

    let eff = doc.req_str(node, "effectiveDateTime", 16)?;
    if parse_ymd_days(eff.as_bytes())? != test_days {
        return Err(malformed("TherapeuticImplication effectiveDateTime mismatch"));
    }
    check_performer(doc, parsed, node, org_idx)?;

    // derivedFrom: 1..1 -> tracked built-in Genotype entry
    let df_arr = doc
        .get_array(node, "derivedFrom")
        .ok_or(malformed("TherapeuticImplication derivedFrom is required"))?;
    if df_arr.len() != 1 {
        return Err(malformed("TherapeuticImplication derivedFrom must have length 1"));
    }
    let geno_entry_idx = parsed
        .resolve_ref(doc, parse_reference(doc, at(df_arr, 0))?)
        .ok_or(malformed("dangling TherapeuticImplication derivedFrom reference"))?;

    let mut found_slot: Option<usize> = None;
    let mut k = 0;
    while k < tracked.len() {
        if tracked.get(k).is_some_and(|t| t.entry_idx == geno_entry_idx) {
            found_slot = Some(k);
            break;
        }
        k += 1;
    }
    let slot = found_slot.ok_or(malformed(
        "TherapeuticImplication derivedFrom must reference a Genotype Observation",
    ))?;
    let tg = tracked.get_mut(slot).ok_or(malformed("tracked genotype index"))?;
    if !tg.is_builtin_gene || !tg.is_builtin_dip {
        return Err(malformed(
            "custom or escape genotype cannot have derived CPIC therapeutic implications",
        ));
    }

    let g = GENES.get(tg.gene_idx).ok_or(malformed("gene index"))?;
    let rules = alerts_for(tg.gene_idx, tg.pheno);
    if rules.is_empty() {
        return Err(malformed(
            "genotype phenotype produces zero CPIC therapeutic implications",
        ));
    }

    // Parse 3 closed components: therapeutic-implication, medication-assessed, conclusion-string
    let comps = doc
        .get_array(node, "component")
        .ok_or(malformed("TherapeuticImplication component is required"))?;
    if comps.len() != 3 {
        return Err(malformed("TherapeuticImplication must have exactly 3 components"));
    }

    let mut imp_comp: Option<NodeId> = None;
    let mut med_comp: Option<NodeId> = None;
    let mut conc_comp: Option<NodeId> = None;

    for &cn in comps {
        let c_code = doc
            .get_object(cn, "code")
            .ok_or(malformed("component.code is required"))?;
        let cc = parse_codeable_concept(doc, c_code, 1, 256)?;
        if cc.coding_len() != 1 || cc.text.is_some() {
            return Err(malformed("component.code must have 1 coding and no text"));
        }
        let c0 = cc.coding(doc, 0).ok_or(malformed("missing component.code coding"))?;
        match (c0.system, c0.code) {
            (Some(SYS_TBD_CS), Some("therapeutic-implication")) => {
                if imp_comp.is_some() {
                    return Err(malformed("duplicate therapeutic-implication component"));
                }
                if let Some(d) = c0.display {
                    if d != "Therapeutic Implication" {
                        return Err(malformed("unexpected therapeutic-implication component display"));
                    }
                }
                imp_comp = Some(cn);
            }
            (Some(SYS_LOINC), Some("51963-7")) => {
                if med_comp.is_some() {
                    return Err(malformed("duplicate medication-assessed component"));
                }
                if let Some(d) = c0.display {
                    if d != "Medication assessed [ID]" {
                        return Err(malformed("unexpected medication-assessed component display"));
                    }
                }
                med_comp = Some(cn);
            }
            (Some(SYS_TBD_CS), Some("conclusion-string")) => {
                if conc_comp.is_some() {
                    return Err(malformed("duplicate conclusion-string component"));
                }
                if let Some(d) = c0.display {
                    if d != "Conclusion Text" {
                        return Err(malformed("unexpected conclusion-string component display"));
                    }
                }
                conc_comp = Some(cn);
            }
            _ => return Err(malformed("unexpected component.code in TherapeuticImplication")),
        }
    }

    let imp_cn = imp_comp.ok_or(malformed("missing therapeutic-implication component"))?;
    let med_cn = med_comp.ok_or(malformed("missing medication-assessed component"))?;
    let conc_cn = conc_comp.ok_or(malformed("missing conclusion-string component"))?;

    check_keys(doc, imp_cn, &["code", "valueCodeableConcept"])?;
    check_keys(doc, med_cn, &["code", "valueCodeableConcept"])?;
    check_keys(doc, conc_cn, &["code", "valueString"])?;

    // Identify matching CPIC rule via medication-assessed RxNorm code & drug name
    let med_vcc_node = doc
        .get_object(med_cn, "valueCodeableConcept")
        .ok_or(malformed("medication-assessed valueCodeableConcept is required"))?;
    let med_cc = parse_codeable_concept(doc, med_vcc_node, 1, 128)?;
    if med_cc.coding_len() != 1 {
        return Err(malformed("medication-assessed must contain 1 RxNorm coding"));
    }
    let med_c0 = med_cc.coding(doc, 0).ok_or(malformed("missing medication coding"))?;
    if med_c0.system != Some(SYS_RXNORM) {
        return Err(malformed("medication-assessed coding must use RxNorm"));
    }
    let rxnorm_code = med_c0.code.ok_or(malformed("medication-assessed coding.code is required"))?;
    let med_text = med_cc.text.ok_or(malformed("medication-assessed text is required"))?;

    let mut matched_rule: Option<(usize, &AlertRule)> = None;
    let mut ri = 0;
    while ri < rules.len() {
        if let Some(rule) = rules.get(ri) {
            if rule.rxnorm == rxnorm_code && rule.drug == med_text {
                if let Some(d) = med_c0.display {
                    if d != rule.drug {
                        return Err(malformed("mismatched medication-assessed coding.display"));
                    }
                }
                matched_rule = Some((ri, rule));
                break;
            }
        }
        ri += 1;
    }
    let (rule_idx, rule) = matched_rule.ok_or(malformed(
        "derived TherapeuticImplication does not match any deterministic CPIC rule for this genotype",
    ))?;

    if rule_idx < 32 {
        let bit = 1u32 << (rule_idx as u32);
        if (tg.seen_rules_mask & bit) != 0 {
            return Err(malformed("duplicate TherapeuticImplication for same drug-gene rule"));
        }
        tg.seen_rules_mask |= bit;
    }

    // Verify Observation.code (coding + optional exact text)
    let code_node = doc
        .get_object(node, "code")
        .ok_or(malformed("TherapeuticImplication.code is required"))?;
    let code_cc = parse_codeable_concept(doc, code_node, 1, 256)?;
    let code_c0 = code_cc.coding(doc, 0).ok_or(malformed("missing code coding"))?;
    if code_c0.system != Some(SYS_TBD_CS) || code_c0.code != Some("therapeutic-implication") {
        return Err(malformed("unexpected TherapeuticImplication.code"));
    }
    if let Some(d) = code_c0.display {
        if d != "Therapeutic Implication" {
            return Err(malformed("unexpected TherapeuticImplication.code.display"));
        }
    }
    if let Some(ct) = code_cc.text {
        let mut exp_ct = Buf::new(m, 96)?;
        exp_ct.ws(m, b"CPIC Drug-Gene Implication: ");
        exp_ct.ws(m, rule.drug.as_bytes());
        exp_ct.ws(m, b" / ");
        exp_ct.ws(m, g.gene.as_bytes());
        if exp_ct.oom {
            return Err(limit("out of memory"));
        }
        if ct.as_bytes() != exp_ct.as_slice() {
            return Err(malformed("mismatched TherapeuticImplication.code.text"));
        }
    }

    // Verify severity interpretation
    let (sev_code, sev_disp) = rule.severity_interp();
    let interp_arr = doc
        .get_array(node, "interpretation")
        .ok_or(malformed("TherapeuticImplication.interpretation is required"))?;
    if interp_arr.len() != 1 {
        return Err(malformed("TherapeuticImplication.interpretation must have length 1"));
    }
    check_exact_single_cc(
        doc,
        at(interp_arr, 0),
        SYS_OBS_INTERP,
        sev_code,
        Some(sev_disp),
        Some(rule.severity),
    )?;

    // Verify component:therapeutic-implication valueCodeableConcept
    let pm = tg.pheno.meta();
    let imp_vcc_node = doc
        .get_object(imp_cn, "valueCodeableConcept")
        .ok_or(malformed("therapeutic-implication valueCodeableConcept is required"))?;
    let mut exp_imp_text = Buf::new(m, 320)?;
    exp_imp_text.ws(m, g.gene.as_bytes());
    exp_imp_text.wb(m, b' ');
    exp_imp_text.ws(m, tg.dip);
    exp_imp_text.ws(m, b" (");
    exp_imp_text.ws(m, pm.display.as_bytes());
    exp_imp_text.ws(m, b"): ");
    exp_imp_text.ws(m, rule.implication.as_bytes());
    if exp_imp_text.oom {
        return Err(limit("out of memory"));
    }
    let exp_imp_str = core::str::from_utf8(exp_imp_text.as_slice())
        .map_err(|_| malformed("invalid expected implication UTF-8"))?;
    check_exact_single_cc(
        doc,
        imp_vcc_node,
        SYS_LOINC,
        pm.loinc_code,
        Some(pm.loinc_display),
        Some(exp_imp_str),
    )?;

    // Verify component:conclusion-string valueString
    let conc_str = doc.req_str(conc_cn, "valueString", 512)?;
    if conc_str != rule.recommendation {
        return Err(malformed(
            "TherapeuticImplication conclusion-string does not match deterministic CPIC recommendation",
        ));
    }

    // Verify note[] (1..=2 closed Annotations matching exact recommendation + optional guideline URL)
    let notes = doc
        .get_array(node, "note")
        .ok_or(malformed("TherapeuticImplication.note is required"))?;
    let expected_notes = if rule.guideline_url.is_empty() { 1 } else { 2 };
    if notes.len() != expected_notes {
        return Err(malformed("unexpected TherapeuticImplication.note count"));
    }
    let n0 = at(notes, 0);
    check_keys(doc, n0, &["text"])?;
    let n0_text = doc.req_str(n0, "text", 512)?;
    let mut exp_n0 = Buf::new(m, 384)?;
    exp_n0.ws(m, b"Recommendation: ");
    exp_n0.ws(m, rule.recommendation.as_bytes());
    exp_n0.ws(m, CPIC_SNAPSHOT_NOTE);
    if exp_n0.oom {
        return Err(limit("out of memory"));
    }
    if n0_text.as_bytes() != exp_n0.as_slice() {
        return Err(malformed("TherapeuticImplication note[0] does not match deterministic CPIC recommendation"));
    }
    if expected_notes == 2 {
        let n1 = at(notes, 1);
        check_keys(doc, n1, &["text"])?;
        let n1_text = doc.req_str(n1, "text", 512)?;
        let mut exp_n1 = Buf::new(m, 256)?;
        exp_n1.ws(m, b"CPIC Guideline: https://cpicpgx.org/guidelines/");
        exp_n1.ws(m, rule.guideline_url.as_bytes());
        if exp_n1.oom {
            return Err(limit("out of memory"));
        }
        if n1_text.as_bytes() != exp_n1.as_slice() {
            return Err(malformed("TherapeuticImplication note[1] does not match deterministic CPIC guideline URL"));
        }
    }

    Ok(())
}
