//! Strict zero-float JSON parser for `EyeExamRecord`.
//! Rejects unknown keys, duplicate keys, control characters, scientific notation,
//! non-stepped values, `-0`, out-of-range fields, and non-chronological visits.

use crate::model::*;
use shc2_codec_kit::{
    malformed, parse_shlink_json, put, Av, Buf, JsonReader, Mem, StrRef, R,
};

fn mark_seen(seen: &mut u32, bit: u32) -> R<()> {
    let m = 1u32 << bit;
    if (*seen & m) != 0 {
        return Err(malformed("duplicate JSON key"));
    }
    *seen |= m;
    Ok(())
}

/// Strict JSON integer parser: rejects decimals, exponents, leading zeros, and `-0`.
fn parse_i32_bounded(jr: &mut JsonReader, min: i32, max: i32) -> R<i32> {
    jr.skip_ws();
    let mut neg = false;
    if jr.s.get(jr.p) == Some(&b'-') {
        neg = true;
        jr.p += 1;
    }
    let first = *jr.s.get(jr.p).ok_or(malformed("expected integer"))?;
    if !first.is_ascii_digit() {
        return Err(malformed("expected integer"));
    }
    if first == b'0' {
        if neg {
            return Err(malformed("-0 is not allowed"));
        }
        jr.p += 1;
        if let Some(&next) = jr.s.get(jr.p) {
            if next.is_ascii_digit() || next == b'.' || next == b'e' || next == b'E' {
                return Err(malformed("expected canonical integer"));
            }
        }
        if 0 < min || 0 > max {
            return Err(malformed("integer out of range"));
        }
        return Ok(0);
    }
    let mut mag: i64 = 0;
    while let Some(&c) = jr.s.get(jr.p) {
        if c.is_ascii_digit() {
            mag = mag
                .checked_mul(10)
                .and_then(|x| x.checked_add((c - b'0') as i64))
                .ok_or(malformed("integer overflow"))?;
            if mag > 2_000_000 {
                return Err(malformed("integer out of range"));
            }
            jr.p += 1;
        } else if c == b'.' || c == b'e' || c == b'E' {
            return Err(malformed("expected integer, got decimal/exponent"));
        } else {
            break;
        }
    }
    let val = if neg { -mag } else { mag };
    if val < min as i64 || val > max as i64 {
        return Err(malformed("integer out of range"));
    }
    Ok(val as i32)
}

/// Strict zero-float JSON decimal parser returning exact hundredths (`val * 100`).
/// Rejects exponents (`e`/`E`), leading zeros (`01`), `-0`/`-0.0`, trailing dot (`1.`),
/// and non-zero digits beyond hundredths.
fn parse_hundredths(jr: &mut JsonReader) -> R<i32> {
    jr.skip_ws();
    let mut neg = false;
    if jr.s.get(jr.p) == Some(&b'-') {
        neg = true;
        jr.p += 1;
    }
    let first = *jr.s.get(jr.p).ok_or(malformed("expected number"))?;
    let mut int_part: i32 = 0;
    if first == b'0' {
        jr.p += 1;
        if let Some(&nxt) = jr.s.get(jr.p) {
            if nxt.is_ascii_digit() {
                return Err(malformed("leading zero in number"));
            }
        }
    } else if (b'1'..=b'9').contains(&first) {
        while let Some(&c) = jr.s.get(jr.p) {
            if c.is_ascii_digit() {
                int_part = int_part
                    .checked_mul(10)
                    .and_then(|v| v.checked_add((c - b'0') as i32))
                    .ok_or(malformed("number overflow"))?;
                if int_part > 100_000 {
                    return Err(malformed("number out of range"));
                }
                jr.p += 1;
            } else {
                break;
            }
        }
    } else {
        return Err(malformed("expected number"));
    }

    let mut frac_hundredths: i32 = 0;
    if jr.s.get(jr.p) == Some(&b'.') {
        jr.p += 1;
        let mut fdigits = 0usize;
        while let Some(&c) = jr.s.get(jr.p) {
            if c.is_ascii_digit() {
                let d = (c - b'0') as i32;
                if fdigits == 0 {
                    frac_hundredths += d * 10;
                } else if fdigits == 1 {
                    frac_hundredths += d;
                } else if d != 0 {
                    return Err(malformed("decimal precision exceeds step"));
                }
                fdigits += 1;
                jr.p += 1;
            } else {
                break;
            }
        }
        if fdigits == 0 {
            return Err(malformed("trailing decimal point"));
        }
    }

    if let Some(&c) = jr.s.get(jr.p) {
        if c == b'e' || c == b'E' {
            return Err(malformed("scientific notation not allowed"));
        }
    }

    let mag = int_part
        .checked_mul(100)
        .and_then(|v| v.checked_add(frac_hundredths))
        .ok_or(malformed("number overflow"))?;
    if neg && mag == 0 {
        return Err(malformed("-0 is not allowed"));
    }
    Ok(if neg { -mag } else { mag })
}

fn parse_stepped(jr: &mut JsonReader, divisor: i32, min_v: i32, max_v: i32) -> R<i32> {
    let c = parse_hundredths(jr)?;
    if divisor == 0 || c % divisor != 0 {
        return Err(malformed("value is not an exact step multiple"));
    }
    let v = c / divisor;
    if v < min_v || v > max_v {
        return Err(malformed("stepped numeric value out of range"));
    }
    Ok(v)
}

fn parse_text_str<M: Mem>(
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
    let mut pat = Patient::default();
    let mut seen = 0u32;
    jr.read_object(|r, key| {
        if key == b"family" {
            mark_seen(&mut seen, 0)?;
            pat.family = parse_text_str(r, m, text, MAX_NAME_PART_LEN)?;
        } else if key == b"given" {
            mark_seen(&mut seen, 1)?;
            let mut count = 0usize;
            r.read_array(|ar| {
                if count >= MAX_GIVEN {
                    return Err(malformed("patient.given exceeds 4 entries"));
                }
                let g = parse_text_str(ar, m, text, MAX_NAME_PART_LEN)?;
                put(&mut pat.given, count, g);
                count += 1;
                Ok(())
            })?;
            if count == 0 {
                return Err(malformed("patient.given must not be empty"));
            }
            pat.ngiven = count as u8;
        } else if key == b"birthDate" {
            mark_seen(&mut seen, 2)?;
            let s = r.parse_str(m, text, 16)?;
            pat.birth_days = parse_iso_date(text.slice_ref(s))?;
            pat.has_birth_date = true;
        } else if key == b"gender" {
            mark_seen(&mut seen, 3)?;
            let s = r.parse_str(m, text, 16)?;
            pat.gender = match text.slice_ref(s) {
                b"male" => GENDER_MALE,
                b"female" => GENDER_FEMALE,
                b"other" => GENDER_OTHER,
                b"unknown" => GENDER_UNKNOWN,
                _ => return Err(malformed("invalid patient.gender")),
            };
        } else {
            return Err(malformed("unknown key in patient"));
        }
        Ok(())
    })?;
    Ok(pat)
}

fn parse_clinician<M: Mem>(jr: &mut JsonReader, m: &mut M, text: &mut Buf) -> R<Clinician> {
    let mut cl = Clinician { present: true, ..Clinician::default() };
    let mut seen = 0u32;
    jr.read_object(|r, key| {
        if key == b"name" {
            mark_seen(&mut seen, 0)?;
            cl.name = parse_text_str(r, m, text, MAX_CLINICIAN_NAME_LEN)?;
        } else if key == b"npi" {
            mark_seen(&mut seen, 1)?;
            let s = r.parse_str(m, text, 16)?;
            cl.npi = parse_npi(text.slice_ref(s))?;
            cl.has_npi = true;
        } else if key == b"clinicName" {
            mark_seen(&mut seen, 2)?;
            cl.clinic_name = parse_text_str(r, m, text, MAX_CLINIC_NAME_LEN)?;
        } else if key == b"phone" {
            mark_seen(&mut seen, 3)?;
            cl.phone = parse_text_str(r, m, text, MAX_PHONE_LEN)?;
        } else {
            return Err(malformed("unknown key in clinician"));
        }
        Ok(())
    })?;
    if cl.is_empty() {
        return Err(malformed("clinician object must not be empty"));
    }
    Ok(cl)
}

fn parse_prescriber<M: Mem>(jr: &mut JsonReader, m: &mut M, text: &mut Buf) -> R<Prescriber> {
    let mut pr = Prescriber { present: true, ..Prescriber::default() };
    let mut seen = 0u32;
    jr.read_object(|r, key| {
        if key == b"name" {
            mark_seen(&mut seen, 0)?;
            pr.name = parse_text_str(r, m, text, MAX_CLINICIAN_NAME_LEN)?;
        } else if key == b"npi" {
            mark_seen(&mut seen, 1)?;
            let s = r.parse_str(m, text, 16)?;
            pr.npi = parse_npi(text.slice_ref(s))?;
            pr.has_npi = true;
        } else {
            return Err(malformed("unknown key in prescriber"));
        }
        Ok(())
    })?;
    if pr.is_empty() {
        return Err(malformed("prescriber object must not be empty"));
    }
    Ok(pr)
}

fn parse_tonometry_method_str(s: &[u8]) -> R<u8> {
    match s {
        b"goldmann" => Ok(TONO_GOLDMANN),
        b"icare-rebound" => Ok(TONO_ICARE_REBOUND),
        b"tonopen" => Ok(TONO_TONOPEN),
        b"non-contact-air" => Ok(TONO_NON_CONTACT_AIR),
        b"pneumatonometry" => Ok(TONO_PNEUMATONOMETRY),
        b"perkins" => Ok(TONO_PERKINS),
        b"other" => Ok(TONO_OTHER),
        _ => Err(malformed("invalid tonometryMethod")),
    }
}

fn parse_tonometry_method_escape<M: Mem>(
    jr: &mut JsonReader,
    m: &mut M,
    text: &mut Buf,
    e: &mut EyeMeasurement,
) -> R<()> {
    let mut seen = 0u32;
    let mut has_coding = false;
    jr.read_object(|r, key| {
        if key == b"coding" {
            mark_seen(&mut seen, 0)?;
            let mut count = 0usize;
            r.read_array(|ar| {
                if count >= 1 {
                    return Err(malformed("tonometryMethod.coding must have exactly 1 entry"));
                }
                let mut cseen = 0u32;
                ar.read_object(|cr, ckey| {
                    if ckey == b"system" {
                        mark_seen(&mut cseen, 0)?;
                        e.method_system = parse_text_str(cr, m, text, MAX_METHOD_SYSTEM_LEN)?;
                    } else if ckey == b"code" {
                        mark_seen(&mut cseen, 1)?;
                        e.method_code = parse_text_str(cr, m, text, MAX_METHOD_CODE_LEN)?;
                    } else if ckey == b"display" {
                        mark_seen(&mut cseen, 2)?;
                        e.method_display = parse_text_str(cr, m, text, MAX_METHOD_DISPLAY_LEN)?;
                    } else {
                        return Err(malformed("unknown key in tonometryMethod.coding"));
                    }
                    Ok(())
                })?;
                if e.method_system.is_empty() || e.method_code.is_empty() {
                    return Err(malformed("tonometryMethod.coding requires system and code"));
                }
                count += 1;
                Ok(())
            })?;
            if count != 1 {
                return Err(malformed("tonometryMethod.coding must have exactly 1 entry"));
            }
            has_coding = true;
        } else if key == b"text" {
            mark_seen(&mut seen, 1)?;
            e.method_text = parse_text_str(r, m, text, MAX_METHOD_TEXT_LEN)?;
        } else {
            return Err(malformed("unknown key in tonometryMethod escape"));
        }
        Ok(())
    })?;
    if !has_coding && e.method_text.is_empty() {
        return Err(malformed("tonometryMethod escape requires coding or text"));
    }
    if has_coding
        && is_builtin_tonometry_coding(
            text.slice_ref(e.method_system),
            text.slice_ref(e.method_code),
        )
    {
        return Err(malformed("use built-in tonometryMethod keyword instead of escape"));
    }
    if !has_coding && text.slice_ref(e.method_text) == OTHER_TONOMETRY_TEXT {
        return Err(malformed("use built-in tonometryMethod \"other\" instead of escape"));
    }
    e.method = TONO_CUSTOM;
    Ok(())
}

fn parse_codeable_concept<M: Mem>(
    jr: &mut JsonReader,
    m: &mut M,
    text: &mut Buf,
) -> R<CodeableConcept> {
    let mut cc = CodeableConcept::default();
    let mut seen = 0u32;
    jr.read_object(|r, key| {
        if key == b"coding" {
            mark_seen(&mut seen, 0)?;
            let mut count = 0usize;
            r.read_array(|ar| {
                if count >= MAX_CC_CODINGS {
                    return Err(malformed("CodeableConcept.coding exceeds 4 entries"));
                }
                let mut c = Coding::default();
                let mut cseen = 0u32;
                ar.read_object(|cr, ckey| {
                    if ckey == b"system" {
                        mark_seen(&mut cseen, 0)?;
                        c.system = parse_text_str(cr, m, text, MAX_CC_SYSTEM_LEN)?;
                    } else if ckey == b"code" {
                        mark_seen(&mut cseen, 1)?;
                        c.code = parse_text_str(cr, m, text, MAX_CC_CODE_LEN)?;
                    } else if ckey == b"display" {
                        mark_seen(&mut cseen, 2)?;
                        c.display = parse_text_str(cr, m, text, MAX_CC_DISPLAY_LEN)?;
                    } else {
                        return Err(malformed("unknown key in Coding"));
                    }
                    Ok(())
                })?;
                if c.system.is_empty() && c.code.is_empty() && c.display.is_empty() {
                    return Err(malformed("Coding must not be empty"));
                }
                put(&mut cc.codings, count, c);
                count += 1;
                Ok(())
            })?;
            if count == 0 {
                return Err(malformed("CodeableConcept.coding must not be empty"));
            }
            cc.ncodings = count as u8;
        } else if key == b"text" {
            mark_seen(&mut seen, 1)?;
            cc.text = parse_text_str(r, m, text, MAX_CC_TEXT_LEN)?;
        } else {
            return Err(malformed("unknown key in CodeableConcept"));
        }
        Ok(())
    })?;
    if cc.ncodings == 0 && cc.text.is_empty() {
        return Err(malformed("CodeableConcept requires coding or text"));
    }
    Ok(cc)
}

fn parse_diagnosis(s: &[u8]) -> R<u8> {
    match s {
        b"none" => Ok(DX_NONE),
        b"suspect" => Ok(DX_SUSPECT),
        b"poag" => Ok(DX_POAG),
        b"pacg" => Ok(DX_PACG),
        b"ntg" => Ok(DX_NTG),
        b"secondary" => Ok(DX_SECONDARY),
        b"ocular-hypertension" => Ok(DX_OHT),
        _ => Err(malformed("invalid glaucomaDiagnosis")),
    }
}

fn parse_eye<M: Mem>(jr: &mut JsonReader, m: &mut M, text: &mut Buf) -> R<EyeMeasurement> {
    let mut e = EyeMeasurement::default();
    let mut seen = 0u32;
    jr.read_object(|r, key| {
        if key == b"iopMmHgTenths" {
            mark_seen(&mut seen, 0)?;
            e.iop_tenths =
                parse_i32_bounded(r, IOP_TENTHS_MIN as i32, IOP_TENTHS_MAX as i32)? as u16;
            e.mask |= EYE_HAS_IOP;
        } else if key == b"tonometryMethod" {
            mark_seen(&mut seen, 1)?;
            match r.peek() {
                Some(b'"') => {
                    let s = r.parse_str(m, text, 32)?;
                    e.method = parse_tonometry_method_str(text.slice_ref(s))?;
                }
                Some(b'{') => {
                    parse_tonometry_method_escape(r, m, text, &mut e)?;
                }
                _ => return Err(malformed("invalid tonometryMethod")),
            }
            e.mask |= EYE_HAS_METHOD;
        } else if key == b"vaUncorrectedLogMarHundredths" {
            mark_seen(&mut seen, 2)?;
            e.va_uncorr =
                parse_i32_bounded(r, VA_LOGMAR_MIN as i32, VA_LOGMAR_MAX as i32)? as i16;
            e.mask |= EYE_HAS_VA_UNCORR;
        } else if key == b"vaCorrectedLogMarHundredths" {
            mark_seen(&mut seen, 3)?;
            e.va_corr =
                parse_i32_bounded(r, VA_LOGMAR_MIN as i32, VA_LOGMAR_MAX as i32)? as i16;
            e.mask |= EYE_HAS_VA_CORR;
        } else if key == b"cupToDiscTenths" {
            mark_seen(&mut seen, 4)?;
            e.cd_tenths =
                parse_i32_bounded(r, CD_TENTHS_MIN as i32, CD_TENTHS_MAX as i32)? as u8;
            e.mask |= EYE_HAS_CD;
        } else if key == b"vfMdTenthsDb" {
            mark_seen(&mut seen, 5)?;
            e.vf_md_tenths =
                parse_i32_bounded(r, VF_MD_MIN as i32, VF_MD_MAX as i32)? as i16;
            e.mask |= EYE_HAS_VF_MD;
        } else if key == b"vfPsdTenthsDb" {
            mark_seen(&mut seen, 6)?;
            e.vf_psd_tenths =
                parse_i32_bounded(r, VF_PSD_MIN as i32, VF_PSD_MAX as i32)? as u16;
            e.mask |= EYE_HAS_VF_PSD;
        } else if key == b"rnflAvgUm" {
            mark_seen(&mut seen, 7)?;
            e.rnfl_um = parse_i32_bounded(r, RNFL_MIN as i32, RNFL_MAX as i32)? as u16;
            e.mask |= EYE_HAS_RNFL;
        } else {
            return Err(malformed("unknown key in eye measurement"));
        }
        Ok(())
    })?;
    if e.mask == 0 {
        return Err(malformed("eye measurement object must not be empty"));
    }
    if (e.mask & EYE_HAS_METHOD) != 0 && (e.mask & EYE_HAS_IOP) == 0 {
        return Err(malformed("tonometryMethod requires iopMmHgTenths"));
    }
    Ok(e)
}

fn parse_visit<M: Mem>(jr: &mut JsonReader, m: &mut M, text: &mut Buf) -> R<Visit> {
    let mut v = Visit::default();
    let mut seen = 0u32;
    let mut has_date = false;
    jr.read_object(|r, key| {
        if key == b"date" {
            mark_seen(&mut seen, 0)?;
            let s = r.parse_str(m, text, 16)?;
            v.date_days = parse_iso_date(text.slice_ref(s))?;
            has_date = true;
        } else if key == b"timeHhMm" {
            mark_seen(&mut seen, 1)?;
            let s = r.parse_str(m, text, 8)?;
            v.time_min = parse_time_hhmm(text.slice_ref(s))?;
            v.has_time = true;
        } else if key == b"od" {
            mark_seen(&mut seen, 2)?;
            v.od = parse_eye(r, m, text)?;
            v.has_od = true;
        } else if key == b"os" {
            mark_seen(&mut seen, 3)?;
            v.os = parse_eye(r, m, text)?;
            v.has_os = true;
        } else if key == b"note" {
            mark_seen(&mut seen, 4)?;
            v.note = parse_text_str(r, m, text, MAX_VISIT_NOTE_LEN)?;
        } else {
            return Err(malformed("unknown key in visit"));
        }
        Ok(())
    })?;
    if !has_date {
        return Err(malformed("visit.date is required"));
    }
    if !v.has_od && !v.has_os {
        return Err(malformed("visit must include at least od or os"));
    }
    Ok(v)
}

fn parse_prism<M: Mem>(jr: &mut JsonReader, m: &mut M, text: &mut Buf) -> R<Prism> {
    let mut pr = Prism::default();
    let mut seen = 0u32;
    jr.read_object(|r, key| {
        if key == b"amount" {
            mark_seen(&mut seen, 0)?;
            pr.amount_q = parse_stepped(r, 25, PRISM_Q_MIN as i32, PRISM_Q_MAX as i32)? as u8;
        } else if key == b"base" {
            mark_seen(&mut seen, 1)?;
            let s = r.parse_str(m, text, 8)?;
            pr.base = match text.slice_ref(s) {
                b"up" => BASE_UP,
                b"down" => BASE_DOWN,
                b"in" => BASE_IN,
                b"out" => BASE_OUT,
                _ => return Err(malformed("invalid prism.base")),
            };
        } else {
            return Err(malformed("unknown key in prism"));
        }
        Ok(())
    })?;
    if seen != 3 {
        return Err(malformed("prism requires amount and base"));
    }
    Ok(pr)
}

fn parse_duration<M: Mem>(jr: &mut JsonReader, m: &mut M, text: &mut Buf) -> R<LensDuration> {
    let mut dur = LensDuration::default();
    let mut seen = 0u32;
    jr.read_object(|r, key| {
        if key == b"value" {
            mark_seen(&mut seen, 0)?;
            dur.value = parse_i32_bounded(r, DURATION_MIN as i32, DURATION_MAX as i32)? as u16;
        } else if key == b"unit" {
            mark_seen(&mut seen, 1)?;
            let s = r.parse_str(m, text, 8)?;
            dur.unit = match text.slice_ref(s) {
                b"d" => DUR_DAY,
                b"wk" => DUR_WEEK,
                b"mo" => DUR_MONTH,
                b"a" => DUR_YEAR,
                _ => return Err(malformed("invalid duration.unit")),
            };
        } else {
            return Err(malformed("unknown key in duration"));
        }
        Ok(())
    })?;
    if seen != 3 {
        return Err(malformed("duration requires value and unit"));
    }
    Ok(dur)
}

fn parse_lens_spec<M: Mem>(jr: &mut JsonReader, m: &mut M, text: &mut Buf) -> R<LensSpec> {
    let mut s = LensSpec::default();
    let mut seen = 0u32;
    jr.read_object(|r, key| {
        if key == b"product" {
            mark_seen(&mut seen, 0)?;
            match r.peek() {
                Some(b'"') => {
                    let v = r.parse_str(m, text, 16)?;
                    s.product = match text.slice_ref(v) {
                        b"lens" => PROD_LENS,
                        b"contact" => PROD_CONTACT,
                        _ => return Err(malformed("invalid lensSpecification.product")),
                    };
                }
                Some(b'{') => {
                    let cc = parse_codeable_concept(r, m, text)?;
                    if is_canonical_builtin_product_cc(&cc, text) {
                        return Err(malformed(
                            "use built-in lensSpecification.product keyword instead of escape",
                        ));
                    }
                    s.product = PROD_CUSTOM;
                    s.product_cc = cc;
                }
                _ => return Err(malformed("invalid lensSpecification.product")),
            }
        } else if key == b"eye" {
            mark_seen(&mut seen, 1)?;
            let v = r.parse_str(m, text, 16)?;
            s.eye = match text.slice_ref(v) {
                b"right" => EYE_RIGHT,
                b"left" => EYE_LEFT,
                _ => return Err(malformed("invalid lensSpecification.eye")),
            };
        } else if key == b"sphere" {
            mark_seen(&mut seen, 2)?;
            s.sphere_q = parse_stepped(r, 25, SPHERE_Q_MIN as i32, SPHERE_Q_MAX as i32)? as i16;
            s.has_sphere = true;
        } else if key == b"cylinder" {
            mark_seen(&mut seen, 3)?;
            s.cylinder_q = parse_stepped(r, 25, CYL_Q_MIN as i32, CYL_Q_MAX as i32)? as i16;
            s.has_cylinder = true;
        } else if key == b"axis" {
            mark_seen(&mut seen, 4)?;
            s.axis = parse_i32_bounded(r, AXIS_MIN as i32, AXIS_MAX as i32)? as u8;
            s.has_axis = true;
        } else if key == b"add" {
            mark_seen(&mut seen, 5)?;
            s.add_q = parse_stepped(r, 25, ADD_Q_MIN as i32, ADD_Q_MAX as i32)? as u8;
            s.has_add = true;
        } else if key == b"prism" {
            mark_seen(&mut seen, 6)?;
            let mut n = 0usize;
            r.read_array(|ar| {
                if n >= MAX_PRISM {
                    return Err(malformed("prism exceeds 2 entries"));
                }
                let pr = parse_prism(ar, m, text)?;
                put(&mut s.prism, n, pr);
                n += 1;
                Ok(())
            })?;
            if n == 0 {
                return Err(malformed("prism array must not be empty"));
            }
            s.nprism = n as u8;
        } else if key == b"power" {
            mark_seen(&mut seen, 7)?;
            s.power_q = parse_stepped(r, 25, SPHERE_Q_MIN as i32, SPHERE_Q_MAX as i32)? as i16;
            s.has_power = true;
        } else if key == b"backCurve" {
            mark_seen(&mut seen, 8)?;
            s.back_curve_c =
                parse_stepped(r, 1, BACK_CURVE_C_MIN as i32, BACK_CURVE_C_MAX as i32)? as u16;
            s.has_back_curve = true;
        } else if key == b"diameter" {
            mark_seen(&mut seen, 9)?;
            s.diameter_t =
                parse_stepped(r, 10, DIAMETER_T_MIN as i32, DIAMETER_T_MAX as i32)? as u8;
            s.has_diameter = true;
        } else if key == b"duration" {
            mark_seen(&mut seen, 10)?;
            s.duration = parse_duration(r, m, text)?;
            s.has_duration = true;
        } else if key == b"color" {
            mark_seen(&mut seen, 11)?;
            s.color = parse_text_str(r, m, text, MAX_LENS_COLOR_LEN)?;
        } else if key == b"brand" {
            mark_seen(&mut seen, 12)?;
            s.brand = parse_text_str(r, m, text, MAX_LENS_BRAND_LEN)?;
        } else if key == b"note" {
            mark_seen(&mut seen, 13)?;
            s.note = parse_text_str(r, m, text, MAX_LENS_NOTE_LEN)?;
        } else {
            return Err(malformed("unknown key in lensSpecification"));
        }
        Ok(())
    })?;
    if (seen & 3) != 3 {
        return Err(malformed("lensSpecification requires product and eye"));
    }
    Ok(s)
}

fn parse_prescription<M: Mem>(
    jr: &mut JsonReader,
    m: &mut M,
    text: &mut Buf,
) -> R<EyePrescription> {
    let mut rx = EyePrescription::default();
    let mut seen = 0u32;
    let mut has_expires = false;
    let mut expires_days = 0u32;

    jr.read_object(|r, key| {
        if key == b"dateWritten" {
            mark_seen(&mut seen, 0)?;
            let s = r.parse_str(m, text, 16)?;
            rx.date_written_days = parse_iso_date(text.slice_ref(s))?;
        } else if key == b"expires" {
            mark_seen(&mut seen, 1)?;
            let s = r.parse_str(m, text, 16)?;
            expires_days = parse_iso_date(text.slice_ref(s))?;
            has_expires = true;
        } else if key == b"prescriber" {
            mark_seen(&mut seen, 2)?;
            rx.prescriber = parse_prescriber(r, m, text)?;
        } else if key == b"pdMm" {
            mark_seen(&mut seen, 3)?;
            rx.pd_h = parse_stepped(r, 50, PD_BINOC_H_MIN as i32, PD_BINOC_H_MAX as i32)? as u8;
            rx.has_pd = true;
        } else if key == b"pdRightMm" {
            mark_seen(&mut seen, 4)?;
            rx.pd_right_h =
                parse_stepped(r, 50, PD_MONO_H_MIN as i32, PD_MONO_H_MAX as i32)? as u8;
            rx.has_pd_right = true;
        } else if key == b"pdLeftMm" {
            mark_seen(&mut seen, 5)?;
            rx.pd_left_h =
                parse_stepped(r, 50, PD_MONO_H_MIN as i32, PD_MONO_H_MAX as i32)? as u8;
            rx.has_pd_left = true;
        } else if key == b"lensSpecifications" {
            mark_seen(&mut seen, 6)?;
            let mut n = 0usize;
            r.read_array(|ar| {
                if n >= MAX_LENS_SPECS {
                    return Err(malformed("lensSpecifications exceeds 4 entries"));
                }
                let sp = parse_lens_spec(ar, m, text)?;
                put(&mut rx.specs, n, sp);
                n += 1;
                Ok(())
            })?;
            if n == 0 {
                return Err(malformed("lensSpecifications must contain 1..=4 entries"));
            }
            rx.nspecs = n as u8;
        } else {
            return Err(malformed("unknown key in prescription"));
        }
        Ok(())
    })?;

    if (seen & (1 << 0)) == 0 || (seen & (1 << 6)) == 0 || rx.nspecs == 0 {
        return Err(malformed("prescription requires dateWritten and lensSpecifications"));
    }

    if has_expires {
        if expires_days <= rx.date_written_days {
            return Err(malformed("expires must be strictly after dateWritten"));
        }
        let diff = expires_days - rx.date_written_days;
        if diff > MAX_EXPIRES_OFFSET as u32 {
            return Err(malformed("expires exceeds 4095 days after dateWritten"));
        }
        rx.has_expires = true;
        rx.expires_offset = diff as u16;
    }

    Ok(rx)
}

pub fn parse_model_json<M: Mem>(m: &mut M, input: &[u8], text: &mut Buf) -> R<EyeExamRecord> {
    let mut jr = JsonReader::new(input);
    let mut rec = EyeExamRecord::empty();
    rec.visits = Av::with_cap(m, 16)?;
    rec.prescriptions = Av::with_cap(m, MAX_PRESCRIPTIONS)?;

    let mut seen = 0u32;
    let mut has_patient_field = false;
    let mut has_visits_field = false;

    jr.read_object(|r, key| {
        if key == b"patient" {
            mark_seen(&mut seen, 0)?;
            rec.patient = parse_patient(r, m, text)?;
            has_patient_field = true;
        } else if key == b"clinician" {
            mark_seen(&mut seen, 1)?;
            rec.clinician = parse_clinician(r, m, text)?;
        } else if key == b"targetIopOdMmHg" {
            mark_seen(&mut seen, 2)?;
            rec.baseline.target_od =
                parse_i32_bounded(r, TARGET_IOP_MIN as i32, TARGET_IOP_MAX as i32)? as u8;
            rec.baseline.has_target_od = true;
        } else if key == b"targetIopOsMmHg" {
            mark_seen(&mut seen, 3)?;
            rec.baseline.target_os =
                parse_i32_bounded(r, TARGET_IOP_MIN as i32, TARGET_IOP_MAX as i32)? as u8;
            rec.baseline.has_target_os = true;
        } else if key == b"pachymetryOdUm" {
            mark_seen(&mut seen, 4)?;
            rec.baseline.pachy_od =
                parse_i32_bounded(r, PACHY_MIN as i32, PACHY_MAX as i32)? as u16;
            rec.baseline.has_pachy_od = true;
        } else if key == b"pachymetryOsUm" {
            mark_seen(&mut seen, 5)?;
            rec.baseline.pachy_os =
                parse_i32_bounded(r, PACHY_MIN as i32, PACHY_MAX as i32)? as u16;
            rec.baseline.has_pachy_os = true;
        } else if key == b"glaucomaDiagnosis" {
            mark_seen(&mut seen, 6)?;
            match r.peek() {
                Some(b'"') => {
                    let s = r.parse_str(m, text, 32)?;
                    rec.baseline.dx = parse_diagnosis(text.slice_ref(s))?;
                }
                Some(b'{') => {
                    let cc = parse_codeable_concept(r, m, text)?;
                    if is_canonical_builtin_dx_cc(&cc, text) {
                        return Err(malformed(
                            "use built-in glaucomaDiagnosis keyword instead of escape",
                        ));
                    }
                    rec.baseline.dx = DX_CUSTOM;
                    rec.baseline.dx_cc = cc;
                }
                _ => return Err(malformed("invalid glaucomaDiagnosis")),
            }
            rec.baseline.has_dx = true;
        } else if key == b"dropRegimen" {
            mark_seen(&mut seen, 7)?;
            rec.baseline.drop_regimen = parse_text_str(r, m, text, MAX_DROP_REGIMEN_LEN)?;
        } else if key == b"visits" {
            mark_seen(&mut seen, 8)?;
            has_visits_field = true;
            r.read_array(|ar| {
                if rec.visits.n >= MAX_VISITS {
                    return Err(malformed("visits exceeds 64 entries"));
                }
                let v = parse_visit(ar, m, text)?;
                if rec.visits.n > 0 {
                    let prev = rec.visits.get(rec.visits.n - 1);
                    if v.date_days < prev.date_days {
                        return Err(malformed("visits must be chronologically sorted"));
                    }
                    if v.date_days == prev.date_days {
                        if prev.has_time && !v.has_time {
                            return Err(malformed("same-day visits must be sorted by timeHhMm"));
                        }
                        if prev.has_time && v.has_time && v.time_min < prev.time_min {
                            return Err(malformed("same-day visits must be sorted by timeHhMm"));
                        }
                    }
                }
                rec.visits.push(m, v)?;
                Ok(())
            })?;
        } else if key == b"prescriptions" {
            mark_seen(&mut seen, 9)?;
            r.read_array(|ar| {
                if rec.prescriptions.n >= MAX_PRESCRIPTIONS {
                    return Err(malformed("prescriptions exceeds 4 entries"));
                }
                let rx = parse_prescription(ar, m, text)?;
                rec.prescriptions.push(m, rx)?;
                Ok(())
            })?;
            if rec.prescriptions.n == 0 {
                return Err(malformed("prescriptions array must not be empty"));
            }
        } else if key == b"shlink" {
            mark_seen(&mut seen, 10)?;
            let shl = parse_shlink_json(r, m, text)?;
            validate_text(text.slice_ref(shl.url), shc2_codec_kit::shlink::MAX_SHL_URL_LEN)?;
            if shl.has_flag {
                validate_text(text.slice_ref(shl.flag), shc2_codec_kit::shlink::MAX_SHL_FLAG_LEN)?;
            }
            if shl.has_label {
                validate_text(
                    text.slice_ref(shl.label),
                    shc2_codec_kit::shlink::MAX_SHL_LABEL_LEN,
                )?;
            }
            rec.shlink = shl;
        } else {
            return Err(malformed("unknown top-level key"));
        }
        Ok(())
    })?;

    jr.ensure_eof()?;

    if !has_patient_field {
        return Err(malformed("patient is required"));
    }
    if !has_visits_field {
        return Err(malformed("visits is required"));
    }
    if rec.visits.n == 0 && rec.prescriptions.n == 0 {
        return Err(malformed("at least one visit or prescription is required"));
    }

    Ok(rec)
}
