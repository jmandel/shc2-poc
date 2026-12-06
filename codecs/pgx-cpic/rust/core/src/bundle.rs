//! Deterministic FHIR R4 Genomics Reporting (`hl7.fhir.uv.genomics-reporting#3.0.0`) Bundle
//! and canonical card-contents envelope (`{"bundle":<Bundle>}` or `{"bundle":<Bundle>,"shlink":<ShLink>}`)
//! renderer for `pgx-cpic`.
//! Zero floats, zero panics, fixed key order.

use crate::cpic::{alerts_for, AlertRule, GeneDef, Phenotype, GENES, NUM_GENES};
use crate::util::*;
use crate::wire::{CodeableConcept, Coding, CustomGeneCall, Panel, ShLink};

pub const P_BUNDLE: &[u8] = b"https://lab.smarthealth.cards/StructureDefinition/shc2-pgx-cpic-bundle";
pub const P_PATIENT: &[u8] = b"https://lab.smarthealth.cards/StructureDefinition/shc2-pgx-cpic-patient";
pub const P_ORGANIZATION: &[u8] = b"https://lab.smarthealth.cards/StructureDefinition/shc2-pgx-cpic-organization";
pub const P_GENOMIC_REPORT: &[u8] = b"https://lab.smarthealth.cards/StructureDefinition/shc2-pgx-cpic-genomic-report";
pub const P_GENOTYPE: &[u8] = b"https://lab.smarthealth.cards/StructureDefinition/shc2-pgx-cpic-genotype";
pub const P_PHENOTYPE: &[u8] = b"https://lab.smarthealth.cards/StructureDefinition/shc2-pgx-cpic-phenotype";
pub const P_THERAPEUTIC_IMPLICATION: &[u8] =
    b"https://lab.smarthealth.cards/StructureDefinition/shc2-pgx-cpic-therapeutic-implication";

const CPIC_PROVENANCE_TAG_JSON: &[u8] = b"{\"system\":\"https://lab.smarthealth.cards/CodeSystem/codec-provenance\",\"code\":\"codec-derived\",\"display\":\"Synthesized by deterministic WASM codec from CPIC guideline snapshot\"}";
pub const CPIC_SNAPSHOT_NOTE: &[u8] = b" [CPIC guideline snapshot 2026-03 (immutable codec table)]";
pub const REPORT_CODE_TEXT: &[u8] = b"CPIC Pharmacogenomics Diplotype Panel";

pub fn render_bundle<M: Mem>(m: &mut M, p: &Panel) -> R<&'static [u8]> {
    let mut b = Buf::new(m, 8192)?;
    let mut test_date = [0u8; 10];
    fmt_ymd(p.test_days, &mut test_date);

    let has_lab = p.lab_name.is_some();
    let report_idx: usize = if has_lab { 2 } else { 1 };
    let obs_base: usize = report_idx + 1;

    // Collect tested built-in genes in canonical order 0..14 and compute implication counts.
    let mut tested_genes = [0usize; NUM_GENES];
    let mut tested_phenos = [Phenotype::Indeterminate; NUM_GENES];
    let mut tested_dips: [&'static [u8]; NUM_GENES] = [b""; NUM_GENES];
    let mut tested_builtin = [false; NUM_GENES];
    let mut n_tested: usize = 0;

    let mut high_alerts: u64 = 0;
    let mut mod_alerts: u64 = 0;
    let mut low_alerts: u64 = 0;

    let mut i = 0;
    while i < NUM_GENES {
        if ((p.gene_mask >> i) & 1) != 0 {
            let g = GENES.get(i).ok_or(malformed("gene index"))?;
            let call = p.calls.get(i).and_then(|c| *c).ok_or(malformed("missing gene call"))?;
            let (dip_bytes, pheno, is_builtin) = if let Some(entry) = g.diplotypes.get(call.code as usize) {
                (entry.diplotype.as_bytes(), entry.phenotype, true)
            } else {
                (call.escape, Phenotype::Indeterminate, false)
            };
            if let Some(s) = tested_genes.get_mut(n_tested) {
                *s = i;
            }
            if let Some(s) = tested_phenos.get_mut(n_tested) {
                *s = pheno;
            }
            if let Some(s) = tested_dips.get_mut(n_tested) {
                *s = dip_bytes;
            }
            if let Some(s) = tested_builtin.get_mut(n_tested) {
                *s = is_builtin;
            }
            n_tested += 1;

            for rule in alerts_for(i, pheno) {
                match rule.severity.as_bytes() {
                    b"high" => high_alerts += 1,
                    b"moderate" => mod_alerts += 1,
                    _ => low_alerts += 1,
                }
            }
        }
        i += 1;
    }

    let total_tested = n_tested + p.custom_len;
    let total_alerts = high_alerts + mod_alerts + low_alerts;
    let imp_base = obs_base + total_tested * 2;

    // Always emit canonical CODEC-ABI v0.2 card-contents envelope `{"bundle":...[,"shlink":...]}`.
    b.ws(m, b"{\"bundle\":{\"resourceType\":\"Bundle\",\"meta\":{\"profile\":[\"");
    b.ws(m, P_BUNDLE);
    b.ws(m, b"\"]},\"type\":\"collection\",\"entry\":[");
    let mut entry_idx: usize = 0;

    // 1. Patient (resource:0, id "0")
    start_entry(m, &mut b, &mut entry_idx);
    b.ws(m, b"{\"resourceType\":\"Patient\",\"id\":\"0\",\"meta\":{\"profile\":[\"");
    b.ws(m, P_PATIENT);
    b.ws(m, b"\"]}");
    if p.family.is_some() || p.given_len > 0 {
        b.ws(m, b",\"name\":[{");
        let mut first = true;
        if let Some(fam) = p.family {
            b.ws(m, b"\"family\":");
            b.wjstr(m, fam);
            first = false;
        }
        if p.given_len > 0 {
            if !first {
                b.wb(m, b',');
            }
            b.ws(m, b"\"given\":[");
            let mut gi = 0;
            while gi < p.given_len {
                if gi > 0 {
                    b.wb(m, b',');
                }
                let gn = p.given.get(gi).copied().unwrap_or(b"");
                b.wjstr(m, gn);
                gi += 1;
            }
            b.wb(m, b']');
        }
        b.ws(m, b"}]");
    }
    if let Some(bd) = p.birth_days {
        let mut bdb = [0u8; 10];
        fmt_ymd(bd, &mut bdb);
        b.ws(m, b",\"birthDate\":\"");
        b.ws(m, &bdb);
        b.wb(m, b'"');
    }
    b.ws(m, b"}}");

    // 2. Optional performing laboratory Organization (resource:1, id "1")
    if let Some(lab) = p.lab_name {
        start_entry(m, &mut b, &mut entry_idx);
        b.ws(m, b"{\"resourceType\":\"Organization\",\"id\":\"1\",\"meta\":{\"profile\":[\"");
        b.ws(m, P_ORGANIZATION);
        b.ws(m, b"\"]},\"name\":");
        b.wjstr(m, lab);
        b.ws(m, b"}}");
    }

    // 3. DiagnosticReport (id "pgx-report", genomics-reporting#3.0.0 genomic-report, LOINC 51969-4)
    start_entry(m, &mut b, &mut entry_idx);
    b.ws(m, b"{\"resourceType\":\"DiagnosticReport\",\"id\":\"pgx-report\",\"meta\":{\"profile\":[\"");
    b.ws(m, P_GENOMIC_REPORT);
    b.ws(m, b"\"]},\"status\":\"final\"");
    b.ws(m, b",\"category\":[{\"coding\":[{\"system\":\"http://terminology.hl7.org/CodeSystem/v2-0074\",\"code\":\"GE\",\"display\":\"Genetics\"}]}]");
    b.ws(m, b",\"code\":{\"coding\":[{\"system\":\"http://loinc.org\",\"code\":\"51969-4\",\"display\":\"Genetic analysis report\"}],\"text\":\"");
    b.ws(m, REPORT_CODE_TEXT);
    b.ws(m, b"\"}");
    b.ws(m, b",\"subject\":{\"reference\":\"resource:0\"}");
    b.ws(m, b",\"effectiveDateTime\":\"");
    b.ws(m, &test_date);
    b.wb(m, b'"');
    if has_lab {
        b.ws(m, b",\"performer\":[{\"reference\":\"resource:1\"}]");
    }
    b.ws(m, b",\"result\":[");
    let mut ti = 0;
    while ti < total_tested {
        if ti > 0 {
            b.wb(m, b',');
        }
        let geno_ref = obs_base + ti * 2;
        let pheno_ref = geno_ref + 1;
        b.ws(m, b"{\"reference\":\"resource:");
        b.wu(m, geno_ref as u64);
        b.ws(m, b"\"},{\"reference\":\"resource:");
        b.wu(m, pheno_ref as u64);
        b.ws(m, b"\"}");
        ti += 1;
    }
    let mut ai: u64 = 0;
    while ai < total_alerts {
        b.ws(m, b",{\"reference\":\"resource:");
        b.wu(m, imp_base as u64 + ai);
        b.ws(m, b"\"}");
        ai += 1;
    }
    b.ws(m, b"],\"conclusion\":\"");
    write_conclusion_text(m, &mut b, total_tested as u64, total_alerts, high_alerts, mod_alerts, low_alerts);
    b.ws(m, b"\"}}");

    // 4. Per-gene Genotype & Predicted Phenotype Observations (built-in genes)
    ti = 0;
    while ti < n_tested {
        let gi = at(&tested_genes, ti);
        let g = GENES.get(gi).ok_or(malformed("gene index"))?;
        let dip = tested_dips.get(ti).copied().unwrap_or(b"");
        let pheno = tested_phenos.get(ti).copied().unwrap_or(Phenotype::Indeterminate);
        let is_builtin = tested_builtin.get(ti).copied().unwrap_or(false);
        let geno_ref = obs_base + ti * 2;

        start_entry(m, &mut b, &mut entry_idx);
        emit_genotype_obs(m, &mut b, g, dip, is_builtin, &test_date, has_lab);
        b.wb(m, b'}');

        start_entry(m, &mut b, &mut entry_idx);
        emit_phenotype_obs(m, &mut b, g, pheno, geno_ref, &test_date, has_lab);
        b.wb(m, b'}');

        ti += 1;
    }

    // 4b. Custom escaped genes (Genotype + Indeterminate Phenotype, 0 derived CPIC implications)
    let mut ci = 0;
    while ci < p.custom_len {
        let cg = p.custom_calls.get(ci).copied().unwrap_or(CustomGeneCall::empty());
        let geno_ref = obs_base + (n_tested + ci) * 2;

        start_entry(m, &mut b, &mut entry_idx);
        emit_custom_genotype_obs(m, &mut b, ci + 1, &cg, &test_date, has_lab);
        b.wb(m, b'}');

        start_entry(m, &mut b, &mut entry_idx);
        emit_custom_phenotype_obs(m, &mut b, ci + 1, &cg, geno_ref, &test_date, has_lab);
        b.wb(m, b'}');

        ci += 1;
    }

    // 5. Deterministically expanded CPIC Therapeutic Implication Observations (genomics-reporting#3.0.0)
    let mut imp_num: u64 = 0;
    ti = 0;
    while ti < n_tested {
        let gi = at(&tested_genes, ti);
        let g = GENES.get(gi).ok_or(malformed("gene index"))?;
        let dip = tested_dips.get(ti).copied().unwrap_or(b"");
        let pheno = tested_phenos.get(ti).copied().unwrap_or(Phenotype::Indeterminate);
        let geno_ref = obs_base + ti * 2;

        for rule in alerts_for(gi, pheno) {
            imp_num += 1;
            start_entry(m, &mut b, &mut entry_idx);
            emit_therapeutic_implication_obs(m, &mut b, imp_num, g, dip, pheno, rule, geno_ref, &test_date, has_lab);
            b.wb(m, b'}');
        }

        ti += 1;
    }

    b.ws(m, b"]}");
    if let Some(ref shl) = p.shlink {
        b.ws(m, b",\"shlink\":");
        emit_shlink(m, &mut b, shl);
    }
    b.wb(m, b'}');

    if b.oom {
        Err(limit("out of memory"))
    } else {
        Ok(b.into_slice())
    }
}

pub fn write_conclusion_text<M: Mem>(
    m: &mut M,
    b: &mut Buf,
    total_tested: u64,
    total_alerts: u64,
    high_alerts: u64,
    mod_alerts: u64,
    low_alerts: u64,
) {
    b.wu(m, total_tested);
    b.ws(m, b" CPIC pharmacogenes analyzed; ");
    b.wu(m, total_alerts);
    b.ws(m, b" actionable CPIC drug-gene therapeutic implications (");
    b.wu(m, high_alerts);
    b.ws(m, b" high, ");
    b.wu(m, mod_alerts);
    b.ws(m, b" moderate, ");
    b.wu(m, low_alerts);
    b.ws(m, b" low).");
}

#[inline(never)]
fn emit_shlink<M: Mem>(m: &mut M, b: &mut Buf, shl: &ShLink) {
    b.ws(m, b"{\"url\":");
    b.wjstr(m, shl.url);
    b.ws(m, b",\"key\":");
    b.wjstr(m, shl.key);
    if let Some(exp) = shl.exp {
        b.ws(m, b",\"exp\":");
        b.wu(m, exp);
    }
    if let Some(fl) = shl.flag {
        b.ws(m, b",\"flag\":");
        b.wjstr(m, fl);
    }
    if let Some(lbl) = shl.label {
        b.ws(m, b",\"label\":");
        b.wjstr(m, lbl);
    }
    b.wb(m, b'}');
}

#[inline(never)]
fn start_entry<M: Mem>(m: &mut M, b: &mut Buf, idx: &mut usize) {
    if *idx > 0 {
        b.wb(m, b',');
    }
    b.ws(m, b"{\"fullUrl\":\"resource:");
    b.wu(m, *idx as u64);
    b.ws(m, b"\",\"resource\":");
    *idx += 1;
}

#[inline(never)]
fn emit_obs_meta<M: Mem>(m: &mut M, b: &mut Buf, profile: &[u8], derived: bool) {
    b.ws(m, b",\"meta\":{\"profile\":[\"");
    b.ws(m, profile);
    b.ws(m, b"\"]");
    if derived {
        b.ws(m, b",\"tag\":[");
        b.ws(m, CPIC_PROVENANCE_TAG_JSON);
        b.wb(m, b']');
    }
    b.wb(m, b'}');
}

#[inline(never)]
fn emit_obs_categories<M: Mem>(m: &mut M, b: &mut Buf) {
    b.ws(m, b",\"status\":\"final\",\"category\":[{\"coding\":[{\"system\":\"http://terminology.hl7.org/CodeSystem/observation-category\",\"code\":\"laboratory\",\"display\":\"Laboratory\"}]},{\"coding\":[{\"system\":\"http://terminology.hl7.org/CodeSystem/v2-0074\",\"code\":\"GE\",\"display\":\"Genetics\"}]}]");
}

#[inline(never)]
fn emit_obs_subject_date_perf<M: Mem>(m: &mut M, b: &mut Buf, test_date: &[u8; 10], has_lab: bool) {
    b.ws(m, b",\"subject\":{\"reference\":\"resource:0\"},\"effectiveDateTime\":\"");
    b.ws(m, test_date);
    b.wb(m, b'"');
    if has_lab {
        b.ws(m, b",\"performer\":[{\"reference\":\"resource:1\"}]");
    }
}

#[inline(never)]
#[allow(clippy::too_many_arguments)]
fn emit_obs_head<M: Mem>(
    m: &mut M,
    b: &mut Buf,
    prefix: &[u8],
    slug: &[u8],
    profile: &[u8],
    loinc_code: &[u8],
    loinc_display: &[u8],
    test_date: &[u8; 10],
    has_lab: bool,
    derived: bool,
) {
    b.ws(m, b"{\"resourceType\":\"Observation\",\"id\":\"");
    b.ws(m, prefix);
    b.ws(m, slug);
    b.wb(m, b'"');
    emit_obs_meta(m, b, profile, derived);
    emit_obs_categories(m, b);
    b.ws(m, b",\"code\":{\"coding\":[{\"system\":\"http://loinc.org\",\"code\":\"");
    b.ws(m, loinc_code);
    b.ws(m, b"\",\"display\":\"");
    b.ws(m, loinc_display);
    b.ws(m, b"\"}]}");
    emit_obs_subject_date_perf(m, b, test_date, has_lab);
}

#[inline(never)]
fn emit_gene_component<M: Mem>(m: &mut M, b: &mut Buf, g: &GeneDef) {
    b.ws(m, b"\"component\":[{\"code\":{\"coding\":[{\"system\":\"http://loinc.org\",\"code\":\"48018-6\",\"display\":\"Gene studied [ID]\"}]},\"valueCodeableConcept\":{\"coding\":[{\"system\":\"http://www.genenames.org\",\"code\":\"");
    b.ws(m, g.hgnc_id.as_bytes());
    b.ws(m, b"\",\"display\":\"");
    b.ws(m, g.hgnc_symbol.as_bytes());
    b.ws(m, b"\"}],\"text\":\"");
    b.ws(m, g.gene.as_bytes());
    b.ws(m, b"\"}}]");
}

#[inline(never)]
fn emit_genotype_obs<M: Mem>(
    m: &mut M,
    b: &mut Buf,
    g: &GeneDef,
    dip: &[u8],
    is_builtin: bool,
    test_date: &[u8; 10],
    has_lab: bool,
) {
    emit_obs_head(
        m,
        b,
        b"geno-",
        g.slug.as_bytes(),
        P_GENOTYPE,
        b"84413-4",
        b"Genotype display name",
        test_date,
        has_lab,
        false,
    );
    b.ws(m, b",\"valueCodeableConcept\":{");
    if is_builtin {
        b.ws(m, b"\"coding\":[{\"system\":\"https://cpicpgx.org/diplotype\",\"code\":\"");
        b.ws(m, g.gene.as_bytes());
        b.wb(m, b' ');
        b.ws(m, dip);
        b.ws(m, b"\",\"display\":\"");
        b.ws(m, g.gene.as_bytes());
        b.wb(m, b' ');
        b.ws(m, dip);
        b.ws(m, b"\"}],");
    }
    b.ws(m, b"\"text\":");
    b.wjstr(m, dip);
    b.ws(m, b"},");
    emit_gene_component(m, b, g);
    b.wb(m, b'}');
}

#[inline(never)]
fn emit_phenotype_obs<M: Mem>(
    m: &mut M,
    b: &mut Buf,
    g: &GeneDef,
    pheno: Phenotype,
    geno_ref: usize,
    test_date: &[u8; 10],
    has_lab: bool,
) {
    let pm = pheno.meta();
    emit_obs_head(
        m,
        b,
        b"pheno-",
        g.slug.as_bytes(),
        P_PHENOTYPE,
        b"53040-2",
        b"Genetic variation's effect on drug metabolism",
        test_date,
        has_lab,
        true,
    );
    b.ws(m, b",\"valueCodeableConcept\":{\"coding\":[{\"system\":\"http://loinc.org\",\"code\":\"");
    b.ws(m, pm.loinc_code.as_bytes());
    b.ws(m, b"\",\"display\":\"");
    b.ws(m, pm.loinc_display.as_bytes());
    b.ws(m, b"\"}],\"text\":\"");
    b.ws(m, pm.display.as_bytes());
    b.ws(m, b"\"},\"interpretation\":[{\"coding\":[{\"system\":\"http://terminology.hl7.org/CodeSystem/v3-ObservationInterpretation\",\"code\":\"");
    b.ws(m, pm.interp_code.as_bytes());
    b.ws(m, b"\",\"display\":\"");
    b.ws(m, pm.interp_display.as_bytes());
    b.ws(m, b"\"}]}],\"derivedFrom\":[{\"reference\":\"resource:");
    b.wu(m, geno_ref as u64);
    b.ws(m, b"\"}],");
    emit_gene_component(m, b, g);
    b.wb(m, b'}');
}

#[inline(never)]
fn emit_codeable_concept<M: Mem>(m: &mut M, b: &mut Buf, cc: &CodeableConcept) {
    b.wb(m, b'{');
    let has_coding = cc.ncodings > 0;
    if has_coding {
        b.ws(m, b"\"coding\":[");
        let mut i = 0;
        while i < cc.ncodings {
            if i > 0 {
                b.wb(m, b',');
            }
            let c = cc.codings.get(i).copied().unwrap_or(Coding::empty());
            b.wb(m, b'{');
            let mut need_comma = false;
            if let Some(sys) = c.system {
                b.ws(m, b"\"system\":");
                b.wjstr(m, sys);
                need_comma = true;
            }
            if let Some(code) = c.code {
                if need_comma {
                    b.wb(m, b',');
                }
                b.ws(m, b"\"code\":");
                b.wjstr(m, code);
                need_comma = true;
            }
            if let Some(disp) = c.display {
                if need_comma {
                    b.wb(m, b',');
                }
                b.ws(m, b"\"display\":");
                b.wjstr(m, disp);
            }
            b.wb(m, b'}');
            i += 1;
        }
        b.wb(m, b']');
    }
    if let Some(txt) = cc.text {
        if has_coding {
            b.wb(m, b',');
        }
        b.ws(m, b"\"text\":");
        b.wjstr(m, txt);
    }
    b.wb(m, b'}');
}

#[inline(never)]
fn emit_custom_gene_component<M: Mem>(m: &mut M, b: &mut Buf, cc: &CodeableConcept) {
    b.ws(m, b"\"component\":[{\"code\":{\"coding\":[{\"system\":\"http://loinc.org\",\"code\":\"48018-6\",\"display\":\"Gene studied [ID]\"}]},\"valueCodeableConcept\":");
    emit_codeable_concept(m, b, cc);
    b.ws(m, b"}]");
}

#[inline(never)]
#[allow(clippy::too_many_arguments)]
fn emit_custom_obs_head<M: Mem>(
    m: &mut M,
    b: &mut Buf,
    prefix: &[u8],
    custom_num: usize,
    profile: &[u8],
    loinc_code: &[u8],
    loinc_display: &[u8],
    test_date: &[u8; 10],
    has_lab: bool,
    derived: bool,
) {
    b.ws(m, b"{\"resourceType\":\"Observation\",\"id\":\"");
    b.ws(m, prefix);
    b.wu(m, custom_num as u64);
    b.wb(m, b'"');
    emit_obs_meta(m, b, profile, derived);
    emit_obs_categories(m, b);
    b.ws(m, b",\"code\":{\"coding\":[{\"system\":\"http://loinc.org\",\"code\":\"");
    b.ws(m, loinc_code);
    b.ws(m, b"\",\"display\":\"");
    b.ws(m, loinc_display);
    b.ws(m, b"\"}]}");
    emit_obs_subject_date_perf(m, b, test_date, has_lab);
}

#[inline(never)]
fn emit_custom_genotype_obs<M: Mem>(
    m: &mut M,
    b: &mut Buf,
    custom_num: usize,
    cg: &CustomGeneCall,
    test_date: &[u8; 10],
    has_lab: bool,
) {
    emit_custom_obs_head(
        m,
        b,
        b"geno-custom-",
        custom_num,
        P_GENOTYPE,
        b"84413-4",
        b"Genotype display name",
        test_date,
        has_lab,
        false,
    );
    b.ws(m, b",\"valueCodeableConcept\":{\"text\":");
    b.wjstr(m, cg.diplotype);
    b.ws(m, b"},");
    emit_custom_gene_component(m, b, &cg.gene);
    b.wb(m, b'}');
}

#[inline(never)]
fn emit_custom_phenotype_obs<M: Mem>(
    m: &mut M,
    b: &mut Buf,
    custom_num: usize,
    cg: &CustomGeneCall,
    geno_ref: usize,
    test_date: &[u8; 10],
    has_lab: bool,
) {
    let pm = Phenotype::Indeterminate.meta();
    emit_custom_obs_head(
        m,
        b,
        b"pheno-custom-",
        custom_num,
        P_PHENOTYPE,
        b"53040-2",
        b"Genetic variation's effect on drug metabolism",
        test_date,
        has_lab,
        true,
    );
    b.ws(m, b",\"valueCodeableConcept\":{\"coding\":[{\"system\":\"http://loinc.org\",\"code\":\"");
    b.ws(m, pm.loinc_code.as_bytes());
    b.ws(m, b"\",\"display\":\"");
    b.ws(m, pm.loinc_display.as_bytes());
    b.ws(m, b"\"}],\"text\":\"");
    b.ws(m, pm.display.as_bytes());
    b.ws(m, b"\"},\"interpretation\":[{\"coding\":[{\"system\":\"http://terminology.hl7.org/CodeSystem/v3-ObservationInterpretation\",\"code\":\"");
    b.ws(m, pm.interp_code.as_bytes());
    b.ws(m, b"\",\"display\":\"");
    b.ws(m, pm.interp_display.as_bytes());
    b.ws(m, b"\"}]}],\"derivedFrom\":[{\"reference\":\"resource:");
    b.wu(m, geno_ref as u64);
    b.ws(m, b"\"}],");
    emit_custom_gene_component(m, b, &cg.gene);
    b.wb(m, b'}');
}

#[inline(never)]
#[allow(clippy::too_many_arguments)]
fn emit_therapeutic_implication_obs<M: Mem>(
    m: &mut M,
    b: &mut Buf,
    imp_num: u64,
    g: &GeneDef,
    dip: &[u8],
    pheno: Phenotype,
    rule: &AlertRule,
    geno_ref: usize,
    test_date: &[u8; 10],
    has_lab: bool,
) {
    let pm = pheno.meta();
    let (sev_code, sev_disp) = rule.severity_interp();

    b.ws(m, b"{\"resourceType\":\"Observation\",\"id\":\"implication-");
    b.wu(m, imp_num);
    b.wb(m, b'"');
    emit_obs_meta(m, b, P_THERAPEUTIC_IMPLICATION, true);
    emit_obs_categories(m, b);
    b.ws(m, b",\"code\":{\"coding\":[{\"system\":\"http://hl7.org/fhir/uv/genomics-reporting/CodeSystem/tbd-codes-cs\",\"code\":\"therapeutic-implication\",\"display\":\"Therapeutic Implication\"}],\"text\":\"CPIC Drug-Gene Implication: ");
    b.ws(m, rule.drug.as_bytes());
    b.ws(m, b" / ");
    b.ws(m, g.gene.as_bytes());
    b.ws(m, b"\"}");
    emit_obs_subject_date_perf(m, b, test_date, has_lab);

    // Severity interpretation
    b.ws(m, b",\"interpretation\":[{\"coding\":[{\"system\":\"http://terminology.hl7.org/CodeSystem/v3-ObservationInterpretation\",\"code\":\"");
    b.ws(m, sev_code.as_bytes());
    b.ws(m, b"\",\"display\":\"");
    b.ws(m, sev_disp.as_bytes());
    b.ws(m, b"\"}],\"text\":\"");
    b.ws(m, rule.severity.as_bytes());
    b.ws(m, b"\"}]");

    // Notes: CPIC recommendation + immutable snapshot label, plus optional guideline URL
    b.ws(m, b",\"note\":[{\"text\":\"Recommendation: ");
    b.ws(m, rule.recommendation.as_bytes());
    b.ws(m, CPIC_SNAPSHOT_NOTE);
    b.ws(m, b"\"}");
    if !rule.guideline_url.is_empty() {
        b.ws(m, b",{\"text\":\"CPIC Guideline: https://cpicpgx.org/guidelines/");
        b.ws(m, rule.guideline_url.as_bytes());
        b.ws(m, b"\"}");
    }
    b.wb(m, b']');

    // derivedFrom -> primary genotype Observation
    b.ws(m, b",\"derivedFrom\":[{\"reference\":\"resource:");
    b.wu(m, geno_ref as u64);
    b.ws(m, b"\"}]");

    // Components: 1) therapeutic-implication, 2) medication-assessed (RxNorm), 3) conclusion-string
    b.ws(m, b",\"component\":[{\"code\":{\"coding\":[{\"system\":\"http://hl7.org/fhir/uv/genomics-reporting/CodeSystem/tbd-codes-cs\",\"code\":\"therapeutic-implication\",\"display\":\"Therapeutic Implication\"}]},\"valueCodeableConcept\":{\"coding\":[{\"system\":\"http://loinc.org\",\"code\":\"");
    b.ws(m, pm.loinc_code.as_bytes());
    b.ws(m, b"\",\"display\":\"");
    b.ws(m, pm.loinc_display.as_bytes());
    b.ws(m, b"\"}],\"text\":\"");
    b.ws(m, g.gene.as_bytes());
    b.wb(m, b' ');
    b.ws(m, dip);
    b.ws(m, b" (");
    b.ws(m, pm.display.as_bytes());
    b.ws(m, b"): ");
    b.ws(m, rule.implication.as_bytes());
    b.ws(m, b"\"}},{\"code\":{\"coding\":[{\"system\":\"http://loinc.org\",\"code\":\"51963-7\",\"display\":\"Medication assessed [ID]\"}]},\"valueCodeableConcept\":{\"coding\":[{\"system\":\"http://www.nlm.nih.gov/research/umls/rxnorm\",\"code\":\"");
    b.ws(m, rule.rxnorm.as_bytes());
    b.ws(m, b"\",\"display\":\"");
    b.ws(m, rule.drug.as_bytes());
    b.ws(m, b"\"}],\"text\":\"");
    b.ws(m, rule.drug.as_bytes());
    b.ws(m, b"\"}},{\"code\":{\"coding\":[{\"system\":\"http://hl7.org/fhir/uv/genomics-reporting/CodeSystem/tbd-codes-cs\",\"code\":\"conclusion-string\",\"display\":\"Conclusion Text\"}]},\"valueString\":\"");
    b.ws(m, rule.recommendation.as_bytes());
    b.ws(m, b"\"}]}");
}
