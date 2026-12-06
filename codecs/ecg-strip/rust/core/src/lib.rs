#![no_std]
#![forbid(unsafe_code)]

pub mod api;
pub mod bundle;
pub mod dsp;
pub mod json;
pub mod model;
pub mod util;
pub mod wire;

pub use api::{decode, encode};
pub use shc2_codec_kit::{Mem, Out, Pod};

#[cfg(test)]
extern crate std;

#[cfg(test)]
mod tests {
    use super::*;
    use crate::json::{infer_sample_rate_hz, infer_uv_per_unit};
    use shc2_codec_kit::mem::Decimal;
    use std::vec;

    struct TestMem {
        used_bytes: usize,
    }
    impl TestMem {
        fn new() -> Self {
            Self { used_bytes: 0 }
        }
    }
    impl Mem for TestMem {
        fn take<T: Pod>(&mut self, n: usize) -> Option<&'static mut [T]> {
            self.used_bytes = self.used_bytes.saturating_add(n.saturating_mul(core::mem::size_of::<T>()));
            Some(std::boxed::Box::leak(vec![T::default(); n].into_boxed_slice()))
        }
        fn used(&self) -> usize {
            self.used_bytes
        }
    }

    #[test]
    fn sample_rate_roundtrip_all_50_to_1000() {
        for sr in model::MIN_SAMPLE_RATE_HZ..=model::MAX_SAMPLE_RATE_HZ {
            let fs = sr as u64;
            let pm = (1_000_000u64 + (fs >> 1)) / fs;
            let dec = Decimal { neg: false, scale: 3, mantissa: pm };
            assert_eq!(infer_sample_rate_hz(dec).unwrap(), sr);
        }
        // Reject out-of-range and non-matching period
        assert!(infer_sample_rate_hz(Decimal { neg: false, scale: 3, mantissa: 999 }).is_err());
        assert!(infer_sample_rate_hz(Decimal { neg: false, scale: 3, mantissa: 20_001 }).is_err());
        assert!(infer_sample_rate_hz(Decimal { neg: false, scale: 3, mantissa: 2_777 }).is_err());
    }

    #[test]
    fn factor_roundtrip_all_1_to_1000() {
        for uv in model::MIN_UV_PER_UNIT..=model::MAX_UV_PER_UNIT {
            let dec = Decimal { neg: false, scale: 3, mantissa: uv as u64 };
            assert_eq!(infer_uv_per_unit(dec).unwrap(), uv);
        }
        assert!(infer_uv_per_unit(Decimal { neg: false, scale: 3, mantissa: 0 }).is_err());
        assert!(infer_uv_per_unit(Decimal { neg: false, scale: 3, mantissa: 1001 }).is_err());
        assert!(infer_uv_per_unit(Decimal { neg: false, scale: 4, mantissa: 55 }).is_err());
    }

    #[test]
    fn roundtrip_minimal_and_derived_6lead_and_reject_tamper() {
        let minimal = br#"{"bundle":{"resourceType":"Bundle","type":"collection","entry":[{"fullUrl":"resource:0","resource":{"resourceType":"Patient","id":"0"}},{"fullUrl":"resource:1","resource":{"resourceType":"Observation","id":"1","status":"final","category":[{"coding":[{"system":"http://terminology.hl7.org/CodeSystem/observation-category","code":"procedure","display":"Procedure"}]}],"code":{"coding":[{"system":"urn:iso:std:iso:11073:10101","code":"131330","display":"MDC_ECG_ELEC_POTL_II"}],"text":"ECG Lead II"},"subject":{"reference":"resource:0"},"effectiveDateTime":"2026-05-01T14:30:00Z","valueSampledData":{"origin":{"value":0,"unit":"mV","system":"http://unitsofmeasure.org","code":"mV"},"period":4,"factor":0.005,"dimensions":1,"data":"0 4 18 92 -30 5 2 0"}}}]}}"#;
        let mut m1 = TestMem::new();
        let enc1 = encode(&mut m1, minimal);
        assert_eq!(enc1.status, 0);
        let mut m2 = TestMem::new();
        let dec1 = decode(&mut m2, enc1.data);
        assert_eq!(dec1.status, 0);
        assert!(dec1.data.starts_with(br#"{"bundle":{"resourceType":"Bundle","meta":{"profile":["https://lab.smarthealth.cards/StructureDefinition/shc2-ecg-strip-bundle"]}"#));
        let mut m3 = TestMem::new();
        let enc2 = encode(&mut m3, dec1.data);
        assert_eq!(enc2.status, 0);
        assert_eq!(enc1.data, enc2.data);

        // Derived 6-lead limb bundle: valid passes, tampered derived sample fails!
        let derived_ok = br#"{"bundle":{"resourceType":"Bundle","type":"collection","entry":[{"fullUrl":"resource:0","resource":{"resourceType":"Patient","id":"0"}},{"fullUrl":"resource:1","resource":{"resourceType":"Observation","id":"1","status":"final","category":[{"coding":[{"system":"http://terminology.hl7.org/CodeSystem/observation-category","code":"procedure"}]}],"code":{"coding":[{"system":"urn:iso:std:iso:11073:10101","code":"131329","display":"MDC_ECG_ELEC_POTL_I"}],"text":"ECG Lead I"},"subject":{"reference":"resource:0"},"effectiveDateTime":"2026-04-14T09:42:00Z","valueSampledData":{"origin":{"value":0,"unit":"mV","system":"http://unitsofmeasure.org","code":"mV"},"period":4,"factor":0.01,"dimensions":1,"data":"0 3 -5 96"}}},{"fullUrl":"resource:2","resource":{"resourceType":"Observation","id":"2","status":"final","category":[{"coding":[{"system":"http://terminology.hl7.org/CodeSystem/observation-category","code":"procedure"}]}],"code":{"coding":[{"system":"urn:iso:std:iso:11073:10101","code":"131330","display":"MDC_ECG_ELEC_POTL_II"}],"text":"ECG Lead II"},"subject":{"reference":"resource:0"},"effectiveDateTime":"2026-04-14T09:42:00Z","valueSampledData":{"origin":{"value":0,"unit":"mV","system":"http://unitsofmeasure.org","code":"mV"},"period":4,"factor":0.01,"dimensions":1,"data":"0 6 -4 132"}}},{"fullUrl":"resource:3","resource":{"resourceType":"Observation","id":"3","meta":{"tag":[{"system":"https://lab.smarthealth.cards/CodeSystem/codec-provenance","code":"codec-derived"}]},"status":"final","category":[{"coding":[{"system":"http://terminology.hl7.org/CodeSystem/observation-category","code":"procedure"}]}],"code":{"coding":[{"system":"urn:iso:std:iso:11073:10101","code":"131389","display":"MDC_ECG_ELEC_POTL_III"}],"text":"ECG Lead III"},"subject":{"reference":"resource:0"},"effectiveDateTime":"2026-04-14T09:42:00Z","valueSampledData":{"origin":{"value":0,"unit":"mV","system":"http://unitsofmeasure.org","code":"mV"},"period":4,"factor":0.01,"dimensions":1,"data":"0 3 1 36"},"derivedFrom":[{"reference":"resource:1"},{"reference":"resource:2"}]}},{"fullUrl":"resource:4","resource":{"resourceType":"Observation","id":"4","meta":{"tag":[{"system":"https://lab.smarthealth.cards/CodeSystem/codec-provenance","code":"codec-derived"}]},"status":"final","category":[{"coding":[{"system":"http://terminology.hl7.org/CodeSystem/observation-category","code":"procedure"}]}],"code":{"coding":[{"system":"urn:iso:std:iso:11073:10101","code":"131390","display":"MDC_ECG_ELEC_POTL_AVR"}],"text":"ECG Lead aVR"},"subject":{"reference":"resource:0"},"effectiveDateTime":"2026-04-14T09:42:00Z","valueSampledData":{"origin":{"value":0,"unit":"mV","system":"http://unitsofmeasure.org","code":"mV"},"period":4,"factor":0.01,"dimensions":1,"data":"0 -4 4 -114"},"derivedFrom":[{"reference":"resource:1"},{"reference":"resource:2"}]}},{"fullUrl":"resource:5","resource":{"resourceType":"Observation","id":"5","meta":{"tag":[{"system":"https://lab.smarthealth.cards/CodeSystem/codec-provenance","code":"codec-derived"}]},"status":"final","category":[{"coding":[{"system":"http://terminology.hl7.org/CodeSystem/observation-category","code":"procedure"}]}],"code":{"coding":[{"system":"urn:iso:std:iso:11073:10101","code":"131391","display":"MDC_ECG_ELEC_POTL_AVL"}],"text":"ECG Lead aVL"},"subject":{"reference":"resource:0"},"effectiveDateTime":"2026-04-14T09:42:00Z","valueSampledData":{"origin":{"value":0,"unit":"mV","system":"http://unitsofmeasure.org","code":"mV"},"period":4,"factor":0.01,"dimensions":1,"data":"0 0 -3 30"},"derivedFrom":[{"reference":"resource:1"},{"reference":"resource:2"}]}},{"fullUrl":"resource:6","resource":{"resourceType":"Observation","id":"6","meta":{"tag":[{"system":"https://lab.smarthealth.cards/CodeSystem/codec-provenance","code":"codec-derived"}]},"status":"final","category":[{"coding":[{"system":"http://terminology.hl7.org/CodeSystem/observation-category","code":"procedure"}]}],"code":{"coding":[{"system":"urn:iso:std:iso:11073:10101","code":"131392","display":"MDC_ECG_ELEC_POTL_AVF"}],"text":"ECG Lead aVF"},"subject":{"reference":"resource:0"},"effectiveDateTime":"2026-04-14T09:42:00Z","valueSampledData":{"origin":{"value":0,"unit":"mV","system":"http://unitsofmeasure.org","code":"mV"},"period":4,"factor":0.01,"dimensions":1,"data":"0 4 -1 84"},"derivedFrom":[{"reference":"resource:1"},{"reference":"resource:2"}]}}]}}"#;
        let mut m4 = TestMem::new();
        let enc_d = encode(&mut m4, derived_ok);
        assert_eq!(enc_d.status, 0);
        let mut m5 = TestMem::new();
        let dec_d = decode(&mut m5, enc_d.data);
        assert_eq!(dec_d.status, 0);
        let mut m6 = TestMem::new();
        let enc_d2 = encode(&mut m6, dec_d.data);
        assert_eq!(enc_d2.status, 0);
        assert_eq!(enc_d.data, enc_d2.data);

        // Tamper one sample in III ("0 3 1 36" -> "0 3 1 37") -> MALFORMED
        let tampered = std::string::String::from_utf8_lossy(derived_ok).replace("0 3 1 36", "0 3 1 37");
        let mut m7 = TestMem::new();
        let enc_bad = encode(&mut m7, tampered.as_bytes());
        assert_eq!(enc_bad.status, 1);
    }
}
