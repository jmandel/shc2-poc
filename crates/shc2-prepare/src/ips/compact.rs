//! Explicit document preparation. Edits are reported relative to the Bundle,
//! without retaining any source values in receipts.
use serde_json::{json, Map, Value};
use std::collections::HashMap;

type Object = Map<String, Value>;

fn object(value: &mut Value) -> Result<&mut Object, String> {
    value
        .as_object_mut()
        .ok_or_else(|| "Expected a FHIR object".into())
}

fn string(value: &Value) -> Result<&str, String> {
    value
        .as_str()
        .filter(|s| !s.is_empty())
        .ok_or_else(|| "Expected a nonempty string".into())
}

fn type_id(s: &str) -> Option<(&str, &str)> {
    let (kind, id) = s.split_once('/')?;
    (kind.len() > 1
        && kind.as_bytes()[0].is_ascii_uppercase()
        && kind.bytes().all(|b| b.is_ascii_alphanumeric())
        && !id.is_empty()
        && id
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'-')))
    .then_some((kind, id))
}

fn rest(url: &str) -> Option<(&str, &str, &str)> {
    let tail = url
        .strip_prefix("https://")
        .or_else(|| url.strip_prefix("http://"))?;
    if tail.contains(['?', '#']) {
        return None;
    }
    let (prefix, _) = tail.rsplit_once('/')?.0.rsplit_once('/')?;
    if prefix.is_empty() {
        return None;
    }
    let (base, relative) = url.split_at(url.len() - tail.len() + prefix.len() + 1);
    let (kind, id) = type_id(relative)?;
    Some((base, kind, id))
}

fn whitespace(c: char) -> bool {
    (c.is_whitespace() && c != '\u{85}') || c == '\u{feff}'
}

fn embedded_link(div: &str) -> bool {
    let lower = div.to_ascii_lowercase();
    ["href", "src"].iter().any(|key| {
        lower.match_indices(key).any(|(i, _)| {
            let boundary = i == 0 || !matches!(lower.as_bytes()[i - 1], b'_' | b'0'..=b'9' | b'A'..=b'Z' | b'a'..=b'z');
            boundary && lower[i + key.len()..].trim_start_matches(whitespace).starts_with('=')
        })
    })
}

fn section(path: &str) -> bool {
    let Some(mut tail) = path.strip_prefix("/entry/0/resource/section/") else {
        return false;
    };
    loop {
        let (index, rest) = tail.split_once('/').unwrap_or((tail, ""));
        if index.is_empty() || !index.bytes().all(|b| b.is_ascii_digit()) {
            return false;
        }
        if rest.is_empty() {
            return true;
        }
        let Some(next) = rest.strip_prefix("section/") else {
            return false;
        };
        tail = next;
    }
}

struct Preparation {
    local: bool,
    generated: bool,
    clear_profiles: bool,
    addresses: HashMap<String, String>,
    bases: Vec<Option<String>>,
    changes: Vec<Value>,
}

impl Preparation {
    fn change(&mut self, path: String, operation: &str) {
        self.changes
            .push(json!({"path": path, "operation": operation}));
    }

    // Freeze all source addresses before walking references. Local addresses can
    // be sparse, reordered, or even swap positions during this step.
    fn register(&mut self, i: usize, entry: &mut Value) -> Result<(), String> {
        let e = object(entry)?;
        let url = string(e.get("fullUrl").unwrap_or(&Value::Null))?.to_owned();
        let resource = e
            .get("resource")
            .and_then(Value::as_object)
            .ok_or("Expected a FHIR object")?;
        if e.contains_key("_fullUrl")
            || resource.contains_key("_id")
            || self.addresses.contains_key(&url)
        {
            return Err(format!("Ambiguous or extended identity at entry {i}"));
        }
        if let Some(id) = url.strip_prefix("resource:") {
            if id.is_empty()
                || id.len() > 64
                || !id.bytes().all(|b| b.is_ascii_digit())
                || (id.starts_with('0') && id.len() > 1)
                || entry["resource"]["id"].as_str() != Some(id)
            {
                return Err(format!("Invalid local resource identity at entry {i}"));
            }
        } else if !["http://", "https://", "urn:"]
            .iter()
            .any(|s| url.starts_with(s) && url.len() > s.len())
            || url.contains('#')
            || url.contains(whitespace)
        {
            return Err(format!("Unsupported entry address at entry {i}"));
        }
        let parts = rest(&url);
        if let Some((_, kind, id)) = parts {
            if kind != string(&entry["resource"]["resourceType"])?
                || (entry["resource"].get("id").is_some()
                    && id != string(&entry["resource"]["id"])?)
            {
                return Err(format!(
                    "Entry identity disagrees with REST address at entry {i}"
                ));
            }
        }
        self.bases.push(parts.map(|(base, _, _)| base.to_owned()));
        let alias = format!("resource:{i}");
        if self.local {
            if url != alias {
                entry["fullUrl"] = Value::String(alias.clone());
                self.change(format!("/entry/{i}/fullUrl"), "assign local address");
            }
            let id = i.to_string();
            if entry["resource"].get("id").is_none() || string(&entry["resource"]["id"])? != id {
                entry["resource"]["id"] = Value::String(id);
                self.change(
                    format!("/entry/{i}/resource/id"),
                    "assign local resource ID",
                );
            }
        }
        self.addresses.insert(url, alias);
        Ok(())
    }

    fn walk(&mut self, node: &mut Value, path: &str, entry: Option<usize>) -> Result<(), String> {
        if let Value::Array(items) = node {
            for (i, item) in items.iter_mut().enumerate() {
                let context = if path == "/entry" { Some(i) } else { entry };
                self.walk(item, &format!("{path}/{i}"), context)?;
            }
            return Ok(());
        }
        let Some(obj) = node.as_object_mut() else {
            return Ok(());
        };
        if ["signature", "implicitRules", "modifierExtension"]
            .iter()
            .any(|k| obj.contains_key(*k))
        {
            return Err(format!(
                "Unsupported signature, modifier or implicit rules at {path}"
            ));
        }
        let resource = obj.contains_key("resourceType");
        if resource {
            if !path.is_empty() && string(&obj["resourceType"])? == "Bundle" {
                return Err(format!("Nested Bundle at {path}"));
            }
            if let Some(meta) = obj.get_mut("meta") {
                let meta = object(meta)?;
                if meta.contains_key("_profile") {
                    return Err(format!("Extended profile declaration at {path}"));
                }
                if meta.contains_key("profile") {
                    if !self.clear_profiles {
                        return Err(
                            "To withdraw source declarations, explicitly select --clear-profiles"
                                .into(),
                        );
                    }
                    meta.shift_remove("profile");
                    self.change(
                        format!("{path}/meta/profile"),
                        "withdraw source profile claims",
                    );
                    if meta.is_empty() {
                        obj.shift_remove("meta");
                    }
                }
            }
        }
        let populated_section = section(path)
            && ["entry", "section"].iter().any(|k| {
                obj.get(*k)
                    .and_then(Value::as_array)
                    .is_some_and(|a| !a.is_empty())
            });
        if self.generated && (resource || populated_section) {
            if let Some(text) = obj.get("text").and_then(Value::as_object) {
                if let Some(status @ ("generated" | "empty")) =
                    text.get("status").and_then(Value::as_str)
                {
                    if text.len() == 2 && text.get("div").is_some_and(Value::is_string) {
                        self.change(format!("{path}/text"), &format!("omit {status} narrative"));
                        obj.shift_remove("text");
                    }
                }
            }
        }
        if self.local {
            if let Some(value) = obj.get_mut("reference") {
                let literal = string(value)?;
                if !literal.starts_with('#') {
                    let base = entry.and_then(|i| self.bases[i].as_deref());
                    let absolute = base
                        .filter(|_| type_id(literal).is_some())
                        .map(|b| format!("{b}{literal}"));
                    let target = self
                        .addresses
                        .get(absolute.as_deref().unwrap_or(literal))
                        .ok_or_else(|| format!("Unresolved reference at {path}"))?;
                    if target != literal {
                        *value = Value::String(target.clone());
                        self.change(format!("{path}/reference"), &format!("point to {target}"));
                    }
                }
            }
        }
        for (key, child) in obj {
            if self.local
                && key != "reference"
                && key != "fullUrl"
                && child.as_str().is_some_and(|s| {
                    self.addresses.contains_key(s) || (key == "div" && embedded_link(s))
                })
            {
                return Err(format!(
                    "Review embedded links before relabeling at {path}/{key}"
                ));
            }
            self.walk(child, &format!("{path}/{key}"), entry)?;
        }
        Ok(())
    }
}

pub fn compact(bundle: &mut Value, params: &Value) -> Result<Value, String> {
    let step = params["step"].as_str().unwrap_or_default();
    if !matches!(step, "generated" | "local" | "both") {
        return Err("Choose generated, local or both".into());
    }
    let mut prep = Preparation {
        local: step != "generated",
        generated: step != "local",
        clear_profiles: params["clearProfiles"] == true,
        addresses: HashMap::new(),
        bases: Vec::new(),
        changes: Vec::new(),
    };
    let entries = object(bundle)?
        .get_mut("entry")
        .and_then(Value::as_array_mut)
        .ok_or("Expected entries")?;
    for (i, entry) in entries.iter_mut().enumerate() {
        prep.register(i, entry)?;
    }
    prep.walk(bundle, "", None)?;
    let entries = bundle["entry"].as_array().ok_or("Expected entries")?;
    let composition = &entries.first().ok_or("Expected a FHIR object")?["resource"];
    let subject = string(&composition["subject"]["reference"])?;
    let mut patients = entries
        .iter()
        .filter(|e| e["resource"]["resourceType"] == "Patient");
    let absolute = prep.bases[0]
        .as_deref()
        .filter(|_| matches!(type_id(subject), Some(("Patient", _))))
        .map(|b| format!("{b}{subject}"));
    if patients.next().and_then(|e| e["fullUrl"].as_str())
        != Some(absolute.as_deref().unwrap_or(subject))
        || patients.next().is_some()
    {
        return Err("Composition subject must identify the Patient".into());
    }
    Ok(Value::Array(prep.changes))
}
