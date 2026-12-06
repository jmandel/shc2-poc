//! Strict zero-float JSON input parser for `GeneticPedigree`.

use crate::model::*;
use crate::tables::*;
use shc2_codec_kit::json::JsonReader;
use shc2_codec_kit::mem::*;
use shc2_codec_kit::shlink::parse_shlink_json;

fn parse_u32_digits(s: &[u8]) -> Option<u32> {
    if s.is_empty() {
        return None;
    }
    let mut v = 0u32;
    for &c in s {
        if c < b'0' || c > b'9' {
            return None;
        }
        v = v.checked_mul(10)?.checked_add((c - b'0') as u32)?;
    }
    Some(v)
}

fn parse_iso_date1900(s: &[u8]) -> R<u16> {
    if s.len() != 10 || at(s, 4) != b'-' || at(s, 7) != b'-' {
        return Err(malformed("recordedDate must be YYYY-MM-DD"));
    }
    let y = s.get(0..4).and_then(parse_u32_digits).ok_or(malformed("invalid recordedDate year"))?;
    let mo = s.get(5..7).and_then(parse_u32_digits).ok_or(malformed("invalid recordedDate month"))?;
    let d = s.get(8..10).and_then(parse_u32_digits).ok_or(malformed("invalid recordedDate day"))?;
    civil_to_days1900(y, mo, d).ok_or(malformed("recordedDate out of range (1900-01-01..=2079-06-06)"))
}

fn mark_seen(seen: &mut u32, bit: u8) -> R<()> {
    let mask = 1u32 << bit;
    if (*seen & mask) != 0 {
        return Err(malformed("duplicate JSON field"));
    }
    *seen |= mask;
    Ok(())
}

fn parse_coding<M: Mem>(jr: &mut JsonReader, m: &mut M, text: &mut Buf) -> R<Coding> {
    let mut c = Coding::default();
    let mut seen = 0u32;
    jr.read_object(|r, key| {
        if key == b"system" {
            mark_seen(&mut seen, 0)?;
            let s = r.parse_str(m, text, MAX_CC_SYSTEM_LEN)?;
            validate_text(text.slice_ref(s), MAX_CC_SYSTEM_LEN)?;
            c.has_system = true;
            c.system = s;
        } else if key == b"code" {
            mark_seen(&mut seen, 1)?;
            let s = r.parse_str(m, text, MAX_CC_CODE_LEN)?;
            validate_text(text.slice_ref(s), MAX_CC_CODE_LEN)?;
            c.has_code = true;
            c.code = s;
        } else if key == b"display" {
            mark_seen(&mut seen, 2)?;
            let s = r.parse_str(m, text, MAX_CC_DISPLAY_LEN)?;
            validate_text(text.slice_ref(s), MAX_CC_DISPLAY_LEN)?;
            c.has_display = true;
            c.display = s;
        } else {
            return Err(malformed("unknown field in Coding"));
        }
        Ok(())
    })?;
    if !c.has_system && !c.has_code && !c.has_display {
        return Err(malformed("Coding requires at least one of system, code, or display"));
    }
    Ok(c)
}

#[inline(never)]
fn parse_cc<M: Mem>(
    jr: &mut JsonReader,
    m: &mut M,
    text: &mut Buf,
    codings: &mut Av<Coding>,
) -> R<CustomCc> {
    let mut cc = CustomCc::default();
    let mut seen = 0u32;
    jr.read_object(|r, key| {
        if key == b"coding" {
            mark_seen(&mut seen, 0)?;
            if codings.n > u16::MAX as usize {
                return Err(limit("too many codings in card"));
            }
            cc.coding_start = codings.n as u16;
            let mut count = 0usize;
            r.read_array(|ar| {
                if count >= MAX_CC_CODINGS {
                    return Err(limit("CodeableConcept.coding exceeds 4 entries"));
                }
                let c = parse_coding(ar, m, text)?;
                codings.push(m, c)?;
                count += 1;
                Ok(())
            })?;
            if count == 0 {
                return Err(malformed("CodeableConcept.coding must not be empty"));
            }
            cc.coding_len = count as u8;
        } else if key == b"text" {
            mark_seen(&mut seen, 1)?;
            let s = r.parse_str(m, text, MAX_CC_TEXT_LEN)?;
            validate_text(text.slice_ref(s), MAX_CC_TEXT_LEN)?;
            cc.has_text = true;
            cc.text = s;
        } else {
            return Err(malformed("unknown field in CodeableConcept"));
        }
        Ok(())
    })?;
    if cc.coding_len == 0 && !cc.has_text {
        return Err(malformed("CodeableConcept requires non-empty coding or text"));
    }
    Ok(cc)
}

fn parse_person_name<M: Mem>(
    jr: &mut JsonReader,
    m: &mut M,
    text: &mut Buf,
    mem: &mut PedigreeMember,
) -> R<()> {
    let mut seen = 0u32;
    jr.read_object(|r, key| {
        if key == b"family" {
            mark_seen(&mut seen, 0)?;
            let s = r.parse_str(m, text, MAX_FAMILY_LEN)?;
            validate_text(text.slice_ref(s), MAX_FAMILY_LEN)?;
            mem.has_family = true;
            mem.family = s;
        } else if key == b"given" {
            mark_seen(&mut seen, 1)?;
            let mut count = 0usize;
            r.read_array(|ar| {
                if count >= MAX_GIVEN {
                    return Err(limit("name.given exceeds maximum of 4"));
                }
                let s = ar.parse_str(m, text, MAX_GIVEN_LEN)?;
                validate_text(text.slice_ref(s), MAX_GIVEN_LEN)?;
                put(&mut mem.given, count, s);
                count += 1;
                Ok(())
            })?;
            if count == 0 {
                return Err(malformed("name.given must not be empty when present"));
            }
            mem.given_len = count as u8;
        } else {
            return Err(malformed("unknown field in member.name"));
        }
        Ok(())
    })?;
    if !mem.has_family && mem.given_len == 0 {
        return Err(malformed("member.name must include family and/or given"));
    }
    Ok(())
}

fn parse_condition<M: Mem>(
    jr: &mut JsonReader,
    m: &mut M,
    text: &mut Buf,
    codings: &mut Av<Coding>,
) -> R<PedigreeCondition> {
    let mut cond = PedigreeCondition::default();
    let mut seen = 0u32;
    let mut has_cond = false;
    jr.read_object(|r, key| {
        if key == b"condition" {
            mark_seen(&mut seen, 0)?;
            match r.peek() {
                Some(b'{') => {
                    cond.condition = COND_CUSTOM;
                    cond.condition_cc = parse_cc(r, m, text, codings)?;
                }
                Some(b'"') => {
                    let s = r.parse_str(m, text, 64)?;
                    let code = lookup_condition(text.slice_ref(s))
                        .ok_or(malformed("unknown condition code"))?;
                    cond.condition = code;
                }
                _ => return Err(malformed("unknown condition code")),
            }
            has_cond = true;
        } else if key == b"customLabel" {
            mark_seen(&mut seen, 1)?;
            let s = r.parse_str(m, text, MAX_CUSTOM_LABEL_LEN)?;
            validate_text(text.slice_ref(s), MAX_CUSTOM_LABEL_LEN)?;
            cond.has_custom_label = true;
            cond.custom_label = s;
        } else if key == b"onsetAgeYears" {
            mark_seen(&mut seen, 2)?;
            let v = r.parse_u64()?;
            if v > MAX_AGE_YEARS as u64 {
                return Err(malformed("onsetAgeYears out of range (0..=120)"));
            }
            cond.has_onset_age = true;
            cond.onset_age = v as u8;
        } else if key == b"contributedToDeath" {
            mark_seen(&mut seen, 3)?;
            cond.contributed_to_death = r.parse_bool()?;
        } else {
            return Err(malformed("unknown field in condition"));
        }
        Ok(())
    })?;
    if !has_cond {
        return Err(malformed("condition.condition is required"));
    }
    Ok(cond)
}

fn parse_variant<M: Mem>(
    jr: &mut JsonReader,
    m: &mut M,
    text: &mut Buf,
    codings: &mut Av<Coding>,
) -> R<GeneticVariant> {
    let mut var = GeneticVariant::default();
    let mut seen = 0u32;
    let mut has_gene = false;
    let mut has_status = false;
    jr.read_object(|r, key| {
        if key == b"gene" {
            mark_seen(&mut seen, 0)?;
            let s = r.parse_str(m, text, MAX_GENE_LEN)?;
            let gs = text.slice_ref(s);
            validate_text(gs, MAX_GENE_LEN)?;
            if let Some(code) = lookup_gene(gs) {
                var.gene_code = code;
            } else {
                var.gene_code = GENE_ESCAPE;
                var.custom_gene = s;
            }
            has_gene = true;
        } else if key == b"variant" {
            mark_seen(&mut seen, 1)?;
            let s = r.parse_str(m, text, MAX_VARIANT_LEN)?;
            validate_text(text.slice_ref(s), MAX_VARIANT_LEN)?;
            var.has_variant = true;
            var.variant = s;
        } else if key == b"status" {
            mark_seen(&mut seen, 2)?;
            match r.peek() {
                Some(b'{') => {
                    var.status = STATUS_CUSTOM;
                    var.status_cc = parse_cc(r, m, text, codings)?;
                }
                Some(b'"') => {
                    let s = r.parse_str(m, text, 32)?;
                    let code = lookup_variant_status(text.slice_ref(s))
                        .ok_or(malformed("unknown variant status"))?;
                    var.status = code;
                }
                _ => return Err(malformed("unknown variant status")),
            }
            has_status = true;
        } else {
            return Err(malformed("unknown field in variant"));
        }
        Ok(())
    })?;
    if !has_gene {
        return Err(malformed("variant.gene is required"));
    }
    if !has_status {
        return Err(malformed("variant.status is required"));
    }
    Ok(var)
}

fn parse_member<M: Mem>(
    jr: &mut JsonReader,
    m: &mut M,
    text: &mut Buf,
    codings: &mut Av<Coding>,
) -> R<PedigreeMember> {
    let mut mem = PedigreeMember::default();
    let mut seen = 0u32;
    let mut has_sex = false;
    let mut has_vital = false;
    let mut has_rel = false;
    let mut saw_mono = false;

    jr.read_object(|r, key| {
        if key == b"id" {
            mark_seen(&mut seen, 0)?;
            let s = r.parse_str(m, text, MAX_MEMBER_ID_LEN)?;
            validate_text(text.slice_ref(s), MAX_MEMBER_ID_LEN)?;
            mem.has_id = true;
            mem.id = s;
        } else if key == b"displayLabel" {
            mark_seen(&mut seen, 1)?;
            let s = r.parse_str(m, text, MAX_DISPLAY_LABEL_LEN)?;
            validate_text(text.slice_ref(s), MAX_DISPLAY_LABEL_LEN)?;
            mem.has_display_label = true;
            mem.display_label = s;
        } else if key == b"name" {
            mark_seen(&mut seen, 2)?;
            parse_person_name(r, m, text, &mut mem)?;
        } else if key == b"sex" {
            mark_seen(&mut seen, 3)?;
            let s = r.parse_str(m, text, 16)?;
            mem.sex = lookup_sex(text.slice_ref(s)).ok_or(malformed("unknown sex value"))?;
            has_sex = true;
        } else if key == b"birthYear" {
            mark_seen(&mut seen, 4)?;
            let v = r.parse_u64()?;
            if v < MIN_YEAR as u64 || v > MAX_YEAR as u64 {
                return Err(malformed("birthYear out of range (1850..=2100)"));
            }
            mem.has_birth_year = true;
            mem.birth_year = v as u16;
        } else if key == b"vitalStatus" {
            mark_seen(&mut seen, 5)?;
            let s = r.parse_str(m, text, 16)?;
            mem.vital_status =
                lookup_vital(text.slice_ref(s)).ok_or(malformed("unknown vitalStatus value"))?;
            has_vital = true;
        } else if key == b"status" {
            mark_seen(&mut seen, 17)?;
            let s = r.parse_str(m, text, 24)?;
            mem.fmh_status = lookup_fmh_status(text.slice_ref(s))
                .ok_or(malformed("unknown family history status value"))?;
        } else if key == b"ageYears" {
            mark_seen(&mut seen, 6)?;
            let v = r.parse_u64()?;
            if v > MAX_AGE_YEARS as u64 {
                return Err(malformed("ageYears out of range (0..=120)"));
            }
            mem.has_age_years = true;
            mem.age_years = v as u8;
        } else if key == b"deceasedYear" {
            mark_seen(&mut seen, 7)?;
            let v = r.parse_u64()?;
            if v < MIN_YEAR as u64 || v > MAX_YEAR as u64 {
                return Err(malformed("deceasedYear out of range (1850..=2100)"));
            }
            mem.has_deceased_year = true;
            mem.deceased_year = v as u16;
        } else if key == b"relationToProband" {
            mark_seen(&mut seen, 8)?;
            match r.peek() {
                Some(b'{') => {
                    mem.relation = REL_CUSTOM;
                    mem.relation_cc = parse_cc(r, m, text, codings)?;
                }
                Some(b'"') => {
                    let s = r.parse_str(m, text, 32)?;
                    mem.relation = lookup_relation(text.slice_ref(s))
                        .ok_or(malformed("unknown relationToProband value"))?;
                }
                _ => return Err(malformed("unknown relationToProband value")),
            }
            has_rel = true;
        } else if key == b"motherIndex" {
            mark_seen(&mut seen, 9)?;
            let v = r.parse_u64()?;
            if v >= MAX_MEMBERS as u64 {
                return Err(malformed("motherIndex out of range"));
            }
            mem.has_mother = true;
            mem.mother_index = v as u8;
        } else if key == b"fatherIndex" {
            mark_seen(&mut seen, 10)?;
            let v = r.parse_u64()?;
            if v >= MAX_MEMBERS as u64 {
                return Err(malformed("fatherIndex out of range"));
            }
            mem.has_father = true;
            mem.father_index = v as u8;
        } else if key == b"adopted" {
            mark_seen(&mut seen, 11)?;
            mem.adopted = r.parse_bool()?;
        } else if key == b"twinGroup" {
            mark_seen(&mut seen, 12)?;
            let v = r.parse_u64()?;
            if v < 1 || v > 7 {
                return Err(malformed("twinGroup out of range (1..=7)"));
            }
            mem.twin_group = v as u8;
        } else if key == b"monozygotic" {
            mark_seen(&mut seen, 13)?;
            mem.monozygotic = r.parse_bool()?;
            saw_mono = true;
        } else if key == b"consanguineousPartnerIndex" {
            mark_seen(&mut seen, 14)?;
            let v = r.parse_u64()?;
            if v >= MAX_MEMBERS as u64 {
                return Err(malformed("consanguineousPartnerIndex out of range"));
            }
            mem.has_consang = true;
            mem.consang_partner_index = v as u8;
        } else if key == b"conditions" {
            mark_seen(&mut seen, 15)?;
            let mut count = 0usize;
            r.read_array(|ar| {
                if count >= MAX_CONDITIONS {
                    return Err(limit("member.conditions exceeds maximum of 8"));
                }
                let c = parse_condition(ar, m, text, codings)?;
                put(&mut mem.conds, count, c);
                count += 1;
                Ok(())
            })?;
            mem.cond_len = count as u8;
        } else if key == b"variants" {
            mark_seen(&mut seen, 16)?;
            let mut count = 0usize;
            r.read_array(|ar| {
                if count >= MAX_VARIANTS {
                    return Err(limit("member.variants exceeds maximum of 4"));
                }
                let v = parse_variant(ar, m, text, codings)?;
                put(&mut mem.vars, count, v);
                count += 1;
                Ok(())
            })?;
            mem.var_len = count as u8;
        } else {
            return Err(malformed("unknown field in member"));
        }
        Ok(())
    })?;

    if !has_sex {
        return Err(malformed("member.sex is required"));
    }
    if !has_vital {
        return Err(malformed("member.vitalStatus is required"));
    }
    if !has_rel {
        return Err(malformed("member.relationToProband is required"));
    }
    if saw_mono && mem.twin_group == 0 {
        return Err(malformed("monozygotic requires twinGroup"));
    }
    Ok(mem)
}

pub fn parse_pedigree_json<M: Mem>(m: &mut M, input: &[u8]) -> R<Pedigree> {
    if input.is_empty() {
        return Err(malformed("empty JSON input"));
    }
    let mut ped = Pedigree::new(m)?;
    let mut jr = JsonReader::new(input);
    let mut seen = 0u32;
    let mut has_date = false;
    let mut has_members = false;

    jr.read_object(|r, key| {
        if key == b"recordedDate" {
            mark_seen(&mut seen, 0)?;
            let s = r.parse_str(m, &mut ped.text, 16)?;
            ped.recorded_days = parse_iso_date1900(ped.text.slice_ref(s))?;
            has_date = true;
        } else if key == b"counselorName" {
            mark_seen(&mut seen, 1)?;
            let s = r.parse_str(m, &mut ped.text, MAX_COUNSELOR_LEN)?;
            validate_text(ped.text.slice_ref(s), MAX_COUNSELOR_LEN)?;
            ped.has_counselor = true;
            ped.counselor_name = s;
        } else if key == b"clinicName" {
            mark_seen(&mut seen, 2)?;
            let s = r.parse_str(m, &mut ped.text, MAX_CLINIC_LEN)?;
            validate_text(ped.text.slice_ref(s), MAX_CLINIC_LEN)?;
            ped.has_clinic = true;
            ped.clinic_name = s;
        } else if key == b"indication" {
            mark_seen(&mut seen, 3)?;
            let s = r.parse_str(m, &mut ped.text, MAX_INDICATION_LEN)?;
            validate_text(ped.text.slice_ref(s), MAX_INDICATION_LEN)?;
            ped.has_indication = true;
            ped.indication = s;
        } else if key == b"ancestryNotes" {
            mark_seen(&mut seen, 4)?;
            let s = r.parse_str(m, &mut ped.text, MAX_ANCESTRY_LEN)?;
            validate_text(ped.text.slice_ref(s), MAX_ANCESTRY_LEN)?;
            ped.has_ancestry = true;
            ped.ancestry_notes = s;
        } else if key == b"members" {
            mark_seen(&mut seen, 5)?;
            r.read_array(|ar| {
                if ped.members.n >= MAX_MEMBERS {
                    return Err(limit("members array exceeds maximum of 48"));
                }
                let mem = parse_member(ar, m, &mut ped.text, &mut ped.codings)?;
                ped.members.push(m, mem)
            })?;
            has_members = true;
        } else if key == b"shlink" {
            mark_seen(&mut seen, 6)?;
            ped.shlink = parse_shlink_json(r, m, &mut ped.text)?;
        } else {
            return Err(malformed("unknown top-level field in GeneticPedigree"));
        }
        Ok(())
    })?;

    jr.ensure_eof()?;

    if !has_date {
        return Err(malformed("recordedDate is required"));
    }
    if !has_members {
        return Err(malformed("members is required"));
    }

    ped.validate()?;
    Ok(ped)
}
