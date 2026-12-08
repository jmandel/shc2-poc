//! `oncology-mcode` v3 Core: Clean 3-Hook Pocket Card over `shc2-fhir-engine`.
//!
//! Strictly `#![no_std]` + `alloc` and `#![forbid(unsafe_code)]`:
//! - **Hook 1 (`OncologyInvariantHook`)**: Dual-mode closed-profile validator + mCODE 4.0.0
//!   invariant stripper & canonical hydrator (with 100% open-world zero-coercion lossless fallback!).
//! - **Hook 2 (`OncologyTermHook`)**: ~2.0 KiB Br11 mCODE 4.0.0 `TPK2` Domain Pack (137 concepts
//!   across SNOMED CT, LOINC, HGNC, ICD-10-CM, THO condition-clinical) + mCODE extension URIs ahead
//!   of Tier-1 HL7 Core + THO 7.5.0.

#![no_std]
#![forbid(unsafe_code)]

extern crate alloc;

pub mod hook;
pub mod tables;

use core::cell::OnceCell;

use shc2_codec_kit::mem::{alloc, fail, Mem, Out, St};
use shc2_fhir_engine::entropy::brotli_wrap::decompress_asset_br;
use shc2_fhir_engine::{
    decode_card_envelope, encode_card_envelope, EngineConfig, Result, TerminologyPackHook,
    Tier1Assets, Tpk2Pack,
};

use crate::hook::OncologyInvariantHook;

/// Embedded Tier-3 mCODE 4.0.0 Oncology `TPK2` v2 Domain Pack (~2.0 KiB Br11).
pub static EMBEDDED_MCODE_DOMAIN_TPK_BR: &[u8] = include_bytes!("../assets/oncology-mcode.tpk.br");

/// Domain-local exact URIs stacked ahead of Tier-1's universal roots (1-byte IDs!).
const MCODE_DOMAIN_URIS: &[&str] = &[
    "https://lab.smarthealth.cards/StructureDefinition/shc2-oncology-mcode-bundle",
    "http://hl7.org/fhir/us/mcode/StructureDefinition/mcode-laterality-qualifier",
    "http://hl7.org/fhir/us/mcode/StructureDefinition/mcode-histology-morphology-behavior",
    "http://hl7.org/fhir/us/mcode/StructureDefinition/mcode-cancer-disease-status-evidence-type",
    "http://hl7.org/fhir/us/mcode/StructureDefinition/mcode-procedure-intent",
    "http://hl7.org/fhir/us/mcode/StructureDefinition/mcode-radiotherapy-sessions",
    "http://hl7.org/fhir/us/mcode/StructureDefinition/mcode-radiotherapy-dose-delivered-to-volume",
    "http://hl7.org/fhir/us/mcode/StructureDefinition/mcode-radiotherapy-modality-and-technique",
    "http://hl7.org/fhir/us/mcode/StructureDefinition/mcode-radiotherapy-modality",
    "http://hl7.org/fhir/us/mcode/StructureDefinition/mcode-radiotherapy-technique",
    "http://hl7.org/fhir/StructureDefinition/condition-related",
    "http://www.genenames.org",
    "http://hl7.org/fhir/sid/icd-10-cm",
    "http://hl7.org/fhir/sid/icd-o-3",
    "http://www.ncbi.nlm.nih.gov/gtr",
    "http://ncicb.nci.nih.gov/xml/owl/EVS/Thesaurus.owl",
    "https://lab.smarthealth.cards/CodeSystem/codec-provenance",
];

static ONC_HOOK: OncologyInvariantHook = OncologyInvariantHook;

/// Lazily decompressed Tier-1 + Tier-3 mCODE assets (decompressed at most ONCE per instance).
pub struct OncologyAssets {
    pub tier1: Tier1Assets,
    domain_pack: OnceCell<Tpk2Pack>,
}

impl Default for OncologyAssets {
    fn default() -> Self {
        Self::new()
    }
}

impl OncologyAssets {
    pub const fn new() -> Self {
        Self {
            tier1: Tier1Assets::new(),
            domain_pack: OnceCell::new(),
        }
    }

    pub fn domain_pack(&self) -> Result<&Tpk2Pack> {
        if let Some(p) = self.domain_pack.get() {
            return Ok(p);
        }
        let raw = decompress_asset_br(EMBEDDED_MCODE_DOMAIN_TPK_BR)?;
        let pack = Tpk2Pack::from_bytes(raw)?;
        let _ = self.domain_pack.set(pack);
        Ok(self.domain_pack.get().unwrap())
    }
}

struct OncologyTermHook<'a> {
    packs: [&'a Tpk2Pack; 1],
}

impl<'a> TerminologyPackHook for OncologyTermHook<'a> {
    fn extra_packs(&self) -> &[&Tpk2Pack] {
        &self.packs
    }

    fn extra_exact_uris(&self) -> &[&str] {
        MCODE_DOMAIN_URIS
    }
}

fn make_config<'a>(term_hook: &'a OncologyTermHook<'a>) -> EngineConfig<'a> {
    EngineConfig {
        invariant_hook: Some(&ONC_HOOK),
        term_hook: Some(term_hook),
        predictor_hooks: &[],
        min_template_group_size: 4,
        nested_col_min_len: 8,
        enable_lzma1: true,
        enable_act6f: true,
        custom_dict: None,
    }
}

pub fn decode<M: Mem>(m: &mut M, assets: &OncologyAssets, inp: &[u8]) -> Out {
    let pack = match assets.domain_pack() {
        Ok(p) => p,
        Err(e) => return fail(m, e.to_kit_error()),
    };
    let term_hook = OncologyTermHook { packs: [pack] };
    let cfg = make_config(&term_hook);
    match decode_card_envelope(m, &assets.tier1, &cfg, inp) {
        Ok(vec) => copy_to_arena(m, &vec),
        Err(e) => fail(m, e.to_kit_error()),
    }
}

pub fn encode<M: Mem>(m: &mut M, assets: &OncologyAssets, inp: &[u8]) -> Out {
    let pack = match assets.domain_pack() {
        Ok(p) => p,
        Err(e) => return fail(m, e.to_kit_error()),
    };
    let term_hook = OncologyTermHook { packs: [pack] };
    let cfg = make_config(&term_hook);
    match encode_card_envelope(m, &assets.tier1, &cfg, inp) {
        Ok(vec) => copy_to_arena(m, &vec),
        Err(e) => fail(m, e.to_kit_error()),
    }
}

fn copy_to_arena<M: Mem>(m: &mut M, data: &[u8]) -> Out {
    match alloc::<M, u8>(m, data.len()) {
        Ok(dst) => {
            dst.copy_from_slice(data);
            Out {
                status: St::Ok as u32,
                data: dst,
            }
        }
        Err(e) => fail(m, e),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use alloc::vec;
    use shc2_codec_kit::mem::Pod;
    use shc2_fhir_engine::parse_json;

    struct TestMem {
        pos: usize,
    }

    impl Mem for TestMem {
        fn take<T: Pod>(&mut self, n: usize) -> Option<&'static mut [T]> {
            let v = vec![T::default(); n];
            self.pos += n * core::mem::size_of::<T>();
            Some(alloc::boxed::Box::leak(v.into_boxed_slice()))
        }

        fn used(&self) -> usize {
            self.pos
        }
    }

    fn run_rt(assets: &OncologyAssets, inp: &[u8]) -> (alloc::vec::Vec<u8>, alloc::vec::Vec<u8>) {
        let mut m = TestMem { pos: 0 };
        let enc = encode(&mut m, assets, inp);
        assert_eq!(
            enc.status,
            St::Ok as u32,
            "encode failed: {}",
            core::str::from_utf8(enc.data).unwrap_or("?")
        );
        let wire = enc.data.to_vec();
        let dec = decode(&mut m, assets, &wire);
        assert_eq!(
            dec.status,
            St::Ok as u32,
            "decode failed: {}",
            core::str::from_utf8(dec.data).unwrap_or("?")
        );
        let decoded = dec.data.to_vec();
        let re = encode(&mut m, assets, &decoded);
        assert_eq!(
            re.status,
            St::Ok as u32,
            "re-encode failed: {}",
            core::str::from_utf8(re.data).unwrap_or("?")
        );
        assert_eq!(re.data, wire.as_slice(), "wire not idempotent");
        (wire, decoded)
    }

    #[test]
    fn closed_profile_and_negative_rejection() {
        let assets = OncologyAssets::new();
        let valid = br#"{"bundle":{"resourceType":"Bundle","meta":{"profile":["https://lab.smarthealth.cards/StructureDefinition/shc2-oncology-mcode-bundle"]},"type":"collection","entry":[{"fullUrl":"resource:0","resource":{"resourceType":"Patient","id":"0","meta":{"profile":["https://lab.smarthealth.cards/StructureDefinition/shc2-oncology-mcode-patient"]},"identifier":[{"system":"urn:oid:2.16.840.1.113883.19.5","value":"ONC-1001"}],"name":[{"family":"Chen","given":["David"]}],"gender":"male","birthDate":"1957-04-18"}},{"fullUrl":"resource:1","resource":{"resourceType":"Condition","id":"1","meta":{"profile":["https://lab.smarthealth.cards/StructureDefinition/shc2-oncology-mcode-primary-cancer-condition"]},"clinicalStatus":{"coding":[{"system":"http://terminology.hl7.org/CodeSystem/condition-clinical","code":"active","display":"Active"}]},"verificationStatus":{"coding":[{"system":"http://terminology.hl7.org/CodeSystem/condition-ver-status","code":"confirmed","display":"Confirmed"}]},"category":[{"coding":[{"system":"http://terminology.hl7.org/CodeSystem/condition-category","code":"problem-list-item","display":"Problem List Item"}]}],"code":{"coding":[{"system":"http://snomed.info/sct","code":"399068003","display":"Malignant neoplasm of prostate"},{"system":"http://hl7.org/fhir/sid/icd-10-cm","code":"C61","display":"Malignant neoplasm of prostate"}],"text":"Prostate acinar adenocarcinoma"},"bodySite":[{"coding":[{"system":"http://snomed.info/sct","code":"41216001","display":"Prostatic structure"}],"text":"Prostatic structure"}],"subject":{"reference":"resource:0"},"onsetDateTime":"2025-10-14"}}]}}"#;

        let (_wire, dec) = run_rt(&assets, valid);
        assert!(hook::json_eq(
            &parse_json(valid).unwrap(),
            &parse_json(&dec).unwrap()
        ));

        // Patient.telecom forbidden in closed profile -> rejected
        let bad = alloc::string::String::from_utf8_lossy(valid).replace(
            r#""gender":"male""#,
            r#""telecom":[{"system":"phone","value":"555-0100"}],"gender":"male""#,
        );
        let mut m = TestMem { pos: 0 };
        let enc_bad = encode(&mut m, &assets, bad.as_bytes());
        assert_ne!(enc_bad.status, St::Ok as u32);
    }

    #[test]
    fn open_world_mcode_lossless_roundtrip() {
        let assets = OncologyAssets::new();
        let open_world = br#"{"bundle":{"resourceType":"Bundle","meta":{"profile":["http://hl7.org/fhir/us/mcode/StructureDefinition/mcode-patient-bundle"]},"type":"collection","entry":[{"fullUrl":"urn:uuid:11111111-1111-4111-8111-111111111111","resource":{"resourceType":"Patient","id":"pat-mcode-1","telecom":[{"system":"phone","value":"+1-555-0199"}],"name":[{"family":"Upstream","given":["Jenny"]}],"gender":"female","birthDate":"1965-01-01"}},{"fullUrl":"urn:uuid:22222222-2222-4222-8222-222222222222","resource":{"resourceType":"MedicationRequest","id":"mr-1","status":"active","intent":"order","medicationCodeableConcept":{"text":"Anastrozole 1 mg daily"},"subject":{"reference":"urn:uuid:11111111-1111-4111-8111-111111111111"}}}]}}"#;

        let (_wire, dec) = run_rt(&assets, open_world);
        assert!(hook::json_eq(
            &parse_json(open_world).unwrap(),
            &parse_json(&dec).unwrap()
        ));

        // Link-only envelope supported in v3
        let shl_only = br#"{"shlink":{"url":"https://shl.example.org/mcode/1","key":"AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8"}}"#;
        let (_w2, d2) = run_rt(&assets, shl_only);
        assert!(hook::json_eq(
            &parse_json(shl_only).unwrap(),
            &parse_json(&d2).unwrap()
        ));
    }
}
