//! Strict zero-float JSON input parser for `GrowthChart` with duplicate-key, unknown-key,
//! range, and cross-field validation.

use crate::model::*;
use shc2_codec_kit::{
    alloc, base64url_decode_32, limit, malformed, put, Buf, JsonReader, Mem, ShlInput, StrRef, R,
};

const MAX_SHL_URL_LEN: usize = 512;
const MAX_SHL_FLAG_LEN: usize = 16;
const MAX_SHL_LABEL_LEN: usize = 128;

fn check_dup(mask: &mut u32, bit: u32) -> R<()> {
    if (*mask & bit) != 0 {
        return Err(malformed("duplicate JSON object key"));
    }
    *mask |= bit;
    Ok(())
}

fn parse_text<M: Mem>(
    jr: &mut JsonReader,
    m: &mut M,
    text: &mut Buf,
    max_len: usize,
) -> R<StrRef> {
    let r = jr.parse_str(m, text, max_len)?;
    validate_text(text.slice_ref(r), max_len)?;
    Ok(r)
}

fn parse_patient<M: Mem>(jr: &mut JsonReader, m: &mut M, text: &mut Buf) -> R<Patient> {
    let mut p = Patient::default();
    let mut seen: u32 = 0;

    jr.read_object(|r, key| {
        if key == b"family" {
            check_dup(&mut seen, 1 << 0)?;
            p.family = parse_text(r, m, text, MAX_NAME_LEN)?;
        } else if key == b"given" {
            check_dup(&mut seen, 1 << 1)?;
            let mut n = 0usize;
            r.read_array(|ar| {
                if n >= MAX_GIVEN_NAMES {
                    return Err(limit("patient.given exceeds 4 entries"));
                }
                let g = parse_text(ar, m, text, MAX_NAME_LEN)?;
                put(&mut p.given, n, g);
                n += 1;
                Ok(())
            })?;
            if n == 0 {
                return Err(malformed("patient.given must not be empty"));
            }
            p.ngiven = n as u8;
        } else if key == b"birthDate" {
            check_dup(&mut seen, 1 << 2)?;
            let sref = r.parse_str(m, text, 16)?;
            p.birth_days = parse_birth_days(text.slice_ref(sref))?;
        } else if key == b"sex" {
            check_dup(&mut seen, 1 << 3)?;
            let sref = r.parse_str(m, text, 16)?;
            let s = text.slice_ref(sref);
            if s == b"male" {
                p.sex = SEX_MALE;
            } else if s == b"female" {
                p.sex = SEX_FEMALE;
            } else {
                return Err(malformed("patient.sex must be \"male\" or \"female\""));
            }
        } else if key == b"gestationalAgeWeeks" {
            check_dup(&mut seen, 1 << 4)?;
            let v = r.parse_u64()?;
            if v < MIN_GA_WEEKS as u64 || v > MAX_GA_WEEKS as u64 {
                return Err(malformed("gestationalAgeWeeks must be 22..=44"));
            }
            p.has_ga_weeks = true;
            p.ga_weeks = v as u8;
        } else if key == b"gestationalAgeDays" {
            check_dup(&mut seen, 1 << 5)?;
            let v = r.parse_u64()?;
            if v > MAX_GA_DAYS as u64 {
                return Err(malformed("gestationalAgeDays must be 0..=6"));
            }
            p.has_ga_days = true;
            p.ga_days = v as u8;
        } else if key == b"midParentalHeightMm" {
            check_dup(&mut seen, 1 << 6)?;
            let v = r.parse_u64()?;
            if v < MIN_MPH_MM as u64 || v > MAX_MPH_MM as u64 {
                return Err(malformed("midParentalHeightMm must be 1200..=2100"));
            }
            p.has_mph = true;
            p.mph_mm = v as u16;
        } else {
            return Err(malformed("unknown field in patient object"));
        }
        Ok(())
    })?;

    if (seen & (1 << 2)) == 0 {
        return Err(malformed("patient.birthDate is required"));
    }
    if (seen & (1 << 3)) == 0 {
        return Err(malformed("patient.sex is required"));
    }
    if p.has_ga_days && !p.has_ga_weeks {
        return Err(malformed("gestationalAgeDays requires gestationalAgeWeeks"));
    }
    Ok(p)
}

fn parse_provider<M: Mem>(jr: &mut JsonReader, m: &mut M, text: &mut Buf) -> R<Provider> {
    let mut pr = Provider::default();
    let mut seen: u32 = 0;

    jr.read_object(|r, key| {
        if key == b"name" {
            check_dup(&mut seen, 1 << 0)?;
            pr.name = parse_text(r, m, text, MAX_PROVIDER_LEN)?;
        } else if key == b"clinicName" {
            check_dup(&mut seen, 1 << 1)?;
            pr.clinic_name = parse_text(r, m, text, MAX_PROVIDER_LEN)?;
        } else {
            return Err(malformed("unknown field in provider object"));
        }
        Ok(())
    })?;

    if pr.is_empty() {
        return Err(malformed("provider must contain name and/or clinicName"));
    }
    Ok(pr)
}

fn parse_shlink<M: Mem>(jr: &mut JsonReader, m: &mut M, text: &mut Buf) -> R<ShlInput> {
    let mut shl = ShlInput { present: true, ..ShlInput::default() };
    let mut seen: u32 = 0;

    jr.read_object(|r, key| {
        if key == b"url" {
            check_dup(&mut seen, 1 << 0)?;
            let sref = parse_text(r, m, text, MAX_SHL_URL_LEN)?;
            let u = text.slice_ref(sref);
            if u == b"https://" {
                return Err(malformed("shlink.url must not be bare https://"));
            }
            shl.url = sref;
        } else if key == b"key" {
            check_dup(&mut seen, 1 << 1)?;
            let sref = r.parse_str(m, text, 64)?;
            shl.key = base64url_decode_32(text.slice_ref(sref))?;
        } else if key == b"exp" {
            check_dup(&mut seen, 1 << 2)?;
            let exp = r.parse_u64()?;
            if exp > MAX_SAFE_INT {
                return Err(malformed("shlink.exp exceeds safe integer range"));
            }
            shl.has_exp = true;
            shl.exp = exp;
        } else if key == b"flag" {
            check_dup(&mut seen, 1 << 3)?;
            shl.flag = parse_text(r, m, text, MAX_SHL_FLAG_LEN)?;
            shl.has_flag = true;
        } else if key == b"label" {
            check_dup(&mut seen, 1 << 4)?;
            shl.label = parse_text(r, m, text, MAX_SHL_LABEL_LEN)?;
            shl.has_label = true;
        } else {
            return Err(malformed("unknown field in shlink object"));
        }
        Ok(())
    })?;

    if (seen & (1 << 0)) == 0 {
        return Err(malformed("shlink.url is required"));
    }
    if (seen & (1 << 1)) == 0 {
        return Err(malformed("shlink.key is required"));
    }
    Ok(shl)
}

/// Parse a `GrowthChart` JSON document into arena-backed structures.
/// Note: `patient` may appear before or after `visits` in JSON; if `visits` appears first,
/// we preserve order independence by scanning `patient` first in a lightweight pass or validating
/// visit dates after `patient` is known. Here we store raw visit date strings during parse and
/// resolve them against `patient.birth_days` once the root object finishes!
pub fn parse_record<M: Mem>(m: &mut M, text: &mut Buf, input: &[u8]) -> R<GrowthChart> {
    if input.is_empty() {
        return Err(malformed("empty JSON input"));
    }

    let visits = alloc::<M, Visit>(m, MAX_VISITS)?;
    let visit_date_refs = alloc::<M, StrRef>(m, MAX_VISITS)?;
    let visit_explicit_pos = alloc::<M, u8>(m, MAX_VISITS)?; // 0 = omitted, 1 = recumbent, 2 = standing

    let mut patient = Patient::default();
    let mut provider = Provider::default();
    let mut shlink = ShlInput::default();
    let mut nvisits: usize = 0;
    let mut seen_root: u32 = 0;

    let mut jr = JsonReader::new(input);
    jr.read_object(|r, key| {
        if key == b"patient" {
            check_dup(&mut seen_root, 1 << 0)?;
            patient = parse_patient(r, m, text)?;
        } else if key == b"provider" {
            check_dup(&mut seen_root, 1 << 1)?;
            provider = parse_provider(r, m, text)?;
        } else if key == b"visits" {
            check_dup(&mut seen_root, 1 << 2)?;
            r.read_array(|ar| {
                if nvisits >= MAX_VISITS {
                    return Err(limit("visits exceeds maximum of 128"));
                }
                let mut v = Visit::default();
                let mut seen: u32 = 0;
                let mut dref = StrRef::EMPTY;
                let mut epos: u8 = 0;

                ar.read_object(|vr, vk| {
                    if vk == b"date" {
                        check_dup(&mut seen, 1 << 0)?;
                        dref = vr.parse_str(m, text, 16)?;
                    } else if vk == b"heightMm" {
                        check_dup(&mut seen, 1 << 1)?;
                        let val = vr.parse_u64()?;
                        if val < MIN_HEIGHT_MM as u64 || val > MAX_HEIGHT_MM as u64 {
                            return Err(malformed("heightMm must be 200..=2300"));
                        }
                        v.has_height = true;
                        v.height_mm = val as u16;
                    } else if vk == b"heightPosition" {
                        check_dup(&mut seen, 1 << 2)?;
                        let sref = vr.parse_str(m, text, 16)?;
                        let s = text.slice_ref(sref);
                        if s == b"recumbent" {
                            epos = 1;
                        } else if s == b"standing" {
                            epos = 2;
                        } else {
                            return Err(malformed("heightPosition must be \"recumbent\" or \"standing\""));
                        }
                    } else if vk == b"weightDecagrams" {
                        check_dup(&mut seen, 1 << 3)?;
                        let val = vr.parse_u64()?;
                        if val < MIN_WEIGHT_DAG as u64 || val > MAX_WEIGHT_DAG as u64 {
                            return Err(malformed("weightDecagrams must be 30..=25000"));
                        }
                        v.has_weight = true;
                        v.weight_dag = val as u16;
                    } else if vk == b"headCircumferenceMm" {
                        check_dup(&mut seen, 1 << 4)?;
                        let val = vr.parse_u64()?;
                        if val < MIN_HC_MM as u64 || val > MAX_HC_MM as u64 {
                            return Err(malformed("headCircumferenceMm must be 200..=700"));
                        }
                        v.has_hc = true;
                        v.hc_mm = val as u16;
                    } else if vk == b"boneAgeMonths" {
                        check_dup(&mut seen, 1 << 5)?;
                        let val = vr.parse_u64()?;
                        if val > MAX_BONE_AGE_MONTHS as u64 {
                            return Err(malformed("boneAgeMonths must be 0..=240"));
                        }
                        v.has_bone_age = true;
                        v.bone_age_months = val as u8;
                    } else if vk == b"note" {
                        check_dup(&mut seen, 1 << 6)?;
                        v.note = parse_text(vr, m, text, MAX_NOTE_LEN)?;
                    } else {
                        return Err(malformed("unknown field in visit object"));
                    }
                    Ok(())
                })?;

                if (seen & (1 << 0)) == 0 {
                    return Err(malformed("visit.date is required"));
                }
                if !v.has_any_measurement() {
                    return Err(malformed("visit must contain at least one anthropometric measurement"));
                }
                if epos != 0 && !v.has_height {
                    return Err(malformed("heightPosition requires heightMm"));
                }

                put(visits, nvisits, v);
                put(visit_date_refs, nvisits, dref);
                put(visit_explicit_pos, nvisits, epos);
                nvisits += 1;
                Ok(())
            })?;
        } else if key == b"shlink" {
            check_dup(&mut seen_root, 1 << 3)?;
            shlink = parse_shlink(r, m, text)?;
        } else {
            return Err(malformed("unknown top-level field"));
        }
        Ok(())
    })?;
    jr.ensure_eof()?;

    if (seen_root & (1 << 0)) == 0 {
        return Err(malformed("patient is required"));
    }
    if (seen_root & (1 << 2)) == 0 || nvisits == 0 {
        return Err(malformed("visits must contain 1..=128 entries"));
    }

    // Resolve visit dates against patient.birth_days and validate strict chronological ordering.
    let birth_epoch_days = EPOCH_1900_DAYS + patient.birth_days as i64;
    let mut prev_age: Option<u16> = None;
    for i in 0..nvisits {
        let dref = shc2_codec_kit::at(visit_date_refs, i);
        let epoch = parse_iso_date_epoch_days(text.slice_ref(dref))?;
        let diff = epoch - birth_epoch_days;
        if diff < 0 || diff > MAX_AGE_DAYS as i64 {
            return Err(malformed("visit date must be 0..=7670 days after birthDate"));
        }
        let age = diff as u16;
        if let Some(pa) = prev_age {
            if age <= pa {
                return Err(malformed("visits must be strictly increasing chronologically"));
            }
        }
        prev_age = Some(age);

        let epos = shc2_codec_kit::at(visit_explicit_pos, i);
        if let Some(v) = visits.get_mut(i) {
            v.age_days = age;
            if v.has_height {
                v.height_pos = match epos {
                    1 => POS_RECUMBENT,
                    2 => POS_STANDING,
                    _ => Visit::default_height_pos(age),
                };
            }
        }
    }

    Ok(GrowthChart { patient, provider, visits, nvisits, shlink })
}
