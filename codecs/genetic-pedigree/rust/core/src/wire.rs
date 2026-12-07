//! Canonical bit-packed + `Deflate8k` string-pooled wire codec for `genetic-pedigree` v0.
//!
//! Layout: `[header: 1 byte][strpool section (Deflate8k)][structured bit-stream]`

use crate::model::*;
use crate::tables::*;
use shc2_codec_kit::bits::{BitReader, BitWriter, MAX_CARD_BYTES};
use shc2_codec_kit::mem::*;
use shc2_codec_kit::shlink::{decode_shlink_pooled, encode_shlink_pooled};
use shc2_codec_kit::strpool::{
    read_pool_section, write_versioned_pooled_into, PoolProfile, StrPoolReader, StrPoolWriter,
};

pub const WIRE_VERSION: u8 = 0;
pub const MAX_STR_POOL_BYTES: usize = 8192;
pub const PROFILE: PoolProfile = PoolProfile::Deflate8k;

const HDR_SHLINK: u8 = 0x10;
const HDR_COUNSELOR: u8 = 0x08;
const HDR_CLINIC: u8 = 0x04;
const HDR_INDICATION: u8 = 0x02;
const HDR_ANCESTRY: u8 = 0x01;

#[inline(never)]
fn write_cc(
    w: &mut BitWriter,
    str_pool: &mut StrPoolWriter,
    text: &Buf,
    codings: &Av<Coding>,
    cc: CustomCc,
) -> R<()> {
    let n = cc.coding_len as usize;
    if n > MAX_CC_CODINGS || (n == 0 && !cc.has_text) {
        return Err(malformed("invalid CodeableConcept"));
    }
    w.write_bits(n as u64, 3)?;
    w.write_bit(cc.has_text)?;
    let start = cc.coding_start as usize;
    let mut i = 0usize;
    while i < n {
        let c = codings.get(start + i);
        if !c.has_system && !c.has_code && !c.has_display {
            return Err(malformed("empty Coding"));
        }
        w.write_bit(c.has_system)?;
        w.write_bit(c.has_code)?;
        w.write_bit(c.has_display)?;
        if c.has_system {
            str_pool.push(text.slice_ref(c.system))?;
        }
        if c.has_code {
            str_pool.push(text.slice_ref(c.code))?;
        }
        if c.has_display {
            str_pool.push(text.slice_ref(c.display))?;
        }
        i += 1;
    }
    if cc.has_text {
        str_pool.push(text.slice_ref(cc.text))?;
    }
    Ok(())
}

#[inline(never)]
fn read_cc<M: Mem>(
    m: &mut M,
    r: &mut BitReader<'_>,
    str_pool: &mut StrPoolReader<'_>,
    text: &mut Buf,
    codings: &mut Av<Coding>,
) -> R<CustomCc> {
    let n = r.read_bits(3)? as usize;
    let has_text = r.read_bit()?;
    if n > MAX_CC_CODINGS || (n == 0 && !has_text) {
        return Err(malformed("invalid CodeableConcept"));
    }
    if codings.n > u16::MAX as usize {
        return Err(limit("too many codings in card"));
    }
    let coding_start = codings.n as u16;
    let mut i = 0usize;
    while i < n {
        let has_system = r.read_bit()?;
        let has_code = r.read_bit()?;
        let has_display = r.read_bit()?;
        if !has_system && !has_code && !has_display {
            return Err(malformed("empty Coding"));
        }
        let system = if has_system {
            str_pool.next_ref(m, text, MAX_CC_SYSTEM_LEN)?
        } else {
            StrRef::EMPTY
        };
        let code = if has_code {
            str_pool.next_ref(m, text, MAX_CC_CODE_LEN)?
        } else {
            StrRef::EMPTY
        };
        let display = if has_display {
            str_pool.next_ref(m, text, MAX_CC_DISPLAY_LEN)?
        } else {
            StrRef::EMPTY
        };
        codings.push(
            m,
            Coding {
                has_system,
                system,
                has_code,
                code,
                has_display,
                display,
            },
        )?;
        i += 1;
    }
    let cc_text = if has_text {
        str_pool.next_ref(m, text, MAX_CC_TEXT_LEN)?
    } else {
        StrRef::EMPTY
    };
    Ok(CustomCc {
        coding_start,
        coding_len: n as u8,
        has_text,
        text: cc_text,
    })
}

pub fn encode_wire<M: Mem>(m: &mut M, ped: &Pedigree) -> R<&'static [u8]> {
    ped.validate()?;

    let header: u8 = (WIRE_VERSION << 5)
        | if ped.shlink.present { HDR_SHLINK } else { 0 }
        | if ped.has_counselor { HDR_COUNSELOR } else { 0 }
        | if ped.has_clinic { HDR_CLINIC } else { 0 }
        | if ped.has_indication { HDR_INDICATION } else { 0 }
        | if ped.has_ancestry { HDR_ANCESTRY } else { 0 };

    let pool_raw = alloc::<M, u8>(m, MAX_STR_POOL_BYTES)?;
    let mut str_pool = StrPoolWriter::new(pool_raw);

    // 1. Metadata strings
    if ped.has_counselor {
        str_pool.push(ped.text.slice_ref(ped.counselor_name))?;
    }
    if ped.has_clinic {
        str_pool.push(ped.text.slice_ref(ped.clinic_name))?;
    }
    if ped.has_indication {
        str_pool.push(ped.text.slice_ref(ped.indication))?;
    }
    if ped.has_ancestry {
        str_pool.push(ped.text.slice_ref(ped.ancestry_notes))?;
    }

    // 2. Structured bit-stream + member strings in deterministic traversal order
    let mut w = BitWriter::new(m, MAX_CARD_BYTES)?;
    w.write_bit(ped.has_recorded_date)?;
    if ped.has_recorded_date {
        w.write_bits(ped.recorded_days as u64, 16)?;
    }
    let n = ped.members.n;
    w.write_bits((n - 1) as u64, 6)?;

    let members = ped.members.as_slice();
    let mut last_variant: Option<StrRef> = None;
    let mut i = 0usize;
    while i < n {
        let mem = members.get(i).ok_or(malformed("member index out of bounds"))?;
        let extra = mem.has_extra_graph();
        let label_mode: u64 = if !mem.has_display_label {
            0
        } else if RELATIONS
            .get(mem.relation as usize)
            .map(|r| r.default_label == ped.text.slice_ref(mem.display_label))
            .unwrap_or(false)
        {
            1
        } else {
            2
        };

        w.write_bits(mem.sex as u64, 2)?;
        w.write_bits(mem.vital_status as u64, 2)?;
        w.write_bits(mem.relation as u64, 5)?;
        if mem.relation == REL_CUSTOM {
            write_cc(&mut w, &mut str_pool, &ped.text, &ped.codings, mem.relation_cc)?;
        }

        // 13 presence/count bits
        w.write_bit(mem.has_id)?;
        w.write_bits(label_mode, 2)?;
        w.write_bit(mem.has_family)?;
        w.write_bits(mem.given_len as u64, 3)?;
        w.write_bit(mem.has_birth_year)?;
        w.write_bit(mem.has_age_years)?;
        w.write_bit(mem.has_deceased_year)?;
        w.write_bit(mem.has_mother)?;
        w.write_bit(mem.has_father)?;
        w.write_bit(extra)?;

        if mem.has_id {
            str_pool.push(ped.text.slice_ref(mem.id))?;
        }
        if label_mode == 2 {
            str_pool.push(ped.text.slice_ref(mem.display_label))?;
        }
        if mem.has_family {
            str_pool.push(ped.text.slice_ref(mem.family))?;
        }
        let mut g = 0usize;
        while g < mem.given_len as usize {
            str_pool.push(ped.text.slice_ref(at(&mem.given, g)))?;
            g += 1;
        }

        if mem.has_birth_year {
            w.write_bits((mem.birth_year - MIN_YEAR) as u64, 8)?;
        }
        if mem.has_age_years {
            w.write_bits(mem.age_years as u64, 7)?;
        }
        if mem.has_deceased_year {
            w.write_bits((mem.deceased_year - MIN_YEAR) as u64, 8)?;
        }
        if mem.has_mother {
            w.write_bits(mem.mother_index as u64, 6)?;
        }
        if mem.has_father {
            w.write_bits(mem.father_index as u64, 6)?;
        }
        if extra {
            w.write_bit(mem.adopted)?;
            w.write_bits(mem.twin_group as u64, 3)?;
            if mem.twin_group > 0 {
                w.write_bit(mem.monozygotic)?;
            }
            w.write_bit(mem.has_consang)?;
            if mem.has_consang {
                w.write_bits(mem.consang_partner_index as u64, 6)?;
            }
            w.write_bits(mem.fmh_status as u64, 2)?;
        }

        // Conditions
        if mem.cond_len == 0 {
            w.write_bit(false)?;
        } else {
            w.write_bit(true)?;
            w.write_bits((mem.cond_len - 1) as u64, 3)?;
            let mut c = 0usize;
            while c < mem.cond_len as usize {
                let cond = mem.conds.get(c).ok_or(malformed("condition index out of bounds"))?;
                w.write_bits(cond.condition as u64, 5)?;
                if cond.condition == COND_CUSTOM {
                    write_cc(&mut w, &mut str_pool, &ped.text, &ped.codings, cond.condition_cc)?;
                }
                w.write_bit(cond.has_custom_label)?;
                w.write_bit(cond.has_onset_age)?;
                w.write_bit(cond.contributed_to_death)?;
                if i == 0 {
                    w.write_bits(cond.clinical_status as u64, 3)?;
                }
                if cond.has_custom_label {
                    str_pool.push(ped.text.slice_ref(cond.custom_label))?;
                }
                if cond.has_onset_age {
                    w.write_bits(cond.onset_age as u64, 7)?;
                }
                c += 1;
            }
        }

        // Variants
        if mem.var_len == 0 {
            w.write_bit(false)?;
        } else {
            w.write_bit(true)?;
            w.write_bits((mem.var_len - 1) as u64, 2)?;
            let mut v = 0usize;
            while v < mem.var_len as usize {
                let var = mem.vars.get(v).ok_or(malformed("variant index out of bounds"))?;
                w.write_bits(var.gene_code as u64, 5)?;
                w.write_bits(var.status as u64, 4)?;
                if var.status == STATUS_CUSTOM {
                    write_cc(&mut w, &mut str_pool, &ped.text, &ped.codings, var.status_cc)?;
                }
                w.write_bit(var.has_variant)?;
                if var.gene_code == GENE_ESCAPE {
                    w.write_bit(var.has_custom_hgnc)?;
                    str_pool.push(ped.text.slice_ref(var.custom_gene))?;
                    if var.has_custom_hgnc {
                        str_pool.push(ped.text.slice_ref(var.custom_hgnc))?;
                    }
                }
                if var.has_variant {
                    let vs = ped.text.slice_ref(var.variant);
                    if let Some(prev) = last_variant {
                        if ped.text.slice_ref(prev) == vs {
                            w.write_bit(true)?;
                        } else {
                            w.write_bit(false)?;
                            str_pool.push(vs)?;
                            last_variant = Some(var.variant);
                        }
                    } else {
                        str_pool.push(vs)?;
                        last_variant = Some(var.variant);
                    }
                }
                v += 1;
            }
        }

        i += 1;
    }

    if ped.shlink.present {
        encode_shlink_pooled(&mut w, &ped.text, &ped.shlink, &mut str_pool)?;
    }

    let structured = w.finish();
    let scratch_len = PROFILE.encode_scratch_bytes(MAX_STR_POOL_BYTES);
    let scratch = alloc::<M, u8>(m, scratch_len)?;
    let out = alloc::<M, u8>(m, MAX_CARD_BYTES)?;
    let total = write_versioned_pooled_into(out, header, &str_pool, structured, PROFILE, scratch)?;
    Ok(out.get(..total).unwrap_or(&[]))
}

pub fn decode_wire<M: Mem>(m: &mut M, input: &[u8]) -> R<Pedigree> {
    if input.is_empty() {
        return Err(malformed("empty payload"));
    }
    if input.len() > MAX_CARD_BYTES {
        return Err(limit("payload exceeds 4096-byte card limit"));
    }

    let header = at(input, 0);
    let version = header >> 5;
    if version != WIRE_VERSION {
        return Err(unsupported("unsupported wire version"));
    }

    let has_shlink = (header & HDR_SHLINK) != 0;
    let has_counselor = (header & HDR_COUNSELOR) != 0;
    let has_clinic = (header & HDR_CLINIC) != 0;
    let has_indication = (header & HDR_INDICATION) != 0;
    let has_ancestry = (header & HDR_ANCESTRY) != 0;

    let pool_out = alloc::<M, u8>(m, MAX_STR_POOL_BYTES)?;
    let scratch = alloc::<M, u8>(m, PROFILE.decode_scratch_bytes())?;
    let (mut str_pool, structured) =
        read_pool_section(input.get(1..).unwrap_or(&[]), PROFILE, pool_out, scratch)?;

    let mut ped = Pedigree::new(m)?;
    if has_counselor {
        ped.has_counselor = true;
        ped.counselor_name = str_pool.next_ref(m, &mut ped.text, MAX_COUNSELOR_LEN)?;
    }
    if has_clinic {
        ped.has_clinic = true;
        ped.clinic_name = str_pool.next_ref(m, &mut ped.text, MAX_CLINIC_LEN)?;
    }
    if has_indication {
        ped.has_indication = true;
        ped.indication = str_pool.next_ref(m, &mut ped.text, MAX_INDICATION_LEN)?;
    }
    if has_ancestry {
        ped.has_ancestry = true;
        ped.ancestry_notes = str_pool.next_ref(m, &mut ped.text, MAX_ANCESTRY_LEN)?;
    }

    let mut r = BitReader::new(structured);
    ped.has_recorded_date = r.read_bit()?;
    if ped.has_recorded_date {
        ped.recorded_days = r.read_bits(16)? as u16;
    }
    let n_minus_1 = r.read_bits(6)? as usize;
    let n = n_minus_1 + 1;
    if n > MAX_MEMBERS {
        return Err(malformed("member count exceeds maximum of 48"));
    }

    let mut last_variant: Option<StrRef> = None;
    let mut i = 0usize;
    while i < n {
        let mut mem = PedigreeMember::default();
        mem.sex = r.read_bits(2)? as u8;
        mem.vital_status = r.read_bits(2)? as u8;
        if mem.vital_status as usize >= VITAL_NAMES.len() {
            return Err(malformed("invalid vitalStatus code"));
        }
        mem.relation = r.read_bits(5)? as u8;
        if mem.relation == REL_CUSTOM {
            mem.relation_cc = read_cc(m, &mut r, &mut str_pool, &mut ped.text, &mut ped.codings)?;
        } else if mem.relation as usize >= REL_COUNT {
            return Err(malformed("invalid relationToProband code"));
        }

        mem.has_id = r.read_bit()?;
        let label_mode = r.read_bits(2)?;
        if label_mode == 3 || (label_mode == 1 && mem.relation == REL_CUSTOM) {
            return Err(malformed("invalid displayLabel mode"));
        }
        mem.has_display_label = label_mode != 0;
        mem.has_family = r.read_bit()?;
        mem.given_len = r.read_bits(3)? as u8;
        if mem.given_len as usize > MAX_GIVEN {
            return Err(malformed("given name count exceeds maximum of 4"));
        }
        mem.has_birth_year = r.read_bit()?;
        mem.has_age_years = r.read_bit()?;
        mem.has_deceased_year = r.read_bit()?;
        mem.has_mother = r.read_bit()?;
        mem.has_father = r.read_bit()?;
        let extra = r.read_bit()?;

        if mem.has_id {
            mem.id = str_pool.next_ref(m, &mut ped.text, MAX_MEMBER_ID_LEN)?;
        }
        if label_mode == 1 {
            if let Some(rel) = RELATIONS.get(mem.relation as usize) {
                mem.display_label = ped.text.push_str(m, rel.default_label)?;
            }
        } else if label_mode == 2 {
            mem.display_label = str_pool.next_ref(m, &mut ped.text, MAX_DISPLAY_LABEL_LEN)?;
        }
        if mem.has_family {
            mem.family = str_pool.next_ref(m, &mut ped.text, MAX_FAMILY_LEN)?;
        }
        let mut g = 0usize;
        while g < mem.given_len as usize {
            let gr = str_pool.next_ref(m, &mut ped.text, MAX_GIVEN_LEN)?;
            put(&mut mem.given, g, gr);
            g += 1;
        }

        if mem.has_birth_year {
            let off = r.read_bits(8)? as u16;
            let yr = MIN_YEAR + off;
            if yr > MAX_YEAR {
                return Err(malformed("birthYear out of range"));
            }
            mem.birth_year = yr;
        }
        if mem.has_age_years {
            let age = r.read_bits(7)? as u8;
            if age < MIN_AGE_YEARS || age > MAX_AGE_YEARS {
                return Err(malformed("ageYears out of range"));
            }
            mem.age_years = age;
        }
        if mem.has_deceased_year {
            let off = r.read_bits(8)? as u16;
            let yr = MIN_YEAR + off;
            if yr > MAX_YEAR {
                return Err(malformed("deceasedYear out of range"));
            }
            mem.deceased_year = yr;
        }
        if mem.has_mother {
            mem.mother_index = r.read_bits(6)? as u8;
        }
        if mem.has_father {
            mem.father_index = r.read_bits(6)? as u8;
        }
        if extra {
            mem.adopted = r.read_bit()?;
            mem.twin_group = r.read_bits(3)? as u8;
            if mem.twin_group > 0 {
                mem.monozygotic = r.read_bit()?;
            }
            mem.has_consang = r.read_bit()?;
            if mem.has_consang {
                mem.consang_partner_index = r.read_bits(6)? as u8;
            }
            mem.fmh_status = r.read_bits(2)? as u8;
            if mem.fmh_status as usize >= FMH_STATUS_NAMES.len() {
                return Err(malformed("invalid family history status code"));
            }
            if !mem.has_extra_graph() {
                return Err(malformed("non-canonical empty extra-graph block"));
            }
        }

        // Conditions
        let has_conds = r.read_bit()?;
        if has_conds {
            let clen = (r.read_bits(3)? as usize) + 1;
            mem.cond_len = clen as u8;
            let mut c = 0usize;
            while c < clen {
                let mut cond = PedigreeCondition::default();
                cond.condition = r.read_bits(5)? as u8;
                if cond.condition == COND_CUSTOM {
                    cond.condition_cc =
                        read_cc(m, &mut r, &mut str_pool, &mut ped.text, &mut ped.codings)?;
                } else if cond.condition as usize >= COND_COUNT {
                    return Err(malformed("invalid condition code"));
                }
                cond.has_custom_label = r.read_bit()?;
                cond.has_onset_age = r.read_bit()?;
                cond.contributed_to_death = r.read_bit()?;
                if i == 0 {
                    let cs = r.read_bits(3)? as u8;
                    if cs as usize >= COND_CLIN_COUNT {
                        return Err(malformed("invalid Condition.clinicalStatus code"));
                    }
                    cond.clinical_status = cs;
                }
                if cond.has_custom_label {
                    cond.custom_label =
                        str_pool.next_ref(m, &mut ped.text, MAX_CUSTOM_LABEL_LEN)?;
                }
                if cond.has_onset_age {
                    let age = r.read_bits(7)? as u8;
                    if age < MIN_AGE_YEARS || age > MAX_AGE_YEARS {
                        return Err(malformed("onsetAgeYears out of range"));
                    }
                    cond.onset_age = age;
                }
                put(&mut mem.conds, c, cond);
                c += 1;
            }
        }

        // Variants
        let has_vars = r.read_bit()?;
        if has_vars {
            let vlen = (r.read_bits(2)? as usize) + 1;
            mem.var_len = vlen as u8;
            let mut v = 0usize;
            while v < vlen {
                let mut var = GeneticVariant::default();
                var.gene_code = r.read_bits(5)? as u8;
                var.status = r.read_bits(4)? as u8;
                if var.status == STATUS_CUSTOM {
                    var.status_cc =
                        read_cc(m, &mut r, &mut str_pool, &mut ped.text, &mut ped.codings)?;
                } else if var.status as usize >= STATUS_COUNT {
                    return Err(malformed("invalid variant status code"));
                }
                var.has_variant = r.read_bit()?;
                if var.gene_code == GENE_ESCAPE {
                    var.has_custom_hgnc = r.read_bit()?;
                    var.custom_gene = str_pool.next_ref(m, &mut ped.text, MAX_GENE_LEN)?;
                    if var.has_custom_hgnc {
                        var.custom_hgnc = str_pool.next_ref(m, &mut ped.text, MAX_GENE_LEN)?;
                    }
                }
                if var.has_variant {
                    if let Some(prev) = last_variant {
                        let same = r.read_bit()?;
                        if same {
                            var.variant = prev;
                        } else {
                            let vr = str_pool.next_ref(m, &mut ped.text, MAX_VARIANT_LEN)?;
                            var.variant = vr;
                            last_variant = Some(vr);
                        }
                    } else {
                        let vr = str_pool.next_ref(m, &mut ped.text, MAX_VARIANT_LEN)?;
                        var.variant = vr;
                        last_variant = Some(vr);
                    }
                }
                put(&mut mem.vars, v, var);
                v += 1;
            }
        }

        ped.members.push(m, mem)?;
        i += 1;
    }

    if has_shlink {
        ped.shlink = decode_shlink_pooled(&mut r, m, &mut ped.text, &mut str_pool)?;
    }

    r.finish()?;
    str_pool.finish()?;
    ped.validate()?;

    // Strict canonicality check: re-encoded wire bytes must match input byte-for-byte.
    let canonical = encode_wire(m, &ped)?;
    if canonical != input {
        return Err(malformed("non-canonical wire encoding"));
    }

    Ok(ped)
}
