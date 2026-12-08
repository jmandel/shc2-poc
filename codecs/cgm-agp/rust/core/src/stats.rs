//! Deterministic, zero-float pure-integer HL7 CGM IG 1.0.0 ATTD AGP summary computations
//! and strict FHIR R4 date/dateTime validation & canonicalization.

use alloc::format;
use alloc::string::String;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct SummaryMetrics {
    pub mean_tenths: u64,
    pub very_low_tenths: u64,
    pub low_tenths: u64,
    pub target_tenths: u64,
    pub high_tenths: u64,
    pub very_high_tenths: u64,
    pub gmi_tenths: u64,
    pub cv_tenths: u64,
    pub days_of_wear: u32,
    pub active_tenths: u64,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct ParsedTs {
    /// Local wall-clock seconds since 1970-01-01T00:00:00 (ignoring offset).
    pub local_secs: i64,
    /// UTC epoch seconds (`local_secs - offset_min * 60`).
    pub utc_secs: i64,
    /// Seconds component (`0..=59`).
    pub sec: u8,
    /// Signed UTC offset in minutes (`-720..=+840`).
    pub offset_min: i16,
}

#[inline]
pub fn is_leap_year(y: i32) -> bool {
    (y % 4 == 0 && y % 100 != 0) || (y % 400 == 0)
}

#[inline]
pub fn days_in_month(y: i32, m: u32) -> u32 {
    match m {
        1 | 3 | 5 | 7 | 8 | 10 | 12 => 31,
        4 | 6 | 9 | 11 => 30,
        2 => {
            if is_leap_year(y) {
                29
            } else {
                28
            }
        }
        _ => 0,
    }
}

/// Days since 1970-01-01 using Howard Hinnant's civil-from-days formula.
fn days_from_civil(y: i32, m: u32, d: u32) -> i64 {
    let y = (y as i64) - if m <= 2 { 1 } else { 0 };
    let era = if y >= 0 { y } else { y - 399 } / 400;
    let yoe = (y - era * 400) as u64;
    let m = m as u64;
    let d = d as u64;
    let doy = (153 * (if m > 2 { m - 3 } else { m + 9 }) + 2) / 5 + d - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    era * 146_097 + (doe as i64) - 719_468
}

fn parse_digits(b: &[u8]) -> Option<u32> {
    if b.is_empty() {
        return None;
    }
    let mut acc = 0u32;
    for &c in b {
        if !c.is_ascii_digit() {
            return None;
        }
        acc = acc.checked_mul(10)?.checked_add((c - b'0') as u32)?;
    }
    Some(acc)
}

/// Validate FHIR `YYYY-MM-DD` birthDate (1800..=2099, real calendar date).
pub fn is_valid_birth_date(s: &str) -> bool {
    let b = s.as_bytes();
    if b.len() != 10 || b[4] != b'-' || b[7] != b'-' {
        return false;
    }
    let (Some(y), Some(mo), Some(d)) = (
        parse_digits(&b[0..4]),
        parse_digits(&b[5..7]),
        parse_digits(&b[8..10]),
    ) else {
        return false;
    };
    let y = y as i32;
    (1800..=2099).contains(&y) && (1..=12).contains(&mo) && d >= 1 && d <= days_in_month(y, mo)
}

/// Parse strict FHIR R4 dateTime `YYYY-MM-DDTHH:MM:SS(Z|±HH:MM)` (rejects naive, `-00:00`, invalid dates).
pub fn parse_fhir_datetime(s: &str) -> Option<ParsedTs> {
    let b = s.as_bytes();
    if b.len() != 20 && b.len() != 25 {
        return None;
    }
    if b[4] != b'-' || b[7] != b'-' || b[10] != b'T' || b[13] != b':' || b[16] != b':' {
        return None;
    }
    let y = parse_digits(&b[0..4])? as i32;
    let mo = parse_digits(&b[5..7])?;
    let d = parse_digits(&b[8..10])?;
    let hh = parse_digits(&b[11..13])?;
    let mi = parse_digits(&b[14..16])?;
    let ss = parse_digits(&b[17..19])?;

    if !(1970..=2099).contains(&y)
        || !(1..=12).contains(&mo)
        || d < 1
        || d > days_in_month(y, mo)
        || hh > 23
        || mi > 59
        || ss > 59
    {
        return None;
    }

    let offset_min: i16 = if b.len() == 20 {
        if b[19] != b'Z' {
            return None;
        }
        0
    } else {
        let sign: i16 = match b[19] {
            b'+' => 1,
            b'-' => -1,
            _ => return None,
        };
        if b[22] != b':' {
            return None;
        }
        let oh = parse_digits(&b[20..22])? as i16;
        let om = parse_digits(&b[23..25])? as i16;
        if om >= 60 {
            return None;
        }
        let tot = sign * (oh * 60 + om);
        if tot == 0 && sign == -1 {
            return None; // Reject -00:00
        }
        if !(-720..=840).contains(&tot) {
            return None;
        }
        tot
    };

    let days = days_from_civil(y, mo, d);
    let local_secs = days * 86_400 + (hh as i64) * 3600 + (mi as i64) * 60 + (ss as i64);
    let utc_secs = local_secs - (offset_min as i64) * 60;
    Some(ParsedTs {
        local_secs,
        utc_secs,
        sec: ss as u8,
        offset_min,
    })
}

/// Normalize `...Z` to `...+00:00` (matching closed `shc2-cgm-agp` canonical timestamp formatting).
pub fn canonicalize_ts(s: &str) -> String {
    if let Some(prefix) = s.strip_suffix('Z') {
        format!("{prefix}+00:00")
    } else {
        String::from(s)
    }
}

/// Exact integer square root `floor(sqrt(n))`.
pub fn isqrt_u128(n: u128) -> u64 {
    if n < 2 {
        return n as u64;
    }
    let mut x = 1u128 << (n.ilog2() / 2 + 1);
    loop {
        let y = (x + n / x) >> 1;
        if y >= x {
            return x as u64;
        }
        x = y;
    }
}

#[inline]
fn div_round_u64(num: u64, den: u64) -> u64 {
    if den == 0 {
        0
    } else {
        num.saturating_add(den / 2) / den
    }
}

/// Format tenths integer (`val_tenths = round(v * 10)`) as exact JSON decimal string
/// matching JS `val_tenths / 10` (e.g., `1200 -> "120"`, `1205 -> "120.5"`).
pub fn format_tenths(val_tenths: u64) -> String {
    let whole = val_tenths / 10;
    let frac = val_tenths % 10;
    if frac == 0 {
        format!("{whole}")
    } else {
        format!("{whole}.{frac}")
    }
}

/// Parse non-negative JSON number representing tenths (`v` with at most 1 decimal digit) into `val_tenths`.
pub fn parse_tenths_str(s: &str) -> Option<u64> {
    if s.is_empty() || s.starts_with('-') || s.contains('e') || s.contains('E') {
        return None;
    }
    if let Some((w, f)) = s.split_once('.') {
        if f.len() != 1 {
            // Also accept ".0" or single digit; reject >1 fractional digit unless trailing zeros
            let trimmed = f.trim_end_matches('0');
            if trimmed.len() > 1 {
                return None;
            }
            let whole: u64 = w.parse().ok()?;
            let frac: u64 = if trimmed.is_empty() {
                0
            } else {
                trimmed.parse().ok()?
            };
            return whole.checked_mul(10)?.checked_add(frac);
        }
        let whole: u64 = w.parse().ok()?;
        let frac: u64 = f.parse().ok()?;
        whole.checked_mul(10)?.checked_add(frac)
    } else {
        let whole: u64 = s.parse().ok()?;
        whole.checked_mul(10)
    }
}

/// Compute exact ATTD / HL7 CGM IG 1.0.0 summary metrics from raw `(ParsedTs, mgdl)` readings,
/// matching `codecs/cgm-agp/test-helpers.ts` and v2 Rust `stats.rs` bit-for-bit.
pub fn compute_summary(readings: &[(ParsedTs, u64)]) -> SummaryMetrics {
    let n = readings.len() as u64;
    if n == 0 {
        return SummaryMetrics {
            mean_tenths: 0,
            very_low_tenths: 0,
            low_tenths: 0,
            target_tenths: 0,
            high_tenths: 0,
            very_high_tenths: 0,
            gmi_tenths: 0,
            cv_tenths: 0,
            days_of_wear: 0,
            active_tenths: 0,
        };
    }

    let second_prec = readings.iter().any(|(ts, _)| ts.sec != 0);
    let day_units: i64 = if second_prec { 86_400 } else { 1440 };

    let mut sum = 0u64;
    let mut sum_sq = 0u64;
    let mut c_vlow = 0u64;
    let mut c_low = 0u64;
    let mut c_targ = 0u64;
    let mut c_high = 0u64;
    let mut c_vhigh = 0u64;
    let mut wear_days = 0u32;
    let mut prev_day = i64::MIN;

    let mut counts = [0u32; 61];
    let mut prev_tick = 0i64;
    let mut first_tick = 0i64;
    let mut last_tick = 0i64;

    for (i, &(ts, g)) in readings.iter().enumerate() {
        sum += g;
        sum_sq += g * g;
        if g < 54 {
            c_vlow += 1;
        } else if g < 70 {
            c_low += 1;
        } else if g <= 180 {
            c_targ += 1;
        } else if g <= 250 {
            c_high += 1;
        } else {
            c_vhigh += 1;
        }

        let tick = if second_prec {
            ts.local_secs
        } else {
            ts.local_secs.div_euclid(60)
        };
        if i == 0 {
            first_tick = tick;
        } else {
            let dt = tick - prev_tick;
            if dt > 0 {
                let mins = if second_prec { (dt + 30) / 60 } else { dt };
                if mins == 0 {
                    counts[1] += 1;
                } else if mins <= 60 {
                    counts[mins as usize] += 1;
                }
            }
        }
        prev_tick = tick;
        last_tick = tick;

        let day = tick.div_euclid(day_units);
        if day != prev_day {
            wear_days += 1;
            prev_day = day;
        }
    }

    let nominal_interval_min: u64 = if readings.len() < 2 {
        5
    } else {
        let mut best_m = 0usize;
        let mut best_c = 0u32;
        for m in 1..=60 {
            if counts[m] > best_c {
                best_c = counts[m];
                best_m = m;
            }
        }
        if best_c == 0 {
            60
        } else {
            best_m as u64
        }
    };

    let mean_tenths = div_round_u64(sum * 10, n);
    let very_low_tenths = div_round_u64(c_vlow * 1000, n);
    let low_tenths = div_round_u64(c_low * 1000, n);
    let target_tenths = div_round_u64(c_targ * 1000, n);
    let high_tenths = div_round_u64(c_high * 1000, n);
    let very_high_tenths = div_round_u64(c_vhigh * 1000, n);
    let gmi_tenths = div_round_u64(331_000 * n + 2_392 * sum, 10_000 * n);

    let var_num = n.saturating_mul(sum_sq).saturating_sub(sum.saturating_mul(sum));
    let cv_tenths = if var_num > 0 && sum > 0 {
        let s = isqrt_u128(4_000_000u128 * (var_num as u128));
        let den = 2 * sum;
        if den > 0 {
            s.saturating_add(sum) / den
        } else {
            0
        }
    } else {
        0
    };

    let nom = if second_prec {
        nominal_interval_min * 60
    } else {
        nominal_interval_min
    };
    let span = (last_tick - first_tick).max(0) as u64;
    let expected_slots = div_round_u64(span, nom).saturating_add(1);
    let active_tenths = div_round_u64(n * 1000, expected_slots).min(1000);

    SummaryMetrics {
        mean_tenths,
        very_low_tenths,
        low_tenths,
        target_tenths,
        high_tenths,
        very_high_tenths,
        gmi_tenths,
        cv_tenths,
        days_of_wear: wear_days,
        active_tenths,
    }
}
