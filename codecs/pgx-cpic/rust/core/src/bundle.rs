//! Deterministic FHIR R4 Genomics Reporting Bundle + CPIC DetectedIssue JSON renderer.
//! Zero floats, zero panics, fixed key order.

use crate::cpic::{alerts_for, AlertRule, GeneDef, Phenotype, GENES, NUM_GENES};
use crate::util::*;
use crate::wire::{CodeableConcept, Coding, CustomGeneCall, Panel, ShLink};

const CPIC_DERIVED_META: &[u8] = b",\"meta\":{\"tag\":[{\"system\":\"https://lab.smarthealth.cards/CodeSystem/codec-provenance\",\"code\":\"codec-derived\",\"display\":\"Synthesized by deterministic WASM codec from CPIC guideline snapshot\"}]}";
const CPIC_SNAPSHOT_NOTE: &[u8] = b" [CPIC guideline snapshot 2026-03 (immutable codec table)]";

pub fn render_bundle<M: Mem>(m: &mut M, p: &Panel) -> R<&'static [u8]> {
    let mut b = Buf::new(m, 8192)?;
    let mut test_date = [0u8; 10];
    fmt_ymd(p.test_days, &mut test_date);

    let has_lab = p.lab_name.is_some();
    let report_idx: usize = if has_lab { 2 } else { 1 };
    let obs_base: usize = report_idx + 1;

    // Collect tested genes in canonical order 0..14 and compute alert summary counts.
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

    if p.shlink.is_some() {
        b.ws(m, b"{\"bundle\":");
    }
    b.ws(m, b"{\"resourceType\":\"Bundle\",\"type\":\"collection\",\"entry\":[");
    let mut entry_idx: usize = 0;

    // 1. Patient (resource:0, id "0")
    start_entry(m, &mut b, &mut entry_idx);
    b.ws(m, b"{\"resourceType\":\"Patient\",\"id\":\"0\"");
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
        b.ws(m, b"{\"resourceType\":\"Organization\",\"id\":\"1\",\"name\":");
        b.wjstr(m, lab);
        b.ws(m, b"}}");
    }

    // 3. DiagnosticReport (id "pgx-report", LOINC 51969-4 Genetic analysis report)
    start_entry(m, &mut b, &mut entry_idx);
    b.ws(m, b"{\"resourceType\":\"DiagnosticReport\",\"id\":\"pgx-report\",\"status\":\"final\"");
    b.ws(m, b",\"category\":[{\"coding\":[{\"system\":\"http://terminology.hl7.org/CodeSystem/v2-0074\",\"code\":\"GE\",\"display\":\"Genetics\"}]}]");
    b.ws(m, b",\"code\":{\"coding\":[{\"system\":\"http://loinc.org\",\"code\":\"51969-4\",\"display\":\"Genetic analysis report\"}],\"text\":\"CPIC Pharmacogenomics Diplotype Panel\"}");
    b.ws(m, b",\"subject\":{\"reference\":\"resource:0\"}");
    b.ws(m, b",\"effectiveDateTime\":\"");
    b.ws(m, &test_date);
    b.wb(m, b'"');
    if has_lab {
        b.ws(m, b",\"performer\":[{\"reference\":\"resource:1\"}]");
    }
    let total_tested = n_tested + p.custom_len;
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
    b.ws(m, b"],\"conclusion\":\"");
    b.wu(m, total_tested as u64);
    b.ws(m, b" CPIC pharmacogenes analyzed; ");
    let total_alerts = high_alerts + mod_alerts + low_alerts;
    b.wu(m, total_alerts);
    b.ws(m, b" actionable CPIC drug-gene alerts (");
    b.wu(m, high_alerts);
    b.ws(m, b" high, ");
    b.wu(m, mod_alerts);
    b.ws(m, b" moderate, ");
    b.wu(m, low_alerts);
    b.ws(m, b" low).\"}}");

    // 4. Per-gene Genotype & Predicted Phenotype Observations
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

    // 4b. Custom escaped genes (Genotype + Indeterminate Phenotype, 0 derived CPIC alerts)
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

    // 5. Deterministically expanded CPIC DetectedIssue clinical drug-safety alerts
    let mut alert_num: u64 = 0;
    ti = 0;
    while ti < n_tested {
        let gi = at(&tested_genes, ti);
        let g = GENES.get(gi).ok_or(malformed("gene index"))?;
        let dip = tested_dips.get(ti).copied().unwrap_or(b"");
        let pheno = tested_phenos.get(ti).copied().unwrap_or(Phenotype::Indeterminate);
        let geno_ref = obs_base + ti * 2;
        let pheno_ref = geno_ref + 1;

        for rule in alerts_for(gi, pheno) {
            alert_num += 1;
            start_entry(m, &mut b, &mut entry_idx);
            emit_detected_issue(m, &mut b, alert_num, g, dip, pheno, rule, geno_ref, pheno_ref, &test_date);
            b.wb(m, b'}');
        }

        ti += 1;
    }

    b.ws(m, b"]}");
    if let Some(ref shl) = p.shlink {
        b.ws(m, b",\"shlink\":");
        emit_shlink(m, &mut b, shl);
        b.wb(m, b'}');
    }
    if b.oom {
        Err(limit("out of memory"))
    } else {
        Ok(b.into_slice())
    }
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
#[allow(clippy::too_many_arguments)]
fn emit_obs_head<M: Mem>(
    m: &mut M,
    b: &mut Buf,
    prefix: &[u8],
    slug: &[u8],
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
    if derived {
        b.ws(m, CPIC_DERIVED_META);
    }
    b.ws(m, b",\"status\":\"final\",\"category\":[{\"coding\":[{\"system\":\"http://terminology.hl7.org/CodeSystem/observation-category\",\"code\":\"laboratory\",\"display\":\"Laboratory\"}]},{\"coding\":[{\"system\":\"http://terminology.hl7.org/CodeSystem/v2-0074\",\"code\":\"GE\",\"display\":\"Genetics\"}]}],\"code\":{\"coding\":[{\"system\":\"http://loinc.org\",\"code\":\"");
    b.ws(m, loinc_code);
    b.ws(m, b"\",\"display\":\"");
    b.ws(m, loinc_display);
    b.ws(m, b"\"}]},\"subject\":{\"reference\":\"resource:0\"},\"effectiveDateTime\":\"");
    b.ws(m, test_date);
    b.wb(m, b'"');
    if has_lab {
        b.ws(m, b",\"performer\":[{\"reference\":\"resource:1\"}]");
    }
}

#[inline(never)]
fn emit_gene_component<M: Mem>(m: &mut M, b: &mut Buf, g: &GeneDef) {
    b.ws(m, b"\"component\":[{\"code\":{\"coding\":[{\"system\":\"http://loinc.org\",\"code\":\"48018-6\",\"display\":\"Gene studied [ID]\"}]},\"valueCodeableConcept\":{\"coding\":[{\"system\":\"http://www.genenames.org/geneId\",\"code\":\"");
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
    emit_obs_head(m, b, b"geno-", g.slug.as_bytes(), b"84413-4", b"Genotype display name", test_date, has_lab, false);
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
    emit_obs_head(m, b, b"pheno-", g.slug.as_bytes(), b"53040-2", b"Genetic variant interpretation", test_date, has_lab, true);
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
fn emit_custom_obs_head<M: Mem>(
    m: &mut M,
    b: &mut Buf,
    prefix: &[u8],
    custom_num: usize,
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
    if derived {
        b.ws(m, CPIC_DERIVED_META);
    }
    b.ws(m, b",\"status\":\"final\",\"category\":[{\"coding\":[{\"system\":\"http://terminology.hl7.org/CodeSystem/observation-category\",\"code\":\"laboratory\",\"display\":\"Laboratory\"}]},{\"coding\":[{\"system\":\"http://terminology.hl7.org/CodeSystem/v2-0074\",\"code\":\"GE\",\"display\":\"Genetics\"}]}],\"code\":{\"coding\":[{\"system\":\"http://loinc.org\",\"code\":\"");
    b.ws(m, loinc_code);
    b.ws(m, b"\",\"display\":\"");
    b.ws(m, loinc_display);
    b.ws(m, b"\"}]},\"subject\":{\"reference\":\"resource:0\"},\"effectiveDateTime\":\"");
    b.ws(m, test_date);
    b.wb(m, b'"');
    if has_lab {
        b.ws(m, b",\"performer\":[{\"reference\":\"resource:1\"}]");
    }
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
    emit_custom_obs_head(m, b, b"geno-custom-", custom_num, b"84413-4", b"Genotype display name", test_date, has_lab, false);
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
    emit_custom_obs_head(m, b, b"pheno-custom-", custom_num, b"53040-2", b"Genetic variant interpretation", test_date, has_lab, true);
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
fn emit_detected_issue<M: Mem>(
    m: &mut M,
    b: &mut Buf,
    alert_num: u64,
    g: &GeneDef,
    dip: &[u8],
    pheno: Phenotype,
    rule: &AlertRule,
    geno_ref: usize,
    pheno_ref: usize,
    test_date: &[u8; 10],
) {
    let pm = pheno.meta();
    b.ws(m, b"{\"resourceType\":\"DetectedIssue\",\"id\":\"alert-");
    b.wu(m, alert_num);
    b.wb(m, b'"');
    b.ws(m, CPIC_DERIVED_META);
    b.ws(m, b",\"status\":\"final\",\"code\":{\"coding\":[{\"system\":\"http://terminology.hl7.org/CodeSystem/v3-ActCode\",\"code\":\"DRG\",\"display\":\"Drug-Gene Interaction\"}],\"text\":\"CPIC Drug-Gene Alert: ");
    b.ws(m, rule.drug.as_bytes());
    b.ws(m, b" / ");
    b.ws(m, g.gene.as_bytes());
    b.ws(m, b"\"},\"severity\":\"");
    b.ws(m, rule.severity.as_bytes());
    b.ws(m, b"\",\"patient\":{\"reference\":\"resource:0\"},\"identifiedDateTime\":\"");
    b.ws(m, test_date);
    b.ws(m, b"\",\"implicated\":[{\"display\":\"");
    b.ws(m, rule.drug.as_bytes());
    b.ws(m, b" (RxNorm:");
    b.ws(m, rule.rxnorm.as_bytes());
    b.ws(m, b")\"}],\"evidence\":[{\"code\":[{\"coding\":[{\"system\":\"http://www.genenames.org/geneId\",\"code\":\"");
    b.ws(m, g.hgnc_id.as_bytes());
    b.ws(m, b"\",\"display\":\"");
    b.ws(m, g.hgnc_symbol.as_bytes());
    b.ws(m, b"\"}],\"text\":\"");
    b.ws(m, g.gene.as_bytes());
    b.wb(m, b' ');
    b.ws(m, dip);
    b.ws(m, b" (");
    b.ws(m, pm.display.as_bytes());
    b.ws(m, b")\"},{\"coding\":[{\"system\":\"http://www.nlm.nih.gov/research/umls/rxnorm\",\"code\":\"");
    b.ws(m, rule.rxnorm.as_bytes());
    b.ws(m, b"\",\"display\":\"");
    b.ws(m, rule.drug.as_bytes());
    b.ws(m, b"\"}],\"text\":\"");
    b.ws(m, rule.drug.as_bytes());
    b.ws(m, b"\"}],\"detail\":[{\"reference\":\"resource:");
    b.wu(m, geno_ref as u64);
    b.ws(m, b"\"},{\"reference\":\"resource:");
    b.wu(m, pheno_ref as u64);
    b.ws(m, b"\"}]}],\"detail\":\"");
    b.ws(m, g.gene.as_bytes());
    b.wb(m, b' ');
    b.ws(m, dip);
    b.ws(m, b" (");
    b.ws(m, pm.display.as_bytes());
    b.ws(m, b"): ");
    b.ws(m, rule.implication.as_bytes());
    b.ws(m, b" Recommendation: ");
    b.ws(m, rule.recommendation.as_bytes());
    b.ws(m, CPIC_SNAPSHOT_NOTE);
    b.ws(m, b"\",\"reference\":\"https://cpicpgx.org/guidelines/");
    b.ws(m, rule.guideline_url.as_bytes());
    b.ws(m, b"\",\"mitigation\":[{\"action\":{\"text\":\"");
    b.ws(m, rule.recommendation.as_bytes());
    b.ws(m, b"\"}}]}");
}
