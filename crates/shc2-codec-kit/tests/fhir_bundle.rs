use shc2_codec_kit::fhir_bundle::*;
use shc2_codec_kit::mem::{Buf, Decimal, Mem, Pod, St};

struct TestMem {
    used: usize,
}

impl TestMem {
    fn new() -> Self {
        Self { used: 0 }
    }
}

impl Mem for TestMem {
    fn take<T: Pod>(&mut self, n: usize) -> Option<&'static mut [T]> {
        let slice = Box::leak(vec![T::default(); n].into_boxed_slice());
        self.used += n * core::mem::size_of::<T>();
        Some(slice)
    }
    fn used(&self) -> usize {
        self.used
    }
}

const VALID_SHL_KEY: &str = "dGVzdC1zaGxpbmtzLTMyLWJ5dGUta2V5LXZhbHVlLTA";

fn minimal_bundle_json() -> &'static str {
    r#"{
      "resourceType": "Bundle",
      "meta": {
        "profile": ["https://lab.smarthealth.cards/StructureDefinition/shc2-test-bundle"]
      },
      "type": "collection",
      "entry": [
        {
          "fullUrl": "resource:0",
          "resource": {
            "resourceType": "Patient",
            "id": "pat-1",
            "name": [{"family": "Doe", "given": ["Jane"]}],
            "gender": "female",
            "birthDate": "1985-01-15"
          }
        }
      ]
    }"#
}

#[test]
fn card_input_single_envelope_and_emit_helpers() {
    let mut mem = TestMem::new();
    let mut shl_pool = Buf::new(&mut mem, 256).unwrap();

    // 1. Bare FHIR Bundle MUST be rejected (strict single {bundle?, shlink?} envelope!)
    let doc_bare = JsonDoc::parse(&mut mem, minimal_bundle_json().as_bytes()).unwrap();
    let err_bare = parse_card_input(&doc_bare, doc_bare.root, &mut mem, &mut shl_pool, true)
        .err()
        .expect("bare Bundle must be rejected");
    assert_eq!(err_bare.st, St::Malformed);

    // 2. { bundle } -> CardInput::BundleOnly
    let wrapped_only = format!(r#"{{"bundle":{}}}"#, minimal_bundle_json());
    let doc_b = JsonDoc::parse(&mut mem, wrapped_only.as_bytes()).unwrap();
    let inp_b = parse_card_input(&doc_b, doc_b.root, &mut mem, &mut shl_pool, false).unwrap();
    match inp_b {
        CardInput::BundleOnly(b) => {
            assert_eq!(doc_b.get_str(b, "resourceType"), Some("Bundle"));
            assert_eq!(doc_b.get_str(b, "type"), Some("collection"));
        }
        _ => panic!("expected CardInput::BundleOnly"),
    }

    // 3. { bundle, shlink } -> CardInput::BundleAndShlink
    let both_json = format!(
        r#"{{"bundle":{},"shlink":{{"url":"https://shl.example.org/m/1","key":"{}","flag":"L","exp":1800000000,"label":"Full Chart","v":1}}}}"#,
        minimal_bundle_json(),
        VALID_SHL_KEY
    );
    let doc2 = JsonDoc::parse(&mut mem, both_json.as_bytes()).unwrap();
    let inp2 = parse_card_input(&doc2, doc2.root, &mut mem, &mut shl_pool, false).unwrap();
    let shl_parsed = match inp2 {
        CardInput::BundleAndShlink(b, shl) => {
            assert_eq!(doc2.get_str(b, "resourceType"), Some("Bundle"));
            assert!(shl.present);
            assert_eq!(shl_pool.slice_ref(shl.url), b"https://shl.example.org/m/1");
            assert_eq!(shl_pool.slice_ref(shl.flag), b"L");
            assert_eq!(shl_pool.slice_ref(shl.label), b"Full Chart");
            assert_eq!(shl.exp, 1_800_000_000);
            shl
        }
        _ => panic!("expected CardInput::BundleAndShlink"),
    };

    // 4. { shlink } only: allowed when allow_shlink_only = true, rejected when false
    let shl_only = format!(
        r#"{{"shlink":{{"url":"https://shl.example.org/m/2","key":"{}"}}}}"#,
        VALID_SHL_KEY
    );
    let doc4 = JsonDoc::parse(&mut mem, shl_only.as_bytes()).unwrap();
    let err = parse_card_input(&doc4, doc4.root, &mut mem, &mut shl_pool, false)
        .err()
        .expect("shlink-only should fail when disallowed");
    assert_eq!(err.st, St::Malformed);

    let ok4 = parse_card_input(&doc4, doc4.root, &mut mem, &mut shl_pool, true).unwrap();
    assert!(matches!(ok4, CardInput::ShlinkOnly(_)));

    // 5. wrap_decoded_card_contents & emit_card_contents_with_shl deterministic output
    let b_raw = br#"{"resourceType":"Bundle","type":"collection","entry":[]}"#;
    let s_raw = br#"{"url":"https://a.example","key":"k"}"#;
    assert_eq!(
        wrap_decoded_card_contents(&mut mem, Some(b_raw), None).unwrap(),
        br#"{"bundle":{"resourceType":"Bundle","type":"collection","entry":[]}}"#
    );
    assert_eq!(
        wrap_decoded_card_contents(&mut mem, Some(b_raw), Some(s_raw)).unwrap(),
        br#"{"bundle":{"resourceType":"Bundle","type":"collection","entry":[]},"shlink":{"url":"https://a.example","key":"k"}}"#
    );
    assert_eq!(
        wrap_decoded_card_contents(&mut mem, None, Some(s_raw)).unwrap(),
        br#"{"shlink":{"url":"https://a.example","key":"k"}}"#
    );
    assert!(wrap_decoded_card_contents(&mut mem, None, None).is_err());

    let mut out_shl = Buf::new(&mut mem, 256).unwrap();
    emit_card_contents_with_shl(&mut mem, &mut out_shl, Some(b_raw), &shl_pool, Some(&shl_parsed))
        .unwrap();
    let emitted = core::str::from_utf8(out_shl.as_slice()).unwrap();
    assert!(emitted.starts_with(r#"{"bundle":{"resourceType":"Bundle""#));
    assert!(emitted.contains(r#","shlink":{"url":"https://shl.example.org/m/1","key":""#));
    assert!(emitted.ends_with(r#""label":"Full Chart"}}"#));
}

#[test]
fn card_input_rejects_bad_roots_unknown_keys_and_duplicates() {
    let mut mem = TestMem::new();
    let mut shl_pool = Buf::new(&mut mem, 256).unwrap();

    // Non-object root
    for bad in [b"[]".as_slice(), b"123", b"\"hi\"", b"null", b"true"] {
        let doc = JsonDoc::parse(&mut mem, bad).unwrap();
        let err = parse_card_input(&doc, doc.root, &mut mem, &mut shl_pool, true)
            .err()
            .expect("non-object root must fail");
        assert_eq!(err.st, St::Malformed);
    }

    // Empty object
    let doc_empty = JsonDoc::parse(&mut mem, b"{}").unwrap();
    assert!(parse_card_input(&doc_empty, doc_empty.root, &mut mem, &mut shl_pool, true).is_err());

    // Unknown key in envelope
    let bad_env = format!(
        r#"{{"bundle":{},"extra":1}}"#,
        minimal_bundle_json()
    );
    let doc_env = JsonDoc::parse(&mut mem, bad_env.as_bytes()).unwrap();
    assert!(parse_card_input(&doc_env, doc_env.root, &mut mem, &mut shl_pool, true).is_err());

    // Non-Bundle resourceType
    let pat = r#"{"resourceType":"Patient","gender":"male"}"#;
    let doc_pat = JsonDoc::parse(&mut mem, pat.as_bytes()).unwrap();
    assert!(parse_card_input(&doc_pat, doc_pat.root, &mut mem, &mut shl_pool, true).is_err());

    // shlink placed directly inside Bundle (invalid FHIR!)
    let mixed = format!(
        r#"{{"resourceType":"Bundle","type":"collection","entry":[],"shlink":{{"url":"https://a.example","key":"{}"}}}}"#,
        VALID_SHL_KEY
    );
    let doc_mixed = JsonDoc::parse(&mut mem, mixed.as_bytes()).unwrap();
    assert!(parse_card_input(&doc_mixed, doc_mixed.root, &mut mem, &mut shl_pool, true).is_err());

    // Duplicate keys in JSON rejected at parse time
    let dup = r#"{"a":1,"a":2}"#;
    let err_dup = JsonDoc::parse(&mut mem, dup.as_bytes()).err().expect("duplicate key must fail");
    assert_eq!(err_dup.st, St::Malformed);
}

#[test]
fn domain_resource_closed_rejects_unknown_contained_meta_and_primitive_exts() {
    let mut mem = TestMem::new();
    let allowed = &["status", "code", "subject", "effectiveDateTime"];

    // Valid closed Observation
    let ok_obs = r#"{
      "resourceType": "Observation",
      "id": "obs-1",
      "meta": {
        "profile": ["https://lab.smarthealth.cards/StructureDefinition/shc2-test-obs"],
        "tag": [{"system": "https://lab.smarthealth.cards/CodeSystem/codec-provenance", "code": "codec-derived"}]
      },
      "status": "final",
      "code": {"coding": [{"system": "http://loinc.org", "code": "8480-6"}]},
      "subject": {"reference": "resource:0"},
      "effectiveDateTime": "2026-04-01"
    }"#;
    let doc = JsonDoc::parse(&mut mem, ok_obs.as_bytes()).unwrap();
    check_domain_resource_closed(&doc, doc.root, allowed, false).unwrap();
    assert!(is_codec_derived(&doc, doc.root));
    assert!(has_profile(
        &doc,
        doc.root,
        "https://lab.smarthealth.cards/StructureDefinition/shc2-test-obs"
    ));

    // Unknown top-level field
    let bad_unknown = r#"{"resourceType":"Observation","status":"final","bogus":true}"#;
    let d = JsonDoc::parse(&mut mem, bad_unknown.as_bytes()).unwrap();
    assert!(check_domain_resource_closed(&d, d.root, allowed, false).is_err());

    // Disallowed standard DomainResource fields: contained, implicitRules, language, extension, modifierExtension, text
    for bad in [
        r#"{"resourceType":"Observation","status":"final","contained":[]}"#,
        r#"{"resourceType":"Observation","status":"final","implicitRules":"http://example.org"}"#,
        r#"{"resourceType":"Observation","status":"final","language":"en"}"#,
        r#"{"resourceType":"Observation","status":"final","extension":[{"url":"http://example.org","valueString":"x"}]}"#,
        r#"{"resourceType":"Observation","status":"final","modifierExtension":[]}"#,
        r#"{"resourceType":"Observation","status":"final","text":{"status":"generated","div":"<div xmlns=\"http://www.w3.org/1999/xhtml\">hi</div>"}}"#,
    ] {
        let d = JsonDoc::parse(&mut mem, bad.as_bytes()).unwrap();
        assert!(
            check_domain_resource_closed(&d, d.root, allowed, false).is_err(),
            "should reject: {bad}"
        );
    }

    // Narrative text accepted when allow_text_generated == true, rejected if status != generated
    let ok_text = r#"{"resourceType":"Observation","status":"final","text":{"status":"generated","div":"<div xmlns=\"http://www.w3.org/1999/xhtml\">ok</div>"}}"#;
    let d = JsonDoc::parse(&mut mem, ok_text.as_bytes()).unwrap();
    check_domain_resource_closed(&d, d.root, allowed, true).unwrap();

    let bad_text_status = r#"{"resourceType":"Observation","status":"final","text":{"status":"additional","div":"<div xmlns=\"http://www.w3.org/1999/xhtml\">no</div>"}}"#;
    let d = JsonDoc::parse(&mut mem, bad_text_status.as_bytes()).unwrap();
    assert!(check_domain_resource_closed(&d, d.root, allowed, true).is_err());

    // Disallowed meta fields: versionId, lastUpdated, source, security
    for bad_meta in [
        r#"{"resourceType":"Observation","meta":{"versionId":"1"},"status":"final"}"#,
        r#"{"resourceType":"Observation","meta":{"lastUpdated":"2026-01-01T00:00:00Z"},"status":"final"}"#,
        r#"{"resourceType":"Observation","meta":{"source":"http://ehr.example"},"status":"final"}"#,
        r#"{"resourceType":"Observation","meta":{"security":[{"code":"R"}]},"status":"final"}"#,
        r#"{"resourceType":"Observation","meta":{},"status":"final"}"#,
    ] {
        let d = JsonDoc::parse(&mut mem, bad_meta.as_bytes()).unwrap();
        assert!(
            check_domain_resource_closed(&d, d.root, allowed, false).is_err(),
            "should reject meta: {bad_meta}"
        );
    }

    // Primitive extensions: _status rejected; nested _code rejected
    let bad_prim_top = r#"{"resourceType":"Observation","status":"final","_status":{"extension":[{"url":"http://example.org","valueString":"x"}]}}"#;
    let d = JsonDoc::parse(&mut mem, bad_prim_top.as_bytes()).unwrap();
    assert!(check_domain_resource_closed(&d, d.root, allowed, false).is_err());

    let bad_prim_nested = r#"{"resourceType":"Observation","status":"final","code":{"coding":[{"system":"http://loinc.org","code":"8480-6","_code":{"id":"x"}}]}}"#;
    let d = JsonDoc::parse(&mut mem, bad_prim_nested.as_bytes()).unwrap();
    assert!(check_domain_resource_closed(&d, d.root, allowed, false).is_err());

    // Whitelisted _effectiveDateTime with DAR unknown accepted!
    let dar_obs = r#"{
      "resourceType": "Observation",
      "status": "final",
      "_effectiveDateTime": {
        "extension": [
          {
            "url": "http://hl7.org/fhir/StructureDefinition/data-absent-reason",
            "valueCode": "unknown"
          }
        ]
      }
    }"#;
    let d = JsonDoc::parse(&mut mem, dar_obs.as_bytes()).unwrap();
    assert!(check_domain_resource_closed(&d, d.root, allowed, false).is_err());
    let allowed_with_dar = &["status", "code", "subject", "effectiveDateTime", "_effectiveDateTime"];
    check_domain_resource_closed(&d, d.root, allowed_with_dar, false).unwrap();
    let dar_node = d.get(d.root, "_effectiveDateTime").unwrap();
    assert!(is_dar_unknown_ext(&d, dar_node));
    check_dar_unknown_ext(&d, dar_node).unwrap();

    // Non-unknown DAR code rejected by is_dar_unknown_ext
    let bad_dar = r#"{"extension":[{"url":"http://hl7.org/fhir/StructureDefinition/data-absent-reason","valueCode":"masked"}]}"#;
    let d_bad = JsonDoc::parse(&mut mem, bad_dar.as_bytes()).unwrap();
    assert!(!is_dar_unknown_ext(&d_bad, d_bad.root));
    assert!(check_dar_unknown_ext(&d_bad, d_bad.root).is_err());
}

#[test]
fn bundle_envelope_graph_and_ref_resolution() {
    let mut mem = TestMem::new();
    let bundle_json = r#"{
      "resourceType": "Bundle",
      "id": "doc-1",
      "meta": {
        "profile": ["https://lab.smarthealth.cards/StructureDefinition/shc2-ips-bundle"]
      },
      "identifier": {
        "system": "urn:ietf:rfc:3986",
        "value": "urn:uuid:aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee"
      },
      "type": "document",
      "timestamp": "2026-04-02T00:00:00Z",
      "entry": [
        {
          "fullUrl": "urn:uuid:00000000-0000-4000-8000-000000000000",
          "resource": {
            "resourceType": "Composition",
            "id": "comp-0"
          }
        },
        {
          "fullUrl": "resource:1",
          "resource": {
            "resourceType": "Patient",
            "id": "pat-42"
          }
        },
        {
          "fullUrl": "https://ehr.example.org/fhir/Organization/org-7",
          "resource": {
            "resourceType": "Organization"
          }
        },
        {
          "fullUrl": "resource:3",
          "resource": {
            "resourceType": "Observation",
            "meta": {
              "tag": [
                {
                  "system": "https://lab.smarthealth.cards/CodeSystem/codec-provenance",
                  "code": "codec-derived"
                }
              ]
            }
          }
        }
      ]
    }"#;

    let doc = JsonDoc::parse(&mut mem, bundle_json.as_bytes()).unwrap();
    // Disallowing identifier/timestamp must fail
    assert!(parse_bundle_envelope(&doc, &mut mem, doc.root, "document", false, true).is_err());
    assert!(parse_bundle_envelope(&doc, &mut mem, doc.root, "document", true, false).is_err());
    // Wrong expected_type must fail
    assert!(parse_bundle_envelope(&doc, &mut mem, doc.root, "collection", true, true).is_err());

    let pb = parse_bundle_envelope(&doc, &mut mem, doc.root, "document", true, true).unwrap();
    assert_eq!(pb.len(), 4);
    assert_eq!(pb.full_url(&doc, 1), Some("resource:1"));
    assert_eq!(pb.resource_type(&doc, 0), Some("Composition"));

    // Resolve by urn:uuid, resource:N, https fullUrl, ResourceType/id, and trailing fullUrl path
    assert_eq!(
        pb.resolve_ref(&doc, "urn:uuid:00000000-0000-4000-8000-000000000000"),
        Some(0)
    );
    assert_eq!(pb.resolve_ref(&doc, "Composition/comp-0"), Some(0));
    assert_eq!(pb.resolve_ref(&doc, "resource:1"), Some(1));
    assert_eq!(pb.resolve_ref(&doc, "Patient/pat-42"), Some(1));
    assert_eq!(
        pb.resolve_ref(&doc, "https://ehr.example.org/fhir/Organization/org-7"),
        Some(2)
    );
    assert_eq!(pb.resolve_ref(&doc, "Organization/org-7"), Some(2));
    assert_eq!(pb.resolve_ref(&doc, "Patient/unknown"), None);
    assert_eq!(pb.resolve_ref(&doc, "Observation/pat-42"), None);

    // codec-derived detection
    assert!(!pb.entry(0).unwrap().codec_derived);
    assert!(pb.entry(3).unwrap().codec_derived);

    // Duplicate fullUrl rejected
    let dup_fu = r#"{
      "resourceType": "Bundle",
      "type": "collection",
      "entry": [
        {"fullUrl": "resource:0", "resource": {"resourceType": "Patient"}},
        {"fullUrl": "resource:0", "resource": {"resourceType": "Observation"}}
      ]
    }"#;
    let d_dup = JsonDoc::parse(&mut mem, dup_fu.as_bytes()).unwrap();
    assert!(parse_bundle_envelope(&d_dup, &mut mem, d_dup.root, "collection", false, false).is_err());

    // Disallowed Bundle keys (link, total, signature) & entry keys (search, request)
    for bad in [
        r#"{"resourceType":"Bundle","type":"collection","total":1,"entry":[{"fullUrl":"resource:0","resource":{"resourceType":"Patient"}}]}"#,
        r#"{"resourceType":"Bundle","type":"collection","link":[],"entry":[{"fullUrl":"resource:0","resource":{"resourceType":"Patient"}}]}"#,
        r#"{"resourceType":"Bundle","type":"collection","signature":{},"entry":[{"fullUrl":"resource:0","resource":{"resourceType":"Patient"}}]}"#,
        r#"{"resourceType":"Bundle","type":"collection","entry":[{"fullUrl":"resource:0","resource":{"resourceType":"Patient"},"search":{"mode":"match"}}]}"#,
        r#"{"resourceType":"Bundle","type":"collection","entry":[]}"#,
    ] {
        let d = JsonDoc::parse(&mut mem, bad.as_bytes()).unwrap();
        assert!(
            parse_bundle_envelope(&d, &mut mem, d.root, "collection", false, false).is_err(),
            "should reject bundle: {bad}"
        );
    }
}

#[test]
fn datatype_parsers_strict_validation() {
    let mut mem = TestMem::new();

    // Reference & Reference-or-DAR
    let d = JsonDoc::parse(&mut mem, br#"{"reference":"resource:1"}"#).unwrap();
    assert_eq!(parse_reference(&d, d.root).unwrap(), "resource:1");
    assert_eq!(parse_reference_or_dar(&d, d.root).unwrap(), Some("resource:1"));

    let d_disp = JsonDoc::parse(&mut mem, br#"{"reference":"resource:1","display":"Jane"}"#).unwrap();
    assert!(parse_reference(&d_disp, d_disp.root).is_err());
    assert_eq!(
        parse_reference_with_display(&d_disp, d_disp.root, 64).unwrap(),
        ("resource:1", Some("Jane"))
    );

    let d_dar = JsonDoc::parse(
        &mut mem,
        br#"{"extension":[{"url":"http://hl7.org/fhir/StructureDefinition/data-absent-reason","valueCode":"unknown"}]}"#,
    )
    .unwrap();
    assert_eq!(parse_reference_or_dar(&d_dar, d_dar.root).unwrap(), None);

    // Identifier
    let d = JsonDoc::parse(&mut mem, br#"{"system":"urn:oid:1.2.3","value":"MRN-99"}"#).unwrap();
    assert_eq!(parse_identifier(&d, d.root, 64).unwrap(), (Some("urn:oid:1.2.3"), "MRN-99"));
    let d_bad = JsonDoc::parse(&mut mem, br#"{"system":"urn:oid:1.2.3"}"#).unwrap();
    assert!(parse_identifier(&d_bad, d_bad.root, 64).is_err());

    let d_full = JsonDoc::parse(
        &mut mem,
        br#"{"use":"official","type":{"coding":[{"system":"http://terminology.hl7.org/CodeSystem/v2-0203","code":"MR"}]},"system":"http://hospital.example","value":"12345"}"#,
    )
    .unwrap();
    assert!(parse_identifier(&d_full, d_full.root, 64).is_err());
    let parsed_id = parse_identifier_full(&d_full, d_full.root, 128, true, true).unwrap();
    assert_eq!(parsed_id.use_code, Some("official"));
    assert_eq!(parsed_id.value, "12345");
    assert!(parsed_id.ident_type.is_some());

    // HumanName
    let d = JsonDoc::parse(&mut mem, br#"{"family":"Patel","given":["Asha","R."]}"#).unwrap();
    let hn = parse_human_name(&d, d.root, 64, 4).unwrap();
    assert_eq!(hn.family, Some("Patel"));
    assert_eq!(hn.given_len(), 2);
    assert_eq!(hn.given(&d, 0), Some("Asha"));
    assert_eq!(hn.given(&d, 1), Some("R."));
    assert_eq!(parse_human_name(&d, d.root, 64, 1).err().unwrap().st, St::Limit);

    let d_bad_hn = JsonDoc::parse(&mut mem, br#"{"family":"Patel","prefix":["Dr."]}"#).unwrap();
    assert!(parse_human_name(&d_bad_hn, d_bad_hn.root, 64, 4).is_err());

    // Coding (rejects version & userSelected)
    let d = JsonDoc::parse(&mut mem, br#"{"system":"http://loinc.org","code":"8480-6","display":"SBP"}"#).unwrap();
    let c = parse_coding(&d, d.root, 128).unwrap();
    assert_eq!(c.system, Some("http://loinc.org"));
    assert_eq!(c.code, Some("8480-6"));
    assert_eq!(c.display, Some("SBP"));

    let d_ver = JsonDoc::parse(&mut mem, br#"{"system":"http://loinc.org","code":"8480-6","version":"2.77"}"#).unwrap();
    assert!(parse_coding(&d_ver, d_ver.root, 128).is_err());
    let d_us = JsonDoc::parse(&mut mem, br#"{"system":"http://loinc.org","code":"8480-6","userSelected":true}"#).unwrap();
    assert!(parse_coding(&d_us, d_us.root, 128).is_err());

    // CodeableConcept & single-code CC
    let d = JsonDoc::parse(
        &mut mem,
        br#"{"coding":[{"system":"http://terminology.hl7.org/CodeSystem/condition-clinical","code":"active","display":"Active"}]}"#,
    )
    .unwrap();
    let cc = parse_codeable_concept(&d, d.root, 4, 128).unwrap();
    assert_eq!(cc.coding_len(), 1);
    assert_eq!(cc.coding(&d, 0).unwrap().code, Some("active"));
    assert_eq!(
        parse_single_code_cc(&d, d.root, "http://terminology.hl7.org/CodeSystem/condition-clinical").unwrap(),
        "active"
    );
    assert!(parse_single_code_cc(&d, d.root, "http://wrong.system").is_err());

    let d_cc_text = JsonDoc::parse(
        &mut mem,
        br#"{"coding":[{"system":"http://terminology.hl7.org/CodeSystem/condition-clinical","code":"active"}],"text":"Active"}"#,
    )
    .unwrap();
    assert!(parse_codeable_concept(&d_cc_text, d_cc_text.root, 4, 128).is_ok());
    assert!(parse_single_code_cc(&d_cc_text, d_cc_text.root, "http://terminology.hl7.org/CodeSystem/condition-clinical").is_err());

    // Period
    let d = JsonDoc::parse(&mut mem, br#"{"start":"2026-01-01","end":"2026-04-01"}"#).unwrap();
    assert_eq!(parse_period(&d, d.root).unwrap(), (Some("2026-01-01"), Some("2026-04-01")));
    let d_empty = JsonDoc::parse(&mut mem, b"{}").unwrap();
    assert!(parse_period(&d_empty, d_empty.root).is_err());

    // Annotation
    let d = JsonDoc::parse(&mut mem, br#"{"text":"Take with food"}"#).unwrap();
    assert_eq!(parse_annotation(&d, d.root, 128).unwrap(), "Take with food");
    let d_bad = JsonDoc::parse(&mut mem, br#"{"text":"hi","authorString":"Dr"}"#).unwrap();
    assert!(parse_annotation(&d_bad, d_bad.root, 128).is_err());

    // Quantity (exact decimal, zero floats!)
    let d = JsonDoc::parse(
        &mut mem,
        br#"{"value":-12.75,"comparator":"<=","unit":"D","system":"http://unitsofmeasure.org","code":"[diop]"}"#,
    )
    .unwrap();
    assert!(parse_quantity_raw(&d, d.root, false).is_err());
    let q = parse_quantity_raw(&d, d.root, true).unwrap();
    assert_eq!(q.raw_value, "-12.75");
    assert_eq!(q.decimal, Decimal { neg: true, scale: 2, mantissa: 1275 });
    assert_eq!(q.comparator, Some("<="));
    assert_eq!(q.unit, Some("D"));
    assert_eq!(q.system, Some("http://unitsofmeasure.org"));
    assert_eq!(q.code, Some("[diop]"));

    // ContactPoint
    let d = JsonDoc::parse(&mut mem, br#"{"system":"phone","value":"555-0100","use":"work"}"#).unwrap();
    let cp = parse_contact_point(&d, d.root).unwrap();
    assert_eq!(cp.system, "phone");
    assert_eq!(cp.value, "555-0100");
    assert_eq!(cp.use_code, Some("work"));
    let d_bad_cp = JsonDoc::parse(&mut mem, br#"{"system":"carrier-pigeon","value":"123"}"#).unwrap();
    assert!(parse_contact_point(&d_bad_cp, d_bad_cp.root).is_err());

    // Address
    let d = JsonDoc::parse(
        &mut mem,
        br#"{"text":"123 Main St","city":"Boston","state":"MA","postalCode":"02115","country":"US"}"#,
    )
    .unwrap();
    let addr = parse_address(&d, d.root).unwrap();
    assert_eq!(addr.city, Some("Boston"));
    assert_eq!(addr.state, Some("MA"));
    assert_eq!(addr.postal_code, Some("02115"));
    assert_eq!(addr.country, Some("US"));
    let d_bad_addr = JsonDoc::parse(&mut mem, br#"{"line":["123 Main"]}"#).unwrap();
    assert!(parse_address(&d_bad_addr, d_bad_addr.root).is_err());
}

#[test]
fn strict_integer_helpers_and_json_depth_limit() {
    let mut mem = TestMem::new();
    let d = JsonDoc::parse(&mut mem, br#"{"u":42,"neg":-7,"dec":1.5,"zero":0,"negzero":-0}"#).unwrap();
    assert_eq!(d.as_strict_u64(d.get(d.root, "u").unwrap()), Some(42));
    assert_eq!(d.as_strict_u64(d.get(d.root, "zero").unwrap()), Some(0));
    assert_eq!(d.as_strict_u64(d.get(d.root, "neg").unwrap()), None);
    assert_eq!(d.as_strict_u64(d.get(d.root, "dec").unwrap()), None);
    assert_eq!(d.as_strict_i64(d.get(d.root, "neg").unwrap()), Some(-7));
    assert_eq!(d.as_strict_i64(d.get(d.root, "negzero").unwrap()), None);
    assert_eq!(d.as_decimal(d.get(d.root, "dec").unwrap()), Some(Decimal { neg: false, scale: 1, mantissa: 15 }));

    // Excess nesting fails with St::Limit
    let mut deep = Vec::new();
    for _ in 0..40 {
        deep.push(b'[');
    }
    deep.push(b'1');
    for _ in 0..40 {
        deep.push(b']');
    }
    let err = JsonDoc::parse(&mut mem, &deep).err().expect("excess nesting must fail");
    assert_eq!(err.st, St::Limit);
}

#[test]
fn parses_real_repo_closed_profile_fixtures() {
    let manifest_dir = std::path::PathBuf::from(env!("CARGO_MANIFEST_DIR"));
    let repo_root = manifest_dir.parent().unwrap().parent().unwrap();

    let cases = [
        ("codecs/ips-full/profiles/fixtures/positive/pos-minimal-empty-urn-uuid.json", "document", true, true),
        ("codecs/ips-full/profiles/fixtures/positive/pos-comprehensive-resource-n.json", "document", true, true),
        ("codecs/bp-smbp/profiles/fixtures/positive/pos-minimal-urn-uuid.json", "collection", true, true),
        ("codecs/bp-smbp/profiles/fixtures/positive/pos-comprehensive-resource-n.json", "collection", true, true),
        ("codecs/cgm-agp/profiles/fixtures/positive/pos-minimal-urn-uuid.json", "collection", true, true),
        ("codecs/cgm-agp/profiles/fixtures/positive/pos-comprehensive-resource-n.json", "collection", true, true),
    ];

    for (rel, expected_type, allow_id, allow_ts) in cases {
        let raw = std::fs::read_to_string(repo_root.join(rel)).expect(rel);
        let wrapped = format!(r#"{{"bundle":{raw}}}"#);
        let mut mem = TestMem::new();
        let mut shl_pool = Buf::new(&mut mem, 64).unwrap();
        let doc = JsonDoc::parse(&mut mem, wrapped.as_bytes()).expect(rel);
        let b_node = match parse_card_input(&doc, doc.root, &mut mem, &mut shl_pool, false).expect(rel) {
            CardInput::BundleOnly(b) => b,
            _ => panic!("expected BundleOnly for {rel}"),
        };
        let pb = parse_bundle_envelope(&doc, &mut mem, b_node, expected_type, allow_id, allow_ts).expect(rel);
        assert!(!pb.is_empty(), "empty bundle in {rel}");
        // Every entry's fullUrl must resolve back to its exact index
        for e in pb.entries() {
            let fu = doc.str_from_ref(e.full_url);
            assert_eq!(pb.resolve_ref(&doc, fu), Some(e.index as usize), "failed resolving {fu} in {rel}");
        }
    }
}
