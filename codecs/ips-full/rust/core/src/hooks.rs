//! Hook 1 (`IpsInvariantHook`): Pure JSON-value exact-match `strip()` / `hydrate()` for IPS.
//!
//! Dual-mode contract:
//! - **Closed-Profile Mode** (`Bundle.meta.profile` declares `shc2-ips-bundle`):
//!   Strips profile-fixed invariants (`meta.profile`, `Bundle.type="document"`, matching
//!   `Bundle.timestamp == Composition.date`, `entry[i].fullUrl="resource:i"`, sequential
//!   `resource.id="i"`, `subject`/`patient="resource:1"`, `Composition` defaults & deterministic
//!   `section` / generated XHTML elision, adjacent `medicationReference`/`device="resource:(i+1)"`,
//!   mandatory default `status`/`intent`/`category`/`scope`, and DAR-unknown mandatory fields).
//! - **Open-World Mode** (`Bundle.meta.profile` does NOT declare `shc2-ips-bundle`):
//!   100% zero-coercion lossless passthrough — every unmodeled field, extension, resource, `fullUrl`,
//!   and `id` rides verbatim through `shc2-fhir-engine` + Hook 2 Tier-2 terminology packs!

use alloc::format;
use alloc::string::{String, ToString};
use alloc::vec;
use alloc::vec::Vec;

use shc2_fhir_engine::{EngineError, InvariantHook, JsonValue, Result};

pub const SHC2_PROF: &str = "https://lab.smarthealth.cards/StructureDefinition/";
pub const SHC2_IPS_BUNDLE_PROFILE: &str =
    "https://lab.smarthealth.cards/StructureDefinition/shc2-ips-bundle";
pub const DAR_EXT_URL: &str = "http://hl7.org/fhir/StructureDefinition/data-absent-reason";
const XHTML_PREFIX: &str = "<div xmlns=\"http://www.w3.org/1999/xhtml\">";
const XHTML_SUFFIX: &str = "</div>";
const OPEN_WORLD_MARKER: &str = "__ow__";

pub struct IpsSectionDef {
    pub code: &'static str,
    pub display: &'static str,
    pub title: &'static str,
    pub empty_plural: Option<&'static str>,
}

pub const IPS_SECTIONS: &[IpsSectionDef] = &[
    IpsSectionDef {
        code: "48765-2",
        display: "Allergies and adverse reactions Document",
        title: "Allergies and Intolerances",
        empty_plural: Some("allergies"),
    },
    IpsSectionDef {
        code: "10160-0",
        display: "History of Medication use Narrative",
        title: "Medication List",
        empty_plural: Some("medications"),
    },
    IpsSectionDef {
        code: "11450-4",
        display: "Problem list - Reported",
        title: "Problem List",
        empty_plural: Some("problems"),
    },
    IpsSectionDef {
        code: "11369-6",
        display: "History of Immunization note",
        title: "Immunizations",
        empty_plural: None,
    },
    IpsSectionDef {
        code: "47519-4",
        display: "History of Procedures Document",
        title: "History of Procedures",
        empty_plural: None,
    },
    IpsSectionDef {
        code: "30954-2",
        display: "Relevant diagnostic tests/laboratory data note",
        title: "Diagnostic Results",
        empty_plural: None,
    },
    IpsSectionDef {
        code: "8716-3",
        display: "Vital signs note",
        title: "Vital Signs",
        empty_plural: None,
    },
    IpsSectionDef {
        code: "46264-8",
        display: "History of medical device use",
        title: "Medical Devices",
        empty_plural: None,
    },
    IpsSectionDef {
        code: "29762-2",
        display: "Social history note",
        title: "Social History",
        empty_plural: None,
    },
    IpsSectionDef {
        code: "10162-6",
        display: "History of pregnancies Narrative",
        title: "History of Pregnancy",
        empty_plural: None,
    },
    IpsSectionDef {
        code: "42348-3",
        display: "Advance Healthcare Directives",
        title: "Advance Directives",
        empty_plural: None,
    },
    IpsSectionDef {
        code: "104605-1",
        display: "Alert",
        title: "Alerts",
        empty_plural: None,
    },
];

pub fn find_ips_section(code: &str) -> Option<&'static IpsSectionDef> {
    IPS_SECTIONS.iter().find(|s| s.code == code)
}

/// Returns true iff `Bundle.meta.profile` declares `shc2-ips-bundle` (exact or `|version`).
pub fn is_shc2_ips_bundle(bundle: &JsonValue) -> bool {
    let Some(profiles) = bundle
        .get("meta")
        .and_then(|m| m.get("profile"))
        .and_then(|p| p.as_array())
    else {
        return false;
    };
    profiles.iter().any(|p| {
        p.as_str().is_some_and(|s| {
            s == SHC2_IPS_BUNDLE_PROFILE
                || (s.starts_with(SHC2_IPS_BUNDLE_PROFILE)
                    && s.as_bytes().get(SHC2_IPS_BUNDLE_PROFILE.len()) == Some(&b'|'))
        })
    })
}

pub fn expected_ips_profile(r: &JsonValue) -> Option<&'static str> {
    let rt = r.get("resourceType").and_then(|v| v.as_str())?;
    match rt {
        "Composition" => Some("https://lab.smarthealth.cards/StructureDefinition/shc2-ips-composition"),
        "Patient" => Some("https://lab.smarthealth.cards/StructureDefinition/shc2-ips-patient"),
        "Organization" => Some("https://lab.smarthealth.cards/StructureDefinition/shc2-ips-organization"),
        "AllergyIntolerance" => Some("https://lab.smarthealth.cards/StructureDefinition/shc2-ips-allergy-intolerance"),
        "MedicationRequest" => Some("https://lab.smarthealth.cards/StructureDefinition/shc2-ips-medication-request"),
        "MedicationStatement" => Some("https://lab.smarthealth.cards/StructureDefinition/shc2-ips-medication-statement"),
        "Medication" => Some("https://lab.smarthealth.cards/StructureDefinition/shc2-ips-medication"),
        "Condition" => Some("https://lab.smarthealth.cards/StructureDefinition/shc2-ips-condition"),
        "Immunization" => Some("https://lab.smarthealth.cards/StructureDefinition/shc2-ips-immunization"),
        "Procedure" => Some("https://lab.smarthealth.cards/StructureDefinition/shc2-ips-procedure"),
        "Device" => Some("https://lab.smarthealth.cards/StructureDefinition/shc2-ips-device"),
        "DeviceUseStatement" => Some("https://lab.smarthealth.cards/StructureDefinition/shc2-ips-device-use-statement"),
        "Consent" => Some("https://lab.smarthealth.cards/StructureDefinition/shc2-ips-consent"),
        "Flag" => Some("https://lab.smarthealth.cards/StructureDefinition/shc2-ips-flag"),
        "Observation" => infer_ips_obs_profile(r),
        _ => None,
    }
}

pub fn infer_ips_obs_profile(r: &JsonValue) -> Option<&'static str> {
    let cat = first_coding_code(r.get("category").and_then(|v| v.as_array()).and_then(|a| a.first()));
    if cat == Some("laboratory") {
        return Some("https://lab.smarthealth.cards/StructureDefinition/shc2-ips-observation-lab");
    }
    if cat == Some("imaging") {
        return Some("https://lab.smarthealth.cards/StructureDefinition/shc2-ips-observation-radiology");
    }
    if cat == Some("vital-signs") {
        return Some("https://lab.smarthealth.cards/StructureDefinition/shc2-ips-observation-vital-sign");
    }
    let code = first_coding_code(r.get("code"));
    if cat == Some("social-history") {
        if code == Some("74013-4") {
            return Some("https://lab.smarthealth.cards/StructureDefinition/shc2-ips-observation-alcohol-use");
        }
        return Some("https://lab.smarthealth.cards/StructureDefinition/shc2-ips-observation-tobacco-use");
    }
    if matches!(code, Some("11778-8" | "11779-6" | "11780-4")) {
        return Some("https://lab.smarthealth.cards/StructureDefinition/shc2-ips-observation-pregnancy-edd");
    }
    if matches!(
        code,
        Some(
            "11636-8"
                | "11637-6"
                | "11638-4"
                | "11639-2"
                | "11640-0"
                | "11612-9"
                | "11613-7"
                | "11614-5"
                | "33065-4"
        )
    ) {
        return Some("https://lab.smarthealth.cards/StructureDefinition/shc2-ips-observation-pregnancy-outcome");
    }
    if code == Some("82810-3") {
        return Some("https://lab.smarthealth.cards/StructureDefinition/shc2-ips-observation-pregnancy-status");
    }
    None
}

fn first_coding_code(cc: Option<&JsonValue>) -> Option<&str> {
    cc?.get("coding")?
        .as_array()?
        .first()?
        .get("code")?
        .as_str()
}

fn jstr(s: &str) -> JsonValue {
    JsonValue::String(String::from(s))
}

fn jobj(entries: Vec<(&str, JsonValue)>) -> JsonValue {
    JsonValue::Object(
        entries
            .into_iter()
            .map(|(k, v)| (String::from(k), v))
            .collect(),
    )
}

fn jref(r: &str) -> JsonValue {
    jobj(vec![("reference", jstr(r))])
}

fn single_coding_cc(sys: &str, code: &str, display: &str) -> JsonValue {
    jobj(vec![(
        "coding",
        JsonValue::Array(vec![jobj(vec![
            ("system", jstr(sys)),
            ("code", jstr(code)),
            ("display", jstr(display)),
        ])]),
    )])
}

fn dar_unknown_obj() -> JsonValue {
    jobj(vec![(
        "extension",
        JsonValue::Array(vec![jobj(vec![
            ("url", jstr(DAR_EXT_URL)),
            ("valueCode", jstr("unknown")),
        ])]),
    )])
}

fn comp_type_val() -> JsonValue {
    single_coding_cc("http://loinc.org", "60591-5", "Patient summary Document")
}

fn cond_cat_prob_val() -> JsonValue {
    JsonValue::Array(vec![single_coding_cc(
        "http://terminology.hl7.org/CodeSystem/condition-category",
        "problem-list-item",
        "Problem List Item",
    )])
}

fn consent_scope_adr_val() -> JsonValue {
    single_coding_cc(
        "http://terminology.hl7.org/CodeSystem/consentscope",
        "adr",
        "Advanced Care Directive",
    )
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

fn cc_label(cc: Option<&JsonValue>) -> &str {
    let Some(cc) = cc else {
        return "";
    };
    if let Some(t) = cc.get("text").and_then(|v| v.as_str()) {
        if !t.is_empty() {
            return t;
        }
    }
    if let Some(c0) = cc
        .get("coding")
        .and_then(|v| v.as_array())
        .and_then(|a| a.first())
    {
        if let Some(d) = c0.get("display").and_then(|v| v.as_str()) {
            if !d.is_empty() {
                return d;
            }
        }
        if let Some(c) = c0.get("code").and_then(|v| v.as_str()) {
            if !c.is_empty() {
                return c;
            }
        }
    }
    ""
}

fn parse_res_idx(ref_str: &str) -> Option<usize> {
    ref_str.strip_prefix("resource:")?.parse::<usize>().ok()
}

fn entry_narrative_label<'a>(entries: &'a [JsonValue], ref_str: &str) -> &'a str {
    let Some(idx) = parse_res_idx(ref_str) else {
        return "";
    };
    let Some(r) = entries.get(idx).and_then(|e| e.get("resource")) else {
        return "";
    };
    let Some(rt) = r.get("resourceType").and_then(|v| v.as_str()) else {
        return "";
    };
    match rt {
        "AllergyIntolerance" | "Condition" | "Procedure" | "Observation" | "Flag" => {
            cc_label(r.get("code"))
        }
        "Immunization" => cc_label(r.get("vaccineCode")),
        "MedicationStatement" | "MedicationRequest" => {
            if let Some(cc) = r.get("medicationCodeableConcept") {
                return cc_label(Some(cc));
            }
            if let Some(mref) = r
                .get("medicationReference")
                .and_then(|v| v.get("reference"))
                .and_then(|v| v.as_str())
            {
                if let Some(midx) = parse_res_idx(mref) {
                    return cc_label(
                        entries
                            .get(midx)
                            .and_then(|e| e.get("resource"))
                            .and_then(|mr| mr.get("code")),
                    );
                }
            }
            ""
        }
        "DeviceUseStatement" => {
            if let Some(dref) = r
                .get("device")
                .and_then(|v| v.get("reference"))
                .and_then(|v| v.as_str())
            {
                if let Some(didx) = parse_res_idx(dref) {
                    return cc_label(
                        entries
                            .get(didx)
                            .and_then(|e| e.get("resource"))
                            .and_then(|dr| dr.get("type")),
                    );
                }
            }
            ""
        }
        "Consent" => cc_label(
            r.get("category")
                .and_then(|v| v.as_array())
                .and_then(|a| a.first()),
        ),
        _ => cc_label(r.get("code")),
    }
}

fn build_section_text(entries: &[JsonValue], sec_entries: &[JsonValue]) -> JsonValue {
    let mut div = String::from(XHTML_PREFIX);
    div.push_str("<ul>");
    for e in sec_entries {
        let r = e.get("reference").and_then(|v| v.as_str()).unwrap_or("");
        div.push_str("<li>");
        div.push_str(&xml_escape(entry_narrative_label(entries, r)));
        div.push_str("</li>");
    }
    div.push_str("</ul>");
    div.push_str(XHTML_SUFFIX);
    jobj(vec![
        ("status", jstr("generated")),
        ("div", JsonValue::String(div)),
    ])
}

fn build_empty_section_text(sec: &IpsSectionDef, reason_code: &str) -> Option<JsonValue> {
    let plural = sec.empty_plural?;
    let prefix = match reason_code {
        "nilknown" => "No known ",
        "unavailable" => "Information unavailable: ",
        "notasked" => "Not asked: ",
        "closed" => "List closed: ",
        _ => return None,
    };
    let div = format!("{XHTML_PREFIX}{prefix}{plural}{XHTML_SUFFIX}");
    Some(jobj(vec![
        ("status", jstr("generated")),
        ("div", JsonValue::String(div)),
    ]))
}

fn infer_section_code_for_entry(r: &JsonValue) -> Option<&'static str> {
    let rt = r.get("resourceType").and_then(|v| v.as_str())?;
    match rt {
        "AllergyIntolerance" => Some("48765-2"),
        "MedicationStatement" | "MedicationRequest" => Some("10160-0"),
        "Condition" => Some("11450-4"),
        "Immunization" => Some("11369-6"),
        "Procedure" => Some("47519-4"),
        "DeviceUseStatement" => Some("46264-8"),
        "Consent" => Some("42348-3"),
        "Flag" => Some("104605-1"),
        "Observation" => {
            let cat = first_coding_code(
                r.get("category")
                    .and_then(|v| v.as_array())
                    .and_then(|a| a.first()),
            );
            if matches!(cat, Some("laboratory" | "imaging")) {
                return Some("30954-2");
            }
            if cat == Some("vital-signs") {
                return Some("8716-3");
            }
            if cat == Some("social-history") {
                return Some("29762-2");
            }
            let prof = infer_ips_obs_profile(r);
            if prof.is_some_and(|p| p.contains("pregnancy")) {
                // Pregnancy EDD is referenced via hasMember from pregnancy-status, NOT listed as top-level section entry!
                if prof.is_some_and(|p| p.ends_with("-edd")) {
                    return None;
                }
                return Some("10162-6");
            }
            Some("30954-2")
        }
        _ => None,
    }
}

fn build_section_refs_by_code(entries: &[JsonValue]) -> Vec<(&'static IpsSectionDef, Vec<JsonValue>)> {
    let mut result: Vec<(&'static IpsSectionDef, Vec<JsonValue>)> = Vec::new();
    for sec in IPS_SECTIONS {
        let mut refs = Vec::new();
        for (i, entry) in entries.iter().enumerate().skip(1) {
            if let Some(r) = entry.get("resource") {
                if infer_section_code_for_entry(r) == Some(sec.code) {
                    refs.push(jref(&format!("resource:{i}")));
                }
            }
        }
        if !refs.is_empty() {
            result.push((sec, refs));
        }
    }
    result
}

fn build_all_ips_sections(entries: &[JsonValue]) -> Vec<JsonValue> {
    let mut out = Vec::new();
    for (sec, refs) in build_section_refs_by_code(entries) {
        let text = build_section_text(entries, &refs);
        out.push(jobj(vec![
            ("title", jstr(sec.title)),
            ("code", single_coding_cc("http://loinc.org", sec.code, sec.display)),
            ("text", text),
            ("entry", JsonValue::Array(refs)),
        ]));
    }
    out
}

/// Insert `(key, val)` into a `JsonValue::Object` right after `after_key` (or at `pos` if found),
/// preserving canonical FHIR property order when hydrating stripped fields.
fn obj_insert_after(obj: &mut JsonValue, after_keys: &[&str], key: &str, val: JsonValue) {
    let Some(entries) = obj.as_object_mut() else {
        return;
    };
    if let Some((_, existing)) = entries.iter_mut().find(|(k, _)| k == key) {
        *existing = val;
        return;
    }
    for &ak in after_keys {
        if let Some(pos) = entries.iter().position(|(k, _)| k == ak) {
            entries.insert(pos + 1, (String::from(key), val));
            return;
        }
    }
    entries.push((String::from(key), val));
}

fn obj_insert_first(obj: &mut JsonValue, key: &str, val: JsonValue) {
    let Some(entries) = obj.as_object_mut() else {
        return;
    };
    if let Some((_, existing)) = entries.iter_mut().find(|(k, _)| k == key) {
        *existing = val;
        return;
    }
    entries.insert(0, (String::from(key), val));
}

fn strip_ucum_quantity(q: &mut JsonValue) {
    if q.get("system").and_then(|v| v.as_str()) == Some("http://unitsofmeasure.org") {
        q.obj_remove("system");
    }
    let unit_eq_code = match (
        q.get("unit").and_then(|v| v.as_str()),
        q.get("code").and_then(|v| v.as_str()),
    ) {
        (Some(u), Some(c)) => u == c,
        _ => false,
    };
    if unit_eq_code {
        q.obj_remove("unit");
    }
}

fn hydrate_ucum_quantity(q: &mut JsonValue) {
    if q.get("unit").is_none() {
        if let Some(c) = q.get("code").and_then(|v| v.as_str()).map(String::from) {
            obj_insert_after(q, &["comparator", "value"], "unit", JsonValue::String(c));
        }
    }
    if q.get("system").is_none() {
        obj_insert_after(
            q,
            &["unit", "comparator", "value"],
            "system",
            jstr("http://unitsofmeasure.org"),
        );
    }
}

fn walk_quantities(val: &mut JsonValue, strip: bool) {
    match val {
        JsonValue::Array(arr) => {
            for item in arr {
                walk_quantities(item, strip);
            }
        }
        JsonValue::Object(entries) => {
            for (k, v) in entries.iter_mut() {
                if matches!(k.as_str(), "valueQuantity" | "doseQuantity" | "low" | "high") {
                    if strip {
                        strip_ucum_quantity(v);
                    } else {
                        hydrate_ucum_quantity(v);
                    }
                } else {
                    walk_quantities(v, strip);
                }
            }
        }
        _ => {}
    }
}

pub struct IpsInvariantHook;

impl InvariantHook for IpsInvariantHook {
    fn id(&self) -> &'static str {
        "ips-full-invariants-v3"
    }

    fn strip(&self, bundle: &JsonValue) -> Result<JsonValue> {
        // Open-World Mode: 100% zero-coercion lossless passthrough!
        if !is_shc2_ips_bundle(bundle) {
            let mut b = bundle.clone();
            let has_profile = b
                .get("meta")
                .and_then(|m| m.get("profile"))
                .and_then(|p| p.as_array())
                .is_some_and(|a| !a.is_empty());
            if !has_profile {
                // Tag absent meta.profile with sentinel so hydrate() knows this is Open-World Mode
                if let Some(meta) = b.get_mut("meta") {
                    meta.obj_set(
                        String::from("profile"),
                        JsonValue::Array(vec![jstr(OPEN_WORLD_MARKER)]),
                    );
                } else {
                    b.obj_set(
                        String::from("meta"),
                        jobj(vec![("profile", JsonValue::Array(vec![jstr(OPEN_WORLD_MARKER)]))]),
                    );
                }
            } else if let Some(arr) = b
                .get_mut("meta")
                .and_then(|m| m.get_mut("profile"))
                .and_then(|p| p.as_array_mut())
            {
                // Escape literal sentinel if an adversarial open-world bundle ever used it
                if arr.first().and_then(|v| v.as_str()) == Some(OPEN_WORLD_MARKER) {
                    arr.insert(0, jstr(OPEN_WORLD_MARKER));
                }
            }
            return Ok(b);
        }

        // Closed-Profile Mode (`shc2-ips-bundle`): pure exact-match lossless stripping
        let mut b = bundle.clone();
        let orig_entries = bundle
            .get("entry")
            .and_then(|v| v.as_array())
            .ok_or(EngineError::Malformed("Bundle missing entry array"))?;

        // 1. Strip Bundle.meta.profile = [SHC2_IPS_BUNDLE_PROFILE] (preserving meta.tag if present)
        if let Some(meta) = b.get_mut("meta") {
            let is_exact_prof = meta
                .get("profile")
                .and_then(|p| p.as_array())
                .is_some_and(|a| a.len() == 1 && a[0].as_str() == Some(SHC2_IPS_BUNDLE_PROFILE));
            if is_exact_prof {
                meta.obj_remove("profile");
            }
        }
        if b.get("meta")
            .and_then(|m| m.as_object())
            .is_some_and(|o| o.is_empty())
        {
            b.obj_remove("meta");
        }

        // 2. Strip Bundle.type = "document"
        if b.get("type").and_then(|v| v.as_str()) == Some("document") {
            b.obj_remove("type");
        }

        // 3. Strip Bundle.timestamp if identical to Composition.date
        let comp_date = orig_entries
            .first()
            .and_then(|e| e.get("resource"))
            .filter(|r| r.get("resourceType").and_then(|v| v.as_str()) == Some("Composition"))
            .and_then(|r| r.get("date"))
            .and_then(|v| v.as_str());
        if let Some(cd) = comp_date {
            if b.get("timestamp").and_then(|v| v.as_str()) == Some(cd) {
                b.obj_remove("timestamp");
            }
        }

        let pat_ref = jref("resource:1");
        let org_ref = jref("resource:2");
        let comp_type = comp_type_val();
        let cond_cat = cond_cat_prob_val();
        let consent_scope = consent_scope_adr_val();
        let dar_unk = dar_unknown_obj();
        let dar_performer = JsonValue::Array(vec![dar_unk.clone()]);
        let by_code = build_section_refs_by_code(orig_entries);
        let derived_sections = build_all_ips_sections(orig_entries);

        let entries_mut = b
            .get_mut("entry")
            .and_then(|v| v.as_array_mut())
            .ok_or(EngineError::Malformed("Bundle missing entry array"))?;
        let n_entries = entries_mut.len();

        // Pre-record resource types for adjacent Medication / Device checks
        let rts: Vec<String> = entries_mut
            .iter()
            .map(|e| {
                e.get("resource")
                    .and_then(|r| r.get("resourceType"))
                    .and_then(|v| v.as_str())
                    .unwrap_or("")
                    .to_string()
            })
            .collect();

        for i in 0..n_entries {
            let exp_fu = format!("resource:{i}");
            let exp_id = i.to_string();
            let entry = &mut entries_mut[i];
            if entry.get("fullUrl").and_then(|v| v.as_str()) == Some(exp_fu.as_str()) {
                entry.obj_remove("fullUrl");
            }
            let Some(r) = entry.get_mut("resource") else {
                continue;
            };
            if r.get("id").and_then(|v| v.as_str()) == Some(exp_id.as_str()) {
                r.obj_remove("id");
            }
            if let Some(exp_prof) = expected_ips_profile(r) {
                let exp_meta = jobj(vec![("profile", JsonValue::Array(vec![jstr(exp_prof)]))]);
                if r.get("meta") == Some(&exp_meta) {
                    r.obj_remove("meta");
                }
            }

            let rt = rts[i].as_str();
            if matches!(
                rt,
                "Composition"
                    | "Condition"
                    | "MedicationStatement"
                    | "MedicationRequest"
                    | "Procedure"
                    | "Observation"
                    | "DeviceUseStatement"
                    | "Flag"
            ) && r.get("subject") == Some(&pat_ref)
            {
                r.obj_remove("subject");
            }
            if matches!(rt, "AllergyIntolerance" | "Immunization" | "Consent" | "Device")
                && r.get("patient") == Some(&pat_ref)
            {
                r.obj_remove("patient");
            }

            match rt {
                "Composition" => {
                    if r.get("status").and_then(|v| v.as_str()) == Some("final") {
                        r.obj_remove("status");
                    }
                    if r.get("type") == Some(&comp_type) {
                        r.obj_remove("type");
                    }
                    if r.get("title").and_then(|v| v.as_str())
                        == Some("International Patient Summary")
                    {
                        r.obj_remove("title");
                    }
                    if r.get("author") == Some(&JsonValue::Array(vec![org_ref.clone()])) {
                        r.obj_remove("author");
                    }
                    if r.get("custodian") == Some(&org_ref) {
                        r.obj_remove("custodian");
                    }
                    if let Some(sec_arr) = r.get("section").and_then(|v| v.as_array()) {
                        if sec_arr == derived_sections.as_slice() {
                            r.obj_remove("section");
                        } else if let Some(secs_mut) =
                            r.get_mut("section").and_then(|v| v.as_array_mut())
                        {
                            for sec in secs_mut.iter_mut() {
                                let code_str = first_coding_code(sec.get("code")).map(String::from);
                                let std_def = code_str.as_deref().and_then(find_ips_section);

                                // Strip deterministic generated section.text
                                if let Some(sec_ents) =
                                    sec.get("entry").and_then(|v| v.as_array())
                                {
                                    let exp_txt = build_section_text(orig_entries, sec_ents);
                                    if sec.get("text") == Some(&exp_txt) {
                                        sec.obj_remove("text");
                                    }
                                } else if let (Some(def), Some(rc)) = (
                                    std_def,
                                    first_coding_code(sec.get("emptyReason")),
                                ) {
                                    if let Some(exp_txt) = build_empty_section_text(def, rc) {
                                        if sec.get("text") == Some(&exp_txt) {
                                            sec.obj_remove("text");
                                        }
                                    }
                                }

                                // Strip deterministic section.entry if it matches all entries for this section
                                if sec.get("emptyReason").is_none() {
                                    if let Some(def) = std_def {
                                        if let Some((_, exp_refs)) =
                                            by_code.iter().find(|(d, _)| d.code == def.code)
                                        {
                                            if sec.get("entry").and_then(|v| v.as_array())
                                                == Some(exp_refs.as_slice())
                                            {
                                                sec.obj_remove("entry");
                                            }
                                        }
                                    }
                                }

                                // Strip deterministic section.title + full LOINC coding
                                if let Some(def) = std_def {
                                    let exp_code = single_coding_cc(
                                        "http://loinc.org",
                                        def.code,
                                        def.display,
                                    );
                                    if sec.get("title").and_then(|v| v.as_str()) == Some(def.title)
                                        && sec.get("code") == Some(&exp_code)
                                    {
                                        sec.obj_remove("title");
                                        sec.obj_set(
                                            String::from("code"),
                                            jobj(vec![("text", jstr(def.code))]),
                                        );
                                    }
                                }
                            }
                        }
                    }
                }
                "Observation" => {
                    if r.get("status").and_then(|v| v.as_str()) == Some("final") {
                        r.obj_remove("status");
                    }
                    let cat = first_coding_code(
                        r.get("category")
                            .and_then(|v| v.as_array())
                            .and_then(|a| a.first()),
                    );
                    if matches!(cat, Some("laboratory" | "imaging"))
                        && r.get("performer") == Some(&dar_performer)
                    {
                        r.obj_remove("performer");
                    }
                }
                "Condition" => {
                    if r.get("category") == Some(&cond_cat) {
                        r.obj_remove("category");
                    }
                }
                "MedicationStatement" => {
                    if r.get("status").and_then(|v| v.as_str()) == Some("active") {
                        r.obj_remove("status");
                    }
                    if rts.get(i + 1).map(|s| s.as_str()) == Some("Medication")
                        && r.get("medicationReference") == Some(&jref(&format!("resource:{}", i + 1)))
                    {
                        r.obj_remove("medicationReference");
                    }
                    if r.get("effectiveDateTime").is_none()
                        && r.get("effectivePeriod").is_none()
                        && r.get("_effectiveDateTime") == Some(&dar_unk)
                    {
                        r.obj_remove("_effectiveDateTime");
                    }
                }
                "MedicationRequest" => {
                    if r.get("status").and_then(|v| v.as_str()) == Some("active") {
                        r.obj_remove("status");
                    }
                    if r.get("intent").and_then(|v| v.as_str()) == Some("order") {
                        r.obj_remove("intent");
                    }
                    if rts.get(i + 1).map(|s| s.as_str()) == Some("Medication")
                        && r.get("medicationReference") == Some(&jref(&format!("resource:{}", i + 1)))
                    {
                        r.obj_remove("medicationReference");
                    }
                }
                "Immunization" => {
                    if r.get("status").and_then(|v| v.as_str()) == Some("completed") {
                        r.obj_remove("status");
                    }
                }
                "Procedure" => {
                    if r.get("status").and_then(|v| v.as_str()) == Some("completed") {
                        r.obj_remove("status");
                    }
                    if r.get("performedDateTime").is_none()
                        && r.get("_performedDateTime") == Some(&dar_unk)
                    {
                        r.obj_remove("_performedDateTime");
                    }
                }
                "DeviceUseStatement" => {
                    if r.get("status").and_then(|v| v.as_str()) == Some("active") {
                        r.obj_remove("status");
                    }
                    if rts.get(i + 1).map(|s| s.as_str()) == Some("Device")
                        && r.get("device") == Some(&jref(&format!("resource:{}", i + 1)))
                    {
                        r.obj_remove("device");
                    }
                    if r.get("timingDateTime").is_none()
                        && r.get("timingPeriod").is_none()
                        && r.get("_timingDateTime") == Some(&dar_unk)
                    {
                        r.obj_remove("_timingDateTime");
                    }
                }
                "Consent" => {
                    if r.get("status").and_then(|v| v.as_str()) == Some("active") {
                        r.obj_remove("status");
                    }
                    if r.get("scope") == Some(&consent_scope) {
                        r.obj_remove("scope");
                    }
                }
                "Flag" => {
                    if r.get("status").and_then(|v| v.as_str()) == Some("active") {
                        r.obj_remove("status");
                    }
                }
                _ => {}
            }
            if matches!(rt, "Observation" | "MedicationStatement" | "MedicationRequest") {
                walk_quantities(r, true);
            }
        }

        Ok(b)
    }

    fn hydrate(&self, lean: &JsonValue) -> Result<JsonValue> {
        // Detect Open-World Mode: `meta.profile` is present (and NOT stripped closed-profile)!
        let has_profile = lean
            .get("meta")
            .and_then(|m| m.get("profile"))
            .and_then(|p| p.as_array())
            .is_some_and(|a| !a.is_empty());

        if has_profile {
            let mut b = lean.clone();
            if let Some(arr) = b
                .get_mut("meta")
                .and_then(|m| m.get_mut("profile"))
                .and_then(|p| p.as_array_mut())
            {
                if arr.first().and_then(|v| v.as_str()) == Some(OPEN_WORLD_MARKER) {
                    arr.remove(0);
                }
            }
            if b.get("meta")
                .and_then(|m| m.get("profile"))
                .and_then(|p| p.as_array())
                .is_some_and(|a| a.is_empty())
            {
                if let Some(meta) = b.get_mut("meta") {
                    meta.obj_remove("profile");
                }
            }
            if b.get("meta")
                .and_then(|m| m.as_object())
                .is_some_and(|o| o.is_empty())
            {
                b.obj_remove("meta");
            }
            return Ok(b);
        }

        // Closed-Profile Mode hydration
        let mut b = lean.clone();

        // 1. Restore Bundle.meta.profile = [SHC2_IPS_BUNDLE_PROFILE]
        if let Some(meta) = b.get_mut("meta") {
            obj_insert_first(
                meta,
                "profile",
                JsonValue::Array(vec![jstr(SHC2_IPS_BUNDLE_PROFILE)]),
            );
        } else {
            obj_insert_after(
                &mut b,
                &["resourceType"],
                "meta",
                jobj(vec![(
                    "profile",
                    JsonValue::Array(vec![jstr(SHC2_IPS_BUNDLE_PROFILE)]),
                )]),
            );
        }

        // 2. Restore Bundle.type = "document"
        if b.get("type").is_none() {
            obj_insert_after(&mut b, &["identifier", "meta", "resourceType"], "type", jstr("document"));
        }

        // 3. Restore Bundle.timestamp from Composition.date if stripped
        if b.get("timestamp").is_none() {
            let comp_date = b
                .get("entry")
                .and_then(|v| v.as_array())
                .and_then(|a| a.first())
                .and_then(|e| e.get("resource"))
                .and_then(|r| r.get("date"))
                .and_then(|v| v.as_str())
                .map(String::from);
            if let Some(cd) = comp_date {
                obj_insert_after(&mut b, &["type", "identifier", "meta"], "timestamp", JsonValue::String(cd));
            }
        }

        let pat_ref = jref("resource:1");
        let org_ref = jref("resource:2");
        let comp_type = comp_type_val();
        let cond_cat = cond_cat_prob_val();
        let consent_scope = consent_scope_adr_val();
        let dar_unk = dar_unknown_obj();
        let dar_performer = JsonValue::Array(vec![dar_unk.clone()]);

        let entries_mut = b
            .get_mut("entry")
            .and_then(|v| v.as_array_mut())
            .ok_or(EngineError::Malformed("Bundle missing entry array"))?;
        let n_entries = entries_mut.len();
        let rts: Vec<String> = entries_mut
            .iter()
            .map(|e| {
                e.get("resource")
                    .and_then(|r| r.get("resourceType"))
                    .and_then(|v| v.as_str())
                    .unwrap_or("")
                    .to_string()
            })
            .collect();

        // Pass 1: hydrate all entry resources
        for i in 0..n_entries {
            let entry = &mut entries_mut[i];
            if entry.get("fullUrl").is_none() {
                obj_insert_first(entry, "fullUrl", JsonValue::String(format!("resource:{i}")));
            }
            let Some(r) = entry.get_mut("resource") else {
                continue;
            };
            if r.get("id").is_none() {
                obj_insert_after(r, &["resourceType"], "id", JsonValue::String(i.to_string()));
            }
            if r.get("meta").is_none() {
                if let Some(exp_prof) = expected_ips_profile(r) {
                    obj_insert_after(
                        r,
                        &["id", "resourceType"],
                        "meta",
                        jobj(vec![("profile", JsonValue::Array(vec![jstr(exp_prof)]))]),
                    );
                }
            }

            let rt = rts[i].as_str();
            match rt {
                "Composition" => {
                    if r.get("status").is_none() {
                        obj_insert_after(r, &["meta", "id", "resourceType"], "status", jstr("final"));
                    }
                    if r.get("type").is_none() {
                        obj_insert_after(r, &["status", "meta"], "type", comp_type.clone());
                    }
                    if r.get("subject").is_none() {
                        obj_insert_after(r, &["type", "status"], "subject", pat_ref.clone());
                    }
                    if r.get("author").is_none() {
                        obj_insert_after(
                            r,
                            &["date", "subject"],
                            "author",
                            JsonValue::Array(vec![org_ref.clone()]),
                        );
                    }
                    if r.get("title").is_none() {
                        obj_insert_after(
                            r,
                            &["author", "date"],
                            "title",
                            jstr("International Patient Summary"),
                        );
                    }
                    if r.get("custodian").is_none() {
                        obj_insert_after(r, &["title", "author"], "custodian", org_ref.clone());
                    }
                }
                "AllergyIntolerance" => {
                    if r.get("patient").is_none() {
                        obj_insert_after(r, &["code", "criticality", "category", "type", "meta"], "patient", pat_ref.clone());
                    }
                }
                "Condition" => {
                    if r.get("category").is_none() {
                        obj_insert_after(
                            r,
                            &["verificationStatus", "clinicalStatus", "meta", "id"],
                            "category",
                            cond_cat.clone(),
                        );
                    }
                    if r.get("subject").is_none() {
                        obj_insert_after(r, &["code", "severity", "category"], "subject", pat_ref.clone());
                    }
                }
                "MedicationStatement" => {
                    if r.get("status").is_none() {
                        obj_insert_after(r, &["meta", "id"], "status", jstr("active"));
                    }
                    if r.get("medicationReference").is_none()
                        && r.get("medicationCodeableConcept").is_none()
                        && rts.get(i + 1).map(|s| s.as_str()) == Some("Medication")
                    {
                        obj_insert_after(
                            r,
                            &["status", "meta"],
                            "medicationReference",
                            jref(&format!("resource:{}", i + 1)),
                        );
                    }
                    if r.get("subject").is_none() {
                        obj_insert_after(
                            r,
                            &["medicationReference", "medicationCodeableConcept", "status"],
                            "subject",
                            pat_ref.clone(),
                        );
                    }
                    if r.get("effectiveDateTime").is_none()
                        && r.get("effectivePeriod").is_none()
                        && r.get("_effectiveDateTime").is_none()
                    {
                        obj_insert_after(r, &["subject"], "_effectiveDateTime", dar_unk.clone());
                    }
                }
                "MedicationRequest" => {
                    if r.get("status").is_none() {
                        obj_insert_after(r, &["meta", "id"], "status", jstr("active"));
                    }
                    if r.get("intent").is_none() {
                        obj_insert_after(r, &["status", "meta"], "intent", jstr("order"));
                    }
                    if r.get("medicationReference").is_none()
                        && r.get("medicationCodeableConcept").is_none()
                        && rts.get(i + 1).map(|s| s.as_str()) == Some("Medication")
                    {
                        obj_insert_after(
                            r,
                            &["intent", "status"],
                            "medicationReference",
                            jref(&format!("resource:{}", i + 1)),
                        );
                    }
                    if r.get("subject").is_none() {
                        obj_insert_after(
                            r,
                            &["medicationReference", "medicationCodeableConcept", "intent"],
                            "subject",
                            pat_ref.clone(),
                        );
                    }
                }
                "Immunization" => {
                    if r.get("status").is_none() {
                        obj_insert_after(r, &["meta", "id"], "status", jstr("completed"));
                    }
                    if r.get("patient").is_none() {
                        obj_insert_after(r, &["vaccineCode", "status"], "patient", pat_ref.clone());
                    }
                }
                "Procedure" => {
                    if r.get("status").is_none() {
                        obj_insert_after(r, &["meta", "id"], "status", jstr("completed"));
                    }
                    if r.get("subject").is_none() {
                        obj_insert_after(r, &["code", "status"], "subject", pat_ref.clone());
                    }
                    if r.get("performedDateTime").is_none()
                        && r.get("_performedDateTime").is_none()
                    {
                        obj_insert_after(r, &["subject"], "_performedDateTime", dar_unk.clone());
                    }
                }
                "Observation" => {
                    if r.get("status").is_none() {
                        obj_insert_after(r, &["meta", "id"], "status", jstr("final"));
                    }
                    if r.get("subject").is_none() {
                        obj_insert_after(r, &["code", "category", "status"], "subject", pat_ref.clone());
                    }
                    let cat = first_coding_code(
                        r.get("category")
                            .and_then(|v| v.as_array())
                            .and_then(|a| a.first()),
                    );
                    if matches!(cat, Some("laboratory" | "imaging")) && r.get("performer").is_none()
                    {
                        obj_insert_after(
                            r,
                            &["effectiveDateTime", "subject"],
                            "performer",
                            dar_performer.clone(),
                        );
                    }
                }
                "Device" => {
                    if r.get("patient").is_none() {
                        obj_insert_after(r, &["type", "meta"], "patient", pat_ref.clone());
                    }
                }
                "DeviceUseStatement" => {
                    if r.get("status").is_none() {
                        obj_insert_after(r, &["meta", "id"], "status", jstr("active"));
                    }
                    if r.get("subject").is_none() {
                        obj_insert_after(r, &["status", "meta"], "subject", pat_ref.clone());
                    }
                    if r.get("timingDateTime").is_none()
                        && r.get("timingPeriod").is_none()
                        && r.get("_timingDateTime").is_none()
                    {
                        obj_insert_after(r, &["subject"], "_timingDateTime", dar_unk.clone());
                    }
                    if r.get("device").is_none()
                        && rts.get(i + 1).map(|s| s.as_str()) == Some("Device")
                    {
                        obj_insert_after(
                            r,
                            &["_timingDateTime", "timingDateTime", "timingPeriod", "subject"],
                            "device",
                            jref(&format!("resource:{}", i + 1)),
                        );
                    }
                }
                "Consent" => {
                    if r.get("status").is_none() {
                        obj_insert_after(r, &["meta", "id"], "status", jstr("active"));
                    }
                    if r.get("scope").is_none() {
                        obj_insert_after(r, &["status", "meta"], "scope", consent_scope.clone());
                    }
                    if r.get("patient").is_none() {
                        obj_insert_after(r, &["category", "scope"], "patient", pat_ref.clone());
                    }
                }
                "Flag" => {
                    if r.get("status").is_none() {
                        obj_insert_after(r, &["meta", "id"], "status", jstr("active"));
                    }
                    if r.get("subject").is_none() {
                        obj_insert_after(r, &["code", "status"], "subject", pat_ref.clone());
                    }
                }
                _ => {}
            }
            if matches!(rt, "Observation" | "MedicationStatement" | "MedicationRequest") {
                walk_quantities(r, false);
            }
        }

        // Pass 2: hydrate Composition.section (now that all referenced resources are hydrated!)
        let entries_snapshot: Vec<JsonValue> = b
            .get("entry")
            .and_then(|v| v.as_array())
            .map(|a| a.to_vec())
            .unwrap_or_default();
        let by_code = build_section_refs_by_code(&entries_snapshot);

        if let Some(comp) = b
            .get_mut("entry")
            .and_then(|v| v.as_array_mut())
            .and_then(|a| a.first_mut())
            .and_then(|e| e.get_mut("resource"))
            .filter(|r| r.get("resourceType").and_then(|v| v.as_str()) == Some("Composition"))
        {
            if comp.get("section").is_none() {
                comp.obj_set(
                    String::from("section"),
                    JsonValue::Array(build_all_ips_sections(&entries_snapshot)),
                );
            } else if let Some(secs) = comp.get_mut("section").and_then(|v| v.as_array_mut()) {
                for sec in secs.iter_mut() {
                    // Restore title + full LOINC code if stripped to { text: code }
                    let short_code = if sec.get("title").is_none() {
                        sec.get("code")
                            .filter(|c| c.get("coding").is_none())
                            .and_then(|c| c.get("text"))
                            .and_then(|t| t.as_str())
                            .map(String::from)
                    } else {
                        None
                    };
                    if let Some(sc) = short_code {
                        if let Some(def) = find_ips_section(&sc) {
                            obj_insert_first(sec, "title", jstr(def.title));
                            sec.obj_set(
                                String::from("code"),
                                single_coding_cc("http://loinc.org", def.code, def.display),
                            );
                        }
                    }

                    let code_str = first_coding_code(sec.get("code")).map(String::from);
                    let std_def = code_str.as_deref().and_then(find_ips_section);

                    // Restore stripped section.entry when emptyReason is absent
                    if sec.get("emptyReason").is_none() && sec.get("entry").is_none() {
                        if let Some(def) = std_def {
                            if let Some((_, exp_refs)) =
                                by_code.iter().find(|(d, _)| d.code == def.code)
                            {
                                sec.obj_set(
                                    String::from("entry"),
                                    JsonValue::Array(exp_refs.clone()),
                                );
                            }
                        }
                    }

                    // Restore stripped section.text
                    if sec.get("text").is_none() {
                        if let Some(sec_ents) = sec.get("entry").and_then(|v| v.as_array()) {
                            let txt = build_section_text(&entries_snapshot, sec_ents);
                            obj_insert_after(sec, &["code", "title"], "text", txt);
                        } else if let (Some(def), Some(rc)) = (
                            std_def,
                            first_coding_code(sec.get("emptyReason")),
                        ) {
                            if let Some(txt) = build_empty_section_text(def, rc) {
                                obj_insert_after(sec, &["code", "title"], "text", txt);
                            }
                        }
                    }
                }
            }
        }

        Ok(b)
    }
}
