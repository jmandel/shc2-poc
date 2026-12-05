//! Canonical bit-packed wire format v1 for `VisionRx`.

use crate::model::*;
use crate::util::*;

pub const FORMAT_VERSION: u64 = 1;
pub const MAX_NPI: u64 = 9_999_999_999;

#[inline(never)]
fn write_str_slice<M: Mem>(w: &mut BitWriter, m: &mut M, slice: &[u8], len_bits: u8) {
    if slice.is_empty() {
        return;
    }
    w.write_bits(m, (slice.len() - 1) as u64, len_bits);
    w.write_bytes(m, slice);
}

#[inline(never)]
fn read_str_into(r: &mut BitReader, dst: &mut [u8], len_out: &mut u8, len_bits: u8) -> R<()> {
    let len = (r.read_bits(len_bits)? as usize) + 1;
    if len > dst.len() {
        return Err(E::BadText);
    }
    r.read_bytes(dst, len)?;
    validate_text(dst.get(..len).unwrap_or(&[]), dst.len())?;
    *len_out = len as u8;
    Ok(())
}

#[inline(never)]
pub fn encode_wire<M: Mem>(m: &mut M, rx: &VisionRx) -> R<&'static [u8]> {
    let mut w = BitWriter::new(m, 256)?;

    w.write_bits(m, FORMAT_VERSION, 4);
    let has_patient = !rx.patient.is_empty();
    let has_pd = rx.has_any_pd();
    w.write_bits(m, has_patient as u64, 1);
    w.write_bits(m, rx.has_prescriber as u64, 1);
    w.write_bits(m, rx.has_expires as u64, 1);
    w.write_bits(m, has_pd as u64, 1);

    w.write_bits(m, rx.date_written_days as u64, 17);
    if rx.has_expires {
        w.write_bits(m, rx.expires_offset as u64, 12);
    }

    if has_patient {
        let p = &rx.patient;
        w.write_bits(m, (!p.family.is_empty()) as u64, 1);
        w.write_bits(m, p.ngiven as u64, 3);
        w.write_bits(m, p.has_birth_date as u64, 1);
        if !p.family.is_empty() {
            write_str_slice(&mut w, m, p.family.as_slice(), 6);
        }
        for i in 0..p.ngiven as usize {
            if let Some(g) = p.given.get(i) {
                write_str_slice(&mut w, m, g.as_slice(), 6);
            }
        }
        if p.has_birth_date {
            w.write_bits(m, p.birth_days as u64, 17);
        }
    }

    if rx.has_prescriber {
        let p = &rx.prescriber;
        let q_slice = p.qualification.as_slice();
        let qual_kind: u64 = if q_slice.is_empty() {
            0
        } else if q_slice == b"OD" {
            1
        } else if q_slice == b"MD" {
            2
        } else {
            3
        };
        w.write_bits(m, (!p.family.is_empty()) as u64, 1);
        w.write_bits(m, p.ngiven as u64, 3);
        w.write_bits(m, qual_kind, 2);
        w.write_bits(m, p.has_npi as u64, 1);
        if !p.family.is_empty() {
            write_str_slice(&mut w, m, p.family.as_slice(), 6);
        }
        for i in 0..p.ngiven as usize {
            if let Some(g) = p.given.get(i) {
                write_str_slice(&mut w, m, g.as_slice(), 6);
            }
        }
        if qual_kind == 3 {
            write_str_slice(&mut w, m, q_slice, 5);
        }
        if p.has_npi {
            w.write_bits(m, p.npi, 34);
        }
    }

    if has_pd {
        w.write_bits(m, rx.has_pd as u64, 1);
        w.write_bits(m, rx.has_pd_right as u64, 1);
        w.write_bits(m, rx.has_pd_left as u64, 1);
        if rx.has_pd {
            w.write_bits(m, (rx.pd_h - 90) as u64, 7);
        }
        if rx.has_pd_right {
            w.write_bits(m, (rx.pd_right_h - 40) as u64, 6);
        }
        if rx.has_pd_left {
            w.write_bits(m, (rx.pd_left_h - 40) as u64, 6);
        }
    }

    if rx.nspecs < 1 || rx.nspecs > 4 {
        return Err(E::BadSpecCount);
    }
    w.write_bits(m, (rx.nspecs - 1) as u64, 2);

    for i in 0..rx.nspecs as usize {
        let Some(s) = rx.specs.get(i) else {
            return Err(E::BadSpecCount);
        };
        let prev = if i > 0 { rx.specs.get(i - 1) } else { None };

        w.write_bits(m, s.product as u64, 1);
        w.write_bits(m, s.eye as u64, 1);
        w.write_bits(m, s.has_sphere as u64, 1);
        w.write_bits(m, s.has_cylinder as u64, 1);
        w.write_bits(m, s.has_axis as u64, 1);
        w.write_bits(m, s.has_add as u64, 1);
        w.write_bits(m, s.nprism as u64, 2);
        w.write_bits(m, s.has_power as u64, 1);
        w.write_bits(m, s.has_back_curve as u64, 1);
        w.write_bits(m, s.has_diameter as u64, 1);
        w.write_bits(m, s.has_duration as u64, 1);
        w.write_bits(m, (!s.color.is_empty()) as u64, 1);
        w.write_bits(m, (!s.brand.is_empty()) as u64, 1);
        w.write_bits(m, (!s.note.is_empty()) as u64, 1);

        if s.has_sphere {
            w.write_bits(m, (s.sphere_q + 100) as u64, 8);
        }
        if s.has_cylinder {
            w.write_bits(m, (s.cylinder_q + 48) as u64, 7);
        }
        if s.has_axis {
            w.write_bits(m, (s.axis - 1) as u64, 8);
        }
        if s.has_add {
            w.write_bits(m, (s.add_q - 1) as u64, 5);
        }
        for j in 0..s.nprism as usize {
            if let Some(pr) = s.prism.get(j) {
                w.write_bits(m, (pr.amount_q - 1) as u64, 7);
                w.write_bits(m, pr.base as u64, 2);
            }
        }
        if s.has_power {
            w.write_bits(m, (s.power_q + 100) as u64, 8);
        }
        if s.has_back_curve {
            w.write_bits(m, (s.back_curve_c - 600) as u64, 9);
        }
        if s.has_diameter {
            w.write_bits(m, (s.diameter_t - 80) as u64, 7);
        }
        if s.has_duration {
            w.write_bits(m, (s.duration.value - 1) as u64, 9);
            w.write_bits(m, s.duration.unit as u64, 2);
        }
        if !s.color.is_empty() {
            if let Some(p) = prev.filter(|p| !p.color.is_empty()) {
                if s.color.eq_buf(&p.color) {
                    w.write_bits(m, 1, 1);
                } else {
                    w.write_bits(m, 0, 1);
                    write_str_slice(&mut w, m, s.color.as_slice(), 5);
                }
            } else {
                write_str_slice(&mut w, m, s.color.as_slice(), 5);
            }
        }
        if !s.brand.is_empty() {
            if let Some(p) = prev.filter(|p| !p.brand.is_empty()) {
                if s.brand.eq_buf(&p.brand) {
                    w.write_bits(m, 1, 1);
                } else {
                    w.write_bits(m, 0, 1);
                    write_str_slice(&mut w, m, s.brand.as_slice(), 6);
                }
            } else {
                write_str_slice(&mut w, m, s.brand.as_slice(), 6);
            }
        }
        if !s.note.is_empty() {
            if let Some(p) = prev.filter(|p| !p.note.is_empty()) {
                if s.note.eq_buf(&p.note) {
                    w.write_bits(m, 1, 1);
                } else {
                    w.write_bits(m, 0, 1);
                    write_str_slice(&mut w, m, s.note.as_slice(), 7);
                }
            } else {
                write_str_slice(&mut w, m, s.note.as_slice(), 7);
            }
        }
    }

    w.finish(m)
}

#[inline(never)]
fn read_dedup_str(
    r: &mut BitReader,
    dst: &mut [u8],
    len_out: &mut u8,
    prev: &[u8],
    len_bits: u8,
) -> R<()> {
    if !prev.is_empty() {
        if r.read_bits(1)? != 0 {
            for (i, &b) in prev.iter().enumerate() {
                put(dst, i, b);
            }
            *len_out = prev.len() as u8;
            return Ok(());
        }
        read_str_into(r, dst, len_out, len_bits)?;
        if dst.get(..*len_out as usize).unwrap_or(&[]) == prev {
            return Err(E::NonCanonical);
        }
        Ok(())
    } else {
        read_str_into(r, dst, len_out, len_bits)
    }
}

#[inline(never)]
pub fn decode_wire(input: &[u8], rx: &mut VisionRx) -> R<()> {
    *rx = VisionRx::empty();
    if input.is_empty() {
        return Err(E::EmptyInput);
    }
    let mut r = BitReader::new(input);
    let version = r.read_bits(4)?;
    if version == 0 {
        return Err(E::InvalidVersion0);
    }
    if version != FORMAT_VERSION {
        return Err(E::UnsupportedVersion);
    }

    let has_patient = r.read_bits(1)? != 0;
    let has_prescriber = r.read_bits(1)? != 0;
    let has_expires = r.read_bits(1)? != 0;
    let has_pd = r.read_bits(1)? != 0;

    let dw = r.read_bits(17)? as u32;
    if dw > MAX_DATE_DAYS {
        return Err(E::BadDate);
    }
    rx.date_written_days = dw;

    if has_expires {
        let off = r.read_bits(12)? as u16;
        if off == 0 || dw.saturating_add(off as u32) > MAX_DATE_DAYS {
            return Err(E::BadExpires);
        }
        rx.has_expires = true;
        rx.expires_offset = off;
    }

    if has_patient {
        let has_family = r.read_bits(1)? != 0;
        let ngiven = r.read_bits(3)? as u8;
        let has_bd = r.read_bits(1)? != 0;
        if ngiven > 4 {
            return Err(E::BadText);
        }
        if !has_family && ngiven == 0 && !has_bd {
            return Err(E::NonCanonical);
        }
        if has_family {
            read_str_into(&mut r, &mut rx.patient.family.bytes, &mut rx.patient.family.len, 6)?;
        }
        rx.patient.ngiven = ngiven;
        for i in 0..ngiven as usize {
            if let Some(g) = rx.patient.given.get_mut(i) {
                read_str_into(&mut r, &mut g.bytes, &mut g.len, 6)?;
            }
        }
        if has_bd {
            let bd = r.read_bits(17)? as u32;
            if bd > MAX_DATE_DAYS {
                return Err(E::BadDate);
            }
            rx.patient.has_birth_date = true;
            rx.patient.birth_days = bd;
        }
    }

    if has_prescriber {
        rx.has_prescriber = true;
        let has_family = r.read_bits(1)? != 0;
        let ngiven = r.read_bits(3)? as u8;
        let qual_kind = r.read_bits(2)?;
        let has_npi = r.read_bits(1)? != 0;
        if ngiven > 4 {
            return Err(E::BadText);
        }
        if !has_family && ngiven == 0 && qual_kind == 0 && !has_npi {
            return Err(E::NonCanonical);
        }
        if has_family {
            read_str_into(&mut r, &mut rx.prescriber.family.bytes, &mut rx.prescriber.family.len, 6)?;
        }
        rx.prescriber.ngiven = ngiven;
        for i in 0..ngiven as usize {
            if let Some(g) = rx.prescriber.given.get_mut(i) {
                read_str_into(&mut r, &mut g.bytes, &mut g.len, 6)?;
            }
        }
        match qual_kind {
            0 => {}
            1 => rx.prescriber.qualification.set(b"OD")?,
            2 => rx.prescriber.qualification.set(b"MD")?,
            _ => {
                read_str_into(
                    &mut r,
                    &mut rx.prescriber.qualification.bytes,
                    &mut rx.prescriber.qualification.len,
                    5,
                )?;
                let q = rx.prescriber.qualification.as_slice();
                if q == b"OD" || q == b"MD" {
                    return Err(E::NonCanonical);
                }
            }
        }
        if has_npi {
            let npi = r.read_bits(34)?;
            if npi > MAX_NPI {
                return Err(E::BadNpi);
            }
            rx.prescriber.has_npi = true;
            rx.prescriber.npi = npi;
        }
    }

    if has_pd {
        let has_binoc = r.read_bits(1)? != 0;
        let has_right = r.read_bits(1)? != 0;
        let has_left = r.read_bits(1)? != 0;
        if !has_binoc && !has_right && !has_left {
            return Err(E::NonCanonical);
        }
        if has_binoc {
            let v = r.read_bits(7)? as u8;
            if v > 70 {
                return Err(E::BadPd);
            }
            rx.has_pd = true;
            rx.pd_h = v + 90;
        }
        if has_right {
            let v = r.read_bits(6)? as u8;
            if v > 50 {
                return Err(E::BadPd);
            }
            rx.has_pd_right = true;
            rx.pd_right_h = v + 40;
        }
        if has_left {
            let v = r.read_bits(6)? as u8;
            if v > 50 {
                return Err(E::BadPd);
            }
            rx.has_pd_left = true;
            rx.pd_left_h = v + 40;
        }
    }

    let nspecs = (r.read_bits(2)? as u8) + 1;
    rx.nspecs = nspecs;

    for i in 0..nspecs as usize {
        let (prev_slice, cur_slice) = rx.specs.split_at_mut(i);
        let prev = if i > 0 { prev_slice.get(i - 1) } else { None };
        let Some(s) = cur_slice.get_mut(0) else {
            return Err(E::BadSpecCount);
        };

        s.product = r.read_bits(1)? as u8;
        s.eye = r.read_bits(1)? as u8;
        s.has_sphere = r.read_bits(1)? != 0;
        s.has_cylinder = r.read_bits(1)? != 0;
        s.has_axis = r.read_bits(1)? != 0;
        s.has_add = r.read_bits(1)? != 0;
        let nprism = r.read_bits(2)? as u8;
        if nprism > 2 {
            return Err(E::BadPrismCount);
        }
        s.nprism = nprism;
        s.has_power = r.read_bits(1)? != 0;
        s.has_back_curve = r.read_bits(1)? != 0;
        s.has_diameter = r.read_bits(1)? != 0;
        s.has_duration = r.read_bits(1)? != 0;
        let has_color = r.read_bits(1)? != 0;
        let has_brand = r.read_bits(1)? != 0;
        let has_note = r.read_bits(1)? != 0;

        if s.has_sphere {
            let v = r.read_bits(8)? as i16;
            if v > 200 {
                return Err(E::BadFieldRange);
            }
            s.sphere_q = v - 100;
        }
        if s.has_cylinder {
            let v = r.read_bits(7)? as i16;
            if v > 96 {
                return Err(E::BadFieldRange);
            }
            s.cylinder_q = v - 48;
        }
        if s.has_axis {
            let v = r.read_bits(8)? as u8;
            if v > 179 {
                return Err(E::BadFieldRange);
            }
            s.axis = v + 1;
        }
        if s.has_add {
            let v = r.read_bits(5)? as u8;
            if v > 19 {
                return Err(E::BadFieldRange);
            }
            s.add_q = v + 1;
        }
        for j in 0..nprism as usize {
            let amt = r.read_bits(7)? as u8;
            if amt > 79 {
                return Err(E::BadFieldRange);
            }
            let base = r.read_bits(2)? as u8;
            if let Some(pr) = s.prism.get_mut(j) {
                pr.amount_q = amt + 1;
                pr.base = base;
            }
        }
        if s.has_power {
            let v = r.read_bits(8)? as i16;
            if v > 200 {
                return Err(E::BadFieldRange);
            }
            s.power_q = v - 100;
        }
        if s.has_back_curve {
            let v = r.read_bits(9)? as u16;
            if v > 500 {
                return Err(E::BadFieldRange);
            }
            s.back_curve_c = v + 600;
        }
        if s.has_diameter {
            let v = r.read_bits(7)? as u8;
            if v > 100 {
                return Err(E::BadFieldRange);
            }
            s.diameter_t = v + 80;
        }
        if s.has_duration {
            let v = r.read_bits(9)? as u16;
            if v > 364 {
                return Err(E::BadFieldRange);
            }
            let u = r.read_bits(2)? as u8;
            if u > 2 {
                return Err(E::BadFieldRange);
            }
            s.duration.value = v + 1;
            s.duration.unit = u;
        }
        if has_color {
            let prev_c = prev.map(|p| p.color.as_slice()).unwrap_or(&[]);
            read_dedup_str(&mut r, &mut s.color.bytes, &mut s.color.len, prev_c, 5)?;
        }
        if has_brand {
            let prev_b = prev.map(|p| p.brand.as_slice()).unwrap_or(&[]);
            read_dedup_str(&mut r, &mut s.brand.bytes, &mut s.brand.len, prev_b, 6)?;
        }
        if has_note {
            let prev_n = prev.map(|p| p.note.as_slice()).unwrap_or(&[]);
            read_dedup_str(&mut r, &mut s.note.bytes, &mut s.note.len, prev_n, 7)?;
        }
    }

    r.finish()?;
    Ok(())
}
