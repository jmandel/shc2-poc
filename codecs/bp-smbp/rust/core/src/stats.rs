//! Pure-integer derived clinical summary statistics for Home Blood Pressure (SMBP).
//! Zero floating-point instructions; half-up integer rounding `(num + den / 2) / den`.

use crate::model::*;

#[derive(Clone, Copy, Default)]
pub struct WindowAvg {
    pub count: u32,
    pub first_min: u32,
    pub last_min: u32,
    pub avg_sys: u32,
    pub avg_dia: u32,
    pub hr_count: u32,
    pub avg_hr: u32,
    pub min_sys: u16,
    pub max_sys: u16,
    pub min_dia: u16,
    pub max_dia: u16,
}

#[derive(Clone, Copy, PartialEq, Eq)]
pub enum BpCategory {
    Normal,
    Elevated,
    Stage1,
    Stage2,
    Crisis,
}

impl BpCategory {
    pub fn code(self) -> &'static [u8] {
        match self {
            BpCategory::Normal => b"normal",
            BpCategory::Elevated => b"elevated",
            BpCategory::Stage1 => b"stage-1-hypertension",
            BpCategory::Stage2 => b"stage-2-hypertension",
            BpCategory::Crisis => b"hypertensive-crisis",
        }
    }

    pub fn display(self) -> &'static [u8] {
        match self {
            BpCategory::Normal => b"Normal",
            BpCategory::Elevated => b"Elevated",
            BpCategory::Stage1 => b"Stage 1 Hypertension",
            BpCategory::Stage2 => b"Stage 2 Hypertension",
            BpCategory::Crisis => b"Hypertensive Crisis",
        }
    }

    pub fn interp_code(self) -> &'static [u8] {
        match self {
            BpCategory::Normal => b"N",
            BpCategory::Elevated => b"A",
            BpCategory::Stage1 => b"H",
            BpCategory::Stage2 => b"H",
            BpCategory::Crisis => b"HH",
        }
    }

    pub fn interp_display(self) -> &'static [u8] {
        match self {
            BpCategory::Normal => b"Normal",
            BpCategory::Elevated => b"Abnormal",
            BpCategory::Stage1 => b"High",
            BpCategory::Stage2 => b"High",
            BpCategory::Crisis => b"Critical high",
        }
    }
}

pub struct BpSummary {
    pub overall: WindowAvg,
    pub distinct_days: u32,
    pub span_days: u32,
    pub has_7d: bool,
    pub recent_7d: WindowAvg,
    pub has_am: bool,
    pub am: WindowAvg,
    pub has_pm: bool,
    pub pm: WindowAvg,
    pub category: BpCategory,
}

#[inline]
fn div_round(num: u64, den: u64) -> u32 {
    if den == 0 {
        return 0;
    }
    ((num + den / 2) / den) as u32
}

struct Accum {
    count: u32,
    first_min: u32,
    last_min: u32,
    sum_sys: u64,
    sum_dia: u64,
    hr_count: u32,
    sum_hr: u64,
    min_sys: u16,
    max_sys: u16,
    min_dia: u16,
    max_dia: u16,
}

impl Accum {
    fn new() -> Self {
        Self {
            count: 0,
            first_min: 0,
            last_min: 0,
            sum_sys: 0,
            sum_dia: 0,
            hr_count: 0,
            sum_hr: 0,
            min_sys: u16::MAX,
            max_sys: 0,
            min_dia: u16::MAX,
            max_dia: 0,
        }
    }

    fn push(&mut self, rd: &Reading) {
        if self.count == 0 {
            self.first_min = rd.time_min;
        }
        self.last_min = rd.time_min;
        self.count += 1;
        self.sum_sys += rd.systolic as u64;
        self.sum_dia += rd.diastolic as u64;
        if rd.systolic < self.min_sys {
            self.min_sys = rd.systolic;
        }
        if rd.systolic > self.max_sys {
            self.max_sys = rd.systolic;
        }
        if rd.diastolic < self.min_dia {
            self.min_dia = rd.diastolic;
        }
        if rd.diastolic > self.max_dia {
            self.max_dia = rd.diastolic;
        }
        if rd.heart_rate != 0 {
            self.hr_count += 1;
            self.sum_hr += rd.heart_rate as u64;
        }
    }

    fn finish(&self) -> WindowAvg {
        if self.count == 0 {
            return WindowAvg::default();
        }
        WindowAvg {
            count: self.count,
            first_min: self.first_min,
            last_min: self.last_min,
            avg_sys: div_round(self.sum_sys, self.count as u64),
            avg_dia: div_round(self.sum_dia, self.count as u64),
            hr_count: self.hr_count,
            avg_hr: div_round(self.sum_hr, self.hr_count as u64),
            min_sys: self.min_sys,
            max_sys: self.max_sys,
            min_dia: self.min_dia,
            max_dia: self.max_dia,
        }
    }
}

/// Pure-integer ACC/AHA 2017 BP classification from overall rounded integer averages.
pub fn classify_acc_aha_2017(avg_sys: u32, avg_dia: u32) -> BpCategory {
    if avg_sys >= 180 || avg_dia >= 120 {
        BpCategory::Crisis
    } else if avg_sys >= 140 || avg_dia >= 90 {
        BpCategory::Stage2
    } else if avg_sys >= 130 || avg_dia >= 80 {
        BpCategory::Stage1
    } else if avg_sys >= 120 {
        BpCategory::Elevated
    } else {
        BpCategory::Normal
    }
}

pub fn compute_summary(rec: &Record) -> BpSummary {
    let n = rec.readings.n;
    let mut overall_acc = Accum::new();
    let mut recent_acc = Accum::new();
    let mut am_acc = Accum::new();
    let mut pm_acc = Accum::new();

    let first_day = if n > 0 { rec.readings.get(0).time_min / 1440 } else { 0 };
    let last_day = if n > 0 { rec.readings.get(n - 1).time_min / 1440 } else { 0 };
    let span_days = if n > 0 { last_day.saturating_sub(first_day) + 1 } else { 0 };
    let cutoff_7d_day = last_day.saturating_sub(6);

    let mut distinct_days = 0u32;
    let mut prev_day = u32::MAX;

    for i in 0..n {
        let rd = rec.readings.get(i);
        let day = rd.time_min / 1440;
        let tod = rd.time_min % 1440;

        if day != prev_day {
            distinct_days += 1;
            prev_day = day;
        }

        overall_acc.push(&rd);

        if span_days >= 2 && day >= cutoff_7d_day {
            recent_acc.push(&rd);
        }

        // AM: 04:00..=11:59 (minutes 240..=719), PM: 12:00..=23:59 (minutes 720..=1439)
        if tod >= 240 && tod < 720 {
            am_acc.push(&rd);
        } else if tod >= 720 {
            pm_acc.push(&rd);
        }
    }

    let overall = overall_acc.finish();
    let recent_7d = recent_acc.finish();
    let am = am_acc.finish();
    let pm = pm_acc.finish();
    let category = classify_acc_aha_2017(overall.avg_sys, overall.avg_dia);

    BpSummary {
        overall,
        distinct_days,
        span_days,
        has_7d: span_days >= 2 && recent_7d.count > 0,
        recent_7d,
        has_am: am.count > 0,
        am,
        has_pm: pm.count > 0,
        pm,
        category,
    }
}
