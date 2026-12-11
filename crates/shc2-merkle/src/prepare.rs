//! Optional issuer-side FHIR bundle preparation (`prepare()`).
//!
//! Strictly gated behind `#[cfg(feature = "encode")]` so decoder-only builds pay `0 B`.
//! `shc2-merkle` itself is 100% verbatim-lossless by construction; `prepare()` is an explicit,
//! opt-in issuer-side normalization step applied *before* encoding when an issuer wants smaller
//! cards by normalizing internal bundle references, stripping redundant resource IDs, empty
//! `meta` objects, or auto-generated narratives.

use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};
use std::collections::{BTreeMap, BTreeSet};

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum RefRewriteMode {
    /// Leave all `fullUrl`s and `Reference.reference` values untouched.
    Preserve,
    /// Rewrite internal `urn:uuid:*`, `http(s)://.../Type/id`, and `Type/id` references
    /// to `resource:0`..`resource:N-1` and drop the rewritten `entry.fullUrl`.
    #[serde(alias = "resource_index")]
    ResourceIndex,
}

impl Default for RefRewriteMode {
    fn default() -> Self {
        Self::ResourceIndex
    }
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct PreparePolicy {
    /// How to handle internal bundle references (`preserve` or `resourceIndex`).
    pub refs: RefRewriteMode,
    /// Strip `resource.id` on bundle entries (except types in `keep_ids_for`, and when
    /// `refs == Preserve`, any ID still referenced via `ResourceType/id`).
    #[serde(alias = "strip_ids")]
    pub strip_ids: bool,
    /// FHIR `resourceType` names whose `resource.id` MUST be preserved even if `strip_ids` is true.
    #[serde(alias = "keep_ids_for")]
    pub keep_ids_for: Vec<String>,
    /// Strip empty `meta: {}` objects from Bundle and entry resources.
    #[serde(alias = "strip_empty_meta")]
    pub strip_empty_meta: bool,
    /// Strip `resource.text` narratives ONLY when `text.status == "generated"`.
    #[serde(alias = "strip_generated_narratives")]
    pub strip_generated_narratives: bool,
}

impl Default for PreparePolicy {
    fn default() -> Self {
        Self::compact()
    }
}

impl PreparePolicy {
    /// Default compact issuer preparation policy (resource-index refs + strip IDs/empty meta/generated narratives).
    pub fn compact() -> Self {
        Self {
            refs: RefRewriteMode::ResourceIndex,
            strip_ids: true,
            keep_ids_for: Vec::new(),
            strip_empty_meta: true,
            strip_generated_narratives: true,
        }
    }

    /// Strict verbatim no-op policy (preserves every byte of the input bundle).
    pub fn verbatim() -> Self {
        Self {
            refs: RefRewriteMode::Preserve,
            strip_ids: false,
            keep_ids_for: Vec::new(),
            strip_empty_meta: false,
            strip_generated_narratives: false,
        }
    }
}

/// Summary statistics returned by `prepare_with_stats`.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PrepareStats {
    pub refs_rewritten: usize,
    pub full_urls_dropped: usize,
    pub ids_stripped: usize,
    pub empty_metas_stripped: usize,
    pub narratives_stripped: usize,
}

/// Prepare a FHIR `Bundle` (or SHC2 envelope `{"bundle": <Bundle>, ...}`) according to `policy`.
///
/// Guarantees:
/// - **Idempotent**: `prepare(&prepare(doc, policy), policy) == prepare(doc, policy)`
/// - **Reference-integrity preserving**: every internal reference resolves to the exact same target entry;
///   external references and `#contained` fragment references are never altered.
pub fn prepare(doc: &Value, policy: &PreparePolicy) -> Value {
    prepare_with_stats(doc, policy).0
}

/// Same as `prepare`, also returning exact transformation counts (`PrepareStats`).
pub fn prepare_with_stats(doc: &Value, policy: &PreparePolicy) -> (Value, PrepareStats) {
    let mut out = doc.clone();
    let mut stats = PrepareStats::default();

    if let Some(obj) = out.as_object_mut() {
        if !obj.contains_key("resourceType") && obj.get("bundle").is_some_and(Value::is_object) {
            if let Some(b) = obj.get_mut("bundle") {
                prepare_bundle_in_place(b, policy, &mut stats);
            }
            return (out, stats);
        }
    }
    prepare_bundle_in_place(&mut out, policy, &mut stats);
    (out, stats)
}

fn prepare_bundle_in_place(bundle: &mut Value, policy: &PreparePolicy, stats: &mut PrepareStats) {
    let Some(bmap) = bundle.as_object_mut() else { return; };
    if bmap.get("resourceType").and_then(Value::as_str) != Some("Bundle") {
        return;
    }

    if policy.strip_empty_meta && is_empty_obj(bmap.get("meta")) {
        bmap.remove("meta");
        stats.empty_metas_stripped += 1;
    }

    let Some(entries) = bmap.get_mut("entry").and_then(Value::as_array_mut) else {
        return;
    };

    // Pass 1: Build internal reference map (`fullUrl`, `Type/id`, and URL `Type/id` tail -> `resource:i`)
    let mut ref_map: BTreeMap<String, String> = BTreeMap::new();
    let mut rewritten_full_urls: Vec<bool> = vec![false; entries.len()];
    if policy.refs == RefRewriteMode::ResourceIndex {
        for (i, entry) in entries.iter().enumerate() {
            let target = format!("resource:{i}");
            let rt = entry
                .get("resource")
                .and_then(|r| r.get("resourceType"))
                .and_then(Value::as_str);
            let id = entry
                .get("resource")
                .and_then(|r| r.get("id"))
                .and_then(Value::as_str);

            if let Some(fu) = entry.get("fullUrl").and_then(Value::as_str).filter(|s| !s.is_empty()) {
                ref_map.entry(fu.to_owned()).or_insert_with(|| target.clone());
                rewritten_full_urls[i] = true;
                if let Some(tail) = url_type_id_tail(fu) {
                    ref_map.entry(tail).or_insert_with(|| target.clone());
                }
            }
            if let (Some(rt), Some(id)) = (rt, id) {
                if !rt.is_empty() && !id.is_empty() {
                    ref_map.entry(format!("{rt}/{id}")).or_insert_with(|| target.clone());
                }
            }
        }
    }

    // Pass 2: Rewrite internal Reference.reference values across all entry resources
    if policy.refs == RefRewriteMode::ResourceIndex && !ref_map.is_empty() {
        for entry in entries.iter_mut() {
            if let Some(res) = entry.get_mut("resource") {
                rewrite_refs(res, &ref_map, &mut stats.refs_rewritten);
            }
        }
        // Drop rewritten `fullUrl` fields (including existing `resource:i` fullUrls for idempotence)
        for (i, entry) in entries.iter_mut().enumerate() {
            if rewritten_full_urls[i] {
                if let Some(em) = entry.as_object_mut() {
                    if em.remove("fullUrl").is_some() {
                        stats.full_urls_dropped += 1;
                    }
                }
            }
        }
    }

    // If `refs == Preserve` and `strip_ids == true`, collect all currently-referenced `Type/id` strings
    // so we NEVER break an internal relative reference by stripping its target's `id`.
    let mut protected_refs: BTreeSet<String> = BTreeSet::new();
    if policy.strip_ids && policy.refs == RefRewriteMode::Preserve {
        for entry in entries.iter() {
            if let Some(res) = entry.get("resource") {
                collect_ref_strings(res, &mut protected_refs);
            }
        }
    }

    // Pass 3: Per-entry resource cleanup (`strip_ids`, `strip_empty_meta`, `strip_generated_narratives`)
    let keep_set: BTreeSet<&str> = policy.keep_ids_for.iter().map(String::as_str).collect();
    for entry in entries.iter_mut() {
        let Some(res) = entry.get_mut("resource").and_then(Value::as_object_mut) else {
            continue;
        };
        if policy.strip_ids {
            let rt = res.get("resourceType").and_then(Value::as_str).unwrap_or("");
            let id = res.get("id").and_then(Value::as_str).unwrap_or("");
            if !id.is_empty() && !keep_set.contains(rt) {
                let rel = format!("{rt}/{id}");
                if !protected_refs.contains(&rel) {
                    res.remove("id");
                    stats.ids_stripped += 1;
                }
            }
        }
        if policy.strip_empty_meta && is_empty_obj(res.get("meta")) {
            res.remove("meta");
            stats.empty_metas_stripped += 1;
        }
        if policy.strip_generated_narratives && is_generated_narrative(res.get("text")) {
            res.remove("text");
            stats.narratives_stripped += 1;
        }
    }
}

fn url_type_id_tail(u: &str) -> Option<String> {
    let rest = u.strip_prefix("http://").or_else(|| u.strip_prefix("https://"))?;
    let parts: Vec<&str> = rest.split('/').filter(|p| !p.is_empty()).collect();
    if parts.len() >= 3 {
        let rt = parts[parts.len() - 2];
        let id = parts[parts.len() - 1];
        if rt.bytes().next().is_some_and(|b| b.is_ascii_uppercase()) && !id.is_empty() {
            return Some(format!("{rt}/{id}"));
        }
    }
    None
}

fn is_empty_obj(v: Option<&Value>) -> bool {
    v.and_then(Value::as_object).is_some_and(Map::is_empty)
}

fn is_generated_narrative(v: Option<&Value>) -> bool {
    v.and_then(Value::as_object)
        .and_then(|m| m.get("status"))
        .and_then(Value::as_str)
        == Some("generated")
}

fn rewrite_refs(v: &mut Value, ref_map: &BTreeMap<String, String>, count: &mut usize) {
    match v {
        Value::Object(map) => {
            if let Some(Value::String(r)) = map.get_mut("reference") {
                if let Some(target) = ref_map.get(r.as_str()) {
                    if r.as_str() != target.as_str() {
                        *r = target.clone();
                        *count += 1;
                    }
                }
            }
            for child in map.values_mut() {
                rewrite_refs(child, ref_map, count);
            }
        }
        Value::Array(arr) => {
            for item in arr.iter_mut() {
                rewrite_refs(item, ref_map, count);
            }
        }
        _ => {}
    }
}

fn collect_ref_strings(v: &Value, out: &mut BTreeSet<String>) {
    match v {
        Value::Object(map) => {
            if let Some(Value::String(r)) = map.get("reference") {
                out.insert(r.clone());
            }
            for child in map.values() {
                collect_ref_strings(child, out);
            }
        }
        Value::Array(arr) => {
            for item in arr {
                collect_ref_strings(item, out);
            }
        }
        _ => {}
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{canon_eq, AblationConfig, MerkleEngine, MerkleStore};
    use serde_json::json;

    fn sample_bundle() -> Value {
        json!({
            "resourceType": "Bundle",
            "type": "collection",
            "meta": {},
            "entry": [
                {
                    "fullUrl": "urn:uuid:11111111-2222-3333-4444-555555555555",
                    "resource": {
                        "resourceType": "Patient",
                        "id": "pat-001",
                        "meta": {},
                        "text": { "status": "generated", "div": "<div xmlns=\"http://www.w3.org/1999/xhtml\">Alice</div>" },
                        "name": [{ "family": "Smith", "given": ["Alice"] }]
                    }
                },
                {
                    "fullUrl": "https://ehr.example.org/fhir/Organization/org-42",
                    "resource": {
                        "resourceType": "Organization",
                        "id": "org-42",
                        "meta": { "profile": ["http://hl7.org/fhir/StructureDefinition/Organization"] },
                        "text": { "status": "additional", "div": "<div xmlns=\"http://www.w3.org/1999/xhtml\">Clinic note</div>" },
                        "name": "Example Clinic"
                    }
                },
                {
                    "fullUrl": "urn:uuid:aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee",
                    "resource": {
                        "resourceType": "Observation",
                        "id": "obs-99",
                        "status": "final",
                        "subject": { "reference": "urn:uuid:11111111-2222-3333-4444-555555555555" },
                        "performer": [
                            { "reference": "Organization/org-42" },
                            { "reference": "Practitioner/external-7" }
                        ],
                        "derivedFrom": [
                            { "reference": "#local-contained" },
                            { "reference": "https://ehr.example.org/fhir/Organization/org-42" }
                        ],
                        "code": { "coding": [{ "system": "http://loinc.org", "code": "8867-4", "display": "Heart rate" }] },
                        "valueQuantity": { "value": 72, "unit": "/min", "system": "http://unitsofmeasure.org", "code": "/min" }
                    }
                }
            ]
        })
    }

    #[test]
    fn prepare_idempotent_and_exact_reference_integrity() {
        let orig = sample_bundle();
        let policy = PreparePolicy::compact();
        let (p1, stats1) = prepare_with_stats(&orig, &policy);
        assert_eq!(stats1.refs_rewritten, 3);
        assert_eq!(stats1.full_urls_dropped, 3);
        assert_eq!(stats1.ids_stripped, 3);
        assert_eq!(stats1.empty_metas_stripped, 2); // Bundle.meta + Patient.meta
        assert_eq!(stats1.narratives_stripped, 1); // Patient generated; Organization additional kept!

        // Check exact rewritten references & preserved external/contained refs
        let obs = &p1["entry"][2]["resource"];
        assert_eq!(obs["subject"]["reference"], json!("resource:0"));
        assert_eq!(obs["performer"][0]["reference"], json!("resource:1"));
        assert_eq!(obs["performer"][1]["reference"], json!("Practitioner/external-7"));
        assert_eq!(obs["derivedFrom"][0]["reference"], json!("#local-contained"));
        assert_eq!(obs["derivedFrom"][1]["reference"], json!("resource:1"));

        // Non-empty meta and additional narrative preserved
        assert!(p1.get("meta").is_none());
        assert!(p1["entry"][0]["resource"].get("meta").is_none());
        assert!(p1["entry"][0]["resource"].get("text").is_none());
        assert!(p1["entry"][1]["resource"].get("meta").is_some());
        assert!(p1["entry"][1]["resource"].get("text").is_some());

        // Idempotence: second prepare produces identical JSON and 0 further changes
        let (p2, stats2) = prepare_with_stats(&p1, &policy);
        assert!(canon_eq(&p1, &p2));
        assert_eq!(stats2, PrepareStats::default());
    }

    #[test]
    fn prepare_keep_ids_for_and_preserve_refs_safety() {
        let orig = sample_bundle();

        // keep_ids_for keeps Patient.id while stripping Organization & Observation IDs
        let keep_pat = PreparePolicy {
            refs: RefRewriteMode::ResourceIndex,
            strip_ids: true,
            keep_ids_for: vec!["Patient".into()],
            strip_empty_meta: true,
            strip_generated_narratives: false,
        };
        let p = prepare(&orig, &keep_pat);
        assert_eq!(p["entry"][0]["resource"]["id"], json!("pat-001"));
        assert!(p["entry"][1]["resource"].get("id").is_none());
        assert!(p["entry"][2]["resource"].get("id").is_none());
        assert!(p["entry"][0]["resource"].get("text").is_some()); // narratives kept
        assert!(canon_eq(&p, &prepare(&p, &keep_pat)));

        // refs: Preserve + strip_ids: true MUST keep Organization/org-42's id because Observation references it!
        let preserve_strip = PreparePolicy {
            refs: RefRewriteMode::Preserve,
            strip_ids: true,
            keep_ids_for: Vec::new(),
            strip_empty_meta: false,
            strip_generated_narratives: false,
        };
        let p_pres = prepare(&orig, &preserve_strip);
        assert_eq!(p_pres["entry"][1]["resource"]["id"], json!("org-42")); // protected!
        assert!(p_pres["entry"][0]["resource"].get("id").is_none()); // only referenced by urn:uuid, safe to strip
        assert!(p_pres["entry"][2]["resource"].get("id").is_none()); // unreferenced, safe to strip
        assert_eq!(
            p_pres["entry"][2]["resource"]["subject"]["reference"],
            json!("urn:uuid:11111111-2222-3333-4444-555555555555")
        );
        assert!(canon_eq(&p_pres, &prepare(&p_pres, &preserve_strip)));

        // Verbatim policy is exact identity
        let p_verb = prepare(&orig, &PreparePolicy::verbatim());
        assert!(canon_eq(&orig, &p_verb));
    }

    #[test]
    fn prepare_envelope_and_roundtrip_byte_savings() {
        let env = json!({
            "bundle": sample_bundle(),
            "shlink": { "url": "https://example.org/shl/1", "flag": "L" }
        });
        let prepared = prepare(&env, &PreparePolicy::compact());
        assert_eq!(prepared["shlink"], env["shlink"]);
        assert!(canon_eq(&prepared, &prepare(&prepared, &PreparePolicy::compact())));

        // Verify verbatim vs prepared lossless round-trip and real card byte savings
        let mut engine = MerkleEngine::new(MerkleStore::new_memory());
        let cfg = AblationConfig::a0_flat();
        let verbatim_card = engine.encode_card(&env, None, &cfg).expect("encode verbatim");
        let prepared_card = engine.encode_card(&prepared, None, &cfg).expect("encode prepared");
        assert!(canon_eq(&engine.decode_card(&verbatim_card).unwrap(), &env));
        assert!(canon_eq(&engine.decode_card(&prepared_card).unwrap(), &prepared));
        assert!(
            prepared_card.len() < verbatim_card.len(),
            "expected prepared ({}) < verbatim ({})",
            prepared_card.len(),
            verbatim_card.len()
        );
    }
}
