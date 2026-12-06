//! Pure `#![no_std]`, `#![forbid(unsafe_code)]`, zero-float, zero-panic
//! Home Blood Pressure & Self-Measured Blood Pressure (SMBP) codec
//! targeting CardX Hypertension Management IG, HL7 PHD STU2.0.1, and US Core Blood Pressure.

#![no_std]
#![forbid(unsafe_code)]

#[cfg(test)]
extern crate std;

pub mod bundle;
pub mod codec;
pub mod json;
pub mod model;
pub mod stats;

use shc2_codec_kit::{fail, Mem, Out};

pub fn encode<M: Mem>(mem: &mut M, inp: &'static [u8]) -> Out {
    match json::parse_record(mem, inp).and_then(|rec| codec::encode_record(mem, &rec)) {
        Ok(bytes) => Out { status: 0, data: bytes },
        Err(e) => fail(mem, e),
    }
}

pub fn decode<M: Mem>(mem: &mut M, inp: &'static [u8]) -> Out {
    match codec::decode_record(mem, inp).and_then(|rec| bundle::render_bundle(mem, &rec)) {
        Ok(out) => Out { status: 0, data: out },
        Err(e) => fail(mem, e),
    }
}

#[cfg(test)]
mod tests {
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

    const MINIMAL_CARD: &[u8] = br#"{"bundle":{"resourceType":"Bundle","type":"collection","entry":[{"fullUrl":"urn:uuid:p0","resource":{"resourceType":"Patient","name":[{"family":"Patel","given":["Asha"]}]}},{"fullUrl":"urn:uuid:r0","resource":{"resourceType":"Observation","status":"final","category":[{"coding":[{"system":"http://terminology.hl7.org/CodeSystem/observation-category","code":"vital-signs"}]}],"code":{"coding":[{"system":"http://loinc.org","code":"85354-9"}]},"subject":{"reference":"urn:uuid:p0"},"effectiveDateTime":"2026-04-01T07:15:00-05:00","issued":"2026-04-01T07:15:00-05:00","performer":[{"reference":"urn:uuid:p0"}],"component":[{"code":{"coding":[{"system":"http://loinc.org","code":"8480-6"}]},"valueQuantity":{"value":118,"unit":"mmHg","system":"http://unitsofmeasure.org","code":"mm[Hg]"}},{"code":{"coding":[{"system":"http://loinc.org","code":"8462-4"}]},"valueQuantity":{"value":76,"unit":"mmHg","system":"http://unitsofmeasure.org","code":"mm[Hg]"}}]}}]}}"#;

    #[test]
    fn roundtrip_idempotent_envelope() {
        let mut mem1 = SafeTestMem::new();
        let enc1 = encode(&mut mem1, MINIMAL_CARD);
        assert_eq!(enc1.status, 0);

        let mut mem2 = SafeTestMem::new();
        let dec1 = decode(&mut mem2, enc1.data);
        assert_eq!(dec1.status, 0);
        assert!(dec1.data.starts_with(br#"{"bundle":{"resourceType":"Bundle""#));

        let mut mem3 = SafeTestMem::new();
        let enc2 = encode(&mut mem3, dec1.data);
        assert_eq!(enc2.status, 0);
        assert_eq!(enc1.data, enc2.data);
    }

    #[test]
    fn rejects_bare_bundle_and_empty_object() {
        let bare = br#"{"resourceType":"Bundle","type":"collection","entry":[]}"#;
        let mut mem = SafeTestMem::new();
        assert_eq!(encode(&mut mem, bare).status, 1);
        assert_eq!(encode(&mut mem, b"{}").status, 1);
    }

    #[test]
    fn rejects_tampered_codec_derived_average() {
        let mut mem1 = SafeTestMem::new();
        let enc1 = encode(&mut mem1, MINIMAL_CARD);
        assert_eq!(enc1.status, 0);
        let mut mem2 = SafeTestMem::new();
        let dec1 = decode(&mut mem2, enc1.data);
        assert_eq!(dec1.status, 0);

        let s = core::str::from_utf8(dec1.data).unwrap();
        let tampered = s.replacen(r#""value":118"#, r#""value":150"#, 1);
        let tampered_bytes: &'static [u8] = Box::leak(tampered.into_bytes().into_boxed_slice());
        let mut mem3 = SafeTestMem::new();
        assert_eq!(encode(&mut mem3, tampered_bytes).status, 1);
    }
}
