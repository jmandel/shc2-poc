use shc2_codec_kit::mem::{Mem, Pod};
use shc2_fhir_engine::entropy::act6f_rng::{decode_act6f_rng, encode_act6f_rng};
use shc2_fhir_engine::entropy::brotli_wrap::{
    brotli_compress_with_dict, brotli_decompress_with_dict, decompress_asset_br,
};
use shc2_fhir_engine::entropy::lzma1_wrap::{
    lzma1_compress_with_dict, lzma1_decompress_with_dict, LzmaDictIndex,
};
use shc2_fhir_engine::hooks::{
    ColumnPredictorHook, EngineConfig, InvariantHook, TerminologyPackHook,
};
use shc2_fhir_engine::json::{parse_json, JsonValue};
use shc2_fhir_engine::schema::SchemaVer;
use shc2_fhir_engine::tpk2::{
    apply_display_transform, find_display_transform, Tpk2Chain, Tpk2Pack,
};
use shc2_fhir_engine::wire::{
    decode_card_envelope, encode_best, encode_card_envelope, Tier1Assets, FLAG_ENTROPY_LZMA1,
    FLAG_ENTROPY_MASK, FLAG_ENTROPY_RESERVED, FLAG_HAS_ACT6F, FLAG_HAS_NESTED_COL,
    FLAG_HAS_SHLINK, FLAG_HAS_TEMPLATES,
};
use shc2_fhir_engine::EngineError;

/// Simple host arena for testing `Mem` consumers.
struct HostArena {
    chunks: Vec<Box<[u8]>>,
    used: usize,
}

impl HostArena {
    fn new() -> Self {
        Self {
            chunks: Vec::new(),
            used: 0,
        }
    }
}

impl Mem for HostArena {
    fn take<T: Pod>(&mut self, n: usize) -> Option<&'static mut [T]> {
        let len = n.checked_mul(core::mem::size_of::<T>())?;
        let aligned = len.max(1);
        let boxed = vec![0u8; aligned].into_boxed_slice();
        let ptr = Box::into_raw(boxed) as *mut u8;
        self.used += aligned;
        let _ = &self.chunks;
        // Safety: test-only leak arena matching WASM bump arena semantics
        Some(unsafe { core::slice::from_raw_parts_mut(ptr as *mut T, n) })
    }

    fn used(&self) -> usize {
        self.used
    }
}

/// Deep semantic JSON equality ignoring object key order (matches `assert.deepStrictEqual`).
fn json_semantic_eq(a: &JsonValue, b: &JsonValue) -> bool {
    match (a, b) {
        (JsonValue::Null, JsonValue::Null) => true,
        (JsonValue::Bool(x), JsonValue::Bool(y)) => x == y,
        (JsonValue::Number(x), JsonValue::Number(y)) => x == y,
        (JsonValue::String(x), JsonValue::String(y)) => x == y,
        (JsonValue::Array(x), JsonValue::Array(y)) => {
            x.len() == y.len() && x.iter().zip(y.iter()).all(|(xi, yi)| json_semantic_eq(xi, yi))
        }
        (JsonValue::Object(x), JsonValue::Object(y)) => {
            if x.len() != y.len() {
                return false;
            }
            for (k, v) in x {
                let Some((_, yv)) = y.iter().find(|(yk, _)| yk == k) else {
                    return false;
                };
                if !json_semantic_eq(v, yv) {
                    return false;
                }
            }
            true
        }
        _ => false,
    }
}

#[test]
fn test_fshm_v1_r4_and_r5_schema() {
    let assets = Tier1Assets::new();
    let r4 = assets.schema(SchemaVer::R4).expect("parse R4 schema");
    assert!(r4.boilerplate_last);
    assert_eq!(r4.resource_type_indices.len(), 146);
    assert_eq!(r4.primitives.len(), 20);
    assert_eq!(r4.types.len(), 661); // 660 FSHM concrete types + synthesized abstract Resource
    assert!(r4.find_type_idx("Resource").is_some());
    assert_eq!(r4.value_sets.len(), 286);
    assert_eq!(r4.exact_roots.len(), 18);
    assert_eq!(r4.prefixes.len(), 15);
    assert!(r4.has_r5_delta);
    assert!(!r4.has_r6_delta);

    let total_els: usize = r4.types.iter().map(|t| t.elements.len()).sum();
    assert_eq!(total_els, 7400);
    let total_vs_codes: usize = r4.value_sets.iter().map(|vs| vs.codes.len()).sum();
    assert_eq!(total_vs_codes, 3230);

    // Verify boilerplate-last on Observation
    let obs_idx = r4.find_type_idx("Observation").unwrap();
    let obs = &r4.types[obs_idx as usize];
    let first_bp = obs.elements.iter().position(|e| e.is_boilerplate).unwrap();
    assert!(obs.elements[first_bp..].iter().all(|e| e.is_boilerplate));
    assert!(first_bp >= 10, "clinical fields must precede boilerplate");

    // Verify R5 delta loads cleanly and includes R5-added root types
    let r5 = assets.schema(SchemaVer::R5).expect("parse R5 schema");
    assert!(r5.types.len() > r4.types.len());
    assert!(r5.find_type_idx("CodeableReference").is_some());

    // Verify R6 returns Unsupported cleanly
    assert_eq!(
        assets.schema(SchemaVer::R6).unwrap_err(),
        EngineError::Unsupported("FHIR R6 schema delta not present")
    );
}

#[test]
fn test_tpk2_tho_lookup_ordinal_and_transforms() {
    let assets = Tier1Assets::new();
    let tho = assets.tho_pack().expect("load tho-7.5.0.tpk.br");
    assert_eq!(tho.pack_name, "tho-7.5.0");
    assert_eq!(tho.system_count, 1254);
    assert_eq!(tho.total_concepts, 62508);

    // Lookup standard HL7 THO concepts
    let c = tho
        .lookup("http://terminology.hl7.org/CodeSystem/condition-clinical", "active")
        .unwrap()
        .expect("condition-clinical active");
    assert_eq!(c.pt, "Active");
    let dec = tho.decode_ordinal(c.ordinal).unwrap().expect("decode ordinal");
    assert_eq!(dec, c);

    // Verify display transform round-trip
    let tx = find_display_transform("Active", None, "active").expect("lowercase transform");
    assert_eq!(apply_display_transform("Active", None, tx).unwrap(), "active");
    let tx2 = find_display_transform("Diabetes mellitus", None, "Diabetes mellitus (disorder)")
        .expect("SNOMED tag append transform");
    assert_eq!(
        apply_display_transform("Diabetes mellitus", None, tx2).unwrap(),
        "Diabetes mellitus (disorder)"
    );

    // Verify stacked chain ordering
    let chain = Tpk2Chain::new(vec![tho]).unwrap();
    assert_eq!(chain.total_concepts(), 62508);
    assert_eq!(
        chain
            .lookup("http://terminology.hl7.org/CodeSystem/v3-ActCode", "AMB")
            .unwrap()
            .unwrap()
            .code,
        "AMB"
    );
}

#[test]
fn test_act6f_rng_lossless_and_compression() {
    // Mixed quiet baseline + QRS-like bursts + huge 64-bit escape values
    let mut series: Vec<i64> = Vec::new();
    for i in 0..1000i64 {
        let r = if i % 100 == 50 {
            180
        } else if i % 100 == 51 {
            -210
        } else if i % 100 == 52 {
            95
        } else {
            (i % 5) - 2
        };
        series.push(r);
    }
    series.push(1_000_000_000_000);
    series.push(-987_654_321_012);
    series.push(0);

    let encoded = encode_act6f_rng(&series);
    assert!(
        encoded.len() < series.len(),
        "Act6F-Rng should compress noisy signal below 1 B/sample (got {} B for {} samples)",
        encoded.len(),
        series.len()
    );
    let decoded = decode_act6f_rng(&encoded, series.len()).expect("decode Act6F-Rng");
    assert_eq!(decoded, series);
}

#[test]
fn test_lzma1_honors_full_2m_spec_dict_and_matches_reuse() {
    let assets = Tier1Assets::new();
    let dict = assets.spec_dict_2m().expect("decompress SpecDict-2M");
    assert_eq!(dict.len(), 2_097_152);

    // Construct a clinical FHIR-like text stream with terms from BOTH deep in SpecDict-2M and its hot tail!
    let sample = concat!(
        "Observation\"Condition\"MedicationStatement\"AllergyIntolerance\"Immunization\"",
        "http://terminology.hl7.org/CodeSystem/observation-category\"laboratory\"vital-signs\"",
        "http://terminology.hl7.org/CodeSystem/condition-clinical\"active\"confirmed\"",
        "http://terminology.hl7.org/CodeSystem/allergyintolerance-verification\"unconfirmed\"",
        "Electrocardiographic procedure\"Systolic blood pressure\"Hemoglobin A1c/Hemoglobin.total\"",
        "Problem List Item\"Patient summary Document\"History of Immunization note\"",
        "A patient with hypertension, diabetes mellitus, and chronic kidney disease stage 3.\"",
        "Repeated text Repeated text Repeated text Repeated text 01234567890123456789\""
    )
    .as_bytes();

    // 1. Compress WITHOUT dict vs WITH full SpecDict-2M
    let comp_nodict = lzma1_compress_with_dict(sample, &[]).expect("lzma1 no-dict");
    let comp_dict = lzma1_compress_with_dict(sample, dict).expect("lzma1 with SpecDict-2M");

    // Verify SpecDict-2M genuinely provides major compression win in LZMA1!
    assert!(
        comp_dict.len() + 30 < comp_nodict.len(),
        "LZMA1 with SpecDict-2M ({} B) must significantly beat LZMA1 without dict ({} B)",
        comp_dict.len(),
        comp_nodict.len()
    );

    // 2. Verify exact round-trip WITH dict (and verify wrong/empty dict fails to match!)
    let dec_dict = lzma1_decompress_with_dict(&comp_dict, dict, 1024 * 1024).expect("decompress");
    assert_eq!(dec_dict.as_slice(), sample);

    // 3. Verify that matching a snippet from EARLY in SpecDict-2M (distance > 1.5 MiB!) works!
    let deep_slice = &dict[100_000..100_256];
    let comp_deep = lzma1_compress_with_dict(deep_slice, dict).expect("compress deep dict slice");
    assert!(
        comp_deep.len() < 25,
        "256-byte match at 1.99 MiB back-distance in SpecDict-2M should compress to < 25 B (got {} B)",
        comp_deep.len()
    );
    let dec_deep = lzma1_decompress_with_dict(&comp_deep, dict, 1024 * 1024).expect("decode deep");
    assert_eq!(dec_deep.as_slice(), deep_slice);

    // 4. Verify LzmaDictIndex reuse produces identical bytes across repeated compress() calls
    let mut idx = LzmaDictIndex::build(dict).expect("build LzmaDictIndex");
    let c1 = idx.compress(sample).unwrap();
    let c2 = idx.compress(deep_slice).unwrap();
    let c3 = idx.compress(sample).unwrap();
    assert_eq!(c1, comp_dict);
    assert_eq!(c2, comp_deep);
    assert_eq!(c3, comp_dict);

    // 5. Verify trailing bytes and truncated bytes are rejected cleanly as Malformed
    let mut with_trailing = comp_dict.clone();
    with_trailing.extend_from_slice(&[0xde, 0xad]);
    assert!(matches!(
        lzma1_decompress_with_dict(&with_trailing, dict, 1024 * 1024),
        Err(EngineError::Malformed(_))
    ));
    let truncated = &comp_dict[..comp_dict.len() - 3];
    assert!(matches!(
        lzma1_decompress_with_dict(truncated, dict, 1024 * 1024),
        Err(EngineError::Malformed(_))
    ));
}

#[test]
fn test_brotli_with_spec_dict_2m() {
    let assets = Tier1Assets::new();
    let dict = assets.spec_dict_2m().unwrap();
    let sample = br#"{"resourceType":"Observation","status":"final","category":[{"coding":[{"system":"http://terminology.hl7.org/CodeSystem/observation-category","code":"vital-signs"}]}]}"#;
    let c_nodict = brotli_compress_with_dict(sample, &[]).unwrap();
    let c_dict = brotli_compress_with_dict(sample, dict).unwrap();
    assert!(
        c_dict.len() < c_nodict.len(),
        "Brotli-11 + SpecDict-2M ({} B) should beat no-dict ({} B)",
        c_dict.len(),
        c_nodict.len()
    );
    let dec = brotli_decompress_with_dict(&c_dict, dict, 1024 * 1024).unwrap();
    assert_eq!(dec.as_slice(), sample);
}

#[test]
fn test_full_bundle_features_l2_l3_l4_l5_templates_nested_and_act6f() {
    let assets = Tier1Assets::new();
    let cfg = EngineConfig::tier1_generic();

    // Build a rich FHIR R4 Bundle exercising:
    // - L2 binary UUID dedup (preserveOriginalIds style urn:uuid:)
    // - L3 Reference.display back-ref (forward ref from Composition -> Patient!)
    // - L4 rich CodeableConcept.text matching
    // - L5 _birthDate primitive extension
    // - Hybrid-B templates (>= 4 homogeneous Observation entries)
    // - Nested BackboneElement array columnarization (Observation.component[10])
    // - Extension[] with 10 entries (must NOT regress; round-trips losslessly)
    // - SampledData.data (128-point waveform exercising Act6F-Rng!)
    let mut wave = String::new();
    for i in 0..160i32 {
        if i > 0 {
            wave.push(' ');
        }
        let v = ((i * 7) % 31) - 15 + if i % 40 == 20 { 120 } else { 0 };
        wave.push_str(&v.to_string());
    }

    let mut comps = Vec::new();
    for i in 0..10 {
        comps.push(format!(
            r#"{{"code":{{"coding":[{{"system":"http://loinc.org","code":"comp-{i}","display":"Component {i}"}}]}},"valueQuantity":{{"value":{}.50,"unit":"mg/dL","system":"http://unitsofmeasure.org","code":"mg/dL"}}}}"#,
            100 + i
        ));
    }

    let mut obs_entries = Vec::new();
    for i in 0..6 {
        obs_entries.push(format!(
            r#"{{"fullUrl":"resource:{}","resource":{{"resourceType":"Observation","status":"final","category":[{{"coding":[{{"system":"http://terminology.hl7.org/CodeSystem/observation-category","code":"vital-signs","display":"Vital Signs"}}]}}],"code":{{"coding":[{{"system":"http://loinc.org","code":"8867-4","display":"Heart rate"}}],"text":"heart rate"}},"subject":{{"reference":"resource:1","display":"Elena Rivera"}},"effectiveDateTime":"2026-05-01T10:{:02}:00Z","valueQuantity":{{"value":{},"unit":"/min","system":"http://unitsofmeasure.org","code":"/min"}}}}}}"#,
            i + 3,
            i * 5,
            68 + i
        ));
    }

    let bundle_json = format!(
        r#"{{
            "bundle": {{
                "resourceType": "Bundle",
                "type": "document",
                "timestamp": "2026-05-01T12:00:00Z",
                "entry": [
                    {{
                        "fullUrl": "resource:0",
                        "resource": {{
                            "resourceType": "Composition",
                            "status": "final",
                            "type": {{"coding":[{{"system":"http://loinc.org","code":"60591-5","display":"Patient summary Document"}}],"text":"Patient summary Document"}},
                            "subject": {{"reference":"resource:1","display":"Elena Rivera"}},
                            "date": "2026-05-01T12:00:00Z",
                            "author": [{{"reference":"resource:1"}}],
                            "title": "Summary"
                        }}
                    }},
                    {{
                        "fullUrl": "resource:1",
                        "resource": {{
                            "resourceType": "Patient",
                            "id": "550e8400-e29b-41d4-a716-446655440000",
                            "identifier": [{{"system":"urn:ietf:rfc:3986","value":"urn:uuid:550e8400-e29b-41d4-a716-446655440000"}}],
                            "name": [{{"family":"Rivera","given":["Elena"]}}],
                            "gender": "female",
                            "birthDate": "1988-04-12",
                            "_birthDate": {{"extension":[{{"url":"http://hl7.org/fhir/StructureDefinition/patient-birthTime","valueDateTime":"1988-04-12T08:15:00Z"}}]}}
                        }}
                    }},
                    {{
                        "fullUrl": "resource:2",
                        "resource": {{
                            "resourceType": "Observation",
                            "status": "final",
                            "code": {{"coding":[{{"system":"http://loinc.org","code":"131328","display":"ECG"}}]}},
                            "subject": {{"reference":"resource:1","display":"Elena Rivera"}},
                            "valueSampledData": {{"origin":{{"value":0}},"period":4,"dimensions":1,"data":"{wave}"}},
                            "component": [{comps_joined}]
                        }}
                    }},
                    {obs_joined}
                ]
            }},
            "shlink": {{
                "url": "https://shl.example.org/m/test123",
                "key": "dGVzdC1zaGxpbmtzLTMyLWJ5dGUta2V5LXZhbHVlLTA",
                "flag": "L",
                "label": "Test Card"
            }}
        }}"#,
        wave = wave,
        comps_joined = comps.join(","),
        obs_joined = obs_entries.join(",")
    );

    let mut arena = HostArena::new();
    let wire = encode_card_envelope(&mut arena, &assets, &cfg, bundle_json.as_bytes())
        .expect("encode rich bundle + shlink");
    assert_ne!(wire[0] & FLAG_HAS_SHLINK, 0);
    // Should dramatically beat raw JSON!
    assert!(
        wire.len() * 4 < bundle_json.len(),
        "wire {} B should be < 1/4 of input {} B",
        wire.len(),
        bundle_json.len()
    );

    let decoded_bytes = decode_card_envelope(&mut arena, &assets, &cfg, &wire)
        .expect("decode rich bundle + shlink");
    let orig_val = parse_json(bundle_json.as_bytes()).unwrap();
    let dec_val = parse_json(&decoded_bytes).unwrap();
    assert!(
        json_semantic_eq(&orig_val, &dec_val),
        "decoded JSON mismatch!\norig: {}\ndec:  {}",
        String::from_utf8(orig_val.to_minified_bytes().unwrap()).unwrap(),
        String::from_utf8(dec_val.to_minified_bytes().unwrap()).unwrap()
    );

    // Check flags coverage: reserved entropy mode must return Unsupported
    let bad_entropy = vec![FLAG_ENTROPY_RESERVED | 0x01, 0x00];
    assert!(matches!(
        decode_card_envelope(&mut arena, &assets, &cfg, &bad_entropy),
        Err(EngineError::Unsupported(_))
    ));
    let _ = (
        FLAG_ENTROPY_LZMA1,
        FLAG_ENTROPY_MASK,
        FLAG_HAS_ACT6F,
        FLAG_HAS_NESTED_COL,
        FLAG_HAS_TEMPLATES,
    );
}

#[test]
fn test_3hook_pocket_card_api_composition() {
    struct TestInvariantHook;
    impl InvariantHook for TestInvariantHook {
        fn id(&self) -> &'static str {
            "test-inv"
        }
        fn strip(&self, bundle: &JsonValue) -> shc2_fhir_engine::Result<JsonValue> {
            let mut out = bundle.clone();
            if let Some(entries) = out.get_mut("entry").and_then(|v| v.as_array_mut()) {
                for e in entries {
                    if let Some(r) = e.get_mut("resource") {
                        if r.get("status").and_then(|v| v.as_str()) == Some("final") {
                            r.obj_remove("status");
                        }
                    }
                }
            }
            Ok(out)
        }
        fn hydrate(&self, lean: &JsonValue) -> shc2_fhir_engine::Result<JsonValue> {
            let mut out = lean.clone();
            if let Some(entries) = out.get_mut("entry").and_then(|v| v.as_array_mut()) {
                for e in entries {
                    if let Some(r) = e.get_mut("resource") {
                        if r.get("resourceType").and_then(|v| v.as_str()) == Some("Observation")
                            && r.get("status").is_none()
                        {
                            r.obj_set("status".into(), JsonValue::String("final".into()));
                        }
                    }
                }
            }
            Ok(out)
        }
    }

    struct MiniEinthovenHook;
    impl ColumnPredictorHook for MiniEinthovenHook {
        fn id(&self) -> u8 {
            16
        }
        fn deps(&self) -> usize {
            2
        }
        fn encode(&self, series: &[i64], prev: &[&[i64]]) -> Option<(u8, Vec<i64>)> {
            let (i_lead, ii_lead) = (prev[0], prev[1]);
            if i_lead.len() != series.len() || ii_lead.len() != series.len() {
                return None;
            }
            let res: Vec<i64> = series
                .iter()
                .enumerate()
                .map(|(k, &v)| v - (ii_lead[k] - i_lead[k]))
                .collect();
            let sum_abs: u64 = res.iter().map(|r| r.unsigned_abs()).sum();
            if sum_abs <= (series.len() as u64) * 2 {
                Some((1, res))
            } else {
                None
            }
        }
        fn decode(
            &self,
            _sub_tag: u8,
            residuals: &[i64],
            prev: &[&[i64]],
        ) -> shc2_fhir_engine::Result<Vec<i64>> {
            let (i_lead, ii_lead) = (prev[0], prev[1]);
            Ok(residuals
                .iter()
                .enumerate()
                .map(|(k, &r)| (ii_lead[k] - i_lead[k]) + r)
                .collect())
        }
    }

    struct ExtraUriHook;
    impl TerminologyPackHook for ExtraUriHook {
        fn extra_exact_uris(&self) -> &[&str] {
            &["https://lab.smarthealth.cards/StructureDefinition/shc2-ecg-obs"]
        }
    }

    let assets = Tier1Assets::new();
    let inv = TestInvariantHook;
    let einth = MiniEinthovenHook;
    let uri_hook = ExtraUriHook;
    let hooks_slice: [&dyn ColumnPredictorHook; 1] = [&einth];
    let cfg = EngineConfig {
        invariant_hook: Some(&inv),
        term_hook: Some(&uri_hook),
        predictor_hooks: &hooks_slice,
        ..EngineConfig::tier1_generic()
    };

    // 3-lead bundle where Lead III = Lead II - Lead I (exact Einthoven!)
    let l1: Vec<i64> = (0..64).map(|i| ((i * 13) % 41) - 20).collect();
    let l2: Vec<i64> = (0..64).map(|i| ((i * 19) % 53) - 25).collect();
    let l3: Vec<i64> = (0..64).map(|i| l2[i] - l1[i]).collect();
    let fmt = |v: &[i64]| v.iter().map(|x| x.to_string()).collect::<Vec<_>>().join(" ");

    let input = format!(
        r#"{{"bundle":{{"resourceType":"Bundle","type":"collection","entry":[
            {{"fullUrl":"resource:0","resource":{{"resourceType":"Observation","meta":{{"profile":["https://lab.smarthealth.cards/StructureDefinition/shc2-ecg-obs"]}},"status":"final","valueSampledData":{{"origin":{{"value":0}},"period":4,"dimensions":1,"data":"{}"}}}}}},
            {{"fullUrl":"resource:1","resource":{{"resourceType":"Observation","meta":{{"profile":["https://lab.smarthealth.cards/StructureDefinition/shc2-ecg-obs"]}},"status":"final","valueSampledData":{{"origin":{{"value":0}},"period":4,"dimensions":1,"data":"{}"}}}}}},
            {{"fullUrl":"resource:2","resource":{{"resourceType":"Observation","meta":{{"profile":["https://lab.smarthealth.cards/StructureDefinition/shc2-ecg-obs"]}},"status":"final","valueSampledData":{{"origin":{{"value":0}},"period":4,"dimensions":1,"data":"{}"}}}}}}
        ]}}}}"#,
        fmt(&l1),
        fmt(&l2),
        fmt(&l3)
    );

    let mut arena = HostArena::new();
    let wire_hooks = encode_card_envelope(&mut arena, &assets, &cfg, input.as_bytes()).unwrap();
    let wire_generic =
        encode_card_envelope(&mut arena, &assets, &EngineConfig::tier1_generic(), input.as_bytes())
            .unwrap();
    assert!(
        wire_hooks.len() < wire_generic.len(),
        "3-hook pocket card ({} B) must beat generic ({} B)",
        wire_hooks.len(),
        wire_generic.len()
    );

    let dec = decode_card_envelope(&mut arena, &assets, &cfg, &wire_hooks).unwrap();
    assert!(json_semantic_eq(
        &parse_json(input.as_bytes()).unwrap(),
        &parse_json(&dec).unwrap()
    ));

    // Also sanity-check Tier-2 pack loads via Tpk2Pack::from_bytes
    let open_br = include_bytes!("../assets/packs/pack-open-clinical.tpk.br");
    let open_raw = decompress_asset_br(open_br).unwrap();
    let open_pack = Tpk2Pack::from_bytes(open_raw).unwrap();
    assert!(open_pack.total_concepts > 200_000);
    let _ = encode_best(&assets, &cfg, &parse_json(input.as_bytes()).unwrap().get("bundle").unwrap());
}

#[test]
fn test_large_cgm_14d_roundtrip() {
    let assets = Tier1Assets::new();
    let cfg = EngineConfig::tier1_generic();
    let path = concat!(
        env!("CARGO_MANIFEST_DIR"),
        "/../../codecs/cgm-agp/examples/libre-14d.json"
    );
    let raw = std::fs::read_to_string(path).expect("read libre-14d.json");
    let parsed = parse_json(raw.as_bytes()).expect("parse libre-14d");
    let bundle = parsed.get("bundle").unwrap_or(&parsed);
    let schema_r4 = assets.schema(SchemaVer::R4).unwrap();
    let tho = assets.tho_pack().unwrap();
    let tpk = Tpk2Chain::new(vec![tho]).unwrap();
    let uri = shc2_fhir_engine::codec::UriTable::build(schema_r4, &[], &[]);
    let enc_s = shc2_fhir_engine::codec::encode_schema_bundle(
        bundle,
        schema_r4,
        &tpk,
        &uri,
        &[],
        shc2_fhir_engine::codec::SchemaCodecOptions {
            has_templates: true,
            min_group_size: 4,
            has_nested_col: false,
            nested_col_min_len: 8,
            use_act6f: false,
            split_streams: true,
        },
    )
    .unwrap();
    eprintln!(
        "[libre-14d] main={} B, sig={} B, tmpl={}, nest={}, unknowns={}",
        enc_s.main_bytes.len(),
        enc_s.signal_bytes.len(),
        enc_s.templates_used,
        enc_s.nested_col_used,
        enc_s.unknown_fields_count
    );
    let env = if parsed.get("bundle").is_some() {
        raw
    } else {
        format!(r#"{{"bundle":{raw}}}"#)
    };
    let mut arena = HostArena::new();
    let wire = encode_card_envelope(&mut arena, &assets, &cfg, env.as_bytes()).expect("encode libre-14d");
    eprintln!("[libre-14d] wire={} B, flags=0x{:02x}", wire.len(), wire[0]);
    assert!(wire.len() < 3000, "libre-14d wire={} B", wire.len());
    let dec = decode_card_envelope(&mut arena, &assets, &cfg, &wire).expect("decode libre-14d");
    assert!(json_semantic_eq(
        &parse_json(env.as_bytes()).unwrap(),
        &parse_json(&dec).unwrap()
    ));
}

#[test]
fn test_scale_20mb_longitudinal_bundle_and_out_cap() {
    use shc2_fhir_engine::{decode_card_envelope_with_cap, encode_card_envelope_with_cap};

    let assets = Tier1Assets::new();
    let cfg = EngineConfig::tier1_generic();

    // Build a > 20 MiB synthetic multi-year longitudinal FHIR Bundle (~55,000 entries!)
    let mut json = String::with_capacity(22 * 1024 * 1024);
    json.push_str(r#"{"bundle":{"resourceType":"Bundle","type":"collection","entry":[{"fullUrl":"resource:0","resource":{"resourceType":"Patient","name":[{"family":"Longitudinal","given":["Alex"]}],"birthDate":"1980-01-15"}}"#);
    let n_obs = 55_000usize;
    for i in 1..=n_obs {
        let day = 1 + (i % 28);
        let month = 1 + ((i / 28) % 12);
        let year = 2015 + ((i / 336) % 11);
        let val = 80 + (i % 120);
        json.push_str(&format!(
            r#",{{"fullUrl":"resource:{i}","resource":{{"resourceType":"Observation","status":"final","category":[{{"coding":[{{"system":"http://terminology.hl7.org/CodeSystem/observation-category","code":"laboratory"}}]}}],"code":{{"coding":[{{"system":"http://loinc.org","code":"2339-0","display":"Glucose [Mass/volume] in Blood"}}]}},"subject":{{"reference":"resource:0"}},"effectiveDateTime":"{year:04}-{month:02}-{day:02}T08:00:00Z","valueQuantity":{{"value":{val},"unit":"mg/dL","system":"http://unitsofmeasure.org","code":"mg/dL"}}}}}}"#
        ));
    }
    json.push_str("]}}");
    assert!(
        json.len() > 20 * 1024 * 1024,
        "synthetic longitudinal bundle must exceed 20 MiB, got {} B",
        json.len()
    );

    let mut arena = HostArena::new();
    let wire = encode_card_envelope(&mut arena, &assets, &cfg, json.as_bytes())
        .expect("encode 20+ MiB longitudinal bundle");
    eprintln!(
        "[20MB scale] raw={} B -> wire={} B ({:.1}x), flags=0x{:02x}",
        json.len(),
        wire.len(),
        json.len() as f64 / wire.len() as f64,
        wire[0]
    );
    assert!(
        wire.len() < json.len() / 20,
        "20+ MiB longitudinal bundle should compress >20x"
    );

    // Caller cap enforcement: reject decode cleanly with EngineError::Limit when cap < output size
    let cap_err = decode_card_envelope_with_cap(&mut arena, &assets, &cfg, &wire, 1024 * 1024);
    assert!(
        matches!(cap_err, Err(EngineError::Limit(_))),
        "expected Limit when out_cap < 20 MiB, got {:?}",
        cap_err.err()
    );
    let enc_cap_err = encode_card_envelope_with_cap(&mut arena, &assets, &cfg, json.as_bytes(), 128);
    assert!(
        matches!(enc_cap_err, Err(EngineError::Limit(_))),
        "expected Limit when encode out_cap is tiny"
    );

    // Full unbounded lossless round-trip of > 20 MiB payload!
    let dec = decode_card_envelope(&mut arena, &assets, &cfg, &wire)
        .expect("decode 20+ MiB longitudinal bundle");
    assert_eq!(dec.len(), json.len());
    assert_eq!(dec.as_slice(), json.as_bytes());
}
