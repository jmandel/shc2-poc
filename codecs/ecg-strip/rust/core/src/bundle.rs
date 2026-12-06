//! Deterministic minified closed FHIR R4 Bundle (and optional embedded SMART Health Link)
//! renderer for `EcgStrip` (zero floats, fixed key order).
//!
//! Always emits canonical CODEC-ABI v0.2 card contents (`{"bundle":<Bundle>}`,
//! `{"bundle":<Bundle>,"shlink":<ShLink>}`, or `{"shlink":<ShLink>}`) via
//! `shc2_codec_kit::fhir_bundle::emit_card_contents_with_shl`, tagging the Bundle and every
//! entry resource with its closed `shc2-ecg-strip-*` StructureDefinition profile.

use crate::model::*;
use crate::util::*;
use shc2_codec_kit::fhir_bundle::emit_card_contents_with_shl;

const BUNDLE_HEAD: &[u8] = b"{\"resourceType\":\"Bundle\",\"meta\":{\"profile\":[\"https://lab.smarthealth.cards/StructureDefinition/shc2-ecg-strip-bundle\"]},\"type\":\"collection\",\"entry\":[";
const PATIENT_HEAD: &[u8] = b"{\"fullUrl\":\"resource:0\",\"resource\":{\"resourceType\":\"Patient\",\"id\":\"0\",\"meta\":{\"profile\":[\"https://lab.smarthealth.cards/StructureDefinition/shc2-ecg-strip-patient\"]}}";
const PATIENT_HEAD_OPEN: &[u8] = b"{\"fullUrl\":\"resource:0\",\"resource\":{\"resourceType\":\"Patient\",\"id\":\"0\",\"meta\":{\"profile\":[\"https://lab.smarthealth.cards/StructureDefinition/shc2-ecg-strip-patient\"]}";
const DEVICE_HEAD: &[u8] = b",{\"fullUrl\":\"resource:1\",\"resource\":{\"resourceType\":\"Device\",\"id\":\"1\",\"meta\":{\"profile\":[\"https://lab.smarthealth.cards/StructureDefinition/shc2-ecg-strip-device\"]},\"deviceName\":[{\"name\":";
const LEAD_OBS_META: &[u8] = b",\"meta\":{\"profile\":[\"https://lab.smarthealth.cards/StructureDefinition/shc2-ecg-strip-lead-observation\"]}";
const DERIVED_LEAD_OBS_META: &[u8] = b",\"meta\":{\"profile\":[\"https://lab.smarthealth.cards/StructureDefinition/shc2-ecg-strip-derived-lead-observation\"],\"tag\":[{\"system\":\"https://lab.smarthealth.cards/CodeSystem/codec-provenance\",\"code\":\"codec-derived\",\"display\":\"Derived by codec from leads I and II via Einthoven/Goldberger equations\"}]}";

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

pub fn render_bundle<M: Mem>(
    mem: &mut M,
    strip: &EcgStrip,
    kit_text: &Buf,
) -> R<&'static [u8]> {
    if !strip.has_clinical {
        let mut out = Buf::new(mem, 256)?;
        emit_card_contents_with_shl(mem, &mut out, None, kit_text, Some(&strip.shlink))?;
        return Ok(out.into_slice());
    }

    let emitted_leads = if strip.derive_limb_leads { 6 } else { strip.leads_len };
    let est = 1024 + emitted_leads.saturating_mul(strip.num_samples.saturating_mul(6).saturating_add(900));
    let mut b = Buf::new(mem, est)?;

    b.s(mem, BUNDLE_HEAD)?;

    // Entry 0: Patient (resource:0)
    if let Some(p) = &strip.patient {
        b.s(mem, PATIENT_HEAD_OPEN)?;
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
        b.s(mem, b"}}")?;
    } else {
        b.s(mem, PATIENT_HEAD)?;
        b.byte(mem, b'}')?;
    }

    let mut next_id = 1u64;

    // Optional Entry 1: Device (resource:1)
    let has_device = strip.source.is_some();
    if let Some(src) = &strip.source {
        b.s(mem, DEVICE_HEAD)?;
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

    // One Observation per direct wire-encoded lead
    for k in 0..strip.leads_len {
        let Some(ls) = strip.leads.get(k) else {
            return Err(malformed("lead index error"));
        };
        let oid = next_id + k as u64;

        b.s(mem, b",{\"fullUrl\":\"resource:")?;
        b.u(mem, oid)?;
        b.s(mem, b"\",\"resource\":{\"resourceType\":\"Observation\",\"id\":\"")?;
        b.u(mem, oid)?;
        b.byte(mem, b'"')?;
        b.s(mem, LEAD_OBS_META)?;
        b.s(mem, b",\"status\":\"final\",\"category\":[{\"coding\":[{\"system\":\"http://terminology.hl7.org/CodeSystem/observation-category\",\"code\":\"procedure\",\"display\":\"Procedure\"}]}],\"code\":")?;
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
        write_dec_milli(&mut b, mem, period_milli_x1000)?;
        b.s(mem, b",\"factor\":")?;
        write_dec_milli(&mut b, mem, factor_milli_x1000)?;
        b.s(mem, b",\"dimensions\":1,\"data\":\"")?;

        // Exact integer sample sequence (100% lossless)
        for i in 0..ls.samples.len() {
            if i > 0 {
                b.byte(mem, b' ')?;
            }
            b.i(mem, at(ls.samples, i).0 as i64)?;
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
            b.s(mem, DERIVED_LEAD_OBS_META)?;
            b.s(mem, b",\"status\":\"final\",\"category\":[{\"coding\":[{\"system\":\"http://terminology.hl7.org/CodeSystem/observation-category\",\"code\":\"procedure\",\"display\":\"Procedure\"}]}],\"code\":")?;
            emit_builtin_lead_code(mem, &mut b, derived_id)?;
            b.s(mem, b",\"subject\":{\"reference\":\"resource:0\"},\"effectiveDateTime\":")?;
            b.jstr(mem, strip.recorded_at)?;

            b.s(mem, b",\"valueSampledData\":{\"origin\":{\"value\":0,\"unit\":\"mV\",\"system\":\"http://unitsofmeasure.org\",\"code\":\"mV\"},\"period\":")?;
            write_dec_milli(&mut b, mem, period_milli_x1000)?;
            b.s(mem, b",\"factor\":")?;
            write_dec_milli(&mut b, mem, factor_milli_x1000)?;
            b.s(mem, b",\"dimensions\":1,\"data\":\"")?;

            for i in 0..strip.num_samples {
                if i > 0 {
                    b.byte(mem, b' ')?;
                }
                let val = derive_limb_sample(derived_id, at(s1, i).0 as i32, at(s2, i).0 as i32);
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

    let shl_opt = if strip.shlink.present { Some(&strip.shlink) } else { None };
    let mut out = Buf::new(mem, b.n.saturating_add(256))?;
    emit_card_contents_with_shl(mem, &mut out, Some(b.as_slice()), kit_text, shl_opt)?;
    Ok(out.into_slice())
}
