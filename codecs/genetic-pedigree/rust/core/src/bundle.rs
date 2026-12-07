//! Deterministic FHIR R4 `collection` `Bundle` and canonical card-contents envelope
//! (`{"bundle":<Bundle>}` or `{"bundle":<Bundle>,"shlink":<ShLink>}`) emitter for
//! `genetic-pedigree`, conforming to `Shc2GeneticPedigree*` closed profiles.
//!
//! Uses strict sequential `resource:N` `fullUrl`s and references everywhere.

use crate::model::*;
use crate::tables::*;
use shc2_codec_kit::fhir_bundle::emit_card_contents_with_shl;
use shc2_codec_kit::mem::*;

pub const EXT_BASE: &[u8] = b"https://lab.smarthealth.cards/StructureDefinition/";
pub const P_BUNDLE: &[u8] = b"https://lab.smarthealth.cards/StructureDefinition/shc2-genetic-pedigree-bundle";
pub const P_PATIENT: &[u8] = b"https://lab.smarthealth.cards/StructureDefinition/shc2-genetic-pedigree-patient";
pub const P_PRACTITIONER: &[u8] = b"https://lab.smarthealth.cards/StructureDefinition/shc2-genetic-pedigree-practitioner";
pub const P_ORGANIZATION: &[u8] = b"https://lab.smarthealth.cards/StructureDefinition/shc2-genetic-pedigree-organization";
pub const P_GROUP: &[u8] = b"https://lab.smarthealth.cards/StructureDefinition/shc2-genetic-pedigree-group";
pub const P_CONDITION: &[u8] = b"https://lab.smarthealth.cards/StructureDefinition/shc2-genetic-pedigree-condition";
pub const P_VARIANT: &[u8] = b"https://lab.smarthealth.cards/StructureDefinition/shc2-genetic-pedigree-variant";
pub const P_FMH: &[u8] = b"https://lab.smarthealth.cards/StructureDefinition/shc2-genetic-pedigree-family-member-history";

const SNOMED_SYS: &[u8] = b"http://snomed.info/sct";
const LOINC_SYS: &[u8] = b"http://loinc.org";
const HGNC_SYS: &[u8] = b"http://www.genenames.org/geneId";
const ROLE_SYS: &[u8] = b"http://terminology.hl7.org/CodeSystem/v3-RoleCode";
const GENDER_SYS: &[u8] = b"http://hl7.org/fhir/administrative-gender";
const UCUM_SYS: &[u8] = b"http://unitsofmeasure.org";

fn write_meta_profile<M: Mem>(m: &mut M, out: &mut Buf, profile: &[u8]) {
    out.ws(m, b",\"meta\":{\"profile\":[");
    out.wjstr(m, profile);
    out.ws(m, b"]}");
}

fn write_iso_date<M: Mem>(m: &mut M, out: &mut Buf, days: u16) {
    let (y, mo, d) = days1900_to_civil(days);
    if out.u_pad4(m, y).is_err() {
        out.oom = true;
    }
    out.wb(m, b'-');
    if out.u_pad2(m, mo).is_err() {
        out.oom = true;
    }
    out.wb(m, b'-');
    if out.u_pad2(m, d).is_err() {
        out.oom = true;
    }
}

fn write_ext_prefix<M: Mem>(m: &mut M, out: &mut Buf, first: &mut bool, suffix: &[u8]) {
    if !*first {
        out.wb(m, b',');
    }
    *first = false;
    out.ws(m, b"{\"url\":\"");
    out.ws(m, EXT_BASE);
    out.ws(m, suffix);
    out.ws(m, b"\",");
}

fn write_ext_int<M: Mem>(m: &mut M, out: &mut Buf, first: &mut bool, suffix: &[u8], val: u64) {
    write_ext_prefix(m, out, first, suffix);
    out.ws(m, b"\"valueInteger\":");
    out.wu(m, val);
    out.wb(m, b'}');
}

fn write_ext_bool<M: Mem>(m: &mut M, out: &mut Buf, first: &mut bool, suffix: &[u8], val: bool) {
    write_ext_prefix(m, out, first, suffix);
    out.ws(m, if val { b"\"valueBoolean\":true}" } else { b"\"valueBoolean\":false}" });
}

fn write_ext_str<M: Mem>(m: &mut M, out: &mut Buf, first: &mut bool, suffix: &[u8], val: &[u8]) {
    write_ext_prefix(m, out, first, suffix);
    out.ws(m, b"\"valueString\":");
    out.wjstr(m, val);
    out.wb(m, b'}');
}

fn write_ext_ref<M: Mem>(m: &mut M, out: &mut Buf, first: &mut bool, suffix: &[u8], idx: usize) {
    write_ext_prefix(m, out, first, suffix);
    out.ws(m, b"\"valueReference\":{\"reference\":\"resource:");
    out.wu(m, idx as u64);
    out.ws(m, b"\"}}");
}

fn write_age_quantity<M: Mem>(m: &mut M, out: &mut Buf, age_years: u8) {
    out.ws(m, b"{\"value\":");
    out.wu(m, age_years as u64);
    out.ws(m, b",\"unit\":\"yr\",\"system\":\"");
    out.ws(m, UCUM_SYS);
    out.ws(m, b"\",\"code\":\"a\"}");
}

fn cc_summary<'a>(text: &'a Buf, codings: &Av<Coding>, cc: CustomCc) -> &'a [u8] {
    if cc.has_text {
        return text.slice_ref(cc.text);
    }
    if cc.coding_len > 0 {
        let c = codings.get(cc.coding_start as usize);
        if c.has_display {
            return text.slice_ref(c.display);
        }
        if c.has_code {
            return text.slice_ref(c.code);
        }
        if c.has_system {
            return text.slice_ref(c.system);
        }
    }
    b"Custom"
}

/// Format raw UTF-8 text of the deterministic `FamilyMemberHistory.note[].text` for a variant.
pub fn format_variant_note_raw<M: Mem>(
    m: &mut M,
    out: &mut Buf,
    text: &Buf,
    codings: &Av<Coding>,
    var: &GeneticVariant,
) {
    out.ws(m, b"Genetic finding: ");
    if var.gene_code < GENE_ESCAPE {
        if let Some(gs) = GENES.get(var.gene_code as usize) {
            out.ws(m, gs.symbol);
            out.ws(m, b" (");
            out.ws(m, gs.hgnc_id);
            out.wb(m, b')');
        }
    } else {
        out.ws(m, text.slice_ref(var.custom_gene));
        if var.has_custom_hgnc {
            out.ws(m, b" (");
            out.ws(m, text.slice_ref(var.custom_hgnc));
            out.wb(m, b')');
        }
    }
    if var.has_variant {
        out.wb(m, b' ');
        out.ws(m, text.slice_ref(var.variant));
    }
    if var.status == STATUS_CUSTOM {
        out.ws(m, b" - ");
        out.ws(m, cc_summary(text, codings, var.status_cc));
    } else if let Some(st) = VARIANT_STATUSES.get(var.status as usize) {
        out.ws(m, b" - ");
        out.ws(m, st.slug);
    }
}

#[inline(never)]
fn write_custom_cc<M: Mem>(
    m: &mut M,
    out: &mut Buf,
    text: &Buf,
    codings: &Av<Coding>,
    cc: CustomCc,
) {
    out.wb(m, b'{');
    let mut comma = false;
    let n = cc.coding_len as usize;
    if n > 0 {
        out.ws(m, b"\"coding\":[");
        let start = cc.coding_start as usize;
        let mut i = 0usize;
        while i < n {
            if i > 0 {
                out.wb(m, b',');
            }
            let c = codings.get(start + i);
            out.wb(m, b'{');
            let mut cf = false;
            if c.has_system {
                out.ws(m, b"\"system\":");
                out.wjstr(m, text.slice_ref(c.system));
                cf = true;
            }
            if c.has_code {
                if cf {
                    out.wb(m, b',');
                }
                out.ws(m, b"\"code\":");
                out.wjstr(m, text.slice_ref(c.code));
                cf = true;
            }
            if c.has_display {
                if cf {
                    out.wb(m, b',');
                }
                out.ws(m, b"\"display\":");
                out.wjstr(m, text.slice_ref(c.display));
            }
            out.wb(m, b'}');
            i += 1;
        }
        out.wb(m, b']');
        comma = true;
    }
    if cc.has_text {
        if comma {
            out.wb(m, b',');
        }
        out.ws(m, b"\"text\":");
        out.wjstr(m, text.slice_ref(cc.text));
    }
    out.wb(m, b'}');
}

fn write_condition_code<M: Mem>(
    m: &mut M,
    out: &mut Buf,
    text: &Buf,
    codings: &Av<Coding>,
    cond: &PedigreeCondition,
) {
    if cond.condition == COND_CUSTOM {
        write_custom_cc(m, out, text, codings, cond.condition_cc);
        return;
    }
    out.wb(m, b'{');
    if cond.condition == COND_OTHER {
        out.ws(m, b"\"text\":");
        out.wjstr(m, text.slice_ref(cond.custom_label));
    } else if let Some(spec) = CONDITIONS.get(cond.condition as usize) {
        out.ws(m, b"\"coding\":[{\"system\":\"");
        out.ws(m, SNOMED_SYS);
        out.ws(m, b"\",\"code\":");
        out.wjstr(m, spec.snomed_code);
        out.ws(m, b",\"display\":");
        out.wjstr(m, spec.snomed_display);
        out.ws(m, b"}]");
        if cond.has_custom_label {
            out.ws(m, b",\"text\":");
            out.wjstr(m, text.slice_ref(cond.custom_label));
        }
    }
    out.wb(m, b'}');
}

fn write_graph_extensions<M: Mem>(
    m: &mut M,
    out: &mut Buf,
    first: &mut bool,
    idx: usize,
    mem: &PedigreeMember,
) {
    write_ext_int(m, out, first, b"pedigree-member-index", idx as u64);
    if mem.has_mother {
        write_ext_int(m, out, first, b"pedigree-mother-index", mem.mother_index as u64);
    }
    if mem.has_father {
        write_ext_int(m, out, first, b"pedigree-father-index", mem.father_index as u64);
    }
    if mem.adopted {
        write_ext_bool(m, out, first, b"pedigree-adopted", true);
    }
    if mem.twin_group > 0 {
        write_ext_int(m, out, first, b"pedigree-twin-group", mem.twin_group as u64);
        if mem.monozygotic {
            write_ext_bool(m, out, first, b"pedigree-monozygotic", true);
        }
    }
    if mem.has_consang {
        write_ext_int(
            m,
            out,
            first,
            b"pedigree-consanguineous-partner-index",
            mem.consang_partner_index as u64,
        );
    }
}

pub fn format_member_name_raw<M: Mem>(m: &mut M, out: &mut Buf, text: &Buf, mem: &PedigreeMember) {
    let mut need_sp = false;
    let mut g = 0usize;
    while g < mem.given_len as usize {
        if need_sp {
            out.wb(m, b' ');
        }
        out.ws(m, text.slice_ref(at(&mem.given, g)));
        need_sp = true;
        g += 1;
    }
    if mem.has_family {
        if need_sp {
            out.wb(m, b' ');
        }
        out.ws(m, text.slice_ref(mem.family));
    }
}

fn write_member_formatted_name<M: Mem>(m: &mut M, out: &mut Buf, text: &Buf, mem: &PedigreeMember) {
    out.wb(m, b'"');
    let mut need_sp = false;
    let mut g = 0usize;
    while g < mem.given_len as usize {
        if need_sp {
            out.wb(m, b' ');
        }
        let s = text.slice_ref(at(&mem.given, g));
        write_jstr_inner(m, out, s);
        need_sp = true;
        g += 1;
    }
    if mem.has_family {
        if need_sp {
            out.wb(m, b' ');
        }
        write_jstr_inner(m, out, text.slice_ref(mem.family));
    }
    out.wb(m, b'"');
}

fn write_jstr_inner<M: Mem>(m: &mut M, out: &mut Buf, xs: &[u8]) {
    for &c in xs {
        match c {
            b'"' => out.ws(m, b"\\\""),
            b'\\' => out.ws(m, b"\\\\"),
            0x08 => out.ws(m, b"\\b"),
            0x0c => out.ws(m, b"\\f"),
            b'\n' => out.ws(m, b"\\n"),
            b'\r' => out.ws(m, b"\\r"),
            b'\t' => out.ws(m, b"\\t"),
            0..=0x1f => {}
            _ => out.wb(m, c),
        }
    }
}

fn emit_proband_patient<M: Mem>(m: &mut M, out: &mut Buf, ped: &Pedigree, p: &PedigreeMember) {
    out.ws(m, b"{\"fullUrl\":\"resource:0\",\"resource\":{\"resourceType\":\"Patient\",\"id\":\"0\"");
    write_meta_profile(m, out, P_PATIENT);

    // Extensions on Patient for exact proband pedigree metadata & adjacency graph
    out.ws(m, b",\"extension\":[");
    let mut first = true;
    write_graph_extensions(m, out, &mut first, 0, p);
    if p.has_id {
        write_ext_str(m, out, &mut first, b"pedigree-member-id", ped.text.slice_ref(p.id));
    }
    if p.has_display_label {
        write_ext_str(
            m,
            out,
            &mut first,
            b"pedigree-display-label",
            ped.text.slice_ref(p.display_label),
        );
    }
    if p.has_age_years {
        write_ext_prefix(m, out, &mut first, b"pedigree-age-years");
        out.ws(m, b"\"valueQuantity\":");
        write_age_quantity(m, out, p.age_years);
        out.wb(m, b'}');
    }
    out.wb(m, b']');

    if p.has_family || p.given_len > 0 {
        out.ws(m, b",\"name\":[{");
        let mut nf = true;
        if p.has_family {
            out.ws(m, b"\"family\":");
            out.wjstr(m, ped.text.slice_ref(p.family));
            nf = false;
        }
        if p.given_len > 0 {
            if !nf {
                out.wb(m, b',');
            }
            out.ws(m, b"\"given\":[");
            let mut g = 0usize;
            while g < p.given_len as usize {
                if g > 0 {
                    out.wb(m, b',');
                }
                out.wjstr(m, ped.text.slice_ref(at(&p.given, g)));
                g += 1;
            }
            out.wb(m, b']');
        }
        out.ws(m, b"}]");
    }

    out.ws(m, b",\"gender\":");
    if let Some(&sx) = SEX_NAMES.get(p.sex as usize) {
        out.wjstr(m, sx);
    }

    if p.has_birth_year {
        out.ws(m, b",\"birthDate\":\"");
        out.wu(m, p.birth_year as u64);
        out.wb(m, b'"');
    }

    if p.vital_status == VITAL_LIVING {
        out.ws(m, b",\"deceasedBoolean\":false");
    } else if p.vital_status == VITAL_DECEASED {
        if p.has_deceased_year {
            out.ws(m, b",\"deceasedDateTime\":\"");
            out.wu(m, p.deceased_year as u64);
            out.wb(m, b'"');
        } else {
            out.ws(m, b",\"deceasedBoolean\":true");
        }
    }

    out.ws(m, b"}}");
}

fn emit_proband_condition<M: Mem>(
    m: &mut M,
    out: &mut Buf,
    ped: &Pedigree,
    res_idx: usize,
    cond_ord: usize,
    cond: &PedigreeCondition,
) {
    out.ws(m, b",{\"fullUrl\":\"resource:");
    out.wu(m, res_idx as u64);
    out.ws(m, b"\",\"resource\":{\"resourceType\":\"Condition\",\"id\":\"proband-cond-");
    out.wu(m, (cond_ord + 1) as u64);
    out.wb(m, b'"');
    write_meta_profile(m, out, P_CONDITION);
    if cond.contributed_to_death {
        out.ws(m, b",\"extension\":[{\"url\":\"");
        out.ws(m, EXT_BASE);
        out.ws(m, b"pedigree-contributed-to-death\",\"valueBoolean\":true}]");
    }
    let clin_code = COND_CLIN_CODES
        .get(cond.clinical_status as usize)
        .copied()
        .unwrap_or(b"active");
    out.ws(
        m,
        b",\"clinicalStatus\":{\"coding\":[{\"system\":\"http://terminology.hl7.org/CodeSystem/condition-clinical\",\"code\":",
    );
    out.wjstr(m, clin_code);
    out.ws(
        m,
        b"}]},\"verificationStatus\":{\"coding\":[{\"system\":\"http://terminology.hl7.org/CodeSystem/condition-ver-status\",\"code\":\"confirmed\"}]},\"code\":",
    );
    write_condition_code(m, out, &ped.text, &ped.codings, cond);
    out.ws(m, b",\"subject\":{\"reference\":\"resource:0\"}");
    if cond.has_onset_age {
        out.ws(m, b",\"onsetAge\":");
        write_age_quantity(m, out, cond.onset_age);
    }
    if ped.has_recorded_date {
        out.ws(m, b",\"recordedDate\":\"");
        write_iso_date(m, out, ped.recorded_days);
        out.wb(m, b'"');
    }
    out.ws(m, b"}}");
}

fn emit_proband_variant<M: Mem>(
    m: &mut M,
    out: &mut Buf,
    ped: &Pedigree,
    res_idx: usize,
    var_ord: usize,
    var: &GeneticVariant,
    prac_idx: Option<usize>,
) {
    out.ws(m, b",{\"fullUrl\":\"resource:");
    out.wu(m, res_idx as u64);
    out.ws(m, b"\",\"resource\":{\"resourceType\":\"Observation\",\"id\":\"proband-var-");
    out.wu(m, (var_ord + 1) as u64);
    out.wb(m, b'"');
    write_meta_profile(m, out, P_VARIANT);
    out.ws(
        m,
        b",\"status\":\"final\",\"category\":[{\"coding\":[{\"system\":\"http://terminology.hl7.org/CodeSystem/observation-category\",\"code\":\"laboratory\",\"display\":\"Laboratory\"}]},{\"coding\":[{\"system\":\"http://terminology.hl7.org/CodeSystem/v2-0074\",\"code\":\"GE\",\"display\":\"Genetics\"}]}],\"code\":{\"coding\":[{\"system\":\"",
    );
    out.ws(m, LOINC_SYS);
    out.ws(
        m,
        b"\",\"code\":\"69548-6\",\"display\":\"Genetic variant assessment\"}]},\"subject\":{\"reference\":\"resource:0\"}",
    );
    if ped.has_recorded_date {
        out.ws(m, b",\"effectiveDateTime\":\"");
        write_iso_date(m, out, ped.recorded_days);
        out.wb(m, b'"');
    }
    if let Some(pi) = prac_idx {
        out.ws(m, b",\"performer\":[{\"reference\":\"resource:");
        out.wu(m, pi as u64);
        out.ws(m, b"\"}]");
    }

    if var.status != STATUS_CUSTOM {
        if let Some(st) = VARIANT_STATUSES.get(var.status as usize) {
            out.ws(m, b",\"valueCodeableConcept\":{\"coding\":[{\"system\":\"");
            out.ws(m, LOINC_SYS);
            out.ws(m, b"\",\"code\":");
            out.wjstr(m, st.present_code);
            out.ws(m, b",\"display\":");
            out.wjstr(m, st.present_display);
            out.ws(m, b"}]}");
        }
    }

    out.ws(m, b",\"component\":[{\"code\":{\"coding\":[{\"system\":\"");
    out.ws(m, LOINC_SYS);
    out.ws(m, b"\",\"code\":\"48018-6\",\"display\":\"Gene studied [ID]\"}]},\"valueCodeableConcept\":{");
    if var.gene_code < GENE_ESCAPE {
        if let Some(gs) = GENES.get(var.gene_code as usize) {
            out.ws(m, b"\"coding\":[{\"system\":\"");
            out.ws(m, HGNC_SYS);
            out.ws(m, b"\",\"code\":");
            out.wjstr(m, gs.hgnc_id);
            out.ws(m, b",\"display\":");
            out.wjstr(m, gs.symbol);
            out.ws(m, b"}],\"text\":");
            out.wjstr(m, gs.symbol);
        }
    } else if var.has_custom_hgnc {
        let sym = ped.text.slice_ref(var.custom_gene);
        let hgnc = ped.text.slice_ref(var.custom_hgnc);
        out.ws(m, b"\"coding\":[{\"system\":\"");
        out.ws(m, HGNC_SYS);
        out.ws(m, b"\",\"code\":");
        out.wjstr(m, hgnc);
        out.ws(m, b",\"display\":");
        out.wjstr(m, sym);
        out.ws(m, b"}],\"text\":");
        out.wjstr(m, sym);
    } else {
        out.ws(m, b"\"text\":");
        out.wjstr(m, ped.text.slice_ref(var.custom_gene));
    }
    out.ws(m, b"}},{\"code\":{\"coding\":[{\"system\":\"");
    out.ws(m, LOINC_SYS);
    out.ws(
        m,
        b"\",\"code\":\"53037-8\",\"display\":\"Genetic variation clinical significance [Imp]\"}]},\"valueCodeableConcept\":",
    );
    if var.status == STATUS_CUSTOM {
        write_custom_cc(m, out, &ped.text, &ped.codings, var.status_cc);
        out.wb(m, b'}');
    } else {
        out.wb(m, b'{');
        if let Some(st) = VARIANT_STATUSES.get(var.status as usize) {
            out.ws(m, b"\"coding\":[{\"system\":");
            out.wjstr(m, st.system);
            out.ws(m, b",\"code\":");
            out.wjstr(m, st.code);
            out.ws(m, b",\"display\":");
            out.wjstr(m, st.display);
            out.ws(m, b"}],\"text\":");
            out.wjstr(m, st.slug);
        }
        out.ws(m, b"}}");
    }

    if var.has_variant {
        out.ws(m, b",{\"code\":{\"coding\":[{\"system\":\"");
        out.ws(m, LOINC_SYS);
        out.ws(
            m,
            b"\",\"code\":\"81252-9\",\"display\":\"Discrete genetic variant\"}]},\"valueCodeableConcept\":{\"text\":",
        );
        out.wjstr(m, ped.text.slice_ref(var.variant));
        out.ws(m, b"}}");
    }

    out.ws(m, b"]}}");
}

fn emit_family_member_history<M: Mem>(
    m: &mut M,
    out: &mut Buf,
    ped: &Pedigree,
    res_idx: usize,
    member_idx: usize,
    mem: &PedigreeMember,
) {
    out.ws(m, b",{\"fullUrl\":\"resource:");
    out.wu(m, res_idx as u64);
    out.ws(m, b"\",\"resource\":{\"resourceType\":\"FamilyMemberHistory\",\"id\":\"member-");
    out.wu(m, member_idx as u64);
    out.wb(m, b'"');
    write_meta_profile(m, out, P_FMH);

    // Structured extensions preserving graph edges, identity, age (when paired with bornString
    // to obey FHIR R4 fhs-1), deceasedYear (when paired with deceasedAge), and variants.
    out.ws(m, b",\"extension\":[");
    let mut first = true;
    write_graph_extensions(m, out, &mut first, member_idx, mem);
    if mem.has_id {
        write_ext_str(m, out, &mut first, b"pedigree-member-id", ped.text.slice_ref(mem.id));
    }
    if mem.has_display_label {
        write_ext_str(
            m,
            out,
            &mut first,
            b"pedigree-display-label",
            ped.text.slice_ref(mem.display_label),
        );
    }
    if mem.has_family {
        write_ext_str(
            m,
            out,
            &mut first,
            b"pedigree-person-family",
            ped.text.slice_ref(mem.family),
        );
    }
    let mut g = 0usize;
    while g < mem.given_len as usize {
        write_ext_str(
            m,
            out,
            &mut first,
            b"pedigree-person-given",
            ped.text.slice_ref(at(&mem.given, g)),
        );
        g += 1;
    }
    // FHIR R4 fhs-1: age.empty() or born.empty() -> carry age in pedigree-age-years when bornString is present!
    if mem.vital_status != VITAL_DECEASED && mem.has_birth_year && mem.has_age_years {
        write_ext_prefix(m, out, &mut first, b"pedigree-age-years");
        out.ws(m, b"\"valueQuantity\":");
        write_age_quantity(m, out, mem.age_years);
        out.wb(m, b'}');
    }
    if mem.vital_status == VITAL_DECEASED && mem.has_age_years && mem.has_deceased_year {
        write_ext_int(m, out, &mut first, b"pedigree-deceased-year", mem.deceased_year as u64);
    }
    let mut v = 0usize;
    while v < mem.var_len as usize {
        if let Some(var) = mem.vars.get(v) {
            write_ext_prefix(m, out, &mut first, b"pedigree-genetic-variant");
            out.ws(m, b"\"extension\":[{\"url\":\"gene\",\"valueString\":");
            if var.gene_code < GENE_ESCAPE {
                if let Some(gs) = GENES.get(var.gene_code as usize) {
                    out.wjstr(m, gs.symbol);
                    out.ws(m, b"},{\"url\":\"hgnc\",\"valueString\":");
                    out.wjstr(m, gs.hgnc_id);
                }
            } else {
                out.wjstr(m, ped.text.slice_ref(var.custom_gene));
                if var.has_custom_hgnc {
                    out.ws(m, b"},{\"url\":\"hgnc\",\"valueString\":");
                    out.wjstr(m, ped.text.slice_ref(var.custom_hgnc));
                }
            }
            out.wb(m, b'}');
            if var.has_variant {
                out.ws(m, b",{\"url\":\"variant\",\"valueString\":");
                out.wjstr(m, ped.text.slice_ref(var.variant));
                out.wb(m, b'}');
            }
            if var.status == STATUS_CUSTOM {
                out.ws(m, b",{\"url\":\"status\",\"valueCodeableConcept\":");
                write_custom_cc(m, out, &ped.text, &ped.codings, var.status_cc);
                out.wb(m, b'}');
            } else if let Some(st) = VARIANT_STATUSES.get(var.status as usize) {
                out.ws(m, b",{\"url\":\"status\",\"valueCode\":");
                out.wjstr(m, st.slug);
                out.wb(m, b'}');
            }
            out.ws(m, b"]}");
        }
        v += 1;
    }
    out.wb(m, b']');

    out.ws(m, b",\"status\":");
    let st_name = FMH_STATUS_NAMES
        .get(mem.fmh_status as usize)
        .copied()
        .unwrap_or(b"completed");
    out.wjstr(m, st_name);
    out.ws(m, b",\"patient\":{\"reference\":\"resource:0\"}");
    if ped.has_recorded_date {
        out.ws(m, b",\"date\":\"");
        write_iso_date(m, out, ped.recorded_days);
        out.wb(m, b'"');
    }

    if mem.has_display_label {
        out.ws(m, b",\"name\":");
        out.wjstr(m, ped.text.slice_ref(mem.display_label));
    } else if mem.has_family || mem.given_len > 0 {
        out.ws(m, b",\"name\":");
        write_member_formatted_name(m, out, &ped.text, mem);
    }

    if mem.relation == REL_CUSTOM {
        out.ws(m, b",\"relationship\":");
        write_custom_cc(m, out, &ped.text, &ped.codings, mem.relation_cc);
    } else if let Some(rel) = RELATIONS.get(mem.relation as usize) {
        out.ws(m, b",\"relationship\":{\"coding\":[{\"system\":\"");
        out.ws(m, ROLE_SYS);
        out.ws(m, b"\",\"code\":");
        out.wjstr(m, rel.role_code);
        out.ws(m, b",\"display\":");
        out.wjstr(m, rel.role_display);
        out.ws(m, b"}]}");
    }

    if let (Some(&sx), Some(&sd)) = (
        SEX_NAMES.get(mem.sex as usize),
        SEX_DISPLAYS.get(mem.sex as usize),
    ) {
        out.ws(m, b",\"sex\":{\"coding\":[{\"system\":\"");
        out.ws(m, GENDER_SYS);
        out.ws(m, b"\",\"code\":");
        out.wjstr(m, sx);
        out.ws(m, b",\"display\":");
        out.wjstr(m, sd);
        out.ws(m, b"}]}");
    }

    if mem.has_birth_year {
        out.ws(m, b",\"bornString\":\"");
        out.wu(m, mem.birth_year as u64);
        out.wb(m, b'"');
    }

    if mem.vital_status == VITAL_LIVING {
        if mem.has_age_years && !mem.has_birth_year {
            out.ws(m, b",\"ageAge\":");
            write_age_quantity(m, out, mem.age_years);
        }
        out.ws(m, b",\"deceasedBoolean\":false");
    } else if mem.vital_status == VITAL_DECEASED {
        if mem.has_age_years {
            out.ws(m, b",\"deceasedAge\":");
            write_age_quantity(m, out, mem.age_years);
        } else if mem.has_deceased_year {
            out.ws(m, b",\"deceasedDate\":\"");
            out.wu(m, mem.deceased_year as u64);
            out.wb(m, b'"');
        } else {
            out.ws(m, b",\"deceasedBoolean\":true");
        }
    } else if mem.has_age_years && !mem.has_birth_year {
        // vital_status == unknown: omit deceased[x], emit ageAge when bornString is absent
        out.ws(m, b",\"ageAge\":");
        write_age_quantity(m, out, mem.age_years);
    }

    if mem.var_len > 0 {
        out.ws(m, b",\"note\":[");
        let mut vi = 0usize;
        while vi < mem.var_len as usize {
            if vi > 0 {
                out.wb(m, b',');
            }
            if let Some(var) = mem.vars.get(vi) {
                out.ws(m, b"{\"text\":\"Genetic finding: ");
                if var.gene_code < GENE_ESCAPE {
                    if let Some(gs) = GENES.get(var.gene_code as usize) {
                        write_jstr_inner(m, out, gs.symbol);
                        out.ws(m, b" (");
                        write_jstr_inner(m, out, gs.hgnc_id);
                        out.wb(m, b')');
                    }
                } else {
                    write_jstr_inner(m, out, ped.text.slice_ref(var.custom_gene));
                    if var.has_custom_hgnc {
                        out.ws(m, b" (");
                        write_jstr_inner(m, out, ped.text.slice_ref(var.custom_hgnc));
                        out.wb(m, b')');
                    }
                }
                if var.has_variant {
                    out.wb(m, b' ');
                    write_jstr_inner(m, out, ped.text.slice_ref(var.variant));
                }
                if var.status == STATUS_CUSTOM {
                    out.ws(m, b" - ");
                    write_jstr_inner(m, out, cc_summary(&ped.text, &ped.codings, var.status_cc));
                } else if let Some(st) = VARIANT_STATUSES.get(var.status as usize) {
                    out.ws(m, b" - ");
                    write_jstr_inner(m, out, st.slug);
                }
                out.ws(m, b"\"}");
            }
            vi += 1;
        }
        out.wb(m, b']');
    }

    if mem.cond_len > 0 {
        out.ws(m, b",\"condition\":[");
        let mut ci = 0usize;
        while ci < mem.cond_len as usize {
            if ci > 0 {
                out.wb(m, b',');
            }
            if let Some(cond) = mem.conds.get(ci) {
                out.ws(m, b"{\"code\":");
                write_condition_code(m, out, &ped.text, &ped.codings, cond);
                if cond.contributed_to_death {
                    out.ws(m, b",\"contributedToDeath\":true");
                }
                if cond.has_onset_age {
                    out.ws(m, b",\"onsetAge\":");
                    write_age_quantity(m, out, cond.onset_age);
                }
                out.wb(m, b'}');
            }
            ci += 1;
        }
        out.wb(m, b']');
    }

    out.ws(m, b"}}");
}

fn emit_bundle<M: Mem>(m: &mut M, out: &mut Buf, ped: &Pedigree) -> R<()> {
    let members = ped.members.as_slice();
    let proband = members.first().ok_or(malformed("missing proband"))?;

    let mut next_idx = 1usize;
    let prac_idx = if ped.has_counselor {
        let idx = next_idx;
        next_idx += 1;
        Some(idx)
    } else {
        None
    };
    let org_idx = if ped.has_clinic {
        let idx = next_idx;
        next_idx += 1;
        Some(idx)
    } else {
        None
    };
    let group_idx = next_idx;
    next_idx += 1;

    let proband_cond_base = next_idx;
    next_idx += proband.cond_len as usize;
    let proband_var_base = next_idx;
    next_idx += proband.var_len as usize;
    let fmh_base = next_idx;

    out.ws(m, b"{\"resourceType\":\"Bundle\"");
    write_meta_profile(m, out, P_BUNDLE);
    out.ws(m, b",\"type\":\"collection\",\"entry\":[");

    // 1. Proband Patient (resource:0)
    emit_proband_patient(m, out, ped, proband);

    // 2. Optional Practitioner (genetic counselor)
    if let Some(pi) = prac_idx {
        out.ws(m, b",{\"fullUrl\":\"resource:");
        out.wu(m, pi as u64);
        out.ws(m, b"\",\"resource\":{\"resourceType\":\"Practitioner\",\"id\":\"counselor\"");
        write_meta_profile(m, out, P_PRACTITIONER);
        out.ws(m, b",\"name\":[{\"text\":");
        out.wjstr(m, ped.text.slice_ref(ped.counselor_name));
        out.ws(m, b"}]}}");
    }

    // 3. Optional Organization (genetics clinic)
    if let Some(oi) = org_idx {
        out.ws(m, b",{\"fullUrl\":\"resource:");
        out.wu(m, oi as u64);
        out.ws(m, b"\",\"resource\":{\"resourceType\":\"Organization\",\"id\":\"clinic\"");
        write_meta_profile(m, out, P_ORGANIZATION);
        out.ws(m, b",\"name\":");
        out.wjstr(m, ped.text.slice_ref(ped.clinic_name));
        out.ws(m, b"}}");
    }

    // 4. Family Pedigree Group (references ONLY proband Patient in member[0] per FHIR R4 Group.member.entity)
    out.ws(m, b",{\"fullUrl\":\"resource:");
    out.wu(m, group_idx as u64);
    out.ws(m, b"\",\"resource\":{\"resourceType\":\"Group\",\"id\":\"pedigree\"");
    write_meta_profile(m, out, P_GROUP);
    out.ws(m, b",\"extension\":[");
    let mut gfirst = true;
    if ped.has_recorded_date {
        write_ext_prefix(m, out, &mut gfirst, b"pedigree-recorded-date");
        out.ws(m, b"\"valueDate\":\"");
        write_iso_date(m, out, ped.recorded_days);
        out.ws(m, b"\"}");
    }
    write_ext_ref(m, out, &mut gfirst, b"pedigree-proband", 0);
    if let Some(pi) = prac_idx {
        write_ext_ref(m, out, &mut gfirst, b"pedigree-counselor", pi);
    }
    if ped.has_indication {
        write_ext_str(
            m,
            out,
            &mut gfirst,
            b"pedigree-indication",
            ped.text.slice_ref(ped.indication),
        );
    }
    if ped.has_ancestry {
        write_ext_str(
            m,
            out,
            &mut gfirst,
            b"pedigree-ancestry-notes",
            ped.text.slice_ref(ped.ancestry_notes),
        );
    }
    out.ws(m, b"],\"type\":\"person\",\"actual\":true,\"name\":\"Family Pedigree\",\"quantity\":");
    out.wu(m, members.len() as u64);
    if let Some(me) = org_idx.or(prac_idx) {
        out.ws(m, b",\"managingEntity\":{\"reference\":\"resource:");
        out.wu(m, me as u64);
        out.ws(m, b"\"}");
    }
    out.ws(m, b",\"member\":[{\"entity\":{\"reference\":\"resource:0\"}}]}}");

    // 5. Proband Conditions
    let mut ci = 0usize;
    while ci < proband.cond_len as usize {
        if let Some(cond) = proband.conds.get(ci) {
            emit_proband_condition(m, out, ped, proband_cond_base + ci, ci, cond);
        }
        ci += 1;
    }

    // 6. Proband Genetic Variant Observations
    let mut vi = 0usize;
    while vi < proband.var_len as usize {
        if let Some(var) = proband.vars.get(vi) {
            emit_proband_variant(m, out, ped, proband_var_base + vi, vi, var, prac_idx);
        }
        vi += 1;
    }

    // 7. Non-proband FamilyMemberHistory entries
    let mut mi = 1usize;
    while mi < members.len() {
        if let Some(mem) = members.get(mi) {
            emit_family_member_history(m, out, ped, fmh_base + (mi - 1), mi, mem);
        }
        mi += 1;
    }

    out.ws(m, b"]}");
    Ok(())
}

pub fn emit_output<M: Mem>(m: &mut M, ped: &Pedigree) -> R<&'static [u8]> {
    let mut bundle_buf = Buf::new(m, 4096)?;
    emit_bundle(m, &mut bundle_buf, ped)?;
    if bundle_buf.oom {
        return Err(limit("output JSON exceeds memory limit"));
    }
    let bundle_bytes = bundle_buf.into_slice();
    let mut out = Buf::new(m, bundle_bytes.len().saturating_add(256))?;
    let shl_opt = if ped.shlink.present { Some(&ped.shlink) } else { None };
    emit_card_contents_with_shl(m, &mut out, Some(bundle_bytes), &ped.text, shl_opt)?;
    if out.oom {
        return Err(limit("output JSON exceeds memory limit"));
    }
    Ok(out.into_slice())
}
