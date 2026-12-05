//! Arena-backed `#![no_std]` data structures for the HL7 FHIR R4 IPS input model.

use crate::util::*;

pub const MAX_GIVEN: usize = 8;
pub const MAX_PROBLEMS: usize = 64;
pub const MAX_ALLERGIES: usize = 64;
pub const MAX_MEDICATIONS: usize = 64;
pub const MAX_IMMUNIZATIONS: usize = 64;
pub const MAX_PROCEDURES: usize = 64;
pub const MAX_RESULTS: usize = 128;
pub const MAX_DEVICES: usize = 32;
pub const MAX_CODINGS: usize = 8;
pub const MAX_STR_LEN: usize = 512;

#[derive(Clone, Copy, Default, PartialEq, Eq)]
pub struct Coding {
    pub has_system: bool,
    pub system: StrRef,
    pub has_code: bool,
    pub code: StrRef,
    pub has_display: bool,
    pub display: StrRef,
}
impl Pod for Coding {}

#[derive(Clone, Copy, Default, PartialEq, Eq)]
pub struct CodeableConcept {
    /// Range into `Model.codings`
    pub coding_start: u32,
    pub coding_len: u16,
    pub has_text: bool,
    pub text: StrRef,
}
impl Pod for CodeableConcept {}

#[derive(Clone, Copy, Default, PartialEq, Eq)]
pub struct Quantity {
    pub present: bool,
    pub value: Decimal,
    pub unit: StrRef,
}
impl Pod for Quantity {}

#[derive(Clone, Copy, Default, PartialEq, Eq)]
pub struct Organization {
    pub present: bool,
    pub name: StrRef,
    pub has_country: bool,
    pub country: StrRef,
}
impl Pod for Organization {}

#[derive(Clone, Copy, Default, PartialEq, Eq)]
pub struct Patient {
    pub family: StrRef,
    pub given_start: u32,
    pub given_len: u16,
    pub birth_date: CompactDate,
    /// 0=male, 1=female, 2=other, 3=unknown
    pub gender: u8,
    pub has_identifier: bool,
    pub identifier: StrRef,
}
impl Pod for Patient {}

#[derive(Clone, Copy, Default, PartialEq, Eq)]
pub struct Problem {
    pub code: CodeableConcept,
    /// 0=none, 1=active, 2=resolved, 3=inactive, 4=remission
    pub clinical_status: u8,
    /// 0=none, 1=confirmed, 2=provisional, 3=refuted
    pub verification_status: u8,
    /// 0=none, 1=mild, 2=moderate, 3=severe
    pub severity: u8,
    pub onset: CompactDate,
}
impl Pod for Problem {}

#[derive(Clone, Copy, Default, PartialEq, Eq)]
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

#[derive(Clone, Copy, Default, PartialEq, Eq)]
pub struct Medication {
    pub code: CodeableConcept,
    /// 0=none(default active), 1=active, 2=completed, 3=stopped, 4=intended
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

#[derive(Clone, Copy, Default, PartialEq, Eq)]
pub struct Immunization {
    pub vaccine: CodeableConcept,
    pub date: CompactDate,
    /// 0=none(default completed), 1=completed, 2=not-done
    pub status: u8,
    pub has_lot: bool,
    pub lot_number: StrRef,
}
impl Pod for Immunization {}

#[derive(Clone, Copy, Default, PartialEq, Eq)]
pub struct Procedure {
    pub code: CodeableConcept,
    pub date: CompactDate,
    /// 0=none(default completed), 1=completed, 2=in-progress
    pub status: u8,
}
impl Pod for Procedure {}

#[derive(Clone, Copy, Default, PartialEq, Eq)]
pub struct LabResult {
    pub code: CodeableConcept,
    pub date: CompactDate,
    /// 0=none, 1=valueQuantity, 2=valueCodeableConcept, 3=valueString
    pub val_kind: u8,
    pub val_qty: Quantity,
    pub val_cc: CodeableConcept,
    pub val_str: StrRef,
    /// 0=none, 1=N, 2=H, 3=L, 4=HH, 5=LL, 6=A
    pub interpretation: u8,
}
impl Pod for LabResult {}

#[derive(Clone, Copy, Default, PartialEq, Eq)]
pub struct MedicalDevice {
    pub code: CodeableConcept,
    /// 0=none(default active), 1=active, 2=completed
    pub status: u8,
    pub start: CompactDate,
}
impl Pod for MedicalDevice {}

pub struct Model {
    pub pool: Buf,
    pub givens: Av<StrRef>,
    pub codings: Av<Coding>,
    pub patient: Patient,
    pub author: Organization,
    pub custodian: Organization,
    pub date: CompactDate,
    pub problems: Av<Problem>,
    pub allergies: Av<Allergy>,
    pub medications: Av<Medication>,
    pub immunizations: Av<Immunization>,
    pub procedures: Av<Procedure>,
    pub results: Av<LabResult>,
    pub devices: Av<MedicalDevice>,
}

impl Model {
    pub fn new<M: Mem>(m: &mut M) -> R<Self> {
        Ok(Self {
            pool: Buf::new(m, 1024)?,
            givens: Av::with_cap(m, 4)?,
            codings: Av::with_cap(m, 64)?,
            patient: Patient::default(),
            author: Organization::default(),
            custodian: Organization::default(),
            date: CompactDate::default(),
            problems: Av::empty(),
            allergies: Av::empty(),
            medications: Av::empty(),
            immunizations: Av::empty(),
            procedures: Av::empty(),
            results: Av::empty(),
            devices: Av::empty(),
        })
    }
}
