//! Deterministic minified FHIR R4 Bundle renderer for `EcgStrip` (zero floats, fixed key order).

use crate::model::*;
use crate::util::*;

pub fn render_bundle<M: Mem>(mem: &mut M, strip: &EcgStrip) -> R<&'static [u8]> {
    let est = 512 + strip.leads_len.saturating_mul(strip.num_samples.saturating_mul(6).saturating_add(512));
    let mut b = Buf::new(mem, est)?;

    b.s(mem, b"{\"resourceType\":\"Bundle\",\"type\":\"collection\",\"entry\":[")?;

    // Entry 0: Patient (resource:0)
    b.s(mem, b"{\"fullUrl\":\"resource:0\",\"resource\":{\"resourceType\":\"Patient\",\"id\":\"0\"")?;
    if let Some(p) = &strip.patient {
        if p.family.is_some() || p.given_len > 0 {
            b.s(mem, b",\"name\":[{")?;
            let mut need_comma = false;
            if let Some(fam) = p.family {
                b.s(mem, b"\"family\":")?;
                b.jstr(mem, fam)?;
                need_comma = true;
            }
            if p.given_len > 0 {
                if need_comma {
                    b.byte(mem, b',')?;
                }
                b.s(mem, b"\"given\":[")?;
                for i in 0..p.given_len {
                    if i > 0 {
                        b.byte(mem, b',')?;
                    }
                    b.jstr(mem, p.given.get(i).copied().unwrap_or(&[]))?;
                }
                b.byte(mem, b']')?;
            }
            b.s(mem, b"}]")?;
        }
        if let Some(bd) = p.birth_date {
            b.s(mem, b",\"birthDate\":")?;
            b.jstr(mem, bd)?;
        }
    }
    b.s(mem, b"}}")?;

    let mut next_id = 1u64;

    // Optional Entry 1: Device (resource:1)
    let has_device = strip.source.is_some();
    if let Some(src) = &strip.source {
        b.s(mem, b",{\"fullUrl\":\"resource:1\",\"resource\":{\"resourceType\":\"Device\",\"id\":\"1\",\"deviceName\":[{\"name\":")?;
        b.jstr(mem, src.name)?;
        b.s(mem, b",\"type\":\"user-friendly-name\"}]")?;
        if let Some(ver) = src.version {
            b.s(mem, b",\"version\":[{\"value\":")?;
            b.jstr(mem, ver)?;
            b.s(mem, b"}]")?;
        }
        b.s(mem, b"}}")?;
        next_id = 2;
    }

    // Pure-integer period in milliseconds scaled by 1000: round(1_000_000 / sample_rate_hz)
    let fs = strip.sample_rate_hz as u64;
    let period_milli_x1000 = (1_000_000u64 + (fs >> 1)) / fs.max(1);
    let factor_milli_x1000 = strip.uv_per_unit as u64; // uv / 1000 mV

    // One Observation per lead
    for k in 0..strip.leads_len {
        let Some(ls) = strip.leads.get(k) else {
            return Err(malformed("lead index error"));
        };
        let Some(meta) = lead_meta(ls.lead_id) else {
            return Err(malformed("unknown lead id"));
        };
        let oid = next_id + k as u64;

        b.s(mem, b",{\"fullUrl\":\"resource:")?;
        b.u(mem, oid)?;
        b.s(mem, b"\",\"resource\":{\"resourceType\":\"Observation\",\"id\":\"")?;
        b.u(mem, oid)?;
        b.s(mem, b"\",\"status\":\"final\",\"category\":[{\"coding\":[{\"system\":\"http://terminology.hl7.org/CodeSystem/observation-category\",\"code\":\"procedure\",\"display\":\"Procedure\"}]}],\"code\":{\"coding\":[{\"system\":\"urn:iso:std:iso:11073:10101\",\"code\":\"")?;
        b.s(mem, meta.mdc_code)?;
        b.s(mem, b"\",\"display\":\"")?;
        b.s(mem, meta.mdc_display)?;
        b.s(mem, b"\"}],\"text\":\"ECG Lead ")?;
        b.s(mem, meta.name)?;
        b.s(mem, b"\"},\"subject\":{\"reference\":\"resource:0\"},\"effectiveDateTime\":")?;
        b.jstr(mem, strip.recorded_at)?;

        // valueSampledData
        b.s(mem, b",\"valueSampledData\":{\"origin\":{\"value\":0,\"unit\":\"mV\",\"system\":\"http://unitsofmeasure.org\",\"code\":\"mV\"},\"period\":")?;
        b.dec_milli(mem, period_milli_x1000)?;
        b.s(mem, b",\"factor\":")?;
        b.dec_milli(mem, factor_milli_x1000)?;
        b.s(mem, b",\"dimensions\":1,\"data\":\"")?;

        // Exact integer sample sequence (100% lossless)
        for i in 0..ls.samples.len() {
            if i > 0 {
                b.byte(mem, b' ')?;
            }
            b.i(mem, at(ls.samples, i) as i64)?;
        }
        b.s(mem, b"\"}")?;

        if let Some(it) = &strip.interpretation {
            b.s(mem, b",\"interpretation\":[{")?;
            let mut need_comma = false;
            if it.system.is_some() || it.code.is_some() || it.display.is_some() {
                b.s(mem, b"\"coding\":[{")?;
                let mut ccomma = false;
                if let Some(sys) = it.system {
                    b.s(mem, b"\"system\":")?;
                    b.jstr(mem, sys)?;
                    ccomma = true;
                }
                if let Some(code) = it.code {
                    if ccomma {
                        b.byte(mem, b',')?;
                    }
                    b.s(mem, b"\"code\":")?;
                    b.jstr(mem, code)?;
                    ccomma = true;
                }
                if let Some(disp) = it.display {
                    if ccomma {
                        b.byte(mem, b',')?;
                    }
                    b.s(mem, b"\"display\":")?;
                    b.jstr(mem, disp)?;
                }
                b.s(mem, b"}]")?;
                need_comma = true;
            }
            if let Some(txt) = it.text {
                if need_comma {
                    b.byte(mem, b',')?;
                }
                b.s(mem, b"\"text\":")?;
                b.jstr(mem, txt)?;
            }
            b.s(mem, b"}]")?;
        }

        if let Some(note) = strip.note {
            b.s(mem, b",\"note\":[{\"text\":")?;
            b.jstr(mem, note)?;
            b.s(mem, b"}]")?;
        }

        if has_device {
            b.s(mem, b",\"device\":{\"reference\":\"resource:1\"}")?;
        }

        b.s(mem, b"}}")?;
    }

    b.s(mem, b"]}")?;
    Ok(b.into_slice())
}
