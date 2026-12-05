//! Strict zero-float JSON input parser for `CiedImplant` (`shc_encode`).
//! Rejects unknown keys, duplicate keys, control chars, out-of-range integers, and non-canonical dates.

use crate::model::*;
use shc2_codec_kit::{malformed, parse_shlink_json, put, Buf, JsonReader, Mem, StrRef, R};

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

fn parse_chamber(s: &[u8]) -> R<u8> {
    match s {
        b"ra" => Ok(0),
        b"rv" => Ok(1),
        b"lv-cs" => Ok(2),
        b"his-bundle" => Ok(3),
        b"lbbap" => Ok(4),
        b"subcutaneous" => Ok(5),
        _ => Err(malformed("invalid lead chamber")),
    }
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

fn parse_generator<M: Mem>(r: &mut JsonReader, m: &mut M, buf: &mut Buf) -> R<PulseGenerator> {
    let mut g = PulseGenerator::default();
    let mut seen = 0u32;

    r.read_object(|r, key| {
        if key == b"deviceType" {
            mark_seen(&mut seen, 0)?;
            let mut tmp = [0u8; 32];
            g.device_type = match parse_enum_str(r, &mut tmp)? {
                b"pacemaker" => 0,
                b"icd" => 1,
                b"crt-d" => 2,
                b"crt-p" => 3,
                b"leadless-pacemaker" => 4,
                b"s-icd" => 5,
                b"ilr" => 6,
                _ => return Err(malformed("invalid generator.deviceType")),
            };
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
            let mut tmp = [0u8; 32];
            g.implant_site = match parse_enum_str(r, &mut tmp)? {
                b"left-pectoral" => 0,
                b"right-pectoral" => 1,
                b"abdominal" => 2,
                b"left-midaxillary" => 3,
                b"intracardiac-rv" => 4,
                _ => return Err(malformed("invalid generator.implantSite")),
            };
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

fn parse_mri_safety<M: Mem>(r: &mut JsonReader, m: &mut M, buf: &mut Buf) -> R<MriSafety> {
    let mut s = MriSafety::default();
    let mut seen = 0u32;

    r.read_object(|r, key| {
        if key == b"status" {
            mark_seen(&mut seen, 0)?;
            let mut tmp = [0u8; 32];
            s.status = match parse_enum_str(r, &mut tmp)? {
                b"conditional" => 0,
                b"unsafe" => 1,
                b"unknown" => 2,
                _ => return Err(malformed("invalid mriSafety.status")),
            };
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

fn parse_lead<M: Mem>(r: &mut JsonReader, m: &mut M, buf: &mut Buf) -> R<CiedLead> {
    let mut l = CiedLead::default();
    let mut seen = 0u32;

    r.read_object(|r, key| {
        if key == b"chamber" {
            mark_seen(&mut seen, 0)?;
            let mut tmp = [0u8; 32];
            l.chamber = parse_chamber(parse_enum_str(r, &mut tmp)?)?;
        } else if key == b"function" {
            mark_seen(&mut seen, 1)?;
            let mut tmp = [0u8; 32];
            l.function = match parse_enum_str(r, &mut tmp)? {
                b"pacing-sensing" => 0,
                b"defibrillation" => 1,
                b"sensing-only" => 2,
                _ => return Err(malformed("invalid lead.function")),
            };
        } else if key == b"status" {
            mark_seen(&mut seen, 2)?;
            let mut tmp = [0u8; 32];
            l.status = match parse_enum_str(r, &mut tmp)? {
                b"active" => 0,
                b"abandoned" => 1,
                b"capped" => 2,
                b"extracted" => 3,
                _ => return Err(malformed("invalid lead.status")),
            };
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
            let mut tmp = [0u8; 32];
            l.polarity = match parse_enum_str(r, &mut tmp)? {
                b"bipolar" => 1,
                b"unipolar" => 2,
                b"integrated-bipolar" => 3,
                _ => return Err(malformed("invalid lead.polarity")),
            };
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

fn parse_settings(r: &mut JsonReader) -> R<ProgrammedSettings> {
    let mut s = ProgrammedSettings { present: true, ..ProgrammedSettings::default() };
    let mut seen = 0u32;

    r.read_object(|r, key| {
        if key == b"pacingMode" {
            mark_seen(&mut seen, 0)?;
            let mut tmp = [0u8; 32];
            s.pacing_mode = match parse_enum_str(r, &mut tmp)? {
                b"DDD" => 0,
                b"DDDR" => 1,
                b"VVI" => 2,
                b"VVIR" => 3,
                b"AAI" => 4,
                b"AAIR" => 5,
                b"DDI" => 6,
                b"VOO" => 7,
                b"DOO" => 8,
                b"ODO" => 9,
                b"CRT-DDD" => 10,
                b"CRT-DDDR" => 11,
                _ => return Err(malformed("invalid settings.pacingMode")),
            };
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
            let mut tmp = [0u8; 32];
            s.magnet_response = match parse_enum_str(r, &mut tmp)? {
                b"async-pacing" => 1,
                b"tachy-inhibit" => 2,
                b"monitor-only" => 3,
                _ => return Err(malformed("invalid settings.magnetResponse")),
            };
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

fn parse_lead_measurement(r: &mut JsonReader) -> R<LeadMeasurement> {
    let mut lm = LeadMeasurement::default();
    let mut seen = 0u32;

    r.read_object(|r, key| {
        if key == b"chamber" {
            mark_seen(&mut seen, 0)?;
            let mut tmp = [0u8; 32];
            lm.chamber = parse_chamber(parse_enum_str(r, &mut tmp)?)?;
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

fn parse_interrogation<M: Mem>(r: &mut JsonReader, m: &mut M, buf: &mut Buf) -> R<Interrogation> {
    let mut ig = Interrogation { present: true, ..Interrogation::default() };
    let mut seen = 0u32;

    r.read_object(|r, key| {
        if key == b"date" {
            mark_seen(&mut seen, 0)?;
            ig.date_days = parse_date_field(r, m, buf)?;
        } else if key == b"batteryStatus" {
            mark_seen(&mut seen, 1)?;
            let mut tmp = [0u8; 32];
            ig.battery_status = match parse_enum_str(r, &mut tmp)? {
                b"ok" => 0,
                b"eri" => 1,
                b"eol" => 2,
                _ => return Err(malformed("invalid interrogation.batteryStatus")),
            };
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
            let mut chamber_mask = 0u8;
            r.read_array(|r| {
                if n >= MAX_LEAD_MEASUREMENTS {
                    return Err(malformed("interrogation.leadMeasurements exceeds maximum of 6"));
                }
                let lm = parse_lead_measurement(r)?;
                let bit = 1u8 << lm.chamber;
                if (chamber_mask & bit) != 0 {
                    return Err(malformed("duplicate chamber in interrogation.leadMeasurements"));
                }
                chamber_mask |= bit;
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
            model.generator = parse_generator(r, m, &mut model.text)?;
        } else if key == b"mriSafety" {
            mark_seen(&mut seen, 2)?;
            model.mri_safety = parse_mri_safety(r, m, &mut model.text)?;
        } else if key == b"leads" {
            mark_seen(&mut seen, 3)?;
            let mut n = 0usize;
            r.read_array(|r| {
                if n >= MAX_LEADS {
                    return Err(malformed("leads exceeds maximum of 6"));
                }
                let lead = parse_lead(r, m, &mut model.text)?;
                put(&mut model.leads, n, lead);
                n += 1;
                Ok(())
            })?;
            model.nleads = n as u8;
        } else if key == b"settings" {
            mark_seen(&mut seen, 4)?;
            model.settings = parse_settings(r)?;
        } else if key == b"interrogation" {
            mark_seen(&mut seen, 5)?;
            model.interrogation = parse_interrogation(r, m, &mut model.text)?;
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
