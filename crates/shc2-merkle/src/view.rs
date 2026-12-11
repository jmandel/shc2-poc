//! Pure Static Declarative View Projection (`kind = 6`, ZERO expression language)
//! + Unified `IndexedTableDef` + 100% bijective `structural_diff` / `apply_patch`.

use serde::{Deserialize, Serialize};
use serde_json::{Map, Number, Value};
use std::collections::BTreeMap;
#[cfg(feature = "encode")]
use std::collections::BTreeSet;

#[derive(Clone, Debug, Default, Serialize, Deserialize, PartialEq)]
pub struct ViewObj { pub id: String, #[serde(default)] pub profiles: Vec<ViewProfile> }

#[derive(Clone, Debug, Default, Serialize, Deserialize, PartialEq)]
pub struct ViewProfile {
    pub id: String,
    #[serde(default, rename = "match")] pub match_rule: MatchRule,
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")] pub roles: BTreeMap<String, RoleDef>,
    #[serde(default, skip_serializing_if = "Option::is_none", rename = "entrySort")] pub entry_sort: Option<EntrySortDef>,
    #[serde(default, skip_serializing_if = "Vec::is_empty", rename = "indexedTables")] pub indexed_tables: Vec<IndexedTableDef>,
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
        if !other.indexed_tables.is_empty() { self.indexed_tables = other.indexed_tables; }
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

/// Single typed column inside a unified `IndexedLayerDef`.
#[derive(Clone, Debug, Default, Serialize, Deserialize, PartialEq)]
pub struct TableColDef {
    pub name: String,
    /// `"enum"`, `"int_matrix"`, `"bool_matrix"`, `"int_scalar"`, or `"bit_mask"`.
    pub kind: String,
    #[serde(default, skip_serializing_if = "Option::is_none")] pub path: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")] pub table: Option<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")] pub values: Vec<String>,
    #[serde(default, skip_serializing_if = "Option::is_none", rename = "defaultValue")] pub default_value: Option<Value>,
    #[serde(default, skip_serializing_if = "Vec::is_empty", rename = "siteCodes")] pub site_codes: Vec<String>,
    #[serde(default, skip_serializing_if = "Option::is_none", rename = "componentCode")] pub component_code: Option<String>,
    #[serde(default)] pub optional: bool,
    #[serde(default = "one_i64")] pub scale: i64,
    #[serde(default)] pub bits: u8,
}

/// Unified table layer over an `IndexedTableDef`'s finite `keys[0..K]` axis.
#[derive(Clone, Debug, Default, Serialize, Deserialize, PartialEq)]
pub struct IndexedLayerDef {
    pub id: String,
    pub selector: Selector,
    #[serde(rename = "keyExtract")] pub key_extract: KeyExtractDef,
    /// `false` = dense (`<= 1` row per key, coded via `present[0..K]` bitmap);
    /// `true` = sparse (`0..N` rows each carrying `(key_idx, col values)`).
    #[serde(default)] pub sparse: bool,
    #[serde(default)] pub sites: usize,
    #[serde(default)] pub columns: Vec<TableColDef>,
    pub template: Value,
}

/// Unified key-indexed table projection replacing the 4 legacy KeySpace shapes (`SPEC.md` §3.6).
#[derive(Clone, Debug, Default, Serialize, Deserialize, PartialEq)]
pub struct IndexedTableDef {
    pub id: String,
    pub table: String,
    pub keys: Vec<String>,
    #[serde(default, rename = "sharedFields")] pub shared_fields: Vec<SharedFieldDef>,
    #[serde(default)] pub layers: Vec<IndexedLayerDef>,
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

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
pub enum ColData {
    Enum(Vec<u16>),
    IntMatrix { vals: Vec<i64>, col_present: Option<Vec<bool>> },
    BoolMatrix { vals: Vec<bool>, col_present: Option<Vec<bool>> },
    IntScalar(Vec<(usize, Value)>),
    BitMask(Vec<u32>),
}

#[derive(Clone, Debug, Default, Serialize, Deserialize, PartialEq)]
pub struct IndexedLayerData {
    pub id: String,
    pub present: Vec<bool>,
    pub row_keys: Vec<usize>,
    pub cols: Vec<(String, ColData)>,
    pub patches: Vec<(usize, Value)>,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize, PartialEq)]
pub struct IndexedTableData {
    pub id: String,
    pub shared: BTreeMap<String, Value>,
    pub layers: Vec<IndexedLayerData>,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize, PartialEq)]
pub struct CompanionRecord {
    pub cv_idx: usize,
    /// `0` = all `ti = si + 1` with `resource:ti`, `1` = all `ti = si - 1`, `2` = explicit pairs.
    pub mode: u8,
    pub pairs: Vec<(usize, usize, Option<Option<String>>)>,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize, PartialEq)]
pub struct ViewStripResult {
    pub profile_idx: usize,
    pub stripped_doc: Value,
    pub entry_perm: Vec<usize>,
    pub renumbered_full_urls: bool,
    pub table_data: Vec<IndexedTableData>,
    pub companion_records: Vec<CompanionRecord>,
    pub section_flags: Vec<(usize, u8)>,
    pub rule_field_masks: Vec<u32>,
    pub bundle_default_diffs: Value,
    /// `(source_tag, sub_idx, orig_entry_idx)` where `source_tag = 1` for indexed-table entries.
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

#[cfg(feature = "encode")]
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
// Static Paths, Selectors, & Pure Data Templates (ZERO expression language)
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
#[cfg(feature = "encode")]
pub fn to_scaled_int(v: &Value, scale: i64) -> Option<i64> {
    v.as_i64().map(|i| i * scale).or_else(|| v.as_f64().map(|f| (f * scale as f64).round() as i64))
}

// ---------------------------------------------------------------------------
// Encoder-Only `view_strip` + Decoder `view_reconstruct`
// ---------------------------------------------------------------------------

#[cfg(feature = "encode")]
pub fn select_profile(doc: &Value, profiles: &[ViewProfile]) -> Option<usize> {
    let bprofs: Vec<&str> = get_path(doc, "meta.profile").and_then(Value::as_array).map(|a| a.iter().filter_map(Value::as_str).collect()).unwrap_or_default();
    let entries = doc.get("entry").and_then(Value::as_array);
    for (i, p) in profiles.iter().enumerate() {
        let mr = &p.match_rule;
        if let Some(bp) = &mr.bundle_profile { if bprofs.iter().any(|x| *x == bp || x.starts_with(&format!("{bp}|"))) { return Some(i); } }
        if let Some(ep) = &mr.any_entry_profile {
            if entries.is_some_and(|es| es.iter().any(|e| get_path(e, "resource.meta.profile").and_then(Value::as_array).is_some_and(|a| a.iter().filter_map(Value::as_str).any(|x| x == ep || x.starts_with(&format!("{ep}|")))))) { return Some(i); }
        }
        if let Some(ec) = &mr.any_entry_code {
            let sel = Selector { resource_type: ec.resource_type.clone(), system: ec.system.clone(), code: Some(ec.code.clone()), ..Default::default() };
            if entries.is_some_and(|es| es.iter().any(|e| e.get("resource").is_some_and(|r| matches_selector(r, &sel)))) { return Some(i); }
        }
        if mr.always { return Some(i); }
    }
    None
}

#[cfg(feature = "encode")]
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

    // 1. Canonical Entry Sort (small bundles <= 32 only; larger sorted bundles use order_mode in engine.rs)
    if let Some(es) = &profile.entry_sort {
        if es.enabled {
            if let Some(Value::Array(entries)) = working.get_mut("entry") {
                let mut order: Vec<usize> = (0..entries.len()).collect();
                let rank_tbl = es.rank_table.as_deref().and_then(|t| tables.get(t));
                let tie_tbl = es.code_tie_table.as_deref().and_then(|t| tables.get(t));
                order.sort_by_key(|&i| entry_sort_key_mode(&entries[i], es, rank_tbl, tie_tbl, 0));
                if order.iter().enumerate().any(|(i, &o)| i != o) && entries.len() <= 32 {
                    *entries = order.iter().map(|&i| entries[i].clone()).collect();
                    res.entry_perm = order;
                }
            }
        }
    }

    // 2. Companion Views (pure static table-driven companion entries)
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
                    if structural_diff(tr, &render_template(&cv.template, &vars)).is_null() {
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
                *es = es.drain(..).enumerate().filter(|(i, _)| !rem.contains(i)).map(|(_, e)| e).collect();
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

    // 3. Unified IndexedTable Projection
    let mut removed = BTreeSet::new();
    if let Some(Value::Array(entries)) = working.get("entry") {
        for (it_idx, it) in profile.indexed_tables.iter().enumerate() {
            let mut td = IndexedTableData { id: it.id.clone(), shared: BTreeMap::new(), layers: Vec::new() };
            let key_to_pos: BTreeMap<&str, usize> = it.keys.iter().enumerate().map(|(i, k)| (k.as_str(), i)).collect();
            for e in entries {
                let Some(r) = e.get("resource") else { continue; };
                if it.layers.iter().any(|l| matches_selector(r, &l.selector)) {
                    for sf in &it.shared_fields {
                        if !td.shared.contains_key(&sf.name) {
                            if let Some(v) = get_path(r, &sf.path) { td.shared.insert(sf.name.clone(), v.clone()); }
                        }
                    }
                }
            }
            let table_rows = tables.get(&it.table);
            for (l_idx, layer) in it.layers.iter().enumerate() {
                let (ld_opt, hit_idxs) = strip_layer(layer, &it.keys, &key_to_pos, &td.shared, table_rows, tables, entries, &removed);
                if let Some(ld) = ld_opt {
                    for ei in hit_idxs {
                        removed.insert(ei);
                        res.stripped_positions.push((1, (it_idx << 8) | l_idx, ei));
                    }
                    td.layers.push(ld);
                }
            }
            if !td.layers.is_empty() { res.table_data.push(td); }
        }
    }
    if !removed.is_empty() {
        if let Some(Value::Array(es)) = working.get_mut("entry") {
            *es = es.drain(..).enumerate().filter(|(i, _)| !removed.contains(i)).map(|(_, e)| e).collect();
        }
    }

    // Renumber remaining entries' fullUrls to `resource:0..M-1` when entries were stripped
    if orig_all_res_fu && (!res.companion_records.is_empty() || !res.stripped_positions.is_empty()) && res.entry_perm.is_empty() {
        if let Some(Value::Array(es)) = working.get_mut("entry") {
            for (i, e) in es.iter_mut().enumerate() {
                if let Some(m) = e.as_object_mut() { m.insert("fullUrl".into(), Value::String(format!("resource:{i}"))); }
            }
            res.renumbered_full_urls = true;
        }
    }

    // 4. Section Templates
    if !profile.section_templates.is_empty() {
        res.section_flags = strip_sections(&mut working, &profile.section_templates);
    }

    // 5. Bundle Defaults
    if !profile.bundle_defaults.is_empty() {
        res.bundle_default_diffs = strip_bundle_defaults(&mut working, &profile.bundle_defaults);
    }

    // 6. Resource Rules (per-field exact-match bitmask, incl. pure-static slice_defaults & nested_defaults)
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
                            let mut bit_idx = 0usize;
                            if let (Some(rm), Some(pm)) = (r.as_object_mut(), pred.as_object()) {
                                for (fi, (k, pv)) in pm.iter().enumerate() {
                                    if fi < 32 && rm.get(k).is_some_and(|av| canon_eq(av, pv)) {
                                        rm.remove(k);
                                        mask |= 1u32 << fi;
                                    }
                                }
                                bit_idx = pm.len();
                            }
                            let orig_res = orig_entries.get(ei).and_then(|x| x.get("resource")).unwrap_or(&Value::Null);
                            for (tpath, spec_val) in rule.slice_defaults.iter().chain(rule.nested_defaults.iter()) {
                                let Some(spec_m) = spec_val.as_object() else { continue; };
                                for (sub_k, sub_spec) in spec_m {
                                    if bit_idx >= 32 { break; }
                                    if let Some(pv) = resolve_default_spec(sub_spec, orig_res, ei, &orig_entries, &role_refs, tables) {
                                        let mut targets = Vec::new();
                                        collect_target_objs_mut(r, tpath, &mut targets);
                                        if !targets.is_empty() && targets.iter().all(|tm| tm.get(sub_k).is_some_and(|av| canon_eq(av, &pv))) {
                                            for tm in targets { tm.remove(sub_k); }
                                            mask |= 1u32 << bit_idx;
                                        }
                                    }
                                    bit_idx += 1;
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

    // Inv 6: Resource Rules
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
                            let mut bit_idx = 0usize;
                            if let (Some(rm), Some(pm)) = (r.as_object_mut(), pred.as_object()) {
                                for (fi, (k, pv)) in pm.iter().enumerate() {
                                    if fi < 32 && (mask & (1u32 << fi)) != 0 { rm.insert(k.clone(), pv.clone()); }
                                }
                                bit_idx = pm.len();
                            }
                            let snap_res = snap.get(ei).and_then(|x| x.get("resource")).unwrap_or(&Value::Null);
                            for (tpath, spec_val) in rule.slice_defaults.iter().chain(rule.nested_defaults.iter()) {
                                let Some(spec_m) = spec_val.as_object() else { continue; };
                                for (sub_k, sub_spec) in spec_m {
                                    if bit_idx >= 32 { break; }
                                    if (mask & (1u32 << bit_idx)) != 0 {
                                        if let Some(pv) = resolve_default_spec(sub_spec, snap_res, ei, &snap, &role_refs, tables) {
                                            let mut targets = Vec::new();
                                            collect_target_objs_mut(r, tpath, &mut targets);
                                            for tm in targets { tm.insert(sub_k.clone(), pv.clone()); }
                                        }
                                    }
                                    bit_idx += 1;
                                }
                            }
                            break;
                        }
                    }
                }
            }
        }
    }

    // Inv 5: Bundle Defaults
    if !profile.bundle_defaults.is_empty() {
        restore_bundle_defaults(&mut doc, &profile.bundle_defaults, &strip.bundle_default_diffs);
    }

    // Inv 4: Section Templates
    if !profile.section_templates.is_empty() && !strip.section_flags.is_empty() {
        restore_sections(&mut doc, &profile.section_templates, &strip.section_flags);
    }

    // Inv 3: Unified IndexedTable Reconstruction
    if !strip.table_data.is_empty() {
        let mut pos_by_tag: BTreeMap<usize, Vec<usize>> = BTreeMap::new();
        for &(tag, sub, orig_pos) in &strip.stripped_positions {
            if tag == 1 { pos_by_tag.entry(sub).or_default().push(orig_pos); }
        }
        let mut by_tag: BTreeMap<usize, Vec<Value>> = BTreeMap::new();
        for (it_idx, td) in strip.table_data.iter().enumerate() {
            if let Some(it_def) = profile.indexed_tables.iter().find(|k| k.id == td.id) {
                let table_rows = tables.get(&it_def.table);
                for ld in &td.layers {
                    if let Some((l_idx, ldef)) = it_def.layers.iter().enumerate().find(|(_, l)| l.id == ld.id) {
                        let sub = (it_idx << 8) | l_idx;
                        let orig_positions = pos_by_tag.get(&sub).map(Vec::as_slice).unwrap_or(&[]);
                        by_tag.insert(sub, reconstruct_layer(ldef, ld, &it_def.keys, orig_positions, &td.shared, table_rows, tables));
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

    // Inv 2: Companion Views (reverse order)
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

#[cfg(feature = "encode")]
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

fn collect_target_objs_mut<'a>(cur: &'a mut Value, path: &str, out: &mut Vec<&'a mut Map<String, Value>>) {
    if path.is_empty() {
        if let Some(m) = cur.as_object_mut() { out.push(m); }
        return;
    }
    let (head, rest) = match path.split_once('.') { Some((h, r)) => (h, r), None => (path, "") };
    if let Some(arr_key) = head.strip_suffix("[]") {
        if let Some(Value::Array(arr)) = cur.as_object_mut().and_then(|m| m.get_mut(arr_key)) {
            for item in arr { collect_target_objs_mut(item, rest, out); }
        }
    } else if let Ok(idx) = head.parse::<usize>() {
        if let Some(item) = cur.as_array_mut().and_then(|a| a.get_mut(idx)) {
            collect_target_objs_mut(item, rest, out);
        }
    } else if let Some(child) = cur.as_object_mut().and_then(|m| m.get_mut(head)) {
        collect_target_objs_mut(child, rest, out);
    }
}

fn resolve_default_spec(spec: &Value, res: &Value, ei: usize, entries: &[Value], roles: &BTreeMap<String, Value>, tables: &BTreeMap<String, BTreeMap<String, Value>>) -> Option<Value> {
    if let Some(arr) = spec.as_array() {
        let mut out = Vec::with_capacity(arr.len());
        for it in arr { out.push(resolve_default_spec(it, res, ei, entries, roles, tables)?); }
        return Some(Value::Array(out));
    }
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

#[cfg(feature = "encode")]
fn strip_bundle_defaults(doc: &mut Value, bdef: &BTreeMap<String, Value>) -> Value {
    let (mut pred, mut act) = (Map::new(), Map::new());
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

fn extract_generic_label(res: &Value, by_ref: &BTreeMap<String, Value>) -> Option<String> {
    let pick_cc = |v: &Value| -> Option<String> {
        v.get("text").and_then(Value::as_str)
            .or_else(|| get_path(v, "coding.0.display").and_then(Value::as_str))
            .or_else(|| get_path(v, "coding.0.code").and_then(Value::as_str))
            .map(ToOwned::to_owned)
    };
    for p in ["code", "medicationCodeableConcept", "vaccineCode", "type", "substance", "category.0"] {
        if let Some(v) = get_path(res, p) { if let Some(s) = pick_cc(v) { return Some(s); } }
    }
    for rp in ["medicationReference.reference", "device.reference", "itemReference.reference"] {
        if let Some(r) = get_path(res, rp).and_then(Value::as_str) {
            if let Some(tgt) = by_ref.get(r) { if let Some(s) = extract_generic_label(tgt, by_ref) { return Some(s); } }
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
    for r in erefs { items.push(xml_esc(&extract_generic_label(by_ref.get(r)?, by_ref)?)); }
    Some(format!("<div xmlns=\"http://www.w3.org/1999/xhtml\"><ul><li>{}</li></ul></div>", items.join("</li><li>")))
}

#[cfg(feature = "encode")]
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
                        if build_ul_div(&erefs, &by_ref).as_deref() == Some(div) { sec.as_object_mut().unwrap().remove("text"); f |= 4; }
                    }
                }
            }
            let code = get_path(sec, "code.coding.0.code").and_then(Value::as_str).map(ToOwned::to_owned);
            let s_uri = get_path(sec, "code.coding.0.system").and_then(Value::as_str).map(ToOwned::to_owned);
            if s_uri.as_deref() == Some(sys) {
                if let Some(def) = code.as_deref().and_then(|c| smap.get(c)) {
                    if (f & 4) == 0 && erefs.is_empty() {
                        if let (Some(ep), Some(noun), Some(er_code), Some(txt)) = (
                            empty_pfx, def.get("emptyNoun").and_then(Value::as_str),
                            get_path(sec, "emptyReason.coding.0.code").and_then(Value::as_str),
                            sec.get("text").and_then(Value::as_object),
                        ) {
                            if let Some(pfx) = ep.get(er_code).and_then(Value::as_str) {
                                let exp = format!("<div xmlns=\"http://www.w3.org/1999/xhtml\">{pfx}{noun}</div>");
                                if txt.len() == 2 && txt.get("status").and_then(Value::as_str) == Some("generated") && txt.get("div").and_then(Value::as_str) == Some(exp.as_str()) {
                                    sec.as_object_mut().unwrap().remove("text"); f |= 8;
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

// ---------------------------------------------------------------------------
// Unified IndexedTable Layer Strip / Reconstruct / Render
// ---------------------------------------------------------------------------

pub fn col_enum_domain(col: &TableColDef, all_tables: &BTreeMap<String, BTreeMap<String, Value>>) -> Vec<String> {
    if !col.values.is_empty() { col.values.clone() }
    else { col.table.as_deref().and_then(|t| all_tables.get(t)).map(|m| m.keys().cloned().collect()).unwrap_or_default() }
}

#[cfg(feature = "encode")]
fn extract_key(res: &Value, ke: &KeyExtractDef) -> Option<String> {
    let v = get_path(res, &ke.path)?;
    if let Some(s) = v.as_str() { return Some(s.to_owned()); }
    v.as_array()?.iter().find(|it| ke.system.as_ref().is_none_or(|s| it.get("system").and_then(Value::as_str) == Some(s)))
        .and_then(|it| it.get("code").and_then(Value::as_str)).map(ToOwned::to_owned)
}

#[cfg(feature = "encode")]
fn wrap_or_diff(tmpl: &Value, entry: &Value, pred: &Value, ei: usize) -> Value {
    if tmpl.get("resourceType").is_some() {
        let wrapped = serde_json::json!({"fullUrl": format!("resource:{ei}"), "resource": pred});
        structural_diff(entry, &wrapped)
    } else { structural_diff(entry, pred) }
}

fn wrap_or_restore(tmpl: &Value, pred: &Value, patch: Option<&Value>, ei: usize) -> Value {
    let base = if tmpl.get("resourceType").is_some() {
        serde_json::json!({"fullUrl": format!("resource:{ei}"), "resource": pred})
    } else { pred.clone() };
    patch.map_or(base.clone(), |p| apply_patch(&base, p))
}

#[cfg(feature = "encode")]
#[allow(clippy::too_many_arguments)]
fn strip_layer(
    layer: &IndexedLayerDef, keys: &[String], key_to_pos: &BTreeMap<&str, usize>,
    shared: &BTreeMap<String, Value>, table_rows: Option<&BTreeMap<String, Value>>,
    all_tables: &BTreeMap<String, BTreeMap<String, Value>>, entries: &[Value], removed: &BTreeSet<usize>,
) -> (Option<IndexedLayerData>, Vec<usize>) {
    let klen = keys.len();
    let sites = layer.sites.max(1);
    let mut hits: Vec<(usize, usize, &Value)> = Vec::new();
    for (ei, e) in entries.iter().enumerate() {
        if removed.contains(&ei) { continue; }
        let Some(r) = e.get("resource").filter(|r| matches_selector(r, &layer.selector)) else { continue; };
        if let Some(pos) = extract_key(r, &layer.key_extract).and_then(|k| key_to_pos.get(k.as_str()).copied()) {
            hits.push((ei, pos, e));
        }
    }
    if hits.is_empty() { return (None, Vec::new()); }
    if !layer.sparse {
        hits.sort_by_key(|x| x.1);
        let mut seen = BTreeSet::new();
        for &(_, pos, _) in &hits { if !seen.insert(pos) { return (None, Vec::new()); } }
    }
    let hit_eidxs: Vec<usize> = hits.iter().map(|x| x.0).collect();
    let n_rows = if layer.sparse { hits.len() } else { klen };
    let mut present = if layer.sparse { Vec::new() } else { vec![false; klen] };
    let mut row_keys = if layer.sparse { Vec::with_capacity(hits.len()) } else { Vec::new() };
    let mut cols: Vec<(String, ColData)> = layer.columns.iter().map(|c| {
        let d = match c.kind.as_str() {
            "enum" => {
                let dom = col_enum_domain(c, all_tables);
                let def = c.default_value.as_ref().and_then(Value::as_str).and_then(|s| dom.iter().position(|x| x == s)).unwrap_or(0) as u16;
                ColData::Enum(vec![def; n_rows])
            }
            "int_matrix" => ColData::IntMatrix {
                vals: vec![c.default_value.as_ref().and_then(Value::as_i64).unwrap_or(0); n_rows * sites],
                col_present: if c.optional { Some(vec![false; n_rows]) } else { None },
            },
            "bool_matrix" => ColData::BoolMatrix {
                vals: vec![c.default_value.as_ref().and_then(Value::as_bool).unwrap_or(false); n_rows * sites],
                col_present: if c.optional { Some(vec![false; n_rows]) } else { None },
            },
            "int_scalar" => ColData::IntScalar(Vec::new()),
            _ => ColData::BitMask(vec![0; n_rows]),
        };
        (c.name.clone(), d)
    }).collect();

    for (r_idx, &(_, pos, entry)) in hits.iter().enumerate() {
        let slot = if layer.sparse { row_keys.push(pos); r_idx } else { present[pos] = true; pos };
        let r = entry.get("resource").unwrap_or(entry);
        let comps = get_path(r, "component").and_then(Value::as_array);
        for (ci, cdef) in layer.columns.iter().enumerate() {
            match &mut cols[ci].1 {
                ColData::Enum(vals) => {
                    let dom = col_enum_domain(cdef, all_tables);
                    if let Some(code) = cdef.path.as_deref().and_then(|p| get_path(r, p)).and_then(Value::as_str) {
                        if let Some(idx) = dom.iter().position(|x| x == code) { vals[slot] = idx as u16; }
                    }
                }
                ColData::IntMatrix { vals, col_present } => {
                    let mut found_any = false;
                    let vp = cdef.path.as_deref().unwrap_or("");
                    for s in 0..sites {
                        let c = find_site_comp(comps, cdef, s);
                        if let Some(v) = c.and_then(|x| get_path(x, vp)).and_then(|rv| to_scaled_int(rv, cdef.scale)) {
                            vals[slot * sites + s] = v; found_any = true;
                        }
                    }
                    if let Some(cp) = col_present { cp[slot] = found_any; }
                }
                ColData::BoolMatrix { vals, col_present } => {
                    let mut found_any = false;
                    let vp = cdef.path.as_deref().unwrap_or("");
                    for s in 0..sites {
                        let c = find_site_comp(comps, cdef, s);
                        if let Some(b) = c.and_then(|x| get_path(x, vp)).and_then(Value::as_bool) {
                            vals[slot * sites + s] = b; found_any = true;
                        }
                    }
                    if let Some(cp) = col_present { cp[slot] = found_any; }
                }
                ColData::IntScalar(list) => {
                    let vp = cdef.path.as_deref().unwrap_or("");
                    if let Some(v) = comps.and_then(|arr| arr.iter().find(|x| cdef.component_code.as_ref().is_none_or(|cc| {
                        get_path(x, "code.coding").and_then(Value::as_array).is_some_and(|cs| cs.iter().any(|y| y.get("code").and_then(Value::as_str) == Some(cc)))
                    }))).and_then(|x| get_path(x, vp)) {
                        list.push((slot, v.clone()));
                    }
                }
                ColData::BitMask(masks) => {
                    let mut mask = 0u32;
                    if let (Some(mp), Some(mt)) = (&cdef.path, cdef.table.as_deref().and_then(|t| all_tables.get(t))) {
                        if let Some(arr) = get_path(r, mp).and_then(Value::as_array) {
                            for it in arr {
                                if let Some(bit) = it.get("code").and_then(Value::as_str).and_then(|c| mt.get(c)).and_then(|row| row.get("bit").or(Some(row)).and_then(Value::as_u64)) {
                                    if bit < 32 { mask |= 1u32 << bit; }
                                }
                            }
                        }
                    }
                    masks[slot] = mask;
                }
            }
        }
    }

    let mut patches = Vec::new();
    for (r_idx, &(ei, pos, entry)) in hits.iter().enumerate() {
        let slot = if layer.sparse { r_idx } else { pos };
        let pred = render_layer(layer, &keys[pos], slot, &cols, shared, table_rows, all_tables);
        let df = wrap_or_diff(&layer.template, entry, &pred, ei);
        if !df.is_null() { patches.push((slot, df)); }
    }
    (Some(IndexedLayerData { id: layer.id.clone(), present, row_keys, cols, patches }), hit_eidxs)
}

#[cfg(feature = "encode")]
fn find_site_comp<'a>(comps: Option<&'a Vec<Value>>, cdef: &TableColDef, s: usize) -> Option<&'a Value> {
    let arr = comps?;
    if let Some(sc) = cdef.site_codes.get(s) {
        arr.iter().find(|x| get_path(x, "code.coding").and_then(Value::as_array).is_some_and(|cs| cs.iter().any(|y| y.get("code").and_then(Value::as_str) == Some(sc))))
    } else if let Some(cc) = &cdef.component_code {
        arr.iter().filter(|x| get_path(x, "code.coding").and_then(Value::as_array).is_some_and(|cs| cs.iter().any(|y| y.get("code").and_then(Value::as_str) == Some(cc)))).nth(s)
    } else { arr.get(s) }
}

fn reconstruct_layer(
    layer: &IndexedLayerDef, data: &IndexedLayerData, keys: &[String], orig_positions: &[usize],
    shared: &BTreeMap<String, Value>, table_rows: Option<&BTreeMap<String, Value>>,
    all_tables: &BTreeMap<String, BTreeMap<String, Value>>,
) -> Vec<Value> {
    let pmap: BTreeMap<usize, &Value> = data.patches.iter().map(|(i, v)| (*i, v)).collect();
    let mut out = Vec::new();
    if !layer.sparse {
        let mut k_ord = 0usize;
        for pos in 0..data.present.len().min(keys.len()) {
            if !data.present[pos] { continue; }
            let ei = orig_positions.get(k_ord).copied().unwrap_or(pos);
            k_ord += 1;
            let pred = render_layer(layer, &keys[pos], pos, &data.cols, shared, table_rows, all_tables);
            out.push(wrap_or_restore(&layer.template, &pred, pmap.get(&pos).copied(), ei));
        }
    } else {
        for (r_idx, &pos) in data.row_keys.iter().enumerate() {
            if let Some(k) = keys.get(pos) {
                let ei = orig_positions.get(r_idx).copied().unwrap_or(pos);
                let pred = render_layer(layer, k, r_idx, &data.cols, shared, table_rows, all_tables);
                out.push(wrap_or_restore(&layer.template, &pred, pmap.get(&r_idx).copied(), ei));
            }
        }
    }
    out
}

fn render_layer(
    layer: &IndexedLayerDef, key: &str, slot: usize, cols: &[(String, ColData)],
    shared: &BTreeMap<String, Value>, rows: Option<&BTreeMap<String, Value>>,
    all_tables: &BTreeMap<String, BTreeMap<String, Value>>,
) -> Value {
    let mut vars = shared.clone();
    vars.insert("shared".into(), Value::Object(shared.iter().map(|(k, v)| (k.clone(), v.clone())).collect()));
    vars.insert("key".into(), Value::String(key.to_owned()));
    if let Some(r) = rows.and_then(|t| t.get(key)) { vars.insert("row".into(), r.clone()); }

    let sites = layer.sites.max(1);
    let mut site_objs = vec![Map::new(); sites];
    let mut has_sites = false;
    let mut cp_m = Map::new();
    let mut sc_m = Map::new();

    for (ci, cdef) in layer.columns.iter().enumerate() {
        let Some((_, cdata)) = cols.get(ci) else { continue; };
        match cdata {
            ColData::Enum(vals) => {
                let dom = col_enum_domain(cdef, all_tables);
                let code = dom.get(vals.get(slot).copied().unwrap_or(0) as usize).cloned().unwrap_or_default();
                if let Some(vr) = cdef.table.as_deref().and_then(|t| all_tables.get(t)).and_then(|t| t.get(&code)) {
                    vars.insert(format!("{}_row", cdef.name), vr.clone());
                }
                vars.insert(format!("{}_code", cdef.name), Value::String(code.clone()));
                vars.insert(cdef.name.clone(), Value::String(code));
            }
            ColData::IntMatrix { vals, col_present } => {
                has_sites = true;
                for s in 0..sites {
                    let v = Value::Number(vals.get(slot * sites + s).copied().unwrap_or(0).into());
                    site_objs[s].insert(cdef.name.clone(), v.clone());
                    vars.insert(format!("{}_{s}", cdef.name), v);
                }
                if let Some(cp) = col_present { cp_m.insert(cdef.name.clone(), Value::Bool(cp.get(slot).copied().unwrap_or(true))); }
            }
            ColData::BoolMatrix { vals, col_present } => {
                has_sites = true;
                for s in 0..sites {
                    let v = Value::Bool(vals.get(slot * sites + s).copied().unwrap_or(false));
                    site_objs[s].insert(cdef.name.clone(), v.clone());
                    vars.insert(format!("{}_{s}", cdef.name), v);
                }
                if let Some(cp) = col_present { cp_m.insert(cdef.name.clone(), Value::Bool(cp.get(slot).copied().unwrap_or(true))); }
            }
            ColData::IntScalar(list) => {
                if let Some((_, v)) = list.iter().find(|(p, _)| *p == slot) { sc_m.insert(cdef.name.clone(), v.clone()); }
            }
            ColData::BitMask(masks) => {
                let mask = masks.get(slot).copied().unwrap_or(0);
                vars.insert(cdef.name.clone(), Value::Number(mask.into()));
                if let Some(mt) = cdef.table.as_deref().and_then(|t| all_tables.get(t)) {
                    let mut by_bit: Vec<(u64, Value)> = mt.values().filter_map(|v| v.get("bit").and_then(Value::as_u64).map(|b| (b, v.clone()))).collect();
                    by_bit.sort_by_key(|x| x.0);
                    let sel: Vec<Value> = by_bit.into_iter().filter(|(b, _)| (mask & (1u32 << *b)) != 0).map(|(_, v)| v).collect();
                    let text = if sel.is_empty() {
                        cdef.default_value.as_ref().and_then(Value::as_str).unwrap_or("").to_owned()
                    } else {
                        sel.iter().filter_map(|r| r.get("short").or_else(|| r.get("code")).and_then(Value::as_str)).collect::<Vec<_>>().join(",")
                    };
                    vars.insert(format!("{}_rows", cdef.name), Value::Array(sel));
                    vars.insert(format!("{}_text", cdef.name), Value::String(text));
                }
            }
        }
    }
    if has_sites { vars.insert("sites".into(), Value::Array(site_objs.into_iter().map(Value::Object).collect())); }
    if !cp_m.is_empty() { vars.insert("col_present".into(), Value::Object(cp_m)); }
    if !sc_m.is_empty() { vars.insert("scalars".into(), Value::Object(sc_m)); }
    render_template(&layer.template, &vars)
}
