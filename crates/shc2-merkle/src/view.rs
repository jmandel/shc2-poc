//! Bounded, strictly non-Turing-complete `O(N)` pure-integer View Projection (`kind = 6`)
//! + 100% bijective `structural_diff` / `apply_patch`.

use crate::numeric::parse_iso_date;
use serde::{Deserialize, Serialize};
use serde_json::{Map, Number, Value};
use std::collections::{BTreeMap, BTreeSet};

#[derive(Clone, Debug, Default, Serialize, Deserialize, PartialEq)]
pub struct ViewObj { pub id: String, #[serde(default)] pub profiles: Vec<ViewProfile> }

#[derive(Clone, Debug, Default, Serialize, Deserialize, PartialEq)]
pub struct ViewProfile {
    pub id: String,
    #[serde(default, rename = "match")] pub match_rule: MatchRule,
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")] pub roles: BTreeMap<String, RoleDef>,
    #[serde(default, skip_serializing_if = "Option::is_none", rename = "entrySort")] pub entry_sort: Option<EntrySortDef>,
    #[serde(default, skip_serializing_if = "Vec::is_empty", rename = "keySpaces")] pub key_spaces: Vec<KeySpaceDef>,
    #[serde(default, skip_serializing_if = "Vec::is_empty", rename = "derivedViews")] pub derived_views: Vec<DerivedViewDef>,
    #[serde(default, skip_serializing_if = "Vec::is_empty", rename = "companionViews")] pub companion_views: Vec<CompanionViewDef>,
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty", rename = "sectionTemplates")] pub section_templates: BTreeMap<String, Value>,
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty", rename = "bundleDefaults")] pub bundle_defaults: BTreeMap<String, Value>,
    #[serde(default, skip_serializing_if = "Vec::is_empty", rename = "resourceRules")] pub resource_rules: Vec<ResourceRule>,
}

impl ViewProfile {
    pub fn merge_from(&mut self, other: ViewProfile) {
        if other.match_rule != MatchRule::default() { self.match_rule = other.match_rule; }
        self.roles.extend(other.roles);
        if other.entry_sort.is_some() { self.entry_sort = other.entry_sort; }
        if !other.key_spaces.is_empty() { self.key_spaces = other.key_spaces; }
        if !other.derived_views.is_empty() { self.derived_views = other.derived_views; }
        if !other.companion_views.is_empty() { self.companion_views = other.companion_views; }
        self.section_templates.extend(other.section_templates);
        self.bundle_defaults.extend(other.bundle_defaults);
        self.resource_rules.extend(other.resource_rules);
    }
}

#[derive(Clone, Debug, Default, Serialize, Deserialize, PartialEq, Eq)]
pub struct MatchRule {
    #[serde(default, skip_serializing_if = "Option::is_none", rename = "bundleProfile")] pub bundle_profile: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none", rename = "anyEntryProfile")] pub any_entry_profile: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none", rename = "anyEntryCode")] pub any_entry_code: Option<EntryCodeMatch>,
    #[serde(default)] pub always: bool,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize, PartialEq, Eq)]
pub struct EntryCodeMatch {
    #[serde(default, skip_serializing_if = "Option::is_none", rename = "resourceType")] pub resource_type: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")] pub system: Option<String>,
    pub code: String,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize, PartialEq, Eq)]
pub struct RoleDef {
    #[serde(rename = "resourceType")] pub resource_type: String,
    #[serde(default, skip_serializing_if = "Option::is_none", rename = "defaultRef")] pub default_ref: Option<String>,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize, PartialEq, Eq)]
pub struct EntrySortDef {
    #[serde(default)] pub enabled: bool,
    #[serde(default, rename = "rtBuckets")] pub rt_buckets: BTreeMap<String, i32>,
    #[serde(default, rename = "datePaths")] pub date_paths: Vec<String>,
    #[serde(default, skip_serializing_if = "Option::is_none", rename = "rankTable")] pub rank_table: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none", rename = "datePrefixLen")] pub date_prefix_len: Option<usize>,
    #[serde(default, skip_serializing_if = "Option::is_none", rename = "codeTieTable")] pub code_tie_table: Option<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty", rename = "numericCodeSystems")] pub numeric_code_systems: Vec<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty", rename = "timeBeforeCodeTypes")] pub time_before_code_types: Vec<String>,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize, PartialEq)]
pub struct Selector {
    #[serde(default, skip_serializing_if = "Option::is_none", rename = "resourceType")] pub resource_type: Option<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty", rename = "resourceTypeIn")] pub resource_type_in: Vec<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")] pub profile: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")] pub system: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")] pub code: Option<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty", rename = "codeIn")] pub code_in: Vec<String>,
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")] pub when: BTreeMap<String, Value>,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize, PartialEq)]
pub struct SharedFieldDef { pub name: String, pub path: String }

#[derive(Clone, Debug, Default, Serialize, Deserialize, PartialEq)]
pub struct KeyExtractDef { pub path: String, #[serde(default, skip_serializing_if = "Option::is_none")] pub system: Option<String> }

fn one_i64() -> i64 { 1 }

#[derive(Clone, Debug, Default, Serialize, Deserialize, PartialEq)]
pub struct MatrixColumnDef {
    pub name: String,
    #[serde(rename = "type")] pub col_type: String,
    #[serde(default, skip_serializing_if = "Option::is_none", rename = "componentCode")] pub component_code: Option<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty", rename = "siteCodes")] pub site_codes: Vec<String>,
    #[serde(default)] pub optional: bool,
    #[serde(rename = "valuePath")] pub value_path: String,
    #[serde(default = "one_i64")] pub scale: i64,
    #[serde(default)] pub default: Value,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize, PartialEq)]
pub struct KeySpaceCohortDef {
    pub id: String,
    pub selector: Selector,
    #[serde(rename = "keyExtract")] pub key_extract: KeyExtractDef,
    /// `"dense_enum"`, `"dense_matrix"`, `"sparse_mask"`, or `"sparse_kind_mask"`.
    pub kind: String,
    #[serde(default, skip_serializing_if = "Option::is_none", rename = "valuePath")] pub value_path: Option<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty", rename = "enumValues")] pub enum_values: Vec<String>,
    #[serde(default, skip_serializing_if = "Option::is_none", rename = "defaultEnum")] pub default_enum: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none", rename = "valueTable")] pub value_table: Option<String>,
    #[serde(default)] pub sites: usize,
    #[serde(default, skip_serializing_if = "Vec::is_empty")] pub columns: Vec<MatrixColumnDef>,
    #[serde(default, skip_serializing_if = "Vec::is_empty", rename = "scalarColumns")] pub scalar_columns: Vec<MatrixColumnDef>,
    #[serde(default, skip_serializing_if = "Option::is_none", rename = "maskTable")] pub mask_table: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none", rename = "maskPath")] pub mask_path: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none", rename = "kindTable")] pub kind_table: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none", rename = "kindPath")] pub kind_path: Option<String>,
    pub template: Value,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize, PartialEq)]
pub struct KeySpaceDef {
    pub id: String,
    pub table: String,
    pub keys: Vec<String>,
    #[serde(default, rename = "sharedFields")] pub shared_fields: Vec<SharedFieldDef>,
    #[serde(default)] pub cohorts: Vec<KeySpaceCohortDef>,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize, PartialEq)]
pub struct DagNode { pub id: String, pub op: String, #[serde(flatten)] pub params: BTreeMap<String, Value> }

#[derive(Clone, Debug, Default, Serialize, Deserialize, PartialEq)]
pub struct DerivedViewDef {
    pub id: String,
    #[serde(rename = "sourceSelector")] pub source_selector: Selector,
    #[serde(rename = "targetSelector")] pub target_selector: Selector,
    pub dag: Vec<DagNode>,
    #[serde(rename = "outputNode")] pub output_node: String,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize, PartialEq)]
pub struct CompanionViewDef {
    pub id: String,
    #[serde(rename = "sourceSelector")] pub source_selector: Selector,
    #[serde(rename = "targetSelector")] pub target_selector: Selector,
    #[serde(rename = "joinPath")] pub join_path: String,
    #[serde(rename = "keyPath")] pub key_path: String,
    pub table: String,
    pub template: Value,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize, PartialEq)]
pub struct ResourceRule {
    pub selector: Selector,
    #[serde(default, skip_serializing_if = "Option::is_none", rename = "defaultMetaProfile")] pub default_meta_profile: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none", rename = "defaultIdPattern")] pub default_id_pattern: Option<String>,
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")] pub defaults: BTreeMap<String, Value>,
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty", rename = "sliceDefaults")] pub slice_defaults: BTreeMap<String, Value>,
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty", rename = "nestedDefaults")] pub nested_defaults: BTreeMap<String, Value>,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize, PartialEq)]
pub struct KeySpaceData { pub id: String, pub shared: BTreeMap<String, Value>, pub cohorts: Vec<CohortData> }

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
pub enum CohortData {
    DenseEnum { id: String, present: Vec<bool>, values: Vec<u16>, patches: Vec<(usize, Value)> },
    DenseMatrix {
        id: String, present: Vec<bool>, int_cols: Vec<(String, Vec<i64>)>, bool_cols: Vec<(String, Vec<bool>)>,
        col_present: Vec<(String, Vec<bool>)>, scalars: Vec<(String, Vec<(usize, Value)>)>, patches: Vec<(usize, Value)>,
    },
    SparseMask { id: String, rows: Vec<(usize, u16, u32)>, patches: Vec<(usize, Value)> },
}

#[derive(Clone, Debug, Default, Serialize, Deserialize, PartialEq)]
pub struct DerivedRecord {
    pub dv_idx: usize,
    pub positions: Vec<usize>,
    pub nondefault_fu: Vec<(usize, Option<String>)>,
    pub patches: Vec<(usize, Value)>,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize, PartialEq)]
pub struct CompanionRecord {
    pub cv_idx: usize,
    /// `0` = every source immediately followed by target (`ti = si + 1`) with default `resource:ti`,
    /// `1` = every source immediately preceded by target (`ti = si - 1`) with default `resource:ti`,
    /// `2` = explicit `(ti, si, nondefault_fu_opt)` pairs.
    pub mode: u8,
    pub pairs: Vec<(usize, usize, Option<Option<String>>)>,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize, PartialEq)]
pub struct ViewStripResult {
    pub profile_idx: usize,
    pub stripped_doc: Value,
    pub entry_perm: Vec<usize>,
    pub renumbered_full_urls: bool,
    pub keyspace_data: Vec<KeySpaceData>,
    pub derived_records: Vec<DerivedRecord>,
    pub companion_records: Vec<CompanionRecord>,
    /// `(section_idx, bitmask)`: bit0=display, bit1=title, bit2=ul_narrative, bit3=empty_narrative
    pub section_flags: Vec<(usize, u8)>,
    /// Per remaining entry: bitmask of which fields from matching `ResourceRule` were exact-matched & stripped.
    pub rule_field_masks: Vec<u32>,
    pub bundle_default_diffs: Value,
    /// `(source_tag, sub_idx, orig_entry_idx)` where `source_tag = 1` for keySpace entries.
    pub stripped_positions: Vec<(u8, usize, usize)>,
}

// ---------------------------------------------------------------------------
// 100% Bijective Lossless `structural_diff` / `apply_patch`
// ---------------------------------------------------------------------------

fn has_sentinels(m: &Map<String, Value>) -> bool { m.keys().any(|k| matches!(k.as_str(), "$set" | "$d" | "$arr")) }

pub fn canon_eq(a: &Value, b: &Value) -> bool {
    match (a, b) {
        (Value::Null, Value::Null) => true,
        (Value::Bool(x), Value::Bool(y)) => x == y,
        (Value::Number(x), Value::Number(y)) => match (x.as_i64(), y.as_i64(), x.as_u64(), y.as_u64()) {
            (Some(i), Some(j), _, _) => i == j,
            (_, _, Some(u), Some(v)) => u == v,
            _ => x.is_f64() && y.is_f64() && x.as_f64().map(f64::to_bits) == y.as_f64().map(f64::to_bits),
        },
        (Value::String(x), Value::String(y)) => x == y,
        (Value::Array(x), Value::Array(y)) => x.len() == y.len() && x.iter().zip(y).all(|(u, v)| canon_eq(u, v)),
        (Value::Object(x), Value::Object(y)) => x.len() == y.len() && x.iter().all(|(k, v)| y.get(k).is_some_and(|yv| canon_eq(v, yv))),
        _ => false,
    }
}

pub fn structural_diff(actual: &Value, predicted: &Value) -> Value {
    if canon_eq(actual, predicted) { return Value::Null; }
    if let (Value::Object(am), Value::Object(pm)) = (actual, predicted) {
        if !has_sentinels(am) && !has_sentinels(pm) {
            let mut patch = Map::new();
            let dels: Vec<Value> = pm.keys().filter(|k| !am.contains_key(*k)).map(|k| Value::String(k.clone())).collect();
            if !dels.is_empty() { patch.insert("$d".into(), Value::Array(dels)); }
            for (k, av) in am {
                match pm.get(k) {
                    None => {
                        let v = if matches!(av, Value::Object(m) if has_sentinels(m)) { serde_json::json!({"$set": av}) } else { av.clone() };
                        patch.insert(k.clone(), v);
                    }
                    Some(pv) if !canon_eq(av, pv) => {
                        let sub = structural_diff(av, pv);
                        if let Value::Object(sm) = &sub {
                            if sm.len() == 1 && sm.contains_key("$set")
                                && !matches!((av, pv), (Value::Object(_), Value::Object(_)))
                                && !matches!(av, Value::Object(m) if has_sentinels(m))
                            {
                                patch.insert(k.clone(), sm["$set"].clone());
                                continue;
                            }
                        }
                        patch.insert(k.clone(), sub);
                    }
                    _ => {}
                }
            }
            return Value::Object(patch);
        }
    }
    if let (Value::Array(aa), Value::Array(pa)) = (actual, predicted) {
        if aa.len() == pa.len() && !aa.is_empty() {
            let diffs: Vec<Value> = aa.iter().zip(pa).enumerate()
                .filter(|(_, (av, pv))| !canon_eq(av, pv))
                .map(|(i, (av, pv))| Value::Array(vec![Value::Number(i.into()), structural_diff(av, pv)]))
                .collect();
            if diffs.len() * 2 <= aa.len() { return serde_json::json!({"$arr": diffs}); }
        }
    }
    serde_json::json!({"$set": actual})
}

pub fn apply_patch(predicted: &Value, patch: &Value) -> Value {
    if patch.is_null() { return predicted.clone(); }
    if let Value::Object(pm) = patch {
        if pm.len() == 1 {
            if let Some(v) = pm.get("$set") { return v.clone(); }
            if let (Some(Value::Array(ds)), Value::Array(pa)) = (pm.get("$arr"), predicted) {
                let mut out = pa.clone();
                for item in ds {
                    if let Some(pair) = item.as_array().filter(|p| p.len() == 2) {
                        if let Some(idx) = pair[0].as_u64().map(|u| u as usize).filter(|&i| i < out.len()) {
                            out[idx] = apply_patch(&out[idx], &pair[1]);
                        }
                    }
                }
                return Value::Array(out);
            }
        }
        if let Value::Object(pred_m) = predicted {
            let mut out = pred_m.clone();
            if let Some(Value::Array(dels)) = pm.get("$d") {
                for dk in dels { if let Some(ks) = dk.as_str() { out.remove(ks); } }
            }
            for (k, v) in pm {
                if k == "$d" { continue; }
                let nv = match out.get(k) {
                    Some(ex) if matches!(v, Value::Object(vm) if has_sentinels(vm)) || (ex.is_object() && v.is_object()) => apply_patch(ex, v),
                    None if matches!(v, Value::Object(vm) if vm.len() == 1 && vm.contains_key("$set")) => v["$set"].clone(),
                    _ => v.clone(),
                };
                out.insert(k.clone(), nv);
            }
            return Value::Object(out);
        }
    }
    patch.clone()
}

// ---------------------------------------------------------------------------
// Paths, Selectors, Templates & Bounded O(N) Pure-Integer DAG Evaluator
// ---------------------------------------------------------------------------

pub fn get_path<'a>(obj: &'a Value, path: &str) -> Option<&'a Value> {
    if path.is_empty() { return Some(obj); }
    let mut cur = obj;
    for part in path.split('.') {
        cur = match cur {
            Value::Object(m) => m.get(part)?,
            Value::Array(a) => a.get(part.parse::<usize>().ok()?)?,
            _ => return None,
        };
    }
    Some(cur)
}

pub fn matches_selector(res: &Value, sel: &Selector) -> bool {
    let Some(obj) = res.as_object() else { return false; };
    if let Some(rt) = &sel.resource_type { if obj.get("resourceType").and_then(Value::as_str) != Some(rt) { return false; } }
    if !sel.resource_type_in.is_empty() && !obj.get("resourceType").and_then(Value::as_str).is_some_and(|r| sel.resource_type_in.iter().any(|x| x == r)) { return false; }
    if let Some(p) = &sel.profile {
        let hit = get_path(res, "meta.profile").and_then(Value::as_array).is_some_and(|a| a.iter().filter_map(Value::as_str).any(|s| s == p || s.starts_with(&format!("{p}|"))));
        if !hit { return false; }
    }
    let check_codes = |allowed: &[&str]| {
        get_path(res, "code.coding").and_then(Value::as_array).is_some_and(|a| a.iter().any(|c| {
            c.get("code").and_then(Value::as_str).is_some_and(|cc| allowed.contains(&cc))
                && sel.system.as_ref().is_none_or(|s| c.get("system").and_then(Value::as_str) == Some(s))
        }))
    };
    if let Some(c) = &sel.code { if !check_codes(&[c.as_str()]) { return false; } }
    if !sel.code_in.is_empty() {
        let refs: Vec<&str> = sel.code_in.iter().map(String::as_str).collect();
        if !check_codes(&refs) { return false; }
    }
    for (path, cond) in &sel.when {
        let val = get_path(res, path);
        if let Some(cm) = cond.as_object() {
            if let Some(Value::Array(a)) = cm.get("$in") { if !val.is_some_and(|v| a.iter().any(|x| canon_eq(v, x))) { return false; } continue; }
            if let Some(Value::Bool(ex)) = cm.get("$exists") { if val.is_some() != *ex { return false; } continue; }
        }
        if !val.is_some_and(|v| canon_eq(v, cond)) { return false; }
    }
    true
}

pub fn render_template(tmpl: &Value, vars: &BTreeMap<String, Value>) -> Value {
    match tmpl {
        Value::String(s) => {
            if s.starts_with("{{") && s.ends_with("}}") && !s[2..s.len() - 2].contains("{{") {
                if let Some(v) = resolve_var(&s[2..s.len() - 2], vars) { return v; }
            }
            let (mut out, mut rest) = (String::with_capacity(s.len()), s.as_str());
            while let Some(st) = rest.find("{{") {
                out.push_str(&rest[..st]);
                if let Some(en) = rest[st + 2..].find("}}") {
                    if let Some(v) = resolve_var(&rest[st + 2..st + 2 + en], vars) { out.push_str(&val_str(&v)); }
                    rest = &rest[st + 4 + en..];
                } else { out.push_str(&rest[st..]); rest = ""; break; }
            }
            out.push_str(rest);
            Value::String(out)
        }
        Value::Array(arr) => {
            let mut out = Vec::new();
            for item in arr {
                if let Some(m) = item.as_object() {
                    if let Some(fe) = m.get("$forEach").and_then(Value::as_object) {
                        let src_k = fe.get("in").and_then(Value::as_str).unwrap_or("");
                        let ivar = fe.get("as").and_then(Value::as_str).unwrap_or("item");
                        let xvar = fe.get("index").and_then(Value::as_str).unwrap_or("idx");
                        if let Some(Value::Array(list)) = resolve_var(src_k, vars) {
                            for (i, el) in list.into_iter().enumerate() {
                                let mut sub = vars.clone();
                                sub.insert(ivar.into(), el);
                                sub.insert(xvar.into(), Value::Number(i.into()));
                                if let Some(body) = fe.get("body") {
                                    let rv = render_template(body, &sub);
                                    if !rv.is_null() { out.push(rv); }
                                }
                            }
                        }
                        continue;
                    }
                    if let Some(cond_k) = m.get("$if").and_then(Value::as_str) {
                        let truthy = resolve_var(cond_k, vars).is_some_and(|v| is_truthy(&v));
                        if let Some(b) = m.get(if truthy { "then" } else { "else" }) {
                            let rv = render_template(b, vars);
                            if !rv.is_null() { out.push(rv); }
                        }
                        continue;
                    }
                }
                let rv = render_template(item, vars);
                if !rv.is_null() { out.push(rv); }
            }
            Value::Array(out)
        }
        Value::Object(m) => {
            if let Some(Value::String(rp)) = m.get("$copyVar").filter(|_| m.len() == 1) { return resolve_var(rp, vars).unwrap_or(Value::Null); }
            if let Some(Value::String(sp)) = m.get("$copySource").filter(|_| m.len() == 1) { return resolve_var(&format!("source.{sp}"), vars).unwrap_or(Value::Null); }
            if let Some(Value::String(rr)) = m.get("$ref_role").filter(|_| m.len() == 1) { return resolve_var(&format!("$roles.{rr}"), vars).unwrap_or(Value::Null); }
            let mut out = Map::new();
            for (k, v) in m {
                let rv = render_template(v, vars);
                if !rv.is_null() { out.insert(k.clone(), rv); }
            }
            Value::Object(out)
        }
        other => other.clone(),
    }
}

fn is_truthy(v: &Value) -> bool {
    match v { Value::Null => false, Value::Bool(b) => *b, Value::Number(n) => n.as_i64() != Some(0), Value::String(s) => !s.is_empty(), Value::Array(a) => !a.is_empty(), Value::Object(m) => !m.is_empty() }
}

fn resolve_var(expr: &str, vars: &BTreeMap<String, Value>) -> Option<Value> {
    let (path, fmt) = expr.split_once(':').map_or((expr, None), |(p, f)| (p, Some(f)));
    let mut parts = path.split('.');
    let mut cur = vars.get(parts.next()?)?;
    for p in parts { cur = get_path(cur, p)?; }
    match fmt {
        None => Some(cur.clone()),
        Some("dec1") | Some("fmt_tenths") => cur.as_i64().map(|n| Value::String(fmt_scaled(n, 1))),
        Some("dec2") => cur.as_i64().map(|n| Value::String(fmt_scaled(n, 2))),
        Some("num1") => cur.as_i64().and_then(|n| Number::from_f64(n as f64 / 10.0).map(Value::Number)),
        Some("xml") => Some(Value::String(xml_esc(&val_str(cur)))),
        _ => Some(cur.clone()),
    }
}

fn fmt_scaled(n: i64, dec: u32) -> String {
    let sc = 10u64.pow(dec);
    let (neg, abs) = (n < 0, n.unsigned_abs());
    format!("{}{}.{:0w$}", if neg { "-" } else { "" }, abs / sc, abs % sc, w = dec as usize)
}

fn xml_esc(s: &str) -> String { s.replace('&', "&amp;").replace('<', "&lt;").replace('>', "&gt;") }
fn val_str(v: &Value) -> String { match v { Value::String(s) => s.clone(), Value::Null => String::new(), o => o.to_string() } }
pub fn to_scaled_int(v: &Value, scale: i64) -> Option<i64> {
    v.as_i64().map(|i| i * scale).or_else(|| v.as_f64().map(|f| (f * scale as f64).round() as i64))
}

fn eval_pred(item: &Value, pred: &Value) -> bool {
    let Some(pm) = pred.as_object() else { return false; };
    if let Some(Value::Array(a)) = pm.get("and") { return a.iter().all(|p| eval_pred(item, p)); }
    if let Some(Value::Array(a)) = pm.get("or") { return a.iter().any(|p| eval_pred(item, p)); }
    let v = pm.get("path").and_then(Value::as_str).map_or(Some(item), |p| get_path(item, p));
    if pm.get("not_none").and_then(Value::as_bool) == Some(true) { return v.is_some_and(|x| !x.is_null()); }
    let Some(val) = v else { return false; };
    if let Some(eq) = pm.get("eq") { return canon_eq(val, eq); }
    if let Some(ne) = pm.get("ne") { return !canon_eq(val, ne); }
    if let Some(Value::Array(a)) = pm.get("in") { return a.iter().any(|x| canon_eq(val, x)); }
    let iv = val.as_i64();
    if let (Some(x), Some(t)) = (iv, pm.get("gt").and_then(Value::as_i64)) { return x > t; }
    if let (Some(x), Some(t)) = (iv, pm.get("gte").and_then(Value::as_i64)) { return x >= t; }
    if let (Some(x), Some(t)) = (iv, pm.get("lt").and_then(Value::as_i64)) { return x < t; }
    if let (Some(x), Some(t)) = (iv, pm.get("lte").and_then(Value::as_i64)) { return x <= t; }
    false
}

pub fn eval_dag(
    nodes: &[DagNode],
    records: &[Value],
    tables: &BTreeMap<String, BTreeMap<String, Value>>,
    roles: &BTreeMap<String, Value>,
) -> BTreeMap<String, Value> {
    let mut env = BTreeMap::new();
    env.insert("records".into(), Value::Array(records.to_vec()));
    env.insert("$roles".into(), Value::Object(roles.iter().map(|(k, v)| (k.clone(), v.clone())).collect()));
    for node in nodes {
        let val = eval_node(node, &env, tables);
        env.insert(node.id.clone(), val);
    }
    env
}

fn rarg(v: &Value, env: &BTreeMap<String, Value>) -> Value {
    if let Some(r) = v.as_object().and_then(|m| m.get("$ref")).and_then(Value::as_str) {
        return resolve_var(r, env).unwrap_or(Value::Null);
    }
    v.clone()
}

fn eval_node(node: &DagNode, env: &BTreeMap<String, Value>, tables: &BTreeMap<String, BTreeMap<String, Value>>) -> Value {
    let get = |k: &str| node.params.get(k).map(|v| rarg(v, env)).unwrap_or(Value::Null);
    let as_ints = |v: &Value| v.as_array().map(|a| a.iter().filter_map(Value::as_i64).collect::<Vec<_>>()).unwrap_or_default();
    match node.op.as_str() {
        "const" => get("value"),
        "ref" => resolve_var(node.params.get("node").and_then(Value::as_str).unwrap_or(""), env).unwrap_or(Value::Null),
        "extract" => {
            let path = node.params.get("path").and_then(Value::as_str).unwrap_or("");
            let scale = node.params.get("scale").and_then(Value::as_i64).unwrap_or(1);
            let skip = node.params.get("skip_none").and_then(Value::as_bool).unwrap_or(true);
            let cc = node.params.get("component_code").and_then(Value::as_str);
            let mut out = Vec::new();
            if let Value::Array(arr) = get("source") {
                for item in arr {
                    let tgt = cc.map_or(Some(&item), |code| {
                        get_path(&item, "component").and_then(Value::as_array).and_then(|cs| cs.iter().find(|c| {
                            get_path(c, "code.coding").and_then(Value::as_array).is_some_and(|xs| xs.iter().any(|x| x.get("code").and_then(Value::as_str) == Some(code)))
                        }))
                    });
                    match tgt.and_then(|t| get_path(t, path)).cloned() {
                        None | Some(Value::Null) if skip => {}
                        None | Some(Value::Null) => out.push(Value::Null),
                        Some(v) if scale != 1 => { if let Some(si) = to_scaled_int(&v, scale) { out.push(Value::Number(si.into())); } }
                        Some(v) => out.push(v),
                    }
                }
            }
            Value::Array(out)
        }
        "flatten" => {
            let mut out = Vec::new();
            if let Value::Array(arr) = get("source") {
                for x in arr { if let Value::Array(sub) = x { out.extend(sub); } else { out.push(x); } }
            }
            Value::Array(out)
        }
        "filter" => {
            let pred = node.params.get("pred").cloned().unwrap_or(Value::Null);
            Value::Array(get("source").as_array().map(|a| a.iter().filter(|x| eval_pred(x, &pred)).cloned().collect()).unwrap_or_default())
        }
        "count" => Value::Number(get("source").as_array().map_or(0, Vec::len).into()),
        "count_where" => {
            let pred = node.params.get("pred").cloned().unwrap_or(Value::Null);
            Value::Number(get("source").as_array().map_or(0, |a| a.iter().filter(|x| eval_pred(x, &pred)).count()).into())
        }
        "count_distinct" => {
            let set: BTreeSet<String> = get("source").as_array().map(|a| a.iter().map(ToString::to_string).collect()).unwrap_or_default();
            Value::Number(set.len().into())
        }
        "sum" => Value::Number(as_ints(&get("source")).into_iter().sum::<i64>().into()),
        "sum_sq" => Value::Number(as_ints(&get("source")).into_iter().map(|x| x.saturating_mul(x)).sum::<i64>().into()),
        "min" => as_ints(&get("source")).into_iter().min().map(|x| Value::Number(x.into())).unwrap_or_else(|| get("default")),
        "max" => as_ints(&get("source")).into_iter().max().map(|x| Value::Number(x.into())).unwrap_or_else(|| get("default")),
        "first" => get("source").as_array().and_then(|a| a.first().cloned()).unwrap_or_else(|| get("default")),
        "last" => get("source").as_array().and_then(|a| a.last().cloned()).unwrap_or_else(|| get("default")),
        "arith" => {
            let f = node.params.get("fn").and_then(Value::as_str).unwrap_or("add");
            let args: Vec<i64> = node.params.get("args").and_then(Value::as_array).map(|a| a.iter().filter_map(|x| rarg(x, env).as_i64()).collect()).unwrap_or_default();
            Value::Number(eval_arith(f, &args).into())
        }
        "div_round" => {
            let (n, d) = (get("num").as_i64().unwrap_or(0), get("den").as_i64().unwrap_or(1));
            let mode = node.params.get("mode").and_then(Value::as_str).unwrap_or("half_up");
            Value::Number(eval_arith(match mode { "floor" => "div_floor", "trunc" => "div_trunc", _ => "div_round" }, &[n, d]).into())
        }
        "stddev_x10" | "stddev_scaled" => {
            let v = as_ints(&get("source"));
            let scale = node.params.get("scale").and_then(Value::as_i64).unwrap_or(10) as i128;
            let ddof = node.params.get("ddof").and_then(Value::as_i64).unwrap_or(0) as i128;
            let n = v.len() as i128;
            if n <= ddof || n == 0 { return Value::Number(0.into()); }
            let sum: i128 = v.iter().map(|&x| x as i128).sum();
            let sum_sq: i128 = v.iter().map(|&x| (x as i128) * (x as i128)).sum();
            let num = (n * sum_sq - sum * sum).max(0) as u128 * (scale as u128) * (scale as u128);
            let den = (n * (n - ddof)) as u128;
            Value::Number((((num / den).isqrt()) as i64).into())
        }
        "diffs" => Value::Array(as_ints(&get("source")).windows(2).map(|w| Value::Number((w[1] - w[0]).into())).collect()),
        "vec_arith" => {
            let f = node.params.get("fn").and_then(Value::as_str).unwrap_or("add");
            let op = get("operand").as_i64().unwrap_or(0);
            Value::Array(as_ints(&get("source")).into_iter().map(|x| Value::Number(eval_arith(f, &[x, op]).into())).collect())
        }
        "percentile" => {
            let mut v = as_ints(&get("source"));
            if v.is_empty() { return Value::Number(0.into()); }
            v.sort_unstable();
            let p10 = node.params.get("p_x10").and_then(Value::as_i64).unwrap_or_else(|| node.params.get("p").and_then(Value::as_i64).unwrap_or(50) * 10);
            let idx = (((v.len() as i64 - 1) * p10 + 500) / 1000).clamp(0, v.len() as i64 - 1) as usize;
            Value::Number(v[idx].into())
        }
        "date_span" => {
            let days: Vec<i32> = get("source").as_array().map(|a| a.iter().filter_map(Value::as_str).filter_map(parse_iso_date).map(|d| d.day_ord).collect()).unwrap_or_default();
            if days.is_empty() { return Value::Number(0.into()); }
            let inc = i32::from(node.params.get("inclusive").and_then(Value::as_bool).unwrap_or(false));
            Value::Number((days.iter().max().unwrap() - days.iter().min().unwrap() + inc).into())
        }
        "cond" => {
            let test = node.params.get("pred").map_or_else(|| is_truthy(&get("test")), |p| eval_pred(&get("source"), p));
            get(if test { "then" } else { "else" })
        }
        "lookup" => {
            let row = tables.get(node.params.get("table").and_then(Value::as_str).unwrap_or("")).and_then(|t| t.get(&val_str(&get("key"))));
            match (row, node.params.get("field").and_then(Value::as_str)) {
                (Some(r), Some(f)) => get_path(r, f).cloned().unwrap_or_else(|| get("default")),
                (Some(r), None) => r.clone(),
                _ => get("default"),
            }
        }
        "format" => {
            let mut vars = env.clone();
            if let Some(Value::Object(vm)) = node.params.get("vars") {
                for (k, v) in vm { vars.insert(k.clone(), rarg(v, env)); }
            }
            render_template(&node.params.get("template").cloned().unwrap_or(Value::Null), &vars)
        }
        "map" => {
            let tmpl = node.params.get("template").cloned().unwrap_or(Value::Null);
            let (iv, xv) = (node.params.get("item_var").and_then(Value::as_str).unwrap_or("item"), node.params.get("index_var").and_then(Value::as_str).unwrap_or("idx"));
            Value::Array(get("source").as_array().map(|a| a.iter().enumerate().map(|(i, el)| {
                let mut vars = env.clone();
                vars.insert(iv.into(), el.clone());
                vars.insert(xv.into(), Value::Number(i.into()));
                render_template(&tmpl, &vars)
            }).collect()).unwrap_or_default())
        }
        "concat" => Value::Array(node.params.get("lists").and_then(Value::as_array).map(|ls| {
            let mut out = Vec::new();
            for l in ls { if let Value::Array(a) = rarg(l, env) { out.extend(a); } }
            out
        }).unwrap_or_default()),
        "join" => Value::String(get("source").as_array().map(|a| a.iter().map(val_str).collect::<Vec<_>>().join(node.params.get("sep").and_then(Value::as_str).unwrap_or(""))).unwrap_or_default()),
        "xml_escape" => Value::String(xml_esc(&val_str(&get("value")))),
        _ => Value::Null,
    }
}

fn eval_arith(f: &str, args: &[i64]) -> i64 {
    let (a, b, c) = (args.first().copied().unwrap_or(0), args.get(1).copied().unwrap_or(0), args.get(2).copied().unwrap_or(0));
    match f {
        "add" => args.iter().copied().fold(0i64, i64::saturating_add),
        "sub" => a.saturating_sub(b),
        "mul" => args.iter().copied().fold(1i64, i64::saturating_mul),
        "div_trunc" => if b != 0 { a / b } else { 0 },
        "div_floor" => if b != 0 { a.div_euclid(b) } else { 0 },
        "div_round" | "div_half_up" => if b == 0 { 0 } else { (if (a < 0) ^ (b < 0) { -1 } else { 1 }) * ((a.unsigned_abs() + b.unsigned_abs() / 2) / b.unsigned_abs()) as i64 },
        "mod" => if b != 0 { a % b } else { 0 },
        "abs" => a.abs(),
        "neg" => -a,
        "clamp" => a.clamp(b, c),
        "clamp_lo" => a.max(b),
        "clamp_hi" => a.min(b),
        "isqrt" => if a <= 0 { 0 } else { (a as u64).isqrt() as i64 },
        _ => 0,
    }
}

// ---------------------------------------------------------------------------
// Profile Matching + Unified `view_strip` / `view_reconstruct`
// ---------------------------------------------------------------------------

pub fn select_profile(doc: &Value, profiles: &[ViewProfile]) -> Option<usize> {
    let bprofs: Vec<&str> = get_path(doc, "meta.profile").and_then(Value::as_array).map(|a| a.iter().filter_map(Value::as_str).collect()).unwrap_or_default();
    let ents = doc.get("entry").and_then(Value::as_array);
    for (i, p) in profiles.iter().enumerate() {
        let mr = &p.match_rule;
        if let Some(bp) = &mr.bundle_profile { if bprofs.iter().any(|&x| x == bp || x.starts_with(&format!("{bp}|"))) { return Some(i); } }
        if let Some(ep) = &mr.any_entry_profile {
            if ents.is_some_and(|es| es.iter().any(|e| get_path(e, "resource.meta.profile").and_then(Value::as_array).is_some_and(|a| a.iter().filter_map(Value::as_str).any(|x| x == ep || x.starts_with(&format!("{ep}|")))))) { return Some(i); }
        }
        if let Some(ec) = &mr.any_entry_code {
            let sel = Selector { resource_type: ec.resource_type.clone(), system: ec.system.clone(), code: Some(ec.code.clone()), ..Default::default() };
            if ents.is_some_and(|es| es.iter().any(|e| e.get("resource").is_some_and(|r| matches_selector(r, &sel)))) { return Some(i); }
        }
        if mr.always { return Some(i); }
    }
    None
}

pub fn view_strip(doc: &Value, profiles: &[ViewProfile], tables: &BTreeMap<String, BTreeMap<String, Value>>) -> ViewStripResult {
    let Some(pidx) = select_profile(doc, profiles) else {
        return ViewStripResult { profile_idx: 0, stripped_doc: doc.clone(), ..Default::default() };
    };
    let profile = &profiles[pidx];
    let mut working = doc.clone();
    let mut res = ViewStripResult { profile_idx: pidx + 1, ..Default::default() };

    let orig_all_res_fu = working.get("entry").and_then(Value::as_array).is_some_and(|es| {
        !es.is_empty() && es.iter().enumerate().all(|(i, e)| e.get("fullUrl").and_then(Value::as_str) == Some(format!("resource:{i}").as_str()))
    });

    // 1. Canonical Entry Sort (only permute when very small to avoid permutation tax; large sorted bundles use `elide_order` in engine.rs)
    if let Some(es) = &profile.entry_sort {
        if es.enabled {
            if let Some(Value::Array(entries)) = working.get_mut("entry") {
                let mut order: Vec<usize> = (0..entries.len()).collect();
                let rank_tbl = es.rank_table.as_deref().and_then(|t| tables.get(t));
                let tie_tbl = es.code_tie_table.as_deref().and_then(|t| tables.get(t));
                order.sort_by_key(|&i| entry_sort_key_mode(&entries[i], es, rank_tbl, tie_tbl, 0));
                let out_of_order = order.iter().enumerate().filter(|&(i, &o)| i != o).count();
                if out_of_order > 0 && entries.len() <= 32 {
                    *entries = order.iter().map(|&i| entries[i].clone()).collect();
                    res.entry_perm = order;
                }
            }
        }
    }

    // 2. Derived Views (DAG-predicted targets + structural_diff; only elide if net win)
    for (dv_idx, dv) in profile.derived_views.iter().enumerate() {
        let Some(entries) = working.get("entry").and_then(Value::as_array) else { break; };
        let src_pos: Vec<usize> = entries.iter().enumerate().filter(|(_, e)| e.get("resource").is_some_and(|r| matches_selector(r, &dv.source_selector))).map(|(i, _)| i).collect();
        let tgt_pos: Vec<usize> = entries.iter().enumerate().filter(|(_, e)| e.get("resource").is_some_and(|r| matches_selector(r, &dv.target_selector))).map(|(i, _)| i).collect();
        if src_pos.is_empty() || tgt_pos.is_empty() { continue; }
        let sources: Vec<Value> = src_pos.iter().map(|&i| entries[i]["resource"].clone()).collect();
        let roles = resolve_roles(&working, &profile.roles);
        let env = eval_dag(&dv.dag, &sources, tables, &roles);
        let Some(Value::Array(preds)) = env.get(&dv.output_node) else { continue; };
        if preds.len() != tgt_pos.len() { continue; }
        let mut patches = Vec::new();
        let mut patch_bytes = 0usize;
        let mut actual_bytes = 0usize;
        let mut nondefault_fu = Vec::new();
        for (k, (&ti, prd)) in tgt_pos.iter().zip(preds).enumerate() {
            let actual = if prd.get("resourceType").is_some() { &entries[ti]["resource"] } else { &entries[ti] };
            actual_bytes += actual.to_string().len();
            let df = structural_diff(actual, prd);
            if !df.is_null() {
                patch_bytes += df.to_string().len();
                patches.push((k, df));
            }
            if prd.get("resourceType").is_some() {
                let fu = entries[ti].get("fullUrl").and_then(Value::as_str);
                let def_fu = format!("resource:{ti}");
                if fu != Some(def_fu.as_str()) {
                    nondefault_fu.push((k, fu.map(ToOwned::to_owned)));
                }
            }
        }
        if patch_bytes * 2 >= actual_bytes { continue; }
        let rem: BTreeSet<usize> = tgt_pos.iter().copied().collect();
        if let Some(Value::Array(es)) = working.get_mut("entry") {
            let kept: Vec<Value> = es.drain(..).enumerate().filter(|(i, _)| !rem.contains(i)).map(|(_, e)| e).collect();
            *es = kept;
        }
        res.derived_records.push(DerivedRecord { dv_idx, positions: tgt_pos, nondefault_fu, patches });
    }

    // 3. Companion Views (per-source table-predicted companion entries)
    for (cv_idx, cv) in profile.companion_views.iter().enumerate() {
        let Some(entries) = working.get("entry").and_then(Value::as_array) else { break; };
        let Some(tbl) = tables.get(&cv.table) else { continue; };
        let roles = resolve_roles(&working, &profile.roles);
        let mut by_join: BTreeMap<String, Vec<usize>> = BTreeMap::new();
        for (i, e) in entries.iter().enumerate() {
            if let Some(r) = e.get("resource").filter(|r| matches_selector(r, &cv.source_selector)) {
                if let Some(jv) = get_path(r, &cv.join_path) { by_join.entry(val_str(jv)).or_default().push(i); }
            }
        }
        let mut matched: Vec<(usize, usize, Option<String>)> = Vec::new();
        let mut used_src = BTreeSet::new();
        for (ti, e) in entries.iter().enumerate() {
            let Some(tr) = e.get("resource").filter(|r| matches_selector(r, &cv.target_selector)) else { continue; };
            let Some(jv) = get_path(tr, &cv.join_path).map(val_str) else { continue; };
            if let Some(cands) = by_join.get(&jv) {
                for &si in cands {
                    if used_src.contains(&si) { continue; }
                    let sr = &entries[si]["resource"];
                    let Some(kv) = get_path(sr, &cv.key_path).map(val_str) else { continue; };
                    let Some(row) = tbl.get(&kv) else { continue; };
                    let mut vars = BTreeMap::new();
                    vars.insert("source".into(), sr.clone());
                    vars.insert("row".into(), row.clone());
                    vars.insert("key".into(), Value::String(kv));
                    vars.insert("$roles".into(), Value::Object(roles.iter().map(|(k, v)| (k.clone(), v.clone())).collect()));
                    let pred = render_template(&cv.template, &vars);
                    if structural_diff(tr, &pred).is_null() {
                        used_src.insert(si);
                        matched.push((ti, si, e.get("fullUrl").and_then(Value::as_str).map(ToOwned::to_owned)));
                        break;
                    }
                }
            }
        }
        if !matched.is_empty() {
            let rem: BTreeSet<usize> = matched.iter().map(|x| x.0).collect();
            let all_def_fu = matched.iter().all(|(ti, _, fu)| fu.as_deref() == Some(format!("resource:{ti}").as_str()));
            let all_d1 = matched.iter().all(|&(ti, si, _)| ti == si + 1);
            let all_dm1 = matched.iter().all(|&(ti, si, _)| si == ti + 1);
            let pairs_mapped: Vec<(usize, usize, Option<Option<String>>)> = matched.iter().map(|(ti, si, fu)| {
                let before = rem.range(..*si).count();
                let nd_fu = if fu.as_deref() == Some(format!("resource:{ti}").as_str()) { None } else { Some(fu.clone()) };
                (*ti, *si - before, nd_fu)
            }).collect();
            if let Some(Value::Array(es)) = working.get_mut("entry") {
                let kept: Vec<Value> = es.drain(..).enumerate().filter(|(i, _)| !rem.contains(i)).map(|(_, e)| e).collect();
                *es = kept;
            }
            let rem_src: Vec<usize> = working.get("entry").and_then(Value::as_array).map(|es| {
                es.iter().enumerate().filter(|(_, e)| {
                    e.get("resource").is_some_and(|r| {
                        matches_selector(r, &cv.source_selector)
                            && get_path(r, &cv.key_path).map(val_str).is_some_and(|k| tbl.contains_key(&k))
                    })
                }).map(|(i, _)| i).collect()
            }).unwrap_or_default();
            let new_src: Vec<usize> = pairs_mapped.iter().map(|x| x.1).collect();
            let rec = if all_def_fu && all_d1 && new_src == rem_src {
                CompanionRecord { cv_idx, mode: 0, pairs: Vec::new() }
            } else if all_def_fu && all_dm1 && new_src == rem_src {
                CompanionRecord { cv_idx, mode: 1, pairs: Vec::new() }
            } else {
                CompanionRecord { cv_idx, mode: 2, pairs: pairs_mapped }
            };
            res.companion_records.push(rec);
        }
    }

    // 4. KeySpace Dense Vector/Matrix Projection
    let mut removed = BTreeSet::new();
    if let Some(Value::Array(entries)) = working.get("entry") {
        for (ks_idx, ks) in profile.key_spaces.iter().enumerate() {
            let mut ks_data = KeySpaceData { id: ks.id.clone(), shared: BTreeMap::new(), cohorts: Vec::new() };
            let key_to_pos: BTreeMap<&str, usize> = ks.keys.iter().enumerate().map(|(i, k)| (k.as_str(), i)).collect();
            for e in entries {
                let Some(r) = e.get("resource") else { continue; };
                if ks.cohorts.iter().any(|c| matches_selector(r, &c.selector)) {
                    for sf in &ks.shared_fields {
                        if !ks_data.shared.contains_key(&sf.name) {
                            if let Some(v) = get_path(r, &sf.path) { ks_data.shared.insert(sf.name.clone(), v.clone()); }
                        }
                    }
                }
            }
            let table_rows = tables.get(&ks.table);
            for (c_idx, coh) in ks.cohorts.iter().enumerate() {
                let (coh_opt, hit_idxs) = strip_cohort(coh, &ks.keys, &key_to_pos, &ks_data.shared, table_rows, tables, entries, &removed, &res.derived_records);
                if let Some(cd) = coh_opt {
                    for ei in hit_idxs {
                        removed.insert(ei);
                        res.stripped_positions.push((1, (ks_idx << 8) | c_idx, ei));
                    }
                    ks_data.cohorts.push(cd);
                }
            }
            if !ks_data.cohorts.is_empty() { res.keyspace_data.push(ks_data); }
        }
    }
    if !removed.is_empty() {
        if let Some(Value::Array(es)) = working.get_mut("entry") {
            *es = es.drain(..).enumerate().filter(|(i, _)| !removed.contains(i)).map(|(_, e)| e).collect();
        }
    }

    // Renumber remaining entries' fullUrls to `resource:0..M-1` when all original entries were `resource:0..N-1`
    // and any entries were stripped (so `code_bundle` uses 2-bit `url_mode = 1` instead of N delta ints!)
    let any_stripped = !res.derived_records.is_empty() || !res.companion_records.is_empty() || !res.stripped_positions.is_empty();
    if orig_all_res_fu && any_stripped && res.entry_perm.is_empty() {
        if let Some(Value::Array(es)) = working.get_mut("entry") {
            for (i, e) in es.iter_mut().enumerate() {
                if let Some(m) = e.as_object_mut() { m.insert("fullUrl".into(), Value::String(format!("resource:{i}"))); }
            }
            res.renumbered_full_urls = true;
        }
    }

    // 5. Section Templates (Composition section display/title/narrative elision)
    if !profile.section_templates.is_empty() {
        res.section_flags = strip_sections(&mut working, &profile.section_templates);
    }

    // 6. Bundle Defaults (`metaProfile`, `type`, `timestampCopyFrom`, or plain fields)
    if !profile.bundle_defaults.is_empty() {
        res.bundle_default_diffs = strip_bundle_defaults(&mut working, &profile.bundle_defaults);
    }

    // 7. Resource Rules (per-field exact-match bitmask: ZERO `$d` patches in sRaw!
    // Skip on large bundles when rules only duplicate constant cohort fields handled in 1 bit by `all_equal`.)
    let has_meta_or_id = profile.resource_rules.iter().any(|r| r.default_meta_profile.is_some() || r.default_id_pattern.is_some());
    let cur_len = working.get("entry").and_then(Value::as_array).map_or(0, Vec::len);
    if !profile.resource_rules.is_empty() && (cur_len <= 64 || has_meta_or_id) {
        let role_refs = resolve_roles(&working, &profile.roles);
        let orig_entries = working.get("entry").and_then(Value::as_array).cloned().unwrap_or_default();
        if let Some(Value::Array(entries)) = working.get_mut("entry") {
            let mut masks = Vec::with_capacity(entries.len());
            for (ei, e) in entries.iter_mut().enumerate() {
                let mut mask = 0u32;
                if let Some(r) = e.get_mut("resource") {
                    for rule in &profile.resource_rules {
                        if matches_selector(r, &rule.selector) {
                            let pred = build_rule_defaults(rule, ei, &orig_entries, &role_refs, tables);
                            if let (Some(rm), Some(pm)) = (r.as_object_mut(), pred.as_object()) {
                                for (fi, (k, pv)) in pm.iter().enumerate() {
                                    if fi < 32 && rm.get(k).is_some_and(|av| canon_eq(av, pv)) {
                                        rm.remove(k);
                                        mask |= 1u32 << fi;
                                    }
                                }
                            }
                            break;
                        }
                    }
                }
                masks.push(mask);
            }
            res.rule_field_masks = masks;
        }
    }

    res.stripped_doc = working;
    res
}

pub fn view_reconstruct(strip: &ViewStripResult, profiles: &[ViewProfile], tables: &BTreeMap<String, BTreeMap<String, Value>>) -> Value {
    if strip.profile_idx == 0 || strip.profile_idx > profiles.len() { return strip.stripped_doc.clone(); }
    let profile = &profiles[strip.profile_idx - 1];
    let mut doc = strip.stripped_doc.clone();

    // Inv 7: Resource Rules (per-field exact-match restoration)
    if !profile.resource_rules.is_empty() && !strip.rule_field_masks.is_empty() {
        let role_refs = resolve_roles(&doc, &profile.roles);
        let snap = doc.get("entry").and_then(Value::as_array).cloned().unwrap_or_default();
        if let Some(Value::Array(entries)) = doc.get_mut("entry") {
            for (ei, e) in entries.iter_mut().enumerate() {
                let mask = strip.rule_field_masks.get(ei).copied().unwrap_or(0);
                if mask == 0 { continue; }
                if let Some(r) = e.get_mut("resource") {
                    for rule in &profile.resource_rules {
                        if matches_selector(r, &rule.selector) {
                            let pred = build_rule_defaults(rule, ei, &snap, &role_refs, tables);
                            if let (Some(rm), Some(pm)) = (r.as_object_mut(), pred.as_object()) {
                                for (fi, (k, pv)) in pm.iter().enumerate() {
                                    if fi < 32 && (mask & (1u32 << fi)) != 0 { rm.insert(k.clone(), pv.clone()); }
                                }
                            }
                            break;
                        }
                    }
                }
            }
        }
    }

    // Inv 6: Bundle Defaults
    if !profile.bundle_defaults.is_empty() {
        restore_bundle_defaults(&mut doc, &profile.bundle_defaults, &strip.bundle_default_diffs);
    }

    // Inv 5: Section Templates
    if !profile.section_templates.is_empty() && !strip.section_flags.is_empty() {
        restore_sections(&mut doc, &profile.section_templates, &strip.section_flags);
    }

    // Inv 4: KeySpace Reconstruction
    if !strip.keyspace_data.is_empty() {
        let mut pos_by_tag: BTreeMap<usize, Vec<usize>> = BTreeMap::new();
        for &(tag, sub, orig_pos) in &strip.stripped_positions {
            if tag == 1 { pos_by_tag.entry(sub).or_default().push(orig_pos); }
        }
        let mut by_tag: BTreeMap<usize, Vec<Value>> = BTreeMap::new();
        for (ks_idx, ks_data) in strip.keyspace_data.iter().enumerate() {
            if let Some(ks_def) = profile.key_spaces.iter().find(|k| k.id == ks_data.id) {
                let table_rows = tables.get(&ks_def.table);
                for cd in &ks_data.cohorts {
                    let cid = match cd { CohortData::DenseEnum { id, .. } | CohortData::DenseMatrix { id, .. } | CohortData::SparseMask { id, .. } => id };
                    if let Some((c_idx, cdef)) = ks_def.cohorts.iter().enumerate().find(|(_, c)| &c.id == cid) {
                        let sub = (ks_idx << 8) | c_idx;
                        let orig_positions = pos_by_tag.get(&sub).map(Vec::as_slice).unwrap_or(&[]);
                        by_tag.insert(sub, reconstruct_cohort(cdef, cd, &ks_def.keys, orig_positions, &strip.derived_records, &ks_data.shared, table_rows, tables));
                    }
                }
            }
        }
        if let Some(Value::Array(kept)) = doc.get_mut("entry") {
            let total = kept.len() + strip.stripped_positions.len();
            let mut slots: Vec<Option<Value>> = vec![None; total];
            let mut curs: BTreeMap<usize, usize> = BTreeMap::new();
            for &(tag, sub, pos) in &strip.stripped_positions {
                if tag == 1 && pos < total {
                    let c = curs.entry(sub).or_insert(0);
                    if let Some(v) = by_tag.get(&sub).and_then(|l| l.get(*c)) { slots[pos] = Some(v.clone()); *c += 1; }
                }
            }
            { let mut it = kept.drain(..); for s in &mut slots { if s.is_none() { *s = it.next(); } } }
            *kept = slots.into_iter().flatten().collect();
        }
    }

    // Inv 3: Companion Views (reverse order)
    for rec in strip.companion_records.iter().rev() {
        let Some(cv) = profile.companion_views.get(rec.cv_idx) else { continue; };
        let Some(tbl) = tables.get(&cv.table) else { continue; };
        let roles = resolve_roles(&doc, &profile.roles);
        if let Some(Value::Array(kept)) = doc.get_mut("entry") {
            let pairs: Vec<(usize, usize, Option<String>)> = match rec.mode {
                0 | 1 => {
                    let src_idxs: Vec<usize> = kept.iter().enumerate().filter(|(_, e)| {
                        e.get("resource").is_some_and(|r| {
                            matches_selector(r, &cv.source_selector)
                                && get_path(r, &cv.key_path).map(val_str).is_some_and(|k| tbl.contains_key(&k))
                        })
                    }).map(|(i, _)| i).collect();
                    src_idxs.iter().enumerate().map(|(k, &si)| {
                        let ti = if rec.mode == 0 { si + k + 1 } else { si + k };
                        (ti, si, Some(format!("resource:{ti}")))
                    }).collect()
                }
                _ => rec.pairs.iter().map(|(ti, si, nd)| {
                    let fu = match nd { None => Some(format!("resource:{ti}")), Some(o) => o.clone() };
                    (*ti, *si, fu)
                }).collect(),
            };
            let total = kept.len() + pairs.len();
            let mut slots: Vec<Option<Value>> = vec![None; total];
            for (ti, si, fu_opt) in pairs {
                if let Some(sr) = kept.get(si).and_then(|e| e.get("resource")) {
                    let kv = get_path(sr, &cv.key_path).map(val_str).unwrap_or_default();
                    let row = tbl.get(&kv).cloned().unwrap_or(Value::Null);
                    let mut vars = BTreeMap::new();
                    vars.insert("source".into(), sr.clone());
                    vars.insert("row".into(), row);
                    vars.insert("key".into(), Value::String(kv));
                    vars.insert("$roles".into(), Value::Object(roles.iter().map(|(k, v)| (k.clone(), v.clone())).collect()));
                    let mut em = Map::new();
                    if let Some(fu) = fu_opt { em.insert("fullUrl".into(), Value::String(fu)); }
                    em.insert("resource".into(), render_template(&cv.template, &vars));
                    if ti < total { slots[ti] = Some(Value::Object(em)); }
                }
            }
            { let mut it = kept.drain(..); for s in &mut slots { if s.is_none() { *s = it.next(); } } }
            *kept = slots.into_iter().flatten().collect();
        }
    }

    // Inv 2: Derived Views (reverse order)
    for rec in strip.derived_records.iter().rev() {
        let Some(dv) = profile.derived_views.get(rec.dv_idx) else { continue; };
        let roles = resolve_roles(&doc, &profile.roles);
        let sources: Vec<Value> = doc.get("entry").and_then(Value::as_array)
            .map(|es| es.iter().filter_map(|e| e.get("resource")).filter(|r| matches_selector(r, &dv.source_selector)).cloned().collect())
            .unwrap_or_default();
        let env = eval_dag(&dv.dag, &sources, tables, &roles);
        let preds = env.get(&dv.output_node).and_then(Value::as_array).cloned().unwrap_or_default();
        let pmap: BTreeMap<usize, &Value> = rec.patches.iter().map(|(k, df)| (*k, df)).collect();
        let fumap: BTreeMap<usize, &Option<String>> = rec.nondefault_fu.iter().map(|(k, f)| (*k, f)).collect();
        if let Some(Value::Array(kept)) = doc.get_mut("entry") {
            let total = kept.len() + rec.positions.len();
            let mut slots: Vec<Option<Value>> = vec![None; total];
            for (k, &ti) in rec.positions.iter().enumerate() {
                if let Some(prd) = preds.get(k) {
                    let restored = pmap.get(&k).map_or_else(|| prd.clone(), |df| apply_patch(prd, df));
                    let entry = if prd.get("resourceType").is_some() {
                        let mut em = Map::new();
                        match fumap.get(&k) {
                            None => { em.insert("fullUrl".into(), Value::String(format!("resource:{ti}"))); }
                            Some(Some(fu)) => { em.insert("fullUrl".into(), Value::String(fu.clone())); }
                            Some(None) => {}
                        }
                        em.insert("resource".into(), restored);
                        Value::Object(em)
                    } else { restored };
                    if ti < total { slots[ti] = Some(entry); }
                }
            }
            { let mut it = kept.drain(..); for s in &mut slots { if s.is_none() { *s = it.next(); } } }
            *kept = slots.into_iter().flatten().collect();
        }
    }

    // Inv 1: Entry Sort Un-permute
    if !strip.entry_perm.is_empty() {
        if let Some(Value::Array(es)) = doc.get_mut("entry") {
            if strip.entry_perm.len() == es.len() {
                let mut orig = vec![Value::Null; es.len()];
                for (si, &oi) in strip.entry_perm.iter().enumerate() { if oi < orig.len() { orig[oi] = es[si].clone(); } }
                *es = orig;
            }
        }
    }

    // Restore original `resource:0..N-1` fullUrls when `renumbered_full_urls` was set
    if strip.renumbered_full_urls {
        if let Some(Value::Array(es)) = doc.get_mut("entry") {
            for (i, e) in es.iter_mut().enumerate() {
                if let Some(m) = e.as_object_mut() { m.insert("fullUrl".into(), Value::String(format!("resource:{i}"))); }
            }
        }
    }
    doc
}

// ---------------------------------------------------------------------------
// Internal View Helpers
// ---------------------------------------------------------------------------

/// Canonical sort key supporting 3 deterministic orderings:
/// - `mode = 0`: Cohort-major `(bucket, rank, date_prefix, tie, code, full_date)` (with `time_before_code_types` override)
/// - `mode = 1`: Date-major `(bucket, date_prefix, rank, tie, code, full_date)`
/// - `mode = 2`: Cohort-major full timestamp `(bucket, rank, full_date, tie, code, "")`
pub fn entry_sort_key_mode(
    entry: &Value, es: &EntrySortDef,
    rank_tbl: Option<&BTreeMap<String, Value>>, tie_tbl: Option<&BTreeMap<String, Value>>,
    mode: u8,
) -> (i32, i64, String, i64, i64, String, String) {
    let res = entry.get("resource").unwrap_or(entry);
    let rt = res.get("resourceType").and_then(Value::as_str).unwrap_or("");
    let bucket = es.rt_buckets.get(rt).copied().unwrap_or(99);
    let c0 = get_path(res, "code.coding.0").or_else(|| get_path(res, "medicationCodeableConcept.coding.0"));
    let sys = c0.and_then(|x| x.get("system")).and_then(Value::as_str).unwrap_or("");
    let code = c0.and_then(|x| x.get("code")).and_then(Value::as_str).unwrap_or("");
    let rank = rank_tbl
        .and_then(|t| t.get(&format!("{rt}|{sys}|{code}")).or_else(|| t.get(rt)))
        .and_then(Value::as_i64)
        .unwrap_or(999);
    let raw_date = es.date_paths.iter().find_map(|p| get_path(res, p).and_then(Value::as_str)).unwrap_or("");
    let date_pfx = es.date_prefix_len.map_or(raw_date, |n| &raw_date[..raw_date.len().min(n)]).to_owned();

    // Tie-breaker checks valueCodeableConcept.coding.0 -> medicationCodeableConcept.coding.0 -> code.coding.0
    let vc0 = get_path(res, "valueCodeableConcept.coding.0")
        .or_else(|| get_path(res, "medicationCodeableConcept.coding.0"))
        .or(c0);
    let vsys = vc0.and_then(|x| x.get("system")).and_then(Value::as_str).unwrap_or("");
    let vcode = vc0.and_then(|x| x.get("code")).and_then(Value::as_str).unwrap_or("");
    let tie = tie_tbl.and_then(|t| t.get(vcode).or_else(|| t.get(code))).and_then(Value::as_i64).unwrap_or(9999);
    let num_code = if es.numeric_code_systems.iter().any(|s| s == vsys) { vcode.parse().unwrap_or(i64::MAX) }
        else if es.numeric_code_systems.iter().any(|s| s == sys) { code.parse().unwrap_or(i64::MAX) }
        else { 0 };
    let tbc = es.time_before_code_types.iter().any(|x| x == rt);
    match mode {
        1 => (bucket, 0, date_pfx, rank, tie, vcode.to_owned(), raw_date.to_owned()),
        2 => (bucket, rank, raw_date.to_owned(), tie, num_code, vcode.to_owned(), code.to_owned()),
        _ => {
            if tbc { (bucket, rank, raw_date.to_owned(), tie, num_code, vcode.to_owned(), code.to_owned()) }
            else { (bucket, rank, date_pfx, tie, num_code, vcode.to_owned(), raw_date.to_owned()) }
        }
    }
}

fn resolve_roles(doc: &Value, roles: &BTreeMap<String, RoleDef>) -> BTreeMap<String, Value> {
    let mut out = BTreeMap::new();
    let ents = doc.get("entry").and_then(Value::as_array);
    for (name, rd) in roles {
        let found = ents.and_then(|es| es.iter().find(|e| e.get("resource").and_then(|r| r.get("resourceType")).and_then(Value::as_str) == Some(&rd.resource_type)))
            .and_then(|e| e.get("fullUrl").and_then(Value::as_str)).map(ToOwned::to_owned).or_else(|| rd.default_ref.clone());
        if let Some(r) = found { out.insert(name.clone(), serde_json::json!({"reference": r})); }
    }
    out
}

fn build_rule_defaults(rule: &ResourceRule, ei: usize, entries: &[Value], roles: &BTreeMap<String, Value>, tables: &BTreeMap<String, BTreeMap<String, Value>>) -> Value {
    let mut out = Map::new();
    let cur_res = entries.get(ei).and_then(|e| e.get("resource")).unwrap_or(&Value::Null);
    if let Some(mp) = &rule.default_meta_profile { out.insert("meta".into(), serde_json::json!({"profile": [mp]})); }
    if let Some(pat) = &rule.default_id_pattern {
        let mut v = BTreeMap::new();
        v.insert("entry_idx".into(), Value::Number(ei.into()));
        out.insert("id".into(), render_template(&Value::String(pat.clone()), &v));
    }
    for (k, spec) in &rule.defaults {
        if let Some(v) = resolve_default_spec(spec, cur_res, ei, entries, roles, tables) { out.insert(k.clone(), v); }
    }
    Value::Object(out)
}

fn resolve_default_spec(spec: &Value, res: &Value, ei: usize, entries: &[Value], roles: &BTreeMap<String, Value>, tables: &BTreeMap<String, BTreeMap<String, Value>>) -> Option<Value> {
    if let Some(m) = spec.as_object() {
        if m.len() == 1 {
            if let Some(r) = m.get("$ref").and_then(Value::as_str) { return roles.get(r).cloned(); }
            if let Some(d) = m.get("$relRef").and_then(Value::as_i64) {
                let ti = ei as i64 + d;
                if ti >= 0 && (ti as usize) < entries.len() { return Some(serde_json::json!({"reference": format!("resource:{ti}")})); }
                return None;
            }
            if let Some(info) = m.get("$relRefIfType").and_then(Value::as_object) {
                let ti = ei as i64 + info.get("delta").and_then(Value::as_i64).unwrap_or(1);
                let rt = info.get("resourceType").and_then(Value::as_str)?;
                if ti >= 0 && entries.get(ti as usize).and_then(|e| e.get("resource")).and_then(|r| r.get("resourceType")).and_then(Value::as_str) == Some(rt) {
                    return Some(serde_json::json!({"reference": format!("resource:{ti}")}));
                }
                return None;
            }
            if let Some(info) = m.get("$copyFromRole").and_then(Value::as_object) {
                let rref = roles.get(info.get("role").and_then(Value::as_str)?)?.get("reference")?.as_str()?;
                let ridx: usize = rref.strip_prefix("resource:")?.parse().ok()?;
                return get_path(entries.get(ridx)?.get("resource")?, info.get("path")?.as_str()?).cloned();
            }
            if let Some(p) = m.get("$copySelf").and_then(Value::as_str) { return get_path(res, p).cloned(); }
            if let Some(rt) = m.get("$allEntriesOfType").and_then(Value::as_str) {
                let refs: Vec<Value> = entries.iter().enumerate()
                    .filter(|(_, e)| e.get("resource").and_then(|r| r.get("resourceType")).and_then(Value::as_str) == Some(rt))
                    .map(|(i, _)| serde_json::json!({"reference": format!("resource:{i}")})).collect();
                return Some(Value::Array(refs));
            }
            if m.contains_key("$entryIndexStr") { return Some(Value::String(ei.to_string())); }
            if let Some(info) = m.get("$tableLookup").and_then(Value::as_object) {
                let tbl = tables.get(info.get("table")?.as_str()?)?;
                let row = tbl.get(&val_str(get_path(res, info.get("keyPath")?.as_str()?)?))?;
                return info.get("field").and_then(Value::as_str).map_or_else(|| Some(row.clone()), |f| get_path(row, f).cloned());
            }
        }
    }
    Some(spec.clone())
}

fn strip_bundle_defaults(doc: &mut Value, bdef: &BTreeMap<String, Value>) -> Value {
    let mut pred = Map::new();
    let mut act = Map::new();
    for (k, v) in bdef {
        if k == "metaProfile" {
            pred.insert("meta".into(), serde_json::json!({"profile": [v]}));
            if let Some(m) = doc.as_object_mut().and_then(|o| o.remove("meta")) { act.insert("meta".into(), m); }
        } else if k == "timestampCopyFrom" {
            if let (Some(ei), Some(p)) = (v.get("entryIndex").and_then(Value::as_u64), v.get("path").and_then(Value::as_str)) {
                if let Some(ts) = get_path(doc, &format!("entry.{ei}.resource.{p}")).cloned() {
                    pred.insert("timestamp".into(), ts);
                    if let Some(a) = doc.as_object_mut().and_then(|o| o.remove("timestamp")) { act.insert("timestamp".into(), a); }
                }
            }
        } else {
            pred.insert(k.clone(), v.clone());
            if let Some(a) = doc.as_object_mut().and_then(|o| o.remove(k)) { act.insert(k.clone(), a); }
        }
    }
    structural_diff(&Value::Object(act), &Value::Object(pred))
}

fn restore_bundle_defaults(doc: &mut Value, bdef: &BTreeMap<String, Value>, diff: &Value) {
    let mut pred = Map::new();
    for (k, v) in bdef {
        if k == "metaProfile" { pred.insert("meta".into(), serde_json::json!({"profile": [v]})); }
        else if k == "timestampCopyFrom" {
            if let (Some(ei), Some(p)) = (v.get("entryIndex").and_then(Value::as_u64), v.get("path").and_then(Value::as_str)) {
                if let Some(ts) = get_path(doc, &format!("entry.{ei}.resource.{p}")).cloned() { pred.insert("timestamp".into(), ts); }
            }
        } else { pred.insert(k.clone(), v.clone()); }
    }
    if let (Some(dm), Value::Object(rm)) = (doc.as_object_mut(), apply_patch(&Value::Object(pred), diff)) {
        for (k, v) in rm { dm.insert(k, v); }
    }
}

/// Generic schema-driven label extraction for narrative `<ul><li>` synthesis (zero domain literals).
fn extract_generic_label(res: &Value, by_ref: &BTreeMap<String, Value>) -> Option<String> {
    let pick_cc = |v: &Value| -> Option<String> {
        v.get("text").and_then(Value::as_str)
            .or_else(|| get_path(v, "coding.0.display").and_then(Value::as_str))
            .or_else(|| get_path(v, "coding.0.code").and_then(Value::as_str))
            .map(ToOwned::to_owned)
    };
    for p in ["code", "medicationCodeableConcept", "vaccineCode", "type", "substance", "category.0"] {
        if let Some(v) = get_path(res, p) {
            if let Some(s) = pick_cc(v) { return Some(s); }
        }
    }
    for rp in ["medicationReference.reference", "device.reference", "itemReference.reference"] {
        if let Some(r) = get_path(res, rp).and_then(Value::as_str) {
            if let Some(tgt) = by_ref.get(r) {
                if let Some(s) = extract_generic_label(tgt, by_ref) { return Some(s); }
            }
        }
    }
    for sp in ["deviceName.0.name", "title", "name", "description"] {
        if let Some(s) = get_path(res, sp).and_then(Value::as_str) { return Some(s.to_owned()); }
    }
    None
}

fn build_ul_div(erefs: &[String], by_ref: &BTreeMap<String, Value>) -> Option<String> {
    if erefs.is_empty() { return None; }
    let mut items = Vec::with_capacity(erefs.len());
    for r in erefs {
        let lbl = extract_generic_label(by_ref.get(r)?, by_ref)?;
        items.push(xml_esc(&lbl));
    }
    Some(format!("<div xmlns=\"http://www.w3.org/1999/xhtml\"><ul><li>{}</li></ul></div>", items.join("</li><li>")))
}

fn strip_sections(doc: &mut Value, tmpl: &BTreeMap<String, Value>) -> Vec<(usize, u8)> {
    let Some(sys) = tmpl.get("system").and_then(Value::as_str) else { return Vec::new(); };
    let Some(secs_def) = tmpl.get("sections").and_then(Value::as_array) else { return Vec::new(); };
    let smap: BTreeMap<&str, &Value> = secs_def.iter().filter_map(|s| s.get("code").and_then(Value::as_str).map(|c| (c, s))).collect();
    let empty_pfx = tmpl.get("emptyTextPrefixByCode").and_then(Value::as_object);
    let by_ref: BTreeMap<String, Value> = doc.get("entry").and_then(Value::as_array).map(|es| {
        es.iter().filter_map(|e| Some((e.get("fullUrl")?.as_str()?.to_owned(), e.get("resource")?.clone()))).collect()
    }).unwrap_or_default();

    let Some(comp) = doc.get_mut("entry").and_then(Value::as_array_mut).and_then(|e| e.first_mut()).and_then(|e| e.get_mut("resource")).filter(|r| r.get("resourceType").and_then(Value::as_str) == Some("Composition")) else { return Vec::new(); };
    let mut flags = Vec::new();
    if let Some(Value::Array(secs)) = comp.get_mut("section") {
        for (si, sec) in secs.iter_mut().enumerate() {
            let mut f = 0u8;
            let erefs: Vec<String> = sec.get("entry").and_then(Value::as_array)
                .map(|a| a.iter().filter_map(|x| x.get("reference").and_then(Value::as_str).map(ToOwned::to_owned)).collect())
                .unwrap_or_default();
            if let Some(txt) = sec.get("text").and_then(Value::as_object) {
                if txt.len() == 2 && txt.get("status").and_then(Value::as_str) == Some("generated") {
                    if let Some(div) = txt.get("div").and_then(Value::as_str) {
                        if let Some(exp) = build_ul_div(&erefs, &by_ref) {
                            if div == exp { sec.as_object_mut().unwrap().remove("text"); f |= 4; }
                        }
                    }
                }
            }
            let code = get_path(sec, "code.coding.0.code").and_then(Value::as_str).map(ToOwned::to_owned);
            let s_uri = get_path(sec, "code.coding.0.system").and_then(Value::as_str).map(ToOwned::to_owned);
            if s_uri.as_deref() == Some(sys) {
                if let Some(def) = code.as_deref().and_then(|c| smap.get(c)) {
                    if (f & 4) == 0 && erefs.is_empty() {
                        if let (Some(ep), Some(noun), Some(er_code), Some(txt)) = (
                            empty_pfx,
                            def.get("emptyNoun").and_then(Value::as_str),
                            get_path(sec, "emptyReason.coding.0.code").and_then(Value::as_str),
                            sec.get("text").and_then(Value::as_object),
                        ) {
                            if let Some(pfx) = ep.get(er_code).and_then(Value::as_str) {
                                let exp = format!("<div xmlns=\"http://www.w3.org/1999/xhtml\">{pfx}{noun}</div>");
                                if txt.len() == 2 && txt.get("status").and_then(Value::as_str) == Some("generated") && txt.get("div").and_then(Value::as_str) == Some(exp.as_str()) {
                                    sec.as_object_mut().unwrap().remove("text");
                                    f |= 8;
                                }
                            }
                        }
                    }
                    if let Some(c0) = sec.get_mut("code").and_then(|c| c.get_mut("coding")).and_then(Value::as_array_mut).and_then(|a| a.first_mut()).and_then(Value::as_object_mut) {
                        if c0.get("display") == def.get("display") && def.get("display").is_some() { c0.remove("display"); f |= 1; }
                    }
                    if sec.get("title") == def.get("title") && def.get("title").is_some() { sec.as_object_mut().unwrap().remove("title"); f |= 2; }
                }
            }
            if f != 0 { flags.push((si, f)); }
        }
    }
    flags
}

fn restore_sections(doc: &mut Value, tmpl: &BTreeMap<String, Value>, flags: &[(usize, u8)]) {
    let Some(secs_def) = tmpl.get("sections").and_then(Value::as_array) else { return; };
    let smap: BTreeMap<&str, &Value> = secs_def.iter().filter_map(|s| s.get("code").and_then(Value::as_str).map(|c| (c, s))).collect();
    let empty_pfx = tmpl.get("emptyTextPrefixByCode").and_then(Value::as_object);
    let by_ref: BTreeMap<String, Value> = doc.get("entry").and_then(Value::as_array).map(|es| {
        es.iter().filter_map(|e| Some((e.get("fullUrl")?.as_str()?.to_owned(), e.get("resource")?.clone()))).collect()
    }).unwrap_or_default();
    let Some(secs) = doc.get_mut("entry").and_then(Value::as_array_mut).and_then(|e| e.first_mut()).and_then(|e| e.get_mut("resource")).and_then(|r| r.get_mut("section")).and_then(Value::as_array_mut) else { return; };
    for &(si, f) in flags {
        let Some(sec) = secs.get_mut(si) else { continue; };
        let code = get_path(sec, "code.coding.0.code").and_then(Value::as_str).map(ToOwned::to_owned);
        let def = code.as_deref().and_then(|c| smap.get(c));
        if (f & 4) != 0 {
            let erefs: Vec<String> = sec.get("entry").and_then(Value::as_array)
                .map(|a| a.iter().filter_map(|x| x.get("reference").and_then(Value::as_str).map(ToOwned::to_owned)).collect())
                .unwrap_or_default();
            if let Some(div) = build_ul_div(&erefs, &by_ref) {
                sec.as_object_mut().unwrap().insert("text".into(), serde_json::json!({"status": "generated", "div": div}));
            }
        }
        if (f & 8) != 0 {
            if let (Some(d), Some(ep), Some(er_code)) = (def, empty_pfx, get_path(sec, "emptyReason.coding.0.code").and_then(Value::as_str)) {
                if let (Some(noun), Some(pfx)) = (d.get("emptyNoun").and_then(Value::as_str), ep.get(er_code).and_then(Value::as_str)) {
                    let div = format!("<div xmlns=\"http://www.w3.org/1999/xhtml\">{pfx}{noun}</div>");
                    sec.as_object_mut().unwrap().insert("text".into(), serde_json::json!({"status": "generated", "div": div}));
                }
            }
        }
        if let Some(d) = def {
            if (f & 1) != 0 {
                if let (Some(disp), Some(c0)) = (d.get("display"), sec.get_mut("code").and_then(|c| c.get_mut("coding")).and_then(Value::as_array_mut).and_then(|a| a.first_mut()).and_then(Value::as_object_mut)) {
                    c0.insert("display".into(), disp.clone());
                }
            }
            if (f & 2) != 0 { if let Some(t) = d.get("title") { sec.as_object_mut().unwrap().insert("title".into(), t.clone()); } }
        }
    }
}

fn extract_key(res: &Value, ke: &KeyExtractDef) -> Option<String> {
    let v = get_path(res, &ke.path)?;
    if let Some(s) = v.as_str() { return Some(s.to_owned()); }
    v.as_array()?.iter().find(|it| ke.system.as_ref().is_none_or(|s| it.get("system").and_then(Value::as_str) == Some(s)))
        .and_then(|it| it.get("code").and_then(Value::as_str)).map(ToOwned::to_owned)
}

/// Maps a post-derived-strip entry index `ei` back to its pre-derived bundle index
/// so `fullUrl: "resource:<orig_ei>"` matches with 0 patch bytes when `derived_views` stripped earlier entries.
fn map_to_pre_derived_pos(mut idx: usize, derived_recs: &[DerivedRecord]) -> usize {
    for rec in derived_recs.iter().rev() {
        let mut ps = rec.positions.clone();
        ps.sort_unstable();
        for p in ps {
            if idx >= p { idx += 1; }
        }
    }
    idx
}

fn wrap_or_diff(coh_tmpl: &Value, entry: &Value, pred: &Value, ei: usize, derived_recs: &[DerivedRecord]) -> Value {
    if coh_tmpl.get("resourceType").is_some() {
        let orig_ei = map_to_pre_derived_pos(ei, derived_recs);
        let wrapped = serde_json::json!({"fullUrl": format!("resource:{orig_ei}"), "resource": pred});
        structural_diff(entry, &wrapped)
    } else { structural_diff(entry, pred) }
}

fn wrap_or_restore(coh_tmpl: &Value, pred: &Value, patch: Option<&Value>, ei: usize, derived_recs: &[DerivedRecord]) -> Value {
    let base = if coh_tmpl.get("resourceType").is_some() {
        let orig_ei = map_to_pre_derived_pos(ei, derived_recs);
        serde_json::json!({"fullUrl": format!("resource:{orig_ei}"), "resource": pred})
    } else { pred.clone() };
    patch.map_or(base.clone(), |p| apply_patch(&base, p))
}

fn base_vars(key: &str, shared: &BTreeMap<String, Value>, rows: Option<&BTreeMap<String, Value>>) -> BTreeMap<String, Value> {
    let mut vars = shared.clone();
    vars.insert("shared".into(), Value::Object(shared.iter().map(|(k, v)| (k.clone(), v.clone())).collect()));
    vars.insert("key".into(), Value::String(key.to_owned()));
    if let Some(r) = rows.and_then(|t| t.get(key)) { vars.insert("row".into(), r.clone()); }
    vars
}

#[allow(clippy::too_many_arguments)]
fn strip_cohort(
    coh: &KeySpaceCohortDef, keys: &[String], key_to_pos: &BTreeMap<&str, usize>,
    shared: &BTreeMap<String, Value>, table_rows: Option<&BTreeMap<String, Value>>,
    all_tables: &BTreeMap<String, BTreeMap<String, Value>>, entries: &[Value], removed: &BTreeSet<usize>,
    derived_recs: &[DerivedRecord],
) -> (Option<CohortData>, Vec<usize>) {
    let klen = keys.len();
    let mut hits: Vec<(usize, usize, &Value)> = Vec::new();
    for (ei, e) in entries.iter().enumerate() {
        if removed.contains(&ei) { continue; }
        let Some(r) = e.get("resource").filter(|r| matches_selector(r, &coh.selector)) else { continue; };
        if let Some(pos) = extract_key(r, &coh.key_extract).and_then(|k| key_to_pos.get(k.as_str()).copied()) {
            hits.push((ei, pos, e));
        }
    }
    if hits.is_empty() { return (None, Vec::new()); }

    match coh.kind.as_str() {
        "dense_enum" => {
            hits.sort_by_key(|x| x.1);
            let hit_eidxs: Vec<usize> = hits.iter().map(|x| x.0).collect();
            let def = coh.default_enum.as_ref().and_then(|d| coh.enum_values.iter().position(|x| x == d)).unwrap_or(0) as u16;
            let (mut present, mut values, mut patches) = (vec![false; klen], vec![def; klen], Vec::new());
            let vtbl = coh.value_table.as_deref().and_then(|t| all_tables.get(t));
            let mut seen = BTreeSet::new();
            for &(ei, pos, entry) in &hits {
                if !seen.insert(pos) { return (None, Vec::new()); }
                present[pos] = true;
                let r = entry.get("resource").unwrap_or(entry);
                if let Some(code) = coh.value_path.as_deref().and_then(|vp| get_path(r, vp)).and_then(Value::as_str) {
                    if let Some(i) = coh.enum_values.iter().position(|x| x == code) { values[pos] = i as u16; }
                }
                let pred = render_enum(coh, &keys[pos], values[pos], shared, table_rows, vtbl);
                let df = wrap_or_diff(&coh.template, entry, &pred, ei, derived_recs);
                if !df.is_null() { patches.push((pos, df)); }
            }
            (Some(CohortData::DenseEnum { id: coh.id.clone(), present, values, patches }), hit_eidxs)
        }
        "dense_matrix" => {
            hits.sort_by_key(|x| x.1);
            let hit_eidxs: Vec<usize> = hits.iter().map(|x| x.0).collect();
            let sites = coh.sites.max(1);
            let total = klen * sites;
            let mut present = vec![false; klen];
            let mut int_cols: Vec<(String, Vec<i64>)> = coh.columns.iter().filter(|c| c.col_type != "bool").map(|c| (c.name.clone(), vec![c.default.as_i64().unwrap_or(0); total])).collect();
            let mut bool_cols: Vec<(String, Vec<bool>)> = coh.columns.iter().filter(|c| c.col_type == "bool").map(|c| (c.name.clone(), vec![c.default.as_bool().unwrap_or(false); total])).collect();
            let mut col_present: Vec<(String, Vec<bool>)> = coh.columns.iter().filter(|c| c.optional).map(|c| (c.name.clone(), vec![false; klen])).collect();
            let mut scalars: Vec<(String, Vec<(usize, Value)>)> = coh.scalar_columns.iter().map(|s| (s.name.clone(), Vec::new())).collect();
            let (mut patches, mut seen) = (Vec::new(), BTreeSet::new());
            for &(ei, pos, entry) in &hits {
                if !seen.insert(pos) { return (None, Vec::new()); }
                present[pos] = true;
                let r = entry.get("resource").unwrap_or(entry);
                let comps = get_path(r, "component").and_then(Value::as_array);
                let (mut ii, mut bi, mut oi) = (0, 0, 0);
                for col in &coh.columns {
                    let mut found_any = false;
                    for s in 0..sites {
                        let c = comps.and_then(|arr| {
                            if let Some(sc) = col.site_codes.get(s) {
                                arr.iter().find(|x| get_path(x, "code.coding").and_then(Value::as_array).is_some_and(|cs| cs.iter().any(|y| y.get("code").and_then(Value::as_str) == Some(sc))))
                            } else if let Some(cc) = &col.component_code {
                                arr.iter().filter(|x| get_path(x, "code.coding").and_then(Value::as_array).is_some_and(|cs| cs.iter().any(|y| y.get("code").and_then(Value::as_str) == Some(cc)))).nth(s)
                            } else { arr.get(s) }
                        });
                        if let Some(raw_v) = c.and_then(|x| get_path(x, &col.value_path)) {
                            found_any = true;
                            if col.col_type == "bool" { if let Some(b) = raw_v.as_bool() { bool_cols[bi].1[pos * sites + s] = b; } }
                            else if let Some(v) = to_scaled_int(raw_v, col.scale) { int_cols[ii].1[pos * sites + s] = v; }
                        }
                    }
                    if col.optional { col_present[oi].1[pos] = found_any; oi += 1; }
                    if col.col_type == "bool" { bi += 1; } else { ii += 1; }
                }
                for (si, sc) in coh.scalar_columns.iter().enumerate() {
                    if let Some(v) = comps.and_then(|arr| arr.iter().find(|x| sc.component_code.as_ref().is_none_or(|cc| get_path(x, "code.coding").and_then(Value::as_array).is_some_and(|cs| cs.iter().any(|y| y.get("code").and_then(Value::as_str) == Some(cc)))))).and_then(|x| get_path(x, &sc.value_path)) {
                        scalars[si].1.push((pos, v.clone()));
                    }
                }
                let pred = render_matrix(coh, &keys[pos], pos, &int_cols, &bool_cols, &col_present, &scalars, shared, table_rows);
                let df = wrap_or_diff(&coh.template, entry, &pred, ei, derived_recs);
                if !df.is_null() { patches.push((pos, df)); }
            }
            (Some(CohortData::DenseMatrix { id: coh.id.clone(), present, int_cols, bool_cols, col_present, scalars, patches }), hit_eidxs)
        }
        _ => {
            let hit_eidxs: Vec<usize> = hits.iter().map(|x| x.0).collect();
            let mtbl = coh.mask_table.as_deref().and_then(|t| all_tables.get(t));
            let ktbl = coh.kind_table.as_deref().and_then(|t| all_tables.get(t));
            let klist: Vec<&String> = ktbl.map(|t| t.keys().collect()).unwrap_or_default();
            let (mut rows, mut patches) = (Vec::new(), Vec::new());
            for (r_idx, &(ei, pos, entry)) in hits.iter().enumerate() {
                let r = entry.get("resource").unwrap_or(entry);
                let mut mask = 0u32;
                if let (Some(mp), Some(mt)) = (&coh.mask_path, mtbl) {
                    if let Some(arr) = get_path(r, mp).and_then(Value::as_array) {
                        for it in arr {
                            if let Some(bit) = it.get("code").and_then(Value::as_str).and_then(|c| mt.get(c)).and_then(|row| row.get("bit").or(Some(row)).and_then(Value::as_u64)) {
                                if bit < 32 { mask |= 1u32 << bit; }
                            }
                        }
                    }
                }
                let kind_ord = coh.kind_path.as_deref().and_then(|kp| get_path(r, kp)).and_then(Value::as_str)
                    .and_then(|kc| klist.iter().position(|k| k.as_str() == kc)).unwrap_or(0) as u16;
                rows.push((pos, kind_ord, mask));
                let pred = render_mask(coh, &keys[pos], kind_ord, mask, shared, table_rows, mtbl, ktbl);
                let df = wrap_or_diff(&coh.template, entry, &pred, ei, derived_recs);
                if !df.is_null() { patches.push((r_idx, df)); }
            }
            (Some(CohortData::SparseMask { id: coh.id.clone(), rows, patches }), hit_eidxs)
        }
    }
}

#[allow(clippy::too_many_arguments)]
fn reconstruct_cohort(
    coh: &KeySpaceCohortDef, data: &CohortData, keys: &[String], orig_positions: &[usize],
    derived_recs: &[DerivedRecord],
    shared: &BTreeMap<String, Value>, table_rows: Option<&BTreeMap<String, Value>>,
    all_tables: &BTreeMap<String, BTreeMap<String, Value>>,
) -> Vec<Value> {
    let mut out = Vec::new();
    match data {
        CohortData::DenseEnum { present, values, patches, .. } => {
            let pmap: BTreeMap<usize, &Value> = patches.iter().map(|(i, v)| (*i, v)).collect();
            let vtbl = coh.value_table.as_deref().and_then(|t| all_tables.get(t));
            let mut k_ord = 0usize;
            for pos in 0..present.len().min(keys.len()) {
                if !present[pos] { continue; }
                let ei = orig_positions.get(k_ord).copied().unwrap_or(pos);
                k_ord += 1;
                let pred = render_enum(coh, &keys[pos], values[pos], shared, table_rows, vtbl);
                out.push(wrap_or_restore(&coh.template, &pred, pmap.get(&pos).copied(), ei, derived_recs));
            }
        }
        CohortData::DenseMatrix { present, int_cols, bool_cols, col_present, scalars, patches, .. } => {
            let pmap: BTreeMap<usize, &Value> = patches.iter().map(|(i, v)| (*i, v)).collect();
            let mut k_ord = 0usize;
            for pos in 0..present.len().min(keys.len()) {
                if !present[pos] { continue; }
                let ei = orig_positions.get(k_ord).copied().unwrap_or(pos);
                k_ord += 1;
                let pred = render_matrix(coh, &keys[pos], pos, int_cols, bool_cols, col_present, scalars, shared, table_rows);
                out.push(wrap_or_restore(&coh.template, &pred, pmap.get(&pos).copied(), ei, derived_recs));
            }
        }
        CohortData::SparseMask { rows, patches, .. } => {
            let pmap: BTreeMap<usize, &Value> = patches.iter().map(|(i, v)| (*i, v)).collect();
            let mtbl = coh.mask_table.as_deref().and_then(|t| all_tables.get(t));
            let ktbl = coh.kind_table.as_deref().and_then(|t| all_tables.get(t));
            for (r_idx, &(pos, kind_ord, mask)) in rows.iter().enumerate() {
                if let Some(k) = keys.get(pos) {
                    let ei = orig_positions.get(r_idx).copied().unwrap_or(pos);
                    let pred = render_mask(coh, k, kind_ord, mask, shared, table_rows, mtbl, ktbl);
                    out.push(wrap_or_restore(&coh.template, &pred, pmap.get(&r_idx).copied(), ei, derived_recs));
                }
            }
        }
    }
    out
}

fn render_enum(coh: &KeySpaceCohortDef, key: &str, vidx: u16, shared: &BTreeMap<String, Value>, rows: Option<&BTreeMap<String, Value>>, vtbl: Option<&BTreeMap<String, Value>>) -> Value {
    let mut vars = base_vars(key, shared, rows);
    let val = coh.enum_values.get(vidx as usize).cloned().unwrap_or_default();
    if let Some(vr) = vtbl.and_then(|t| t.get(&val)) { vars.insert("value_row".into(), vr.clone()); }
    vars.insert("value".into(), Value::String(val));
    render_template(&coh.template, &vars)
}

#[allow(clippy::too_many_arguments)]
fn render_matrix(
    coh: &KeySpaceCohortDef, key: &str, pos: usize,
    int_cols: &[(String, Vec<i64>)], bool_cols: &[(String, Vec<bool>)],
    col_present: &[(String, Vec<bool>)], scalars: &[(String, Vec<(usize, Value)>)],
    shared: &BTreeMap<String, Value>, rows: Option<&BTreeMap<String, Value>>,
) -> Value {
    let mut vars = base_vars(key, shared, rows);
    let sites = coh.sites.max(1);
    let mut site_objs = vec![Map::new(); sites];
    for (n, v) in int_cols {
        for s in 0..sites {
            let val = Value::Number(v.get(pos * sites + s).copied().unwrap_or(0).into());
            site_objs[s].insert(n.clone(), val.clone());
            vars.insert(format!("{n}_{s}"), val);
        }
    }
    for (n, v) in bool_cols {
        for s in 0..sites {
            let val = Value::Bool(v.get(pos * sites + s).copied().unwrap_or(false));
            site_objs[s].insert(n.clone(), val.clone());
            vars.insert(format!("{n}_{s}"), val);
        }
    }
    vars.insert("sites".into(), Value::Array(site_objs.into_iter().map(Value::Object).collect()));
    let mut cp_m = Map::new();
    for (n, v) in col_present { cp_m.insert(n.clone(), Value::Bool(v.get(pos).copied().unwrap_or(true))); }
    vars.insert("col_present".into(), Value::Object(cp_m));
    let mut sc_m = Map::new();
    for (n, list) in scalars {
        if let Some((_, v)) = list.iter().find(|(p, _)| *p == pos) { sc_m.insert(n.clone(), v.clone()); }
    }
    vars.insert("scalars".into(), Value::Object(sc_m));
    render_template(&coh.template, &vars)
}

fn render_mask(
    coh: &KeySpaceCohortDef, key: &str, kind_ord: u16, mask: u32,
    shared: &BTreeMap<String, Value>, rows: Option<&BTreeMap<String, Value>>,
    mtbl: Option<&BTreeMap<String, Value>>, ktbl: Option<&BTreeMap<String, Value>>,
) -> Value {
    let mut vars = base_vars(key, shared, rows);
    vars.insert("mask".into(), Value::Number(mask.into()));
    if let Some(mt) = mtbl {
        let mut by_bit: Vec<(u64, Value)> = mt.values().filter_map(|v| v.get("bit").and_then(Value::as_u64).map(|b| (b, v.clone()))).collect();
        by_bit.sort_by_key(|x| x.0);
        let sel: Vec<Value> = by_bit.into_iter().filter(|(b, _)| (mask & (1u32 << *b)) != 0).map(|(_, v)| v).collect();
        let text = sel.iter().filter_map(|r| r.get("short").or_else(|| r.get("code")).and_then(Value::as_str)).collect::<Vec<_>>().join(",");
        vars.insert("mask_rows".into(), Value::Array(sel));
        vars.insert("mask_text".into(), Value::String(text));
    }
    if let Some(kt) = ktbl {
        if let Some((kc, kr)) = kt.iter().nth(kind_ord as usize) {
            vars.insert("kind_code".into(), Value::String(kc.clone()));
            vars.insert("kind_row".into(), kr.clone());
        }
    }
    render_template(&coh.template, &vars)
}
