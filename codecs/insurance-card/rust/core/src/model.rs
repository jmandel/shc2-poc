//! Domain model, enums, bounds, and pure-integer calendar / decimal / validation helpers for `insurance-card`.

use shc2_codec_kit::{
    at, civil_from_days, days_from_civil, days_in_month, is_valid_utf8, malformed, put, Decimal,
    ShlInput, StrRef, R,
};

pub const DAYS_1900: i64 = days_from_civil(1900, 1, 1);
pub const MAX_DATE_DAYS: u32 = (days_from_civil(2155, 12, 31) - DAYS_1900) as u32; // 93501

pub const DEFAULT_MEMBER_ID_SYSTEM: &str = "https://lab.smarthealth.cards/sid/member-id";

pub const MAX_GIVEN: usize = 4;
pub const MAX_COST_SHARING: usize = 16;
pub const MAX_CC_CODINGS: usize = 4;

pub const MAX_NAME_LEN: usize = 64;
pub const MAX_ID_LEN: usize = 48;
pub const MAX_SUBSCRIBER_NAME_LEN: usize = 80;
pub const MAX_PAYER_NAME_LEN: usize = 80;
pub const MAX_PAYER_ID_LEN: usize = 32;
pub const MAX_PLAN_NAME_LEN: usize = 96;
pub const MAX_GROUP_NUM_LEN: usize = 48;
pub const MAX_GROUP_NAME_LEN: usize = 80;
pub const MAX_RX_SHORT_LEN: usize = 32;
pub const MAX_PBM_NAME_LEN: usize = 64;
pub const MAX_PHONE_LEN: usize = 32;
pub const MAX_ADDRESS_LEN: usize = 160;
pub const MAX_WEBSITE_LEN: usize = 160;
pub const MAX_COST_NOTE_LEN: usize = 96;
pub const MAX_PCP_NAME_LEN: usize = 80;
pub const MAX_CARD_NOTE_LEN: usize = 200;
pub const MAX_CODING_SYSTEM_LEN: usize = 160;
pub const MAX_CODING_CODE_LEN: usize = 64;
pub const MAX_CODING_DISPLAY_LEN: usize = 128;
pub const MAX_CC_TEXT_LEN: usize = 128;
pub const MAX_IDENT_SYSTEM_LEN: usize = 160;
pub const MAX_IDENT_VALUE_LEN: usize = 128;
pub const MAX_INSTANT_LEN: usize = 48;

pub const MAX_RX_BIN: u32 = 999_999;
pub const MAX_COPAY_CENTS: u32 = 10_000_000; // $100,000.00
pub const MAX_AMOUNT_CENTS: u32 = 100_000_000; // $1,000,000.00
pub const MAX_COINSURANCE_PCT: u32 = 100;

pub const PLAN_TYPE_COUNT: u8 = 10;
pub const PLAN_TYPE_CUSTOM: u8 = 15;
pub const BENEFIT_COUNT: u8 = 14;
pub const BENEFIT_CUSTOM: u8 = 15;
pub const COST_KIND_COUNT: u8 = 6;

pub const GENDER_NONE: u8 = 0;
pub const GENDER_MALE: u8 = 1;
pub const GENDER_FEMALE: u8 = 2;
pub const GENDER_OTHER: u8 = 3;
pub const GENDER_UNKNOWN: u8 = 4;

pub const REL_SELF: u8 = 0;
pub const REL_SPOUSE: u8 = 1;
pub const REL_CHILD: u8 = 2;
pub const REL_PARENT: u8 = 3;
pub const REL_COMMON: u8 = 4;
pub const REL_INJURED: u8 = 5;
pub const REL_OTHER: u8 = 6;
pub const REL_BUILTIN_COUNT: u8 = 7;

pub const STATUS_ACTIVE: u8 = 0;
pub const STATUS_CANCELLED: u8 = 1;
pub const STATUS_DRAFT: u8 = 2;

pub const NET_IN: u8 = 0;
pub const NET_OUT: u8 = 1;
pub const NET_OTHER: u8 = 2;

pub const KIND_COPAY: u8 = 0;
pub const KIND_COINSURANCE: u8 = 1;
pub const KIND_AMOUNT: u8 = 2;
pub const KIND_NO_CHARGE: u8 = 3;
pub const KIND_DED_THEN_COINS: u8 = 4;
pub const KIND_TEXT: u8 = 5;

#[derive(Clone, Copy, Default)]
pub struct CustomCoding {
    pub system: StrRef,
    pub code: StrRef,
    pub display: StrRef,
}

impl CustomCoding {
    #[inline]
    pub fn is_empty(&self) -> bool {
        self.system.is_empty() && self.code.is_empty() && self.display.is_empty()
    }
}

#[derive(Clone, Copy, Default)]
pub struct CustomCC {
    pub ncoding: u8, // 0..=4
    pub codings: [CustomCoding; MAX_CC_CODINGS],
    pub text: StrRef,
}

impl CustomCC {
    #[inline]
    pub fn is_empty(&self) -> bool {
        self.ncoding == 0 && self.text.is_empty()
    }
}

#[inline(always)]
pub fn at_coding(arr: &[CustomCoding], i: usize) -> CustomCoding {
    match arr.get(i) {
        Some(v) => *v,
        None => CustomCoding::default(),
    }
}

fn cmp_opt_str(buf: &shc2_codec_kit::Buf, a: StrRef, b: StrRef) -> core::cmp::Ordering {
    match (a.is_empty(), b.is_empty()) {
        (true, true) => core::cmp::Ordering::Equal,
        (true, false) => core::cmp::Ordering::Less,
        (false, true) => core::cmp::Ordering::Greater,
        (false, false) => buf.slice_ref(a).cmp(buf.slice_ref(b)),
    }
}

pub fn cmp_cc(buf: &shc2_codec_kit::Buf, a: &CustomCC, b: &CustomCC) -> core::cmp::Ordering {
    let min_n = if a.ncoding < b.ncoding { a.ncoding } else { b.ncoding } as usize;
    let mut i = 0usize;
    while i < min_n {
        let ca = at_coding(&a.codings, i);
        let cb = at_coding(&b.codings, i);
        let o = cmp_opt_str(buf, ca.system, cb.system)
            .then_with(|| cmp_opt_str(buf, ca.code, cb.code))
            .then_with(|| cmp_opt_str(buf, ca.display, cb.display));
        if o != core::cmp::Ordering::Equal {
            return o;
        }
        i += 1;
    }
    a.ncoding
        .cmp(&b.ncoding)
        .then_with(|| cmp_opt_str(buf, a.text, b.text))
}

#[derive(Clone, Copy, Default)]
pub struct Member {
    pub family: StrRef,
    pub ngiven: u8,
    pub given: [StrRef; MAX_GIVEN],
    pub birth_days: u32,
    pub gender: u8, // 0=none, 1=male, 2=female, 3=other, 4=unknown
    pub member_id: StrRef,
    pub subscriber_id: StrRef,
    pub relationship: u8, // 0..=6 required FHIR subscriber-relationship
    pub subscriber_name: StrRef,
}

#[derive(Clone, Copy, Default)]
pub struct Pharmacy {
    pub present: bool,
    pub rx_bin: u32, // 0..=999_999 (exact 6 digits)
    pub rx_pcn: StrRef,
    pub rx_group: StrRef,
    pub rx_id: StrRef,
    pub pbm_name: StrRef,
}

#[derive(Clone, Copy, Default)]
pub struct Contacts {
    pub member_services_phone: StrRef,
    pub provider_services_phone: StrRef,
    pub pharmacy_help_phone: StrRef,
    pub behavioral_health_phone: StrRef,
    pub nurse_line_phone: StrRef,
    pub claims_address: StrRef,
    pub payer_website: StrRef,
}

impl Contacts {
    pub fn mask(&self) -> u8 {
        let mut m = 0u8;
        if !self.member_services_phone.is_empty() {
            m |= 1 << 0;
        }
        if !self.provider_services_phone.is_empty() {
            m |= 1 << 1;
        }
        if !self.pharmacy_help_phone.is_empty() {
            m |= 1 << 2;
        }
        if !self.behavioral_health_phone.is_empty() {
            m |= 1 << 3;
        }
        if !self.nurse_line_phone.is_empty() {
            m |= 1 << 4;
        }
        if !self.claims_address.is_empty() {
            m |= 1 << 5;
        }
        if !self.payer_website.is_empty() {
            m |= 1 << 6;
        }
        m
    }

    pub fn is_empty(&self) -> bool {
        self.mask() == 0
    }
}

#[derive(Clone, Copy, Default)]
pub struct CostSharingEntry {
    pub benefit: u8, // 0..=13 built-in, 15=custom CodeableConcept
    pub benefit_cc: CustomCC,
    pub network: u8, // 0=in-network, 1=out-of-network, 2=other
    pub kind: u8,    // 0..=4
    /// For KIND_COPAY / KIND_AMOUNT: exact integer USD cents (0..=10_000_000 / 0..=100_000_000).
    /// For KIND_COINSURANCE / KIND_DED_THEN_COINS: integer percentage (0..=100).
    /// For KIND_NO_CHARGE: 0.
    pub value: u32,
    pub note: StrRef,
}

pub fn is_plan_limit_benefit(benefit: u8) -> bool {
    (10..=13).contains(&benefit)
}

pub fn cmp_cost_entry(
    buf: &shc2_codec_kit::Buf,
    a: &CostSharingEntry,
    b: &CostSharingEntry,
) -> core::cmp::Ordering {
    a.benefit
        .cmp(&b.benefit)
        .then_with(|| {
            if a.benefit == BENEFIT_CUSTOM {
                cmp_cc(buf, &a.benefit_cc, &b.benefit_cc)
            } else {
                core::cmp::Ordering::Equal
            }
        })
        .then_with(|| a.network.cmp(&b.network))
}

pub fn same_cost_benefit(
    buf: &shc2_codec_kit::Buf,
    a: &CostSharingEntry,
    b: &CostSharingEntry,
) -> bool {
    if a.benefit != b.benefit {
        return false;
    }
    if a.benefit == BENEFIT_CUSTOM {
        cmp_cc(buf, &a.benefit_cc, &b.benefit_cc) == core::cmp::Ordering::Equal
    } else {
        true
    }
}

#[derive(Clone, Copy)]
pub struct InsuranceCard {
    pub has_bundle_identifier: bool,
    pub bundle_ident_system: StrRef,
    pub bundle_ident_value: StrRef,
    pub has_bundle_timestamp: bool,
    pub bundle_timestamp: StrRef,
    pub has_custom_last_updated: bool,
    pub last_updated: StrRef,
    pub has_member_id_system: bool,
    pub member_id_system: StrRef,
    pub member: Member,
    pub payer_name: StrRef,
    pub payer_id: StrRef,
    pub plan_name: StrRef,
    pub plan_type: u8, // 0..=9 built-in, 15=custom CodeableConcept
    pub plan_type_cc: CustomCC,
    pub group_number: StrRef,
    pub group_name: StrRef,
    pub effective_start_days: u32,
    pub has_effective_end: bool,
    pub effective_end_days: u32,
    pub status: u8, // 0=active, 1=cancelled, 2=draft
    pub pharmacy: Pharmacy,
    pub contacts: Contacts,
    pub ncost: u8, // 0..=16
    pub cost_sharing: [CostSharingEntry; MAX_COST_SHARING],
    pub pcp_name: StrRef,
    pub pcp_phone: StrRef,
    pub card_note: StrRef,
    pub shlink: ShlInput,
}

impl InsuranceCard {
    pub fn empty() -> Self {
        Self {
            has_bundle_identifier: false,
            bundle_ident_system: StrRef::EMPTY,
            bundle_ident_value: StrRef::EMPTY,
            has_bundle_timestamp: false,
            bundle_timestamp: StrRef::EMPTY,
            has_custom_last_updated: false,
            last_updated: StrRef::EMPTY,
            has_member_id_system: false,
            member_id_system: StrRef::EMPTY,
            member: Member::default(),
            payer_name: StrRef::EMPTY,
            payer_id: StrRef::EMPTY,
            plan_name: StrRef::EMPTY,
            plan_type: 0,
            plan_type_cc: CustomCC::default(),
            group_number: StrRef::EMPTY,
            group_name: StrRef::EMPTY,
            effective_start_days: 0,
            has_effective_end: false,
            effective_end_days: 0,
            status: STATUS_ACTIVE,
            pharmacy: Pharmacy::default(),
            contacts: Contacts::default(),
            ncost: 0,
            cost_sharing: [CostSharingEntry::default(); MAX_COST_SHARING],
            pcp_name: StrRef::EMPTY,
            pcp_phone: StrRef::EMPTY,
            card_note: StrRef::EMPTY,
            shlink: ShlInput::default(),
        }
    }

    pub fn has_subscriber_resource(&self) -> bool {
        !self.member.subscriber_name.is_empty()
    }

    pub fn has_pcp_resource(&self) -> bool {
        !self.pcp_name.is_empty() || !self.pcp_phone.is_empty()
    }

    pub fn emits_insurance_plan(&self) -> bool {
        self.ncost > 0
    }
}

#[inline(always)]
pub fn at_cost(arr: &[CostSharingEntry], i: usize) -> CostSharingEntry {
    match arr.get(i) {
        Some(v) => *v,
        None => CostSharingEntry::default(),
    }
}

/// Validates non-empty UTF-8 text with length `1..=max_len` and no ASCII control bytes (`< 0x20` or `0x7F`).
pub fn validate_text(s: &[u8], max_len: usize) -> R<()> {
    if s.is_empty() || s.len() > max_len {
        return Err(malformed("text string empty or exceeds max length"));
    }
    if !is_valid_utf8(s) {
        return Err(malformed("invalid UTF-8 text"));
    }
    for &b in s {
        if b < 0x20 || b == 0x7f {
            return Err(malformed("control character not allowed in text"));
        }
    }
    Ok(())
}

/// Parses exact `YYYY-MM-DD` date in `1900-01-01..=2155-12-31` into days since `1900-01-01`.
pub fn parse_iso_date(s: &[u8]) -> R<u32> {
    if s.len() != 10 || at(s, 4) != b'-' || at(s, 7) != b'-' {
        return Err(malformed("expected YYYY-MM-DD date"));
    }
    let y = parse_fixed_digits(s.get(0..4).unwrap_or(&[]))?;
    let m = parse_fixed_digits(s.get(5..7).unwrap_or(&[]))?;
    let d = parse_fixed_digits(s.get(8..10).unwrap_or(&[]))?;
    if !(1900..=2155).contains(&y) || !(1..=12).contains(&m) || d < 1 || d > days_in_month(y, m) {
        return Err(malformed("invalid calendar date"));
    }
    Ok((days_from_civil(y as i32, m, d) - DAYS_1900) as u32)
}

/// Formats days since `1900-01-01` (`0..=MAX_DATE_DAYS`) into `YYYY-MM-DD`.
pub fn format_iso_date(days: u32, out: &mut [u8; 10]) -> R<()> {
    if days > MAX_DATE_DAYS {
        return Err(malformed("date out of range"));
    }
    let (y, m, d) = civil_from_days(DAYS_1900 + days as i64);
    let y = y as u32;
    put(out, 0, b'0' + ((y / 1000) % 10) as u8);
    put(out, 1, b'0' + ((y / 100) % 10) as u8);
    put(out, 2, b'0' + ((y / 10) % 10) as u8);
    put(out, 3, b'0' + (y % 10) as u8);
    put(out, 4, b'-');
    put(out, 5, b'0' + ((m / 10) % 10) as u8);
    put(out, 6, b'0' + (m % 10) as u8);
    put(out, 7, b'-');
    put(out, 8, b'0' + ((d / 10) % 10) as u8);
    put(out, 9, b'0' + (d % 10) as u8);
    Ok(())
}

/// Formats default `meta.lastUpdated` (`<effectiveStart>T00:00:00Z`) into 20 bytes.
pub fn format_default_last_updated(days: u32, out: &mut [u8; 20]) -> R<()> {
    let mut d = [0u8; 10];
    format_iso_date(days, &mut d)?;
    for i in 0..10 {
        put(out, i, at(&d, i));
    }
    let suffix = b"T00:00:00Z";
    for i in 0..10 {
        put(out, 10 + i, at(suffix, i));
    }
    Ok(())
}

/// Validates a FHIR R4 `instant`: `YYYY-MM-DDTHH:MM:SS(.frac)?(Z|[+-]HH:MM)`.
pub fn is_valid_fhir_instant(s: &[u8]) -> bool {
    if s.len() < 20 || s.len() > MAX_INSTANT_LEN {
        return false;
    }
    if at(s, 4) != b'-'
        || at(s, 7) != b'-'
        || at(s, 10) != b'T'
        || at(s, 13) != b':'
        || at(s, 16) != b':'
    {
        return false;
    }
    let Ok(y) = parse_fixed_digits(s.get(0..4).unwrap_or(&[])) else {
        return false;
    };
    let Ok(mo) = parse_fixed_digits(s.get(5..7).unwrap_or(&[])) else {
        return false;
    };
    let Ok(d) = parse_fixed_digits(s.get(8..10).unwrap_or(&[])) else {
        return false;
    };
    if y < 1900 || y > 2155 || !(1..=12).contains(&mo) || d < 1 || d > days_in_month(y, mo) {
        return false;
    }
    let Ok(hh) = parse_fixed_digits(s.get(11..13).unwrap_or(&[])) else {
        return false;
    };
    let Ok(mm) = parse_fixed_digits(s.get(14..16).unwrap_or(&[])) else {
        return false;
    };
    let Ok(ss) = parse_fixed_digits(s.get(17..19).unwrap_or(&[])) else {
        return false;
    };
    if hh > 23 || mm > 59 || ss > 59 {
        return false;
    }
    let mut pos = 19usize;
    if pos < s.len() && at(s, pos) == b'.' {
        pos += 1;
        let frac_start = pos;
        while pos < s.len() && at(s, pos).is_ascii_digit() {
            pos += 1;
        }
        if pos == frac_start || pos - frac_start > 9 {
            return false;
        }
    }
    if pos >= s.len() {
        return false;
    }
    match at(s, pos) {
        b'Z' => pos + 1 == s.len(),
        b'+' | b'-' => {
            if pos + 6 != s.len() || at(s, pos + 3) != b':' {
                return false;
            }
            let Ok(th) = parse_fixed_digits(s.get(pos + 1..pos + 3).unwrap_or(&[])) else {
                return false;
            };
            let Ok(tm) = parse_fixed_digits(s.get(pos + 4..pos + 6).unwrap_or(&[])) else {
                return false;
            };
            if tm > 59 {
                return false;
            }
            if at(s, pos) == b'-' {
                if th == 0 && tm == 0 {
                    return false; // reject -00:00
                }
                th < 12 || (th == 12 && tm == 0)
            } else {
                th < 14 || (th == 14 && tm == 0)
            }
        }
        _ => false,
    }
}

pub fn parse_fixed_digits(s: &[u8]) -> R<u32> {
    if s.is_empty() {
        return Err(malformed("expected digits"));
    }
    let mut v = 0u32;
    for &c in s {
        if !c.is_ascii_digit() {
            return Err(malformed("expected ASCII digits"));
        }
        v = v
            .checked_mul(10)
            .and_then(|x| x.checked_add((c - b'0') as u32))
            .ok_or(malformed("integer overflow"))?;
    }
    Ok(v)
}

/// Converts a zero-float [`Decimal`] USD amount (at most 2 fractional digits, non-negative)
/// into exact integer cents bounded by `max_cents`.
pub fn parse_usd_cents(dec: Decimal, max_cents: u32) -> R<u32> {
    if dec.neg {
        return Err(malformed("negative USD amount not allowed"));
    }
    let scaled: u128 = if dec.scale == 0 {
        (dec.mantissa as u128)
            .checked_mul(100)
            .ok_or(malformed("USD amount overflow"))?
    } else if dec.scale == 1 {
        (dec.mantissa as u128)
            .checked_mul(10)
            .ok_or(malformed("USD amount overflow"))?
    } else if dec.scale == 2 {
        dec.mantissa as u128
    } else {
        // Check if trailing fractional digits beyond 2 decimal places are zero
        let mut m = dec.mantissa as u128;
        let mut s = dec.scale;
        while s > 2 {
            if m % 10 != 0 {
                return Err(malformed("USD amount has more than 2 decimal places"));
            }
            m /= 10;
            s -= 1;
        }
        m
    };
    if scaled > max_cents as u128 {
        return Err(malformed("USD amount out of range"));
    }
    Ok(scaled as u32)
}

pub fn parse_rx_bin(s: &[u8]) -> R<u32> {
    if s.len() != 6 {
        return Err(malformed("rxbin must be exactly 6 ASCII digits"));
    }
    parse_fixed_digits(s)
}

pub fn format_rx_bin(bin: u32, out: &mut [u8; 6]) -> R<()> {
    if bin > MAX_RX_BIN {
        return Err(malformed("rxBin out of range"));
    }
    put(out, 0, b'0' + ((bin / 100_000) % 10) as u8);
    put(out, 1, b'0' + ((bin / 10_000) % 10) as u8);
    put(out, 2, b'0' + ((bin / 1_000) % 10) as u8);
    put(out, 3, b'0' + ((bin / 100) % 10) as u8);
    put(out, 4, b'0' + ((bin / 10) % 10) as u8);
    put(out, 5, b'0' + (bin % 10) as u8);
    Ok(())
}

pub fn parse_gender(s: &[u8]) -> R<u8> {
    match s {
        b"male" => Ok(GENDER_MALE),
        b"female" => Ok(GENDER_FEMALE),
        b"other" => Ok(GENDER_OTHER),
        b"unknown" => Ok(GENDER_UNKNOWN),
        _ => Err(malformed("invalid Patient.gender")),
    }
}

pub fn gender_str(code: u8) -> &'static [u8] {
    match code {
        GENDER_MALE => b"male",
        GENDER_FEMALE => b"female",
        GENDER_OTHER => b"other",
        _ => b"unknown",
    }
}

pub fn parse_relationship(s: &[u8]) -> R<u8> {
    match s {
        b"self" => Ok(REL_SELF),
        b"spouse" => Ok(REL_SPOUSE),
        b"child" => Ok(REL_CHILD),
        b"parent" => Ok(REL_PARENT),
        b"common" => Ok(REL_COMMON),
        b"injured" => Ok(REL_INJURED),
        b"other" => Ok(REL_OTHER),
        _ => Err(malformed("invalid Coverage.relationship")),
    }
}

pub fn relationship_code_display(code: u8) -> (&'static [u8], &'static [u8]) {
    match code {
        REL_SELF => (b"self", b"Self"),
        REL_SPOUSE => (b"spouse", b"Spouse"),
        REL_CHILD => (b"child", b"Child"),
        REL_PARENT => (b"parent", b"Parent"),
        REL_COMMON => (b"common", b"Common Law Spouse"),
        REL_INJURED => (b"injured", b"Injured Party"),
        _ => (b"other", b"Other"),
    }
}

pub fn parse_status(s: &[u8]) -> R<u8> {
    match s {
        b"active" => Ok(STATUS_ACTIVE),
        b"cancelled" => Ok(STATUS_CANCELLED),
        b"draft" => Ok(STATUS_DRAFT),
        _ => Err(malformed("invalid Coverage.status (must be active, cancelled, or draft)")),
    }
}

pub fn status_str(code: u8) -> &'static [u8] {
    match code {
        STATUS_ACTIVE => b"active",
        STATUS_CANCELLED => b"cancelled",
        _ => b"draft",
    }
}

/// Maps `Coverage.status` (`active | cancelled | draft`) to FHIR R4 `InsurancePlan.status`.
pub fn insurance_plan_status_str(code: u8) -> &'static [u8] {
    match code {
        STATUS_ACTIVE => b"active",
        STATUS_DRAFT => b"draft",
        _ => b"retired",
    }
}

pub fn parse_plan_type(s: &[u8]) -> R<u8> {
    match s {
        b"ppo" => Ok(0),
        b"hmo" => Ok(1),
        b"epo" => Ok(2),
        b"pos" => Ok(3),
        b"hdhp" => Ok(4),
        b"medicare-advantage" => Ok(5),
        b"medicaid" => Ok(6),
        b"tricare" => Ok(7),
        b"dental" => Ok(8),
        b"vision" => Ok(9),
        _ => Err(malformed("invalid planType")),
    }
}

/// Returns `(slug, display, v3_act_code, v3_act_display)`.
pub fn plan_type_meta(code: u8) -> (&'static [u8], &'static [u8], &'static [u8], &'static [u8]) {
    match code {
        0 => (b"ppo", b"PPO", b"PPO", b"preferred provider organization policy"),
        1 => (b"hmo", b"HMO", b"HMO", b"health maintenance organization policy"),
        2 => (b"epo", b"EPO", b"EHCPOL", b"extended healthcare"),
        3 => (b"pos", b"POS", b"POS", b"point of service policy"),
        4 => (b"hdhp", b"HDHP", b"HIP", b"health insurance plan policy"),
        5 => (b"medicare-advantage", b"Medicare Advantage", b"MCPOL", b"managed care policy"),
        6 => (b"medicaid", b"Medicaid", b"SUBSIDIZ", b"subsidized health program"),
        7 => (b"tricare", b"TRICARE", b"MILITARY", b"military health program"),
        8 => (b"dental", b"Dental", b"DENTAL", b"dental care policy"),
        _ => (b"vision", b"Vision", b"VISPOL", b"vision care policy"),
    }
}

pub fn parse_benefit(s: &[u8]) -> R<u8> {
    match s {
        b"pcp" => Ok(0),
        b"specialist" => Ok(1),
        b"urgent-care" => Ok(2),
        b"er" => Ok(3),
        b"inpatient" => Ok(4),
        b"generic-rx" => Ok(5),
        b"preferred-rx" => Ok(6),
        b"specialty-rx" => Ok(7),
        b"preventive" => Ok(8),
        b"mental-health" => Ok(9),
        b"deductible-ind" => Ok(10),
        b"deductible-fam" => Ok(11),
        b"oop-max-ind" => Ok(12),
        b"oop-max-fam" => Ok(13),
        _ => Err(malformed("invalid benefit type")),
    }
}

/// Returns `(slug, display)`.
pub fn benefit_meta(code: u8) -> (&'static [u8], &'static [u8]) {
    match code {
        0 => (b"pcp", b"Primary Care Visit"),
        1 => (b"specialist", b"Specialist Visit"),
        2 => (b"urgent-care", b"Urgent Care"),
        3 => (b"er", b"Emergency Room"),
        4 => (b"inpatient", b"Inpatient Hospital"),
        5 => (b"generic-rx", b"Generic Rx"),
        6 => (b"preferred-rx", b"Preferred Brand Rx"),
        7 => (b"specialty-rx", b"Specialty Rx"),
        8 => (b"preventive", b"Preventive Care"),
        9 => (b"mental-health", b"Mental Health"),
        10 => (b"deductible-ind", b"Individual Deductible"),
        11 => (b"deductible-fam", b"Family Deductible"),
        12 => (b"oop-max-ind", b"Individual Out-of-Pocket Maximum"),
        _ => (b"oop-max-fam", b"Family Out-of-Pocket Maximum"),
    }
}

pub fn parse_network(s: &[u8]) -> R<u8> {
    match s {
        b"in-network" => Ok(NET_IN),
        b"out-of-network" => Ok(NET_OUT),
        b"other" => Ok(NET_OTHER),
        _ => Err(malformed("invalid network applicability")),
    }
}

pub fn network_code_display(code: u8) -> (&'static [u8], &'static [u8]) {
    match code {
        NET_IN => (b"in-network", b"In Network"),
        NET_OUT => (b"out-of-network", b"Out of Network"),
        _ => (b"other", b"Other"),
    }
}

pub fn parse_cost_kind(s: &[u8]) -> R<u8> {
    match s {
        b"copay" => Ok(KIND_COPAY),
        b"coinsurance" => Ok(KIND_COINSURANCE),
        b"amount" => Ok(KIND_AMOUNT),
        b"no-charge" => Ok(KIND_NO_CHARGE),
        b"deductible-then-coinsurance" => Ok(KIND_DED_THEN_COINS),
        b"text" => Ok(KIND_TEXT),
        _ => Err(malformed("invalid cost kind")),
    }
}

pub fn cost_kind_code_display(code: u8) -> (&'static [u8], &'static [u8]) {
    match code {
        KIND_COPAY => (b"copay", b"Copay"),
        KIND_COINSURANCE => (b"coinsurance", b"Coinsurance"),
        KIND_AMOUNT => (b"amount", b"Amount"),
        KIND_NO_CHARGE => (b"no-charge", b"No Charge"),
        KIND_DED_THEN_COINS => (b"deductible-then-coinsurance", b"Deductible then Coinsurance"),
        _ => (b"text", b"Text"),
    }
}

pub fn validate_cost_entry(benefit: u8, kind: u8, value: u32) -> R<()> {
    if is_plan_limit_benefit(benefit) && !matches!(kind, KIND_AMOUNT | KIND_NO_CHARGE) {
        return Err(malformed("plan limit benefits (deductible/oop-max) must use amount or no-charge"));
    }
    match kind {
        KIND_COPAY => {
            if value > MAX_COPAY_CENTS {
                return Err(malformed("copay value out of range"));
            }
            Ok(())
        }
        KIND_COINSURANCE | KIND_DED_THEN_COINS => {
            if value > MAX_COINSURANCE_PCT {
                return Err(malformed("coinsurance percentage must be 0..=100"));
            }
            Ok(())
        }
        KIND_AMOUNT => {
            if value > MAX_AMOUNT_CENTS {
                return Err(malformed("amount value out of range"));
            }
            Ok(())
        }
        KIND_NO_CHARGE => {
            if value != 0 {
                return Err(malformed("no-charge value must be 0"));
            }
            Ok(())
        }
        KIND_TEXT => {
            if value != 0 {
                return Err(malformed("text cost kind value must be 0"));
            }
            Ok(())
        }
        _ => Err(malformed("invalid cost kind")),
    }
}
