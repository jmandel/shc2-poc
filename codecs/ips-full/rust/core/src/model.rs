//! In-memory arena-backed model for `ips-full` (IPS 2.0.1 full sections + optional `1A` SHLink).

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
pub const MAX_STR_LEN: usize = 512;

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
pub struct Quantity {
    pub present: bool,
    pub value: Decimal,
    pub unit: StrRef,
}
impl Pod for Quantity {}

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
    pub identifier: StrRef,
}
impl Pod for Patient {}

#[derive(Clone, Copy, Default)]
pub struct Problem {
    pub code: CodeableConcept,
    /// 0=none, 1=active, 2=recurrence, 3=relapse, 4=inactive, 5=remission, 6=resolved
    pub clinical_status: u8,
    /// 0=none, 1=unconfirmed, 2=provisional, 3=differential, 4=confirmed, 5=refuted, 6=entered-in-error
    pub verification_status: u8,
    /// 0=none, 1=mild, 2=moderate, 3=severe, 4=custom CodeableConcept (severity_cc)
    pub severity: u8,
    pub severity_cc: CodeableConcept,
    pub onset: CompactDate,
}
impl Pod for Problem {}

#[derive(Clone, Copy, Default)]
pub struct Allergy {
    pub code: CodeableConcept,
    /// 0=none, 1=active, 2=resolved, 3=inactive
    pub clinical_status: u8,
    /// 0=none, 1=food, 2=medication, 3=environment, 4=biologic
    pub category: u8,
    /// 0=none, 1=low, 2=high, 3=unable-to-assess
    pub criticality: u8,
    pub has_reaction: bool,
    pub reaction: CodeableConcept,
    /// 0=none, 1=mild, 2=moderate, 3=severe
    pub severity: u8,
    pub onset: CompactDate,
}
impl Pod for Allergy {}

#[derive(Clone, Copy, Default)]
pub struct Medication {
    pub code: CodeableConcept,
    /// 0=active, 1=completed, 2=entered-in-error, 3=intended, 4=stopped, 5=on-hold, 6=unknown, 7=not-taken
    pub status: u8,
    pub dose: Quantity,
    pub has_route: bool,
    pub route: CodeableConcept,
    pub has_dose_form: bool,
    pub dose_form: CodeableConcept,
    pub has_frequency: bool,
    pub frequency: StrRef,
    pub start: CompactDate,
    pub has_note: bool,
    pub note: StrRef,
}
impl Pod for Medication {}

#[derive(Clone, Copy, Default)]
pub struct Immunization {
    pub vaccine: CodeableConcept,
    pub date: CompactDate,
    /// 0=completed, 1=entered-in-error, 2=not-done
    pub status: u8,
    pub has_lot: bool,
    pub lot_number: StrRef,
}
impl Pod for Immunization {}

#[derive(Clone, Copy, Default)]
pub struct Procedure {
    pub code: CodeableConcept,
    pub date: CompactDate,
    /// 0=completed, 1=preparation, 2=in-progress, 3=not-done, 4=on-hold, 5=stopped, 6=entered-in-error, 7=unknown
    pub status: u8,
}
impl Pod for Procedure {}

#[derive(Clone, Copy, Default)]
pub struct ResultObs {
    pub code: CodeableConcept,
    pub date: CompactDate,
    /// 0=none, 1=quantity, 2=codeableConcept, 3=string
    pub val_kind: u8,
    pub val_qty: Quantity,
    pub val_cc: CodeableConcept,
    pub val_str: StrRef,
    /// 0=none, 1=N, 2=H, 3=L, 4=HH, 5=LL, 6=A, 7=custom CodeableConcept (interpretation_cc)
    pub interpretation: u8,
    pub interpretation_cc: CodeableConcept,
    /// 0=laboratory (default), 1=imaging, 2=custom CodeableConcept (category_cc) — results only
    pub category: u8,
    pub category_cc: CodeableConcept,
}
impl Pod for ResultObs {}

#[derive(Clone, Copy, Default)]
pub struct MedicalDevice {
    pub code: CodeableConcept,
    /// 0=active, 1=completed, 2=entered-in-error, 3=intended, 4=stopped, 5=on-hold
    pub status: u8,
    pub start: CompactDate,
}
impl Pod for MedicalDevice {}

#[derive(Clone, Copy, Default)]
pub struct AdvanceDirective {
    pub code: CodeableConcept,
    /// 0=active, 1=draft, 2=proposed, 3=rejected, 4=inactive, 5=entered-in-error
    pub status: u8,
    pub date: CompactDate,
    pub has_note: bool,
    pub note: StrRef,
}
impl Pod for AdvanceDirective {}

#[derive(Clone, Copy, Default)]
pub struct Alert {
    pub code: CodeableConcept,
    /// 0=active, 1=inactive, 2=entered-in-error
    pub status: u8,
    pub start: CompactDate,
}
impl Pod for Alert {}

pub struct Model {
    pub pool: Buf,
    pub codings: Av<Coding>,
    pub givens: Av<StrRef>,

    pub has_clinical: bool,
    pub patient: Patient,
    pub author: Organization,
    pub custodian: Organization,
    pub date: CompactDate,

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
