//! Declarative view projection (`kind = 6`, no expression language), `SPEC.md` §3.6.
//!
//! A view piece holds two kinds of Pack knowledge:
//! - **Predictions** ([`Prediction`]): what a member of a resource usually is (a constant, a role
//!   reference, a copy of another member, a table lookup, the entry's index). They are not applied
//!   here: the card coder offers them as candidates in each member's context (`predict.rs`), so a
//!   wrong prediction costs a fraction of a bit and a right one about the same.
//! - **Structural steps**: indexed tables, companion entries, the entry sort, section templates.
//!   They remove whole entries or rebuild generated narrative; reconstruction ([`view_reconstruct`])
//!   is one pure function of the decoded stripped Bundle, the Pack pieces and the strip data on the
//!   card. The encoder ([`view_strip`]) removes an entry or member only when the reconstruction
//!   reproduces it.
//!
//! Decoder order (the encoder strips in the reverse order):
//! 1. indexed-table entries re-inserted, 2. companion entries re-inserted, 3. explicit entry
//! permutation undone, 4. section templates, 5. positional `fullUrl`s written back
//! (`fullUrlMode` 1).
//!
//! Entry identity (codec-wide convention): entry `i` of a Bundle is named by its `fullUrl` when it
//! has a string `fullUrl`, else by `resource:{i}`.

use crate::path::{self, token_matches, Path};
use serde::{Deserialize, Serialize};
use serde_json::{Map, Number, Value};
use std::collections::{BTreeMap, BTreeSet};

pub use crate::path::val_str;

/// A view piece (`kind = 6`): one prediction set and the structural steps of a Pack.
#[derive(Clone, Debug, Default, Serialize, Deserialize, PartialEq)]
pub struct ViewObj {
    pub id: String,
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")] pub roles: BTreeMap<String, RoleDef>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")] pub predictions: Vec<Prediction>,
    #[serde(default, skip_serializing_if = "Option::is_none", rename = "entrySort")] pub entry_sort: Option<EntrySortDef>,
    #[serde(default, skip_serializing_if = "Vec::is_empty", rename = "indexedTables")] pub indexed_tables: Vec<IndexedTableDef>,
    #[serde(default, skip_serializing_if = "Vec::is_empty", rename = "companionViews")] pub companion_views: Vec<CompanionViewDef>,
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty", rename = "sectionTemplates")] pub section_templates: BTreeMap<String, Value>,
}

impl ViewObj {
    /// Merging the view pieces of a manifest, left to right: roles per name (last wins), predictions
    /// appended, structural steps replaced when the later piece has them.
    pub fn merge_from(&mut self, other: ViewObj) {
        self.roles.extend(other.roles);
        self.predictions.extend(other.predictions);
        if other.entry_sort.is_some() { self.entry_sort = other.entry_sort; }
        if !other.indexed_tables.is_empty() { self.indexed_tables = other.indexed_tables; }
        if !other.companion_views.is_empty() { self.companion_views = other.companion_views; }
        self.section_templates.extend(other.section_templates);
    }
}

/// One prediction: member `member` (a path of member names from the resource, `meta.profile`,
/// `target.detailQuantity.unit`) of resources of type `resourceType` (`Bundle` for the card's
/// Bundle header) is usually `value`, a default spec (constant, `$ref`, `$copySelf`,
/// `$tableLookup`, `$entryIndexStr`, `$idPattern`; SPEC §3.6.8).
#[derive(Clone, Debug, Default, Serialize, Deserialize, PartialEq)]
pub struct Prediction {
    #[serde(rename = "resourceType")] pub resource_type: String,
    pub member: String,
    pub value: Value,
}

impl Prediction {
    pub fn new(rt: &str, member: &str, value: Value) -> Self { Self { resource_type: rt.into(), member: member.into(), value } }
}

/// Builder-side description of a Pack view in the retired profile form (profiles, `match`, resource
/// rules, bundle defaults). [`ViewDef::to_piece`] turns it into a [`ViewObj`]; only Packs not yet
/// written as prediction lists use it.
#[derive(Clone, Debug, Default, Serialize, Deserialize, PartialEq)]
pub struct ViewDef { pub id: String, #[serde(default)] pub profiles: Vec<ViewProfile> }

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

impl ViewDef {
    /// Mechanical conversion of a profile-form view (transitional, for Packs not yet rewritten):
    /// the structural steps of the first profile; as predictions, every slot of every resource rule
    /// of every profile (selectors other than the resource type are dropped: the coder's adaptive
    /// candidates learn which applies), `defaultMetaProfile` as `meta.profile`, `defaultIdPattern`
    /// as `$idPattern`, bundle defaults as `Bundle` predictions. Slots whose target path selects
    /// (`identifier[@type=MB]`) and specs the coder cannot compute while coding (`$nextOfType`,
    /// `$allEntriesOfType`, `$copyFromRole`, `timestampCopyFrom`) are left out.
    pub fn to_piece(&self) -> ViewObj {
        let Some(first) = self.profiles.first() else { return ViewObj { id: self.id.clone(), ..Default::default() }; };
        let mut out = ViewObj {
            id: self.id.clone(), roles: BTreeMap::new(), predictions: Vec::new(),
            entry_sort: first.entry_sort.clone(), indexed_tables: first.indexed_tables.clone(),
            companion_views: first.companion_views.clone(), section_templates: first.section_templates.clone(),
        };
        fn computable(v: &Value) -> bool {
            match v {
                Value::Array(a) => a.iter().all(computable),
                Value::Object(m) => {
                    if m.len() == 1 {
                        let k = m.keys().next().unwrap();
                        if matches!(k.as_str(), "$nextOfType" | "$allEntriesOfType" | "$copyFromRole") { return false; }
                    }
                    m.values().all(computable)
                }
                _ => true,
            }
        }
        let mut push = |p: Prediction| { if computable(&p.value) && !out.predictions.contains(&p) { out.predictions.push(p); } };
        for prof in &self.profiles {
            for (n, r) in &prof.roles { out.roles.entry(n.clone()).or_insert_with(|| r.clone()); }
            for (k, v) in &prof.bundle_defaults {
                match k.as_str() {
                    "metaProfile" => push(Prediction::new("Bundle", "meta.profile", Value::Array(vec![v.clone()]))),
                    "timestampCopyFrom" => {}
                    _ => push(Prediction::new("Bundle", k, v.clone())),
                }
            }
            for rule in &prof.resource_rules {
                let rts: Vec<&String> = rule.selector.resource_type.iter().chain(&rule.selector.resource_type_in).collect();
                for rt in rts {
                    if let Some(mp) = &rule.default_meta_profile { push(Prediction::new(rt, "meta.profile", serde_json::json!([mp]))); }
                    if let Some(pat) = &rule.default_id_pattern { push(Prediction::new(rt, "id", serde_json::json!({"$idPattern": pat}))); }
                    for (k, v) in &rule.defaults { push(Prediction::new(rt, k, v.clone())); }
                    for group in [&rule.slice_defaults, &rule.nested_defaults] {
                        for (tpath, sub) in group {
                            if tpath.contains('[') { continue; }
                            let Some(sm) = sub.as_object() else { continue; };
                            for (k, v) in sm { push(Prediction::new(rt, &format!("{tpath}.{k}"), v.clone())); }
                        }
                    }
                }
            }
        }
        out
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

/// A role names the first entry (document order) whose resource has `resourceType`.
#[derive(Clone, Debug, Default, Serialize, Deserialize, PartialEq, Eq)]
pub struct RoleDef {
    #[serde(rename = "resourceType")] pub resource_type: String,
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

/// The key of a layer row: the string `value` at `path` (selection steps allowed).
#[derive(Clone, Debug, Default, Serialize, Deserialize, PartialEq)]
pub struct KeyExtractDef { pub path: String }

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

impl TableColDef {
    /// Coded bits of a `bit_mask` column: `bits`, `0` meaning 8, at most 32.
    pub fn mask_bits(&self) -> u32 { u32::from(if self.bits == 0 { 8 } else { self.bits }).min(32) }
}

/// Unified table layer over an `IndexedTableDef`'s finite `keys[0..K]` axis.
#[derive(Clone, Debug, Default, Serialize, Deserialize, PartialEq)]
pub struct IndexedLayerDef {
    pub id: String,
    pub selector: Selector,
    #[serde(rename = "keyExtract")] pub key_extract: KeyExtractDef,
    /// `false` = dense (a presence bit per key, extra rows for repeated keys);
    /// `true` = sparse (`0..N` rows each carrying a key index).
    #[serde(default)] pub sparse: bool,
    #[serde(default)] pub sites: usize,
    #[serde(default)] pub columns: Vec<TableColDef>,
    pub template: Value,
}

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

/// Rows of one layer. Dense: `present` has one bit per key, followed by one `true` per extra row;
/// `row_keys` holds the key index of each extra row (a key that occurs more than once). Sparse:
/// `present` is empty and `row_keys` holds every row's key index. Row slots: dense key `k` uses slot
/// `k`, extra row `x` uses slot `K + x`; sparse row `r` uses slot `r`.
#[derive(Clone, Debug, Default, Serialize, Deserialize, PartialEq)]
pub struct IndexedLayerData {
    pub id: String,
    pub present: Vec<bool>,
    pub row_keys: Vec<usize>,
    pub cols: Vec<(String, ColData)>,
    /// Patch applied to every rendered row before the row's own patch (null: none).
    #[serde(default)] pub common: Value,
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
    /// `0` = the `k`-th source at `si` has its companion at `si + k + 1`; `1` = at `si + k`;
    /// `2` = explicit `(ti, si, fullUrl)` triples.
    pub mode: u8,
    pub pairs: Vec<(usize, usize, Option<String>)>,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize, PartialEq)]
pub struct ViewStripResult {
    pub stripped_doc: Value,
    /// `0` = fullUrls carried as they are; `1` = every entry had `fullUrl` `resource:{i}`;
    /// `2` = no entry had a `fullUrl`. In modes 1 and 2 the stripped document's entries carry
    /// `resource:{j}` (`j` = position in the stripped document) for the card coder only.
    pub full_url_mode: u8,
    pub entry_perm: Vec<usize>,
    pub table_data: Vec<IndexedTableData>,
    pub companion_records: Vec<CompanionRecord>,
    pub section_flags: Vec<(usize, u8)>,
    /// `(1, layer ordinal, original entry index)`: the layer ordinal counts layers over all
    /// `indexedTables` of the profile in order.
    pub stripped_positions: Vec<(u8, usize, usize)>,
}

// ---------------------------------------------------------------------------
// Lossless `structural_diff` / `apply_patch`
// ---------------------------------------------------------------------------

/// The patch sentinel keys (SPEC §3.7.4).
pub const PATCH_SENTINELS: [&str; 5] = ["$set", "$d", "$arr", "$seq", "$fold"];

pub fn has_sentinels(m: &Map<String, Value>) -> bool { m.keys().any(|k| PATCH_SENTINELS.contains(&k.as_str())) }

/// True when `v` is a patch object: it has a sentinel key, or a member that is one (recursively).
pub fn is_patchy(v: &Value) -> bool {
    v.as_object().is_some_and(|m| has_sentinels(m) || m.values().any(is_patchy))
}

pub fn canon_eq(a: &Value, b: &Value) -> bool {
    match (a, b) {
        (Value::Null, Value::Null) => true,
        (Value::Bool(x), Value::Bool(y)) => x == y,
        // Numbers are equal when their JSON text is identical (`5.50` != `5.5`, `-0` != `0`).
        (Value::Number(x), Value::Number(y)) => x.to_string() == y.to_string(),
        (Value::String(x), Value::String(y)) => x == y,
        (Value::Array(x), Value::Array(y)) => x.len() == y.len() && x.iter().zip(y).all(|(u, v)| canon_eq(u, v)),
        (Value::Object(x), Value::Object(y)) => x.len() == y.len() && x.iter().all(|(k, v)| y.get(k).is_some_and(|yv| canon_eq(v, yv))),
        _ => false,
    }
}

/// `$fold` case operations (SPEC §3.7.4): `1` upper case, `2` lower case, `3` each word's first
/// character upper and the rest lower; words are the whitespace-separated runs, whitespace kept.
pub fn fold_case(s: &str, op: u8) -> String {
    crate::vocab::fold_display(s, &crate::vocab::FoldSpec { case_op: op, flips: Vec::new(), ws: None })
}

/// The identity of an array element for `$seq` alignment: a Coding's `system|code`, a
/// CodeableConcept's first coding, a Reference's `reference`; `None` for anything else.
#[cfg(feature = "encode")]
fn elem_identity(v: &Value) -> Option<String> {
    let m = v.as_object()?;
    if let Some(c) = m.get("code").and_then(Value::as_str) {
        return Some(format!("{}|{c}", path::canonical_system(m.get("system").and_then(Value::as_str).unwrap_or(""))));
    }
    if let Some(c) = m.get("coding").and_then(Value::as_array).and_then(|a| a.first()) { return elem_identity(c).map(|k| format!("cc:{k}")); }
    m.get("reference").and_then(Value::as_str).map(|r| format!("ref:{r}"))
}

/// A patch that rebuilds `actual` from `predicted` by a `$seq` (SPEC §3.7.4): each actual element
/// is a copy of an equal predicted element (an unused one first), else a patched copy of the
/// predicted element with the same identity, else a literal.
#[cfg(feature = "encode")]
fn seq_patch(aa: &[Value], pa: &[Value]) -> Value {
    let mut used = vec![false; pa.len()];
    let mut items = Vec::with_capacity(aa.len());
    for a in aa {
        let exact = (0..pa.len()).find(|&i| !used[i] && canon_eq(a, &pa[i])).or_else(|| (0..pa.len()).find(|&i| canon_eq(a, &pa[i])));
        if let Some(i) = exact { used[i] = true; items.push(Value::Number(i.into())); continue; }
        let id = elem_identity(a);
        let keyed = id.as_ref().and_then(|k| (0..pa.len()).find(|&i| !used[i] && elem_identity(&pa[i]).as_ref() == Some(k)));
        if let Some(i) = keyed {
            used[i] = true;
            items.push(Value::Array(vec![Value::Number(i.into()), structural_diff(a, &pa[i])]));
            continue;
        }
        items.push(if a.is_object() && !a.as_object().is_some_and(has_sentinels) { a.clone() } else { serde_json::json!({"$set": a}) });
    }
    serde_json::json!({"$seq": items})
}

#[cfg(feature = "encode")]
pub fn structural_diff(actual: &Value, predicted: &Value) -> Value {
    if canon_eq(actual, predicted) { return Value::Null; }
    if let (Value::String(a), Value::String(p)) = (actual, predicted) {
        // The same text in another letter case is a `$fold`, which repeats across rows and entries.
        if let Some(op) = (1..=3u8).find(|&op| fold_case(p, op) == *a) { return serde_json::json!({"$fold": op}); }
    }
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
            // Element-wise when the elements keep their identities (a member added, dropped or
            // folded), or when at most half differ.
            let same_ids = aa.iter().zip(pa).all(|(av, pv)| canon_eq(av, pv) || (elem_identity(av).is_some() && elem_identity(av) == elem_identity(pv)));
            let member_wise = aa.iter().zip(pa).all(|(av, pv)| canon_eq(av, pv) || (av.is_object() && pv.is_object()))
                && diffs.iter().map(|d| d.to_string().len()).sum::<usize>() * 2 < Value::Array(aa.clone()).to_string().len();
            if diffs.len() * 2 <= aa.len() || same_ids || member_wise { return serde_json::json!({"$arr": diffs}); }
        }
        if !pa.is_empty() {
            // Reordered, repeated, inserted or dropped elements: rebuild from the predicted ones.
            let sq = seq_patch(aa, pa);
            if sq.to_string().len() < actual.to_string().len() { return sq; }
        }
    }
    serde_json::json!({"$set": actual})
}

pub fn apply_patch(predicted: &Value, patch: &Value) -> Value {
    if patch.is_null() { return predicted.clone(); }
    if let Value::Object(pm) = patch {
        if pm.len() == 1 {
            if let Some(v) = pm.get("$set") { return v.clone(); }
            if let Some(op) = pm.get("$fold") {
                return match (predicted, op.as_u64()) {
                    (Value::String(s), Some(k @ 1..=3)) => Value::String(fold_case(s, k as u8)),
                    _ => patch.clone(),
                };
            }
            if let Some(items) = pm.get("$seq") {
                let (Value::Array(pa), Value::Array(items)) = (predicted, items) else { return patch.clone(); };
                let at = |i: &Value| i.as_u64().and_then(|u| usize::try_from(u).ok()).and_then(|i| pa.get(i));
                let mut out = Vec::with_capacity(items.len());
                for it in items {
                    match it {
                        Value::Number(_) => { if let Some(v) = at(it) { out.push(v.clone()); } }
                        Value::Array(pair) if pair.len() == 2 && pair[0].is_number() => { if let Some(v) = at(&pair[0]) { out.push(apply_patch(v, &pair[1])); } }
                        Value::Object(o) if o.len() == 1 && o.contains_key("$set") => out.push(o["$set"].clone()),
                        other => out.push(other.clone()),
                    }
                }
                return Value::Array(out);
            }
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
// Selectors and templates
// ---------------------------------------------------------------------------

/// `when` condition on the items a path reaches (§3.7.2).
fn cond_holds(items: &[&Value], cond: &Value) -> bool {
    let one = |c: &Value| -> bool {
        match c {
            Value::String(t) => items.iter().any(|x| token_matches(x, t)),
            other => items.iter().any(|x| canon_eq(x, other)),
        }
    };
    if let Some(cm) = cond.as_object() {
        if let Some(Value::Array(a)) = cm.get("$in") { return a.iter().any(one); }
        if let Some(Value::Bool(ex)) = cm.get("$exists") { return !items.is_empty() == *ex; }
    }
    one(cond)
}

fn has_profile(res: &Value, p: &str) -> bool {
    path::items_at(res, "meta.profile").iter().filter_map(|v| v.as_str()).any(|s| s == p || s.strip_prefix(p).is_some_and(|r| r.starts_with('|')))
}

pub fn matches_selector(res: &Value, sel: &Selector) -> bool {
    let Some(obj) = res.as_object() else { return false; };
    let rt = obj.get("resourceType").and_then(Value::as_str);
    if let Some(want) = &sel.resource_type { if rt != Some(want.as_str()) { return false; } }
    if !sel.resource_type_in.is_empty() && !rt.is_some_and(|r| sel.resource_type_in.iter().any(|x| x == r)) { return false; }
    if let Some(p) = &sel.profile { if !has_profile(res, p) { return false; } }
    let has_code = |allowed: &dyn Fn(&str) -> bool| {
        path::items_at(res, "code.coding").iter().any(|c| {
            c.get("code").and_then(Value::as_str).is_some_and(allowed)
                && sel.system.as_ref().is_none_or(|s| c.get("system").and_then(Value::as_str).is_some_and(|cs| path::same_text_or_system(cs, s)))
        })
    };
    if let Some(c) = &sel.code { if !has_code(&|x| x == c) { return false; } }
    if !sel.code_in.is_empty() && !has_code(&|x| sel.code_in.iter().any(|c| c == x)) { return false; }
    for (p, cond) in &sel.when {
        let items = path::items_at(res, p);
        if !cond_holds(&items, cond) { return false; }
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
            if let Some(Value::String(sp)) = m.get("$copySource").filter(|_| m.len() == 1) {
                return vars.get("source").and_then(|s| path::value_at(s, sp)).cloned().unwrap_or(Value::Null);
            }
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

const FORMATS: [&str; 5] = ["dec1", "fmt_tenths", "dec2", "num1", "xml"];

/// Variable expression `name(.step)*(:format)?`; the steps form a path (§3.7.1) into the variable.
fn resolve_var(expr: &str, vars: &BTreeMap<String, Value>) -> Option<Value> {
    let (p, fmt) = match expr.rsplit_once(':') {
        Some((p, f)) if FORMATS.contains(&f) => (p, Some(f)),
        _ => (expr, None),
    };
    let (name, rest) = p.split_once('.').map_or((p, ""), |(n, r)| (n, r));
    let cur = var_path(vars.get(name)?, rest)?;
    match fmt {
        None => Some(cur.clone()),
        Some("dec1") | Some("fmt_tenths") => cur.as_i64().map(|n| Value::String(fmt_scaled(n, 1))),
        Some("dec2") => cur.as_i64().map(|n| Value::String(fmt_scaled(n, 2))),
        Some("num1") => cur.as_i64().and_then(|n| Number::from_f64(n as f64 / 10.0).map(Value::Number)),
        _ => Some(Value::String(xml_esc(&val_str(cur)))),
    }
}

/// Steps into a template variable: a path (§3.7.1); a step that is a decimal number indexes an
/// array the codec builds itself (`sites.2.bop`), so such expressions are walked step by step.
fn var_path<'a>(v: &'a Value, rest: &str) -> Option<&'a Value> {
    if let Some(p) = Path::parse(rest) { return path::value(v, &p); }
    let mut cur = v;
    for part in rest.split('.') {
        cur = match part.parse::<usize>() { Ok(i) => cur.as_array()?.get(i)?, Err(_) => cur.as_object()?.get(part)? };
    }
    Some(cur)
}

fn fmt_scaled(n: i64, dec: u32) -> String {
    let sc = 10u64.pow(dec);
    let (neg, abs) = (n < 0, n.unsigned_abs());
    format!("{}{}.{:0w$}", if neg { "-" } else { "" }, abs / sc, abs % sc, w = dec as usize)
}

fn xml_esc(s: &str) -> String { s.replace('&', "&amp;").replace('<', "&lt;").replace('>', "&gt;") }

#[cfg(feature = "encode")]
pub fn to_scaled_int(v: &Value, scale: i64) -> Option<i64> {
    v.as_i64().map(|i| i * scale).or_else(|| v.as_f64().map(|f| (f * scale as f64).round() as i64))
}

// ---------------------------------------------------------------------------
// Entry identity, roles, entry ranks
// ---------------------------------------------------------------------------

fn entries_of(doc: &Value) -> &[Value] { doc.get("entry").and_then(Value::as_array).map_or(&[], Vec::as_slice) }

fn entry_res(e: &Value) -> &Value { e.get("resource").unwrap_or(&Value::Null) }

fn entry_rt(e: &Value) -> Option<&str> { entry_res(e).get("resourceType").and_then(Value::as_str) }

/// Identity of entry `i`: its string `fullUrl`, else `resource:{i}`.
pub fn entry_identity(e: &Value, i: usize) -> String {
    e.get("fullUrl").and_then(Value::as_str).map_or_else(|| format!("resource:{i}"), ToOwned::to_owned)
}


/// Role name → entry index: the first entry whose resource has the role's `resourceType`.
fn resolve_roles(entries: &[Value], roles: &BTreeMap<String, RoleDef>) -> BTreeMap<String, usize> {
    roles.iter().filter_map(|(name, rd)| {
        entries.iter().position(|e| entry_rt(e) == Some(rd.resource_type.as_str())).map(|i| (name.clone(), i))
    }).collect()
}

/// Codings of `code`, then of `medicationCodeableConcept` (document order).
fn primary_codings(res: &Value) -> Vec<&Value> {
    let mut v = path::items_at(res, "code.coding");
    v.extend(path::items_at(res, "medicationCodeableConcept.coding"));
    v
}

/// `entrySort` rank (§3.6.3): the integer at `"{rt}|{system}|{code}"` for the first primary coding
/// that has such a key in `rankTable`, else at `"{rt}"`, else `999`.
pub fn entry_rank(res: &Value, rank_tbl: Option<&BTreeMap<String, Value>>) -> i64 {
    let rt = res.get("resourceType").and_then(Value::as_str).unwrap_or("");
    let Some(t) = rank_tbl else { return 999; };
    for c in primary_codings(res) {
        let sys = c.get("system").and_then(Value::as_str).unwrap_or("");
        let code = c.get("code").and_then(Value::as_str).unwrap_or("");
        if let Some(r) = t.get(&format!("{rt}|{sys}|{code}")).and_then(Value::as_i64) { return r; }
    }
    t.get(rt).and_then(Value::as_i64).unwrap_or(999)
}

/// First string value among the `datePaths` (§3.6.3).
pub fn entry_date<'a>(res: &'a Value, es: &EntrySortDef) -> &'a str {
    es.date_paths.iter().find_map(|p| path::value_at(res, p).and_then(Value::as_str)).unwrap_or("")
}

#[cfg(feature = "encode")]
pub fn entry_sort_key_mode(
    entry: &Value, es: &EntrySortDef,
    rank_tbl: Option<&BTreeMap<String, Value>>, tie_tbl: Option<&BTreeMap<String, Value>>,
    mode: u8,
) -> (i32, i64, String, i64, i64, String, String) {
    let res = entry.get("resource").unwrap_or(entry);
    let rt = res.get("resourceType").and_then(Value::as_str).unwrap_or("");
    let bucket = es.rt_buckets.get(rt).copied().unwrap_or(99);
    let rank = entry_rank(res, rank_tbl);
    let raw_date = entry_date(res, es);
    let date_pfx = es.date_prefix_len.map_or(raw_date, |n| raw_date.get(..raw_date.len().min(n)).unwrap_or(raw_date)).to_owned();
    let mut val_codings = path::items_at(res, "valueCodeableConcept.coding");
    val_codings.extend(primary_codings(res));
    let tie_coding = val_codings.iter().copied().find(|c| c.get("code").and_then(Value::as_str).is_some_and(|k| tie_tbl.is_some_and(|t| t.contains_key(k))))
        .or_else(|| val_codings.first().copied());
    let vsys = tie_coding.and_then(|x| x.get("system")).and_then(Value::as_str).unwrap_or("");
    let vcode = tie_coding.and_then(|x| x.get("code")).and_then(Value::as_str).unwrap_or("");
    let pc = primary_codings(res);
    let code = pc.first().and_then(|x| x.get("code")).and_then(Value::as_str).unwrap_or("");
    let tie = tie_tbl.and_then(|t| t.get(vcode)).and_then(Value::as_i64).unwrap_or(9999);
    let sys = pc.first().and_then(|x| x.get("system")).and_then(Value::as_str).unwrap_or("");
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

// ---------------------------------------------------------------------------
// Table keys, patch sizing
// ---------------------------------------------------------------------------

/// Table key at `path`: the text of the first item `path` reaches that the consulting table has.
pub fn table_key(res: &Value, path: &str, known: impl Fn(&str) -> bool) -> Option<String> {
    path::items_at(res, path).into_iter().map(val_str).find(|k| known(k))
}

/// Encoder: whether a table-row residual may stand in for the object itself — it is not a `$set`
/// and carries no literal text outside `$d` other than `system` URIs and element `id`s (display
/// and text cost less through the ordinary coder, which predicts them from the vocabulary).
#[cfg(feature = "encode")]
pub fn patch_pays(patch: &Value, ids: bool) -> bool {
    fn carries_text(v: &Value, ids: bool) -> bool {
        match v {
            Value::Object(m) => m.iter().any(|(k, x)| k != "$d" && ((x.is_string() && k != "system" && !(ids && k == "id")) || carries_text(x, ids))),
            Value::Array(a) => a.iter().any(|x| carries_text(x, ids)),
            _ => false,
        }
    }
    patch.is_object() && patch.get("$set").is_none() && !carries_text(patch, ids)
}

// ---------------------------------------------------------------------------
// Section templates (§3.6.6)
// ---------------------------------------------------------------------------

/// Label of a CodeableConcept: `text`, else the first coding `display`, else the first coding `code`.
fn cc_label(v: &Value) -> Option<String> {
    v.get("text").and_then(Value::as_str)
        .or_else(|| path::items_at(v, "coding").iter().find_map(|c| c.get("display").and_then(Value::as_str)))
        .or_else(|| path::items_at(v, "coding").iter().find_map(|c| c.get("code").and_then(Value::as_str)))
        .map(ToOwned::to_owned)
}

fn extract_generic_label(res: &Value, by_ref: &BTreeMap<String, &Value>, depth: u8) -> Option<String> {
    for p in ["code", "medicationCodeableConcept", "vaccineCode", "type", "substance", "category"] {
        if let Some(s) = path::items_at(res, p).iter().find_map(|v| cc_label(v)) { return Some(s); }
    }
    if depth < 4 {
        for rp in ["medicationReference.reference", "device.reference", "itemReference.reference"] {
            if let Some(r) = path::value_at(res, rp).and_then(Value::as_str) {
                if let Some(tgt) = by_ref.get(r) { if let Some(s) = extract_generic_label(tgt, by_ref, depth + 1) { return Some(s); } }
            }
        }
    }
    for sp in ["deviceName.name", "title", "name", "description"] {
        if let Some(s) = path::items_at(res, sp).iter().find_map(|v| v.as_str()) { return Some(s.to_owned()); }
    }
    None
}

fn build_ul_div(erefs: &[String], by_ref: &BTreeMap<String, &Value>) -> Option<String> {
    if erefs.is_empty() { return None; }
    let mut items = Vec::with_capacity(erefs.len());
    for r in erefs { items.push(xml_esc(&extract_generic_label(by_ref.get(r)?, by_ref, 0)?)); }
    Some(format!("<div xmlns=\"http://www.w3.org/1999/xhtml\"><ul><li>{}</li></ul></div>", items.join("</li><li>")))
}

struct SectionCtx<'a> { sys: &'a str, smap: BTreeMap<&'a str, &'a Value>, empty_pfx: Option<&'a Map<String, Value>> }

impl<'a> SectionCtx<'a> {
    fn new(tmpl: &'a BTreeMap<String, Value>) -> Option<Self> {
        let sys = tmpl.get("system").and_then(Value::as_str)?;
        let smap = tmpl.get("sections").and_then(Value::as_array)?.iter().filter_map(|s| s.get("code").and_then(Value::as_str).map(|c| (c, s))).collect();
        Some(Self { sys, smap, empty_pfx: tmpl.get("emptyTextPrefixByCode").and_then(Value::as_object) })
    }
    /// The definition of a section, and the index of its coding: the first coding of `code` with
    /// the template `system` and a defined code.
    fn def_of(&self, sec: &Value) -> Option<(usize, &'a Value)> {
        path::items_at(sec, "code.coding").iter().enumerate().find_map(|(i, c)| {
            if c.get("system").and_then(Value::as_str) != Some(self.sys) { return None; }
            self.smap.get(c.get("code").and_then(Value::as_str)?).map(|d| (i, *d))
        })
    }
}

fn section_role_index(doc: &Value, tmpl: &BTreeMap<String, Value>, roles: &BTreeMap<String, RoleDef>) -> Option<usize> {
    let role = tmpl.get("role").and_then(Value::as_str).unwrap_or("composition");
    resolve_roles(entries_of(doc), roles).get(role).copied()
}

fn identity_map(doc: &Value) -> BTreeMap<String, &Value> {
    entries_of(doc).iter().enumerate().map(|(i, e)| (entry_identity(e, i), entry_res(e))).collect()
}

fn generated(div: String) -> Value { serde_json::json!({"status": "generated", "div": div}) }

/// The section as reconstruction leaves it, given its flags and the other entries of `doc`.
fn restore_section(sec: &Value, f: u8, sc: &SectionCtx<'_>, by_ref: &BTreeMap<String, &Value>) -> Value {
    let mut sec = sec.clone();
    let def = sc.def_of(&sec);
    let Some(sm) = sec.as_object_mut() else { return sec; };
    if f & 4 != 0 {
        let erefs: Vec<String> = sm.get("entry").and_then(Value::as_array)
            .map(|a| a.iter().filter_map(|x| x.get("reference").and_then(Value::as_str).map(ToOwned::to_owned)).collect())
            .unwrap_or_default();
        if let Some(div) = build_ul_div(&erefs, by_ref) { sm.insert("text".into(), generated(div)); }
    }
    if f & 8 != 0 {
        let er = path::items_at(&Value::Object(sm.clone()), "emptyReason.coding").iter().find_map(|c| c.get("code").and_then(Value::as_str).map(ToOwned::to_owned));
        if let (Some((_, d)), Some(ep), Some(er)) = (def, sc.empty_pfx, er) {
            if let (Some(noun), Some(pfx)) = (d.get("emptyNoun").and_then(Value::as_str), ep.get(&er).and_then(Value::as_str)) {
                sm.insert("text".into(), generated(format!("<div xmlns=\"http://www.w3.org/1999/xhtml\">{pfx}{noun}</div>")));
            }
        }
    }
    if let Some((ci, d)) = def {
        if f & 1 != 0 {
            if let (Some(disp), Some(c)) = (d.get("display"), sm.get_mut("code").and_then(|c| c.get_mut("coding")).and_then(Value::as_array_mut).and_then(|a| a.get_mut(ci)).and_then(Value::as_object_mut)) {
                c.insert("display".into(), disp.clone());
            }
        }
        if f & 2 != 0 { if let Some(t) = d.get("title") { sm.insert("title".into(), t.clone()); } }
    }
    sec
}

#[cfg(feature = "encode")]
fn strip_sections(doc: &mut Value, tmpl: &BTreeMap<String, Value>, roles: &BTreeMap<String, RoleDef>) -> Vec<(usize, u8)> {
    let Some(sc) = SectionCtx::new(tmpl) else { return Vec::new(); };
    let Some(ci) = section_role_index(doc, tmpl, roles) else { return Vec::new(); };
    let snapshot = doc.clone();
    let by_ref = identity_map(&snapshot);
    let Some(secs) = doc.get_mut("entry").and_then(|e| e.get_mut(ci)).and_then(|e| e.get_mut("resource")).and_then(|r| r.get_mut("section")).and_then(Value::as_array_mut) else { return Vec::new(); };
    let mut flags = Vec::new();
    for (si, sec) in secs.iter_mut().enumerate() {
        let orig = sec.clone();
        let mut cand = orig.clone();
        let mut f = 0u8;
        if let Some(cm) = cand.as_object_mut() {
            if cm.get("text").is_some_and(|t| t.get("status").and_then(Value::as_str) == Some("generated")) { cm.remove("text"); f |= 4 | 8; }
        }
        if let Some((ci2, d)) = sc.def_of(&cand) {
            if let Some(c) = cand.get_mut("code").and_then(|c| c.get_mut("coding")).and_then(Value::as_array_mut).and_then(|a| a.get_mut(ci2)).and_then(Value::as_object_mut) {
                if d.get("display").is_some() && c.get("display") == d.get("display") { c.remove("display"); f |= 1; }
            }
            if let Some(cm) = cand.as_object_mut() {
                if d.get("title").is_some() && cm.get("title") == d.get("title") { cm.remove("title"); f |= 2; }
            }
        }
        // Keep the narrative flag that reproduces it (4: entry list, 8: empty reason), else none.
        let best = [f & !8, f & !4, f & !12].into_iter().find(|&g| {
            let mut c = cand.clone();
            if g & 12 == 0 { if let (Some(cm), Some(t)) = (c.as_object_mut(), orig.get("text")) { cm.insert("text".into(), t.clone()); } }
            canon_eq(&restore_section(&c, g, &sc, &by_ref), &orig)
        });
        let Some(g) = best else { continue; };
        if g & 12 == 0 { if let (Some(cm), Some(t)) = (cand.as_object_mut(), orig.get("text")) { cm.insert("text".into(), t.clone()); } }
        if g != 0 { *sec = cand; flags.push((si, g)); }
    }
    flags
}

fn restore_sections(doc: &mut Value, tmpl: &BTreeMap<String, Value>, roles: &BTreeMap<String, RoleDef>, flags: &[(usize, u8)]) {
    let Some(sc) = SectionCtx::new(tmpl) else { return; };
    let Some(ci) = section_role_index(doc, tmpl, roles) else { return; };
    let snapshot = doc.clone();
    let by_ref = identity_map(&snapshot);
    let Some(secs) = doc.get_mut("entry").and_then(|e| e.get_mut(ci)).and_then(|e| e.get_mut("resource")).and_then(|r| r.get_mut("section")).and_then(Value::as_array_mut) else { return; };
    for &(si, f) in flags {
        if let Some(sec) = secs.get_mut(si) { *sec = restore_section(sec, f, &sc, &by_ref); }
    }
}

// ---------------------------------------------------------------------------
// Companion views (§3.6.5)
// ---------------------------------------------------------------------------

fn companion_vars(src: &Value, cv: &CompanionViewDef, tbl: &BTreeMap<String, Value>) -> Option<BTreeMap<String, Value>> {
    let kv = table_key(src, &cv.key_path, |k| tbl.contains_key(k))?;
    let row = tbl.get(&kv)?;
    let mut vars = BTreeMap::new();
    vars.insert("source".into(), src.clone());
    vars.insert("row".into(), row.clone());
    vars.insert("key".into(), Value::String(kv));
    Some(vars)
}

fn is_companion_source(r: &Value, cv: &CompanionViewDef, tbl: &BTreeMap<String, Value>) -> bool {
    matches_selector(r, &cv.source_selector) && table_key(r, &cv.key_path, |k| tbl.contains_key(k)).is_some()
}

fn insert_companions(doc: &mut Value, cv: &CompanionViewDef, rec: &CompanionRecord, tbl: &BTreeMap<String, Value>) {
    let Some(kept) = doc.get_mut("entry").and_then(Value::as_array_mut) else { return; };
    let pairs: Vec<(usize, usize, Option<String>)> = match rec.mode {
        0 | 1 => {
            let src: Vec<usize> = kept.iter().enumerate().filter(|(_, e)| is_companion_source(entry_res(e), cv, tbl)).map(|(i, _)| i).collect();
            src.iter().enumerate().map(|(k, &si)| (if rec.mode == 0 { si + k + 1 } else { si + k }, si, None)).collect()
        }
        _ => rec.pairs.clone(),
    };
    let total = kept.len() + pairs.len();
    let mut slots: Vec<Option<Value>> = vec![None; total];
    for (ti, si, fu) in pairs {
        let Some(vars) = kept.get(si).and_then(|e| companion_vars(entry_res(e), cv, tbl)) else { continue; };
        let mut em = Map::new();
        if let Some(fu) = fu { em.insert("fullUrl".into(), Value::String(fu)); }
        em.insert("resource".into(), render_template(&cv.template, &vars));
        if ti < total && slots[ti].is_none() { slots[ti] = Some(Value::Object(em)); }
    }
    let mut it = kept.drain(..);
    for s in &mut slots { if s.is_none() { *s = it.next(); } }
    let rest: Vec<Value> = it.collect();
    *kept = slots.into_iter().flatten().chain(rest).collect();
}

#[cfg(feature = "encode")]
fn strip_companions(doc: &mut Value, profile: &ViewObj, tables: &BTreeMap<String, BTreeMap<String, Value>>) -> Vec<CompanionRecord> {
    let mut out = Vec::new();
    for (cv_idx, cv) in profile.companion_views.iter().enumerate() {
        let Some(tbl) = tables.get(&cv.table) else { continue; };
        let entries = entries_of(doc).to_vec();
        let mut by_join: BTreeMap<String, Vec<usize>> = BTreeMap::new();
        for (i, e) in entries.iter().enumerate() {
            let r = entry_res(e);
            if is_companion_source(r, cv, tbl) {
                if let Some(jv) = path::value_at(r, &cv.join_path) { by_join.entry(val_str(jv)).or_default().push(i); }
            }
        }
        let mut matched: Vec<(usize, usize, Option<String>)> = Vec::new();
        let mut used_src = BTreeSet::new();
        for (ti, e) in entries.iter().enumerate() {
            let tr = entry_res(e);
            if used_src.contains(&ti) || !matches_selector(tr, &cv.target_selector) { continue; }
            let Some(jv) = path::value_at(tr, &cv.join_path).map(val_str) else { continue; };
            let Some(cands) = by_join.get(&jv) else { continue; };
            for &si in cands {
                if used_src.contains(&si) || si == ti || matched.iter().any(|m| m.0 == si) { continue; }
                let Some(vars) = companion_vars(entry_res(&entries[si]), cv, tbl) else { continue; };
                let fu_ok = e.as_object().is_some_and(|m| m.keys().all(|k| k == "resource" || k == "fullUrl"));
                if fu_ok && canon_eq(tr, &render_template(&cv.template, &vars)) {
                    used_src.insert(si);
                    matched.push((ti, si, e.get("fullUrl").and_then(Value::as_str).map(ToOwned::to_owned)));
                    break;
                }
            }
        }
        if matched.is_empty() { continue; }
        let rem: BTreeSet<usize> = matched.iter().map(|x| x.0).collect();
        let mut after = doc.clone();
        if let Some(es) = after.get_mut("entry").and_then(Value::as_array_mut) {
            *es = es.drain(..).enumerate().filter(|(i, _)| !rem.contains(i)).map(|(_, e)| e).collect();
        }
        let explicit = CompanionRecord { cv_idx, mode: 2, pairs: matched.iter().map(|(ti, si, fu)| (*ti, *si - rem.range(..*si).count(), fu.clone())).collect() };
        // Analysis by synthesis: the cheapest record whose reconstruction reproduces the entries.
        let chosen = [0u8, 1].into_iter().map(|m| CompanionRecord { cv_idx, mode: m, pairs: Vec::new() }).chain([explicit]).find(|rec| {
            let mut t = after.clone();
            insert_companions(&mut t, cv, rec, tbl);
            canon_eq(&t, doc)
        });
        if let Some(rec) = chosen { *doc = after; out.push(rec); }
    }
    out
}

// ---------------------------------------------------------------------------
// Indexed tables (§3.6.4)
// ---------------------------------------------------------------------------

pub fn col_enum_domain(col: &TableColDef, all_tables: &BTreeMap<String, BTreeMap<String, Value>>) -> Vec<String> {
    if !col.values.is_empty() { col.values.clone() }
    else { col.table.as_deref().and_then(|t| all_tables.get(t)).map(|m| m.keys().cloned().collect()).unwrap_or_default() }
}

/// Global ordinal of layer `l` of table `t` (layers counted over all tables of the profile).
pub fn layer_ordinal(profile: &ViewObj, t: usize, l: usize) -> usize {
    profile.indexed_tables[..t].iter().map(|it| it.layers.len()).sum::<usize>() + l
}

fn wrap_entry(tmpl: &Value, pred: Value) -> Value {
    if tmpl.get("resourceType").is_some() { serde_json::json!({"resource": pred}) } else { pred }
}

/// `(slot, key index)` of every row, in row order (dense keys, then extra rows; or sparse rows).
fn layer_rows(layer: &IndexedLayerDef, data: &IndexedLayerData, klen: usize) -> Vec<(usize, usize)> {
    if layer.sparse { data.row_keys.iter().enumerate().map(|(r, &k)| (r, k)).collect() }
    else {
        let mut v: Vec<(usize, usize)> = (0..klen.min(data.present.len())).filter(|&k| data.present[k]).map(|k| (k, k)).collect();
        v.extend(data.row_keys.iter().enumerate().map(|(x, &k)| (klen + x, k)));
        v
    }
}

fn reconstruct_layer(
    layer: &IndexedLayerDef, data: &IndexedLayerData, keys: &[String],
    shared: &BTreeMap<String, Value>, table_rows: Option<&BTreeMap<String, Value>>,
    all_tables: &BTreeMap<String, BTreeMap<String, Value>>,
) -> Vec<Value> {
    let pmap: BTreeMap<usize, &Value> = data.patches.iter().map(|(i, v)| (*i, v)).collect();
    layer_rows(layer, data, keys.len()).into_iter().filter_map(|(slot, k)| {
        let key = keys.get(k)?;
        let base = wrap_entry(&layer.template, render_layer(layer, key, slot, &data.cols, shared, table_rows, all_tables));
        let base = if data.common.is_null() { base } else { apply_patch(&base, &data.common) };
        Some(pmap.get(&slot).map_or(base.clone(), |p| apply_patch(&base, p)))
    }).collect()
}

fn insert_table_entries(doc: &mut Value, profile: &ViewObj, strip: &ViewStripResult, tables: &BTreeMap<String, BTreeMap<String, Value>>) {
    if strip.table_data.is_empty() { return; }
    let mut by_ord: BTreeMap<usize, Vec<Value>> = BTreeMap::new();
    for td in &strip.table_data {
        let Some((t, it_def)) = profile.indexed_tables.iter().enumerate().find(|(_, k)| k.id == td.id) else { continue; };
        let table_rows = tables.get(&it_def.table);
        for ld in &td.layers {
            if let Some((l, ldef)) = it_def.layers.iter().enumerate().find(|(_, l)| l.id == ld.id) {
                by_ord.insert(layer_ordinal(profile, t, l), reconstruct_layer(ldef, ld, &it_def.keys, &td.shared, table_rows, tables));
            }
        }
    }
    let Some(kept) = doc.get_mut("entry").and_then(Value::as_array_mut) else { return; };
    let total = kept.len() + strip.stripped_positions.len();
    let mut slots: Vec<Option<Value>> = vec![None; total];
    let mut curs: BTreeMap<usize, usize> = BTreeMap::new();
    for &(tag, sub, pos) in &strip.stripped_positions {
        if tag != 1 || pos >= total || slots[pos].is_some() { continue; }
        let c = curs.entry(sub).or_insert(0);
        if let Some(v) = by_ord.get(&sub).and_then(|l| l.get(*c)) { slots[pos] = Some(v.clone()); *c += 1; }
    }
    let mut it = kept.drain(..);
    for s in &mut slots { if s.is_none() { *s = it.next(); } }
    let rest: Vec<Value> = it.collect();
    *kept = slots.into_iter().flatten().chain(rest).collect();
}

#[cfg(feature = "encode")]
fn extract_key(res: &Value, ke: &KeyExtractDef, key_to_pos: &BTreeMap<&str, usize>) -> Option<usize> {
    table_key(res, &ke.path, |k| key_to_pos.contains_key(k)).and_then(|k| key_to_pos.get(k.as_str()).copied())
}

#[cfg(feature = "encode")]
fn strip_tables(doc: &mut Value, profile: &ViewObj, tables: &BTreeMap<String, BTreeMap<String, Value>>, res: &mut ViewStripResult) {
    let entries = entries_of(doc).to_vec();
    if entries.is_empty() { return; }
    let mut removed = BTreeSet::new();
    for (t, it) in profile.indexed_tables.iter().enumerate() {
        let mut td = IndexedTableData { id: it.id.clone(), shared: BTreeMap::new(), layers: Vec::new() };
        let key_to_pos: BTreeMap<&str, usize> = it.keys.iter().enumerate().map(|(i, k)| (k.as_str(), i)).collect();
        for e in &entries {
            let r = entry_res(e);
            if it.layers.iter().any(|l| matches_selector(r, &l.selector)) {
                for sf in &it.shared_fields {
                    if !td.shared.contains_key(&sf.name) {
                        if let Some(v) = path::value_at(r, &sf.path) { td.shared.insert(sf.name.clone(), v.clone()); }
                    }
                }
            }
        }
        let table_rows = tables.get(&it.table);
        for (l, layer) in it.layers.iter().enumerate() {
            let Some((ld, hit_idxs)) = strip_layer(layer, &it.keys, &key_to_pos, &td.shared, table_rows, tables, &entries, &removed) else { continue; };
            // Analysis by synthesis: the layer is kept only if its rows reproduce the entries.
            let rebuilt = reconstruct_layer(layer, &ld, &it.keys, &td.shared, table_rows, tables);
            if rebuilt.len() != hit_idxs.len() || !rebuilt.iter().zip(&hit_idxs).all(|(a, &ei)| canon_eq(a, &entries[ei])) { continue; }
            let ord = layer_ordinal(profile, t, l);
            for ei in hit_idxs { removed.insert(ei); res.stripped_positions.push((1, ord, ei)); }
            td.layers.push(ld);
        }
        if !td.layers.is_empty() { res.table_data.push(td); }
    }
    if !removed.is_empty() {
        if let Some(es) = doc.get_mut("entry").and_then(Value::as_array_mut) {
            *es = es.drain(..).enumerate().filter(|(i, _)| !removed.contains(i)).map(|(_, e)| e).collect();
        }
    }
}

#[cfg(feature = "encode")]
fn comp_has_code(x: &Value, code: &str) -> bool {
    path::items_at(x, "code.coding").iter().any(|y| y.get("code").and_then(Value::as_str) == Some(code))
}

#[cfg(feature = "encode")]
fn find_site_comp<'a>(comps: &[&'a Value], cdef: &TableColDef, s: usize) -> Option<&'a Value> {
    if let Some(sc) = cdef.site_codes.get(s) { comps.iter().copied().find(|x| comp_has_code(x, sc)) }
    else if let Some(cc) = &cdef.component_code { comps.iter().copied().filter(|x| comp_has_code(x, cc)).nth(s) }
    else { comps.get(s).copied() }
}

#[cfg(feature = "encode")]
#[allow(clippy::too_many_arguments)]
fn strip_layer(
    layer: &IndexedLayerDef, keys: &[String], key_to_pos: &BTreeMap<&str, usize>,
    shared: &BTreeMap<String, Value>, table_rows: Option<&BTreeMap<String, Value>>,
    all_tables: &BTreeMap<String, BTreeMap<String, Value>>, entries: &[Value], removed: &BTreeSet<usize>,
) -> Option<(IndexedLayerData, Vec<usize>)> {
    let klen = keys.len();
    let sites = layer.sites.max(1);
    let mut hits: Vec<(usize, usize)> = Vec::new();
    for (ei, e) in entries.iter().enumerate() {
        if removed.contains(&ei) { continue; }
        let r = entry_res(e);
        if !matches_selector(r, &layer.selector) { continue; }
        if let Some(pos) = extract_key(r, &layer.key_extract, key_to_pos) { hits.push((ei, pos)); }
    }
    if hits.is_empty() { return None; }
    // Rows in row order with their slots.
    let mut rows: Vec<(usize, usize, usize)> = Vec::new(); // (slot, key, ei)
    let mut present = Vec::new();
    let mut row_keys = Vec::new();
    if layer.sparse {
        for (r, &(ei, pos)) in hits.iter().enumerate() { rows.push((r, pos, ei)); row_keys.push(pos); }
    } else {
        present = vec![false; klen];
        let mut extra = Vec::new();
        let mut by_key = hits.clone();
        by_key.sort_by_key(|x| x.1);
        for (ei, pos) in by_key {
            if present[pos] { extra.push((ei, pos)); } else { present[pos] = true; rows.push((pos, pos, ei)); }
        }
        for (x, (ei, pos)) in extra.into_iter().enumerate() { rows.push((klen + x, pos, ei)); row_keys.push(pos); present.push(true); }
    }
    let n_rows = if layer.sparse { rows.len() } else { present.len() };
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

    for &(slot, _, ei) in &rows {
        let r = entry_res(&entries[ei]);
        let comps = path::items_at(r, "component");
        for (ci, cdef) in layer.columns.iter().enumerate() {
            match &mut cols[ci].1 {
                ColData::Enum(vals) => {
                    let dom = col_enum_domain(cdef, all_tables);
                    if let Some(code) = cdef.path.as_deref().and_then(|p| table_key(r, p, |k| dom.iter().any(|x| x == k))) {
                        if let Some(idx) = dom.iter().position(|x| *x == code) { vals[slot] = idx as u16; }
                    }
                }
                ColData::IntMatrix { vals, col_present } => {
                    let mut found_any = false;
                    let vp = cdef.path.as_deref().unwrap_or("");
                    for s in 0..sites {
                        if let Some(v) = find_site_comp(&comps, cdef, s).and_then(|x| path::value_at(x, vp)).and_then(|rv| to_scaled_int(rv, cdef.scale)) {
                            vals[slot * sites + s] = v; found_any = true;
                        }
                    }
                    if let Some(cp) = col_present { cp[slot] = found_any; }
                }
                ColData::BoolMatrix { vals, col_present } => {
                    let mut found_any = false;
                    let vp = cdef.path.as_deref().unwrap_or("");
                    for s in 0..sites {
                        if let Some(b) = find_site_comp(&comps, cdef, s).and_then(|x| path::value_at(x, vp)).and_then(Value::as_bool) {
                            vals[slot * sites + s] = b; found_any = true;
                        }
                    }
                    if let Some(cp) = col_present { cp[slot] = found_any; }
                }
                ColData::IntScalar(list) => {
                    let vp = cdef.path.as_deref().unwrap_or("");
                    let comp = comps.iter().copied().find(|x| cdef.component_code.as_ref().is_none_or(|cc| comp_has_code(x, cc)));
                    if let Some(v) = comp.and_then(|x| path::value_at(x, vp)) { list.push((slot, v.clone())); }
                }
                ColData::BitMask(masks) => {
                    let mut mask = 0u32;
                    let nb = cdef.mask_bits();
                    if let (Some(mp), Some(mt)) = (&cdef.path, cdef.table.as_deref().and_then(|t| all_tables.get(t))) {
                        for it in path::items_at(r, mp) {
                            if let Some(bit) = it.get("code").and_then(Value::as_str).and_then(|c| mt.get(c)).and_then(|row| row.get("bit")).and_then(Value::as_u64) {
                                if bit < u64::from(nb) { mask |= 1u32 << bit; }
                            }
                        }
                    }
                    masks[slot] = mask;
                }
            }
        }
    }

    let preds: Vec<Value> = rows.iter().map(|&(slot, pos, _)| wrap_entry(&layer.template, render_layer(layer, &keys[pos], slot, &cols, shared, table_rows, all_tables))).collect();
    // A deviation every row shares (a dropped display, an added member) is sent once, as the
    // layer's common patch; each row's patch then holds only what is its own.
    let diffs: Vec<Value> = rows.iter().zip(&preds).map(|(&(_, _, ei), pred)| structural_diff(&entries[ei], pred)).collect();
    let common = if rows.len() >= 2 { common_patch(&diffs) } else { Value::Null };
    let mut patches = Vec::new();
    for (&(slot, _, ei), pred) in rows.iter().zip(&preds) {
        let df = if common.is_null() { structural_diff(&entries[ei], pred) } else { structural_diff(&entries[ei], &apply_patch(pred, &common)) };
        if !df.is_null() { patches.push((slot, df)); }
    }
    patches.sort_by_key(|x| x.0);
    let hit_eidxs = rows.iter().map(|x| x.2).collect();
    Some((IndexedLayerData { id: layer.id.clone(), present, row_keys, cols, common, patches }, hit_eidxs))
}

/// The part of a set of patches they all share: the patch itself when all are equal; for plain
/// objects (no sentinel keys) the members all have, each reduced the same way; else null.
#[cfg(feature = "encode")]
fn common_patch(ps: &[Value]) -> Value {
    let Some(first) = ps.first() else { return Value::Null; };
    if ps.iter().all(|p| canon_eq(p, first)) { return first.clone(); }
    let plain = |v: &Value| v.as_object().is_some_and(|m| !m.keys().any(|k| k.starts_with('$')));
    if !ps.iter().all(plain) { return Value::Null; }
    let mut out = Map::new();
    for k in first.as_object().unwrap().keys() {
        let subs: Option<Vec<Value>> = ps.iter().map(|p| p.get(k).cloned()).collect();
        if let Some(subs) = subs {
            let c = common_patch(&subs);
            if !c.is_null() { out.insert(k.clone(), c); }
        }
    }
    if out.is_empty() { Value::Null } else { Value::Object(out) }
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
                    let nb = u64::from(cdef.mask_bits());
                    let mut by_bit: Vec<(u64, Value)> = mt.values().filter_map(|v| v.get("bit").and_then(Value::as_u64).filter(|&b| b < nb).map(|b| (b, v.clone()))).collect();
                    by_bit.sort_by_key(|x| x.0);
                    let sel: Vec<Value> = by_bit.into_iter().filter(|(b, _)| (mask >> *b) & 1 != 0).map(|(_, v)| v).collect();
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

// ---------------------------------------------------------------------------
// Full-URL form
// ---------------------------------------------------------------------------

#[cfg(feature = "encode")]
fn full_url_mode(doc: &Value) -> u8 {
    let es = entries_of(doc);
    if es.is_empty() { return 0; }
    if es.iter().enumerate().all(|(i, e)| e.get("fullUrl").and_then(Value::as_str) == Some(format!("resource:{i}").as_str())) { return 1; }
    if es.iter().all(|e| e.get("fullUrl").is_none()) { return 2; }
    0
}

/// Encoder: does any `reference` string in `v` name `resource:{n}` with `n >= first`?
#[cfg(feature = "encode")]
fn any_ref_at_or_after(v: &Value, first: usize, found: &mut bool) {
    if *found { return; }
    match v {
        Value::Object(m) => for (k, x) in m {
            if k == "reference" {
                if let Some(n) = x.as_str().and_then(|s| s.strip_prefix("resource:")).and_then(|d| d.parse::<usize>().ok()) {
                    if n >= first { *found = true; return; }
                }
            }
            any_ref_at_or_after(x, first, found);
        },
        Value::Array(a) => for x in a { any_ref_at_or_after(x, first, found); },
        _ => {}
    }
}

fn set_full_urls(doc: &mut Value, present: bool) {
    if let Some(es) = doc.get_mut("entry").and_then(Value::as_array_mut) {
        for (i, e) in es.iter_mut().enumerate() {
            if let Some(m) = e.as_object_mut() {
                if present { m.insert("fullUrl".into(), Value::String(format!("resource:{i}"))); } else { m.remove("fullUrl"); }
            }
        }
    }
}

// ---------------------------------------------------------------------------
// view_strip / view_reconstruct
// ---------------------------------------------------------------------------

/// Encoder: the strip data and stripped Bundle for `doc`. Each step removes only what the matching
/// reconstruction step reproduces; as a backstop, a strip whose full reconstruction is not
/// `canon_eq` to `doc` is replaced by the empty strip (nothing removed).
#[cfg(feature = "encode")]
pub fn view_strip(doc: &Value, view: &ViewObj, tables: &BTreeMap<String, BTreeMap<String, Value>>) -> ViewStripResult {
    let none = ViewStripResult { stripped_doc: doc.clone(), ..Default::default() };
    let mut w = doc.clone();
    let mut res = ViewStripResult::default();

    // 5 → 4. Positional full-URL forms are dropped; identity is the position.
    res.full_url_mode = full_url_mode(&w);
    if res.full_url_mode != 0 { set_full_urls(&mut w, false); }
    // 4. Section templates.
    if !view.section_templates.is_empty() { res.section_flags = strip_sections(&mut w, &view.section_templates, &view.roles); }
    // The entries before any is moved or removed: entry `i` here is entry `i` of the Bundle.
    let pre_entries: Vec<Value> = if res.full_url_mode != 0 { entries_of(&w).to_vec() } else { Vec::new() };
    // 3. Explicit entry permutation (small Bundles; larger sorted Bundles use the card's order modes).
    if let Some(es) = view.entry_sort.as_ref().filter(|e| e.enabled) {
        if let Some(entries) = w.get_mut("entry").and_then(Value::as_array_mut) {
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
    // 2. Companion entries.
    res.companion_records = strip_companions(&mut w, view, tables);
    // 1. Indexed-table entries.
    strip_tables(&mut w, view, tables, &mut res);
    // For the card coder: each remaining entry carries its identity in the Bundle, `resource:{i}`
    // with `i` its final position (SPEC §4.5), so references fold across removed entries. Found by
    // matching the remaining entries, in order, against the entries before steps 3–1 (permuted);
    // a mismatch (identical entries) only costs bits: reconstruction drops these fullUrls.
    if res.full_url_mode != 0 {
        let order: Vec<usize> = if res.entry_perm.is_empty() { (0..pre_entries.len()).collect() } else { res.entry_perm.clone() };
        let mut origs: Vec<usize> = Vec::new();
        let mut k = 0usize;
        for (j, e) in entries_of(&w).iter().enumerate() {
            let hit = order.iter().skip(k).position(|&o| pre_entries.get(o).is_some_and(|p| canon_eq(p, e)));
            origs.push(match hit { Some(d) => { let o = order[k + d]; k += d + 1; o } None => j });
        }
        // Positions alone (`resource:{j}`, free to code) when no reference names an entry at or
        // after the first one whose position moved; the identities cost a gap per removed entry.
        let first_moved = origs.iter().enumerate().position(|(j, &o)| o != j).unwrap_or(usize::MAX);
        let mut refs_after = false;
        if first_moved != usize::MAX { any_ref_at_or_after(&w, first_moved, &mut refs_after); }
        if let Some(es) = w.get_mut("entry").and_then(Value::as_array_mut) {
            for (j, e) in es.iter_mut().enumerate() {
                let id = if refs_after { origs[j] } else { j };
                if let Some(m) = e.as_object_mut() { m.insert("fullUrl".into(), Value::String(format!("resource:{id}"))); }
            }
        }
    }
    res.stripped_doc = w;

    if !canon_eq(&view_reconstruct(&res, view, tables), doc) { return none; }
    res
}

/// Decoder: the Bundle from the decoded stripped Bundle and strip data (§3.6.10).
pub fn view_reconstruct(strip: &ViewStripResult, view: &ViewObj, tables: &BTreeMap<String, BTreeMap<String, Value>>) -> Value {
    let mut doc = strip.stripped_doc.clone();
    if strip.full_url_mode != 0 { set_full_urls(&mut doc, false); }

    // 1. Indexed-table entries.
    insert_table_entries(&mut doc, view, strip, tables);
    // 2. Companion entries (records in reverse order).
    for rec in strip.companion_records.iter().rev() {
        let Some(cv) = view.companion_views.get(rec.cv_idx) else { continue; };
        let Some(tbl) = tables.get(&cv.table) else { continue; };
        insert_companions(&mut doc, cv, rec, tbl);
    }
    // 3. Explicit permutation.
    if !strip.entry_perm.is_empty() {
        if let Some(es) = doc.get_mut("entry").and_then(Value::as_array_mut) {
            if strip.entry_perm.len() == es.len() {
                let mut orig = vec![Value::Null; es.len()];
                for (si, &oi) in strip.entry_perm.iter().enumerate() { if oi < orig.len() { orig[oi] = es[si].clone(); } }
                *es = orig;
            }
        }
    }
    // 4. Section templates.
    if !strip.section_flags.is_empty() { restore_sections(&mut doc, &view.section_templates, &view.roles, &strip.section_flags); }
    // 5. Positional fullUrls.
    if strip.full_url_mode == 1 { set_full_urls(&mut doc, true); }
    doc
}


#[cfg(all(test, feature = "encode"))]
mod tests {
    use super::*;
    use serde_json::json;

    fn tables() -> BTreeMap<String, BTreeMap<String, Value>> { BTreeMap::new() }

    fn profile(_rules: Vec<()>) -> ViewObj {
        let mut roles = BTreeMap::new();
        for (n, t) in [("patient", "Patient"), ("coverage", "Coverage"), ("organization", "Organization")] {
            roles.insert(n.into(), RoleDef { resource_type: t.into() });
        }
        ViewObj { id: "p".into(), roles, ..Default::default() }
    }

    fn rt(doc: &Value, view: &ViewObj) -> ViewStripResult {
        let s = view_strip(doc, view, &tables());
        assert!(canon_eq(&view_reconstruct(&s, view, &tables()), doc));
        s
    }

    #[test]
    fn dense_layer_keeps_repeated_keys_as_extra_rows() {
        let layer = IndexedLayerDef {
            id: "l".into(),
            selector: Selector { resource_type: Some("Observation".into()), ..Default::default() },
            key_extract: KeyExtractDef { path: "bodySite.coding[@system=urn:teeth].code".into() },
            sparse: false, sites: 0, columns: vec![],
            template: json!({"resourceType": "Observation", "bodySite": {"coding": [{"system": "urn:teeth", "code": "{{key}}"}]}}),
        };
        let it = IndexedTableDef { id: "t".into(), table: "none".into(), keys: vec!["1".into(), "2".into()], shared_fields: vec![], layers: vec![layer] };
        let mut prof = profile(vec![]);
        prof.indexed_tables = vec![it];
        let ob = |k: &str| json!({"resource": {"resourceType": "Observation", "bodySite": {"coding": [{"system": "urn:teeth", "code": k}]}}});
        let doc = json!({"resourceType": "Bundle", "entry": [{"resource": {"resourceType": "Patient"}}, ob("2"), ob("1"), ob("2")]});
        let s = rt(&doc, &prof);
        assert_eq!(s.stripped_doc["entry"].as_array().unwrap().len(), 1);
        assert_eq!(s.table_data[0].layers[0].row_keys, vec![1]);
    }

    #[test]
    fn a_deviation_every_row_shares_is_sent_once() {
        // H4: every row drops the template's `display`; the layer's common patch carries that once
        // and the rows carry only their own `id`.
        let layer = IndexedLayerDef {
            id: "l".into(),
            selector: Selector { resource_type: Some("Observation".into()), ..Default::default() },
            key_extract: KeyExtractDef { path: "kk".into() },
            sparse: false, sites: 0, columns: vec![],
            template: json!({"resourceType": "Observation", "kk": "{{key}}", "code": {"coding": [{"system": "http://loinc.org", "code": "8867-4", "display": "Heart rate"}]}}),
        };
        let it = IndexedTableDef { id: "t".into(), table: "none".into(), keys: (1..=3).map(|k| k.to_string()).collect(), shared_fields: vec![], layers: vec![layer] };
        let mut prof = profile(vec![]);
        prof.indexed_tables = vec![it];
        let ob = |k: u32| json!({"resource": {"resourceType": "Observation", "id": format!("o{k}"), "kk": k.to_string(), "code": {"coding": [{"system": "http://loinc.org", "code": "8867-4"}]}}});
        let doc = json!({"resourceType": "Bundle", "entry": [ob(1), ob(2), ob(3)]});
        let s = rt(&doc, &prof);
        let ld = &s.table_data[0].layers[0];
        assert_eq!(ld.common, json!({"resource": {"code": {"coding": {"$arr": [[0, {"$d": ["display"]}]]}}}}));
        assert!(ld.patches.iter().all(|(_, p)| p.get("resource").and_then(|r| r.as_object()).is_some_and(|m| m.len() == 1 && m.contains_key("id"))));
    }

    #[test]
    fn fold_and_seq_patches_round_trip() {
        let c = |s: &str, code: &str, d: &str| json!({"system": s, "code": code, "display": d});
        let (a, b, l) = (c("http://snomed.info/sct", "1", "Tooth one"), c("urn:ex:fdi", "18", "18"), c("urn:local", "x", "Local"));
        let pred = json!({"text": "Tooth one", "coding": [a.clone(), b.clone()]});
        let upper = |v: &Value| { let mut v = v.clone(); v["display"] = json!(v["display"].as_str().unwrap().to_uppercase()); v };
        for actual in [
            json!({"text": "TOOTH ONE", "coding": [upper(&a), upper(&b)]}),
            json!({"text": "Tooth one", "coding": [b.clone(), a.clone()]}),
            json!({"text": "Tooth one", "coding": [a.clone(), b.clone(), a.clone()]}),
            json!({"text": "Tooth one", "coding": [l.clone(), a.clone(), b.clone()]}),
            json!({"text": "Tooth one", "coding": [upper(&b), a.clone()]}),
            json!({"text": "Tooth one", "coding": [b.clone()]}),
            json!({"text": "Tooth one", "coding": [7, "x", [0, 1], {"$set": 1}]}),
            json!({"text": {"$fold": 1}, "coding": []}),
            json!("plain"),
        ] {
            let p = structural_diff(&actual, &pred);
            assert!(canon_eq(&apply_patch(&pred, &p), &actual), "{actual} via {p}");
        }
        // The shared deviations are position-free and small.
        assert_eq!(structural_diff(&json!({"coding": [b.clone(), a.clone()]}), &json!({"coding": [a.clone(), b.clone()]})), json!({"coding": {"$seq": [1, 0]}}));
        assert_eq!(structural_diff(&json!("TOOTH ONE"), &json!("Tooth one")), json!({"$fold": 1}));
        assert_eq!(apply_patch(&json!("tooth one"), &json!({"$fold": 3})), json!("Tooth One"));
        assert_eq!(apply_patch(&json!(5), &json!({"$fold": 1})), json!({"$fold": 1}), "a $fold on a non-string is the patch itself");
    }

    #[test]
    fn selectors_and_selections_see_code_system_aliases() {
        let res = json!({"resourceType": "Observation", "code": {"coding": [{"system": "urn:oid:2.16.840.1.113883.6.1", "code": "8867-4"}]}});
        let sel = Selector { resource_type: Some("Observation".into()), system: Some("http://loinc.org".into()), code: Some("8867-4".into()), ..Default::default() };
        assert!(!matches_selector(&res, &sel), "without the manifest's aliases an OID is another system");
        let _scope = path::AliasScope::new([("urn:oid:2.16.840.1.113883.6.1".to_string(), "http://loinc.org".to_string())].into_iter().collect());
        assert!(matches_selector(&res, &sel));
        assert_eq!(path::value_at(&res, "code.coding[@system=http://loinc.org].code"), Some(&json!("8867-4")));
        assert!(path::token_matches(&res["code"], "http://loinc.org|8867-4"));
    }

    #[test]
    fn table_ordinals_do_not_depend_on_absent_tables() {
        // L3: the second table's layer is numbered over all declared layers, so an absent first
        // table does not shift it.
        let mk = |id: &str, rt: &str| IndexedTableDef { id: id.into(), table: "none".into(), keys: vec!["k".into()], shared_fields: vec![], layers: vec![IndexedLayerDef {
            id: format!("{id}l"), selector: Selector { resource_type: Some(rt.into()), ..Default::default() },
            key_extract: KeyExtractDef { path: "kk".into() }, sparse: true, sites: 0, columns: vec![],
            template: json!({"resourceType": rt, "kk": "{{key}}"}) }] };
        let mut prof = profile(vec![]);
        prof.indexed_tables = vec![mk("a", "Device"), mk("b", "Observation")];
        let doc = json!({"resourceType": "Bundle", "entry": [{"resource": {"resourceType": "Patient"}}, {"resource": {"resourceType": "Observation", "kk": "k"}}]});
        let s = rt(&doc, &prof);
        assert_eq!(s.stripped_positions, vec![(1, 1, 1)]);
    }

    #[test]
    fn bit_mask_rows_beyond_coded_bits_never_render() {
        // L4: a table row with `bit` 40 neither sets a bit nor renders.
        let mut t = tables();
        t.insert("m".into(), [("a".to_string(), json!({"bit": 0, "code": "a"})), ("z".to_string(), json!({"bit": 40, "code": "z"}))].into_iter().collect());
        let col = TableColDef { name: "mask".into(), kind: "bit_mask".into(), path: Some("valueCodeableConcept.coding".into()), table: Some("m".into()), bits: 8, scale: 1, ..Default::default() };
        let layer = IndexedLayerDef {
            id: "l".into(), selector: Selector { resource_type: Some("Observation".into()), ..Default::default() },
            key_extract: KeyExtractDef { path: "kk".into() }, sparse: true, sites: 0, columns: vec![col],
            template: json!({"resourceType": "Observation", "kk": "{{key}}", "valueCodeableConcept": {"coding": [{"$forEach": {"in": "mask_rows", "body": {"code": "{{item.code}}"}}}]}}),
        };
        let mut prof = profile(vec![]);
        prof.indexed_tables = vec![IndexedTableDef { id: "t".into(), table: "none".into(), keys: vec!["k".into()], shared_fields: vec![], layers: vec![layer] }];
        let doc = json!({"resourceType": "Bundle", "entry": [{"resource": {"resourceType": "Observation", "kk": "k", "valueCodeableConcept": {"coding": [{"code": "a"}, {"code": "z"}]}}}]});
        let s = view_strip(&doc, &prof, &t);
        assert!(canon_eq(&view_reconstruct(&s, &prof, &t), &doc));
        if let Some(ColData::BitMask(m)) = s.table_data.first().map(|td| &td.layers[0].cols[0].1) { assert_eq!(m, &vec![1]); }
    }
}
