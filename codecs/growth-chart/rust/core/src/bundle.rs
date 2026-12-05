//! Canonical minified FHIR R4 `Bundle` (`type: "collection"`) renderer for `growth-chart`.
//! Pure integer decimal formatting (zero floats, zero panics), strict `resource:N` internal
//! references, and deterministic `codec-derived` BMI `Observation` synthesis (`>= 24` months).

use crate::model::*;
use shc2_codec_kit::{at, emit_shlink_json, Buf, Mem, StrRef, R};

const CAT_VITAL_SIGNS: &[u8] = b",\"category\":[{\"coding\":[{\"system\":\"http://terminology.hl7.org/CodeSystem/observation-category\",\"code\":\"vital-signs\",\"display\":\"Vital Signs\"}]}]";
const CAT_EXAM: &[u8] = b",\"category\":[{\"coding\":[{\"system\":\"http://terminology.hl7.org/CodeSystem/observation-category\",\"code\":\"exam\",\"display\":\"Exam\"}]}]";
const CAT_IMAGING: &[u8] = b",\"category\":[{\"coding\":[{\"system\":\"http://terminology.hl7.org/CodeSystem/observation-category\",\"code\":\"imaging\",\"display\":\"Imaging\"}]}]";
const BMI_DERIVED_META: &[u8] = b",\"meta\":{\"tag\":[{\"system\":\"https://lab.smarthealth.cards/CodeSystem/codec-provenance\",\"code\":\"codec-derived\",\"display\":\"Computed deterministically by WASM codec from height and weight\"}]}";

fn write_tenths<M: Mem>(m: &mut M, out: &mut Buf, v: u64) -> R<()> {
    out.u(m, v / 10)?;
    out.byte(m, b'.')?;
    out.byte(m, b'0' + (v % 10) as u8)
}

fn write_hundredths<M: Mem>(m: &mut M, out: &mut Buf, v: u64) -> R<()> {
    out.u(m, v / 100)?;
    out.byte(m, b'.')?;
    out.byte(m, b'0' + ((v / 10) % 10) as u8)?;
    out.byte(m, b'0' + (v % 10) as u8)
}

fn emit_performer<M: Mem>(
    m: &mut M,
    out: &mut Buf,
    pract_idx: Option<usize>,
    org_idx: Option<usize>,
) -> R<()> {
    if pract_idx.is_none() && org_idx.is_none() {
        return Ok(());
    }
    out.s(m, b",\"performer\":[")?;
    let mut first = true;
    if let Some(pi) = pract_idx {
        out.s(m, b"{\"reference\":\"resource:")?;
        out.u(m, pi as u64)?;
        out.s(m, b"\"}")?;
        first = false;
    }
    if let Some(oi) = org_idx {
        if !first {
            out.byte(m, b',')?;
        }
        out.s(m, b"{\"reference\":\"resource:")?;
        out.u(m, oi as u64)?;
        out.s(m, b"\"}")?;
    }
    out.byte(m, b']')
}

fn emit_note_once<M: Mem>(
    m: &mut M,
    out: &mut Buf,
    text: &Buf,
    note: StrRef,
    emitted: &mut bool,
) -> R<()> {
    if !*emitted && !note.is_empty() {
        out.s(m, b",\"note\":[{\"text\":")?;
        out.jstr(m, text.slice_ref(note))?;
        out.s(m, b"}]")?;
        *emitted = true;
    }
    Ok(())
}

fn emit_entry_start<M: Mem>(m: &mut M, out: &mut Buf, entry_idx: usize) -> R<()> {
    if entry_idx > 0 {
        out.byte(m, b',')?;
    }
    out.s(m, b"{\"fullUrl\":\"resource:")?;
    out.u(m, entry_idx as u64)?;
    out.s(m, b"\",\"resource\":{")
}

#[inline(never)]
pub fn render_output<M: Mem>(m: &mut M, text: &Buf, gc: &GrowthChart) -> R<&'static [u8]> {
    let mut out = Buf::new(m, 4096)?;

    if gc.shlink.present {
        out.s(m, b"{\"bundle\":")?;
    }

    out.s(m, b"{\"resourceType\":\"Bundle\",\"type\":\"collection\",\"entry\":[")?;

    let mut idx: usize = 0;

    // 0. Patient (resource:0)
    emit_entry_start(m, &mut out, idx)?;
    out.s(m, b"\"resourceType\":\"Patient\",\"id\":\"0\"")?;
    let p = &gc.patient;
    if !p.family.is_empty() || p.ngiven > 0 {
        out.s(m, b",\"name\":[{")?;
        let mut first = true;
        if !p.family.is_empty() {
            out.s(m, b"\"family\":")?;
            out.jstr(m, text.slice_ref(p.family))?;
            first = false;
        }
        if p.ngiven > 0 {
            if !first {
                out.byte(m, b',')?;
            }
            out.s(m, b"\"given\":[")?;
            for i in 0..p.ngiven as usize {
                if i > 0 {
                    out.byte(m, b',')?;
                }
                out.jstr(m, text.slice_ref(at(&p.given, i)))?;
            }
            out.byte(m, b']')?;
        }
        out.s(m, b"}]")?;
    }
    out.s(m, b",\"gender\":\"")?;
    if p.sex == SEX_MALE {
        out.s(m, b"male")?;
    } else {
        out.s(m, b"female")?;
    }
    let mut birth_buf = [0u8; 10];
    format_date_from_1900(p.birth_days, &mut birth_buf);
    out.s(m, b"\",\"birthDate\":\"")?;
    out.s(m, &birth_buf)?;
    out.s(m, b"\"}}")?;
    idx += 1;

    // Optional Practitioner
    let pract_idx = if !gc.provider.name.is_empty() {
        let cur = idx;
        emit_entry_start(m, &mut out, cur)?;
        out.s(m, b"\"resourceType\":\"Practitioner\",\"id\":\"")?;
        out.u(m, cur as u64)?;
        out.s(m, b"\",\"name\":[{\"text\":")?;
        out.jstr(m, text.slice_ref(gc.provider.name))?;
        out.s(m, b"}]}}")?;
        idx += 1;
        Some(cur)
    } else {
        None
    };

    // Optional Organization
    let org_idx = if !gc.provider.clinic_name.is_empty() {
        let cur = idx;
        emit_entry_start(m, &mut out, cur)?;
        out.s(m, b"\"resourceType\":\"Organization\",\"id\":\"")?;
        out.u(m, cur as u64)?;
        out.s(m, b"\",\"name\":")?;
        out.jstr(m, text.slice_ref(gc.provider.clinic_name))?;
        out.s(m, b"}}")?;
        idx += 1;
        Some(cur)
    } else {
        None
    };

    // Optional Gestational Age at Birth Observation (LOINC 76516-4 / 18185-9)
    if p.has_ga_weeks {
        emit_entry_start(m, &mut out, idx)?;
        out.s(m, b"\"resourceType\":\"Observation\",\"id\":\"gestational-age\",\"status\":\"final\"")?;
        out.s(m, CAT_EXAM)?;
        out.s(m, b",\"code\":{\"coding\":[{\"system\":\"http://loinc.org\",\"code\":\"76516-4\",\"display\":\"Gestational age--at birth\"},{\"system\":\"http://loinc.org\",\"code\":\"18185-9\",\"display\":\"Gestational age\"}]}")?;
        out.s(m, b",\"subject\":{\"reference\":\"resource:0\"},\"effectiveDateTime\":\"")?;
        out.s(m, &birth_buf)?;
        out.s(m, b"\",\"valueQuantity\":{\"value\":")?;
        if p.has_ga_days {
            let total_days = (p.ga_weeks as u64) * 7 + (p.ga_days as u64);
            out.u(m, total_days)?;
            out.s(m, b",\"unit\":\"d\",\"system\":\"http://unitsofmeasure.org\",\"code\":\"d\"}}}")?;
        } else {
            out.u(m, p.ga_weeks as u64)?;
            out.s(m, b",\"unit\":\"wk\",\"system\":\"http://unitsofmeasure.org\",\"code\":\"wk\"}}}")?;
        }
        idx += 1;
    }

    // Optional Mid-Parental Target Height Observation
    if p.has_mph {
        emit_entry_start(m, &mut out, idx)?;
        out.s(m, b"\"resourceType\":\"Observation\",\"id\":\"mid-parental-height\",\"status\":\"final\"")?;
        out.s(m, CAT_EXAM)?;
        out.s(m, b",\"code\":{\"text\":\"Mid-parental target height\"}")?;
        out.s(m, b",\"subject\":{\"reference\":\"resource:0\"},\"valueQuantity\":{\"value\":")?;
        write_tenths(m, &mut out, p.mph_mm as u64)?;
        out.s(m, b",\"unit\":\"cm\",\"system\":\"http://unitsofmeasure.org\",\"code\":\"cm\"}}}")?;
        idx += 1;
    }

    // Per-visit Observations in chronological order
    let mut date_buf = [0u8; 10];
    for i in 0..gc.nvisits {
        let Some(v) = gc.visits.get(i) else {
            break;
        };
        format_date_from_1900(p.birth_days + v.age_days as u32, &mut date_buf);
        let mut note_emitted = false;
        let mut height_ref: Option<usize> = None;
        let mut weight_ref: Option<usize> = None;

        // 1. Height / Recumbent Length
        if v.has_height {
            let cur = idx;
            height_ref = Some(cur);
            emit_entry_start(m, &mut out, cur)?;
            out.s(m, b"\"resourceType\":\"Observation\",\"id\":\"v-")?;
            out.u(m, i as u64)?;
            out.s(m, b"-height\",\"status\":\"final\"")?;
            out.s(m, CAT_VITAL_SIGNS)?;
            if v.height_pos == POS_RECUMBENT {
                out.s(m, b",\"code\":{\"coding\":[{\"system\":\"http://loinc.org\",\"code\":\"8306-3\",\"display\":\"Body height --lying\"}]}")?;
            } else {
                out.s(m, b",\"code\":{\"coding\":[{\"system\":\"http://loinc.org\",\"code\":\"8302-2\",\"display\":\"Body height\"}]}")?;
            }
            out.s(m, b",\"subject\":{\"reference\":\"resource:0\"},\"effectiveDateTime\":\"")?;
            out.s(m, &date_buf)?;
            out.byte(m, b'"')?;
            emit_performer(m, &mut out, pract_idx, org_idx)?;
            out.s(m, b",\"valueQuantity\":{\"value\":")?;
            write_tenths(m, &mut out, v.height_mm as u64)?;
            out.s(m, b",\"unit\":\"cm\",\"system\":\"http://unitsofmeasure.org\",\"code\":\"cm\"}")?;
            emit_note_once(m, &mut out, text, v.note, &mut note_emitted)?;
            out.s(m, b"}}")?;
            idx += 1;
        }

        // 2. Body Weight
        if v.has_weight {
            let cur = idx;
            weight_ref = Some(cur);
            emit_entry_start(m, &mut out, cur)?;
            out.s(m, b"\"resourceType\":\"Observation\",\"id\":\"v-")?;
            out.u(m, i as u64)?;
            out.s(m, b"-weight\",\"status\":\"final\"")?;
            out.s(m, CAT_VITAL_SIGNS)?;
            out.s(m, b",\"code\":{\"coding\":[{\"system\":\"http://loinc.org\",\"code\":\"29463-7\",\"display\":\"Body weight\"}]}")?;
            out.s(m, b",\"subject\":{\"reference\":\"resource:0\"},\"effectiveDateTime\":\"")?;
            out.s(m, &date_buf)?;
            out.byte(m, b'"')?;
            emit_performer(m, &mut out, pract_idx, org_idx)?;
            out.s(m, b",\"valueQuantity\":{\"value\":")?;
            write_hundredths(m, &mut out, v.weight_dag as u64)?;
            out.s(m, b",\"unit\":\"kg\",\"system\":\"http://unitsofmeasure.org\",\"code\":\"kg\"}")?;
            emit_note_once(m, &mut out, text, v.note, &mut note_emitted)?;
            out.s(m, b"}}")?;
            idx += 1;
        }

        // 3. Derived BMI (pure integer math, >= 24 months / >= 730 days, tagged codec-derived)
        if v.derives_bmi() {
            if let (Some(href), Some(wref)) = (height_ref, weight_ref) {
                let bmi_tenths = compute_bmi_tenths(v.weight_dag, v.height_mm);
                emit_entry_start(m, &mut out, idx)?;
                out.s(m, b"\"resourceType\":\"Observation\",\"id\":\"v-")?;
                out.u(m, i as u64)?;
                out.s(m, b"-bmi\"")?;
                out.s(m, BMI_DERIVED_META)?;
                out.s(m, b",\"status\":\"final\"")?;
                out.s(m, CAT_VITAL_SIGNS)?;
                out.s(m, b",\"code\":{\"coding\":[{\"system\":\"http://loinc.org\",\"code\":\"39156-5\",\"display\":\"Body mass index (BMI) [Ratio]\"}]}")?;
                out.s(m, b",\"subject\":{\"reference\":\"resource:0\"},\"effectiveDateTime\":\"")?;
                out.s(m, &date_buf)?;
                out.s(m, b"\",\"valueQuantity\":{\"value\":")?;
                write_tenths(m, &mut out, bmi_tenths)?;
                out.s(m, b",\"unit\":\"kg/m2\",\"system\":\"http://unitsofmeasure.org\",\"code\":\"kg/m2\"},\"derivedFrom\":[{\"reference\":\"resource:")?;
                out.u(m, href as u64)?;
                out.s(m, b"\"},{\"reference\":\"resource:")?;
                out.u(m, wref as u64)?;
                out.s(m, b"\"}]}}")?;
                idx += 1;
            }
        }

        // 4. Head Circumference
        if v.has_hc {
            emit_entry_start(m, &mut out, idx)?;
            out.s(m, b"\"resourceType\":\"Observation\",\"id\":\"v-")?;
            out.u(m, i as u64)?;
            out.s(m, b"-head-circ\",\"status\":\"final\"")?;
            out.s(m, CAT_VITAL_SIGNS)?;
            out.s(m, b",\"code\":{\"coding\":[{\"system\":\"http://loinc.org\",\"code\":\"9843-4\",\"display\":\"Head Occipital-frontal circumference\"}]}")?;
            out.s(m, b",\"subject\":{\"reference\":\"resource:0\"},\"effectiveDateTime\":\"")?;
            out.s(m, &date_buf)?;
            out.byte(m, b'"')?;
            emit_performer(m, &mut out, pract_idx, org_idx)?;
            out.s(m, b",\"valueQuantity\":{\"value\":")?;
            write_tenths(m, &mut out, v.hc_mm as u64)?;
            out.s(m, b",\"unit\":\"cm\",\"system\":\"http://unitsofmeasure.org\",\"code\":\"cm\"}")?;
            emit_note_once(m, &mut out, text, v.note, &mut note_emitted)?;
            out.s(m, b"}}")?;
            idx += 1;
        }

        // 5. Bone Age (LOINC 85151-9)
        if v.has_bone_age {
            emit_entry_start(m, &mut out, idx)?;
            out.s(m, b"\"resourceType\":\"Observation\",\"id\":\"v-")?;
            out.u(m, i as u64)?;
            out.s(m, b"-bone-age\",\"status\":\"final\"")?;
            out.s(m, CAT_IMAGING)?;
            out.s(m, b",\"code\":{\"coding\":[{\"system\":\"http://loinc.org\",\"code\":\"85151-9\",\"display\":\"XR Bone age\"}]}")?;
            out.s(m, b",\"subject\":{\"reference\":\"resource:0\"},\"effectiveDateTime\":\"")?;
            out.s(m, &date_buf)?;
            out.byte(m, b'"')?;
            emit_performer(m, &mut out, pract_idx, org_idx)?;
            out.s(m, b",\"valueQuantity\":{\"value\":")?;
            out.u(m, v.bone_age_months as u64)?;
            out.s(m, b",\"unit\":\"mo\",\"system\":\"http://unitsofmeasure.org\",\"code\":\"mo\"}")?;
            emit_note_once(m, &mut out, text, v.note, &mut note_emitted)?;
            out.s(m, b"}}")?;
            idx += 1;
        }
    }

    out.s(m, b"]}")?;

    if gc.shlink.present {
        out.s(m, b",\"shlink\":")?;
        emit_shlink_json(m, &mut out, text, &gc.shlink);
        out.byte(m, b'}')?;
    }

    if out.oom {
        return Err(shc2_codec_kit::limit("output buffer exceeded"));
    }

    Ok(out.into_slice())
}
