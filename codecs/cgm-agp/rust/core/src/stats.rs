//! Deterministic, zero-float pure-integer HL7 CGM IG summary metric computations.

use crate::model::Record;
use crate::util::isqrt_u128;

pub struct Summary {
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

#[inline]
fn div_round_u64(num: u64, den: u64) -> u64 {
    if den == 0 {
        0
    } else {
        num.saturating_add(den / 2) / den
    }
}

pub fn compute_summary(rec: &Record) -> Summary {
    let n = rec.values.n as u64;
    if n == 0 {
        return Summary {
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

    let mut sum = 0u64;
    let mut sum_sq = 0u64;
    let mut c_vlow = 0u64;
    let mut c_low = 0u64;
    let mut c_targ = 0u64;
    let mut c_high = 0u64;
    let mut c_vhigh = 0u64;

    let mut wear_days = 0u32;
    let mut prev_day = u32::MAX;

    for i in 0..rec.values.n {
        let g = rec.values.get(i) as u64;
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

        let t = rec.times.get(i);
        let day = if rec.second_prec { t / 86_400 } else { t / 1440 };
        if day != prev_day {
            wear_days += 1;
            prev_day = day;
        }
    }

    let mean_tenths = div_round_u64(sum * 10, n);
    let very_low_tenths = div_round_u64(c_vlow * 1000, n);
    let low_tenths = div_round_u64(c_low * 1000, n);
    let target_tenths = div_round_u64(c_targ * 1000, n);
    let high_tenths = div_round_u64(c_high * 1000, n);
    let very_high_tenths = div_round_u64(c_vhigh * 1000, n);

    // Standard Bergenstal GMI(%): 3.31 + 0.02392 * mean_mg_dl
    // In tenths of %: (331_000 * n + 2_392 * sum) / (10_000 * n)
    let gmi_tenths = div_round_u64(331_000 * n + 2_392 * sum, 10_000 * n);

    // CV(%): 100 * SD / mean = 100 * sqrt(n * sum_sq - sum^2) / sum
    // In tenths of %: 1000 * sqrt(var_num) / sum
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

    // Sensor active percentage: readings.length / expected_slots_in_span, clamped to 100.0%
    let first_t = rec.times.get(0) as u64;
    let last_t = rec.times.get(rec.values.n - 1) as u64;
    let span = last_t.saturating_sub(first_t);
    let nom = rec.nominal_step() as u64;
    let expected_slots = div_round_u64(span, nom).saturating_add(1);
    let active_tenths = div_round_u64(n * 1000, expected_slots).min(1000);

    Summary {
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
