//! The closed IPS demo recipes touch only these named FHIR fields.
use super::{day, items, nonempty, PRIORITY};
use serde_json::{json, Value};

pub(super) fn canonical(codings: &[Value], observation: bool) -> Option<&Value> {
    let mut priority = PRIORITY;
    if observation {
        priority.swap(0, 1);
    }
    priority
        .iter()
        .find_map(|system| {
            codings
                .iter()
                .find(|c| c["system"] == *system && nonempty(&c["code"]).is_some())
        })
        .or_else(|| codings.first())
}

fn international(coding: &Value) -> bool {
    let Some(system) = coding["system"].as_str() else {
        return false;
    };
    nonempty(&coding["code"]).is_some()
        && (PRIORITY.contains(&system)
            || matches!(
                system,
                "http://hl7.org/fhir/sid/icd-10-cm"
                    | "http://standardterms.edqm.eu"
                    | "http://www.cms.gov/Medicare/Coding/HCPCSReleaseCodeSets"
                    | "http://hl7.org/fhir/uv/ips/CodeSystem/absent-unknown-uv-ips"
                    | "http://terminology.hl7.org/CodeSystem/v3-ActCode"
                    | "http://terminology.hl7.org/CodeSystem/consentcategorycodes"
                    | "http://terminology.hl7.org/CodeSystem/consentaction"
            ))
}

fn concept_paths(kind: &str) -> &'static [&'static str] {
    match kind {
        "Condition" => &["code", "severity"],
        "AllergyIntolerance" => &["code", "reaction.manifestation"],
        "MedicationStatement" => &["medicationCodeableConcept", "dosage.route"],
        "MedicationRequest" => &["medicationCodeableConcept", "dosageInstruction.route"],
        "Medication" => &["code", "form"],
        "Immunization" => &["vaccineCode"],
        "Procedure" | "Flag" => &["code"],
        "Observation" => &[
            "code",
            "valueCodeableConcept",
            "interpretation",
            "component.code",
            "component.valueCodeableConcept",
            "component.interpretation",
        ],
        "Device" => &["type"],
        "Consent" => &[
            "category",
            "policyRule",
            "provision.action",
            "provision.code",
        ],
        _ => &[],
    }
}

fn visit(node: &mut Value, path: &str, edit: &mut impl FnMut(&mut Value)) {
    if let Value::Array(elements) = node {
        for element in elements {
            visit(element, path, edit);
        }
    } else if path.is_empty() {
        edit(node);
    } else {
        let (key, tail) = path.split_once('.').unwrap_or((path, ""));
        if let Some(child) = node.get_mut(key) {
            visit(child, tail, edit);
        }
    }
}

fn remove(v: &mut Value, key: &str) -> usize {
    usize::from(
        v.as_object_mut()
            .and_then(|m| m.shift_remove(key))
            .is_some(),
    )
}

fn same_text(a: &Value, b: &Value) -> bool {
    matches!((a.as_str(), b.as_str()), (Some(a), Some(b)) if a.trim().to_lowercase() == b.trim().to_lowercase())
}

fn truncate(r: &mut Value, key: &str) -> usize {
    let Some(s) = r[key].as_str() else { return 0 };
    if s.len() <= 11 || s.as_bytes()[10] != b'T' || day(&r[key], true).is_none() {
        return 0;
    }
    r[key] = Value::String(s[..10].to_string());
    1
}

const NOTES: &str = "drop-redundant-notes-and-custom-displays";
const DEDUP: &str = "deduplicate-codings";
const TEXT: &str = "drop-coded-concept-text";
const RANGE_TEXT: &str = "drop-reference-range-text";
const DROP_NOTES: &str = "drop-medication-notes";
const RANGE: &str = "drop-reference-range";
const METADATA: &str = "compact-metadata-and-dates";

pub(super) fn apply(entries: &mut [Value], op: &str) -> Result<(String, bool), String> {
    let (mut texts, mut notes, mut trimmed, mut dropped, mut dates, mut lots, mut policies) =
        (0, 0, 0, 0, 0, 0, 0);

    for entry in entries {
        let Some(r) = entry.get_mut("resource") else {
            return Err("Expected an entry resource".into());
        };
        let kind = r["resourceType"]
            .as_str()
            .ok_or("Expected a resource type")?;
        match op {
            NOTES | DEDUP | TEXT => {
                let dosage = match kind {
                    "MedicationStatement" => Some("dosage"),
                    "MedicationRequest" => Some("dosageInstruction"),
                    _ => None,
                };
                let observation = kind == "Observation";
                for &path in concept_paths(kind) {
                    visit(r, path, &mut |cc| {
                        let codings = items(&cc["coding"]);
                        match op {
                            NOTES
                                if codings
                                    .iter()
                                    .any(|c| same_text(&cc["text"], &c["display"])) =>
                            {
                                texts += remove(cc, "text");
                            }
                            DEDUP if codings.len() > 1 => {
                                let obs_code =
                                    observation && matches!(path, "code" | "component.code");
                                let best = canonical(codings, obs_code).unwrap().clone();
                                dropped += codings.len() - 1;
                                trimmed += 1;
                                cc["coding"] = Value::Array(vec![best]);
                            }
                            TEXT if cc["text"].is_string() && codings.iter().any(international) => {
                                texts += remove(cc, "text");
                            }
                            _ => {}
                        }
                    });
                }
                if op == NOTES {
                    if let Some(key) = dosage {
                        if same_text(&r["note"][0]["text"], &r[key][0]["text"]) {
                            notes += remove(r, "note");
                        }
                    }
                }
            }
            RANGE_TEXT if kind == "Observation" => {
                visit(r, "referenceRange", &mut |range| {
                    if range.get("low").is_some() || range.get("high").is_some() {
                        texts += remove(range, "text");
                    }
                });
            }
            DROP_NOTES
                if matches!(
                    kind,
                    "Condition"
                        | "AllergyIntolerance"
                        | "MedicationStatement"
                        | "MedicationRequest"
                        | "Immunization"
                        | "Procedure"
                        | "DeviceUseStatement"
                        | "Observation"
                ) =>
            {
                notes += remove(r, "note");
            }
            RANGE if kind == "Observation" => dropped += remove(r, "referenceRange"),
            METADATA => match kind {
                "Observation" => dates += truncate(r, "effectiveDateTime"),
                "Immunization" => lots += remove(r, "lotNumber"),
                "Consent" => {
                    dates += truncate(r, "dateTime");
                    if remove(r, "policy") != 0 {
                        policies += 1;
                        if r["policyRule"].is_null() {
                            r["policyRule"] = json!({"text":"Advance directive on file"});
                        }
                    }
                }
                _ => {}
            },
            _ => {}
        }
    }
    let receipt = match op {
        NOTES => format!("Removed {texts} duplicate concept text field(s) and {notes} duplicate medication note(s)"),
        DEDUP => format!("Deduplicated {dropped} redundant coding(s) across {trimmed} concept(s)"),
        TEXT => format!("Removed {texts} CodeableConcept.text field(s) covered by canonical international codes"),
        RANGE_TEXT => format!("Removed {texts} referenceRange prose text field(s) with structured low/high bounds"),
        DROP_NOTES => format!("Dropped {notes} free-text clinical note(s)"),
        RANGE => format!("Dropped referenceRange on {dropped} observation(s)"),
        METADATA => format!("Compacted {dates} date(s), dropped {lots} lot number(s), and folded {policies} Consent policy URI(s)"),
        _ => return Err(format!("Unknown IPS step: {op}")),
    };
    if texts + notes + dropped + dates + lots + policies == 0 {
        return Ok((String::new(), false));
    }
    Ok((receipt, matches!(op, DROP_NOTES | RANGE | METADATA)))
}
