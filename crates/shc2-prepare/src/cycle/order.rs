//! Order an unsigned, order-insensitive collection on explicit issuer consent.
//! Occurrence numbers always name a source row, even for identical observations.
use super::written_day;
use serde_json::{json, Value};
use std::collections::{BTreeMap, BTreeSet};

const TABLE: &str = include_str!("../../../../cards/order/cycle-log-v1.json");

fn coding(concept: &Value) -> String {
    let first = &concept["coding"][0];
    if first.is_null() {
        return concept["text"].as_str().unwrap_or_default().to_owned();
    }
    format!(
        "{}|{}",
        first["system"].as_str().unwrap_or_default(),
        first["code"].as_str().unwrap_or_default()
    )
}

fn ranked(values: &Value, key: &str) -> usize {
    values
        .as_array()
        .unwrap()
        .iter()
        .position(|v| v == key)
        .unwrap_or(usize::MAX)
}

fn indices(entries: &[Value], table: &Value) -> Result<Vec<usize>, String> {
    let mut keys = Vec::with_capacity(entries.len());
    for (i, entry) in entries.iter().enumerate() {
        let r = &entry["resource"];
        let kind = &r["resourceType"];
        let group = table["groups"]
            .as_array()
            .unwrap()
            .iter()
            .position(|g| g.as_array().unwrap().contains(kind))
            .ok_or("Unrecognized cycle resource type")?;
        let date = [
            &r["effectiveDateTime"],
            &r["effectivePeriod"]["start"],
            &r["performedDateTime"],
            &r["onsetDateTime"],
        ]
        .into_iter()
        .find_map(Value::as_str)
        .unwrap_or_default();
        let day = written_day(date).unwrap_or_default();
        let code = coding(r.get("code").unwrap_or(&r["medicationCodeableConcept"]));
        let rank = if kind == "MedicationStatement" {
            &table["medicationRank"]
        } else if !r["effectivePeriod"].is_null() {
            &table["intervalRank"]
        } else {
            table["codingRanks"]
                .get(&code)
                .unwrap_or(&table["otherRank"])
        };
        let (time, sub) = if rank == &table["medicationRank"] {
            (date, ranked(&table["medications"], &code))
        } else if rank == &table["symptomRank"] {
            (
                date,
                ranked(&table["symptoms"], &coding(&r["valueCodeableConcept"])),
            )
        } else if rank == &table["bleedingRank"] {
            (date, usize::MAX)
        } else {
            ("", usize::MAX)
        };
        // UTF-8 byte order agrees with Unicode scalar order. The final ordinal
        // resolves exact ties without looking at a mutable identifier.
        keys.push((group, day, rank.as_u64().unwrap(), time, sub, code, date, i));
    }
    keys.sort_unstable();
    Ok(keys.into_iter().map(|key| key.7).collect())
}

fn absolute(url: &str) -> bool {
    ["http://", "https://", "urn:"].iter().any(|prefix| {
        url.strip_prefix(prefix).is_some_and(|s| {
            !s.is_empty() && !s.contains(['#', '\u{feff}']) && !s.contains(char::is_whitespace)
        })
    })
}

fn relative(value: &str) -> bool {
    let Some((kind, id)) = value.split_once('/') else {
        return false;
    };
    kind.len() > 1
        && kind.as_bytes()[0].is_ascii_uppercase()
        && kind.bytes().all(|b| b.is_ascii_alphanumeric())
        && !id.is_empty()
        && id
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'-'))
}

fn rest_base(url: &str) -> Option<&str> {
    let body = url
        .strip_prefix("https://")
        .or_else(|| url.strip_prefix("http://"))?;
    let (prefix, _) = body.rsplit_once('/')?.0.rsplit_once('/')?;
    let (base, tail) = url.split_at(url.len() - body.len() + prefix.len() + 1);
    (!prefix.is_empty() && relative(tail)).then_some(base)
}

fn local_string(s: &str) -> bool {
    s.as_bytes()
        .windows(9)
        .any(|w| w.eq_ignore_ascii_case(b"resource:"))
}

fn unsafe_meta(v: &Value) -> bool {
    match v {
        Value::Object(obj) => obj.iter().any(|(k, v)| {
            matches!(
                k.to_ascii_lowercase().as_str(),
                "modifierextension" | "extension" | "signature"
            ) || local_string(k)
                || unsafe_meta(v)
        }),
        Value::Array(a) => a.iter().any(unsafe_meta),
        Value::String(s) => local_string(s),
        _ => false,
    }
}

// Each entry's edges are compared in unchanged field/array order. A contained
// fragment is scoped to that entry. An external target retains its whole URI.
#[derive(PartialEq)]
enum Target {
    Entry(usize),
    Literal(String),
}
type Edges = Vec<(String, Target)>;

struct Scope<'a> {
    urls: &'a BTreeMap<&'a str, usize>,
    base: Option<&'a str>,
    contained: BTreeSet<&'a str>,
}

impl Scope<'_> {
    fn resolve(&self, value: &str, path: &str) -> Result<Target, String> {
        if let Some(fragment) = value.strip_prefix('#') {
            let found = if fragment.is_empty() {
                path.starts_with("/contained/")
            } else {
                self.contained.contains(fragment)
            };
            if !found {
                return Err("Unresolved contained reference".into());
            }
            return Ok(Target::Literal(value.to_owned()));
        }
        let expanded;
        let url = if let Some(base) = self.base.filter(|_| relative(value)) {
            expanded = format!("{base}{value}");
            &expanded
        } else {
            value
        };
        match self.urls.get(url) {
            Some(&source) => Ok(Target::Entry(source)),
            None if absolute(url) => Ok(Target::Literal(url.to_owned())),
            None => Err("Unresolved or ambiguous reference".into()),
        }
    }

    fn inspect(&self, node: &Value, path: &str, edges: &mut Edges) -> Result<(), String> {
        match node {
            Value::Object(obj) => {
                for (key, value) in obj {
                    if matches!(
                        key.as_str(),
                        "signature"
                            | "modifierExtension"
                            | "extension"
                            | "implicitRules"
                            | "request"
                            | "response"
                            | "search"
                    ) {
                        return Err(format!("Unsafe ordering field {key}"));
                    }
                    let child = format!("{path}/{key}");
                    if key == "reference" {
                        let reference = value.as_str().ok_or("Non-literal reference")?;
                        edges.push((child, self.resolve(reference, path)?));
                    } else {
                        self.inspect(value, &child, edges)?;
                    }
                }
            }
            Value::Array(items) => {
                for (i, value) in items.iter().enumerate() {
                    self.inspect(value, &format!("{path}/{i}"), edges)?;
                }
            }
            Value::String(s) if local_string(s) => {
                return Err("Unrecognized positional address outside Reference".into())
            }
            _ => {}
        }
        Ok(())
    }
}

fn graph(entries: &[Value], source: &[usize], positional: bool) -> Result<Vec<Edges>, String> {
    let mut urls = BTreeMap::new();
    for (i, entry) in entries.iter().enumerate() {
        let fields = entry.as_object().ok_or("Expected Bundle entry")?;
        if fields.keys().any(|k| k != "resource" && k != "fullUrl") {
            return Err("Unsupported entry metadata".into());
        }
        let url = entry["fullUrl"].as_str().unwrap_or_default();
        if url.is_empty() || urls.insert(url, source[i]).is_some() {
            return Err("Missing or ambiguous entry address".into());
        }
        if (positional && url != format!("resource:{i}")) || (!positional && !absolute(url)) {
            return Err("Addresses do not match the issuer declaration".into());
        }
        let r = &entry["resource"];
        if positional
            && (r["id"].as_str() != url.strip_prefix("resource:") || r.get("_id").is_some())
        {
            return Err(
                "Resource-index ordering requires a matching, unextended resource.id".into(),
            );
        }
    }
    let mut edges: Vec<Edges> = (0..entries.len()).map(|_| Vec::new()).collect();
    for (i, entry) in entries.iter().enumerate() {
        let r = &entry["resource"];
        let mut contained = BTreeSet::new();
        if let Some(items) = r.get("contained") {
            for item in items.as_array().ok_or("Ambiguous contained scope")? {
                let id = item["id"].as_str().unwrap_or_default();
                if id.is_empty() || !contained.insert(id) || item.get("contained").is_some() {
                    return Err("Ambiguous contained scope".into());
                }
            }
        }
        Scope {
            urls: &urls,
            base: rest_base(entry["fullUrl"].as_str().unwrap()),
            contained,
        }
        .inspect(r, "", &mut edges[source[i]])?;
    }
    Ok(edges)
}

// graph() has already proved that every local address names a source
// position. Change top-level pairs and literal references in member order.
fn relabel(
    node: &mut Value,
    path: &str,
    dest: &[usize],
    receipt: &mut Option<(usize, &mut Vec<Value>)>,
) -> Result<(), String> {
    match node {
        Value::Object(fields) => {
            for (key, value) in fields {
                let child = format!("{path}/{key}");
                let id = path == "/resource" && key == "id";
                if id || (path.is_empty() && key == "fullUrl") || key == "reference" {
                    let from = value.as_str().ok_or("Expected literal address")?;
                    let local = if id {
                        Some(from)
                    } else {
                        from.strip_prefix("resource:")
                    };
                    let Some(n) = local else { continue };
                    let target = n
                        .parse::<usize>()
                        .ok()
                        .and_then(|i| dest.get(i))
                        .ok_or("Missing positional target")?;
                    let to = if id {
                        target.to_string()
                    } else {
                        format!("resource:{target}")
                    };
                    if from != to {
                        if let Some((index, rewrites)) = receipt {
                            rewrites.push(json!({"path":format!("/entry/{index}{child}"), "from":from, "to":to}));
                        }
                        *value = Value::String(to);
                    }
                } else {
                    relabel(value, &child, dest, receipt)?;
                }
            }
        }
        Value::Array(items) => {
            for (i, value) in items.iter_mut().enumerate() {
                relabel(value, &format!("{path}/{i}"), dest, receipt)?;
            }
        }
        _ => {}
    }
    Ok(())
}

pub fn order(bundle: &mut Value, params: &Value) -> Result<Value, String> {
    let positional = match (params["incidental"].as_bool(), params["addresses"].as_str()) {
        (Some(true), Some("resource-index")) => true,
        (Some(true), Some("stable")) => false,
        _ => return Err("Confirm incidental order and addressing first".into()),
    };
    if bundle["resourceType"] != "Bundle"
        || bundle["type"] != "collection"
        || !bundle["entry"].is_array()
    {
        return Err("Ordering requires a collection Bundle".into());
    }
    if bundle.as_object().unwrap().keys().any(|k| {
        !matches!(
            k.as_str(),
            "resourceType" | "id" | "type" | "entry" | "timestamp" | "meta"
        )
    }) || unsafe_meta(&bundle["meta"])
    {
        return Err("Unsupported or signed Bundle metadata".into());
    }
    let table: Value = serde_json::from_str(TABLE).map_err(|e| e.to_string())?;
    let entries = bundle["entry"].as_array().unwrap();
    // Sorting an enumeration by construction produces a complete bijection.
    let source = indices(entries, &table)?;
    let identity: Vec<usize> = (0..entries.len()).collect();
    let before = graph(entries, &identity, positional)?;
    let mut dest = vec![0; source.len()];
    for (new, &old) in source.iter().enumerate() {
        dest[old] = new;
    }
    let mut rewrites = Vec::new();
    let mut selected = Vec::with_capacity(entries.len());
    for (new, &old) in source.iter().enumerate() {
        let mut entry = entries[old].clone();
        if positional {
            relabel(&mut entry, "", &dest, &mut Some((new, &mut rewrites)))?;
        }
        selected.push(entry);
    }
    if graph(&selected, &source, positional)? != before {
        return Err("Ordering would change a reference target".into());
    }
    if indices(&selected, &table)? != identity {
        return Err("Ordering is not idempotent".into());
    }
    // Check the inverse one entry at a time, keeping the source untouched.
    for (old, &new) in dest.iter().enumerate() {
        let mut restored = selected[new].clone();
        if positional {
            relabel(&mut restored, "", &source, &mut None)?;
        }
        if restored != entries[old] {
            return Err("Ordering changed non-address data".into());
        }
    }
    bundle["entry"] = Value::Array(selected);
    Ok(json!({
        "recipe":table["id"],
        "addresses":params["addresses"],
        "sourceIndices":source,
        "moves":source.iter().zip(&identity).filter(|(a,b)| a != b).count(),
        "referencesChecked":before.iter().map(Vec::len).sum::<usize>(),
        "rewrites":rewrites,
    }))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn fixture() -> Value {
        serde_json::from_str(include_str!(
            "../../../../cards/order/cycle-log-v1.fixture.json"
        ))
        .unwrap()
    }
    fn consent() -> Value {
        json!({"incidental":true, "addresses":"resource-index"})
    }

    #[test]
    fn fixture_is_exact_and_idempotent() {
        let mut b = fixture();
        let receipt = order(&mut b, &consent()).unwrap();
        assert_eq!(receipt["sourceIndices"], json!([1, 4, 2, 3, 0]));
        assert_eq!(receipt["moves"], 3);
        assert_eq!(receipt["referencesChecked"], 5);
        assert_eq!(receipt["rewrites"].as_array().unwrap().len(), 10);
        assert_eq!(b["entry"][0]["resource"]["id"], "0");
        assert_eq!(
            b["entry"][4]["resource"]["subject"]["reference"],
            "resource:0"
        );
        assert_eq!(
            b["entry"][4]["resource"]["valueQuantity"]["value"].to_string(),
            "1.50"
        );
        let again = order(&mut b, &consent()).unwrap();
        assert_eq!(again["moves"], 0);
        assert_eq!(again["rewrites"], json!([]));
    }

    #[test]
    fn same_contents_distinct_targets_and_contained_scope() {
        let mut b = fixture();
        b["entry"]
            .as_array_mut()
            .unwrap()
            .push(json!({"fullUrl":"resource:5","resource":{"resourceType":"Device","id":"5"}}));
        let r = &mut b["entry"][4]["resource"];
        r["contained"] =
            json!([{"resourceType":"Observation","id":"4","subject":{"reference":"#"}}]);
        r["derivedFrom"]
            .as_array_mut()
            .unwrap()
            .push(json!({"reference":"#4"}));
        order(&mut b, &consent()).unwrap();
        let moved = &b["entry"][2]["resource"];
        assert_eq!(
            moved["derivedFrom"],
            json!([{"reference":"resource:4"},{"reference":"#4"}])
        );
        assert_eq!(moved["contained"][0]["id"], "4");
    }

    #[test]
    fn stable_rest_addresses_leave_all_fields_intact() {
        let mut b = fixture();
        let base = "https://example.org/r4/";
        for (i, entry) in b["entry"].as_array_mut().unwrap().iter_mut().enumerate() {
            let r = &mut entry["resource"];
            let kind = r["resourceType"].as_str().unwrap().to_owned();
            if kind == "Observation" {
                r["subject"]["reference"] = json!("Patient/1");
            }
            entry["fullUrl"] = json!(format!("{base}{kind}/{i}"));
        }
        b["entry"][4]["resource"]["derivedFrom"] = json!([{"reference":"Observation/3"},{"reference":"https://external.example/Observation/3"}]);
        let original = b["entry"][4].clone();
        let receipt = order(&mut b, &json!({"incidental":true,"addresses":"stable"})).unwrap();
        assert_eq!(receipt["rewrites"], json!([]));
        assert_eq!(b["entry"][1], original);
    }

    #[test]
    fn reject_unsafe_input_without_mutation() {
        assert!(order(&mut fixture(), &json!({"addresses":"resource-index"})).is_err());
        for (path, value) in [
            ("/type", json!("document")),
            ("/entry/0/resource/id", json!("8")),
            ("/entry/0/fullUrl", json!("resource:05")),
            ("/entry/0/resource/subject/reference", json!("#absent")),
            ("/entry/0/resource/subject/reference", json!("Patient/1")),
            ("/entry/0/resource/subject/reference", json!("resource:99")),
            (
                "/entry/0/resource/code",
                json!({"text":"embedded resource:1"}),
            ),
            ("/entry/0/resource/code", json!({"extension":[]})),
        ] {
            let mut b = fixture();
            *b.pointer_mut(path).unwrap() = value;
            let source = b.clone();
            assert!(order(&mut b, &consent()).is_err(), "{path}");
            assert_eq!(b, source);
        }
    }
}
