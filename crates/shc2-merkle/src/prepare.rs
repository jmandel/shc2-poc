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
    /// Rewrite internal `urn:uuid:*`, `http(s)://.../Type/id`, `Type/id` (and `Type/id/_history/V`
    /// when `V` is the entry's `meta.versionId`) references to `resource:{i}` and drop the
    /// `entry.fullUrl`: an entry without `fullUrl` is `resource:{i}`. An entry that a reference
    /// names in any other form keeps its `fullUrl` and `id`, and references to it are left alone.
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

    // Entry identity after `prepare()`: an entry without `fullUrl` *is* `resource:{i}` (its
    // position). Every internal reference that is rewritten names its target that way; an entry
    // that some reference names in a form that cannot be rewritten keeps its `fullUrl` and `id`, so
    // no reference ever dangles or changes target.
    let names: Vec<EntryNames> = entries.iter().map(EntryNames::of).collect();
    let mut protected: BTreeSet<usize> = BTreeSet::new();
    let mut ref_map: BTreeMap<String, String> = BTreeMap::new();
    if policy.refs == RefRewriteMode::ResourceIndex {
        let mut all_refs = BTreeSet::new();
        for entry in entries.iter() {
            if let Some(res) = entry.get("resource") { collect_ref_strings(res, &mut all_refs); }
        }
        // Exact names (fullUrl, URL `Type/id` tail, `Type/id`); the first entry with a name wins.
        let mut name_owner: BTreeMap<String, usize> = BTreeMap::new();
        for (i, n) in names.iter().enumerate() {
            for k in n.exact() { name_owner.entry(k).or_insert(i); }
        }
        let mut pinned: BTreeMap<String, usize> = BTreeMap::new();
        for r in &all_refs {
            if r.starts_with('#') || name_owner.contains_key(r) { continue; }
            // A version-pinned reference is rewritten only when the version is the entry's
            // `meta.versionId`; any other form that still names an entry protects that entry.
            let (base, ver) = split_history(r);
            let owner = name_owner.get(base).copied().or_else(|| url_type_id_tail(base).and_then(|t| name_owner.get(&t).copied()));
            let Some(i) = owner else { continue; };
            if ver.is_some() && ver == names[i].version_id.as_deref() { pinned.insert(r.clone(), i); } else { protected.insert(i); }
        }
        for (k, &i) in name_owner.iter().chain(pinned.iter()) {
            if !protected.contains(&i) { ref_map.insert(k.clone(), format!("resource:{i}")); }
        }
    }

    // Pass 2: Rewrite internal Reference.reference values across all entry resources
    if policy.refs == RefRewriteMode::ResourceIndex && !ref_map.is_empty() {
        for entry in entries.iter_mut() {
            if let Some(res) = entry.get_mut("resource") {
                rewrite_refs(res, &ref_map, &mut stats.refs_rewritten);
            }
        }
        // Drop `fullUrl` of every unprotected entry (including existing `resource:i` for idempotence)
        for (i, entry) in entries.iter_mut().enumerate() {
            if protected.contains(&i) || names[i].full_url.is_none() { continue; }
            if let Some(em) = entry.as_object_mut() {
                if em.remove("fullUrl").is_some() {
                    stats.full_urls_dropped += 1;
                }
            }
        }
    }

    // Every reference string left after rewriting: an `id` any of them still names is kept.
    let mut protected_refs: BTreeSet<String> = BTreeSet::new();
    if policy.strip_ids {
        let mut left = BTreeSet::new();
        for entry in entries.iter() {
            if let Some(res) = entry.get("resource") { collect_ref_strings(res, &mut left); }
        }
        for r in left {
            if r.starts_with("resource:") || r.starts_with('#') { continue; }
            let base = split_history(&r).0;
            protected_refs.insert(base.to_owned());
            if let Some(t) = url_type_id_tail(base) { protected_refs.insert(t); }
        }
    }

    // Pass 3: Per-entry resource cleanup (`strip_ids`, `strip_empty_meta`, `strip_generated_narratives`)
    let keep_set: BTreeSet<&str> = policy.keep_ids_for.iter().map(String::as_str).collect();
    for (i, entry) in entries.iter_mut().enumerate() {
        let Some(res) = entry.get_mut("resource").and_then(Value::as_object_mut) else {
            continue;
        };
        if policy.strip_ids && !protected.contains(&i) {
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

/// The names a reference may use for an entry.
struct EntryNames { full_url: Option<String>, type_id: Option<String>, version_id: Option<String> }

impl EntryNames {
    fn of(entry: &Value) -> Self {
        let res = entry.get("resource");
        let rt = res.and_then(|r| r.get("resourceType")).and_then(Value::as_str).filter(|s| !s.is_empty());
        let id = res.and_then(|r| r.get("id")).and_then(Value::as_str).filter(|s| !s.is_empty());
        Self {
            full_url: entry.get("fullUrl").and_then(Value::as_str).filter(|s| !s.is_empty()).map(ToOwned::to_owned),
            type_id: rt.zip(id).map(|(t, i)| format!("{t}/{i}")),
            version_id: res.and_then(|r| r.get("meta")).and_then(|m| m.get("versionId")).and_then(Value::as_str).map(ToOwned::to_owned),
        }
    }
    fn exact(&self) -> Vec<String> {
        let mut v = Vec::new();
        if let Some(fu) = &self.full_url {
            v.push(fu.clone());
            if let Some(t) = url_type_id_tail(fu) { v.push(t); }
        }
        if let Some(t) = &self.type_id { v.push(t.clone()); }
        v
    }
}

/// `X/_history/V` -> (`X`, `Some(V)`); anything else -> (itself, `None`).
fn split_history(r: &str) -> (&str, Option<&str>) {
    match r.rsplit_once("/_history/") {
        Some((b, v)) if !b.is_empty() && !v.is_empty() && !v.contains('/') => (b, Some(v)),
        _ => (r, None),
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
    fn prepare_never_leaves_a_dangling_or_changed_reference() {
        // A5: a version-pinned reference without a matching `meta.versionId` cannot be rewritten,
        // so its target keeps both `fullUrl` and `id`; a matching pin is rewritten.
        let b = json!({"resourceType": "Bundle", "type": "collection", "entry": [
            {"fullUrl": "https://ehr.example.org/fhir/Patient/p1", "resource": {"resourceType": "Patient", "id": "p1"}},
            {"fullUrl": "urn:uuid:aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee", "resource": {"resourceType": "Observation", "id": "o1",
                "subject": {"reference": "Patient/p1/_history/3"}, "hasMember": [{"reference": "Observation/o1"}],
                "focus": [{"reference": "Device/d1/_history/2"}]}},
            {"fullUrl": "urn:uuid:dddddddd-bbbb-4ccc-8ddd-eeeeeeeeeeee", "resource": {"resourceType": "Device", "id": "d1", "meta": {"versionId": "2"}}}]});
        let p = prepare(&b, &PreparePolicy::compact());
        let e = &p["entry"];
        assert_eq!(e[0]["fullUrl"], json!("https://ehr.example.org/fhir/Patient/p1"));
        assert_eq!(e[0]["resource"]["id"], json!("p1"));
        assert_eq!(e[1]["resource"]["subject"]["reference"], json!("Patient/p1/_history/3"));
        assert_eq!(e[1]["resource"]["hasMember"][0]["reference"], json!("resource:1"));
        assert_eq!(e[1]["resource"]["focus"][0]["reference"], json!("resource:2"));
        assert!(e[1].get("fullUrl").is_none() && e[2].get("fullUrl").is_none());
        assert!(e[2]["resource"].get("id").is_none());
        assert!(canon_eq(&p, &prepare(&p, &PreparePolicy::compact())));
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
