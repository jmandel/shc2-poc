//! `ips-full` Core: 732,411-concept HL7 FHIR R4 IPS 2.0.1 + SHC2 Closed Profiles + `shlink` Codec.
//! `#![no_std]`, `#![forbid(unsafe_code)]`, zero floats, zero panics, strict canonicality.

#![no_std]
#![forbid(unsafe_code)]

pub mod bundle;
pub mod json;
pub mod model;
pub mod sha256;
pub mod wire;

use shc2_codec_kit::{fail, malformed, Mem, Out};
use shc2_termpack::TermPack;

/// Embedded Tier T7 `TPK1` terminology pack (SNOMED CT US, LOINC 2.83, RxNorm 2026,
/// ICD-10-CM 2026, WHO ATC, EDQM, UCUM Common, CVX, HCPCS 2025, IPS Absent/Unknown).
pub static TERMPACK_BYTES: &[u8] = include_bytes!("termpack.tpk");

pub fn termpack() -> Option<TermPack<'static>> {
    TermPack::parse(TERMPACK_BYTES)
}

pub fn encode<M: Mem>(mem: &mut M, input: &[u8]) -> Out {
    let Some(tp) = termpack() else {
        return fail(mem, malformed("embedded termpack corrupt"));
    };
    let model = match json::parse_model(mem, input) {
        Ok(x) => x,
        Err(e) => return fail(mem, e),
    };
    match wire::encode_model(mem, &tp, &model) {
        Ok(bytes) => Out { status: 0, data: bytes },
        Err(e) => fail(mem, e),
    }
}

pub fn decode<M: Mem>(mem: &mut M, input: &[u8]) -> Out {
    let Some(tp) = termpack() else {
        return fail(mem, malformed("embedded termpack corrupt"));
    };
    let model = match wire::decode_model(mem, &tp, input) {
        Ok(x) => x,
        Err(e) => return fail(mem, e),
    };
    // Strict canonicality check: re-encoding the decoded model MUST match input bit-for-bit.
    match wire::encode_model(mem, &tp, &model) {
        Ok(re) => {
            if re != input {
                return fail(mem, malformed("card is not in canonical form"));
            }
        }
        Err(e) => return fail(mem, e),
    }
    let digest = sha256::sha256(input);
    match bundle::emit_output(mem, &model, &digest) {
        Ok(json_bytes) => Out { status: 0, data: json_bytes },
        Err(e) => fail(mem, e),
    }
}

#[cfg(test)]
mod tests {
    extern crate std;
    use super::*;
    use shc2_codec_kit::Pod;
    use std::boxed::Box;
    use std::string::String;
    use std::vec;
    use std::vec::Vec;

    struct SafeTestMem {
        used: usize,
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

    fn run_roundtrip(json_in: &str) -> (Vec<u8>, String) {
        let mut mem_enc = SafeTestMem { used: 0 };
        let enc = encode(&mut mem_enc, json_in.as_bytes());
        assert_eq!(
            enc.status,
            0,
            "encode failed: {}",
            core::str::from_utf8(enc.data).unwrap_or("?")
        );
        let wire_bytes = enc.data.to_vec();

        let mut mem_dec = SafeTestMem { used: 0 };
        let dec = decode(&mut mem_dec, &wire_bytes);
        assert_eq!(
            dec.status,
            0,
            "decode failed: {}",
            core::str::from_utf8(dec.data).unwrap_or("?")
        );
        let out_str = String::from_utf8(dec.data.to_vec()).expect("valid utf8");
        (wire_bytes, out_str)
    }

    fn expect_encode_err(json_in: &str) {
        let mut mem = SafeTestMem { used: 0 };
        let enc = encode(&mut mem, json_in.as_bytes());
        assert_ne!(enc.status, 0, "expected encode error for: {json_in}");
    }

    #[test]
    fn sha256_known_vector_and_uuid_v5() {
        let digest = sha256::sha256(b"abc");
        let expected: [u8; 32] = [
            0xba, 0x78, 0x16, 0xbf, 0x8f, 0x01, 0xcf, 0xea, 0x41, 0x41, 0x40, 0xde, 0x5d, 0xae,
            0x22, 0x23, 0xb0, 0x03, 0x61, 0xa3, 0x96, 0x17, 0x7a, 0x9c, 0xb4, 0x10, 0xff, 0x61,
            0xf2, 0x00, 0x15, 0xad,
        ];
        assert_eq!(digest, expected);
        let uuid = sha256::format_uuid_v5(&digest);
        let s = core::str::from_utf8(&uuid).unwrap();
        assert_eq!(s, "ba7816bf-8f01-5fea-8141-40de5dae2223");
    }

    #[test]
    fn minimal_empty_reasons_and_bundle_identifier() {
        let input = r#"{
            "patient": {
                "name": [{ "family": "Doe", "given": ["Jane"] }],
                "birthDate": "1980-05-12",
                "gender": "female",
                "identifier": [{ "system": "http://hospital.example.org/mrn", "value": "MRN-1" }]
            },
            "author": { "name": "Example Clinic", "address": [{ "country": "US" }] },
            "date": "2026-04-02",
            "emptyReasons": { "allergies": "unavailable", "medications": "notasked", "problems": "nilknown" }
        }"#;
        let (_wire, decoded) = run_roundtrip(input);
        assert!(decoded.contains("\"https://lab.smarthealth.cards/StructureDefinition/shc2-ips-bundle\""));
        assert!(decoded.contains("\"system\":\"urn:ietf:rfc:3986\",\"value\":\"urn:uuid:"));
        assert!(decoded.contains("\"code\":\"unavailable\",\"display\":\"Unavailable\""));
        assert!(decoded.contains("\"code\":\"notasked\",\"display\":\"Not Asked\""));
        assert!(decoded.contains("\"code\":\"nilknown\",\"display\":\"Nil Known\""));
        assert!(decoded.contains("\"system\":\"http://hospital.example.org/mrn\",\"value\":\"MRN-1\""));
    }

    #[test]
    fn comprehensive_fhir_aligned_features_roundtrip() {
        let input = r#"{
            "patient": {
                "name": [{ "family": "Martinez", "given": ["Elena", "Rosa"] }],
                "birthDate": "1954-08-19",
                "gender": "female",
                "identifier": [{ "system": "urn:oid:2.16.840.1.113883.3.1579", "value": "MRN-8841209" }]
            },
            "author": { "name": "MGB Primary Care", "address": [{ "country": "US" }] },
            "date": "2026-04-02",
            "problems": [
                {
                    "code": { "coding": [{ "system": "http://snomed.info/sct", "code": "44054006" }] },
                    "clinicalStatus": "resolved",
                    "verificationStatus": "confirmed",
                    "severity": { "coding": [{ "system": "http://snomed.info/sct", "code": "6736007" }] },
                    "onsetDateTime": "2020-01",
                    "abatementDateTime": "2023-06",
                    "recordedDate": "2020-01-15"
                }
            ],
            "allergies": [
                {
                    "code": { "coding": [{ "system": "http://snomed.info/sct", "code": "764146007" }] },
                    "clinicalStatus": "inactive",
                    "verificationStatus": "refuted",
                    "type": "allergy",
                    "category": ["medication"],
                    "criticality": "high",
                    "reaction": [{
                        "manifestation": [{ "coding": [{ "system": "http://snomed.info/sct", "code": "39579001" }] }],
                        "severity": "severe"
                    }]
                }
            ],
            "medications": [
                {
                    "resourceType": "MedicationStatement",
                    "status": "active",
                    "medication": {
                        "code": { "coding": [{ "system": "http://www.nlm.nih.gov/research/umls/rxnorm", "code": "861007" }] },
                        "form": { "coding": [{ "system": "http://standardterms.edqm.eu", "code": "10219000" }] }
                    },
                    "dosage": [{
                        "text": "PRN",
                        "asNeededBoolean": true,
                        "route": { "coding": [{ "system": "http://standardterms.edqm.eu", "code": "20053000" }] },
                        "doseAndRate": [{ "doseQuantity": { "value": 500, "unit": "mg" } }]
                    }]
                },
                {
                    "resourceType": "MedicationRequest",
                    "status": "active",
                    "intent": "order",
                    "medicationCodeableConcept": { "coding": [{ "system": "http://www.nlm.nih.gov/research/umls/rxnorm", "code": "314076" }] },
                    "authoredOn": "2026-03-01",
                    "dosageInstruction": [{
                        "text": "QD",
                        "doseAndRate": [{ "doseQuantity": { "value": 10, "unit": "mg" } }]
                    }]
                }
            ],
            "results": [
                {
                    "code": { "coding": [{ "system": "http://loinc.org", "code": "62238-1" }] },
                    "effectiveDateTime": "2026-03-28",
                    "valueQuantity": { "value": 60, "comparator": ">", "unit": "mL/min/{1.73_m2}" },
                    "interpretation": [{ "coding": [{ "system": "http://terminology.hl7.org/CodeSystem/v3-ObservationInterpretation", "code": "N" }] }],
                    "referenceRange": [{ "low": { "value": 60, "unit": "mL/min/{1.73_m2}" }, "text": ">= 60 normal" }]
                }
            ],
            "vitalSigns": [
                {
                    "code": { "coding": [{ "system": "http://loinc.org", "code": "85354-9" }] },
                    "effectiveDateTime": "2026-04-02",
                    "component": [
                        { "code": { "coding": [{ "system": "http://loinc.org", "code": "8480-6" }] }, "valueQuantity": { "value": 128, "unit": "mm[Hg]" } },
                        { "code": { "coding": [{ "system": "http://loinc.org", "code": "8462-4" }] }, "valueQuantity": { "value": 76, "unit": "mm[Hg]" } }
                    ]
                }
            ],
            "devices": [
                {
                    "device": { "type": { "coding": [{ "system": "http://snomed.info/sct", "code": "14106009" }] } }
                }
            ],
            "pregnancy": [
                {
                    "code": { "coding": [{ "system": "http://loinc.org", "code": "82810-3" }] },
                    "effectiveDateTime": "2026-04-02",
                    "valueCodeableConcept": { "coding": [{ "system": "http://snomed.info/sct", "code": "77386006" }] }
                },
                {
                    "code": { "coding": [{ "system": "http://loinc.org", "code": "11778-8" }] },
                    "effectiveDateTime": "2026-04-02",
                    "valueDateTime": "2026-10-15"
                }
            ],
            "advanceDirectives": [
                {
                    "category": [{ "coding": [{ "system": "http://snomed.info/sct", "code": "143021000119109" }] }]
                }
            ],
            "alerts": [
                {
                    "code": { "coding": [{ "system": "http://hl7.org/fhir/sid/icd-10-cm", "code": "Z79.01" }] },
                    "period": { "start": "2021-11-05" }
                }
            ]
        }"#;
        let (_wire, decoded) = run_roundtrip(input);
        assert!(!decoded.contains("\"contained\""));
        assert!(decoded.contains("\"resourceType\":\"Medication\""));
        assert!(decoded.contains("\"resourceType\":\"MedicationRequest\""));
        assert!(decoded.contains("\"_effectiveDateTime\":{\"extension\":[{\"url\":\"http://hl7.org/fhir/StructureDefinition/data-absent-reason\",\"valueCode\":\"unknown\"}]}"));
        assert!(decoded.contains("\"_timingDateTime\":{\"extension\":[{\"url\":\"http://hl7.org/fhir/StructureDefinition/data-absent-reason\",\"valueCode\":\"unknown\"}]}"));
        assert!(decoded.contains("\"performer\":[{\"extension\":[{\"url\":\"http://hl7.org/fhir/StructureDefinition/data-absent-reason\",\"valueCode\":\"unknown\"}]}]"));
        assert!(decoded.contains("\"display\":\"Moderate severity\""));
        assert!(decoded.contains("\"code\":\"problem-list-item\",\"display\":\"Problem List Item\""));
        assert!(decoded.contains("\"comparator\":\">\""));
        assert!(decoded.contains("\"referenceRange\":[{"));
        assert!(decoded.contains("\"component\":[{"));
        assert!(decoded.contains("\"hasMember\":[{\"reference\":\"resource:"));
        assert!(decoded.contains("\"policyRule\":{\"text\":\"Advance directive on file\"}"));
        assert!(decoded.contains("\"https://lab.smarthealth.cards/StructureDefinition/shc2-ips-flag\""));
        assert!(decoded.contains("\"https://lab.smarthealth.cards/StructureDefinition/shc2-ips-medication-request\""));
        assert!(decoded.contains("\"https://lab.smarthealth.cards/StructureDefinition/shc2-ips-observation-pregnancy-edd\""));
    }

    #[test]
    fn rejects_invalid_conformance_inputs() {
        let base = r#""patient":{"name":[{"family":"Doe","given":["A"]}],"birthDate":"1980-01-01","gender":"male"},"author":{"name":"Org"},"date":"2026-04-02""#;
        // entered-in-error rejected
        expect_encode_err(&std::format!(
            r#"{{{base},"problems":[{{"code":{{"text":"x"}},"verificationStatus":"entered-in-error"}}]}}"#
        ));
        // con-4: abatement with active clinicalStatus rejected
        expect_encode_err(&std::format!(
            r#"{{{base},"problems":[{{"code":{{"text":"x"}},"clinicalStatus":"active","abatementDateTime":"2025-01-01"}}]}}"#
        ));
        // MedicationRequest with intended status rejected
        expect_encode_err(&std::format!(
            r#"{{{base},"medications":[{{"resourceType":"MedicationRequest","status":"intended","medicationCodeableConcept":{{"text":"x"}}}}]}}"#
        ));
        // MedicationEntry with neither or both medicationCodeableConcept and medication rejected
        expect_encode_err(&std::format!(
            r#"{{{base},"medications":[{{"status":"active"}}]}}"#
        ));
        expect_encode_err(&std::format!(
            r#"{{{base},"medications":[{{"medicationCodeableConcept":{{"text":"x"}},"medication":{{"code":{{"text":"x"}}}}}}]}}"#
        ));
        // MedicalDevice without nested device.type rejected
        expect_encode_err(&std::format!(
            r#"{{{base},"devices":[{{"type":{{"text":"pacemaker"}}}}]}}"#
        ));
        // Empty lab observation rejected (ips-2)
        expect_encode_err(&std::format!(
            r#"{{{base},"results":[{{"code":{{"text":"x"}},"effectiveDateTime":"2026-04-02"}}]}}"#
        ));
        // Radiology with YYYY-MM rejected (ips-1)
        expect_encode_err(&std::format!(
            r#"{{{base},"results":[{{"code":{{"text":"x"}},"effectiveDateTime":"2026-04","category":"imaging","valueString":"clear"}}]}}"#
        ));
        // emptyReasons on non-empty section rejected
        expect_encode_err(&std::format!(
            r#"{{{base},"problems":[{{"code":{{"text":"x"}}}}],"emptyReasons":{{"problems":"nilknown"}}}}"#
        ));
        // Comparator on SimpleQuantity (doseQuantity) rejected
        expect_encode_err(&std::format!(
            r#"{{{base},"medications":[{{"medicationCodeableConcept":{{"text":"x"}},"dosage":[{{"doseAndRate":[{{"doseQuantity":{{"value":5,"comparator":">","unit":"mg"}}}}]}}]}}]}}"#
        ));
    }

    #[test]
    fn explicit_bundle_identifier_and_timestamp_roundtrip() {
        let input = r#"{
            "identifier": { "system": "urn:ietf:rfc:3986", "value": "urn:uuid:11111111-2222-4333-8444-555555555555" },
            "timestamp": "2026-04-02T14:30:00Z",
            "patient": {
                "name": [{ "family": "Doe", "given": ["Jane"] }],
                "birthDate": "1980-05-12",
                "gender": "female"
            },
            "author": { "name": "Example Clinic" },
            "date": "2026-04-02"
        }"#;
        let (_wire, decoded) = run_roundtrip(input);
        assert!(decoded.contains("\"identifier\":{\"system\":\"urn:ietf:rfc:3986\",\"value\":\"urn:uuid:11111111-2222-4333-8444-555555555555\"}"));
        assert!(decoded.contains("\"timestamp\":\"2026-04-02T14:30:00Z\""));
        assert!(decoded.contains("\"date\":\"2026-04-02T00:00:00Z\""));
    }
}
