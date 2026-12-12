//! Pack predictions as candidates inside the card coder (SPEC §3.6.8).
//!
//! A Pack's view lists predictions: member `member` of resources of type `resourceType` is usually
//! `value`. When the schema walker codes that member in that context, every prediction for it is
//! a candidate of one adaptive model, next to an escape:
//! - a hit is the candidate's index; the member is the candidate's value;
//! - a miss is the escape; the member is then coded exactly as it is without the Pack.
//!
//! Candidates are computed from what both sides hold when the member is coded (the Pass-1 view of
//! the resource so far, the entry types of the card's Bundle, the tables). Two values are not
//! known until the Bundle is finished, so a candidate names them by a slot that `finalize` fills:
//! - [`ENTRY_IDX_SLOT`]: the position of the entry that holds this resource in the coded Bundle;
//! - [`role_slot`]: the identity of the first entry of the coded Bundle whose resource has a given
//!   type (its `fullUrl`, else `resource:{i}`).
//!
//! The encoder chooses a hit only when the candidate, with its slots filled as `finalize` will
//! fill them, equals its input member; it never needs a search to keep a card from growing.

use crate::path;
use crate::view::{render_template, table_key, val_str, ViewObj};
use serde_json::{Map, Value};
use std::collections::{BTreeMap, BTreeSet};

/// Encoder only: the member that carries an entry resource's input position into the schema walker
/// (removed there, never coded).
pub(crate) const ENTRY_MARK: &str = "\x1F\x0Centry";

/// The position of the entry holding this resource in the coded Bundle (filled by `finalize`).
pub(crate) const ENTRY_IDX_SLOT: &str = "\x1F\x0B\x1F\x03";

/// The identity of the first entry of the coded Bundle whose resource has type `rt` (filled by
/// `finalize`).
pub(crate) fn role_slot(rt: &str) -> String { format!("\x1F\x0A{rt}\x1F\x03") }

/// Candidates per member context: `(resourceType, parent path)` → the member names (JSON names)
/// and, for each, its context number. Context `c` has the prediction specs `specs[c]`, in Pack
/// order, without repeats.
#[derive(Clone, Debug, Default)]
pub(crate) struct PredIndex {
    by_group: BTreeMap<(String, String), Vec<(String, usize)>>,
    pub(crate) specs: Vec<Vec<Value>>,
    /// Role name → resource type.
    roles: BTreeMap<String, String>,
}

impl PredIndex {
    pub(crate) fn compile(view: Option<&ViewObj>) -> Self {
        let mut out = Self::default();
        let Some(v) = view else { return out; };
        out.roles = v.roles.iter().map(|(n, r)| (n.clone(), r.resource_type.clone())).collect();
        for p in &v.predictions {
            if !spec_supported(&p.value) { continue; }
            let (parent, name) = match p.member.rsplit_once('.') { Some((a, b)) => (a.to_owned(), b.to_owned()), None => (String::new(), p.member.clone()) };
            let grp = out.by_group.entry((p.resource_type.clone(), parent)).or_default();
            let c = match grp.iter().find(|(n, _)| *n == name) {
                Some(&(_, c)) => c,
                None => { out.specs.push(Vec::new()); let c = out.specs.len() - 1; grp.push((name, c)); c }
            };
            if !out.specs[c].contains(&p.value) { out.specs[c].push(p.value.clone()); }
        }
        out
    }

    pub(crate) fn is_empty(&self) -> bool { self.by_group.is_empty() }

    /// The member contexts of objects at `parent` (`""`: the resource) inside resources of type `rt`.
    pub(crate) fn group(&self, rt: &str, parent: &str) -> Option<&[(String, usize)]> {
        self.by_group.get(&(rt.to_owned(), parent.to_owned())).map(Vec::as_slice)
    }

    pub(crate) fn has_rt(&self, rt: &str) -> bool { self.by_group.keys().any(|(r, _)| r == rt) }
}

/// Whether the coder can compute a spec while coding (SPEC §3.6.8 operators it supports).
pub fn spec_supported(spec: &Value) -> bool {
    match spec {
        Value::Array(a) => a.iter().all(spec_supported),
        Value::Object(m) => {
            if m.len() == 1 {
                let (k, _) = m.iter().next().expect("one member");
                if k.starts_with('$') {
                    return matches!(k.as_str(), "$ref" | "$copySelf" | "$tableLookup" | "$entryIndexStr" | "$idPattern");
                }
            }
            m.values().all(spec_supported)
        }
        _ => true,
    }
}

/// What a candidate may read besides the resource itself.
pub(crate) struct PredEnv<'a> {
    pub(crate) idx: &'a PredIndex,
    /// The resource types of the card's Bundle entries (known before any resource is coded).
    pub(crate) entry_types: &'a BTreeSet<String>,
    pub(crate) tables: &'a BTreeMap<String, BTreeMap<String, Value>>,
    /// The resource is an entry of the card's Bundle (it has an entry position).
    pub(crate) entry_row: bool,
}

/// The candidate value of `spec` for resource `res` (its Pass-1 view so far); `None` when it does
/// not resolve. Run identically by both sides.
pub(crate) fn resolve(spec: &Value, res: &Value, env: &PredEnv<'_>) -> Option<Value> {
    match spec {
        Value::Array(a) => a.iter().map(|x| resolve(x, res, env)).collect::<Option<Vec<_>>>().map(Value::Array),
        Value::Object(m) => {
            if m.len() == 1 {
                let (op, arg) = m.iter().next().expect("one member");
                match op.as_str() {
                    "$ref" => {
                        let rt = env.idx.roles.get(arg.as_str()?)?;
                        if !env.entry_types.contains(rt) { return None; }
                        let mut o = Map::new();
                        o.insert("reference".into(), Value::String(role_slot(rt)));
                        return Some(Value::Object(o));
                    }
                    "$copySelf" => return path::value_at(res, arg.as_str()?).cloned(),
                    "$tableLookup" => {
                        let tbl = env.tables.get(arg.get("table")?.as_str()?)?;
                        let row = tbl.get(&table_key(res, arg.get("keyPath")?.as_str()?, |k| tbl.contains_key(k))?)?;
                        return match arg.get("field").and_then(Value::as_str) { None => Some(row.clone()), Some(f) => path::value_at(row, f).cloned() };
                    }
                    "$entryIndexStr" => return env.entry_row.then(|| Value::String(ENTRY_IDX_SLOT.to_owned())),
                    "$idPattern" => {
                        if !env.entry_row { return None; }
                        let vars = BTreeMap::from([("entry_idx".to_owned(), Value::String(ENTRY_IDX_SLOT.to_owned()))]);
                        return Some(Value::String(val_str(&render_template(arg, &vars))));
                    }
                    o if o.starts_with('$') => return None,
                    _ => {}
                }
            }
            m.iter().map(|(k, x)| resolve(x, res, env).map(|r| (k.clone(), r))).collect::<Option<Map<_, _>>>().map(Value::Object)
        }
        _ => Some(spec.clone()),
    }
}

/// Fills the prediction slots in the strings of `v`: [`ENTRY_IDX_SLOT`] by `entry_idx` (left as is
/// when `None`), each [`role_slot`] by `role_id(rt)` (`""` when the type has no entry). One
/// function for `finalize` and for the encoder's hit test.
pub(crate) fn fill_slots(v: &mut Value, entry_idx: Option<usize>, role_id: &dyn Fn(&str) -> Option<String>) {
    match v {
        Value::String(s) => {
            if !s.as_bytes().windows(2).any(|w| w[0] == 0x1F && (w[1] == 0x0A || w[1] == 0x0B)) { return; }
            let mut out = String::with_capacity(s.len());
            let mut rest: &str = s;
            while let Some(p) = rest.find('\x1F') {
                out.push_str(&rest[..p]);
                let tail = &rest[p..];
                if let (Some(i), true) = (entry_idx, tail.starts_with(ENTRY_IDX_SLOT)) {
                    out.push_str(&i.to_string());
                    rest = &tail[ENTRY_IDX_SLOT.len()..];
                } else if let Some(body) = tail.strip_prefix("\x1F\x0A") {
                    match body.find("\x1F\x03") {
                        Some(e) => { out.push_str(&role_id(&body[..e]).unwrap_or_default()); rest = &body[e + 2..]; }
                        None => { out.push_str(tail); rest = ""; }
                    }
                } else {
                    out.push('\x1F');
                    rest = &tail[1..];
                }
            }
            out.push_str(rest);
            *s = out;
        }
        Value::Array(a) => for x in a { fill_slots(x, entry_idx, role_id); },
        Value::Object(m) => for x in m.values_mut() { fill_slots(x, entry_idx, role_id); },
        _ => {}
    }
}

/// Fills the prediction slots of a coded Bundle (after Canonical Order, before deferred identities):
/// each entry's resource gets its own position, and role slots the identity of the first entry of
/// the role's type.
pub(crate) fn fill_bundle_slots(bundle: &mut Value) {
    let Some(es) = bundle.get_mut("entry").and_then(Value::as_array_mut) else { return; };
    let ids: Vec<(Option<String>, String)> = es.iter().enumerate().map(|(i, e)| (
        e.get("resource").and_then(|r| r.get("resourceType")).and_then(Value::as_str).map(ToOwned::to_owned),
        e.get("fullUrl").and_then(Value::as_str).map_or_else(|| format!("resource:{i}"), ToOwned::to_owned),
    )).collect();
    let role_id = |rt: &str| ids.iter().find(|(t, _)| t.as_deref() == Some(rt)).map(|(_, id)| id.clone());
    for (i, e) in es.iter_mut().enumerate() {
        if let Some(r) = e.get_mut("resource") { fill_slots(r, Some(i), &role_id); }
    }
}
