//! Hook 1 (`AdiInvariantHook`) for `adi-polst` v3:
//!
//! - **Dual-Mode Contract:**
//!   1. **Closed-Profile Mode** (`Bundle.meta.profile` declares `shc2-adi-polst-bundle`):
//!      - Enforces strict closed-profile validation (rejecting all 12 negative profile fixtures
//!        and invalid dates/NPIs/duplicate keys/primitive extensions/unauthorized extensions).
//!      - Normalizes `urn:uuid:` / `Type/id` internal references to `resource:0..N-1` when needed
//!        so positive fixtures with `urn:uuid:` round-trip into canonical `resource:N` Bundles.
//!      - Exact-match strips profile-fixed invariants, deterministic `Composition.section` & XHTML
//!        narratives, and projects contiguous matching POLST `ServiceRequest` orders into ONE
//!        canonical 1-level `orderDetail[]` flat-tuple table (100% open-world fallback for any
//!        custom/unexpected order or field!).
//!   2. **Open-World Lossless Mode** (`Bundle.meta.profile` does NOT declare `shc2-adi-polst-bundle`):
//!      - Zero closed-profile rejections, zero coercion, 100% bit-for-bit lossless round-trip
//!        for real upstream PACIO ADI 2.0 PACP/PMO bundles!

use alloc::collections::{BTreeMap, BTreeSet};
use alloc::format;
use alloc::string::{String, ToString};
use alloc::vec;
use alloc::vec::Vec;

use shc2_fhir_engine::{EngineError, InvariantHook, JsonValue, Result};

pub const SHC2_ADI_BUNDLE_PROFILE: &str =
    "https://lab.smarthealth.cards/StructureDefinition/shc2-adi-polst-bundle";
const SHC2_PROF: &str = "https://lab.smarthealth.cards/StructureDefinition/";
const XHTML_PREFIX: &str = "<div xmlns=\"http://www.w3.org/1999/xhtml\">";
const XHTML_SUFFIX: &str = "</div>";

const CS_LOINC: &str = "http://loinc.org";
const CS_SNOMED: &str = "http://snomed.info/sct";
const CS_ADI_PREF_CAT: &str =
    "http://hl7.org/fhir/us/pacio-adi/CodeSystem/ADIPreferenceCategoryCS";
const CS_ROLE: &str = "http://terminology.hl7.org/CodeSystem/v3-RoleCode";
const CS_CSCOPE: &str = "http://terminology.hl7.org/CodeSystem/consentscope";
const CS_DOC_COMP: &str = "http://terminology.hl7.org/CodeSystem/v3-DocumentCompletion";
const CS_DATA_OP: &str = "http://terminology.hl7.org/CodeSystem/v3-DataOperation";
const CS_PROV_PART: &str = "http://terminology.hl7.org/CodeSystem/provenance-participant-type";
const CS_ASTM_SIG: &str = "urn:iso-astm:E1762-95:2013";
const SID_US_NPI: &str = "http://hl7.org/fhir/sid/us-npi";

const EXT_ADI_REVOKE: &str =
    "http://hl7.org/fhir/us/pacio-adi/StructureDefinition/adi-document-revoke-status";
const EXT_ADI_PRECOND: &str =
    "http://hl7.org/fhir/us/pacio-adi/StructureDefinition/adi-enclosedPrecondition-extension";

// ---------------------------------------------------------------------------
// JSON Helpers (order-insensitive equality + canonical construction)
// ---------------------------------------------------------------------------

fn js(s: &str) -> JsonValue {
    JsonValue::String(String::from(s))
}

fn jobj(pairs: Vec<(&str, JsonValue)>) -> JsonValue {
    JsonValue::Object(
        pairs
            .into_iter()
            .map(|(k, v)| (String::from(k), v))
            .collect(),
    )
}

fn jcoding(system: &str, code: &str, display: &str) -> JsonValue {
    jobj(vec![
        ("system", js(system)),
        ("code", js(code)),
        ("display", js(display)),
    ])
}

fn jref(r: &str) -> JsonValue {
    jobj(vec![("reference", js(r))])
}

pub fn json_eq(a: &JsonValue, b: &JsonValue) -> bool {
    match (a, b) {
        (JsonValue::Null, JsonValue::Null) => true,
        (JsonValue::Bool(x), JsonValue::Bool(y)) => x == y,
        (JsonValue::Number(x), JsonValue::Number(y)) => x == y,
        (JsonValue::String(x), JsonValue::String(y)) => x == y,
        (JsonValue::Array(x), JsonValue::Array(y)) => {
            x.len() == y.len() && x.iter().zip(y.iter()).all(|(u, v)| json_eq(u, v))
        }
        (JsonValue::Object(x), JsonValue::Object(y)) => {
            if x.len() != y.len() {
                return false;
            }
            for (k, v) in x {
                match y.iter().find(|(yk, _)| yk == k) {
                    Some((_, yv)) => {
                        if !json_eq(v, yv) {
                            return false;
                        }
                    }
                    None => return false,
                }
            }
            true
        }
        _ => false,
    }
}

fn obj_is_empty(v: &JsonValue) -> bool {
    v.as_object().is_some_and(|o| o.is_empty())
}

fn xml_escape(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    for ch in s.chars() {
        match ch {
            '&' => out.push_str("&amp;"),
            '<' => out.push_str("&lt;"),
            '>' => out.push_str("&gt;"),
            _ => out.push(ch),
        }
    }
    out
}

fn cc_label(cc: Option<&JsonValue>) -> String {
    let Some(cc) = cc else {
        return String::new();
    };
    if let Some(t) = cc.get("text").and_then(|v| v.as_str()) {
        if !t.is_empty() {
            return String::from(t);
        }
    }
    if let Some(c0) = cc
        .get("coding")
        .and_then(|v| v.as_array())
        .and_then(|a| a.first())
    {
        if let Some(d) = c0.get("display").and_then(|v| v.as_str()) {
            if !d.is_empty() {
                return String::from(d);
            }
        }
        if let Some(c) = c0.get("code").and_then(|v| v.as_str()) {
            if !c.is_empty() {
                return String::from(c);
            }
        }
    }
    String::new()
}

fn is_closed_adi_bundle(bundle: &JsonValue) -> bool {
    bundle
        .get("meta")
        .and_then(|m| m.get("profile"))
        .and_then(|p| p.as_array())
        .is_some_and(|arr| {
            arr.iter()
                .any(|u| u.as_str() == Some(SHC2_ADI_BUNDLE_PROFILE))
        })
}

fn adi_profile_for_rt(rt: &str) -> Option<String> {
    let suffix = match rt {
        "Composition" => "shc2-adi-polst-composition",
        "Patient" => "shc2-adi-polst-patient",
        "RelatedPerson" => "shc2-adi-polst-proxy",
        "Consent" => "shc2-adi-polst-consent",
        "ServiceRequest" => "shc2-adi-polst-order",
        "Observation" => "shc2-adi-polst-preference-observation",
        "Goal" => "shc2-adi-polst-goal",
        "Practitioner" => "shc2-adi-polst-practitioner",
        "Provenance" => "shc2-adi-polst-provenance",
        _ => return None,
    };
    Some(format!("{SHC2_PROF}{suffix}"))
}

// ---------------------------------------------------------------------------
// Strict Closed-Profile Validation (Enforces ALL 12 Negative Fixtures + Rules)
// ---------------------------------------------------------------------------

fn check_no_dup_keys_and_prim_exts(v: &JsonValue, depth: usize) -> Result<()> {
    if depth > 64 {
        return Err(EngineError::Limit("JSON nesting depth exceeded"));
    }
    match v {
        JsonValue::Array(arr) => {
            for item in arr {
                check_no_dup_keys_and_prim_exts(item, depth + 1)?;
            }
        }
        JsonValue::Object(entries) => {
            for (i, (k, val)) in entries.iter().enumerate() {
                if k.starts_with('_') {
                    return Err(EngineError::Malformed(
                        "primitive extensions (_*) are forbidden in closed adi-polst profile",
                    ));
                }
                for (prev_k, _) in &entries[..i] {
                    if prev_k == k {
                        return Err(EngineError::Malformed("duplicate JSON object key"));
                    }
                }
                check_no_dup_keys_and_prim_exts(val, depth + 1)?;
            }
        }
        _ => {}
    }
    Ok(())
}

fn is_valid_calendar_date(s: &str) -> bool {
    let b = s.as_bytes();
    if b.len() != 10 || b[4] != b'-' || b[7] != b'-' {
        return false;
    }
    let parse_num = |sl: &[u8]| -> Option<u32> {
        let mut acc = 0u32;
        for &c in sl {
            if !c.is_ascii_digit() {
                return None;
            }
            acc = acc * 10 + (c - b'0') as u32;
        }
        Some(acc)
    };
    let (Some(y), Some(m), Some(d)) = (
        parse_num(&b[0..4]),
        parse_num(&b[5..7]),
        parse_num(&b[8..10]),
    ) else {
        return false;
    };
    if !(1..=12).contains(&m) || d == 0 {
        return false;
    }
    let leap = (y % 4 == 0 && y % 100 != 0) || (y % 400 == 0);
    let max_d = match m {
        1 | 3 | 5 | 7 | 8 | 10 | 12 => 31,
        4 | 6 | 9 | 11 => 30,
        2 => if leap { 29 } else { 28 },
        _ => return false,
    };
    d <= max_d
}

fn check_extensions_walk(
    v: &JsonValue,
    rt: &str,
    path_key: &str,
    depth: usize,
) -> Result<()> {
    if depth > 64 {
        return Err(EngineError::Limit("JSON nesting depth exceeded"));
    }
    match v {
        JsonValue::Array(arr) => {
            for item in arr {
                check_extensions_walk(item, rt, path_key, depth + 1)?;
            }
        }
        JsonValue::Object(entries) => {
            for (k, val) in entries {
                if k == "contained" {
                    return Err(EngineError::Malformed(
                        "contained resources are forbidden in closed adi-polst profile",
                    ));
                }
                if k == "modifierExtension" {
                    return Err(EngineError::Malformed(
                        "modifierExtension is forbidden in closed adi-polst profile",
                    ));
                }
                if k == "extension" {
                    let Some(exts) = val.as_array() else {
                        return Err(EngineError::Malformed("extension must be an array"));
                    };
                    for ext in exts {
                        let url = ext
                            .get("url")
                            .and_then(|u| u.as_str())
                            .ok_or(EngineError::Malformed("extension missing url"))?;
                        let allowed = match (rt, path_key) {
                            ("Composition", "root") => url == EXT_ADI_REVOKE,
                            ("Observation", "root")
                            | ("Observation", "valueCodeableConcept")
                            | ("Goal", "description") => url == EXT_ADI_PRECOND,
                            _ => false,
                        };
                        if !allowed {
                            return Err(EngineError::Malformed(
                                "unauthorized extension in closed adi-polst profile",
                            ));
                        }
                    }
                } else {
                    check_extensions_walk(val, rt, k, depth + 1)?;
                }
            }
        }
        _ => {}
    }
    Ok(())
}

fn check_refs_walk(v: &JsonValue, valid_targets: &BTreeSet<String>, depth: usize) -> Result<()> {
    if depth > 64 {
        return Err(EngineError::Limit("JSON nesting depth exceeded"));
    }
    match v {
        JsonValue::Array(arr) => {
            for item in arr {
                check_refs_walk(item, valid_targets, depth + 1)?;
            }
        }
        JsonValue::Object(entries) => {
            for (k, val) in entries {
                if k == "reference" {
                    if let Some(r) = val.as_str() {
                        if !valid_targets.contains(r) {
                            return Err(EngineError::Malformed(
                                "dangling internal reference in closed adi-polst bundle",
                            ));
                        }
                    } else {
                        check_refs_walk(val, valid_targets, depth + 1)?;
                    }
                } else {
                    check_refs_walk(val, valid_targets, depth + 1)?;
                }
            }
        }
        _ => {}
    }
    Ok(())
}

fn validate_closed_adi_bundle(bundle: &JsonValue) -> Result<()> {
    check_no_dup_keys_and_prim_exts(bundle, 0)?;

    if bundle.get("type").and_then(|v| v.as_str()) != Some("document") {
        return Err(EngineError::Malformed(
            "closed adi-polst Bundle.type must be \"document\"",
        ));
    }

    // Bundle.meta: only `profile` allowed, containing closed bundle profile
    if let Some(meta) = bundle.get("meta").and_then(|m| m.as_object()) {
        for (k, _) in meta {
            if k != "profile" {
                return Err(EngineError::Malformed(
                    "Bundle.meta only allows profile in closed adi-polst profile",
                ));
            }
        }
        let profs = bundle
            .get("meta")
            .and_then(|m| m.get("profile"))
            .and_then(|p| p.as_array())
            .ok_or(EngineError::Malformed("Bundle.meta.profile missing"))?;
        if profs.len() != 1 || profs[0].as_str() != Some(SHC2_ADI_BUNDLE_PROFILE) {
            return Err(EngineError::Malformed(
                "Bundle.meta.profile must declare only shc2-adi-polst-bundle",
            ));
        }
    }

    // Bundle.identifier (bdl-9): if present, both system and value required
    if let Some(ident) = bundle.get("identifier") {
        let sys_ok = ident
            .get("system")
            .and_then(|v| v.as_str())
            .is_some_and(|s| !s.is_empty());
        let val_ok = ident
            .get("value")
            .and_then(|v| v.as_str())
            .is_some_and(|s| !s.is_empty());
        if !sys_ok || !val_ok {
            return Err(EngineError::Malformed(
                "Bundle.identifier requires both system and value (bdl-9)",
            ));
        }
    }

    let entries = bundle
        .get("entry")
        .and_then(|e| e.as_array())
        .ok_or(EngineError::Malformed("Bundle.entry must be an array"))?;
    if entries.is_empty() {
        return Err(EngineError::Malformed("Bundle.entry cannot be empty"));
    }

    let mut valid_targets: BTreeSet<String> = BTreeSet::new();
    let mut full_urls: BTreeSet<String> = BTreeSet::new();

    let mut n_comp = 0usize;
    let mut n_pat = 0usize;
    let mut n_consent = 0usize;
    let mut n_pract = 0usize;
    let mut n_prov = 0usize;

    for (idx, entry) in entries.iter().enumerate() {
        let full_url = entry
            .get("fullUrl")
            .and_then(|v| v.as_str())
            .filter(|s| !s.is_empty())
            .ok_or(EngineError::Malformed("Bundle.entry missing fullUrl"))?;
        if !full_urls.insert(String::from(full_url)) {
            return Err(EngineError::Malformed("duplicate Bundle.entry.fullUrl"));
        }
        valid_targets.insert(String::from(full_url));

        let res = entry
            .get("resource")
            .ok_or(EngineError::Malformed("Bundle.entry missing resource"))?;
        let rt = res
            .get("resourceType")
            .and_then(|v| v.as_str())
            .ok_or(EngineError::Malformed("resource missing resourceType"))?;
        if let Some(id) = res.get("id").and_then(|v| v.as_str()) {
            if !id.is_empty() {
                valid_targets.insert(format!("{rt}/{id}"));
            }
        }

        // Strict resourceType allowlist
        match rt {
            "Composition" => {
                if idx != 0 {
                    return Err(EngineError::Malformed("Composition must be entry[0]"));
                }
                n_comp += 1;
            }
            "Patient" => n_pat += 1,
            "RelatedPerson" => {}
            "Consent" => n_consent += 1,
            "ServiceRequest" => {}
            "Observation" => {}
            "Goal" => {}
            "Practitioner" => n_pract += 1,
            "Provenance" => n_prov += 1,
            _ => {
                return Err(EngineError::Malformed(
                    "unsupported resourceType in closed adi-polst profile",
                ));
            }
        }

        // Strict resource.meta check (only `profile` allowed; no tag/security/etc.)
        if let Some(meta) = res.get("meta") {
            let Some(m_entries) = meta.as_object() else {
                return Err(EngineError::Malformed("resource.meta must be an object"));
            };
            for (mk, _) in m_entries {
                if mk != "profile" {
                    return Err(EngineError::Malformed(
                        "resource.meta only allows profile in closed adi-polst profile",
                    ));
                }
            }
        }

        // Contained & extension allowlist check
        check_extensions_walk(res, rt, "root", 0)?;

        // Per-resource semantic invariants
        match rt {
            "Patient" => {
                if let Some(bd) = res.get("birthDate").and_then(|v| v.as_str()) {
                    if !is_valid_calendar_date(bd) {
                        return Err(EngineError::Malformed("invalid Patient.birthDate"));
                    }
                }
            }
            "Consent" => {
                if res.get("status").and_then(|v| v.as_str()) != Some("active") {
                    return Err(EngineError::Malformed(
                        "Consent.status must be \"active\" in closed adi-polst profile",
                    ));
                }
                if res.get("policyRule").is_none() {
                    return Err(EngineError::Malformed(
                        "Consent.policyRule is required (FHIR R4 ppc-1)",
                    ));
                }
            }
            "ServiceRequest" => {
                if res.get("status").and_then(|v| v.as_str()) != Some("active") {
                    return Err(EngineError::Malformed(
                        "ServiceRequest.status must be \"active\" in closed adi-polst profile",
                    ));
                }
                if !matches!(
                    res.get("intent").and_then(|v| v.as_str()),
                    Some("order" | "directive")
                ) {
                    return Err(EngineError::Malformed(
                        "ServiceRequest.intent must be \"order\" or \"directive\" in closed adi-polst profile",
                    ));
                }
            }
            "Practitioner" => {
                if let Some(ids) = res.get("identifier").and_then(|v| v.as_array()) {
                    for id_obj in ids {
                        if id_obj.get("system").and_then(|v| v.as_str()) == Some(SID_US_NPI) {
                            let val = id_obj
                                .get("value")
                                .and_then(|v| v.as_str())
                                .unwrap_or("");
                            if val.len() != 10 || !val.bytes().all(|b| b.is_ascii_digit()) {
                                return Err(EngineError::Malformed(
                                    "Practitioner US NPI must be 10 ASCII digits",
                                ));
                            }
                        }
                    }
                }
            }
            "Provenance" => {
                if let Some(act) = res.get("activity") {
                    let c0 = act
                        .get("coding")
                        .and_then(|v| v.as_array())
                        .and_then(|a| a.first());
                    let sys = c0.and_then(|c| c.get("system")).and_then(|v| v.as_str());
                    let code = c0.and_then(|c| c.get("code")).and_then(|v| v.as_str());
                    let ok = (sys == Some(CS_DATA_OP) && code == Some("CREATE"))
                        || (sys == Some(CS_DOC_COMP) && code == Some("LA"));
                    if !ok {
                        return Err(EngineError::Malformed(
                            "Provenance.activity must be v3-DataOperation#CREATE or v3-DocumentCompletion#LA",
                        ));
                    }
                }
            }
            _ => {}
        }
    }

    if n_comp != 1 || n_pat != 1 || n_consent != 1 {
        return Err(EngineError::Malformed(
            "closed adi-polst bundle requires exactly 1 Composition, 1 Patient, and 1 Consent",
        ));
    }
    if n_pract > 1 || n_prov > 1 {
        return Err(EngineError::Malformed(
            "closed adi-polst bundle allows at most 1 Practitioner and 1 Provenance",
        ));
    }
    if n_pract > 0 && n_prov == 0 {
        return Err(EngineError::Malformed(
            "Practitioner requires Provenance in closed adi-polst bundle",
        ));
    }

    // Validate all internal references resolve
    for entry in entries {
        if let Some(res) = entry.get("resource") {
            check_refs_walk(res, &valid_targets, 0)?;
        }
    }

    Ok(())
}

// ---------------------------------------------------------------------------
// Reference Normalization (urn:uuid / Type/id -> resource:0..N-1 in Closed Mode)
// ---------------------------------------------------------------------------

fn rewrite_refs_with_map(v: &mut JsonValue, map: &BTreeMap<String, String>) {
    match v {
        JsonValue::Array(arr) => {
            for item in arr {
                rewrite_refs_with_map(item, map);
            }
        }
        JsonValue::Object(entries) => {
            for (k, val) in entries.iter_mut() {
                if k == "reference" {
                    if let JsonValue::String(s) = val {
                        if let Some(new_ref) = map.get(s.as_str()) {
                            *s = new_ref.clone();
                        }
                    } else {
                        rewrite_refs_with_map(val, map);
                    }
                } else {
                    rewrite_refs_with_map(val, map);
                }
            }
        }
        _ => {}
    }
}

fn normalize_closed_refs(bundle: &mut JsonValue) {
    let Some(entries) = bundle.get("entry").and_then(|e| e.as_array()) else {
        return;
    };
    let already_canonical = entries.iter().enumerate().all(|(i, e)| {
        let expected_fu = format!("resource:{i}");
        let expected_id = i.to_string();
        e.get("fullUrl").and_then(|v| v.as_str()) == Some(expected_fu.as_str())
            && e.get("resource")
                .and_then(|r| r.get("id"))
                .and_then(|v| v.as_str())
                == Some(expected_id.as_str())
    });
    if already_canonical {
        return;
    }

    let mut ref_map: BTreeMap<String, String> = BTreeMap::new();
    for (i, e) in entries.iter().enumerate() {
        let target = format!("resource:{i}");
        if let Some(fu) = e.get("fullUrl").and_then(|v| v.as_str()) {
            ref_map.insert(String::from(fu), target.clone());
        }
        if let Some(res) = e.get("resource") {
            if let (Some(rt), Some(id)) = (
                res.get("resourceType").and_then(|v| v.as_str()),
                res.get("id").and_then(|v| v.as_str()),
            ) {
                ref_map.insert(format!("{rt}/{id}"), target);
            }
        }
    }

    if let Some(entries_mut) = bundle.get_mut("entry").and_then(|e| e.as_array_mut()) {
        for (i, e) in entries_mut.iter_mut().enumerate() {
            e.obj_set(String::from("fullUrl"), js(&format!("resource:{i}")));
            if let Some(res) = e.get_mut("resource") {
                res.obj_set(String::from("id"), js(&i.to_string()));
                rewrite_refs_with_map(res, &ref_map);
            }
        }
    }
}

// ---------------------------------------------------------------------------
// Standard POLST ServiceRequest Catalog (Canonical Flat-Tuple Projection)
// ---------------------------------------------------------------------------

struct PolstOrderSpec {
    kind: &'static str,
    detail: &'static str,
    cat: Option<(&'static str, &'static str, &'static str)>,
    codings: &'static [(&'static str, &'static str, &'static str)],
    text: &'static str,
    order_detail: Option<&'static str>,
    do_not_perform: Option<bool>,
}

const POLST_ORDER_SPECS: &[PolstOrderSpec] = &[
    PolstOrderSpec {
        kind: "cpr",
        detail: "dnr",
        cat: Some((CS_LOINC, "100822-6", "Cardiopulmonary resuscitation orders")),
        codings: &[(CS_SNOMED, "304253006", "Not for resuscitation")],
        text: "Do Not Attempt Resuscitation (DNR)",
        order_detail: None,
        do_not_perform: Some(true),
    },
    PolstOrderSpec {
        kind: "cpr",
        detail: "attempt",
        cat: Some((CS_LOINC, "100822-6", "Cardiopulmonary resuscitation orders")),
        codings: &[(CS_SNOMED, "304252001", "For resuscitation")],
        text: "Attempt Resuscitation (CPR)",
        order_detail: None,
        do_not_perform: Some(false),
    },
    PolstOrderSpec {
        kind: "cpr",
        detail: "attempt-fc",
        cat: Some((CS_LOINC, "100822-6", "Cardiopulmonary resuscitation orders")),
        codings: &[(CS_SNOMED, "304252001", "For resuscitation")],
        text: "Attempt Resuscitation / CPR (Full Code)",
        order_detail: None,
        do_not_perform: Some(false),
    },
    PolstOrderSpec {
        kind: "med",
        detail: "full",
        cat: Some((CS_LOINC, "100823-4", "Initial portable medical treatment orders")),
        codings: &[
            (CS_LOINC, "LA33473-2", "Full treatments"),
            (CS_SNOMED, "304252001", "For resuscitation"),
        ],
        text: "Full treatment",
        order_detail: None,
        do_not_perform: None,
    },
    PolstOrderSpec {
        kind: "med",
        detail: "selective",
        cat: Some((CS_LOINC, "100823-4", "Initial portable medical treatment orders")),
        codings: &[(CS_LOINC, "LA33474-0", "Selective treatments")],
        text: "Selective treatment",
        order_detail: None,
        do_not_perform: None,
    },
    PolstOrderSpec {
        kind: "med",
        detail: "comfort",
        cat: Some((CS_LOINC, "100823-4", "Initial portable medical treatment orders")),
        codings: &[
            (CS_LOINC, "LA33475-7", "Comfort-focused treatments"),
            (CS_SNOMED, "133918004", "Comfort measures"),
        ],
        text: "Comfort-focused treatment",
        order_detail: None,
        do_not_perform: None,
    },
    PolstOrderSpec {
        kind: "intub",
        detail: "allowed",
        cat: None,
        codings: &[(CS_SNOMED, "112798008", "Insertion of endotracheal tube")],
        text: "Intubation: Allowed",
        order_detail: Some("allowed"),
        do_not_perform: Some(false),
    },
    PolstOrderSpec {
        kind: "intub",
        detail: "trial-only",
        cat: None,
        codings: &[(CS_SNOMED, "112798008", "Insertion of endotracheal tube")],
        text: "Intubation: Trial only",
        order_detail: Some("trial-only"),
        do_not_perform: Some(false),
    },
    PolstOrderSpec {
        kind: "intub",
        detail: "do-not-intubate",
        cat: None,
        codings: &[(CS_SNOMED, "112798008", "Insertion of endotracheal tube")],
        text: "Intubation: Do not intubate",
        order_detail: Some("do-not-intubate"),
        do_not_perform: Some(true),
    },
    PolstOrderSpec {
        kind: "nutr",
        detail: "long-term",
        cat: Some((CS_LOINC, "100825-9", "Medically assisted nutrition orders")),
        codings: &[(CS_SNOMED, "229912004", "Enteral feeding")],
        text: "Artificial nutrition: Long-term",
        order_detail: Some("long-term"),
        do_not_perform: Some(false),
    },
    PolstOrderSpec {
        kind: "nutr",
        detail: "trial-only",
        cat: Some((CS_LOINC, "100825-9", "Medically assisted nutrition orders")),
        codings: &[(CS_SNOMED, "229912004", "Enteral feeding")],
        text: "Artificial nutrition: Trial only",
        order_detail: Some("trial-only"),
        do_not_perform: Some(false),
    },
    PolstOrderSpec {
        kind: "nutr",
        detail: "none",
        cat: Some((CS_LOINC, "100825-9", "Medically assisted nutrition orders")),
        codings: &[(CS_SNOMED, "229912004", "Enteral feeding")],
        text: "Artificial nutrition: None",
        order_detail: Some("none"),
        do_not_perform: Some(true),
    },
    PolstOrderSpec {
        kind: "iv",
        detail: "allowed",
        cat: None,
        codings: &[(CS_SNOMED, "281800008", "Intravenous fluid replacement")],
        text: "IV fluids: Allowed",
        order_detail: Some("allowed"),
        do_not_perform: Some(false),
    },
    PolstOrderSpec {
        kind: "iv",
        detail: "comfort-only",
        cat: None,
        codings: &[(CS_SNOMED, "281800008", "Intravenous fluid replacement")],
        text: "IV fluids: Comfort only",
        order_detail: Some("comfort-only"),
        do_not_perform: Some(false),
    },
    PolstOrderSpec {
        kind: "iv",
        detail: "none",
        cat: None,
        codings: &[(CS_SNOMED, "281800008", "Intravenous fluid replacement")],
        text: "IV fluids: None",
        order_detail: Some("none"),
        do_not_perform: Some(true),
    },
    PolstOrderSpec {
        kind: "abx",
        detail: "full",
        cat: None,
        codings: &[(CS_SNOMED, "281789004", "Antibiotic therapy")],
        text: "Antibiotics: Full",
        order_detail: Some("full"),
        do_not_perform: Some(false),
    },
    PolstOrderSpec {
        kind: "abx",
        detail: "comfort-only",
        cat: None,
        codings: &[(CS_SNOMED, "281789004", "Antibiotic therapy")],
        text: "Antibiotics: Comfort only",
        order_detail: Some("comfort-only"),
        do_not_perform: Some(false),
    },
    PolstOrderSpec {
        kind: "abx",
        detail: "none",
        cat: None,
        codings: &[(CS_SNOMED, "281789004", "Antibiotic therapy")],
        text: "Antibiotics: None",
        order_detail: Some("none"),
        do_not_perform: Some(true),
    },
    PolstOrderSpec {
        kind: "xfer",
        detail: "transfer-if-needed",
        cat: None,
        codings: &[(
            CS_SNOMED,
            "19712007",
            "Patient transfer, to another health care facility",
        )],
        text: "Hospital transfer: Transfer if needed",
        order_detail: Some("transfer-if-needed"),
        do_not_perform: Some(false),
    },
    PolstOrderSpec {
        kind: "xfer",
        detail: "comfort-only-transfer",
        cat: None,
        codings: &[(
            CS_SNOMED,
            "19712007",
            "Patient transfer, to another health care facility",
        )],
        text: "Hospital transfer: Comfort-only transfer",
        order_detail: Some("comfort-only-transfer"),
        do_not_perform: Some(false),
    },
    PolstOrderSpec {
        kind: "xfer",
        detail: "do-not-transfer",
        cat: None,
        codings: &[(
            CS_SNOMED,
            "19712007",
            "Patient transfer, to another health care facility",
        )],
        text: "Hospital transfer: Do not transfer",
        order_detail: Some("do-not-transfer"),
        do_not_perform: Some(true),
    },
];

fn build_polst_sr_from_spec(spec: &PolstOrderSpec, note_text: Option<&str>) -> JsonValue {
    let mut fields: Vec<(&str, JsonValue)> = vec![("resourceType", js("ServiceRequest"))];
    if let Some((sys, code, disp)) = spec.cat {
        fields.push((
            "category",
            JsonValue::Array(vec![jobj(vec![(
                "coding",
                JsonValue::Array(vec![jcoding(sys, code, disp)]),
            )])]),
        ));
    }
    if let Some(dnp) = spec.do_not_perform {
        fields.push(("doNotPerform", JsonValue::Bool(dnp)));
    }
    let codings: Vec<JsonValue> = spec
        .codings
        .iter()
        .map(|(s, c, d)| jcoding(s, c, d))
        .collect();
    fields.push((
        "code",
        jobj(vec![
            ("coding", JsonValue::Array(codings)),
            ("text", js(spec.text)),
        ]),
    ));
    if let Some(od) = spec.order_detail {
        fields.push((
            "orderDetail",
            JsonValue::Array(vec![jobj(vec![("text", js(od))])]),
        ));
    }
    if let Some(nt) = note_text {
        fields.push((
            "note",
            JsonValue::Array(vec![jobj(vec![("text", js(nt))])]),
        ));
    }
    jobj(fields)
}

fn match_polst_sr(r: &JsonValue) -> Option<(&'static str, &'static str, Option<String>)> {
    if r.get("resourceType").and_then(|v| v.as_str()) != Some("ServiceRequest") {
        return None;
    }
    let note_text = r.get("note").and_then(|n| n.as_array()).and_then(|arr| {
        if arr.len() == 1 {
            let n0 = &arr[0];
            if n0.as_object().is_some_and(|o| o.len() == 1) {
                n0.get("text").and_then(|v| v.as_str()).map(String::from)
            } else {
                None
            }
        } else {
            None
        }
    });

    let mut r_no_note = r.clone();
    if note_text.is_some() {
        r_no_note.obj_remove("note");
    }

    for spec in POLST_ORDER_SPECS {
        if json_eq(&r_no_note, &build_polst_sr_from_spec(spec, None)) {
            return Some((spec.kind, spec.detail, note_text));
        }
    }
    None
}

// ---------------------------------------------------------------------------
// Deterministic Invariant Constants & Narrative Builders
// ---------------------------------------------------------------------------

fn adi_pref_cat() -> JsonValue {
    JsonValue::Array(vec![jobj(vec![(
        "coding",
        JsonValue::Array(vec![
            jcoding(
                CS_ADI_PREF_CAT,
                "care-experience-preference",
                "Care experience preference",
            ),
            jcoding(
                CS_LOINC,
                "81337-8",
                "Patient Goals, preferences, and priorities upon death",
            ),
        ]),
    )])])
}

fn adi_sr_cat_primary() -> JsonValue {
    jcoding(CS_LOINC, "93037-0", "Portable Medical Order Form")
}

fn adi_consent_scope() -> JsonValue {
    jobj(vec![(
        "coding",
        JsonValue::Array(vec![jcoding(CS_CSCOPE, "adr", "Advanced Care Directive")]),
    )])
}

fn adi_comp_cat() -> JsonValue {
    JsonValue::Array(vec![jobj(vec![(
        "coding",
        JsonValue::Array(vec![jcoding(
            CS_LOINC,
            "42348-3",
            "Advance Healthcare Directives",
        )]),
    )])])
}

fn adi_hpowatt() -> JsonValue {
    JsonValue::Array(vec![jcoding(
        CS_ROLE,
        "HPOWATT",
        "healthcare power of attorney",
    )])
}

fn adi_comp_type_combined() -> JsonValue {
    jobj(vec![
        (
            "coding",
            JsonValue::Array(vec![
                jcoding(
                    CS_LOINC,
                    "100821-8",
                    "National POLST form: portable medical order panel",
                ),
                jcoding(CS_LOINC, "42348-3", "Advance Healthcare Directives"),
            ]),
        ),
        (
            "text",
            js("Advance Directive and Portable Medical Orders (POLST)"),
        ),
    ])
}

fn adi_consent_cat_combined() -> JsonValue {
    JsonValue::Array(vec![jobj(vec![(
        "coding",
        JsonValue::Array(vec![
            jcoding(CS_LOINC, "42348-3", "Advance Healthcare Directives"),
            jcoding(
                CS_LOINC,
                "100821-8",
                "National POLST form: portable medical order panel",
            ),
        ]),
    )])])
}

fn adi_prov_activity_std() -> JsonValue {
    jobj(vec![
        (
            "coding",
            JsonValue::Array(vec![jcoding(CS_DATA_OP, "CREATE", "create")]),
        ),
        ("text", js("Advance directive / POLST attestation")),
    ])
}

fn adi_pref_meta(code: &str) -> Option<(&'static str, &'static str)> {
    match code {
        "75781-5" => Some(("Organ donation preference", "Organ donation")),
        "75782-3" => Some(("Autopsy preference", "Autopsy")),
        "75780-7" => Some(("Preferred place of care", "Preferred place of care")),
        "81364-2" => Some(("Religious or cultural beliefs", "Religious/cultural note")),
        _ => None,
    }
}

fn derive_adi_proxy_div(r: &JsonValue, proxy_ord: usize) -> String {
    let nm = r
        .get("name")
        .and_then(|v| v.as_array())
        .and_then(|a| a.first())
        .map(|n0| {
            if let Some(t) = n0.get("text").and_then(|v| v.as_str()) {
                if !t.is_empty() {
                    return String::from(t);
                }
            }
            let mut parts: Vec<&str> = Vec::new();
            if let Some(giv) = n0.get("given").and_then(|v| v.as_array()) {
                for g in giv {
                    if let Some(gs) = g.as_str() {
                        parts.push(gs);
                    }
                }
            }
            if let Some(fam) = n0.get("family").and_then(|v| v.as_str()) {
                parts.push(fam);
            }
            parts.join(" ")
        })
        .unwrap_or_default();
    format!("{XHTML_PREFIX}Priority {proxy_ord}: {}{XHTML_SUFFIX}", xml_escape(&nm))
}

fn build_adi_sections(entries: &[JsonValue]) -> Vec<JsonValue> {
    let mut sr_refs: Vec<JsonValue> = Vec::new();
    let mut sr_items: Vec<String> = Vec::new();
    let mut rp_refs: Vec<JsonValue> = Vec::new();
    let mut rp_items: Vec<String> = Vec::new();
    let mut pref_refs: Vec<JsonValue> = Vec::new();
    let mut pref_items: Vec<String> = Vec::new();
    let mut auth_refs: Vec<JsonValue> = Vec::new();
    let mut consent_res: Option<&JsonValue> = None;

    let mut rp_ord = 0usize;
    for (i, entry) in entries.iter().enumerate().skip(1) {
        let Some(r) = entry.get("resource") else {
            continue;
        };
        let rt = r
            .get("resourceType")
            .and_then(|v| v.as_str())
            .unwrap_or("");
        let rf = jref(&format!("resource:{i}"));
        match rt {
            "ServiceRequest" => {
                sr_refs.push(rf);
                let code0 = r
                    .get("code")
                    .and_then(|c| c.get("coding"))
                    .and_then(|a| a.as_array())
                    .and_then(|a| a.first())
                    .and_then(|c| c.get("code"))
                    .and_then(|v| v.as_str())
                    .unwrap_or("");
                let txt = r
                    .get("code")
                    .and_then(|c| c.get("text"))
                    .and_then(|v| v.as_str())
                    .unwrap_or("");
                let label = if txt.is_empty() {
                    let disp = r
                        .get("code")
                        .and_then(|c| c.get("coding"))
                        .and_then(|a| a.as_array())
                        .and_then(|a| a.first())
                        .and_then(|c| c.get("display"))
                        .and_then(|v| v.as_str())
                        .unwrap_or(code0);
                    if r.get("doNotPerform").and_then(|v| v.as_bool()) == Some(true) {
                        format!("CPR: Do Not Perform: {disp}")
                    } else {
                        String::from(disp)
                    }
                } else if code0 == "304253006" || code0 == "304252001" {
                    format!("CPR: {txt}")
                } else if matches!(code0, "LA33473-2" | "LA33474-0" | "LA33475-7") {
                    format!("Medical interventions: {txt}")
                } else {
                    String::from(txt)
                };
                sr_items.push(format!("<li>{}</li>", xml_escape(&label)));
            }
            "RelatedPerson" => {
                rp_ord += 1;
                rp_refs.push(rf);
                let nm = r
                    .get("name")
                    .and_then(|v| v.as_array())
                    .and_then(|a| a.first())
                    .and_then(|n| n.get("text"))
                    .and_then(|v| v.as_str())
                    .unwrap_or("");
                let rel = r
                    .get("relationship")
                    .and_then(|v| v.as_array())
                    .and_then(|a| a.get(1))
                    .map(|r1| cc_label(Some(r1)))
                    .unwrap_or_default();
                let tel = r
                    .get("telecom")
                    .and_then(|v| v.as_array())
                    .and_then(|a| a.first())
                    .and_then(|t| t.get("value"))
                    .and_then(|v| v.as_str())
                    .unwrap_or("");
                let mut paren_parts: Vec<&str> = Vec::new();
                if !rel.is_empty() {
                    paren_parts.push(&rel);
                }
                if !tel.is_empty() {
                    paren_parts.push(tel);
                }
                let line = if paren_parts.is_empty() {
                    format!("Priority {rp_ord}: {nm}")
                } else {
                    format!("Priority {rp_ord}: {nm} ({})", paren_parts.join(", "))
                };
                rp_items.push(format!("<li>{}</li>", xml_escape(&line)));
            }
            "Observation" => {
                pref_refs.push(rf);
                let code = r
                    .get("code")
                    .and_then(|c| c.get("coding"))
                    .and_then(|a| a.as_array())
                    .and_then(|a| a.first())
                    .and_then(|c| c.get("code"))
                    .and_then(|v| v.as_str())
                    .unwrap_or("");
                let prefix = adi_pref_meta(code)
                    .map(|(_, p)| String::from(p))
                    .unwrap_or_else(|| cc_label(r.get("code")));
                let val = if let Some(vs) = r.get("valueString").and_then(|v| v.as_str()) {
                    String::from(vs)
                } else if let Some(vc) = r.get("valueCodeableConcept") {
                    let c0 = vc
                        .get("coding")
                        .and_then(|a| a.as_array())
                        .and_then(|a| a.first())
                        .and_then(|c| c.get("code"))
                        .and_then(|v| v.as_str())
                        .unwrap_or("");
                    if code == "75781-5" && c0 == "161034004" {
                        String::from("No")
                    } else if code == "75781-5" && c0 == "105461009" {
                        let vt = vc.get("text").and_then(|v| v.as_str()).unwrap_or("");
                        if vt.contains("specified") {
                            String::from("Yes (specified)")
                        } else if vt.contains("any") {
                            String::from("Yes (any)")
                        } else {
                            String::from("Yes")
                        }
                    } else {
                        cc_label(Some(vc))
                    }
                } else {
                    String::new()
                };
                pref_items.push(format!("<li>{}</li>", xml_escape(&format!("{prefix}: {val}"))));
            }
            "Goal" => {
                pref_refs.push(rf);
                let desc = r
                    .get("description")
                    .and_then(|d| d.get("text"))
                    .and_then(|v| v.as_str())
                    .unwrap_or("");
                pref_items.push(format!(
                    "<li>{}</li>",
                    xml_escape(&format!("What matters most: {desc}"))
                ));
            }
            "Consent" => {
                auth_refs.push(rf);
                consent_res = Some(r);
            }
            "Provenance" => {
                auth_refs.push(rf);
            }
            _ => {}
        }
    }

    let mut sections: Vec<JsonValue> = Vec::new();
    if !sr_refs.is_empty() {
        sections.push(jobj(vec![
            ("title", js("Portable Medical Orders")),
            (
                "code",
                jobj(vec![(
                    "coding",
                    JsonValue::Array(vec![jcoding(
                        CS_LOINC,
                        "93037-0",
                        "Portable Medical Order Form",
                    )]),
                )]),
            ),
            (
                "text",
                jobj(vec![
                    ("status", js("generated")),
                    (
                        "div",
                        js(&format!(
                            "{XHTML_PREFIX}<ul>{}</ul>{XHTML_SUFFIX}",
                            sr_items.join("")
                        )),
                    ),
                ]),
            ),
            ("entry", JsonValue::Array(sr_refs)),
        ]));
    }
    if !rp_refs.is_empty() {
        sections.push(jobj(vec![
            ("title", js("Healthcare Agents")),
            (
                "code",
                jobj(vec![(
                    "coding",
                    JsonValue::Array(vec![jcoding(
                        CS_LOINC,
                        "81335-2",
                        "Patient Healthcare agent",
                    )]),
                )]),
            ),
            (
                "text",
                jobj(vec![
                    ("status", js("generated")),
                    (
                        "div",
                        js(&format!(
                            "{XHTML_PREFIX}<ul>{}</ul>{XHTML_SUFFIX}",
                            rp_items.join("")
                        )),
                    ),
                ]),
            ),
            ("entry", JsonValue::Array(rp_refs)),
        ]));
    }
    if !pref_refs.is_empty() {
        sections.push(jobj(vec![
            ("title", js("Care Experience Preferences and Goals")),
            (
                "code",
                jobj(vec![(
                    "coding",
                    JsonValue::Array(vec![jcoding(
                        CS_LOINC,
                        "81337-8",
                        "Patient Goals, preferences, and priorities upon death",
                    )]),
                )]),
            ),
            (
                "text",
                jobj(vec![
                    ("status", js("generated")),
                    (
                        "div",
                        js(&format!(
                            "{XHTML_PREFIX}<ul>{}</ul>{XHTML_SUFFIX}",
                            pref_items.join("")
                        )),
                    ),
                ]),
            ),
            ("entry", JsonValue::Array(pref_refs)),
        ]));
    }
    if !auth_refs.is_empty() {
        if let Some(cr) = consent_res {
            let start = cr
                .get("provision")
                .and_then(|p| p.get("period"))
                .and_then(|p| p.get("start"))
                .and_then(|v| v.as_str())
                .or_else(|| cr.get("dateTime").and_then(|v| v.as_str()))
                .unwrap_or("");
            let end = cr
                .get("provision")
                .and_then(|p| p.get("period"))
                .and_then(|p| p.get("end"))
                .and_then(|v| v.as_str())
                .unwrap_or("");
            let jur = cr
                .get("policyRule")
                .and_then(|p| p.get("text"))
                .and_then(|v| v.as_str())
                .unwrap_or("");
            let mut line = format!("Effective {start}");
            if !end.is_empty() {
                line.push_str("; review ");
                line.push_str(end);
            }
            if !jur.is_empty() && jur != "Unspecified jurisdiction" {
                line.push_str(" (");
                line.push_str(jur);
                line.push(')');
            }
            sections.push(jobj(vec![
                ("title", js("Advance Directive Consent and Authority")),
                (
                    "code",
                    jobj(vec![(
                        "coding",
                        JsonValue::Array(vec![jcoding(
                            CS_LOINC,
                            "42348-3",
                            "Advance Healthcare Directives",
                        )]),
                    )]),
                ),
                (
                    "text",
                    jobj(vec![
                        ("status", js("generated")),
                        (
                            "div",
                            js(&format!(
                                "{XHTML_PREFIX}<ul><li>{}</li></ul>{XHTML_SUFFIX}",
                                xml_escape(&line)
                            )),
                        ),
                    ]),
                ),
                ("entry", JsonValue::Array(auth_refs)),
            ]));
        }
    }
    sections
}

fn any_ref_points_in_range(v: &JsonValue, lo: usize, hi: usize) -> bool {
    match v {
        JsonValue::Array(arr) => arr.iter().any(|x| any_ref_points_in_range(x, lo, hi)),
        JsonValue::Object(entries) => entries.iter().any(|(k, val)| {
            if k == "reference" {
                if let Some(s) = val.as_str() {
                    if let Some(rest) = s.strip_prefix("resource:") {
                        if let Ok(n) = rest.parse::<usize>() {
                            return n >= lo && n < hi;
                        }
                    }
                    false
                } else {
                    any_ref_points_in_range(val, lo, hi)
                }
            } else {
                any_ref_points_in_range(val, lo, hi)
            }
        }),
        _ => false,
    }
}

fn shift_resource_refs(v: &mut JsonValue, threshold: usize, delta: isize) {
    match v {
        JsonValue::Array(arr) => {
            for item in arr {
                shift_resource_refs(item, threshold, delta);
            }
        }
        JsonValue::Object(entries) => {
            for (k, val) in entries.iter_mut() {
                if k == "reference" {
                    if let JsonValue::String(s) = val {
                        if let Some(rest) = s.strip_prefix("resource:") {
                            if let Ok(n) = rest.parse::<usize>() {
                                if n >= threshold {
                                    let new_n = (n as isize + delta) as usize;
                                    *s = format!("resource:{new_n}");
                                }
                            }
                        }
                    } else {
                        shift_resource_refs(val, threshold, delta);
                    }
                } else {
                    shift_resource_refs(val, threshold, delta);
                }
            }
        }
        _ => {}
    }
}

// ---------------------------------------------------------------------------
// Open-World Marker Escaping (0 bytes on closed-profile & meta-bearing OOD)
// ---------------------------------------------------------------------------

fn strip_open_world(bundle: &JsonValue) -> JsonValue {
    let mut b = bundle.clone();
    if b.get("meta").is_none() {
        b.obj_set(String::from("meta"), jobj(vec![("versionId", js("@ow"))]));
    } else if let Some(meta) = b.get_mut("meta") {
        if let Some(JsonValue::String(vid)) = meta.get_mut("versionId") {
            if vid.starts_with("@ow") || vid.starts_with("@@") {
                vid.insert(0, '@');
            }
        }
    }
    b
}

fn hydrate_open_world(lean: &JsonValue) -> JsonValue {
    let mut b = lean.clone();
    if let Some(meta) = b.get("meta") {
        if json_eq(meta, &jobj(vec![("versionId", js("@ow"))])) {
            b.obj_remove("meta");
            return b;
        }
    }
    if let Some(meta) = b.get_mut("meta") {
        if let Some(JsonValue::String(vid)) = meta.get_mut("versionId") {
            if vid.starts_with("@@ow") || vid.starts_with("@@@") {
                vid.remove(0);
            }
        }
    }
    b
}

// ---------------------------------------------------------------------------
// AdiInvariantHook Implementation
// ---------------------------------------------------------------------------

pub struct AdiInvariantHook;

impl InvariantHook for AdiInvariantHook {
    fn id(&self) -> &'static str {
        "adi-polst-v3-flattuple"
    }

    fn strip(&self, bundle: &JsonValue) -> Result<JsonValue> {
        if !is_closed_adi_bundle(bundle) {
            return Ok(strip_open_world(bundle));
        }

        // Strict closed-profile validation (rejects all 12 negative fixtures!)
        validate_closed_adi_bundle(bundle)?;

        let mut b = bundle.clone();
        normalize_closed_refs(&mut b);

        // Snapshot normalized entries for deterministic Composition.section derivation
        let orig_entries: Vec<JsonValue> = b
            .get("entry")
            .and_then(|v| v.as_array())
            .map(|s| s.to_vec())
            .unwrap_or_default();

        // Strip Bundle-level invariants (presence of `meta` distinguishes open-world on decode!)
        b.obj_remove("meta");
        if b.get("type").and_then(|v| v.as_str()) == Some("document") {
            b.obj_remove("type");
        }

        let comp_date: Option<String> = orig_entries
            .first()
            .and_then(|e| e.get("resource"))
            .and_then(|r| r.get("date"))
            .and_then(|v| v.as_str())
            .map(String::from);
        let comp_day: Option<String> = comp_date
            .as_deref()
            .filter(|s| s.len() >= 10)
            .map(|s| String::from(&s[..10]));
        let comp_author_ref: Option<String> = orig_entries
            .first()
            .and_then(|e| e.get("resource"))
            .and_then(|r| r.get("author"))
            .and_then(|v| v.as_array())
            .and_then(|a| a.first())
            .and_then(|a0| a0.get("reference"))
            .and_then(|v| v.as_str())
            .map(String::from);

        if let Some(cd) = comp_date.as_deref() {
            if b.get("timestamp").and_then(|v| v.as_str()) == Some(cd) {
                b.obj_remove("timestamp");
            }
        }

        let derived_sections = build_adi_sections(&orig_entries);
        let derived_sections_val = JsonValue::Array(derived_sections.clone());

        // Step 1 + Step 3 resource-level invariant stripping
        let mut rp_ord = 0usize;
        let entries_mut = b
            .get_mut("entry")
            .and_then(|v| v.as_array_mut())
            .ok_or(EngineError::Malformed("Bundle.entry missing"))?;

        for (i, entry) in entries_mut.iter_mut().enumerate() {
            let Some(r) = entry.get_mut("resource") else {
                continue;
            };
            let rt = r
                .get("resourceType")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .to_string();

            if r.get("id").and_then(|v| v.as_str()) == Some(i.to_string().as_str()) {
                r.obj_remove("id");
            }
            if let Some(exp_prof) = adi_profile_for_rt(&rt) {
                let exp_meta = jobj(vec![("profile", JsonValue::Array(vec![js(&exp_prof)]))]);
                if r.get("meta").is_some_and(|m| json_eq(m, &exp_meta)) {
                    r.obj_remove("meta");
                }
            }

            match rt.as_str() {
                "Composition" => {
                    if r.get("status").and_then(|v| v.as_str()) == Some("final") {
                        r.obj_remove("status");
                    }
                    if r.get("category")
                        .is_some_and(|c| json_eq(c, &adi_comp_cat()))
                    {
                        r.obj_remove("category");
                    }
                    if r.get("subject")
                        .is_some_and(|s| json_eq(s, &jref("resource:1")))
                    {
                        r.obj_remove("subject");
                    }
                    // Combined type + deterministic title
                    if r.get("type")
                        .is_some_and(|t| json_eq(t, &adi_comp_type_combined()))
                    {
                        r.obj_set(String::from("type"), jobj(vec![("text", js("@comb"))]));
                        if r.get("title").and_then(|v| v.as_str())
                            == Some("Advance Healthcare Directive and Portable Medical Orders (POLST)")
                        {
                            r.obj_remove("title");
                        }
                    } else {
                        let first_disp = r
                            .get("type")
                            .and_then(|t| t.get("coding"))
                            .and_then(|c| c.as_array())
                            .and_then(|a| a.first())
                            .and_then(|c0| c0.get("display"))
                            .and_then(|v| v.as_str())
                            .map(String::from);
                        if let Some(fd) = first_disp {
                            if r.get("title").and_then(|v| v.as_str()) == Some(fd.as_str()) {
                                r.obj_remove("title");
                            }
                        }
                    }
                    // Attester defaults
                    if let Some(att) = r.get_mut("attester").and_then(|v| v.as_array_mut()) {
                        for a in att.iter_mut() {
                            if let Some(cd) = comp_date.as_deref() {
                                if a.get("time").and_then(|v| v.as_str()) == Some(cd) {
                                    a.obj_remove("time");
                                }
                            }
                            let mode = a
                                .get("mode")
                                .and_then(|v| v.as_str())
                                .unwrap_or("")
                                .to_string();
                            if mode == "personal"
                                && a.get("party")
                                    .is_some_and(|p| json_eq(p, &jref("resource:1")))
                            {
                                a.obj_remove("party");
                            } else if mode == "professional" {
                                if let Some(ar) = comp_author_ref.as_deref() {
                                    if a.get("party").is_some_and(|p| json_eq(p, &jref(ar))) {
                                        a.obj_remove("party");
                                    }
                                }
                            }
                        }
                    }
                    // Section derivation (full or per-section text)
                    if let Some(sec) = r.get("section") {
                        if json_eq(sec, &derived_sections_val) {
                            r.obj_remove("section");
                        } else if let Some(sec_arr) =
                            r.get_mut("section").and_then(|v| v.as_array_mut())
                        {
                            for s in sec_arr.iter_mut() {
                                let title = s.get("title").and_then(|v| v.as_str());
                                if let Some(d_match) = derived_sections
                                    .iter()
                                    .find(|d| d.get("title").and_then(|v| v.as_str()) == title)
                                {
                                    if let (Some(st), Some(dt)) =
                                        (s.get("text"), d_match.get("text"))
                                    {
                                        if json_eq(st, dt) {
                                            s.obj_remove("text");
                                        }
                                    }
                                }
                            }
                        }
                    }
                }
                "RelatedPerson" => {
                    rp_ord += 1;
                    let exp_text = jobj(vec![
                        ("status", js("generated")),
                        ("div", js(&derive_adi_proxy_div(r, rp_ord))),
                    ]);
                    if r.get("text").is_some_and(|t| json_eq(t, &exp_text)) {
                        r.obj_remove("text");
                    }
                    if r.get("active").and_then(|v| v.as_bool()) == Some(true) {
                        r.obj_remove("active");
                    }
                    if r.get("patient")
                        .is_some_and(|p| json_eq(p, &jref("resource:1")))
                    {
                        r.obj_remove("patient");
                    }
                    if let Some(rels) = r.get_mut("relationship").and_then(|v| v.as_array_mut()) {
                        if let Some(r0) = rels.first_mut() {
                            if r0
                                .get("coding")
                                .is_some_and(|c| json_eq(c, &adi_hpowatt()))
                            {
                                r0.obj_remove("coding");
                            }
                        }
                    }
                    // Phone mobile rank 1 / home rank 2 defaults (only if matching canonical order!)
                    if let Some(tels) = r.get_mut("telecom").and_then(|v| v.as_array_mut()) {
                        let mut phone_idx = 0usize;
                        for t in tels.iter_mut() {
                            if t.get("system").and_then(|v| v.as_str()) == Some("phone") {
                                phone_idx += 1;
                                if phone_idx == 1
                                    && t.get("use").and_then(|v| v.as_str()) == Some("mobile")
                                    && t.get("rank").and_then(|v| v.as_exact_i64()) == Some(1)
                                {
                                    t.obj_remove("use");
                                    t.obj_remove("rank");
                                } else if phone_idx == 2
                                    && t.get("use").and_then(|v| v.as_str()) == Some("home")
                                    && t.get("rank").and_then(|v| v.as_exact_i64()) == Some(2)
                                {
                                    t.obj_remove("use");
                                    t.obj_remove("rank");
                                }
                            }
                        }
                    }
                }
                "Consent" => {
                    if r.get("status").and_then(|v| v.as_str()) == Some("active") {
                        r.obj_remove("status");
                    }
                    if r.get("scope")
                        .is_some_and(|s| json_eq(s, &adi_consent_scope()))
                    {
                        r.obj_remove("scope");
                    }
                    if r.get("patient")
                        .is_some_and(|p| json_eq(p, &jref("resource:1")))
                    {
                        r.obj_remove("patient");
                    }
                    if let Some(cd) = comp_day.as_deref() {
                        if r.get("dateTime").and_then(|v| v.as_str()) == Some(cd) {
                            r.obj_remove("dateTime");
                        }
                    }
                    if r.get("policyRule")
                        .is_some_and(|p| json_eq(p, &jobj(vec![("text", js("Unspecified jurisdiction"))])))
                    {
                        r.obj_remove("policyRule");
                    }
                    if let Some(prov) = r.get_mut("provision") {
                        if prov.get("type").and_then(|v| v.as_str()) == Some("permit") {
                            prov.obj_remove("type");
                        }
                        if let Some(per) = prov.get_mut("period") {
                            if let Some(cd) = comp_day.as_deref() {
                                if per.get("start").and_then(|v| v.as_str()) == Some(cd) {
                                    per.obj_remove("start");
                                }
                            }
                            if obj_is_empty(per) {
                                prov.obj_remove("period");
                            }
                        }
                        if let Some(actors) = prov.get_mut("actor").and_then(|v| v.as_array_mut()) {
                            for act in actors.iter_mut() {
                                if let Some(role) = act.get_mut("role") {
                                    if role
                                        .get("coding")
                                        .is_some_and(|c| json_eq(c, &adi_hpowatt()))
                                    {
                                        role.obj_remove("coding");
                                    } else if role.get("coding").is_none() {
                                        role.obj_set(
                                            String::from("coding"),
                                            JsonValue::Array(vec![jobj(vec![("code", js("@none"))])]),
                                        );
                                    }
                                }
                            }
                        }
                    }
                }
                "ServiceRequest" => {
                    if r.get("status").and_then(|v| v.as_str()) == Some("active") {
                        r.obj_remove("status");
                    }
                    if r.get("intent").and_then(|v| v.as_str()) == Some("order") {
                        r.obj_remove("intent");
                    }
                    let strip_full_cat = r
                        .get("category")
                        .and_then(|v| v.as_array())
                        .is_some_and(|cats| {
                            cats.len() == 1
                                && cats[0]
                                    .get("coding")
                                    .and_then(|c| c.as_array())
                                    .is_some_and(|cs| {
                                        cs.len() == 1 && json_eq(&cs[0], &adi_sr_cat_primary())
                                    })
                        });
                    if strip_full_cat {
                        r.obj_remove("category");
                    } else if let Some(cats) =
                        r.get_mut("category").and_then(|v| v.as_array_mut())
                    {
                        if let Some(c0) = cats.first_mut() {
                            if let Some(cs) = c0.get_mut("coding").and_then(|v| v.as_array_mut()) {
                                if cs
                                    .first()
                                    .is_some_and(|x| json_eq(x, &adi_sr_cat_primary()))
                                {
                                    cs.remove(0);
                                }
                            }
                        }
                    }
                    if r.get("subject")
                        .is_some_and(|s| json_eq(s, &jref("resource:1")))
                    {
                        r.obj_remove("subject");
                    }
                    if let Some(cd) = comp_day.as_deref() {
                        if r.get("authoredOn").and_then(|v| v.as_str()) == Some(cd) {
                            r.obj_remove("authoredOn");
                        }
                    }
                    if let Some(ar) = comp_author_ref.as_deref().filter(|a| *a != "resource:1") {
                        if r.get("requester").is_some_and(|req| json_eq(req, &jref(ar))) {
                            r.obj_remove("requester");
                        }
                    }
                }
                "Observation" => {
                    let c0 = r
                        .get("code")
                        .and_then(|c| c.get("coding"))
                        .and_then(|a| a.as_array())
                        .and_then(|a| a.first())
                        .and_then(|x| x.get("code"))
                        .and_then(|v| v.as_str())
                        .unwrap_or("")
                        .to_string();
                    if let Some((obs_text, _)) = adi_pref_meta(&c0) {
                        let exp_text = jobj(vec![
                            ("status", js("generated")),
                            ("div", js(&format!("{XHTML_PREFIX}{obs_text}{XHTML_SUFFIX}"))),
                        ]);
                        if r.get("text").is_some_and(|t| json_eq(t, &exp_text)) {
                            r.obj_remove("text");
                        }
                    }
                    if r.get("status").and_then(|v| v.as_str()) == Some("final") {
                        r.obj_remove("status");
                    }
                    if r.get("category")
                        .is_some_and(|c| json_eq(c, &adi_pref_cat()))
                    {
                        r.obj_remove("category");
                    }
                    if r.get("subject")
                        .is_some_and(|s| json_eq(s, &jref("resource:1")))
                    {
                        r.obj_remove("subject");
                    }
                    if let Some(cd) = comp_day.as_deref() {
                        if r.get("effectiveDateTime").and_then(|v| v.as_str()) == Some(cd) {
                            r.obj_remove("effectiveDateTime");
                        }
                    }
                    if c0 == "81364-2" {
                        if let Some(code_obj) = r.get_mut("code") {
                            if code_obj.get("text").and_then(|v| v.as_str())
                                == Some("Religious or cultural preferences")
                            {
                                code_obj.obj_remove("text");
                            }
                        }
                    }
                    if c0 == "75781-5" {
                        if let Some(vc) = r.get_mut("valueCodeableConcept") {
                            let vc_code = vc
                                .get("coding")
                                .and_then(|a| a.as_array())
                                .and_then(|a| a.first())
                                .and_then(|x| x.get("code"))
                                .and_then(|v| v.as_str());
                            if vc_code == Some("161034004")
                                && vc.get("text").and_then(|v| v.as_str())
                                    == Some("No organ or tissue donation")
                            {
                                vc.obj_remove("text");
                            }
                        }
                    }
                }
                "Goal" => {
                    let desc = r
                        .get("description")
                        .and_then(|d| d.get("text"))
                        .and_then(|v| v.as_str())
                        .unwrap_or("");
                    let exp_text = jobj(vec![
                        ("status", js("generated")),
                        (
                            "div",
                            js(&format!("{XHTML_PREFIX}{}{XHTML_SUFFIX}", xml_escape(desc))),
                        ),
                    ]);
                    if r.get("text").is_some_and(|t| json_eq(t, &exp_text)) {
                        r.obj_remove("text");
                    }
                    if r.get("lifecycleStatus").and_then(|v| v.as_str()) == Some("active") {
                        r.obj_remove("lifecycleStatus");
                    }
                    if r.get("subject")
                        .is_some_and(|s| json_eq(s, &jref("resource:1")))
                    {
                        r.obj_remove("subject");
                    }
                    if r.get("expressedBy")
                        .is_some_and(|e| json_eq(e, &jref("resource:1")))
                    {
                        r.obj_remove("expressedBy");
                    }
                    let exp_cat = JsonValue::Array(vec![jobj(vec![(
                        "coding",
                        JsonValue::Array(vec![jcoding(CS_LOINC, "87528-6", "Personal health goal")]),
                    )])]);
                    if r.get("category").is_some_and(|c| json_eq(c, &exp_cat)) {
                        r.obj_remove("category");
                    }
                }
                "Practitioner" => {
                    if let Some(ids) = r.get_mut("identifier").and_then(|v| v.as_array_mut()) {
                        if let Some(id0) = ids.first_mut() {
                            if id0.get("system").and_then(|v| v.as_str()) == Some(SID_US_NPI) {
                                id0.obj_remove("system");
                            }
                        }
                    }
                    if let Some(quals) =
                        r.get_mut("qualification").and_then(|v| v.as_array_mut())
                    {
                        if let Some(q0) = quals.first_mut() {
                            if let Some(qcode) = q0.get_mut("code") {
                                let is_md = qcode
                                    .get("coding")
                                    .and_then(|a| a.as_array())
                                    .and_then(|a| a.first())
                                    .and_then(|c| c.get("code"))
                                    .and_then(|v| v.as_str())
                                    == Some("MD");
                                if is_md
                                    && qcode.get("text").and_then(|v| v.as_str()) == Some("MD/DO")
                                {
                                    qcode.obj_remove("text");
                                }
                            }
                        }
                    }
                }
                "Provenance" => {
                    if r.get("target")
                        .is_some_and(|t| json_eq(t, &JsonValue::Array(vec![jref("resource:0")])))
                    {
                        r.obj_remove("target");
                    }
                    if let Some(cd) = comp_date.as_deref() {
                        if r.get("recorded").and_then(|v| v.as_str()) == Some(cd) {
                            r.obj_remove("recorded");
                        }
                    }
                    if r.get("activity")
                        .is_some_and(|a| json_eq(a, &adi_prov_activity_std()))
                    {
                        r.obj_remove("activity");
                    }
                    // R4 Provenance.agent[].type is a single CodeableConcept
                    if let Some(agents) = r.get_mut("agent").and_then(|v| v.as_array_mut()) {
                        for ag in agents.iter_mut() {
                            let is_author_who = ag
                                .get("who")
                                .is_some_and(|w| json_eq(w, &jref("resource:1")));
                            let is_verif_who = comp_author_ref.as_deref().is_some_and(|ar| {
                                ag.get("who").is_some_and(|w| json_eq(w, &jref(ar)))
                            });
                            let is_attest_who = ag
                                .get("who")
                                .is_some_and(|w| {
                                    w.get("display").and_then(|v| v.as_str()).is_some()
                                        && w.get("reference").is_none()
                                });
                            let exp_author = jobj(vec![(
                                "coding",
                                JsonValue::Array(vec![jcoding(CS_PROV_PART, "author", "Author")]),
                            )]);
                            let exp_verif = jobj(vec![(
                                "coding",
                                JsonValue::Array(vec![jcoding(
                                    CS_PROV_PART,
                                    "verifier",
                                    "Verifier",
                                )]),
                            )]);
                            let exp_attest = jobj(vec![(
                                "coding",
                                JsonValue::Array(vec![jcoding(
                                    CS_PROV_PART,
                                    "attester",
                                    "Attester",
                                )]),
                            )]);
                            if is_author_who && ag.get("type").is_some_and(|t| json_eq(t, &exp_author)) {
                                ag.obj_remove("type");
                            } else if is_verif_who
                                && ag.get("type").is_some_and(|t| json_eq(t, &exp_verif))
                            {
                                ag.obj_remove("type");
                            } else if is_attest_who
                                && ag.get("type").is_some_and(|t| json_eq(t, &exp_attest))
                            {
                                ag.obj_remove("type");
                            }
                        }
                    }
                    if let Some(cd) = comp_date.as_deref() {
                        if let Some(sig) = r.get("signature") {
                            let mut exp_sigs = vec![jobj(vec![
                                (
                                    "type",
                                    JsonValue::Array(vec![jcoding(
                                        CS_ASTM_SIG,
                                        "1.2.840.10065.1.12.1.1",
                                        "Author's Signature",
                                    )]),
                                ),
                                ("when", js(cd)),
                                ("who", jref("resource:1")),
                            ])];
                            if let Some(ar) = comp_author_ref.as_deref() {
                                if ar != "resource:1" {
                                    exp_sigs.push(jobj(vec![
                                        (
                                            "type",
                                            JsonValue::Array(vec![jcoding(
                                                CS_ASTM_SIG,
                                                "1.2.840.10065.1.12.1.5",
                                                "Verification Signature",
                                            )]),
                                        ),
                                        ("when", js(cd)),
                                        ("who", jref(ar)),
                                    ]));
                                }
                            }
                            if json_eq(sig, &JsonValue::Array(exp_sigs)) {
                                r.obj_set(
                                    String::from("signature"),
                                    JsonValue::Array(vec![jobj(vec![("when", js("@std"))])]),
                                );
                            }
                        }
                    }
                }
                _ => {}
            }
        }

        // Cross-resource Consent <-> Composition / RelatedPerson invariants
        let comp_type_snapshot = b
            .get("entry")
            .and_then(|v| v.as_array())
            .and_then(|a| a.first())
            .and_then(|e| e.get("resource"))
            .and_then(|r| r.get("type"))
            .cloned();
        let comp_has_personal_attester = b
            .get("entry")
            .and_then(|v| v.as_array())
            .and_then(|a| a.first())
            .and_then(|e| e.get("resource"))
            .and_then(|r| r.get("attester"))
            .and_then(|v| v.as_array())
            .is_some_and(|arr| {
                arr.iter()
                    .any(|a| a.get("mode").and_then(|v| v.as_str()) == Some("personal"))
            });

        let consent_idx = b
            .get("entry")
            .and_then(|v| v.as_array())
            .and_then(|a| {
                a.iter().position(|e| {
                    e.get("resource")
                        .and_then(|r| r.get("resourceType"))
                        .and_then(|v| v.as_str())
                        == Some("Consent")
                })
            });

        if let Some(ci) = consent_idx {
            // Collect RelatedPerson indices and strip Consent.category / performer / actor.reference
            let rp_indices: Vec<usize> = b
                .get("entry")
                .and_then(|v| v.as_array())
                .map(|a| {
                    a.iter()
                        .enumerate()
                        .filter_map(|(idx, e)| {
                            if e.get("resource")
                                .and_then(|r| r.get("resourceType"))
                                .and_then(|v| v.as_str())
                                == Some("RelatedPerson")
                            {
                                Some(idx)
                            } else {
                                None
                            }
                        })
                        .collect()
                })
                .unwrap_or_default();

            let mut stripped_rp_scopes: Vec<(usize, String)> = Vec::new();

            if let Some(consent) = b
                .get_mut("entry")
                .and_then(|v| v.as_array_mut())
                .and_then(|a| a.get_mut(ci))
                .and_then(|e| e.get_mut("resource"))
            {
                let is_comb = comp_type_snapshot
                    .as_ref()
                    .and_then(|t| t.get("text"))
                    .and_then(|v| v.as_str())
                    == Some("@comb");
                if is_comb
                    && consent
                        .get("category")
                        .is_some_and(|c| json_eq(c, &adi_consent_cat_combined()))
                {
                    consent.obj_remove("category");
                } else if let Some(c0) = comp_type_snapshot
                    .as_ref()
                    .and_then(|t| t.get("coding"))
                    .and_then(|v| v.as_array())
                    .filter(|arr| arr.len() == 1)
                    .and_then(|arr| arr.first())
                {
                    let exp_cat = JsonValue::Array(vec![
                        jobj(vec![(
                            "coding",
                            JsonValue::Array(vec![jcoding(
                                CS_LOINC,
                                "42348-3",
                                "Advance Healthcare Directives",
                            )]),
                        )]),
                        jobj(vec![("coding", JsonValue::Array(vec![c0.clone()]))]),
                    ]);
                    if consent.get("category").is_some_and(|c| json_eq(c, &exp_cat)) {
                        consent.obj_remove("category");
                    }
                }

                if comp_has_personal_attester
                    && consent
                        .get("performer")
                        .is_some_and(|p| json_eq(p, &JsonValue::Array(vec![jref("resource:1")])))
                {
                    consent.obj_remove("performer");
                }

                if let Some(actors) = consent
                    .get_mut("provision")
                    .and_then(|p| p.get_mut("actor"))
                    .and_then(|a| a.as_array_mut())
                {
                    for (rp_k, &rp_entry_idx) in rp_indices.iter().enumerate() {
                        if let Some(act) = actors.get_mut(rp_k) {
                            if act
                                .get("reference")
                                .is_some_and(|rf| json_eq(rf, &jref(&format!("resource:{rp_entry_idx}"))))
                            {
                                act.obj_remove("reference");
                                let scope_txt = act
                                    .get("role")
                                    .and_then(|rl| rl.get("text"))
                                    .and_then(|v| v.as_str())
                                    .or_else(|| {
                                        act.get("role")
                                            .and_then(|rl| rl.get("coding"))
                                            .and_then(|a| a.as_array())
                                            .and_then(|a| a.first())
                                            .and_then(|c| c.get("display"))
                                            .and_then(|v| v.as_str())
                                    })
                                    .unwrap_or("");
                                if !scope_txt.is_empty() {
                                    stripped_rp_scopes.push((
                                        rp_entry_idx,
                                        format!("Priority {}: {scope_txt}", rp_k + 1),
                                    ));
                                }
                            }
                        }
                    }
                }
            }

            // Strip duplicate RelatedPerson.relationship[0] when it exactly matches Priority k: <scope>
            if let Some(entries_mut) = b.get_mut("entry").and_then(|v| v.as_array_mut()) {
                for (rp_entry_idx, exp_txt) in stripped_rp_scopes {
                    if let Some(rels) = entries_mut
                        .get_mut(rp_entry_idx)
                        .and_then(|e| e.get_mut("resource"))
                        .and_then(|r| r.get_mut("relationship"))
                        .and_then(|v| v.as_array_mut())
                    {
                        if rels
                            .first()
                            .is_some_and(|r0| json_eq(r0, &jobj(vec![("text", js(&exp_txt))])))
                        {
                            rels.remove(0);
                        }
                    }
                }
            }
        }

        // Canonical Flat-Tuple Projection for contiguous standard POLST ServiceRequests!
        let mut sr_indices: Vec<usize> = Vec::new();
        let mut sr_matches: Vec<(&'static str, &'static str, Option<String>)> = Vec::new();
        if let Some(entries) = b.get("entry").and_then(|v| v.as_array()) {
            for (i, e) in entries.iter().enumerate() {
                if let Some(res) = e.get("resource") {
                    if let Some(m) = match_polst_sr(res) {
                        sr_indices.push(i);
                        sr_matches.push(m);
                    }
                }
            }
        }

        if sr_indices.len() >= 2 {
            let is_contiguous = sr_indices
                .windows(2)
                .all(|w| w[1] == w[0] + 1);
            let first_idx = sr_indices[0];
            let count = sr_indices.len();
            // Ensure no remaining references point into the collapsed tail (e.g., if Composition.section wasn't elided)
            if is_contiguous && !any_ref_points_in_range(&b, first_idx, first_idx + count) {
                let delta = (count - 1) as isize;
                let order_details: Vec<JsonValue> = sr_matches
                    .iter()
                    .map(|(kind, detail, _)| {
                        jobj(vec![
                            (
                                "coding",
                                JsonValue::Array(vec![jobj(vec![("code", js(kind))])]),
                            ),
                            ("text", js(detail)),
                        ])
                    })
                    .collect();
                let notes: Vec<JsonValue> = sr_matches
                    .iter()
                    .filter_map(|(kind, _, note)| {
                        note.as_deref().map(|nt| {
                            jobj(vec![("authorString", js(kind)), ("text", js(nt))])
                        })
                    })
                    .collect();

                let mut sr_fields: Vec<(&str, JsonValue)> = vec![
                    ("resourceType", js("ServiceRequest")),
                    ("code", jobj(vec![("text", js("@polst-table"))])),
                    ("orderDetail", JsonValue::Array(order_details)),
                ];
                if !notes.is_empty() {
                    sr_fields.push(("note", JsonValue::Array(notes)));
                }
                let table_entry = jobj(vec![
                    ("fullUrl", js(&format!("resource:{first_idx}"))),
                    ("resource", jobj(sr_fields)),
                ]);

                if let Some(entries_mut) = b.get_mut("entry").and_then(|v| v.as_array_mut()) {
                    entries_mut.splice(first_idx..first_idx + count, core::iter::once(table_entry));
                    for (i, e) in entries_mut.iter_mut().enumerate().skip(first_idx + 1) {
                        e.obj_set(String::from("fullUrl"), js(&format!("resource:{i}")));
                    }
                }
                shift_resource_refs(&mut b, first_idx + count, -delta);
            }
        }

        Ok(b)
    }

    fn hydrate(&self, lean: &JsonValue) -> Result<JsonValue> {
        // Presence of Bundle.meta means Open-World Mode!
        if lean.get("meta").is_some() {
            return Ok(hydrate_open_world(lean));
        }

        let mut b = lean.clone();

        // 1. Expand canonical POLST ServiceRequest flat-tuple table if present
        let tbl_idx = b
            .get("entry")
            .and_then(|v| v.as_array())
            .and_then(|entries| {
                entries.iter().position(|e| {
                    let r = e.get("resource");
                    r.and_then(|x| x.get("resourceType")).and_then(|v| v.as_str())
                        == Some("ServiceRequest")
                        && r.and_then(|x| x.get("code"))
                            .and_then(|c| c.get("text"))
                            .and_then(|v| v.as_str())
                            == Some("@polst-table")
                })
            });

        if let Some(ti) = tbl_idx {
            let tbl_sr = b
                .get("entry")
                .and_then(|v| v.as_array())
                .and_then(|a| a.get(ti))
                .and_then(|e| e.get("resource"))
                .cloned()
                .ok_or(EngineError::Malformed("missing polst table resource"))?;

            let details = tbl_sr
                .get("orderDetail")
                .and_then(|v| v.as_array())
                .ok_or(EngineError::Malformed("missing polst table orderDetail"))?;
            let mut note_map: BTreeMap<String, String> = BTreeMap::new();
            if let Some(notes) = tbl_sr.get("note").and_then(|v| v.as_array()) {
                for n in notes {
                    if let (Some(k), Some(t)) = (
                        n.get("authorString").and_then(|v| v.as_str()),
                        n.get("text").and_then(|v| v.as_str()),
                    ) {
                        note_map.insert(String::from(k), String::from(t));
                    }
                }
            }

            let mut expanded: Vec<JsonValue> = Vec::with_capacity(details.len());
            for (k, d) in details.iter().enumerate() {
                let kind = d
                    .get("coding")
                    .and_then(|v| v.as_array())
                    .and_then(|a| a.first())
                    .and_then(|c| c.get("code"))
                    .and_then(|v| v.as_str())
                    .ok_or(EngineError::Malformed("polst table row missing kind"))?;
                let detail = d
                    .get("text")
                    .and_then(|v| v.as_str())
                    .ok_or(EngineError::Malformed("polst table row missing detail"))?;
                let spec = POLST_ORDER_SPECS
                    .iter()
                    .find(|s| s.kind == kind && s.detail == detail)
                    .ok_or(EngineError::Malformed("unknown polst table order spec"))?;
                let sr = build_polst_sr_from_spec(spec, note_map.get(kind).map(|s| s.as_str()));
                expanded.push(jobj(vec![
                    ("fullUrl", js(&format!("resource:{}", ti + k))),
                    ("resource", sr),
                ]));
            }
            if expanded.is_empty() {
                return Err(EngineError::Malformed("empty polst table"));
            }
            let delta = (expanded.len() - 1) as isize;
            shift_resource_refs(&mut b, ti + 1, delta);
            let exp_len = expanded.len();
            if let Some(entries_mut) = b.get_mut("entry").and_then(|v| v.as_array_mut()) {
                entries_mut.splice(ti..ti + 1, expanded);
                for (i, e) in entries_mut.iter_mut().enumerate().skip(ti + exp_len) {
                    e.obj_set(String::from("fullUrl"), js(&format!("resource:{i}")));
                }
            }
        }

        // Read Composition context before hydrating resources
        let comp_date: Option<String> = b
            .get("entry")
            .and_then(|v| v.as_array())
            .and_then(|a| a.first())
            .and_then(|e| e.get("resource"))
            .and_then(|r| r.get("date"))
            .and_then(|v| v.as_str())
            .map(String::from);
        let comp_day: Option<String> = comp_date
            .as_deref()
            .filter(|s| s.len() >= 10)
            .map(|s| String::from(&s[..10]));
        let comp_author_ref: Option<String> = b
            .get("entry")
            .and_then(|v| v.as_array())
            .and_then(|a| a.first())
            .and_then(|e| e.get("resource"))
            .and_then(|r| r.get("author"))
            .and_then(|v| v.as_array())
            .and_then(|a| a.first())
            .and_then(|a0| a0.get("reference"))
            .and_then(|v| v.as_str())
            .map(String::from);
        let comp_type_snapshot = b
            .get("entry")
            .and_then(|v| v.as_array())
            .and_then(|a| a.first())
            .and_then(|e| e.get("resource"))
            .and_then(|r| r.get("type"))
            .cloned();
        let comp_has_personal_attester = b
            .get("entry")
            .and_then(|v| v.as_array())
            .and_then(|a| a.first())
            .and_then(|e| e.get("resource"))
            .and_then(|r| r.get("attester"))
            .and_then(|v| v.as_array())
            .is_some_and(|arr| {
                arr.iter()
                    .any(|a| a.get("mode").and_then(|v| v.as_str()) == Some("personal"))
            });

        // 2. Hydrate Bundle-level invariants
        b.obj_set(
            String::from("meta"),
            jobj(vec![(
                "profile",
                JsonValue::Array(vec![js(SHC2_ADI_BUNDLE_PROFILE)]),
            )]),
        );
        if b.get("type").is_none() {
            b.obj_set(String::from("type"), js("document"));
        }
        if b.get("timestamp").is_none() {
            if let Some(cd) = comp_date.as_deref() {
                b.obj_set(String::from("timestamp"), js(cd));
            }
        }

        // Collect RelatedPerson indices & Consent actor scopes before RelatedPerson narrative hydration
        let rp_indices: Vec<usize> = b
            .get("entry")
            .and_then(|v| v.as_array())
            .map(|a| {
                a.iter()
                    .enumerate()
                    .filter_map(|(idx, e)| {
                        if e.get("resource")
                            .and_then(|r| r.get("resourceType"))
                            .and_then(|v| v.as_str())
                            == Some("RelatedPerson")
                        {
                            Some(idx)
                        } else {
                            None
                        }
                    })
                    .collect()
            })
            .unwrap_or_default();

        let consent_idx = b
            .get("entry")
            .and_then(|v| v.as_array())
            .and_then(|a| {
                a.iter().position(|e| {
                    e.get("resource")
                        .and_then(|r| r.get("resourceType"))
                        .and_then(|v| v.as_str())
                        == Some("Consent")
                })
            });

        // Hydrate Consent.provision.actor[].reference & collect Priority prefixes for RelatedPerson
        let mut rp_priority_prefixes: Vec<(usize, String)> = Vec::new();
        if let Some(ci) = consent_idx {
            if let Some(consent) = b
                .get_mut("entry")
                .and_then(|v| v.as_array_mut())
                .and_then(|a| a.get_mut(ci))
                .and_then(|e| e.get_mut("resource"))
            {
                if consent.get("category").is_none() {
                    let is_comb = comp_type_snapshot
                        .as_ref()
                        .and_then(|t| t.get("text"))
                        .and_then(|v| v.as_str())
                        == Some("@comb");
                    if is_comb {
                        consent.obj_set(String::from("category"), adi_consent_cat_combined());
                    } else if let Some(c0) = comp_type_snapshot
                        .as_ref()
                        .and_then(|t| t.get("coding"))
                        .and_then(|v| v.as_array())
                        .filter(|arr| arr.len() == 1)
                        .and_then(|arr| arr.first())
                    {
                        consent.obj_set(
                            String::from("category"),
                            JsonValue::Array(vec![
                                jobj(vec![(
                                    "coding",
                                    JsonValue::Array(vec![jcoding(
                                        CS_LOINC,
                                        "42348-3",
                                        "Advance Healthcare Directives",
                                    )]),
                                )]),
                                jobj(vec![("coding", JsonValue::Array(vec![c0.clone()]))]),
                            ]),
                        );
                    }
                }
                if consent.get("policyRule").is_none() {
                    consent.obj_set(
                        String::from("policyRule"),
                        jobj(vec![("text", js("Unspecified jurisdiction"))]),
                    );
                }
                if consent.get("performer").is_none() && comp_has_personal_attester {
                    consent.obj_set(
                        String::from("performer"),
                        JsonValue::Array(vec![jref("resource:1")]),
                    );
                }
                if let Some(prov) = consent.get_mut("provision") {
                    if prov.get("period").is_none() {
                        prov.obj_set(String::from("period"), jobj(vec![]));
                    }
                    if let Some(actors) = prov.get_mut("actor").and_then(|v| v.as_array_mut()) {
                        for (rp_k, &rp_entry_idx) in rp_indices.iter().enumerate() {
                            if let Some(act) = actors.get_mut(rp_k) {
                                if act.get("reference").is_none() {
                                    act.obj_set(
                                        String::from("reference"),
                                        jref(&format!("resource:{rp_entry_idx}")),
                                    );
                                    let scope_txt = act
                                        .get("role")
                                        .and_then(|rl| rl.get("text"))
                                        .and_then(|v| v.as_str())
                                        .or_else(|| {
                                            act.get("role")
                                                .and_then(|rl| rl.get("coding"))
                                                .and_then(|a| a.as_array())
                                                .and_then(|a| a.first())
                                                .and_then(|c| c.get("display"))
                                                .and_then(|v| v.as_str())
                                        })
                                        .unwrap_or("");
                                    if !scope_txt.is_empty() {
                                        rp_priority_prefixes.push((
                                            rp_entry_idx,
                                            format!("Priority {}: {scope_txt}", rp_k + 1),
                                        ));
                                    }
                                }
                            }
                        }
                    }
                }
            }
        }

        // Insert Priority prefixes back onto RelatedPerson.relationship[0]
        if let Some(entries_mut) = b.get_mut("entry").and_then(|v| v.as_array_mut()) {
            for (rp_entry_idx, pfx) in rp_priority_prefixes {
                if let Some(rels) = entries_mut
                    .get_mut(rp_entry_idx)
                    .and_then(|e| e.get_mut("resource"))
                    .and_then(|r| r.get_mut("relationship"))
                    .and_then(|v| v.as_array_mut())
                {
                    let already = rels
                        .first()
                        .and_then(|r0| r0.get("text"))
                        .and_then(|v| v.as_str())
                        .is_some_and(|s| s.starts_with("Priority "));
                    if !already {
                        rels.insert(0, jobj(vec![("text", js(&pfx))]));
                    }
                }
            }
        }

        // 3. Hydrate all resources
        let mut rp_ord = 0usize;
        if let Some(entries_mut) = b.get_mut("entry").and_then(|v| v.as_array_mut()) {
            for (i, entry) in entries_mut.iter_mut().enumerate() {
                let Some(r) = entry.get_mut("resource") else {
                    continue;
                };
                let rt = r
                    .get("resourceType")
                    .and_then(|v| v.as_str())
                    .unwrap_or("")
                    .to_string();

                if r.get("id").is_none() {
                    r.obj_set(String::from("id"), js(&i.to_string()));
                }
                if r.get("meta").is_none() {
                    if let Some(exp_prof) = adi_profile_for_rt(&rt) {
                        r.obj_set(
                            String::from("meta"),
                            jobj(vec![("profile", JsonValue::Array(vec![js(&exp_prof)]))]),
                        );
                    }
                }

                match rt.as_str() {
                    "Composition" => {
                        if r.get("status").is_none() {
                            r.obj_set(String::from("status"), js("final"));
                        }
                        if r.get("type")
                            .and_then(|t| t.get("text"))
                            .and_then(|v| v.as_str())
                            == Some("@comb")
                        {
                            r.obj_set(String::from("type"), adi_comp_type_combined());
                            if r.get("title").is_none() {
                                r.obj_set(
                                    String::from("title"),
                                    js("Advance Healthcare Directive and Portable Medical Orders (POLST)"),
                                );
                            }
                        } else if r.get("title").is_none() {
                            if let Some(fd) = r
                                .get("type")
                                .and_then(|t| t.get("coding"))
                                .and_then(|a| a.as_array())
                                .and_then(|a| a.first())
                                .and_then(|c| c.get("display"))
                                .and_then(|v| v.as_str())
                                .map(String::from)
                            {
                                r.obj_set(String::from("title"), js(&fd));
                            }
                        }
                        if r.get("category").is_none() {
                            r.obj_set(String::from("category"), adi_comp_cat());
                        }
                        if r.get("subject").is_none() {
                            r.obj_set(String::from("subject"), jref("resource:1"));
                        }
                        if let Some(att) = r.get_mut("attester").and_then(|v| v.as_array_mut()) {
                            for a in att.iter_mut() {
                                if a.get("time").is_none() {
                                    if let Some(cd) = comp_date.as_deref() {
                                        a.obj_set(String::from("time"), js(cd));
                                    }
                                }
                                let mode = a
                                    .get("mode")
                                    .and_then(|v| v.as_str())
                                    .unwrap_or("")
                                    .to_string();
                                if a.get("party").is_none() {
                                    if mode == "personal" {
                                        a.obj_set(String::from("party"), jref("resource:1"));
                                    } else if mode == "professional" {
                                        if let Some(ar) = comp_author_ref.as_deref() {
                                            a.obj_set(String::from("party"), jref(ar));
                                        }
                                    }
                                }
                            }
                        }
                    }
                    "RelatedPerson" => {
                        rp_ord += 1;
                        if r.get("active").is_none() {
                            r.obj_set(String::from("active"), JsonValue::Bool(true));
                        }
                        if r.get("patient").is_none() {
                            r.obj_set(String::from("patient"), jref("resource:1"));
                        }
                        if let Some(rels) = r.get_mut("relationship").and_then(|v| v.as_array_mut())
                        {
                            if let Some(r0) = rels.first_mut() {
                                if r0.get("coding").is_none() {
                                    r0.obj_set(String::from("coding"), adi_hpowatt());
                                }
                            }
                        }
                        if let Some(tels) = r.get_mut("telecom").and_then(|v| v.as_array_mut()) {
                            let mut phone_idx = 0usize;
                            for t in tels.iter_mut() {
                                if t.get("system").and_then(|v| v.as_str()) == Some("phone") {
                                    phone_idx += 1;
                                    if t.get("use").is_none() && t.get("rank").is_none() {
                                        if phone_idx == 1 {
                                            t.obj_set(String::from("use"), js("mobile"));
                                            t.obj_set(
                                                String::from("rank"),
                                                JsonValue::Number(String::from("1")),
                                            );
                                        } else if phone_idx == 2 {
                                            t.obj_set(String::from("use"), js("home"));
                                            t.obj_set(
                                                String::from("rank"),
                                                JsonValue::Number(String::from("2")),
                                            );
                                        }
                                    }
                                }
                            }
                        }
                        if r.get("text").is_none() {
                            let div = derive_adi_proxy_div(r, rp_ord);
                            r.obj_set(
                                String::from("text"),
                                jobj(vec![("status", js("generated")), ("div", js(&div))]),
                            );
                        }
                    }
                    "Consent" => {
                        if r.get("status").is_none() {
                            r.obj_set(String::from("status"), js("active"));
                        }
                        if r.get("scope").is_none() {
                            r.obj_set(String::from("scope"), adi_consent_scope());
                        }
                        if r.get("patient").is_none() {
                            r.obj_set(String::from("patient"), jref("resource:1"));
                        }
                        if r.get("dateTime").is_none() {
                            if let Some(cd) = comp_day.as_deref() {
                                r.obj_set(String::from("dateTime"), js(cd));
                            }
                        }
                        if let Some(prov) = r.get_mut("provision") {
                            if prov.get("type").is_none() {
                                prov.obj_set(String::from("type"), js("permit"));
                            }
                            if let Some(per) = prov.get_mut("period") {
                                if per.get("start").is_none() {
                                    if let Some(cd) = comp_day.as_deref() {
                                        per.obj_set(String::from("start"), js(cd));
                                    }
                                }
                            }
                            if let Some(actors) =
                                prov.get_mut("actor").and_then(|v| v.as_array_mut())
                            {
                                for act in actors.iter_mut() {
                                    if let Some(role) = act.get_mut("role") {
                                        let is_none_marker = role
                                            .get("coding")
                                            .and_then(|v| v.as_array())
                                            .is_some_and(|a| {
                                                a.len() == 1
                                                    && a[0].get("code").and_then(|v| v.as_str())
                                                        == Some("@none")
                                            });
                                        if is_none_marker {
                                            role.obj_remove("coding");
                                        } else if role.get("coding").is_none() {
                                            role.obj_set(String::from("coding"), adi_hpowatt());
                                        }
                                    }
                                }
                            }
                        }
                    }
                    "ServiceRequest" => {
                        if r.get("status").is_none() {
                            r.obj_set(String::from("status"), js("active"));
                        }
                        if r.get("intent").is_none() {
                            r.obj_set(String::from("intent"), js("order"));
                        }
                        if r.get("category").is_none() {
                            r.obj_set(
                                String::from("category"),
                                JsonValue::Array(vec![jobj(vec![(
                                    "coding",
                                    JsonValue::Array(vec![adi_sr_cat_primary()]),
                                )])]),
                            );
                        } else if let Some(cats) =
                            r.get_mut("category").and_then(|v| v.as_array_mut())
                        {
                            if let Some(c0) = cats.first_mut() {
                                if let Some(cs) =
                                    c0.get_mut("coding").and_then(|v| v.as_array_mut())
                                {
                                    let has_primary = cs
                                        .first()
                                        .and_then(|x| x.get("code"))
                                        .and_then(|v| v.as_str())
                                        == Some("93037-0");
                                    if !has_primary {
                                        cs.insert(0, adi_sr_cat_primary());
                                    }
                                }
                            }
                        }
                        if r.get("subject").is_none() {
                            r.obj_set(String::from("subject"), jref("resource:1"));
                        }
                        if r.get("authoredOn").is_none() {
                            if let Some(cd) = comp_day.as_deref() {
                                r.obj_set(String::from("authoredOn"), js(cd));
                            }
                        }
                        if r.get("requester").is_none() {
                            if let Some(ar) = comp_author_ref.as_deref().filter(|a| *a != "resource:1") {
                                r.obj_set(String::from("requester"), jref(ar));
                            }
                        }
                    }
                    "Observation" => {
                        if r.get("status").is_none() {
                            r.obj_set(String::from("status"), js("final"));
                        }
                        if r.get("category").is_none() {
                            r.obj_set(String::from("category"), adi_pref_cat());
                        }
                        if r.get("subject").is_none() {
                            r.obj_set(String::from("subject"), jref("resource:1"));
                        }
                        if r.get("effectiveDateTime").is_none() {
                            if let Some(cd) = comp_day.as_deref() {
                                r.obj_set(String::from("effectiveDateTime"), js(cd));
                            }
                        }
                        let c0 = r
                            .get("code")
                            .and_then(|c| c.get("coding"))
                            .and_then(|a| a.as_array())
                            .and_then(|a| a.first())
                            .and_then(|x| x.get("code"))
                            .and_then(|v| v.as_str())
                            .unwrap_or("")
                            .to_string();
                        if c0 == "81364-2" {
                            if let Some(code_obj) = r.get_mut("code") {
                                if code_obj.get("text").is_none() {
                                    code_obj.obj_set(
                                        String::from("text"),
                                        js("Religious or cultural preferences"),
                                    );
                                }
                            }
                        }
                        if c0 == "75781-5" {
                            if let Some(vc) = r.get_mut("valueCodeableConcept") {
                                let vc_code = vc
                                    .get("coding")
                                    .and_then(|a| a.as_array())
                                    .and_then(|a| a.first())
                                    .and_then(|x| x.get("code"))
                                    .and_then(|v| v.as_str());
                                if vc_code == Some("161034004") && vc.get("text").is_none() {
                                    vc.obj_set(
                                        String::from("text"),
                                        js("No organ or tissue donation"),
                                    );
                                }
                            }
                        }
                        if r.get("text").is_none() {
                            if let Some((obs_text, _)) = adi_pref_meta(&c0) {
                                r.obj_set(
                                    String::from("text"),
                                    jobj(vec![
                                        ("status", js("generated")),
                                        (
                                            "div",
                                            js(&format!("{XHTML_PREFIX}{obs_text}{XHTML_SUFFIX}")),
                                        ),
                                    ]),
                                );
                            }
                        }
                    }
                    "Goal" => {
                        if r.get("lifecycleStatus").is_none() {
                            r.obj_set(String::from("lifecycleStatus"), js("active"));
                        }
                        if r.get("category").is_none() {
                            r.obj_set(
                                String::from("category"),
                                JsonValue::Array(vec![jobj(vec![(
                                    "coding",
                                    JsonValue::Array(vec![jcoding(
                                        CS_LOINC,
                                        "87528-6",
                                        "Personal health goal",
                                    )]),
                                )])]),
                            );
                        }
                        if r.get("subject").is_none() {
                            r.obj_set(String::from("subject"), jref("resource:1"));
                        }
                        if r.get("expressedBy").is_none() {
                            r.obj_set(String::from("expressedBy"), jref("resource:1"));
                        }
                        if r.get("text").is_none() {
                            let desc = r
                                .get("description")
                                .and_then(|d| d.get("text"))
                                .and_then(|v| v.as_str())
                                .unwrap_or("");
                            r.obj_set(
                                String::from("text"),
                                jobj(vec![
                                    ("status", js("generated")),
                                    (
                                        "div",
                                        js(&format!(
                                            "{XHTML_PREFIX}{}{XHTML_SUFFIX}",
                                            xml_escape(desc)
                                        )),
                                    ),
                                ]),
                            );
                        }
                    }
                    "Practitioner" => {
                        if let Some(ids) = r.get_mut("identifier").and_then(|v| v.as_array_mut()) {
                            if let Some(id0) = ids.first_mut() {
                                if id0.get("system").is_none() {
                                    id0.obj_set(String::from("system"), js(SID_US_NPI));
                                }
                            }
                        }
                        if let Some(quals) =
                            r.get_mut("qualification").and_then(|v| v.as_array_mut())
                        {
                            if let Some(q0) = quals.first_mut() {
                                if let Some(qcode) = q0.get_mut("code") {
                                    let is_md = qcode
                                        .get("coding")
                                        .and_then(|a| a.as_array())
                                        .and_then(|a| a.first())
                                        .and_then(|c| c.get("code"))
                                        .and_then(|v| v.as_str())
                                        == Some("MD");
                                    if is_md && qcode.get("text").is_none() {
                                        qcode.obj_set(String::from("text"), js("MD/DO"));
                                    }
                                }
                            }
                        }
                    }
                    "Provenance" => {
                        if r.get("target").is_none() {
                            r.obj_set(
                                String::from("target"),
                                JsonValue::Array(vec![jref("resource:0")]),
                            );
                        }
                        if r.get("recorded").is_none() {
                            if let Some(cd) = comp_date.as_deref() {
                                r.obj_set(String::from("recorded"), js(cd));
                            }
                        }
                        if r.get("activity").is_none() {
                            r.obj_set(String::from("activity"), adi_prov_activity_std());
                        }
                        if let Some(agents) = r.get_mut("agent").and_then(|v| v.as_array_mut()) {
                            for ag in agents.iter_mut() {
                                if ag.get("type").is_none() {
                                    if ag
                                        .get("who")
                                        .is_some_and(|w| json_eq(w, &jref("resource:1")))
                                    {
                                        ag.obj_set(
                                            String::from("type"),
                                            jobj(vec![(
                                                "coding",
                                                JsonValue::Array(vec![jcoding(
                                                    CS_PROV_PART,
                                                    "author",
                                                    "Author",
                                                )]),
                                            )]),
                                        );
                                    } else if comp_author_ref.as_deref().is_some_and(|ar| {
                                        ag.get("who").is_some_and(|w| json_eq(w, &jref(ar)))
                                    }) {
                                        ag.obj_set(
                                            String::from("type"),
                                            jobj(vec![(
                                                "coding",
                                                JsonValue::Array(vec![jcoding(
                                                    CS_PROV_PART,
                                                    "verifier",
                                                    "Verifier",
                                                )]),
                                            )]),
                                        );
                                    } else if ag
                                        .get("who")
                                        .and_then(|w| w.get("display"))
                                        .and_then(|v| v.as_str())
                                        .is_some()
                                    {
                                        ag.obj_set(
                                            String::from("type"),
                                            jobj(vec![(
                                                "coding",
                                                JsonValue::Array(vec![jcoding(
                                                    CS_PROV_PART,
                                                    "attester",
                                                    "Attester",
                                                )]),
                                            )]),
                                        );
                                    }
                                }
                            }
                        }
                        let is_std_sig = r
                            .get("signature")
                            .and_then(|v| v.as_array())
                            .is_some_and(|s| {
                                s.len() == 1
                                    && s[0].get("when").and_then(|v| v.as_str()) == Some("@std")
                            });
                        if is_std_sig {
                            if let Some(cd) = comp_date.as_deref() {
                                let mut sigs = vec![jobj(vec![
                                    (
                                        "type",
                                        JsonValue::Array(vec![jcoding(
                                            CS_ASTM_SIG,
                                            "1.2.840.10065.1.12.1.1",
                                            "Author's Signature",
                                        )]),
                                    ),
                                    ("when", js(cd)),
                                    ("who", jref("resource:1")),
                                ])];
                                if let Some(ar) = comp_author_ref.as_deref() {
                                    if ar != "resource:1" {
                                        sigs.push(jobj(vec![
                                            (
                                                "type",
                                                JsonValue::Array(vec![jcoding(
                                                    CS_ASTM_SIG,
                                                    "1.2.840.10065.1.12.1.5",
                                                    "Verification Signature",
                                                )]),
                                            ),
                                            ("when", js(cd)),
                                            ("who", jref(ar)),
                                        ]));
                                    }
                                }
                                r.obj_set(String::from("signature"), JsonValue::Array(sigs));
                            }
                        }
                    }
                    _ => {}
                }
            }
        }

        // 4. Hydrate Composition.section after all referenced resources are hydrated!
        let entries_snap: Vec<JsonValue> = b
            .get("entry")
            .and_then(|v| v.as_array())
            .map(|s| s.to_vec())
            .unwrap_or_default();
        let derived = build_adi_sections(&entries_snap);
        if let Some(comp) = b
            .get_mut("entry")
            .and_then(|v| v.as_array_mut())
            .and_then(|a| a.first_mut())
            .and_then(|e| e.get_mut("resource"))
        {
            if comp.get("resourceType").and_then(|v| v.as_str()) == Some("Composition") {
                if comp.get("section").is_none() {
                    comp.obj_set(String::from("section"), JsonValue::Array(derived));
                } else if let Some(sec_arr) =
                    comp.get_mut("section").and_then(|v| v.as_array_mut())
                {
                    for s in sec_arr.iter_mut() {
                        if s.get("text").is_none() {
                            let title = s.get("title").and_then(|v| v.as_str());
                            if let Some(d_match) = derived
                                .iter()
                                .find(|d| d.get("title").and_then(|v| v.as_str()) == title)
                            {
                                if let Some(dt) = d_match.get("text") {
                                    s.obj_set(String::from("text"), dt.clone());
                                }
                            }
                        }
                    }
                }
            }
        }

        Ok(b)
    }
}
