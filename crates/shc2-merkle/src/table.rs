//! Table rules (`SPEC.md` §3.5): compiled rows per schema type, the residual merge, and the
//! encoder's row choice.
//!
//! The decoder's object is `apply_residual(row, residual)`; which row the encoder picks is its own
//! choice and never affects correctness. It prefers an exact row, then a row whose codings
//! (`system` + `code`) all occur in the object — coding membership — with the difference sent as a
//! residual that merges member-wise and element-wise into the row.

use crate::merkle::TableRule;
use crate::view::render_template;
#[cfg(feature = "encode")]
use serde_json::Map;
use serde_json::Value;
use std::collections::BTreeMap;

#[derive(Clone, Debug, Default)]
pub struct TableIndex {
    pub by_type: BTreeMap<String, Vec<Vec<Value>>>,
}

/// Applies a table-rule residual (§3.5): an object `{"$set": v}` alone is `v`; an object merges
/// into an object row (members of `$d` removed, every other member merged into the row's member of
/// that name, a missing member counting as null); an array merges element-wise into a row array of
/// the same length; anything else replaces the row.
pub fn apply_residual(row: &Value, res: &Value) -> Value {
    match (row, res) {
        (_, Value::Object(rm)) if rm.len() == 1 && rm.contains_key("$set") => rm["$set"].clone(),
        (Value::Object(om), Value::Object(rm)) => {
            let mut out = om.clone();
            if let Some(Value::Array(ds)) = rm.get("$d") { for d in ds { if let Some(k) = d.as_str() { out.remove(k); } } }
            for (k, v) in rm {
                if k == "$d" { continue; }
                let nv = apply_residual(out.get(k).unwrap_or(&Value::Null), v);
                out.insert(k.clone(), nv);
            }
            Value::Object(out)
        }
        (Value::Array(oa), Value::Array(ra)) if oa.len() == ra.len() => {
            Value::Array(oa.iter().zip(ra).map(|(o, r)| apply_residual(o, r)).collect())
        }
        _ => res.clone(),
    }
}

/// Encoder: a residual with `apply_residual(row, residual) == actual`; `{}` when equal objects.
#[cfg(feature = "encode")]
pub fn residual(actual: &Value, row: &Value) -> Value {
    let reserved = |m: &Map<String, Value>| m.contains_key("$set") || m.contains_key("$d");
    match (actual, row) {
        (Value::Object(am), Value::Object(om)) if !reserved(am) => {
            let mut out = Map::new();
            let dels: Vec<Value> = om.keys().filter(|k| !am.contains_key(*k)).map(|k| Value::String(k.clone())).collect();
            if !dels.is_empty() { out.insert("$d".into(), Value::Array(dels)); }
            for (k, av) in am {
                match om.get(k) {
                    None => {
                        let v = if av.as_object().is_some_and(reserved) { serde_json::json!({"$set": av}) } else { av.clone() };
                        out.insert(k.clone(), v);
                    }
                    Some(ov) if !crate::view::canon_eq(av, ov) => { out.insert(k.clone(), residual(av, ov)); }
                    _ => {}
                }
            }
            Value::Object(out)
        }
        (Value::Array(aa), Value::Array(oa)) if aa.len() == oa.len() && aa.iter().zip(oa).all(|(a, o)| a.is_object() && o.is_object()) => {
            Value::Array(aa.iter().zip(oa).map(|(a, o)| residual(a, o)).collect())
        }
        (Value::Object(_), _) | (Value::Array(_), Value::Array(_)) => serde_json::json!({"$set": actual}),
        _ => actual.clone(),
    }
}

#[cfg(feature = "encode")]
fn has_sentinel(v: &Value) -> bool {
    match v {
        Value::Object(m) => m.keys().any(|k| k == "$d" || k == "$set") || m.values().any(has_sentinel),
        Value::Array(a) => a.iter().any(has_sentinel),
        _ => false,
    }
}

#[cfg(feature = "encode")]
fn sets_display_text(v: &Value) -> bool {
    match v {
        Value::Object(m) => m.iter().any(|(k, x)| (k == "display" && x.is_string()) || sets_display_text(x)),
        Value::Array(a) => a.iter().any(sets_display_text),
        _ => false,
    }
}

/// `(system, code)` of a Coding, or of every coding of a CodeableConcept.
#[cfg(feature = "encode")]
fn coding_key(c: &Value) -> Option<(&str, &str)> {
    Some((c.get("system").and_then(Value::as_str).unwrap_or(""), c.get("code")?.as_str()?))
}

#[cfg(feature = "encode")]
fn coding_keys(v: &Value) -> Vec<(&str, &str)> {
    match v.get("coding").and_then(Value::as_array) {
        Some(a) => a.iter().filter_map(coding_key).collect(),
        None => coding_key(v).into_iter().collect(),
    }
}

impl TableIndex {
    pub fn compile(rules: &[TableRule], tables: &BTreeMap<String, BTreeMap<String, Value>>) -> Self {
        let mut by_type: BTreeMap<String, Vec<Vec<Value>>> = BTreeMap::new();
        for r in rules {
            let Some(tbl) = tables.get(&r.table) else { continue; };
            let rows: Vec<Value> = r.key_order.iter().map(|k| {
                let mut vars = BTreeMap::new();
                vars.insert("key".into(), Value::String(k.clone()));
                if let Some(row) = tbl.get(k) {
                    if let Some(rm) = row.as_object() {
                        for (rk, rv) in rm { vars.insert(rk.clone(), rv.clone()); }
                    }
                    vars.insert("row".into(), row.clone());
                }
                render_template(&r.template, &vars)
            }).collect();
            if !rows.is_empty() { by_type.entry(r.target_type.clone()).or_default().push(rows); }
        }
        Self { by_type }
    }

    /// Encoder: `(rule, row, residual)` for an object of schema type `tt`; the residual is null for
    /// an exact row. Otherwise a row whose coding keys are all among the object's (coding
    /// membership; a row without codings never matches this way) with the same number of codings
    /// and the same `text`, whose residual only adds members (`userSelected`, a Coding `id` or
    /// `extension`, …): no deletion and no other `display`; among several, the shortest residual.
    #[cfg(feature = "encode")]
    pub fn find(&self, tt: &str, obj: &Value) -> Option<(usize, usize, Value)> {
        let rules = self.by_type.get(tt)?;
        for (ri, rows) in rules.iter().enumerate() {
            if let Some(row_i) = rows.iter().position(|c| crate::view::canon_eq(obj, c)) { return Some((ri, row_i, Value::Null)); }
        }
        let have = coding_keys(obj);
        if have.is_empty() { return None; }
        let n_codings = |v: &Value| v.get("coding").and_then(Value::as_array).map(Vec::len);
        let mut best: Option<(usize, usize, Value, usize)> = None;
        for (ri, rows) in rules.iter().enumerate() {
            for (row_i, row) in rows.iter().enumerate() {
                if !row.is_object() || n_codings(row) != n_codings(obj) || row.get("text") != obj.get("text") { continue; }
                let want = coding_keys(row);
                if want.is_empty() || !want.iter().all(|k| have.contains(k)) { continue; }
                let res = residual(obj, row);
                // Only additive residuals pay: another display string is cheaper through the
                // ordinary coder (which knows the vocabulary's displays), and deletions (`$d`) go
                // raw.
                if sets_display_text(&res) || has_sentinel(&res) { continue; }
                let len = res.to_string().len();
                if best.as_ref().is_none_or(|b| len < b.3) { best = Some((ri, row_i, res, len)); }
            }
        }
        best.map(|(a, b, c, _)| (a, b, c))
    }
}

#[cfg(all(test, feature = "encode"))]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn residual_round_trips_any_value() {
        let row = json!({"text": "A", "coding": [{"system": "urn:s", "code": "a", "display": "A"}]});
        for actual in [
            row.clone(),
            json!({"text": "A", "coding": [{"system": "urn:s", "code": "a", "display": "A", "userSelected": false}]}),
            json!({"text": "A", "coding": [{"system": "urn:s", "code": "a"}]}),
            json!({"coding": [{"system": "urn:x", "code": "b"}, {"code": "c"}]}),
            json!({"coding": [7]}),
            json!({"$set": 1, "$d": ["x"]}),
            json!({"text": "A", "extra": {"$d": ["y"]}}),
            json!({"text": {"$set": 2}, "coding": [{"system": "urn:s", "code": "a", "display": {"$d": 1}}]}),
            json!([1, 2]),
            json!("plain"),
        ] {
            assert_eq!(apply_residual(&row, &residual(&actual, &row)), actual, "{actual}");
        }
    }

    #[test]
    fn rows_match_by_coding_membership_with_a_residual() {
        let mut tables = BTreeMap::new();
        tables.insert("t".to_string(), [("a".to_string(), json!({"code": "a"}))].into_iter().collect());
        let rule = TableRule { id: "r".into(), target_type: "CodeableConcept".into(), table: "t".into(), key_order: vec!["a".into()],
            template: json!({"text": "A", "coding": [{"system": "urn:s", "code": "{{code}}", "display": "A"}]}) };
        let idx = TableIndex::compile(&[rule], &tables);
        let row = idx.by_type["CodeableConcept"][0][0].clone();
        assert_eq!(idx.find("CodeableConcept", &row), Some((0, 0, Value::Null)));
        let sel = json!({"text": "A", "coding": [{"system": "urn:s", "code": "a", "display": "A", "userSelected": true}]});
        let (_, _, res) = idx.find("CodeableConcept", &sel).expect("membership hit");
        assert_eq!(res, json!({"coding": [{"userSelected": true}]}), "residual carries only the extra member");
        assert_eq!(apply_residual(&row, &res), sel);
        // A deletion or another display is cheaper through the ordinary coder: no row.
        assert!(idx.find("CodeableConcept", &json!({"text": "A", "coding": [{"system": "urn:s", "code": "a"}]})).is_none());
        assert!(idx.find("CodeableConcept", &json!({"text": "A", "coding": [{"system": "urn:s", "code": "a", "display": "a"}]})).is_none());
        assert!(idx.find("CodeableConcept", &json!({"coding": [{"system": "urn:other", "code": "a"}]})).is_none());
        // Another text, or an extra coding, is coded without the table (no saving from the row).
        assert!(idx.find("CodeableConcept", &json!({"text": "B", "coding": [{"system": "urn:s", "code": "a", "display": "A"}]})).is_none());
        assert!(idx.find("CodeableConcept", &json!({"text": "A", "coding": [{"system": "urn:local", "code": "x"}, {"system": "urn:s", "code": "a", "display": "A"}]})).is_none());
    }
}
