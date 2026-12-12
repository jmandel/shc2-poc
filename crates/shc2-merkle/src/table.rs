//! Table rules (`SPEC.md` §3.5): compiled rows per schema type and the encoder's row choice.
//!
//! The decoder's object is `apply_patch(row, residual)` (§3.7.4); which row the encoder picks is
//! its own choice and never affects correctness. It prefers an exact row, then a row that shares a
//! coding with the object and whose patch is small and carries no literal text: a reordered,
//! repeated or extra coding, a display in another letter case (`$fold`), `userSelected`, a Coding
//! `id` or `extension` cost only themselves.

use crate::merkle::TableRule;
use crate::view::render_template;
use serde_json::Value;
use std::collections::BTreeMap;

#[derive(Clone, Debug, Default)]
pub struct TableIndex {
    pub by_type: BTreeMap<String, Vec<Vec<Value>>>,
    /// Encoder: per type, each row's JSON text → its first `(rule, row)`.
    #[cfg(feature = "encode")]
    exact: BTreeMap<String, BTreeMap<String, (usize, usize)>>,
    /// Encoder: per type, each Coding key `(system, code)` a row holds → the rows holding it.
    #[cfg(feature = "encode")]
    by_key: BTreeMap<String, BTreeMap<(String, String), Vec<(usize, usize)>>>,
}

/// `(system, code)` of a Coding, or of every coding of a CodeableConcept.
#[cfg(feature = "encode")]
fn coding_key(c: &Value) -> Option<(String, &str)> {
    Some((crate::path::canonical_system(c.get("system").and_then(Value::as_str).unwrap_or("")), c.get("code")?.as_str()?))
}

/// Every Coding the object holds, at any depth (a component's code and value included), as
/// (system, code) with an alias written as its system.
#[cfg(feature = "encode")]
fn coding_keys(v: &Value) -> Vec<(String, &str)> {
    fn walk<'a>(v: &'a Value, out: &mut Vec<(String, &'a str)>) {
        match v {
            Value::Object(m) => {
                if let Some(k) = m.get("code").filter(|c| c.is_string()).and(coding_key(v)) { out.push(k); }
                for x in m.values() { walk(x, out); }
            }
            Value::Array(a) => for x in a { walk(x, out); },
            _ => {}
        }
    }
    let mut out = Vec::new();
    walk(v, &mut out);
    out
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
        #[cfg(feature = "encode")]
        {
            let mut exact: BTreeMap<String, BTreeMap<String, (usize, usize)>> = BTreeMap::new();
            let mut by_key: BTreeMap<String, BTreeMap<(String, String), Vec<(usize, usize)>>> = BTreeMap::new();
            for (tt, rules) in &by_type {
                let (ex, bk) = (exact.entry(tt.clone()).or_default(), by_key.entry(tt.clone()).or_default());
                for (ri, rows) in rules.iter().enumerate() {
                    for (row_i, row) in rows.iter().enumerate() {
                        ex.entry(row.to_string()).or_insert((ri, row_i));
                        if !row.is_object() { continue; }
                        for (sys, code) in coding_keys(row) {
                            let v = bk.entry((sys, code.to_owned())).or_default();
                            if v.last() != Some(&(ri, row_i)) { v.push((ri, row_i)); }
                        }
                    }
                }
            }
            Self { by_type, exact, by_key }
        }
        #[cfg(not(feature = "encode"))]
        Self { by_type }
    }

    /// Encoder: `(rule, row, residual)` for an object of schema type `tt`; the residual (a patch,
    /// §3.7.4) is null for an exact row. Otherwise an object row that shares a coding key with the
    /// object, whose patch carries no literal text and is less than half the object's JSON text;
    /// among several, the shortest patch (the first in rule and row order on a tie).
    /// `predictable(obj)`: the ordinary coder rebuilds the object from the vocabulary (every coding
    /// known, displays and text its preferred terms up to letter case), so it takes only an exact
    /// row.
    #[cfg(feature = "encode")]
    pub fn find(&self, tt: &str, obj: &Value, predictable: impl Fn(&Value) -> bool) -> Option<(usize, usize, Value)> {
        let rules = self.by_type.get(tt)?;
        // JSON text equality is `canon_eq` (members sorted, number texts kept).
        if let Some(&(ri, row_i)) = self.exact.get(tt).and_then(|m| m.get(&obj.to_string())) { return Some((ri, row_i, Value::Null)); }
        let have = coding_keys(obj);
        if have.is_empty() || predictable(obj) { return None; }
        let bk = self.by_key.get(tt)?;
        let mut cands: Vec<(usize, usize)> = have.iter().filter_map(|(s, c)| bk.get(&(s.clone(), (*c).to_owned()))).flatten().copied().collect();
        cands.sort_unstable();
        cands.dedup();
        let mut best: Option<(usize, usize, Value, usize)> = None;
        for (ri, row_i) in cands {
            {
                let row = &rules[ri][row_i];
                let res = crate::view::structural_diff(obj, row);
                // Small patches only: a large one is cheaper through the ordinary coder.
                if !crate::view::patch_pays(&res, true) || res.to_string().len() * 2 >= obj.to_string().len() { continue; }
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
    use crate::view::apply_patch;
    use serde_json::json;

    #[test]
    fn rows_match_by_coding_membership_with_a_residual() {
        let mut tables = BTreeMap::new();
        tables.insert("t".to_string(), [("a".to_string(), json!({"code": "a"}))].into_iter().collect());
        let rule = TableRule { id: "r".into(), target_type: "CodeableConcept".into(), table: "t".into(), key_order: vec!["a".into()],
            template: json!({"text": "Alpha concept", "coding": [{"system": "urn:example:s", "code": "{{code}}", "display": "Alpha concept"}]}) };
        let idx = TableIndex::compile(&[rule], &tables);
        let row = idx.by_type["CodeableConcept"][0][0].clone();
        let find = |o: &Value| idx.find("CodeableConcept", o, |_| false);
        assert_eq!(find(&row), Some((0, 0, Value::Null)));
        let sel = json!({"text": "Alpha concept", "coding": [{"system": "urn:example:s", "code": "a", "display": "Alpha concept", "userSelected": true}]});
        let (_, _, res) = find(&sel).expect("membership hit");
        assert_eq!(res, json!({"coding": {"$arr": [[0, {"userSelected": true}]]}}), "residual carries only the extra member");
        assert_eq!(apply_patch(&row, &res), sel);
        // A display in another letter case is a `$fold`: the row still serves.
        let up = json!({"text": "Alpha concept", "coding": [{"system": "urn:example:s", "code": "a", "display": "ALPHA CONCEPT"}]});
        let (_, _, res) = find(&up).expect("folded display hit");
        // A concept the vocabulary holds takes the ordinary coder unless the row is exact.
        assert!(idx.find("CodeableConcept", &up, |_| true).is_none());
        assert_eq!(apply_patch(&row, &res), up);
        // Another display text is cheaper through the ordinary coder: no row.
        assert!(find(&json!({"text": "Alpha concept", "coding": [{"system": "urn:example:s", "code": "a", "display": "Other words"}]})).is_none());
        assert!(find(&json!({"coding": [{"system": "urn:other", "code": "a"}]})).is_none());
    }
}
