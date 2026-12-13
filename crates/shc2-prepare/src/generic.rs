use serde_json::Value;

// Limit traversal to FHIR resource and section positions. Free-text concepts,
// unrelated extensions and arbitrary objects can also have a field named text.
fn edit(node: &mut Value, narrative: bool, section: bool) -> usize {
    let mut count = 0;
    let Some(obj) = node.as_object_mut() else {
        return 0;
    };
    if narrative {
        if let Some(text) = obj.get("text").and_then(Value::as_object) {
            if text.len() == 2
                && text.get("div").is_some_and(Value::is_string)
                && matches!(
                    text.get("status").and_then(Value::as_str),
                    Some("generated" | "extensions")
                )
            {
                obj.shift_remove("text");
                count += 1;
            }
        }
    } else if !section {
        if let Some(meta) = obj.get_mut("meta").and_then(Value::as_object_mut) {
            for field in ["versionId", "lastUpdated", "source"] {
                if !meta.contains_key(&format!("_{field}")) && meta.shift_remove(field).is_some() {
                    count += 1;
                }
            }
            if count > 0 && meta.is_empty() {
                obj.shift_remove("meta");
            }
        }
    }
    let composition = section || node["resourceType"] == "Composition";
    let bundle = node["resourceType"] == "Bundle";
    for (field, include) in [
        ("contained", !section),
        ("section", composition && narrative),
        ("entry", bundle),
    ] {
        if !include {
            continue;
        }
        if let Some(items) = node.get_mut(field).and_then(Value::as_array_mut) {
            for item in items {
                if field == "entry" {
                    if let Some(r) = item.get_mut("resource") {
                        count += edit(r, narrative, false);
                    }
                } else {
                    count += edit(item, narrative, field == "section");
                }
            }
        }
    }
    count
}

pub fn apply(bundle: &mut Value, op: &str, _: &Value) -> Result<String, String> {
    let narrative = op == "strip-generated-narratives";
    let count = edit(bundle, narrative, false);
    Ok(if count == 0 {
        String::new()
    } else if narrative {
        format!("Removed {count} generated narrative(s)")
    } else {
        format!("Removed {count} server metadata field(s)")
    })
}
