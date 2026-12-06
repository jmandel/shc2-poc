//! Core library for the Dental Chart SHA-256 extension codec.
//! `#![no_std]`, `#![forbid(unsafe_code)]`, zero floats, zero panics.

#![no_std]
#![forbid(unsafe_code)]

pub mod bundle;
pub mod codec;
pub mod json;
pub mod model;
pub mod rc;
pub mod tooth;
pub mod util;

pub use util::{Mem, Out, Pod};

fn finish<M: Mem>(m: &mut M, res: util::R<&'static [u8]>) -> Out {
    match res {
        Ok(data) => Out { status: 0, data },
        Err(e) => util::fail(m, e),
    }
}

pub fn decode<M: Mem>(m: &mut M, inp: &[u8]) -> Out {
    let res = (|| {
        let chart = codec::decode_chart(m, inp)?;
        bundle::emit_bundle(m, &chart)
    })();
    finish(m, res)
}

pub fn encode<M: Mem>(m: &mut M, inp: &[u8]) -> Out {
    let res = (|| {
        let chart = json::parse_card_json(m, inp)?;
        codec::encode_chart(m, &chart)
    })();
    finish(m, res)
}

#[cfg(test)]
mod tests {
    extern crate std;
    use super::*;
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

    fn run_encode(inp: &[u8]) -> (u32, std::vec::Vec<u8>) {
        let mut mem = SafeTestMem::new();
        let out = encode(&mut mem, inp);
        (out.status, out.data.to_vec())
    }

    fn run_decode(wire: &[u8]) -> (u32, std::vec::Vec<u8>) {
        let mut mem = SafeTestMem::new();
        let out = decode(&mut mem, wire);
        (out.status, out.data.to_vec())
    }

    const MINIMAL_NO_SUMMARY: &[u8] = br#"{"bundle":{"resourceType":"Bundle","type":"collection","entry":[{"fullUrl":"urn:uuid:11111111-1111-4111-8111-111111111111","resource":{"resourceType":"Patient","name":[{"family":"Patel","given":["Arjun"]}],"birthDate":"1979-11-04"}},{"fullUrl":"urn:uuid:22222222-2222-4222-8222-222222222222","resource":{"resourceType":"Observation","status":"final","category":[{"coding":[{"system":"http://terminology.hl7.org/CodeSystem/observation-category","code":"exam"}]}],"subject":{"reference":"urn:uuid:11111111-1111-4111-8111-111111111111"},"effectiveDateTime":"2026-04-18","code":{"coding":[{"system":"https://lab.smarthealth.cards/CodeSystem/dental-chart","code":"tooth-status"}]},"bodySite":{"coding":[{"system":"http://terminology.hl7.org/CodeSystem/ex-tooth","code":"16"}]},"valueCodeableConcept":{"coding":[{"system":"https://lab.smarthealth.cards/CodeSystem/dental-chart","code":"present"}]}}}]}}"#;

    #[test]
    fn roundtrip_optional_perio_summary_bit_for_bit() {
        let (st1, wire1) = run_encode(MINIMAL_NO_SUMMARY);
        assert_eq!(st1, 0, "encode failed: {}", core::str::from_utf8(&wire1).unwrap_or(""));
        let (st2, dec1) = run_decode(&wire1);
        assert_eq!(st2, 0);
        let dec_str = core::str::from_utf8(&dec1).unwrap();
        assert!(dec_str.starts_with(r#"{"bundle":{"resourceType":"Bundle""#));
        assert!(dec_str.contains("shc2-dental-chart-bundle"));
        assert!(dec_str.contains("shc2-dental-chart-perio-summary"));
        assert!(dec_str.contains("codec-derived"));
        assert!(dec_str.contains("http://terminology.hl7.org/CodeSystem/ex-tooth"));
        assert!(dec_str.contains("http://terminology.hl7.org/CodeSystem/ADAUniversalToothDesignationSystem"));
        assert!(!dec_str.contains("ada-universal-tooth-designation"));
        assert!(!dec_str.contains("736535008"));

        let (st3, wire2) = run_encode(&dec1);
        assert_eq!(st3, 0, "re-encode failed: {}", core::str::from_utf8(&wire2).unwrap_or(""));
        assert_eq!(wire1, wire2);
    }

    #[test]
    fn rejects_tampered_perio_summary() {
        let (st1, wire1) = run_encode(MINIMAL_NO_SUMMARY);
        assert_eq!(st1, 0);
        let (st2, dec1) = run_decode(&wire1);
        assert_eq!(st2, 0);
        let s = core::str::from_utf8(&dec1).unwrap();
        // Tamper teeth-present from 1 to 2
        let tampered = s.replacen(
            r#""code":"teeth-present","display":"Teeth present"}]},"valueQuantity":{"value":1"#,
            r#""code":"teeth-present","display":"Teeth present"}]},"valueQuantity":{"value":2"#,
            1,
        );
        assert_ne!(tampered, s);
        let (st3, _) = run_encode(tampered.as_bytes());
        assert_eq!(st3, 1);
    }

    #[test]
    fn rejects_fake_ada_uri_and_bare_bundle_and_empty() {
        assert_eq!(run_encode(b"{}").0, 1);
        assert_eq!(run_encode(br#"{"resourceType":"Bundle","type":"collection","entry":[]}"#).0, 1);
        let bad_uri = br#"{"bundle":{"resourceType":"Bundle","type":"collection","entry":[{"fullUrl":"resource:0","resource":{"resourceType":"Patient","id":"0","active":true}},{"fullUrl":"resource:1","resource":{"resourceType":"Observation","id":"tooth-3","status":"final","category":[{"coding":[{"system":"http://terminology.hl7.org/CodeSystem/observation-category","code":"exam"}]}],"subject":{"reference":"resource:0"},"effectiveDateTime":"2026-04-18","code":{"coding":[{"system":"https://lab.smarthealth.cards/CodeSystem/dental-chart","code":"tooth-status"}]},"bodySite":{"coding":[{"system":"http://terminology.hl7.org/CodeSystem/ada-universal-tooth-designation","code":"3"}]},"valueCodeableConcept":{"coding":[{"system":"https://lab.smarthealth.cards/CodeSystem/dental-chart","code":"present"}]}}}]}}"#;
        assert_eq!(run_encode(bad_uri).0, 1);
    }

    #[test]
    fn roundtrip_shlink_only_bit_for_bit() {
        let inp = br#"{"shlink":{"url":"https://dental.example.org/shl/cbct","key":"AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8","flag":"LP","label":"CBCT"}}"#;
        let (st1, wire1) = run_encode(inp);
        assert_eq!(st1, 0);
        let (st2, dec) = run_decode(&wire1);
        assert_eq!(st2, 0);
        let dec_str = core::str::from_utf8(&dec).unwrap();
        assert!(dec_str.starts_with(r#"{"shlink":{"url":"https://dental.example.org/shl/cbct""#));
        let (st3, wire2) = run_encode(&dec);
        assert_eq!(st3, 0);
        assert_eq!(wire1, wire2);
    }
}
