//! Deterministic minified FHIR R4 Bundle (and optional embedded SMART Health Link) renderer
//! for `EcgStrip` (zero floats, fixed key order).

use crate::model::*;
use crate::util::*;
use shc2_codec_kit::mem::{E as KitE, St as KitSt};

fn kit_err(e: KitE) -> E {
    let st = match e.st {
        KitSt::Ok | KitSt::Malformed => St::Malformed,
        KitSt::Unsupported => St::Unsupported,
        KitSt::Limit => St::Limit,
    };
    E { st, msg: e.msg }
}

fn emit_codeable_concept<M: Mem>(mem: &mut M, b: &mut Buf, cc: &CodeableConcept) -> R<()> {
    b.byte(mem, b'{')?;
    let has_coding = cc.ncodings > 0;
    if has_coding {
        b.s(mem, b"\"coding\":[")?;
        for i in 0..cc.ncodings {
            if i > 0 {
                b.byte(mem, b',')?;
            }
            let c = cc.codings.get(i).copied().unwrap_or(Coding::empty());
            b.byte(mem, b'{')?;
            let mut need_comma = false;
            if let Some(sys) = c.system {
                b.s(mem, b"\"system\":")?;
                b.jstr(mem, sys)?;
                need_comma = true;
            }
            if let Some(code) = c.code {
                if need_comma {
                    b.byte(mem, b',')?;
                }
                b.s(mem, b"\"code\":")?;
                b.jstr(mem, code)?;
                need_comma = true;
            }
            if let Some(disp) = c.display {
                if need_comma {
                    b.byte(mem, b',')?;
                }
                b.s(mem, b"\"display\":")?;
                b.jstr(mem, disp)?;
            }
            b.byte(mem, b'}')?;
        }
        b.byte(mem, b']')?;
    }
    if let Some(txt) = cc.text {
        if has_coding {
            b.byte(mem, b',')?;
        }
        b.s(mem, b"\"text\":")?;
        b.jstr(mem, txt)?;
    }
    b.byte(mem, b'}')
}

fn emit_shlink_into<M: Mem + shc2_codec_kit::Mem>(
    mem: &mut M,
    b: &mut Buf,
    kit_text: &shc2_codec_kit::Buf,
    shl: &shc2_codec_kit::ShlInput,
) -> R<()> {
    let mut sb = shc2_codec_kit::Buf::new(mem, 256).map_err(kit_err)?;
    shc2_codec_kit::emit_shlink_json(mem, &mut sb, kit_text, shl);
    if sb.oom {
        return Err(limit("shlink output buffer exceeded memory limit"));
    }
    b.s(mem, sb.into_slice())
}

const LIMB_DERIVED_META: &[u8] = b",\"meta\":{\"tag\":[{\"system\":\"https://lab.smarthealth.cards/CodeSystem/codec-provenance\",\"code\":\"codec-derived\",\"display\":\"Derived by codec from leads I and II via Einthoven/Goldberger equations\"}]}";

/// Deterministic pure-integer Einthoven & Goldberger limb-lead reconstruction from simultaneous
/// leads `I` and `II` (zero floats, zero overflow on `i16` inputs, truncating division toward zero):
/// - `III[n] = II[n] - I[n]`
/// - `aVR[n] = -(I[n] + II[n]) / 2`
/// - `aVL[n] = (2 * I[n] - II[n]) / 2`
/// - `aVF[n] = (2 * II[n] - I[n]) / 2`
#[inline]
fn derive_limb_sample(lead_id: u8, l1: i32, l2: i32) -> i32 {
    match lead_id {
        2 => l2 - l1,           // III
        3 => -(l1 + l2) / 2,    // aVR
        4 => (2 * l1 - l2) / 2, // aVL
        _ => (2 * l2 - l1) / 2, // aVF (5)
    }
}

fn emit_obs_tail<M: Mem>(
    mem: &mut M,
    b: &mut Buf,
    strip: &EcgStrip,
    has_device: bool,
) -> R<()> {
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

    Ok(())
}

fn emit_builtin_lead_code<M: Mem>(mem: &mut M, b: &mut Buf, lead_id: u8) -> R<()> {
    let Some(meta) = lead_meta(lead_id) else {
        return Err(malformed("unknown lead id"));
    };
    b.s(mem, b"{\"coding\":[{\"system\":\"urn:iso:std:iso:11073:10101\",\"code\":\"")?;
    b.s(mem, meta.mdc_code)?;
    b.s(mem, b"\",\"display\":\"")?;
    b.s(mem, meta.mdc_display)?;
    b.s(mem, b"\"}],\"text\":\"ECG Lead ")?;
    b.s(mem, meta.name)?;
    b.s(mem, b"\"}")
}

pub fn render_bundle<M: Mem + shc2_codec_kit::Mem>(
    mem: &mut M,
    strip: &EcgStrip,
    kit_text: &shc2_codec_kit::Buf,
) -> R<&'static [u8]> {
    if !strip.has_clinical {
        let mut b = Buf::new(mem, 256)?;
        b.s(mem, b"{\"shlink\":")?;
        emit_shlink_into(mem, &mut b, kit_text, &strip.shlink)?;
        b.byte(mem, b'}')?;
        return Ok(b.into_slice());
    }

    let emitted_leads = if strip.derive_limb_leads { 6 } else { strip.leads_len };
    let est = 512 + emitted_leads.saturating_mul(strip.num_samples.saturating_mul(6).saturating_add(768));
    let mut b = Buf::new(mem, est)?;

    if strip.shlink.present {
        b.s(mem, b"{\"bundle\":")?;
    }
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
        let oid = next_id + k as u64;

        b.s(mem, b",{\"fullUrl\":\"resource:")?;
        b.u(mem, oid)?;
        b.s(mem, b"\",\"resource\":{\"resourceType\":\"Observation\",\"id\":\"")?;
        b.u(mem, oid)?;
        b.s(mem, b"\",\"status\":\"final\",\"category\":[{\"coding\":[{\"system\":\"http://terminology.hl7.org/CodeSystem/observation-category\",\"code\":\"procedure\",\"display\":\"Procedure\"}]}],\"code\":")?;
        if ls.lead_id == LEAD_CUSTOM {
            let Some(cc) = &ls.custom_code else {
                return Err(malformed("custom lead missing CodeableConcept"));
            };
            emit_codeable_concept(mem, &mut b, cc)?;
        } else {
            emit_builtin_lead_code(mem, &mut b, ls.lead_id)?;
        }
        b.s(mem, b",\"subject\":{\"reference\":\"resource:0\"},\"effectiveDateTime\":")?;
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

        emit_obs_tail(mem, &mut b, strip, has_device)?;
        b.s(mem, b"}}")?;
    }

    // Deterministic Einthoven/Goldberger reconstruction of III, aVR, aVL, aVF when deriveLimbLeads == true
    if strip.derive_limb_leads {
        let Some(lead_i) = strip.leads.first() else {
            return Err(malformed("missing lead I for limb derivation"));
        };
        let Some(lead_ii) = strip.leads.get(1) else {
            return Err(malformed("missing lead II for limb derivation"));
        };
        let s1 = lead_i.samples;
        let s2 = lead_ii.samples;
        let ref_i = next_id;
        let ref_ii = next_id + 1;

        for (d_idx, &derived_id) in DERIVED_LIMB_LEAD_IDS.iter().enumerate() {
            let oid = next_id + 2 + d_idx as u64;
            b.s(mem, b",{\"fullUrl\":\"resource:")?;
            b.u(mem, oid)?;
            b.s(mem, b"\",\"resource\":{\"resourceType\":\"Observation\",\"id\":\"")?;
            b.u(mem, oid)?;
            b.byte(mem, b'"')?;
            b.s(mem, LIMB_DERIVED_META)?;
            b.s(mem, b",\"status\":\"final\",\"category\":[{\"coding\":[{\"system\":\"http://terminology.hl7.org/CodeSystem/observation-category\",\"code\":\"procedure\",\"display\":\"Procedure\"}]}],\"code\":")?;
            emit_builtin_lead_code(mem, &mut b, derived_id)?;
            b.s(mem, b",\"subject\":{\"reference\":\"resource:0\"},\"effectiveDateTime\":")?;
            b.jstr(mem, strip.recorded_at)?;

            b.s(mem, b",\"valueSampledData\":{\"origin\":{\"value\":0,\"unit\":\"mV\",\"system\":\"http://unitsofmeasure.org\",\"code\":\"mV\"},\"period\":")?;
            b.dec_milli(mem, period_milli_x1000)?;
            b.s(mem, b",\"factor\":")?;
            b.dec_milli(mem, factor_milli_x1000)?;
            b.s(mem, b",\"dimensions\":1,\"data\":\"")?;

            for i in 0..strip.num_samples {
                if i > 0 {
                    b.byte(mem, b' ')?;
                }
                let val = derive_limb_sample(derived_id, at(s1, i) as i32, at(s2, i) as i32);
                b.i(mem, val as i64)?;
            }
            b.s(mem, b"\"}")?;

            emit_obs_tail(mem, &mut b, strip, has_device)?;
            b.s(mem, b",\"derivedFrom\":[{\"reference\":\"resource:")?;
            b.u(mem, ref_i)?;
            b.s(mem, b"\"},{\"reference\":\"resource:")?;
            b.u(mem, ref_ii)?;
            b.s(mem, b"\"}]}}")?;
        }
    }

    b.s(mem, b"]}")?;
    if strip.shlink.present {
        b.s(mem, b",\"shlink\":")?;
        emit_shlink_into(mem, &mut b, kit_text, &strip.shlink)?;
        b.byte(mem, b'}')?;
    }
    Ok(b.into_slice())
}
