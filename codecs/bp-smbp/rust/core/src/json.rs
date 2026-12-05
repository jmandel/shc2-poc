//! Strict zero-float JSON parser for `BpSmbpRecord`.
//! Rejects unknown fields, duplicate keys, empty optional strings/arrays,
//! out-of-range measurements, non-chronological readings, and ASCII control characters.

use crate::model::*;
use shc2_codec_kit::json::JsonReader;
use shc2_codec_kit::mem::*;
use shc2_codec_kit::shlink::base64url_decode_32;

fn mark_seen(mask: &mut u32, bit: u32) -> R<()> {
    if (*mask & bit) != 0 {
        return Err(malformed("duplicate JSON key"));
    }
    *mask |= bit;
    Ok(())
}

fn parse_text<M: Mem>(
    jr: &mut JsonReader<'_>,
    mem: &mut M,
    buf: &mut Buf,
    max_len: usize,
    err_msg: &'static str,
) -> R<StrRef> {
    let s = jr.parse_str(mem, buf, max_len)?;
    if !valid_text(buf.slice_ref(s), max_len) {
        return Err(malformed(err_msg));
    }
    Ok(s)
}

fn parse_patient<M: Mem>(
    jr: &mut JsonReader<'_>,
    mem: &mut M,
    rec: &mut Record,
) -> R<()> {
    let mut seen = 0u32;
    let mut tmp = Buf::new(mem, 64)?;
    jr.read_object(|r, key| {
        if key == b"family" {
            mark_seen(&mut seen, 1)?;
            rec.pat_family = parse_text(r, mem, &mut rec.text, MAX_NAME_LEN, "invalid patient.family")?;
        } else if key == b"given" {
            mark_seen(&mut seen, 2)?;
            let mut count = 0usize;
            r.read_array(|ra| {
                if count >= MAX_GIVEN {
                    return Err(limit("patient.given exceeds 4 items"));
                }
                let g = parse_text(ra, mem, &mut rec.text, MAX_NAME_LEN, "invalid patient.given item")?;
                put(&mut rec.pat_given, count, g);
                count += 1;
                Ok(())
            })?;
            if count == 0 {
                return Err(malformed("patient.given must not be empty"));
            }
            rec.pat_ngiven = count;
        } else if key == b"birthDate" {
            mark_seen(&mut seen, 4)?;
            tmp.n = 0;
            let sr = r.parse_str(mem, &mut tmp, 16)?;
            rec.pat_birth_day = parse_birth_date(tmp.slice_ref(sr))
                .ok_or(malformed("invalid patient.birthDate"))?;
        } else if key == b"gender" {
            mark_seen(&mut seen, 8)?;
            tmp.n = 0;
            let sr = r.parse_str(mem, &mut tmp, 16)?;
            rec.pat_gender = parse_gender(tmp.slice_ref(sr))
                .ok_or(malformed("invalid patient.gender"))?;
        } else {
            return Err(malformed("unknown field in patient"));
        }
        Ok(())
    })?;
    if rec.pat_family.is_empty()
        && rec.pat_ngiven == 0
        && rec.pat_birth_day == BIRTH_DATE_NONE
        && rec.pat_gender == GENDER_NONE
    {
        return Err(malformed("patient object must not be empty"));
    }
    rec.has_patient = true;
    Ok(())
}

fn parse_device<M: Mem>(
    jr: &mut JsonReader<'_>,
    mem: &mut M,
    rec: &mut Record,
) -> R<()> {
    let mut seen = 0u32;
    jr.read_object(|r, key| {
        if key == b"name" {
            mark_seen(&mut seen, 1)?;
            rec.dev_name = parse_text(r, mem, &mut rec.text, MAX_DEVICE_NAME_LEN, "invalid device.name")?;
        } else if key == b"manufacturer" {
            mark_seen(&mut seen, 2)?;
            rec.dev_manufacturer = parse_text(
                r,
                mem,
                &mut rec.text,
                MAX_DEVICE_FIELD_LEN,
                "invalid device.manufacturer",
            )?;
        } else if key == b"modelNumber" {
            mark_seen(&mut seen, 4)?;
            rec.dev_model = parse_text(
                r,
                mem,
                &mut rec.text,
                MAX_DEVICE_FIELD_LEN,
                "invalid device.modelNumber",
            )?;
        } else if key == b"serialNumber" {
            mark_seen(&mut seen, 8)?;
            rec.dev_serial = parse_text(
                r,
                mem,
                &mut rec.text,
                MAX_DEVICE_FIELD_LEN,
                "invalid device.serialNumber",
            )?;
        } else if key == b"udiCarrier" {
            mark_seen(&mut seen, 16)?;
            rec.dev_udi = parse_text(
                r,
                mem,
                &mut rec.text,
                MAX_UDI_LEN,
                "invalid device.udiCarrier",
            )?;
        } else {
            return Err(malformed("unknown field in device"));
        }
        Ok(())
    })?;
    if rec.dev_name.is_empty() {
        return Err(malformed("device.name is required"));
    }
    rec.has_device = true;
    Ok(())
}

fn parse_target_bp(jr: &mut JsonReader<'_>, rec: &mut Record) -> R<()> {
    let mut seen = 0u32;
    let mut sys = 0u16;
    let mut dia = 0u16;
    jr.read_object(|r, key| {
        if key == b"systolicMmHg" {
            mark_seen(&mut seen, 1)?;
            let v = r.parse_u64()?;
            if v < MIN_TARGET_SYS as u64 || v > MAX_TARGET_SYS as u64 {
                return Err(malformed("targetBp.systolicMmHg out of range"));
            }
            sys = v as u16;
        } else if key == b"diastolicMmHg" {
            mark_seen(&mut seen, 2)?;
            let v = r.parse_u64()?;
            if v < MIN_TARGET_DIA as u64 || v > MAX_TARGET_DIA as u64 {
                return Err(malformed("targetBp.diastolicMmHg out of range"));
            }
            dia = v as u16;
        } else {
            return Err(malformed("unknown field in targetBp"));
        }
        Ok(())
    })?;
    if (seen & 3) != 3 {
        return Err(malformed("targetBp requires systolicMmHg and diastolicMmHg"));
    }
    if dia >= sys {
        return Err(malformed("targetBp.diastolicMmHg must be < systolicMmHg"));
    }
    rec.has_target = true;
    rec.target_sys = sys;
    rec.target_dia = dia;
    Ok(())
}

fn parse_shlink<M: Mem>(
    jr: &mut JsonReader<'_>,
    mem: &mut M,
    rec: &mut Record,
) -> R<()> {
    let mut seen = 0u32;
    let mut tmp = Buf::new(mem, 64)?;
    rec.shlink.present = true;
    jr.read_object(|r, key| {
        if key == b"url" {
            mark_seen(&mut seen, 1)?;
            rec.shlink.url = parse_text(r, mem, &mut rec.text, MAX_SHL_URL_LEN, "invalid shlink.url")?;
        } else if key == b"key" {
            mark_seen(&mut seen, 2)?;
            tmp.n = 0;
            let ks = r.parse_str(mem, &mut tmp, 64)?;
            rec.shlink.key = base64url_decode_32(tmp.slice_ref(ks))?;
        } else if key == b"exp" {
            mark_seen(&mut seen, 4)?;
            let v = r.parse_u64()?;
            if v > MAX_SAFE_INT {
                return Err(malformed("shlink.exp exceeds safe integer range"));
            }
            rec.shlink.exp = v;
            rec.shlink.has_exp = true;
        } else if key == b"flag" {
            mark_seen(&mut seen, 8)?;
            rec.shlink.flag = parse_text(r, mem, &mut rec.text, MAX_SHL_FLAG_LEN, "invalid shlink.flag")?;
            rec.shlink.has_flag = true;
        } else if key == b"label" {
            mark_seen(&mut seen, 16)?;
            rec.shlink.label = parse_text(r, mem, &mut rec.text, MAX_SHL_LABEL_LEN, "invalid shlink.label")?;
            rec.shlink.has_label = true;
        } else {
            return Err(malformed("unknown field in shlink"));
        }
        Ok(())
    })?;
    if (seen & 1) == 0 || (seen & 2) == 0 {
        return Err(malformed("shlink requires url and key"));
    }
    Ok(())
}

#[derive(Clone, Copy, Default)]
struct RawReading {
    time_min: u32,
    utc_off: i16,
    systolic: u16,
    diastolic: u16,
    heart_rate: u16,
    arm: u8,
    posture: u8,
    cuff_size: u8,
    irregular_pulse: u8,
    note: StrRef,
}
impl Pod for RawReading {}

pub fn parse_record<M: Mem>(mem: &mut M, inp: &[u8]) -> R<Record> {
    let mut rec = Record::new(mem)?;
    let mut jr = JsonReader::new(inp);
    let mut seen = 0u32;
    let mut tmp = Buf::new(mem, 64)?;
    let mut raw_readings: Av<RawReading> = Av::empty();

    jr.read_object(|r, key| {
        if key == b"patient" {
            mark_seen(&mut seen, 1)?;
            parse_patient(r, mem, &mut rec)?;
        } else if key == b"device" {
            mark_seen(&mut seen, 2)?;
            parse_device(r, mem, &mut rec)?;
        } else if key == b"targetBp" {
            mark_seen(&mut seen, 4)?;
            parse_target_bp(r, &mut rec)?;
        } else if key == b"defaultArm" {
            mark_seen(&mut seen, 8)?;
            tmp.n = 0;
            let sr = r.parse_str(mem, &mut tmp, 16)?;
            rec.default_arm = parse_arm(tmp.slice_ref(sr))
                .ok_or(malformed("invalid defaultArm"))?;
        } else if key == b"defaultPosture" {
            mark_seen(&mut seen, 16)?;
            tmp.n = 0;
            let sr = r.parse_str(mem, &mut tmp, 16)?;
            rec.default_posture = parse_posture(tmp.slice_ref(sr))
                .ok_or(malformed("invalid defaultPosture"))?;
        } else if key == b"defaultCuffSize" {
            mark_seen(&mut seen, 32)?;
            tmp.n = 0;
            let sr = r.parse_str(mem, &mut tmp, 16)?;
            rec.default_cuff = parse_cuff_size(tmp.slice_ref(sr))
                .ok_or(malformed("invalid defaultCuffSize"))?;
        } else if key == b"utcOffset" {
            mark_seen(&mut seen, 64)?;
            tmp.n = 0;
            let sr = r.parse_str(mem, &mut tmp, 16)?;
            rec.utc_offset_min = parse_utc_offset(tmp.slice_ref(sr))
                .ok_or(malformed("invalid utcOffset"))?;
        } else if key == b"readings" {
            mark_seen(&mut seen, 128)?;
            r.read_array(|ra| {
                if raw_readings.n >= MAX_READINGS {
                    return Err(limit("readings count exceeds 512"));
                }
                let mut rseen = 0u32;
                let mut item = RawReading::default();
                ra.read_object(|ro, rk| {
                    if rk == b"time" {
                        mark_seen(&mut rseen, 1)?;
                        tmp.n = 0;
                        let sr = ro.parse_str(mem, &mut tmp, 32)?;
                        let (tmin, off) = parse_local_ts(tmp.slice_ref(sr))
                            .ok_or(malformed("invalid reading.time"))?;
                        item.time_min = tmin;
                        item.utc_off = off;
                    } else if rk == b"systolicMmHg" {
                        mark_seen(&mut rseen, 2)?;
                        let v = ro.parse_u64()?;
                        if v < MIN_SYS as u64 || v > MAX_SYS as u64 {
                            return Err(malformed("systolicMmHg out of range (50..=300)"));
                        }
                        item.systolic = v as u16;
                    } else if rk == b"diastolicMmHg" {
                        mark_seen(&mut rseen, 4)?;
                        let v = ro.parse_u64()?;
                        if v < MIN_DIA as u64 || v > MAX_DIA as u64 {
                            return Err(malformed("diastolicMmHg out of range (30..=200)"));
                        }
                        item.diastolic = v as u16;
                    } else if rk == b"heartRateBpm" {
                        mark_seen(&mut rseen, 8)?;
                        let v = ro.parse_u64()?;
                        if v < MIN_HR as u64 || v > MAX_HR as u64 {
                            return Err(malformed("heartRateBpm out of range (30..=250)"));
                        }
                        item.heart_rate = v as u16;
                    } else if rk == b"arm" {
                        mark_seen(&mut rseen, 16)?;
                        tmp.n = 0;
                        let sr = ro.parse_str(mem, &mut tmp, 16)?;
                        item.arm = parse_arm(tmp.slice_ref(sr))
                            .ok_or(malformed("invalid reading.arm"))?;
                    } else if rk == b"posture" {
                        mark_seen(&mut rseen, 32)?;
                        tmp.n = 0;
                        let sr = ro.parse_str(mem, &mut tmp, 16)?;
                        item.posture = parse_posture(tmp.slice_ref(sr))
                            .ok_or(malformed("invalid reading.posture"))?;
                    } else if rk == b"cuffSize" {
                        mark_seen(&mut rseen, 64)?;
                        tmp.n = 0;
                        let sr = ro.parse_str(mem, &mut tmp, 16)?;
                        item.cuff_size = parse_cuff_size(tmp.slice_ref(sr))
                            .ok_or(malformed("invalid reading.cuffSize"))?;
                    } else if rk == b"irregularPulse" {
                        mark_seen(&mut rseen, 128)?;
                        item.irregular_pulse = if ro.parse_bool()? { 1 } else { 0 };
                    } else if rk == b"note" {
                        mark_seen(&mut rseen, 256)?;
                        item.note = parse_text(
                            ro,
                            mem,
                            &mut rec.text,
                            MAX_NOTE_LEN,
                            "invalid reading.note",
                        )?;
                    } else {
                        return Err(malformed("unknown field in reading"));
                    }
                    Ok(())
                })?;
                if (rseen & 7) != 7 {
                    return Err(malformed("reading requires time, systolicMmHg, and diastolicMmHg"));
                }
                if item.diastolic >= item.systolic {
                    return Err(malformed("diastolicMmHg must be strictly less than systolicMmHg"));
                }
                raw_readings.push(mem, item)
            })?;
        } else if key == b"shlink" {
            mark_seen(&mut seen, 256)?;
            parse_shlink(r, mem, &mut rec)?;
        } else {
            return Err(malformed("unknown top-level field"));
        }
        Ok(())
    })?;

    jr.ensure_eof()?;

    if (seen & 64) == 0 {
        return Err(malformed("utcOffset is required"));
    }
    if (seen & 128) == 0 || raw_readings.n == 0 {
        return Err(malformed("readings must contain 1..=512 items"));
    }

    // Resolve per-reading defaults, verify utcOffset match & strictly increasing timestamps.
    rec.readings = Av::with_cap(mem, raw_readings.n)?;
    for i in 0..raw_readings.n {
        let raw = raw_readings.get(i);
        if raw.utc_off != rec.utc_offset_min {
            return Err(malformed("reading.time offset does not match utcOffset"));
        }
        if i > 0 && raw.time_min <= raw_readings.get(i - 1).time_min {
            return Err(malformed("readings must be in strictly increasing chronological order"));
        }
        rec.readings.push(
            mem,
            Reading {
                time_min: raw.time_min,
                systolic: raw.systolic,
                diastolic: raw.diastolic,
                heart_rate: raw.heart_rate,
                arm: if raw.arm != ARM_NONE { raw.arm } else { rec.default_arm },
                posture: if raw.posture != POSTURE_NONE { raw.posture } else { rec.default_posture },
                cuff_size: if raw.cuff_size != CUFF_NONE { raw.cuff_size } else { rec.default_cuff },
                irregular_pulse: raw.irregular_pulse,
                note: raw.note,
            },
        )?;
    }

    Ok(rec)
}
