//! In-memory pedigree model and strict structural/graph validation (including acyclic parent DAG check).

use crate::tables::*;
use shc2_codec_kit::date::{civil_from_days, days_from_civil};
use shc2_codec_kit::mem::*;
use shc2_codec_kit::shlink::ShlInput;

pub const MAX_MEMBERS: usize = 48;
pub const MAX_GIVEN: usize = 4;
pub const MAX_CONDITIONS: usize = 8;
pub const MAX_VARIANTS: usize = 4;
pub const MAX_CC_CODINGS: usize = 4;

pub const MIN_YEAR: u16 = 1850;
pub const MAX_YEAR: u16 = 2100;
pub const MIN_AGE_YEARS: u8 = 1;
pub const MAX_AGE_YEARS: u8 = 120;
pub const MAX_LIFE_SPAN: u16 = 130;

pub const MAX_COUNSELOR_LEN: usize = 128;
pub const MAX_CLINIC_LEN: usize = 128;
pub const MAX_INDICATION_LEN: usize = 240;
pub const MAX_ANCESTRY_LEN: usize = 240;
pub const MAX_MEMBER_ID_LEN: usize = 16;
pub const MAX_DISPLAY_LABEL_LEN: usize = 64;
pub const MAX_FAMILY_LEN: usize = 64;
pub const MAX_GIVEN_LEN: usize = 48;
pub const MAX_CUSTOM_LABEL_LEN: usize = 96;
pub const MAX_GENE_LEN: usize = 24;
pub const MAX_VARIANT_LEN: usize = 64;
pub const MAX_CC_SYSTEM_LEN: usize = 128;
pub const MAX_CC_CODE_LEN: usize = 64;
pub const MAX_CC_DISPLAY_LEN: usize = 128;
pub const MAX_CC_TEXT_LEN: usize = 240;

/// Days from 1970-01-01 to 1900-01-01 (`-25567`).
pub const EPOCH_1900_OFFSET: i64 = -25_567;

/// Convert `(year, month, day)` to `u16` days since `1900-01-01` (`1900-01-01..=2079-06-06`).
pub fn civil_to_days1900(y: u32, mo: u32, d: u32) -> Option<u16> {
    if y < 1900 || y > 2079 || mo < 1 || mo > 12 {
        return None;
    }
    let dim = shc2_codec_kit::date::days_in_month(y, mo);
    if d < 1 || d > dim {
        return None;
    }
    let z = days_from_civil(y as i32, mo, d) - EPOCH_1900_OFFSET;
    if z < 0 || z > u16::MAX as i64 {
        return None;
    }
    Some(z as u16)
}

/// Convert `u16` days since `1900-01-01` back to `(year, month, day)`.
pub fn days1900_to_civil(days: u16) -> (u32, u32, u32) {
    let (y, mo, d) = civil_from_days((days as i64) + EPOCH_1900_OFFSET);
    (y as u32, mo, d)
}

/// Reject empty text, over-length text, invalid UTF-8, or ASCII control bytes (`< 0x20` or `0x7F`).
pub fn validate_text(s: &[u8], max_len: usize) -> R<()> {
    if s.is_empty() {
        return Err(malformed("text field must not be empty"));
    }
    if s.len() > max_len {
        return Err(limit("text field exceeds maximum UTF-8 byte length"));
    }
    if !is_valid_utf8(s) {
        return Err(malformed("invalid UTF-8 in text field"));
    }
    for &b in s {
        if b < 0x20 || b == 0x7f {
            return Err(malformed("control character not allowed in text field"));
        }
    }
    Ok(())
}

#[derive(Clone, Copy, Default, PartialEq, Eq)]
pub struct Coding {
    pub has_system: bool,
    pub system: StrRef,
    pub has_code: bool,
    pub code: StrRef,
    pub has_display: bool,
    pub display: StrRef,
}
impl Pod for Coding {}

#[derive(Clone, Copy, Default, PartialEq, Eq)]
pub struct CustomCc {
    pub coding_start: u16,
    pub coding_len: u8,
    pub has_text: bool,
    pub text: StrRef,
}
impl Pod for CustomCc {}

pub fn validate_cc(text: &Buf, codings: &Av<Coding>, cc: CustomCc) -> R<()> {
    let n = cc.coding_len as usize;
    if n > MAX_CC_CODINGS || (n == 0 && !cc.has_text) {
        return Err(malformed("CodeableConcept requires non-empty coding or text"));
    }
    let start = cc.coding_start as usize;
    if start.saturating_add(n) > codings.n {
        return Err(malformed("CodeableConcept coding range out of bounds"));
    }
    let mut i = 0usize;
    while i < n {
        let c = codings.get(start + i);
        if !c.has_system && !c.has_code && !c.has_display {
            return Err(malformed("Coding requires at least one of system, code, or display"));
        }
        if c.has_system {
            validate_text(text.slice_ref(c.system), MAX_CC_SYSTEM_LEN)?;
        }
        if c.has_code {
            validate_text(text.slice_ref(c.code), MAX_CC_CODE_LEN)?;
        }
        if c.has_display {
            validate_text(text.slice_ref(c.display), MAX_CC_DISPLAY_LEN)?;
        }
        i += 1;
    }
    if cc.has_text {
        validate_text(text.slice_ref(cc.text), MAX_CC_TEXT_LEN)?;
    }
    Ok(())
}

#[derive(Clone, Copy, Default)]
pub struct PedigreeCondition {
    pub condition: u8, // 0..=27 built-in, 31 = CodeableConcept escape
    pub condition_cc: CustomCc,
    pub has_custom_label: bool,
    pub custom_label: StrRef,
    pub has_onset_age: bool,
    pub onset_age: u8, // 0..=120
    pub contributed_to_death: bool,
    pub clinical_status: u8, // 0..=5 (Condition.clinicalStatus on proband; always 0 on FMH)
}
impl Pod for PedigreeCondition {}

#[derive(Clone, Copy, Default)]
pub struct GeneticVariant {
    pub gene_code: u8, // 0..=30 built-in, 31 escape
    pub custom_gene: StrRef,
    pub has_custom_hgnc: bool,
    pub custom_hgnc: StrRef,
    pub has_variant: bool,
    pub variant: StrRef,
    pub status: u8, // 0..=7 built-in, 15 = CodeableConcept escape
    pub status_cc: CustomCc,
}
impl Pod for GeneticVariant {}

#[derive(Clone, Copy, Default)]
pub struct PedigreeMember {
    pub has_id: bool,
    pub id: StrRef,
    pub has_display_label: bool,
    pub display_label: StrRef,
    pub has_family: bool,
    pub family: StrRef,
    pub given_len: u8, // 0..=4
    pub given: [StrRef; MAX_GIVEN],

    pub sex: u8,          // 0..=3
    pub vital_status: u8, // 0..=2
    pub fmh_status: u8,   // 0=completed (default), 1=partial, 2=health-unknown
    pub relation: u8,     // 0..=22 built-in, 31 = CodeableConcept escape
    pub relation_cc: CustomCc,

    pub has_birth_year: bool,
    pub birth_year: u16, // 1850..=2100
    pub has_age_years: bool,
    pub age_years: u8, // 0..=120
    pub has_deceased_year: bool,
    pub deceased_year: u16, // 1850..=2100

    pub has_mother: bool,
    pub mother_index: u8,
    pub has_father: bool,
    pub father_index: u8,

    pub adopted: bool,
    pub twin_group: u8, // 0 = none, 1..=7 = twin group id
    pub monozygotic: bool,
    pub has_consang: bool,
    pub consang_partner_index: u8,

    pub cond_len: u8, // 0..=8
    pub conds: [PedigreeCondition; MAX_CONDITIONS],
    pub var_len: u8, // 0..=4
    pub vars: [GeneticVariant; MAX_VARIANTS],
}
impl Pod for PedigreeMember {}

impl PedigreeMember {
    #[inline]
    pub fn has_extra_graph(&self) -> bool {
        self.adopted || self.twin_group > 0 || self.has_consang || self.fmh_status != FMH_COMPLETED
    }
}

pub struct Pedigree {
    pub has_recorded_date: bool,
    pub recorded_days: u16,
    pub has_counselor: bool,
    pub counselor_name: StrRef,
    pub has_clinic: bool,
    pub clinic_name: StrRef,
    pub has_indication: bool,
    pub indication: StrRef,
    pub has_ancestry: bool,
    pub ancestry_notes: StrRef,
    pub members: Av<PedigreeMember>,
    pub shlink: ShlInput,
    pub text: Buf,
    pub codings: Av<Coding>,
}

impl Pedigree {
    pub fn new<M: Mem>(m: &mut M) -> R<Self> {
        Ok(Self {
            has_recorded_date: false,
            recorded_days: 0,
            has_counselor: false,
            counselor_name: StrRef::EMPTY,
            has_clinic: false,
            clinic_name: StrRef::EMPTY,
            has_indication: false,
            indication: StrRef::EMPTY,
            has_ancestry: false,
            ancestry_notes: StrRef::EMPTY,
            members: Av::with_cap(m, 16)?,
            shlink: ShlInput::default(),
            text: Buf::new(m, 512)?,
            codings: Av::empty(),
        })
    }

    /// Strict semantic + graph validation enforced on both encode and decode paths.
    pub fn validate(&self) -> R<()> {
        if !self.has_recorded_date && self.recorded_days != 0 {
            return Err(malformed("recorded_days must be 0 when recordedDate is absent"));
        }
        if self.has_counselor {
            validate_text(self.text.slice_ref(self.counselor_name), MAX_COUNSELOR_LEN)?;
        }
        if self.has_clinic {
            validate_text(self.text.slice_ref(self.clinic_name), MAX_CLINIC_LEN)?;
        }
        if self.has_indication {
            validate_text(self.text.slice_ref(self.indication), MAX_INDICATION_LEN)?;
        }
        if self.has_ancestry {
            validate_text(self.text.slice_ref(self.ancestry_notes), MAX_ANCESTRY_LEN)?;
        }

        let n = self.members.n;
        if n == 0 {
            return Err(malformed("members array must contain at least 1 member (proband)"));
        }
        if n > MAX_MEMBERS {
            return Err(limit("members array exceeds maximum of 48"));
        }

        let members = self.members.as_slice();
        let mut i = 0usize;
        while i < n {
            let mem = members.get(i).ok_or(malformed("member index out of bounds"))?;

            if i == 0 {
                if mem.relation != REL_SELF {
                    return Err(malformed("members[0] (proband) must have relationToProband \"self\""));
                }
                if mem.fmh_status != FMH_COMPLETED {
                    return Err(malformed("non-completed status is only valid on non-proband family members"));
                }
            } else if mem.relation == REL_SELF {
                return Err(malformed("only members[0] (proband) may have relationToProband \"self\""));
            }

            if mem.sex as usize >= SEX_NAMES.len() {
                return Err(malformed("invalid sex code"));
            }
            if mem.vital_status as usize >= VITAL_NAMES.len() {
                return Err(malformed("invalid vitalStatus code"));
            }
            if mem.fmh_status as usize >= FMH_STATUS_NAMES.len() {
                return Err(malformed("invalid family history status code"));
            }
            if mem.relation == REL_CUSTOM {
                validate_cc(&self.text, &self.codings, mem.relation_cc)?;
                // Enforce canonicality: built-in v3-RoleCode (single coding, no text) must not use escape,
                // and ONESELF is forbidden on non-proband members.
                if mem.relation_cc.coding_len == 1 {
                    let c = self.codings.get(mem.relation_cc.coding_start as usize);
                    if c.has_system
                        && self.text.slice_ref(c.system)
                            == b"http://terminology.hl7.org/CodeSystem/v3-RoleCode"
                        && c.has_code
                    {
                        let code_b = self.text.slice_ref(c.code);
                        if code_b == b"ONESELF" {
                            return Err(malformed("only proband may use v3-RoleCode ONESELF"));
                        }
                        if !mem.relation_cc.has_text {
                            if let Some(rel_idx) = lookup_relation_by_role_code(code_b) {
                                if let Some(spec) = RELATIONS.get(rel_idx as usize) {
                                    if !c.has_display
                                        || self.text.slice_ref(c.display) == spec.role_display
                                    {
                                        return Err(malformed(
                                            "built-in relationship must not use CodeableConcept escape",
                                        ));
                                    }
                                }
                            }
                        }
                    }
                }
            } else if mem.relation as usize >= REL_COUNT {
                return Err(malformed("invalid relationToProband code"));
            }

            if mem.has_id {
                let id_s = self.text.slice_ref(mem.id);
                validate_text(id_s, MAX_MEMBER_ID_LEN)?;
                // Enforce unique member IDs across the pedigree
                let mut j = 0usize;
                while j < i {
                    if let Some(prev) = members.get(j) {
                        if prev.has_id && self.text.slice_ref(prev.id) == id_s {
                            return Err(malformed("duplicate member id"));
                        }
                    }
                    j += 1;
                }
            }
            if mem.has_display_label {
                validate_text(self.text.slice_ref(mem.display_label), MAX_DISPLAY_LABEL_LEN)?;
            }
            if mem.has_family {
                validate_text(self.text.slice_ref(mem.family), MAX_FAMILY_LEN)?;
            }
            if mem.given_len as usize > MAX_GIVEN {
                return Err(limit("member name.given exceeds maximum of 4"));
            }
            let mut g = 0usize;
            while g < mem.given_len as usize {
                let gr = at(&mem.given, g);
                validate_text(self.text.slice_ref(gr), MAX_GIVEN_LEN)?;
                g += 1;
            }

            if mem.has_birth_year && (mem.birth_year < MIN_YEAR || mem.birth_year > MAX_YEAR) {
                return Err(malformed("birthYear out of range (1850..=2100)"));
            }
            if mem.has_age_years
                && (mem.age_years < MIN_AGE_YEARS || mem.age_years > MAX_AGE_YEARS)
            {
                return Err(malformed("ageYears out of range (1..=120)"));
            }
            if mem.has_deceased_year {
                if mem.vital_status != VITAL_DECEASED {
                    return Err(malformed("deceasedYear requires vitalStatus \"deceased\""));
                }
                if mem.deceased_year < MIN_YEAR || mem.deceased_year > MAX_YEAR {
                    return Err(malformed("deceasedYear out of range (1850..=2100)"));
                }
                if mem.has_birth_year {
                    if mem.deceased_year < mem.birth_year {
                        return Err(malformed("deceasedYear cannot precede birthYear"));
                    }
                    if mem.deceased_year - mem.birth_year > MAX_LIFE_SPAN {
                        return Err(malformed("deceasedYear - birthYear exceeds 130 years"));
                    }
                }
            }

            // Parent & partner graph index checks
            if mem.has_mother {
                let mi = mem.mother_index as usize;
                if mi >= n {
                    return Err(malformed("motherIndex out of bounds"));
                }
                if mi == i {
                    return Err(malformed("member cannot be own mother"));
                }
            }
            if mem.has_father {
                let fi = mem.father_index as usize;
                if fi >= n {
                    return Err(malformed("fatherIndex out of bounds"));
                }
                if fi == i {
                    return Err(malformed("member cannot be own father"));
                }
            }
            if mem.has_mother && mem.has_father && mem.mother_index == mem.father_index {
                return Err(malformed("motherIndex and fatherIndex must be distinct"));
            }
            if mem.twin_group > 7 {
                return Err(malformed("twinGroup out of range (1..=7)"));
            }
            if mem.twin_group == 0 && mem.monozygotic {
                return Err(malformed("monozygotic requires twinGroup"));
            }
            if mem.has_consang {
                let ci = mem.consang_partner_index as usize;
                if ci >= n {
                    return Err(malformed("consanguineousPartnerIndex out of bounds"));
                }
                if ci == i {
                    return Err(malformed("member cannot be own consanguineous partner"));
                }
            }

            // Conditions validation
            if mem.cond_len as usize > MAX_CONDITIONS {
                return Err(limit("member conditions exceeds maximum of 8"));
            }
            let mut c = 0usize;
            while c < mem.cond_len as usize {
                let cond = mem.conds.get(c).ok_or(malformed("condition index out of bounds"))?;
                if cond.condition == COND_CUSTOM {
                    validate_cc(&self.text, &self.codings, cond.condition_cc)?;
                    if cond.has_custom_label {
                        return Err(malformed("CodeableConcept condition must use text instead of customLabel"));
                    }
                    // Canonicality: text-only (<= 96 B) must use COND_OTHER; single built-in SNOMED must use built-in slot.
                    if cond.condition_cc.coding_len == 0
                        && cond.condition_cc.has_text
                        && self.text.slice_ref(cond.condition_cc.text).len() <= MAX_CUSTOM_LABEL_LEN
                    {
                        return Err(malformed("short text-only condition must use built-in other slot"));
                    }
                    if cond.condition_cc.coding_len == 1 {
                        let c = self.codings.get(cond.condition_cc.coding_start as usize);
                        let text_fits = !cond.condition_cc.has_text
                            || self.text.slice_ref(cond.condition_cc.text).len() <= MAX_CUSTOM_LABEL_LEN;
                        if text_fits
                            && c.has_system
                            && self.text.slice_ref(c.system) == b"http://snomed.info/sct"
                            && c.has_code
                        {
                            if let Some(k) = lookup_condition_by_snomed(self.text.slice_ref(c.code)) {
                                if let Some(spec) = CONDITIONS.get(k as usize) {
                                    if !c.has_display
                                        || self.text.slice_ref(c.display) == spec.snomed_display
                                    {
                                        return Err(malformed(
                                            "built-in SNOMED condition must not use CodeableConcept escape",
                                        ));
                                    }
                                }
                            }
                        }
                    }
                } else if cond.condition as usize >= COND_COUNT {
                    return Err(malformed("invalid condition code"));
                } else if cond.condition == COND_OTHER && !cond.has_custom_label {
                    return Err(malformed("condition \"other\" requires customLabel"));
                }
                if cond.has_custom_label {
                    validate_text(self.text.slice_ref(cond.custom_label), MAX_CUSTOM_LABEL_LEN)?;
                }
                if cond.has_onset_age {
                    if cond.onset_age < MIN_AGE_YEARS || cond.onset_age > MAX_AGE_YEARS {
                        return Err(malformed("onsetAgeYears out of range (1..=120)"));
                    }
                    if mem.has_age_years && cond.onset_age > mem.age_years {
                        return Err(malformed("onsetAgeYears cannot exceed member ageYears"));
                    }
                }
                if cond.contributed_to_death && mem.vital_status != VITAL_DECEASED {
                    return Err(malformed("contributedToDeath requires vitalStatus \"deceased\""));
                }
                if cond.clinical_status as usize >= COND_CLIN_COUNT {
                    return Err(malformed("invalid Condition.clinicalStatus code"));
                }
                if i > 0 && cond.clinical_status != COND_CLIN_ACTIVE {
                    return Err(malformed("Condition.clinicalStatus is only valid on proband Condition"));
                }
                c += 1;
            }

            // Variants validation
            if mem.var_len as usize > MAX_VARIANTS {
                return Err(limit("member variants exceeds maximum of 4"));
            }
            let mut v = 0usize;
            while v < mem.var_len as usize {
                let var = mem.vars.get(v).ok_or(malformed("variant index out of bounds"))?;
                if var.gene_code > GENE_ESCAPE {
                    return Err(malformed("invalid gene code"));
                }
                if var.gene_code == GENE_ESCAPE {
                    let g_s = self.text.slice_ref(var.custom_gene);
                    validate_text(g_s, MAX_GENE_LEN)?;
                    if lookup_gene(g_s).is_some() {
                        return Err(malformed("built-in gene must not use custom escape"));
                    }
                    if var.has_custom_hgnc {
                        let h_s = self.text.slice_ref(var.custom_hgnc);
                        validate_text(h_s, MAX_GENE_LEN)?;
                        if lookup_gene_by_hgnc(h_s).is_some() {
                            return Err(malformed("built-in HGNC code must not use custom escape"));
                        }
                    }
                } else if var.has_custom_hgnc {
                    return Err(malformed("custom HGNC code is only valid with custom gene escape"));
                }
                if var.has_variant {
                    validate_text(self.text.slice_ref(var.variant), MAX_VARIANT_LEN)?;
                }
                if var.status == STATUS_CUSTOM {
                    validate_cc(&self.text, &self.codings, var.status_cc)?;
                    if var.status_cc.coding_len == 1 {
                        let c = self.codings.get(var.status_cc.coding_start as usize);
                        if c.has_system && c.has_code {
                            if let Some(s_idx) = lookup_variant_status_by_coding(
                                self.text.slice_ref(c.system),
                                self.text.slice_ref(c.code),
                            ) {
                                if let Some(spec) = VARIANT_STATUSES.get(s_idx as usize) {
                                    let disp_ok = !c.has_display
                                        || self.text.slice_ref(c.display) == spec.display;
                                    let text_ok = !var.status_cc.has_text
                                        || self.text.slice_ref(var.status_cc.text) == spec.slug;
                                    if disp_ok && text_ok {
                                        return Err(malformed(
                                            "built-in variant status must not use CodeableConcept escape",
                                        ));
                                    }
                                }
                            }
                        }
                    }
                } else if var.status as usize >= STATUS_COUNT {
                    return Err(malformed("invalid variant status"));
                }
                v += 1;
            }

            i += 1;
        }

        // Strict acyclic parent graph check (iterative 3-color DFS; zero recursion)
        // Colors: 0 = unvisited, 1 = on stack (visiting), 2 = done
        let mut color = [0u8; MAX_MEMBERS];
        let mut stack_node = [0u8; MAX_MEMBERS];
        let mut stack_phase = [0u8; MAX_MEMBERS];

        let mut start = 0usize;
        while start < n {
            if at(&color, start) != 0 {
                start += 1;
                continue;
            }
            put(&mut stack_node, 0, start as u8);
            put(&mut stack_phase, 0, 0);
            put(&mut color, start, 1);
            let mut sp = 1usize;

            while sp > 0 {
                let top = sp - 1;
                let u = at(&stack_node, top) as usize;
                let phase = at(&stack_phase, top);
                let mem = members.get(u).ok_or(malformed("member index out of bounds"))?;

                let next_parent: Option<usize> = if phase == 0 {
                    put(&mut stack_phase, top, 1);
                    if mem.has_mother { Some(mem.mother_index as usize) } else { None }
                } else if phase == 1 {
                    put(&mut stack_phase, top, 2);
                    if mem.has_father { Some(mem.father_index as usize) } else { None }
                } else {
                    put(&mut color, u, 2);
                    sp -= 1;
                    continue;
                };

                if let Some(p) = next_parent {
                    let c = at(&color, p);
                    if c == 1 {
                        return Err(malformed("pedigree parent graph contains a cycle"));
                    }
                    if c == 0 {
                        if sp >= MAX_MEMBERS {
                            return Err(malformed("pedigree parent graph depth overflow"));
                        }
                        put(&mut color, p, 1);
                        put(&mut stack_node, sp, p as u8);
                        put(&mut stack_phase, sp, 0);
                        sp += 1;
                    }
                }
            }
            start += 1;
        }

        if self.shlink.present {
            validate_text(self.text.slice_ref(self.shlink.url), shc2_codec_kit::shlink::MAX_SHL_URL_LEN)?;
            if self.shlink.has_flag {
                validate_text(self.text.slice_ref(self.shlink.flag), shc2_codec_kit::shlink::MAX_SHL_FLAG_LEN)?;
            }
            if self.shlink.has_label {
                validate_text(self.text.slice_ref(self.shlink.label), shc2_codec_kit::shlink::MAX_SHL_LABEL_LEN)?;
            }
        }

        Ok(())
    }
}
