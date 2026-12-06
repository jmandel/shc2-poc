//! Core library for the `eye-exam` hash-addressed SHC2 WASM codec.
//! `#![no_std]`, `#![forbid(unsafe_code)]`, zero floats, zero panics.

#![no_std]
#![forbid(unsafe_code)]

pub mod bundle;
pub mod json;
pub mod model;
pub mod wire;

use shc2_codec_kit::{fail, Buf, Mem, Out};

pub fn encode<M: Mem>(m: &mut M, input: &[u8]) -> Out {
    match encode_inner(m, input) {
        Ok(bytes) => Out { status: 0, data: bytes },
        Err(e) => fail(m, e),
    }
}

pub fn decode<M: Mem>(m: &mut M, input: &[u8]) -> Out {
    match decode_inner(m, input) {
        Ok(json_bytes) => Out { status: 0, data: json_bytes },
        Err(e) => fail(m, e),
    }
}

fn encode_inner<M: Mem>(m: &mut M, input: &[u8]) -> shc2_codec_kit::R<&'static [u8]> {
    let mut text = Buf::new(m, 512)?;
    let rec = json::parse_model_json(m, input, &mut text)?;
    wire::encode_wire(m, &rec, &text)
}

fn decode_inner<M: Mem>(m: &mut M, input: &[u8]) -> shc2_codec_kit::R<&'static [u8]> {
    let mut text = Buf::new(m, 512)?;
    let rec = wire::decode_wire(m, input, &mut text)?;
    bundle::render_output(m, &rec, &text)
}

#[cfg(test)]
mod tests {
    extern crate std;
    use super::*;
    use shc2_codec_kit::Pod;
    use std::boxed::Box;
    use std::vec;

    struct SafeTestMem {
        used: usize,
    }

    impl SafeTestMem {
        fn new() -> Self {
            Self { used: 0 }
        }
    }

    impl Mem for SafeTestMem {
        fn take<T: Pod>(&mut self, n: usize) -> Option<&'static mut [T]> {
            let slice = Box::leak(vec![T::default(); n].into_boxed_slice());
            self.used += n * core::mem::size_of::<T>();
            Some(slice)
        }
        fn used(&self) -> usize {
            self.used
        }
    }

    fn run_encode(json: &[u8]) -> (u32, std::vec::Vec<u8>) {
        let mut mem = SafeTestMem::new();
        let out = encode(&mut mem, json);
        (out.status, out.data.to_vec())
    }

    fn run_decode(wire: &[u8]) -> (u32, std::vec::Vec<u8>) {
        let mut mem = SafeTestMem::new();
        let out = decode(&mut mem, wire);
        (out.status, out.data.to_vec())
    }

    #[test]
    fn roundtrip_minimal_rx_dar_unknown_bit_for_bit() {
        let input = br#"{"bundle":{"resourceType":"Bundle","type":"collection","entry":[{"fullUrl":"urn:uuid:11111111-1111-4111-8111-111111111111","resource":{"resourceType":"Patient"}},{"fullUrl":"urn:uuid:22222222-2222-4222-8222-222222222222","resource":{"resourceType":"VisionPrescription","extension":[{"url":"https://lab.smarthealth.cards/StructureDefinition/shc2-eye-exam-rx-expiration","valueDate":"2028-04-10"}],"status":"active","created":"2026-04-10","patient":{"reference":"urn:uuid:11111111-1111-4111-8111-111111111111"},"dateWritten":"2026-04-10","prescriber":{"extension":[{"url":"http://hl7.org/fhir/StructureDefinition/data-absent-reason","valueCode":"unknown"}]},"lensSpecification":[{"product":{"coding":[{"system":"http://terminology.hl7.org/CodeSystem/ex-visionprescriptionproduct","code":"lens","display":"Lens"}]},"eye":"right","sphere":-2.25}]}}]}}"#;
        let (st1, wire1) = run_encode(input);
        assert_eq!(st1, 0, "encode failed: {}", core::str::from_utf8(&wire1).unwrap_or(""));
        let (st2, dec) = run_decode(&wire1);
        assert_eq!(st2, 0);
        let dec_str = core::str::from_utf8(&dec).unwrap();
        assert!(dec_str.starts_with("{\"bundle\":{\"resourceType\":\"Bundle\""));
        assert!(dec_str.contains("shc2-eye-exam-rx-expiration"));
        assert!(dec_str.contains("data-absent-reason"));
        let (st3, wire2) = run_encode(&dec);
        assert_eq!(st3, 0);
        assert_eq!(wire1, wire2);
    }

    #[test]
    fn roundtrip_timed_visit_explicit_tz_offset_no_z_fabrication() {
        let input = br#"{"bundle":{"resourceType":"Bundle","type":"collection","entry":[{"fullUrl":"resource:0","resource":{"resourceType":"Patient","id":"0"}},{"fullUrl":"resource:1","resource":{"resourceType":"Observation","id":"1","status":"final","category":[{"coding":[{"system":"http://terminology.hl7.org/CodeSystem/observation-category","code":"exam","display":"Exam"}]}],"code":{"coding":[{"system":"http://loinc.org","code":"79892-6","display":"Right eye Intraocular pressure"},{"system":"http://snomed.info/sct","code":"41633001","display":"Intraocular pressure"}]},"subject":{"reference":"resource:0"},"effectiveDateTime":"2026-03-14T09:10:00-07:00","bodySite":{"coding":[{"system":"http://snomed.info/sct","code":"1290032005","display":"Structure of right eye proper"}]},"valueQuantity":{"value":16.5,"unit":"mmHg","system":"http://unitsofmeasure.org","code":"mm[Hg]"}}}]}}"#;
        let (st1, wire1) = run_encode(input);
        assert_eq!(st1, 0, "encode failed: {}", core::str::from_utf8(&wire1).unwrap_or(""));
        let (st2, dec) = run_decode(&wire1);
        assert_eq!(st2, 0);
        let dec_str = core::str::from_utf8(&dec).unwrap();
        assert!(dec_str.contains("\"effectiveDateTime\":\"2026-03-14T09:10:00-07:00\""));
        let (st3, wire2) = run_encode(&dec);
        assert_eq!(st3, 0);
        assert_eq!(wire1, wire2);
    }

    #[test]
    fn rejects_bare_bundle_empty_and_entered_in_error() {
        let (st_empty, _) = run_encode(b"{}");
        assert_ne!(st_empty, 0);
        let (st_bare, _) = run_encode(br#"{"resourceType":"Bundle","type":"collection","entry":[]}"#);
        assert_ne!(st_bare, 0);
        let (st_eie, _) = run_encode(
            br#"{"bundle":{"resourceType":"Bundle","type":"collection","entry":[{"fullUrl":"resource:0","resource":{"resourceType":"Patient","id":"0"}},{"fullUrl":"resource:1","resource":{"resourceType":"Observation","id":"1","status":"entered-in-error","category":[{"coding":[{"system":"http://terminology.hl7.org/CodeSystem/observation-category","code":"exam"}]}],"code":{"coding":[{"system":"http://loinc.org","code":"79892-6"},{"system":"http://snomed.info/sct","code":"41633001"}]},"subject":{"reference":"resource:0"},"effectiveDateTime":"2026-03-14","bodySite":{"coding":[{"system":"http://snomed.info/sct","code":"1290032005"}]},"valueQuantity":{"value":15,"unit":"mmHg","system":"http://unitsofmeasure.org","code":"mm[Hg]"}}}]}}"#,
        );
        assert_ne!(st_eie, 0);
    }
}
