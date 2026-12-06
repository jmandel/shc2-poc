//! Strict zero-float JSON input parser for `CiedImplant` (`shc_encode`).
//! Rejects unknown keys, duplicate keys, control chars, out-of-range integers, and non-canonical dates.

use crate::model::*;
use shc2_codec_kit::{limit, malformed, parse_shlink_json, put, Av, Buf, JsonReader, Mem, StrRef, R};

fn mark_seen(seen: &mut u32, bit: u32) -> R<()> {
    let mask = 1u32 << bit;
    if (*seen & mask) != 0 {
        return Err(malformed("duplicate JSON field"));
    }
    *seen |= mask;
    Ok(())
}

fn parse_text<M: Mem>(
    r: &mut JsonReader,
    m: &mut M,
    buf: &mut Buf,
    max_len: usize,
) -> R<StrRef> {
    let sref = r.parse_str(m, buf, max_len)?;
    validate_text(buf.slice_ref(sref), max_len)?;
    Ok(sref)
}

fn parse_date_field<M: Mem>(r: &mut JsonReader, m: &mut M, buf: &mut Buf) -> R<u32> {
    let saved = buf.n;
    let sref = r.parse_str(m, buf, 16)?;
    let days = parse_iso_date_days(buf.slice_ref(sref))?;
    buf.n = saved;
    Ok(days)
}

fn parse_enum_str<'a>(r: &mut JsonReader, dst: &'a mut [u8; 32]) -> R<&'a [u8]> {
    r.parse_key(dst)
}

fn parse_u64_range(r: &mut JsonReader, min: u64, max: u64) -> R<u64> {
    let v = r.parse_u64()?;
    if v < min || v > max {
        return Err(malformed("integer field out of allowed range"));
    }
    Ok(v)
}

fn parse_coding<M: Mem>(r: &mut JsonReader, m: &mut M, buf: &mut Buf) -> R<Coding> {
    let mut c = Coding::default();
    let mut seen = 0u32;
    r.read_object(|jr, key| {
        if key == b"system" {
            mark_seen(&mut seen, 0)?;
            c.system = parse_text(jr, m, buf, MAX_CC_SYSTEM_LEN)?;
            c.has_system = true;
        } else if key == b"code" {
            mark_seen(&mut seen, 1)?;
            c.code = parse_text(jr, m, buf, MAX_CC_CODE_LEN)?;
            c.has_code = true;
        } else if key == b"display" {
            mark_seen(&mut seen, 2)?;
            c.display = parse_text(jr, m, buf, MAX_CC_DISPLAY_LEN)?;
            c.has_display = true;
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
    r: &mut JsonReader,
    m: &mut M,
    buf: &mut Buf,
    codings: &mut Av<Coding>,
) -> R<CustomCc> {
    let mut cc = CustomCc::default();
    let mut seen = 0u32;
    r.read_object(|jr, key| {
        if key == b"coding" {
            mark_seen(&mut seen, 0)?;
            if codings.n > u16::MAX as usize {
                return Err(limit("too many codings in card"));
            }
            cc.coding_start = codings.n as u16;
            let mut count = 0usize;
            jr.read_array(|ar| {
                if count >= MAX_CC_CODINGS {
                    return Err(limit("CodeableConcept.coding exceeds 4 entries"));
                }
                let c = parse_coding(ar, m, buf)?;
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
            cc.text = parse_text(jr, m, buf, MAX_CC_TEXT_LEN)?;
            cc.has_text = true;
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

fn parse_enum_or_cc<M: Mem, F>(
    r: &mut JsonReader,
    m: &mut M,
    buf: &mut Buf,
    codings: &mut Av<Coding>,
    custom_code: u8,
    err_msg: &'static str,
    match_kw: F,
) -> R<(u8, CustomCc)>
where
    F: FnOnce(&[u8]) -> Option<u8>,
{
    match r.peek() {
        Some(b'{') => {
            let cc = parse_cc(r, m, buf, codings)?;
            Ok((custom_code, cc))
        }
        Some(b'"') => {
            let mut tmp = [0u8; 32];
            match match_kw(parse_enum_str(r, &mut tmp)?) {
                Some(v) => Ok((v, CustomCc::default())),
                None => Err(malformed(err_msg)),
            }
        }
        _ => Err(malformed(err_msg)),
    }
}

fn parse_chamber_or_cc<M: Mem>(
    r: &mut JsonReader,
    m: &mut M,
    buf: &mut Buf,
    codings: &mut Av<Coding>,
) -> R<(u8, CustomCc)> {
    parse_enum_or_cc(r, m, buf, codings, CHAMBER_CUSTOM, "invalid lead chamber", |s| match s {
        b"ra" => Some(0),
        b"rv" => Some(1),
        b"lv-cs" => Some(2),
        b"his-bundle" => Some(3),
        b"lbbap" => Some(4),
        b"subcutaneous" => Some(5),
        _ => None,
    })
}

fn parse_mfr<M: Mem>(r: &mut JsonReader, m: &mut M, buf: &mut Buf) -> R<(u8, StrRef)> {
    let saved = buf.n;
    let sref = parse_text(r, m, buf, MAX_MFR_LEN)?;
    if let Some(code) = lookup_manufacturer(buf.slice_ref(sref)) {
        buf.n = saved;
        Ok((code, StrRef::EMPTY))
    } else {
        Ok((MFR_CUSTOM, sref))
    }
}

fn parse_patient<M: Mem>(r: &mut JsonReader, m: &mut M, buf: &mut Buf) -> R<Patient> {
    let mut p = Patient::default();
    let mut seen = 0u32;

    r.read_object(|r, key| {
        if key == b"family" {
            mark_seen(&mut seen, 0)?;
            p.family = parse_text(r, m, buf, MAX_NAME_LEN)?;
        } else if key == b"given" {
            mark_seen(&mut seen, 1)?;
            let mut n = 0usize;
            r.read_array(|r| {
                if n >= MAX_GIVEN {
                    return Err(malformed("patient.given exceeds maximum of 4 names"));
                }
                let g = parse_text(r, m, buf, MAX_NAME_LEN)?;
                put(&mut p.given, n, g);
                n += 1;
                Ok(())
            })?;
            if n == 0 {
                return Err(malformed("patient.given must contain at least 1 name"));
            }
            p.ngiven = n as u8;
        } else if key == b"birthDate" {
            mark_seen(&mut seen, 2)?;
            p.birth_days = parse_date_field(r, m, buf)?;
        } else if key == b"gender" {
            mark_seen(&mut seen, 3)?;
            let mut tmp = [0u8; 32];
            p.gender = match parse_enum_str(r, &mut tmp)? {
                b"male" => 1,
                b"female" => 2,
                b"other" => 3,
                b"unknown" => 4,
                _ => return Err(malformed("invalid patient.gender")),
            };
        } else {
            return Err(malformed("unknown field in patient"));
        }
        Ok(())
    })?;

    if (seen & 0b111) != 0b111 {
        return Err(malformed("patient requires family, given, and birthDate"));
    }
    Ok(p)
}

fn parse_ep<M: Mem>(r: &mut JsonReader, m: &mut M, buf: &mut Buf) -> R<Electrophysiologist> {
    let mut ep = Electrophysiologist { present: true, ..Electrophysiologist::default() };
    let mut seen = 0u32;
    r.read_object(|r, key| {
        if key == b"name" {
            mark_seen(&mut seen, 0)?;
            ep.name = parse_text(r, m, buf, MAX_NAME_LEN)?;
        } else if key == b"phone" {
            mark_seen(&mut seen, 1)?;
            ep.phone = parse_text(r, m, buf, MAX_PHONE_LEN)?;
            ep.has_phone = true;
        } else {
            return Err(malformed("unknown field in electrophysiologist"));
        }
        Ok(())
    })?;
    if (seen & 1) == 0 {
        return Err(malformed("electrophysiologist.name is required"));
    }
    Ok(ep)
}

fn parse_generator<M: Mem>(
    r: &mut JsonReader,
    m: &mut M,
    buf: &mut Buf,
    codings: &mut Av<Coding>,
) -> R<PulseGenerator> {
    let mut g = PulseGenerator::default();
    let mut seen = 0u32;

    r.read_object(|r, key| {
        if key == b"deviceType" {
            mark_seen(&mut seen, 0)?;
            let (code, cc) = parse_enum_or_cc(
                r,
                m,
                buf,
                codings,
                DEVICE_TYPE_CUSTOM,
                "invalid generator.deviceType",
                |s| match s {
                    b"pacemaker" => Some(0),
                    b"icd" => Some(1),
                    b"crt-d" => Some(2),
                    b"crt-p" => Some(3),
                    b"leadless-pacemaker" => Some(4),
                    b"s-icd" => Some(5),
                    b"ilr" => Some(6),
                    _ => None,
                },
            )?;
            g.device_type = code;
            g.device_type_cc = cc;
        } else if key == b"manufacturer" {
            mark_seen(&mut seen, 1)?;
            let (code, custom) = parse_mfr(r, m, buf)?;
            g.mfr_code = code;
            g.mfr_custom = custom;
        } else if key == b"model" {
            mark_seen(&mut seen, 2)?;
            g.model = parse_text(r, m, buf, MAX_MODEL_LEN)?;
        } else if key == b"serialNumber" {
            mark_seen(&mut seen, 3)?;
            g.serial_number = parse_text(r, m, buf, MAX_SERIAL_LEN)?;
        } else if key == b"implantDate" {
            mark_seen(&mut seen, 4)?;
            g.implant_days = parse_date_field(r, m, buf)?;
        } else if key == b"implantSite" {
            mark_seen(&mut seen, 5)?;
            let (code, cc) = parse_enum_or_cc(
                r,
                m,
                buf,
                codings,
                IMPLANT_SITE_CUSTOM,
                "invalid generator.implantSite",
                |s| match s {
                    b"left-pectoral" => Some(0),
                    b"right-pectoral" => Some(1),
                    b"abdominal" => Some(2),
                    b"left-midaxillary" => Some(3),
                    b"intracardiac-rv" => Some(4),
                    _ => None,
                },
            )?;
            g.implant_site = code;
            g.implant_site_cc = cc;
        } else if key == b"udiDi" {
            mark_seen(&mut seen, 6)?;
            g.udi_di = parse_text(r, m, buf, MAX_UDI_DI_LEN)?;
            g.has_udi_di = true;
        } else if key == b"udiHr" {
            mark_seen(&mut seen, 7)?;
            g.udi_hr = parse_text(r, m, buf, MAX_UDI_HR_LEN)?;
            g.has_udi_hr = true;
        } else if key == b"implantingCenter" {
            mark_seen(&mut seen, 8)?;
            g.implanting_center = parse_text(r, m, buf, MAX_CENTER_LEN)?;
            g.has_center = true;
        } else if key == b"electrophysiologist" {
            mark_seen(&mut seen, 9)?;
            g.ep = parse_ep(r, m, buf)?;
        } else {
            return Err(malformed("unknown field in generator"));
        }
        Ok(())
    })?;

    if (seen & 0b11_1111) != 0b11_1111 {
        return Err(malformed(
            "generator requires deviceType, manufacturer, model, serialNumber, implantDate, and implantSite",
        ));
    }
    Ok(g)
}

fn parse_mri_safety<M: Mem>(
    r: &mut JsonReader,
    m: &mut M,
    buf: &mut Buf,
    codings: &mut Av<Coding>,
) -> R<MriSafety> {
    let mut s = MriSafety::default();
    let mut seen = 0u32;

    r.read_object(|r, key| {
        if key == b"status" {
            mark_seen(&mut seen, 0)?;
            let (code, cc) = parse_enum_or_cc(
                r,
                m,
                buf,
                codings,
                MRI_CUSTOM,
                "invalid mriSafety.status",
                |k| match k {
                    b"conditional" => Some(MRI_CONDITIONAL),
                    b"unsafe" => Some(MRI_UNSAFE),
                    b"unknown" => Some(MRI_UNKNOWN),
                    b"mr-safe" => Some(MRI_MR_SAFE),
                    _ => None,
                },
            )?;
            s.status = code;
            s.status_cc = cc;
        } else if key == b"maxFieldTeslaTenths" {
            mark_seen(&mut seen, 1)?;
            s.max_field_tenths = parse_u64_range(r, 1, 70)? as u8;
            s.has_max_field = true;
        } else if key == b"wholeBodyAllowed" {
            mark_seen(&mut seen, 2)?;
            s.whole_body_allowed = if r.parse_bool()? { TRI_TRUE } else { TRI_FALSE };
        } else if key == b"maxSarTenthWPerKg" {
            mark_seen(&mut seen, 3)?;
            s.max_sar_tenths = parse_u64_range(r, 1, 100)? as u8;
            s.has_max_sar = true;
        } else if key == b"mriModeRequired" {
            mark_seen(&mut seen, 4)?;
            s.mri_mode_required = if r.parse_bool()? { TRI_TRUE } else { TRI_FALSE };
        } else if key == b"abandonedLeadsPresent" {
            mark_seen(&mut seen, 5)?;
            s.abandoned_leads_present = if r.parse_bool()? { TRI_TRUE } else { TRI_FALSE };
        } else if key == b"conditionsNote" {
            mark_seen(&mut seen, 6)?;
            s.conditions_note = parse_text(r, m, buf, MAX_NOTE_LEN)?;
            s.has_note = true;
        } else {
            return Err(malformed("unknown field in mriSafety"));
        }
        Ok(())
    })?;

    if (seen & 1) == 0 {
        return Err(malformed("mriSafety.status is required"));
    }
    Ok(s)
}

fn parse_lead<M: Mem>(
    r: &mut JsonReader,
    m: &mut M,
    buf: &mut Buf,
    codings: &mut Av<Coding>,
) -> R<CiedLead> {
    let mut l = CiedLead::default();
    let mut seen = 0u32;

    r.read_object(|r, key| {
        if key == b"chamber" {
            mark_seen(&mut seen, 0)?;
            let (code, cc) = parse_chamber_or_cc(r, m, buf, codings)?;
            l.chamber = code;
            l.chamber_cc = cc;
        } else if key == b"function" {
            mark_seen(&mut seen, 1)?;
            let (code, cc) = parse_enum_or_cc(
                r,
                m,
                buf,
                codings,
                LEAD_FUNC_CUSTOM,
                "invalid lead.function",
                |k| match k {
                    b"pacing-sensing" => Some(0),
                    b"defibrillation" => Some(1),
                    b"sensing-only" => Some(2),
                    _ => None,
                },
            )?;
            l.function = code;
            l.function_cc = cc;
        } else if key == b"status" {
            mark_seen(&mut seen, 2)?;
            let (code, cc) = parse_enum_or_cc(
                r,
                m,
                buf,
                codings,
                LEAD_STATUS_CUSTOM,
                "invalid lead.status",
                |k| match k {
                    b"active" => Some(LEAD_STATUS_ACTIVE),
                    b"abandoned" => Some(LEAD_STATUS_ABANDONED),
                    b"capped" => Some(LEAD_STATUS_CAPPED),
                    b"extracted" => Some(LEAD_STATUS_EXTRACTED),
                    b"unknown" => Some(LEAD_STATUS_UNKNOWN),
                    _ => None,
                },
            )?;
            l.status = code;
            l.status_cc = cc;
        } else if key == b"manufacturer" {
            mark_seen(&mut seen, 3)?;
            let (code, custom) = parse_mfr(r, m, buf)?;
            l.mfr_code = code;
            l.mfr_custom = custom;
        } else if key == b"model" {
            mark_seen(&mut seen, 4)?;
            l.model = parse_text(r, m, buf, MAX_MODEL_LEN)?;
        } else if key == b"serialNumber" {
            mark_seen(&mut seen, 5)?;
            l.serial_number = parse_text(r, m, buf, MAX_SERIAL_LEN)?;
        } else if key == b"implantDate" {
            mark_seen(&mut seen, 6)?;
            l.implant_days = parse_date_field(r, m, buf)?;
        } else if key == b"polarity" {
            mark_seen(&mut seen, 7)?;
            let (code, cc) = parse_enum_or_cc(
                r,
                m,
                buf,
                codings,
                POLARITY_CUSTOM,
                "invalid lead.polarity",
                |k| match k {
                    b"bipolar" => Some(POLARITY_BIPOLAR),
                    b"unipolar" => Some(POLARITY_UNIPOLAR),
                    b"integrated-bipolar" => Some(POLARITY_INTEGRATED_BIPOLAR),
                    b"quadripolar" => Some(POLARITY_QUADRIPOLAR),
                    _ => None,
                },
            )?;
            l.polarity = code;
            l.polarity_cc = cc;
        } else {
            return Err(malformed("unknown field in lead"));
        }
        Ok(())
    })?;

    if (seen & 0b111_1111) != 0b111_1111 {
        return Err(malformed(
            "lead requires chamber, function, status, manufacturer, model, serialNumber, and implantDate",
        ));
    }
    Ok(l)
}

fn parse_settings<M: Mem>(
    r: &mut JsonReader,
    m: &mut M,
    buf: &mut Buf,
    codings: &mut Av<Coding>,
) -> R<ProgrammedSettings> {
    let mut s = ProgrammedSettings { present: true, ..ProgrammedSettings::default() };
    let mut seen = 0u32;

    r.read_object(|r, key| {
        if key == b"pacingMode" {
            mark_seen(&mut seen, 0)?;
            let (code, cc) = parse_enum_or_cc(
                r,
                m,
                buf,
                codings,
                PACING_MODE_CUSTOM,
                "invalid settings.pacingMode",
                |k| match k {
                    b"DDD" => Some(0),
                    b"DDDR" => Some(1),
                    b"VVI" => Some(2),
                    b"VVIR" => Some(3),
                    b"AAI" => Some(4),
                    b"AAIR" => Some(5),
                    b"DDI" => Some(6),
                    b"VOO" => Some(7),
                    b"DOO" => Some(8),
                    b"ODO" => Some(9),
                    b"CRT-DDD" => Some(10),
                    b"CRT-DDDR" => Some(11),
                    _ => None,
                },
            )?;
            s.pacing_mode = code;
            s.pacing_mode_cc = cc;
        } else if key == b"lowerRateBpm" {
            mark_seen(&mut seen, 1)?;
            s.lower_rate_bpm = parse_u64_range(r, 30, 150)? as u8;
        } else if key == b"upperTrackBpm" {
            mark_seen(&mut seen, 2)?;
            s.upper_track_bpm = parse_u64_range(r, 80, 220)? as u8;
            s.has_upper_track = true;
        } else if key == b"upperSensorBpm" {
            mark_seen(&mut seen, 3)?;
            s.upper_sensor_bpm = parse_u64_range(r, 80, 220)? as u8;
            s.has_upper_sensor = true;
        } else if key == b"vtZoneBpm" {
            mark_seen(&mut seen, 4)?;
            s.vt_zone_bpm = parse_u64_range(r, 100, 260)? as u16;
            s.has_vt_zone = true;
        } else if key == b"vfZoneBpm" {
            mark_seen(&mut seen, 5)?;
            s.vf_zone_bpm = parse_u64_range(r, 150, 300)? as u16;
            s.has_vf_zone = true;
        } else if key == b"magnetResponse" {
            mark_seen(&mut seen, 6)?;
            let (code, cc) = parse_enum_or_cc(
                r,
                m,
                buf,
                codings,
                MAGNET_CUSTOM,
                "invalid settings.magnetResponse",
                |k| match k {
                    b"async-pacing" => Some(MAGNET_ASYNC_PACING),
                    b"tachy-inhibit" => Some(MAGNET_TACHY_INHIBIT),
                    b"monitor-only" => Some(MAGNET_MONITOR_ONLY),
                    b"off" => Some(MAGNET_OFF),
                    _ => None,
                },
            )?;
            s.magnet_response = code;
            s.magnet_response_cc = cc;
        } else if key == b"pacemakerDependent" {
            mark_seen(&mut seen, 7)?;
            s.pacemaker_dependent = if r.parse_bool()? { TRI_TRUE } else { TRI_FALSE };
        } else {
            return Err(malformed("unknown field in settings"));
        }
        Ok(())
    })?;

    if (seen & 0b11) != 0b11 {
        return Err(malformed("settings requires pacingMode and lowerRateBpm"));
    }
    Ok(s)
}

fn parse_lead_measurement<M: Mem>(
    r: &mut JsonReader,
    m: &mut M,
    buf: &mut Buf,
    codings: &mut Av<Coding>,
) -> R<LeadMeasurement> {
    let mut lm = LeadMeasurement::default();
    let mut seen = 0u32;

    r.read_object(|r, key| {
        if key == b"chamber" {
            mark_seen(&mut seen, 0)?;
            let (code, cc) = parse_chamber_or_cc(r, m, buf, codings)?;
            lm.chamber = code;
            lm.chamber_cc = cc;
        } else if key == b"impedanceOhms" {
            mark_seen(&mut seen, 1)?;
            lm.impedance_ohms = parse_u64_range(r, 100, 3000)? as u16;
            lm.has_impedance = true;
        } else if key == b"thresholdTenthsV" {
            mark_seen(&mut seen, 2)?;
            lm.threshold_tenths_v = parse_u64_range(r, 1, 100)? as u8;
            lm.has_threshold = true;
        } else if key == b"sensingTenthsMv" {
            mark_seen(&mut seen, 3)?;
            lm.sensing_tenths_mv = parse_u64_range(r, 1, 350)? as u16;
            lm.has_sensing = true;
        } else {
            return Err(malformed("unknown field in leadMeasurement"));
        }
        Ok(())
    })?;

    if (seen & 1) == 0 {
        return Err(malformed("leadMeasurement.chamber is required"));
    }
    if !lm.has_impedance && !lm.has_threshold && !lm.has_sensing {
        return Err(malformed(
            "leadMeasurement requires at least one of impedanceOhms, thresholdTenthsV, or sensingTenthsMv",
        ));
    }
    Ok(lm)
}

fn parse_interrogation<M: Mem>(
    r: &mut JsonReader,
    m: &mut M,
    buf: &mut Buf,
    codings: &mut Av<Coding>,
) -> R<Interrogation> {
    let mut ig = Interrogation { present: true, ..Interrogation::default() };
    let mut seen = 0u32;

    r.read_object(|r, key| {
        if key == b"date" {
            mark_seen(&mut seen, 0)?;
            ig.date_days = parse_date_field(r, m, buf)?;
        } else if key == b"batteryStatus" {
            mark_seen(&mut seen, 1)?;
            let (code, cc) = parse_enum_or_cc(
                r,
                m,
                buf,
                codings,
                BATTERY_CUSTOM,
                "invalid interrogation.batteryStatus",
                |k| match k {
                    b"ok" => Some(0),
                    b"eri" => Some(1),
                    b"eol" => Some(2),
                    _ => None,
                },
            )?;
            ig.battery_status = code;
            ig.battery_status_cc = cc;
        } else if key == b"batteryPct" {
            mark_seen(&mut seen, 2)?;
            ig.battery_pct = parse_u64_range(r, 0, 100)? as u8;
            ig.has_battery_pct = true;
        } else if key == b"batteryYearsRemainingTenths" {
            mark_seen(&mut seen, 3)?;
            ig.battery_yr_tenths = parse_u64_range(r, 0, 250)? as u8;
            ig.has_battery_yr = true;
        } else if key == b"atrialBurdenPct" {
            mark_seen(&mut seen, 4)?;
            ig.atrial_burden_pct = parse_u64_range(r, 0, 100)? as u8;
            ig.has_atrial_burden = true;
        } else if key == b"shockCount12m" {
            mark_seen(&mut seen, 5)?;
            ig.shock_count_12m = parse_u64_range(r, 0, 255)? as u8;
            ig.has_shock_count = true;
        } else if key == b"leadMeasurements" {
            mark_seen(&mut seen, 6)?;
            let mut n = 0usize;
            r.read_array(|r| {
                if n >= MAX_LEAD_MEASUREMENTS {
                    return Err(malformed("interrogation.leadMeasurements exceeds maximum of 6"));
                }
                let lm = parse_lead_measurement(r, m, buf, codings)?;
                for prev in 0..n {
                    if let Some(p) = ig.measurements.get(prev) {
                        if chambers_equal(buf, codings, p.chamber, p.chamber_cc, lm.chamber, lm.chamber_cc) {
                            return Err(malformed("duplicate chamber in interrogation.leadMeasurements"));
                        }
                    }
                }
                put(&mut ig.measurements, n, lm);
                n += 1;
                Ok(())
            })?;
            if n == 0 {
                return Err(malformed(
                    "interrogation.leadMeasurements must be omitted when empty",
                ));
            }
            ig.nmeas = n as u8;
        } else {
            return Err(malformed("unknown field in interrogation"));
        }
        Ok(())
    })?;

    if (seen & 0b11) != 0b11 {
        return Err(malformed("interrogation requires date and batteryStatus"));
    }
    Ok(ig)
}

pub fn parse_model<M: Mem>(m: &mut M, input: &[u8]) -> R<CiedModel> {
    let mut model = CiedModel::new(m)?;
    let mut jr = JsonReader::new(input);
    let mut seen = 0u32;

    jr.read_object(|r, key| {
        if key == b"patient" {
            mark_seen(&mut seen, 0)?;
            model.patient = parse_patient(r, m, &mut model.text)?;
        } else if key == b"generator" {
            mark_seen(&mut seen, 1)?;
            model.generator = parse_generator(r, m, &mut model.text, &mut model.codings)?;
        } else if key == b"mriSafety" {
            mark_seen(&mut seen, 2)?;
            model.mri_safety = parse_mri_safety(r, m, &mut model.text, &mut model.codings)?;
        } else if key == b"leads" {
            mark_seen(&mut seen, 3)?;
            let mut n = 0usize;
            r.read_array(|r| {
                if n >= MAX_LEADS {
                    return Err(malformed("leads exceeds maximum of 6"));
                }
                let lead = parse_lead(r, m, &mut model.text, &mut model.codings)?;
                put(&mut model.leads, n, lead);
                n += 1;
                Ok(())
            })?;
            model.nleads = n as u8;
        } else if key == b"settings" {
            mark_seen(&mut seen, 4)?;
            model.settings = parse_settings(r, m, &mut model.text, &mut model.codings)?;
        } else if key == b"interrogation" {
            mark_seen(&mut seen, 5)?;
            model.interrogation = parse_interrogation(r, m, &mut model.text, &mut model.codings)?;
        } else if key == b"shlink" {
            mark_seen(&mut seen, 6)?;
            model.shlink = parse_shlink_json(r, m, &mut model.text)?;
        } else {
            return Err(malformed("unknown top-level field"));
        }
        Ok(())
    })?;

    jr.ensure_eof()?;

    if (seen & 0b1111) != 0b1111 {
        return Err(malformed("model requires patient, generator, mriSafety, and leads"));
    }
    Ok(model)
}
