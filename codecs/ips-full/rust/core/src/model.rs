//! In-memory arena-backed model for `ips-full` (HL7 FHIR R4 IPS 2.0.1 + optional `shlink`).

use shc2_codec_kit::{Av, Buf, CompactDate, Decimal, Pod, ShlInput, StrRef};

pub const MAX_GIVEN: usize = 8;
pub const MAX_PROBLEMS: usize = 64;
pub const MAX_ALLERGIES: usize = 64;
pub const MAX_MEDS: usize = 64;
pub const MAX_IMMS: usize = 64;
pub const MAX_PROCS: usize = 64;
pub const MAX_RESULTS: usize = 128;
pub const MAX_VITALS: usize = 64;
pub const MAX_DEVICES: usize = 32;
pub const MAX_SOCIAL: usize = 32;
pub const MAX_PREGNANCY: usize = 32;
pub const MAX_ADVANCE_DIRECTIVES: usize = 16;
pub const MAX_ALERTS: usize = 32;
pub const MAX_CODINGS_PER_CC: usize = 8;
pub const MAX_COMPONENTS: usize = 8;
pub const MAX_STR_LEN: usize = 512;
pub const MAX_NOTE_LEN: usize = 1024;
pub const MAX_REF_RANGE_TEXT_LEN: usize = 128;
pub const MAX_PROVISION_ACTIONS: usize = 8;
pub const MAX_PROVISION_PURPOSES: usize = 24;
pub const MAX_PROVISION_CODES: usize = 8;

#[derive(Clone, Copy, PartialEq, Eq)]
pub enum ObsSection {
    Result,
    VitalSign,
    SocialHistory,
    Pregnancy,
}

#[derive(Clone, Copy, PartialEq, Eq)]
pub enum SocialKind {
    TobaccoUse,
    AlcoholUse,
}

#[derive(Clone, Copy, PartialEq, Eq)]
pub enum PregnancyKind {
    Status,
    Edd,
    Outcome,
}

#[derive(Clone, Copy, Default)]
pub struct Coding {
    pub has_system: bool,
    pub system: StrRef,
    pub has_code: bool,
    pub code: StrRef,
    pub has_display: bool,
    pub display: StrRef,
}
impl Pod for Coding {}

#[derive(Clone, Copy, Default)]
pub struct CodeableConcept {
    pub coding_start: u32,
    pub coding_len: u16,
    pub has_text: bool,
    pub text: StrRef,
}
impl Pod for CodeableConcept {}

#[derive(Clone, Copy, Default)]
pub struct Period {
    pub start: CompactDate,
    pub end: CompactDate,
}
impl Pod for Period {}

impl Period {
    pub fn is_present(&self) -> bool {
        self.start.kind != 0 || self.end.kind != 0
    }
}

/// Choice of `effective[x]` or `timing[x]`:
/// 0 = omitted (emits `data-absent-reason: unknown`), 1 = `dateTime`, 2 = `Period`.
#[derive(Clone, Copy, Default)]
pub struct TimingChoice {
    pub kind: u8,
    pub dt: CompactDate,
    pub period: Period,
}
impl Pod for TimingChoice {}

#[derive(Clone, Copy, Default)]
pub struct Quantity {
    pub present: bool,
    pub value: Decimal,
    pub unit: StrRef,
    /// 0=none, 1="<", 2="<=", 3=">=", 4=">"
    pub comparator: u8,
}
impl Pod for Quantity {}

#[derive(Clone, Copy, Default)]
pub struct Dosage {
    pub present: bool,
    pub has_text: bool,
    pub text: StrRef,
    pub has_route: bool,
    pub route: CodeableConcept,
    /// 0=none, 1=false, 2=true
    pub as_needed: u8,
    pub dose_quantity: Quantity,
}
impl Pod for Dosage {}

#[derive(Clone, Copy, Default)]
pub struct ObsRefRange {
    pub present: bool,
    pub low: Quantity,
    pub high: Quantity,
    pub has_text: bool,
    pub text: StrRef,
}
impl Pod for ObsRefRange {}

#[derive(Clone, Copy, Default)]
pub struct ObsComponent {
    pub code: CodeableConcept,
    /// 1=quantity, 2=codeableConcept, 3=string
    pub val_kind: u8,
    pub val_qty: Quantity,
    pub val_cc: CodeableConcept,
    pub val_str: StrRef,
    /// 0=none, 1=N, 2=H, 3=L, 4=HH, 5=LL, 6=A, 7=custom CodeableConcept (interpretation_cc)
    pub interpretation: u8,
    pub interpretation_cc: CodeableConcept,
}
impl Pod for ObsComponent {}

#[derive(Clone, Copy, Default)]
pub struct Organization {
    pub present: bool,
    pub name: StrRef,
    pub has_country: bool,
    pub country: StrRef,
}
impl Pod for Organization {}

#[derive(Clone, Copy, Default)]
pub struct Patient {
    pub family: StrRef,
    pub given_start: u32,
    pub given_len: u8,
    pub birth_date: CompactDate,
    /// 0=male, 1=female, 2=other, 3=unknown
    pub gender: u8,
    pub has_identifier: bool,
    pub identifier_value: StrRef,
    pub has_identifier_system: bool,
    pub identifier_system: StrRef,
}
impl Pod for Patient {}

#[derive(Clone, Copy, Default)]
pub struct Problem {
    pub code: CodeableConcept,
    /// 0=none, 1=active, 2=recurrence, 3=relapse, 4=inactive, 5=remission, 6=resolved
    pub clinical_status: u8,
    /// 0=none, 1=unconfirmed, 2=provisional, 3=differential, 4=confirmed, 5=refuted
    pub verification_status: u8,
    /// 0=none, 1=mild, 2=moderate, 3=severe, 4=custom CodeableConcept (severity_cc)
    pub severity: u8,
    pub severity_cc: CodeableConcept,
    pub onset_date_time: CompactDate,
    pub abatement_date_time: CompactDate,
    pub recorded_date: CompactDate,
    pub has_note: bool,
    pub note: StrRef,
}
impl Pod for Problem {}

#[derive(Clone, Copy, Default)]
pub struct Allergy {
    pub code: CodeableConcept,
    /// 0=active (default), 1=resolved, 2=inactive
    pub clinical_status: u8,
    /// 0=none, 1=unconfirmed, 2=confirmed, 3=refuted
    pub verification_status: u8,
    /// 0=none, 1=allergy, 2=intolerance
    pub allergy_type: u8,
    /// 0=none, 1=food, 2=medication, 3=environment, 4=biologic
    pub category: u8,
    /// 0=none, 1=low, 2=high, 3=unable-to-assess
    pub criticality: u8,
    pub has_reaction: bool,
    pub manifestation: CodeableConcept,
    /// 0=none, 1=mild, 2=moderate, 3=severe (only present when has_reaction is true)
    pub reaction_severity: u8,
    pub onset_date_time: CompactDate,
    pub has_note: bool,
    pub note: StrRef,
}
impl Pod for Allergy {}

#[derive(Clone, Copy, Default)]
pub struct Medication {
    /// 0=MedicationStatement (default), 1=MedicationRequest
    pub is_request: bool,
    /// 0=order (default), 1=plan, 2=instance-order (only used when is_request == true)
    pub intent: u8,
    /// false=inline medicationCodeableConcept, true=top-level Medication resource (medicationReference)
    pub is_med_resource: bool,
    pub medication: CodeableConcept,
    /// 0=active, 1=completed, 2=intended (stmt only), 3=stopped, 4=on-hold, 5=unknown, 6=not-taken (stmt only)
    pub status: u8,
    /// Only allowed when is_med_resource == true
    pub has_form: bool,
    pub form: CodeableConcept,
    /// Statement: effectiveDateTime / effectivePeriod / unknown DAR
    pub effective: TimingChoice,
    /// Request: optional authoredOn
    pub authored_on: CompactDate,
    /// Statement: dosage; Request: dosageInstruction
    pub dosage: Dosage,
    /// Statement or Request: optional note[0].text (max 1024 B)
    pub has_note: bool,
    pub note: StrRef,
}
impl Pod for Medication {}

#[derive(Clone, Copy, Default)]
pub struct Immunization {
    pub vaccine_code: CodeableConcept,
    pub occurrence_date_time: CompactDate,
    /// 0=completed (default), 1=not-done
    pub status: u8,
    pub has_lot: bool,
    pub lot_number: StrRef,
    pub has_note: bool,
    pub note: StrRef,
}
impl Pod for Immunization {}

#[derive(Clone, Copy, Default)]
pub struct Procedure {
    pub code: CodeableConcept,
    pub performed_date_time: CompactDate,
    /// 0=completed (default), 1=preparation, 2=in-progress, 3=not-done, 4=on-hold, 5=stopped, 6=unknown
    pub status: u8,
    pub has_note: bool,
    pub note: StrRef,
}
impl Pod for Procedure {}

#[derive(Clone, Copy, Default)]
pub struct ResultObs {
    pub code: CodeableConcept,
    pub effective_date_time: CompactDate,
    /// ResultObservation only: 0=final (default), 1=preliminary, 2=amended, 3=corrected
    pub status: u8,
    /// 0=none, 1=quantity, 2=codeableConcept, 3=string, 4=dateTime
    pub val_kind: u8,
    pub val_qty: Quantity,
    pub val_cc: CodeableConcept,
    pub val_str: StrRef,
    pub val_date: CompactDate,
    /// 0=none, 1=N, 2=H, 3=L, 4=HH, 5=LL, 6=A, 7=custom CodeableConcept (interpretation_cc)
    pub interpretation: u8,
    pub interpretation_cc: CodeableConcept,
    /// 0=laboratory (default), 1=imaging — results only
    pub category: u8,
    pub ref_range: ObsRefRange,
    pub comp_start: u32,
    pub comp_len: u8,
    pub has_note: bool,
    pub note: StrRef,
}
impl Pod for ResultObs {}

#[derive(Clone, Copy, Default)]
pub struct MedicalDevice {
    pub device_type: CodeableConcept,
    /// 0=active (default), 1=completed, 2=intended, 3=stopped, 4=on-hold
    pub status: u8,
    pub timing: TimingChoice,
    pub has_note: bool,
    pub note: StrRef,
}
impl Pod for MedicalDevice {}

#[derive(Clone, Copy, Default)]
pub struct AdvanceDirective {
    pub category: CodeableConcept,
    /// 0=active (default), 1=draft, 2=proposed, 3=rejected, 4=inactive
    pub status: u8,
    pub date_time: CompactDate,
    pub has_policy_uri: bool,
    pub policy_uri: StrRef,
    pub has_policy_rule: bool,
    pub policy_rule: CodeableConcept,
    pub has_provision: bool,
    pub has_provision_type: bool,
    /// 0=permit, 1=deny (only used when has_provision && has_provision_type)
    pub provision_type: u8,
    pub provision_action_start: u32,
    pub provision_action_len: u8,
    pub provision_purpose_start: u32,
    pub provision_purpose_len: u8,
    pub provision_code_start: u32,
    pub provision_code_len: u8,
}
impl Pod for AdvanceDirective {}

#[derive(Clone, Copy, Default)]
pub struct Alert {
    pub code: CodeableConcept,
    pub period: Period,
}
impl Pod for Alert {}

pub struct Model {
    pub pool: Buf,
    pub codings: Av<Coding>,
    pub givens: Av<StrRef>,
    pub components: Av<ObsComponent>,
    pub provision_actions: Av<CodeableConcept>,
    pub provision_purposes: Av<Coding>,
    pub provision_codes: Av<CodeableConcept>,

    pub has_clinical: bool,
    pub subsetted: bool,
    pub has_bundle_identifier: bool,
    pub has_bundle_identifier_system: bool,
    pub bundle_identifier_system: StrRef,
    pub bundle_identifier_value: StrRef,
    pub timestamp: CompactDate,
    pub patient: Patient,
    pub author: Organization,
    pub custodian: Organization,
    pub date: CompactDate,

    /// Mandatory section empty reasons: 0=nilknown (default), 1=unavailable, 2=notasked, 3=closed
    pub empty_reason_allergies: u8,
    pub empty_reason_medications: u8,
    pub empty_reason_problems: u8,

    pub problems: Av<Problem>,
    pub allergies: Av<Allergy>,
    pub medications: Av<Medication>,
    pub immunizations: Av<Immunization>,
    pub procedures: Av<Procedure>,
    pub results: Av<ResultObs>,
    pub vital_signs: Av<ResultObs>,
    pub devices: Av<MedicalDevice>,
    pub social_history: Av<ResultObs>,
    pub pregnancy: Av<ResultObs>,
    pub advance_directives: Av<AdvanceDirective>,
    pub alerts: Av<Alert>,

    pub shlink: ShlInput,
}

/// Classify a `socialHistory` Observation by its LOINC `code`.
pub fn classify_social(pool: &Buf, codings: &Av<Coding>, cc: CodeableConcept) -> Option<SocialKind> {
    for i in 0..(cc.coding_len as usize) {
        let c = codings.get(cc.coding_start as usize + i);
        if c.has_system && c.has_code && pool.slice_ref(c.system) == b"http://loinc.org" {
            match pool.slice_ref(c.code) {
                b"72166-2" => return Some(SocialKind::TobaccoUse),
                b"74013-4" => return Some(SocialKind::AlcoholUse),
                _ => {}
            }
        }
    }
    None
}

/// Classify a `pregnancy` Observation by its LOINC `code`.
pub fn classify_pregnancy(
    pool: &Buf,
    codings: &Av<Coding>,
    cc: CodeableConcept,
) -> Option<PregnancyKind> {
    for i in 0..(cc.coding_len as usize) {
        let c = codings.get(cc.coding_start as usize + i);
        if c.has_system && c.has_code && pool.slice_ref(c.system) == b"http://loinc.org" {
            match pool.slice_ref(c.code) {
                b"82810-3" => return Some(PregnancyKind::Status),
                b"11778-8" | b"11779-6" | b"11780-4" => return Some(PregnancyKind::Edd),
                b"11636-8" | b"11637-6" | b"11638-4" | b"11639-2" | b"11640-0" | b"11612-9"
                | b"11613-7" | b"11614-5" | b"33065-4" => return Some(PregnancyKind::Outcome),
                _ => {}
            }
        }
    }
    None
}

/// True if a `CompactDate` serializes to at least `YYYY-MM-DD` (length >= 8, per IPS radiology `ips-1`).
pub fn date_has_day_precision(pool: &Buf, d: CompactDate) -> bool {
    match d.kind {
        3 => true,
        4 => pool.slice_ref(d.raw).len() >= 8,
        _ => false,
    }
}
