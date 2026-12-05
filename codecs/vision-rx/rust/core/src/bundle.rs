//! Canonical minified FHIR R4 Bundle JSON renderer (zero floats, zero panics).
//! Matches `model.ts::toBundle()` byte-for-byte.

use crate::model::*;
use crate::util::*;

#[inline(never)]
fn emit_human_name<M: Mem>(
    m: &mut M,
    b: &mut Buf,
    family: &StrBuf<64>,
    ngiven: u8,
    given: &[StrBuf<64>; 4],
) {
    if family.is_empty() && ngiven == 0 {
        return;
    }
    b.s(m, b",\"name\":[{");
    let mut first = true;
    if !family.is_empty() {
        b.s(m, b"\"family\":");
        b.json_str(m, family.as_slice());
        first = false;
    }
    if ngiven > 0 {
        if !first {
            b.byte(m, b',');
        }
        b.s(m, b"\"given\":[");
        for i in 0..ngiven as usize {
            if i > 0 {
                b.byte(m, b',');
            }
            if let Some(g) = given.get(i) {
                b.json_str(m, g.as_slice());
            }
        }
        b.byte(m, b']');
    }
    b.s(m, b"}]");
}

#[inline(never)]
fn emit_mm_qty<M: Mem>(m: &mut M, b: &mut Buf, half_mm: u8) {
    b.s(m, b"{\"value\":");
    b.half(m, half_mm as u32);
    b.s(m, b",\"unit\":\"mm\",\"system\":\"http://unitsofmeasure.org\",\"code\":\"mm\"}");
}

#[inline(never)]
pub fn render_bundle<M: Mem>(m: &mut M, rx: &VisionRx) -> R<&'static [u8]> {
    let mut b = Buf::new(m, 2048)?;
    b.s(m, b"{\"resourceType\":\"Bundle\",\"type\":\"collection\",\"entry\":[");

    let mut idx = 0u64;

    // 0. Patient
    b.s(m, b"{\"fullUrl\":\"resource:");
    b.u(m, idx);
    b.s(m, b"\",\"resource\":{\"resourceType\":\"Patient\",\"id\":\"0\"");
    emit_human_name(m, &mut b, &rx.patient.family, rx.patient.ngiven, &rx.patient.given);
    if rx.patient.has_birth_date {
        let mut db = [0u8; 10];
        format_date_days(rx.patient.birth_days, &mut db)?;
        b.s(m, b",\"birthDate\":\"");
        b.s(m, &db);
        b.byte(m, b'"');
    }
    b.s(m, b"}}");
    idx += 1;

    // 1. Optional Practitioner
    if rx.has_prescriber {
        let p = &rx.prescriber;
        b.s(m, b",{\"fullUrl\":\"resource:");
        b.u(m, idx);
        b.s(m, b"\",\"resource\":{\"resourceType\":\"Practitioner\",\"id\":\"1\"");
        if p.has_npi {
            b.s(m, b",\"identifier\":[{\"system\":\"http://hl7.org/fhir/sid/us-npi\",\"value\":\"");
            b.u_pad(m, p.npi, 10);
            b.s(m, b"\"}]");
        }
        emit_human_name(m, &mut b, &p.family, p.ngiven, &p.given);
        if !p.qualification.is_empty() {
            b.s(m, b",\"qualification\":[{\"code\":{\"text\":");
            b.json_str(m, p.qualification.as_slice());
            b.s(m, b"}}]");
        }
        b.s(m, b"}}");
        idx += 1;
    }

    // 2. VisionPrescription
    let mut written_db = [0u8; 10];
    format_date_days(rx.date_written_days, &mut written_db)?;

    b.s(m, b",{\"fullUrl\":\"resource:");
    b.u(m, idx);
    b.s(m, b"\",\"resource\":{\"resourceType\":\"VisionPrescription\",\"id\":\"");
    b.u(m, idx);
    b.byte(m, b'"');
    if rx.has_expires {
        let mut exp_db = [0u8; 10];
        format_date_days(rx.date_written_days + rx.expires_offset as u32, &mut exp_db)?;
        b.s(
            m,
            b",\"extension\":[{\"url\":\"https://joshuamandel.com/shc2-poc/StructureDefinition/vision-rx-expires\",\"valueDate\":\"",
        );
        b.s(m, &exp_db);
        b.s(m, b"\"}]");
    }
    b.s(m, b",\"status\":\"active\",\"created\":\"");
    b.s(m, &written_db);
    b.s(m, b"\",\"patient\":{\"reference\":\"Patient/0\"},\"dateWritten\":\"");
    b.s(m, &written_db);
    b.byte(m, b'"');
    if rx.has_prescriber {
        b.s(m, b",\"prescriber\":{\"reference\":\"Practitioner/1\"}");
    }
    b.s(m, b",\"lensSpecification\":[");

    for i in 0..rx.nspecs as usize {
        if i > 0 {
            b.byte(m, b',');
        }
        let Some(s) = rx.specs.get(i) else {
            return Err(E::BadSpecCount);
        };
        if s.product == 0 {
            b.s(m, b"{\"product\":{\"coding\":[{\"system\":\"http://terminology.hl7.org/CodeSystem/ex-visionprescriptionproduct\",\"code\":\"lens\",\"display\":\"Lens\"}]}");
        } else {
            b.s(m, b"{\"product\":{\"coding\":[{\"system\":\"http://terminology.hl7.org/CodeSystem/ex-visionprescriptionproduct\",\"code\":\"contact\",\"display\":\"Contact Lens\"}]}");
        }
        if s.eye == 0 {
            b.s(m, b",\"eye\":\"right\"");
        } else {
            b.s(m, b",\"eye\":\"left\"");
        }
        if s.has_sphere {
            b.s(m, b",\"sphere\":");
            b.quarter(m, s.sphere_q as i32);
        }
        if s.has_cylinder {
            b.s(m, b",\"cylinder\":");
            b.quarter(m, s.cylinder_q as i32);
        }
        if s.has_axis {
            b.s(m, b",\"axis\":");
            b.u(m, s.axis as u64);
        }
        if s.nprism > 0 {
            b.s(m, b",\"prism\":[");
            for j in 0..s.nprism as usize {
                if j > 0 {
                    b.byte(m, b',');
                }
                if let Some(pr) = s.prism.get(j) {
                    b.s(m, b"{\"amount\":");
                    b.quarter(m, pr.amount_q as i32);
                    b.s(m, b",\"base\":\"");
                    let base_str: &[u8] = match pr.base {
                        0 => b"up",
                        1 => b"down",
                        2 => b"in",
                        _ => b"out",
                    };
                    b.s(m, base_str);
                    b.s(m, b"\"}");
                }
            }
            b.byte(m, b']');
        }
        if s.has_add {
            b.s(m, b",\"add\":");
            b.quarter(m, s.add_q as i32);
        }
        if s.has_power {
            b.s(m, b",\"power\":");
            b.quarter(m, s.power_q as i32);
        }
        if s.has_back_curve {
            b.s(m, b",\"backCurve\":");
            b.hundredth(m, s.back_curve_c as u32);
        }
        if s.has_diameter {
            b.s(m, b",\"diameter\":");
            b.tenth(m, s.diameter_t as u32);
        }
        if s.has_duration {
            let unit_str: &[u8] = match s.duration.unit {
                0 => b"d",
                1 => b"wk",
                _ => b"mo",
            };
            b.s(m, b",\"duration\":{\"value\":");
            b.u(m, s.duration.value as u64);
            b.s(m, b",\"unit\":\"");
            b.s(m, unit_str);
            b.s(m, b"\",\"system\":\"http://unitsofmeasure.org\",\"code\":\"");
            b.s(m, unit_str);
            b.s(m, b"\"}");
        }
        if !s.color.is_empty() {
            b.s(m, b",\"color\":");
            b.json_str(m, s.color.as_slice());
        }
        if !s.brand.is_empty() {
            b.s(m, b",\"brand\":");
            b.json_str(m, s.brand.as_slice());
        }
        if !s.note.is_empty() {
            b.s(m, b",\"note\":[{\"text\":");
            b.json_str(m, s.note.as_slice());
            b.s(m, b"}]");
        }
        b.byte(m, b'}');
    }
    b.s(m, b"]}}");
    idx += 1;

    // 3. Optional Pupillary Distance Observation (LOINC 79886-8)
    if rx.has_any_pd() {
        b.s(m, b",{\"fullUrl\":\"resource:");
        b.u(m, idx);
        b.s(m, b"\",\"resource\":{\"resourceType\":\"Observation\",\"id\":\"");
        b.u(m, idx);
        b.s(m, b"\",\"status\":\"final\",\"category\":[{\"coding\":[{\"system\":\"http://terminology.hl7.org/CodeSystem/observation-category\",\"code\":\"exam\",\"display\":\"Exam\"}]}],\"code\":{\"coding\":[{\"system\":\"http://loinc.org\",\"code\":\"79886-8\",\"display\":\"Pupillary distance\"}]},\"subject\":{\"reference\":\"Patient/0\"},\"effectiveDateTime\":\"");
        b.s(m, &written_db);
        b.byte(m, b'"');

        if rx.has_pd {
            b.s(m, b",\"valueQuantity\":");
            emit_mm_qty(m, &mut b, rx.pd_h);
        }
        if rx.has_pd_right || rx.has_pd_left {
            b.s(m, b",\"component\":[");
            let mut first = true;
            if rx.has_pd_right {
                b.s(m, b"{\"code\":{\"text\":\"Right monocular pupillary distance\"},\"valueQuantity\":");
                emit_mm_qty(m, &mut b, rx.pd_right_h);
                b.byte(m, b'}');
                first = false;
            }
            if rx.has_pd_left {
                if !first {
                    b.byte(m, b',');
                }
                b.s(m, b"{\"code\":{\"text\":\"Left monocular pupillary distance\"},\"valueQuantity\":");
                emit_mm_qty(m, &mut b, rx.pd_left_h);
                b.byte(m, b'}');
            }
            b.byte(m, b']');
        }
        b.s(m, b"}}");
    }

    b.s(m, b"]}");
    b.finish()
}
