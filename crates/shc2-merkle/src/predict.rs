//! A Pack supplies pure candidate values for present FHIR members. Pass 1 resolves
//! them in schema context on both sides. The encoder compares exact values after
//! substitution. A hit omits the ordinary value, an escape uses the normal coder.
//! Bundle positions and reference identities are bound after order restoration.

use crate::engine::Pools;
use crate::path;
use crate::range::{AdaptiveModel, Wire};
use crate::schema::FhirElemDef;
use crate::view::{entry_identity, table_key, ViewObj};
use crate::{Error, Result};
use serde_json::{Map, Value};
use std::collections::{BTreeMap, BTreeSet};

/// Maximum per element, across all its choice types. Later alternatives are ignored.
pub(crate) const MAX_CANDIDATES: usize = 64;

/// Separate hit/escape decision from conditional candidate index. A wrong Pack
/// must never pay for the number of alternatives when the ordinary coder is used.
#[derive(Clone, Debug)]
pub(crate) struct PredictionModel {
    gate: AdaptiveModel,
    index: Option<AdaptiveModel>,
}

impl PredictionModel {
    pub(crate) fn new(k: usize) -> Self {
        Self {
            gate: AdaptiveModel::from_weights(&[1, 4], 16),
            index: (k > 1).then(|| AdaptiveModel::uniform(k, 8)),
        }
    }

    pub(crate) fn code(
        &mut self,
        w: &mut Wire<'_, '_>,
        input: usize,
        #[cfg(feature = "encode")] stats: &mut crate::engine::CardBreakdown,
    ) -> usize {
        let hit = usize::from(input != 0);
        #[cfg(feature = "encode")]
        if w.is_enc() {
            let cost = self.gate.bits(hit);
            stats.prediction_bits += cost;
            if hit == 0 {
                stats.prediction_misses += 1;
                stats.escape_bits += cost;
            } else {
                stats.prediction_hits += 1;
                if let Some(index) = &self.index {
                    stats.prediction_bits += index.bits(input - 1);
                }
            }
        }
        if w.sym(&mut self.gate, hit) == 0 {
            return 0;
        }
        1 + self
            .index
            .as_mut()
            .map_or(0, |m| w.sym(m, input.saturating_sub(1)))
    }
}

/// The position of the entry holding this resource in the coded Bundle (filled by `finalize`).
pub(crate) const ENTRY_IDX_SLOT: &str = "\x1F\x0B\x1F\x03";

/// The identity of the first entry of the coded Bundle whose resource has type `rt` (filled by
/// `finalize`).
pub(crate) fn role_slot(rt: &str) -> String {
    format!("\x1F\x0A{rt}\x1F\x03")
}

/// Candidates per member context: `(resourceType, parent path)` → the member names (JSON names)
/// and, for each, its context number. Context `c` has the prediction specs `specs[c]`, in Pack
/// order, without repeats.
#[derive(Clone, Debug, Default)]
pub(crate) struct PredIndex {
    by_group: BTreeMap<(String, String), Vec<(String, usize)>>,
    pub(crate) specs: Vec<Vec<Value>>,
    /// First member of each path read by this context.
    dependencies: Vec<BTreeSet<String>>,
    /// Role name → resource type.
    roles: BTreeMap<String, String>,
}

impl PredIndex {
    pub(crate) fn compile(view: Option<&ViewObj>) -> Self {
        let mut out = Self::default();
        let Some(v) = view else {
            return out;
        };
        out.roles = v
            .roles
            .iter()
            .map(|(n, r)| (n.clone(), r.resource_type.clone()))
            .collect();
        for p in &v.predictions {
            if !spec_supported(&p.value) {
                continue;
            }
            let (parent, name) = match p.member.rsplit_once('.') {
                Some((a, b)) => (a.to_owned(), b.to_owned()),
                None => (String::new(), p.member.clone()),
            };
            let grp = out
                .by_group
                .entry((p.resource_type.clone(), parent))
                .or_default();
            let c = match grp.iter().find(|(n, _)| *n == name) {
                Some(&(_, c)) => c,
                None => {
                    out.specs.push(Vec::new());
                    let c = out.specs.len() - 1;
                    grp.push((name, c));
                    c
                }
            };
            if !out.specs[c].contains(&p.value) {
                out.specs[c].push(p.value.clone());
            }
        }
        for specs in &out.specs {
            let mut deps = BTreeSet::new();
            for spec in specs {
                dependencies(spec, &mut deps);
            }
            out.dependencies.push(deps);
        }
        out
    }

    /// Stable dependency order. Both sides know the same schema, even when a path
    /// is absent from the current object. Cycles fall back to ordinary schema order.
    pub(crate) fn order(&self, group: &[(String, usize)], elems: &mut Vec<FhirElemDef>) {
        if group.iter().all(|&(_, c)| self.dependencies[c].is_empty()) {
            return;
        }
        let mut names: Vec<Vec<String>> = elems
            .iter()
            .map(|e| {
                (0..e.types.len().max(1))
                    .map(|i| crate::dremel::elem_jname(e, i))
                    .collect()
            })
            .collect();
        let mut sorted = Vec::with_capacity(elems.len());
        while !elems.is_empty() {
            let pos = names
                .iter()
                .position(|ns| {
                    group.iter().filter(|(n, _)| ns.contains(n)).all(|&(_, c)| {
                        self.dependencies[c]
                            .iter()
                            .all(|dep| !names.iter().any(|other| other.contains(dep)))
                    })
                })
                .unwrap_or(0);
            names.remove(pos);
            sorted.push(elems.remove(pos));
        }
        *elems = sorted;
    }

    pub(crate) fn is_empty(&self) -> bool {
        self.by_group.is_empty()
    }

    /// The member contexts of objects at `parent` (`""`: the resource) inside resources of type `rt`.
    pub(crate) fn group(&self, rt: &str, parent: &str) -> Option<&[(String, usize)]> {
        self.by_group
            .get(&(rt.to_owned(), parent.to_owned()))
            .map(Vec::as_slice)
    }

    pub(crate) fn has_rt(&self, rt: &str) -> bool {
        self.by_group.keys().any(|(r, _)| r == rt)
    }
}

fn dependencies(v: &Value, out: &mut BTreeSet<String>) {
    if let Some(path) = v
        .get("$copySelf")
        .and_then(Value::as_str)
        .or_else(|| v.get("$tableLookup")?.get("keyPath")?.as_str())
    {
        if let Some(first) = path.split(['.', '[']).next() {
            out.insert(first.to_owned());
        }
    } else if let Some(a) = v.as_array() {
        for x in a {
            dependencies(x, out);
        }
    } else if let Some(m) = v.as_object() {
        for x in m.values() {
            dependencies(x, out);
        }
    }
}

/// Whether the coder can compute a spec while coding (SPEC §3.6.8 operators it supports).
pub fn spec_supported(spec: &Value) -> bool {
    match spec {
        Value::Array(a) => a.iter().all(spec_supported),
        Value::Object(m) => {
            if m.len() == 1 {
                let (k, _) = m.iter().next().expect("one member");
                if k.starts_with('$') {
                    return matches!(
                        k.as_str(),
                        "$ref"
                            | "$allEntriesOfType"
                            | "$copySelf"
                            | "$tableLookup"
                            | "$entryIndexStr"
                    );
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
        Value::Array(a) => a
            .iter()
            .map(|x| resolve(x, res, env))
            .collect::<Option<Vec<_>>>()
            .map(Value::Array),
        Value::Object(m) => {
            if m.len() == 1 {
                let (op, arg) = m.iter().next().expect("one member");
                match op.as_str() {
                    "$ref" => {
                        let rt = env.idx.roles.get(arg.as_str()?)?;
                        if !env.entry_types.contains(rt) {
                            return None;
                        }
                        let mut o = Map::new();
                        o.insert("reference".into(), Value::String(role_slot(rt)));
                        return Some(Value::Object(o));
                    }
                    "$allEntriesOfType" => {
                        let rt = arg.as_str()?;
                        return env
                            .entry_types
                            .contains(rt)
                            .then(|| Value::String(format!("\x1F\x0D{rt}\x1F\x03")));
                    }
                    "$copySelf" => return path::value_at(res, arg.as_str()?).cloned(),
                    "$tableLookup" => {
                        let tbl = env.tables.get(arg.get("table")?.as_str()?)?;
                        let row =
                            tbl.get(&table_key(res, arg.get("keyPath")?.as_str()?, |k| {
                                tbl.contains_key(k)
                            })?)?;
                        return match arg.get("field").and_then(Value::as_str) {
                            None => Some(row.clone()),
                            Some(f) => path::value_at(row, f).cloned(),
                        };
                    }
                    "$entryIndexStr" => {
                        return env
                            .entry_row
                            .then(|| Value::String(ENTRY_IDX_SLOT.to_owned()))
                    }
                    o if o.starts_with('$') => return None,
                    _ => {}
                }
            }
            m.iter()
                .map(|(k, x)| resolve(x, res, env).map(|r| (k.clone(), r)))
                .collect::<Option<Map<_, _>>>()
                .map(Value::Object)
        }
        _ => Some(spec.clone()),
    }
}

/// Identities in the original order, regardless of cohort ordering on the wire.
pub(crate) type EntryIds = BTreeMap<String, Vec<String>>;

pub(crate) fn entry_ids(es: &[Value]) -> EntryIds {
    let mut ids = EntryIds::new();
    for (i, e) in es.iter().enumerate() {
        let Some(rt) = e
            .get("resource")
            .and_then(|r| r.get("resourceType"))
            .and_then(Value::as_str)
        else {
            continue;
        };
        let id = entry_identity(e, i);
        ids.entry(rt.to_owned()).or_default().push(id);
    }
    ids
}

/// The same late substitutions for the encoder's equality check and reconstruction.
/// Debit copied identities before allocating their strings or reference objects.
pub(crate) fn fill_slots(
    v: &mut Value,
    entry_idx: Option<usize>,
    ids: &EntryIds,
    pools: &Pools<'_>,
) -> Result<()> {
    let charge = |n| {
        if pools.take(n) {
            Ok(())
        } else {
            Err(Error::Format(
                "prediction expansion exceeds card budget".into(),
            ))
        }
    };
    match v {
        Value::String(s) if s.as_bytes().contains(&0x1f) => {
            if let Some(rt) = s
                .strip_prefix("\x1F\x0D")
                .and_then(|x| x.strip_suffix("\x1F\x03"))
            {
                let mut refs = Vec::new();
                for id in ids.get(rt).into_iter().flatten() {
                    charge(11 + id.len())?;
                    refs.push(Value::Object(Map::from_iter([(
                        "reference".into(),
                        Value::String(id.clone()),
                    )])));
                }
                *v = Value::Array(refs);
            } else if let Some(rt) = s
                .strip_prefix("\x1F\x0A")
                .and_then(|x| x.strip_suffix("\x1F\x03"))
            {
                let id = ids
                    .get(rt)
                    .and_then(|a| a.first())
                    .ok_or_else(|| Error::Format("missing prediction role".into()))?;
                charge(id.len())?;
                *s = id.clone();
            } else if let Some(i) = entry_idx.filter(|_| s.contains(ENTRY_IDX_SLOT)) {
                *s = s.replace(ENTRY_IDX_SLOT, &i.to_string());
                charge(s.len())?;
            }
        }
        Value::Array(a) => {
            for x in a {
                fill_slots(x, entry_idx, ids, pools)?;
            }
        }
        Value::Object(m) => {
            for x in m.values_mut() {
                fill_slots(x, entry_idx, ids, pools)?;
            }
        }
        _ => {}
    }
    Ok(())
}

pub(crate) fn fill_bundle_slots(bundle: &mut Value, pools: &Pools<'_>) -> Result<()> {
    let Some(es) = bundle.get_mut("entry").and_then(Value::as_array_mut) else {
        return Ok(());
    };
    let ids = entry_ids(es);
    for (i, e) in es.iter_mut().enumerate() {
        if let Some(r) = e.get_mut("resource") {
            fill_slots(r, Some(i), &ids, pools)?;
        }
    }
    Ok(())
}

#[cfg(all(test, feature = "encode"))]
mod tests {
    use super::*;
    use crate::{engine::CardBreakdown, range::RangeEncoder};

    #[test]
    fn misses_have_the_same_cost_with_one_or_many_candidates() {
        let mut previous = None;
        for k in [1, 8, MAX_CANDIDATES] {
            let mut model = PredictionModel::new(k);
            let mut stats = CardBreakdown::default();
            let mut enc = RangeEncoder::new();
            for _ in 0..4096 {
                model.code(&mut Wire::Enc(&mut enc), 0, &mut stats);
            }
            assert!(stats.escape_bits < 6.0);
            assert_eq!(stats.prediction_bits, stats.escape_bits);
            let stream = enc.finish();
            if let Some((bits, bytes)) = previous {
                assert_eq!(stats.escape_bits, bits);
                assert_eq!(stream, bytes);
            }
            previous = Some((stats.escape_bits, stream));
        }
    }
}
