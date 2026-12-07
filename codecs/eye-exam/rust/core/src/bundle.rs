//! Canonical minified FHIR R4 `Bundle` (`collection`) renderer for `eye-exam`,
//! emitting closed `shc2-eye-exam-*` profiled resources (`Patient`, `Practitioner`,
//! `Organization`, `Condition`, `MedicationStatement`, Target IOP `Goal`s,
//! lateralized ophthalmic `Observation`s, `VisionPrescription`s with `1..1` `prescriber`,
//! and Pupillary Distance `Observation`s) wrapped in the canonical CODEC-ABI v0.2
//! card-contents envelope (`{"bundle":...}` or `{"bundle":...,"shlink":...}`).
//! Zero floats, zero panics, fixed key order, strict `resource:N` references.

use crate::model::*;
use shc2_codec_kit::fhir_bundle::emit_card_contents_with_shl;
use shc2_codec_kit::{at, limit, Buf, Mem, StrRef, R};

pub const PROF_BUNDLE: &[u8] =
    b"https://lab.smarthealth.cards/StructureDefinition/shc2-eye-exam-bundle";
pub const PROF_PATIENT: &[u8] =
    b"https://lab.smarthealth.cards/StructureDefinition/shc2-eye-exam-patient";
pub const PROF_PRACTITIONER: &[u8] =
    b"https://lab.smarthealth.cards/StructureDefinition/shc2-eye-exam-practitioner";
pub const PROF_ORGANIZATION: &[u8] =
    b"https://lab.smarthealth.cards/StructureDefinition/shc2-eye-exam-organization";
pub const PROF_BODY_STRUCTURE: &[u8] =
    b"https://lab.smarthealth.cards/StructureDefinition/shc2-eye-exam-body-structure";
pub const PROF_CONDITION: &[u8] =
    b"https://lab.smarthealth.cards/StructureDefinition/shc2-eye-exam-condition";
pub const PROF_MED_STMT: &[u8] =
    b"https://lab.smarthealth.cards/StructureDefinition/shc2-eye-exam-medication-statement";
pub const PROF_GOAL: &[u8] =
    b"https://lab.smarthealth.cards/StructureDefinition/shc2-eye-exam-target-iop-goal";
pub const PROF_PACHY: &[u8] =
    b"https://lab.smarthealth.cards/StructureDefinition/shc2-eye-exam-pachymetry-obs";
pub const PROF_IOP: &[u8] =
    b"https://lab.smarthealth.cards/StructureDefinition/shc2-eye-exam-iop-obs";
pub const PROF_VA: &[u8] =
    b"https://lab.smarthealth.cards/StructureDefinition/shc2-eye-exam-va-obs";
pub const PROF_CD: &[u8] =
    b"https://lab.smarthealth.cards/StructureDefinition/shc2-eye-exam-cup-disc-obs";
pub const PROF_VF: &[u8] =
    b"https://lab.smarthealth.cards/StructureDefinition/shc2-eye-exam-vf-obs";
pub const PROF_RNFL: &[u8] =
    b"https://lab.smarthealth.cards/StructureDefinition/shc2-eye-exam-rnfl-obs";
pub const PROF_REFRACTION: &[u8] =
    b"https://lab.smarthealth.cards/StructureDefinition/shc2-eye-exam-refraction-obs";
pub const PROF_VISION_RX: &[u8] =
    b"https://lab.smarthealth.cards/StructureDefinition/shc2-eye-exam-vision-prescription";
pub const PROF_PD: &[u8] =
    b"https://lab.smarthealth.cards/StructureDefinition/shc2-eye-exam-pd-obs";
pub const EXT_RX_EXPIRATION: &[u8] =
    b"https://lab.smarthealth.cards/StructureDefinition/shc2-eye-exam-rx-expiration";
pub const EXT_BODY_SITE: &[u8] = b"http://hl7.org/fhir/StructureDefinition/bodySite";

const OBS_EXAM_CAT: &[u8] = b",\"category\":[{\"coding\":[{\"system\":\"http://terminology.hl7.org/CodeSystem/observation-category\",\"code\":\"exam\",\"display\":\"Exam\"}]}]";
const DAR_UNKNOWN_PRESCRIBER: &[u8] = b"{\"extension\":[{\"url\":\"http://hl7.org/fhir/StructureDefinition/data-absent-reason\",\"valueCode\":\"unknown\"}]}";

/// `round(1000 * 10^(r/100))` for `r = 0..99` (exact pure-integer Snellen conversion).
const POW10_X1000: [u16; 100] = [
    1000, 1023, 1047, 1072, 1096, 1122, 1148, 1175, 1202, 1230, 1259, 1288, 1318, 1349, 1380,
    1413, 1445, 1479, 1514, 1549, 1585, 1622, 1660, 1698, 1738, 1778, 1820, 1862, 1905, 1950,
    1995, 2042, 2089, 2138, 2188, 2239, 2291, 2344, 2399, 2455, 2512, 2570, 2630, 2692, 2754,
    2818, 2884, 2951, 3020, 3090, 3162, 3236, 3311, 3388, 3467, 3548, 3631, 3715, 3802, 3890,
    3981, 4074, 4169, 4266, 4365, 4467, 4571, 4677, 4786, 4898, 5012, 5129, 5248, 5370, 5495,
    5623, 5754, 5888, 6026, 6166, 6310, 6457, 6607, 6761, 6918, 7079, 7244, 7413, 7586, 7762,
    7943, 8128, 8318, 8511, 8710, 8913, 9120, 9333, 9550, 9772,
];

fn write_tenths<M: Mem>(m: &mut M, out: &mut Buf, val: i32) -> R<()> {
    if val < 0 {
        out.byte(m, b'-')?;
    }
    let abs = val.unsigned_abs();
    let whole = abs / 10;
    let frac = abs % 10;
    out.u(m, whole as u64)?;
    if frac != 0 {
        out.byte(m, b'.')?;
        out.byte(m, b'0' + frac as u8)?;
    }
    Ok(())
}

fn write_hundredths<M: Mem>(m: &mut M, out: &mut Buf, val: i32) -> R<()> {
    if val < 0 {
        out.byte(m, b'-')?;
    }
    let abs = val.unsigned_abs();
    let whole = abs / 100;
    let frac = abs % 100;
    out.u(m, whole as u64)?;
    if frac != 0 {
        out.byte(m, b'.')?;
        let d1 = frac / 10;
        let d2 = frac % 10;
        out.byte(m, b'0' + d1 as u8)?;
        if d2 != 0 {
            out.byte(m, b'0' + d2 as u8)?;
        }
    }
    Ok(())
}

fn write_quarter<M: Mem>(m: &mut M, out: &mut Buf, q: i32) -> R<()> {
    if q < 0 {
        out.byte(m, b'-')?;
    }
    let abs = q.unsigned_abs();
    out.u(m, (abs / 4) as u64)?;
    match abs % 4 {
        0 => Ok(()),
        1 => out.s(m, b".25"),
        2 => out.s(m, b".5"),
        _ => out.s(m, b".75"),
    }
}

fn write_half<M: Mem>(m: &mut M, out: &mut Buf, h: u32) -> R<()> {
    out.u(m, (h / 2) as u64)?;
    if h % 2 == 1 {
        out.s(m, b".5")?;
    }
    Ok(())
}

fn emit_mm_qty<M: Mem>(m: &mut M, b: &mut Buf, half_mm: u8) -> R<()> {
    b.s(m, b"{\"value\":")?;
    write_half(m, b, half_mm as u32)?;
    b.s(m, b",\"unit\":\"mm\",\"system\":\"http://unitsofmeasure.org\",\"code\":\"mm\"}")
}

/// Pure-integer LogMAR hundredths -> clinical Snellen notation string (e.g. `0` -> `"20/20"`).
pub fn write_snellen<M: Mem>(m: &mut M, out: &mut Buf, logmar_h: i16) -> R<()> {
    let landmark: Option<&[u8]> = match logmar_h {
        -30 => Some(b"20/10"),
        -20 => Some(b"20/12.5"),
        -10 => Some(b"20/16"),
        0 => Some(b"20/20"),
        10 => Some(b"20/25"),
        18 => Some(b"20/30"),
        20 => Some(b"20/32"),
        30 => Some(b"20/40"),
        40 => Some(b"20/50"),
        48 => Some(b"20/60"),
        50 => Some(b"20/63"),
        54 => Some(b"20/70"),
        60 => Some(b"20/80"),
        70 => Some(b"20/100"),
        80 => Some(b"20/125"),
        88 => Some(b"20/150"),
        90 => Some(b"20/160"),
        100 => Some(b"20/200"),
        110 => Some(b"20/250"),
        120 => Some(b"20/320"),
        130 => Some(b"20/400"),
        140 => Some(b"20/500"),
        150 => Some(b"20/630"),
        160 => Some(b"20/800"),
        170 => Some(b"20/1000"),
        180..=214 => Some(b"CF"),
        215..=254 => Some(b"HM"),
        255..=289 => Some(b"LP"),
        290..=300 => Some(b"NLP"),
        _ => None,
    };
    if let Some(s) = landmark {
        return out.s(m, s);
    }
    let shifted = (logmar_h as i32) + 100; // 71..=279
    let rem = (shifted % 100) as usize;
    let mant = at(&POW10_X1000, rem) as u64;
    let denom = if logmar_h < 0 {
        (2 * mant + 500) / 1000
    } else if logmar_h < 100 {
        (20 * mant + 500) / 1000
    } else {
        (200 * mant + 500) / 1000
    };
    out.s(m, b"20/")?;
    out.u(m, denom)
}

fn emit_meta_profile<M: Mem>(m: &mut M, b: &mut Buf, profile_url: &[u8]) -> R<()> {
    b.s(m, b",\"meta\":{\"profile\":[\"")?;
    b.s(m, profile_url)?;
    b.s(m, b"\"]}")
}

fn emit_codeable_concept<M: Mem>(
    m: &mut M,
    b: &mut Buf,
    cc: &CodeableConcept,
    text: &Buf,
) -> R<()> {
    b.byte(m, b'{')?;
    let has_coding = cc.ncodings > 0;
    if has_coding {
        b.s(m, b"\"coding\":[")?;
        for i in 0..cc.ncodings as usize {
            if i > 0 {
                b.byte(m, b',')?;
            }
            let c = at(&cc.codings, i);
            b.byte(m, b'{')?;
            let mut need_comma = false;
            if !c.system.is_empty() {
                b.s(m, b"\"system\":")?;
                b.jstr(m, text.slice_ref(c.system))?;
                need_comma = true;
            }
            if !c.code.is_empty() {
                if need_comma {
                    b.byte(m, b',')?;
                }
                b.s(m, b"\"code\":")?;
                b.jstr(m, text.slice_ref(c.code))?;
                need_comma = true;
            }
            if !c.display.is_empty() {
                if need_comma {
                    b.byte(m, b',')?;
                }
                b.s(m, b"\"display\":")?;
                b.jstr(m, text.slice_ref(c.display))?;
            }
            b.byte(m, b'}')?;
        }
        b.byte(m, b']')?;
    }
    if !cc.text.is_empty() {
        if has_coding {
            b.byte(m, b',')?;
        }
        b.s(m, b"\"text\":")?;
        b.jstr(m, text.slice_ref(cc.text))?;
    }
    b.byte(m, b'}')
}

fn emit_tonometry_method<M: Mem>(
    m: &mut M,
    b: &mut Buf,
    eye: &EyeMeasurement,
    text: &Buf,
) -> R<()> {
    match eye.method {
        TONO_GOLDMANN => b.s(
            m,
            b"{\"coding\":[{\"system\":\"http://snomed.info/sct\",\"code\":\"389152008\",\"display\":\"Goldmann applanation tonometry\"}]}",
        ),
        TONO_ICARE_REBOUND => b.s(
            m,
            b"{\"coding\":[{\"system\":\"http://snomed.info/sct\",\"code\":\"1286870002\",\"display\":\"Rebound tonometry\"}],\"text\":\"iCare rebound tonometry\"}",
        ),
        TONO_TONOPEN => b.s(
            m,
            b"{\"coding\":[{\"system\":\"http://snomed.info/sct\",\"code\":\"252803002\",\"display\":\"Applanation tonometry\"}],\"text\":\"Tono-Pen applanation tonometry\"}",
        ),
        TONO_NON_CONTACT_AIR => b.s(
            m,
            b"{\"coding\":[{\"system\":\"http://snomed.info/sct\",\"code\":\"389150000\",\"display\":\"Non-contact tonometry\"}]}",
        ),
        TONO_PNEUMATONOMETRY => b.s(
            m,
            b"{\"coding\":[{\"system\":\"http://snomed.info/sct\",\"code\":\"252804008\",\"display\":\"Pneumatic tonometry\"}]}",
        ),
        TONO_PERKINS => b.s(
            m,
            b"{\"coding\":[{\"system\":\"http://snomed.info/sct\",\"code\":\"389151001\",\"display\":\"Perkins applanation tonometry\"}]}",
        ),
        TONO_OTHER => b.s(
            m,
            b"{\"coding\":[{\"system\":\"https://lab.smarthealth.cards/CodeSystem/eye-exam\",\"code\":\"other-tonometry\",\"display\":\"Other tonometry method\"}],\"text\":\"Other tonometry method\"}",
        ),
        _ => {
            b.s(m, b"{\"coding\":[{\"system\":")?;
            b.jstr(m, text.slice_ref(eye.method_system))?;
            b.s(m, b",\"code\":")?;
            b.jstr(m, text.slice_ref(eye.method_code))?;
            if !eye.method_display.is_empty() {
                b.s(m, b",\"display\":")?;
                b.jstr(m, text.slice_ref(eye.method_display))?;
            }
            b.s(m, b"}]")?;
            if !eye.method_text.is_empty() {
                b.s(m, b",\"text\":")?;
                b.jstr(m, text.slice_ref(eye.method_text))?;
            }
            b.byte(m, b'}')
        }
    }
}

fn emit_eye_body_site<M: Mem>(m: &mut M, b: &mut Buf, is_od: bool, bs_idx: usize) -> R<()> {
    b.s(m, b",\"bodySite\":{\"extension\":[{\"url\":\"")?;
    b.s(m, EXT_BODY_SITE)?;
    b.s(m, b"\",\"valueReference\":{\"reference\":\"resource:")?;
    b.u(m, bs_idx as u64)?;
    b.s(m, b"\"}}],\"coding\":[{\"system\":\"http://snomed.info/sct\",\"code\":\"")?;
    if is_od {
        b.s(m, b"1290032005\",\"display\":\"Structure of right eye proper\"}]}")
    } else {
        b.s(m, b"1290031003\",\"display\":\"Structure of left eye proper\"}]}")
    }
}

fn emit_body_structure<M: Mem>(
    m: &mut M,
    b: &mut Buf,
    entry_idx: &mut usize,
    is_od: bool,
) -> R<usize> {
    let idx = *entry_idx;
    b.s(m, b",{\"fullUrl\":\"resource:")?;
    b.u(m, idx as u64)?;
    b.s(m, b"\",\"resource\":{\"resourceType\":\"BodyStructure\",\"id\":\"")?;
    b.u(m, idx as u64)?;
    b.byte(m, b'"')?;
    emit_meta_profile(m, b, PROF_BODY_STRUCTURE)?;
    b.s(m, b",\"location\":{\"coding\":[{\"system\":\"http://snomed.info/sct\",\"code\":\"244486005\",\"display\":\"Entire eye\"}]},\"locationQualifier\":[{\"coding\":[{\"system\":\"http://snomed.info/sct\",\"code\":\"")?;
    if is_od {
        b.s(m, b"24028007\",\"display\":\"Right")?;
    } else {
        b.s(m, b"7771000\",\"display\":\"Left")?;
    }
    b.s(m, b"\"}]}],\"patient\":{\"reference\":\"resource:0\"}}}")?;
    *entry_idx += 1;
    Ok(idx)
}

#[allow(clippy::too_many_arguments)]
fn emit_obs_start<M: Mem>(
    m: &mut M,
    b: &mut Buf,
    entry_idx: &mut usize,
    profile_url: &[u8],
    code_json: &[u8],
    perf_idx: Option<usize>,
    eff: Option<(u32, bool, u16, i8)>,
    body_site: Option<(bool, usize)>,
) -> R<()> {
    b.s(m, b",{\"fullUrl\":\"resource:")?;
    b.u(m, *entry_idx as u64)?;
    b.s(m, b"\",\"resource\":{\"resourceType\":\"Observation\",\"id\":\"")?;
    b.u(m, *entry_idx as u64)?;
    b.byte(m, b'"')?;
    emit_meta_profile(m, b, profile_url)?;
    b.s(m, b",\"status\":\"final\"")?;
    b.s(m, OBS_EXAM_CAT)?;
    b.s(m, b",\"code\":")?;
    b.s(m, code_json)?;
    b.s(m, b",\"subject\":{\"reference\":\"resource:0\"}")?;
    if let Some((d, has_time, time_min, tz_q15)) = eff {
        b.s(m, b",\"effectiveDateTime\":\"")?;
        write_visit_effective(m, b, d, has_time, time_min, tz_q15)?;
        b.byte(m, b'"')?;
    }
    if let Some(pidx) = perf_idx {
        b.s(m, b",\"performer\":[{\"reference\":\"resource:")?;
        b.u(m, pidx as u64)?;
        b.s(m, b"\"}]")?;
    }
    if let Some((is_od, bs_idx)) = body_site {
        emit_eye_body_site(m, b, is_od, bs_idx)?;
    }
    *entry_idx += 1;
    Ok(())
}

fn maybe_emit_visit_note<M: Mem>(
    m: &mut M,
    b: &mut Buf,
    text: &Buf,
    note_pending: &mut Option<StrRef>,
) -> R<()> {
    if let Some(note_ref) = note_pending.take() {
        b.s(m, b",\"note\":[{\"text\":")?;
        b.jstr(m, text.slice_ref(note_ref))?;
        b.s(m, b"}]")?;
    }
    Ok(())
}

#[allow(clippy::too_many_arguments)]
fn emit_eye_observations<M: Mem>(
    m: &mut M,
    b: &mut Buf,
    entry_idx: &mut usize,
    perf_idx: Option<usize>,
    eff: (u32, bool, u16, i8),
    is_od: bool,
    bs_idx: usize,
    eye: &EyeMeasurement,
    text: &Buf,
    note_pending: &mut Option<StrRef>,
) -> R<()> {
    let body_site = Some((is_od, bs_idx));

    // 1. Intraocular Pressure (IOP)
    if (eye.mask & EYE_HAS_IOP) != 0 {
        let code = if is_od {
            b"{\"coding\":[{\"system\":\"http://loinc.org\",\"code\":\"79892-6\",\"display\":\"Right eye Intraocular pressure\"},{\"system\":\"http://snomed.info/sct\",\"code\":\"41633001\",\"display\":\"Intraocular pressure\"}]}" as &[u8]
        } else {
            b"{\"coding\":[{\"system\":\"http://loinc.org\",\"code\":\"79893-4\",\"display\":\"Left eye Intraocular pressure\"},{\"system\":\"http://snomed.info/sct\",\"code\":\"41633001\",\"display\":\"Intraocular pressure\"}]}"
        };
        emit_obs_start(m, b, entry_idx, PROF_IOP, code, perf_idx, Some(eff), body_site)?;
        b.s(m, b",\"valueQuantity\":{\"value\":")?;
        write_tenths(m, b, eye.iop_tenths as i32)?;
        b.s(m, b",\"unit\":\"mmHg\",\"system\":\"http://unitsofmeasure.org\",\"code\":\"mm[Hg]\"}")?;
        if (eye.mask & EYE_HAS_METHOD) != 0 {
            b.s(m, b",\"method\":")?;
            emit_tonometry_method(m, b, eye, text)?;
        }
        maybe_emit_visit_note(m, b, text, note_pending)?;
        b.s(m, b"}}")?;
    }

    // 2. Visual Acuity — Uncorrected (LogMAR + derived Snellen equivalent)
    if (eye.mask & EYE_HAS_VA_UNCORR) != 0 {
        let code = if is_od {
            b"{\"coding\":[{\"system\":\"http://loinc.org\",\"code\":\"79882-7\",\"display\":\"Visual acuity uncorrected Right eye by Snellen eye chart\"}],\"text\":\"Visual acuity uncorrected (LogMAR)\"}" as &[u8]
        } else {
            b"{\"coding\":[{\"system\":\"http://loinc.org\",\"code\":\"79883-5\",\"display\":\"Visual acuity uncorrected Left eye by Snellen eye chart\"}],\"text\":\"Visual acuity uncorrected (LogMAR)\"}"
        };
        emit_obs_start(m, b, entry_idx, PROF_VA, code, perf_idx, Some(eff), body_site)?;
        b.s(m, b",\"valueQuantity\":{\"value\":")?;
        write_hundredths(m, b, eye.va_uncorr as i32)?;
        b.s(m, b",\"unit\":\"LogMAR\",\"system\":\"http://unitsofmeasure.org\",\"code\":\"{LogMAR}\"}")?;
        maybe_emit_visit_note(m, b, text, note_pending)?;
        b.s(m, b",\"component\":[{\"code\":{\"text\":\"Snellen equivalent (derived)\"},\"valueString\":\"")?;
        write_snellen(m, b, eye.va_uncorr)?;
        b.s(m, b"\"}]}}")?;
    }

    // 2b. Visual Acuity — Habitual / Corrected (Eyes on FHIR SNOMED 397536007)
    if (eye.mask & EYE_HAS_VA_HABITUAL) != 0 {
        let code = b"{\"coding\":[{\"system\":\"http://snomed.info/sct\",\"code\":\"397536007\",\"display\":\"Corrected visual acuity\"}],\"text\":\"Visual acuity habitual corrected (LogMAR)\"}";
        emit_obs_start(m, b, entry_idx, PROF_VA, code, perf_idx, Some(eff), body_site)?;
        b.s(m, b",\"valueQuantity\":{\"value\":")?;
        write_hundredths(m, b, eye.va_habitual as i32)?;
        b.s(m, b",\"unit\":\"LogMAR\",\"system\":\"http://unitsofmeasure.org\",\"code\":\"{LogMAR}\"}")?;
        maybe_emit_visit_note(m, b, text, note_pending)?;
        b.s(m, b",\"component\":[{\"code\":{\"text\":\"Snellen equivalent (derived)\"},\"valueString\":\"")?;
        write_snellen(m, b, eye.va_habitual)?;
        b.s(m, b"\"}]}}")?;
    }

    // 3. Visual Acuity — Best Corrected (LogMAR + derived Snellen equivalent)
    if (eye.mask & EYE_HAS_VA_CORR) != 0 {
        let code = if is_od {
            b"{\"coding\":[{\"system\":\"http://loinc.org\",\"code\":\"79880-1\",\"display\":\"Visual acuity best corrected Right eye by Snellen eye chart\"}],\"text\":\"Visual acuity best corrected (LogMAR)\"}" as &[u8]
        } else {
            b"{\"coding\":[{\"system\":\"http://loinc.org\",\"code\":\"79881-9\",\"display\":\"Visual acuity best corrected Left eye by Snellen eye chart\"}],\"text\":\"Visual acuity best corrected (LogMAR)\"}"
        };
        emit_obs_start(m, b, entry_idx, PROF_VA, code, perf_idx, Some(eff), body_site)?;
        b.s(m, b",\"valueQuantity\":{\"value\":")?;
        write_hundredths(m, b, eye.va_corr as i32)?;
        b.s(m, b",\"unit\":\"LogMAR\",\"system\":\"http://unitsofmeasure.org\",\"code\":\"{LogMAR}\"}")?;
        maybe_emit_visit_note(m, b, text, note_pending)?;
        b.s(m, b",\"component\":[{\"code\":{\"text\":\"Snellen equivalent (derived)\"},\"valueString\":\"")?;
        write_snellen(m, b, eye.va_corr)?;
        b.s(m, b"\"}]}}")?;
    }

    // 4. Vertical Cup-to-Disc Ratio
    if (eye.mask & EYE_HAS_CD) != 0 {
        let code = if is_od {
            b"{\"coding\":[{\"system\":\"http://loinc.org\",\"code\":\"71485-7\",\"display\":\"Right optic nerve Cup-disc ratio by Ophthalmoscopy\"}]}" as &[u8]
        } else {
            b"{\"coding\":[{\"system\":\"http://loinc.org\",\"code\":\"71484-0\",\"display\":\"Left optic nerve Cup-disc ratio by Ophthalmoscopy\"}]}"
        };
        emit_obs_start(m, b, entry_idx, PROF_CD, code, perf_idx, Some(eff), body_site)?;
        b.s(m, b",\"valueQuantity\":{\"value\":")?;
        write_tenths(m, b, eye.cd_tenths as i32)?;
        b.s(m, b",\"unit\":\"{ratio}\",\"system\":\"http://unitsofmeasure.org\",\"code\":\"{ratio}\"}")?;
        maybe_emit_visit_note(m, b, text, note_pending)?;
        b.s(m, b"}}")?;
    }

    // 5. Visual Field Mean Deviation (dB)
    if (eye.mask & EYE_HAS_VF_MD) != 0 {
        let code = b"{\"coding\":[{\"system\":\"https://lab.smarthealth.cards/CodeSystem/eye-exam\",\"code\":\"vf-mean-deviation\",\"display\":\"Visual field mean deviation\"}]}";
        emit_obs_start(m, b, entry_idx, PROF_VF, code, perf_idx, Some(eff), body_site)?;
        b.s(m, b",\"valueQuantity\":{\"value\":")?;
        write_tenths(m, b, eye.vf_md_tenths as i32)?;
        b.s(m, b",\"unit\":\"dB\",\"system\":\"http://unitsofmeasure.org\",\"code\":\"dB\"}")?;
        maybe_emit_visit_note(m, b, text, note_pending)?;
        b.s(m, b"}}")?;
    }

    // 6. Visual Field Pattern Standard Deviation (dB)
    if (eye.mask & EYE_HAS_VF_PSD) != 0 {
        let code = b"{\"coding\":[{\"system\":\"https://lab.smarthealth.cards/CodeSystem/eye-exam\",\"code\":\"vf-pattern-std-dev\",\"display\":\"Visual field pattern standard deviation\"}]}";
        emit_obs_start(m, b, entry_idx, PROF_VF, code, perf_idx, Some(eff), body_site)?;
        b.s(m, b",\"valueQuantity\":{\"value\":")?;
        write_tenths(m, b, eye.vf_psd_tenths as i32)?;
        b.s(m, b",\"unit\":\"dB\",\"system\":\"http://unitsofmeasure.org\",\"code\":\"dB\"}")?;
        maybe_emit_visit_note(m, b, text, note_pending)?;
        b.s(m, b"}}")?;
    }

    // 7. OCT Peripapillary RNFL Average Thickness (um)
    if (eye.mask & EYE_HAS_RNFL) != 0 {
        let code = b"{\"coding\":[{\"system\":\"https://lab.smarthealth.cards/CodeSystem/eye-exam\",\"code\":\"oct-rnfl-avg-thickness\",\"display\":\"Peripapillary retinal nerve fiber layer average thickness by OCT\"}]}";
        emit_obs_start(m, b, entry_idx, PROF_RNFL, code, perf_idx, Some(eff), body_site)?;
        b.s(m, b",\"valueQuantity\":{\"value\":")?;
        b.u(m, eye.rnfl_um as u64)?;
        b.s(m, b",\"unit\":\"um\",\"system\":\"http://unitsofmeasure.org\",\"code\":\"um\"}")?;
        maybe_emit_visit_note(m, b, text, note_pending)?;
        b.s(m, b"}}")?;
    }

    // 8. Clinical Refraction (Eyes on FHIR SNOMED 251794006: sphere / cylinder / axis)
    if (eye.mask & EYE_HAS_REFRACTION) != 0 {
        let code = b"{\"coding\":[{\"system\":\"http://snomed.info/sct\",\"code\":\"251794006\",\"display\":\"Clinical refraction\"}]}";
        emit_obs_start(m, b, entry_idx, PROF_REFRACTION, code, perf_idx, Some(eff), body_site)?;
        maybe_emit_visit_note(m, b, text, note_pending)?;
        b.s(m, b",\"component\":[")?;
        let mut cfirst = true;
        if (eye.ref_mask & REF_HAS_SPHERE) != 0 {
            b.s(m, b"{\"code\":{\"coding\":[{\"system\":\"http://snomed.info/sct\",\"code\":\"251795007\",\"display\":\"Spherical lens power\"}]},\"valueQuantity\":{\"value\":")?;
            write_quarter(m, b, eye.ref_sphere_q as i32)?;
            b.s(m, b",\"unit\":\"D\",\"system\":\"http://unitsofmeasure.org\",\"code\":\"[diop]\"}}")?;
            cfirst = false;
        }
        if (eye.ref_mask & REF_HAS_CYL) != 0 {
            if !cfirst {
                b.byte(m, b',')?;
            }
            b.s(m, b"{\"code\":{\"coding\":[{\"system\":\"http://snomed.info/sct\",\"code\":\"251797004\",\"display\":\"Cylindrical lens power\"}]},\"valueQuantity\":{\"value\":")?;
            write_quarter(m, b, eye.ref_cyl_q as i32)?;
            b.s(m, b",\"unit\":\"D\",\"system\":\"http://unitsofmeasure.org\",\"code\":\"[diop]\"}}")?;
            cfirst = false;
        }
        if (eye.ref_mask & REF_HAS_AXIS) != 0 {
            if !cfirst {
                b.byte(m, b',')?;
            }
            b.s(m, b"{\"code\":{\"coding\":[{\"system\":\"http://snomed.info/sct\",\"code\":\"251799001\",\"display\":\"Axis of cylinder\"}]},\"valueQuantity\":{\"value\":")?;
            b.u(m, eye.ref_axis as u64)?;
            b.s(m, b",\"unit\":\"deg\",\"system\":\"http://unitsofmeasure.org\",\"code\":\"deg\"}}")?;
        }
        b.s(m, b"]}}")?;
    }

    Ok(())
}

fn emit_goal<M: Mem>(
    m: &mut M,
    b: &mut Buf,
    entry_idx: &mut usize,
    is_od: bool,
    target_mmhg: u8,
) -> R<()> {
    b.s(m, b",{\"fullUrl\":\"resource:")?;
    b.u(m, *entry_idx as u64)?;
    b.s(m, b"\",\"resource\":{\"resourceType\":\"Goal\",\"id\":\"")?;
    b.u(m, *entry_idx as u64)?;
    b.byte(m, b'"')?;
    emit_meta_profile(m, b, PROF_GOAL)?;
    b.s(m, b",\"lifecycleStatus\":\"active\",\"description\":{\"text\":\"")?;
    if is_od {
        b.s(m, b"Target intraocular pressure (OD - Right eye)")?;
    } else {
        b.s(m, b"Target intraocular pressure (OS - Left eye)")?;
    }
    b.s(m, b"\"},\"subject\":{\"reference\":\"resource:0\"},\"target\":[{\"measure\":{\"coding\":[{\"system\":\"http://loinc.org\",\"code\":\"")?;
    if is_od {
        b.s(m, b"79892-6\",\"display\":\"Right eye Intraocular pressure")?;
    } else {
        b.s(m, b"79893-4\",\"display\":\"Left eye Intraocular pressure")?;
    }
    b.s(m, b"\"}]},\"detailRange\":{\"high\":{\"value\":")?;
    b.u(m, target_mmhg as u64)?;
    b.s(m, b",\"unit\":\"mmHg\",\"system\":\"http://unitsofmeasure.org\",\"code\":\"mm[Hg]\"}}}]}}")?;
    *entry_idx += 1;
    Ok(())
}

fn emit_prescription<M: Mem>(
    m: &mut M,
    b: &mut Buf,
    entry_idx: &mut usize,
    exam_perf_idx: Option<usize>,
    rx: &EyePrescription,
    text: &Buf,
) -> R<()> {
    // 1. VisionPrescription (Practitioner table sits at resource:1..=npractitioners)
    let rx_prescriber_entry_idx: Option<usize> = if rx.prescriber_idx != PRESCRIBER_NONE {
        Some(1 + rx.prescriber_idx as usize)
    } else {
        None
    };

    let vp_idx = *entry_idx;
    b.s(m, b",{\"fullUrl\":\"resource:")?;
    b.u(m, vp_idx as u64)?;
    b.s(m, b"\",\"resource\":{\"resourceType\":\"VisionPrescription\",\"id\":\"")?;
    b.u(m, vp_idx as u64)?;
    b.byte(m, b'"')?;
    emit_meta_profile(m, b, PROF_VISION_RX)?;
    if rx.has_expires {
        b.s(m, b",\"extension\":[{\"url\":\"")?;
        b.s(m, EXT_RX_EXPIRATION)?;
        b.s(m, b"\",\"valueDate\":\"")?;
        write_iso_date(m, b, rx.date_written_days + rx.expires_offset as u32)?;
        b.s(m, b"\"}]")?;
    }
    b.s(m, b",\"status\":\"active\",\"created\":\"")?;
    write_iso_date(m, b, rx.date_written_days)?;
    b.s(m, b"\",\"patient\":{\"reference\":\"resource:0\"},\"dateWritten\":\"")?;
    write_iso_date(m, b, rx.date_written_days)?;
    b.byte(m, b'"')?;
    if let Some(pidx) = rx_prescriber_entry_idx {
        b.s(m, b",\"prescriber\":{\"reference\":\"resource:")?;
        b.u(m, pidx as u64)?;
        b.s(m, b"\"}")?;
    } else {
        b.s(m, b",\"prescriber\":")?;
        b.s(m, DAR_UNKNOWN_PRESCRIBER)?;
    }
    b.s(m, b",\"lensSpecification\":[")?;

    for j in 0..rx.nspecs as usize {
        if j > 0 {
            b.byte(m, b',')?;
        }
        let s = at(&rx.specs, j);
        if s.product == PROD_LENS {
            b.s(m, b"{\"product\":{\"coding\":[{\"system\":\"http://terminology.hl7.org/CodeSystem/ex-visionprescriptionproduct\",\"code\":\"lens\",\"display\":\"Lens\"}]}")?;
        } else if s.product == PROD_CONTACT {
            b.s(m, b"{\"product\":{\"coding\":[{\"system\":\"http://terminology.hl7.org/CodeSystem/ex-visionprescriptionproduct\",\"code\":\"contact\",\"display\":\"Contact Lens\"}]}")?;
        } else {
            b.s(m, b"{\"product\":")?;
            emit_codeable_concept(m, b, &s.product_cc, text)?;
        }
        if s.eye == EYE_RIGHT {
            b.s(m, b",\"eye\":\"right\"")?;
        } else {
            b.s(m, b",\"eye\":\"left\"")?;
        }
        if s.has_sphere {
            b.s(m, b",\"sphere\":")?;
            write_quarter(m, b, s.sphere_q as i32)?;
        }
        if s.has_cylinder {
            b.s(m, b",\"cylinder\":")?;
            write_quarter(m, b, s.cylinder_q as i32)?;
        }
        if s.has_axis {
            b.s(m, b",\"axis\":")?;
            b.u(m, s.axis as u64)?;
        }
        if s.nprism > 0 {
            b.s(m, b",\"prism\":[")?;
            for k in 0..s.nprism as usize {
                if k > 0 {
                    b.byte(m, b',')?;
                }
                let pr = at(&s.prism, k);
                b.s(m, b"{\"amount\":")?;
                write_quarter(m, b, pr.amount_q as i32)?;
                b.s(m, b",\"base\":\"")?;
                let base_str: &[u8] = match pr.base {
                    BASE_UP => b"up",
                    BASE_DOWN => b"down",
                    BASE_IN => b"in",
                    _ => b"out",
                };
                b.s(m, base_str)?;
                b.s(m, b"\"}")?;
            }
            b.byte(m, b']')?;
        }
        if s.has_add {
            b.s(m, b",\"add\":")?;
            write_quarter(m, b, s.add_q as i32)?;
        }
        if s.has_power {
            b.s(m, b",\"power\":")?;
            write_quarter(m, b, s.power_q as i32)?;
        }
        if s.has_back_curve {
            b.s(m, b",\"backCurve\":")?;
            write_hundredths(m, b, s.back_curve_c as i32)?;
        }
        if s.has_diameter {
            b.s(m, b",\"diameter\":")?;
            write_tenths(m, b, s.diameter_t as i32)?;
        }
        if s.has_duration {
            let unit_str: &[u8] = match s.duration.unit {
                DUR_DAY => b"d",
                DUR_WEEK => b"wk",
                DUR_MONTH => b"mo",
                _ => b"a",
            };
            b.s(m, b",\"duration\":{\"value\":")?;
            b.u(m, s.duration.value as u64)?;
            b.s(m, b",\"unit\":\"")?;
            b.s(m, unit_str)?;
            b.s(m, b"\",\"system\":\"http://unitsofmeasure.org\",\"code\":\"")?;
            b.s(m, unit_str)?;
            b.s(m, b"\"}")?;
        }
        if !s.color.is_empty() {
            b.s(m, b",\"color\":")?;
            b.jstr(m, text.slice_ref(s.color))?;
        }
        if !s.brand.is_empty() {
            b.s(m, b",\"brand\":")?;
            b.jstr(m, text.slice_ref(s.brand))?;
        }
        if !s.note.is_empty() {
            b.s(m, b",\"note\":[{\"text\":")?;
            b.jstr(m, text.slice_ref(s.note))?;
            b.s(m, b"}]")?;
        }
        b.byte(m, b'}')?;
    }
    b.s(m, b"]}}")?;
    *entry_idx += 1;

    // 2. Optional Pupillary Distance Observation (LOINC 8639-7)
    if rx.has_any_pd() {
        let code = b"{\"coding\":[{\"system\":\"http://loinc.org\",\"code\":\"8639-7\",\"display\":\"Eye Pupillary distance.binocular\"}]}";
        let pd_perf = rx_prescriber_entry_idx.or(exam_perf_idx);
        emit_obs_start(
            m,
            b,
            entry_idx,
            PROF_PD,
            code,
            pd_perf,
            Some((rx.date_written_days, false, 0, 0)),
            None,
        )?;
        if rx.has_pd {
            b.s(m, b",\"valueQuantity\":")?;
            emit_mm_qty(m, b, rx.pd_h)?;
        }
        if rx.has_pd_right || rx.has_pd_left {
            b.s(m, b",\"component\":[")?;
            let mut first = true;
            if rx.has_pd_right {
                b.s(m, b"{\"code\":{\"text\":\"Right monocular pupillary distance\"},\"valueQuantity\":")?;
                emit_mm_qty(m, b, rx.pd_right_h)?;
                b.byte(m, b'}')?;
                first = false;
            }
            if rx.has_pd_left {
                if !first {
                    b.byte(m, b',')?;
                }
                b.s(m, b"{\"code\":{\"text\":\"Left monocular pupillary distance\"},\"valueQuantity\":")?;
                emit_mm_qty(m, b, rx.pd_left_h)?;
                b.byte(m, b'}')?;
            }
            b.byte(m, b']')?;
        }
        b.s(m, b"}}")?;
    }

    Ok(())
}

pub fn render_output<M: Mem>(m: &mut M, rec: &EyeExamRecord, text: &Buf) -> R<&'static [u8]> {
    let init_cap = rec
        .visits
        .n
        .saturating_mul(2560)
        .saturating_add(rec.prescriptions.n.saturating_mul(2560))
        .saturating_add(4096);
    let mut b = Buf::new(m, init_cap)?;

    b.s(m, b"{\"resourceType\":\"Bundle\"")?;
    emit_meta_profile(m, &mut b, PROF_BUNDLE)?;
    b.s(m, b",\"type\":\"collection\",\"entry\":[")?;

    let mut entry_idx: usize = 0;

    // 1. Patient (resource:0)
    b.s(m, b"{\"fullUrl\":\"resource:0\",\"resource\":{\"resourceType\":\"Patient\",\"id\":\"0\"")?;
    emit_meta_profile(m, &mut b, PROF_PATIENT)?;
    let p = &rec.patient;
    if !p.family.is_empty() || p.ngiven > 0 {
        b.s(m, b",\"name\":[{")?;
        let mut need_comma = false;
        if !p.family.is_empty() {
            b.s(m, b"\"family\":")?;
            b.jstr(m, text.slice_ref(p.family))?;
            need_comma = true;
        }
        if p.ngiven > 0 {
            if need_comma {
                b.byte(m, b',')?;
            }
            b.s(m, b"\"given\":[")?;
            for k in 0..p.ngiven as usize {
                if k > 0 {
                    b.byte(m, b',')?;
                }
                b.jstr(m, text.slice_ref(at(&p.given, k)))?;
            }
            b.byte(m, b']')?;
        }
        b.s(m, b"}]")?;
    }
    if p.gender != GENDER_NONE {
        b.s(m, b",\"gender\":\"")?;
        let gs: &[u8] = match p.gender {
            GENDER_MALE => b"male",
            GENDER_FEMALE => b"female",
            GENDER_OTHER => b"other",
            _ => b"unknown",
        };
        b.s(m, gs)?;
        b.byte(m, b'"')?;
    }
    if p.has_birth_date {
        b.s(m, b",\"birthDate\":\"")?;
        write_iso_date(m, &mut b, p.birth_days)?;
        b.byte(m, b'"')?;
    }
    b.s(m, b"}}")?;
    entry_idx += 1;

    // 2. Practitioners (resource:1 .. resource:npractitioners)
    for i in 0..rec.npractitioners as usize {
        let prac = at(&rec.practitioners, i);
        b.s(m, b",{\"fullUrl\":\"resource:")?;
        b.u(m, entry_idx as u64)?;
        b.s(m, b"\",\"resource\":{\"resourceType\":\"Practitioner\",\"id\":\"")?;
        b.u(m, entry_idx as u64)?;
        b.byte(m, b'"')?;
        emit_meta_profile(m, &mut b, PROF_PRACTITIONER)?;
        if prac.has_npi {
            b.s(m, b",\"identifier\":[{\"system\":\"http://hl7.org/fhir/sid/us-npi\",\"value\":\"")?;
            write_npi(m, &mut b, prac.npi)?;
            b.s(m, b"\"}]")?;
        }
        if !prac.name.is_empty() {
            b.s(m, b",\"name\":[{\"text\":")?;
            b.jstr(m, text.slice_ref(prac.name))?;
            b.s(m, b"}]")?;
        }
        if !prac.phone.is_empty() {
            b.s(m, b",\"telecom\":[{\"system\":\"phone\",\"value\":")?;
            b.jstr(m, text.slice_ref(prac.phone))?;
            b.s(m, b"}]")?;
        }
        b.s(m, b"}}")?;
        entry_idx += 1;
    }

    // 3. Optional Organization
    let mut org_entry_idx: Option<usize> = None;
    if rec.organization.present {
        org_entry_idx = Some(entry_idx);
        b.s(m, b",{\"fullUrl\":\"resource:")?;
        b.u(m, entry_idx as u64)?;
        b.s(m, b"\",\"resource\":{\"resourceType\":\"Organization\",\"id\":\"")?;
        b.u(m, entry_idx as u64)?;
        b.byte(m, b'"')?;
        emit_meta_profile(m, &mut b, PROF_ORGANIZATION)?;
        b.s(m, b",\"name\":")?;
        b.jstr(m, text.slice_ref(rec.organization.name))?;
        if !rec.organization.phone.is_empty() {
            b.s(m, b",\"telecom\":[{\"system\":\"phone\",\"value\":")?;
            b.jstr(m, text.slice_ref(rec.organization.phone))?;
            b.s(m, b"}]")?;
        }
        b.s(m, b"}}")?;
        entry_idx += 1;
    }

    let exam_perf_idx: Option<usize> = match rec.exam_perf {
        EXAM_PERF_PRAC0 => Some(1),
        EXAM_PERF_ORG => org_entry_idx,
        _ => None,
    };

    // 3b. Deterministic Eyes on FHIR BodyStructure OD/OS stubs (0 wire bytes)
    let bl = &rec.baseline;
    let mut need_bs_od = bl.has_pachy_od;
    let mut need_bs_os = bl.has_pachy_os;
    for i in 0..rec.visits.n {
        let v = rec.visits.get(i);
        if v.has_od {
            need_bs_od = true;
        }
        if v.has_os {
            need_bs_os = true;
        }
    }
    let bs_od_idx = if need_bs_od {
        Some(emit_body_structure(m, &mut b, &mut entry_idx, true)?)
    } else {
        None
    };
    let bs_os_idx = if need_bs_os {
        Some(emit_body_structure(m, &mut b, &mut entry_idx, false)?)
    } else {
        None
    };

    // 4. Optional Condition (glaucomaDiagnosis)
    if bl.has_dx {
        b.s(m, b",{\"fullUrl\":\"resource:")?;
        b.u(m, entry_idx as u64)?;
        b.s(m, b"\",\"resource\":{\"resourceType\":\"Condition\",\"id\":\"")?;
        b.u(m, entry_idx as u64)?;
        b.byte(m, b'"')?;
        emit_meta_profile(m, &mut b, PROF_CONDITION)?;
        if bl.dx == DX_NONE {
            b.s(m, b",\"verificationStatus\":{\"coding\":[{\"system\":\"http://terminology.hl7.org/CodeSystem/condition-ver-status\",\"code\":\"refuted\",\"display\":\"Refuted\"}]}")?;
        } else if bl.dx == DX_SUSPECT {
            b.s(m, b",\"clinicalStatus\":{\"coding\":[{\"system\":\"http://terminology.hl7.org/CodeSystem/condition-clinical\",\"code\":\"active\",\"display\":\"Active\"}]},\"verificationStatus\":{\"coding\":[{\"system\":\"http://terminology.hl7.org/CodeSystem/condition-ver-status\",\"code\":\"provisional\",\"display\":\"Provisional\"}]}")?;
        } else if bl.dx_unconfirmed {
            b.s(m, b",\"clinicalStatus\":{\"coding\":[{\"system\":\"http://terminology.hl7.org/CodeSystem/condition-clinical\",\"code\":\"active\",\"display\":\"Active\"}]},\"verificationStatus\":{\"coding\":[{\"system\":\"http://terminology.hl7.org/CodeSystem/condition-ver-status\",\"code\":\"unconfirmed\",\"display\":\"Unconfirmed\"}]}")?;
        } else {
            b.s(m, b",\"clinicalStatus\":{\"coding\":[{\"system\":\"http://terminology.hl7.org/CodeSystem/condition-clinical\",\"code\":\"active\",\"display\":\"Active\"}]},\"verificationStatus\":{\"coding\":[{\"system\":\"http://terminology.hl7.org/CodeSystem/condition-ver-status\",\"code\":\"confirmed\",\"display\":\"Confirmed\"}]}")?;
        }
        b.s(m, b",\"category\":[{\"coding\":[{\"system\":\"http://terminology.hl7.org/CodeSystem/condition-category\",\"code\":\"problem-list-item\",\"display\":\"Problem List Item\"}]}],\"code\":")?;
        if bl.dx == DX_CUSTOM {
            emit_codeable_concept(m, &mut b, &bl.dx_cc, text)?;
        } else {
            let dx_code: &[u8] = match bl.dx {
                DX_NONE => b"{\"coding\":[{\"system\":\"http://snomed.info/sct\",\"code\":\"23986001\",\"display\":\"Glaucoma\"}],\"text\":\"No glaucoma\"}",
                DX_SUSPECT => b"{\"coding\":[{\"system\":\"http://snomed.info/sct\",\"code\":\"833278008\",\"display\":\"Glaucoma suspect\"}]}",
                DX_POAG => b"{\"coding\":[{\"system\":\"http://snomed.info/sct\",\"code\":\"77075001\",\"display\":\"Primary open angle glaucoma\"}]}",
                DX_PACG => b"{\"coding\":[{\"system\":\"http://snomed.info/sct\",\"code\":\"392288006\",\"display\":\"Primary angle-closure glaucoma\"}]}",
                DX_NTG => b"{\"coding\":[{\"system\":\"http://snomed.info/sct\",\"code\":\"50485007\",\"display\":\"Low tension glaucoma\"}]}",
                DX_SECONDARY => b"{\"coding\":[{\"system\":\"http://snomed.info/sct\",\"code\":\"95717004\",\"display\":\"Secondary glaucoma\"}]}",
                _ => b"{\"coding\":[{\"system\":\"http://snomed.info/sct\",\"code\":\"4210003\",\"display\":\"Ocular hypertension\"}]}",
            };
            b.s(m, dx_code)?;
        }
        b.s(m, b",\"subject\":{\"reference\":\"resource:0\"}}}")?;
        entry_idx += 1;
    }

    // 5. Optional MedicationStatement (dropRegimen)
    if !bl.drop_regimen.is_empty() {
        b.s(m, b",{\"fullUrl\":\"resource:")?;
        b.u(m, entry_idx as u64)?;
        b.s(m, b"\",\"resource\":{\"resourceType\":\"MedicationStatement\",\"id\":\"")?;
        b.u(m, entry_idx as u64)?;
        b.byte(m, b'"')?;
        emit_meta_profile(m, &mut b, PROF_MED_STMT)?;
        b.s(m, b",\"status\":\"active\",\"medicationCodeableConcept\":{\"text\":")?;
        b.jstr(m, text.slice_ref(bl.drop_regimen))?;
        b.s(m, b"},\"subject\":{\"reference\":\"resource:0\"},\"dosage\":[{\"route\":{\"coding\":[{\"system\":\"http://snomed.info/sct\",\"code\":\"54485002\",\"display\":\"Ophthalmic route\"}]}}]}}")?;
        entry_idx += 1;
    }

    // 6. Optional Target IOP Goal(s) (OD then OS)
    if bl.has_target_od {
        emit_goal(m, &mut b, &mut entry_idx, true, bl.target_od)?;
    }
    if bl.has_target_os {
        emit_goal(m, &mut b, &mut entry_idx, false, bl.target_os)?;
    }

    // 7. Optional Pachymetry / Central Corneal Thickness Observation(s) (OD then OS)
    if bl.has_pachy_od {
        let code = b"{\"coding\":[{\"system\":\"http://loinc.org\",\"code\":\"79825-6\",\"display\":\"Right cornea Central corneal thickness Pachymetry\"}]}";
        emit_obs_start(m, &mut b, &mut entry_idx, PROF_PACHY, code, exam_perf_idx, None, bs_od_idx.map(|id| (true, id)))?;
        b.s(m, b",\"valueQuantity\":{\"value\":")?;
        b.u(m, bl.pachy_od as u64)?;
        b.s(m, b",\"unit\":\"um\",\"system\":\"http://unitsofmeasure.org\",\"code\":\"um\"}}}")?;
    }
    if bl.has_pachy_os {
        let code = b"{\"coding\":[{\"system\":\"http://loinc.org\",\"code\":\"79826-4\",\"display\":\"Left cornea Central corneal thickness Pachymetry\"}]}";
        emit_obs_start(m, &mut b, &mut entry_idx, PROF_PACHY, code, exam_perf_idx, None, bs_os_idx.map(|id| (false, id)))?;
        b.s(m, b",\"valueQuantity\":{\"value\":")?;
        b.u(m, bl.pachy_os as u64)?;
        b.s(m, b",\"unit\":\"um\",\"system\":\"http://unitsofmeasure.org\",\"code\":\"um\"}}}")?;
    }

    // 8. Per-visit, per-eye lateralized Observations
    for i in 0..rec.visits.n {
        let v = rec.visits.get(i);
        let eff = (v.date_days, v.has_time, v.time_min, v.tz_q15);
        let mut note_pending = if !v.note.is_empty() { Some(v.note) } else { None };
        if v.has_od {
            if let Some(bs_id) = bs_od_idx {
                emit_eye_observations(
                    m,
                    &mut b,
                    &mut entry_idx,
                    exam_perf_idx,
                    eff,
                    true,
                    bs_id,
                    &v.od,
                    text,
                    &mut note_pending,
                )?;
            }
        }
        if v.has_os {
            if let Some(bs_id) = bs_os_idx {
                emit_eye_observations(
                    m,
                    &mut b,
                    &mut entry_idx,
                    exam_perf_idx,
                    eff,
                    false,
                    bs_id,
                    &v.os,
                    text,
                    &mut note_pending,
                )?;
            }
        }
    }

    // 9. Per-prescription VisionPrescription (+ optional PD Observation)
    for i in 0..rec.prescriptions.n {
        let rx = rec.prescriptions.get(i);
        emit_prescription(m, &mut b, &mut entry_idx, exam_perf_idx, &rx, text)?;
    }

    b.s(m, b"]}")?;
    if b.oom {
        return Err(limit("output buffer exceeded memory limit"));
    }

    let bundle_bytes = b.as_slice();
    let mut env = Buf::new(m, bundle_bytes.len().saturating_add(512))?;
    let shl_opt = if rec.shlink.present { Some(&rec.shlink) } else { None };
    emit_card_contents_with_shl(m, &mut env, Some(bundle_bytes), text, shl_opt)?;
    if env.oom {
        return Err(limit("output buffer exceeded memory limit"));
    }
    Ok(env.into_slice())
}
